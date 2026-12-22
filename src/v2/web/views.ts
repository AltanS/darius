/**
 * Lut Gholein v2 Control Plane views:
 * - Fleet Overview (`/v2/ui`)
 * - Workspace Desk (`/v2/ui/w/:ws` with horizontal Overview/Milestones/Djinns/Candles/Memory tabs)
 * - Milestone Detail (`/v2/ui/w/:ws/milestones/:slug`)
 * - Djinns Desk (`/v2/ui/djinns`)
 * - Workers & Jobs (`/v2/ui/workers`)
 * - Models & Keys (`/v2/ui/settings/models`)
 * - DuckDB Memory Explorer (`/v2/ui/memory`)
 */

import {
  workspaceSlugProblem,
  type DashboardCandleSummary,
  type DashboardDjinnSummary,
  type DashboardSnapshot,
  type MilestoneFinderItem,
} from "../contracts/api.ts";
import { isFiniteNumber, isString } from "../contracts/json.ts";
import type {
  ApiTokenRecord,
  ApprovalHandoffRecord,
  ApprovalRecord,
  CandleRecord,
  EncryptedWorkspaceKeyRecord,
  JobRecord,
  MilestoneRecord,
  ModelOverrideRecord,
  SpecCheckRecord,
  SpecRecord,
  WorkerRecord,
  WorklogEntryRecord,
  WorklogThreadRecord,
  WorkspaceRecord,
} from "../control-plane/store.ts";
import type { PasskeyCredentialRecord } from "../control-plane/webauthn.ts";
import type { MilestoneFinderResult } from "../tracker/finder.ts";
import {
  escapeHtml,
  renderAttentionCard,
  renderEmptyState,
  renderFactsTable,
  renderMarkdown,
  renderPageHead,
  renderProgressBar,
  renderRelTime,
  renderSectHead,
  renderStateBadge,
  renderStateMark,
  renderWorkspaceBadge,
} from "./atoms.ts";
import { renderIcon } from "./glyphs.ts";
import {
  renderShell,
  toFinderEntries,
  type FinderPayloadEntry,
  type ShellFinderPayload,
  type ShellPasskeyConfig,
  type UiDensity,
  type UiTheme,
} from "./shell.ts";

export interface PasskeyUiState {
  readonly requirePasskeyForApprove: boolean;
  readonly rpId: string;
  readonly bootstrapConfigured: boolean;
  readonly canStepUp: boolean;
  readonly credentials: readonly PasskeyCredentialRecord[];
}

function toShellPasskeyConfig(state?: PasskeyUiState): ShellPasskeyConfig | undefined {
  if (state === undefined) return undefined;
  return {
    requirePasskeyForApprove: state.requirePasskeyForApprove,
    rpId: state.rpId,
    bootstrapConfigured: state.bootstrapConfigured,
    canStepUp: state.canStepUp,
    credentialIds: state.credentials.map((c) => c.id),
  };
}

export interface UiPrefs {
  readonly theme?: UiTheme;
  readonly density?: UiDensity;
}

export interface WorkspaceStatsRow {
  readonly workspace: WorkspaceRecord;
  readonly totalMilestones: number;
  readonly openMilestones: number;
  readonly litCandles: number;
  readonly activeDjinns: number;
}

export interface FleetDashboardRenderOptions extends UiPrefs {
  readonly snapshot: DashboardSnapshot;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly jobs: readonly JobRecord[];
  readonly workers: readonly WorkerRecord[];
  readonly approvals: readonly ApprovalRecord[];
  readonly keys?: readonly EncryptedWorkspaceKeyRecord[];
  readonly overrides?: readonly ModelOverrideRecord[];
  readonly workspaceStats?: readonly WorkspaceStatsRow[];
  readonly finder?: ShellFinderPayload;
  readonly passkeyState?: PasskeyUiState;
  readonly adoptSlug?: string;
}

export type WorkspaceTab = "overview" | "milestones" | "djinns" | "candles" | "memory";

export interface DjinnThreadItem {
  readonly id: string;
  readonly role: "operator" | "djinn" | "system";
  readonly senderId: string;
  readonly zone: "trusted" | "untrusted";
  readonly body: string;
  readonly branchRef: string | null;
  readonly model: string | null;
  readonly costUsd: number | null;
  readonly toolsUsed: readonly string[];
  readonly createdAt: string;
}

export interface WorkspacePageRenderOptions extends UiPrefs {
  readonly workspace: WorkspaceRecord;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly snapshot: DashboardSnapshot;
  readonly finder: MilestoneFinderResult;
  readonly tab?: WorkspaceTab;
  readonly approvals?: readonly ApprovalRecord[];
  readonly milestones?: readonly MilestoneRecord[];
  readonly milestoneProgress?: ReadonlyMap<string, { readonly verified: number; readonly total: number }>;
  readonly masterThread?: readonly DjinnThreadItem[];
  readonly passkeyState?: PasskeyUiState;
}

export interface MilestoneSpecDetail {
  readonly spec: SpecRecord;
  readonly checks: readonly SpecCheckRecord[];
}

export interface MilestoneWorklogDetail {
  readonly thread: WorklogThreadRecord;
  readonly entries: readonly WorklogEntryRecord[];
}

export interface MilestoneDetailRenderOptions extends UiPrefs {
  readonly workspace: WorkspaceRecord;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly snapshot?: DashboardSnapshot;
  readonly milestone: MilestoneRecord;
  readonly finder: MilestoneFinderResult;
  readonly specs: readonly MilestoneSpecDetail[];
  readonly worklogs: readonly MilestoneWorklogDetail[];
}

export interface DjinnsPageRenderOptions extends UiPrefs {
  readonly snapshot: DashboardSnapshot;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly finder: ShellFinderPayload;
  readonly masterThread?: readonly DjinnThreadItem[];
  readonly selectedThreadWorkspace?: string;
}

export interface WorkersPageRenderOptions extends UiPrefs {
  readonly snapshot: DashboardSnapshot;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly workers: readonly WorkerRecord[];
  readonly jobs: readonly JobRecord[];
  readonly finder: ShellFinderPayload;
}

export interface ModelOverridePrefill {
  readonly fromModel?: string;
  readonly toModel?: string;
  readonly scope?: "global" | "workspace";
  readonly workspaceSlug?: string | null;
}

export interface ModelsKeysPageRenderOptions extends UiPrefs {
  readonly snapshot: DashboardSnapshot;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly keys: readonly EncryptedWorkspaceKeyRecord[];
  readonly overrides: readonly ModelOverrideRecord[];
  readonly tokens?: readonly ApiTokenRecord[];
  readonly finder: ShellFinderPayload;
  readonly passkeyState?: PasskeyUiState;
  readonly prefillOverride?: ModelOverridePrefill;
}

export type ApprovePrefillAction =
  | {
      readonly kind: "model-override";
      readonly fromModel: string;
      readonly toModel: string;
      readonly scope: "global" | "workspace";
      readonly workspaceSlug: string | null;
    }
  | {
      readonly kind: "delete-model-override";
      readonly fromModel: string;
      readonly scope: "global" | "workspace";
      readonly workspaceSlug: string | null;
    }
  | {
      readonly kind: "adopt-workspace";
      readonly slug: string;
      readonly displayName: string;
      readonly defaultIsolation: "container" | "microvm";
      readonly dailySpendCap: number;
      readonly iconValue: string | null;
    }
  | {
      readonly kind: "candle";
      readonly workspace: string;
      readonly key: string;
      readonly decision: "answer" | "accept" | "out";
      readonly note: string;
    }
  | {
      readonly kind: "approval";
      readonly approvalId: string;
      readonly note: string;
    }
  | {
      readonly kind: "store-key";
      readonly provider: string;
      readonly label: string;
      readonly scope: "global" | "workspace";
      readonly workspaceSlug: string | null;
      readonly monthlyBudgetUsd: number | null;
    }
  | {
      readonly kind: "handoff";
      readonly handoffId: string;
    }
  | {
      readonly kind: "invalid";
      readonly rawAction: string;
      readonly reason: string;
    };

export interface ApprovePageRenderOptions extends UiPrefs {
  readonly snapshot: DashboardSnapshot;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly workers: readonly WorkerRecord[];
  readonly approvals: readonly ApprovalRecord[];
  readonly handoffs?: readonly ApprovalHandoffRecord[];
  readonly overrides: readonly ModelOverrideRecord[];
  readonly candles: readonly CandleRecord[];
  readonly keys?: readonly EncryptedWorkspaceKeyRecord[];
  readonly finder: ShellFinderPayload;
  readonly passkeyState?: PasskeyUiState;
  readonly prefill?: ApprovePrefillAction;
}

export interface MemoryPageRenderOptions extends UiPrefs {
  readonly snapshot: DashboardSnapshot;
  readonly workspaces: readonly WorkspaceRecord[];
  readonly finder: ShellFinderPayload;
  readonly defaultWorkspaceId?: string | null;
}

const EMPTY_FINDER: ShellFinderPayload = {
  scopeLabel: "All workspaces",
  lastWorkedOn: [],
  newest: [],
  all: [],
};

const EMPTY_SNAPSHOT: DashboardSnapshot = {
  generatedAt: "",
  djinns: [],
  litCandles: [],
  pendingApprovals: 0,
  dueJobs: 0,
  failingVigils: 0,
  onlineWorkers: 0,
};

/** A server setting name that wraps after an underscore, never inside a word. */
function renderSettingName(name: string): string {
  return escapeHtml(name).replaceAll("_", "_<wbr>");
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

const APPROVER_HINT = `<div class="muted small">Approver device required (open /v2/ui on an approver device).</div>`;

interface AttentionViewOptions {
  readonly wsSlugMap: ReadonlyMap<string, string>;
  readonly canApprove: boolean;
  readonly requirePasskey?: boolean;
  /** Show the controls without a fold. The Approvals page uses this so a phone needs fewer taps. */
  readonly open?: boolean;
}

function renderCandleAttention(candle: DashboardCandleSummary, view: AttentionViewOptions, body?: string): string {
  const slug = view.wsSlugMap.get(candle.workspaceId) ?? candle.workspaceId;
  const dis = view.canApprove ? "" : " disabled";
  const controlsHtml = `<div class="decide" data-candle-box data-ws="${escapeHtml(candle.workspaceId)}" data-key="${escapeHtml(candle.key)}">
    <input type="text" name="note" placeholder="Write your ruling..." aria-label="Ruling note"${dis}>
    <div class="decide-row">
      <button type="button" class="act-btn" data-candle-action="answer"${dis}>Answer</button>
      <button type="button" class="act-btn-quiet" data-candle-action="accept"${dis}>Accept</button>
      <button type="button" class="act-btn-quiet" data-candle-action="out"${dis}>Put out</button>
    </div>
    ${view.canApprove ? "" : APPROVER_HINT}
    <div class="status-msg" role="status" data-msg></div>
  </div>`;
  return renderAttentionCard({
    tone: candle.severity === "high" ? "bad" : "wait",
    state: "lit",
    stateLabel: candle.severity === "high" ? "Lit, high severity" : "Lit",
    subLabel: `${slug} · ${candle.key}`,
    title: candle.title,
    body,
    note: candle.severity === "high" ? undefined : `Severity: ${candle.severity}`,
    actionHtml: `<a class="act-btn-quiet" href="/v2/ui/w/${encodeURIComponent(slug)}?tab=candles">Workspace</a>`,
    controlsHtml,
    foldLabel: view.open === true ? undefined : view.canApprove ? "Decide: answer, accept, or put out" : "Approver device required",
  });
}

function renderApprovalAttention(approval: ApprovalRecord, view: AttentionViewOptions): string {
  const slug = view.wsSlugMap.get(approval.workspaceId) ?? approval.workspaceId;
  const requirePasskey = view.requirePasskey === true;
  const payloadSha = approval.payloadSha256 ?? "";
  const dis = view.canApprove ? "" : " disabled";
  const approveLabel = requirePasskey ? "Hold 1s to Approve with Passkey" : "Hold 1s to Approve";
  const denyLabel = requirePasskey && view.canApprove ? "Deny with Passkey" : "Deny";
  const noteParts = [`Run ${approval.runId} · Djinn ${approval.djinnId}`];
  if (payloadSha.length > 0) {
    noteParts.push(`sha256:${payloadSha.slice(0, 12)}`);
  }
  const target =
    approval.method !== undefined && approval.method !== null && approval.targetUrl !== undefined && approval.targetUrl !== null
      ? `${approval.method} ${approval.targetUrl}`
      : undefined;
  const controlsHtml = `<div class="decide" data-approval-box data-id="${escapeHtml(approval.id)}" data-ws="${escapeHtml(approval.workspaceId)}" data-payload-sha="${escapeHtml(payloadSha)}">
    <div class="decide-row">
      <button type="button" class="act-btn-confirm approve-btn-primary" data-approval-decision="approved" data-hold-confirm="1000"${dis}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>${approveLabel}</span></span></button>
      <button type="button" class="act-btn-danger" data-approval-decision="denied">${denyLabel}</button>
      <details class="note-fold"><summary class="act-btn-quiet">Add note</summary><input type="text" name="note" placeholder="Optional note for this decision..." aria-label="Approval note"></details>
    </div>
    ${view.canApprove ? "" : `<div class="muted small">Approve requires an approver device (you can still deny from this device).</div>`}
    <div class="status-msg" role="status" data-msg></div>
  </div>`;
  return renderAttentionCard({
    tone: "wait",
    state: "pending",
    stateLabel: "Approval",
    subLabel: `${slug} · ${approval.capability}`,
    title: approval.summary,
    body: target,
    note: noteParts.join(" · "),
    controlsHtml,
    foldLabel:
      view.open === true
        ? undefined
        : !view.canApprove
          ? "Approve on approver device, or deny here"
          : requirePasskey
            ? "Approve or deny with Passkey"
            : "Approve or deny",
  });
}

function renderDjinnAttention(djinn: DashboardDjinnSummary, wsSlugMap: ReadonlyMap<string, string>): string {
  const slug = wsSlugMap.get(djinn.workspaceId) ?? djinn.workspaceId;
  const controlsHtml = `<form class="decide" data-djinn-steer-form data-target="${escapeHtml(djinn.id)}">
    <input type="text" name="body" placeholder="Tell this Djinn what to do next..." aria-label="Steering message for ${escapeHtml(djinn.title)}">
    <div class="decide-row"><button type="submit" class="act-btn">Steer Djinn</button></div>
    <div class="status-msg" role="status" data-msg></div>
  </form>`;
  return renderAttentionCard({
    tone: djinn.status === "blocked" ? "bad" : "wait",
    state: djinn.status,
    subLabel: `${slug} · ${djinn.role}`,
    title: djinn.title,
    note: `Harness ${djinn.harness}${djinn.model === null ? "" : ` (${djinn.model})`} · ${plural(djinn.pendingMessages, "pending message", "pending messages")}`,
    controlsHtml,
    foldLabel: "Steer this Djinn",
  });
}

function resolveDjinnDisplayTitle(
  d: DashboardDjinnSummary,
  wsNameMap?: ReadonlyMap<string, string>,
): string {
  const wsName = wsNameMap?.get(d.workspaceId);
  if (d.role === "master" && wsName !== undefined && d.title === `Master Djinn (${d.workspaceId})`) {
    return `Master Djinn (${wsName})`;
  }
  return d.title;
}

function renderDjinnRosterCompact(
  djinns: readonly DashboardDjinnSummary[],
  wsSlug: string,
  wsNameMap: ReadonlyMap<string, string>,
): string {
  if (djinns.length === 0) {
    return `<div class="dj-roster-empty muted small">
      <p class="mt-0">No Djinn has woken in this workspace yet. Send a message in the chat to wake its Master Djinn.</p>
      <p class="mono small muted mb-0">Terminal: <code>darius console</code> then <code>/ws ${escapeHtml(wsSlug)}</code></p>
    </div>`;
  }
  const items = djinns
    .map((d) => {
      const title = resolveDjinnDisplayTitle(d, wsNameMap);
      const subParts = [d.role, d.harness];
      if (d.model !== null && d.model.length > 0) subParts.push(d.model);
      const branchHtml =
        d.branchRef !== undefined && d.branchRef !== null && d.branchRef.length > 0
          ? `<div class="dj-roster-meta mono small muted"><span>${renderIcon("branch", 16, "ico")} ${escapeHtml(d.branchRef)}${d.latestCommitSha !== undefined && d.latestCommitSha !== null && d.latestCommitSha.length > 0 ? ` · ${escapeHtml(d.latestCommitSha.slice(0, 8))}` : ""}</span></div>`
          : "";
      const summaryHtml =
        d.role === "task" && d.lastSummary !== undefined && d.lastSummary !== null && d.lastSummary.trim().length > 0
          ? `<p class="small muted mt-6 mb-0">${escapeHtml(d.lastSummary.slice(0, 160))}${d.lastSummary.length > 160 ? "..." : ""}</p>`
          : "";
      return `<div class="dj-roster-item">
        <div class="dj-roster-top">
          <span class="cell-entity">${renderIcon("djinn", 18, "ico")}<span>${escapeHtml(title)}</span></span>
          ${renderStateMark(d.status)}
        </div>
        <div class="dj-roster-meta mono small muted">
          <span>${escapeHtml(subParts.join(" · "))}</span>
          <span>$${d.spendTodayUsd.toFixed(2)} today</span>
        </div>
        ${branchHtml}
        ${summaryHtml}
      </div>`;
    })
    .join("");
  return `<div class="dj-roster">${items}</div>`;
}

function renderDjinnGuideFold(wsSlug: string): string {
  return `<details class="fold mt-10">
    <summary><span>${renderIcon("djinn", 16, "ico")} Learn how Djinns work</span></summary>
    <div class="fold-body small">
      <p class="mt-0"><strong>Master Djinn:</strong> One durable agent per workspace running on the Control Plane. Ask it about milestones, specs, DuckDB memory, Candles, or online workers.</p>
      <p><strong>Task Djinns:</strong> Ephemeral sandboxed agents spawned on a <code>darius/...</code> git branch when code edits or tests are needed. They commit outside the sandbox and never merge <code>main</code>.</p>
      <p class="mb-0"><strong>From terminal:</strong> Run <code>darius console</code>, pick <code>/ws ${escapeHtml(wsSlug)}</code>, and type any message.</p>
    </div>
  </details>`;
}

function renderDjinnComposerHtml(opts: {
  readonly target: string;
  readonly textareaId: string;
  readonly placeholder?: string;
  readonly showWorkspaceSelect?: boolean;
  readonly workspaceOptionsHtml?: string;
}): string {
  const targetAttr = opts.showWorkspaceSelect === true ? "" : ` data-target="${escapeHtml(opts.target)}"`;
  const wsPicker =
    opts.showWorkspaceSelect === true && opts.workspaceOptionsHtml !== undefined
      ? `<div class="dj-composer-ws"><label class="sr-only" for="dj-target">Workspace</label><select id="dj-target" name="target">${opts.workspaceOptionsHtml}</select></div>`
      : "";
  const placeholder = opts.placeholder ?? "Message Master Djinn...";
  return `<form class="dj-composer" data-djinn-steer-form${targetAttr}>
    ${wsPicker}
    <label class="sr-only" for="${escapeHtml(opts.textareaId)}">Message Master Djinn</label>
    <textarea id="${escapeHtml(opts.textareaId)}" class="dj-composer-input" name="body" rows="2" placeholder="${escapeHtml(placeholder)}"></textarea>
    <div class="dj-branch-row" data-branch-row hidden>
      ${renderIcon("branch", 16, "ico")}
      <input type="text" class="dj-branch-input" name="branchRef" placeholder="Optional branch ref (for example darius/fix-auth)" aria-label="Optional git branch">
      <button type="button" class="tool-btn" data-clear-branch title="Remove branch" aria-label="Remove branch">${renderIcon("close", 16, "ico")}</button>
    </div>
    <div class="dj-composer-bar">
      <div class="dj-composer-tools">
        <button type="button" class="dj-pill-btn" data-toggle-branch>${renderIcon("branch", 16, "ico")}<span>Branch</span></button>
        <span class="dj-composer-hint muted small hide-mobile">Enter to send, Shift+Enter for a new line</span>
      </div>
      <div class="dj-composer-submit">
        <span class="status-msg dj-inline-msg" role="status" data-msg></span>
        <button type="submit" class="act-btn">Send</button>
      </div>
    </div>
  </form>`;
}

function renderDjinnTable(
  djinns: readonly DashboardDjinnSummary[],
  wsSlugMap: ReadonlyMap<string, string>,
  wsNameMap?: ReadonlyMap<string, string>,
): string {
  if (djinns.length === 0) {
    return renderEmptyState(
      "djinn",
      "No durable Djinns have woken yet. Open any workspace or send a starter message to wake your first Master Djinn.",
    );
  }
  const rows = djinns
    .map((d) => {
      const slug = wsSlugMap.get(d.workspaceId) ?? d.workspaceId;
      const displayTitle = resolveDjinnDisplayTitle(d, wsNameMap);
      const branchLine =
        d.branchRef !== undefined && d.branchRef !== null && d.branchRef.length > 0
          ? ` · ${d.branchRef}${d.latestCommitSha !== undefined && d.latestCommitSha !== null && d.latestCommitSha.length > 0 ? ` (${d.latestCommitSha.slice(0, 7)})` : ""}`
          : "";
      return `<tr>
        <td class="cell-primary">
          <div class="cell-entity">${renderIcon("djinn", 18, "ico")}<a href="/v2/ui/w/${encodeURIComponent(slug)}?tab=djinns">${escapeHtml(displayTitle)}</a></div>
          <div class="mono muted small">${escapeHtml(d.role)} · ${escapeHtml(slug)}${escapeHtml(branchLine)}</div>
        </td>
        <td data-label="State" class="cell-state">${renderStateMark(d.status)}</td>
        <td data-label="Runtime" class="mono small">${escapeHtml(d.harness)}${d.model === null ? "" : ` / ${escapeHtml(d.model)}`}</td>
        <td data-label="Mailbox" class="mono small">${String(d.pendingMessages)}</td>
        <td data-label="Today" class="mono small">$${d.spendTodayUsd.toFixed(2)}</td>
      </tr>`;
    })
    .join("");
  return `<div class="tbl-wrap"><table class="tbl tbl-cards">
    <thead><tr><th>Djinn</th><th>State</th><th>Runtime</th><th>Mailbox</th><th>Today</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>`;
}

function renderMilestoneListRows(
  wsSlug: string,
  items: readonly MilestoneFinderItem[],
  progress?: ReadonlyMap<string, { readonly verified: number; readonly total: number }>,
  compact = false,
): string {
  if (items.length === 0) {
    return renderEmptyState("milestone", "No milestones in this view yet.");
  }
  const rows = items
    .map((m) => {
      const p = progress?.get(m.id);
      const right = p !== undefined && p.total > 0 ? renderProgressBar(p.verified, p.total) : renderStateMark(m.status);
      const hay = `M${String(m.number)} ${m.slug} ${m.title} ${m.summary} ${m.status}`;
      return `<a class="ms-row" data-ms-row data-ms-hay="${escapeHtml(hay)}" href="/v2/ui/w/${encodeURIComponent(wsSlug)}/milestones/${encodeURIComponent(m.slug)}">
        <span class="ms-num">M${String(m.number)}</span>
        <span class="ms-body">
          <span class="ms-title block">${escapeHtml(m.title)}</span>
          <span class="ms-sum block">${escapeHtml(m.summary)}</span>
        </span>
        <span class="ms-right">${right}</span>
      </a>`;
    })
    .join("");
  return `<div class="ms-list${compact ? " ms-list-compact" : ""}">${rows}</div>`;
}

function buildWorkspaceSlugMap(workspaces: readonly WorkspaceRecord[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const ws of workspaces) {
    map.set(ws.id, ws.slug);
    map.set(ws.slug, ws.slug);
  }
  return map;
}

function buildWorkspaceNameMap(workspaces: readonly WorkspaceRecord[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const ws of workspaces) {
    map.set(ws.id, ws.displayName);
    map.set(ws.slug, ws.displayName);
  }
  return map;
}

function renderWorkerReposCell(repos: readonly string[] | undefined): string {
  const list = repos ?? [];
  if (list.length === 0) return `<span class="muted">any</span>`;
  if (list.length <= 4) return escapeHtml(list.join(", "));
  return `<details class="repo-fold"><summary>${String(list.length)} repos</summary><div class="repo-list mono small">${escapeHtml(list.join(", "))}</div></details>`;
}

interface UnregisteredWorkerRepo {
  readonly slug: string;
  readonly workers: readonly string[];
  readonly slugError: string | null;
}

function collectUnregisteredWorkerRepos(
  workers: readonly WorkerRecord[],
  workspaces: readonly WorkspaceRecord[],
): readonly UnregisteredWorkerRepo[] {
  const registered = new Set(workspaces.map((w) => w.slug.toLowerCase()));
  const byLower = new Map<string, { slug: string; workers: Set<string> }>();
  for (const worker of workers) {
    for (const rawRepo of worker.repos ?? []) {
      const repo = rawRepo.trim();
      if (repo.length === 0) continue;
      const lower = repo.toLowerCase();
      if (registered.has(lower)) continue;
      let entry = byLower.get(lower);
      if (entry === undefined) {
        entry = { slug: repo, workers: new Set<string>() };
        byLower.set(lower, entry);
      }
      entry.workers.add(worker.name);
    }
  }
  return [...byLower.values()]
    .map((entry) => ({
      slug: entry.slug,
      workers: [...entry.workers].toSorted((a, b) => a.localeCompare(b)),
      slugError: workspaceSlugProblem(entry.slug),
    }))
    .toSorted((a, b) => a.slug.localeCompare(b.slug));
}

function renderWorkspaceAdoptControls(opts: FleetDashboardRenderOptions): string {
  const requirePasskey = opts.passkeyState?.requirePasskeyForApprove === true;
  const credCount = opts.passkeyState?.credentials.length ?? 0;
  const bootstrapConfigured = opts.passkeyState?.bootstrapConfigured === true;
  const canStepUp = opts.passkeyState?.canStepUp !== false;
  const blockedNoPasskey = requirePasskey && credCount === 0;
  const blockedNotApprover = !canStepUp;
  const actionDisabled = blockedNoPasskey || blockedNotApprover ? " disabled" : "";
  const passkeySuffix = requirePasskey ? " with Passkey" : "";

  const registeredLower = new Set(opts.workspaces.map((w) => w.slug.toLowerCase()));
  const unregistered = collectUnregisteredWorkerRepos(opts.workers, opts.workspaces);

  let statusBanner = "";
  if (blockedNoPasskey && !bootstrapConfigured) {
    statusBanner = `<div class="ws-banner-warn">Passkey step-up is enabled with 0 enrolled passkeys, and <code>PASSKEY_BOOTSTRAP_SECRET</code> is not configured on the server. Set it before enrolling your first passkey.</div>`;
  } else if (blockedNoPasskey) {
    statusBanner = `<div class="ws-banner-warn">Passkey step-up is enabled with 0 enrolled passkeys. <a href="/v2/ui/settings/models#passkeys">Enroll your first passkey</a> before adopting or creating workspaces.</div>`;
  } else if (blockedNotApprover) {
    statusBanner = requirePasskey
      ? `<div class="ws-banner-warn">This device is not permitted to step up with a passkey (not in <code>APPROVER_DEVICES</code>). Open this page on an approver device.</div>`
      : `<div class="ws-banner-warn">Read/order-only device (not in <code>APPROVER_DEVICES</code>). Open this page on an approver device to adopt or create workspaces.</div>`;
  }
  const insecureBanner = requirePasskey
    ? `<div class="ws-banner-warn" data-ws-insecure-warn hidden>WebAuthn passkeys require HTTPS (or localhost). Open this page over HTTPS to create workspaces.</div>`
    : "";

  let adoptLinkHtml = "";
  if (opts.adoptSlug !== undefined) {
    const slug = opts.adoptSlug;
    if (registeredLower.has(slug.toLowerCase())) {
      adoptLinkHtml = `<div class="adopt-link-card">
        <div><span class="badge-tag">From link</span> Workspace <code class="mono">${escapeHtml(slug)}</code> is already registered. <a href="/v2/ui/w/${encodeURIComponent(slug)}">Open workspace</a></div>
      </div>`;
    } else {
      const matched = unregistered.find((u) => u.slug.toLowerCase() === slug.toLowerCase());
      const workerNote =
        matched !== undefined
          ? `Discovered on ${escapeHtml(matched.workers.join(", "))}`
          : "Not advertised by an online worker yet (manual adoption)";
      adoptLinkHtml = `<div class="adopt-link-card" data-ws-adopt-box>
        <div class="adopt-link-head">
          <div><span class="badge-tag">From link</span> <strong class="mono">${escapeHtml(slug)}</strong> <span class="muted small">${workerNote}</span></div>
          <button type="button" class="act-btn" data-ws-adopt-btn data-slug="${escapeHtml(slug)}" data-display-name="${escapeHtml(slug)}"${actionDisabled}>Adopt${passkeySuffix}</button>
        </div>
        <div class="status-msg" role="status" data-msg></div>
      </div>`;
    }
  }

  const adoptFoldOpen = opts.adoptSlug !== undefined || (unregistered.length > 0 && unregistered.length <= 5) ? " open" : "";
  const filterHtml =
    unregistered.length > 5
      ? `<input type="text" class="ws-adopt-filter" placeholder="Filter ${String(unregistered.length)} discovered repos..." data-ws-adopt-filter />`
      : "";
  const repoRowsHtml = unregistered
    .map((item) => {
      const workerText = item.workers.join(", ");
      const actionHtml =
        item.slugError === null
          ? `<button type="button" class="act-btn-quiet" data-ws-adopt-btn data-slug="${escapeHtml(item.slug)}" data-display-name="${escapeHtml(item.slug)}"${actionDisabled}>Adopt${passkeySuffix}</button>`
          : `<span class="muted small" title="${escapeHtml(item.slugError)}">Invalid slug; rename in Create form</span>`;
      return `<div class="ws-adopt-row" data-ws-adopt-row data-search="${escapeHtml(`${item.slug} ${workerText}`.toLowerCase())}">
        <div class="ws-adopt-meta"><span class="mono">${escapeHtml(item.slug)}</span> <span class="muted small">on ${escapeHtml(workerText)}</span></div>
        <div>${actionHtml}</div>
      </div>`;
    })
    .join("");
  const discoveredFoldHtml =
    unregistered.length === 0
      ? ""
      : `<details class="ws-adopt-fold"${adoptFoldOpen}>
          <summary>Adopt discovered repos (${String(unregistered.length)})</summary>
          <div class="ws-adopt-body">
            ${filterHtml}
            <div class="ws-adopt-list">${repoRowsHtml}</div>
            <div class="status-msg" role="status" data-ws-adopt-msg></div>
          </div>
        </details>`;

  const prefillSlug = opts.adoptSlug !== undefined && !registeredLower.has(opts.adoptSlug.toLowerCase()) ? opts.adoptSlug : "";
  const createOpen = prefillSlug.length > 0 ? " open" : "";
  const createFoldHtml = `<details class="ws-adopt-fold"${createOpen}>
    <summary>Create workspace</summary>
    <form id="ws-create-form" class="ws-create-form" data-ws-create-form>
      <div class="ws-create-grid">
        <label class="ws-field"><span class="muted small">Slug</span><input type="text" name="slug" required maxlength="64" pattern="[a-z0-9][a-z0-9._-]*" placeholder="my-project" value="${escapeHtml(prefillSlug)}" /></label>
        <label class="ws-field"><span class="muted small">Display name</span><input type="text" name="displayName" required maxlength="120" placeholder="My Project" value="${escapeHtml(prefillSlug)}" /></label>
        <label class="ws-field"><span class="muted small">Isolation</span><select name="defaultIsolation"><option value="container" selected>container</option><option value="microvm">microvm</option></select></label>
        <label class="ws-field"><span class="muted small">Emoji icon (optional)</span><input type="text" name="iconValue" maxlength="16" placeholder="Optional emoji" /></label>
        <label class="ws-field"><span class="muted small">Daily spend cap USD (optional)</span><input type="number" name="dailySpendCap" min="0" step="0.5" placeholder="Default $10" /></label>
      </div>
      <div class="ws-create-actions">
        <button type="submit" class="act-btn"${actionDisabled}>Create workspace${passkeySuffix}</button>
        <span class="status-msg" role="status" data-msg></span>
      </div>
    </form>
  </details>`;

  return `<div class="ws-adopt-section">
    ${statusBanner}
    ${insecureBanner}
    ${adoptLinkHtml}
    ${discoveredFoldHtml}
    ${createFoldHtml}
  </div>`;
}

function buildFleetHeadline(opts: {
  readonly litCandles: number;
  readonly pendingApprovals: number;
  readonly waitingDjinns: number;
  readonly onlineWorkers: number;
  readonly workspaceCount: number;
}): string {
  const urgent: string[] = [];
  if (opts.litCandles > 0) urgent.push(`<a href="#needs-you">${plural(opts.litCandles, "lit candle", "lit candles")}</a>`);
  if (opts.pendingApprovals > 0) urgent.push(`<a href="#needs-you">${plural(opts.pendingApprovals, "pending approval", "pending approvals")}</a>`);
  if (opts.waitingDjinns > 0) urgent.push(`<a href="#needs-you">${plural(opts.waitingDjinns, "waiting Djinn", "waiting Djinns")}</a>`);

  const fleetNote = `${plural(opts.onlineWorkers, "worker", "workers")} online across ${plural(opts.workspaceCount, "synced workspace", "synced workspaces")}.`;
  if (urgent.length === 0) {
    return `Nothing needs you. <span class="quiet-tail">${escapeHtml(fleetNote)} Everything else is quiet.</span>`;
  }
  const joined =
    urgent.length === 1
      ? (urgent[0] ?? "")
      : `${urgent.slice(0, -1).join(", ")} and ${urgent[urgent.length - 1] ?? ""}`;
  const verb = opts.litCandles + opts.pendingApprovals + opts.waitingDjinns === 1 ? "needs" : "need";
  return `${joined} ${verb} you. <span class="quiet-tail">${escapeHtml(fleetNote)}</span>`;
}

/** 1. Fleet Overview (`/v2/ui`). */
export function renderFleetDashboardHtml(opts: FleetDashboardRenderOptions): string {
  const wsSlugMap = buildWorkspaceSlugMap(opts.workspaces);
  const pendingApprovals = opts.approvals.filter((a) => a.status === "pending");
  const waitingDjinns = opts.snapshot.djinns.filter((d) => d.status === "waiting_human" || d.status === "blocked");

  const headlineHtml = buildFleetHeadline({
    litCandles: opts.snapshot.litCandles.length,
    pendingApprovals: pendingApprovals.length,
    waitingDjinns: waitingDjinns.length,
    onlineWorkers: opts.snapshot.onlineWorkers,
    workspaceCount: opts.workspaces.length,
  });

  const requirePasskey = opts.passkeyState?.requirePasskeyForApprove === true;
  const canApprove = opts.passkeyState?.canStepUp !== false;
  const attentionView: AttentionViewOptions = { wsSlugMap, canApprove, requirePasskey };
  const attentionCards: string[] = [
    ...opts.snapshot.litCandles.map((c) => renderCandleAttention(c, attentionView)),
    ...pendingApprovals.map((a) => renderApprovalAttention(a, attentionView)),
    ...waitingDjinns.map((d) => renderDjinnAttention(d, wsSlugMap)),
  ];

  const needsYouSection =
    attentionCards.length === 0
      ? ""
      : `${renderSectHead("Needs you", "candle", "needs-you")}<div class="att-list">${attentionCards.join("")}</div>`;

  // Workspaces overview table
  const statsById = new Map<string, WorkspaceStatsRow>();
  for (const row of opts.workspaceStats ?? []) {
    statsById.set(row.workspace.id, row);
  }
  const wsTableRows = opts.workspaces
    .toSorted((a, b) => a.slug.localeCompare(b.slug))
    .map((ws) => {
      const stat = statsById.get(ws.id);
      const candles = stat?.litCandles ?? opts.snapshot.litCandles.filter((c) => c.workspaceId === ws.id).length;
      const djinns = stat?.activeDjinns ?? opts.snapshot.djinns.filter((d) => d.workspaceId === ws.id && d.status !== "idle").length;
      const stateHtml =
        candles > 0
          ? renderStateMark("lit", plural(candles, "lit candle", "lit candles"))
          : djinns > 0
            ? renderStateMark("running", plural(djinns, "active Djinn", "active Djinns"))
            : renderStateMark("quiet");
      const msCell =
        stat === undefined
          ? `<span class="muted small">View</span>`
          : `<span class="mono small nowrap">${String(stat.openMilestones)}/${String(stat.totalMilestones)}</span>`;
      return `<tr>
        <td>
          <div class="cell-entity">${renderWorkspaceBadge(ws)}<a href="/v2/ui/w/${encodeURIComponent(ws.slug)}">${escapeHtml(ws.displayName)}</a></div>
          <div class="mono muted small ws-slug-sub">${escapeHtml(ws.slug)}</div>
        </td>
        <td>${stateHtml}</td>
        <td>${msCell}</td>
        <td class="mono small muted col-hide-sm">${escapeHtml(ws.defaultIsolation)}</td>
      </tr>`;
    })
    .join("");

  const workspacesPanel = `<section class="panel">
    <div class="panel-head">
      <h2 class="panel-title">${renderIcon("workspace", 18, "ico")}Workspaces</h2>
      <span class="panel-count">${String(opts.workspaces.length)} synced</span>
    </div>
    ${
      wsTableRows.length > 0
        ? `<div class="tbl-wrap"><table class="tbl tbl-ws"><thead><tr><th>Workspace</th><th>Health</th><th class="nowrap">Open</th><th class="col-hide-sm">Isolation</th></tr></thead><tbody>${wsTableRows}</tbody></table></div>`
        : renderEmptyState("workspace", "No workspaces synced to the Control Plane yet.")
    }
    ${renderWorkspaceAdoptControls(opts)}
  </section>`;

  const djinnsPanel = `<section class="panel">
    <div class="panel-head">
      <h2 class="panel-title">${renderIcon("djinn", 18, "ico")}Djinns</h2>
      <a class="act-btn-quiet" href="/v2/ui/djinns">Open desk</a>
    </div>
    ${renderDjinnTable(opts.snapshot.djinns, wsSlugMap, buildWorkspaceNameMap(opts.workspaces))}
  </section>`;

  // Rail: Workers, Global State & Models, Schedules
  const workerRows =
    opts.workers.length === 0
      ? renderEmptyState("machine", "No machine workers connected yet.")
      : `<div class="tbl-wrap"><table class="tbl"><tbody>${opts.workers
          .map(
            (w) => `<tr>
              <td><div class="cell-entity">${renderIcon("machine", 18, "ico")}${escapeHtml(w.name)}</div><div class="mono muted small">${escapeHtml(w.drivers.join(", "))}</div></td>
              <td>${renderStateMark(w.status)}</td>
              <td>${renderRelTime(w.lastHeartbeatAt)}</td>
            </tr>`,
          )
          .join("")}</tbody></table></div>`;

  const workersRail = `<section class="panel">
    <div class="panel-head">
      <h2 class="panel-title">${renderIcon("machine", 18, "ico")}Machine Workers</h2>
      <a class="act-btn-quiet" href="/v2/ui/workers">All</a>
    </div>
    ${workerRows}
  </section>`;

  const keysList = opts.keys ?? [];
  const overridesList = opts.overrides ?? [];
  const providers = [...new Set(keysList.map((k) => k.provider))].toSorted();
  const passkeyCount = opts.passkeyState?.credentials.length ?? 0;
  const passkeyFactHtml =
    opts.passkeyState === undefined
      ? `<a href="/v2/ui/settings/models#passkeys">Manage passkeys</a>`
      : opts.passkeyState.requirePasskeyForApprove
        ? passkeyCount === 0
          ? `<span class="mono">Required · 0 enrolled</span> · <a href="/v2/ui/settings/models#passkeys">Enroll first passkey</a>`
          : `<span class="mono">Required · ${escapeHtml(plural(passkeyCount, "passkey", "passkeys"))}</span> · <a href="/v2/ui/settings/models#passkeys">Manage</a>`
        : `<span class="muted">Optional (${escapeHtml(plural(passkeyCount, "passkey", "passkeys"))})</span> · <a href="/v2/ui/settings/models#passkeys">Manage</a>`;
  const globalFacts = renderFactsTable([
    { label: "State scope", valueHtml: "Global on Control Plane (shared across all allowed devices)" },
    { label: "Scheduler", valueHtml: `Central single-dispatch (${String(opts.jobs.length)} v2 jobs, no double-runs)` },
    { label: "Passkeys", valueHtml: passkeyFactHtml },
    {
      label: "Vaulted keys",
      valueHtml:
        providers.length === 0
          ? `<span class="muted">none</span>`
          : `<span class="mono">${escapeHtml(providers.join(", "))}</span>`,
    },
    {
      label: "Model maps",
      valueHtml:
        overridesList.length === 0
          ? `<span class="muted">neutral tiers auto-route</span>`
          : overridesList
              .slice(0, 3)
              .map((o) => `<span class="mono block">${escapeHtml(o.fromModel)} -&gt; ${escapeHtml(o.toModel)}</span>`)
              .join(""),
    },
  ]);

  const modelsRail = `<section class="panel">
    <div class="panel-head">
      <h2 class="panel-title">${renderIcon("model", 18, "ico")}Fleet State &amp; Models</h2>
      <a class="act-btn" href="/v2/ui/settings/models">Configure</a>
    </div>
    ${globalFacts}
  </section>`;

  const mainHtml = `
    ${renderPageHead({
      title: "Overview",
      iconHtml: renderIcon("overview", 28, "page-title-ico"),
      metaHtml: `<span>Global Control Plane</span><span>Central scheduler</span>`,
      headlineHtml,
      actionHtml: `<button type="button" class="act-btn hide-mobile" data-open-finder>${renderIcon("search", 16, "ico")}Find milestone</button>`,
    })}
    ${needsYouSection}
    ${renderSectHead("Fleet", "workspace")}
    <div class="board">
      <div class="board-col">
        ${workspacesPanel}
        ${djinnsPanel}
      </div>
      <div class="board-col">
        ${workersRail}
        ${modelsRail}
      </div>
    </div>
  `;

  return renderShell({
    title: "Overview",
    activeSection: "overview",
    workspaces: opts.workspaces,
    snapshot: opts.snapshot,
    finder: opts.finder ?? EMPTY_FINDER,
    passkeyConfig: toShellPasskeyConfig(opts.passkeyState),
    theme: opts.theme,
    density: opts.density,
    mainHtml,
  });
}

function renderDjinnThreadHtml(
  items: readonly DjinnThreadItem[] | undefined,
  target: string,
  opts?: { readonly tall?: boolean; readonly workspaceName?: string },
): string {
  const list = items ?? [];
  const wsLabel = opts?.workspaceName ?? target;
  const starters = [
    "What milestones are open in this workspace?",
    "Which machine workers are online and ready for this repo?",
    "Check lit Candles and recent memory events.",
  ];
  const emptyHtml = `<div class="dj-welcome">
    <div class="dj-welcome-head">${renderIcon("djinn", 18, "ico")}<strong>Wake your Master Djinn</strong></div>
    <p class="muted small mt-0">No conversation in ${escapeHtml(wsLabel)} yet. Send a message below or pick a starter prompt to wake its Master Djinn.</p>
    <div class="chip-row">
      ${starters.map((s) => `<button type="button" class="chip" data-chat-starter="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join("")}
    </div>
    ${renderDjinnGuideFold(target)}
  </div>`;

  const cards =
    list.length === 0
      ? emptyHtml
      : list
          .map((item) => {
            const isOp = item.role === "operator";
            const roleClass = isOp ? "dj-turn-operator" : "dj-turn-djinn";
            const roleLabel = isOp ? "You" : item.role === "system" ? "System" : "Master Djinn";
            const metaParts: string[] = [];
            if (item.model !== null && item.model.length > 0) metaParts.push(item.model);
            if (item.toolsUsed.length > 0) metaParts.push(`${String(item.toolsUsed.length)} tool${item.toolsUsed.length === 1 ? "" : "s"}`);
            if (item.costUsd !== null && item.costUsd > 0) metaParts.push(`$${item.costUsd.toFixed(4)}`);
            if (item.branchRef !== null && item.branchRef.length > 0) metaParts.push(`branch: ${item.branchRef}`);
            if (!isOp && item.zone.length > 0) metaParts.push(item.zone);
            const metaHtml =
              metaParts.length > 0
                ? `<div class="dj-turn-meta mono small muted">${escapeHtml(metaParts.join(" · "))}</div>`
                : "";
            const bodyHtml =
              item.role === "djinn"
                ? `<div class="dj-turn-body dj-turn-body-md">${renderMarkdown(item.body)}</div>`
                : `<div class="dj-turn-body">${escapeHtml(item.body)}</div>`;
            return `<article class="dj-turn ${roleClass}">
              <div class="dj-turn-head">
                <span class="dj-turn-role">${isOp ? "" : renderIcon("djinn", 16, "ico")}${escapeHtml(roleLabel)}</span>
                <span class="dj-turn-time small muted">${renderRelTime(item.createdAt)}</span>
              </div>
              ${bodyHtml}
              ${metaHtml}
            </article>`;
          })
          .join("");
  const tallCls = opts?.tall === true ? " dj-thread-tall" : "";
  return `<div class="dj-thread${tallCls}" data-djinn-thread data-target="${escapeHtml(target)}" data-ws-name="${escapeHtml(wsLabel)}">${cards}</div>`;
}

/** 2. Workspace Desk (`/v2/ui/w/:ws`). */
export function renderWorkspaceHtml(opts: WorkspacePageRenderOptions): string {
  const ws = opts.workspace;
  const tab: WorkspaceTab = opts.tab ?? "overview";
  const wsSlugMap = buildWorkspaceSlugMap(opts.workspaces);
  const wsCandles = opts.snapshot.litCandles.filter((c) => c.workspaceId === ws.id || c.workspaceId === ws.slug);
  const wsDjinns = opts.snapshot.djinns.filter((d) => d.workspaceId === ws.id || d.workspaceId === ws.slug);
  const wsApprovals = (opts.approvals ?? []).filter(
    (a) => a.status === "pending" && (a.workspaceId === ws.id || a.workspaceId === ws.slug),
  );
  const waitingDjinns = wsDjinns.filter((d) => d.status === "waiting_human" || d.status === "blocked");

  const headlineHtml =
    wsCandles.length + wsApprovals.length + waitingDjinns.length === 0
      ? `Nothing needs you in ${escapeHtml(ws.displayName)}. <span class="quiet-tail">${plural(opts.finder.total, "milestone", "milestones")} tracked. Everything else is quiet.</span>`
      : `${plural(wsCandles.length + wsApprovals.length + waitingDjinns.length, "item needs", "items need")} you in ${escapeHtml(ws.displayName)}.`;

  const tabLink = (id: WorkspaceTab, label: string, badgeHtml = ""): string => {
    const on = tab === id ? " on" : "";
    const href = id === "overview" ? `/v2/ui/w/${encodeURIComponent(ws.slug)}` : `/v2/ui/w/${encodeURIComponent(ws.slug)}?tab=${id}`;
    const cur = tab === id ? ` aria-current="page"` : "";
    const mark = tab === id ? `<i class="st-mark" aria-hidden="true"></i>` : "";
    return `<a class="st-tab${on}" href="${href}"${cur}>${mark}<span class="st-label">${escapeHtml(label)}</span>${badgeHtml}</a>`;
  };

  const tabsHtml = `<nav class="st-tabs" aria-label="Workspace views">
    ${tabLink("overview", "Overview")}
    ${tabLink("milestones", `Milestones (${String(opts.finder.total)})`)}
    ${tabLink("djinns", `Djinns (${String(wsDjinns.length)})`)}
    ${tabLink("candles", "Candles", renderStateBadge("lit", wsCandles.length))}
    ${tabLink("memory", "Memory")}
  </nav>`;

  let bodyHtml = "";
  if (tab === "overview") {
    const requirePasskey = opts.passkeyState?.requirePasskeyForApprove === true;
    const canApprove = opts.passkeyState?.canStepUp !== false;
    const attentionView: AttentionViewOptions = { wsSlugMap, canApprove, requirePasskey };
    const attention = [
      ...wsCandles.map((c) => renderCandleAttention(c, attentionView)),
      ...wsApprovals.map((a) => renderApprovalAttention(a, attentionView)),
      ...waitingDjinns.map((d) => renderDjinnAttention(d, wsSlugMap)),
    ];
    const needsHtml =
      attention.length === 0
        ? ""
        : `${renderSectHead("Needs you", "candle")}<div class="att-list">${attention.join("")}</div>`;

    const masterDjinn = wsDjinns.find((d) => d.role === "master") ?? wsDjinns[0] ?? null;
    const latestReply = (opts.masterThread ?? []).toReversed().find((m) => m.role === "djinn") ?? null;
    const djinnTabHref = `/v2/ui/w/${encodeURIComponent(ws.slug)}?tab=djinns`;

    const djinnOverviewPanel =
      masterDjinn === null
        ? `<section class="panel">
            <div class="panel-head">
              <h2 class="panel-title">${renderIcon("djinn", 18, "ico")}Master Djinn</h2>
              <span class="panel-count">Not woken yet</span>
            </div>
            <p class="small muted mt-0">No Djinn has woken in ${escapeHtml(ws.displayName)} yet. Wake its Master Djinn to inspect milestones, query memory, manage Candles, or hand off branch work.</p>
            <div class="btn-group">
              <a class="act-btn" href="${djinnTabHref}">${renderIcon("djinn", 16, "ico")}Create your first Djinn</a>
            </div>
            ${renderDjinnGuideFold(ws.slug)}
          </section>`
        : `<section class="panel">
            <div class="panel-head">
              <h2 class="panel-title">${renderIcon("djinn", 18, "ico")}Master Djinn</h2>
              <div class="dj-head-right">${renderStateMark(masterDjinn.status)}<a class="act-btn" href="${djinnTabHref}">Open chat</a></div>
            </div>
            ${
              latestReply !== null
                ? `<div class="dj-preview">
                    <div class="dj-turn-body dj-turn-body-md">${renderMarkdown(latestReply.body)}</div>
                    <div class="dj-turn-meta mono small muted">${renderRelTime(latestReply.createdAt)}${latestReply.model !== null ? ` · ${escapeHtml(latestReply.model)}` : ""}</div>
                  </div>`
                : `<p class="small muted mt-0 mb-0">Master Djinn is ready. Open chat to ask about milestones, memory, or workers.</p>`
            }
          </section>`;

    const recentMs = `<section class="panel">
      <div class="panel-head">
        <h2 class="panel-title">${renderIcon("milestone", 18, "ico")}Last worked on</h2>
        <a class="act-btn-quiet" href="/v2/ui/w/${encodeURIComponent(ws.slug)}?tab=milestones">All ${String(opts.finder.total)}</a>
      </div>
      ${renderMilestoneListRows(ws.slug, opts.finder.lastWorkedOn, opts.milestoneProgress)}
    </section>`;

    const newestMs = `<section class="panel">
      <div class="panel-head">
        <h2 class="panel-title">${renderIcon("milestone", 18, "ico")}Newest</h2>
        <button type="button" class="act-btn-quiet" data-open-finder>Search (/)</button>
      </div>
      ${renderMilestoneListRows(ws.slug, opts.finder.newest, opts.milestoneProgress, true)}
    </section>`;

    const wsFacts = `<section class="panel">
      <div class="panel-head"><h2 class="panel-title">${renderIcon("workspace", 18, "ico")}Workspace Facts</h2></div>
      ${renderFactsTable([
        { label: "Slug", valueHtml: `<span class="mono">${escapeHtml(ws.slug)}</span>` },
        { label: "Default isolation", valueHtml: `<span class="mono">${escapeHtml(ws.defaultIsolation)}</span>` },
        { label: "Daily spend cap", valueHtml: ws.dailySpendCap === null ? `<span class="muted">unset</span>` : `<span class="mono">$${ws.dailySpendCap.toFixed(2)}</span>` },
        { label: "Milestones", valueHtml: `<span class="mono">${String(opts.finder.total)}</span>` },
      ])}
    </section>`;

    bodyHtml = `
      ${needsHtml}
      <div class="board mt-14">
        <div class="board-col">
          ${recentMs}
          ${masterDjinn !== null ? djinnOverviewPanel : ""}
        </div>
        <div class="board-col">
          ${masterDjinn === null ? djinnOverviewPanel : ""}
          ${wsFacts}
          ${newestMs}
        </div>
      </div>`;
  } else if (tab === "milestones") {
    const groups: readonly { readonly key: string; readonly label: string; readonly statuses: readonly string[] }[] = [
      { key: "progress", label: "In progress & blocked", statuses: ["in_progress", "blocked"] },
      { key: "notstarted", label: "Not started", statuses: ["not_started", "deferred"] },
      { key: "complete", label: "Complete", statuses: ["complete"] },
      { key: "closed", label: "Archived & closed", statuses: ["archived", "closed"] },
    ];
    const allItems = opts.finder.matches;
    const groupedHtml = groups
      .map((g) => {
        const subset = allItems.filter((m) => g.statuses.includes(m.status));
        if (subset.length === 0) return "";
        return `${renderSectHead(`${g.label} (${String(subset.length)})`, "milestone")}<section class="panel">${renderMilestoneListRows(ws.slug, subset, opts.milestoneProgress)}</section>`;
      })
      .join("");
    bodyHtml = `
      <div class="ws-filter-bar">
        <input id="ws-ms-filter" class="ws-filter-input" type="search" placeholder="Filter ${String(opts.finder.total)} milestones in ${escapeHtml(ws.displayName)}..." aria-label="Filter milestones">
      </div>
      ${groupedHtml.length > 0 ? groupedHtml : renderEmptyState("milestone", "No milestones imported for this workspace yet.")}`;
  } else if (tab === "djinns") {
    const wsNameMap = buildWorkspaceNameMap(opts.workspaces);
    const masterDjinn = wsDjinns.find((d) => d.role === "master") ?? null;
    bodyHtml = `<div class="board">
      <div class="board-col">
        <section class="panel dj-chat-panel">
          <div class="panel-head">
            <h2 class="panel-title">${renderIcon("djinn", 18, "ico")}Master Djinn</h2>
            <div class="dj-head-right">${masterDjinn !== null ? renderStateMark(masterDjinn.status) : `<span class="panel-count">Not woken yet</span>`}</div>
          </div>
          ${renderDjinnThreadHtml(opts.masterThread, ws.slug, { tall: true, workspaceName: ws.displayName })}
          ${renderDjinnComposerHtml({ target: ws.slug, textareaId: "ws-dj-steer-body" })}
        </section>
      </div>
      <div class="board-col">
        <section class="panel">
          <div class="panel-head">
            <h2 class="panel-title">${renderIcon("djinn", 18, "ico")}Workspace Djinns</h2>
            <span class="panel-count">${String(wsDjinns.length)}</span>
          </div>
          ${renderDjinnRosterCompact(wsDjinns, ws.slug, wsNameMap)}
        </section>
        <section class="panel">
          <details class="fold dj-rail-fold">
            <summary><span>${renderIcon("branch", 16, "ico")} Hand off a git branch to a Task Djinn</span></summary>
            <div class="fold-body">
              <form class="form-grid" data-handoff-form data-ws="${escapeHtml(ws.slug)}">
                <div class="field"><label>Task title</label><input type="text" name="title" placeholder="Finish API tests"></div>
                <div class="field"><label>Branch ref</label><input type="text" name="branchRef" placeholder="darius/api-tests"></div>
                <div class="field"><label>Instructions</label><input type="text" name="note" placeholder="Run full check and report back"></div>
                <button type="submit" class="act-btn">Spawn Task Djinn</button>
                <div class="status-msg" role="status" data-msg></div>
              </form>
            </div>
          </details>
        </section>
      </div>
    </div>`;
  } else if (tab === "candles") {
    bodyHtml =
      wsCandles.length === 0
        ? renderEmptyState("candle", "No lit Candles in this workspace. Everything is quiet.")
        : `<div class="att-list">${wsCandles
            .map((c) => renderCandleAttention(c, { wsSlugMap, canApprove: opts.passkeyState?.canStepUp !== false, open: true }))
            .join("")}</div>`;
  } else {
    bodyHtml = renderMemoryExplorerPanel(opts.workspaces, ws.id);
  }

  const shellFinder: ShellFinderPayload = {
    scopeLabel: ws.displayName,
    lastWorkedOn: toFinderEntries(ws, opts.finder.lastWorkedOn),
    newest: toFinderEntries(ws, opts.finder.newest),
    all: toFinderEntries(ws, opts.finder.matches),
  };

  const mainHtml = `
    ${renderPageHead({
      title: ws.displayName,
      iconHtml: renderWorkspaceBadge(ws),
      metaHtml: `<span class="mono">${escapeHtml(ws.slug)}</span><span>Isolation: ${escapeHtml(ws.defaultIsolation)}</span>`,
      headlineHtml,
      actionHtml: `<button type="button" class="act-btn hide-mobile" data-open-finder>${renderIcon("search", 16, "ico")}Find milestone (/)</button>`,
    })}
    ${tabsHtml}
    ${bodyHtml}
  `;

  return renderShell({
    title: ws.displayName,
    activeSection: "workspace",
    activeWorkspaceSlug: ws.slug,
    activeWorkspaceTab: tab,
    workspaces: opts.workspaces,
    snapshot: opts.snapshot,
    finder: shellFinder,
    passkeyConfig: toShellPasskeyConfig(opts.passkeyState),
    theme: opts.theme,
    density: opts.density,
    mainHtml,
  });
}

/** 3. Milestone Detail (`/v2/ui/w/:ws/milestones/:slug`). */
export function renderMilestoneDetailHtml(opts: MilestoneDetailRenderOptions): string {
  const ws = opts.workspace;
  const ms = opts.milestone;
  let verified = 0;
  let total = 0;
  for (const item of opts.specs) {
    for (const c of item.checks) {
      total += 1;
      if (c.status === "verified") verified += 1;
    }
  }

  const summaryCard = `<section class="ms-summary" data-testid="milestone-summary">
    <div class="ms-summary-head">
      <span class="ms-num">M${String(ms.number)}</span>
      ${renderStateMark(ms.status)}
      ${renderProgressBar(verified, total)}
      ${ms.owner === null ? "" : `<span class="muted small">Owner: ${escapeHtml(ms.owner)}</span>`}
      ${ms.targetDate === null ? "" : `<span class="muted small">Target: ${escapeHtml(ms.targetDate)}</span>`}
      <span class="muted small">Updated ${renderRelTime(ms.lastWorkAt ?? ms.updatedAt)}</span>
    </div>
    <p class="ms-summary-text">${escapeHtml(ms.summary)}</p>
  </section>`;

  const specsHtml =
    opts.specs.length === 0
      ? renderEmptyState("milestone", "No specs recorded under this milestone.")
      : opts.specs
          .map((item) => {
            const specDone = item.checks.filter((c) => c.status === "verified").length;
            const checksHtml =
              item.checks.length === 0
                ? `<div class="muted small">No verification checks listed.</div>`
                : `<ul class="check-list">${item.checks
                    .map(
                      (c) => `<li class="check-row">
                        ${renderStateMark(c.status === "verified" ? "verified" : c.status === "failed" ? "failed" : "checks-open", "")}
                        <div>
                          <div>${escapeHtml(c.description)}</div>
                          ${c.command.trim().length > 0 ? `<pre class="check-cmd"><code>${escapeHtml(c.command)}</code></pre>` : ""}
                        </div>
                      </li>`,
                    )
                    .join("")}</ul>`;
            const bodyMdHtml = item.spec.bodyMd.trim().length > 0 ? `<div class="mt-14">${renderMarkdown(item.spec.bodyMd)}</div>` : "";
            const depsHtml =
              item.spec.dependsOn.length > 0
                ? `<div class="muted small mt-10">Depends on: <span class="mono">${escapeHtml(item.spec.dependsOn.join(", "))}</span></div>`
                : "";
            return `<details class="fold">
              <summary>
                <span class="cell-entity">${renderStateMark(item.spec.status === "pending" ? "not_started" : item.spec.status, "")}<span>${escapeHtml(item.spec.title)}</span></span>
                ${renderProgressBar(specDone, item.checks.length)}
              </summary>
              <div class="fold-body">${checksHtml}${depsHtml}${bodyMdHtml}</div>
            </details>`;
          })
          .join("");

  const readmeHtml =
    ms.readmeMd.trim().length === 0
      ? ""
      : `${renderSectHead("Milestone README", "overview")}<details class="fold" open>
          <summary><span>README.md</span></summary>
          <div class="fold-body">${renderMarkdown(ms.readmeMd)}</div>
        </details>`;

  const worklogsHtml =
    opts.worklogs.length === 0
      ? ""
      : `${renderSectHead(`Worklog threads (${String(opts.worklogs.length)})`, "activity")}${opts.worklogs
          .map(
            (w) => `<details class="fold">
              <summary><span>${escapeHtml(w.thread.title)}</span>${renderStateMark(w.thread.stage)}</summary>
              <div class="fold-body">${w.entries
                .map(
                  (e) => `<div class="mt-10"><div class="mono muted small">${escapeHtml(e.kind)} · ${renderRelTime(e.createdAt)}</div>${renderMarkdown(e.body)}</div>`,
                )
                .join("")}</div>
            </details>`,
          )
          .join("")}`;

  const shellFinder: ShellFinderPayload = {
    scopeLabel: ws.displayName,
    lastWorkedOn: toFinderEntries(ws, opts.finder.lastWorkedOn),
    newest: toFinderEntries(ws, opts.finder.newest),
    all: toFinderEntries(ws, opts.finder.matches),
  };

  const mainHtml = `
    <header class="page-head">
      <div class="crumbs">
        <a href="/v2/ui/w/${encodeURIComponent(ws.slug)}">${escapeHtml(ws.displayName)}</a>
        <span>/</span>
        <a href="/v2/ui/w/${encodeURIComponent(ws.slug)}?tab=milestones">Milestones</a>
        <span>/</span>
        <span class="mono">M${String(ms.number)}</span>
      </div>
      <div class="page-head-row">
        <div class="page-title-wrap"><span class="page-seal" aria-hidden="true">${renderIcon("milestone", 28, "page-title-ico")}</span><h1 class="page-title">${escapeHtml(ms.title)}</h1></div>
        <button type="button" class="act-btn hide-mobile" data-open-finder>${renderIcon("search", 16, "ico")}Switch milestone (/)</button>
      </div>
    </header>
    ${summaryCard}
    ${renderSectHead(`Specs & checks (${String(opts.specs.length)})`, "milestone")}
    ${specsHtml}
    ${readmeHtml}
    ${worklogsHtml}
  `;

  return renderShell({
    title: `M${String(ms.number)} ${ms.title}`,
    activeSection: "workspace",
    activeWorkspaceSlug: ws.slug,
    activeWorkspaceTab: "milestones",
    workspaces: opts.workspaces,
    snapshot: opts.snapshot ?? EMPTY_SNAPSHOT,
    finder: shellFinder,
    theme: opts.theme,
    density: opts.density,
    mainHtml,
  });
}

/** 4. Djinns Desk (`/v2/ui/djinns`). */
export function renderDjinnsPageHtml(opts: DjinnsPageRenderOptions): string {
  const wsSlugMap = buildWorkspaceSlugMap(opts.workspaces);
  const wsNameMap = buildWorkspaceNameMap(opts.workspaces);
  const sortedWs = opts.workspaces.toSorted((a, b) => a.slug.localeCompare(b.slug));
  const selectedWs = sortedWs.find((w) => w.slug === opts.selectedThreadWorkspace) ?? sortedWs[0] ?? null;
  const selectedSlug = selectedWs?.slug ?? "";
  const wsOptions = sortedWs
    .map((w) => {
      const sel = w.slug === selectedSlug ? " selected" : "";
      return `<option value="${escapeHtml(w.slug)}"${sel}>${escapeHtml(w.displayName)} (${escapeHtml(w.slug)})</option>`;
    })
    .join("");

  const mainHtml = `
    ${renderPageHead({
      title: "Djinns",
      iconHtml: renderIcon("djinn", 28, "page-title-ico"),
      headlineHtml:
        opts.snapshot.djinns.length === 0
          ? `No durable Djinns have woken yet. <span class="quiet-tail">Pick any workspace below and send a message to wake your first Master Djinn.</span>`
          : `${plural(opts.snapshot.djinns.length, "durable Djinn", "durable Djinns")} registered across the fleet. <span class="quiet-tail">Chat with any workspace Master Djinn or hand off a git branch.</span>`,
    })}
    <div class="board">
      <div class="board-col">
        <section class="panel dj-chat-panel">
          <div class="panel-head">
            <h2 class="panel-title">${renderIcon("djinn", 18, "ico")}Master Djinn Chat</h2>
            <span class="panel-count">${escapeHtml(selectedWs?.displayName ?? "Select workspace")}</span>
          </div>
          ${renderDjinnThreadHtml(opts.masterThread, selectedSlug, { tall: true, workspaceName: selectedWs?.displayName ?? selectedSlug })}
          ${renderDjinnComposerHtml({
            target: selectedSlug,
            textareaId: "dj-body",
            showWorkspaceSelect: true,
            workspaceOptionsHtml: wsOptions,
          })}
        </section>
        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">${renderIcon("djinn", 18, "ico")}Active &amp; Idle Djinns</h2></div>
          ${renderDjinnTable(opts.snapshot.djinns, wsSlugMap, wsNameMap)}
        </section>
      </div>
      <div class="board-col">
        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">${renderIcon("branch", 18, "ico")}Branch Handoff</h2></div>
          <p class="small muted mt-0">Spawn an isolated Task Djinn on a non-main <code>darius/...</code> branch on an online machine worker.</p>
          <form class="form-grid" data-handoff-form>
            <div class="field"><label for="ho-ws">Workspace</label><select id="ho-ws" name="workspace">${wsOptions}</select></div>
            <div class="field"><label for="ho-title">Task title</label><input id="ho-title" type="text" name="title" placeholder="Verify migration parity"></div>
            <div class="field"><label for="ho-branch">Branch ref</label><input id="ho-branch" type="text" name="branchRef" placeholder="darius/verify-parity"></div>
            <div class="field"><label for="ho-note">Instructions</label><input id="ho-note" type="text" name="note" placeholder="Run tests and open Candle if blocked"></div>
            <button type="submit" class="act-btn">Spawn Task Djinn</button>
            <div class="status-msg" role="status" data-msg></div>
          </form>
        </section>
        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">${renderIcon("djinn", 18, "ico")}How Djinns Work</h2></div>
          ${renderDjinnGuideFold(selectedSlug || "darius")}
        </section>
      </div>
    </div>
  `;

  return renderShell({
    title: "Djinns",
    activeSection: "djinns",
    workspaces: opts.workspaces,
    snapshot: opts.snapshot,
    finder: opts.finder,
    theme: opts.theme,
    density: opts.density,
    mainHtml,
  });
}

/** 5. Workers & Jobs (`/v2/ui/workers`). */
export function renderWorkersPageHtml(opts: WorkersPageRenderOptions): string {
  const wsSlugMap = buildWorkspaceSlugMap(opts.workspaces);
  const onlineCount = opts.workers.filter((w) => w.status === "online").length;
  const activeJobs = opts.jobs.filter((j) => !j.paused && j.blockedReason === null).length;

  const workersTable =
    opts.workers.length === 0
      ? renderEmptyState("machine", "No machine workers connected. Run darius-v2-worker on any Linux or NixOS host.")
      : `<div class="tbl-wrap"><table class="tbl tbl-cards">
          <thead><tr><th>Worker</th><th>Status</th><th>Sandbox Drivers</th><th>Repos</th><th>Protocol</th><th>Last Heartbeat</th></tr></thead>
          <tbody>${opts.workers
            .map(
              (w) => `<tr>
                <td class="cell-primary"><div class="cell-entity">${renderIcon("machine", 18, "ico")}${escapeHtml(w.name)}</div></td>
                <td data-label="Status" class="cell-state">${renderStateMark(w.status)}</td>
                <td data-label="Drivers" class="mono small">${escapeHtml(w.drivers.join(", "))}</td>
                <td data-label="Repos" class="mono small">${renderWorkerReposCell(w.repos)}</td>
                <td data-label="Protocol" class="mono small">v${String(w.protocolVersion)}</td>
                <td data-label="Heartbeat">${renderRelTime(w.lastHeartbeatAt)}</td>
              </tr>`,
            )
            .join("")}</tbody>
        </table></div>`;

  const jobsTable =
    opts.jobs.length === 0
      ? renderEmptyState("schedule", "0 scheduled v2 jobs. Legacy v1 timers remain untouched during coexistence.")
      : `<div class="tbl-wrap"><table class="tbl tbl-cards">
          <thead><tr><th>Job</th><th>Workspace</th><th>State</th><th>Schedule</th><th>Failures</th><th>Next due</th></tr></thead>
          <tbody>${opts.jobs
            .map((j) => {
              const slug = wsSlugMap.get(j.workspaceId) ?? j.workspaceId;
              const st = j.blockedReason !== null ? "blocked" : j.paused ? "paused" : "schedule";
              return `<tr>
                <td class="cell-primary"><div class="ms-title">${escapeHtml(j.title)}</div><div class="mono muted small">${escapeHtml(j.slug)} · ${escapeHtml(j.triggerKind)}</div></td>
                <td data-label="Workspace" class="mono small">${escapeHtml(slug)}</td>
                <td data-label="State" class="cell-state">${renderStateMark(st)}</td>
                <td data-label="Schedule" class="mono small">${escapeHtml(j.scheduleCron ?? j.triggerKind)}</td>
                <td data-label="Failures" class="mono small">${String(j.consecutiveSameFailures)}</td>
                <td data-label="Next due">${renderRelTime(j.nextDueAt)}</td>
              </tr>`;
            })
            .join("")}</tbody>
        </table></div>`;

  const mainHtml = `
    ${renderPageHead({
      title: "Workers & Jobs",
      iconHtml: renderIcon("machine", 28, "page-title-ico"),
      headlineHtml: `${plural(onlineCount, "machine worker", "machine workers")} online. <span class="quiet-tail">Central single-dispatch scheduler holds ${String(activeJobs)}/${String(opts.jobs.length)} v2 jobs with idempotent per-slot deduplication.</span>`,
    })}
    ${renderSectHead("Machine Workers", "machine")}
    <section class="panel">${workersTable}</section>
    ${renderSectHead("Central Scheduler & Jobs", "schedule")}
    <section class="panel">${jobsTable}</section>
  `;

  return renderShell({
    title: "Workers & Jobs",
    activeSection: "workers",
    workspaces: opts.workspaces,
    snapshot: opts.snapshot,
    finder: opts.finder,
    theme: opts.theme,
    density: opts.density,
    mainHtml,
  });
}

function renderPasskeysPanel(state?: PasskeyUiState): string {
  const requirePasskey = state?.requirePasskeyForApprove === true;
  const rpId = state?.rpId ?? "";
  const bootstrapConfigured = state?.bootstrapConfigured === true;
  const canStepUp = state?.canStepUp !== false;
  const credentials = state?.credentials ?? [];
  const lastProtected = requirePasskey && credentials.length <= 1;

  const factsHtml = renderFactsTable([
    {
      label: "Enforcement",
      valueHtml: requirePasskey
        ? `${renderStateMark("ok", "Required")} <div class="mono small muted">${renderSettingName("REQUIRE_PASSKEY_APPROVE")}=1</div>`
        : `${renderStateMark("quiet", "Optional")} <div class="mono small muted">${renderSettingName("REQUIRE_PASSKEY_APPROVE")} is off</div>`,
    },
    { label: "Relying Party ID", valueHtml: `<span class="mono">${escapeHtml(rpId || "auto")}</span>` },
    {
      label: "This device",
      valueHtml: canStepUp
        ? `<span class="mono">Allowed to enroll and approve</span>`
        : `<span class="muted">Read/order only (not in ${renderSettingName("APPROVER_DEVICES")})</span>`,
    },
    ...(credentials.length === 0
      ? [
          {
            label: "Bootstrap secret",
            valueHtml: bootstrapConfigured
              ? `<span class="mono">Configured on server (ready for first enrollment)</span>`
              : `<span class="muted">Not set (configure ${renderSettingName("PASSKEY_BOOTSTRAP_SECRET")} on server)</span>`,
          },
        ]
      : []),
  ]);

  const warningBanner =
    requirePasskey && credentials.length === 0
      ? `<div class="pk-notice" role="status"><strong>Action needed:</strong> Passkey approval step-up is active, and zero passkeys are enrolled yet. ${
          bootstrapConfigured
            ? "Enroll your first passkey below using your one-time bootstrap secret."
            : "Set PASSKEY_BOOTSTRAP_SECRET on the Control Plane before enrolling your first passkey."
        }</div>`
      : "";

  const credTable =
    credentials.length === 0
      ? renderEmptyState("lock", "No WebAuthn passkeys enrolled yet. Enroll your phone, laptop, or security key below.")
      : `<div class="tbl-wrap mt-10"><table class="tbl tbl-cards">
          <thead><tr><th>Label</th><th>Alg</th><th>Credential ID</th><th>Uses</th><th>Last used</th><th></th></tr></thead>
          <tbody>${credentials
            .map((cred) => {
              const shortId = cred.id.length > 18 ? `${cred.id.slice(0, 14)}...` : cred.id;
              const revokeBtn = lastProtected
                ? `<button type="button" class="act-btn-quiet" disabled title="Enroll a replacement passkey before revoking your last passkey">Last key</button>`
                : `<button type="button" class="act-btn-danger" data-revoke-passkey data-id="${escapeHtml(cred.id)}" data-label="${escapeHtml(cred.label)}">Revoke</button>`;
              return `<tr>
                <td class="cell-primary"><div class="cell-entity">${renderIcon("lock", 18, "ico")}${escapeHtml(cred.label)}</div></td>
                <td data-label="Alg" class="mono small">${escapeHtml(cred.algorithm)}</td>
                <td data-label="Credential" class="mono small muted" title="${escapeHtml(cred.id)}">${escapeHtml(shortId)}</td>
                <td data-label="Uses" class="mono small">${String(cred.signCount)}</td>
                <td data-label="Last used">${cred.lastUsedAt === null ? `<span class="muted small">never</span>` : renderRelTime(cred.lastUsedAt)}</td>
                <td class="cell-actions">${revokeBtn}</td>
              </tr>`;
            })
            .join("")}</tbody>
        </table></div>`;

  const bootstrapField =
    credentials.length === 0
      ? `<div class="field"><label for="pk-bootstrap">Bootstrap secret (first passkey only)</label><input id="pk-bootstrap" type="password" autocomplete="off" placeholder="Paste PASSKEY_BOOTSTRAP_SECRET"></div>`
      : `<p class="small muted mt-0 mb-0">Adding another device requires confirmation from an already enrolled passkey.</p>`;

  const enrollLabel = credentials.length === 0 ? "Enroll First Passkey" : "Enroll Additional Passkey";

  return `<section class="panel" id="passkeys" data-passkeys-panel>
    <div class="panel-head">
      <h2 class="panel-title">${renderIcon("lock", 18, "ico")}Passkeys &amp; Approval Step-Up</h2>
      <span class="panel-count">${escapeHtml(plural(credentials.length, "passkey", "passkeys"))}</span>
    </div>
    ${factsHtml}
    ${warningBanner}
    ${credTable}
    <form id="passkey-enroll-form" class="form-grid mt-14" data-enrolled-count="${String(credentials.length)}">
      <div class="field"><label for="pk-label">Passkey label</label><input id="pk-label" type="text" placeholder="Pixel 10a, Laptop TouchID, or YubiKey"></div>
      ${bootstrapField}
      <button type="submit" class="act-btn" id="pk-enroll-btn"${canStepUp ? "" : " disabled"}>${enrollLabel}</button>
    </form>
    <div class="status-msg" role="status" id="pk-msg"></div>
  </section>`;
}

/** 6. Models & Keys (`/v2/ui/settings/models`). */
export function renderModelsKeysPageHtml(opts: ModelsKeysPageRenderOptions): string {
  const canApprove = opts.passkeyState?.canStepUp !== false;
  const approveDisabled = canApprove ? "" : " disabled";
  const nonApproverBanner = canApprove
    ? ""
    : `<div class="ws-banner-warn mb-14">Read/order-only device (not in <code>APPROVER_DEVICES</code>). Open this page on an approver device to store keys, approve model overrides, or manage passkeys.</div>`;
  const wsSlugMap = buildWorkspaceSlugMap(opts.workspaces);
  const sortedWs = opts.workspaces.toSorted((a, b) => a.slug.localeCompare(b.slug));
  const prefillFrom = opts.prefillOverride?.fromModel ?? "";
  const prefillTo = opts.prefillOverride?.toModel ?? "";
  const prefillScopeWs =
    opts.prefillOverride?.scope === "workspace" && opts.prefillOverride.workspaceSlug !== undefined && opts.prefillOverride.workspaceSlug !== null
      ? opts.prefillOverride.workspaceSlug.toLowerCase()
      : "";
  const wsOptions =
    `<option value="__global__" data-ws-id="">Global (all workspaces)</option>` +
    sortedWs
      .map((w) => `<option value="${escapeHtml(w.slug)}" data-ws-id="${escapeHtml(w.id)}">${escapeHtml(w.displayName)} (${escapeHtml(w.slug)})</option>`)
      .join("");
  const ovScopeOptions =
    `<option value="__global__" data-ws-id=""${prefillScopeWs.length === 0 ? " selected" : ""}>Global (all workspaces)</option>` +
    sortedWs
      .map((w) => {
        const sel = prefillScopeWs.length > 0 && (w.slug.toLowerCase() === prefillScopeWs || w.id.toLowerCase() === prefillScopeWs) ? " selected" : "";
        return `<option value="${escapeHtml(w.slug)}" data-ws-id="${escapeHtml(w.id)}"${sel}>${escapeHtml(w.displayName)} (${escapeHtml(w.slug)})</option>`;
      })
      .join("");

  const keysTable =
    opts.keys.length === 0
      ? renderEmptyState("key", "No API keys vaulted yet. Store a provider key to enable Djinn runs and live model discovery.")
      : `<div class="tbl-wrap"><table class="tbl tbl-cards">
          <thead><tr><th>Provider</th><th>Label</th><th>Scope</th><th>Budget</th><th>Updated</th></tr></thead>
          <tbody>${opts.keys
            .map(
              (k) => `<tr>
                <td data-label="Provider" class="mono">${escapeHtml(k.provider)}</td>
                <td data-label="Label">${escapeHtml(k.label)}</td>
                <td data-label="Scope" class="mono small">${escapeHtml(k.workspaceId === null ? "global" : (wsSlugMap.get(k.workspaceId) ?? k.workspaceId))}</td>
                <td data-label="Budget" class="mono small">${k.monthlyBudgetUsd === null ? "unset" : `$${String(k.monthlyBudgetUsd)}/mo`}</td>
                <td data-label="Updated">${renderRelTime(k.updatedAt)}</td>
              </tr>`,
            )
            .join("")}</tbody>
        </table></div>`;

  const overridesTable =
    opts.overrides.length === 0
      ? renderEmptyState("model", "No trusted model overrides configured. Neutral tiers auto-route to your vaulted providers.")
      : `<div class="tbl-wrap"><table class="tbl tbl-cards">
          <thead><tr><th>Requested</th><th>Target Model</th><th>Scope</th><th>Approved by</th><th></th></tr></thead>
          <tbody>${opts.overrides
            .map((o) => {
              const scope = o.workspaceId === null ? "global" : "workspace";
              const wsSlug = o.workspaceId === null ? "_global" : (wsSlugMap.get(o.workspaceId) ?? o.workspaceId);
              return `<tr>
                <td data-label="Requested" class="mono">${escapeHtml(o.fromModel)}</td>
                <td data-label="Target" class="mono">${escapeHtml(o.toModel)}</td>
                <td data-label="Scope" class="mono small">${escapeHtml(o.workspaceId === null ? "global" : wsSlug)}</td>
                <td data-label="Approved by" class="mono small muted">${escapeHtml(o.approvedBy)}</td>
                <td class="cell-actions"><button type="button" class="act-btn-danger" data-delete-override data-from="${escapeHtml(o.fromModel)}" data-ws="${escapeHtml(wsSlug)}" data-ws-id="${escapeHtml(o.workspaceId ?? "")}" data-scope="${scope}"${approveDisabled}>Remove</button></td>
              </tr>`;
            })
            .join("")}</tbody>
        </table></div>`;

  const mainHtml = `
    ${renderPageHead({
      title: "Models & Keys",
      iconHtml: renderIcon("model", 28, "page-title-ico"),
      headlineHtml: `${plural(opts.keys.length, "encrypted provider key", "encrypted provider keys")} and ${plural(opts.overrides.length, "trusted model override", "trusted model overrides")} stored globally on the Control Plane. <span class="quiet-tail">Secrets never leave the server vault.</span>`,
    })}
    ${nonApproverBanner}
    <div class="board">
      <div class="board-col">
        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">${renderIcon("model", 18, "ico")}Trusted Model Overrides</h2></div>
          ${overridesTable}
          <form id="override-form" class="form-grid mt-14">
            <div class="field"><label for="ov-from">From model or tier</label><input id="ov-from" type="text" value="${escapeHtml(prefillFrom)}" placeholder="balanced, fast, deep, sonnet"></div>
            <div class="field"><label for="ov-to">Target live model</label><input id="ov-to" type="text" value="${escapeHtml(prefillTo)}" placeholder="gemini-4-helium"></div>
            <div class="field"><label for="ov-scope">Scope</label><select id="ov-scope">${ovScopeOptions}</select></div>
            <button type="submit" class="act-btn"${approveDisabled}>Approve Override</button>
          </form>
          <div class="status-msg" role="status" id="ov-msg"></div>
        </section>

        <section class="panel">
          <div class="panel-head">
            <h2 class="panel-title">${renderIcon("refresh", 18, "ico")}Live Provider Catalog</h2>
            <button type="button" class="act-btn-quiet" id="refresh-models-btn">${renderIcon("refresh", 16, "ico")}Refresh live</button>
          </div>
          <div id="live-models-box"><div class="muted small">Loading live models from configured provider APIs...</div></div>
        </section>
      </div>

      <div class="board-col">
        ${renderPasskeysPanel(opts.passkeyState)}

        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">${renderIcon("key", 24, "ico")}Vaulted API Keys</h2></div>
          ${keysTable}
          <div class="form-grid mt-14">
            <div class="field">
              <label for="key-provider">Provider</label>
              <select id="key-provider">
                <option value="gemini">gemini</option>
                <option value="anthropic">anthropic</option>
                <option value="openai">openai</option>
                <option value="openrouter">openrouter</option>
                <option value="external-http">external-http (approved writes)</option>
              </select>
            </div>
            <div class="field"><label for="key-label">Label</label><input id="key-label" type="text" placeholder="default-gemini or cms-publish"></div>
            <div class="field"><label for="key-ws">Scope</label><select id="key-ws">${wsOptions}</select></div>
            <div class="field"><label for="key-budget">Monthly USD cap</label><input id="key-budget" type="number" min="1" step="1" placeholder="optional"></div>
            <div class="field"><label for="key-secret">API key or token (write-only)</label><input id="key-secret" type="password" autocomplete="off" placeholder="Paste key or Bearer/Basic token (cleared on save)"></div>
            <button type="button" class="act-btn" id="save-key-btn"${approveDisabled}>Store Encrypted Key</button>
          </div>
          <div class="status-msg" role="status" id="key-msg"></div>
        </section>

        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">${renderIcon("lock", 18, "ico")}Paired Device Tokens</h2></div>
          ${renderPairedTokensTable(opts.tokens ?? [], wsSlugMap, approveDisabled === "")}
          <div class="status-msg" role="status" id="tok-msg"></div>
        </section>

        <section class="panel">
          <div class="panel-head"><h2 class="panel-title">${renderIcon("search", 18, "ico")}Test Model Resolution</h2></div>
          <form id="resolve-form" class="form-grid">
            <div class="field"><label for="res-requested">Requested model or tier</label><input id="res-requested" type="text" value="sonnet" placeholder="sonnet, balanced, fast"></div>
            <div class="field"><label for="res-ws">Workspace</label><select id="res-ws">${wsOptions}</select></div>
            <button type="submit" class="act-btn-quiet">Test (dry-run)</button>
          </form>
          <div class="status-msg" role="status" id="res-msg"></div>
        </section>
      </div>
    </div>
  `;

  return renderShell({
    title: "Models & Keys",
    activeSection: "models",
    workspaces: opts.workspaces,
    snapshot: opts.snapshot,
    finder: opts.finder,
    passkeyConfig: toShellPasskeyConfig(opts.passkeyState),
    theme: opts.theme,
    density: opts.density,
    mainHtml,
  });
}

function renderMemoryExplorerPanel(
  workspaces: readonly WorkspaceRecord[],
  defaultWorkspaceId: string | null,
): string {
  const sorted = workspaces.toSorted((a, b) => a.slug.localeCompare(b.slug));
  const selectedId = defaultWorkspaceId ?? sorted[0]?.id ?? "";
  const options = sorted
    .map((w) => {
      const sel = w.id === selectedId || w.slug === selectedId ? " selected" : "";
      return `<option value="${escapeHtml(w.id)}"${sel}>${escapeHtml(w.displayName)} (${escapeHtml(w.slug)})</option>`;
    })
    .join("");

  return `<section class="panel">
    <div class="panel-head">
      <h2 class="panel-title">${renderIcon("memory", 18, "ico")}Read-Only Workspace SQL Explorer</h2>
      <span class="panel-count">Two-zone provenance enforced</span>
    </div>
    <div class="chip-row">
      <button type="button" class="chip" data-sql-preset="SELECT * FROM v_trusted_rulings LIMIT 20">Trusted rulings</button>
      <button type="button" class="chip" data-sql-preset="SELECT * FROM v_lit_candles LIMIT 20">Lit candles</button>
      <button type="button" class="chip" data-sql-preset="SELECT * FROM v_recent_findings LIMIT 20">Recent findings</button>
      <button type="button" class="chip" data-sql-preset="SELECT * FROM v_vigil_latest LIMIT 20">Latest vigils</button>
      <button type="button" class="chip" data-sql-preset="SELECT * FROM v_workspace_events LIMIT 25">All events</button>
    </div>
    <form id="memory-form">
      <div class="form-grid">
        <div class="field"><label for="memory-ws">Workspace</label><select id="memory-ws">${options}</select></div>
      </div>
      <div class="field mt-10">
        <label for="memory-sql">SQL (SELECT / WITH only)</label>
        <textarea id="memory-sql" class="sql-box">SELECT * FROM v_trusted_rulings LIMIT 20</textarea>
      </div>
      <div class="form-grid mt-10">
        <button type="submit" class="act-btn">Run Read-Only Query</button>
      </div>
    </form>
    <div class="status-msg" role="status" id="memory-msg"></div>
    <div class="prov-bar mt-10" id="memory-prov"><span>Select a preset or run a query to inspect two-zone provenance.</span></div>
    <div id="memory-results"></div>
  </section>`;
}

/** 7. DuckDB Memory Explorer (`/v2/ui/memory`). */
export function renderMemoryPageHtml(opts: MemoryPageRenderOptions): string {
  const mainHtml = `
    ${renderPageHead({
      title: "Memory",
      iconHtml: renderIcon("memory", 28, "page-title-ico"),
      headlineHtml: `Query workspace event history with read-only SQL. <span class="quiet-tail">Every returned row carries a trusted or untrusted provenance tag.</span>`,
    })}
    ${renderMemoryExplorerPanel(opts.workspaces, opts.defaultWorkspaceId ?? null)}
  `;

  return renderShell({
    title: "Memory",
    activeSection: "memory",
    workspaces: opts.workspaces,
    snapshot: opts.snapshot,
    finder: opts.finder,
    theme: opts.theme,
    density: opts.density,
    mainHtml,
  });
}

function renderPairedTokensTable(
  tokens: readonly ApiTokenRecord[],
  wsSlugMap: ReadonlyMap<string, string>,
  canRevoke: boolean,
): string {
  if (tokens.length === 0) {
    return renderEmptyState("lock", "No paired device tokens issued yet. Run darius pair on a workstation to pair via QR.");
  }
  const nowMs = Date.now();
  const rows = tokens
    .map((t) => {
      const scopeWs = t.workspaceId === null ? "fleet-wide" : (wsSlugMap.get(t.workspaceId) ?? t.workspaceId);
      const isRevoked = t.revokedAt !== null;
      const isExpired = !isRevoked && t.expiresAt !== undefined && t.expiresAt !== null && Date.parse(t.expiresAt) <= nowMs;
      const statusHtml = isRevoked
        ? `<span class="muted small">Revoked</span>`
        : isExpired
          ? `<span class="muted small">Expired</span>`
          : `<span class="badge-tag badge-tag-ok">Active</span>`;
      const expiryHtml =
        t.expiresAt !== undefined && t.expiresAt !== null ? renderRelTime(t.expiresAt) : `<span class="muted small">never</span>`;
      const actionHtml =
        !isRevoked && !isExpired
          ? `<button type="button" class="act-btn-danger" data-revoke-token="${escapeHtml(t.id)}" data-token-label="${escapeHtml(t.label)}" data-token-ws="${escapeHtml(t.workspaceId ?? "")}" data-hold-confirm="1000"${canRevoke ? "" : " disabled"}><span class="hold-label"><span>Hold 1s to Revoke</span></span></button>`
          : "";
      return `<tr>
        <td class="cell-primary"><div class="mono">${escapeHtml(t.label)}</div><div class="muted small mono">${escapeHtml(t.id)}</div></td>
        <td data-label="Scope" class="mono small">${escapeHtml(t.scope)} (${escapeHtml(scopeWs)})</td>
        <td data-label="Status" class="cell-state">${statusHtml}</td>
        <td data-label="Expires">${expiryHtml}</td>
        <td class="cell-actions">${actionHtml}</td>
      </tr>`;
    })
    .join("");
  return `<div class="tbl-wrap"><table class="tbl tbl-cards"><thead><tr><th>Device</th><th>Scope</th><th>Status</th><th>Expires</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function renderHandoffCard(
  handoff: ApprovalHandoffRecord,
  opts: ApprovePageRenderOptions,
  wsSlugMap: ReadonlyMap<string, string>,
  canApprove: boolean,
  requirePasskey: boolean,
  blockedNoPasskey: boolean,
  fromDirectLink: boolean,
): string {
  const actionDisabled = !canApprove || blockedNoPasskey ? " disabled" : "";
  const passkeySuffix = requirePasskey ? " with Passkey" : "";
  const nowMs = Date.now();
  const isExpired = handoff.status === "expired" || (handoff.status === "pending" && Date.parse(handoff.expiresAt) <= nowMs);
  const effectiveStatus = isExpired ? "expired" : handoff.status;
  const isPending = effectiveStatus === "pending";
  const isDone = effectiveStatus === "approved" || effectiveStatus === "claimed";
  const scopeLabel =
    handoff.workspaceId === null
      ? "Global (all workspaces)"
      : (wsSlugMap.get(handoff.workspaceId) ?? handoff.workspaceId);

  const meta = handoff.meta;
  const isStoreKey = handoff.kind === "store_key";
  const provider = isString(meta.provider) ? meta.provider : "external-http";
  const label = isString(meta.label) ? meta.label : "";
  const secretLen = isFiniteNumber(meta.secretLength) ? meta.secretLength : 0;
  const secretShaPrefix = isString(meta.secretSha256Prefix) ? meta.secretSha256Prefix : "";
  const deviceName = isString(meta.deviceName) ? meta.deviceName : handoff.requestedBy;
  const requestedScope = isString(meta.requestedScope) ? meta.requestedScope : "order";

  const existingCollision =
    isStoreKey &&
    (opts.keys ?? []).some(
      (k) =>
        k.workspaceId === handoff.workspaceId &&
        k.provider.toLowerCase() === provider.toLowerCase() &&
        k.label === label,
    );
  const shadowsGlobalKey =
    isStoreKey &&
    !existingCollision &&
    handoff.workspaceId !== null &&
    (opts.keys ?? []).some(
      (k) => k.workspaceId === null && k.provider.toLowerCase() === provider.toLowerCase(),
    );

  const facts: Array<{ readonly label: string; readonly valueHtml: string }> = [];
  if (fromDirectLink || !isPending) {
    facts.push({ label: "Verify code", valueHtml: `<strong class="handoff-code">${escapeHtml(handoff.verifyCode)}</strong>` });
  }
  facts.push({ label: "Requested by", valueHtml: `<span class="mono">${escapeHtml(handoff.requestedBy)}</span>` });

  if (isStoreKey) {
    facts.push(
      { label: "Provider", valueHtml: `<span class="mono">${escapeHtml(provider)}</span>` },
      { label: "Label", valueHtml: `<strong class="mono">${escapeHtml(label)}</strong>` },
      { label: "Scope", valueHtml: `<span class="mono">${escapeHtml(scopeLabel)}</span>` },
      {
        label: "Fingerprint",
        valueHtml: `<span class="mono">hmac:${escapeHtml(secretShaPrefix)} (${String(secretLen)} chars)</span>`,
      },
    );
  } else {
    facts.push(
      { label: "Device", valueHtml: `<strong class="mono">${escapeHtml(deviceName)}</strong>` },
      { label: "Token scope", valueHtml: `<span class="mono">${escapeHtml(requestedScope)} (read/order only, never approve)</span>` },
      { label: "Workspace scope", valueHtml: `<span class="mono">${escapeHtml(scopeLabel)}</span>` },
    );
  }

  if (isPending) {
    facts.push({ label: "Expires", valueHtml: renderRelTime(handoff.expiresAt) });
  }
  if (!isPending && handoff.resolvedBy !== null) {
    facts.push({ label: "Resolved by", valueHtml: `<span class="mono small">${escapeHtml(handoff.resolvedBy)}</span>` });
  }

  const cardCls = isDone ? "approve-card approve-card-done" : "approve-card";
  const badgeText = isDone
    ? isStoreKey
      ? "Vaulted & Active"
      : "Paired & Issued"
    : effectiveStatus === "denied"
      ? "Denied"
      : effectiveStatus === "expired"
        ? "Expired"
        : "QR Handoff";
  const badgeCls = isDone ? "badge-tag badge-tag-ok" : "badge-tag";
  const subNote = isPending
    ? "Check that the verify code matches your terminal before holding to confirm."
    : isDone
      ? "Confirmed and stored on the Control Plane."
      : effectiveStatus === "expired"
        ? "This 5-minute handoff expired. Re-run the CLI command to generate a new QR code."
        : "This request was denied.";
  const titleText = isStoreKey
    ? isDone
      ? "Credential Vaulted & Active"
      : "Confirm Vault Credential"
    : isDone
      ? "Device Paired"
      : "Pair Device & Issue Token";
  const titleIcon = isDone ? renderIcon("ok", 24, "ico") : renderIcon(isStoreKey ? "key" : "lock", 24, "ico");
  const replaceWarn =
    isPending && isStoreKey && existingCollision
      ? `<div class="ws-banner-warn mb-14">A credential for <code>${escapeHtml(provider)}/${escapeHtml(label)}</code> already exists in this scope. Approving replaces its secret.</div>`
      : isPending && isStoreKey && shadowsGlobalKey
        ? `<div class="ws-banner-warn mb-14">A global key for <code>${escapeHtml(provider)}</code> already exists. This workspace key will shadow it for <code>${escapeHtml(scopeLabel)}</code>.</div>`
        : "";
  const confirmLabel = isStoreKey
    ? `Hold 1s to Approve & Store${passkeySuffix}`
    : `Hold 1s to Pair Device${passkeySuffix}`;
  const inboxVerifyInput =
    isPending && !fromDirectLink
      ? `<div class="field mb-14"><label for="hv-${escapeHtml(handoff.id)}">Verify code (6 characters)</label><input id="hv-${escapeHtml(handoff.id)}" class="code-input" type="text" name="verifyCode" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="10" placeholder="Code from your terminal"${actionDisabled}></div>`
      : "";
  const boxVerifyAttr = fromDirectLink
    ? ` data-code="${escapeHtml(handoff.verifyCode)}"`
    : ` data-require-verify="1"`;

  const controlsHtml = isPending
    ? `<div class="mt-14" data-handoff-box data-id="${escapeHtml(handoff.id)}" data-kind="${escapeHtml(handoff.kind)}" data-ws="${escapeHtml(handoff.workspaceId ?? "")}"${boxVerifyAttr}>
        ${inboxVerifyInput}
        <div class="approve-actions">
          <button type="button" class="act-btn-confirm approve-btn-primary" data-handoff-decision="approved" data-hold-confirm="1000"${actionDisabled}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>${confirmLabel}</span></span></button>
          <button type="button" class="act-btn-danger" data-handoff-decision="denied"${actionDisabled}>Deny${passkeySuffix}</button>
        </div>
        <div class="approve-hint">Press and hold for 1 second to confirm. Your terminal completes automatically.</div>
        <div class="status-msg" role="status" data-msg></div>
      </div>`
    : `<div class="approve-actions">
        <a class="act-btn-quiet" href="/v2/ui/approve">Approvals Inbox</a>
        ${isStoreKey ? `<a class="act-btn-quiet" href="/v2/ui/settings/models">Open Models &amp; Keys</a>` : ""}
      </div>`;

  return `<section class="${cardCls}" data-approve-prefill="handoff" data-approve-state="${isPending ? "pending" : "active"}">
    <div class="approve-card-head"><span class="${badgeCls}">${badgeText}</span><span class="muted small">${escapeHtml(subNote)}</span></div>
    <h2 class="approve-card-title">${titleIcon}${titleText}</h2>
    ${replaceWarn}
    ${renderFactsTable(facts)}
    ${controlsHtml}
  </section>`;
}

function renderApprovePrefillCard(
  opts: ApprovePageRenderOptions,
  wsSlugMap: ReadonlyMap<string, string>,
  canApprove: boolean,
  requirePasskey: boolean,
  blockedNoPasskey: boolean,
): string {
  const prefill = opts.prefill;
  if (prefill === undefined) return "";

  const actionDisabled = !canApprove || blockedNoPasskey ? " disabled" : "";
  const passkeySuffix = requirePasskey ? " with Passkey" : "";
  const prefillTag = `<div class="approve-card-head"><span class="badge-tag">Pre-filled from link</span><span class="muted small">Review before confirming. Nothing changes until you confirm.</span></div>`;
  const sortedWs = opts.workspaces.toSorted((a, b) => a.slug.localeCompare(b.slug));

  if (prefill.kind === "invalid") {
    return `<section class="approve-card" data-approve-prefill="invalid">
      ${prefillTag}
      <h2 class="approve-card-title">Invalid approval link</h2>
      <p class="small muted mt-0 mb-0">${escapeHtml(prefill.reason)}</p>
    </section>`;
  }

  if (prefill.kind === "model-override") {
    const matchedWs =
      prefill.scope === "workspace" && prefill.workspaceSlug !== null
        ? sortedWs.find((w) => w.slug.toLowerCase() === prefill.workspaceSlug?.toLowerCase() || w.id === prefill.workspaceSlug) ?? null
        : null;
    const effectiveTargetWs = prefill.scope === "global" ? null : matchedWs;
    const targetWsId = effectiveTargetWs === null ? null : effectiveTargetWs.id;
    const fromLower = prefill.fromModel.trim().toLowerCase();
    const existing = opts.overrides.find(
      (o) => o.workspaceId === targetWsId && o.fromModel.trim().toLowerCase() === fromLower,
    );
    const alreadyActive =
      existing !== undefined && existing.toModel.trim().toLowerCase() === prefill.toModel.trim().toLowerCase();
    const missingWsWarn =
      prefill.scope === "workspace" && prefill.workspaceSlug !== null && effectiveTargetWs === null
        ? `<div class="ws-banner-warn mb-14">Workspace <code>${escapeHtml(prefill.workspaceSlug)}</code> is not registered yet. Pick an existing scope below or adopt the workspace first.</div>`
        : "";
    const scopeOptions =
      `<option value="__global__" data-ws-id=""${effectiveTargetWs === null ? " selected" : ""}>Global (all workspaces)</option>` +
      sortedWs
        .map((w) => {
          const sel = effectiveTargetWs !== null && effectiveTargetWs.id === w.id ? " selected" : "";
          return `<option value="${escapeHtml(w.slug)}" data-ws-id="${escapeHtml(w.id)}"${sel}>${escapeHtml(w.displayName)} (${escapeHtml(w.slug)})</option>`;
        })
        .join("");
    if (alreadyActive && existing !== undefined) {
      const activeFactsHtml = renderFactsTable([
        {
          label: "Scope",
          valueHtml:
            effectiveTargetWs === null
              ? `<span class="mono">Global (all workspaces)</span>`
              : `<span class="mono">${escapeHtml(effectiveTargetWs.displayName)} (${escapeHtml(effectiveTargetWs.slug)})</span>`,
        },
        { label: "From model / tier", valueHtml: `<span class="mono">${escapeHtml(existing.fromModel)}</span>` },
        { label: "Active target model", valueHtml: `<strong class="mono">${escapeHtml(existing.toModel)}</strong>` },
        { label: "Approved by", valueHtml: `<span class="mono small">${escapeHtml(existing.approvedBy)}</span>` },
        { label: "Updated", valueHtml: renderRelTime(existing.updatedAt) },
      ]);
      return `<section class="approve-card approve-card-done" data-approve-prefill="model-override" data-approve-state="active">
        <div class="approve-card-head"><span class="badge-tag badge-tag-ok">Confirmed &amp; Active</span><span class="muted small">Stored on the Control Plane. No further action needed.</span></div>
        <h2 class="approve-card-title">${renderIcon("ok", 24, "ico")}Model Override Active</h2>
        ${activeFactsHtml}
        <div class="approve-actions">
          <a class="act-btn-quiet" href="/v2/ui/settings/models">Open Models &amp; Keys</a>
          <a class="act-btn-quiet" href="/v2/ui/approve">Approvals Inbox</a>
        </div>
        <details class="fold mt-14">
          <summary>Change this override</summary>
          <form class="fold-body form-grid" data-approve-override-form>
            <div class="field"><label for="ap-ov-from">From model or tier</label><input id="ap-ov-from" name="fromModel" type="text" required value="${escapeHtml(prefill.fromModel)}" placeholder="balanced, fast, deep, sonnet"></div>
            <div class="field"><label for="ap-ov-to">Target live model</label><input id="ap-ov-to" name="toModel" type="text" required value="${escapeHtml(prefill.toModel)}" placeholder="gemini-4-helium"></div>
            <div class="field"><label for="ap-ov-scope">Scope</label><select id="ap-ov-scope" name="scope">${scopeOptions}</select></div>
            <button type="submit" class="act-btn-confirm approve-btn-primary" data-hold-confirm="1000"${actionDisabled}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>Hold 1s to Update Override${passkeySuffix}</span></span></button>
            <div class="status-msg" role="status" data-msg></div>
          </form>
        </details>
      </section>`;
    }
    const factsHtml = renderFactsTable([
      {
        label: "Scope",
        valueHtml:
          effectiveTargetWs === null
            ? `<span class="mono">Global (all workspaces)</span>`
            : `<span class="mono">${escapeHtml(effectiveTargetWs.displayName)} (${escapeHtml(effectiveTargetWs.slug)})</span>`,
      },
      { label: "From model / tier", valueHtml: `<span class="mono">${escapeHtml(prefill.fromModel || "(required)")}</span>` },
      {
        label: "Current mapping",
        valueHtml:
          existing === undefined
            ? `<span class="muted">none (auto-route)</span>`
            : `<span class="mono">${escapeHtml(existing.toModel)}</span> <span class="muted small">(by ${escapeHtml(existing.approvedBy)})</span>`,
      },
      {
        label: "New target model",
        valueHtml: `<strong class="mono">${escapeHtml(prefill.toModel || "(required)")}</strong>`,
      },
    ]);
    const editOpen = prefill.fromModel.length === 0 || prefill.toModel.length === 0 ? " open" : "";
    return `<section class="approve-card" data-approve-prefill="model-override" data-approve-state="pending">
      ${prefillTag}
      <h2 class="approve-card-title">${renderIcon("model", 24, "ico")}Confirm Model Override</h2>
      ${missingWsWarn}
      ${factsHtml}
      <form class="mt-14" data-approve-override-form>
        <div class="approve-actions">
          <button type="submit" class="act-btn-confirm approve-btn-primary" data-hold-confirm="1000"${actionDisabled}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>Hold 1s to Confirm Model Override${passkeySuffix}</span></span></button>
          <a class="act-btn-quiet" href="/v2/ui/settings/models">Open Models &amp; Keys</a>
        </div>
        <div class="approve-hint">Press and hold for 1 second to apply.</div>
        <div class="status-msg" role="status" data-msg></div>
        <details class="fold mt-14"${editOpen}>
          <summary>Edit values before confirming</summary>
          <div class="fold-body form-grid">
            <div class="field"><label for="ap-ov-from">From model or tier</label><input id="ap-ov-from" name="fromModel" type="text" required value="${escapeHtml(prefill.fromModel)}" placeholder="balanced, fast, deep, sonnet"></div>
            <div class="field"><label for="ap-ov-to">Target live model</label><input id="ap-ov-to" name="toModel" type="text" required value="${escapeHtml(prefill.toModel)}" placeholder="gemini-4-helium"></div>
            <div class="field"><label for="ap-ov-scope">Scope</label><select id="ap-ov-scope" name="scope">${scopeOptions}</select></div>
          </div>
        </details>
      </form>
    </section>`;
  }

  if (prefill.kind === "delete-model-override") {
    const matchedWs =
      prefill.scope === "workspace" && prefill.workspaceSlug !== null
        ? sortedWs.find((w) => w.slug.toLowerCase() === prefill.workspaceSlug?.toLowerCase() || w.id === prefill.workspaceSlug) ?? null
        : null;
    const effectiveTargetWs = prefill.scope === "global" ? null : matchedWs;
    const targetWsId = effectiveTargetWs === null ? null : effectiveTargetWs.id;
    const fromLower = prefill.fromModel.trim().toLowerCase();
    const existing = opts.overrides.find(
      (o) => o.workspaceId === targetWsId && o.fromModel.trim().toLowerCase() === fromLower,
    );
    const scopeLabel =
      effectiveTargetWs === null
        ? "Global (all workspaces)"
        : `${effectiveTargetWs.displayName} (${effectiveTargetWs.slug})`;
    if (existing === undefined) {
      return `<section class="approve-card approve-card-done" data-approve-prefill="delete-model-override" data-approve-state="active">
        <div class="approve-card-head"><span class="badge-tag badge-tag-ok">Removed</span><span class="muted small">No override is set for this model.</span></div>
        <h2 class="approve-card-title">${renderIcon("ok", 24, "ico")}Model Override Removed</h2>
        <p class="small mt-0">No override for <strong class="mono">${escapeHtml(prefill.fromModel)}</strong> in <span class="mono">${escapeHtml(scopeLabel)}</span>.</p>
        <div class="approve-actions">
          <a class="act-btn-quiet" href="/v2/ui/settings/models">Open Models &amp; Keys</a>
          <a class="act-btn-quiet" href="/v2/ui/approve">Approvals Inbox</a>
        </div>
      </section>`;
    }
    const factsHtml = renderFactsTable([
      { label: "Scope", valueHtml: `<span class="mono">${escapeHtml(scopeLabel)}</span>` },
      { label: "From model / tier", valueHtml: `<span class="mono">${escapeHtml(prefill.fromModel)}</span>` },
      { label: "Current mapping", valueHtml: `<span class="mono">${escapeHtml(existing.toModel)}</span>` },
    ]);
    const deleteWsSlug = effectiveTargetWs === null ? "_global" : effectiveTargetWs.slug;
    const deleteScope = effectiveTargetWs === null ? "global" : "workspace";
    return `<section class="approve-card" data-approve-prefill="delete-model-override" data-approve-state="pending">
      ${prefillTag}
      <h2 class="approve-card-title">${renderIcon("model", 24, "ico")}Remove Model Override</h2>
      ${factsHtml}
      <form class="mt-14" data-approve-delete-override-form data-from="${escapeHtml(fromLower)}" data-ws="${escapeHtml(deleteWsSlug)}" data-ws-id="${escapeHtml(targetWsId ?? "")}" data-scope="${deleteScope}">
        <div class="approve-actions">
          <button type="submit" class="act-btn-danger approve-btn-primary" data-hold-confirm="1000"${actionDisabled}><span class="hold-label"><span>Hold 1s to Remove Model Override${passkeySuffix}</span></span></button>
          <a class="act-btn-quiet" href="/v2/ui/settings/models">Open Models &amp; Keys</a>
        </div>
        <div class="approve-hint">Press and hold for 1 second to remove.</div>
        <div class="status-msg" role="status" data-msg></div>
      </form>
    </section>`;
  }

  if (prefill.kind === "adopt-workspace") {
    const existingWs = opts.workspaces.find((w) => w.slug.toLowerCase() === prefill.slug.toLowerCase()) ?? null;
    if (existingWs !== null) {
      return `<section class="approve-card approve-card-done" data-approve-prefill="adopt-workspace" data-approve-state="active">
        <div class="approve-card-head"><span class="badge-tag badge-tag-ok">Registered</span><span class="muted small">Stored on the Control Plane.</span></div>
        <h2 class="approve-card-title">${renderIcon("ok", 24, "ico")}Workspace Already Registered</h2>
        <p class="small mt-0">Workspace <strong class="mono">${escapeHtml(existingWs.slug)}</strong> (${escapeHtml(existingWs.displayName)}) is active on the Control Plane.</p>
        <div class="approve-actions">
          <a class="act-btn-confirm approve-btn-primary" href="/v2/ui/w/${encodeURIComponent(existingWs.slug)}">Open ${escapeHtml(existingWs.displayName)}</a>
          <a class="act-btn-quiet" href="/v2/ui/approve">Approvals Inbox</a>
        </div>
      </section>`;
    }
    const slugErr = prefill.slug.length > 0 ? workspaceSlugProblem(prefill.slug) : "Slug is required.";
    const matchingWorkers = opts.workers
      .filter((w) => (w.repos ?? []).some((r) => r.trim().toLowerCase() === prefill.slug.toLowerCase()))
      .map((w) => w.name);
    const factsHtml = renderFactsTable([
      { label: "Slug", valueHtml: `<strong class="mono">${escapeHtml(prefill.slug || "(required)")}</strong>` },
      { label: "Display name", valueHtml: escapeHtml(prefill.displayName || prefill.slug || "(required)") },
      { label: "Isolation", valueHtml: `<span class="mono">${escapeHtml(prefill.defaultIsolation)}</span>` },
      { label: "Daily spend cap", valueHtml: `<span class="mono">$${String(prefill.dailySpendCap)}/day</span>` },
      {
        label: "Worker discovery",
        valueHtml:
          matchingWorkers.length > 0
            ? `<span class="mono">${escapeHtml(matchingWorkers.join(", "))}</span>`
            : `<span class="muted">Manual adoption (not advertised by an online worker yet)</span>`,
      },
    ]);
    const editOpen = slugErr !== null ? " open" : "";
    return `<section class="approve-card" data-approve-prefill="adopt-workspace" data-approve-state="pending">
      ${prefillTag}
      <h2 class="approve-card-title">${renderIcon("workspace", 24, "ico")}Confirm &amp; Adopt Workspace</h2>
      ${slugErr !== null ? `<div class="ws-banner-warn mb-14">${escapeHtml(slugErr)}</div>` : ""}
      ${factsHtml}
      <form class="mt-14" data-approve-adopt-form>
        <div class="approve-actions">
          <button type="submit" class="act-btn-confirm approve-btn-primary" data-hold-confirm="1000"${actionDisabled}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>Hold 1s to Adopt Workspace${passkeySuffix}</span></span></button>
          <a class="act-btn-quiet" href="/v2/ui">Fleet Overview</a>
        </div>
        <div class="approve-hint">Press and hold for 1 second to adopt.</div>
        <div class="status-msg" role="status" data-msg></div>
        <details class="fold mt-14"${editOpen}>
          <summary>Edit values before confirming</summary>
          <div class="fold-body ws-create-grid">
            <label class="ws-field"><span class="muted small">Slug</span><input type="text" name="slug" required maxlength="64" pattern="[a-z0-9][a-z0-9._-]*" value="${escapeHtml(prefill.slug)}" placeholder="my-project" /></label>
            <label class="ws-field"><span class="muted small">Display name</span><input type="text" name="displayName" required maxlength="120" value="${escapeHtml(prefill.displayName)}" placeholder="My Project" /></label>
            <label class="ws-field"><span class="muted small">Isolation</span><select name="defaultIsolation"><option value="container"${prefill.defaultIsolation === "container" ? " selected" : ""}>container</option><option value="microvm"${prefill.defaultIsolation === "microvm" ? " selected" : ""}>microvm</option></select></label>
            <label class="ws-field"><span class="muted small">Daily spend cap USD</span><input type="number" name="dailySpendCap" min="0" step="0.5" value="${escapeHtml(String(prefill.dailySpendCap))}" /></label>
            <label class="ws-field"><span class="muted small">Emoji icon (optional)</span><input type="text" name="iconValue" maxlength="16" value="${escapeHtml(prefill.iconValue ?? "")}" /></label>
          </div>
        </details>
      </form>
    </section>`;
  }

  if (prefill.kind === "candle") {
    const matchedWs =
      opts.workspaces.find((w) => w.slug.toLowerCase() === prefill.workspace.toLowerCase() || w.id === prefill.workspace) ?? null;
    const candle =
      opts.candles.find(
        (c) =>
          c.key === prefill.key &&
          (c.workspaceId === prefill.workspace ||
            (matchedWs !== null && (c.workspaceId === matchedWs.id || c.workspaceId === matchedWs.slug))),
      ) ?? null;
    if (candle === null) {
      return `<section class="approve-card" data-approve-prefill="candle">
        ${prefillTag}
        <h2 class="approve-card-title">Candle Not Found</h2>
        <p class="small muted mt-0 mb-0">No Candle matched key <code class="mono">${escapeHtml(prefill.key)}</code> in workspace <code class="mono">${escapeHtml(prefill.workspace)}</code>.</p>
      </section>`;
    }
    const slug = wsSlugMap.get(candle.workspaceId) ?? candle.workspaceId;
    if (candle.state !== "lit") {
      const doneFactsHtml = renderFactsTable([
        { label: "Workspace", valueHtml: `<span class="mono">${escapeHtml(slug)}</span>` },
        { label: "Key", valueHtml: `<span class="mono">${escapeHtml(candle.key)}</span>` },
        { label: "State", valueHtml: renderStateMark(candle.state) },
        ...(candle.answerText !== null ? [{ label: "Ruling", valueHtml: escapeHtml(candle.answerText) }] : []),
        { label: "Updated", valueHtml: renderRelTime(candle.updatedAt) },
      ]);
      return `<section class="approve-card approve-card-done" data-approve-prefill="candle" data-approve-state="active">
        <div class="approve-card-head"><span class="badge-tag badge-tag-ok">Resolved</span><span class="muted small">Candle ruling stored on the Control Plane.</span></div>
        <h2 class="approve-card-title">${renderIcon("ok", 24, "ico")}${escapeHtml(candle.title)}</h2>
        ${doneFactsHtml}
        <div class="approve-actions">
          <a class="act-btn-quiet" href="/v2/ui/w/${encodeURIComponent(slug)}?tab=candles">Workspace Candles</a>
          <a class="act-btn-quiet" href="/v2/ui/approve">Approvals Inbox</a>
        </div>
      </section>`;
    }
    const factsHtml = renderFactsTable([
      { label: "Workspace", valueHtml: `<span class="mono">${escapeHtml(slug)}</span>` },
      { label: "Key", valueHtml: `<span class="mono">${escapeHtml(candle.key)}</span>` },
      { label: "State", valueHtml: renderStateMark(candle.state) },
      { label: "Severity", valueHtml: `<span class="mono">${escapeHtml(candle.severity)}</span>` },
    ]);
    const decisionLabels = {
      answer: "Hold 1s to Confirm Answer",
      accept: "Hold 1s to Confirm Accept",
      out: "Hold 1s to Put Candle Out",
    };
    return `<section class="approve-card" data-approve-prefill="candle" data-approve-state="pending">
      ${prefillTag}
      <h2 class="approve-card-title mo-flame">${renderIcon("candle", 24, "ico")}${escapeHtml(candle.title)}</h2>
      ${factsHtml}
      <div class="approve-body-box">${escapeHtml(candle.body)}</div>
      <form class="form-grid mt-14" data-approve-candle-form data-ws="${escapeHtml(candle.workspaceId)}" data-key="${escapeHtml(candle.key)}">
        <div class="field">
          <label for="ap-candle-decision">Ruling</label>
          <select id="ap-candle-decision" name="decision"${actionDisabled}>
            <option value="answer"${prefill.decision === "answer" ? " selected" : ""}>Answer (record ruling note)</option>
            <option value="accept"${prefill.decision === "accept" ? " selected" : ""}>Accept (acknowledge)</option>
            <option value="out"${prefill.decision === "out" ? " selected" : ""}>Put out (close)</option>
          </select>
        </div>
        <div class="field">
          <label for="ap-candle-note">Ruling note</label>
          <input id="ap-candle-note" name="note" type="text" value="${escapeHtml(prefill.note)}" placeholder="Write a trusted operator ruling..."${actionDisabled}>
        </div>
        <div class="approve-actions">
          <button type="submit" class="act-btn-confirm approve-btn-primary" data-hold-confirm="1000"${actionDisabled}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>${decisionLabels[prefill.decision]}${passkeySuffix}</span></span></button>
          <a class="act-btn-quiet" href="/v2/ui/w/${encodeURIComponent(slug)}?tab=candles">Workspace Candles</a>
        </div>
        <div class="approve-hint">Press and hold for 1 second to confirm ruling.</div>
        <div class="status-msg" role="status" data-msg></div>
      </form>
    </section>`;
  }

  if (prefill.kind === "store-key") {
    const matchedWs =
      prefill.scope === "workspace" && prefill.workspaceSlug !== null
        ? sortedWs.find((w) => w.slug.toLowerCase() === prefill.workspaceSlug?.toLowerCase() || w.id === prefill.workspaceSlug) ?? null
        : null;
    const effectiveTargetWs = prefill.scope === "global" ? null : matchedWs;
    const targetWsId = effectiveTargetWs === null ? null : effectiveTargetWs.id;
    const providerClean = prefill.provider.trim().toLowerCase() || "external-http";
    const labelClean = prefill.label.trim();
    const existingKey = (opts.keys ?? []).find(
      (k) =>
        k.workspaceId === targetWsId &&
        k.provider.trim().toLowerCase() === providerClean &&
        k.label.trim() === labelClean,
    );
    const missingWsWarn =
      prefill.scope === "workspace" && prefill.workspaceSlug !== null && effectiveTargetWs === null
        ? `<div class="ws-banner-warn mb-14">Workspace <code>${escapeHtml(prefill.workspaceSlug)}</code> is not registered yet. Pick an existing scope below or adopt the workspace first.</div>`
        : "";
    const scopeOptions =
      `<option value="__global__" data-ws-id=""${effectiveTargetWs === null ? " selected" : ""}>Global (all workspaces)</option>` +
      sortedWs
        .map((w) => {
          const sel = effectiveTargetWs !== null && effectiveTargetWs.id === w.id ? " selected" : "";
          return `<option value="${escapeHtml(w.slug)}" data-ws-id="${escapeHtml(w.id)}"${sel}>${escapeHtml(w.displayName)} (${escapeHtml(w.slug)})</option>`;
        })
        .join("");
    const knownProviders = ["external-http", "gemini", "anthropic", "openai", "openrouter"];
    const providerChoices = knownProviders.includes(providerClean)
      ? knownProviders
      : [providerClean, ...knownProviders];
    const providerOptions = providerChoices
      .map((p) => {
        const sel = p === providerClean ? " selected" : "";
        const text = p === "external-http" ? "external-http (approved writes)" : p;
        return `<option value="${escapeHtml(p)}"${sel}>${escapeHtml(text)}</option>`;
      })
      .join("");
    const scopeLabel =
      effectiveTargetWs === null
        ? "Global (all workspaces)"
        : `${effectiveTargetWs.displayName} (${effectiveTargetWs.slug})`;
    const budgetVal = prefill.monthlyBudgetUsd === null ? "" : String(prefill.monthlyBudgetUsd);

    if (existingKey !== undefined) {
      const doneFactsHtml = renderFactsTable([
        { label: "Provider", valueHtml: `<span class="mono">${escapeHtml(existingKey.provider)}</span>` },
        { label: "Label", valueHtml: `<strong class="mono">${escapeHtml(existingKey.label)}</strong>` },
        { label: "Scope", valueHtml: `<span class="mono">${escapeHtml(scopeLabel)}</span>` },
        { label: "Updated", valueHtml: renderRelTime(existingKey.updatedAt) },
      ]);
      return `<section class="approve-card approve-card-done" data-approve-prefill="store-key" data-approve-state="active">
        <div class="approve-card-head"><span class="badge-tag badge-tag-ok">Vaulted &amp; Active</span><span class="muted small">Encrypted at rest on Bay. Secrets never enter sandboxes.</span></div>
        <h2 class="approve-card-title">${renderIcon("ok", 24, "ico")}Credential Vaulted &amp; Active</h2>
        ${doneFactsHtml}
        <div class="approve-actions">
          <a class="act-btn-quiet" href="/v2/ui/settings/models">Open Models &amp; Keys</a>
          <a class="act-btn-quiet" href="/v2/ui/approve">Approvals Inbox</a>
        </div>
        <details class="fold mt-14">
          <summary>Rotate or replace secret</summary>
          <form class="fold-body form-grid" data-approve-key-form>
            <div class="field"><label for="ap-key-provider">Provider</label><select id="ap-key-provider" name="provider">${providerOptions}</select></div>
            <div class="field"><label for="ap-key-label">Label</label><input id="ap-key-label" name="label" type="text" required value="${escapeHtml(labelClean)}"></div>
            <div class="field"><label for="ap-key-scope">Scope</label><select id="ap-key-scope" name="scope">${scopeOptions}</select></div>
            <div class="field"><label for="ap-key-budget">Monthly USD cap (optional)</label><input id="ap-key-budget" name="monthlyBudgetUsd" type="number" min="1" step="1" value="${escapeHtml(budgetVal)}" placeholder="optional"></div>
            <div class="field"><label for="ap-key-secret">New secret (write-only)</label><input id="ap-key-secret" name="secret" type="password" autocomplete="off" required placeholder="Paste new token (cleared on save)"></div>
            <button type="submit" class="act-btn-confirm approve-btn-primary" data-hold-confirm="1000"${actionDisabled}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>Hold 1s to Rotate Credential${passkeySuffix}</span></span></button>
            <div class="status-msg" role="status" data-msg></div>
          </form>
        </details>
      </section>`;
    }

    const factsHtml = renderFactsTable([
      { label: "Provider", valueHtml: `<span class="mono">${escapeHtml(providerClean)}</span>` },
      { label: "Label", valueHtml: `<strong class="mono">${escapeHtml(labelClean || "(required)")}</strong>` },
      { label: "Scope", valueHtml: `<span class="mono">${escapeHtml(scopeLabel)}</span>` },
    ]);
    const editOpen = labelClean.length === 0 ? " open" : "";
    return `<section class="approve-card" data-approve-prefill="store-key" data-approve-state="pending">
      ${prefillTag}
      <h2 class="approve-card-title">${renderIcon("key", 24, "ico")}Store Encrypted Credential</h2>
      ${missingWsWarn}
      ${factsHtml}
      <form class="form-grid mt-14" data-approve-key-form>
        <div class="field">
          <label for="ap-key-secret">Secret token (write-only, never put in URL)</label>
          <input id="ap-key-secret" name="secret" type="password" autocomplete="off" required placeholder="Paste token (bare tokens send as Bearer; prefix Basic ... if needed)"${actionDisabled}>
        </div>
        <div class="approve-actions">
          <button type="submit" class="act-btn-confirm approve-btn-primary" data-hold-confirm="1000"${actionDisabled}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>Hold 1s to Store Credential${passkeySuffix}</span></span></button>
          <a class="act-btn-quiet" href="/v2/ui/settings/models">Open Models &amp; Keys</a>
        </div>
        <div class="approve-hint">Encrypted with AES-256-GCM on Bay. Press and hold for 1 second to save.</div>
        <div class="status-msg" role="status" data-msg></div>
        <details class="fold mt-14"${editOpen}>
          <summary>Edit provider, label, or scope</summary>
          <div class="fold-body form-grid">
            <div class="field"><label for="ap-key-provider">Provider</label><select id="ap-key-provider" name="provider">${providerOptions}</select></div>
            <div class="field"><label for="ap-key-label">Label</label><input id="ap-key-label" name="label" type="text" required value="${escapeHtml(labelClean)}" placeholder="cms-publish"></div>
            <div class="field"><label for="ap-key-scope">Scope</label><select id="ap-key-scope" name="scope">${scopeOptions}</select></div>
            <div class="field"><label for="ap-key-budget">Monthly USD cap (optional)</label><input id="ap-key-budget" name="monthlyBudgetUsd" type="number" min="1" step="1" value="${escapeHtml(budgetVal)}" placeholder="optional"></div>
          </div>
        </details>
      </form>
    </section>`;
  }

  if (prefill.kind === "handoff") {
    const matchedHandoff = (opts.handoffs ?? []).find((h) => h.id === prefill.handoffId) ?? null;
    if (matchedHandoff === null) {
      return `<section class="approve-card" data-approve-prefill="handoff">
        ${prefillTag}
        <h2 class="approve-card-title">Handoff Not Found</h2>
        <p class="small muted mt-0 mb-0">No QR handoff matched ID <code class="mono">${escapeHtml(prefill.handoffId)}</code>. It may have expired; re-run your CLI command for a fresh code.</p>
      </section>`;
    }
    return renderHandoffCard(matchedHandoff, opts, wsSlugMap, canApprove, requirePasskey, blockedNoPasskey, true);
  }

  // prefill.kind === "approval"
  const matchedApproval = opts.approvals.find((a) => a.id === prefill.approvalId) ?? null;
  if (matchedApproval === null) {
    return `<section class="approve-card" data-approve-prefill="approval">
      ${prefillTag}
      <h2 class="approve-card-title">Approval Not Found</h2>
      <p class="small muted mt-0 mb-0">No capability approval matched ID <code class="mono">${escapeHtml(prefill.approvalId)}</code>.</p>
    </section>`;
  }
  const slug = wsSlugMap.get(matchedApproval.workspaceId) ?? matchedApproval.workspaceId;
  const payloadSha = matchedApproval.payloadSha256 ?? "";
  const isPending = matchedApproval.status === "pending";
  const isApproved = matchedApproval.status === "approved";
  const factsHtml = renderFactsTable([
    { label: "Workspace", valueHtml: `<span class="mono">${escapeHtml(slug)}</span>` },
    { label: "Capability", valueHtml: `<span class="mono">${escapeHtml(matchedApproval.capability)}</span>` },
    { label: "Status", valueHtml: renderStateMark(matchedApproval.status) },
    ...(matchedApproval.method !== undefined && matchedApproval.method !== null && matchedApproval.targetUrl !== undefined && matchedApproval.targetUrl !== null
      ? [{ label: "Target", valueHtml: `<span class="mono">${escapeHtml(matchedApproval.method)} ${escapeHtml(matchedApproval.targetUrl)}</span>` }]
      : []),
    ...(payloadSha.length > 0 ? [{ label: "Payload SHA-256", valueHtml: `<span class="mono small">${escapeHtml(payloadSha.slice(0, 24))}...</span>` }] : []),
    ...(!isPending && matchedApproval.resolvedBy !== null
      ? [{ label: "Resolved by", valueHtml: `<span class="mono small">${escapeHtml(matchedApproval.resolvedBy)}</span>` }]
      : []),
  ]);
  const isExpired = matchedApproval.status === "expired";
  const cardCls = isApproved ? "approve-card approve-card-done" : "approve-card";
  const statusTagLabel = isApproved ? "Approved" : isExpired ? "Expired" : "Resolved";
  const headHtml = isPending
    ? prefillTag
    : `<div class="approve-card-head"><span class="badge-tag${isApproved ? " badge-tag-ok" : ""}">${statusTagLabel}</span><span class="muted small">Decision stored on the Control Plane.</span></div>`;
  return `<section class="${cardCls}" data-approve-prefill="approval" data-approve-state="${isPending ? "pending" : "active"}">
    ${headHtml}
    <h2 class="approve-card-title">${renderIcon(isApproved ? "ok" : "approval", 24, "ico")}Capability Approval</h2>
    ${factsHtml}
    <div class="approve-body-box">${escapeHtml(matchedApproval.summary)}</div>
    ${
      isPending
        ? `<div class="form-grid mt-14" data-approval-box data-id="${escapeHtml(matchedApproval.id)}" data-ws="${escapeHtml(matchedApproval.workspaceId)}" data-payload-sha="${escapeHtml(payloadSha)}">
            <div class="field"><label for="ap-cap-note">Optional decision note</label><input id="ap-cap-note" type="text" name="note" value="${escapeHtml(prefill.note)}" placeholder="Optional note for this decision..."></div>
            <div class="approve-actions">
              <button type="button" class="act-btn-confirm approve-btn-primary" data-approval-decision="approved" data-hold-confirm="1000"${actionDisabled}><span class="hold-label">${renderIcon("ok", 20, "ico")}<span>Hold 1s to Approve${passkeySuffix}</span></span></button>
              <button type="button" class="act-btn-danger" data-approval-decision="denied">Deny${canApprove ? passkeySuffix : ""}</button>
            </div>
            <div class="approve-hint">Press and hold Approve for 1 second to confirm.</div>
            <div class="status-msg" role="status" data-msg></div>
          </div>`
        : `<p class="small muted mt-14 mb-0">Resolved (${escapeHtml(matchedApproval.status)})${matchedApproval.resolutionNote !== null ? `: ${escapeHtml(matchedApproval.resolutionNote)}` : "."}</p>
           <div class="approve-actions"><a class="act-btn-quiet" href="/v2/ui/approve">Approvals Inbox</a></div>`
    }
  </section>`;
}

function queueGroup(label: string, icon: "key" | "approval" | "candle", cards: readonly string[]): string {
  if (cards.length === 0) return "";
  return `${renderSectHead(`${label} (${String(cards.length)})`, icon)}<div class="att-list">${cards.join("")}</div>`;
}

/** 8. Phone-first Approvals & Pre-filled Confirmation (`/v2/ui/approve`). */
export function renderApprovePageHtml(opts: ApprovePageRenderOptions): string {
  const wsSlugMap = buildWorkspaceSlugMap(opts.workspaces);
  const requirePasskey = opts.passkeyState?.requirePasskeyForApprove === true;
  const credCount = opts.passkeyState?.credentials.length ?? 0;
  const canApprove = opts.passkeyState?.canStepUp !== false;
  const blockedNoPasskey = requirePasskey && credCount === 0;

  let deviceBanner = "";
  if (blockedNoPasskey) {
    deviceBanner = `<div class="ws-banner-warn mb-14">Passkey step-up is enabled with 0 enrolled passkeys. <a href="/v2/ui/settings/models#passkeys">Enroll your first passkey</a> before approving actions.</div>`;
  } else if (!canApprove) {
    deviceBanner = `<div class="ws-banner-warn mb-14">Read/order-only device (not in <code>APPROVER_DEVICES</code>). Open this exact link on your approver device to confirm.</div>`;
  }

  const prefillCard = renderApprovePrefillCard(opts, wsSlugMap, canApprove, requirePasskey, blockedNoPasskey);
  const nowMs = Date.now();
  const activeHandoffId = opts.prefill?.kind === "handoff" ? opts.prefill.handoffId : null;
  const pendingHandoffs = (opts.handoffs ?? []).filter(
    (h) => h.status === "pending" && Date.parse(h.expiresAt) > nowMs && h.id !== activeHandoffId,
  );
  const pendingApprovals = opts.approvals.filter((a) => a.status === "pending");
  const litCandles = opts.snapshot.litCandles;
  const queueCount = pendingHandoffs.length + pendingApprovals.length + litCandles.length;
  const attentionView: AttentionViewOptions = { wsSlugMap, canApprove, requirePasskey, open: true };
  const candleBodies = new Map(opts.candles.map((c) => [`${c.workspaceId}\n${c.key}`, c.body]));

  const queueHtml =
    queueCount > 0
      ? [
          queueGroup(
            "QR handoffs",
            "key",
            pendingHandoffs.map((h) => renderHandoffCard(h, opts, wsSlugMap, canApprove, requirePasskey, blockedNoPasskey, false)),
          ),
          queueGroup("Capability approvals", "approval", pendingApprovals.map((a) => renderApprovalAttention(a, attentionView))),
          queueGroup(
            "Lit Candles",
            "candle",
            litCandles.map((c) => renderCandleAttention(c, attentionView, candleBodies.get(`${c.workspaceId}\n${c.key}`))),
          ),
        ].join("")
      : prefillCard.length > 0
        ? ""
        : `<section class="panel">${renderEmptyState("approval", "All clear. Zero pending QR handoffs, capability approvals, or lit Candles.")}</section>`;

  const totalPendingCount = pendingHandoffs.length + pendingApprovals.length;
  const headlineHtml =
    opts.prefill !== undefined
      ? `Review the request below and hold 1 second to confirm. <span class="quiet-tail">Opening a link never changes anything until you confirm.</span>`
      : queueCount === 0
        ? `Nothing waiting for approval. <span class="quiet-tail">QR handoffs from darius pair or darius vault push, pending capability writes, and lit Candles appear here.</span>`
        : `${plural(totalPendingCount, "pending approval", "pending approvals")} and ${plural(litCandles.length, "lit candle", "lit candles")} waiting for your confirmation.`;

  const mainHtml = `
    ${renderPageHead({
      title: "Approvals",
      iconHtml: renderIcon("approval", 28, "page-title-ico"),
      headlineHtml,
    })}
    <div class="approve-col">
      ${deviceBanner}
      ${prefillCard}
      ${queueHtml}
    </div>
  `;

  return renderShell({
    title: "Approvals",
    activeSection: "approve",
    workspaces: opts.workspaces,
    snapshot: opts.snapshot,
    finder: opts.finder,
    passkeyConfig: toShellPasskeyConfig(opts.passkeyState),
    theme: opts.theme,
    density: opts.density,
    mainHtml,
  });
}

/** Build a fleet-wide Milestone Finder payload across all workspaces (sorted by recency). */
export function buildFleetFinderPayload(
  workspaces: readonly WorkspaceRecord[],
  milestones: readonly MilestoneRecord[],
): ShellFinderPayload {
  const wsById = new Map<string, WorkspaceRecord>();
  for (const ws of workspaces) wsById.set(ws.id, ws);

  const entries: FinderPayloadEntry[] = [];
  for (const m of milestones) {
    const ws = wsById.get(m.workspaceId);
    if (ws === undefined) continue;
    entries.push({
      wsSlug: ws.slug,
      wsName: ws.displayName,
      number: m.number,
      slug: m.slug,
      title: m.title,
      summary: m.summary,
      status: m.status,
      lastWorkAt: m.lastWorkAt,
      createdAt: m.createdAt,
    });
  }

  const lastWorkedOn = entries
    .toSorted((a, b) => (b.lastWorkAt ?? b.createdAt).localeCompare(a.lastWorkAt ?? a.createdAt))
    .slice(0, 8);
  const newest = entries
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 8);

  return {
    scopeLabel: "All workspaces",
    lastWorkedOn,
    newest,
    all: entries.toSorted((a, b) => (b.lastWorkAt ?? b.createdAt).localeCompare(a.lastWorkAt ?? a.createdAt)),
  };
}
