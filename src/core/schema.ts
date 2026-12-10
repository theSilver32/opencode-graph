import { z } from "zod";

/** Current graph.json format version (migrations live in the store). */
export const GRAPH_VERSION = 1 as const;

// --- States and gates ---------------------------------------------------------

export const StepStatusSchema = z.enum([
  "pending",
  "active",
  "proposed",
  "done",
  "blocked",
  "skipped",
]);
export type StepStatus = z.infer<typeof StepStatusSchema>;

/** Confirmation gate: a gate is satisfied only when confirmed by the user. */
export const GateSchema = z.object({
  confirmedBy: z.enum(["user"]).nullable(),
  confirmedAt: z.string().datetime().nullable(),
});
export type Gate = z.infer<typeof GateSchema>;

// --- Step (Execution section) ---------------------------------------------------

export const NotesSchema = z.object({
  what: z.string(),
  why: z.string(),
  complications: z.string(),
});
export type Notes = z.infer<typeof NotesSchema>;

export const StepSchema = z.object({
  id: z.string().min(1),
  /** Parent in the step graph (absent = top-level step of the chain). */
  parent: z.string().min(1).optional(),
  title: z.string().min(1),
  status: StepStatusSchema,
  gate: GateSchema,
  notes: NotesSchema,
  /** Skills to load (by name) while working on this step. */
  skills: z.array(z.string().min(1)).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Step = z.infer<typeof StepSchema>;

// --- Planning (Planning section) -----------------------------------------------

export const DecisionSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  rationale: z.string(),
});
export type Decision = z.infer<typeof DecisionSchema>;

/** MCP server used in the project and why. */
export const McpUsedSchema = z.object({ name: z.string().min(1), why: z.string() });
export type McpUsed = z.infer<typeof McpUsedSchema>;

export const PlanningSchema = z.object({
  purpose: z.string(),
  approach: z.string(),
  decisions: z.array(DecisionSchema),
  mcpServers: z.array(McpUsedSchema),
  /** Plan confirmation gate: satisfied only when confirmed by the user. */
  confirmedBy: z.enum(["user"]).nullable(),
  confirmedAt: z.string().datetime().nullable(),
});
export type Planning = z.infer<typeof PlanningSchema>;

// --- Done / Completed tasks ------------------------------------------------------

export const DoneSchema = z.object({
  summary: z.string(),
  verification: z.string(),
  at: z.string().datetime(),
});
export type Done = z.infer<typeof DoneSchema>;

/** A previous closure (the graph was reopened with reopen_project). */
export const ReopenEntrySchema = z.object({
  summary: z.string(),
  verification: z.string(),
  at: z.string().datetime(),
});
export type ReopenEntry = z.infer<typeof ReopenEntrySchema>;

/** A completed task, archived in 1-2 lines. */
export const ArchiveEntrySchema = z.object({
  task: z.string(),
  summary: z.string(),
  at: z.string().datetime(),
});
export type ArchiveEntry = z.infer<typeof ArchiveEntrySchema>;

// --- Full graph ------------------------------------------------------------------

export const GraphSchema = z.object({
  version: z.literal(GRAPH_VERSION),
  meta: z.object({
    project: z.string().min(1),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  }),
  planning: PlanningSchema,
  steps: z.array(StepSchema),
  done: DoneSchema.nullable(),
  /** Previous closures after reopenings (chronological, oldest first). */
  reopenHistory: z.array(ReopenEntrySchema).optional(),
  archive: z.array(ArchiveEntrySchema),
});
export type Graph = z.infer<typeof GraphSchema>;

/** Create an empty, valid graph for the given project. */
export function createEmptyGraph(project: string): Graph {
  const now = new Date().toISOString();
  return {
    version: GRAPH_VERSION,
    meta: { project, createdAt: now, updatedAt: now },
    planning: {
      purpose: "",
      approach: "",
      decisions: [],
      mcpServers: [],
      confirmedBy: null,
      confirmedAt: null,
    },
    steps: [],
    done: null,
    archive: [],
  };
}
