import type { Decision, GateActor, GateMode, Graph, McpUsed, Notes, Step, StepStatus } from "./schema.js";

/**
 * Working rules: structural rules are always enforced; approval gates (plan
 * confirmation and step completion) are auto by default and blocking only for
 * targets the user explicitly switched with set_gate_mode.
 *
 * Pure functions over the graph: persistence is the store's responsibility.
 * Every violation raises a WorkflowError with an instruction message ready to
 * be returned as the MCP tool response.
 */

export class WorkflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowError";
  }
}

const TRANSITIONS: Record<StepStatus, StepStatus[]> = {
  pending: ["blocked", "skipped"],
  active: ["blocked", "skipped"],
  blocked: ["active", "skipped"],
  skipped: ["active"],
  done: [],
};

function nowIso(): string {
  return new Date().toISOString();
}

export function nextStepId(g: Graph): string {
  let n = g.steps.length + 1;
  while (g.steps.some((s) => s.id === `s${n}`)) n++;
  return `s${n}`;
}

/** Bijective base-26 letters: 0 -> a, 25 -> z, 26 -> aa, 27 -> ab, ... */
function lettersFor(n: number): string {
  let out = "";
  let x = n + 1;
  while (x > 0) {
    x--;
    out = String.fromCharCode(97 + (x % 26)) + out;
    x = Math.floor(x / 26);
  }
  return out;
}

/** Id of a substep: alphabetical suffix on the parent (s2 -> s2a, s2b, ..., s2aa). */
function childStepId(g: Graph, parentId: string): string {
  const used = new Set(g.steps.map((s) => s.id));
  for (let gen = 0; gen < 26 * 27; gen++) {
    const id = `${parentId}${lettersFor(gen)}`;
    if (!used.has(id)) return id;
  }
  throw new WorkflowError(`Too many substeps under ${parentId}: generate an id manually.`);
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

// --- Gate modes -----------------------------------------------------------------

export function planGateMode(g: Graph): GateMode {
  return g.gateModes?.plan ?? "auto";
}

export function stepsGateMode(g: Graph): GateMode {
  return g.gateModes?.steps ?? "auto";
}

export function stepGateMode(g: Graph, id: string): GateMode {
  return g.gateModes?.overrides?.[id] ?? g.gateModes?.steps ?? "auto";
}

/** Compact human-readable summary: plan=auto, steps=auto (overrides: s2=blocking). */
export function gateModesSummary(g: Graph): string {
  const base = `plan=${planGateMode(g)}, steps=${stepsGateMode(g)}`;
  const overrides = Object.entries(g.gateModes?.overrides ?? {});
  if (overrides.length === 0) return base;
  return `${base} (overrides: ${overrides.map(([id, mode]) => `${id}=${mode}`).join(", ")})`;
}

// --- Structural gates -------------------------------------------------------------

/** Plan gate: plan must be confirmed (by the agent in auto mode, by the user in blocking mode). */
function checkPlanGate(g: Graph): void {
  if (g.planning.confirmedBy !== null) return;
  if (planGateMode(g) === "blocking") {
    throw new WorkflowError(
      "Plan confirmation gate not satisfied: show the plan to the user, wait for their explicit approval, then call confirm_gate('plan').",
    );
  }
  throw new WorkflowError(
    "Plan confirmation gate not satisfied: call confirm_gate('plan') (auto mode: do not wait for the user).",
  );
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

/** One at a time per branch: no other active sibling (same parent or top-level). */
function checkActiveSibling(g: Graph, step: Step): void {
  const active = g.steps.find(
    (s) => s.id !== step.id && s.status === "active" && (s.parent ?? "") === (step.parent ?? ""),
  );
  if (active) {
    throw new WorkflowError(
      `One step at a time: ${active.id} is already active in this branch. Complete it before starting ${step.id}.`,
    );
  }
}

/** A step cannot be closed (skipped) while it has open substeps. */
function checkChildrenClosed(g: Graph, stepId: string): void {
  const open = g.steps.filter((s) => s.parent === stepId && s.status !== "done" && s.status !== "skipped");
  if (open.length > 0) {
    throw new WorkflowError(
      `Step ${stepId} has open substeps (${open.map((s) => `${s.id}=${s.status}`).join(", ")}): close them first with complete_step(id, ...) or save them with update_step(id, status="skipped").`,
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
      const parent = g.steps[pi];
      if (s.status === "active" && parent.status !== "active") {
        throw new WorkflowError(
          `Integrity violation: substep ${s.id} is active while its parent ${parent.id} is "${parent.status}". Parents and active substeps must stay in sync.`,
        );
      }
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
}

// --- Step starting + automatic chain ------------------------------------------------

/**
 * Confirm/start a step: the only pending -> active path. Sets the step start
 * gate when missing and applies all structural gates.
 */
function startStep(g: Graph, id: string, actor: GateActor): Step {
  assertNotClosed(g);
  const step = findStep(g, id);
  if (step.status === "active") throw new WorkflowError(`Step ${id} is already active.`);
  if (step.status === "done") throw new WorkflowError(`Step ${id} is already done.`);
  checkPlanGate(g);
  if (step.parent) {
    // Substep: work only inside the active parent (open branch).
    const parent = g.steps.find((s) => s.id === step.parent);
    if (!parent || parent.status !== "active") {
      throw new WorkflowError(
        `Substep ${id} starts only with its parent "${step.parent}" active: first confirm_gate("${step.parent}") (or update_step blocked -> active).`,
      );
    }
  } else {
    checkPredecessors(g, id);
  }
  checkActiveSibling(g, step);
  if (!step.startGate || !step.startGate.confirmedBy) {
    step.startGate = { confirmedBy: actor, confirmedAt: nowIso() };
  }
  step.status = "active";
  step.updatedAt = nowIso();
  assertIntegrity(g);
  return step;
}

/**
 * Auto-confirm/start the next actionable step after plan confirmation, step
 * creation or complete_step. Walks down: starts the next top-level pending
 * step, or the next pending child of the active leaf. Structural gates decide
 * whether starting is possible (silently stops when it is not).
 */
function autoAdvance(g: Graph): void {
  if (g.done || g.planning.confirmedBy === null) return;
  for (let guard = 0; guard < 100; guard++) {
    const active = g.steps.filter((s) => s.status === "active");
    const leaf = active.find((a) => !g.steps.some((c) => c.parent === a.id && c.status === "active"));
    let target: Step | undefined;
    if (leaf) {
      target = g.steps.find((c) => c.parent === leaf.id && c.status === "pending");
      if (!target) return;
    } else if (active.length === 0) {
      const chain = g.steps.filter((s) => !s.parent);
      for (const s of chain) {
        if (s.status === "pending") {
          target = s;
          break;
        }
        if (s.status !== "done" && s.status !== "skipped") break;
      }
      if (!target) return;
    } else {
      return;
    }
    if (target.parent) {
      const parent = g.steps.find((s) => s.id === target!.parent);
      if (!parent || parent.status !== "active") return;
    } else {
      const chain = g.steps.filter((s) => !s.parent);
      const idx = chain.findIndex((s) => s.id === target!.id);
      const open = chain.slice(0, idx).filter((s) => s.status !== "done" && s.status !== "skipped");
      if (open.length > 0) return;
    }
    if (!target.startGate || !target.startGate.confirmedBy) {
      target.startGate = { confirmedBy: "agent", confirmedAt: nowIso() };
    }
    target.status = "active";
    target.updatedAt = nowIso();
    assertIntegrity(g);
  }
}

// --- Operations ----------------------------------------------------------------

/**
 * Update the planning section. If planning content actually changes after the
 * plan was confirmed, the plan confirmation is invalidated (must be reconfirmed).
 * Returns true when the confirmation was reset.
 */
export function setPlanning(
  g: Graph,
  patch: { purpose?: string; approach?: string; decisions?: Decision[]; mcpServers?: McpUsed[] },
): boolean {
  assertNotClosed(g);
  const snapshot = (): string =>
    JSON.stringify({
      purpose: g.planning.purpose,
      approach: g.planning.approach,
      decisions: g.planning.decisions,
      mcpServers: g.planning.mcpServers,
    });
  const before = snapshot();
  if (patch.purpose !== undefined) g.planning.purpose = patch.purpose;
  if (patch.approach !== undefined) g.planning.approach = patch.approach;
  if (patch.decisions !== undefined) g.planning.decisions = patch.decisions;
  if (patch.mcpServers !== undefined) g.planning.mcpServers = patch.mcpServers;
  const changed = snapshot() !== before;
  if (changed && g.planning.confirmedBy !== null) {
    g.planning.confirmedBy = null;
    g.planning.confirmedAt = null;
    return true;
  }
  return false;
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

function addStepRaw(g: Graph, title: string, parentId: string | undefined, skills: string[]): Step {
  const cleanTitle = title.trim();
  if (cleanTitle === "") throw new WorkflowError("A step title cannot be empty.");
  if (parentId !== undefined) {
    const p = g.steps.find((s) => s.id === parentId);
    if (!p) {
      throw new WorkflowError(
        `Parent "${parentId}" does not exist. Available steps: ${g.steps.map((s) => s.id).join(", ") || "(none)"}.`,
      );
    }
    if (p.status === "done" || p.status === "skipped") {
      throw new WorkflowError(
        `Parent ${p.id} is "${p.status}": substeps can only be added to open steps (pending/active/blocked).`,
      );
    }
  }
  const step: Step = {
    id: parentId !== undefined ? childStepId(g, parentId) : nextStepId(g),
    ...(parentId !== undefined ? { parent: parentId } : {}),
    title: cleanTitle,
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
 * Add a step (or a substep, when `parentId` is given). The plan must be
 * confirmed. The parent must exist and must not be closed.
 */
export function addStep(g: Graph, title: string, parentId?: string, skills: string[] = []): Step {
  assertNotClosed(g);
  checkPlanGate(g);
  const step = addStepRaw(g, title, parentId, skills);
  autoAdvance(g);
  return step;
}

/**
 * Add several steps in a single write (ids assigned in order, like add_step).
 * All inputs are validated before any mutation: all pass or none do.
 */
export function addSteps(
  g: Graph,
  items: Array<{ title: string; parent?: string; skills?: string[] }>,
): Step[] {
  assertNotClosed(g);
  checkPlanGate(g);
  if (items.length === 0) throw new WorkflowError("add_steps requires at least one step.");
  const prepared = items.map((it, i) => {
    if (it.title.trim() === "") throw new WorkflowError(`Step #${i + 1}: the title is empty.`);
    return { title: it.title.trim(), parent: it.parent, skills: normalizeSkills(it.skills ?? []) };
  });
  // Validate the whole batch on a clone first: parents may reference steps
  // created earlier in the same call, and nothing is mutated if any item fails.
  const probe = structuredClone(g);
  for (const it of prepared) addStepRaw(probe, it.title, it.parent, it.skills);
  const added: Step[] = [];
  for (const it of prepared) added.push(addStepRaw(g, it.title, it.parent, it.skills));
  autoAdvance(g);
  return added;
}

export function updateStep(g: Graph, id: string, patch: { title?: string; notes?: Partial<Notes>; skills?: string[] }): void {
  assertNotClosed(g);
  const step = findStep(g, id);
  if (patch.title !== undefined) {
    const cleanTitle = patch.title.trim();
    if (cleanTitle === "") throw new WorkflowError("A step title cannot be empty.");
    step.title = cleanTitle;
  }
  if (patch.notes) step.notes = { ...step.notes, ...patch.notes };
  if (patch.skills !== undefined) step.skills = normalizeSkills(patch.skills);
  step.updatedAt = nowIso();
}

/**
 * Change state via update_step: blocked/skipped/active transitions only.
 * Pending steps start exclusively through confirm_gate(id); closing a step
 * goes through complete_step.
 */
export function transition(g: Graph, id: string, to: StepStatus, notes?: Partial<Notes>): void {
  assertNotClosed(g);
  const step = findStep(g, id);
  if (step.status === to) throw new WorkflowError(`Step ${id} is already "${to}".`);
  if (to === "done") {
    throw new WorkflowError(`Closing a step goes through complete_step("${id}", what, why, complications), not update_step.`);
  }
  if (to === "active" && step.status === "pending") {
    throw new WorkflowError(
      `Step ${id} is pending: start it with confirm_gate("${id}") (the step gate is the only way to start a pending step).`,
    );
  }
  const allowed = TRANSITIONS[step.status];
  if (!allowed.includes(to)) {
    throw new WorkflowError(
      `Illegal transition ${step.status} -> ${to} for ${id}. Allowed: ${allowed.join(", ") || "(none, terminal state)"}.`,
    );
  }
  if (to === "active") {
    if (!step.startGate || !step.startGate.confirmedBy) {
      throw new WorkflowError(`Step ${id} has no start confirmation: start it with confirm_gate("${id}").`);
    }
    startStep(g, id, step.startGate.confirmedBy);
    if (notes) step.notes = { ...step.notes, ...notes };
    autoAdvance(g);
    return;
  }
  if (to === "skipped") checkChildrenClosed(g, id);
  if (to === "blocked") {
    const activeChild = g.steps.find((s) => s.parent === id && s.status === "active");
    if (activeChild) {
      throw new WorkflowError(
        `Step ${id} has an active substep (${activeChild.id}): complete or skip it before blocking ${id}.`,
      );
    }
  }
  step.status = to;
  if (notes) step.notes = { ...step.notes, ...notes };
  step.updatedAt = nowIso();
  assertIntegrity(g);
}

/** Plan confirmation: non-empty purpose required; actor depends on the plan gate mode. */
export function confirmPlan(g: Graph): void {
  assertNotClosed(g);
  if (g.planning.purpose.trim() === "") {
    throw new WorkflowError("Cannot confirm an empty plan: first call set_planning with a purpose.");
  }
  if (g.planning.confirmedBy !== null) throw new WorkflowError("The plan is already confirmed.");
  g.planning.confirmedBy = planGateMode(g) === "blocking" ? "user" : "agent";
  g.planning.confirmedAt = nowIso();
  autoAdvance(g);
}

/** Confirm a step's start gate and start it (pending/blocked/skipped -> active). */
export function confirmStep(g: Graph, id: string): void {
  startStep(g, id, "agent");
  autoAdvance(g);
}

/** Set gate mode for plan, all targets, or a list of step ids. */
export function setGateMode(g: Graph, target: "plan" | "all" | string[], mode: GateMode): void {
  assertNotClosed(g);
  const gm = g.gateModes ?? (g.gateModes = {});
  if (target === "plan") {
    gm.plan = mode;
    return;
  }
  if (target === "all") {
    gm.plan = mode;
    gm.steps = mode;
    gm.overrides = {};
    return;
  }
  if (!Array.isArray(target) || target.length === 0) {
    throw new WorkflowError("set_gate_mode: target must be 'plan', 'all', or a non-empty list of step ids.");
  }
  for (const id of target) findStep(g, id);
  const overrides: Record<string, GateMode> = {};
  for (const [id, value] of Object.entries(gm.overrides ?? {})) {
    if (g.steps.some((s) => s.id === id)) overrides[id] = value;
  }
  const base = gm.steps ?? "auto";
  for (const id of target) {
    if (mode === base) delete overrides[id];
    else overrides[id] = mode;
  }
  gm.overrides = overrides;
}

/**
 * Close a step in a single call: active -> done. Requires the plan and all
 * closed-children structural rules; records notes and the completion gate
 * (confirmedBy "user" when the step gate mode is blocking, else "agent").
 * Then auto-starts the next actionable step.
 */
export function completeStep(g: Graph, id: string, notes: Partial<Notes>): void {
  assertNotClosed(g);
  const step = findStep(g, id);
  if (step.status === "done") throw new WorkflowError(`Step ${id} is already "done".`);
  if (step.status === "skipped") {
    throw new WorkflowError(`Step ${id} is "skipped": reopen it with confirm_gate("${id}") if you need to work on it.`);
  }
  if (step.status === "blocked") {
    throw new WorkflowError(
      `Step ${id} is "blocked": resolve the blocker, bring it back to active with ${step.startGate?.confirmedBy ? `update_step("${id}", status="active")` : `confirm_gate("${id}")`}, then call complete_step.`,
    );
  }
  if (step.status === "pending") {
    throw new WorkflowError(
      `Step ${id} is "pending": start it first with confirm_gate("${id}") before calling complete_step.`,
    );
  }
  checkPlanGate(g);
  checkChildrenClosed(g, id);
  const actor: GateActor = stepGateMode(g, id) === "blocking" ? "user" : "agent";
  step.notes = { ...step.notes, ...notes };
  step.status = "done";
  step.gate = { confirmedBy: actor, confirmedAt: nowIso() };
  step.updatedAt = nowIso();
  assertIntegrity(g);
  autoAdvance(g);
}

/** Close the project: the plan must be confirmed and all steps done or skipped. */
export function closeProject(g: Graph, summary: string, verification: string): void {
  if (g.done) throw new WorkflowError("The project is already closed.");
  checkPlanGate(g);
  const open = g.steps.filter((s) => s.status !== "done" && s.status !== "skipped");
  if (open.length > 0) {
    throw new WorkflowError(
      `Cannot close: open steps (${open.map((s) => `${s.id}=${s.status}`).join(", ")}).`,
    );
  }
  const cleanSummary = summary.trim();
  const cleanVerification = verification.trim();
  if (cleanSummary === "") throw new WorkflowError("close_project: summary cannot be empty.");
  if (cleanVerification === "") throw new WorkflowError("close_project: verification cannot be empty.");
  g.done = { summary: cleanSummary, verification: cleanVerification, at: nowIso() };
  g.archive.push({
    task: g.meta.project,
    summary: `${g.planning.purpose || "(no purpose)"} - ${cleanSummary}`,
    at: nowIso(),
  });
}

/** Reopen a closed graph: the closure goes to reopenHistory and the graph becomes editable again. */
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
    | "confirm_step"
    | "work"
    | "unblock"
    | "close_project"
    | "closed";
  /** Step the next action refers to, when there is one (used by the web UI). */
  stepId?: string;
  message: string;
}

function skillHint(s: Step): string {
  return s.skills.length > 0 ? ` Before starting, load the declared skills: ${s.skills.join(", ")} (skill tool).` : "";
}

function completionHint(g: Graph, s: Step): string {
  if (stepGateMode(g, s.id) === "blocking") {
    return ` Gate mode for step ${s.id} is blocking: show the results to the user and wait for their EXPLICIT approval BEFORE calling complete_step.`;
  }
  return " Gate mode is auto: call complete_step directly after verifying the work; do not wait for the user.";
}

/** Compute the single next action consistent with the graph state. */
export function nextAction(g: Graph): NextAction {
  if (g.done) {
    return {
      action: "closed",
      message: "Project closed (read-only). For a new task create a new graph; to modify this one, reopen_project.",
    };
  }
  if (g.planning.confirmedBy === null) {
    if (g.planning.purpose.trim() === "") {
      return {
        action: "set_planning",
        message: "Define the plan with set_planning (purpose, approach, decisions, mcpServers), then confirm it with confirm_gate('plan').",
      };
    }
    if (planGateMode(g) === "blocking") {
      return {
        action: "confirm_plan",
        message: "Plan gate is blocking: show the plan to the user, wait for their EXPLICIT approval, then call confirm_gate('plan').",
      };
    }
    return {
      action: "confirm_plan",
      message: "Plan gate is auto: call confirm_gate('plan') directly; do not wait for the user.",
    };
  }
  // The "work point" is the active step with no active children (the branch leaf).
  const work = g.steps.find(
    (s) => s.status === "active" && !g.steps.some((c) => c.parent === s.id && c.status === "active"),
  );
  if (work) {
    const openChildren = g.steps.filter((s) => s.parent === work.id && s.status !== "done" && s.status !== "skipped");
    if (openChildren.length > 0) {
      const blockedChild = openChildren.find((s) => s.status === "blocked");
      if (blockedChild) {
        return {
          action: "unblock",
          stepId: blockedChild.id,
          message: `Substep ${blockedChild.id} ("${blockedChild.title}") under ${work.id} is blocked: resolve the blocker, then ${blockedChild.startGate?.confirmedBy ? `update_step("${blockedChild.id}", status="active")` : `confirm_gate("${blockedChild.id}")`} (or save it with update_step(id, status="skipped")).`,
        };
      }
      return {
        action: "work",
        stepId: work.id,
        message:
          `Work on step ${work.id} ("${work.title}") - open substeps: ${openChildren.map((s) => `${s.id}=${s.status}`).join(", ")}.${skillHint(work)} ` +
          `Handle substeps one at a time: confirm_gate(id) to start a pending one, complete_step(id, what, why, complications) to finish it.`,
      };
    }
    return {
      action: "work",
      stepId: work.id,
      message: `Work on step ${work.id} ("${work.title}").${skillHint(work)} At the end call complete_step("${work.id}", what, why, complications).${completionHint(g, work)}`,
    };
  }
  const blocked = g.steps.find((s) => s.status === "blocked");
  if (blocked) {
    return {
      action: "unblock",
      stepId: blocked.id,
      message: `Step ${blocked.id} is blocked: resolve the blocker, then ${blocked.startGate?.confirmedBy ? `update_step("${blocked.id}", status="active")` : `confirm_gate("${blocked.id}")`} (or save it with update_step(id, status="skipped")).`,
    };
  }
  const nextTop = g.steps.find((s) => !s.parent && s.status === "pending");
  if (nextTop) {
    return {
      action: "confirm_step",
      stepId: nextTop.id,
      message: `Confirm/start step ${nextTop.id} ("${nextTop.title}") with confirm_gate("${nextTop.id}").${skillHint(nextTop)} Then work and close it with complete_step("${nextTop.id}", what, why, complications).`,
    };
  }
  if (g.steps.length === 0) {
    return {
      action: "add_steps",
      message: "Plan confirmed, no steps: create all steps in a single call with add_steps([{title}, ...]).",
    };
  }
  const anyPending = g.steps.find((s) => s.status === "pending");
  if (anyPending) {
    return {
      action: "confirm_step",
      stepId: anyPending.id,
      message: `Confirm/start step ${anyPending.id} ("${anyPending.title}") with confirm_gate("${anyPending.id}").`,
    };
  }
  return { action: "close_project", message: "All steps are closed: call close_project with summary and verification." };
}
