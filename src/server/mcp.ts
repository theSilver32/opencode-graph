#!/usr/bin/env node
import path from "node:path";
import { z, ZodError } from "zod";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { StepStatusSchema, type Graph } from "../core/schema.js";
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
const SERVER_VERSION = "0.3.0";

/** Injected into the system prompt by OpenCode: guides the agent through the flow. */
const INSTRUCTIONS = `Per-project planning graph (.opencode/graph.json). Load the state with load_graph at the start of a conversation or before working on a project.
Multi-graph: a folder can hold multiple graphs (the main graph .opencode/graph.json plus named graphs in .opencode/graphs/<name>.json, one per part of the project). With multiple graphs pass the "graph" parameter (name) to every tool; with a single graph it is optional.
Flow (one step at a time, minimum calls):
1. If the graph does not exist yet: init_project (pass name for additional named graphs).
2. set_planning (purpose, approach, decisions, mcpServers) and refine the plan with the user (use the grilling skill if useful). Show the plan and, after the user's EXPLICIT approval, call confirm_gate("plan").
3. After confirmation create ALL steps in a single call: add_steps([{title}, ...]); add "parent":"sN" for substeps.
4. For each step: do the work; if you want to mark it active use update_step(id, status="active"). At the end show the results to the user and, after their EXPLICIT approval, call complete_step(id, what, why, complications): it closes the step in ONE call (auto-activates it if it was pending). Alternatively, for a two-phase review: advance(id, ...) -> user approval -> confirm_gate(id).
5. At the end of the project: close_project(summary, verification).
Substeps: add them with add_steps([{title, parent:"sN"}]) or add_step(title, parent="sN") (ids sNa, sNb..., shown nested in the digest); same lifecycle (they activate only while the parent is active, and the parent can close only with all children already closed).
Skills per step: any step may declare "skills": [OpenCode skill names]. When working on that step, load the listed skills with the skill tool and follow them; the digest and next_action show which skills to load. Skills are referenced by name, never copied into the graph.
Required skills for this MCP (soft requirement): ${REQUIRED_SKILLS.join(", ")}. If they are missing, init_project and load_graph add a warning; everything still works.
Closed graph: read-only; reopen_project to reopen and modify it, delete_graph to delete it (recreate = init_project with a new name).
Gates are blocking: never close a step without the user's explicit approval. Tools return instruction-errors when a gate is not satisfied: follow the instructions they contain. next_action always reports the single next action.`;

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
          `Graph "${graphIdFromPath(target.graphPath)}" created for "${g.meta.project}" in ${target.graphPath}. Now: set_planning (purpose, approach, decisions, mcpServers), refine the plan with the user and after approval call confirm_gate('plan'), then add_steps with all the steps.`,
        );
        const warn = await requiredSkillsWarning();
        return warn ? `${text}\n\n${warn}` : text;
      }),
  );

  server.registerTool(
    "load_graph",
    {
      description: "Load the project graph state into context (markdown digest with steps, planning, MCP servers and next action). Call it at the start of a conversation or whenever you need the state.",
      inputSchema: z.object(cwdGraphSchema),
    },
    async ({ cwd, graph }) =>
      run(async () => {
        const { ref, g } = await loadResolved(cwd, graph);
        const digest = renderDigest(g, graphIdFromPath(ref.graphPath));
        const warn = await requiredSkillsWarning();
        return warn ? `${digest}\n${warn}` : digest;
      }),
  );

  server.registerTool(
    "set_planning",
    {
      description: "Update the graph planning section: purpose, approach, decisions (with rationale) and the MCP servers used (with the reason).",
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
        return withNext(
          await writeGraph(ref, (g) => {
            wf.setPlanning(g, {
              ...(purpose !== undefined ? { purpose } : {}),
              ...(approach !== undefined ? { approach } : {}),
              ...(decisions !== undefined
                ? { decisions: decisions.map((d, i) => ({ id: d.id ?? `d${g.planning.decisions.length + i + 1}`, text: d.text, rationale: d.rationale ?? "" })) }
                : {}),
              ...(mcpServers !== undefined ? { mcpServers } : {}),
            });
          }),
          "Planning updated.",
        );
      }),
  );

  server.registerTool(
    "add_step",
    {
      description:
        'Add one step (pending). Without parent it goes to the end of the main chain; with parent it creates a substep inside the given step (ids sNa, sNb...). For several steps at once use add_steps. Substeps can only be added to open steps.',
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
          parent ? `Substep added: ${s.id} (child of ${parent}) - "${s.title}" (pending)${sk}.` : `Step added: ${s.id} - "${s.title}" (pending)${sk}.`,
        );
        const warn = await declaredSkillsWarning(s.skills);
        return warn ? `${text}\n\n${warn}` : text;
      }),
  );

  server.registerTool(
    "add_steps",
    {
      description:
        "Add several steps in a single call (after the plan is confirmed): [{title, parent?, skills?}, ...]; parent optionally creates a substep, skills lists the skills to load while working on the step. All pending, ids assigned in order.",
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
          (s) => `${s.id} ("${s.title}"${s.skills.length > 0 ? `, skills: ${s.skills.join(", ")}` : ""})`,
        );
        const text = withNext(g, `Steps created: ${created.join(", ")}.`);
        const warn = await declaredSkillsWarning(createdSteps.flatMap((s) => s.skills));
        return warn ? `${text}\n\n${warn}` : text;
      }),
  );

  server.registerTool(
    "complete_step",
    {
      description:
        "Close a step in a single call (pending/active -> done, auto-activates): call it AFTER explicit user approval. Records what/why/complications and the user gate; applies the plan, order, branch and closed-children gates.",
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
      description: "Update a step's title, skills or notes, or change its state according to the state machine (pending->active->proposed->done, + blocked/skipped). Transitions apply the gates.",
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
            if (status !== undefined) wf.transition(g, id, status, notes);
            else wf.updateStep(g, id, { title, notes, skills });
          }),
          "Step updated.",
        );
      }),
  );

  server.registerTool(
    "advance",
    {
      description: "Mark the active step as 'proposed' (work done, awaiting user approval) with the what/why/complications notes.",
      inputSchema: z.object({ ...cwdGraphSchema, id: z.string().min(1), what: z.string(), why: z.string().optional(), complications: z.string().optional() }),
    },
    async ({ cwd, graph, id, what, why, complications }) =>
      run(async () => {
        const { ref } = await loadResolved(cwd, graph);
        return withNext(
          await writeGraph(ref, (g) => wf.transition(g, id, "proposed", { what, why: why ?? "", complications: complications ?? "" })),
          `Step ${id} is "proposed".`,
        );
      }),
  );

  server.registerTool(
    "confirm_gate",
    {
      description: "Confirm a gate AFTER explicit user approval: target 'plan' for the plan, or the step id of a proposed step (moves it to done).",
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
          `Gate "${target}" confirmed.`,
        );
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
      description: "Return the full detail of one step (untruncated notes, gate, timestamps) without loading the whole graph.",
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
          `- Gate: ${s.gate.confirmedBy ? `confirmed by ${s.gate.confirmedBy} (${s.gate.confirmedAt})` : "not confirmed"}`,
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
