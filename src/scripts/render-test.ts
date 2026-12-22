import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GraphSchema, createEmptyGraph } from "../core/schema.js";
import { renderDigest } from "../core/digest.js";
import { renderPlanningMd } from "../core/planning-md.js";
import * as wf from "../core/workflow.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const samplePath = path.join(here, "..", "..", "examples", "sample-graph.json");

let failures = 0;
function ok(label: string): void {
  console.log(`[ok] ${label}`);
}
function check(label: string, cond: boolean): void {
  if (cond) ok(label);
  else {
    failures++;
    console.error(`[FAIL] ${label}`);
  }
}

// --- Case 1: "live" graph with steps in progress (demo-app sample) -------------------

const sample = GraphSchema.parse(JSON.parse(readFileSync(samplePath, "utf8")));
const digest = renderDigest(sample);

console.log("──────────── DIGEST (demo-app) ────────────");
console.log(digest);
console.log("────────────────────────────────────────────");

check("digest: next action present", digest.includes("(work)"));
check("digest: active step highlighted", digest.includes("[*] s2"));
check("digest: planning with MCP servers used", digest.includes("- context7"));
check("digest: decisions present", digest.includes("d1"));
check("digest: plan gate confirmed by user", digest.includes("confirmed by user") && digest.includes("[mode: blocking]"));
check("digest: gate modes summary with override", digest.includes("Gates: plan=blocking, steps=auto (overrides: s2=blocking)"));
check("digest: start gate shown", digest.includes("[start: agent]"));
const digestLines = digest.trimEnd().split("\n").length;
check(`digest: compact (${digestLines} lines < 80)`, digestLines < 80);

const md = renderPlanningMd(sample);
console.log("──────────── PLANNING.MD (demo-app) ────────────");
console.log(md);
console.log("────────────────────────────────────────────");

check("planning.md: Planning section", md.includes("## Planning"));
check("planning.md: Execution section", md.includes("## Execution"));
check("planning.md: Done section", md.includes("## Done"));
check("planning.md: Completed tasks section", md.includes("## Completed tasks"));
check("planning.md: gate modes with override", md.includes("**Gate modes:** plan=blocking, steps=auto (overrides: s2=blocking)"));
check("planning.md: step with state and notes", md.includes("### s2 — GET /api/report endpoint `active`"));
check("planning.md: completion gate mode", md.includes("[mode: blocking]"));

// --- Case 2: closed graph (full flow in memory) ---------------------------

const closed = createEmptyGraph("closed-projects");
wf.setPlanning(closed, { purpose: "Trivial test task", approach: "a single step" });
wf.confirmPlan(closed);
wf.addStep(closed, "The only step");
wf.completeStep(closed, "s1", { what: "Done", why: "test" });
wf.closeProject(closed, "All done", "Verified by hand");

const closedDigest = renderDigest(closed);
console.log("──────────── DIGEST (closed-projects) ────────────");
console.log(closedDigest);
console.log("────────────────────────────────────────────");

check("closed digest: Done section present", closedDigest.includes("## Done"));
check("closed digest: next action closed", closedDigest.includes("(closed)"));
check("closed digest: archive populated", closedDigest.includes("## Completed tasks"));
check("closed digest: auto gates recorded by agent", closedDigest.includes("confirmed by agent") && closedDigest.includes("Gates: plan=auto, steps=auto"));

if (failures > 0) {
  console.error(`render-test FAILED (${failures} failures)`);
  process.exit(1);
} else {
  console.log("render-test OK");
}
