import type { Graph } from "./schema.js";
import { gateModesSummary, planGateMode, stepGateMode } from "./workflow.js";

/**
 * Full reconstruction of the classic planning.md from the graph. Generated only
 * in the browser (export/download): the agent no longer writes this file.
 * Sections mirror the AGENTS.md format:
 * Planning / Execution / Done / Completed tasks.
 */

/** Depth in the step graph (0 = main chain); defensive against cycles. */
function depthOf(g: Graph, s: { parent?: string }): number {
  let d = 0;
  let cur = s.parent;
  const seen = new Set<string>();
  while (cur && d < 8) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const p = g.steps.find((x) => x.id === cur);
    cur = p?.parent;
    d++;
  }
  return Math.min(d, 3); // cap at #######: markdown does not go deeper
}

export function renderPlanningMd(g: Graph, graphId?: string): string {
  const lines: string[] = [];
  lines.push(`# Planning — ${g.meta.project}${graphId ? ` / ${graphId}` : ""}`);
  lines.push("");

  lines.push("## Planning");
  lines.push("");
  lines.push(`- **Purpose:** ${g.planning.purpose || "(empty)"}`);
  lines.push(`- **Approach:** ${g.planning.approach || "(empty)"}`);
  if (g.planning.decisions.length > 0) {
    lines.push("- **Decisions:**");
    for (const d of g.planning.decisions) {
      lines.push(`  - ${d.id}: ${d.text}${d.rationale ? ` — *${d.rationale}*` : ""}`);
    }
  } else {
    lines.push("- **Decisions:** (none)");
  }
  if (g.planning.mcpServers.length > 0) {
    lines.push("- **MCP servers:**");
    for (const m of g.planning.mcpServers) lines.push(`  - ${m.name}: ${m.why}`);
  } else {
    lines.push("- **MCP servers:** (none)");
  }
  lines.push(`- **Gate modes:** ${gateModesSummary(g)}`);
  lines.push(
    `- **Plan gate:** ${g.planning.confirmedBy ? `confirmed by ${g.planning.confirmedBy} (${g.planning.confirmedAt})` : "(not confirmed)"} [mode: ${planGateMode(g)}]`,
  );
  lines.push("");

  lines.push("## Execution");
  lines.push("");
  if (g.steps.length === 0) lines.push("(no steps)");
  for (const s of g.steps) {
    // substeps are nested under their parent (deeper heading level)
    const depth = depthOf(g, s);
    lines.push(`${"#".repeat(3 + depth)} ${s.id} — ${s.title} \`${s.status}\``);
    lines.push("");
    if (depth > 0) lines.push(`- **Parent:** ${s.parent}`);
    if (s.notes.what) lines.push(`- **What:** ${s.notes.what}`);
    if (s.notes.why) lines.push(`- **Why:** ${s.notes.why}`);
    if (s.notes.complications) lines.push(`- **Complications:** ${s.notes.complications}`);
    if (!s.notes.what && !s.notes.why && !s.notes.complications) lines.push("- *(no notes)*");
    lines.push(
      `- **Start gate:** ${s.startGate?.confirmedBy ? `confirmed by ${s.startGate.confirmedBy} (${s.startGate.confirmedAt})` : "(not started)"}`,
    );
    lines.push(
      `- **Completion gate:** ${s.gate.confirmedBy ? `confirmed by ${s.gate.confirmedBy} (${s.gate.confirmedAt})` : "(not completed)"} [mode: ${stepGateMode(g, s.id)}]`,
    );
    lines.push("");
  }

  lines.push("## Done");
  lines.push("");
  if (g.done) {
    lines.push(`- **Summary:** ${g.done.summary}`);
    lines.push(`- **Verification:** ${g.done.verification}`);
    lines.push(`- **Closed:** ${g.done.at}`);
  } else {
    lines.push("- (to be filled in when the project closes)");
  }
  lines.push("");

  lines.push("## Completed tasks");
  lines.push("");
  if (g.archive.length === 0) {
    lines.push("- (none)");
  } else {
    for (const a of g.archive) lines.push(`- ${a.at} — **${a.task}:** ${a.summary}`);
  }
  lines.push("");

  return lines.join("\n");
}
