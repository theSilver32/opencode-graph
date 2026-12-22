# opencode-graph

MCP server (stdio) that stores a per-project planning graph in `.opencode/graph.json`, plus a local read-only web UI. Built for [OpenCode](https://opencode.ai) on Linux, no cloud dependencies.

## What it does

- One graph per project folder (plus optional named graphs under `.opencode/graphs/<name>.json`).
- Enforces the workflow: structural rules always (one active step per branch, top-level order, substep rules, closed graph read-only) and approval gates (plan confirmation, step completion) per graph.
- Approval gates are autonomous (`auto`) by default and optionally `blocking` per target via `set_gate_mode`.
- Tracks planning (purpose, approach, decisions, MCP servers), execution steps, notes, and closure.
- Steps can declare `skills`: names of OpenCode skills to load while working on that step (references, not copies).
- Injects its own workflow instructions into the agent context when connected: no global AGENTS.md entry needed.
- Refuses to create graphs in `$HOME`: graphs are project-local.

## Requirements

- Node.js >= 20
- OpenCode (any recent version)
- Optional but recommended: the skill set listed in [Required skills](#required-skills)

## Install

```bash
git clone https://github.com/theSilver32/opencode-graph.git ~/tools/opencode-graph
cd ~/tools/opencode-graph
npm install
npm run build
```

The build output is `dist/`. The MCP entry point is `dist/server/mcp.js` (also exposed as the `opencode-graph` bin).

## Configure OpenCode

Add the server to your OpenCode config (`~/.config/opencode/opencode.jsonc`):

```jsonc
{
  "mcp": {
    "opencode-graph": {
      "type": "local",
      "command": ["node", "/path/to/opencode-graph/dist/server/mcp.js"],
      "enabled": true
    }
  }
}
```

Replace `/path/to/opencode-graph` with the clone location. Restart OpenCode; the server instructions appear in the agent context and the tools become available.

The server works for every project: it resolves the project root from the session cwd (git root, or the nearest folder with `.opencode/`), and creates the graph inside that project. Opening OpenCode directly in `$HOME` is rejected with an instruction to pass the project folder.

## Workflow

1. `init_project`: create the graph (empty, planning mode).
2. `set_planning` and refine the plan with the user (grilling skill if useful).
3. `confirm_gate("plan")`: call it directly in `auto` mode (default); only wait for explicit user approval if the plan gate mode is `blocking`. Editing planning content after confirmation resets the plan gate; other changes do not.
4. `add_steps([{title, skills?}, ...])`: create all steps in one call (requires a confirmed plan). Adding steps after confirmation auto-starts the first actionable step.
5. Per step: work, then `complete_step(id, what, why, complications)`: call it directly in `auto` mode; in `blocking` mode show the results and wait for explicit user approval first. `complete_step` closes the step in one call and auto-starts the next actionable step (next top-level step or next sibling substep; the first pending substep starts when its parent starts).
6. `close_project(summary, verification)` at the end (all steps done or skipped).

Structural rules are always blocking: one active step per branch, top-level order, substeps only under an active parent, a parent closes only with its children closed, closed graph read-only. Tools return instruction errors when a rule or a blocking approval gate is not satisfied. `next_action` always reports the single next action.

### Gate modes

Approval gates are per graph and default to `auto`:

- `auto`: the agent confirms the gate itself and records `confirmedBy: "agent"`; it never waits for user approval.
- `blocking`: the user must explicitly approve the target first; the gate is recorded with `confirmedBy: "user"`.

Switch modes with `set_gate_mode({ target, mode })`:

- `target: "plan"`: the plan confirmation gate.
- `target: "all"`: plan + all current and future steps (clears overrides).
- `target: ["s2", ...]`: per-step overrides for `complete_step`.

Both the user and the agent may switch modes. A blocking step mode applies only to `complete_step`. Start gates are auto-confirmed (`confirm_gate(stepId)` remains the explicit way to start or reopen a pending/blocked/skipped step).

## Tools

| Tool | Purpose |
| --- | --- |
| `init_project` | Create a graph (main or named) |
| `load_graph` | Load the digest (state, gate modes, steps, planning, next action) |
| `set_planning` | Update purpose, approach, decisions, MCP servers |
| `add_step` | Add one step (optionally a substep) |
| `add_steps` | Add many steps in one call |
| `update_step` | Change title, skills or notes; change status (blocked/skipped; back to active if a start gate exists) |
| `complete_step` | Close an active step in one call, record notes/gate, auto-start the next step |
| `confirm_gate` | Confirm the plan (`"plan"`), or confirm/start a step by id |
| `set_gate_mode` | Switch plan/step approval gates between `auto` and `blocking` |
| `close_project` | Close and archive the project |
| `reopen_project` | Reopen a closed graph |
| `delete_graph` | Delete a graph (destructive) |
| `next_action` | Report the single next action |
| `step_detail` | Full detail of one step (notes, start/completion gates, gate mode) |

## Skills

Steps may declare `skills`, for example:

```json
{ "title": "Implement the parser", "skills": ["tdd", "code-review"] }
```

The graph stores only names. When a step is active, the digest and `next_action` say which skills to load, and the agent loads them with its `skill` tool.

### Required skills

This MCP expects this set (soft requirement: `init_project` and `load_graph` warn if missing, but nothing breaks):

`grilling`, `grill-me`, `tdd`, `diagnosing-bugs`, `code-review`, `retro`, `domain-modeling`, `codebase-design`, `writing-for-agents`, `improve-codebase-architecture`

All ten come from [mattpocock/skills](https://github.com/mattpocock/skills). Install them globally:

```bash
mkdir -p ~/.agents/skills/.sources
git clone https://github.com/mattpocock/skills.git ~/.agents/skills/.sources/mattpocock-skills
for p in productivity/grilling productivity/grill-me productivity/writing-for-agents \
         engineering/tdd engineering/diagnosing-bugs engineering/code-review engineering/retro \
         engineering/domain-modeling engineering/codebase-design engineering/improve-codebase-architecture; do
  ln -sfn ~/.agents/skills/.sources/mattpocock-skills/skills/$p ~/.agents/skills/$(basename $p)
done
```

OpenCode reads `~/.agents/skills/<name>/SKILL.md` (the check also respects `$XDG_CONFIG_HOME/opencode/skills` and project-local `<project>/.opencode/skills`, `<project>/.agents/skills`, `<project>/.claude/skills`). Update later with `git pull` in the clone.

Note: some upstream skills dispatch subagents. If you run a single-session setup (local model, no parallel agents), adapt those skills locally; the graph itself does not spawn anything.

## Multi-graph

A folder can hold the main graph plus named graphs for parts of the project:

- `init_project` without `name`: main graph, only if the folder has none.
- `init_project` with `name`: `.opencode/graphs/<name>.json`.
- With a single graph, tools select it automatically; with several, pass `graph: "<name>"` to every tool.

## Web UI (optional)

A read-only browser UI renders every registered graph:

```bash
npm run web     # http://127.0.0.1:8790
```

Project paths live in the global registry at `$XDG_CONFIG_HOME/opencode-graphs/index.json` (fallback: `~/.config/opencode-graphs/index.json`). Registry writes and graph read-modify-write operations are locked, dead entries are pruned, and a corrupt registry is quarantined as `index.json.corrupt-<timestamp>` instead of being overwritten.

Two projects with the same folder name in different paths stay distinct: the UI sends `?path=<project path>` on API calls, and direct API calls without `?path` get a `409` listing both candidates.

## Tests

```bash
npm test
```

Runs schema round-trip, workflow/gate-mode tests (including legacy graph loading, locking, registry quarantine/pruning), MCP protocol tests, digest rendering, and the web UI checks (including same-name project disambiguation). Tests use an isolated temporary `XDG_CONFIG_HOME` so the live registry is never touched.
