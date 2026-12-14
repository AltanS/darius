/**
 * Standalone server-rendered Automation Dashboard and Workspace Milestone UI
 * for the darius v2 Control Plane.
 *
 * Security and visual invariants:
 * - Zero external CDN dependencies (self-contained HTML, CSS, and small inline script).
 * - Every untrusted text field passes through `escapeHtml` before HTML interpolation.
 * - No rounded card combines a thick left accent border with border-radius.
 * - Workspace pages include an instant keyboard Milestone Finder (`/` or `Cmd+K`/`Ctrl+K`)
 *   showing "Last worked on" and "Newest" milestones.
 * - Milestone detail pages show a simple plain summary card right at the top.
 */

import type { DashboardSnapshot, MilestoneFinderItem } from "../contracts/api.ts";
import type {
  ApprovalRecord,
  JobRecord,
  MilestoneRecord,
  SpecCheckRecord,
  SpecRecord,
  WorkerRecord,
  WorklogEntryRecord,
  WorklogThreadRecord,
  WorkspaceRecord,
} from "../control-plane/store.ts";
import type { MilestoneFinderResult } from "../tracker/finder.ts";

export interface FleetDashboardRenderOptions {
  readonly snapshot: DashboardSnapshot;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly jobs: readonly JobRecord[];
  readonly workers: readonly WorkerRecord[];
  readonly approvals: readonly ApprovalRecord[];
}

export interface WorkspacePageRenderOptions {
  readonly workspace: WorkspaceRecord;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly snapshot: DashboardSnapshot;
  readonly finder: MilestoneFinderResult;
}

export interface MilestoneSpecDetail {
  readonly spec: SpecRecord;
  readonly checks: readonly SpecCheckRecord[];
}

export interface MilestoneWorklogDetail {
  readonly thread: WorklogThreadRecord;
  readonly entries: readonly WorklogEntryRecord[];
}

export interface MilestoneDetailRenderOptions {
  readonly workspace: WorkspaceRecord;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly milestone: MilestoneRecord;
  readonly finder: MilestoneFinderResult;
  readonly specs: readonly MilestoneSpecDetail[];
  readonly worklogs: readonly MilestoneWorklogDetail[];
}

/** Strict HTML entity escaping for all untrusted text inserted into markup or attributes. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Safely serialize JSON for embedding inside a `<script type="application/json">` tag. */
function safeJsonScript(value: string): string {
  return value.replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026");
}

function renderWorkspaceBadge(ws: WorkspaceRecord): string {
  if (ws.iconKind === "emoji" && ws.iconValue !== null && ws.iconValue.trim().length > 0) {
    return `<span class="ws-icon" aria-hidden="true">${escapeHtml(ws.iconValue)}</span>`;
  }
  if (ws.iconKind === "icon" && ws.iconValue !== null && ws.iconValue.trim().length > 0) {
    return `<span class="ws-icon ws-icon-name" aria-hidden="true">${escapeHtml(ws.iconValue.slice(0, 2).toUpperCase())}</span>`;
  }
  if (ws.iconKind === "image" && ws.iconValue !== null && ws.iconValue.trim().length > 0) {
    return `<span class="ws-icon ws-icon-img" title="${escapeHtml(ws.iconValue)}" aria-hidden="true">IMG</span>`;
  }
  const initials = ws.displayName.trim().slice(0, 2).toUpperCase() || "WS";
  return `<span class="ws-icon" aria-hidden="true">${escapeHtml(initials)}</span>`;
}

const DASHBOARD_CSS = `
:root {
  --bg: #f6f7f9;
  --surface: #ffffff;
  --surface-alt: #f0f2f6;
  --border: #d8dee9;
  --text: #161b22;
  --muted: #57606a;
  --accent: #2563eb;
  --ok: #15803d;
  --warn: #b45309;
  --danger: #b91c1c;
  --shadow: 0 1px 3px rgba(15, 23, 42, 0.06);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117;
    --surface: #161b22;
    --surface-alt: #1f2630;
    --border: #30363d;
    --text: #e6edf3;
    --muted: #8b949e;
    --accent: #60a5fa;
    --ok: #4ade80;
    --warn: #fbbf24;
    --danger: #f87171;
    --shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
.topbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.brand { font-weight: 700; font-size: 16px; color: var(--text); }
.nav-links { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.nav-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface-alt);
  color: var(--text);
  font-size: 13px;
}
.ws-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 4px;
  border-radius: 6px;
  background: var(--surface);
  border: 1px solid var(--border);
  font-size: 12px;
  font-weight: 600;
}
.container { max-width: 1120px; margin: 0 auto; padding: 20px; }
.grid-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 16px;
  box-shadow: var(--shadow);
  margin-bottom: 16px;
}
.summary-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 20px;
  box-shadow: var(--shadow);
  margin-bottom: 20px;
}
.summary-lead { font-size: 17px; margin: 8px 0 12px; color: var(--text); }
.metric-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.metric-val { font-size: 26px; font-weight: 700; margin-top: 4px; }
.section-title { margin: 0 0 12px; font-size: 16px; }
.table { width: 100%; border-collapse: collapse; font-size: 14px; }
.table th, .table td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
.table th { font-size: 12px; color: var(--muted); text-transform: uppercase; }
.badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--border);
  background: var(--surface-alt);
}
.badge-ok { color: var(--ok); }
.badge-warn { color: var(--warn); }
.badge-danger { color: var(--danger); }
.muted { color: var(--muted); font-size: 13px; }
.finder-trigger {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  cursor: pointer;
  font-size: 14px;
}
kbd {
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--surface-alt);
  font-size: 11px;
}
dialog.finder-dialog {
  width: min(640px, 92vw);
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--surface);
  color: var(--text);
  padding: 16px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.25);
}
.finder-input {
  width: 100%;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-size: 15px;
  margin-bottom: 12px;
}
.finder-list { list-style: none; padding: 0; margin: 0 0 12px; }
.finder-item {
  display: block;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  margin-bottom: 6px;
  background: var(--surface-alt);
  color: var(--text);
}
.sql-box {
  width: 100%;
  min-height: 84px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 13px;
  padding: 10px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
}
.btn {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface-alt);
  color: var(--text);
  cursor: pointer;
  font-size: 13px;
}
pre.output {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px;
  overflow-x: auto;
  font-size: 12px;
}
`;

function renderTopbar(workspaces: readonly WorkspaceRecord[], currentSlug: string | null): string {
  const wsLinks = workspaces
    .map((ws) => {
      const active = ws.slug === currentSlug ? ' aria-current="page"' : "";
      return `<a class="nav-pill" href="/v2/ui/w/${encodeURIComponent(ws.slug)}"${active}>${renderWorkspaceBadge(ws)}<span>${escapeHtml(ws.displayName)}</span></a>`;
    })
    .join("");
  return `<header class="topbar">
  <a class="brand" href="/v2/ui">darius v2 Automation Dashboard</a>
  <nav class="nav-links" aria-label="Workspaces">
    <a class="nav-pill" href="/v2/ui">Fleet</a>
    ${wsLinks}
  </nav>
</header>`;
}

function renderFinderListItems(wsSlug: string, items: readonly MilestoneFinderItem[]): string {
  if (items.length === 0) {
    return `<li class="muted">No milestones yet.</li>`;
  }
  return items
    .map(
      (item) =>
        `<li><a class="finder-item" href="/v2/ui/w/${encodeURIComponent(wsSlug)}/milestones/${encodeURIComponent(item.slug)}"><strong>M${String(item.number)} ${escapeHtml(item.title)}</strong> <span class="badge">${escapeHtml(item.status)}</span><div class="muted">${escapeHtml(item.summary)}</div></a></li>`,
    )
    .join("");
}

function renderMilestoneFinderModal(wsSlug: string, finder: MilestoneFinderResult): string {
  const payload = safeJsonScript(
    JSON.stringify({
      workspaceSlug: wsSlug,
      items: finder.matches.map((item) => ({
        number: item.number,
        slug: item.slug,
        title: item.title,
        summary: item.summary,
        status: item.status,
      })),
    }),
  );

  return `<dialog id="milestone-finder-dialog" class="finder-dialog" aria-label="Find milestone">
  <input id="milestone-finder-input" class="finder-input" type="search" placeholder="Search milestones by number, title, or summary..." autocomplete="off" />
  <div id="milestone-finder-sections">
    <h3 class="section-title">Last worked on</h3>
    <ul class="finder-list">${renderFinderListItems(wsSlug, finder.lastWorkedOn)}</ul>
    <h3 class="section-title">Newest</h3>
    <ul class="finder-list">${renderFinderListItems(wsSlug, finder.newest)}</ul>
  </div>
  <ul id="milestone-finder-results" class="finder-list" hidden></ul>
  <div style="display:flex;justify-content:space-between;align-items:center;">
    <span class="muted">Shortcuts: <kbd>/</kbd> or <kbd>Cmd+K</kbd>, <kbd>Esc</kbd> to close</span>
    <button type="button" class="btn" id="milestone-finder-close">Close</button>
  </div>
</dialog>
<script type="application/json" id="milestone-finder-data">${payload}</script>
<script>
(() => {
  const dlg = document.getElementById("milestone-finder-dialog");
  const openBtn = document.getElementById("milestone-finder-open");
  const closeBtn = document.getElementById("milestone-finder-close");
  const input = document.getElementById("milestone-finder-input");
  const sections = document.getElementById("milestone-finder-sections");
  const results = document.getElementById("milestone-finder-results");
  const dataEl = document.getElementById("milestone-finder-data");
  if (!dlg || !input || !sections || !results || !dataEl) return;
  const parsed = JSON.parse(dataEl.textContent || "{}");
  const wsSlug = parsed.workspaceSlug || "";
  const items = Array.isArray(parsed.items) ? parsed.items : [];
  const openFinder = () => {
    if (typeof dlg.showModal === "function" && !dlg.open) dlg.showModal();
    input.value = "";
    sections.hidden = false;
    results.hidden = true;
    input.focus();
  };
  if (openBtn) openBtn.addEventListener("click", openFinder);
  if (closeBtn) closeBtn.addEventListener("click", () => dlg.close());
  document.addEventListener("keydown", (ev) => {
    const tag = (ev.target && ev.target.tagName) ? ev.target.tagName.toLowerCase() : "";
    const editing = tag === "input" || tag === "textarea" || tag === "select";
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      openFinder();
    } else if (!editing && ev.key === "/") {
      ev.preventDefault();
      openFinder();
    }
  });
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    if (!q) {
      sections.hidden = false;
      results.hidden = true;
      return;
    }
    sections.hidden = true;
    results.hidden = false;
    results.textContent = "";
    const hits = items.filter((it) => {
      const hay = ("m" + it.number + " " + it.slug + " " + it.title + " " + it.summary).toLowerCase();
      return hay.includes(q);
    });
    if (hits.length === 0) {
      const li = document.createElement("li");
      li.className = "muted";
      li.textContent = "No matching milestones.";
      results.appendChild(li);
      return;
    }
    for (const it of hits) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.className = "finder-item";
      a.href = "/v2/ui/w/" + encodeURIComponent(wsSlug) + "/milestones/" + encodeURIComponent(it.slug);
      const strong = document.createElement("strong");
      strong.textContent = "M" + it.number + " " + it.title;
      const sum = document.createElement("div");
      sum.className = "muted";
      sum.textContent = it.summary;
      a.appendChild(strong);
      a.appendChild(sum);
      li.appendChild(a);
      results.appendChild(li);
    }
  });
})();
</script>`;
}

function wrapPage(title: string, topbar: string, content: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>${DASHBOARD_CSS}</style>
</head>
<body>
${topbar}
<main class="container">
${content}
</main>
</body>
</html>`;
}

/** Render the fleet-wide Automation Dashboard (Djinns, durables, workers, Candles, jobs, DuckDB memory). */
export function renderFleetDashboardHtml(opts: FleetDashboardRenderOptions): string {
  const { snapshot, workspaces, jobs, workers, approvals } = opts;

  const metricsHtml = `<section class="grid-metrics" aria-label="Fleet summary">
  <div class="card"><div class="metric-label">Djinns</div><div class="metric-val">${String(snapshot.djinns.length)}</div></div>
  <div class="card"><div class="metric-label">Online Workers</div><div class="metric-val">${String(snapshot.onlineWorkers)}</div></div>
  <div class="card"><div class="metric-label">Lit Candles</div><div class="metric-val">${String(snapshot.litCandles.length)}</div></div>
  <div class="card"><div class="metric-label">Pending Approvals</div><div class="metric-val">${String(snapshot.pendingApprovals)}</div></div>
  <div class="card"><div class="metric-label">Due Jobs</div><div class="metric-val">${String(snapshot.dueJobs)}</div></div>
  <div class="card"><div class="metric-label">Failing Vigils</div><div class="metric-val">${String(snapshot.failingVigils)}</div></div>
</section>`;

  const candlesRows = snapshot.litCandles
    .map(
      (c) => `<tr>
        <td><span class="badge badge-warn">${escapeHtml(c.severity)}</span></td>
        <td><strong>${escapeHtml(c.title)}</strong><div class="muted">${escapeHtml(c.workspaceId)} / ${escapeHtml(c.key)}</div></td>
        <td>${escapeHtml(c.owningDjinnId ?? "unassigned")}</td>
        <td><span class="badge">${escapeHtml(c.state)}</span></td>
      </tr>`,
    )
    .join("");

  const candlesSection = `<section class="card" aria-label="Lit Candles">
  <h2 class="section-title">Lit Candles (${String(snapshot.litCandles.length)})</h2>
  ${
    snapshot.litCandles.length === 0
      ? `<p class="muted">No lit Candles. All workspaces are quiet.</p>`
      : `<table class="table"><thead><tr><th>Severity</th><th>Candle</th><th>Owning Djinn</th><th>State</th></tr></thead><tbody>${candlesRows}</tbody></table>`
  }
</section>`;

  const djinnsRows = snapshot.djinns
    .map(
      (d) => `<tr>
        <td><strong>${escapeHtml(d.title)}</strong><div class="muted">${escapeHtml(d.id)}</div></td>
        <td>${escapeHtml(d.workspaceId)}</td>
        <td><span class="badge">${escapeHtml(d.role)}</span></td>
        <td><span class="badge">${escapeHtml(d.status)}</span></td>
        <td>${escapeHtml(d.harness)}${d.model !== null ? ` / ${escapeHtml(d.model)}` : ""}</td>
        <td>${String(d.pendingMessages)}</td>
        <td>$${d.spendTodayUsd.toFixed(4)}</td>
      </tr>`,
    )
    .join("");

  const djinnsSection = `<section class="card" aria-label="Djinns and durables">
  <h2 class="section-title">Djinns and Durables (${String(snapshot.djinns.length)})</h2>
  ${
    snapshot.djinns.length === 0
      ? `<p class="muted">No Djinns registered yet.</p>`
      : `<table class="table"><thead><tr><th>Djinn</th><th>Workspace</th><th>Role</th><th>Status</th><th>Runtime</th><th>Mailbox</th><th>Spend</th></tr></thead><tbody>${djinnsRows}</tbody></table>`
  }
</section>`;

  const workersRows = workers
    .map(
      (w) => `<tr>
        <td><strong>${escapeHtml(w.name)}</strong><div class="muted">${escapeHtml(w.id)}</div></td>
        <td><span class="badge ${w.status === "online" ? "badge-ok" : "badge-warn"}">${escapeHtml(w.status)}</span></td>
        <td>${escapeHtml(w.drivers.join(", "))}</td>
        <td>v${String(w.protocolVersion)}</td>
        <td>${escapeHtml(w.lastHeartbeatAt)}</td>
      </tr>`,
    )
    .join("");

  const workersSection = `<section class="card" aria-label="Workers">
  <h2 class="section-title">Workers (${String(workers.length)})</h2>
  ${
    workers.length === 0
      ? `<p class="muted">No workers connected.</p>`
      : `<table class="table"><thead><tr><th>Worker</th><th>Status</th><th>Drivers</th><th>Protocol</th><th>Last Heartbeat</th></tr></thead><tbody>${workersRows}</tbody></table>`
  }
</section>`;

  const jobsRows = jobs
    .map(
      (j) => `<tr>
        <td><strong>${escapeHtml(j.title)}</strong><div class="muted">${escapeHtml(j.slug)}</div></td>
        <td>${escapeHtml(j.workspaceId)}</td>
        <td><span class="badge">${escapeHtml(j.triggerKind)}</span></td>
        <td>${escapeHtml(j.scheduleCron ?? "manual")}</td>
        <td>${j.paused ? '<span class="badge badge-warn">paused</span>' : j.blockedReason !== null ? `<span class="badge badge-danger">${escapeHtml(j.blockedReason)}</span>` : '<span class="badge badge-ok">active</span>'}</td>
      </tr>`,
    )
    .join("");

  const jobsSection = `<section class="card" aria-label="Schedules and vigils">
  <h2 class="section-title">Schedules and Vigils (${String(jobs.length)})</h2>
  ${
    jobs.length === 0
      ? `<p class="muted">No scheduled jobs configured.</p>`
      : `<table class="table"><thead><tr><th>Job</th><th>Workspace</th><th>Trigger</th><th>Cron</th><th>State</th></tr></thead><tbody>${jobsRows}</tbody></table>`
  }
</section>`;

  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const approvalsSection = `<section class="card" aria-label="Approvals">
  <h2 class="section-title">Pending Approvals (${String(pendingApprovals.length)})</h2>
  ${
    pendingApprovals.length === 0
      ? `<p class="muted">No pending capability approvals.</p>`
      : `<table class="table"><thead><tr><th>Workspace</th><th>Capability</th><th>Summary</th><th>Djinn</th></tr></thead><tbody>${pendingApprovals
          .map(
            (a) => `<tr><td>${escapeHtml(a.workspaceId)}</td><td><span class="badge">${escapeHtml(a.capability)}</span></td><td>${escapeHtml(a.summary)}</td><td>${escapeHtml(a.djinnId)}</td></tr>`,
          )
          .join("")}</tbody></table>`
  }
</section>`;

  const wsOptions = workspaces
    .map((ws) => `<option value="${escapeHtml(ws.id)}">${escapeHtml(ws.displayName)} (${escapeHtml(ws.slug)})</option>`)
    .join("");

  const memorySection = `<section class="card" aria-label="DuckDB Memory Explorer">
  <h2 class="section-title">DuckDB Memory Explorer (Read-Only SQL)</h2>
  <form id="memory-explorer-form">
    <div style="margin-bottom:8px;">
      <label for="memory-ws">Workspace: </label>
      <select id="memory-ws">${wsOptions}</select>
    </div>
    <textarea id="memory-sql" class="sql-box">SELECT event_id, kind, zone, created_at FROM events ORDER BY created_at DESC LIMIT 20</textarea>
    <div style="margin-top:8px;">
      <button type="submit" class="btn">Run Read-Only Query</button>
    </div>
  </form>
  <pre id="memory-output" class="output">Ready.</pre>
</section>
<script>
(() => {
  const form = document.getElementById("memory-explorer-form");
  const wsEl = document.getElementById("memory-ws");
  const sqlEl = document.getElementById("memory-sql");
  const outEl = document.getElementById("memory-output");
  if (!form || !wsEl || !sqlEl || !outEl) return;
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    outEl.textContent = "Querying...";
    const res = await fetch("/v2/memory/query", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: wsEl.value, sql: sqlEl.value }),
    });
    const data = await res.json();
    outEl.textContent = JSON.stringify(data, null, 2);
  });
})();
</script>`;

  const content = `${metricsHtml}${candlesSection}${approvalsSection}${djinnsSection}${jobsSection}${workersSection}${memorySection}`;
  return wrapPage("darius v2 Automation Dashboard", renderTopbar(workspaces, null), content);
}

/** Render a workspace view with icon badge, instant Milestone Finder menu, Djinns, and milestones. */
export function renderWorkspaceHtml(opts: WorkspacePageRenderOptions): string {
  const { workspace, workspaces, snapshot, finder } = opts;
  const wsDjinns = snapshot.djinns.filter((d) => d.workspaceId === workspace.id);
  const wsCandles = snapshot.litCandles.filter((c) => c.workspaceId === workspace.id);

  const headerCard = `<section class="card">
  <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">
    <div style="display:flex;align-items:center;gap:10px;">
      ${renderWorkspaceBadge(workspace)}
      <div>
        <h1 style="margin:0;font-size:20px;">${escapeHtml(workspace.displayName)}</h1>
        <div class="muted">slug: ${escapeHtml(workspace.slug)} | isolation: ${escapeHtml(workspace.defaultIsolation)}${workspace.dailySpendCap !== null ? ` | daily cap: $${workspace.dailySpendCap.toFixed(2)}` : ""}</div>
      </div>
    </div>
    <button type="button" id="milestone-finder-open" class="finder-trigger">
      <span>Find milestone...</span>
      <span><kbd>/</kbd> <kbd>Cmd+K</kbd></span>
    </button>
  </div>
</section>`;

  const quickLists = `<section class="card" aria-label="Recent milestones">
  <h2 class="section-title">Last worked on</h2>
  <ul class="finder-list">${renderFinderListItems(workspace.slug, finder.lastWorkedOn)}</ul>
  <h2 class="section-title">Newest</h2>
  <ul class="finder-list">${renderFinderListItems(workspace.slug, finder.newest)}</ul>
</section>`;

  const djinnsHtml = `<section class="card" aria-label="Workspace Djinns">
  <h2 class="section-title">Workspace Djinns (${String(wsDjinns.length)})</h2>
  ${
    wsDjinns.length === 0
      ? `<p class="muted">No Djinns in this workspace yet.</p>`
      : `<table class="table"><thead><tr><th>Title</th><th>Role</th><th>Status</th><th>Mailbox</th></tr></thead><tbody>${wsDjinns
          .map(
            (d) => `<tr><td>${escapeHtml(d.title)}</td><td><span class="badge">${escapeHtml(d.role)}</span></td><td><span class="badge">${escapeHtml(d.status)}</span></td><td>${String(d.pendingMessages)}</td></tr>`,
          )
          .join("")}</tbody></table>`
  }
</section>`;

  const candlesHtml = `<section class="card" aria-label="Workspace Candles">
  <h2 class="section-title">Lit Candles (${String(wsCandles.length)})</h2>
  ${
    wsCandles.length === 0
      ? `<p class="muted">No lit Candles in this workspace.</p>`
      : `<table class="table"><thead><tr><th>Severity</th><th>Title</th><th>Key</th></tr></thead><tbody>${wsCandles
          .map(
            (c) => `<tr><td><span class="badge badge-warn">${escapeHtml(c.severity)}</span></td><td>${escapeHtml(c.title)}</td><td>${escapeHtml(c.key)}</td></tr>`,
          )
          .join("")}</tbody></table>`
  }
</section>`;

  const content = `${headerCard}${quickLists}${candlesHtml}${djinnsHtml}${renderMilestoneFinderModal(workspace.slug, finder)}`;
  return wrapPage(`${workspace.displayName} - darius v2`, renderTopbar(workspaces, workspace.slug), content);
}

/** Render a Milestone detail page with a prominent simple summary card at the very top. */
export function renderMilestoneDetailHtml(opts: MilestoneDetailRenderOptions): string {
  const { workspace, workspaces, milestone, finder, specs, worklogs } = opts;

  let verifiedChecks = 0;
  let totalChecks = 0;
  for (const entry of specs) {
    totalChecks += entry.checks.length;
    verifiedChecks += entry.checks.filter((c) => c.status === "verified").length;
  }

  const breadcrumb = `<div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px;">
  <div class="muted">
    <a href="/v2/ui">Fleet</a> /
    <a href="/v2/ui/w/${encodeURIComponent(workspace.slug)}">${escapeHtml(workspace.displayName)}</a> /
    <span>${escapeHtml(milestone.slug)}</span>
  </div>
  <button type="button" id="milestone-finder-open" class="finder-trigger">
    <span>Switch milestone...</span>
    <span><kbd>/</kbd> <kbd>Cmd+K</kbd></span>
  </button>
</div>`;

  const topSummaryCard = `<section class="summary-card" data-testid="milestone-summary" aria-label="Milestone summary">
  <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
    <span class="badge">M${String(milestone.number)}</span>
    <span class="badge ${milestone.status === "complete" || milestone.status === "archived" ? "badge-ok" : "badge-warn"}">${escapeHtml(milestone.status)}</span>
    <span class="muted">${String(verifiedChecks)}/${String(totalChecks)} checks verified</span>
    ${milestone.owner !== null ? `<span class="muted">Owner: ${escapeHtml(milestone.owner)}</span>` : ""}
    ${milestone.targetDate !== null ? `<span class="muted">Target: ${escapeHtml(milestone.targetDate)}</span>` : ""}
  </div>
  <h1 style="margin:10px 0 6px;font-size:22px;">${escapeHtml(milestone.title)}</h1>
  <p class="summary-lead">${escapeHtml(milestone.summary)}</p>
</section>`;

  const specsHtml = `<section class="card" aria-label="Milestone specs">
  <h2 class="section-title">Specs (${String(specs.length)})</h2>
  ${
    specs.length === 0
      ? `<p class="muted">No specs in this milestone.</p>`
      : `<table class="table"><thead><tr><th>Spec</th><th>Status</th><th>Checks</th><th>Dependencies</th></tr></thead><tbody>${specs
          .map((item) => {
            const done = item.checks.filter((c) => c.status === "verified").length;
            return `<tr>
              <td><strong>${escapeHtml(item.spec.title)}</strong><div class="muted">${escapeHtml(item.spec.slug)}</div></td>
              <td><span class="badge">${escapeHtml(item.spec.status)}</span></td>
              <td>${String(done)}/${String(item.checks.length)}</td>
              <td class="muted">${item.spec.dependsOn.length === 0 ? "none" : escapeHtml(item.spec.dependsOn.join(", "))}</td>
            </tr>`;
          })
          .join("")}</tbody></table>`
  }
</section>`;

  const worklogsHtml = `<section class="card" aria-label="Worklog threads">
  <h2 class="section-title">Worklogs (${String(worklogs.length)})</h2>
  ${
    worklogs.length === 0
      ? `<p class="muted">No worklog threads attached.</p>`
      : worklogs
          .map(
            (w) => `<div style="margin-bottom:12px;">
              <strong>${escapeHtml(w.thread.title)}</strong> <span class="badge">${escapeHtml(w.thread.stage)}</span>
              ${w.entries.map((e) => `<pre class="output">${escapeHtml(e.body)}</pre>`).join("")}
            </div>`,
          )
          .join("")
  }
</section>`;

  const content = `${breadcrumb}${topSummaryCard}${specsHtml}${worklogsHtml}${renderMilestoneFinderModal(workspace.slug, finder)}`;
  return wrapPage(`M${String(milestone.number)} ${milestone.title} - darius v2`, renderTopbar(workspaces, workspace.slug), content);
}
