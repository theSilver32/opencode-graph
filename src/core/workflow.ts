import type { Decision, Graph, McpUsed, Notes, Step, StepStatus } from "./schema.js";

/**
 * Working rules (one step at a time + blocking gates). Pure functions over the
 * graph: persistence is the store's responsibility. Every violation raises a
 * WorkflowError with an instruction message ready to be returned as the MCP
 * tool response.
 */

export class WorkflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowError";
  }
}

const TRANSITIONS: Record<StepStatus, StepStatus[]> = {
  pending: ["active", "blocked", "skipped"],
  active: ["proposed", "blocked", "skipped"],
  blocked: ["active", "skipped"],
  proposed: ["done", "active"],
  done: [],
  skipped: [],
};

function nowIso(): string {
  return new Date().toISOString();
}

export function nextStepId(g: Graph): string {
  let n = g.steps.length + 1;
  while (g.steps.some((s) => s.id === `s${n}`)) n++;
  return `s${n}`;
}

/** Id of a substep: alphabetical suffix on the parent (s2 -> s2a, s2b, ...). */
export function childStepId(g: Graph, parentId: string): string {
  for (const ch of "abcdefghijklmnopqrstuvwxyz") {
    const id = `${parentId}${ch}`;
    if (!g.steps.some((s) => s.id === id)) return id;
  }
  throw new WorkflowError(`Too many substep generations under ${parentId}: generate an id manually.`);
}

function findStep(g: Graph, id: string): Step {
  const step = g.steps.find((s) => s.id === id);
  if (!step) {
    throw new WorkflowError(
      `Step "${id}" does not exist. Available ids: ${g.steps.map((s) => s.id).join(", ") || "(none)"}.`,
    );
  }
  return step;
}

function assertNotClosed(g: Graph): void {
  if (g.done) {
    throw new WorkflowError(
      "Graph closed: it is read-only. Use reopen_project to reopen it, or delete_graph + init_project to recreate it.",
    );
  }
}

/** Activation gate: the plan must be confirmed by the user (sticky state). */
function checkPlanGate(g: Graph): void {
  if (g.planning.confirmedBy !== "user") {
    throw new WorkflowError(
      "Plan confirmation gate not satisfied: show the plan to the user, ask for approval, then call confirm_gate('plan').",
    );
  }
}

/**
 * Order gate (main chain): all previous steps WITHOUT a parent must be done or
 * skipped. Substeps do not take part in the chain.
 */
function checkPredecessors(g: Graph, stepId: string): void {
  const chain = g.steps.filter((s) => !s.parent);
  const idx = chain.findIndex((s) => s.id === stepId);
  const open = chain.slice(0, idx).filter((s) => s.status !== "done" && s.status !== "skipped");
  if (open.length > 0) {
    throw new WorkflowError(
      `Order gate not satisfied: previous steps are not closed (${open.map((s) => `${s.id}=${s.status}`).join(", ")}). One step at a time.`,
    );
  }
}

/** Pending gate: while a step is proposed (awaiting approval), no new activations. */
function checkNoProposed(g: Graph): void {
  const p = g.steps.find((s) => s.status === "proposed");
  if (p) {
    throw new WorkflowError(
      `Step ${p.id} is "proposed" and awaits approval: show the results to the user, then call confirm_gate("${p.id}") or complete_step("${p.id}", ...).`,
    );
  }
}

/** A step cannot be closed (proposed/skipped) while it has open substeps. */
function checkChildrenClosed(g: Graph, stepId: string): void {
  const open = g.steps.filter((s) => s.parent === stepId && s.status !== "done" && s.status !== "skipped");
  if (open.length > 0) {
    throw new WorkflowError(
      `Step ${stepId} has open substeps (${open.map((s) => `${s.id}=${s.status}`).join(", ")}): close them first with complete_step(id, ...) or save them (update_step status="skipped").`,
    );
  }
}

function assertIntegrity(g: Graph): void {
  const ids = new Set<string>();
  g.steps.forEach((s, i) => {
    if (ids.has(s.id)) throw new WorkflowError(`Duplicate step id: ${s.id}`);
    ids.add(s.id);
    if (s.parent) {
      const pi = g.steps.findIndex((p) => p.id === s.parent);
      if (pi < 0) throw new WorkflowError(`Substep ${s.id} references a missing parent: ${s.parent}.`);
      if (pi > i) throw new WorkflowError(`Substep ${s.id}: its parent ${s.parent} must come before it in the list.`);
    }
  });
  // "One at a time" per branch: at most one active step per parent
  // (the active branch is a path, e.g. s2 active + s2a active is valid).
  const activesByParent = new Map<string, string[]>();
  for (const s of g.steps) {
    if (s.status !== "active") continue;
    const list = activesByParent.get(s.parent ?? "") ?? [];
    list.push(s.id);
    activesByParent.set(s.parent ?? "", list);
  }
  for (const [parent, list] of activesByParent) {
    if (list.length > 1) {
      throw new WorkflowError(
        `Integrity violation: more than one active step in the same branch (${list.join(", ")}${parent ? `, children of ${parent}` : ""}). One at a time.`,
      );
    }
  }
  if (g.steps.filter((s) => s.status === "proposed").length > 1) {
    throw new WorkflowError("Integrity violation: more than one proposed step");
  }
}

// --- Operations ----------------------------------------------------------------

export function setPlanning(
  g: Graph,
  patch: { purpose?: string; approach?: string; decisions?: Decision[]; mcpServers?: McpUsed[] },
): void {
  assertNotClosed(g);
  if (patch.purpose !== undefined) g.planning.purpose = patch.purpose;
  if (patch.approach !== undefined) g.planning.approach = patch.approach;
  if (patch.decisions !== undefined) g.planning.decisions = patch.decisions;
  if (patch.mcpServers !== undefined) g.planning.mcpServers = patch.mcpServers;
}

/** Normalize a step's skill list: no empty entries, no duplicates. */
function normalizeSkills(skills: string[]): string[] {
  const out: string[] = [];
  for (const raw of skills) {
    const s = raw.trim();
    if (s === "") throw new WorkflowError('A step skill has an empty name: pass the skill name (e.g. "tdd").');
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * Add a step (or a substep, when `parentId` is given).
 * The parent must exist and must not be closed yet (pending/active/blocked).
 * `skills` are the names of the skills to load while working on the step.
 */
export function addStep(g: Graph, title: string, parentId?: string, skills: string[] = []): Step {
  assertNotClosed(g);
  if (parentId !== undefined) {
    const p = g.steps.find((s) => s.id === parentId);
    if (!p) {
      throw new WorkflowError(
        `Parent "${parentId}" does not exist. Available steps: ${g.steps.map((s) => s.id).join(", ") || "(none)"}.`,
      );
    }
    if (p.status === "done" || p.status === "proposed" || p.status === "skipped") {
      throw new WorkflowError(
        `Parent ${p.id} is "${p.status}": substeps can only be added to open steps (pending/active/blocked).`,
      );
    }
  }
  const step: Step = {
    id: parentId !== undefined ? childStepId(g, parentId) : nextStepId(g),
    ...(parentId !== undefined ? { parent: parentId } : {}),
    title,
    status: "pending",
    gate: { confirmedBy: null, confirmedAt: null },
    notes: { what: "", why: "", complications: "" },
    skills: normalizeSkills(skills),
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  g.steps.push(step);
  assertIntegrity(g);
  return step;
}

/**
 * Add several steps in a single write (ids assigned in order, like add_step).
 * `parent` creates a substep. Validation happens before any mutation: all pass
 * or none do (the graph write is atomic anyway).
 */
export function addSteps(
  g: Graph,
  items: Array<{ title: string; parent?: string; skills?: string[] }>,
): Step[] {
  assertNotClosed(g);
  if (items.length === 0) throw new WorkflowError("add_steps requires at least one step.");
  const known = new Set(g.steps.map((s) => s.id));
  for (const [i, it] of items.entries()) {
    if (it.title.trim() === "") throw new WorkflowError(`Step #${i + 1}: the title is empty.`);
    if (it.parent !== undefined && !known.has(it.parent)) {
      throw new WorkflowError(
        `Step #${i + 1} ("${it.title}"): parent "${it.parent}" does not exist. Available ids: ${[...known].join(", ") || "(none)"}.`,
      );
    }
  }
  const added: Step[] = [];
  for (const it of items) added.push(addStep(g, it.title, it.parent, it.skills ?? []));
  return added;
}

export function updateStep(g: Graph, id: string, patch: { title?: string; notes?: Partial<Notes>; skills?: string[] }): void {
  assertNotClosed(g);
  const step = findStep(g, id);
  if (patch.title !== undefined) step.title = patch.title;
  if (patch.notes) step.notes = { ...step.notes, ...patch.notes };
  if (patch.skills !== undefined) step.skills = normalizeSkills(patch.skills);
  step.updatedAt = nowIso();
}

/** Change state according to the state machine, applying activation gates. */
export function transition(g: Graph, id: string, to: StepStatus, notes?: Partial<Notes>): void {
  assertNotClosed(g);
  const step = findStep(g, id);
  if (step.status === to) throw new WorkflowError(`Step ${id} is already "${to}".`);
  const allowed = TRANSITIONS[step.status];
  if (!allowed.includes(to)) {
    throw new WorkflowError(
      `Illegal transition ${step.status} -> ${to} for ${id}. Allowed: ${allowed.join(", ") || "(none, terminal state)"}.`,
    );
  }
  if (to === "active") {
    checkPlanGate(g);
    checkNoProposed(g);
    if (step.parent) {
      // Substep: work only inside the active parent (open branch).
      const parent = g.steps.find((s) => s.id === step.parent);
      if (!parent || parent.status !== "active") {
        throw new WorkflowError(
          `Substep ${id} activates only with its parent "${step.parent}" active: first update_step("${step.parent}", status="active").`,
        );
      }
    } else {
      checkPredecessors(g, id);
    }
  }
  if (to === "proposed" || to === "skipped") checkChildrenClosed(g, id);
  step.status = to;
  if (notes) step.notes = { ...step.notes, ...notes };
  step.updatedAt = nowIso();
  assertIntegrity(g);
}

/** Plan confirmation: only possible with a non-empty purpose and if not already confirmed. */
export function confirmPlan(g: Graph): void {
  assertNotClosed(g);
  if (g.planning.purpose.trim() === "") {
    throw new WorkflowError("Cannot confirm an empty plan: first call set_planning with a purpose.");
  }
  if (g.planning.confirmedBy === "user") throw new WorkflowError("The plan is already confirmed.");
  g.planning.confirmedBy = "user";
  g.planning.confirmedAt = nowIso();
}

/** Confirm a proposed step: call only after explicit approval from the user. */
export function confirmStep(g: Graph, id: string): void {
  assertNotClosed(g);
  const step = findStep(g, id);
  if (step.status !== "proposed") {
    throw new WorkflowError(`Step ${id} is "${step.status}", not "proposed": there is nothing to confirm.`);
  }
  step.status = "done";
  step.gate = { confirmedBy: "user", confirmedAt: nowIso() };
  step.updatedAt = nowIso();
  assertIntegrity(g);
}

/**
 * Close a step in a single call: pending/active -> done (auto-activates), or
 * proposed -> done. Call it only AFTER explicit approval from the user.
 * Applies the same gates (plan, order, branch, closed children).
 */
export function completeStep(g: Graph, id: string, notes: Partial<Notes>): void {
  assertNotClosed(g);
  const step = findStep(g, id);
  if (step.status === "done") throw new WorkflowError(`Step ${id} is already "done".`);
  if (step.status === "skipped") {
    throw new WorkflowError(`Step ${id} is "skipped": reopen it with update_step("${id}", status="active") if you need to work on it.`);
  }
  if (step.status === "blocked") {
    throw new WorkflowError(
      `Step ${id} is "blocked": resolve the blocker, bring it back to active with update_step("${id}", status="active"), then call complete_step.`,
    );
  }
  if (step.status === "pending") transition(g, id, "active");
  if (step.status === "active") checkChildrenClosed(g, id);
  step.notes = { ...step.notes, ...notes };
  step.status = "done";
  step.gate = { confirmedBy: "user", confirmedAt: nowIso() };
  step.updatedAt = nowIso();
  assertIntegrity(g);
}

/** Close the project: all steps must be done or skipped. */
export function closeProject(g: Graph, summary: string, verification: string): void {
  if (g.done) throw new WorkflowError("The project is already closed.");
  const open = g.steps.filter((s) => s.status !== "done" && s.status !== "skipped");
  if (open.length > 0) {
    throw new WorkflowError(
      `Cannot close: open steps (${open.map((s) => `${s.id}=${s.status}`).join(", ")}).`,
    );
  }
  g.done = { summary, verification, at: nowIso() };
  g.archive.push({
    task: g.meta.project,
    summary: `${g.planning.purpose || "(no purpose)"} - ${summary}`,
    at: nowIso(),
  });
}

/** Reopen a closed graph (D14): the closure goes to reopenHistory and the graph becomes editable again. */
export function reopenProject(g: Graph): void {
  if (!g.done) throw new WorkflowError("The graph is already open: nothing to reopen.");
  g.reopenHistory = [...(g.reopenHistory ?? []), { at: g.done.at, summary: g.done.summary, verification: g.done.verification }];
  g.done = null;
}

// --- Next action (the one and only next action) --------------------------------

export interface NextAction {
  action:
    | "set_planning"
    | "confirm_plan"
    | "add_steps"
    | "activate_step"
    | "work"
    | "ask_confirmation"
    | "unblock"
    | "close_project"
    | "closed";
  message: string;
}

/**
 * Compute the single next action consistent with the graph state.
 * Priority: proposed (blocking approval) -> work in the active branch -> blocked
 * -> main chain (pending top-level) -> closure.
 */
function skillHint(s: Step): string {
  return s.skills.length > 0 ? ` Before starting, load the declared skills: ${s.skills.join(", ")} (skill tool).` : "";
}

export function nextAction(g: Graph): NextAction {
  if (g.done) {
    return {
      action: "closed",
      message: "Project closed (read-only). For a new task create a new graph; to modify this one, reopen_project.",
    };
  }
  const proposed = g.steps.find((s) => s.status === "proposed");
  if (proposed) {
    return {
      action: "ask_confirmation",
      message: `Step ${proposed.id} is "proposed": show the results to the user and ask for approval; after approval call confirm_gate("${proposed.id}") or complete_step("${proposed.id}", ...).`,
    };
  }
  // The "work point" is the active step with no active children (the branch leaf).
  const work = g.steps.find(
    (s) => s.status === "active" && !g.steps.some((c) => c.parent === s.id && c.status === "active"),
  );
  if (work) {
    const openChildren = g.steps.filter((s) => s.parent === work.id && s.status !== "done" && s.status !== "skipped");
    if (openChildren.length > 0) {
      return {
        action: "work",
        message:
          `Work on step ${work.id} ("${work.title}") - open substeps: ${openChildren.map((s) => `${s.id}=${s.status}`).join(", ")}.${skillHint(work)} ` +
          `Activate them one at a time (update_step(id, status="active")) and close them with complete_step(id, what, why, complications).`,
      };
    }
    return {
      action: "work",
      message:
        `Work on step ${work.id} ("${work.title}").${skillHint(work)} At the end show the results to the user and, after their approval, call complete_step("${work.id}", what, why, complications).`,
    };
  }
  const blocked = g.steps.find((s) => s.status === "blocked");
  if (blocked) {
    return {
      action: "unblock",
      message: `Step ${blocked.id} is blocked: resolve the blocker (then bring it back to active) or save it.`,
    };
  }
  const nextTop = g.steps.find((s) => !s.parent && s.status === "pending");
  if (nextTop) {
    if (g.planning.confirmedBy !== "user") {
      return { action: "confirm_plan", message: "Ask the user to confirm the plan, then call confirm_gate('plan')." };
    }
    return { action: "activate_step", message: `Activate step ${nextTop.id} ("${nextTop.title}") with update_step(status="active").${skillHint(nextTop)} Then work and close with complete_step("${nextTop.id}", what, why, complications).` };
  }
  if (g.steps.length === 0) {
    if (g.planning.confirmedBy === "user") {
      return {
        action: "add_steps",
        message: "Plan confirmed, no steps: create all steps in a single call with add_steps([{title}, ...]).",
      };
    }
    return {
      action: "set_planning",
      message: "No steps: define the plan with set_planning, ask the user for approval, then confirm_gate('plan') and create the steps in one shot with add_steps.",
    };
  }
  return { action: "close_project", message: "All steps are closed: call close_project with summary and verification." };
}
