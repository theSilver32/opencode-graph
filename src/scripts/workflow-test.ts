import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  deleteGraphRef,
  findGraph,
  initGraph,
  listGraphRefs,
  listProjects,
  namedGraphPath,
  parseGraph,
  readGraph,
  registerProject,
  resolveInitLocation,
  resolveProjectAnchor,
  resolveSelection,
  sanitizeGraphName,
  unregisterProject,
  writeGraph,
  type ProjectRef,
} from "../core/store.js";
import * as wf from "../core/workflow.js";
import { renderDigest } from "../core/digest.js";
import { renderPlanningMd } from "../core/planning-md.js";
import { declaredSkillsWarning, skillInstalled } from "../core/skills.js";
import { createEmptyGraph } from "../core/schema.js";
import { withFileLock } from "../core/lock.js";

const TMP_ROOT = path.join(os.tmpdir(), "opencode", "wf-test");
const PROJECT_DIR = path.join(TMP_ROOT, "test-proj");
process.env.XDG_CONFIG_HOME = path.join(TMP_ROOT, "xdg");
const XDG_REGISTRY = path.join(TMP_ROOT, "xdg", "opencode-graphs", "index.json");

let failures = 0;

function ok(label: string): void {
  console.log(`[ok] ${label}`);
}
function fail(label: string, detail?: string): void {
  failures++;
  console.error(`[FAIL] ${label}${detail ? ` -> ${detail}` : ""}`);
}
function check(label: string, cond: boolean, detail?: unknown): void {
  if (cond) ok(label);
  else fail(label, detail === undefined ? undefined : typeof detail === "string" ? detail : JSON.stringify(detail));
}
async function expectThrow(label: string, fn: () => unknown): Promise<void> {
  try {
    await fn();
    fail(`${label} (no exception thrown)`);
  } catch (e) {
    ok(`${label} -> ${e instanceof Error ? e.message : String(e)}`);
  }
}

function namedRef(name: string): ProjectRef {
  return { root: PROJECT_DIR, project: path.basename(PROJECT_DIR), graphPath: namedGraphPath(PROJECT_DIR, name) };
}

function stepOf(g: Awaited<ReturnType<typeof readGraph>>, id: string) {
  return g.steps.find((s) => s.id === id);
}

async function runTest(projectRef: ProjectRef): Promise<void> {
  await fs.mkdir(PROJECT_DIR, { recursive: true });
  await fs.mkdir(path.join(PROJECT_DIR, "sub"), { recursive: true });

  // --- Store: init + per-project resolution + anchor -----------------------------
  await initGraph(projectRef);
  ok(`init -> ${projectRef.graphPath}`);

  const fromSub = await findGraph(path.join(PROJECT_DIR, "sub"));
  check("findGraph from a subdirectory resolves the parent project", fromSub?.graphPath === projectRef.graphPath, fromSub);

  const gitProj = path.join(TMP_ROOT, "git-proj");
  await fs.mkdir(path.join(gitProj, ".git"), { recursive: true });
  await fs.mkdir(path.join(gitProj, "nested"), { recursive: true });
  check("resolveProjectAnchor prefers the git root", (await resolveProjectAnchor(path.join(gitProj, "nested"))) === gitProj);
  await expectThrow("resolveProjectAnchor refuses $HOME", () => resolveProjectAnchor(os.homedir()));
  check("XDG registry path is used", await fs.access(XDG_REGISTRY).then(() => true, () => false));

  // --- Workflow: plan + auto gates + auto-chain -----------------------------------
  await writeGraph(projectRef, (g) => wf.setPlanning(g, { purpose: "Gate flow test", approach: "sequential" }));
  let g = await readGraph(projectRef.graphPath);
  check("next_action before plan confirmation -> confirm_plan", wf.nextAction(g).action === "confirm_plan", wf.nextAction(g));
  await expectThrow("add_step before the plan is confirmed fails", () =>
    writeGraph(projectRef, (x) => wf.addStep(x, "Too early")),
  );
  await expectThrow("add_steps before the plan is confirmed fails", () =>
    writeGraph(projectRef, (x) => wf.addSteps(x, [{ title: "Too early" }])),
  );

  await writeGraph(projectRef, (x) => wf.confirmPlan(x));
  g = await readGraph(projectRef.graphPath);
  check("confirmPlan in auto mode records agent", g.planning.confirmedBy === "agent", g.planning);

  await writeGraph(projectRef, (x) =>
    wf.addSteps(x, [
      { title: "First step", skills: ["tdd", "grilling", "tdd"] },
      { title: "Second step" },
      { title: "Third step" },
    ]),
  );
  g = await readGraph(projectRef.graphPath);
  check(
    "add_steps: first step auto-starts, next two pending",
    g.steps.map((s) => `${s.id}=${s.status}`).join(",") === "s1=active,s2=pending,s3=pending",
    g.steps.map((s) => `${s.id}=${s.status}`),
  );
  check("add_steps normalized skills", (stepOf(g, "s1")?.skills ?? []).join(",") === "tdd,grilling", stepOf(g, "s1")?.skills);
  check("startGate recorded by agent", stepOf(g, "s1")?.startGate?.confirmedBy === "agent", stepOf(g, "s1")?.startGate);

  const naWork = wf.nextAction(g);
  check("next_action -> work on s1 with skills hint", naWork.action === "work" && naWork.message.includes("tdd, grilling"), naWork);
  check("next_action auto mode does not ask for approval", naWork.message.includes("do not wait for the user"), naWork);

  const md = renderDigest(g);
  check("digest shows gate modes", md.includes("Gates: plan=auto, steps=auto"), md.split("\n")[1]);
  check("digest shows plan gate confirmed by agent", md.includes("Plan gate: confirmed by agent") && md.includes("[mode: auto]"));
  check("digest shows step start gate", md.includes("[start: agent]"), md.split("\n").find((l) => l.includes("s1")));

  await expectThrow("complete_step on a pending step fails", () =>
    writeGraph(projectRef, (x) => wf.completeStep(x, "s2", { what: "skip" })),
  );
  await expectThrow("update_step cannot start a pending step", () =>
    writeGraph(projectRef, (x) => wf.transition(x, "s2", "active")),
  );
  await writeGraph(projectRef, (x) => wf.completeStep(x, "s1", { what: "Work completed", why: "test" }));
  g = await readGraph(projectRef.graphPath);
  const s1 = stepOf(g, "s1");
  check("complete_step: s1 done with agent gate and notes", s1?.status === "done" && s1?.gate.confirmedBy === "agent" && s1?.notes.what === "Work completed", s1);
  check("complete_step auto-starts s2", stepOf(g, "s2")?.status === "active" && stepOf(g, "s2")?.startGate?.confirmedBy === "agent");

  // Plan content edit invalidates confirmation; unchanged content does not.
  await writeGraph(projectRef, (x) => wf.setPlanning(x, { purpose: "Gate flow test" }));
  g = await readGraph(projectRef.graphPath);
  check("set_planning with unchanged content keeps the confirmation", g.planning.confirmedBy === "agent");
  await writeGraph(projectRef, (x) => wf.setPlanning(x, { approach: "changed approach" }));
  g = await readGraph(projectRef.graphPath);
  check("set_planning with changed content resets the plan gate", g.planning.confirmedBy === null && g.planning.confirmedAt === null, g.planning);
  check("next_action after plan reset -> confirm_plan", wf.nextAction(g).action === "confirm_plan", wf.nextAction(g));
  await expectThrow("add_step after plan reset fails", () => writeGraph(projectRef, (x) => wf.addStep(x, "After reset")));
  await expectThrow("complete_step after plan reset fails", () => writeGraph(projectRef, (x) => wf.completeStep(x, "s2", { what: "x" })));
  await writeGraph(projectRef, (x) => wf.confirmPlan(x));
  await writeGraph(projectRef, (x) => wf.completeStep(x, "s2", { what: "Second done" }));
  await writeGraph(projectRef, (x) => wf.completeStep(x, "s3", { what: "Third done" }));
  g = await readGraph(projectRef.graphPath);
  check("auto-chain completes all top-level steps", g.steps.every((s) => s.status === "done"), g.steps.map((s) => `${s.id}=${s.status}`));
  check("next_action all done -> close_project", wf.nextAction(g).action === "close_project", wf.nextAction(g));

  await writeGraph(projectRef, (x) => wf.closeProject(x, "Test completed", "Test script passed"));
  g = await readGraph(projectRef.graphPath);
  check("close_project -> done + archive", !!g.done && g.archive.length === 1, { done: !!g.done, archive: g.archive.length });
  check("next_action closed", wf.nextAction(g).action === "closed");
  await expectThrow("a closed graph is read-only", () => writeGraph(projectRef, (x) => wf.addStep(x, "after closing")));

  // --- Gate modes: plan/all/per-step overrides --------------------------------------
  const modeRef = namedRef("modes");
  await initGraph(modeRef);
  await writeGraph(modeRef, (g) => wf.setPlanning(g, { purpose: "Mode test", approach: "gates" }));
  await expectThrow("set_gate_mode with a missing step id fails", () =>
    writeGraph(modeRef, (g) => wf.setGateMode(g, ["nope"], "blocking")),
  );
  await writeGraph(modeRef, (g) => wf.setGateMode(g, "plan", "blocking"));
  g = await readGraph(modeRef.graphPath);
  check("set_gate_mode plan blocking reflected in next_action", wf.nextAction(g).action === "confirm_plan" && wf.nextAction(g).message.includes("EXPLICIT"), wf.nextAction(g));
  await writeGraph(modeRef, (g) => wf.confirmPlan(g));
  g = await readGraph(modeRef.graphPath);
  check("blocking plan confirmation records user", g.planning.confirmedBy === "user", g.planning);
  await writeGraph(modeRef, (g) => wf.addSteps(g, [{ title: "M1" }, { title: "M2" }, { title: "M3" }]));
  await writeGraph(modeRef, (g) => wf.setGateMode(g, "all", "blocking"));
  g = await readGraph(modeRef.graphPath);
  check('set_gate_mode all blocking sets plan + steps', g.gateModes?.plan === "blocking" && g.gateModes?.steps === "blocking", g.gateModes);
  check("blocking step next_action asks explicit approval", wf.nextAction(g).message.includes("s1") && wf.nextAction(g).message.includes("EXPLICIT") && wf.nextAction(g).message.includes("blocking"), wf.nextAction(g));
  await writeGraph(modeRef, (g) => wf.completeStep(g, "s1", { what: "M1 done" }));
  g = await readGraph(modeRef.graphPath);
  check("blocking step completion records user", stepOf(g, "s1")?.gate.confirmedBy === "user", stepOf(g, "s1")?.gate);
  await writeGraph(modeRef, (g) => wf.setGateMode(g, ["s2"], "auto"));
  g = await readGraph(modeRef.graphPath);
  check("per-step override recorded", g.gateModes?.overrides?.s2 === "auto", g.gateModes);
  await writeGraph(modeRef, (g) => wf.completeStep(g, "s2", { what: "M2 done" }));
  g = await readGraph(modeRef.graphPath);
  check("per-step auto override records agent", stepOf(g, "s2")?.gate.confirmedBy === "agent", stepOf(g, "s2")?.gate);
  await writeGraph(modeRef, (g) => wf.completeStep(g, "s3", { what: "M3 done" }));
  g = await readGraph(modeRef.graphPath);
  check("step without override inherits steps=blocking -> user", stepOf(g, "s3")?.gate.confirmedBy === "user", stepOf(g, "s3")?.gate);
  await writeGraph(modeRef, (g) => wf.setGateMode(g, ["s2"], "blocking"));
  g = await readGraph(modeRef.graphPath);
  check("override equal to the step base mode is pruned", Object.keys(g.gateModes?.overrides ?? {}).length === 0, g.gateModes);
  await writeGraph(modeRef, (g) => wf.setGateMode(g, "all", "auto"));
  g = await readGraph(modeRef.graphPath);
  check('set_gate_mode all auto clears overrides', g.gateModes?.plan === "auto" && g.gateModes?.steps === "auto" && Object.keys(g.gateModes?.overrides ?? {}).length === 0, g.gateModes);
  const mdModes = renderDigest(g);
  check("digest shows gate mode summary", mdModes.includes("Gates: plan=auto, steps=auto"));
  check("planning.md shows gate modes + gates", renderPlanningMd(g).includes("**Gate modes:**") && renderPlanningMd(g).includes("**Completion gate:**"));
  await deleteGraphRef(modeRef);

  // --- Substeps + structural rules + auto-chain on branches -------------------------
  const subRef = namedRef("substeps");
  await initGraph(subRef);
  await writeGraph(subRef, (g) => {
    wf.setPlanning(g, { purpose: "Substep test", approach: "branch" });
    wf.confirmPlan(g);
    wf.addSteps(g, [{ title: "Main" }, { title: "Next" }]);
  });
  let gs = await readGraph(subRef.graphPath);
  check("substep parent s1 auto-active, s2 pending", stepOf(gs, "s1")?.status === "active" && stepOf(gs, "s2")?.status === "pending");
  await writeGraph(subRef, (g) => {
    wf.addSteps(g, [
      { title: "Sub a", parent: "s1" },
      { title: "Sub b", parent: "s1" },
    ]);
    wf.addStep(g, "Grandchild", "s1a");
    wf.addStep(g, "Sub c", "s1");
  });
  gs = await readGraph(subRef.graphPath);
  check(
    "substep ids: s1a, s1b + grandchild s1aa",
    gs.steps.map((s) => s.id).join(",") === "s1,s2,s1a,s1b,s1aa,s1c",
    gs.steps.map((s) => s.id),
  );
  check(
    "auto-chain starts first child then grandchild (active leaf s1aa)",
    ["s1", "s1a", "s1aa"].every((id) => stepOf(gs, id)?.status === "active") &&
      ["s1b", "s1c", "s2"].every((id) => stepOf(gs, id)?.status === "pending"),
    gs.steps.map((s) => `${s.id}=${s.status}`),
  );
  await expectThrow("add_step with a missing parent", () => writeGraph(subRef, (x) => wf.addStep(x, "Orphan", "sx")));
  await expectThrow("two active steps in the same branch", () => writeGraph(subRef, (x) => wf.confirmStep(x, "s1b")));
  await expectThrow("skipped with open substeps", () => writeGraph(subRef, (x) => wf.transition(x, "s1", "skipped")));
  await expectThrow("blocking a parent with an active substep fails", () =>
    writeGraph(subRef, (x) => wf.transition(x, "s1", "blocked")),
  );
  await expectThrow("add_step rejects a whitespace-only title", () => writeGraph(subRef, (x) => wf.addStep(x, "   ")));
  const naLeaf = wf.nextAction(gs);
  check("next_action works on active leaf s1aa", naLeaf.action === "work" && naLeaf.message.includes("s1aa"), naLeaf);

  await writeGraph(subRef, (x) => wf.completeStep(x, "s1aa", { what: "Grandchild done" }));
  gs = await readGraph(subRef.graphPath);
  check("completing s1aa keeps s1a active, s1b pending", stepOf(gs, "s1a")?.status === "active" && stepOf(gs, "s1b")?.status === "pending", gs.steps.map((s) => `${s.id}=${s.status}`));
  await writeGraph(subRef, (x) => wf.completeStep(x, "s1a", { what: "Sub a done" }));
  gs = await readGraph(subRef.graphPath);
  check("completing sibling s1a auto-starts s1b", stepOf(gs, "s1b")?.status === "active", gs.steps.map((s) => `${s.id}=${s.status}`));
  await expectThrow("complete parent s1 with open substeps", () => writeGraph(subRef, (x) => wf.completeStep(x, "s1", { what: "too early" })));
  await writeGraph(subRef, (x) => wf.completeStep(x, "s1b", { what: "Sub b done" }));
  gs = await readGraph(subRef.graphPath);
  check("completing s1b auto-starts s1c", stepOf(gs, "s1c")?.status === "active", gs.steps.map((s) => `${s.id}=${s.status}`));
  await writeGraph(subRef, (x) => wf.completeStep(x, "s1c", { what: "Sub c done" }));
  await writeGraph(subRef, (x) => wf.completeStep(x, "s1", { what: "Main done" }));
  gs = await readGraph(subRef.graphPath);
  check("completing parent s1 auto-starts s2", stepOf(gs, "s2")?.status === "active", gs.steps.map((s) => `${s.id}=${s.status}`));

  // Blocked / skipped paths
  await writeGraph(subRef, (x) => wf.transition(x, "s2", "blocked"));
  gs = await readGraph(subRef.graphPath);
  const naBlocked = wf.nextAction(gs);
  check("next_action -> unblock", naBlocked.action === "unblock" && naBlocked.message.includes("s2"), naBlocked);
  await writeGraph(subRef, (x) => wf.transition(x, "s2", "active", { complications: "resolved" }));
  check("blocked -> active allowed with existing start gate", stepOf(await readGraph(subRef.graphPath), "s2")?.status === "active");
  await writeGraph(subRef, (x) => wf.transition(x, "s2", "skipped"));
  check("active -> skipped allowed", stepOf(await readGraph(subRef.graphPath), "s2")?.status === "skipped");
  await writeGraph(subRef, (x) => wf.transition(x, "s2", "active"));
  check("skipped -> active allowed with existing start gate", stepOf(await readGraph(subRef.graphPath), "s2")?.status === "active");
  await writeGraph(subRef, (x) => wf.completeStep(x, "s2", { what: "Next done" }));
  await expectThrow("close_project rejects an empty summary", () =>
    writeGraph(subRef, (x) => wf.closeProject(x, "   ", "workflow-test")),
  );
  await expectThrow("close_project rejects an empty verification", () =>
    writeGraph(subRef, (x) => wf.closeProject(x, "Substeps completed", "   ")),
  );
  await writeGraph(subRef, (x) => wf.closeProject(x, "  Substeps completed  ", " workflow-test "));
  const closedSub = await readGraph(subRef.graphPath);
  check(
    "close_project trims summary/verification",
    closedSub.done?.summary === "Substeps completed" && closedSub.done?.verification === "workflow-test",
    closedSub.done,
  );
  await deleteGraphRef(subRef);

  // Blocked substep is surfaced as the next action.
  const blockedChildRef = namedRef("blocked-child");
  await initGraph(blockedChildRef);
  await writeGraph(blockedChildRef, (g) => {
    wf.setPlanning(g, { purpose: "Blocked child test", approach: "branch" });
    wf.confirmPlan(g);
    wf.addStep(g, "Parent");
    wf.addStep(g, "Child", "s1");
  });
  await writeGraph(blockedChildRef, (g) => wf.transition(g, "s1a", "blocked"));
  const naBlockedChild = wf.nextAction(await readGraph(blockedChildRef.graphPath));
  check(
    "next_action surfaces a blocked substep -> unblock s1a",
    naBlockedChild.action === "unblock" && naBlockedChild.stepId === "s1a" && naBlockedChild.message.includes("s1a"),
    naBlockedChild,
  );
  await deleteGraphRef(blockedChildRef);

  // close_project requires a confirmed plan.
  const unconfirmedRef = namedRef("unconfirmed-close");
  await initGraph(unconfirmedRef);
  await writeGraph(unconfirmedRef, (g) => wf.setPlanning(g, { purpose: "Unconfirmed", approach: "x" }));
  await expectThrow("close_project rejects an unconfirmed plan", () =>
    writeGraph(unconfirmedRef, (g) => wf.closeProject(g, "s", "v")),
  );
  await deleteGraphRef(unconfirmedRef);

  // Pending -> blocked -> active requires confirm_gate (no start gate yet)
  const pendRef = namedRef("pending-block");
  await initGraph(pendRef);
  await writeGraph(pendRef, (g) => {
    wf.setPlanning(g, { purpose: "Pending block", approach: "x" });
    wf.confirmPlan(g);
    wf.addSteps(g, [{ title: "P1" }, { title: "P2" }]);
  });
  await writeGraph(pendRef, (g) => wf.transition(g, "s1", "skipped"));
  await writeGraph(pendRef, (g) => wf.transition(g, "s2", "blocked"));
  await expectThrow("pending->blocked->active without start gate requires confirm_gate", () =>
    writeGraph(pendRef, (g) => wf.transition(g, "s2", "active")),
  );
  await writeGraph(pendRef, (g) => wf.confirmStep(g, "s2"));
  check("confirm_gate(step) starts blocked step", stepOf(await readGraph(pendRef.graphPath), "s2")?.status === "active");
  await writeGraph(pendRef, (g) => wf.completeStep(g, "s2", { what: "P2 done" }));
  await writeGraph(pendRef, (g) => wf.addStep(g, "P3"));
  await writeGraph(pendRef, (g) => wf.transition(g, "s3", "skipped"));
  await expectThrow("complete_step on skipped step fails", () => writeGraph(pendRef, (g) => wf.completeStep(g, "s3", { what: "x" })));
  await writeGraph(pendRef, (g) => wf.confirmStep(g, "s3"));
  check("confirm_gate reopens a skipped step", stepOf(await readGraph(pendRef.graphPath), "s3")?.status === "active");
  await writeGraph(pendRef, (g) => wf.completeStep(g, "s3", { what: "P3 done" }));
  await deleteGraphRef(pendRef);

  // --- Multi-graph + reopen + delete ------------------------------------------------
  const slug = sanitizeGraphName("Part B");
  check("graph name sanitized -> part-b", slug === "part-b", slug);
  const namedPart: ProjectRef = namedRef("part-b");
  await initGraph(namedPart);
  ok(`named graph init -> ${namedPart.graphPath}`);

  const refs = await listGraphRefs(PROJECT_DIR);
  const expectedCount = refs.length;
  check("listGraphRefs sees all named graphs", expectedCount >= 2, refs.length);
  await expectThrow("ambiguous selection -> instruction error with the graph names", () => resolveSelection(refs));
  const picked = await resolveSelection(refs, "part-b");
  check('resolveSelection(id="part-b") -> named graph', picked.graphPath === namedPart.graphPath);
  await expectThrow("unknown graph id -> error with the list", () => resolveSelection(refs, "missing"));
  const auto = await resolveSelection([projectRef]);
  check("automatic selection with a single graph", auto.graphPath === projectRef.graphPath);

  await expectThrow("reopen on an open graph does not throw", () => writeGraph(namedPart, (x) => wf.reopenProject(x)));
  await writeGraph(projectRef, (x) => wf.reopenProject(x));
  g = await readGraph(projectRef.graphPath);
  check("reopen -> closure archived in reopenHistory", !g.done && g.reopenHistory?.length === 1 && g.reopenHistory[0].summary === "Test completed", { done: g.done, history: g.reopenHistory });
  await writeGraph(projectRef, (x) => wf.addStep(x, "After reopening"));
  g = await readGraph(projectRef.graphPath);
  check("reopen + add_step auto-starts s4 (plan still confirmed)", stepOf(g, "s4")?.status === "active", g.steps.map((s) => `${s.id}=${s.status}`));
  await writeGraph(projectRef, (x) => wf.completeStep(x, "s4", { what: "Reopened work done" }));
  await writeGraph(projectRef, (x) => wf.closeProject(x, "Re-closed after reopening", "workflow-test"));
  g = await readGraph(projectRef.graphPath);
  check("re-closing -> done + archive (2 entries) + reopen history", !!g.done && (g.reopenHistory?.length ?? 0) === 1 && g.archive.length === 2, { done: !!g.done, history: g.reopenHistory?.length, archive: g.archive.length });

  await deleteGraphRef(namedPart);
  let namedGone = false;
  try {
    await fs.access(namedPart.graphPath);
  } catch {
    namedGone = true;
  }
  const registryAfterDelete = await listProjects();
  check("deleteGraph -> graph file and registry entry removed", namedGone && !registryAfterDelete.some((p) => p.graphPath === namedPart.graphPath));

  // --- Legacy graph + add_steps upfront validation -----------------------------------
  const legacy = createEmptyGraph("legacy") as any;
  delete legacy.gateModes;
  legacy.steps.push({
    id: "s1",
    title: "Legacy proposed",
    status: "proposed",
    gate: { confirmedBy: null, confirmedAt: null },
    notes: { what: "", why: "", complications: "" },
    skills: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const parsedLegacy = parseGraph(JSON.stringify(legacy), "legacy.json");
  check("legacy proposed step normalized to active", parsedLegacy.steps[0]?.status === "active");
  check("legacy graph missing gateModes defaults to auto", wf.planGateMode(parsedLegacy) === "auto" && wf.stepsGateMode(parsedLegacy) === "auto");

  const fastRef = namedRef("fast");
  await initGraph(fastRef);
  await writeGraph(fastRef, (g) => wf.setPlanning(g, { purpose: "Validation test", approach: "batch" }));
  await writeGraph(fastRef, (g) => wf.confirmPlan(g));
  await expectThrow("add_steps with an empty list", () => writeGraph(fastRef, (g) => wf.addSteps(g, [])));
  await expectThrow("add_steps validates skills before mutating", () =>
    writeGraph(fastRef, (g) => wf.addSteps(g, [{ title: "Good" }, { title: "Bad", skills: ["  "] }])),
  );
  let gf = await readGraph(fastRef.graphPath);
  check("failed add_steps leaves no partial steps", gf.steps.length === 0, gf.steps.length);
  await writeGraph(fastRef, (g) => wf.addSteps(g, [{ title: "A", skills: ["tdd"] }, { title: "B" }]));
  await writeGraph(fastRef, (g) => wf.completeStep(g, "s1", { what: "a" }));
  await expectThrow("add_step on a closed parent fails", () => writeGraph(fastRef, (g) => wf.addStep(g, "Late", "s1")));
  await expectThrow("add_steps rejects a missing parent before mutating", () =>
    writeGraph(fastRef, (g) => wf.addSteps(g, [{ title: "Good" }, { title: "Bad", parent: "nope" }])),
  );
  await writeGraph(fastRef, (g) =>
    wf.addSteps(g, [
      { title: "  Batch C  " },
      { title: "Child in same batch", parent: "s3" },
    ]),
  );
  gf = await readGraph(fastRef.graphPath);
  check(
    "add_steps supports a parent created earlier in the same batch",
    stepOf(gf, "s3")?.title === "Batch C" && stepOf(gf, "s3a")?.parent === "s3",
    gf.steps.map((s) => `${s.id}:${s.title}:${s.parent ?? ""}`),
  );
  // Locking: concurrent read-modify-write keeps both updates.
  await Promise.all([
    writeGraph(fastRef, (g) => wf.updateStep(g, "s2", { notes: { what: "locked-one" } })),
    writeGraph(fastRef, (g) => wf.updateStep(g, "s2", { notes: { why: "locked-two" } })),
  ]);
  gf = await readGraph(fastRef.graphPath);
  const s2notes = stepOf(gf, "s2")?.notes;
  check("concurrent writeGraph calls are serialized (both notes present)", s2notes?.what === "locked-one" && s2notes?.why === "locked-two", s2notes);

  // Lock ownership: stale locks are reclaimed; release never deletes another token's lock.
  const lockTarget = path.join(TMP_ROOT, "lock-unit-target");
  const lockPath = `${lockTarget}.lock`;
  const lockValue = await withFileLock(lockTarget, async () => "first");
  check("withFileLock returns the callback value and removes its own lock", lockValue === "first" && !(await fs.access(lockPath).then(() => true, () => false)));
  await fs.writeFile(lockPath, JSON.stringify({ pid: 999999, token: "stale", at: new Date().toISOString() }), "utf8");
  const past = new Date(Date.now() - 20_000);
  await fs.utimes(lockPath, past, past);
  const reclaimed = await withFileLock(lockTarget, async () => "reclaimed");
  check("stale locks are reclaimed", reclaimed === "reclaimed" && !(await fs.access(lockPath).then(() => true, () => false)));
  await withFileLock(lockTarget, async () => {
    await fs.writeFile(lockPath, JSON.stringify({ pid: process.pid, token: "someone-else", at: new Date().toISOString() }), "utf8");
  });
  check(
    "releasing a lock leaves a lock owned by a different token in place",
    await fs.access(lockPath).then(() => true, () => false),
  );
  await fs.rm(lockPath, { force: true });
  await deleteGraphRef(fastRef);

  // --- Empty graph next actions --------------------------------------------------------
  const emptyRef = namedRef("empty");
  await initGraph(emptyRef);
  let ge = await readGraph(emptyRef.graphPath);
  check("next_action: new graph -> set_planning", wf.nextAction(ge).action === "set_planning", wf.nextAction(ge));
  await writeGraph(emptyRef, (g) => wf.setPlanning(g, { purpose: "Plan without steps", approach: "batch" }));
  ge = await readGraph(emptyRef.graphPath);
  check("next_action: purpose set, unconfirmed -> confirm_plan", wf.nextAction(ge).action === "confirm_plan", wf.nextAction(ge));
  await writeGraph(emptyRef, (g) => wf.confirmPlan(g));
  ge = await readGraph(emptyRef.graphPath);
  check("next_action: confirmed plan without steps -> add_steps", wf.nextAction(ge).action === "add_steps", wf.nextAction(ge));
  await deleteGraphRef(emptyRef);

  // --- Skills: name references + soft check + XDG/project-local ------------------------
  check("skillInstalled: missing skill -> false", (await skillInstalled("__missing_skill__")) === false);
  const warnMissing = await declaredSkillsWarning(["__missing_skill__"]);
  check("declaredSkillsWarning: reports the missing skill", warnMissing.includes("__missing_skill__"), warnMissing);
  check("declaredSkillsWarning: no skills -> no warning", (await declaredSkillsWarning([])) === "");
  const localSkill = path.join(PROJECT_DIR, ".opencode", "skills", "local-skill", "SKILL.md");
  await fs.mkdir(path.dirname(localSkill), { recursive: true });
  await fs.writeFile(localSkill, "---\nname: local-skill\n---\n", "utf8");
  check("skillInstalled finds project-local skills", await skillInstalled("local-skill", PROJECT_DIR));
  const xdgSkill = path.join(TMP_ROOT, "xdg", "opencode", "skills", "xdg-skill", "SKILL.md");
  await fs.mkdir(path.dirname(xdgSkill), { recursive: true });
  await fs.writeFile(xdgSkill, "---\nname: xdg-skill\n---\n", "utf8");
  check("skillInstalled respects XDG_CONFIG_HOME skills", await skillInstalled("xdg-skill"));

  // --- Registry: dead pruning + corrupt quarantine -------------------------------------
  const regBefore = JSON.parse(await fs.readFile(XDG_REGISTRY, "utf8"));
  regBefore.projects.push({
    project: "dead-proj",
    path: "/nonexistent/dead-proj",
    graphPath: "/nonexistent/dead-proj/.opencode/graph.json",
    updatedAt: new Date().toISOString(),
  });
  await fs.writeFile(XDG_REGISTRY, JSON.stringify(regBefore, null, 2), "utf8");
  const alive = await listProjects();
  const regAfter = JSON.parse(await fs.readFile(XDG_REGISTRY, "utf8"));
  check("listProjects prunes dead entries from disk", !alive.some((p) => p.project === "dead-proj") && !regAfter.projects.some((p: any) => p.project === "dead-proj"));

  await fs.writeFile(XDG_REGISTRY, "{ not json", "utf8");
  const afterCorrupt = await listProjects();
  const xdgDir = path.dirname(XDG_REGISTRY);
  const backups = (await fs.readdir(xdgDir)).filter((f) => f.startsWith("index.json.corrupt-"));
  check("corrupt registry is quarantined, not silently overwritten", afterCorrupt.length === 0 && backups.length === 1, backups);
  await registerProject(projectRef);
  const rebuilt = JSON.parse(await fs.readFile(XDG_REGISTRY, "utf8"));
  check("registry rebuilds after corruption quarantine", rebuilt.projects.some((p: any) => p.graphPath === projectRef.graphPath));

  // --- Persistence ---------------------------------------------------------------------
  const persisted = await readGraph(projectRef.graphPath);
  check("graph persisted and valid after the writes", persisted.steps.length === 4 && !!persisted.done);

  const projects = await listProjects();
  const registered = projects.find((p) => p.graphPath === projectRef.graphPath);
  check("global registry (isolated XDG) contains the project", !!registered);
}

async function main(): Promise<void> {
  const projectRef = await resolveInitLocation(PROJECT_DIR);
  try {
    await runTest(projectRef);
  } finally {
    await fs.rm(TMP_ROOT, { recursive: true, force: true }).catch(() => {});
  }
}

await main();

if (failures > 0) {
  console.error(`workflow-test FAILED (${failures} failures)`);
  process.exit(1);
} else {
  console.log("workflow-test OK");
}
