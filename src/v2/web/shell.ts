/**
 * Responsive Lut Gholein shell for the darius v2 Control Plane web UI.
 *
 * Chrome:
 * - Desktop (`>= 1024px`): one 252px fixed left sidebar with 5 flat fleet links + flat 1-level workspaces list.
 * - Mobile (`< 1024px`): one 56px sticky top bar + slide-out Places drawer + fixed 5-tab bottom footer menu
 *   (scope-aware: Fleet tabs at fleet level, Workspace tabs inside a workspace).
 * - Global `/` and `Cmd+K`/`Ctrl+K` Milestone Finder `<dialog>`.
 * - Server-rendered theme (`dark` | `light` | `system`) and density (`normal` | `compact`) attributes
 *   with zero inline `<script>` or `<style>` tags so strict CSP (`script-src 'self'; style-src 'self'`) holds.
 */

import { VERSION } from "../../version.ts";
import type { DashboardSnapshot, MilestoneFinderItem } from "../contracts/api.ts";
import type { WorkspaceRecord } from "../control-plane/store.ts";
import { escapeHtml, renderStateBadge, renderWorkspaceBadge, safeJsonScript } from "./atoms.ts";
import { renderGem, renderIcon, type GlyphName } from "./glyphs.ts";

export type UiTheme = "dark" | "light" | "system";
export type UiDensity = "normal" | "compact";

export type ActiveNavSection = "overview" | "approve" | "djinns" | "workers" | "models" | "memory" | "workspace";
export type ActiveWorkspaceTab = "overview" | "milestones" | "djinns" | "candles" | "memory";

export interface FinderPayloadEntry {
  readonly wsSlug: string;
  readonly wsName: string;
  readonly number: number;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly status: string;
  readonly lastWorkAt: string | null;
  readonly createdAt: string;
}

export interface ShellFinderPayload {
  readonly scopeLabel: string;
  readonly lastWorkedOn: readonly FinderPayloadEntry[];
  readonly newest: readonly FinderPayloadEntry[];
  readonly all: readonly FinderPayloadEntry[];
}

export interface ShellPasskeyConfig {
  readonly requirePasskeyForApprove: boolean;
  readonly rpId: string;
  readonly bootstrapConfigured: boolean;
  readonly canStepUp: boolean;
  readonly credentialIds: readonly string[];
}

export interface ShellRenderOptions {
  readonly title: string;
  readonly activeSection: ActiveNavSection;
  readonly activeWorkspaceSlug?: string | null;
  readonly activeWorkspaceTab?: ActiveWorkspaceTab;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly snapshot: DashboardSnapshot;
  readonly finder: ShellFinderPayload;
  readonly passkeyConfig?: ShellPasskeyConfig;
  readonly theme?: UiTheme;
  readonly density?: UiDensity;
  readonly mainHtml: string;
}

export interface ParsedUiPrefs {
  readonly theme: UiTheme;
  readonly density: UiDensity;
}

/** Parse `darius_theme` and `darius_density` preferences safely from an HTTP Cookie header. */
export function parseUiPrefsFromCookie(cookieHeader: string | null): ParsedUiPrefs {
  let theme: UiTheme = "dark";
  let density: UiDensity = "normal";
  if (cookieHeader === null || cookieHeader.length === 0) return { theme, density };
  for (const part of cookieHeader.split(";")) {
    const [rawKey, rawVal] = part.split("=");
    const key = rawKey?.trim() ?? "";
    const val = rawVal?.trim() ?? "";
    if (key === "darius_theme" && (val === "dark" || val === "light" || val === "system")) {
      theme = val;
    }
    if (key === "darius_density" && (val === "normal" || val === "compact")) {
      density = val;
    }
  }
  return { theme, density };
}

/** Map `MilestoneFinderItem` records of one workspace into `FinderPayloadEntry` rows. */
export function toFinderEntries(
  ws: WorkspaceRecord,
  items: readonly MilestoneFinderItem[],
): readonly FinderPayloadEntry[] {
  return items.map((item) => ({
    wsSlug: ws.slug,
    wsName: ws.displayName,
    number: item.number,
    slug: item.slug,
    title: item.title,
    summary: item.summary,
    status: item.status,
    lastWorkAt: item.lastWorkAt,
    createdAt: item.createdAt,
  }));
}

/** Browser chrome color per theme. Matches `--color-deep` at the top of the page. */
const THEME_COLORS = { dark: "#0f0b07", light: "#e3d4ae" } as const;

function renderTabLink(href: string, active: boolean, icon: GlyphName, label: string, badgeHtml = ""): string {
  const on = active ? " on" : "";
  const cur = active ? ` aria-current="page"` : "";
  const mark = active ? `<i class="tab-mark" aria-hidden="true"></i>` : "";
  return `<a class="tab${on}" href="${href}"${cur}>${mark}<span class="tab-ico-wrap">${renderIcon(icon, 24, "tab-ico")}${badgeHtml}</span><span class="tab-label">${escapeHtml(label)}</span></a>`;
}

const RAIL_MARK = `<i class="rail-mark" aria-hidden="true"></i>`;

export function renderShell(opts: ShellRenderOptions): string {
  const theme = opts.theme ?? "dark";
  const density = opts.density ?? "normal";
  const waitingDjinns = opts.snapshot.djinns.filter((d) => d.status === "waiting_human" || d.status === "blocked").length;
  const approvalsPendingCount = opts.snapshot.pendingApprovals + opts.snapshot.litCandles.length;
  const urgentCount = approvalsPendingCount + waitingDjinns;
  const activeDjinns = opts.snapshot.djinns.filter((d) => d.status === "running" || d.status === "waiting_human").length;

  // Count urgent attention items per workspace for flat sidebar badges.
  const wsUrgent = new Map<string, number>();
  for (const candle of opts.snapshot.litCandles) {
    wsUrgent.set(candle.workspaceId, (wsUrgent.get(candle.workspaceId) ?? 0) + 1);
  }
  for (const djinn of opts.snapshot.djinns) {
    if (djinn.status === "waiting_human" || djinn.status === "blocked") {
      wsUrgent.set(djinn.workspaceId, (wsUrgent.get(djinn.workspaceId) ?? 0) + 1);
    }
  }

  const navLink = (
    href: string,
    section: ActiveNavSection,
    icon: "overview" | "approval" | "djinn" | "machine" | "model" | "memory",
    label: string,
    badgeHtml = "",
    extraClass = "",
  ): string => {
    const on = opts.activeSection === section ? " on" : "";
    const extra = extraClass.length > 0 ? ` ${extraClass}` : "";
    const cur = opts.activeSection === section ? ` aria-current="page"` : "";
    return `<a class="rail-item${on}${extra}" href="${href}"${cur}>${on.length > 0 ? RAIL_MARK : ""}<span class="rail-item-l">${renderIcon(icon, 20, "rail-ico")}<span class="rail-label">${escapeHtml(label)}</span></span>${badgeHtml}</a>`;
  };

  const activeWorkspace =
    opts.activeSection === "workspace" && opts.activeWorkspaceSlug !== undefined && opts.activeWorkspaceSlug !== null
      ? opts.workspaces.find((w) => w.slug === opts.activeWorkspaceSlug)
      : undefined;

  const otherNeeds =
    activeWorkspace !== undefined
      ? opts.workspaces.some(
          (w) => w.slug !== activeWorkspace.slug && ((wsUrgent.get(w.id) ?? wsUrgent.get(w.slug) ?? 0) > 0),
        )
      : false;

  const mbarLeftHtml =
    activeWorkspace !== undefined
      ? `<div class="mbar-left"><a class="mbar-gem" href="/v2/ui" aria-label="Fleet Overview">${renderGem(26)}</a><button type="button" class="mbar-scope" data-toggle-rail aria-label="Switch workspace or section"><span class="mbar-cap">Workspace</span><span class="mbar-now">${renderWorkspaceBadge(activeWorkspace)}<span class="mbar-now-name">${escapeHtml(activeWorkspace.displayName)}</span></span></button></div>`
      : `<a class="mbar-brand" href="/v2/ui">${renderGem(26)}<span>darius</span></a>`;

  let tabbarItemsHtml = "";
  if (activeWorkspace !== undefined) {
    const wsSlug = encodeURIComponent(activeWorkspace.slug);
    const wsTab = opts.activeWorkspaceTab ?? "overview";
    const wsLitCandles = opts.snapshot.litCandles.filter(
      (c) => c.workspaceId === activeWorkspace.id || c.workspaceId === activeWorkspace.slug,
    ).length;
    const wsActiveDjinns = opts.snapshot.djinns.filter(
      (d) =>
        (d.workspaceId === activeWorkspace.id || d.workspaceId === activeWorkspace.slug) &&
        (d.status === "running" || d.status === "waiting_human"),
    ).length;
    tabbarItemsHtml = [
      renderTabLink(`/v2/ui/w/${wsSlug}`, wsTab === "overview", "overview", "Overview"),
      renderTabLink(`/v2/ui/w/${wsSlug}?tab=milestones`, wsTab === "milestones", "milestone", "Milestones"),
      renderTabLink(`/v2/ui/w/${wsSlug}?tab=djinns`, wsTab === "djinns", "djinn", "Djinns", renderStateBadge("running", wsActiveDjinns)),
      renderTabLink(`/v2/ui/w/${wsSlug}?tab=candles`, wsTab === "candles", "candle", "Candles", renderStateBadge("lit", wsLitCandles)),
      renderTabLink(`/v2/ui/w/${wsSlug}?tab=memory`, wsTab === "memory", "memory", "Memory"),
    ].join("");
  } else {
    tabbarItemsHtml = [
      renderTabLink("/v2/ui", opts.activeSection === "overview", "overview", "Overview", renderStateBadge("lit", urgentCount)),
      renderTabLink("/v2/ui/djinns", opts.activeSection === "djinns", "djinn", "Djinns", renderStateBadge("running", activeDjinns)),
      renderTabLink(
        "/v2/ui/workers",
        opts.activeSection === "workers",
        "machine",
        "Workers",
        opts.snapshot.onlineWorkers > 0 ? renderStateBadge("online", opts.snapshot.onlineWorkers) : "",
      ),
      renderTabLink("/v2/ui/settings/models", opts.activeSection === "models", "model", "Models"),
      renderTabLink("/v2/ui/memory", opts.activeSection === "memory", "memory", "Memory"),
    ].join("");
  }

  const wsRows = opts.workspaces
    .toSorted((a, b) => a.slug.localeCompare(b.slug))
    .map((ws) => {
      const isCurrent = opts.activeSection === "workspace" && opts.activeWorkspaceSlug === ws.slug;
      const on = isCurrent ? " on" : "";
      const cur = isCurrent ? ` aria-current="page"` : "";
      const needs = wsUrgent.get(ws.id) ?? wsUrgent.get(ws.slug) ?? 0;
      const badge = renderStateBadge("lit", needs);
      return `<a class="rail-item${on}" href="/v2/ui/w/${encodeURIComponent(ws.slug)}"${cur}>${isCurrent ? RAIL_MARK : ""}<span class="rail-item-l">${renderWorkspaceBadge(ws)}<span class="rail-label">${escapeHtml(ws.displayName)}</span></span>${badge}</a>`;
    })
    .join("");

  const finderJson = safeJsonScript(JSON.stringify(opts.finder));
  const passkeyConfigJson =
    opts.passkeyConfig === undefined
      ? ""
      : `\n<script type="application/json" id="passkey-config">${safeJsonScript(JSON.stringify(opts.passkeyConfig))}</script>`;

  const needsYouText = `${String(approvalsPendingCount)} ${approvalsPendingCount === 1 ? "item needs" : "items need"} you`;
  const mbarApproveCls = [
    "mbar-approve",
    approvalsPendingCount > 0 ? "has-pending" : "",
    opts.activeSection === "approve" ? "on" : "",
  ]
    .filter((c) => c.length > 0)
    .join(" ");
  const mbarApproveHtml = `<a class="${mbarApproveCls}" href="/v2/ui/approve" aria-label="Approvals${approvalsPendingCount > 0 ? ` (${needsYouText})` : ""}">${renderIcon("approval", 20, "ico")}<span class="mbar-approve-label">Approvals</span>${approvalsPendingCount > 0 ? `<span class="mbar-approve-count">${String(approvalsPendingCount)}</span>` : ""}</a>`;

  const approveBarParts: string[] = [];
  if (opts.snapshot.pendingApprovals > 0) {
    approveBarParts.push(
      `${String(opts.snapshot.pendingApprovals)} ${opts.snapshot.pendingApprovals === 1 ? "request" : "requests"}`,
    );
  }
  if (opts.snapshot.litCandles.length > 0) {
    approveBarParts.push(
      `${String(opts.snapshot.litCandles.length)} ${opts.snapshot.litCandles.length === 1 ? "lit candle" : "lit candles"}`,
    );
  }
  const approveBarHtml =
    approvalsPendingCount > 0 && opts.activeSection !== "approve"
      ? `<div class="approve-bar" role="status"><span class="approve-bar-text">${renderIcon("approval", 20, "ico")}<strong>${needsYouText}</strong><span class="muted small">(${escapeHtml(approveBarParts.join(", "))})</span></span><a class="act-btn" href="/v2/ui/approve">Review</a></div>`
      : "";

  return `<!doctype html>
<html lang="en" data-theme="${theme}" data-density="${density}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" id="theme-color" content="${theme === "light" ? THEME_COLORS.light : THEME_COLORS.dark}">
  <title>${escapeHtml(opts.title)} · darius</title>
  <link rel="preload" href="/v2/ui/assets/cinzel-500.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/v2/ui/assets/cinzel-600.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/v2/ui/assets/app.css">
  <script src="/v2/ui/assets/app.js" defer></script>
</head>
<body>
<div class="app">
  <header class="mbar">
    ${mbarLeftHtml}
    <div class="mbar-actions">
      ${mbarApproveHtml}
      <button type="button" class="icon-btn" data-open-finder aria-label="Find milestone">${renderIcon("search", 20, "ico")}</button>
      <button type="button" class="icon-btn mbar-menu-btn" data-toggle-rail aria-controls="nav-rail" aria-expanded="false" aria-label="Open menu">${renderIcon("menu", 20, "ico")}${otherNeeds ? `<i class="mbar-dot" aria-hidden="true"></i>` : ""}</button>
    </div>
  </header>

  <button type="button" class="rail-scrim" data-close-rail aria-label="Close menu"></button>

  <aside class="rail" id="nav-rail" aria-label="Primary navigation">
    <div class="rail-head">
      <a class="brand-link" href="/v2/ui">${renderGem(26)}<span class="brand-name">darius</span></a>
      <div class="rail-tools">
        <button type="button" class="tool-btn" data-cycle-theme title="Switch theme (Dark / Papyrus / Auto)" aria-label="Switch theme">${renderIcon("moon", 19, "ico theme-ico theme-dark")}${renderIcon("sun", 19, "ico theme-ico theme-light")}${renderIcon("auto", 19, "ico theme-ico theme-system")}</button>
        <button type="button" class="tool-btn" data-toggle-density title="Toggle compact density" aria-label="Toggle density">${renderIcon("density", 19, "ico")}</button>
        <button type="button" class="tool-btn rail-close-btn" data-close-rail title="Close menu" aria-label="Close menu">${renderIcon("close", 19, "ico")}</button>
      </div>
    </div>

    <button type="button" class="finder-trigger" data-open-finder>
      <span class="finder-trigger-l">${renderIcon("search", 17, "ico")}<span>Find milestone</span></span>
      <kbd class="kbd">/</kbd>
    </button>

    <div class="rail-sect">Control Plane</div>
    <nav class="rail-nav">
      ${navLink("/v2/ui", "overview", "overview", "Overview", renderStateBadge("lit", urgentCount))}
      ${navLink(
        "/v2/ui/approve",
        "approve",
        "approval",
        "Approvals",
        renderStateBadge("pending", approvalsPendingCount),
        approvalsPendingCount > 0 ? "has-pending" : "",
      )}
      ${navLink("/v2/ui/djinns", "djinns", "djinn", "Djinns", renderStateBadge("running", activeDjinns))}
      ${navLink("/v2/ui/workers", "workers", "machine", "Workers & Jobs", opts.snapshot.onlineWorkers > 0 ? renderStateBadge("online", opts.snapshot.onlineWorkers) : "")}
      ${navLink("/v2/ui/settings/models", "models", "model", "Models & Keys")}
      ${navLink("/v2/ui/memory", "memory", "memory", "Memory")}
    </nav>

    <div class="rail-sect">Workspaces (${String(opts.workspaces.length)})</div>
    <nav class="rail-nav">
      ${wsRows.length > 0 ? wsRows : `<div class="muted small rail-empty">No workspaces synced yet.</div>`}
    </nav>

    <div class="rail-foot">
      <span class="sse-line"><i class="sse-dot" id="sse-dot" aria-hidden="true"></i><span id="sse-label">Live stream</span></span>
      <div class="rail-ver"><span>${String(opts.snapshot.onlineWorkers)} ${opts.snapshot.onlineWorkers === 1 ? "worker" : "workers"} online</span><span>v${escapeHtml(VERSION)}</span></div>
    </div>
  </aside>

  <main class="wa">
    <div class="live-bar" id="live-bar" role="status" aria-live="polite">
      <span id="live-bar-text">New Control Plane activity arrived.</span>
      <button type="button" class="act-btn" data-reload-page>Refresh</button>
    </div>
    ${approveBarHtml}
    ${opts.mainHtml}
  </main>

  <nav class="tabbar" aria-label="Footer navigation">
    ${tabbarItemsHtml}
  </nav>
</div>

<dialog class="finder-dlg" id="milestone-finder" aria-label="Milestone Finder">
  <div class="finder-top">
    ${renderIcon("search", 20, "ico")}
    <input class="finder-input" id="finder-input" type="search" placeholder="Search milestones..." autocomplete="off">
    <button type="button" class="icon-btn" data-close-finder aria-label="Close">${renderIcon("close", 18, "ico")}</button>
  </div>
  <div class="finder-results" id="finder-results"></div>
  <div class="finder-foot">
    <span class="finder-keys">↑/↓ move · Enter open · Esc close</span>
    <span>${escapeHtml(opts.finder.scopeLabel)}</span>
  </div>
</dialog>
<script type="application/json" id="finder-data">${finderJson}</script>${passkeyConfigJson}
</body>
</html>`;
}
