import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GraphSchema, createEmptyGraph } from "../core/schema.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const samplePath = path.join(here, "..", "..", "examples", "sample-graph.json");

const raw = readFileSync(samplePath, "utf8");

// 1) The valid sample must be accepted by the schema.
const parsed = GraphSchema.parse(JSON.parse(raw));
console.log(
  `[ok] valid sample -> project="${parsed.meta.project}" steps=${parsed.steps.length} decisions=${parsed.planning.decisions.length} mcp=${parsed.planning.mcpServers.length}`,
);

// 2) Factory + JSON round-trip: an empty graph must be valid.
const fresh = createEmptyGraph("clean-project");
const roundTrip = GraphSchema.parse(JSON.parse(JSON.stringify(fresh)));
console.log(
  `[ok] empty graph -> project="${roundTrip.meta.project}" version=${roundTrip.version} steps=${roundTrip.steps.length}`,
);

// 3) Invalid cases: they must be rejected.
function expectReject(label: string, mutate: (g: any) => void): void {
  const bad = JSON.parse(raw);
  mutate(bad);
  try {
    GraphSchema.parse(bad);
    console.error(`[FAIL] ${label} accepted`);
    process.exitCode = 1;
  } catch {
    console.log(`[ok] ${label} rejected`);
  }
}

expectReject("invalid state", (g) => {
  g.steps[0].status = "nonsense";
});
expectReject("unsupported version", (g) => {
  g.version = 999;
});
expectReject("non-ISO timestamp", (g) => {
  g.meta.updatedAt = "yesterday";
});
expectReject("gate confirmed by invalid actor 'model'", (g) => {
  g.steps[0].gate.confirmedBy = "model";
});

if (process.exitCode === 1) {
  console.error("round-trip FAILED");
} else {
  console.log("round-trip OK");
}
