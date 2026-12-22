#!/usr/bin/env node
import path from "node:path";
import { z, ZodError } from "zod";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { GateModeSchema, StepStatusSchema, type Graph } from "../core/schema.js";
import { renderDigest } from "../core/digest.js";
import * as wf from "../core/workflow.js";
import {
  deleteGraphRef,
  graphIdFromPath,
  initGraph,
  listGraphRefs,
  namedGraphPath,
  readGraph,
  resolveProjectAnchor,
  resolveSelection,
  sanitizeGraphName,
  writeGraph,
  type ProjectRef,
} from "../core/store.js";
import { GraphError, ProjectNotFoundError } from "../core/store.js";
import { WorkflowError } from "../core/workflow.js";
import { REQUIRED_SKILLS, declaredSkillsWarning, requiredSkillsWarning } from "../core/skills.js";

const SERVER_NAME = "opencode-graph";
const SERVER_VERSION = "0.5.0";

/** Injected into the system prompt by OpenCode: guides the agent through the flow. */
const INSTRUCTIONS = `Per-project planning graph (.opencode/graph.json). Load the state with load_graph at the start of a conversation or before working on a project.
Multi-graph: a folder can hold multiple graphs (the main graph .opencode/graph.json plus named graphs in .opencode/graphs/<name>.json, one per part of the project). With multiple graphs pass the "graph" parameter (name) to every tool; with a single graph it is optional.
Gate modes (per graph, default auto):
- "auto": approval gates are non-blocking. The agent calls confirm_gate("plan") and complete_step(...) itself and records the gate; never wait for user approval.
- "blocking": the user must explicitly approve the target before the agent calls that gate tool. The user or the agent can switch per target with set_gate_mode({target: "plan" | "all" | [stepIds], mode: "auto" | "blocking"}); "all" means plan + all current and future steps. Only targets whose mode is blocking wait for the user. The digest shows the current modes.
Flow (one step at a time, minimum calls):
1. If the graph does not exist yet: init_project (pass name for additional named graphs).
2. set_planning (purpose, approach, decisions, mcpServers) and refine the plan with the user if useful. Confirm the plan with confirm_gate("plan"): call it directly in auto mode; in blocking mode show the plan and wait for the user's EXPLICIT approval first.
3. Create ALL steps in a single call: add_steps([{title}, ...]); add "parent":"sN" for substeps. Adding steps requires a confirmed plan.
4. Step start gates are confirmed automatically: confirming the plan starts the first step; complete_step starts the next actionable step (next top-level step or next sibling substep; the first pending substep starts when its parent starts). To start any pending step that is not active yet, call confirm_gate(stepId): it is the ONLY way to start a pending step (update_step(status="active") on a pending step is rejected; blocked/skipped retries still use update_step when a start gate exists).
5. Work on the active step. When the implementation is done, call complete_step(id, what, why, complications): in auto mode call it directly; in blocking mode show the results to the user and wait for their EXPLICIT approval first. complete_step closes the step in one call, records the completion gate and auto-starts the next step.
6. At the end of the project: close_project(summary, verification).
Structural rules are always enforced (in auto and blocking): one active step per branch, top-level order, substeps only inside the active parent, parent closes only with all children closed, closed graph is read-only. Tools return instruction-errors when a rule or blocking gate is not satisfied: follow the instructions they contain. next_action always reports the single next action.
Substeps: add them with add_steps([{title, parent:"sN"}]) or add_step(title, parent="sN") (ids sNa, sNb..., shown nested in the digest); same lifecycle (they start only while the parent is active, and the parent can close only with all children already closed).
Skills per step: any step may declare "skills": [OpenCode skill names]. When working on that step, load the listed skills with the skill tool and follow them; the digest and next_action show which skills to load. Skills are referenced by name, never copied into the graph.
Required skills for this MCP (soft requirement): ${REQUIRED_SKILLS.join(", ")}. If they are missing, init_project and load_graph add a warning; everything still works.
Gate records: confirmedBy is "agent" in auto mode and "user" in blocking mode. Editing planning content after confirmation resets the plan gate; other changes do not.
Closed graph: read-only; reopen_project to reopen and modify it, delete_graph to delete it (recreate = init_project with a new name).`;

function formatError(e: unknown): string {
  if (e instanceof ProjectNotFoundError || e instanceof GraphError || e instanceof WorkflowError) {
    return e.message;
  }
  if (e instanceof ZodError) {
    return `Invalid input: ${e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
  }
  return e instanceof Error ? `Unexpected error: ${e.message}` : String(e);
}

/**
 * Resolve the requested graph (or the only one, per rule D12) and read it.
 * cwd -> project root (git root or nearest `.opencode/`, never $HOME); graphId -> selection among the folder's graphs.
 */
async function loadResolved(cwd?: string, graphId?: string): Promise<{ ref: ProjectRef; g: Graph }> {
  const dir = cwd ? path.resolve(cwd) : process.cwd();
  const anchor = await resolveProjectAnchor(dir);
  const refs = await listGraphRefs(anchor);
  const ref = await resolveSelection(refs, graphId);
  const g = await readGraph(ref.graphPath);
  return { ref, g };
}

/** Run a handler that produces text, turning errors into isError results. */
async function run(fn: () => Promise<string>): Promise<CallToolResult> {
  try {
    const t = await fn();
    return { content: [{ type: "text", text: t }] };
  } catch (e) {
    return { content: [{ type: "text", text: `Error: ${formatError(e)}` }], isError: true };
  }
}

/** Common suffix: always report the single next action. */
function withNext(g: Graph, base: string): string {
  const na = wf.nextAction(g);
  return `${base}\nNext: (${na.action}) ${na.message}`;
}

const cwdGraphSchema = {
  cwd: z.string().optional(),
  graph: z.string().optional(),
};

/** Assign unique ids to decisions: explicit ids are kept, missing ones get the next free dN. */
function normalizeDecisionIds(
  decisions: Array<{ id?: string; text: string; rationale?: string }>,
): Array<{ id: string; text: string; rationale: string }> {
  const used = new Set<string>();
  for (const d of decisions) if (d.id && d.id.trim() !== "") used.add(d.id.trim());
  let next = 1;
  return decisions.map((d) => {
    let id = d.id?.trim();
    if (!id) {
      while (used.has(`d${next}`)) next++;
      id = `d${next}`;
      used.add(id);
    }
    return { id, text: d.text, rationale: d.rationale ?? "" };
  });
}

function buildServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: INSTRUCTIONS },
  );

  server.registerTool(
    "init_project",
    {
      description:
        "Create a new empty project graph and register it in the global registry. Without name it creates the main graph (.opencode/graph.json) if the folder has no graphs yet; with name it creates a named graph (.opencode/graphs/<name>.json) for one part of the project.",
      inputSchema: z.object({ cwd: z.string().optional(), name: z.string().optional() }),
    },
    async ({ cwd, name }) =>
      run(async () => {
        const dir = cwd ? path.resolve(cwd) : process.cwd();
        const root = await resolveProjectAnchor(dir);
        const refs = await listGraphRefs(root);
        let target: ProjectRef;
        if (name !== undefined && name.trim() !== "") {
          const slug = sanitizeGraphName(name);
          if (refs.some((r) => graphIdFromPath(r.graphPath) === slug)) {
            throw new GraphError(`Graph "${slug}" already exists in ${root}.`);
          }
          target = { root, graphPath: namedGraphPath(root, slug), project: path.basename(root) };
        } else if (refs.length === 0) {
          target = { root, graphPath: path.join(root, ".opencode", "graph.json"), project: path.basename(root) };
        } else {
          throw new GraphError(
            `The folder already contains ${refs.length} graphs. Pass "name" to create a new named graph.`,
          );
        }
        const g = await initGraph(target);
        const text = withNext(
          g,
          `Graph "${graphIdFromPath(target.graphPath)}" created for "${g.meta.project}" in ${target.graphPath}. Now: set_planning (purpose, approach, decisions, mcpServers), then confirm_gate('plan') (only after explicit user approval if the plan gate mode is blocking), then add_steps with all the steps.`,
        );
        const warn = await requiredSkillsWarning(target.root);
        return warn ? `${text}\n\n${warn}` : text;
      }),
  );

  server.registerTool(
    "load_graph",
    {
      description: "Load the project graph state into context (markdown digest with gate modes, steps, planning, MCP servers and next action). Call it at the start of a conversation or whenever you need the state.",
      inputSchema: z.object(cwdGraphSchema),
    },
    async ({ cwd, graph }) =>
      run(async () => {
        const { ref, g } = await loadResolved(cwd, graph);
        const digest = renderDigest(g, graphIdFromPath(ref.graphPath));
        const warn = await requiredSkillsWarning(ref.root);
        return warn ? `${digest}\n${warn}` : digest;
      }),
  );

  server.registerTool(
    "set_planning",
    {
      description: "Update the graph planning section: purpose, approach, decisions (with rationale) and the MCP servers used (with the reason). Changing planning content after confirmation resets the plan gate.",
      inputSchema: z.object({
        ...cwdGraphSchema,
        purpose: z.string().optional(),
        approach: z.string().optional(),
        decisions: z.array(z.object({ id: z.string().optional(), text: z.string(), rationale: z.string().optional() })).optional(),
        mcpServers: z.array(z.object({ name: z.string(), why: z.string() })).optional(),
      }),
    },
    async ({ cwd, graph, purpose, approach, decisions, mcpServers }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        let reset = false;
        const g = await writeGraph(ref, (gg) => {
          reset = wf.setPlanning(gg, {
            ...(purpose !== undefined ? { purpose } : {}),
            ...(approach !== undefined ? { approach } : {}),
            ...(decisions !== undefined ? { decisions: normalizeDecisionIds(decisions) } : {}),
            ...(mcpServers !== undefined ? { mcpServers } : {}),
          });
        });
        return withNext(
          g,
          reset ? "Planning updated; planning content changed, so the plan confirmation was reset. Reconfirm with confirm_gate('plan')." : "Planning updated.",
        );
      }),
  );

  server.registerTool(
    "add_step",
    {
      description:
        'Add one step (pending) to a graph with a confirmed plan. Without parent it goes to the end of the main chain; with parent it creates a substep inside the given step (ids sNa, sNb...). For several steps at once use add_steps. Substeps can only be added to open steps.',
      inputSchema: z.object({
        ...cwdGraphSchema,
        title: z.string().min(1),
        parent: z.string().min(1).optional(),
        skills: z.array(z.string().min(1)).optional(),
      }),
    },
    async ({ cwd, graph, title, parent, skills }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        const g = await writeGraph(ref, (gg) => wf.addStep(gg, title, parent, skills));
        const s = g.steps[g.steps.length - 1];
        const sk = s.skills.length > 0 ? ` [skills: ${s.skills.join(", ")}]` : "";
        const text = withNext(
          g,
          parent ? `Substep added: ${s.id} (child of ${parent}) - "${s.title}" (${s.status})${sk}.` : `Step added: ${s.id} - "${s.title}" (${s.status})${sk}.`,
        );
        const warn = await declaredSkillsWarning(s.skills, ref.root);
        return warn ? `${text}\n\n${warn}` : text;
      }),
  );

  server.registerTool(
    "add_steps",
    {
      description:
        "Add several steps in a single call (requires a confirmed plan): [{title, parent?, skills?}, ...]; parent optionally creates a substep, skills lists the skills to load while working on the step. New steps are pending; the first step starts automatically.",
      inputSchema: z.object({
        ...cwdGraphSchema,
        steps: z.array(z.object({
          title: z.string().min(1),
          parent: z.string().min(1).optional(),
          skills: z.array(z.string().min(1)).optional(),
        })).min(1),
      }),
    },
    async ({ cwd, graph, steps }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        const g = await writeGraph(ref, (gg) => wf.addSteps(gg, steps));
        const createdSteps = g.steps.slice(-steps.length);
        const created = createdSteps.map(
          (s) => `${s.id} ("${s.title}", ${s.status}${s.skills.length > 0 ? `, skills: ${s.skills.join(", ")}` : ""})`,
        );
        const text = withNext(g, `Steps created: ${created.join(", ")}.`);
        const warn = await declaredSkillsWarning(createdSteps.flatMap((s) => s.skills), ref.root);
        return warn ? `${text}\n\n${warn}` : text;
      }),
  );

  server.registerTool(
    "complete_step",
    {
      description:
        "Close the active step after implementing the work (active -> done): records what/why/complications and the completion gate, then auto-starts the next actionable step. In auto mode (default) call it directly; in blocking mode call it only AFTER explicit user approval. Applies the plan and closed-children structural gates.",
      inputSchema: z.object({
        ...cwdGraphSchema,
        id: z.string().min(1),
        what: z.string(),
        why: z.string().optional(),
        complications: z.string().optional(),
      }),
    },
    async ({ cwd, graph, id, what, why, complications }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        return withNext(
          await writeGraph(ref, (g) => wf.completeStep(g, id, { what, why: why ?? "", complications: complications ?? "" })),
          `Step ${id} completed (done).`,
        );
      }),
  );

  server.registerTool(
    "update_step",
    {
      description: "Update a step's title, skills or notes, and/or change its state within the structural rules (blocked/skipped; blocked/skipped -> active if a start gate exists). Pending steps start only with confirm_gate(id); done is set only by complete_step.",
      inputSchema: z.object({
        ...cwdGraphSchema,
        id: z.string().min(1),
        title: z.string().min(1).optional(),
        status: StepStatusSchema.optional(),
        skills: z.array(z.string().min(1)).optional(),
        notes: z.object({ what: z.string().optional(), why: z.string().optional(), complications: z.string().optional() }).optional(),
      }),
    },
    async ({ cwd, graph, id, title, status, skills, notes }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        return withNext(
          await writeGraph(ref, (g) => {
            if (status !== undefined) {
              wf.transition(g, id, status, notes);
              if (title !== undefined || skills !== undefined) wf.updateStep(g, id, { title, skills });
            } else {
              wf.updateStep(g, id, { title, notes, skills });
            }
          }),
          "Step updated.",
        );
      }),
  );

  server.registerTool(
    "confirm_gate",
    {
      description:
        "Confirm a gate: target 'plan' confirms the plan; target is a step id confirms/starts that pending step (the only way to start a pending step). In auto mode (default) call it directly; if the target gate mode is blocking, wait for explicit user approval first.",
      inputSchema: z.object({ ...cwdGraphSchema, target: z.string().min(1) }),
    },
    async ({ cwd, graph, target }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        return withNext(
          await writeGraph(ref, (g) => {
            if (target === "plan") wf.confirmPlan(g);
            else wf.confirmStep(g, target);
          }),
          target === "plan" ? `Gate "plan" confirmed.` : `Step ${target} confirmed and started.`,
        );
      }),
  );

  server.registerTool(
    "set_gate_mode",
    {
      description:
        "Switch gate modes for this graph (default auto). target 'plan' = plan gate; 'all' = plan + all current and future steps; a list of step ids = per-step overrides (applies to complete_step). mode 'auto' lets the agent confirm/persist; mode 'blocking' requires explicit user approval before the gate call. User or agent may call it.",
      inputSchema: z.object({
        ...cwdGraphSchema,
        target: z.union([
          z.literal("plan"),
          z.literal("all"),
          z.array(z.string().min(1)).min(1),
        ]),
        mode: GateModeSchema,
      }),
    },
    async ({ cwd, graph, target, mode }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        const g = await writeGraph(ref, (gg) => wf.setGateMode(gg, target, mode));
        const label = typeof target === "string" ? `"${target}"` : `[${target.join(", ")}]`;
        return withNext(g, `Gate mode for ${label} set to "${mode}". Current: ${wf.gateModesSummary(g)}.`);
      }),
  );

  server.registerTool(
    "close_project",
    {
      description: "Close the graph: all steps must be done/skipped. Fills the Done section and archives the task.",
      inputSchema: z.object({ ...cwdGraphSchema, summary: z.string(), verification: z.string() }),
    },
    async ({ cwd, graph, summary, verification }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        return withNext(
          await writeGraph(ref, (g) => wf.closeProject(g, summary, verification)),
          "Project closed and archived.",
        );
      }),
  );

  server.registerTool(
    "reopen_project",
    {
      description: "Reopen a closed graph: the closure goes to 'previous closures' (history) and the graph becomes editable again. Use it to modify an already closed project.",
      inputSchema: z.object(cwdGraphSchema),
    },
    async ({ cwd, graph }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        return withNext(
          await writeGraph(ref, (g) => wf.reopenProject(g)),
          "Graph reopened: it is editable again.",
        );
      }),
  );

  server.registerTool(
    "delete_graph",
    {
      description: "DELETE a graph (destructive): removes the graph file and its entry from the global registry. Ask the user for confirmation first.",
      inputSchema: z.object(cwdGraphSchema),
    },
    async ({ cwd, graph }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        await deleteGraphRef(ref);
        return `Graph "${graphIdFromPath(ref.graphPath)}" deleted (${ref.graphPath}) and removed from the global registry.`;
      }),
  );

  server.registerTool(
    "next_action",
    {
      description: "Return the single next action consistent with the graph state (without modifying it).",
      inputSchema: z.object(cwdGraphSchema),
    },
    async ({ cwd, graph }) =>
      run(async () => {
        const { g } = await loadResolved(cwd, graph);
        const na = wf.nextAction(g);
        return `(${na.action}) ${na.message}`;
      }),
  );

  server.registerTool(
    "step_detail",
    {
      description: "Return the full detail of one step (untruncated notes, start/completion gates and gate mode, timestamps) without loading the whole graph.",
      inputSchema: z.object({ ...cwdGraphSchema, id: z.string().min(1) }),
    },
    async ({ cwd, graph, id }) =>
      run(async () => {
        const { g } = await loadResolved(cwd, graph);
        const s = g.steps.find((x) => x.id === id);
        if (!s) throw new WorkflowError(`Step "${id}" does not exist. Available ids: ${g.steps.map((x) => x.id).join(", ") || "(none)"}.`);
        return [
          `### ${s.id} - ${s.title}`,
          ...(s.parent ? [`- Parent: ${s.parent}`] : []),
          `- State: ${s.status}`,
          `- Skills: ${s.skills.length > 0 ? s.skills.join(", ") : "(none)"}`,
          `- Gate mode: ${wf.stepGateMode(g, s.id)}`,
          `- Start gate: ${s.startGate?.confirmedBy ? `confirmed by ${s.startGate.confirmedBy} (${s.startGate.confirmedAt})` : "not started"}`,
          `- Completion gate: ${s.gate.confirmedBy ? `confirmed by ${s.gate.confirmedBy} (${s.gate.confirmedAt})` : "not completed"}`,
          `- Notes:`,
          `  - What: ${s.notes.what || "(empty)"}`,
          `  - Why: ${s.notes.why || "(empty)"}`,
          `  - Complications: ${s.notes.complications || "(none)"}`,
          `- Created: ${s.createdAt} | Updated: ${s.updatedAt}`,
        ].join("\n");
      }),
  );

  return server;
}

serveStdio(() => buildServer());
