/**
 * Read-only web UI server (port 8790).
 *
 * API (keys are per-graph: with several graphs in the same folder the optional
 * <graph> segment is required):
 *   GET /api/projects              -> graphs from the global registry (with computed state)
 *   GET /api/project/:name[/:graph]      -> full graph + next action
 *   GET /api/digest/:name[/:graph]       -> markdown digest (text/markdown)
 *   GET /api/export/:name[/:graph]       -> planning.md (download, text/markdown)
 *
 * Static: the UI lives in public/ (resolved next to the compiled module, with a fallback to src).
 */
import path from "node:path";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import express from "express";
import { GraphError, ProjectNotFoundError, listGraphRefs, listProjects, readGraph, resolveSelection } from "../core/store.js";
import { graphIdFromPath } from "../core/store.js";
import { renderDigest } from "../core/digest.js";
import { renderPlanningMd } from "../core/planning-md.js";
import { nextAction } from "../core/workflow.js";
import type { Graph } from "../core/schema.js";
import type { ProjectRef } from "../core/store.js";

const PORT = Number(process.env.PORT ?? 8790);
const HOST = process.env.HOST ?? "127.0.0.1";
const here = path.dirname(fileURLToPath(import.meta.url));

/** Public dir: dist/web/public (post-build) or src/web/public (direct dev). */
async function resolvePublicDir(): Promise<string> {
  const candidates = [path.join(here, "..", "public"), path.join(here, "..", "..", "src", "web", "public")];
  for (const c of candidates) {
    try {
      await fs.access(c);
      return c;
    } catch {
      // try the next candidate
    }
  }
  throw new Error("public/ folder not found: run `npm run build` to copy it into dist/web/public.");
}

type AsyncHandler = (req: express.Request, res: express.Response) => Promise<void>;

/** Wrap async handlers: errors go to the error middleware instead of crashing the process. */
function handle(fn: AsyncHandler): express.RequestHandler {
  return (req, res, next) => {
    fn(req, res).catch((e: unknown) => next(e));
  };
}

/** Error with an explicit HTTP status code. */
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Request key: project name (always) + graph name (only with multiple graphs). */
function projectKey(req: express.Request): { name: string; graphId?: string } {
  const rawName = req.params.name;
  const name = typeof rawName === "string" ? rawName : "";
  const rawG = req.params.graphId;
  const graphId = typeof rawG === "string" && rawG !== "" ? rawG : undefined;
  return { name, graphId };
}

/**
 * Resolve the graph requested by the browser: registry -> project root -> selection rule D12.
 * With a single graph in the folder the <graph> segment is optional; with several it is required.
 */
async function resolveProject(name: string, graphId?: string, root?: string): Promise<{ ref: ProjectRef; graph: Graph }> {
  const projects = await listProjects();
  const matchingPaths = [
    ...new Set(
      projects
        .filter((p) => p.project === name && (root === undefined || p.path === root))
        .map((p) => p.path),
    ),
  ];
  if (matchingPaths.length === 0) {
    throw new HttpError(
      404,
      root === undefined
        ? `Project "${name}" is not in the registry.`
        : `Project "${name}" at ${root} is not in the registry.`,
    );
  }
  if (matchingPaths.length > 1) {
    throw new HttpError(
      409,
      `Multiple projects are named "${name}": ${matchingPaths.join(", ")}. Pass ?path=<project path> to select one.`,
    );
  }
  const refs = await listGraphRefs(matchingPaths[0]);
  const ref = await resolveSelection(refs, graphId);
  const graph = await readGraph(ref.graphPath); // may throw GraphError (corrupt/missing file)
  return { ref, graph };
}

interface ProjectSummary {
  project: string;
  graphId: string;
  path: string;
  updatedAt: string | null;
  status: "open" | "closed" | "error";
  steps: number;
  done: number;
  skipped: number;
  active: number;
  blocked: number;
  pending: number;
  nextAction?: { action: string; stepId?: string };
  error?: string;
}

const summaryCache = new Map<string, { mtimeMs: number; size: number; summary: ProjectSummary }>();

/** Summary for /api/projects, cached by graph file mtime/size so polling stays cheap. */
async function summarizeProject(p: { project: string; graphPath: string; path: string }): Promise<ProjectSummary> {
  const base = { project: p.project, graphId: graphIdFromPath(p.graphPath), path: p.path };
  let stat: { mtimeMs: number; size: number } | null = null;
  try {
    const st = await fs.stat(p.graphPath);
    stat = { mtimeMs: st.mtimeMs, size: st.size };
  } catch {
    // file vanished or unreadable: fall through to readGraph for a consistent error
  }
  if (stat) {
    const cached = summaryCache.get(p.graphPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.summary;
  }
  let summary: ProjectSummary;
  try {
    const g = await readGraph(p.graphPath);
    const count = (status: string): number => g.steps.filter((s) => s.status === status).length;
    const na = nextAction(g);
    summary = {
      ...base,
      updatedAt: g.meta.updatedAt,
      status: g.done ? "closed" : "open",
      steps: g.steps.length,
      done: count("done"),
      skipped: count("skipped"),
      active: count("active"),
      blocked: count("blocked"),
      pending: count("pending"),
      nextAction: { action: na.action, ...(na.stepId ? { stepId: na.stepId } : {}) },
    };
  } catch (e) {
    summary = {
      ...base,
      updatedAt: null,
      status: "error",
      steps: 0,
      done: 0,
      skipped: 0,
      active: 0,
      blocked: 0,
      pending: 0,
      error: e instanceof Error ? e.message : String(e),
    };
  }
  if (stat) summaryCache.set(p.graphPath, { ...stat, summary });
  return summary;
}

const app = express();
app.disable("x-powered-by");

/** JSON response with revalidation headers (Cache-Control: no-cache + strong ETag/304). */
function sendJson(req: express.Request, res: express.Response, data: unknown): void {
  const body = JSON.stringify(data);
  const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
  res.set("Cache-Control", "no-cache");
  res.set("ETag", etag);
  if (req.headers["if-none-match"] === etag) {
    res.status(304).end();
    return;
  }
  res.type("application/json; charset=utf-8").send(body);
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get("/api/projects", handle(async (req, res) => {
  const projects = await listProjects();
  const out: ProjectSummary[] = [];
  for (const p of projects) out.push(await summarizeProject(p));
  sendJson(req, res, { projects: out });
}));

function requestRoot(req: express.Request): string | undefined {
  const raw = req.query.path;
  return typeof raw === "string" && raw !== "" ? raw : undefined;
}

const projectHandler = handle(async (req, res) => {
  const { name, graphId } = projectKey(req);
  const { ref, graph } = await resolveProject(name, graphId, requestRoot(req));
  sendJson(req, res, { project: graph.meta.project, graphId: graphIdFromPath(ref.graphPath), path: ref.root, updatedAt: graph.meta.updatedAt, nextAction: nextAction(graph), graph });
});
app.get("/api/project/:name", projectHandler);
app.get("/api/project/:name/:graphId", projectHandler);

const digestHandler = handle(async (req, res) => {
  const { name, graphId } = projectKey(req);
  const { ref, graph } = await resolveProject(name, graphId, requestRoot(req));
  res.set("Cache-Control", "no-cache");
  res.type("text/markdown; charset=utf-8").send(renderDigest(graph, graphIdFromPath(ref.graphPath)));
});
app.get("/api/digest/:name", digestHandler);
app.get("/api/digest/:name/:graphId", digestHandler);

const exportHandler = handle(async (req, res) => {
  const { name, graphId } = projectKey(req);
  const { ref, graph } = await resolveProject(name, graphId, requestRoot(req));
  const gid = graphIdFromPath(ref.graphPath);
  // the main graph keeps the classic name; named graphs qualify it
  const filename = gid === "graph" ? "planning.md" : `planning-${gid}.md`;
  res
    .type("text/markdown; charset=utf-8")
    .set("Content-Disposition", `attachment; filename="${filename}"`)
    .send(renderPlanningMd(graph, gid === "graph" ? undefined : gid));
});
app.get("/api/export/:name", exportHandler);
app.get("/api/export/:name/:graphId", exportHandler);

app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  let status = 500;
  if (err instanceof HttpError) status = err.status;
  else if (err instanceof ProjectNotFoundError) status = 404;
  else if (err instanceof GraphError) status = 422;
  const message = err instanceof Error ? err.message : String(err);
  if (status === 500) console.error(err);
  res.set("Cache-Control", "no-store");
  res.status(status).json({ error: message });
});

try {
  const publicDir = await resolvePublicDir();
  app.use(express.static(publicDir));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}

app.listen(PORT, HOST, () => {
  console.log(`opencode-graph web UI: http://${HOST}:${PORT} (read-only, global registry)`);
});
