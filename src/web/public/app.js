// opencode-graph — read-only web UI (vanilla JS, no build step)
const POLL_MS = 5000;
const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const STATUS = {
  pending: { icon: "clock", label: "pending" },
  active: { icon: "play", label: "active" },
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
  sun: '<circle cx="12" cy="12" r="4.5"></circle><line x1="12" y1="1.5" x2="12" y2="4"></line><line x1="12" y1="20" x2="12" y2="22.5"></line><line x1="4.2" y1="4.2" x2="6" y2="6"></line><line x1="18" y1="18" x2="19.8" y2="19.8"></line><line x1="1.5" y1="12" x2="4" y2="12"></line><line x1="20" y1="12" x2="22.5" y2="12"></line><line x1="4.2" y1="19.8" x2="6" y2="18"></line><line x1="18" y1="6" x2="19.8" y2="4.2"></line>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"></path>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line>',
  search: '<circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line>',
  target: '<circle cx="12" cy="12" r="7"></circle><circle cx="12" cy="12" r="1.5"></circle><line x1="12" y1="2" x2="12" y2="5"></line><line x1="12" y1="19" x2="12" y2="22"></line><line x1="2" y1="12" x2="5" y2="12"></line><line x1="19" y1="12" x2="22" y2="12"></line>',
};

/** Inline SVG icon (stroke on the text color). */
function ic(name, size = 15) {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.alert}</svg>`;
}

// ---------- diagram layout (X axis + substep tree) -------------------
const NODE_W = 304;
const NODE_H = 84; // same for all nodes (root included): the title always stays in the box
const SLOT_W = NODE_W + 86; // horizontal distance between consecutive slots
const ROW_GAP = 64; // vertical gap between wrapped chain rows
const CHILD_INDENT = 32; // horizontal indent of each tree level
const CHILD_Y0 = NODE_H + 76; // first child below its parent
const CHILD_GAP_Y = NODE_H + 22; // vertical distance between siblings

const state = {
  projects: [],   // per-graph entries from the registry
  current: null,  // selector key: "name/graph/path"
  graph: null,
  projectPath: "",
  projectUpdatedAt: null,
  nextAction: null,
  selected: null, // "__root" | stepId -> details panel
  layout: null,   // last diagram layout
  view: { x: 24, y: 24, z: 1 }, // world pan/zoom
  lastSig: "",    // data signature: rebuild only when it changes (no flicker on polling)
  outlineSig: "",
  detailSig: "",
  needFit: true,
  mdOpen: false,  // planning.md drawer open
  mdLoading: false,
  mdError: null,
  mdView: "rendered",
  lastMd: null,   // last export text (refresh without flicker)
  projectsEtag: null,
  projectEtag: null,
  filter: "all",
  query: "",
};

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString();
}

function fmtUpdated(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return `Updated ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  }
  return `Updated ${d.toLocaleDateString([], { month: "short", day: "numeric" })}`;
}

function countsOf(g) {
  const c = { done: 0, skipped: 0, active: 0, blocked: 0, pending: 0, total: g.steps.length };
  for (const s of g.steps) if (s.status in c) c[s.status]++;
  return c;
}

// ---------- fetch (ETag-aware) ------------------------------------------------------
async function fetchJson(url, { etagKey, force = false } = {}) {
  const headers = {};
  if (etagKey && !force && state[etagKey]) headers["If-None-Match"] = state[etagKey];
  const res = await fetch(url, { headers });
  if (res.status === 304) return { notModified: true };
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error || `HTTP ${res.status}`);
  }
  if (etagKey) {
    const tag = res.headers.get("etag");
    if (tag) state[etagKey] = tag;
  }
  return { notModified: false, data: await res.json() };
}

async function loadProjects(force = false) {
  const r = await fetchJson("/api/projects", { etagKey: "projectsEtag", force });
  if (r.notModified) return false;
  state.projects = r.data.projects ?? [];
  return true;
}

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
function stepById(g, id) { return g.steps.find((s) => s.id === id); }
function stepDepth(g, s) {
  let d = 0;
  let cur = s.parent;
  const seen = new Set();
  while (cur && d < 6) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const p = stepById(g, cur);
    if (!p) break;
    cur = p.parent;
    d++;
  }
  return d;
}

async function loadProject(key, force = false) {
  const data = await fetchJson(apiPath("/api/project", key), { etagKey: "projectEtag", force });
  if (data.notModified) return false;
  state.graph = data.data.graph;
  state.nextAction = data.data.nextAction;
  state.projectPath = data.data.path ?? "";
  state.projectUpdatedAt = data.data.updatedAt ?? data.data.graph?.meta?.updatedAt ?? null;
  return true;
}

// ---------- the me / projects selector ----------------------------------------------
function projectOptionMeta(p) {
  if (p.status === "error") return "error";
  if (typeof p.steps !== "number") return p.status;
  const closed = (p.done ?? 0) + (p.skipped ?? 0);
  if (p.status === "closed") return `closed · ${closed}/${p.steps}`;
  return `${closed}/${p.steps}`;
}

function renderProjects() {
  const sel = $("#project-select");
  const prev = state.current;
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
  if (state.projects.length === 0) {
    const o = document.createElement("option");
    o.value = "";
    o.textContent = "No graphs registered";
    sel.appendChild(o);
  }
  for (const entries of groups.values()) {
    const proj = entries[0].project;
    const duplicateName = (pathsByName.get(proj)?.size ?? 1) > 1;
    const og = document.createElement("optgroup");
    og.label = duplicateName ? `${proj} — ${entries[0].path}` : proj;
    for (const p of entries) {
      const o = document.createElement("option");
      o.value = keyFor(p);
      const meta = projectOptionMeta(p);
      o.textContent = entries.length > 1
        ? `${proj} · ${p.graphId} · ${meta}`
        : `${proj} · ${meta}`;
      if (p.path) o.title = p.path;
      og.appendChild(o);
    }
    sel.appendChild(og);
  }
  if (!state.current && state.projects.length) {
    const fromUrl = new URLSearchParams(location.search).get("project");
    const keys = state.projects.map(keyFor);
    state.current = keys.includes(fromUrl) ? fromUrl : keys[0];
    state.needFit = true;
    delete state.projectEtag;
    syncUrl();
  }
  if (state.current) sel.value = state.current;
  else if (prev !== state.current) sel.value = "";
}

// ---------- main rendering ----------------------------------------------------------
function renderSummary(g) {
  $("#sum-project").textContent = g.meta.project;
  const pathEl = $("#sum-path");
  pathEl.textContent = state.projectPath || "—";
  pathEl.title = state.projectPath || "";
  const statusEl = $("#sum-status");
  statusEl.textContent = g.done ? "closed" : "open";
  statusEl.className = "pill " + (g.done ? "pill-muted" : "pill-ok");

  const c = countsOf(g);
  const closed = c.done + c.skipped;
  const pct = c.total ? Math.round((closed / c.total) * 100) : 0;
  const track = $("#sum-progress");
  track.innerHTML = c.total
    ? `<span class="seg seg-done" style="width:${(c.done / c.total) * 100}%"></span><span class="seg seg-skipped" style="width:${(c.skipped / c.total) * 100}%"></span>`
    : "";
  track.setAttribute("aria-label", `${closed} of ${c.total} steps closed (${pct}%)`);
  $("#sum-progress-label").textContent = `${closed}/${c.total} · ${pct}%`;

  const countHtml = ["done", "active", "pending", "blocked", "skipped"].map((st) =>
    `<span class="count-chip${c[st] ? "" : " is-zero"}" data-status="${st}"><span class="dot"></span>${st} ${c[st]}</span>`
  ).join("");
  $("#sum-counts").innerHTML = countHtml;

  const gm = g.gateModes ?? {};
  const planMode = gm.plan ?? "auto";
  const stepsMode = gm.steps ?? "auto";
  const planBy = g.planning.confirmedBy;
  const ov = Object.entries(gm.overrides ?? {});
  let gates = `<span class="pill ${planBy ? "pill-ok" : "pill-warn"}" title="Plan approval gate">Plan: ${esc(planMode)}${planBy ? ` · ${esc(planBy)}` : " · unconfirmed"}</span>`;
  gates += `<span class="pill pill-muted" title="Default step gate mode">Steps: ${esc(stepsMode)}</span>`;
  if (ov.length) {
    gates += `<span class="pill pill-muted" title="${esc(ov.map(([id, m]) => `${id}=${m}`).join(", "))}">Overrides: ${ov.length}</span>`;
  }
  $("#sum-gates").innerHTML = gates;

  const purpose = $("#sum-purpose");
  purpose.textContent = g.planning.purpose || "No purpose recorded yet.";
  purpose.title = g.planning.purpose || "";
}

function stepMatches(s) {
  if (state.filter !== "all" && s.status !== state.filter) return false;
  const q = state.query.trim().toLowerCase();
  if (!q) return true;
  return s.id.toLowerCase().includes(q) || String(s.title).toLowerCase().includes(q);
}

function updateFilterChips(g) {
  const c = countsOf(g);
  for (const chip of document.querySelectorAll("#status-filters .chip")) {
    const f = chip.dataset.filter;
    chip.classList.toggle("is-active", f === state.filter);
    chip.setAttribute("aria-pressed", f === state.filter ? "true" : "false");
    const countEl = chip.querySelector(".chip-count");
    if (countEl) countEl.textContent = f === "all" ? String(c.total) : String(c[f] ?? 0);
  }
}

function renderOutline(g) {
  updateFilterChips(g);
  const sig = JSON.stringify({
    q: state.query,
    f: state.filter,
    s: g.steps.map((s) => [s.id, s.status, s.title, s.parent ?? "", s.skills ?? []]),
  });
  if (sig !== state.outlineSig) {
    state.outlineSig = sig;
    const list = $("#step-outline");
    const steps = g.steps.filter(stepMatches);
    $("#outline-count").textContent = steps.length === g.steps.length
      ? String(g.steps.length)
      : `${steps.length}/${g.steps.length}`;
    if (steps.length === 0) {
      list.innerHTML = `<div class="outline-empty">${g.steps.length === 0 ? "No steps yet." : "No steps match the filter."}</div>`;
    } else {
      list.innerHTML = steps.map((s) => {
        const st = STATUS[s.status] || { icon: "alert", label: s.status };
        const depth = Math.min(stepDepth(g, s), 3);
        return `<button type="button" class="outline-item" data-step="${esc(s.id)}" style="padding-left:${7 + depth * 14}px" title="${esc(s.title)}">
          <span class="outline-dot st-${esc(s.status)}">${ic(st.icon, 13)}</span>
          <span class="outline-main">
            <span class="outline-title">${esc(s.title)}</span>
            <span class="outline-meta"><span class="outline-id">${esc(s.id)}</span>${s.parent ? ` · under ${esc(s.parent)}` : ""}${s.skills?.length ? ` · ${esc(s.skills.join(", "))}` : ""}</span>
          </span>
          <span class="outline-state">${esc(s.status)}</span>
        </button>`;
      }).join("");
    }
  }
  updateOutlineSelection();
}

function updateOutlineSelection() {
  for (const el of document.querySelectorAll("#step-outline .outline-item")) {
    const on = el.dataset.step === state.selected;
    el.classList.toggle("is-selected", on);
    if (on) el.setAttribute("aria-current", "true");
    else el.removeAttribute("aria-current");
  }
}

function renderBanner() {
  const el = $("#next-action-banner");
  const canvas = $("#diagram-canvas");
  if (!state.nextAction) {
    el.hidden = true;
    el.innerHTML = "";
    canvas.classList.remove("canvas-has-banner");
    return;
  }
  const na = state.nextAction;
  el.className = "next-action na-" + na.action;
  el.hidden = false;
  canvas.classList.add("canvas-has-banner");
  let icon = "chevron";
  if (na.action === "closed") icon = "archive";
  else if (na.action === "work" || na.action === "confirm_step") icon = "play";
  else if (na.action === "unblock") icon = "alert";
  else if (na.action === "close_project") icon = "check-circle";
  else if (na.action === "confirm_plan" || na.action === "add_steps") icon = "flag";
  el.innerHTML = `
    <span class="na-ico">${ic(icon, 15)}</span>
    <div class="na-content">
      <div class="na-head">
        <span class="na-label">Next action</span>
        <code class="na-action">${esc(na.action)}</code>
      </div>
      <div class="na-msg" title="${esc(na.message)}">${esc(na.message)}</div>
    </div>
    ${na.stepId ? `<button type="button" class="btn na-locate" data-na-step="${esc(na.stepId)}" title="Locate ${esc(na.stepId)}">${ic("maximize", 14)}<span>Locate</span></button>` : ""}`;
}

function renderView() {
  const g = state.graph;
  $("#project-view").hidden = !g;
  $("#empty-state").hidden = !!g;
  if (!g) {
    document.title = "opencode-graph";
    return;
  }
  document.title = `${g.meta.project} · opencode-graph`;
  renderSummary(g);
  renderBanner();
  renderOutline(g);
  renderDiagram(g);
  if (state.selected && state.selected !== "__root" && !stepById(g, state.selected)) {
    state.selected = null;
  }
  updateNodeSelection();
  renderDetails();
  $("#export-btn").href = apiPath("/api/export", state.current);
  const upd = state.projectUpdatedAt || g.meta.updatedAt;
  const el = $("#last-updated");
  el.textContent = fmtUpdated(upd);
  el.title = upd ? `Graph last updated: ${fmtDate(upd)}` : "";
  if (state.needFit) fitView();
}

// ---------- diagram + view ----------------------------
/** Lay out the graph for a fixed number of columns, wrapping the main chain into rows. */
function layoutForCols(g, cols) {
  const topLevel = new Set(g.steps.filter((s) => !s.parent).map((s) => s.id));
  const chain = g.steps.filter((s) => topLevel.has(s.id));
  const cellOf = new Map(chain.map((s, k) => [s.id, k + 1])); // cell 0 is the root
  const rel = new Map();
  rel.set("__root", { x: 0, y: 0, row: 0 });
  const sibs = new Map();
  for (const s of g.steps) {
    if (cellOf.has(s.id)) {
      const cell = cellOf.get(s.id);
      rel.set(s.id, { x: (cell % cols) * SLOT_W, y: 0, row: Math.floor(cell / cols) });
      continue;
    }
    const p = s.parent ? rel.get(s.parent) : undefined;
    if (p) {
      const sib = sibs.get(p.id) ?? 0;
      sibs.set(p.id, sib + 1);
      rel.set(s.id, { x: p.x + CHILD_INDENT, y: p.y + CHILD_Y0 + sib * CHILD_GAP_Y, row: p.row });
    } else {
      // defensive: child whose parent is missing
      rel.set(s.id, { x: 0, y: 0, row: 0 });
    }
  }
  const rows = Math.max(1, ...Array.from(rel.values(), (r) => r.row + 1));
  const rowBottoms = new Array(rows).fill(NODE_H);
  for (const r of rel.values()) rowBottoms[r.row] = Math.max(rowBottoms[r.row], r.y + NODE_H);
  const rowTops = new Array(rows).fill(0);
  for (let r = 1; r < rows; r++) rowTops[r] = rowTops[r - 1] + rowBottoms[r - 1] + ROW_GAP;
  const nodes = [];
  for (const [id, r] of rel) nodes.push({ id, x: r.x, y: rowTops[r.row] + r.y });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const maxRight = Math.max(...nodes.map((n) => n.x + NODE_W));
  const maxBottom = Math.max(...nodes.map((n) => n.y + NODE_H));
  return { nodes, byId, worldW: maxRight + 72, worldH: Math.max(320, maxBottom + 72), cols, rows };
}

/** Pick the column count that gives the largest fit-to-view zoom for the current canvas. */
function layoutNodes(g) {
  const canvas = $("#diagram-canvas");
  const banner = $("#next-action-banner");
  const availW = Math.max(200, (canvas?.clientWidth || 1000) - 64);
  const availH = Math.max(180, (canvas?.clientHeight || 700) - 28 - (banner && !banner.hidden ? 86 : 44));
  const totalCells = g.steps.filter((s) => !s.parent).length + 1;
  const maxCols = Math.min(5, Math.max(1, totalCells));
  let best = null;
  let bestScore = -1;
  for (let cols = 1; cols <= maxCols; cols++) {
    const lay = layoutForCols(g, cols);
    const score = Math.min(1.1, availW / lay.worldW, availH / lay.worldH);
    if (score > bestScore + 1e-6) {
      bestScore = score;
      best = lay;
    }
  }
  return best;
}

function edgeList(g, layout) {
  const edges = [];
  // main chain: root followed by the top-level steps, wrapped across rows
  const topLevel = g.steps.filter((s) => !s.parent || !layout.byId.has(s.parent));
  const seq = [layout.byId.get("__root"), ...topLevel.map((s) => layout.byId.get(s.id))];
  for (let k = 0; k < seq.length - 1; k++) {
    const from = seq[k];
    const to = seq[k + 1];
    if (!from || !to) continue;
    if (Math.abs(from.y - to.y) < 1) {
      edges.push({ type: "line", x1: from.x + NODE_W, y1: from.y + NODE_H / 2, x2: to.x, y2: to.y + NODE_H / 2 });
    } else {
      edges.push({
        type: "curve",
        x1: from.x + NODE_W,
        y1: from.y + NODE_H / 2,
        x2: to.x,
        y2: to.y + NODE_H / 2,
        c1x: from.x + NODE_W + 64,
        c1y: from.y + NODE_H / 2 + 36,
        c2x: to.x - 64,
        c2y: to.y + NODE_H / 2 - 36,
      });
    }
  }
  // branches: parent -> child (curve from the bottom edge to the top edge)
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
  let svgHtml = `<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="edge-arrow" d="M 0 0 L 10 5 L 0 10 z"/></marker></defs>`;
  for (const e of edgeList(g, layout)) {
    if (e.type === "curve") {
      svgHtml += `<path d="M ${e.x1} ${e.y1} C ${e.c1x} ${e.c1y}, ${e.c2x} ${e.c2y}, ${e.x2} ${e.y2}" class="edge side" marker-end="url(#arrow)"/>`;
    } else if (e.type === "child") {
      svgHtml += `<path d="M ${e.x1} ${e.y1} C ${e.x1} ${e.y1 + 44}, ${e.x2} ${e.y2 - 44}, ${e.x2} ${e.y2}" class="edge edge-child" marker-end="url(#arrow)"/>`;
    } else {
      svgHtml += `<line x1="${e.x1}" y1="${e.y1}" x2="${e.x2}" y2="${e.y2}" class="edge" marker-end="url(#arrow)"/>`;
    }
  }
  svg.innerHTML = svgHtml;

  for (const n of world.querySelectorAll(".dnode")) n.remove();
  const c = countsOf(g);
  for (const n of nodes) {
    const el = document.createElement("div");
    el.style.left = `${n.x}px`;
    el.style.top = `${n.y}px`;
    if (n.id === "__root") {
      el.className = "dnode droot";
      el.dataset.id = "__root";
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `Project ${g.meta.project}, ${g.done ? "closed" : "open"}`);
      el.innerHTML = `
        <div class="dnode-top">
          <span class="status-ico">${ic(g.done ? "archive" : "folder", 14)}</span>
          <span class="nid">project</span>
          <span class="spill">${g.done ? "closed" : "open"}</span>
        </div>
        <div class="ntitle" title="${esc(g.meta.project)}">${esc(g.meta.project)}</div>`;
      el.title = `${c.done + c.skipped}/${c.total} steps closed`;
    } else {
      const s = stepById(g, n.id);
      const st = STATUS[s.status] || { icon: "alert", label: s.status };
      el.className = `dnode s-${s.status}`;
      el.dataset.id = s.id;
      el.tabIndex = 0;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `Step ${s.id}, ${st.label}: ${s.title}`);
      const gateTitle = `Mode: ${stepMode(g, s.id)} · Start: ${s.startGate?.confirmedBy ? `${s.startGate.confirmedBy} (${fmtDate(s.startGate.confirmedAt)})` : "not started"} · Completed: ${s.gate.confirmedBy ? `${s.gate.confirmedBy} (${fmtDate(s.gate.confirmedAt)})` : "not completed"}`;
      const gate = s.gate.confirmedBy
        ? `<span class="gate ok" title="${esc(gateTitle)}">${ic("check", 13)}</span>`
        : `<span class="gate lock" title="${esc(gateTitle)}">${ic("lock", 13)}</span>`;
      el.innerHTML = `
        <div class="dnode-top">
          <span class="status-ico">${ic(st.icon, 14)}</span>
          <span class="nid">${esc(s.id)}</span>
          <span class="spill">${esc(s.status)}</span>
          ${gate}
        </div>
        <div class="ntitle" title="${esc(s.title)}">${esc(s.title)}</div>`;
    }
    world.appendChild(el);
  }
  updateNodeSelection();
  applyView();
}

function updateNodeSelection() {
  for (const el of document.querySelectorAll("#diagram-world .dnode")) {
    const on = el.dataset.id === state.selected;
    el.classList.toggle("is-selected", on);
    el.setAttribute("aria-pressed", on ? "true" : "false");
  }
}

function applyView() {
  const v = state.view;
  $("#diagram-world").style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.z})`;
  const canvas = $("#diagram-canvas");
  canvas.style.backgroundSize = `${24 * v.z}px ${24 * v.z}px`;
  canvas.style.backgroundPosition = `${v.x}px ${v.y}px`;
  $("#zoom-level").textContent = `${Math.round(v.z * 100)}%`;
}

function fitView() {
  if (!state.graph || !state.layout) return;
  const canvas = $("#diagram-canvas");
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  if (!cw || !ch) return;
  const padX = 32;
  const padTop = 28;
  const banner = $("#next-action-banner");
  const padBottom = banner && !banner.hidden ? 86 : 44;
  const availW = Math.max(120, cw - padX * 2);
  const availH = Math.max(100, ch - padTop - padBottom);
  const z = Math.min(1.1, Math.max(0.1, Math.min(availW / state.layout.worldW, availH / state.layout.worldH)));
  state.view.z = z;
  state.view.x = padX + (availW - state.layout.worldW * z) / 2;
  state.view.y = padTop + (availH - state.layout.worldH * z) / 2;
  state.needFit = false;
  applyView();
}

function initView() { state.view = { x: 24, y: 24, z: 1 }; applyView(); }

function zoomAt(mx, my, factor) {
  const v = state.view;
  const z2 = Math.min(2.5, Math.max(0.12, v.z * factor));
  const f = z2 / v.z;
  v.x = mx - (mx - v.x) * f;
  v.y = my - (my - v.y) * f;
  v.z = z2;
  applyView();
}

function zoomAtCenter(factor) {
  const c = $("#diagram-canvas");
  zoomAt(c.clientWidth / 2, c.clientHeight / 2, factor);
}

function resetZoom() {
  const v = state.view;
  zoomAtCenter(1 / v.z);
}

// ---------- selection + details panel -----------------------------------------------
function centerOnNode(id) {
  if (!state.layout) return;
  const node = state.layout.byId.get(id);
  if (!node) return;
  const canvas = $("#diagram-canvas");
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  if (!cw || !ch) return;
  const panel = $("#details-panel");
  const panelOverlay = panel && !panel.hidden && window.matchMedia("(max-width: 980px)").matches;
  const visibleW = panelOverlay ? Math.max(200, cw - panel.offsetWidth) : cw;
  const z = Math.max(state.view.z, 0.85);
  state.view.z = z;
  state.view.x = visibleW / 2 - (node.x + NODE_W / 2) * z;
  const banner = $("#next-action-banner");
  const bannerH = banner && !banner.hidden ? banner.offsetHeight + 24 : 0;
  state.view.y = (ch - bannerH) / 2 - (node.y + NODE_H / 2) * z;
  applyView();
}

function selectNode(id, { center = false } = {}) {
  state.selected = id || null;
  if (!state.selected) {
    renderDetails();
    updateNodeSelection();
    updateOutlineSelection();
    return;
  }
  updateNodeSelection();
  updateOutlineSelection();
  renderDetails();
  if (center) centerOnNode(id);
  if (state.selected && $("#sidebar")?.classList.contains("is-open")) setSidebarOpen(false);
}

function closeDetailsBtn() {
  return `<button type="button" class="btn-icon detail-close" data-close-details title="Close (Esc)" aria-label="Close details">${ic("x", 16)}</button>`;
}

function renderDetails() {
  const panel = $("#details-panel");
  const g = state.graph;
  if (!g || !state.selected || (state.selected !== "__root" && !stepById(g, state.selected))) {
    panel.hidden = true;
    panel.innerHTML = "";
    state.detailSig = "";
    $("#project-view")?.classList.remove("has-details");
    return;
  }
  const sig = JSON.stringify([state.current, g.meta.updatedAt, state.selected, g.done ?? null, g.gateModes ?? {}, g.steps.length, g.reopenHistory?.length ?? 0]);
  if (!panel.hidden && state.detailSig === sig) return;
  panel.hidden = false;
  $("#project-view")?.classList.add("has-details");
  state.detailSig = sig;

  let html = "";
  if (state.selected === "__root") {
    const c = countsOf(g);
    const done = g.done;
    const hist = g.reopenHistory ?? [];
    const archive = g.archive ?? [];
    html = `
      <header class="detail-head">
        <div class="detail-head-main">
          <div class="detail-kicker">Project</div>
          <h2 class="detail-title">${esc(g.meta.project)}</h2>
        </div>
        ${closeDetailsBtn()}
      </header>
      <div class="detail-body">
        <div class="chip-row">
          <span class="pill ${done ? "pill-muted" : "pill-ok"}">${done ? "closed" : "open"}</span>
          <span class="pill pill-muted">${c.done}/${c.total} closed</span>
          ${hist.length ? `<span class="pill pill-muted">reopened ${hist.length}x</span>` : ""}
        </div>
        <div class="detail-section">
          <h4>Project path</h4>
          <div class="path-text mono">${esc(state.projectPath || "—")}</div>
        </div>
        <div class="detail-section">
          <h4>Purpose</h4>
          <p class="note-text">${esc(g.planning.purpose || "No purpose recorded yet.")}</p>
        </div>
        <div class="detail-section">
          <h4>Overview</h4>
          <dl class="kv">
            <dt>Gates</dt><dd>${esc(gateModesSummary(g))}</dd>
            <dt>Plan gate</dt><dd>${g.planning.confirmedBy ? `${esc(g.planning.confirmedBy)} · ${esc(fmtDate(g.planning.confirmedAt))}` : "not confirmed"}</dd>
            <dt>Steps</dt><dd>${c.done} done, ${c.skipped} skipped, ${c.active} active, ${c.pending} pending, ${c.blocked} blocked</dd>
            <dt>Created</dt><dd>${esc(fmtDate(g.meta.createdAt))}</dd>
            <dt>Updated</dt><dd>${esc(fmtDate(g.meta.updatedAt))}</dd>
          </dl>
        </div>
        ${done ? `<div class="detail-section">
          <h4>Done</h4>
          <div class="detail-done-summary">
            <div class="note-card"><div class="note-label">Summary</div><p class="note-text">${esc(done.summary)}</p></div>
            <div class="note-card"><div class="note-label">Verification</div><p class="note-text">${esc(done.verification)}</p></div>
            <div class="muted small">Closed ${esc(fmtDate(done.at))}</div>
          </div>
        </div>` : ""}
        ${hist.length ? `<div class="detail-section">
          <h4>Previous closures</h4>
          <ul class="detail-history">${hist.map((h) => `<li>${esc(fmtDate(h.at))} — ${esc(h.summary)}</li>`).join("")}</ul>
        </div>` : ""}
        ${archive.length ? `<div class="detail-section">
          <h4>Completed tasks</h4>
          <ul class="detail-history">${archive.slice().reverse().map((a) => `<li><b>${esc(a.task)}:</b> ${esc(a.summary)} <span class="muted">(${esc(fmtDate(a.at))})</span></li>`).join("")}</ul>
        </div>` : ""}
      </div>`;
  } else {
    const s = stepById(g, state.selected);
    const st = STATUS[s.status] || { icon: "alert", label: s.status };
    const notes = [
      ["What", s.notes?.what],
      ["Why", s.notes?.why],
      ["Complications", s.notes?.complications],
    ].filter(([, v]) => v);
    const notesHtml = notes.length
      ? notes.map(([label, text]) => `<div class="note-card"><div class="note-label">${label}</div><p class="note-text">${esc(text)}</p></div>`).join("")
      : `<p class="muted small">No execution notes recorded yet.</p>`;
    const skillsHtml = s.skills?.length
      ? `<div class="detail-section"><h4>Skills</h4><div class="chip-row">${s.skills.map((k) => `<span class="skill-chip">${esc(k)}</span>`).join("")}</div></div>`
      : "";
    const kids = g.steps.filter((c) => c.parent === s.id);
    const kidsHtml = kids.length
      ? `<div class="detail-section"><h4>Substeps (${kids.length})</h4><div class="detail-link-list">${kids.map((c) => {
          const cst = STATUS[c.status] || { icon: "alert", label: c.status };
          return `<button type="button" class="detail-link" data-goto-step="${esc(c.id)}" title="Show ${esc(c.id)}">
            <span class="outline-dot st-${esc(c.status)}">${ic(cst.icon, 13)}</span>
            <span class="outline-id">${esc(c.id)}</span>
            <span class="dl-title">${esc(c.title)}</span>
            <span class="dl-state">${esc(c.status)}</span>
          </button>`;
        }).join("")}</div></div>`
      : "";
    const parentChip = s.parent
      ? `<button type="button" class="chip" data-goto-step="${esc(s.parent)}" title="Show parent ${esc(s.parent)}">Parent ${esc(s.parent)}</button>`
      : "";
    const startGate = s.startGate?.confirmedBy
      ? `${esc(s.startGate.confirmedBy)} · ${esc(fmtDate(s.startGate.confirmedAt))}`
      : "not started";
    const completionGate = s.gate?.confirmedBy
      ? `${esc(s.gate.confirmedBy)} · ${esc(fmtDate(s.gate.confirmedAt))}`
      : "not completed";
    html = `
      <header class="detail-head">
        <div class="detail-head-main">
          <div class="detail-kicker">${esc(s.id)}${s.parent ? ` · substep of ${esc(s.parent)}` : ""}</div>
          <h2 class="detail-title">${esc(s.title)}</h2>
        </div>
        ${closeDetailsBtn()}
      </header>
      <div class="detail-body">
        <div class="chip-row">
          <span class="pill st-pill s-${esc(s.status)}">${ic(st.icon, 12)} ${esc(st.label)}</span>
          <span class="pill pill-muted" title="Gate mode">Mode: ${esc(stepMode(g, s.id))}</span>
          ${parentChip}
        </div>
        <div class="detail-section">
          <h4>Execution notes</h4>
          ${notesHtml}
        </div>
        ${skillsHtml}
        ${kidsHtml}
        <div class="detail-section">
          <h4>Gates &amp; timestamps</h4>
          <dl class="kv">
            <dt>Start gate</dt><dd>${startGate}</dd>
            <dt>Completion</dt><dd>${completionGate}</dd>
            <dt>Updated</dt><dd>${esc(fmtDate(s.updatedAt))}</dd>
          </dl>
        </div>
      </div>`;
  }
  panel.innerHTML = html;
}

// ---------- planning.md drawer (side panel, identical to the export) ----------------
function mdHeaderHtml(withActions) {
  const tabs = withActions
    ? `<div class="segmented" role="tablist" aria-label="planning.md view">
        <button type="button" role="tab" aria-selected="${state.mdView === "rendered"}" class="${state.mdView === "rendered" ? "is-active" : ""}" data-md-view="rendered">Rendered</button>
        <button type="button" role="tab" aria-selected="${state.mdView === "raw"}" class="${state.mdView === "raw" ? "is-active" : ""}" data-md-view="raw">Raw</button>
      </div>
      <button id="md-copy" type="button" class="btn" title="Copy planning.md">${ic("copy", 14)}<span>Copy</span></button>`
    : "";
  return `<header class="md-header">
    <h3>${ic("file", 15)} planning.md <span class="muted">— same as the export</span></h3>
    <div class="md-actions">
      ${tabs}
      <button id="md-close" type="button" class="btn-icon" title="Close (Esc)" aria-label="Close planning.md">${ic("x", 16)}</button>
    </div>
  </header>`;
}

function renderMdDrawer() {
  const d = $("#md-drawer");
  if (!state.mdOpen) {
    d.hidden = true;
    d.innerHTML = "";
    return;
  }
  d.hidden = false;
  if (state.mdLoading) {
    d.innerHTML = `${mdHeaderHtml(false)}<div class="md-body"><div class="md-loading">${ic("refresh", 14)} Loading planning.md…</div></div>`;
    return;
  }
  if (state.mdError) {
    d.innerHTML = `${mdHeaderHtml(false)}<div class="md-body">
      <div class="md-error">
        <span class="na-ico">${ic("alert", 15)}</span>
        <div>
          <p><b>Could not load planning.md:</b> ${esc(state.mdError)}</p>
          <button id="md-retry" type="button" class="btn" title="Retry loading">${ic("refresh", 14)}<span>Retry</span></button>
        </div>
      </div>
    </div>`;
    return;
  }
  const body = state.mdView === "raw"
    ? `<pre class="md-raw">${esc(state.lastMd ?? "")}</pre>`
    : `<div class="markdown">${renderMarkdownHtml(state.lastMd ?? "")}</div>`;
  d.innerHTML = `${mdHeaderHtml(true)}<div class="md-body">${body}</div>`;
}

async function loadMd(force = false) {
  if (!state.current) return;
  if (force) state.mdError = null;
  state.mdLoading = true;
  renderMdDrawer();
  try {
    const res = await fetch(apiPath("/api/export", state.current));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const md = await res.text();
    if (!state.mdOpen) { state.mdLoading = false; return; }
    state.lastMd = md;
    state.mdError = null;
    state.mdLoading = false;
    renderMdDrawer();
  } catch (e) {
    state.mdLoading = false;
    state.mdError = e instanceof Error ? e.message : String(e);
    renderMdDrawer();
  }
}

function toggleMdDrawer() {
  if (state.mdOpen) { closeMdDrawer(); return; }
  state.mdOpen = true;
  state.mdView = "rendered";
  state.lastMd = null;
  state.mdError = null;
  loadMd(true);
}

function closeMdDrawer() {
  state.mdOpen = false;
  state.mdLoading = false;
  state.mdError = null;
  state.lastMd = null;
  const d = $("#md-drawer");
  d.hidden = true;
  d.innerHTML = "";
}

async function refreshMd() {
  // if the drawer is open, keep its content in sync with the export (without flicker)
  if (!state.mdOpen || state.mdLoading) return;
  try {
    const res = await fetch(apiPath("/api/export", state.current));
    if (!res.ok) return;
    const md = await res.text();
    if (!state.mdOpen || md === state.lastMd) return;
    state.lastMd = md;
    state.mdError = null;
    renderMdDrawer();
  } catch {
    // the next polling tick will try again
  }
}

async function copyMd() {
  if (state.lastMd == null) return;
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(state.lastMd);
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    const ta = document.createElement("textarea");
    ta.value = state.lastMd;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try { copied = document.execCommand("copy"); } catch { copied = false; }
    ta.remove();
  }
  const btn = $("#md-copy");
  if (btn && copied) {
    btn.innerHTML = `${ic("check", 14)}<span>Copied</span>`;
    btn.classList.add("is-ok");
    setTimeout(() => {
      const b = $("#md-copy");
      if (b) {
        b.innerHTML = `${ic("copy", 14)}<span>Copy</span>`;
        b.classList.remove("is-ok");
      }
    }, 1500);
  }
}

// ---------- markdown (minimal renderer) ---------------------------------------------
function inlineMd(s) {
  return s
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
}

function renderMarkdownHtml(md) {
  const out = [];
  const listStack = [];
  const closeListsTo = (level) => {
    while (listStack.length && listStack[listStack.length - 1] > level) {
      out.push("</ul>");
      listStack.pop();
    }
  };
  const closeAllLists = () => closeListsTo(-1);
  for (const line of md.split("\n")) {
    const bullet = line.match(/^(\s*)[-*] (.*)$/);
    if (bullet) {
      const indent = bullet[1].replace(/\t/g, "  ").length;
      const level = Math.min(4, Math.floor(indent / 2));
      closeListsTo(level);
      if (!listStack.length || listStack[listStack.length - 1] < level) {
        out.push("<ul>");
        listStack.push(level);
      }
      out.push(`<li>${inlineMd(esc(bullet[2]))}</li>`);
      continue;
    }
    closeAllLists();
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { const lvl = Math.min(h[1].length + 2, 6); out.push(`<h${lvl}>${inlineMd(esc(h[2]))}</h${lvl}>`); continue; }
    if (/^\s*---+\s*$/.test(line)) { out.push("<hr>"); continue; }
    if (line.trim() === "") continue;
    out.push(`<p>${inlineMd(esc(line))}</p>`);
  }
  closeAllLists();
  return out.join("\n");
}

// ---------- connection / project errors --------------------------------------------
function showToast(html) {
  const el = $("#conn-error");
  el.hidden = false;
  el.innerHTML = html;
}
function showConnError(e) {
  showToast(`<span class="na-ico">${ic("alert", 15)}</span><div><b>Server connection failed:</b> ${esc(e?.message || e)}. Retrying automatically.</div>`);
}
function showProjectError(e) {
  showToast(`<span class="na-ico">${ic("alert", 15)}</span><div><b>Could not load this graph:</b> ${esc(e?.message || e)}</div>`);
}
function hideConnError() { $("#conn-error").hidden = true; }

// ---------- theme + sidebar + filters ------------------------------------------------
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const btn = $("#theme-btn");
  if (!btn) return;
  const nextLabel = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
  btn.innerHTML = theme === "dark" ? ic("sun", 16) : ic("moon", 16);
  btn.title = nextLabel;
  btn.setAttribute("aria-label", nextLabel);
}
function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem("opencode-graph-theme"); } catch { /* storage unavailable */ }
  const prefersLight = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
  applyTheme(saved === "light" || saved === "dark" ? saved : (prefersLight ? "light" : "dark"));
}

function isMobileSidebar() { return window.matchMedia("(max-width: 980px)").matches; }
function setSidebarOpen(open) {
  const sb = $("#sidebar");
  if (!sb) return;
  sb.classList.toggle("is-open", open);
  $("#sidebar-backdrop").hidden = !open;
  $("#sidebar-toggle").setAttribute("aria-expanded", open ? "true" : "false");
}

function resetFilters() {
  state.filter = "all";
  state.query = "";
  const input = $("#step-search");
  if (input) input.value = "";
}

function selectProject(key) {
  state.current = key;
  state.graph = null;
  state.nextAction = null;
  state.projectPath = "";
  state.projectUpdatedAt = null;
  state.selected = null;
  state.lastSig = "";
  state.outlineSig = "";
  state.detailSig = "";
  state.needFit = true;
  delete state.projectEtag;
  closeMdDrawer();
  resetFilters();
  renderDetails();
  $("#project-view").hidden = true;
  $("#empty-state").hidden = true;
  syncUrl();
  setSidebarOpen(false);
  tick();
}

// ---------- main loop -------------------------------------------------------------
let busy = false;
let pendingTick = false;

async function tick(force = false) {
  if (busy) { pendingTick = true; return; }
  busy = true;
  try {
    if (force) {
      delete state.projectsEtag;
      delete state.projectEtag;
    }
    let projectsChanged = false;
    try {
      projectsChanged = await loadProjects(force);
    } catch (e) {
      showConnError(e);
      return;
    }
    hideConnError();
    if (projectsChanged) renderProjects();
    if (state.current && !state.projects.some((p) => keyFor(p) === state.current)) {
      state.current = null;
      state.graph = null;
      state.nextAction = null;
      state.selected = null;
      state.lastSig = "";
      delete state.projectEtag;
      syncUrl();
      renderDetails();
      renderProjects();
    }
    if (!state.current) {
      $("#project-view").hidden = true;
      $("#empty-state").hidden = state.projects.length !== 0;
      document.title = "opencode-graph";
      return;
    }
    try {
      const changed = await loadProject(state.current, force);
      if (state.needFit || changed) {
        if (changed) await refreshMd();
        renderView();
      }
    } catch (e) {
      showProjectError(e);
    }
  } finally {
    busy = false;
    if (pendingTick) {
      pendingTick = false;
      tick(true);
    }
  }
}

function syncUrl() {
  const url = new URL(location.href);
  if (state.current) url.searchParams.set("project", state.current);
  else url.searchParams.delete("project");
  history.replaceState(null, "", url);
}

// ---------- events ------------------------------------------------------------------------
$("#refresh-btn").addEventListener("click", async () => {
  const btn = $("#refresh-btn");
  btn.classList.add("is-spinning");
  try { await tick(true); } finally { setTimeout(() => btn.classList.remove("is-spinning"), 350); }
});

$("#theme-btn").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyTheme(next);
  try { localStorage.setItem("opencode-graph-theme", next); } catch { /* ignore */ }
});

$("#sidebar-toggle").addEventListener("click", () => {
  setSidebarOpen(!$("#sidebar").classList.contains("is-open"));
});
$("#sidebar-backdrop").addEventListener("click", () => setSidebarOpen(false));

$("#project-select").addEventListener("change", (e) => {
  if (!e.target.value) return;
  selectProject(e.target.value);
});

// zoom: wheel (toward the cursor) + buttons
$("#diagram-canvas").addEventListener("wheel", (e) => {
  e.preventDefault();
  const rect = e.currentTarget.getBoundingClientRect();
  zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-e.deltaY * 0.0015));
}, { passive: false });

$("#zoom-in").addEventListener("click", () => zoomAtCenter(1.2));
$("#zoom-out").addEventListener("click", () => zoomAtCenter(1 / 1.2));
$("#zoom-reset").addEventListener("click", () => resetZoom());
$("#fit-btn").addEventListener("click", () => fitView());

$("#focus-active-btn").addEventListener("click", () => locateNextAction());

function locateNextAction() {
  if (!state.graph) return;
  const na = state.nextAction;
  let id = na?.stepId;
  if (!id) {
    const active = state.graph.steps.find((s) => s.status === "active");
    const blocked = state.graph.steps.find((s) => s.status === "blocked");
    const pending = state.graph.steps.find((s) => s.status === "pending");
    id = active?.id ?? blocked?.id ?? pending?.id ?? "__root";
  }
  selectNode(id, { center: true });
}

// pan: drag on the canvas background (not on nodes or banner)
let dragInfo = null;
let dragMoved = false;
$("#diagram-canvas").addEventListener("pointerdown", (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  if (e.target.closest(".dnode") || e.target.closest(".next-action") || e.target.closest("button")) return;
  dragInfo = { sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y };
  dragMoved = false;
  e.currentTarget.classList.add("is-panning");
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
function endPan(e) {
  if (!dragInfo) return;
  dragInfo = null;
  const canvas = $("#diagram-canvas");
  canvas.classList.remove("is-panning");
  try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
}
$("#diagram-canvas").addEventListener("pointerup", endPan);
$("#diagram-canvas").addEventListener("pointercancel", endPan);

// click: on a node -> select + details; on the background -> close details
$("#diagram-canvas").addEventListener("click", (e) => {
  if (dragMoved) { dragMoved = false; return; } // it was a pan, not a click
  const el = e.target.closest(".dnode");
  if (el) {
    selectNode(el.dataset.id);
    return;
  }
  if (e.target.closest(".next-action")) return;
  if (state.selected) selectNode(null);
});

$("#diagram-canvas").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const el = e.target.closest ? e.target.closest(".dnode") : null;
  if (!el) return;
  e.preventDefault();
  selectNode(el.dataset.id);
});

$("#next-action-banner").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-na-step]");
  if (btn) selectNode(btn.dataset.naStep, { center: true });
});

$("#root-details-btn").addEventListener("click", () => selectNode("__root", { center: true }));

$("#details-panel").addEventListener("click", (e) => {
  if (e.target.closest("[data-close-details]")) {
    selectNode(null);
    return;
  }
  const link = e.target.closest("[data-goto-step]");
  if (link) selectNode(link.dataset.gotoStep, { center: true });
});

$("#step-outline").addEventListener("click", (e) => {
  const item = e.target.closest("[data-step]");
  if (item) selectNode(item.dataset.step, { center: true });
});

$("#step-search").addEventListener("input", (e) => {
  state.query = e.target.value;
  if (state.graph) renderOutline(state.graph);
});
$("#status-filters").addEventListener("click", (e) => {
  const chip = e.target.closest("[data-filter]");
  if (!chip) return;
  state.filter = chip.dataset.filter;
  if (state.graph) renderOutline(state.graph);
});

$("#md-drawer").addEventListener("click", (e) => {
  if (e.target.closest("#md-close")) { closeMdDrawer(); return; }
  if (e.target.closest("#md-retry")) { loadMd(true); return; }
  if (e.target.closest("#md-copy")) { copyMd(); return; }
  const tab = e.target.closest("[data-md-view]");
  if (tab) {
    state.mdView = tab.dataset.mdView;
    renderMdDrawer();
  }
});

$("#md-btn").addEventListener("click", () => toggleMdDrawer());

document.addEventListener("keydown", (e) => {
  const t = e.target;
  const tag = t && t.tagName ? t.tagName.toLowerCase() : "";
  const typing = tag === "input" || tag === "textarea" || tag === "select" || (t && t.isContentEditable);
  if (e.key === "Escape") {
    if (typing) {
      if (t.blur) t.blur();
      return;
    }
    if (state.mdOpen) { closeMdDrawer(); return; }
    if (state.selected) { selectNode(null); return; }
    if ($("#sidebar").classList.contains("is-open")) { setSidebarOpen(false); return; }
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "f" || e.key === "F") { e.preventDefault(); fitView(); }
  else if (e.key === "0") { e.preventDefault(); resetZoom(); }
  else if (e.key === "+" || e.key === "=") { e.preventDefault(); zoomAtCenter(1.2); }
  else if (e.key === "-" || e.key === "_") { e.preventDefault(); zoomAtCenter(1 / 1.2); }
  else if (e.key === "l" || e.key === "L") { e.preventDefault(); locateNextAction(); }
  else if (e.key === "/") {
    e.preventDefault();
    if (isMobileSidebar()) setSidebarOpen(true);
    const input = $("#step-search");
    if (input) input.focus();
  }
});

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!state.graph) return;
    state.lastSig = "";
    state.needFit = true;
    renderView();
  }, 180);
});

document.addEventListener("visibilitychange", () => {
  const dot = $("#live-dot");
  if (document.hidden) {
    dot.classList.add("is-paused");
    dot.title = "Polling paused while the tab is hidden";
  } else {
    dot.classList.remove("is-paused");
    dot.title = "Polling for updates";
    tick();
  }
});

// ---------- init ----------------------------------------------------------------------------
initTheme();
initView();
tick();
setInterval(() => { if (!document.hidden) tick(); }, POLL_MS);
