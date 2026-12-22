// opencode-graph — read-only web UI (vanilla JS, no build step)
const POLL_MS = 5000;
const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const STATUS = {
  pending: { icon: "clock", label: "pending" },
  active: { icon: "play", label: "active" },
  proposed: { icon: "flag", label: "proposed — awaiting approval" },
  done: { icon: "check-circle", label: "done" },
  blocked: { icon: "alert", label: "blocked" },
  skipped: { icon: "skip", label: "skipped" },
};

// ---------- icons (inline SVG, stroke style, no external dependencies) --------------
const ICONS = {
  graph: '<circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>',
  refresh: '<polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-6.41-14"></path>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line>',
  zoomin: '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="11" y1="8" x2="11" y2="14"></line><line x1="8" y1="11" x2="14" y2="11"></line>',
  zoomout: '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="8" y1="11" x2="14" y2="11"></line>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"></path><path d="M21 8V5a2 2 0 0 0-2-2h-3"></path><path d="M3 16v3a2 2 0 0 0 2 2h3"></path><path d="M16 21h3a2 2 0 0 0 2-2v-3"></path>',
  clock: '<circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>',
  play: '<polygon points="5 3 19 12 5 21 5 3"></polygon>',
  flag: '<path d="M4 15s1-1 4-1 5 2 8 2 5-1 6-1"></path><line x1="4" y1="22" x2="4" y2="9"></line>',
  "check-circle": '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline>',
  alert: '<circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line>',
  skip: '<polygon points="5 4 15 12 5 20 5 4"></polygon><line x1="19" y1="5" x2="19" y2="19"></line>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path>',
  check: '<polyline points="20 6 9 17 4 12"></polyline>',
  chevron: '<polyline points="9 18 15 12 9 6"></polyline>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>',
  x: '<line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line>',
  archive: '<polyline points="21 8 21 21 3 21 3 8"></polyline><rect x="1" y="3" width="22" height="5"></rect><line x1="10" y1="12" x2="14" y2="12"></line>',
};

/** Inline SVG icon (stroke on the text color). */
function ic(name, size = 15) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

// ---------- diagram layout (X axis + substep tree) -------------------
const NODE_W = 320;
const NODE_H = 64; // same for all nodes (root included): the title always stays in the box
const SLOT_W = NODE_W + 80; // horizontal distance between consecutive slots
const SIDE_Y = NODE_H + 96; // side row (below) for skipped/blocked
const CHILD_INDENT = 48; // horizontal indent of each tree level
const CHILD_Y0 = NODE_H + 96; // first child below its parent (aligned with the side row)
const CHILD_GAP_Y = NODE_H + 24; // vertical distance between siblings
const DRAWER_SPACE = 560; // margin reserved below the last row for the node drawer
const DRAWER_W = 480;

const state = {
  projects: [],   // per-graph entries from the registry
  current: null,  // selector key: "name" or "name/graph"
  graph: null,
  nextAction: null,
  selected: null, // "__root" | stepId -> node drawer (below the column)
  layout: null,   // last diagram layout (reused by the drawer)
  view: { x: 24, y: 24, z: 1 }, // world pan/zoom
  lastSig: "",    // data signature: rebuild only when it changes (no flicker on polling)
  mdOpen: false,  // planning.md drawer open
  lastMd: null,   // last export text (refresh without flicker)
};

function fmtDate(iso) {
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

// ---------- fetch ------------------------------------------------------------------
async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  return res.json();
}

async function loadProjects() { state.projects = (await fetchJson("/api/projects")).projects; }

// Key includes the project path so two projects with the same folder name stay distinct.
function keyFor(p) { return `${p.project}/${p.graphId}/${encodeURIComponent(p.path)}`; }
function keyParts(key) {
  const i = key.indexOf("/");
  if (i < 0) return { name: key };
  const j = key.indexOf("/", i + 1);
  if (j < 0) return { name: key.slice(0, i), graphId: key.slice(i + 1) };
  return { name: key.slice(0, i), graphId: key.slice(i + 1, j), path: decodeURIComponent(key.slice(j + 1)) };
}
function apiPath(base, key) {
  const p = keyParts(key);
  const segs = [p.name, ...(p.graphId ? [p.graphId] : [])].map(encodeURIComponent).join("/");
  return `${base}/${segs}${p.path ? `?path=${encodeURIComponent(p.path)}` : ""}`;
}
function gateModesSummary(g) {
  const gm = g.gateModes ?? {};
  const base = `plan=${gm.plan ?? "auto"}, steps=${gm.steps ?? "auto"}`;
  const ov = Object.entries(gm.overrides ?? {});
  return ov.length ? `${base} (overrides: ${ov.map(([id, mode]) => `${id}=${mode}`).join(", ")})` : base;
}
function stepMode(g, id) { return (g.gateModes?.overrides ?? {})[id] ?? g.gateModes?.steps ?? "auto"; }

async function loadProject(key) {
  const data = await fetchJson(apiPath("/api/project", key));
  state.graph = data.graph;
  state.nextAction = data.nextAction;
}

// ---------- general rendering -------------------------------------------------------
function renderProjects() {
  const sel = $("#project-select");
  sel.innerHTML = "";
  const pathsByName = new Map();
  for (const p of state.projects) {
    if (!pathsByName.has(p.project)) pathsByName.set(p.project, new Set());
    pathsByName.get(p.project).add(p.path);
  }
  const groups = new Map(); // project+path -> entries (one per graph)
  for (const p of state.projects) {
    const groupKey = `${p.project}\u0000${p.path}`;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push(p);
  }
  for (const entries of groups.values()) {
    const proj = entries[0].project;
    const duplicateName = (pathsByName.get(proj)?.size ?? 1) > 1;
    const og = document.createElement("optgroup");
    og.label = duplicateName ? `${proj} — ${entries[0].path}` : proj;
    for (const p of entries) {
      const o = document.createElement("option");
      o.value = keyFor(p);
      o.textContent = entries.length > 1
        ? `${proj} · ${p.graphId}${p.status === "closed" ? " (closed)" : ""}`
        : `${proj}${p.status === "closed" ? " (closed)" : ""}`;
      og.appendChild(o);
    }
    sel.appendChild(og);
  }
  if (!state.current && state.projects.length) {
    const fromUrl = new URLSearchParams(location.search).get("project");
    const keys = state.projects.map(keyFor);
    state.current = keys.includes(fromUrl) ? fromUrl : keys[0];
    syncUrl();
  }
  if (state.current) sel.value = state.current;
}

function renderView() {
  const g = state.graph;
  $("#project-view").hidden = !g;
  $("#empty-state").hidden = !!g;
  if (!g) return;
  renderBanner();
  renderDiagram(g);
  $("#export-btn").href = apiPath("/api/export", state.current);
  $("#last-updated").textContent = `upd. ${new Date().toLocaleTimeString()}`;
}

function renderBanner() {
  const el = $("#next-action-banner");
  if (!state.nextAction) { el.hidden = true; el.innerHTML = ""; return; }
  const na = state.nextAction;
  el.className = "na-banner na-" + na.action;
  el.hidden = false;
  el.innerHTML = `<span class="na-ico">${ic(na.action === "closed" ? "archive" : "chevron")}</span><b>Next:</b> <code>${esc(na.action)}</code> ${esc(na.message)}`;
}

// ---------- diagram (X axis + tree) + zoom/pan ----------------------------------
function layoutNodes(g) {
  // root on the left, main chain on the X axis; substeps go below their parent
  // (tree); skipped/blocked chain nodes in a side row.
  const nodes = [{ id: "__root", x: 0, y: 0 }];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  let chainIdx = 0;
  const sibs = new Map();
  for (const s of g.steps) {
    const p = s.parent ? byId.get(s.parent) : undefined;
    let x, y;
    if (p) {
      const sib = sibs.get(p.id) ?? 0;
      sibs.set(p.id, sib + 1);
      x = p.x + CHILD_INDENT;
      y = p.y + CHILD_Y0 + sib * CHILD_GAP_Y;
    } else {
      // main chain (or missing parent: defensive)
      x = (chainIdx + 1) * SLOT_W;
      y = s.status === "skipped" || s.status === "blocked" ? SIDE_Y : 0;
      chainIdx++;
    }
    const n = { id: s.id, x, y };
    nodes.push(n);
    byId.set(s.id, n);
  }
  const maxBottom = Math.max(...nodes.map((n) => n.y + NODE_H));
  const worldW = Math.max(...nodes.map((n) => n.x)) + NODE_W + 32;
  const worldH = Math.max(640, maxBottom + DRAWER_SPACE); // margin for the drawer below the column
  return { nodes, byId, worldW, worldH };
}

/** Column of a node (one per chain step): children stay in their parent's column. */
function columnOf(x) {
  return Math.max(0, Math.round((x - SLOT_W / 2) / SLOT_W));
}

/** Deepest bottom of a column: the drawer opens below its whole subtree. */
function columnBottom(layout, col) {
  let bottom = 0;
  for (const n of layout.nodes) if (columnOf(n.x) === col) bottom = Math.max(bottom, n.y + NODE_H);
  return bottom;
}

function edgeList(g, layout) {
  const edges = [];
  // main chain: consecutive top-level steps
  const chain = g.steps.filter((s) => !s.parent || !layout.byId.has(s.parent));
  for (let k = 0; k < chain.length - 1; k++) {
    const from = layout.byId.get(chain[k].id);
    const to = layout.byId.get(chain[k + 1].id);
    const aSide = from.y !== 0, bSide = to.y !== 0;
    if (!aSide && !bSide) {
      edges.push({ type: "line", x1: from.x + NODE_W, y1: from.y + NODE_H / 2, x2: to.x, y2: to.y + NODE_H / 2, side: false });
    } else if (aSide === bSide) {
      edges.push({ type: "line", x1: from.x + NODE_W, y1: from.y + NODE_H / 2, x2: to.x, y2: to.y + NODE_H / 2, side: true });
    } else {
      // back to the chain: from the predecessor's right edge to the node's left edge
      edges.push({
        type: "curve",
        x1: from.x + NODE_W, y1: from.y + NODE_H / 2,
        x2: to.x, y2: to.y + NODE_H / 2,
        c1x: from.x + NODE_W + 70, c2x: to.x - 70,
      });
    }
  }
  // branches: parent -> child (solid edge from the bottom edge to the top edge)
  for (const s of g.steps) {
    if (!s.parent || !layout.byId.has(s.parent)) continue;
    const p = layout.byId.get(s.parent);
    const c = layout.byId.get(s.id);
    edges.push({ type: "child", x1: p.x + NODE_W / 2, y1: p.y + NODE_H, x2: c.x + NODE_W / 2, y2: c.y });
  }
  return edges;
}

function renderDiagram(g) {
  const sig = JSON.stringify({
    u: g.meta.updatedAt,
    d: !!g.done,
    gm: g.gateModes ?? {},
    s: g.steps.map((s) => [s.id, s.status, s.title, s.gate.confirmedBy, s.startGate?.confirmedBy ?? null, s.parent ?? ""]),
  });
  if (state.lastSig === sig && $("#diagram-world").dataset.built) return;
  state.lastSig = sig;

  const layout = layoutNodes(g);
  state.layout = layout;
  const { nodes, worldW, worldH } = layout;
  const world = $("#diagram-world");
  world.style.width = `${worldW}px`;
  world.style.height = `${worldH}px`;
  world.dataset.built = "1";

  const svg = $("#diagram-edges");
  svg.setAttribute("width", worldW);
  svg.setAttribute("height", worldH);
  let svgHtml = `<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#5b6779"/></marker></defs>`;
  for (const e of edgeList(g, layout)) {
    if (e.type === "curve") {
      svgHtml += `<path d="M ${e.x1} ${e.y1} C ${e.c1x} ${e.y1}, ${e.c2x} ${e.y2}, ${e.x2} ${e.y2}" class="edge side" marker-end="url(#arrow)"/>`;
    } else if (e.type === "child") {
      svgHtml += `<path d="M ${e.x1} ${e.y1} C ${e.x1} ${e.y1 + 44}, ${e.x2} ${e.y2 - 44}, ${e.x2} ${e.y2}" class="edge" marker-end="url(#arrow)"/>`;
    } else {
      svgHtml += `<line x1="${e.x1}" y1="${e.y1}" x2="${e.x2}" y2="${e.y2}" class="edge${e.side ? " side" : ""}" marker-end="url(#arrow)"/>`;
    }
  }
  svg.innerHTML = svgHtml;

  for (const n of world.querySelectorAll(".dnode, .node-drawer")) n.remove();
  for (const n of nodes) {
    const el = document.createElement("div");
    el.style.left = `${n.x}px`;
    el.style.top = `${n.y}px`;
    if (n.id === "__root") {
      el.className = "dnode droot";
      el.dataset.id = "__root";
      el.innerHTML = `
        <div class="drow">
          <span class="status">${ic(g.done ? "archive" : "folder")}</span>
          <span class="nid">project</span>
          <span class="badge ${g.done ? "" : "ok"}">${g.done ? "closed" : "open"}</span>
        </div>
        <div class="ntitle">${esc(g.meta.project)}</div>`;
    } else {
      const s = g.steps.find((x) => x.id === n.id);
      const st = STATUS[s.status] || { icon: "alert", label: s.status };
      el.className = `dnode s-${s.status}`;
      el.dataset.id = s.id;
      const gateTitle = `Mode: ${esc(stepMode(g, s.id))} · Start: ${s.startGate?.confirmedBy ? `${esc(s.startGate.confirmedBy)} (${fmtDate(s.startGate.confirmedAt)})` : "not started"} · Completed: ${s.gate.confirmedBy ? `${esc(s.gate.confirmedBy)} (${fmtDate(s.gate.confirmedAt)})` : "not completed"}`;
      const gate = s.gate.confirmedBy
        ? `<span class="gate ok" title="${gateTitle}">${ic("check")}</span>`
        : `<span class="gate lock" title="${gateTitle}">${ic("lock")}</span>`;
      el.innerHTML = `
        <div class="drow">
          <span class="status">${ic(st.icon)}</span>
          <span class="nid">${esc(s.id)}</span>
          ${gate}
        </div>
        <div class="ntitle" title="${esc(s.title)}">${esc(s.title)}</div>`;
    }
    world.appendChild(el);
  }
  applyView();
  if (state.selected) renderNodeDrawer();
}

function applyView() {
  const v = state.view;
  $("#diagram-world").style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`;
  const canvas = $("#diagram-canvas");
  canvas.style.backgroundSize = `${24 * v.z}px ${24 * v.z}px`;
  canvas.style.backgroundPosition = `${v.x}px ${v.y}px`;
  $("#zoom-level").textContent = `${Math.round(v.z * 100)}%`;
}

function initView() { state.view = { x: 24, y: 24, z: 1 }; }

function zoomAt(mx, my, factor) {
  const v = state.view;
  const z2 = Math.min(2, Math.max(0.4, v.z * factor));
  const f = z2 / v.z;
  v.x = mx - (mx - v.x) * f;
  v.y = my - (my - v.y) * f;
  v.z = z2;
  applyView();
}

// ---------- node drawer (below the node, sized to its content) -----------------
function renderNodeDrawer() {
  const world = $("#diagram-world");
  const old = world.querySelector(".node-drawer");
  if (old) old.remove();
  const g = state.graph;
  if (!g || !state.selected) return;

  let left, top, head, body;
  const layout = state.layout ?? (state.layout = layoutNodes(g));
  if (state.selected === "__root") {
    left = 0;
    top = columnBottom(layout, columnOf(0)) + 14;
    const done = g.done;
    const hist = g.reopenHistory ?? [];
    head = `${ic(done ? "archive" : "folder")} ${esc(g.meta.project)}`;
    body = `
      <dl class="kv">
        <dt>State</dt><dd>${done ? "closed" : "open"}${hist.length ? ` · reopened ${hist.length}x` : ""}</dd>
        <dt>Gates</dt><dd>${esc(gateModesSummary(g))}</dd>
        <dt>Steps</dt><dd>${g.steps.filter((s) => s.status === "done").length} done, ${g.steps.filter((s) => s.status === "skipped").length} skipped of ${g.steps.length}</dd>
        <dt>Created</dt><dd>${fmtDate(g.meta.createdAt)}</dd>
        <dt>Updated</dt><dd>${fmtDate(g.meta.updatedAt)}</dd>
      </dl>
      ${done ? `<h4>Done</h4><dl class="kv">
        <dt>Summary</dt><dd>${esc(done.summary)}</dd>
        <dt>Verification</dt><dd>${esc(done.verification)}</dd>
        <dt>Closed</dt><dd>${fmtDate(done.at)}</dd>
      </dl>` : ""}
      ${hist.length ? `<h4>Previous closures</h4><ul>${hist.map((h) => `<li>${fmtDate(h.at)} — ${esc(h.summary)}</li>`).join("")}</ul>` : ""}`;
  } else {
    const s = g.steps.find((x) => x.id === state.selected);
    if (!s) { state.selected = null; return; }
    const node = layout.byId.get(s.id);
    left = node.x;
    top = columnBottom(layout, columnOf(node.x)) + 14; // below the whole subtree of the column
    const st = STATUS[s.status] || { icon: "alert", label: s.status };
    head = `${ic(st.icon)} ${esc(s.id)} — ${esc(s.title)}`;
    const notes = [
      s.notes.what ? `<p><b>What:</b> ${esc(s.notes.what)}</p>` : "",
      s.notes.why ? `<p><b>Why:</b> ${esc(s.notes.why)}</p>` : "",
      s.notes.complications ? `<p><b>Complications:</b> ${esc(s.notes.complications)}</p>` : "",
    ].filter(Boolean).join("") || `<p class="muted">No notes.</p>`;
    const kids = g.steps.filter((c) => c.parent === s.id);
    const kidsHtml = kids.length
      ? `<h4>Substeps</h4><ul>${kids.map((c) => `<li><code>${esc(c.id)}</code> — ${esc(c.title)} <span class="muted">(${esc(c.status)})</span></li>`).join("")}</ul>`
      : "";
    body = `${notes}
      ${kidsHtml}
      <p class="meta muted">${s.parent ? `Parent: ${esc(s.parent)} · ` : ""}State: ${esc(st.label)} · Mode: ${esc(stepMode(g, s.id))} · Start: ${s.startGate?.confirmedBy ? `confirmed by ${esc(s.startGate.confirmedBy)}` : "not started"} · Completed: ${s.gate.confirmedBy ? `confirmed by ${esc(s.gate.confirmedBy)}` : "not completed"} · Updated: ${fmtDate(s.updatedAt)}</p>`;
  }

  const el = document.createElement("div");
  el.className = "node-drawer";
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.width = `${DRAWER_W}px`;
  el.innerHTML = `<header class="nd-header"><h3>${head}</h3><button id="nd-close" class="btn-icon" title="Close (Esc)" aria-label="Close">${ic("x")}</button></header><div class="nd-body">${body}</div>`;
  world.appendChild(el);
  el.querySelector("#nd-close").addEventListener("click", () => { state.selected = null; renderNodeDrawer(); });
}

// ---------- planning.md drawer (side panel, identical to the export) ----------------------
async function toggleMdDrawer() {
  const d = $("#md-drawer");
  if (state.mdOpen) { state.mdOpen = false; state.lastMd = null; d.hidden = true; d.innerHTML = ""; return; }
  d.hidden = false;
  d.innerHTML = `<header class="md-header"><h3>${ic("file")} planning.md <span class="muted small">— same as the export</span></h3><button id="md-close" class="btn-icon" title="Close (Esc)" aria-label="Close">${ic("x")}</button></header><div class="md-body markdown"><p class="muted">Loading…</p></div>`;
  try {
    const res = await fetch(apiPath("/api/export", state.current));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const md = await res.text();
    state.lastMd = md;
    d.innerHTML = `<header class="md-header"><h3>${ic("file")} planning.md <span class="muted small">— same as the export</span></h3><button id="md-close" class="btn-icon" title="Close (Esc)" aria-label="Close">${ic("x")}</button></header><div class="md-body markdown">${renderMarkdownHtml(md)}</div>`;
    state.mdOpen = true;
  } catch (e) {
    state.mdOpen = false;
    d.innerHTML = `<header class="md-header"><h3>${ic("file")} planning.md</h3></header><div class="md-body"><p class="muted">Error: ${esc(e.message)}</p></div>`;
  }
}

function closeMdDrawer() {
  state.mdOpen = false;
  state.lastMd = null;
  const d = $("#md-drawer");
  d.hidden = true;
  d.innerHTML = "";
}

async function refreshMd() {
  // if the drawer is open, keep its content in sync with the export (without flicker)
  if (!state.mdOpen) return;
  try {
    const res = await fetch(apiPath("/api/export", state.current));
    if (!res.ok) return;
    const md = await res.text();
    if (md === state.lastMd) return;
    state.lastMd = md;
    $("#md-drawer .md-body").innerHTML = renderMarkdownHtml(md);
  } catch {
    // the next polling tick will try again
  }
}

// ---------- markdown (minimal renderer) ---------------------------------------------
function inlineMd(s) {
  return s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");
}

function renderMarkdownHtml(md) {
  const out = [];
  let inList = false;
  const closeList = () => { if (inList) { out.push("</ul>"); inList = false; } };
  for (const line of md.split("\n")) {
    const bullet = line.match(/^\s*[-*] (.*)$/);
    if (bullet) {
      if (!inList) { out.push("<ul>"); inList = true; }
      out.push(`<li>${inlineMd(esc(bullet[1]))}</li>`);
      continue;
    }
    closeList();
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { const lvl = Math.min(h[1].length + 2, 6); out.push(`<h${lvl}>${inlineMd(esc(h[2]))}</h${lvl}>`); continue; }
    if (/^\s*---+\s*$/.test(line)) { out.push("<hr>"); continue; }
    if (line.trim() === "") continue;
    out.push(`<p>${inlineMd(esc(line))}</p>`);
  }
  closeList();
  return out.join("\n");
}

// ---------- connection errors -----------------------------------------------------
function showConnError(e) {
  const el = $("#conn-error");
  el.hidden = false;
  el.innerHTML = `<span class="na-ico">${ic("alert")}</span><b>Server connection failed:</b> ${esc(e.message || e)}. Retrying automatically.`;
}
function hideConnError() { $("#conn-error").hidden = true; }

// ---------- main loop -------------------------------------------------------------
async function tick() {
  try {
    await loadProjects();
    if (state.current && !state.projects.some((p) => keyFor(p) === state.current)) {
      state.current = null; state.graph = null; syncUrl();
    }
    renderProjects();
  } catch (e) { showConnError(e); return; }
  hideConnError();
  if (!state.current) {
    $("#project-view").hidden = true;
    $("#empty-state").hidden = state.projects.length === 0;
    return;
  }
  try {
    await loadProject(state.current);
    await refreshMd();
    renderView();
  } catch (e) { showConnError(e); }
}

function syncUrl() {
  const url = new URL(location.href);
  if (state.current) url.searchParams.set("project", state.current);
  else url.searchParams.delete("project");
  history.replaceState(null, "", url);
}

// ---------- events ------------------------------------------------------------------------
$("#refresh-btn").addEventListener("click", () => tick());

$("#project-select").addEventListener("change", (e) => {
  state.current = e.target.value;
  state.selected = null;
  state.lastSig = "";
  syncUrl();
  closeMdDrawer();
  initView();
  tick();
});

// zoom: wheel (toward the cursor) + buttons
$("#diagram-canvas").addEventListener("wheel", (e) => {
  e.preventDefault();
  const rect = e.currentTarget.getBoundingClientRect();
  zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0015));
}, { passive: false });

$("#zoom-in").addEventListener("click", () => {
  const c = $("#diagram-canvas");
  zoomAt(c.clientWidth / 2, c.clientHeight / 2, 1.2);
});
$("#zoom-out").addEventListener("click", () => {
  const c = $("#diagram-canvas");
  zoomAt(c.clientWidth / 2, c.clientHeight / 2, 1 / 1.2);
});
$("#zoom-reset").addEventListener("click", () => { initView(); applyView(); });

// pan: drag on the canvas background (not on nodes or drawers)
let dragInfo = null;
let dragMoved = false;
$("#diagram-canvas").addEventListener("pointerdown", (e) => {
  // nodes, drawers and toolbar: the pan's pointer capture would "swallow" their clicks
  if (e.target.closest(".dnode") || e.target.closest(".node-drawer") || e.target.closest(".canvas-toolbar")) return;
  dragInfo = { sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y };
  dragMoved = false;
  e.currentTarget.setPointerCapture(e.pointerId);
});
$("#diagram-canvas").addEventListener("pointermove", (e) => {
  if (!dragInfo) return;
  const dx = e.clientX - dragInfo.sx;
  const dy = e.clientY - dragInfo.sy;
  if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragMoved = true;
  state.view.x = dragInfo.vx + dx;
  state.view.y = dragInfo.vy + dy;
  applyView();
});
$("#diagram-canvas").addEventListener("pointerup", () => { dragInfo = null; });

// click: on a node -> node drawer; on the background -> close the drawer (if open)
$("#diagram-canvas").addEventListener("click", (e) => {
  if (dragMoved) { dragMoved = false; return; } // it was a pan, not a click
  const node = e.target.closest(".dnode");
  if (node) {
    state.selected = node.dataset.id === "__root" ? "__root" : node.dataset.id;
    renderNodeDrawer();
    return;
  }
  if (e.target.closest(".node-drawer")) return; // click inside the drawer: handled there
  if (state.selected) { state.selected = null; renderNodeDrawer(); }
});

$("#md-drawer").addEventListener("click", (e) => {
  if (e.target.id === "md-close") closeMdDrawer();
});

$("#md-btn").addEventListener("click", () => toggleMdDrawer());

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.selected) { state.selected = null; renderNodeDrawer(); }
  else if (state.mdOpen) closeMdDrawer();
});

// ---------- init ----------------------------------------------------------------------------
initView();
tick();
setInterval(tick, POLL_MS);
