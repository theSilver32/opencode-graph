import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { unregisterProject } from "../core/store.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(here, "..", "server", "mcp.js");
const TMP_ROOT = path.join(os.tmpdir(), "opencode", "mcp-test");
const PROJECT_DIR = path.join(TMP_ROOT, "mcp-test-proj");
const SERVER_NAME = "opencode-graph";

let failures = 0;
function ok(label: string): void {
  console.log(`[ok] ${label}`);
}
function fail(label: string, detail?: unknown): void {
  failures++;
  console.error(`[FAIL] ${label}${detail !== undefined ? ` -> ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
}

/** Minimal MCP client: JSON-RPC over stdio, one message per line. */
class McpClient {
  private proc;
  private seq = 0;
  private pending = new Map<number, (r: any) => void>();
  private buffer = "";
  stderr = "";

  constructor(cwd: string) {
    this.proc = spawn(process.execPath, [SERVER_PATH], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stdout!.setEncoding("utf8");
    this.proc.stdout!.on("data", (c: string) => this.onData(c));
    this.proc.stderr!.on("data", (c: string) => {
      this.stderr += c;
    });
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const resolve = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        resolve(msg);
      }
    }
  }

  request(method: string, params?: unknown): Promise<any> {
    const id = ++this.seq;
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.pending.delete(id);
        fail(`timeout on ${method}`);
        resolve({ __timeout: true });
      }, 8000);
      this.pending.set(id, (msg: any) => {
        clearTimeout(t);
        resolve(msg);
      });
      this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }) + "\n");
    });
  }

  notify(method: string, params?: unknown): void {
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) }) + "\n");
  }

  kill(): void {
    this.proc.kill("SIGTERM");
  }
}

async function call(client: McpClient, name: string, args: Record<string, unknown> = {}): Promise<any> {
  const res = await client.request("tools/call", { name, arguments: args });
  return res.result ?? { error: res.error };
}

function textOf(result: any): string {
  return result?.content?.[0]?.text ?? "";
}

async function main(): Promise<void> {
  await fs.mkdir(PROJECT_DIR, { recursive: true });
  const client = new McpClient(PROJECT_DIR);
  try {
    // --- MCP handshake ---------------------------------------------------------
    const init = await client.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "mcp-test", version: "0.0.1" },
    });
    if (init.result?.serverInfo?.name === SERVER_NAME) ok(`initialize -> ${SERVER_NAME} v${init.result.serverInfo.version}`);
    else fail("initialize", init);
    const instr: string = init.result?.instructions ?? "";
    if (instr.includes("add_steps") && instr.includes("complete_step") && instr.includes("soft requirement") && instr.includes("tdd"))
      ok("initialize -> injected instructions (reduced flow + required skills)");
    else fail("instructions", instr.slice(0, 200));
    client.notify("notifications/initialized");

    const tools = await client.request("tools/list", {});
    const names: string[] = (tools.result?.tools ?? []).map((t: any) => t.name).sort();
    ok(`tools/list -> ${names.length} tools`);
    const expected = ["add_step", "add_steps", "advance", "close_project", "complete_step", "confirm_gate", "delete_graph", "init_project", "load_graph", "next_action", "reopen_project", "set_planning", "step_detail", "update_step"];
    const missing = expected.filter((n) => !names.includes(n));
    if (names.length === 14 && missing.length === 0) ok("all 14 expected tools present");
    else fail("missing/extra tools", { names, missing });

    // --- Full flow over the protocol --------------------------------------------
    let r = await call(client, "init_project");
    if (!r?.isError) ok(`init_project -> ${textOf(r).split("\n")[0]}`);
    else fail("init_project", textOf(r));

    r = await call(client, "load_graph");
    const digest1 = textOf(r);
    if (digest1.includes("# Graph: mcp-test-proj") && digest1.includes("(set_planning)")) ok("load_graph -> empty digest with next action set_planning");
    else fail("load_graph", digest1);

    r = await call(client, "set_planning", {
      purpose: "MCP test project",
      approach: "over the stdio protocol",
      decisions: [{ text: "Use the JSON-RPC client in the test", rationale: "end-to-end verification" }],
      mcpServers: [{ name: "context7", why: "SDK docs" }],
    });
    if (!r?.isError) ok("set_planning -> ok");
    else fail("set_planning", textOf(r));

    r = await call(client, "add_step", { title: "First step" });
    if (textOf(r).includes("s1") && textOf(r).includes("First step")) ok(`add_step -> ${textOf(r).split("\n")[0]}`);
    else fail("add_step", textOf(r));

    r = await call(client, "next_action");
    const naText = textOf(r);
    if (naText.includes("(confirm_plan)")) ok(`next_action -> ${naText}`);
    else fail("next_action", naText);

    r = await call(client, "update_step", { id: "s1", status: "active" });
    if (r?.isError === true && textOf(r).includes("Plan confirmation gate")) ok(`plan gate enforced -> ${textOf(r)}`);
    else fail("plan gate not enforced", r);

    r = await call(client, "confirm_gate", { target: "plan" });
    if (!r?.isError) ok("confirm_gate(plan) -> ok");
    else fail("confirm_gate(plan)", textOf(r));

    r = await call(client, "update_step", { id: "s1", status: "active" });
    if (!r?.isError) ok("s1 activated after the plan confirmation");
    else fail("s1 activation", textOf(r));

    r = await call(client, "advance", { id: "s1", what: "Work completed", why: "MCP verification" });
    if (textOf(r).includes("(ask_confirmation)")) ok("advance -> next action ask_confirmation");
    else fail("advance", textOf(r));

    r = await call(client, "confirm_gate", { target: "s1" });
    if (!r?.isError) ok("confirm_gate(s1) -> done");
    else fail("confirm_gate(s1)", textOf(r));

    r = await call(client, "close_project", { summary: "MCP test completed", verification: "mcp-test passed" });
    if (!r?.isError) ok("close_project -> ok");
    else fail("close_project", textOf(r));

    r = await call(client, "load_graph");
    const digest2 = textOf(r);
    if (digest2.includes("## Done") && digest2.includes("(closed)")) ok("final load_graph -> closed graph with a Done section");
    else fail("final load_graph", digest2);

    r = await call(client, "step_detail", { id: "s1" });
    const detail = textOf(r);
    if (detail.includes("- State: done") && detail.includes("Work completed")) ok("step_detail -> full notes and user gate");
    else fail("step_detail", detail);

    // --- Multi-graph + reopen + delete (over the protocol) -------------------------
    r = await call(client, "init_project");
    if (r?.isError && textOf(r).includes("name")) ok("init without name with existing graphs -> instructions");
    else fail("init without name", textOf(r));

    r = await call(client, "init_project", { name: "Part B" });
    if (!r?.isError && textOf(r).includes("part-b")) ok('init_project(name="Part B") -> graphs/part-b.json');
    else fail("named init_project", textOf(r));

    r = await call(client, "load_graph");
    const amb = textOf(r);
    if (r?.isError && amb.includes("part-b") && amb.includes("graph")) ok("ambiguous load_graph -> instruction error listing the graph names");
    else fail("ambiguous load_graph", amb);

    r = await call(client, "load_graph", { graph: "part-b" });
    const digestB = textOf(r);
    if (!r?.isError && digestB.includes("# Graph: mcp-test-proj / part-b")) ok('load_graph(graph="part-b") -> digest with the named header');
    else fail("load_graph part-b", digestB);

    r = await call(client, "set_planning", { graph: "part-b", purpose: "Part B of the project" });
    if (!r?.isError) ok("set_planning on the named graph -> ok");
    else fail("set_planning part-b", textOf(r));

    // --- Substeps over the protocol -------------------------------------------------
    r = await call(client, "add_step", { graph: "part-b", title: "Main step" });
    if (!r?.isError && textOf(r).includes("s1")) ok("add_step on the named graph -> s1");
    else fail("add_step part-b", textOf(r));

    r = await call(client, "add_step", { graph: "part-b", title: "Orphan", parent: "sx" });
    if (r?.isError && textOf(r).includes("does not exist")) ok("add_step(missing parent) -> instruction error");
    else fail("add_step orphan", r);

    r = await call(client, "confirm_gate", { graph: "part-b", target: "plan" });
    if (!r?.isError) ok("confirm_gate(plan) on part-b -> ok");
    else fail("confirm_gate part-b", textOf(r));

    r = await call(client, "update_step", { graph: "part-b", id: "s1", status: "active" });
    if (!r?.isError) ok("s1 active on part-b");
    else fail("s1 activation part-b", textOf(r));

    r = await call(client, "add_step", { graph: "part-b", title: "Substep", parent: "s1" });
    if (!r?.isError && textOf(r).includes("s1a") && textOf(r).includes("child of s1")) ok(`add_step(parent="s1") -> ${textOf(r).split("\n")[0]}`);
    else fail("add_step substep", textOf(r));

    r = await call(client, "update_step", { graph: "part-b", id: "s1a", status: "active" });
    if (!r?.isError) ok("substep active with its parent active");
    else fail("substep activation", textOf(r));

    r = await call(client, "advance", { graph: "part-b", id: "s1a", what: "Substep completed" });
    if (textOf(r).includes("(ask_confirmation)")) ok("advance on a substep -> ask_confirmation");
    else fail("advance substep", textOf(r));

    r = await call(client, "confirm_gate", { graph: "part-b", target: "s1a" });
    if (!r?.isError) ok("confirm_gate(s1a) -> done");
    else fail("confirm_gate s1a", textOf(r));

    r = await call(client, "advance", { graph: "part-b", id: "s1", what: "Main step completed" });
    if (textOf(r).includes("(ask_confirmation)")) ok("advance on the parent with its child closed -> ask_confirmation");
    else fail("advance parent", textOf(r));

    r = await call(client, "confirm_gate", { graph: "part-b", target: "s1" });
    if (!r?.isError) ok("confirm_gate(s1) -> done (part-b)");
    else fail("confirm_gate s1 part-b", textOf(r));

    r = await call(client, "close_project", { graph: "part-b", summary: "Substeps over the protocol", verification: "mcp-test substeps" });
    if (!r?.isError) ok("close_project part-b -> ok");
    else fail("close_project part-b", textOf(r));

    r = await call(client, "step_detail", { graph: "part-b", id: "s1a" });
    const detailSub = textOf(r);
    if (detailSub.includes("- Parent: s1") && detailSub.includes("- State: done")) ok("step_detail -> substep with parent and done state");
    else fail("step_detail substep", detailSub);

    r = await call(client, "reopen_project", { graph: "graph" });
    if (!r?.isError && textOf(r).includes("(close_project)")) ok("reopen_project -> reopened (next action close_project)");
    else fail("reopen_project", textOf(r));

    r = await call(client, "add_step", { graph: "graph", title: "Step after reopening" });
    if (!r?.isError && textOf(r).includes("s2")) ok('add_step(graph="graph") after reopen -> s2');
    else fail("add_step after reopen", textOf(r));

    r = await call(client, "update_step", { graph: "graph", id: "s2", status: "skipped" });
    if (!r?.isError) ok("s2 -> skipped");
    else fail("s2 skipped", textOf(r));

    r = await call(client, "add_steps", { graph: "graph", steps: [{ title: "Batch A", skills: ["tdd"] }, { title: "Batch B" }] });
    if (!r?.isError && textOf(r).includes("s3") && textOf(r).includes("s4")) ok("add_steps -> s3, s4 in one call");
    else fail("add_steps", textOf(r));

    r = await call(client, "complete_step", { graph: "graph", id: "s3", what: "Batch A done", why: "test" });
    if (!r?.isError && textOf(r).includes("completed")) ok("complete_step(s3) -> done in one call");
    else fail("complete_step s3", textOf(r));

    r = await call(client, "complete_step", { graph: "graph", id: "s4", what: "Batch B done" });
    if (!r?.isError) ok("complete_step(s4) -> done (auto-activation)");
    else fail("complete_step s4", textOf(r));

    r = await call(client, "step_detail", { graph: "graph", id: "s3" });
    if (!r?.isError && textOf(r).includes("- Skills: tdd")) ok("step_detail -> step skills");
    else fail("step_detail skills", textOf(r));

    r = await call(client, "close_project", { graph: "graph", summary: "Re-closed after reopening", verification: "mcp-test multi" });
    if (!r?.isError) ok("close_project after reopen -> ok");
    else fail("close_project after reopen", textOf(r));

    r = await call(client, "load_graph", { graph: "graph" });
    const digest3 = textOf(r);
    if (digest3.includes("## Previous closures") && digest3.includes("## Done")) ok("final digest -> Done + previous closure in history");
    else fail("digest after re-closing", digest3);

    r = await call(client, "delete_graph", { graph: "part-b" });
    if (!r?.isError && textOf(r).includes("deleted")) ok("delete_graph(part-b) -> ok");
    else fail("delete_graph", textOf(r));

    let partBGone = false;
    try {
      await fs.access(path.join(PROJECT_DIR, ".opencode", "graphs", "part-b.json"));
    } catch {
      partBGone = true;
    }
    if (partBGone) ok("named graph file removed from disk");
    else fail("named graph file still present");

    r = await call(client, "load_graph");
    if (!r?.isError && textOf(r).includes("(closed)")) ok("after delete -> auto-selection (single closed graph)");
    else fail("selection after delete", textOf(r));
  } finally {
    client.kill();
    await unregisterProject(path.join(PROJECT_DIR, ".opencode", "graph.json")).catch(() => {});
    await unregisterProject(path.join(PROJECT_DIR, ".opencode", "graphs", "part-b.json")).catch(() => {});
    await fs.rm(TMP_ROOT, { recursive: true, force: true }).catch(() => {});
    if (client.stderr.trim()) console.error("server stderr:", client.stderr.slice(0, 2000));
  }

  if (failures > 0) {
    console.error(`mcp-test FAILED (${failures} failures)`);
    process.exitCode = 1;
  } else {
    console.log("mcp-test OK");
  }
}

await main();
