/**
 * Web server check:
 * 1. create temporary projects with realistic graphs (isolated registry),
 *    including a project with TWO graphs, a single-graph project, and two
 *    projects sharing the same folder name in different paths,
 * 2. start dist/web/server.js on an ephemeral port,
 * 3. check all endpoints (?path disambiguation, 409 collision) + static assets,
 * 4. cleanup (temp dir, isolated XDG registry).
 */
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import {
  initGraph,
  namedGraphPath,
  readGraph,
  registerProject,
  unregisterProject,
  writeGraph,
  type ProjectRef,
} from "../core/store.js";
import * as wf from "../core/workflow.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(here, "..", "web", "server.js");
const TMP_ROOT = path.join(os.tmpdir(), "opencode", "web-test");
const XDG_ROOT = path.join(TMP_ROOT, "xdg");
process.env.XDG_CONFIG_HOME = XDG_ROOT;
const PROJECT_DIR = path.join(TMP_ROOT, "web-test-proj");
const SINGLE_DIR = path.join(TMP_ROOT, "web-test-single");
const DUP_A = path.join(TMP_ROOT, "dup-a", "same-proj");
const DUP_B = path.join(TMP_ROOT, "dup-b", "same-proj");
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
    wf.confirmPlan(g);
    wf.addSteps(g, [{ title: "Completed step" }, { title: "Active step" }]);
  });
  await writeGraph(ref, (g) => {
    wf.completeStep(g, "s1", { what: "Work done", why: "test", complications: "" });
    wf.addStep(g, "Substep", "s2"); // s2a: child of the active step, auto-started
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

  // two projects with the same folder name in different paths (collision)
  const dupRefs: ProjectRef[] = [];
  for (const dir of [DUP_A, DUP_B]) {
    await fs.mkdir(dir, { recursive: true });
    const r: ProjectRef = { root: dir, project: path.basename(dir), graphPath: path.join(dir, ".opencode", "graph.json") };
    await initGraph(r);
    await registerProject(r);
    dupRefs.push(r);
  }

  // unreadable/corrupt graph entry: must be visible as an error instead of silently skipped
  const brokenDir = path.join(TMP_ROOT, "web-test-broken");
  await fs.mkdir(path.join(brokenDir, ".opencode"), { recursive: true });
  const brokenRef: ProjectRef = {
    root: brokenDir,
    project: path.basename(brokenDir),
    graphPath: path.join(brokenDir, ".opencode", "graph.json"),
  };
  await fs.writeFile(brokenRef.graphPath, "{ broken json", "utf8");
  await registerProject(brokenRef);

  const seedGraph = await readGraph(ref.graphPath);
  ok(`seed projects created (${seedGraph.steps.length} steps in the main graph + 1 named graph + 2 duplicate-name projects + 1 broken graph)`);

  // --- Start the server ------------------------------------------------------------
  const proc = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, PORT: String(PORT), XDG_CONFIG_HOME: XDG_ROOT },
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
    await check(seedEntries.every((p: any) => p.path === PROJECT_DIR), "entries expose the project path for disambiguation", seedEntries.map((p: any) => p.path));
    await check(seedEntries.some((p: any) => p.graphId === "part-b"), "named graph entry");
    const mainEntry = seedEntries.find((p: any) => p.graphId === "graph");
    await check(
      mainEntry?.steps === 3 && mainEntry?.done === 1 && mainEntry?.active === 2 && mainEntry?.pending === 0 && mainEntry?.skipped === 0 && mainEntry?.blocked === 0,
      "/api/projects -> progress counts (done/active/pending/blocked/skipped)",
      mainEntry,
    );
    await check(mainEntry?.nextAction?.action === "work" && mainEntry?.nextAction?.stepId === "s2a", "/api/projects -> nextAction summary with stepId", mainEntry?.nextAction);
    const dupEntries = (projectsBody.projects ?? []).filter((p: any) => p.project === "same-proj");
    await check(dupEntries.length === 2 && new Set(dupEntries.map((p: any) => p.path)).size === 2, "duplicate-name projects listed separately by path", dupEntries);
    const brokenEntry = (projectsBody.projects ?? []).find((p: any) => p.project === "web-test-broken");
    await check(brokenEntry?.status === "error" && typeof brokenEntry?.error === "string", "corrupt graph listed with status=error and message", brokenEntry);

    const healthRes = await fetch(`${BASE}/api/health`);
    const healthBody: any = await healthRes.json();
    await check(healthRes.ok && healthBody.ok === true, "GET /api/health -> 200 {ok:true}");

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
    await check(s2a?.startGate?.confirmedBy === "agent", "substep auto-started with an agent start gate", s2a?.startGate);
    await check(
      projBody.nextAction?.action === "work" && projBody.nextAction?.stepId === "s2a" && String(projBody.nextAction?.message).includes("s2a"),
      `consistent nextAction (${projBody.nextAction?.action}) with stepId`,
      projBody.nextAction,
    );
    await check(projRes.headers.get("cache-control") === "no-cache", "project response is revalidated (Cache-Control: no-cache)", projRes.headers.get("cache-control"));
    const etag = projRes.headers.get("etag");
    await check(!!etag, "project response has an ETag", etag);
    const revalidated = await fetch(`${BASE}/api/project/${encodeURIComponent(ref.project)}/${encodeURIComponent("graph")}`, {
      headers: etag ? { "If-None-Match": etag } : {},
    });
    await check(revalidated.status === 304, "conditional request with If-None-Match -> 304", revalidated.status);

    const brokenRes = await fetch(`${BASE}/api/project/${encodeURIComponent(brokenRef.project)}/${encodeURIComponent("graph")}`);
    await check(brokenRes.status === 422, "corrupt graph direct request -> 422", brokenRes.status);

    const namedRes = await fetch(`${BASE}/api/project/${encodeURIComponent(ref.project)}/${encodeURIComponent("part-b")}`);
    await check(namedRes.status === 200, "GET /api/project/:name/part-b -> 200", namedRes.status);

    const autoRes = await fetch(`${BASE}/api/project/${encodeURIComponent(singleRef.project)}`);
    const autoBody: any = await autoRes.json();
    await check(autoRes.ok && autoBody.graphId === "graph", "single-graph project -> auto-selection (200)", { status: autoRes.status, body: autoBody });

    const missingRes = await fetch(`${BASE}/api/project/does-not-exist-xyz`);
    await check(missingRes.status === 404, "GET /api/project/missing -> 404", missingRes.status);

    // --- Same-basename projects: 409 without ?path, disambiguated with ?path -------
    const dupAmbRes = await fetch(`${BASE}/api/project/same-proj`);
    const dupAmbBody: any = await dupAmbRes.json();
    await check(dupAmbRes.status === 409, "same-name projects without ?path -> 409 (collision)", dupAmbRes.status);
    await check(
      String(dupAmbBody.error ?? "").includes(DUP_A) && String(dupAmbBody.error ?? "").includes(DUP_B),
      "collision error lists both candidate paths",
      dupAmbBody.error,
    );
    const dupARes = await fetch(`${BASE}/api/project/same-proj?path=${encodeURIComponent(DUP_A)}`);
    const dupABody: any = await dupARes.json();
    await check(dupARes.ok && dupABody.path === DUP_A, "same-name project with ?path=<A> -> 200 and the right path", { status: dupARes.status, path: dupABody.path });
    const dupBDigestRes = await fetch(`${BASE}/api/digest/same-proj/graph?path=${encodeURIComponent(DUP_B)}`);
    const dupBDigest = await dupBDigestRes.text();
    await check(dupBDigestRes.ok && dupBDigest.includes("# Graph: same-proj / graph"), "digest supports ?path disambiguation", { status: dupBDigestRes.status, head: dupBDigest.slice(0, 80) });
    const dupWrongRes = await fetch(`${BASE}/api/project/same-proj?path=${encodeURIComponent("/no/such/path")}`);
    await check(dupWrongRes.status === 404, "same-name project with an unknown ?path -> 404", dupWrongRes.status);

    // --- /api/digest --------------------------------------------------------------
    const digestRes = await fetch(`${BASE}/api/digest/${encodeURIComponent(ref.project)}/${encodeURIComponent("part-b")}`);
    const digestText = await digestRes.text();
    await check(digestRes.ok && digestText.includes("# Graph: web-test-proj / part-b"), "GET /api/digest/:name/part-b -> digest with the named header");
    await check(digestRes.headers.get("content-type")?.includes("text/markdown") ?? false, "digest content-type text/markdown", digestRes.headers.get("content-type"));

    const digestMainRes = await fetch(`${BASE}/api/digest/${encodeURIComponent(ref.project)}/${encodeURIComponent("graph")}`);
    const digestMain = await digestMainRes.text();
    await check(digestMainRes.ok && digestMain.includes("  - [*] s2a — Substep"), "main graph digest -> substep nested under its parent");
    await check(digestMain.includes("Gates: plan=auto, steps=auto"), "main graph digest -> gate modes line");

    // --- /api/export ----------------------------------------------------------------
    const exportRes = await fetch(`${BASE}/api/export/${encodeURIComponent(ref.project)}/${encodeURIComponent("graph")}`);
    const exportText = await exportRes.text();
    await check(exportRes.ok, "GET /api/export/:name/graph -> 200");
    await check((exportRes.headers.get("content-disposition") ?? "").includes('filename="planning.md"'), "main graph export with filename planning.md", exportRes.headers.get("content-disposition"));
    await check(exportText.includes("## Planning") && exportText.includes("## Execution"), "planning.md export with AGENTS.md sections");
    await check(exportText.includes("**Gate modes:** plan=auto, steps=auto"), "planning.md export -> gate modes");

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
    await check(jsText.includes("?path=") && jsText.includes("stepMode"), "app.js: path disambiguation and gate mode display present");

    // --- Generic error (graph missing from the registry but valid name) ---------------
    const badNameRes = await fetch(`${BASE}/api/project/${encodeURIComponent("missing-project-abc")}`);
    await check(badNameRes.status === 404, "unregistered project -> 404 (not 500)", badNameRes.status);
  } finally {
    proc.kill();
    await unregisterProject(ref.graphPath).catch(() => {});
    await unregisterProject(namedRef.graphPath).catch(() => {});
    await unregisterProject(singleRef.graphPath).catch(() => {});
    await unregisterProject(brokenRef.graphPath).catch(() => {});
    for (const r of dupRefs) await unregisterProject(r.graphPath).catch(() => {});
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
