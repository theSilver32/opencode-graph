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
const XDG_ROOT = path.join(TMP_ROOT, "xdg");
process.env.XDG_CONFIG_HOME = XDG_ROOT;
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
    this.proc = spawn(process.execPath, [SERVER_PATH], {
      cwd,
      env: { ...process.env, XDG_CONFIG_HOME: XDG_ROOT },
      stdio: ["pipe", "pipe", "pipe"],
    });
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
    if (
      instr.includes("set_gate_mode") &&
      instr.includes("confirm_gate") &&
      instr.includes("blocking") &&
      instr.includes("auto") &&
      instr.includes("soft requirement") &&
      instr.includes("tdd")
    )
      ok("initialize -> injected instructions (gate modes + required skills)");
    else fail("instructions", instr.slice(0, 200));
    client.notify("notifications/initialized");

    const tools = await client.request("tools/list", {});
    const names: string[] = (tools.result?.tools ?? []).map((t: any) => t.name).sort();
    ok(`tools/list -> ${names.length} tools`);
    const expected = ["add_step", "add_steps", "close_project", "complete_step", "confirm_gate", "delete_graph", "init_project", "load_graph", "next_action", "reopen_project", "set_gate_mode", "set_planning", "step_detail", "update_step"];
    const missing = expected.filter((n) => !names.includes(n));
    if (names.length === 14 && missing.length === 0) ok("all 14 expected tools present (advance removed, set_gate_mode added)");
    else fail("missing/extra tools", { names, missing });

    // --- Full flow over the protocol (auto gates + auto-chain) ------------------
    let r = await call(client, "init_project");
    if (!r?.isError) ok(`init_project -> ${textOf(r).split("\n")[0]}`);
    else fail("init_project", textOf(r));

    r = await call(client, "load_graph");
    const digest1 = textOf(r);
    if (digest1.includes("# Graph: mcp-test-proj") && digest1.includes("(set_planning)") && digest1.includes("Gates: plan=auto, steps=auto"))
      ok("load_graph -> empty digest with next action set_planning + auto gates");
    else fail("load_graph", digest1);

    r = await call(client, "set_planning", {
      purpose: "MCP test project",
      approach: "over the stdio protocol",
      decisions: [{ text: "Use the JSON-RPC client in the test", rationale: "end-to-end verification" }],
      mcpServers: [{ name: "context7", why: "SDK docs" }],
    });
    if (!r?.isError) ok("set_planning -> ok");
    else fail("set_planning", textOf(r));

    r = await call(client, "set_planning", {
      decisions: [
        { id: "d1", text: "First explicit" },
        { id: "d2", text: "Second explicit" },
        { text: "Generated auto", rationale: "must skip used ids" },
      ],
    });
    if (!r?.isError) ok("set_planning with mixed explicit/generated decision ids -> ok");
    else fail("set_planning decision ids", textOf(r));
    r = await call(client, "load_graph");
    const decisionsDigest = textOf(r);
    if (decisionsDigest.includes("d1: First explicit") && decisionsDigest.includes("d2: Second explicit") && decisionsDigest.includes("d3: Generated auto"))
      ok("generated decision id skips explicit ids (d3)");
    else fail("generated decision id", decisionsDigest.split("## Planning")[1] ?? decisionsDigest);

    r = await call(client, "add_step", { title: "First step" });
    if (r?.isError && textOf(r).includes("Plan confirmation gate")) ok("add_step before plan confirmation -> plan gate error");
    else fail("plan gate on add_step", r);

    r = await call(client, "next_action");
    const naText = textOf(r);
    if (naText.includes("(confirm_plan)")) ok(`next_action -> ${naText}`);
    else fail("next_action", naText);

    r = await call(client, "confirm_gate", { target: "plan" });
    if (!r?.isError) ok("confirm_gate(plan) -> ok in auto mode");
    else fail("confirm_gate(plan)", textOf(r));

    r = await call(client, "load_graph");
    if (textOf(r).includes("Plan gate: confirmed by agent")) ok("auto plan confirmation recorded agent");
    else fail("plan gate actor", textOf(r));

    r = await call(client, "add_step", { title: "First step" });
    if (!r?.isError && textOf(r).includes("s1") && textOf(r).includes("(active)")) ok(`add_step -> auto-started ${textOf(r).split("\n")[0]}`);
    else fail("add_step auto-start", textOf(r));

    r = await call(client, "add_steps", { steps: [{ title: "Second step" }] });
    if (!r?.isError && textOf(r).includes("s2") && textOf(r).includes("pending")) ok(`add_steps -> ${textOf(r).split("\n")[0]}`);
    else fail("add_steps", textOf(r));

    r = await call(client, "update_step", { id: "s2", status: "active" });
    if (r?.isError && textOf(r).includes("confirm_gate")) ok("update_step cannot start a pending step");
    else fail("pending step via update_step", r);

    r = await call(client, "next_action");
    if (textOf(r).includes("(work)") && textOf(r).includes("s1") && textOf(r).includes("do not wait for the user")) ok("next_action -> work (auto complete hint)");
    else fail("next_action work", textOf(r));

    r = await call(client, "step_detail", { id: "s1" });
    if (textOf(r).includes("- State: active") && textOf(r).includes("- Gate mode: auto") && textOf(r).includes("- Start gate: confirmed by agent"))
      ok("step_detail -> active step with agent start gate + auto mode");
    else fail("step_detail active", textOf(r));

    r = await call(client, "complete_step", { id: "s1", what: "Work completed", why: "MCP verification" });
    if (!r?.isError && textOf(r).includes("Step s1 completed") && textOf(r).includes("s2")) ok("complete_step(s1) -> done + auto-starts s2");
    else fail("complete_step s1", textOf(r));

    r = await call(client, "step_detail", { id: "s1" });
    const detail = textOf(r);
    if (detail.includes("- State: done") && detail.includes("Work completed") && detail.includes("- Completion gate: confirmed by agent"))
      ok("step_detail -> done notes + agent completion gate");
    else fail("step_detail done", detail);

    r = await call(client, "update_step", {
      id: "s2",
      title: "Second renamed",
      skills: ["tdd"],
      status: "blocked",
      notes: { why: "blocked for combo test" },
    });
    if (!r?.isError) ok("update_step with status + title + skills -> ok");
    else fail("update_step combo", textOf(r));
    r = await call(client, "step_detail", { id: "s2" });
    const comboDetail = textOf(r);
    if (comboDetail.includes("Second renamed") && comboDetail.includes("- State: blocked") && comboDetail.includes("- Skills: tdd") && comboDetail.includes("blocked for combo test"))
      ok("update_step applies title, skills and status together");
    else fail("update_step combo detail", comboDetail);
    r = await call(client, "update_step", { id: "s2", status: "active" });
    if (!r?.isError) ok("update_step blocked -> active after combo -> ok");
    else fail("update_step unblock", textOf(r));

    r = await call(client, "complete_step", { id: "s2", what: "Second completed" });
    if (!r?.isError && textOf(r).includes("(close_project)")) ok("complete_step(s2) -> next action close_project");
    else fail("complete_step s2", textOf(r));

    r = await call(client, "close_project", { summary: "MCP test completed", verification: "mcp-test passed" });
    if (!r?.isError) ok("close_project -> ok");
    else fail("close_project", textOf(r));

    r = await call(client, "load_graph");
    const digest2 = textOf(r);
    if (digest2.includes("## Done") && digest2.includes("(closed)")) ok("final load_graph -> closed graph with a Done section");
    else fail("final load_graph", digest2);

    r = await call(client, "set_gate_mode", { target: "plan", mode: "blocking" });
    if (r?.isError && textOf(r).includes("closed")) ok("closed graph rejects set_gate_mode (read-only)");
    else fail("set_gate_mode on closed graph", r);

    // --- Plan edit invalidation + reopen --------------------------------------------
    r = await call(client, "reopen_project");
    if (!r?.isError) ok("reopen_project -> ok");
    else fail("reopen_project", textOf(r));

    r = await call(client, "add_step", { title: "Step after reopening" });
    if (!r?.isError && textOf(r).includes("s3") && textOf(r).includes("(active)")) ok("add_step after reopen -> s3 auto-started (plan still confirmed)");
    else fail("add_step after reopen", textOf(r));

    r = await call(client, "set_planning", { purpose: "MCP test project v2" });
    if (!r?.isError && textOf(r).includes("reset")) ok("set_planning with changed content resets the plan gate");
    else fail("set_planning edit reset", textOf(r));

    r = await call(client, "next_action");
    if (textOf(r).includes("(confirm_plan)")) ok("next_action after plan reset -> confirm_plan");
    else fail("next_action after reset", textOf(r));

    r = await call(client, "complete_step", { id: "s3", what: "Should fail" });
    if (r?.isError && textOf(r).includes("Plan confirmation gate")) ok("complete_step after plan reset -> plan gate error");
    else fail("complete_step after plan reset", r);

    r = await call(client, "confirm_gate", { target: "plan" });
    if (!r?.isError) ok("confirm_gate(plan) after reset -> ok");
    else fail("confirm_gate(plan) after reset", textOf(r));

    r = await call(client, "complete_step", { id: "s3", what: "Reopened work done" });
    if (!r?.isError) ok("complete_step(s3) after reconfirm -> ok");
    else fail("complete_step s3", textOf(r));

    r = await call(client, "close_project", { summary: "Re-closed", verification: "mcp-test" });
    if (!r?.isError) ok("close_project after reopen -> ok");
    else fail("close_project after reopen", textOf(r));

    // --- Multi-graph: blocking modes over the protocol --------------------------------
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

    r = await call(client, "set_gate_mode", { graph: "part-b", target: ["nope"], mode: "blocking" });
    if (r?.isError && textOf(r).includes("does not exist")) ok("set_gate_mode with unknown step id -> error");
    else fail("set_gate_mode unknown id", r);

    r = await call(client, "set_gate_mode", { graph: "part-b", target: "all", mode: "blocking" });
    if (!r?.isError && textOf(r).includes("plan=blocking, steps=blocking")) ok("set_gate_mode(all, blocking) -> plan + steps blocking");
    else fail("set_gate_mode all blocking", textOf(r));

    r = await call(client, "next_action", { graph: "part-b" });
    if (textOf(r).includes("(confirm_plan)") && textOf(r).includes("EXPLICIT")) ok("blocking plan next_action asks for explicit user approval");
    else fail("blocking plan next_action", textOf(r));

    r = await call(client, "confirm_gate", { graph: "part-b", target: "plan" });
    if (!r?.isError) ok("confirm_gate(plan) on part-b (blocking) -> ok after approval");
    else fail("confirm_gate part-b", textOf(r));

    r = await call(client, "load_graph", { graph: "part-b" });
    const digestBlocking = textOf(r);
    if (digestBlocking.includes("Plan gate: confirmed by user") && digestBlocking.includes("[mode: blocking]")) ok("blocking plan confirmation recorded user");
    else fail("blocking plan actor", digestBlocking);

    r = await call(client, "add_steps", { graph: "part-b", steps: [{ title: "Main step" }, { title: "Next step" }] });
    if (!r?.isError && textOf(r).includes("s1") && textOf(r).includes("s2")) ok("add_steps on part-b -> s1 active, s2 pending");
    else fail("add_steps part-b", textOf(r));

    r = await call(client, "set_gate_mode", { graph: "part-b", target: ["s2"], mode: "auto" });
    if (!r?.isError && textOf(r).includes("overrides: s2=auto")) ok("set_gate_mode([s2], auto) -> per-step override");
    else fail("set_gate_mode override", textOf(r));

    r = await call(client, "complete_step", { graph: "part-b", id: "s1", what: "Main step completed" });
    if (!r?.isError && textOf(r).includes("s2")) ok("complete_step(s1) blocking -> done + auto-starts s2");
    else fail("complete_step part-b s1", textOf(r));

    r = await call(client, "step_detail", { graph: "part-b", id: "s1" });
    if (textOf(r).includes("- Gate mode: blocking") && textOf(r).includes("- Completion gate: confirmed by user"))
      ok("blocking step completion recorded user");
    else fail("blocking step gate actor", textOf(r));

    r = await call(client, "complete_step", { graph: "part-b", id: "s2", what: "Next step completed" });
    if (!r?.isError) ok("complete_step(s2) with auto override -> ok");
    else fail("complete_step part-b s2", textOf(r));

    r = await call(client, "step_detail", { graph: "part-b", id: "s2" });
    if (textOf(r).includes("- Gate mode: auto") && textOf(r).includes("- Completion gate: confirmed by agent"))
      ok("per-step auto override recorded agent");
    else fail("override step gate actor", textOf(r));

    r = await call(client, "set_gate_mode", { graph: "part-b", target: "all", mode: "auto" });
    if (!r?.isError && textOf(r).includes("plan=auto, steps=auto") && !textOf(r).includes("overrides:")) ok("set_gate_mode(all, auto) clears overrides");
    else fail("set_gate_mode all auto", textOf(r));

    // --- Substeps over the protocol ---------------------------------------------------
    r = await call(client, "add_step", { graph: "part-b", title: "Parent step" });
    if (!r?.isError && textOf(r).includes("s3") && textOf(r).includes("(active)")) ok("add_step after completed chain -> s3 auto-started");
    else fail("add_step part-b s3", textOf(r));

    r = await call(client, "add_step", { graph: "part-b", title: "Sub a", parent: "s3" });
    if (!r?.isError && textOf(r).includes("s3a") && textOf(r).includes("child of s3") && textOf(r).includes("(active)"))
      ok(`add_step(parent="s3") -> auto-started s3a`);
    else fail("add_step substep", textOf(r));

    r = await call(client, "add_steps", { graph: "part-b", steps: [{ title: "Sub b", parent: "s3" }, { title: "Sub c", parent: "s3" }] });
    if (!r?.isError && textOf(r).includes("s3b") && textOf(r).includes("s3c") && textOf(r).includes("pending")) ok("add_steps substeps -> s3b, s3c pending");
    else fail("add_steps substeps", textOf(r));

    r = await call(client, "complete_step", { graph: "part-b", id: "s3a", what: "Sub a done" });
    if (!r?.isError && textOf(r).includes("s3b") && textOf(r).includes("(work)")) ok("complete_step(s3a) -> auto-starts sibling s3b");
    else fail("complete_step s3a", textOf(r));

    r = await call(client, "complete_step", { graph: "part-b", id: "s3", what: "Too early" });
    if (r?.isError && textOf(r).includes("open substeps")) ok("complete_step(parent with open substeps) -> error");
    else fail("open substeps gate", r);

    r = await call(client, "complete_step", { graph: "part-b", id: "s3b", what: "Sub b done" });
    if (!r?.isError && textOf(r).includes("s3c")) ok("complete_step(s3b) -> auto-starts s3c");
    else fail("complete_step s3b", textOf(r));

    r = await call(client, "complete_step", { graph: "part-b", id: "s3c", what: "Sub c done" });
    if (!r?.isError) ok("complete_step(s3c) -> ok");
    else fail("complete_step s3c", textOf(r));

    r = await call(client, "complete_step", { graph: "part-b", id: "s3", what: "Parent step completed" });
    if (!r?.isError && textOf(r).includes("(close_project)")) ok("complete_step(s3) after children closed -> close_project");
    else fail("complete_step s3", textOf(r));

    r = await call(client, "close_project", { graph: "part-b", summary: "Substeps over the protocol", verification: "mcp-test substeps" });
    if (!r?.isError) ok("close_project part-b -> ok");
    else fail("close_project part-b", textOf(r));

    r = await call(client, "step_detail", { graph: "part-b", id: "s3a" });
    const detailSub = textOf(r);
    if (detailSub.includes("- Parent: s3") && detailSub.includes("- State: done")) ok("step_detail -> substep with parent and done state");
    else fail("step_detail substep", detailSub);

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
    const digest3 = textOf(r);
    if (!r?.isError && digest3.includes("(closed)") && digest3.includes("## Previous closures")) ok("after delete -> auto-selection (single closed graph with history)");
    else fail("selection after delete", digest3);

    // --- Skipped step + skills + second reopen -----------------------------------------
    r = await call(client, "reopen_project", { graph: "graph" });
    if (!r?.isError) ok("reopen_project(graph) -> ok");
    else fail("reopen_project graph", textOf(r));

    r = await call(client, "add_step", { graph: "graph", title: "Skip me" });
    if (!r?.isError && textOf(r).includes("s4") && textOf(r).includes("(active)")) ok("add_step after second reopen -> s4 auto-started");
    else fail("add_step s4", textOf(r));

    r = await call(client, "update_step", { graph: "graph", id: "s4", status: "skipped" });
    if (!r?.isError) ok("s4 -> skipped");
    else fail("s4 skipped", textOf(r));

    r = await call(client, "complete_step", { graph: "graph", id: "s4", what: "Should fail" });
    if (r?.isError && textOf(r).includes("skipped")) ok("complete_step on a skipped step -> error");
    else fail("complete_step skipped", r);

    r = await call(client, "add_steps", { graph: "graph", steps: [{ title: "Batch A", skills: ["tdd"] }, { title: "Batch B" }] });
    if (!r?.isError && textOf(r).includes("s5") && textOf(r).includes("s6")) ok("add_steps -> s5 (auto-started), s6 pending");
    else fail("add_steps graph", textOf(r));

    r = await call(client, "complete_step", { graph: "graph", id: "s5", what: "Batch A done", why: "test" });
    if (!r?.isError && textOf(r).includes("s6")) ok("complete_step(s5) -> auto-starts s6");
    else fail("complete_step s5", textOf(r));

    r = await call(client, "complete_step", { graph: "graph", id: "s6", what: "Batch B done" });
    if (!r?.isError) ok("complete_step(s6) -> ok");
    else fail("complete_step s6", textOf(r));

    r = await call(client, "step_detail", { graph: "graph", id: "s5" });
    if (!r?.isError && textOf(r).includes("- Skills: tdd")) ok("step_detail -> step skills");
    else fail("step_detail skills", textOf(r));

    r = await call(client, "close_project", { graph: "graph", summary: "Re-closed after reopening", verification: "mcp-test multi" });
    if (!r?.isError) ok("close_project after reopen -> ok");
    else fail("close_project after reopen", textOf(r));

    r = await call(client, "load_graph", { graph: "graph" });
    const digest4 = textOf(r);
    if (digest4.includes("## Previous closures") && digest4.includes("## Done") && digest4.includes("[-] s4"))
      ok("final digest -> Done + previous closures + skipped step");
    else fail("digest after re-closing", digest4);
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
