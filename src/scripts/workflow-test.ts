import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  deleteGraphRef,
  findGraph,
  initGraph,
  listGraphRefs,
  listProjects,
  namedGraphPath,
  readGraph,
  resolveInitLocation,
  resolveSelection,
  sanitizeGraphName,
  unregisterProject,
  writeGraph,
  type ProjectRef,
} from "../core/store.js";
import * as wf from "../core/workflow.js";
import { renderDigest } from "../core/digest.js";
import { declaredSkillsWarning, skillInstalled } from "../core/skills.js";

const TMP_ROOT = path.join(os.tmpdir(), "opencode", "wf-test");
const PROJECT_DIR = path.join(TMP_ROOT, "test-proj");

let failures = 0;
function ok(label: string): void {
  console.log(`[ok] ${label}`);
}
function fail(label: string, detail?: string): void {
  failures++;
  console.error(`[FAIL] ${label}${detail ? ` -> ${detail}` : ""}`);
}

async function expectThrow(label: string, fn: () => unknown): Promise<void> {
  try {
    await fn();
    fail(`${label} (no exception thrown)`);
  } catch (e) {
    ok(`${label} -> ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function runTest(projectRef: ProjectRef): Promise<void> {
  await fs.mkdir(PROJECT_DIR, { recursive: true });
  await fs.mkdir(path.join(PROJECT_DIR, "sub"), { recursive: true });

  // --- Store: init + per-project resolution ---------------------------------
  await initGraph(projectRef);
  ok(`init -> ${projectRef.graphPath}`);

  const fromSub = await findGraph(path.join(PROJECT_DIR, "sub"));
  if (fromSub && fromSub.graphPath === projectRef.graphPath) {
    ok("findGraph from a subdirectory resolves the parent project");
  } else {
    fail("findGraph from a subdirectory", JSON.stringify(fromSub));
  }

  // --- Workflow: plan + gates --------------------------------------------------
  await writeGraph(projectRef, (g) => wf.setPlanning(g, { purpose: "Gate flow test", approach: "sequential" }));
  await writeGraph(projectRef, (g) => {
    wf.addStep(g, "First step");
    wf.addStep(g, "Second step");
  });

  let g = await readGraph(projectRef.graphPath);
  const na0 = wf.nextAction(g);
  if (na0.action === "confirm_plan") ok(`next_action before the gate -> ${na0.action}`);
  else fail("next_action before the gate", na0.action);

  await expectThrow("activating s1 without a confirmed plan", () =>
    writeGraph(projectRef, (x) => wf.transition(x, "s1", "active")),
  );

  await writeGraph(projectRef, (x) => wf.confirmPlan(x));
  await writeGraph(projectRef, (x) => wf.transition(x, "s1", "active"));
  ok("plan confirmed + s1 active");

  g = await readGraph(projectRef.graphPath);
  const na1 = wf.nextAction(g);
  if (na1.action === "work") ok(`next_action on the active step -> "${na1.message}"`);
  else fail("next_action on the active step", na1.action);

  // advance s1 -> proposed; the order gate blocks s2 until s1 is done
  await writeGraph(projectRef, (x) => wf.transition(x, "s1", "proposed", { what: "Work done", why: "test" }));
  g = await readGraph(projectRef.graphPath);
  const na2 = wf.nextAction(g);
  if (na2.action === "ask_confirmation") ok("next_action -> ask_confirmation on s1");
  else fail("next_action on a proposed step", na2.action);

  await expectThrow("s2 does not activate while s1 is proposed", () =>
    writeGraph(projectRef, (x) => wf.transition(x, "s2", "active")),
  );

  await writeGraph(projectRef, (x) => wf.confirmStep(x, "s1"));
  g = await readGraph(projectRef.graphPath);
  const s1 = g.steps.find((s) => s.id === "s1");
  if (s1?.status === "done" && s1.gate.confirmedBy === "user") ok("s1 confirmed -> done, gate=user");
  else fail("s1 state after confirmation", JSON.stringify(s1));

  const na3 = wf.nextAction(g);
  if (na3.action === "activate_step") ok("next_action -> activate_step s2");
  else fail("next_action after confirmation", na3.action);

  await writeGraph(projectRef, (x) => wf.transition(x, "s2", "active"));
  await writeGraph(projectRef, (x) => wf.transition(x, "s2", "proposed", { what: "Work done", why: "test" }));
  await expectThrow("confirm_step on an already done step fails", () =>
    writeGraph(projectRef, (x) => wf.confirmStep(x, "s1")),
  );
  await expectThrow("closing with open steps fails", () =>
    writeGraph(projectRef, (x) => wf.closeProject(x, "s", "v")),
  );

  await writeGraph(projectRef, (x) => wf.confirmStep(x, "s2"));
  g = await readGraph(projectRef.graphPath);
  const na4 = wf.nextAction(g);
  if (na4.action === "close_project") ok("next_action -> close_project");
  else fail("final next_action", na4.action);

  await writeGraph(projectRef, (x) => wf.closeProject(x, "Test completed", "Test script passed"));
  g = await readGraph(projectRef.graphPath);
  if (g.done && g.archive.length === 1) ok(`close_project -> done + archive (${g.archive[0].task})`);
  else fail("close_project", JSON.stringify({ done: g.done, archive: g.archive.length }));

  const na5 = wf.nextAction(g);
  if (na5.action === "closed") ok("next_action -> closed");
  else fail("next_action on a closed graph", na5.action);

  await expectThrow("a closed graph is read-only", () =>
    writeGraph(projectRef, (x) => wf.addStep(x, "after closing")),
  );

  // --- Multi-graph + reopen + delete (D11-D15) -----------------------
  const slug = sanitizeGraphName("Part B");
  if (slug === "part-b") ok("graph name sanitized -> part-b");
  else fail("graph name sanitization", slug);

  const namedRef: ProjectRef = { root: PROJECT_DIR, project: path.basename(PROJECT_DIR), graphPath: namedGraphPath(PROJECT_DIR, "part-b") };
  await initGraph(namedRef);
  ok(`named graph init -> ${namedRef.graphPath}`);

  const refs = await listGraphRefs(PROJECT_DIR);
  if (refs.length === 2) ok("listGraphRefs -> 2 graphs (graph, part-b)");
  else fail("listGraphRefs", JSON.stringify(refs.map((r) => r.graphPath)));

  let selectionError = "";
  try {
    await resolveSelection(refs);
  } catch (e) {
    selectionError = e instanceof Error ? e.message : String(e);
  }
  if (selectionError.includes("part-b") && selectionError.includes("graph")) ok("ambiguous selection -> instruction error with the graph names");
  else fail("ambiguous selection", selectionError || "(no error)");

  const picked = await resolveSelection(refs, "part-b");
  if (picked.graphPath === namedRef.graphPath) ok('resolveSelection(id="part-b") -> named graph');
  else fail("resolveSelection id", JSON.stringify(picked));

  let unknownError = "";
  try {
    await resolveSelection(refs, "missing");
  } catch (e) {
    unknownError = e instanceof Error ? e.message : String(e);
  }
  if (unknownError.includes("not found") && unknownError.includes("part-b")) ok(`unknown id -> error with the list (${unknownError.slice(0, 60)}...)`);
  else fail("unknown id", unknownError || "(no error)");

  const auto = await resolveSelection([projectRef]);
  if (auto.graphPath === projectRef.graphPath) ok("automatic selection with a single graph");
  else fail("automatic selection", JSON.stringify(auto));

  try {
    await writeGraph(namedRef, (x) => wf.reopenProject(x));
    fail("reopen on an open graph does not throw");
  } catch (e) {
    ok(`reopen on an open graph -> error (${(e as Error).message.slice(0, 40)}...)`);
  }

  await writeGraph(projectRef, (x) => wf.reopenProject(x));
  g = await readGraph(projectRef.graphPath);
  if (!g.done && g.reopenHistory?.length === 1 && g.reopenHistory[0].summary === "Test completed") ok("reopen -> closure archived in reopenHistory, graph editable");
  else fail("reopen", JSON.stringify({ done: g.done, history: g.reopenHistory }));

  await writeGraph(projectRef, (x) => wf.addStep(x, "After reopening"));
  const naReopen = wf.nextAction(await readGraph(projectRef.graphPath));
  if (naReopen.action === "activate_step") ok("after reopen+add_step -> next action activate_step (consistent gates)");
  else fail("next action after reopen", naReopen.action);

  await writeGraph(projectRef, (x) => wf.transition(x, "s3", "skipped"));
  await writeGraph(projectRef, (x) => wf.closeProject(x, "Re-closed after reopening", "workflow-test"));
  g = await readGraph(projectRef.graphPath);
  if (g.done && (g.reopenHistory?.length ?? 0) === 1 && g.archive.length === 2) ok("re-closing -> done + archive (2 entries) + reopen history");
  else fail("re-closing", JSON.stringify({ done: !!g.done, history: g.reopenHistory?.length, archive: g.archive.length }));

  await deleteGraphRef(namedRef);
  let namedGone = false;
  try {
    await fs.access(namedRef.graphPath);
  } catch {
    namedGone = true;
  }
  const registryAfterDelete = await listProjects();
  if (namedGone && !registryAfterDelete.some((p) => p.graphPath === namedRef.graphPath)) ok("deleteGraph -> graph file and registry entry removed");
  else fail("deleteGraph", JSON.stringify({ namedGone, registry: registryAfterDelete.map((p) => p.graphPath) }));

  // --- Substeps (F7): tree with its own gates ------------------------------------
  const subRef: ProjectRef = { root: PROJECT_DIR, project: path.basename(PROJECT_DIR), graphPath: namedGraphPath(PROJECT_DIR, "substeps") };
  await initGraph(subRef);
  ok("named graph for substeps initialized");

  await writeGraph(subRef, (g) => {
    wf.setPlanning(g, { purpose: "Substep test", approach: "branch" });
    wf.addStep(g, "Main");
  });
  await writeGraph(subRef, (x) => wf.confirmPlan(x));
  await writeGraph(subRef, (x) => wf.transition(x, "s1", "active"));
  ok("s1 active (plan confirmed)");

  await writeGraph(subRef, (g) => {
    wf.addStep(g, "Sub a", "s1");
    wf.addStep(g, "Sub b", "s1");
    wf.addStep(g, "Grandchild", "s1a");
    wf.addStep(g, "Sub c", "s1");
  });
  let gsub = await readGraph(subRef.graphPath);
  const subIds = gsub.steps.map((s) => s.id);
  if (subIds.length === 5 && subIds[1] === "s1a" && subIds[2] === "s1b" && subIds[3] === "s1aa") ok("substep ids: s1a, s1b + grandchild s1aa");
  else fail("substep ids", JSON.stringify(subIds));

  await expectThrow("add_step with a missing parent", () => writeGraph(subRef, (x) => wf.addStep(x, "Orphan", "sx")));

  const md0 = renderDigest(gsub);
  const iParent = md0.indexOf("- [*] s1 — Main");
  const iChild = md0.indexOf("  - [ ] s1a — Sub a");
  const iGrand = md0.includes("    - [ ] s1aa — Grandchild") ? 1 : 0;
  if (iParent >= 0 && iChild > iParent && iGrand) ok("digest: nested tree (children indented under their parent)");
  else fail("digest tree", `parent=${iParent} child=${iChild} grand=${iGrand}`);

  await writeGraph(subRef, (x) => wf.transition(x, "s1a", "active"));
  ok("substep active with its parent active");
  await expectThrow("two active steps in the same branch", () => writeGraph(subRef, (x) => wf.transition(x, "s1b", "active")));

  gsub = await readGraph(subRef.graphPath);
  const naSub1 = wf.nextAction(gsub);
  if (naSub1.action === "work" && naSub1.message.includes("s1a") && naSub1.message.includes("s1aa=pending")) ok("next_action: work on s1a with its open substeps");
  else fail("next_action branch", JSON.stringify(naSub1));

  await expectThrow("skipped with open substeps", () => writeGraph(subRef, (x) => wf.transition(x, "s1", "skipped")));
  await writeGraph(subRef, (x) => wf.transition(x, "s1aa", "active"));
  ok("branch s1 -> s1a -> s1aa: the work point is the active leaf");

  gsub = await readGraph(subRef.graphPath);
  const naSub2 = wf.nextAction(gsub);
  if (naSub2.action === "work" && naSub2.message.includes("s1aa") && !naSub2.message.includes("open substeps")) ok("next_action: leaf s1aa without substeps");
  else fail("next_action leaf", JSON.stringify(naSub2));

  await expectThrow("proposed with an open child", () => writeGraph(subRef, (x) => wf.transition(x, "s1a", "proposed")));
  await writeGraph(subRef, (x) => wf.transition(x, "s1aa", "proposed", { what: "Grandchild done", why: "test" }));

  gsub = await readGraph(subRef.graphPath);
  const naSub3 = wf.nextAction(gsub);
  if (naSub3.action === "ask_confirmation" && naSub3.message.includes("s1aa")) ok("next_action: proposed has priority (branch still active)");
  else fail("next_action proposed priority", JSON.stringify(naSub3));

  await expectThrow("new activation with a proposed step pending", () => writeGraph(subRef, (x) => wf.transition(x, "s1b", "active")));
  await writeGraph(subRef, (x) => wf.confirmStep(x, "s1aa"));
  gsub = await readGraph(subRef.graphPath);
  const s1aaDone = gsub.steps.find((s) => s.id === "s1aa");
  if (s1aaDone?.status === "done" && s1aaDone.gate.confirmedBy === "user") ok("substep confirmed -> done + user gate");
  else fail("substep confirmation", JSON.stringify(s1aaDone));

  gsub = await readGraph(subRef.graphPath);
  const naSub4 = wf.nextAction(gsub);
  if (naSub4.action === "work" && naSub4.message.includes("s1a") && !naSub4.message.includes("open substeps")) ok("next_action: leaf back on s1a");
  else fail("next_action after confirmation", JSON.stringify(naSub4));

  await writeGraph(subRef, (x) => wf.transition(x, "s1a", "proposed", { what: "Sub a done", why: "test" }));
  await writeGraph(subRef, (x) => wf.confirmStep(x, "s1a"));
  ok("s1a closed with its child concluded");

  gsub = await readGraph(subRef.graphPath);
  const naSub5 = wf.nextAction(gsub);
  if (naSub5.action === "work" && naSub5.message.includes("s1b=pending, s1c=pending")) ok("next_action: s1 with the remaining substeps");
  else fail("next_action s1", JSON.stringify(naSub5));

  await writeGraph(subRef, (x) => wf.transition(x, "s1b", "active"));
  await writeGraph(subRef, (x) => wf.transition(x, "s1b", "proposed", { what: "Sub b done", why: "test" }));
  await writeGraph(subRef, (x) => wf.confirmStep(x, "s1b"));
  await writeGraph(subRef, (x) => wf.transition(x, "s1c", "skipped"));
  ok("s1b confirmed + s1c saved");

  await expectThrow("add_step on a closed parent", () => writeGraph(subRef, (x) => wf.addStep(x, "Late", "s1a")));
  await writeGraph(subRef, (x) => wf.transition(x, "s1", "proposed", { what: "Main done", why: "test" }));

  gsub = await readGraph(subRef.graphPath);
  const naSub6 = wf.nextAction(gsub);
  if (naSub6.action === "ask_confirmation") ok("next_action: final confirmation of the parent");
  else fail("next_action parent confirmation", JSON.stringify(naSub6));
  await writeGraph(subRef, (x) => wf.confirmStep(x, "s1"));

  gsub = await readGraph(subRef.graphPath);
  const naSub7 = wf.nextAction(gsub);
  if (naSub7.action === "close_project") ok("next_action -> close_project with the tree concluded");
  else fail("next_action close", JSON.stringify(naSub7));

  await writeGraph(subRef, (x) => wf.closeProject(x, "Substeps completed", "workflow-test"));
  gsub = await readGraph(subRef.graphPath);
  if (gsub.done && gsub.steps.every((s) => s.status === "done" || s.status === "skipped")) ok("close_project with the complete tree");
  else fail("close_project tree", JSON.stringify({ done: gsub.done, steps: gsub.steps.map((s) => `${s.id}=${s.status}`) }));

  await deleteGraphRef(subRef);
  ok("substep graph removed from the registry");

  // --- Reduced workflow: add_steps batch + complete_step -------------------------
  const fastRef: ProjectRef = { root: PROJECT_DIR, project: path.basename(PROJECT_DIR), graphPath: namedGraphPath(PROJECT_DIR, "fast") };
  await initGraph(fastRef);
  await writeGraph(fastRef, (g) => wf.setPlanning(g, { purpose: "Reduced workflow test", approach: "batch" }));

  await expectThrow("add_steps with an empty list", () => writeGraph(fastRef, (g) => wf.addSteps(g, [])));

  await writeGraph(fastRef, (g) => wf.addSteps(g, [{ title: "A" }, { title: "B", skills: ["tdd", "grilling", "tdd"] }, { title: "C" }]));
  let gf = await readGraph(fastRef.graphPath);
  const fastIds = gf.steps.map((s) => s.id).join(",");
  if (fastIds === "s1,s2,s3" && gf.steps.every((s) => s.status === "pending")) ok("add_steps: 3 steps in one call (s1,s2,s3 pending)");
  else fail("add_steps batch", JSON.stringify(gf.steps.map((s) => `${s.id}=${s.status}`)));

  const s2skills = gf.steps.find((s) => s.id === "s2")?.skills ?? [];
  if (s2skills.join(",") === "tdd,grilling") ok("add_steps: normalized skills (dedup, order)");
  else fail("normalized skills", JSON.stringify(s2skills));

  const mdSkills = renderDigest(gf);
  if (mdSkills.includes("[skills: tdd, grilling]")) ok("digest: step skills visible");
  else fail("digest skills", mdSkills);

  await expectThrow("complete_step before the plan is confirmed", () =>
    writeGraph(fastRef, (g) => wf.completeStep(g, "s1", { what: "x" })),
  );

  await writeGraph(fastRef, (g) => wf.confirmPlan(g));
  await expectThrow("complete_step skipping the order (s2 with s1 pending)", () =>
    writeGraph(fastRef, (g) => wf.completeStep(g, "s2", { what: "skip" })),
  );

  await writeGraph(fastRef, (g) => wf.completeStep(g, "s1", { what: "A done", why: "test", complications: "none" }));
  gf = await readGraph(fastRef.graphPath);
  const s1fast = gf.steps.find((s) => s.id === "s1");
  if (
    s1fast &&
    s1fast.status === "done" &&
    s1fast.gate.confirmedBy === "user" &&
    s1fast.notes.what === "A done" &&
    s1fast.notes.complications === "none"
  )
    ok("complete_step: pending -> done in ONE call (user gate + notes)");
  else fail("complete_step base", JSON.stringify(s1fast));

  await writeGraph(fastRef, (g) => wf.addSteps(g, [{ title: "B1", parent: "s2" }]));
  ok("add_steps: substep with parent in a batch");

  await expectThrow("complete_step of the parent with open substeps", () =>
    writeGraph(fastRef, (g) => wf.completeStep(g, "s2", { what: "too early" })),
  );
  await expectThrow("complete_step of a substep with a pending parent", () =>
    writeGraph(fastRef, (g) => wf.completeStep(g, "s2a", { what: "sub" })),
  );

  await writeGraph(fastRef, (g) => wf.transition(g, "s2", "active"));
  gf = await readGraph(fastRef.graphPath);
  const naSkills = wf.nextAction(gf);
  if (naSkills.action === "work" && naSkills.message.includes("load the declared skills: tdd, grilling"))
    ok("next_action: suggests loading the step skills");
  else fail("next_action skills", JSON.stringify(naSkills));
  await writeGraph(fastRef, (g) => wf.updateStep(g, "s3", { skills: ["code-review"] }));
  await writeGraph(fastRef, (g) => wf.completeStep(g, "s2a", { what: "B1 done" }));
  await writeGraph(fastRef, (g) => wf.completeStep(g, "s2", { what: "B done" }));
  await writeGraph(fastRef, (g) => wf.completeStep(g, "s3", { what: "C done" }));
  gf = await readGraph(fastRef.graphPath);
  if (gf.steps.every((s) => s.status === "done")) ok("complete_step: tree concluded (parent + substep + chain)");
  else fail("complete_step tree", JSON.stringify(gf.steps.map((s) => `${s.id}=${s.status}`)));
  if (gf.steps.find((s) => s.id === "s3")?.skills.join(",") === "code-review") ok("update_step: skills updated");
  else fail("update_step skills", JSON.stringify(gf.steps.find((s) => s.id === "s3")?.skills));

  await writeGraph(fastRef, (g) => wf.closeProject(g, "Reduced workflow verified", "workflow-test"));
  ok("close_project on the batch graph");
  await deleteGraphRef(fastRef);

  // --- next_action: confirmed plan without steps -> add_steps ---------------------
  const emptyRef: ProjectRef = { root: PROJECT_DIR, project: path.basename(PROJECT_DIR), graphPath: namedGraphPath(PROJECT_DIR, "empty") };
  await initGraph(emptyRef);
  await writeGraph(emptyRef, (g) => wf.setPlanning(g, { purpose: "Plan without steps", approach: "batch" }));
  let ge = await readGraph(emptyRef.graphPath);
  if (wf.nextAction(ge).action === "set_planning") ok("next_action: new graph -> set_planning");
  else fail("next_action new graph", wf.nextAction(ge).action);
  await writeGraph(emptyRef, (g) => wf.confirmPlan(g));
  ge = await readGraph(emptyRef.graphPath);
  const naEmpty = wf.nextAction(ge);
  if (naEmpty.action === "add_steps" && naEmpty.message.includes("add_steps")) ok("next_action: confirmed plan without steps -> add_steps");
  else fail("next_action add_steps", JSON.stringify(naEmpty));
  await deleteGraphRef(emptyRef);

  // --- Skills: name references + soft check -------------------------------
  if ((await skillInstalled("__missing_skill__")) === false) ok("skillInstalled: missing skill -> false");
  else fail("skillInstalled missing", "true");
  const warnMissing = await declaredSkillsWarning(["__missing_skill__"]);
  if (warnMissing.includes("__missing_skill__")) ok("declaredSkillsWarning: reports the missing skill");
  else fail("declaredSkillsWarning", warnMissing);
  if ((await declaredSkillsWarning([])) === "") ok("declaredSkillsWarning: no skills -> no warning");
  else fail("declaredSkillsWarning empty", "unexpected warning");

  // --- Persistence + registry ---------------------------------------------------
  const persisted = await readGraph(projectRef.graphPath);
  if (persisted.steps.length === 3 && persisted.done) ok("graph persisted and valid after the writes");
  else fail("persistence", JSON.stringify(persisted.meta));

  const projects = await listProjects();
  const registered = projects.find((p) => p.graphPath === projectRef.graphPath);
  if (registered) ok(`global registry contains "${registered.project}"`);
  else fail("global registry", JSON.stringify(projects));
}

async function main(): Promise<void> {
  const projectRef = await resolveInitLocation(PROJECT_DIR);
  try {
    await runTest(projectRef);
  } finally {
    await unregisterProject(projectRef.graphPath).catch(() => {});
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
