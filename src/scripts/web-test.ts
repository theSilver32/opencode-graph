/**
 * Web server check (step 5 + multi-graph):
 * 1. create temporary projects with realistic graphs (in the global registry),
 *    including a project with TWO graphs and one with a single graph,
 * 2. start dist/web/server.js on an ephemeral port,
 * 3. check all endpoints + the static assets,
 * 4. cleanup (registry + temp dir).
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import {
  initGraph,
  namedGraphPath,
  registerProject,
  readGraph,
  unregisterProject,
  writeGraph,
  type ProjectRef,
} from "../core/store.js";
import * as wf from "../core/workflow.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(here, "..", "web", "server.js");
const TMP_ROOT = path.join(os.tmpdir(), "opencode", "web-test");
const PROJECT_DIR = path.join(TMP_ROOT, "web-test-proj");
const SINGLE_DIR = path.join(TMP_ROOT, "web-test-single");
const PORT = 20000 + Math.floor(Math.random() * 20000);
const BASE = `http://127.0.0.1:${PORT}`;

let failures = 0;
function ok(label: string): void {
  console.log(`[ok] ${label}`);
}
function fail(label: string, detail?: unknown): void {
  failures++;
  console.error(`[FAIL] ${label}${detail !== undefined ? ` -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
}

async function check(cond: boolean, label: string, detail?: unknown): Promise<void> {
  if (cond) ok(label);
  else fail(label, detail);
}

async function main(): Promise<void> {
  // --- Temporary projects with realistic graphs ---------------------------------
  await fs.mkdir(PROJECT_DIR, { recursive: true });
  const ref: ProjectRef = {
    root: PROJECT_DIR,
    project: path.basename(PROJECT_DIR),
    graphPath: path.join(PROJECT_DIR, ".opencode", "graph.json"),
  };
  await initGraph(ref);
  await registerProject(ref);
  await writeGraph(ref, (g) => {
    wf.setPlanning(g, {
      purpose: "Web UI verification project",
      approach: "over HTTP",
      decisions: [{ id: "d1", text: "Use fetch in the test", rationale: "endpoint verification" }],
      mcpServers: [{ name: "context7", why: "docs" }],
    });
    wf.addStep(g, "Completed step");
    wf.addStep(g, "Proposed step");
  });
  await writeGraph(ref, (g) => {
    wf.confirmPlan(g);
    wf.transition(g, "s1", "active");
    wf.transition(g, "s1", "proposed", { what: "Work done", why: "test", complications: "" });
    wf.confirmStep(g, "s1");
    wf.transition(g, "s2", "active");
    wf.addStep(g, "Substep", "s2"); // s2a: child of the active step
  });

  // second graph in the same folder (named)
  const namedRef: ProjectRef = { root: PROJECT_DIR, project: ref.project, graphPath: namedGraphPath(PROJECT_DIR, "part-b") };
  await initGraph(namedRef);
  await registerProject(namedRef);

  // project with a single graph (auto-selection)
  await fs.mkdir(SINGLE_DIR, { recursive: true });
  const singleRef: ProjectRef = {
    root: SINGLE_DIR,
    project: path.basename(SINGLE_DIR),
    graphPath: path.join(SINGLE_DIR, ".opencode", "graph.json"),
  };
  await initGraph(singleRef);
  await registerProject(singleRef);

  const seedGraph = await readGraph(ref.graphPath);
  ok(`seed projects created (${seedGraph.steps.length} steps in the main graph + 1 named graph)`);

  // --- Start the server ------------------------------------------------------------
  const proc = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverOut = "";
  proc.stdout?.on("data", (c: string) => (serverOut += c));
  let serverErr = "";
  proc.stderr?.on("data", (c: string) => (serverErr += c));

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/projects`);
      if (res.ok) break;
    } catch {
      // not ready yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  try {
    // --- /api/projects ----------------------------------------------------------
    const projectsRes = await fetch(`${BASE}/api/projects`);
    const projectsBody: any = await projectsRes.json();
    await check(projectsRes.ok, "GET /api/projects -> 200");
    const seedEntries = (projectsBody.projects ?? []).filter((p: any) => p.project === ref.project);
    await check(seedEntries.length === 2, "/api/projects -> 2 entries for the seed project (multi-graph)", JSON.stringify(projectsBody));
    await check(
      seedEntries.some((p: any) => p.graphId === "graph" && p.status === "open" && p.steps === 3),
      "main graph entry (open, 3 steps including the substep)",
      JSON.stringify(seedEntries),
    );
    await check(seedEntries.some((p: any) => p.graphId === "part-b"), "named graph entry");

    // --- /api/project/:name — selection -----------------------------------------
    const ambRes = await fetch(`${BASE}/api/project/${encodeURIComponent(ref.project)}`);
    const ambBody: any = await ambRes.json();
    await check(ambRes.status === 422, "GET /api/project with several graphs -> 422 (selection required)", ambRes.status);
    await check(String(ambBody.error ?? "").includes("part-b"), "selection error lists the available graphs", ambBody.error);

    const projRes = await fetch(`${BASE}/api/project/${encodeURIComponent(ref.project)}/${encodeURIComponent("graph")}`);
    const projBody: any = await projRes.json();
    await check(projRes.ok, "GET /api/project/:name/graph -> 200");
    await check(projBody.graph?.steps?.length === 3 && projBody.graphId === "graph", "main graph returned with 3 steps", projBody.graph ? `steps=${projBody.graph.steps.length}` : "n/a");
    const s2a = (projBody.graph?.steps ?? []).find((s: any) => s.id === "s2a");
    await check(s2a?.parent === "s2", "substep exposed by the API with parent=s2", JSON.stringify(projBody.graph?.steps));
    await check(projBody.nextAction?.action === "work" || projBody.nextAction?.action === "ask_confirmation", `consistent nextAction (${projBody.nextAction?.action})`);

    const namedRes = await fetch(`${BASE}/api/project/${encodeURIComponent(ref.project)}/${encodeURIComponent("part-b")}`);
    await check(namedRes.status === 200, "GET /api/project/:name/part-b -> 200", namedRes.status);

    const autoRes = await fetch(`${BASE}/api/project/${encodeURIComponent(singleRef.project)}`);
    const autoBody: any = await autoRes.json();
    await check(autoRes.ok && autoBody.graphId === "graph", "single-graph project -> auto-selection (200)", { status: autoRes.status, body: autoBody });

    const missingRes = await fetch(`${BASE}/api/project/does-not-exist-xyz`);
    await check(missingRes.status === 404, "GET /api/project/missing -> 404", missingRes.status);

    // --- /api/digest --------------------------------------------------------------
    const digestRes = await fetch(`${BASE}/api/digest/${encodeURIComponent(ref.project)}/${encodeURIComponent("part-b")}`);
    const digestText = await digestRes.text();
    await check(digestRes.ok && digestText.includes("# Graph: web-test-proj / part-b"), "GET /api/digest/:name/part-b -> digest with the named header");
    await check(digestRes.headers.get("content-type")?.includes("text/markdown") ?? false, "digest content-type text/markdown", digestRes.headers.get("content-type"));

    const digestMainRes = await fetch(`${BASE}/api/digest/${encodeURIComponent(ref.project)}/${encodeURIComponent("graph")}`);
    const digestMain = await digestMainRes.text();
    await check(digestMainRes.ok && digestMain.includes("  - [ ] s2a — Substep"), "main graph digest -> substep nested under its parent");

    // --- /api/export ----------------------------------------------------------------
    const exportRes = await fetch(`${BASE}/api/export/${encodeURIComponent(ref.project)}/${encodeURIComponent("graph")}`);
    const exportText = await exportRes.text();
    await check(exportRes.ok, "GET /api/export/:name/graph -> 200");
    await check((exportRes.headers.get("content-disposition") ?? "").includes('filename="planning.md"'), "main graph export with filename planning.md", exportRes.headers.get("content-disposition"));
    await check(exportText.includes("## Planning") && exportText.includes("## Execution"), "planning.md export with AGENTS.md sections");

    const exportNamedRes = await fetch(`${BASE}/api/export/${encodeURIComponent(ref.project)}/${encodeURIComponent("part-b")}`);
    await check((exportNamedRes.headers.get("content-disposition") ?? "").includes("planning-part-b.md"), "named graph export with qualified filename", exportNamedRes.headers.get("content-disposition"));

    await check(exportText.includes("#### s2a — Substep") && exportText.includes("- **Parent:** s2"), "planning.md export -> nested substep (heading + parent)");

    // --- Static --------------------------------------------------------------------
    const indexRes = await fetch(`${BASE}/`);
    const indexText = await indexRes.text();
    await check(indexRes.ok && indexText.includes("<title>opencode-graph</title>"), "GET / -> index.html served");
    await check(indexText.includes('id="diagram-canvas"') && indexText.includes('id="md-drawer"'), "UI: canvas + planning.md drawer present");
    await check(!indexText.includes("planning-panel") && !indexText.includes("digest-view"), "UI: planning panel and markdown page view removed (canvas only)");
    const cssRes = await fetch(`${BASE}/style.css`);
    await check(cssRes.ok, "GET /style.css -> 200");
    const jsRes = await fetch(`${BASE}/app.js`);
    const jsText = await jsRes.text();
    await check(jsRes.ok && jsText.includes("diagram-world") && !jsText.includes("digest-pre") && !jsText.includes("digest-view"), "app.js: canvas present, no digest-view/pre leftovers");

    // --- Generic error (graph missing from the registry but valid name) ---------------
    const badNameRes = await fetch(`${BASE}/api/project/${encodeURIComponent("missing-project-abc")}`);
    await check(badNameRes.status === 404, "unregistered project -> 404 (not 500)", badNameRes.status);
  } finally {
    proc.kill();
    await unregisterProject(ref.graphPath).catch(() => {});
    await unregisterProject(namedRef.graphPath).catch(() => {});
    await unregisterProject(singleRef.graphPath).catch(() => {});
    await fs.rm(TMP_ROOT, { recursive: true, force: true }).catch(() => {});
    if (serverErr.trim()) console.error("server stderr:", serverErr.slice(0, 2000));
  }

  if (failures > 0) {
    console.error(`web-test FAILED (${failures} failures)`);
    process.exitCode = 1;
  } else {
    console.log("web-test OK");
  }
}

await main();
