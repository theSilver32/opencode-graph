import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z, ZodError } from "zod";
import { GraphSchema, createEmptyGraph, type Graph } from "./schema.js";

const OPENDIR_NAME = ".opencode";
const GRAPH_FILE_NAME = "graph.json";
const GRAPHS_DIR_NAME = "graphs";
const MAX_WALK_UP = 10;

/** Respect XDG_CONFIG_HOME on Linux; fall back to ~/.config. */
function configHome(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg && xdg.trim() !== "" && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".config");
}

const REGISTRY_DIR = path.join(configHome(), "opencode-graphs");
const REGISTRY_PATH = path.join(REGISTRY_DIR, "index.json");

/** No graph.json found walking up from cwd: init_project is required. */
export class ProjectNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectNotFoundError";
  }
}

/** File exists but is invalid (corrupt JSON, schema violation, unknown version). */
export class GraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GraphError";
  }
}

export interface ProjectRef {
  root: string;
  graphPath: string;
  project: string;
}

export interface RegistryEntry {
  project: string;
  path: string;
  graphPath: string;
  updatedAt: string;
}

const RegistryFileSchema = z.object({
  version: z.literal(1),
  projects: z.array(
    z.object({
      project: z.string(),
      path: z.string(),
      graphPath: z.string(),
      updatedAt: z.string().datetime(),
    }),
  ),
});
type RegistryFile = z.infer<typeof RegistryFileSchema>;

function nowIso(): string {
  return new Date().toISOString();
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/** Atomic write: tmp + rename, so readers never see partial JSON. */
async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  try {
    await fs.rename(tmp, filePath);
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

/** Paths walking up from startDir to the filesystem root (or MAX_WALK_UP levels). */
function walkUp(startDir: string): string[] {
  const dirs: string[] = [];
  let dir = path.resolve(startDir);
  for (let i = 0; i < MAX_WALK_UP; i++) {
    dirs.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dirs;
}

/**
 * Walk up from startDir to the nearest existing graph.
 * The project identity is the folder that contains `.opencode/graph.json`.
 */
export async function findGraph(startDir: string): Promise<ProjectRef | null> {
  for (const dir of walkUp(startDir)) {
    const graphPath = path.join(dir, OPENDIR_NAME, GRAPH_FILE_NAME);
    if (await fileExists(graphPath)) {
      return { root: dir, graphPath, project: path.basename(dir) };
    }
  }
  return null;
}

/** Where to create the graph: project root (git root, nearest `.opencode/`, or cwd). */
export async function resolveInitLocation(startDir: string): Promise<ProjectRef> {
  const root = await resolveProjectAnchor(startDir);
  return {
    root,
    graphPath: path.join(root, OPENDIR_NAME, GRAPH_FILE_NAME),
    project: path.basename(root),
  };
}

// --- Multi-graph (D11-D13): a folder can hold several graphs ---------------------

/** Graph name = file stem (graph.json -> "graph", graphs/ui.json -> "ui"). */
export function graphIdFromPath(graphPath: string): string {
  return path.basename(graphPath, ".json");
}

/** Path of a named graph: `.opencode/graphs/<name>.json`. */
export function namedGraphPath(root: string, name: string): string {
  return path.join(root, OPENDIR_NAME, GRAPHS_DIR_NAME, `${name}.json`);
}

/** Slugify a graph name (lowercase, dashes). */
export function sanitizeGraphName(name: string): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug) throw new GraphError(`Invalid graph name: "${name}"`);
  return slug;
}

/**
 * Project root: the nearest folder (walking up from startDir) that contains
 * `.opencode/`, even without any graph inside.
 */
export async function findProjectRoot(startDir: string): Promise<string | null> {
  for (const dir of walkUp(startDir)) {
    if (await isDir(path.join(dir, OPENDIR_NAME))) return dir;
  }
  return null;
}

/** Nearest git root (folder with `.git`, file or directory). */
async function findGitRoot(startDir: string): Promise<string | null> {
  for (const dir of walkUp(startDir)) {
    if (await fileExists(path.join(dir, ".git"))) return dir;
  }
  return null;
}

/**
 * Project root for init/read (the "graph in the root folder" fix):
 * - inside a git repo -> the repo root;
 * - otherwise the nearest folder (walking up) with `.opencode/`, but never `$HOME`
 *   (the home folder is not a project: this keeps graphs out of it);
 * - otherwise the exact cwd.
 * Refuses `$HOME` as a project: init/read must point at the project folder.
 */
export async function resolveProjectAnchor(startDir: string): Promise<string> {
  const start = path.resolve(startDir);
  const home = path.resolve(os.homedir());
  const gitRoot = await findGitRoot(start);
  if (gitRoot) return gitRoot;
  for (const dir of walkUp(start)) {
    if (dir === home) continue; // the home folder is not a project
    if (await isDir(path.join(dir, OPENDIR_NAME))) return dir;
  }
  if (start === home) {
    throw new GraphError(
      `The project folder resolves to $HOME (${home}): pass cwd = the project folder instead of using the home folder.`,
    );
  }
  return start;
}

/** All graphs in the root (legacy `graph.json` + `.opencode/graphs/*.json`, stable order). */
export async function listGraphRefs(root: string): Promise<ProjectRef[]> {
  const refs: ProjectRef[] = [];
  const legacy = path.join(root, OPENDIR_NAME, GRAPH_FILE_NAME);
  if (await fileExists(legacy)) refs.push({ root, graphPath: legacy, project: path.basename(root) });
  let files: string[] = [];
  try {
    files = await fs.readdir(path.join(root, OPENDIR_NAME, GRAPHS_DIR_NAME));
  } catch {
    // no graphs/ folder -> only the legacy graph (or none)
  }
  for (const f of files.filter((f) => f.endsWith(".json")).sort()) {
    refs.push({ root, graphPath: path.join(root, OPENDIR_NAME, GRAPHS_DIR_NAME, f), project: path.basename(root) });
  }
  return refs;
}

/**
 * Selection rule (D12): 0 graphs -> instruction error; 1 -> automatic selection;
 * >1 -> the explicit id is required. Errors list the available graphs with their state.
 */
export async function resolveSelection(refs: ProjectRef[], id?: string): Promise<ProjectRef> {
  if (refs.length === 0) {
    throw new ProjectNotFoundError("No graph in the project folder. Call init_project to create one.");
  }
  const describe = async (): Promise<string> => {
    const parts: string[] = [];
    for (const r of refs) {
      let status = "missing";
      try {
        const g = await readGraph(r.graphPath);
        status = g.done ? "closed" : "open";
      } catch {
        // missing/corrupt file: report the "missing" state
      }
      parts.push(`${graphIdFromPath(r.graphPath)} (${status})`);
    }
    return parts.join(", ");
  };
  if (id !== undefined && id !== "") {
    const ref = refs.find((r) => graphIdFromPath(r.graphPath) === id);
    if (!ref) throw new GraphError(`Graph "${id}" not found. Available graphs: ${await describe()}.`);
    return ref;
  }
  if (refs.length === 1) return refs[0];
  throw new GraphError(`The folder contains multiple graphs: ${await describe()}. Select one by passing its name.`);
}

export function parseGraph(raw: string, graphPath: string): Graph {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    throw new GraphError(`Malformed JSON in ${graphPath}: ${(e as Error).message}`);
  }
  try {
    return GraphSchema.parse(json) as Graph;
  } catch (e) {
    if (e instanceof ZodError) {
      const issues = e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new GraphError(`Invalid graph in ${graphPath}: ${issues}`);
    }
    throw e;
  }
}

export async function readGraph(graphPath: string): Promise<Graph> {
  let raw: string;
  try {
    raw = await fs.readFile(graphPath, "utf8");
  } catch (e) {
    throw new GraphError(`Cannot read ${graphPath}: ${(e as Error).message}`);
  }
  return parseGraph(raw, graphPath);
}

/** Atomic read-modify-write on the graph in `ref`, with schema re-validation. */
export async function writeGraph(ref: ProjectRef, mutate: (g: Graph) => void): Promise<Graph> {
  const g = await readGraph(ref.graphPath);
  mutate(g);
  assertValid(g, ref.graphPath);
  g.meta.updatedAt = nowIso();
  await atomicWriteJson(ref.graphPath, g);
  await registerProject(ref);
  return g;
}

function assertValid(g: unknown, graphPath: string): void {
  try {
    GraphSchema.parse(g);
  } catch (e) {
    if (e instanceof ZodError) {
      const issues = e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
      throw new GraphError(`Invalid graph after modification (${graphPath}): ${issues}`);
    }
    throw e;
  }
}

/** Create an empty graph (init_project). Fails if the graph already exists. */
export async function initGraph(ref: ProjectRef): Promise<Graph> {
  if (await fileExists(ref.graphPath)) {
    throw new GraphError(`The graph already exists: ${ref.graphPath}`);
  }
  const g = createEmptyGraph(ref.project);
  await atomicWriteJson(ref.graphPath, g);
  await registerProject(ref);
  return g;
}

// --- Global project registry (auto-populated) ---------------------------------

async function readRegistry(): Promise<RegistryFile> {
  try {
    const raw = await fs.readFile(REGISTRY_PATH, "utf8");
    return RegistryFileSchema.parse(JSON.parse(raw));
  } catch {
    return { version: 1, projects: [] };
  }
}

export async function registerProject(ref: ProjectRef): Promise<void> {
  const reg = await readRegistry();
  const entry: RegistryEntry = {
    project: ref.project,
    path: ref.root,
    graphPath: ref.graphPath,
    updatedAt: nowIso(),
  };
  reg.projects = [entry, ...reg.projects.filter((p) => p.graphPath !== ref.graphPath)];
  await atomicWriteJson(REGISTRY_PATH, reg);
}

export async function unregisterProject(graphPath: string): Promise<void> {
  const reg = await readRegistry();
  await atomicWriteJson(REGISTRY_PATH, { version: 1, projects: reg.projects.filter((p) => p.graphPath !== graphPath) });
}

/** Delete the graph from disk and its entry from the global registry. */
export async function deleteGraphRef(ref: ProjectRef): Promise<void> {
  await fs.rm(ref.graphPath, { force: true }).catch(() => {});
  await unregisterProject(ref.graphPath);
}

/** Registered projects whose file still exists (the browser lists these). */
export async function listProjects(): Promise<RegistryEntry[]> {
  const reg = await readRegistry();
  const alive: RegistryEntry[] = [];
  for (const p of reg.projects) {
    if (await fileExists(p.graphPath)) alive.push(p);
  }
  return alive;
}
