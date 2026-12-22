import type { Graph, Step, StepStatus } from "./schema.js";
import { gateModesSummary, nextAction, planGateMode } from "./workflow.js";

/**
 * Compact markdown digest of the graph: this is what the agent loads into
 * context at the start of a conversation (load_graph) and what the browser's
 * "Markdown" tab shows. One renderer, two consumers.
 */

const STATUS_MARK: Record<StepStatus, string> = {
  pending: "[ ]",
  active: "[*]",
  done: "[x]",
  blocked: "[!]",
  skipped: "[-]",
};

function truncate(s: string, max = 80): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? oneLine.slice(0, max - 1) + "…" : oneLine;
}

/** Step line + recursive children (two spaces of indentation per level). */
function stepTreeLines(g: Graph, s: Step, depth: number): string[] {
  const startNote = s.startGate?.confirmedBy ? ` [start: ${s.startGate.confirmedBy}]` : "";
  const gateNote = s.gate.confirmedBy ? ` [completed by ${s.gate.confirmedBy}]` : "";
  const skillsNote = s.skills.length > 0 ? ` [skills: ${s.skills.join(", ")}]` : "";
  const preview = s.notes.what ? ` — "${truncate(s.notes.what)}"` : "";
  const out = [
    `${"  ".repeat(depth)}- ${STATUS_MARK[s.status]} ${s.id} — ${s.title} (${s.status})${startNote}${gateNote}${skillsNote}${preview}`,
  ];
  for (const c of g.steps) {
    if (c.parent === s.id) out.push(...stepTreeLines(g, c, depth + 1));
  }
  return out;
}

export function renderDigest(g: Graph, graphId?: string): string {
  const na = nextAction(g);
  const doneCount = g.steps.filter((s) => s.status === "done").length;
  const skippedCount = g.steps.filter((s) => s.status === "skipped").length;

  const lines: string[] = [];
  lines.push(`# Graph: ${g.meta.project}${graphId ? ` / ${graphId}` : ""}`);
  lines.push(
    `Updated: ${g.meta.updatedAt} | State: ${g.done ? "closed" : "open"} | Gates: ${gateModesSummary(g)} | Steps: ${doneCount} done, ${skippedCount} skipped of ${g.steps.length}`,
  );
  lines.push("");

  lines.push("## Next action");
  lines.push(`(${na.action}) ${na.message}`);
  lines.push("");

  lines.push("## Steps");
  if (g.steps.length === 0) lines.push("(none)");
  for (const s of g.steps) {
    // top-level = no parent (or missing parent: defensive, still shown)
    if (s.parent && g.steps.some((x) => x.id === s.parent)) continue; // rendered under its parent
    lines.push(...stepTreeLines(g, s, 0));
  }
  lines.push("");

  lines.push("## Planning");
  lines.push(`- Purpose: ${g.planning.purpose || "(empty)"}`);
  lines.push(`- Approach: ${g.planning.approach || "(empty)"}`);
  if (g.planning.decisions.length > 0) {
    lines.push("- Decisions:");
    for (const d of g.planning.decisions) {
      lines.push(`  - ${d.id}: ${truncate(d.text)}${d.rationale ? ` (${truncate(d.rationale, 120)})` : ""}`);
    }
  } else {
    lines.push("- Decisions: (none)");
  }
  if (g.planning.mcpServers.length > 0) {
    lines.push("- MCP servers:");
    for (const m of g.planning.mcpServers) lines.push(`  - ${m.name} — ${truncate(m.why, 120)}`);
  } else {
    lines.push("- MCP servers: (none)");
  }
  lines.push(
    `- Plan gate: ${g.planning.confirmedBy ? `confirmed by ${g.planning.confirmedBy} (${g.planning.confirmedAt})` : "NOT confirmed"} [mode: ${planGateMode(g)}]`,
  );
  lines.push("");

  if (g.done) {
    lines.push("## Done");
    lines.push(`- Summary: ${truncate(g.done.summary, 200)}`);
    lines.push(`- Verification: ${truncate(g.done.verification, 200)}`);
    lines.push(`- Closed: ${g.done.at}`);
    lines.push("");
  }

  const reopenHistory = g.reopenHistory ?? [];
  if (reopenHistory.length > 0) {
    lines.push("## Previous closures");
    for (const r of reopenHistory) lines.push(`- ${r.at} — ${truncate(r.summary, 200)}`);
    lines.push("");
  }

  if (g.archive.length > 0) {
    lines.push("## Completed tasks");
    for (const a of g.archive) lines.push(`- ${a.at} — ${truncate(a.task)}: ${truncate(a.summary, 120)}`);
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}
