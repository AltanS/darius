/**
 * Scoped HTTP, Automation Dashboard, Key Vault, and SEP-3415 MCP Events router
 * for the darius v2 Control Plane.
 */

import { createHash, createHmac, createPublicKey, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { JsonValue } from "../../core/model.ts";
import { capText, milestoneSummary } from "../../web/milestone-summary.ts";
import {
  canAuthorizeOperation,
  parseCandleActionJson,
  type ApiOperation,
  workspaceSlugProblem,
  type DashboardCandleSummary,
  type DashboardDjinnSummary,
  type DashboardSnapshot,
} from "../contracts/api.ts";
import type { CandleSeverity, IsolationDriver, TrustLabel } from "../contracts/events.ts";
import {
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  parseJsonRecord,
  readStringArray,
  type JsonRecord,
} from "../contracts/json.ts";
import { validateMcpSubscribeRequest } from "../contracts/mcp-events.ts";
import { validateBranchHandoff, type FastPathPin } from "../contracts/sandbox.ts";
import {
  authenticateRequest,
  decryptVaultSecret,
  encryptVaultSecret,
  hashApiToken,
  type AuthConfig,
  type AuthPrincipal,
} from "./auth.ts";
import {
  executeApprovedWriteOnBay,
  hostMatchesAllowedDomain,
  isPrivateOrMetadataIpOrHost,
} from "./bay-executor.ts";
import { applyCandleAction, lightCandle } from "./candles.ts";
import { computeApprovalPayloadHash } from "./causal-kernel.ts";
import { checkCrossSiteRequest, type CsrfAuthKind } from "./csrf.ts";
import { enqueueDjinnMessage, ensureWorkspaceMasterDjinn, spawnTaskDjinn } from "./djinn-engine.ts";
import {
  computeWorkspaceSpendToday,
  type DjinnProviderFactoryInput,
} from "./djinn-runner.ts";
import type { McpEventsHub } from "./mcp-events-hub.ts";
import { ProviderModelCatalogCache } from "./model-catalog.ts";
import {
  collectAvailableProviders,
  parseModelProvider,
  resolveModelOrLightCandle,
  resolveModelSelection,
  saveTrustedModelOverride,
} from "./model-routing.ts";
import {
  loadDecryptedRunBlob,
  prepareForkRuns,
  readDecryptedJournal,
  recordEncryptedTurn,
  storeEncryptedRunBlob,
} from "./run-journal.ts";
import {
  computeNextCronDueAt,
  expireStaleApprovals,
  unblockWaitingRunAfterRejection,
} from "./scheduler.ts";
import type {
  ApprovalHandoffRecord,
  ControlPlaneStore,
  DjinnMessageRecord,
  DjinnRecord,
  JobRecord,
  MilestoneRecord,
  MilestoneStatus,
  RunBlobKind,
  RunRecord,
  SpecCheckRecord,
  SpecCheckStatus,
  SpecRecord,
  SpecStatus,
  WorklogEntryKind,
  WorklogEntryRecord,
  WorklogStage,
  WorklogThreadRecord,
  WorkspaceRecord,
} from "./store.ts";
import {
  canEnrollCredential,
  computeApprovalBindingHash,
  PasskeyVerifier,
  type ApprovalBindingFields,
  type PasskeyAlgorithm,
  type PasskeyAssertionInput,
  type PasskeyCredentialRecord,
} from "./webauthn.ts";
import type { PiModelProvider, PiToolCall, PiToolDefinition, PiTurnMessage } from "../worker/pi-runtime.ts";
import { createPiModelProvider } from "../worker/providers.ts";
import {
  executeScopedMemoryQuery,
  queryMemoryTemplate,
  type DuckDbSqlBackend,
  type MemoryDataset,
} from "../memory/duckdb-memory.ts";
import { createHybridMemoryBackend } from "../memory/hybrid-backend.ts";
import { isDuckDbCliAvailable, type EventSinkController, type EventSinkStatus } from "../memory/event-sink.ts";
import { decodeEd25519PublicKey, verifySignedHillAnswer } from "../collie/hill-auth.ts";
import { buildMilestoneFinder } from "../tracker/finder.ts";
import { exportTrackerSnapshotMarkdown } from "../tracker/migrate-from-tree.ts";
import { parseJsonValue } from "../mcp/protocol.ts";
import { createRemoteMcpAdapter } from "../mcp/remote-adapter.ts";
import { dispatchMcpJsonRpcText } from "../mcp/server.ts";
import {
  buildFleetFinderPayload,
  parseUiPrefsFromCookie,
  renderApprovePageHtml,
  renderDjinnsPageHtml,
  renderFleetDashboardHtml,
  renderMemoryPageHtml,
  renderMilestoneDetailHtml,
  renderModelsKeysPageHtml,
  renderWorkersPageHtml,
  renderWorkspaceHtml,
  resolveUiAsset,
  type ApprovePrefillAction,
  type DjinnThreadItem,
  type ModelOverridePrefill,
  type PasskeyUiState,
  type WorkspaceStatsRow,
  type WorkspaceTab,
} from "../web/dashboard-ui.ts";

export interface HttpRequestInput {
  readonly method: string;
  readonly path: string;
  readonly host: string | null;
  readonly remoteIp: string;
  readonly authorization: string | null;
  readonly tailnetDevice: string | null;
  readonly cookie?: string | null;
  readonly origin?: string | null;
  readonly referer?: string | null;
  readonly secFetchSite?: string | null;
  readonly contentType?: string | null;
  readonly body: string;
}

export interface HttpHeaderEntry {
  readonly name: string;
  readonly value: string;
}

export interface HttpResponseOutput {
  readonly status: number;
  readonly body: JsonValue;
  readonly contentType?: string;
  readonly rawBody?: string;
  readonly rawBytes?: Uint8Array;
  readonly headers?: readonly HttpHeaderEntry[];
}

export interface ControlPlaneDeps {
  readonly store: ControlPlaneStore;
  readonly authConfig: AuthConfig;
  readonly eventsHub: McpEventsHub;
  readonly memoryBackend?: DuckDbSqlBackend;
  readonly onDjinnMessage?: (msg: DjinnMessageRecord) => void;
  readonly onTaskDjinnSpawned?: (task: DjinnRecord, run: RunRecord) => void;
  readonly providerFactory?: (input: DjinnProviderFactoryInput) => PiModelProvider;
  readonly onApprovalResolved?: (opts: {
    readonly approvalId: string;
    readonly decision: "approved" | "denied";
    readonly note: string | null;
  }) => void;
  readonly modelCatalog?: ProviderModelCatalogCache;
  readonly enableModelPrefetch?: boolean;
  readonly modelCatalogFetch?: typeof fetch;
  readonly onRunTaintSealed?: (opts: {
    readonly runId: string;
    readonly attempt: number;
    readonly fixedAllowedUrls: readonly string[];
    readonly sourceEventIds: readonly string[];
  }) => void;
  readonly onThawRun?: (opts: {
    readonly run: RunRecord;
    readonly resumeFromTurn: number;
    readonly bundleBlobId: string | null;
    readonly cassetteBlobId: string | null;
  }) => void;
  readonly passkeyVerifier?: PasskeyVerifier;
  readonly passkeyBootstrapSecret?: string | null;
  readonly bayWriteFetchFn?: typeof fetch;
  readonly bayWriteAllowedDomains?: readonly string[];
  readonly eventSink?: EventSinkController | null;
}

const DEFAULT_WORKSPACE_DAILY_SPEND_CAP_USD = 10;
const HANDOFF_TTL_MS = 5 * 60_000;
const HANDOFF_PICKUP_GRACE_MS = 5 * 60_000;
const PRUNE_TERMINAL_HANDOFFS_AGE_MS = 24 * 60 * 60_000;
const DEFAULT_PAIRED_TOKEN_TTL_DAYS = 90;
const MAX_PAIRED_TOKEN_TTL_DAYS = 365;
const MAX_PENDING_HANDOFFS = 20;
const MAX_PENDING_HANDOFFS_PER_ACTOR = 5;
const MAX_HANDOFF_SECRET_LEN = 16_384;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/iu;
const VERIFY_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_JOB_SKILL_PATH_LEN = 256;
const MAX_JOB_INSTRUCTIONS_LEN = 32_768;
const MAX_JOB_FIXED_URLS = 64;
const SAFE_SKILL_PATH_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/u;
const LLM_VAULT_PROVIDERS: ReadonlySet<string> = new Set(["anthropic", "gemini", "openai", "openrouter"]);
const ALLOWED_APPROVAL_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "text/plain",
  "application/x-www-form-urlencoded",
  "application/xml",
]);

const FALLBACK_CATALOGS = new WeakMap<ControlPlaneStore, ProviderModelCatalogCache>();
const FALLBACK_PASSKEY_VERIFIERS = new WeakMap<ControlPlaneStore, PasskeyVerifier>();
const STORE_CONSUMED_APPROVALS = new WeakMap<ControlPlaneStore, Set<string>>();
const BASE64_STD_RE = /^[A-Za-z0-9+/]*={0,2}$/u;

function getModelCatalog(deps: ControlPlaneDeps): ProviderModelCatalogCache {
  if (deps.modelCatalog !== undefined) return deps.modelCatalog;
  let existing = FALLBACK_CATALOGS.get(deps.store);
  if (existing === undefined) {
    existing = new ProviderModelCatalogCache();
    FALLBACK_CATALOGS.set(deps.store, existing);
  }
  return existing;
}

function getPasskeyVerifier(deps: ControlPlaneDeps): PasskeyVerifier {
  if (deps.passkeyVerifier !== undefined) return deps.passkeyVerifier;
  let existing = FALLBACK_PASSKEY_VERIFIERS.get(deps.store);
  if (existing === undefined) {
    existing = new PasskeyVerifier();
    FALLBACK_PASSKEY_VERIFIERS.set(deps.store, existing);
  }
  return existing;
}

function getStoreConsumedApprovals(store: ControlPlaneStore): Set<string> {
  let existing = STORE_CONSUMED_APPROVALS.get(store);
  if (existing === undefined) {
    existing = new Set<string>();
    STORE_CONSUMED_APPROVALS.set(store, existing);
  }
  return existing;
}

function jsonError(status: number, error: string, code?: string): HttpResponseOutput {
  return {
    status,
    body: code === undefined ? { ok: false, error } : { ok: false, code, error },
  };
}

function serializeWorkspace(ws: WorkspaceRecord): JsonRecord {
  return {
    id: ws.id,
    slug: ws.slug,
    displayName: ws.displayName,
    defaultIsolation: ws.defaultIsolation,
    iconKind: ws.iconKind,
    iconValue: ws.iconValue,
    dailySpendCap: ws.dailySpendCap,
    createdAt: ws.createdAt,
  };
}

const MAX_HTTP_BODY_BYTES = 25 * 1024 * 1024;

const UI_CSP_HEADER =
  "default-src 'none'; style-src 'self'; script-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function htmlResponse(html: string): HttpResponseOutput {
  return {
    status: 200,
    body: { ok: true },
    contentType: "text/html; charset=utf-8",
    rawBody: html,
    headers: [{ name: "content-security-policy", value: UI_CSP_HEADER }],
  };
}

function getQueryParam(rawPath: string, key: string): string {
  const idx = rawPath.indexOf("?");
  if (idx === -1) return "";
  const params = new URLSearchParams(rawPath.slice(idx + 1));
  return params.get(key) ?? "";
}

function isMilestoneStatus(value: string): value is MilestoneStatus {
  return (
    value === "not_started" ||
    value === "in_progress" ||
    value === "blocked" ||
    value === "complete" ||
    value === "archived" ||
    value === "deferred" ||
    value === "closed"
  );
}

function isSpecStatus(value: string): value is SpecStatus {
  return value === "pending" || value === "in_progress" || value === "blocked" || value === "complete" || value === "skipped";
}

function isSpecCheckStatus(value: string): value is SpecCheckStatus {
  return value === "pending" || value === "verified" || value === "failed" || value === "skipped";
}

function isWorklogStage(value: string): value is WorklogStage {
  return (
    value === "open" ||
    value === "planned" ||
    value === "dispatched" ||
    value === "verified" ||
    value === "committed" ||
    value === "reviewed" ||
    value === "done"
  );
}

function isWorklogEntryKind(value: string): value is WorklogEntryKind {
  return value === "note" || value === "artifact" || value === "decision" || value === "review";
}

function resolveWorkspaceId(store: ControlPlaneStore, idOrSlug: string): string {
  const ws = store.getWorkspace(idOrSlug);
  return ws === null ? idOrSlug : ws.id;
}

function serializeFinderItem(item: {
  readonly id: string;
  readonly number: number;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly status: string;
  readonly lastWorkAt: string | null;
  readonly createdAt: string;
}): JsonValue {
  return {
    id: item.id,
    number: item.number,
    slug: item.slug,
    title: item.title,
    summary: item.summary,
    status: item.status,
    lastWorkAt: item.lastWorkAt,
    createdAt: item.createdAt,
  };
}

function requireAuth(
  principal: AuthPrincipal,
  operation: ApiOperation,
  targetWorkspaceId: string | null,
): HttpResponseOutput | null {
  const allowed = canAuthorizeOperation({
    heldScope: principal.scope,
    isHumanSession: principal.isHumanSession,
    operation,
    tokenWorkspaceId: principal.workspaceId,
    targetWorkspaceId,
  });
  return allowed ? null : jsonError(403, `forbidden: operation '${operation}' not permitted for principal`);
}

function buildDashboard(
  store: ControlPlaneStore,
  onApprovalResolved?: ControlPlaneDeps["onApprovalResolved"],
): DashboardSnapshot {
  expireStaleApprovals(store, new Date().toISOString(), onApprovalResolved);
  const runs = store.listRuns();
  const events = store.listEventsSince(0);
  const latestReplyByDjinn = new Map<string, string>();
  for (const ev of events) {
    if (ev.kind === "djinn.reply" && ev.djinn_id !== null && isString(ev.payload.body)) {
      latestReplyByDjinn.set(ev.djinn_id, ev.payload.body);
    }
  }

  const djinns: DashboardDjinnSummary[] = store.listDjinns().map((d) => {
    const djinnRuns = runs.filter((r) => r.djinnId === d.id);
    const active = djinnRuns.find((r) => r.status === "running" || r.status === "waiting_approval" || r.status === "waiting_human");
    const latestRun = djinnRuns[djinnRuns.length - 1] ?? null;
    const spendToday = djinnRuns.reduce((acc, r) => acc + r.costUsd, 0);
    const replySummary = latestReplyByDjinn.get(d.id) ?? latestRun?.failureReason ?? null;
    return {
      id: d.id,
      workspaceId: d.workspaceId,
      role: d.role,
      title: d.title,
      status: d.status,
      harness: d.harness,
      model: d.model,
      pendingMessages: store.listPendingMessages(d.id).length,
      activeRunId: active?.id ?? null,
      spendTodayUsd: spendToday,
      branchRef: d.branchRef ?? latestRun?.branchRef ?? null,
      latestCommitSha: latestRun?.commitSha ?? null,
      lastSummary: replySummary,
      lastRunStatus: latestRun?.status ?? null,
    };
  });

  const litCandles: DashboardCandleSummary[] = store
    .listCandles()
    .filter((c) => c.state === "lit")
    .map((c) => ({
      id: c.id,
      workspaceId: c.workspaceId,
      key: c.key,
      title: c.title,
      severity: c.severity,
      state: c.state,
      owningDjinnId: c.owningDjinnId,
      litAt: c.litAt,
    }));

  const nowMs = Date.now();
  const pendingHandoffs = store
    .listHandoffs("pending")
    .filter((h) => Date.parse(h.expiresAt) > nowMs).length;
  const pendingApprovals = store.listApprovals().filter((a) => a.status === "pending").length + pendingHandoffs;
  const jobs = store.listJobs();
  const dueJobs = jobs.filter((j) => !j.paused && j.blockedReason === null && j.nextDueAt !== null).length;
  const failingVigils = jobs.filter((j) => j.triggerKind === "vigil" && j.consecutiveSameFailures > 0).length;
  const onlineWorkers = store.listWorkers().filter((w) => w.status === "online").length;

  return {
    generatedAt: new Date().toISOString(),
    djinns,
    litCandles,
    pendingApprovals,
    dueJobs,
    failingVigils,
    onlineWorkers,
  };
}

function isSeverity(value: string): value is CandleSeverity {
  return value === "critical" || value === "high" || value === "medium" || value === "low" || value === "info";
}

function isJobTriggerKind(value: string): value is JobRecord["triggerKind"] {
  return value === "schedule" || value === "order" || value === "vigil" || value === "event";
}

function isRunBlobKind(value: string): value is RunBlobKind {
  return (
    value === "git_bundle" ||
    value === "http_cassette" ||
    value === "fast_path_script" ||
    value === "opaque_handle"
  );
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.byteLength !== bufB.byteLength) return false;
  return timingSafeEqual(bufA, bufB);
}

function normalizeHostWithoutPort(hostHeader: string): string {
  const lower = hostHeader.trim().toLowerCase();
  if (lower.startsWith("[")) {
    const end = lower.indexOf("]");
    return end === -1 ? lower : lower.slice(0, end + 1);
  }
  const colon = lower.indexOf(":");
  return colon === -1 ? lower : lower.slice(0, colon);
}

function resolveWebAuthnRpId(deps: ControlPlaneDeps, req: HttpRequestInput): string {
  if (isNonEmptyString(deps.authConfig.webauthnRpId)) {
    return deps.authConfig.webauthnRpId.trim().toLowerCase();
  }
  if (req.host !== null && req.host.trim().length > 0) {
    return normalizeHostWithoutPort(req.host);
  }
  return "localhost";
}

function isLoopbackRpId(rpId: string): boolean {
  return rpId === "127.0.0.1" || rpId === "localhost" || rpId === "::1" || rpId === "[::1]";
}

function isOriginAllowedForRpId(originUrl: URL, rpId: string): boolean {
  const rp = rpId.toLowerCase();
  const host = originUrl.hostname.toLowerCase();
  if (isLoopbackRpId(rp)) {
    const normalizedRp = rp.replace(/^\[|\]$/gu, "");
    const normalizedHost = host.replace(/^\[|\]$/gu, "");
    if (normalizedHost !== normalizedRp) return false;
    return originUrl.protocol === "http:" || originUrl.protocol === "https:";
  }
  if (originUrl.protocol !== "https:") return false;
  if (host !== rp) return false;
  return originUrl.port === "";
}

function resolveWebAuthnExpectedOrigin(
  req: HttpRequestInput,
  rpId: string,
  bodyExpectedOrigin: string | null,
): string | null {
  if (isNonEmptyString(req.origin)) {
    try {
      const parsed = new URL(req.origin.trim());
      if (!isOriginAllowedForRpId(parsed, rpId)) return null;
      if (isNonEmptyString(bodyExpectedOrigin) && bodyExpectedOrigin.trim() !== parsed.origin) {
        return null;
      }
      return parsed.origin;
    } catch {
      return null;
    }
  }
  if (isNonEmptyString(bodyExpectedOrigin)) {
    try {
      const parsed = new URL(bodyExpectedOrigin.trim());
      if (!isOriginAllowedForRpId(parsed, rpId)) return null;
      return parsed.origin;
    } catch {
      return null;
    }
  }
  const rp = rpId.toLowerCase();
  if (isLoopbackRpId(rp)) {
    const rawHost = isNonEmptyString(req.host) ? req.host.trim() : rp;
    try {
      const parsed = new URL(`http://${rawHost}`);
      if (isOriginAllowedForRpId(parsed, rp)) {
        return parsed.origin;
      }
    } catch {
      return null;
    }
    return `http://${rp}`;
  }
  return `https://${rp}`;
}

function parsePasskeyAssertion(raw: JsonValue | undefined): PasskeyAssertionInput | null {
  if (!isJsonRecord(raw)) return null;
  if (
    !isNonEmptyString(raw.credentialId) ||
    !isNonEmptyString(raw.clientDataJsonB64Url) ||
    !isNonEmptyString(raw.authenticatorDataB64Url) ||
    !isNonEmptyString(raw.signatureB64Url)
  ) {
    return null;
  }
  return {
    credentialId: raw.credentialId,
    clientDataJsonB64Url: raw.clientDataJsonB64Url,
    authenticatorDataB64Url: raw.authenticatorDataB64Url,
    signatureB64Url: raw.signatureB64Url,
  };
}

function isValidPasskeyPublicKeyPem(pem: string, algorithm: PasskeyAlgorithm): boolean {
  try {
    const key = createPublicKey(pem);
    if (algorithm === "ES256") {
      return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
    }
    return key.asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
}

function serializePasskeyCredential(cred: PasskeyCredentialRecord): JsonRecord {
  return {
    id: cred.id,
    label: cred.label,
    rpId: cred.rpId,
    algorithm: cred.algorithm,
    signCount: cred.signCount,
    createdAt: cred.createdAt,
    lastUsedAt: cred.lastUsedAt,
  };
}

function serializeJobRecord(job: JobRecord): JsonRecord {
  const pin =
    job.fastPathPin !== undefined && job.fastPathPin !== null
      ? {
          blobSha: job.fastPathPin.blobSha,
          imageDigest: job.fastPathPin.imageDigest,
          command: [...job.fastPathPin.command],
          policyJson: job.fastPathPin.policyJson,
          trustedEventId: job.fastPathPin.trustedEventId,
        }
      : null;
  return {
    id: job.id,
    workspaceId: job.workspaceId,
    djinnId: job.djinnId,
    slug: job.slug,
    title: job.title,
    triggerKind: job.triggerKind,
    scheduleCron: job.scheduleCron,
    checkCommand: job.checkCommand,
    isolationOverride: job.isolationOverride,
    readsUntrustedExt: job.readsUntrustedExt,
    paused: job.paused,
    blockedReason: job.blockedReason,
    consecutiveSameFailures: job.consecutiveSameFailures,
    lastFailureReason: job.lastFailureReason,
    nextDueAt: job.nextDueAt,
    fastPathPin: pin,
    skillPath: job.skillPath ?? null,
    instructions: job.instructions ?? null,
    fixedAllowedUrls: job.fixedAllowedUrls !== undefined ? [...job.fixedAllowedUrls] : [],
  };
}

function validateJobSkillPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_JOB_SKILL_PATH_LEN) return null;
  if (trimmed.startsWith("/") || trimmed.includes("\\") || trimmed.includes("\0")) return null;
  if (!SAFE_SKILL_PATH_RE.test(trimmed)) return null;
  const segments = trimmed.split("/");
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (
      seg.length === 0 ||
      seg === "." ||
      seg === ".." ||
      lower === ".git" ||
      lower === ".env" ||
      lower.startsWith(".env.")
    ) {
      return null;
    }
  }
  return trimmed;
}

function capQueryValue(raw: string, maxLen: number): string {
  const trimmed = raw.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function parseModelOverridePrefill(reqPath: string): ModelOverridePrefill | undefined {
  const fromModel = capQueryValue(getQueryParam(reqPath, "from"), 128);
  const toModel = capQueryValue(getQueryParam(reqPath, "to"), 128);
  const rawScope = capQueryValue(getQueryParam(reqPath, "scope"), 32).toLowerCase();
  const workspaceSlug = capQueryValue(getQueryParam(reqPath, "workspace"), 128);
  if (fromModel.length === 0 && toModel.length === 0 && rawScope.length === 0 && workspaceSlug.length === 0) {
    return undefined;
  }
  const scope: "global" | "workspace" =
    rawScope === "workspace" || (rawScope.length === 0 && workspaceSlug.length > 0) ? "workspace" : "global";
  return {
    fromModel: fromModel.length > 0 ? fromModel : undefined,
    toModel: toModel.length > 0 ? toModel : undefined,
    scope,
    workspaceSlug: workspaceSlug.length > 0 ? workspaceSlug : null,
  };
}

function parseApprovePrefill(reqPath: string): ApprovePrefillAction | undefined {
  const handoffId = capQueryValue(getQueryParam(reqPath, "handoff"), 128);
  if (handoffId.length > 0) {
    return { kind: "handoff", handoffId };
  }

  const rawAction = capQueryValue(getQueryParam(reqPath, "action"), 64).toLowerCase();
  if (rawAction.length === 0) return undefined;

  if (rawAction === "model-override" || rawAction === "model_override") {
    const fromModel = capQueryValue(getQueryParam(reqPath, "from"), 128);
    const toModel = capQueryValue(getQueryParam(reqPath, "to"), 128);
    const rawScope = capQueryValue(getQueryParam(reqPath, "scope"), 32).toLowerCase();
    const workspaceSlug = capQueryValue(getQueryParam(reqPath, "workspace"), 128);
    const scope: "global" | "workspace" =
      rawScope === "workspace" || (rawScope.length === 0 && workspaceSlug.length > 0) ? "workspace" : "global";
    return {
      kind: "model-override",
      fromModel,
      toModel,
      scope,
      workspaceSlug: workspaceSlug.length > 0 ? workspaceSlug : null,
    };
  }

  if (rawAction === "delete-model-override" || rawAction === "delete_model_override") {
    const fromModel = capQueryValue(getQueryParam(reqPath, "from"), 128);
    if (fromModel.length === 0) {
      return { kind: "invalid", rawAction, reason: "Missing 'from' query parameter for delete-model-override." };
    }
    const rawScope = capQueryValue(getQueryParam(reqPath, "scope"), 32).toLowerCase();
    const workspaceSlug = capQueryValue(getQueryParam(reqPath, "workspace"), 128);
    const scope: "global" | "workspace" =
      rawScope === "workspace" || (rawScope.length === 0 && workspaceSlug.length > 0) ? "workspace" : "global";
    return {
      kind: "delete-model-override",
      fromModel,
      scope,
      workspaceSlug: workspaceSlug.length > 0 ? workspaceSlug : null,
    };
  }

  if (rawAction === "adopt-workspace" || rawAction === "adopt_workspace" || rawAction === "create-workspace") {
    const slug = capQueryValue(getQueryParam(reqPath, "slug"), 64);
    const rawName = capQueryValue(getQueryParam(reqPath, "name") || getQueryParam(reqPath, "displayName"), 120);
    const rawIso = capQueryValue(getQueryParam(reqPath, "isolation"), 16).toLowerCase();
    const defaultIsolation: "container" | "microvm" = rawIso === "microvm" ? "microvm" : "container";
    const rawCap = capQueryValue(getQueryParam(reqPath, "cap"), 32);
    const parsedCap = rawCap.length > 0 ? Number(rawCap) : DEFAULT_WORKSPACE_DAILY_SPEND_CAP_USD;
    const dailySpendCap =
      Number.isFinite(parsedCap) && parsedCap >= 0 ? parsedCap : DEFAULT_WORKSPACE_DAILY_SPEND_CAP_USD;
    const rawIcon = capQueryValue(getQueryParam(reqPath, "icon"), 16);
    return {
      kind: "adopt-workspace",
      slug,
      displayName: rawName.length > 0 ? rawName : slug,
      defaultIsolation,
      dailySpendCap,
      iconValue: rawIcon.length > 0 ? rawIcon : null,
    };
  }

  if (rawAction === "candle") {
    const workspace = capQueryValue(getQueryParam(reqPath, "workspace"), 128);
    const key = capQueryValue(getQueryParam(reqPath, "key"), 128);
    if (workspace.length === 0 || key.length === 0) {
      return { kind: "invalid", rawAction, reason: "Candle approval link requires 'workspace' and 'key' query parameters." };
    }
    const rawDecision = capQueryValue(getQueryParam(reqPath, "decision"), 16).toLowerCase();
    const decision: "answer" | "accept" | "out" =
      rawDecision === "answer" || rawDecision === "accept" || rawDecision === "out" ? rawDecision : "accept";
    const note = capQueryValue(getQueryParam(reqPath, "note"), 500);
    return { kind: "candle", workspace, key, decision, note };
  }

  if (rawAction === "approval") {
    const approvalId = capQueryValue(getQueryParam(reqPath, "id"), 128);
    if (approvalId.length === 0) {
      return { kind: "invalid", rawAction, reason: "Capability approval link requires an 'id' query parameter." };
    }
    const note = capQueryValue(getQueryParam(reqPath, "note"), 500);
    return { kind: "approval", approvalId, note };
  }

  if (rawAction === "store-key" || rawAction === "store_key") {
    // Strictly never read any `secret` query parameter from URLs.
    const provider = capQueryValue(getQueryParam(reqPath, "provider"), 64).toLowerCase() || "external-http";
    const label = capQueryValue(getQueryParam(reqPath, "label"), 128);
    const rawScope = capQueryValue(getQueryParam(reqPath, "scope"), 32).toLowerCase();
    const workspaceSlug = capQueryValue(getQueryParam(reqPath, "workspace"), 128);
    const scope: "global" | "workspace" =
      rawScope === "workspace" || (rawScope.length === 0 && workspaceSlug.length > 0) ? "workspace" : "global";
    const rawBudget = capQueryValue(getQueryParam(reqPath, "budget"), 32);
    const parsedBudget = rawBudget.length > 0 ? Number(rawBudget) : null;
    const monthlyBudgetUsd =
      parsedBudget !== null && Number.isFinite(parsedBudget) && parsedBudget > 0 ? parsedBudget : null;
    return {
      kind: "store-key",
      provider,
      label,
      scope,
      workspaceSlug: workspaceSlug.length > 0 ? workspaceSlug : null,
      monthlyBudgetUsd,
    };
  }

  return {
    kind: "invalid",
    rawAction,
    reason: `Unsupported approval action '${rawAction}'. Supported actions: model-override, delete-model-override, adopt-workspace, candle, approval, store-key.`,
  };
}

function validateJobFixedAllowedUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username.length > 0 || parsed.password.length > 0) return null;
  if (parsed.search.length > 0 || parsed.hash.length > 0) return null;
  if (isPrivateOrMetadataIpOrHost(parsed.hostname)) return null;
  return trimmed;
}

function serializeEventSinkStatus(status: EventSinkStatus): JsonRecord {
  return {
    configured: status.configured,
    bucket: status.bucket,
    region: status.region,
    endpoint: status.endpoint,
    prefix: status.prefix,
    flushIntervalMs: status.flushIntervalMs,
    duckdbAvailable: status.duckdbAvailable,
    unflushedCount: status.unflushedCount,
    lastFlushAt: status.lastFlushAt,
    lastFlushedCount: status.lastFlushedCount,
    lastFormat: status.lastFormat,
    lastError: status.lastError,
  };
}

function detectCsrfAuthKind(req: HttpRequestInput): CsrfAuthKind {
  if (req.authorization !== null && req.authorization.toLowerCase().startsWith("bearer ")) {
    return "bearer";
  }
  if (req.tailnetDevice !== null && req.tailnetDevice.trim().length > 0) {
    return "tailnet_device";
  }
  return "none";
}

function checkRequestCsrf(req: HttpRequestInput): HttpResponseOutput | null {
  const authKind = detectCsrfAuthKind(req);
  const isDirectUnitCall =
    req.origin === undefined &&
    req.referer === undefined &&
    req.secFetchSite === undefined &&
    req.contentType === undefined;
  const trimmedBody = req.body.trim();
  const effectiveContentType =
    isDirectUnitCall && (trimmedBody.startsWith("{") || trimmedBody.startsWith("["))
      ? "application/json"
      : (req.contentType ?? null);
  const csrf = checkCrossSiteRequest({
    method: req.method,
    host: req.host,
    origin: req.origin ?? null,
    referer: req.referer ?? null,
    secFetchSite: req.secFetchSite ?? null,
    contentType: effectiveContentType,
    authKind,
    bodyLength: req.body.length,
  });
  return csrf.ok ? null : jsonError(403, csrf.reason);
}

function filterBayAllowedFixedUrls(
  candidateUrls: readonly string[],
  allowedDomains: readonly string[] | undefined,
): readonly string[] {
  if (allowedDomains === undefined || allowedDomains.length === 0) {
    return [];
  }
  const accepted: string[] = [];
  for (const raw of candidateUrls) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      continue;
    }
    if (parsed.protocol !== "https:") continue;
    if (parsed.username.length > 0 || parsed.password.length > 0) continue;
    if (parsed.search.length > 0 || parsed.hash.length > 0) continue;
    if (isPrivateOrMetadataIpOrHost(parsed.hostname)) continue;
    if (!allowedDomains.some((domain) => hostMatchesAllowedDomain(parsed.hostname, domain))) {
      continue;
    }
    accepted.push(trimmed);
  }
  return accepted;
}

interface RequireHumanApprovalInput {
  readonly principal: AuthPrincipal;
  readonly reqBodyRec: JsonRecord;
  readonly operation: ApiOperation;
  readonly workspaceId: string | null;
  readonly bindingFields: ApprovalBindingFields;
  readonly deps: ControlPlaneDeps;
  readonly req: HttpRequestInput;
}

type HumanApprovalResult =
  | { readonly ok: true; readonly principal: AuthPrincipal }
  | { readonly ok: false; readonly response: HttpResponseOutput };

function isApproverRestricted(deps: ControlPlaneDeps): boolean {
  return deps.authConfig.approverDevices !== undefined && deps.authConfig.approverDevices.length > 0;
}

function requireApproveDeviceOrAuth(
  principal: AuthPrincipal,
  operation: ApiOperation,
  workspaceId: string | null,
  deps: ControlPlaneDeps,
): HttpResponseOutput | null {
  const denied = requireAuth(principal, operation, workspaceId);
  if (denied === null) return null;
  if (
    deps.authConfig.requirePasskeyForApprove !== true &&
    isApproverRestricted(deps) &&
    principal.canStepUpWithPasskey === false &&
    principal.actorId.startsWith("device:")
  ) {
    return jsonError(
      403,
      "forbidden: this action requires an approver device in APPROVER_DEVICES (open /v2/ui on your approver device)",
      "approver_device_required",
    );
  }
  return denied;
}

function requirePreStepUpAuth(
  principal: AuthPrincipal,
  operation: ApiOperation,
  workspaceId: string | null,
  deps: ControlPlaneDeps,
): HttpResponseOutput | null {
  if (deps.authConfig.requirePasskeyForApprove !== true) {
    return requireApproveDeviceOrAuth(principal, operation, workspaceId, deps);
  }
  if (principal.scope === "read") {
    return jsonError(403, `forbidden: operation '${operation}' not permitted for read scope`);
  }
  if (principal.canStepUpWithPasskey === false) {
    return jsonError(403, "forbidden: device is not permitted to step up with a passkey", "approver_device_required");
  }
  if (
    principal.workspaceId !== null &&
    (workspaceId === null || principal.workspaceId !== workspaceId)
  ) {
    return jsonError(403, `forbidden: operation '${operation}' not permitted for workspace`);
  }
  return null;
}

function requireHumanApproval(input: RequireHumanApprovalInput): HumanApprovalResult {
  const { principal, reqBodyRec, operation, workspaceId, bindingFields, deps, req } = input;
  if (deps.authConfig.requirePasskeyForApprove !== true) {
    const denied = requireApproveDeviceOrAuth(principal, operation, workspaceId, deps);
    if (denied !== null) return { ok: false, response: denied };
    return { ok: true, principal };
  }

  const preDenied = requirePreStepUpAuth(principal, operation, workspaceId, deps);
  if (preDenied !== null) {
    return { ok: false, response: preDenied };
  }

  const assertion = parsePasskeyAssertion(reqBodyRec.passkeyAssertion);
  const challengeB64Url = isNonEmptyString(reqBodyRec.challengeB64Url) ? reqBodyRec.challengeB64Url : null;
  if (assertion === null || challengeB64Url === null) {
    return {
      ok: false,
      response: jsonError(403, "passkey step-up requires passkeyAssertion and challengeB64Url", "passkey_required"),
    };
  }

  const cred = deps.store.getPasskeyCredential(assertion.credentialId);
  if (cred === null) {
    return { ok: false, response: jsonError(403, "unknown passkey credential") };
  }

  const verifier = getPasskeyVerifier(deps);
  const challenge = verifier.getChallenge(challengeB64Url);
  if (challenge === null) {
    return { ok: false, response: jsonError(403, "unknown or expired passkey challenge") };
  }

  const rpId = resolveWebAuthnRpId(deps, req);
  const bodyOrigin = isNonEmptyString(reqBodyRec.expectedOrigin) ? reqBodyRec.expectedOrigin : null;
  const expectedOrigin = resolveWebAuthnExpectedOrigin(req, rpId, bodyOrigin);
  if (expectedOrigin === null) {
    return { ok: false, response: jsonError(403, "invalid WebAuthn origin") };
  }

  const expectedBindingHash = computeApprovalBindingHash(bindingFields);
  const verified = verifier.verifyAssertion({
    credential: cred,
    challenge,
    assertion,
    expectedOrigin,
    expectedRpId: rpId,
    expectedBindingHash,
    expectedPurpose: "approve",
  });
  if (!verified.ok) {
    return { ok: false, response: jsonError(403, `passkey verification failed: ${verified.error}`) };
  }

  const nowIso = new Date().toISOString();
  deps.store.upsertPasskeyCredential({
    ...cred,
    signCount: verified.newSignCount,
    lastUsedAt: nowIso,
  });

  const upgraded: AuthPrincipal = {
    actorId: `passkey:${cred.id}`,
    scope: "approve",
    isHumanSession: true,
    workspaceId: principal.workspaceId,
  };
  const finalDenied = requireAuth(upgraded, operation, workspaceId);
  if (finalDenied !== null) return { ok: false, response: finalDenied };
  return { ok: true, principal: upgraded };
}

function buildPasskeyUiState(
  req: HttpRequestInput,
  principal: AuthPrincipal,
  deps: ControlPlaneDeps,
): PasskeyUiState {
  return {
    requirePasskeyForApprove: deps.authConfig.requirePasskeyForApprove === true,
    rpId: resolveWebAuthnRpId(deps, req),
    bootstrapConfigured: isNonEmptyString(deps.passkeyBootstrapSecret),
    canStepUp: principal.canStepUpWithPasskey !== false,
    credentials: deps.store.listPasskeyCredentials(),
  };
}

function handlePasskeyRoutes(
  req: HttpRequestInput,
  path: string,
  principal: AuthPrincipal,
  deps: ControlPlaneDeps,
): HttpResponseOutput | null {
  if (req.method === "GET" && path === "/v2/auth/passkeys") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const credentials = deps.store.listPasskeyCredentials().map(serializePasskeyCredential);
    return {
      status: 200,
      body: {
        ok: true,
        credentials,
        requirePasskeyForApprove: deps.authConfig.requirePasskeyForApprove === true,
        approverRestricted: isApproverRestricted(deps),
        isApproverDevice: principal.canStepUpWithPasskey !== false,
        rpId: resolveWebAuthnRpId(deps, req),
        bootstrapConfigured: isNonEmptyString(deps.passkeyBootstrapSecret),
        canStepUp: principal.canStepUpWithPasskey !== false,
      },
    };
  }

  if (req.method === "POST" && path === "/v2/auth/passkeys/challenge") {
    const denied = requireAuth(principal, "djinn.order", null);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (rec.purpose !== "register" && rec.purpose !== "approve") {
      return jsonError(400, "purpose must be 'register' or 'approve'");
    }
    if (!isJsonRecord(rec.bindingFields)) {
      return jsonError(400, "bindingFields must be a JSON object");
    }
    const rpId = resolveWebAuthnRpId(deps, req);
    const bindingHash = computeApprovalBindingHash(rec.bindingFields);
    const challenge = getPasskeyVerifier(deps).issueChallenge({
      rpId,
      bindingHash,
      purpose: rec.purpose,
    });
    return {
      status: 200,
      body: {
        ok: true,
        challengeB64Url: challenge.challengeB64Url,
        bindingHash: challenge.bindingHash,
        rpId: challenge.rpId,
        expiresAt: challenge.expiresAt,
      },
    };
  }

  if (req.method === "POST" && path === "/v2/auth/passkeys/register/verify") {
    const denied = requireAuth(principal, "djinn.order", null);
    if (denied !== null) return denied;
    if (principal.canStepUpWithPasskey === false) {
      return jsonError(403, "device is not permitted to enroll passkeys");
    }
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.id) || !isNonEmptyString(rec.label) || !isNonEmptyString(rec.publicKeyPem)) {
      return jsonError(400, "id, label, and publicKeyPem are required");
    }
    if (rec.algorithm !== "ES256" && rec.algorithm !== "EdDSA") {
      return jsonError(400, "algorithm must be 'ES256' or 'EdDSA'");
    }
    if (!isValidPasskeyPublicKeyPem(rec.publicKeyPem, rec.algorithm)) {
      return jsonError(400, `publicKeyPem is invalid or does not match algorithm ${rec.algorithm}`);
    }

    const existing = deps.store.listPasskeyCredentials();
    const expectedBootstrap = deps.passkeyBootstrapSecret;
    const providedBootstrap = isNonEmptyString(rec.bootstrapSecret) ? rec.bootstrapSecret : null;
    const bootstrapValid =
      isNonEmptyString(expectedBootstrap) &&
      providedBootstrap !== null &&
      constantTimeStringEqual(providedBootstrap, expectedBootstrap);

    const rpId = resolveWebAuthnRpId(deps, req);
    const nowIso = new Date().toISOString();
    const credId = rec.id.trim();
    const label = rec.label.trim();
    let validExistingAssertion = false;
    let verifiedExisting: { readonly cred: PasskeyCredentialRecord; readonly newSignCount: number } | null = null;

    if (existing.length > 0) {
      const assertion = parsePasskeyAssertion(rec.existingPasskeyAssertion);
      const challengeB64Url = isNonEmptyString(rec.challengeB64Url) ? rec.challengeB64Url : null;
      if (assertion !== null && challengeB64Url !== null) {
        const existingCred = deps.store.getPasskeyCredential(assertion.credentialId);
        const verifier = getPasskeyVerifier(deps);
        const challenge = verifier.getChallenge(challengeB64Url);
        const bodyOrigin = isNonEmptyString(rec.expectedOrigin) ? rec.expectedOrigin : null;
        const expectedOrigin = resolveWebAuthnExpectedOrigin(req, rpId, bodyOrigin);
        if (existingCred !== null && challenge !== null && expectedOrigin !== null) {
          const expectedBindingHash = computeApprovalBindingHash({
            operation: "passkey.register",
            id: credId,
            algorithm: rec.algorithm,
            publicKeyPem: rec.publicKeyPem,
            label,
          });
          const verified = verifier.verifyAssertion({
            credential: existingCred,
            challenge,
            assertion,
            expectedOrigin,
            expectedRpId: rpId,
            expectedBindingHash,
            expectedPurpose: "register",
          });
          if (verified.ok) {
            validExistingAssertion = true;
            verifiedExisting = { cred: existingCred, newSignCount: verified.newSignCount };
          }
        }
      }
    }

    if (!canEnrollCredential(existing.length, validExistingAssertion, bootstrapValid)) {
      const reason =
        existing.length === 0
          ? "first passkey enrollment requires a valid bootstrapSecret"
          : "additional passkey enrollment requires a valid existingPasskeyAssertion";
      return jsonError(403, reason);
    }

    if (deps.store.getPasskeyCredential(credId) !== null) {
      return jsonError(409, `passkey credential already exists: ${credId}`);
    }

    if (verifiedExisting !== null) {
      deps.store.upsertPasskeyCredential({
        ...verifiedExisting.cred,
        signCount: verifiedExisting.newSignCount,
        lastUsedAt: nowIso,
      });
    }

    const saved = deps.store.upsertPasskeyCredential({
      id: credId,
      label,
      rpId,
      algorithm: rec.algorithm,
      publicKeyPem: rec.publicKeyPem,
      signCount: 0,
      createdAt: nowIso,
      lastUsedAt: null,
    });
    return { status: 201, body: { ok: true, credential: serializePasskeyCredential(saved) } };
  }

  const deletePasskeyMatch = /^\/v2\/auth\/passkeys\/([^/]+)$/u.exec(path);
  if (req.method === "DELETE" && deletePasskeyMatch !== null) {
    const credId = decodeURIComponent(deletePasskeyMatch[1] ?? "").trim();
    const preDenied = requirePreStepUpAuth(principal, "policy.write", null, deps);
    if (preDenied !== null) return preDenied;
    if (credId.length === 0) return jsonError(400, "credential id is required");
    const existing = deps.store.getPasskeyCredential(credId);
    if (existing === null) return jsonError(404, `passkey credential not found: ${credId}`);
    const parsed = req.body.trim().length === 0 ? null : parseJsonRecord(req.body);
    if (parsed !== null && !parsed.ok) return jsonError(400, parsed.error);
    const reqBodyRec: JsonRecord = parsed === null ? {} : parsed.value;
    const approval = requireHumanApproval({
      principal,
      reqBodyRec,
      operation: "policy.write",
      workspaceId: null,
      bindingFields: {
        operation: "passkey.revoke",
        credentialId: credId,
      },
      deps,
      req,
    });
    if (!approval.ok) return approval.response;
    const allCreds = deps.store.listPasskeyCredentials();
    if (deps.authConfig.requirePasskeyForApprove === true && allCreds.length <= 1) {
      return jsonError(
        409,
        "cannot revoke the last enrolled passkey while REQUIRE_PASSKEY_APPROVE is enabled; enroll a replacement passkey first",
      );
    }
    const deleted = deps.store.deletePasskeyCredential(credId);
    return {
      status: deleted ? 200 : 404,
      body: { ok: deleted, deleted, id: credId },
    };
  }

  return null;
}

function generateVerifyCode(): string {
  const bytes = randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i += 1) {
    if (i === 3) out += "-";
    const b = bytes[i] ?? 0;
    out += VERIFY_CODE_ALPHABET[b % VERIFY_CODE_ALPHABET.length] ?? "A";
  }
  return out;
}

function normalizeVerifyCode(raw: string): string {
  return raw.replace(/[\s-]+/gu, "").trim().toUpperCase();
}

function hasLoneSurrogateString(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function jsonValueHasLoneSurrogate(root: JsonValue): boolean {
  const stack: JsonValue[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === undefined || cur === null) continue;
    if (isString(cur)) {
      if (hasLoneSurrogateString(cur)) return true;
      continue;
    }
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item);
      continue;
    }
    if (isJsonRecord(cur)) {
      for (const [k, v] of Object.entries(cur)) {
        if (hasLoneSurrogateString(k)) return true;
        stack.push(v);
      }
    }
  }
  return false;
}

function maybePurgeAndPruneHandoffs(store: ControlPlaneStore, nowMs: number, nowIso: string): void {
  const all = store.listHandoffs();
  const hasExpiredPending = all.some((h) => h.status === "pending" && Date.parse(h.expiresAt) <= nowMs);
  if (hasExpiredPending) {
    store.purgeExpiredHandoffs(nowIso);
  }
  const cutoffMs = nowMs - PRUNE_TERMINAL_HANDOFFS_AGE_MS;
  const hasOldTerminal = all.some(
    (h) =>
      (h.status === "claimed" || h.status === "denied" || h.status === "expired") &&
      Date.parse(h.createdAt) < cutoffMs,
  );
  if (hasOldTerminal) {
    store.pruneTerminalHandoffs(new Date(cutoffMs).toISOString());
  }
}

function appendHandoffRulingEvent(opts: {
  readonly deps: ControlPlaneDeps;
  readonly workspaceId: string | null;
  readonly actorId: string;
  readonly ruling: string;
  readonly isHumanOperator: boolean;
  readonly payload: JsonRecord;
  readonly createdAt: string;
}): string {
  if (opts.workspaceId !== null && opts.deps.store.getWorkspace(opts.workspaceId) !== null) {
    const ev = opts.deps.store.appendEvent({
      workspaceId: opts.workspaceId,
      djinnId: null,
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      trustLabel: "trusted",
      isHumanOperator: opts.isHumanOperator,
      sourceEventIds: [],
      payload: opts.payload,
      createdAt: opts.createdAt,
    });
    return ev.event_id;
  }
  const audit = opts.deps.store.appendGlobalAudit({
    id: `aud_${randomUUID().slice(0, 12)}`,
    ruling: opts.ruling,
    actorId: opts.actorId,
    workspaceId: null,
    payload: opts.payload,
    createdAt: opts.createdAt,
  });
  return audit.id;
}

function handleTokenRoutes(
  req: HttpRequestInput,
  path: string,
  principal: AuthPrincipal,
  deps: ControlPlaneDeps,
): HttpResponseOutput | null {
  if (req.method === "GET" && path === "/v2/tokens") {
    const denied = requireAuth(principal, "fleet.read", principal.workspaceId);
    if (denied !== null) return denied;
    const all = deps.store.listApiTokens();
    const visible =
      principal.workspaceId === null
        ? all
        : all.filter((t) => t.workspaceId === principal.workspaceId);
    const tokens = visible.map((t) => ({
      id: t.id,
      label: t.label,
      scope: t.scope,
      isHuman: t.isHuman,
      workspaceId: t.workspaceId,
      expiresAt: t.expiresAt ?? null,
      revokedAt: t.revokedAt,
      createdAt: t.createdAt ?? null,
    }));
    return { status: 200, body: { ok: true, tokens } };
  }

  const revokeMatch = /^\/v2\/tokens\/([^/]+)$/u.exec(path);
  if (req.method === "DELETE" && revokeMatch !== null) {
    const tokenId = decodeURIComponent(revokeMatch[1] ?? "").trim();
    const target = deps.store.listApiTokens().find((t) => t.id === tokenId) ?? null;
    const preDenied = requirePreStepUpAuth(principal, "policy.write", target?.workspaceId ?? null, deps);
    if (preDenied !== null) return preDenied;
    if (tokenId.length === 0 || target === null) {
      return jsonError(404, `token not found: ${tokenId}`, "token_not_found");
    }
    if (target.revokedAt !== null) {
      return jsonError(409, `token is already revoked: ${tokenId}`, "token_already_revoked");
    }
    const parsed = req.body.trim().length === 0 ? null : parseJsonRecord(req.body);
    if (parsed !== null && !parsed.ok) return jsonError(400, parsed.error);
    const reqBodyRec: JsonRecord = parsed === null ? {} : parsed.value;
    const approval = requireHumanApproval({
      principal,
      reqBodyRec,
      operation: "policy.write",
      workspaceId: target.workspaceId,
      bindingFields: {
        operation: "token.revoke",
        tokenId: target.id,
        label: target.label,
        workspaceId: target.workspaceId,
      },
      deps,
      req,
    });
    if (!approval.ok) return approval.response;
    const nowIso = new Date().toISOString();
    const revoked = deps.store.revokeApiToken(target.id, nowIso);
    if (revoked === null) {
      return jsonError(409, `token is already revoked: ${tokenId}`, "token_already_revoked");
    }
    const auditEventId = appendHandoffRulingEvent({
      deps,
      workspaceId: target.workspaceId,
      actorId: approval.principal.actorId,
      ruling: "api_token_revoked",
      isHumanOperator: approval.principal.isHumanSession,
      payload: {
        ruling: "api_token_revoked",
        tokenId: target.id,
        label: target.label,
        scope: target.scope,
        workspaceId: target.workspaceId,
        revokedBy: approval.principal.actorId,
      },
      createdAt: nowIso,
    });
    return {
      status: 200,
      body: {
        ok: true,
        id: revoked.id,
        revokedAt: revoked.revokedAt,
        trustedEventId: auditEventId,
      },
    };
  }

  return null;
}

function handleHandoffRoutes(
  req: HttpRequestInput,
  path: string,
  principal: AuthPrincipal,
  deps: ControlPlaneDeps,
): HttpResponseOutput | null {
  if (req.method === "POST" && path === "/v2/handoffs") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;

    const kind = rec.kind;
    if (kind !== "store_key" && kind !== "pair_device") {
      return jsonError(400, "kind must be 'store_key' or 'pair_device'");
    }
    if (!isNonEmptyString(rec.claimSecretSha256) || !SHA256_HEX_RE.test(rec.claimSecretSha256.trim())) {
      return jsonError(400, "claimSecretSha256 must be a 64-char hex SHA-256 digest");
    }
    const claimSecretSha256 = rec.claimSecretSha256.trim().toLowerCase();

    const rawWs =
      isNonEmptyString(rec.workspaceId)
        ? rec.workspaceId.trim()
        : isNonEmptyString(rec.workspace)
          ? rec.workspace.trim()
          : null;
    const normalizedRawWs = rawWs === null || rawWs === "_global" ? null : rawWs;
    let targetWsId: string | null = null;
    if (normalizedRawWs !== null) {
      const ws = deps.store.getWorkspace(normalizedRawWs);
      if (ws === null) {
        return jsonError(404, `workspace not found: ${normalizedRawWs}`, "workspace_not_found");
      }
      targetWsId = ws.id;
    }

    const denied = requireAuth(principal, "djinn.order", targetWsId);
    if (denied !== null) return denied;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    maybePurgeAndPruneHandoffs(deps.store, nowMs, nowIso);
    const activePendingList = deps.store
      .listHandoffs("pending")
      .filter((h) => Date.parse(h.expiresAt) > nowMs);
    if (activePendingList.length >= MAX_PENDING_HANDOFFS) {
      return jsonError(
        429,
        "too many pending handoffs; confirm or wait for existing requests to expire",
        "too_many_pending_handoffs",
      );
    }
    const actorPendingCount = activePendingList.filter((h) => h.requestedBy === principal.actorId).length;
    if (actorPendingCount >= MAX_PENDING_HANDOFFS_PER_ACTOR) {
      return jsonError(
        429,
        "too many pending handoffs for this requester; confirm, cancel, or wait for existing requests to expire",
        "too_many_pending_handoffs",
      );
    }

    const vaultMasterKeyHex = deps.authConfig.vaultMasterKeyHex;
    if (vaultMasterKeyHex === null) {
      return jsonError(503, "vault master key is not configured", "vault_not_configured");
    }

    const handoffId = `hof_${randomBytes(12).toString("hex")}`;
    const verifyCode = generateVerifyCode();
    const expiresAt = new Date(nowMs + HANDOFF_TTL_MS).toISOString();

    let handoffRecord: ApprovalHandoffRecord;
    if (kind === "store_key") {
      if (!isNonEmptyString(rec.label) || !isNonEmptyString(rec.secret)) {
        return jsonError(400, "label and secret are required for store_key handoffs");
      }
      const label = rec.label.trim();
      if (label.length > 128) return jsonError(400, "label must be at most 128 characters");
      if (rec.secret.length > MAX_HANDOFF_SECRET_LEN) {
        return jsonError(400, `secret exceeds ${String(MAX_HANDOFF_SECRET_LEN)} character limit`);
      }
      const rawProvider = isNonEmptyString(rec.provider) ? rec.provider.trim() : "external-http";
      const provider = parseModelProvider(rawProvider) ?? rawProvider.toLowerCase();
      if (provider.length === 0 || provider.length > 64) {
        return jsonError(400, "provider must be 1 to 64 characters");
      }
      let monthlyBudgetUsd: number | null = null;
      if (rec.monthlyBudgetUsd !== undefined && rec.monthlyBudgetUsd !== null) {
        if (!isFiniteNumber(rec.monthlyBudgetUsd) || rec.monthlyBudgetUsd <= 0) {
          return jsonError(400, "monthlyBudgetUsd must be a positive number or null");
        }
        monthlyBudgetUsd = rec.monthlyBudgetUsd;
      }

      const encrypted = encryptVaultSecret(rec.secret, vaultMasterKeyHex);
      const secretSha256Prefix = createHmac("sha256", Buffer.from(vaultMasterKeyHex, "hex"))
        .update(rec.secret, "utf8")
        .digest("hex")
        .slice(0, 8);
      const meta: JsonRecord = {
        provider,
        label,
        monthlyBudgetUsd,
        secretSha256Prefix,
        secretLength: rec.secret.length,
      };
      handoffRecord = deps.store.createHandoff({
        id: handoffId,
        kind: "store_key",
        status: "pending",
        requestedBy: principal.actorId,
        workspaceId: targetWsId,
        verifyCode,
        claimSecretSha256,
        meta,
        stagedCiphertextHex: encrypted.ciphertextHex,
        stagedNonceHex: encrypted.nonceHex,
        stagedTagHex: encrypted.tagHex,
        resultCiphertextHex: null,
        resultNonceHex: null,
        resultTagHex: null,
        resolvedBy: null,
        trustedEventId: null,
        expiresAt,
        createdAt: nowIso,
        resolvedAt: null,
        claimedAt: null,
      });
    } else {
      const rawScope = isNonEmptyString(rec.scope)
        ? rec.scope.trim().toLowerCase()
        : isNonEmptyString(rec.requestedScope)
          ? rec.requestedScope.trim().toLowerCase()
          : "order";
      if (rawScope === "approve") {
        return jsonError(
          403,
          "paired device tokens are strictly limited to 'read' or 'order' scope and can never hold 'approve'",
          "approve_scope_forbidden",
        );
      }
      if (rawScope !== "read" && rawScope !== "order") {
        return jsonError(400, "scope must be 'read' or 'order'");
      }
      const defaultName = principal.actorId.replace(/^(?:device|token):/u, "") || "paired-device";
      const deviceName = isNonEmptyString(rec.deviceName) ? rec.deviceName.trim() : defaultName;
      if (deviceName.length === 0 || deviceName.length > 64) {
        return jsonError(400, "deviceName must be 1 to 64 characters");
      }
      let ttlDays = DEFAULT_PAIRED_TOKEN_TTL_DAYS;
      if (rec.ttlDays !== undefined && rec.ttlDays !== null) {
        if (
          !isFiniteNumber(rec.ttlDays) ||
          !Number.isInteger(rec.ttlDays) ||
          rec.ttlDays < 1 ||
          rec.ttlDays > MAX_PAIRED_TOKEN_TTL_DAYS
        ) {
          return jsonError(400, `ttlDays must be an integer between 1 and ${String(MAX_PAIRED_TOKEN_TTL_DAYS)}`);
        }
        ttlDays = rec.ttlDays;
      }
      let clientTokenHash: string | null = null;
      if (rec.tokenHash !== undefined && rec.tokenHash !== null) {
        if (!isNonEmptyString(rec.tokenHash) || !SHA256_HEX_RE.test(rec.tokenHash.trim())) {
          return jsonError(400, "tokenHash must be a 64-char hex SHA-256 digest");
        }
        clientTokenHash = rec.tokenHash.trim().toLowerCase();
        if (deps.store.findApiTokenByHash(clientTokenHash) !== null) {
          return jsonError(409, "tokenHash already exists", "token_hash_exists");
        }
      }
      const meta: JsonRecord =
        clientTokenHash !== null
          ? {
              deviceName,
              requestedScope: rawScope,
              ttlDays,
              tokenMode: "client_hash",
              tokenHash: clientTokenHash,
            }
          : {
              deviceName,
              requestedScope: rawScope,
              ttlDays,
              tokenMode: "server_pickup",
            };
      handoffRecord = deps.store.createHandoff({
        id: handoffId,
        kind: "pair_device",
        status: "pending",
        requestedBy: principal.actorId,
        workspaceId: targetWsId,
        verifyCode,
        claimSecretSha256,
        meta,
        stagedCiphertextHex: null,
        stagedNonceHex: null,
        stagedTagHex: null,
        resultCiphertextHex: null,
        resultNonceHex: null,
        resultTagHex: null,
        resolvedBy: null,
        trustedEventId: null,
        expiresAt,
        createdAt: nowIso,
        resolvedAt: null,
        claimedAt: null,
      });
    }

    // Never broadcast `verifyCode` over SSE/poll streams; it is an out-of-band SAS.
    deps.eventsHub.publish({
      name: "approval.requested",
      workspaceId: handoffRecord.workspaceId,
      data: {
        handoffId: handoffRecord.id,
        kind: handoffRecord.kind,
        requestedBy: handoffRecord.requestedBy,
        workspaceId: handoffRecord.workspaceId,
        expiresAt: handoffRecord.expiresAt,
      },
      timestamp: nowIso,
    });

    return {
      status: 201,
      body: {
        ok: true,
        id: handoffRecord.id,
        kind: handoffRecord.kind,
        verifyCode: handoffRecord.verifyCode,
        approvePath: `/v2/ui/approve?handoff=${encodeURIComponent(handoffRecord.id)}`,
        workspaceId: handoffRecord.workspaceId,
        meta: handoffRecord.meta,
        expiresAt: handoffRecord.expiresAt,
      },
    };
  }

  const cancelMatch = /^\/v2\/handoffs\/([^/]+)\/cancel$/u.exec(path);
  if (req.method === "POST" && cancelMatch !== null) {
    const handoffId = decodeURIComponent(cancelMatch[1] ?? "");
    const existing = deps.store.getHandoff(handoffId);
    const denied = requireAuth(principal, "djinn.order", existing?.workspaceId ?? null);
    if (denied !== null) return denied;
    if (existing === null) return jsonError(404, `handoff not found: ${handoffId}`, "handoff_not_found");
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    if (!isNonEmptyString(parsed.value.claimSecret)) {
      return jsonError(400, "claimSecret is required");
    }
    const providedHash = createHash("sha256").update(parsed.value.claimSecret, "utf8").digest("hex");
    if (!constantTimeStringEqual(providedHash, existing.claimSecretSha256.toLowerCase())) {
      return jsonError(403, "invalid claim secret", "invalid_claim_secret");
    }
    const cancelled = deps.store.cancelHandoffOnce(existing.id, new Date().toISOString());
    return {
      status: 200,
      body: {
        ok: true,
        id: existing.id,
        cancelled: cancelled !== null,
        status: cancelled?.status ?? existing.status,
      },
    };
  }

  const confirmMatch = /^\/v2\/handoffs\/([^/]+)\/confirm$/u.exec(path);
  if (req.method === "POST" && confirmMatch !== null) {
    const handoffId = decodeURIComponent(confirmMatch[1] ?? "");
    const existing = deps.store.getHandoff(handoffId);
    const preDenied = requirePreStepUpAuth(principal, "policy.write", existing?.workspaceId ?? null, deps);
    if (preDenied !== null) return preDenied;
    if (existing === null) return jsonError(404, `handoff not found: ${handoffId}`, "handoff_not_found");

    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const decision = parsed.value.decision;
    if (decision !== "approved" && decision !== "denied") {
      return jsonError(400, "decision must be 'approved' or 'denied'");
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    if (existing.status === "expired" || (existing.status === "pending" && Date.parse(existing.expiresAt) <= nowMs)) {
      deps.store.purgeExpiredHandoffs(nowIso);
      return jsonError(410, "handoff has expired", "handoff_expired");
    }
    if (existing.status !== "pending") {
      return jsonError(409, `handoff is already resolved (status=${existing.status})`, "handoff_already_resolved");
    }

    if (
      decision === "approved" &&
      (parsed.value.requireVerifyCode === true || isNonEmptyString(parsed.value.verifyCode))
    ) {
      const supplied = isString(parsed.value.verifyCode) ? normalizeVerifyCode(parsed.value.verifyCode) : "";
      const expected = normalizeVerifyCode(existing.verifyCode);
      if (supplied.length === 0 || !constantTimeStringEqual(supplied, expected)) {
        return jsonError(403, "verify code does not match the terminal code", "invalid_verify_code");
      }
    }

    const approval = requireHumanApproval({
      principal,
      reqBodyRec: parsed.value,
      operation: "policy.write",
      workspaceId: existing.workspaceId,
      bindingFields: {
        operation: "handoff.confirm",
        handoffId: existing.id,
        kind: existing.kind,
        workspaceId: existing.workspaceId,
        verifyCode: existing.verifyCode,
        decision,
      },
      deps,
      req,
    });
    if (!approval.ok) return approval.response;
    const approvedPrincipal = approval.principal;

    if (decision === "denied") {
      const trustedEventId = appendHandoffRulingEvent({
        deps,
        workspaceId: existing.workspaceId,
        actorId: approvedPrincipal.actorId,
        ruling: "handoff_denied",
        isHumanOperator: approvedPrincipal.isHumanSession,
        payload: {
          ruling: "handoff_denied",
          handoffId: existing.id,
          kind: existing.kind,
          verifyCode: existing.verifyCode,
          resolvedBy: approvedPrincipal.actorId,
        },
        createdAt: nowIso,
      });
      const resolved = deps.store.resolveHandoffOnce(existing.id, {
        status: "denied",
        resolvedBy: approvedPrincipal.actorId,
        trustedEventId,
        resolvedAt: nowIso,
      });
      if (resolved === null) {
        return jsonError(409, "handoff is already resolved", "handoff_already_resolved");
      }
      return {
        status: 200,
        body: {
          ok: true,
          id: existing.id,
          kind: existing.kind,
          status: "denied",
          trustedEventId,
        },
      };
    }

    if (existing.kind === "store_key") {
      if (
        existing.stagedCiphertextHex === null ||
        existing.stagedNonceHex === null ||
        existing.stagedTagHex === null
      ) {
        return jsonError(409, "staged credential ciphertext is missing", "staged_secret_missing");
      }
      const provider = isNonEmptyString(existing.meta.provider) ? existing.meta.provider.trim().toLowerCase() : "external-http";
      const label = isNonEmptyString(existing.meta.label) ? existing.meta.label.trim() : "";
      if (label.length === 0) {
        return jsonError(400, "handoff metadata is missing credential label");
      }
      const monthlyBudgetUsd = isFiniteNumber(existing.meta.monthlyBudgetUsd) ? existing.meta.monthlyBudgetUsd : null;

      // Persist the key BEFORE marking the handoff approved and wiping staged ciphertext,
      // so a storage failure leaves the handoff pending instead of losing the secret.
      const savedKey = deps.store.upsertWorkspaceKey({
        id: `key_${randomUUID().slice(0, 12)}`,
        workspaceId: existing.workspaceId,
        provider,
        label,
        ciphertextHex: existing.stagedCiphertextHex,
        nonceHex: existing.stagedNonceHex,
        tagHex: existing.stagedTagHex,
        monthlyBudgetUsd,
        updatedAt: nowIso,
      });

      const trustedEventId = appendHandoffRulingEvent({
        deps,
        workspaceId: existing.workspaceId,
        actorId: approvedPrincipal.actorId,
        ruling: "handoff_store_key_approved",
        isHumanOperator: approvedPrincipal.isHumanSession,
        payload: {
          ruling: "handoff_store_key_approved",
          handoffId: existing.id,
          keyId: savedKey.id,
          provider,
          label,
          workspaceId: existing.workspaceId,
          verifyCode: existing.verifyCode,
          resolvedBy: approvedPrincipal.actorId,
        },
        createdAt: nowIso,
      });

      const resolved = deps.store.resolveHandoffOnce(existing.id, {
        status: "approved",
        resolvedBy: approvedPrincipal.actorId,
        trustedEventId,
        resolvedAt: nowIso,
      });
      if (resolved === null) {
        return jsonError(409, "handoff is already resolved", "handoff_already_resolved");
      }

      const matchKeys = new Set<string>([`missing-key:${provider}`, "missing-key:any"]);
      const candidates =
        existing.workspaceId === null ? deps.store.listCandles() : deps.store.listCandles(existing.workspaceId);
      const closedCandles: string[] = [];
      for (const candle of candidates) {
        if (candle.state !== "lit") continue;
        if (!matchKeys.has(candle.key)) continue;
        deps.store.upsertCandle({
          ...candle,
          state: "answered",
          answerText: `Added '${provider}' API key (${label}) by ${approvedPrincipal.actorId} via QR handoff.`,
          updatedAt: nowIso,
        });
        deps.eventsHub.publish({
          name: "candle.updated",
          workspaceId: candle.workspaceId,
          data: { candleId: candle.id, key: candle.key, state: "answered", provider },
          timestamp: nowIso,
        });
        closedCandles.push(`${candle.workspaceId}/${candle.key}`);
      }

      if (deps.enableModelPrefetch === true && deps.authConfig.vaultMasterKeyHex !== null) {
        getModelCatalog(deps).prefetchForKeyRecord({
          record: savedKey,
          vaultMasterKeyHex: deps.authConfig.vaultMasterKeyHex,
          fetchFn: deps.modelCatalogFetch,
        });
      }

      return {
        status: 200,
        body: {
          ok: true,
          id: existing.id,
          kind: existing.kind,
          status: "approved",
          keyId: savedKey.id,
          provider: savedKey.provider,
          label: savedKey.label,
          workspaceId: savedKey.workspaceId,
          closedCandles,
          trustedEventId,
        },
      };
    }

    // kind === "pair_device"
    const deviceName = isNonEmptyString(existing.meta.deviceName) ? existing.meta.deviceName.trim() : "paired-device";
    const safeScope: "read" | "order" = existing.meta.requestedScope === "read" ? "read" : "order";
    const ttlDays =
      isFiniteNumber(existing.meta.ttlDays) && existing.meta.ttlDays >= 1 && existing.meta.ttlDays <= MAX_PAIRED_TOKEN_TTL_DAYS
        ? Math.floor(existing.meta.ttlDays)
        : DEFAULT_PAIRED_TOKEN_TTL_DAYS;
    const tokenExpiresAt = new Date(nowMs + ttlDays * 86_400_000).toISOString();
    const tokenId = `tok_${randomUUID().slice(0, 12)}`;

    const clientHash =
      existing.meta.tokenMode === "client_hash" && isNonEmptyString(existing.meta.tokenHash)
        ? existing.meta.tokenHash.trim().toLowerCase()
        : null;

    let tokenHashToInsert: string;
    let pickupCipher: { readonly ciphertextHex: string; readonly nonceHex: string; readonly tagHex: string } | null = null;
    if (clientHash !== null) {
      tokenHashToInsert = clientHash;
    } else {
      const vaultMasterKeyHex = deps.authConfig.vaultMasterKeyHex;
      if (vaultMasterKeyHex === null) {
        return jsonError(503, "vault master key is not configured", "vault_not_configured");
      }
      const rawToken = `dar_${randomBytes(24).toString("base64url")}`;
      tokenHashToInsert = hashApiToken(rawToken);
      pickupCipher = encryptVaultSecret(rawToken, vaultMasterKeyHex);
    }

    // Insert API token BEFORE resolving handoff so any DB conflict keeps handoff pending.
    deps.store.addApiToken({
      id: tokenId,
      label: deviceName,
      tokenHash: tokenHashToInsert,
      scope: safeScope,
      isHuman: false,
      workspaceId: existing.workspaceId,
      expiresAt: tokenExpiresAt,
      revokedAt: null,
      createdAt: nowIso,
    });

    const trustedEventId = appendHandoffRulingEvent({
      deps,
      workspaceId: existing.workspaceId,
      actorId: approvedPrincipal.actorId,
      ruling: "handoff_pair_device_approved",
      isHumanOperator: approvedPrincipal.isHumanSession,
      payload: {
        ruling: "handoff_pair_device_approved",
        handoffId: existing.id,
        tokenId,
        deviceName,
        scope: safeScope,
        workspaceId: existing.workspaceId,
        expiresAt: tokenExpiresAt,
        verifyCode: existing.verifyCode,
        resolvedBy: approvedPrincipal.actorId,
      },
      createdAt: nowIso,
    });

    const resolved = deps.store.resolveHandoffOnce(existing.id, {
      status: "approved",
      resolvedBy: approvedPrincipal.actorId,
      trustedEventId,
      resolvedAt: nowIso,
      resultCiphertextHex: pickupCipher?.ciphertextHex ?? null,
      resultNonceHex: pickupCipher?.nonceHex ?? null,
      resultTagHex: pickupCipher?.tagHex ?? null,
    });
    if (resolved === null) {
      return jsonError(409, "handoff is already resolved", "handoff_already_resolved");
    }

    return {
      status: 200,
      body: {
        ok: true,
        id: existing.id,
        kind: existing.kind,
        status: "approved",
        tokenId,
        deviceName,
        scope: safeScope,
        workspaceId: existing.workspaceId,
        expiresAt: tokenExpiresAt,
        trustedEventId,
      },
    };
  }

  const claimMatch = /^\/v2\/handoffs\/([^/]+)\/claim$/u.exec(path);
  if (req.method === "POST" && claimMatch !== null) {
    const handoffId = decodeURIComponent(claimMatch[1] ?? "");
    const existing = deps.store.getHandoff(handoffId);
    const denied = requireAuth(principal, "djinn.order", existing?.workspaceId ?? null);
    if (denied !== null) return denied;
    if (existing === null) return jsonError(404, `handoff not found: ${handoffId}`, "handoff_not_found");

    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    if (!isNonEmptyString(parsed.value.claimSecret)) {
      return jsonError(400, "claimSecret is required");
    }
    const providedHash = createHash("sha256").update(parsed.value.claimSecret, "utf8").digest("hex");
    if (!constantTimeStringEqual(providedHash, existing.claimSecretSha256.toLowerCase())) {
      return jsonError(403, "invalid claim secret", "invalid_claim_secret");
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (existing.status === "pending") {
      if (Date.parse(existing.expiresAt) <= nowMs) {
        deps.store.purgeExpiredHandoffs(nowIso);
        return jsonError(410, "handoff has expired", "handoff_expired");
      }
      return {
        status: 200,
        body: {
          ok: true,
          id: existing.id,
          kind: existing.kind,
          status: "pending",
          expiresAt: existing.expiresAt,
        },
      };
    }

    if (existing.status === "expired") {
      return jsonError(410, "handoff has expired", "handoff_expired");
    }

    if (existing.status === "denied") {
      return {
        status: 200,
        body: {
          ok: true,
          id: existing.id,
          kind: existing.kind,
          status: "denied",
          resolvedBy: existing.resolvedBy,
        },
      };
    }

    if (existing.status === "claimed") {
      return jsonError(409, "handoff has already been claimed", "handoff_already_claimed");
    }

    // status === "approved": enforce pickup window so old approved pickups cannot linger indefinitely.
    const pickupBaseMs = Date.parse(existing.resolvedAt ?? existing.expiresAt);
    if (Number.isFinite(pickupBaseMs) && nowMs > pickupBaseMs + HANDOFF_PICKUP_GRACE_MS) {
      deps.store.claimHandoffOnce(existing.id, nowIso);
      return jsonError(410, "handoff pickup window has expired", "handoff_expired");
    }

    const claimed = deps.store.claimHandoffOnce(existing.id, nowIso);
    if (claimed === null) {
      return jsonError(409, "handoff has already been claimed", "handoff_already_claimed");
    }

    if (claimed.kind === "pair_device") {
      const deviceName = isString(claimed.meta.deviceName) ? claimed.meta.deviceName : "paired-device";
      const scope = claimed.meta.requestedScope === "read" ? "read" : "order";
      if (claimed.meta.tokenMode === "client_hash" && claimed.resultCiphertextHex === null) {
        return {
          status: 200,
          body: {
            ok: true,
            id: claimed.id,
            kind: "pair_device",
            status: "approved",
            tokenActivated: true,
            deviceName,
            scope,
            workspaceId: claimed.workspaceId,
            resolvedBy: claimed.resolvedBy,
          },
        };
      }
      const vaultMasterKeyHex = deps.authConfig.vaultMasterKeyHex;
      if (
        vaultMasterKeyHex === null ||
        claimed.resultCiphertextHex === null ||
        claimed.resultNonceHex === null ||
        claimed.resultTagHex === null
      ) {
        return jsonError(500, "paired token pickup payload is unavailable");
      }
      const token = decryptVaultSecret(
        {
          ciphertextHex: claimed.resultCiphertextHex,
          nonceHex: claimed.resultNonceHex,
          tagHex: claimed.resultTagHex,
        },
        vaultMasterKeyHex,
      );
      return {
        status: 200,
        body: {
          ok: true,
          id: claimed.id,
          kind: "pair_device",
          status: "approved",
          token,
          deviceName,
          scope,
          workspaceId: claimed.workspaceId,
          resolvedBy: claimed.resolvedBy,
        },
      };
    }

    const provider = isString(claimed.meta.provider) ? claimed.meta.provider : "external-http";
    const label = isString(claimed.meta.label) ? claimed.meta.label : "";
    return {
      status: 200,
      body: {
        ok: true,
        id: claimed.id,
        kind: "store_key",
        status: "approved",
        provider,
        label,
        workspaceId: claimed.workspaceId,
        resolvedBy: claimed.resolvedBy,
      },
    };
  }

  return null;
}

function handleMcpEdgeRoutes(
  req: HttpRequestInput,
  path: string,
  principal: AuthPrincipal,
  deps: ControlPlaneDeps,
): HttpResponseOutput | null {
  if (path !== "/v2/mcp/events/edges") return null;

  if (req.method === "GET") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const edges = deps.store.listMcpEdges().map((edge) => ({
      id: edge.id,
      fromWorkspaceId: edge.fromWorkspaceId,
      toWorkspaceId: edge.toWorkspaceId,
      eventName: edge.eventName,
      enabled: edge.enabled,
    }));
    return { status: 200, body: { ok: true, edges } };
  }

  if (req.method === "POST") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (
      !isNonEmptyString(rec.fromWorkspaceId) ||
      !isNonEmptyString(rec.toWorkspaceId) ||
      !isNonEmptyString(rec.eventName)
    ) {
      return jsonError(400, "fromWorkspaceId, toWorkspaceId, and eventName are required");
    }
    const fromWorkspaceId = resolveWorkspaceId(deps.store, rec.fromWorkspaceId.trim());
    const toWorkspaceId = resolveWorkspaceId(deps.store, rec.toWorkspaceId.trim());
    if (fromWorkspaceId === toWorkspaceId) {
      return jsonError(400, "fromWorkspaceId and toWorkspaceId must differ");
    }
    const eventName = rec.eventName.trim();
    const enabled = isBoolean(rec.enabled) ? rec.enabled : true;

    const approval = requireHumanApproval({
      principal,
      reqBodyRec: rec,
      operation: "mcp_edge.approve",
      workspaceId: fromWorkspaceId,
      bindingFields: {
        operation: "mcp_edge.approve",
        fromWorkspaceId,
        toWorkspaceId,
        eventName,
        enabled,
      },
      deps,
      req,
    });
    if (!approval.ok) return approval.response;
    const approvedPrincipal = approval.principal;

    const edgeId = isNonEmptyString(rec.id) ? rec.id.trim() : `edge_${randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    const saved = deps.store.upsertMcpEdge({
      id: edgeId,
      fromWorkspaceId,
      toWorkspaceId,
      eventName,
      enabled,
    });
    const ev = deps.store.appendEvent({
      workspaceId: fromWorkspaceId,
      djinnId: null,
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      trustLabel: "trusted",
      isHumanOperator: approvedPrincipal.isHumanSession,
      sourceEventIds: [],
      payload: {
        ruling: "mcp_edge_approved",
        edgeId: saved.id,
        fromWorkspaceId: saved.fromWorkspaceId,
        toWorkspaceId: saved.toWorkspaceId,
        eventName: saved.eventName,
        enabled: saved.enabled,
        approvedBy: approvedPrincipal.actorId,
      },
      createdAt: nowIso,
    });
    return {
      status: 201,
      body: {
        ok: true,
        edge: {
          id: saved.id,
          fromWorkspaceId: saved.fromWorkspaceId,
          toWorkspaceId: saved.toWorkspaceId,
          eventName: saved.eventName,
          enabled: saved.enabled,
        },
        trustedEventId: ev.event_id,
      },
    };
  }

  return null;
}

function handleJobRoutes(
  req: HttpRequestInput,
  path: string,
  principal: AuthPrincipal,
  deps: ControlPlaneDeps,
): HttpResponseOutput | null {
  const wsJobsMatch = /^\/v2\/workspaces\/([^/]+)\/jobs$/u.exec(path);
  if (wsJobsMatch !== null) {
    const wsId = resolveWorkspaceId(deps.store, decodeURIComponent(wsJobsMatch[1] ?? ""));
    if (req.method === "GET") {
      const denied = requireAuth(principal, "fleet.read", wsId);
      if (denied !== null) return denied;
      const jobs = deps.store.listJobs(wsId).map(serializeJobRecord);
      return { status: 200, body: { ok: true, workspaceId: wsId, jobs } };
    }
    if (req.method === "POST") {
      const denied = requireAuth(principal, "djinn.order", wsId);
      if (denied !== null) return denied;
      const parsed = parseJsonRecord(req.body);
      if (!parsed.ok) return jsonError(400, parsed.error);
      const rec = parsed.value;
      if (!isNonEmptyString(rec.slug) || !isNonEmptyString(rec.title)) {
        return jsonError(400, "slug and title are required");
      }
      const slug = rec.slug.trim();
      const title = rec.title.trim();

      const byId = isNonEmptyString(rec.id) ? deps.store.getJob(rec.id.trim()) : null;
      if (byId !== null && byId.workspaceId !== wsId) {
        return jsonError(403, "forbidden: job id belongs to another workspace", "cross_workspace_id");
      }
      const existing = byId ?? deps.store.listJobs(wsId).find((j) => j.slug === slug) ?? null;

      const triggerRaw = isString(rec.triggerKind) ? rec.triggerKind : (existing?.triggerKind ?? "schedule");
      if (!isJobTriggerKind(triggerRaw)) {
        return jsonError(400, "triggerKind must be 'schedule', 'order', 'vigil', or 'event'");
      }

      let scheduleCron: string | null = existing?.scheduleCron ?? null;
      let scheduleCronChanged = false;
      if (rec.scheduleCron === null) {
        scheduleCron = null;
        scheduleCronChanged = true;
      } else if (rec.scheduleCron !== undefined) {
        if (!isString(rec.scheduleCron)) {
          return jsonError(400, "scheduleCron must be a cron string or null");
        }
        const trimmedCron = rec.scheduleCron.trim();
        scheduleCron = trimmedCron.length > 0 ? trimmedCron : null;
        scheduleCronChanged = true;
      }

      let checkCommand: string | null = existing?.checkCommand ?? null;
      if (rec.checkCommand === null) {
        checkCommand = null;
      } else if (rec.checkCommand !== undefined) {
        if (!isString(rec.checkCommand)) {
          return jsonError(400, "checkCommand must be a string or null");
        }
        const trimmedCmd = rec.checkCommand.trim();
        checkCommand = trimmedCmd.length > 0 ? trimmedCmd : null;
      }

      let nextDueAt: string | null = existing?.nextDueAt ?? null;
      if (scheduleCron !== null && (scheduleCronChanged || nextDueAt === null)) {
        const computed = computeNextCronDueAt(scheduleCron, new Date());
        if (computed === null) {
          return jsonError(400, `invalid scheduleCron expression: ${scheduleCron}`);
        }
        nextDueAt = computed;
      } else if (scheduleCron === null && scheduleCronChanged) {
        nextDueAt = null;
      }
      if (rec.nextDueAt === null) {
        nextDueAt = null;
      } else if (rec.nextDueAt !== undefined) {
        if (!isNonEmptyString(rec.nextDueAt) || Number.isNaN(Date.parse(rec.nextDueAt))) {
          return jsonError(400, "nextDueAt must be a valid ISO timestamp or null");
        }
        nextDueAt = rec.nextDueAt.trim();
      }

      let djinnId: string | null = existing?.djinnId ?? null;
      if (rec.djinnId === null) {
        djinnId = null;
      } else if (rec.djinnId !== undefined) {
        if (!isNonEmptyString(rec.djinnId)) {
          return jsonError(400, "djinnId must be a non-empty string or null");
        }
        const targetDjinn = deps.store.getDjinn(rec.djinnId.trim());
        if (targetDjinn === null) {
          return jsonError(404, `djinn not found: ${rec.djinnId.trim()}`);
        }
        if (targetDjinn.workspaceId !== wsId) {
          return jsonError(403, "forbidden: djinn belongs to another workspace", "cross_workspace_id");
        }
        djinnId = targetDjinn.id;
      }

      const isolationOverride =
        rec.isolationOverride === "container" || rec.isolationOverride === "microvm"
          ? rec.isolationOverride
          : rec.isolationOverride === null
            ? null
            : (existing?.isolationOverride ?? null);

      let skillPath: string | null = existing?.skillPath ?? null;
      if (rec.skillPath === null) {
        skillPath = null;
      } else if (rec.skillPath !== undefined) {
        if (!isString(rec.skillPath)) {
          return jsonError(400, "skillPath must be a safe relative path string or null");
        }
        const validatedSkill = validateJobSkillPath(rec.skillPath);
        if (validatedSkill === null) {
          return jsonError(400, "invalid skillPath: must be a relative repo path without '..' or leading '/'");
        }
        skillPath = validatedSkill;
      }

      let instructions: string | null = existing?.instructions ?? null;
      if (rec.instructions === null) {
        instructions = null;
      } else if (rec.instructions !== undefined) {
        if (!isString(rec.instructions) || rec.instructions.length > MAX_JOB_INSTRUCTIONS_LEN) {
          return jsonError(400, `instructions must be a string up to ${String(MAX_JOB_INSTRUCTIONS_LEN)} characters or null`);
        }
        const trimmedInstr = rec.instructions.trim();
        instructions = trimmedInstr.length > 0 ? trimmedInstr : null;
      }

      let fixedAllowedUrls: readonly string[] | undefined = existing?.fixedAllowedUrls;
      if (rec.fixedAllowedUrls !== undefined) {
        const rawFixed = readStringArray(rec.fixedAllowedUrls);
        if (rawFixed === null || rawFixed.length > MAX_JOB_FIXED_URLS) {
          return jsonError(400, `fixedAllowedUrls must be an array of up to ${String(MAX_JOB_FIXED_URLS)} HTTPS URLs`);
        }
        const validated: string[] = [];
        for (const item of rawFixed) {
          const validUrl = validateJobFixedAllowedUrl(item);
          if (validUrl === null) {
            return jsonError(
              400,
              `invalid fixedAllowedUrls entry '${item}': must be a public https:// URL without credentials, query, or fragment`,
            );
          }
          if (!validated.includes(validUrl)) validated.push(validUrl);
        }
        fixedAllowedUrls = validated;
      }

      const effectiveFixedUrls = fixedAllowedUrls ?? [];
      const readsUntrustedExt =
        effectiveFixedUrls.length > 0
          ? true
          : isBoolean(rec.readsUntrustedExt)
            ? rec.readsUntrustedExt
            : (existing?.readsUntrustedExt ?? false);

      const job: JobRecord = {
        id: existing?.id ?? (isNonEmptyString(rec.id) ? rec.id.trim() : `job_${randomUUID().slice(0, 12)}`),
        workspaceId: wsId,
        djinnId,
        slug,
        title,
        triggerKind: triggerRaw,
        scheduleCron,
        checkCommand,
        isolationOverride,
        readsUntrustedExt,
        paused: isBoolean(rec.paused) ? rec.paused : (existing?.paused ?? false),
        blockedReason: existing?.blockedReason ?? null,
        consecutiveSameFailures: existing?.consecutiveSameFailures ?? 0,
        lastFailureReason: existing?.lastFailureReason ?? null,
        nextDueAt,
        fastPathPin: existing?.fastPathPin ?? null,
        skillPath,
        instructions,
        fixedAllowedUrls: effectiveFixedUrls,
      };
      const saved = deps.store.upsertJob(job);
      return {
        status: existing === null ? 201 : 200,
        body: { ok: true, job: serializeJobRecord(saved) },
      };
    }
  }

  const fastPathMatch = /^\/v2\/workspaces\/([^/]+)\/jobs\/([^/]+)\/fast-path$/u.exec(path);
  if (req.method === "POST" && fastPathMatch !== null) {
    const wsId = resolveWorkspaceId(deps.store, decodeURIComponent(fastPathMatch[1] ?? ""));
    const slug = decodeURIComponent(fastPathMatch[2] ?? "");
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.blobSha) || !isNonEmptyString(rec.imageDigest)) {
      return jsonError(400, "blobSha and imageDigest are required");
    }
    const command = readStringArray(rec.command);
    if (command === null || command.length === 0 || command.some((arg) => arg.trim().length === 0)) {
      return jsonError(400, "command must be a non-empty array of strings");
    }
    if (rec.policyJson !== undefined && !isString(rec.policyJson)) {
      return jsonError(400, "policyJson must be a string");
    }
    const policyJson = isString(rec.policyJson) ? rec.policyJson : "{}";

    const job = deps.store.listJobs(wsId).find((j) => j.slug === slug || j.id === slug) ?? null;
    if (job === null) return jsonError(404, `job not found: ${slug}`);

    const blobSha = rec.blobSha.trim();
    const imageDigest = rec.imageDigest.trim();
    const approval = requireHumanApproval({
      principal,
      reqBodyRec: rec,
      operation: "policy.write",
      workspaceId: wsId,
      bindingFields: {
        operation: "policy.write",
        workspaceId: wsId,
        slug: job.slug,
        blobSha,
        imageDigest,
        command,
        policyJson,
      },
      deps,
      req,
    });
    if (!approval.ok) return approval.response;
    const approvedPrincipal = approval.principal;

    const nowIso = new Date().toISOString();
    const ev = deps.store.appendEvent({
      workspaceId: wsId,
      djinnId: job.djinnId,
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      trustLabel: "trusted",
      isHumanOperator: approvedPrincipal.isHumanSession,
      sourceEventIds: [],
      payload: {
        ruling: "fast_path_pinned",
        jobId: job.id,
        slug: job.slug,
        blobSha,
        imageDigest,
        command: [...command],
        policyJson,
        approvedBy: approvedPrincipal.actorId,
      },
      createdAt: nowIso,
    });

    const fastPathPin: FastPathPin = {
      blobSha,
      imageDigest,
      command: [...command],
      policyJson,
      trustedEventId: ev.event_id,
    };
    const updated = deps.store.upsertJob({ ...job, fastPathPin });
    return {
      status: 200,
      body: {
        ok: true,
        job: serializeJobRecord(updated),
        fastPathPin: {
          blobSha: fastPathPin.blobSha,
          imageDigest: fastPathPin.imageDigest,
          command: [...fastPathPin.command],
          policyJson: fastPathPin.policyJson,
          trustedEventId: fastPathPin.trustedEventId,
        },
        trustedEventId: ev.event_id,
      },
    };
  }

  return null;
}

function handleRunM4Routes(
  req: HttpRequestInput,
  path: string,
  principal: AuthPrincipal,
  deps: ControlPlaneDeps,
): HttpResponseOutput | null {
  const runBlobsPostMatch = /^\/v2\/runs\/([^/]+)\/blobs$/u.exec(path);
  if (req.method === "POST" && runBlobsPostMatch !== null) {
    const runId = decodeURIComponent(runBlobsPostMatch[1] ?? "");
    const run = deps.store.getRun(runId);
    const denied = requireAuth(principal, "djinn.order", run?.workspaceId ?? null);
    if (denied !== null) return denied;
    if (run === null) return jsonError(404, `run not found: ${runId}`);

    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;

    const attempt = isFiniteNumber(rec.attempt) ? Math.floor(rec.attempt) : 1;
    if (!Number.isInteger(attempt) || attempt < 1) {
      return jsonError(400, "attempt must be a positive integer");
    }
    if ((run.attempt ?? 1) !== attempt) {
      return jsonError(409, "stale run attempt");
    }
    if (!isFiniteNumber(rec.turnIndex) || !Number.isInteger(rec.turnIndex) || rec.turnIndex < 0) {
      return jsonError(400, "turnIndex must be a non-negative integer");
    }
    if (!isString(rec.blobKind) || !isRunBlobKind(rec.blobKind)) {
      return jsonError(400, "blobKind must be git_bundle, http_cassette, fast_path_script, or opaque_handle");
    }
    if (!isString(rec.dataBase64)) {
      return jsonError(400, "dataBase64 must be a base64 string");
    }
    const cleanedB64 = rec.dataBase64.replace(/\s+/gu, "");
    if (cleanedB64.length > 0 && !BASE64_STD_RE.test(cleanedB64)) {
      return jsonError(400, "invalid base64 data in dataBase64");
    }
    const buf = Buffer.from(cleanedB64, "base64");
    const data = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);

    const blob = storeEncryptedRunBlob({
      store: deps.store,
      workspaceId: run.workspaceId,
      runId: run.id,
      attempt,
      turnIndex: rec.turnIndex,
      blobKind: rec.blobKind,
      data,
      vaultMasterKeyHex: deps.authConfig.vaultMasterKeyHex,
      allowPlaintextForTest: deps.authConfig.vaultMasterKeyHex === null,
    });
    return {
      status: 201,
      body: {
        ok: true,
        blobId: blob.id,
        sha256: blob.sha256,
        byteLength: blob.byteLength,
      },
    };
  }

  const runBlobGetMatch = /^\/v2\/runs\/([^/]+)\/blobs\/([^/]+)$/u.exec(path);
  if (req.method === "GET" && runBlobGetMatch !== null) {
    const runId = decodeURIComponent(runBlobGetMatch[1] ?? "");
    const blobId = decodeURIComponent(runBlobGetMatch[2] ?? "");
    const run = deps.store.getRun(runId);
    const denied = requireAuth(principal, "fleet.read", run?.workspaceId ?? null);
    if (denied !== null) return denied;
    if (run === null) return jsonError(404, `run not found: ${runId}`);

    const rawRecord = deps.store.getRunBlob(blobId);
    if (rawRecord === null || rawRecord.runId !== run.id || rawRecord.workspaceId !== run.workspaceId) {
      return jsonError(404, `blob not found for run: ${blobId}`);
    }

    try {
      const loaded = loadDecryptedRunBlob({
        store: deps.store,
        blobId,
        expectedContext: {
          workspaceId: run.workspaceId,
          runId: run.id,
          attempt: rawRecord.attempt,
          turnIndex: rawRecord.turnIndex,
          blobKind: rawRecord.blobKind,
        },
        vaultMasterKeyHex: deps.authConfig.vaultMasterKeyHex,
        allowPlaintextForTest: deps.authConfig.vaultMasterKeyHex === null,
      });
      if (loaded === null) return jsonError(404, `blob not found: ${blobId}`);
      return {
        status: 200,
        body: {
          ok: true,
          blobId: loaded.record.id,
          blobKind: loaded.record.blobKind,
          sha256: loaded.record.sha256,
          byteLength: loaded.record.byteLength,
          attempt: loaded.record.attempt,
          turnIndex: loaded.record.turnIndex,
          dataBase64: Buffer.from(loaded.data).toString("base64"),
        },
      };
    } catch (cause) {
      return jsonError(500, cause instanceof Error ? cause.message : String(cause));
    }
  }

  const runJournalMatch = /^\/v2\/runs\/([^/]+)\/journal$/u.exec(path);
  if (req.method === "GET" && runJournalMatch !== null) {
    const runId = decodeURIComponent(runJournalMatch[1] ?? "");
    const run = deps.store.getRun(runId);
    const denied = requireAuth(principal, "fleet.read", run?.workspaceId ?? null);
    if (denied !== null) return denied;
    if (run === null) return jsonError(404, `run not found: ${runId}`);

    const rawAttempt = getQueryParam(req.path, "attempt").trim();
    let attemptFilter: number | undefined;
    if (rawAttempt.length > 0) {
      const parsedAttempt = Number(rawAttempt);
      if (!Number.isInteger(parsedAttempt) || parsedAttempt < 1) {
        return jsonError(400, "attempt query parameter must be a positive integer");
      }
      attemptFilter = parsedAttempt;
    }

    try {
      const decrypted = readDecryptedJournal({
        store: deps.store,
        runId: run.id,
        attempt: attemptFilter,
        vaultMasterKeyHex: deps.authConfig.vaultMasterKeyHex,
        allowPlaintextForTest: deps.authConfig.vaultMasterKeyHex === null,
      });
      const entries = decrypted.map((item) => ({
        id: item.record.id,
        runId: item.record.runId,
        workspaceId: item.record.workspaceId,
        attempt: item.record.attempt,
        turnIndex: item.record.turnIndex,
        trustLabel: item.record.trustLabel,
        sourceEventIds: [...item.record.sourceEventIds],
        wipCommitSha: item.record.wipCommitSha,
        bundleBlobId: item.record.bundleBlobId,
        cassetteBlobId: item.record.cassetteBlobId,
        costUsd: item.record.costUsd,
        createdAt: item.record.createdAt,
        exchange: {
          messages: [...item.exchange.messages],
          assistantText: item.exchange.assistantText,
          toolCalls: [...item.exchange.toolCalls],
          model: item.exchange.model,
          provider: item.exchange.provider,
          inputTokens: item.exchange.inputTokens,
          outputTokens: item.exchange.outputTokens,
        },
      }));
      return { status: 200, body: { ok: true, runId: run.id, entries } };
    } catch (cause) {
      return jsonError(500, cause instanceof Error ? cause.message : String(cause));
    }
  }

  const runResumeMatch = /^\/v2\/runs\/([^/]+)\/resume$/u.exec(path);
  if (req.method === "POST" && runResumeMatch !== null) {
    const runId = decodeURIComponent(runResumeMatch[1] ?? "");
    const run = deps.store.getRun(runId);
    const denied = requireAuth(principal, "djinn.order", run?.workspaceId ?? null);
    if (denied !== null) return denied;
    if (run === null) return jsonError(404, `run not found: ${runId}`);
    if (run.status === "succeeded" || run.status === "cancelled") {
      return jsonError(409, `cannot resume terminal run (status=${run.status})`);
    }

    const parsed = req.body.trim().length === 0 ? null : parseJsonRecord(req.body);
    if (parsed !== null && !parsed.ok) return jsonError(400, parsed.error);
    const rec: JsonRecord = parsed === null ? {} : parsed.value;

    const entries = deps.store.listJournalEntries(run.id);
    const latestEntry = entries[entries.length - 1] ?? null;
    const resumeFromTurn = latestEntry?.turnIndex ?? 0;
    let bundleBlobId: string | null = null;
    let cassetteBlobId: string | null = null;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry === undefined) continue;
      if (bundleBlobId === null && entry.bundleBlobId !== null) {
        bundleBlobId = entry.bundleBlobId;
      }
      if (cassetteBlobId === null && entry.cassetteBlobId !== null) {
        cassetteBlobId = entry.cassetteBlobId;
      }
      if (bundleBlobId !== null && cassetteBlobId !== null) break;
    }
    if (bundleBlobId === null && isNonEmptyString(rec.bundleBlobId)) {
      bundleBlobId = rec.bundleBlobId.trim();
    }
    if (cassetteBlobId === null && isNonEmptyString(rec.cassetteBlobId)) {
      cassetteBlobId = rec.cassetteBlobId.trim();
    }

    const nextAttempt = (run.attempt ?? 1) + 1;
    const updated =
      deps.store.updateRun(run.id, {
        attempt: nextAttempt,
        status: "queued",
        workerId: null,
        failureReason: null,
        finishedAt: null,
      }) ?? { ...run, attempt: nextAttempt, status: "queued" as const };

    deps.onThawRun?.({
      run: updated,
      resumeFromTurn,
      bundleBlobId,
      cassetteBlobId,
    });
    return {
      status: 200,
      body: {
        ok: true,
        runId: run.id,
        attempt: nextAttempt,
        resumeFromTurn,
        bundleBlobId,
        cassetteBlobId,
      },
    };
  }

  const runForkMatch = /^\/v2\/runs\/([^/]+)\/fork$/u.exec(path);
  if (req.method === "POST" && runForkMatch !== null) {
    const runId = decodeURIComponent(runForkMatch[1] ?? "");
    const parentRun = deps.store.getRun(runId);
    const denied = requireAuth(principal, "djinn.order", parentRun?.workspaceId ?? null);
    if (denied !== null) return denied;
    if (parentRun === null) return jsonError(404, `run not found: ${runId}`);

    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isFiniteNumber(rec.forkCount) || !Number.isInteger(rec.forkCount)) {
      return jsonError(400, "forkCount must be an integer");
    }

    let forkFromTurn: number;
    if (rec.forkFromTurn === undefined) {
      const entries = deps.store.listJournalEntries(runId);
      forkFromTurn = entries[entries.length - 1]?.turnIndex ?? 0;
    } else if (isFiniteNumber(rec.forkFromTurn) && Number.isInteger(rec.forkFromTurn) && rec.forkFromTurn >= 0) {
      forkFromTurn = rec.forkFromTurn;
    } else {
      return jsonError(400, "forkFromTurn must be a non-negative integer");
    }

    let requestedModels: readonly string[] | undefined;
    if (rec.requestedModels !== undefined) {
      const models = readStringArray(rec.requestedModels);
      if (models === null) {
        return jsonError(400, "requestedModels must be an array of strings");
      }
      requestedModels = models;
    }

    try {
      const result = prepareForkRuns({
        store: deps.store,
        parentRunId: runId,
        forkFromTurn,
        forkCount: rec.forkCount,
        requestedModels,
        vaultMasterKeyHex: deps.authConfig.vaultMasterKeyHex,
        allowPlaintextForTest: deps.authConfig.vaultMasterKeyHex === null,
      });
      const parentDjinn =
        deps.store.getDjinn(parentRun.djinnId) ?? ensureWorkspaceMasterDjinn(deps.store, parentRun.workspaceId);
      for (const fork of result.forks) {
        deps.onTaskDjinnSpawned?.(parentDjinn, fork.run);
      }
      return {
        status: 201,
        body: {
          ok: true,
          parentRunId: runId,
          forkFromTurn: result.forkFromTurn,
          eventId: result.event.event_id,
          forks: result.forks.map((fork) => ({
            runId: fork.run.id,
            forkIndex: fork.forkIndex,
            branchRef: fork.run.branchRef,
            requestedModel: fork.requestedModel,
            status: deps.store.getRun(fork.run.id)?.status ?? fork.run.status,
            attempt: fork.run.attempt ?? 1,
          })),
        },
      };
    } catch (cause) {
      return jsonError(400, cause instanceof Error ? cause.message : String(cause));
    }
  }

  return null;
}

async function handleApprovalExecuteRoute(
  req: HttpRequestInput,
  path: string,
  principal: AuthPrincipal,
  deps: ControlPlaneDeps,
): Promise<HttpResponseOutput | null> {
  const approvalExecuteMatch = /^\/v2\/approvals\/([^/]+)\/execute$/u.exec(path);
  if (req.method !== "POST" || approvalExecuteMatch === null) return null;

  const approvalId = decodeURIComponent(approvalExecuteMatch[1] ?? "");
  const existing = deps.store.getApproval(approvalId);
  const denied = requireAuth(principal, "djinn.order", existing?.workspaceId ?? null);
  if (denied !== null) return denied;
  if (existing === null) return jsonError(404, `approval not found: ${approvalId}`);

  const run = deps.store.getRun(existing.runId);
  if (run === null) return jsonError(404, `run not found: ${existing.runId}`);

  const parsed = req.body.trim().length === 0 ? null : parseJsonRecord(req.body);
  if (parsed !== null && !parsed.ok) return jsonError(400, parsed.error);
  const rec: JsonRecord = parsed === null ? {} : parsed.value;

  const reqSourceIds = readStringArray(rec.sourceEventIds);
  if (rec.sourceEventIds !== undefined && reqSourceIds === null) {
    return jsonError(400, "sourceEventIds must be an array of strings");
  }

  const method = isNonEmptyString(rec.method)
    ? rec.method.trim().toUpperCase()
    : isNonEmptyString(existing.method)
      ? existing.method.trim().toUpperCase()
      : null;
  const url = isNonEmptyString(rec.url)
    ? rec.url.trim()
    : isNonEmptyString(rec.targetUrl)
      ? rec.targetUrl.trim()
      : isNonEmptyString(existing.targetUrl)
        ? existing.targetUrl.trim()
        : null;
  const credentialLabel = isNonEmptyString(rec.credentialLabel)
    ? rec.credentialLabel.trim()
    : isNonEmptyString(existing.credentialLabel)
      ? existing.credentialLabel.trim()
      : null;
  const expiresAt = isNonEmptyString(rec.expiresAt)
    ? rec.expiresAt.trim()
    : isNonEmptyString(existing.expiresAt)
      ? existing.expiresAt.trim()
      : null;
  const rawContentType = isNonEmptyString(rec.contentType) ? rec.contentType.trim() : "application/json";
  const baseMediaType = (rawContentType.split(";")[0] ?? "").trim().toLowerCase();
  if (!ALLOWED_APPROVAL_CONTENT_TYPES.has(baseMediaType)) {
    return jsonError(400, `unsupported contentType for approved write: ${rawContentType}`);
  }
  const contentType = baseMediaType;
  const attempt = isFiniteNumber(rec.attempt)
    ? Math.floor(rec.attempt)
    : (existing.attempt ?? run.attempt ?? 1);

  if (method === null || url === null || credentialLabel === null || expiresAt === null) {
    return jsonError(400, "method, url, credentialLabel, and expiresAt are required");
  }
  if (!isNonEmptyString(existing.payloadSha256)) {
    return jsonError(400, "approval record is missing payloadSha256");
  }

  let finalPayloadBytes: Uint8Array | string = "";
  if (isString(rec.payloadBase64)) {
    const cleaned = rec.payloadBase64.replace(/\s+/gu, "");
    if (cleaned.length > 0 && !BASE64_STD_RE.test(cleaned)) {
      return jsonError(400, "invalid payloadBase64 encoding");
    }
    const buf = Buffer.from(cleaned, "base64");
    finalPayloadBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else if (isString(rec.finalPayloadBytes)) {
    finalPayloadBytes = rec.finalPayloadBytes;
  } else if (isString(rec.payload)) {
    finalPayloadBytes = rec.payload;
  } else if (isString(rec.body)) {
    finalPayloadBytes = rec.body;
  }

  if (existing.status !== "approved") {
    return jsonError(403, `approval '${approvalId}' is not approved (status=${existing.status})`);
  }
  if ((existing.consumedAt ?? null) !== null) {
    return jsonError(409, `approval '${approvalId}' was already consumed`);
  }

  const currentRunAttempt = run.attempt ?? 1;
  if (currentRunAttempt !== attempt) {
    return jsonError(409, `run attempt mismatch (expected ${String(attempt)}, current ${String(currentRunAttempt)})`);
  }

  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresMs)) {
    return jsonError(400, "invalid expiresAt timestamp");
  }
  const nowMs = Date.now();
  if (nowMs > expiresMs) {
    return jsonError(410, `approval '${approvalId}' has expired`);
  }

  const computedHash = computeApprovalPayloadHash({
    capability: existing.capability,
    method,
    url,
    credentialLabel,
    finalPayloadBytes,
    attempt,
    expiresAt,
  });
  if (!constantTimeStringEqual(computedHash.toLowerCase(), existing.payloadSha256.toLowerCase())) {
    return jsonError(403, "approval payload SHA-256 mismatch (request tampered or stale)");
  }

  const vaultMasterKeyHex = deps.authConfig.vaultMasterKeyHex;
  if (vaultMasterKeyHex === null) {
    return jsonError(503, "vault master key is not configured");
  }
  const wsKeys = deps.store.listWorkspaceKeys(existing.workspaceId);
  const globalKeys = deps.store.listWorkspaceKeys(null);
  const keyRec =
    wsKeys.find((k) => k.label === credentialLabel || k.provider === credentialLabel) ??
    globalKeys.find((k) => k.label === credentialLabel || k.provider === credentialLabel);
  if (keyRec === undefined) {
    return jsonError(422, `vault credential not found: ${credentialLabel}`);
  }
  if (LLM_VAULT_PROVIDERS.has(keyRec.provider.toLowerCase())) {
    return jsonError(
      403,
      `LLM provider key '${keyRec.provider}' cannot be exported through approved external writes`,
      "llm_provider_key_forbidden",
    );
  }

  let initialUrl: URL;
  try {
    initialUrl = new URL(url);
  } catch {
    return jsonError(400, "invalid target URL");
  }
  if (initialUrl.protocol !== "https:") {
    return jsonError(403, `approved write requires https:// target URL, got ${initialUrl.protocol}`);
  }
  if (initialUrl.username.length > 0 || initialUrl.password.length > 0) {
    return jsonError(403, "approved write target URL must not contain embedded credentials");
  }
  const initialHost = initialUrl.hostname.toLowerCase();
  if (isPrivateOrMetadataIpOrHost(initialHost)) {
    return jsonError(403, `approved write target host '${initialHost}' is private or metadata`);
  }
  const allowedDomains = deps.bayWriteAllowedDomains ?? [];
  if (allowedDomains.length === 0 || !allowedDomains.some((d) => hostMatchesAllowedDomain(initialHost, d))) {
    return jsonError(403, `approved write target host '${initialHost}' is not in BAY_WRITE_ALLOWED_DOMAINS`);
  }

  const nowIso = new Date(nowMs).toISOString();
  const consumed = deps.store.consumeApprovalOnce(approvalId, nowIso);
  if (consumed === null) {
    return jsonError(409, `approval '${approvalId}' was already consumed`);
  }

  const sourceEventSet = new Set<string>([
    ...(existing.sourceEventIds ?? []),
    ...(run.taintSourceEventIds ?? []),
    ...(reqSourceIds ?? []),
  ]);
  const sourceEventIds = [...sourceEventSet].filter((id) => id.trim().length > 0);

  const execResult = await executeApprovedWriteOnBay({
    request: {
      approvalId,
      workspaceId: existing.workspaceId,
      runId: existing.runId,
      attempt,
      capability: existing.capability,
      method,
      url,
      credentialLabel,
      contentType,
      finalPayloadBytes,
      sourceEventIds,
      expiresAt,
    },
    approvalRecord: existing,
    currentRunAttempt,
    expectedPayloadSha256: existing.payloadSha256,
    resolveCredentialHeaders: (input) => {
      if (input.targetHost.toLowerCase() !== initialHost) {
        return [];
      }
      const plaintextSecret = decryptVaultSecret(
        { ciphertextHex: keyRec.ciphertextHex, nonceHex: keyRec.nonceHex, tagHex: keyRec.tagHex },
        vaultMasterKeyHex,
      ).trim();
      const authHeaderValue = /^(?:Basic|Bearer)\s+/iu.test(plaintextSecret)
        ? plaintextSecret
        : `Bearer ${plaintextSecret}`;
      return [{ name: "authorization", value: authHeaderValue }];
    },
    fetchFn: deps.bayWriteFetchFn,
    allowedDomains,
    nowMs,
    consumedApprovals: getStoreConsumedApprovals(deps.store),
  });

  const ev = deps.store.appendEvent({
    workspaceId: existing.workspaceId,
    djinnId: existing.djinnId,
    runId: existing.runId,
    kind: "djinn.tool_call",
    zone: "untrusted",
    trustLabel: run.trustLabel ?? "untrusted_internal",
    isHumanOperator: false,
    sourceEventIds,
    payload: {
      action: "bay_approved_write",
      approvalId,
      capability: existing.capability,
      method,
      url,
      credentialLabel,
      payloadSha256: execResult.ok ? execResult.payloadSha256 : existing.payloadSha256,
      ok: execResult.ok,
      status: execResult.status,
      redirectCount: execResult.ok ? execResult.redirectCount : 0,
      error: execResult.ok ? null : execResult.error,
    },
    createdAt: nowIso,
  });

  if (!execResult.ok) {
    return {
      status: execResult.status,
      body: { ok: false, error: execResult.error, eventId: ev.event_id },
    };
  }

  return {
    status: 200,
    body: {
      ok: true,
      approvalId,
      status: execResult.status,
      responsePreview: execResult.responsePreview,
      payloadSha256: execResult.payloadSha256,
      sourceEventIds: [...execResult.sourceEventIds],
      redirectCount: execResult.redirectCount,
      eventId: ev.event_id,
    },
  };
}

/** Pure HTTP request dispatcher for the Control Plane API and SEP-3415 MCP Events. */
export async function handleControlPlaneRequest(
  req: HttpRequestInput,
  deps: ControlPlaneDeps,
): Promise<HttpResponseOutput> {
  try {
    return await dispatchControlPlaneRequest(req, deps);
  } catch (cause) {
    if (cause instanceof URIError) {
      return jsonError(400, "malformed URL percent-encoding", "invalid_uri_encoding");
    }
    return jsonError(500, cause instanceof Error ? cause.message : "internal server error", "internal_error");
  }
}

async function dispatchControlPlaneRequest(
  req: HttpRequestInput,
  deps: ControlPlaneDeps,
): Promise<HttpResponseOutput> {
  if (Buffer.byteLength(req.body, "utf8") > MAX_HTTP_BODY_BYTES) {
    return jsonError(413, `request body exceeds ${String(MAX_HTTP_BODY_BYTES)} byte limit`, "payload_too_large");
  }
  if (req.path.includes("\0") || req.body.includes("\0")) {
    return jsonError(400, "request must not contain NUL bytes", "invalid_nul_byte");
  }
  if (hasLoneSurrogateString(req.path) || hasLoneSurrogateString(req.body)) {
    return jsonError(400, "request must not contain unpaired UTF-16 surrogates", "invalid_utf16_surrogate");
  }
  if (req.body.trim().length > 0) {
    const bodyCheck = parseJsonValue(req.body);
    if (!bodyCheck.ok && bodyCheck.error.includes("NUL")) {
      return jsonError(400, "request JSON must not contain NUL bytes", "invalid_nul_byte");
    }
    if (bodyCheck.ok && jsonValueHasLoneSurrogate(bodyCheck.value)) {
      return jsonError(400, "request JSON must not contain unpaired UTF-16 surrogates", "invalid_utf16_surrogate");
    }
  }
  const path = req.path.split("?")[0] ?? req.path;

  if (req.method === "GET" && path === "/healthcheck") {
    return { status: 200, body: { ok: true, service: "darius-v2" } };
  }

  const auth = authenticateRequest(
    {
      host: req.host,
      remoteIp: req.remoteIp,
      authorization: req.authorization,
      tailnetDevice: req.tailnetDevice,
    },
    deps.authConfig,
    deps.store,
  );
  if (!auth.ok) return jsonError(auth.status, auth.error);
  const { principal } = auth;

  const csrfDenied = checkRequestCsrf(req);
  if (csrfDenied !== null) return csrfDenied;

  const passkeyResponse = handlePasskeyRoutes(req, path, principal, deps);
  if (passkeyResponse !== null) return passkeyResponse;

  const tokenResponse = handleTokenRoutes(req, path, principal, deps);
  if (tokenResponse !== null) return tokenResponse;

  const handoffResponse = handleHandoffRoutes(req, path, principal, deps);
  if (handoffResponse !== null) return handoffResponse;

  const mcpEdgeResponse = handleMcpEdgeRoutes(req, path, principal, deps);
  if (mcpEdgeResponse !== null) return mcpEdgeResponse;

  const jobResponse = handleJobRoutes(req, path, principal, deps);
  if (jobResponse !== null) return jobResponse;

  const runM4Response = handleRunM4Routes(req, path, principal, deps);
  if (runM4Response !== null) return runM4Response;

  const approvalExecuteResponse = await handleApprovalExecuteRoute(req, path, principal, deps);
  if (approvalExecuteResponse !== null) return approvalExecuteResponse;

  if (req.method === "GET" && path === "/v2/dashboard") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const snap = buildDashboard(deps.store, deps.onApprovalResolved);
    return {
      status: 200,
      body: {
        generatedAt: snap.generatedAt,
        djinns: snap.djinns.map((d) => ({ ...d })),
        litCandles: snap.litCandles.map((c) => ({ ...c })),
        pendingApprovals: snap.pendingApprovals,
        dueJobs: snap.dueJobs,
        failingVigils: snap.failingVigils,
        onlineWorkers: snap.onlineWorkers,
      },
    };
  }

  // GET /v2/djinns/:idOrWorkspace/thread?limit=50
  const threadMatch = /^\/v2\/djinns\/([^/]+)\/thread$/u.exec(path);
  if (req.method === "GET" && threadMatch !== null) {
    const target = decodeURIComponent(threadMatch[1] ?? "");
    const rawLimit = Number(getQueryParam(req.path, "limit") || "50");
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 50;

    const matchedWs = deps.store.listWorkspaces().find((w) => w.id === target || w.slug === target) ?? null;
    const djinn =
      deps.store.getDjinn(target) ??
      (matchedWs !== null ? deps.store.findMasterDjinn(matchedWs.id) : deps.store.findMasterDjinn(target));
    const scopeWs = djinn?.workspaceId ?? matchedWs?.id ?? target;
    const denied = requireAuth(principal, "djinn.status", scopeWs);
    if (denied !== null) return denied;

    if (djinn === null) {
      return {
        status: 200,
        body: { ok: true, djinn: null, messages: [], pendingCount: 0, activeRun: null },
      };
    }

    const events = deps.store
      .listEventsSince(0, djinn.workspaceId)
      .filter((ev) => ev.djinn_id === djinn.id && (ev.kind === "djinn.message" || ev.kind === "djinn.reply"));

    const items = events.slice(-limit).map((ev) => {
      const p = ev.payload;
      const role: "operator" | "djinn" | "system" =
        ev.kind === "djinn.reply"
          ? "djinn"
          : p.senderKind === "system"
            ? "system"
            : "operator";
      const toolsRaw = Array.isArray(p.toolsUsed) ? p.toolsUsed.filter((t): t is string => isString(t)) : [];
      return {
        id: ev.event_id,
        role,
        senderId: isString(p.senderId) ? p.senderId : role === "djinn" ? djinn.id : "operator",
        zone: ev.zone,
        body: isString(p.body) ? p.body : "",
        branchRef: isString(p.branchRef) ? p.branchRef : null,
        model: isString(p.model) ? p.model : null,
        costUsd: isFiniteNumber(p.costUsd) ? p.costUsd : null,
        toolsUsed: toolsRaw,
        createdAt: ev.created_at,
      };
    });

    const pendingCount = deps.store.listPendingMessages(djinn.id).length;
    const activeRun =
      deps.store
        .listRuns(djinn.workspaceId)
        .find((r) => r.djinnId === djinn.id && (r.status === "running" || r.status === "queued")) ?? null;

    return {
      status: 200,
      body: {
        ok: true,
        djinn: {
          id: djinn.id,
          workspaceId: djinn.workspaceId,
          role: djinn.role,
          title: djinn.title,
          status: djinn.status,
          model: djinn.model,
        },
        messages: items,
        pendingCount,
        activeRun:
          activeRun === null
            ? null
            : { id: activeRun.id, status: activeRun.status, createdAt: activeRun.createdAt },
      },
    };
  }

  // POST /v2/djinns/:idOrWorkspace/messages
  const msgMatch = /^\/v2\/djinns\/([^/]+)\/messages$/u.exec(path);
  if (req.method === "POST" && msgMatch !== null) {
    const target = decodeURIComponent(msgMatch[1] ?? "");
    const matchedWs = deps.store.listWorkspaces().find((w) => w.id === target || w.slug === target) ?? null;
    const canonicalWsId = matchedWs?.id ?? target;
    const existing = deps.store.getDjinn(target) ?? ensureWorkspaceMasterDjinn(deps.store, canonicalWsId);
    const denied = requireAuth(principal, "djinn.steer", existing.workspaceId);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok || !isNonEmptyString(parsed.value.body)) return jsonError(400, "body must be a non-empty string");
    const branch = parsed.value.branchRef;
    const branchRef = branch === undefined || branch === null ? null : isNonEmptyString(branch) ? branch : null;

    const msg = enqueueDjinnMessage(deps.store, {
      djinnId: existing.id,
      senderKind: principal.isHumanSession ? "operator" : "mcp",
      senderId: principal.actorId,
      zone: principal.isHumanSession ? "trusted" : "untrusted",
      isHumanOperator: principal.isHumanSession,
      body: parsed.value.body,
      branchRef,
    });
    deps.onDjinnMessage?.(msg);
    return { status: 200, body: { ok: true, messageId: msg.id, djinnId: existing.id, seq: msg.seq } };
  }

  // POST /v2/djinns/:workspace/handoff
  const handoffMatch = /^\/v2\/djinns\/([^/]+)\/handoff$/u.exec(path);
  if (req.method === "POST" && handoffMatch !== null) {
    const target = decodeURIComponent(handoffMatch[1] ?? "");
    const matchedWs = deps.store.listWorkspaces().find((w) => w.id === target || w.slug === target) ?? null;
    const wsId = matchedWs?.id ?? target;
    const denied = requireAuth(principal, "djinn.handoff", wsId);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.title) || !isNonEmptyString(rec.branchRef)) {
      return jsonError(400, "title and branchRef are required");
    }
    const repoSlug = isNonEmptyString(rec.repoSlug) ? rec.repoSlug : (matchedWs?.slug ?? target);
    const baseCommitSha = isNonEmptyString(rec.baseCommitSha) ? rec.baseCommitSha : "HEAD";
    const checked = validateBranchHandoff({
      repoSlug,
      branchRef: rec.branchRef,
      baseCommitSha,
      source: principal.isHumanSession ? "operator_manual" : "djinn",
    });
    if (!checked.ok) return jsonError(400, checked.error);
    const nowIso = new Date().toISOString();
    const requestedModel = isNonEmptyString(rec.model) ? rec.model.trim() : null;
    const task = spawnTaskDjinn(deps.store, {
      workspaceId: wsId,
      title: rec.title,
      model: requestedModel,
      handoff: checked.value,
      nowIso,
    });
    const rawNote = isNonEmptyString(rec.instructions)
      ? rec.instructions.trim()
      : isNonEmptyString(rec.note)
        ? rec.note.trim()
        : "";
    if (rawNote.length > 0) {
      enqueueDjinnMessage(deps.store, {
        djinnId: task.id,
        senderKind: principal.isHumanSession ? "operator" : "mcp",
        senderId: principal.actorId,
        zone: principal.isHumanSession ? "trusted" : "untrusted",
        isHumanOperator: principal.isHumanSession,
        body: rawNote,
        branchRef: task.branchRef,
        nowIso,
      });
    }
    const run = deps.store.createRun({
      id: `run_${randomUUID().slice(0, 12)}`,
      workspaceId: wsId,
      djinnId: task.id,
      jobId: null,
      workerId: null,
      idempotencyKey: `handoff:${task.id}:${nowIso}`,
      status: "queued",
      isolation: matchedWs?.defaultIsolation ?? "container",
      branchRef: task.branchRef,
      commitSha: null,
      failureReason: null,
      costUsd: 0,
      createdAt: nowIso,
      finishedAt: null,
    });
    deps.onTaskDjinnSpawned?.(task, run);
    return {
      status: 201,
      body: {
        ok: true,
        djinnId: task.id,
        runId: run.id,
        branchRef: task.branchRef,
        status: deps.store.getRun(run.id)?.status ?? run.status,
      },
    };
  }

  // POST /v2/worker/llm-step (Control Plane LLM Proxy: decrypted keys never leave Control Plane memory)
  if (req.method === "POST" && path === "/v2/worker/llm-step") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.runId) || !isNonEmptyString(rec.workspaceId) || !Array.isArray(rec.messages)) {
      return jsonError(400, "runId, workspaceId, and messages array are required");
    }
    const denied = requireAuth(principal, "djinn.order", rec.workspaceId);
    if (denied !== null) return denied;

    const attempt = isFiniteNumber(rec.attempt) ? Math.floor(rec.attempt) : 1;
    if (!Number.isInteger(attempt) || attempt < 1) {
      return jsonError(400, "attempt must be a positive integer");
    }

    const rawExternalTaint = readStringArray(rec.externalTaintEventIds);
    if (rec.externalTaintEventIds !== undefined && rawExternalTaint === null) {
      return jsonError(400, "externalTaintEventIds must be an array of strings");
    }
    const externalTaintEventIds = (rawExternalTaint ?? []).filter((id) => id.trim().length > 0);

    const rawFixedAllowedUrls = readStringArray(rec.fixedAllowedUrls);
    if (rec.fixedAllowedUrls !== undefined && rawFixedAllowedUrls === null) {
      return jsonError(400, "fixedAllowedUrls must be an array of strings");
    }
    const fixedAllowedUrls = (rawFixedAllowedUrls ?? []).filter((url) => url.trim().length > 0);

    // Sweep expired pending approvals before checking run.status so a worker whose
    // local approval timer fires ahead of the periodic tick does not hit a spurious 409.
    expireStaleApprovals(deps.store, new Date().toISOString(), deps.onApprovalResolved);

    const run = deps.store.getRun(rec.runId);
    if (run === null || run.workspaceId !== rec.workspaceId) {
      return jsonError(404, "unknown run for workspace");
    }
    if ((run.attempt ?? 1) !== attempt) {
      return jsonError(409, "stale run attempt");
    }
    if (run.status !== "running") {
      return jsonError(409, `run is not active (status=${run.status})`);
    }

    const alreadySealed = run.trustLabel === "untrusted_external";
    let effectiveTrustLabel: TrustLabel = run.trustLabel ?? "untrusted_internal";
    let effectiveSourceEventIds: readonly string[] = [...(run.taintSourceEventIds ?? [])];
    if (externalTaintEventIds.length > 0) {
      const merged = new Set<string>(effectiveSourceEventIds);
      for (const evId of externalTaintEventIds) {
        merged.add(evId);
      }
      effectiveTrustLabel = "untrusted_external";
      effectiveSourceEventIds = [...merged];
      deps.store.updateRun(run.id, {
        trustLabel: effectiveTrustLabel,
        taintSourceEventIds: effectiveSourceEventIds,
      });
      if (!alreadySealed) {
        const sealedAllowedUrls = filterBayAllowedFixedUrls(
          fixedAllowedUrls,
          deps.bayWriteAllowedDomains,
        );
        deps.onRunTaintSealed?.({
          runId: run.id,
          attempt,
          fixedAllowedUrls: sealedAllowedUrls,
          sourceEventIds: effectiveSourceEventIds,
        });
      }
    }

    const nowIso = new Date().toISOString();
    const ws = deps.store.getWorkspace(rec.workspaceId);
    if (ws !== null && ws.dailySpendCap !== null) {
      const spentToday = computeWorkspaceSpendToday(deps.store, ws.id, nowIso);
      if (spentToday >= ws.dailySpendCap) {
        return jsonError(402, `workspace dailySpendCap reached ($${spentToday.toFixed(4)} >= $${ws.dailySpendCap.toFixed(2)})`);
      }
    }

    const requested = isNonEmptyString(rec.requestedModel) ? rec.requestedModel : "balanced";
    const resolved = resolveModelOrLightCandle({
      store: deps.store,
      eventsHub: deps.eventsHub,
      workspaceId: rec.workspaceId,
      ritualSlug: `run:${run.id}`,
      requested,
      nowIso,
    });
    if (!resolved.resolved) {
      return {
        status: 422,
        body: {
          ok: false,
          error: `missing ${resolved.failure.missingProvider} API key for '${resolved.failure.requested}'`,
          candleKey: resolved.candle.key,
        },
      };
    }

    const selection = resolved.selection;
    let apiKey = "";
    if (deps.providerFactory === undefined) {
      if (deps.authConfig.vaultMasterKeyHex === undefined || deps.authConfig.vaultMasterKeyHex === null) {
        return jsonError(503, "vault master key is not configured");
      }
      const wsKeys = deps.store.listWorkspaceKeys(rec.workspaceId);
      const globalKeys = deps.store.listWorkspaceKeys(null);
      const keyRec =
        wsKeys.find((k) => parseModelProvider(k.provider) === selection.provider) ??
        globalKeys.find((k) => parseModelProvider(k.provider) === selection.provider);
      if (keyRec === undefined) {
        return jsonError(422, `vault key missing for provider '${selection.provider}'`);
      }
      apiKey = decryptVaultSecret(
        { ciphertextHex: keyRec.ciphertextHex, nonceHex: keyRec.nonceHex, tagHex: keyRec.tagHex },
        deps.authConfig.vaultMasterKeyHex,
      );
    }

    const messages: PiTurnMessage[] = [];
    for (const rawMsg of rec.messages) {
      if (!isJsonRecord(rawMsg) || !isString(rawMsg.role) || !isString(rawMsg.content)) continue;
      if (rawMsg.role !== "system" && rawMsg.role !== "user" && rawMsg.role !== "assistant" && rawMsg.role !== "tool") {
        continue;
      }
      let parsedCalls: PiToolCall[] | undefined;
      if (Array.isArray(rawMsg.toolCalls) && rawMsg.toolCalls.length > 0) {
        parsedCalls = [];
        for (const rawCall of rawMsg.toolCalls) {
          if (!isJsonRecord(rawCall) || !isString(rawCall.id) || !isString(rawCall.name)) continue;
          const entry: PiToolCall = isString(rawCall.thoughtSignature)
            ? {
                id: rawCall.id,
                name: rawCall.name,
                input: isJsonRecord(rawCall.input) ? rawCall.input : {},
                thoughtSignature: rawCall.thoughtSignature,
              }
            : {
                id: rawCall.id,
                name: rawCall.name,
                input: isJsonRecord(rawCall.input) ? rawCall.input : {},
              };
          parsedCalls.push(entry);
        }
      }
      messages.push({
        role: rawMsg.role,
        content: rawMsg.content,
        toolCalls: parsedCalls !== undefined && parsedCalls.length > 0 ? parsedCalls : undefined,
        toolCallId: isString(rawMsg.toolCallId) ? rawMsg.toolCallId : undefined,
        toolName: isString(rawMsg.toolName) ? rawMsg.toolName : undefined,
      });
    }

    const tools: PiToolDefinition[] | undefined = Array.isArray(rec.tools)
      ? rec.tools
          .filter((t): t is Record<string, JsonValue> => isJsonRecord(t) && isString(t.name) && isString(t.description))
          .map((t) => ({
            name: String(t.name),
            description: String(t.description),
            parameters: isJsonRecord(t.parameters) ? t.parameters : { type: "object", properties: {} },
          }))
      : undefined;

    const provider =
      deps.providerFactory !== undefined
        ? deps.providerFactory({ provider: selection.provider, model: selection.model, apiKey })
        : createPiModelProvider({ provider: selection.provider, model: selection.model, apiKey });

    const output = await provider.step(messages, tools);
    const safeCostUsd = Number.isFinite(output.costUsd) && output.costUsd >= 0 ? output.costUsd : 0;
    deps.store.addRunCost(run.id, safeCostUsd);

    const latestRun = deps.store.getRun(run.id);
    if (latestRun === null || (latestRun.attempt ?? 1) !== attempt) {
      return jsonError(409, "stale run attempt");
    }

    const serializedCalls: JsonRecord[] = output.toolCalls.map((c): JsonRecord => {
      if (c.thoughtSignature !== undefined) {
        return { id: c.id, name: c.name, input: c.input, thoughtSignature: c.thoughtSignature };
      }
      return { id: c.id, name: c.name, input: c.input };
    });
    const serializedMessages: JsonRecord[] = messages.map((m): JsonRecord => {
      const toolCalls: JsonRecord[] | null =
        m.toolCalls !== undefined && m.toolCalls.length > 0
          ? m.toolCalls.map((tc): JsonRecord =>
              tc.thoughtSignature !== undefined
                ? { id: tc.id, name: tc.name, input: tc.input, thoughtSignature: tc.thoughtSignature }
                : { id: tc.id, name: tc.name, input: tc.input },
            )
          : null;
      return {
        role: m.role,
        content: m.content,
        toolCalls,
        toolCallId: m.toolCallId ?? null,
        toolName: m.toolName ?? null,
      };
    });

    const turnIndex = deps.store.listJournalEntries(run.id, attempt).length + 1;
    const wipCommitSha = isNonEmptyString(rec.wipCommitSha) ? rec.wipCommitSha.trim() : null;
    const bundleBlobId = isNonEmptyString(rec.bundleBlobId) ? rec.bundleBlobId.trim() : null;
    const cassetteBlobId = isNonEmptyString(rec.cassetteBlobId) ? rec.cassetteBlobId.trim() : null;

    recordEncryptedTurn({
      store: deps.store,
      runId: run.id,
      workspaceId: run.workspaceId,
      attempt,
      turnIndex,
      trustLabel: effectiveTrustLabel,
      sourceEventIds: effectiveSourceEventIds,
      wipCommitSha,
      bundleBlobId,
      cassetteBlobId,
      exchange: {
        messages: serializedMessages,
        assistantText: output.assistantText,
        toolCalls: serializedCalls,
        model: selection.model,
        provider: selection.provider,
        inputTokens: output.inputTokens,
        outputTokens: output.outputTokens,
      },
      costUsd: safeCostUsd,
      vaultMasterKeyHex: deps.authConfig.vaultMasterKeyHex,
      allowPlaintextForTest: deps.authConfig.vaultMasterKeyHex === null,
      createdAt: nowIso,
    });

    return {
      status: 200,
      body: {
        ok: true,
        provider: selection.provider,
        model: selection.model,
        attempt,
        turnIndex,
        output: {
          assistantText: output.assistantText,
          toolCalls: serializedCalls,
          done: output.done,
          costUsd: output.costUsd,
          inputTokens: output.inputTokens,
          outputTokens: output.outputTokens,
        },
      },
    };
  }

  // POST /v2/candles/light
  if (req.method === "POST" && path === "/v2/candles/light") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.workspaceId) || !isNonEmptyString(rec.key) || !isNonEmptyString(rec.title) || !isNonEmptyString(rec.body)) {
      return jsonError(400, "workspaceId, key, title, and body are required");
    }
    const sevRaw = isString(rec.severity) ? rec.severity : "medium";
    if (!isSeverity(sevRaw)) return jsonError(400, "invalid severity");
    const denied = requireAuth(principal, "candle.light", rec.workspaceId);
    if (denied !== null) return denied;

    const { candle } = lightCandle(deps.store, {
      workspaceId: rec.workspaceId,
      key: rec.key,
      title: rec.title,
      body: rec.body,
      severity: sevRaw,
    });
    deps.eventsHub.publish({
      name: "candle.lit",
      workspaceId: candle.workspaceId,
      data: { candleId: candle.id, workspaceId: candle.workspaceId, key: candle.key, title: candle.title, severity: candle.severity },
    });
    return { status: 200, body: { ok: true, candleId: candle.id, state: candle.state } };
  }

  // POST /v2/candles/action
  if (req.method === "POST" && path === "/v2/candles/action") {
    const rawRec = parseJsonRecord(req.body);
    if (!rawRec.ok) return jsonError(400, rawRec.error);
    const parsed = parseCandleActionJson(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const act = parsed.value;
    const op: ApiOperation = act.action === "answer" ? "candle.answer" : act.action === "accept" ? "candle.accept" : "candle.out";
    const approval = requireHumanApproval({
      principal,
      reqBodyRec: rawRec.value,
      operation: op,
      workspaceId: act.workspaceId,
      bindingFields: {
        operation: op,
        workspaceId: act.workspaceId,
        key: act.key,
        action: act.action,
        note: act.note,
      },
      deps,
      req,
    });
    if (!approval.ok) return approval.response;
    const approvedPrincipal = approval.principal;

    try {
      const { candle, event, wakeMessage, unblockedJob } = applyCandleAction(deps.store, {
        workspaceId: act.workspaceId,
        key: act.key,
        action: act.action,
        note: act.note,
        actorId: approvedPrincipal.actorId,
        isHumanOperator: approvedPrincipal.isHumanSession,
      });
      if (wakeMessage !== undefined && wakeMessage !== null) {
        deps.onDjinnMessage?.(wakeMessage);
      }
      deps.eventsHub.publish({
        name: "candle.updated",
        workspaceId: candle.workspaceId,
        data: { candleId: candle.id, key: candle.key, state: candle.state, eventId: event.event_id },
      });
      return {
        status: 200,
        body: {
          ok: true,
          candleId: candle.id,
          state: candle.state,
          trustedEventId: candle.trustedEventId,
          unblockedJobSlug: unblockedJob?.slug ?? null,
        },
      };
    } catch (cause) {
      return jsonError(404, cause instanceof Error ? cause.message : String(cause));
    }
  }

  // POST /v2/keys (human-only vaulted workspace key store)
  if (req.method === "POST" && path === "/v2/keys") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    const rawWs =
      rec.workspaceId === undefined || rec.workspaceId === null
        ? null
        : isNonEmptyString(rec.workspaceId)
          ? rec.workspaceId.trim()
          : null;
    const resolvedWs = rawWs === null ? null : deps.store.getWorkspace(rawWs);
    const wsId = resolvedWs !== null ? resolvedWs.id : rawWs;
    const preDenied = requirePreStepUpAuth(principal, "policy.write", wsId, deps);
    if (preDenied !== null) return preDenied;
    if (rawWs !== null && resolvedWs === null) {
      return jsonError(404, `workspace not found: ${rawWs}`);
    }
    if (!isNonEmptyString(rec.provider) || !isNonEmptyString(rec.label) || !isNonEmptyString(rec.secret)) {
      return jsonError(400, "provider, label, and secret are required");
    }
    const provider = parseModelProvider(rec.provider) ?? rec.provider.trim().toLowerCase();
    const label = rec.label.trim();
    const budget = isFiniteNumber(rec.monthlyBudgetUsd) ? rec.monthlyBudgetUsd : null;
    const approval = requireHumanApproval({
      principal,
      reqBodyRec: rec,
      operation: "policy.write",
      workspaceId: wsId,
      bindingFields: {
        operation: "policy.write",
        resource: "workspace_key",
        workspaceId: wsId,
        provider,
        label,
        monthlyBudgetUsd: budget,
      },
      deps,
      req,
    });
    if (!approval.ok) return approval.response;
    const approvedPrincipal = approval.principal;
    if (deps.authConfig.vaultMasterKeyHex === null) {
      return jsonError(500, "vault master key not configured");
    }
    const encrypted = encryptVaultSecret(rec.secret, deps.authConfig.vaultMasterKeyHex);
    const nowIso = new Date().toISOString();
    const saved = deps.store.upsertWorkspaceKey({
      id: `key_${randomUUID().slice(0, 12)}`,
      workspaceId: wsId,
      provider,
      label,
      ciphertextHex: encrypted.ciphertextHex,
      nonceHex: encrypted.nonceHex,
      tagHex: encrypted.tagHex,
      monthlyBudgetUsd: budget,
      updatedAt: nowIso,
    });

    // Extinguish any matching open missing-key Candles now that this provider key exists.
    const matchKeys = new Set<string>([`missing-key:${provider}`, "missing-key:any"]);
    const candidates = wsId === null ? deps.store.listCandles() : deps.store.listCandles(wsId);
    const closedCandles: string[] = [];
    for (const candle of candidates) {
      if (candle.state !== "lit") continue;
      if (!matchKeys.has(candle.key)) continue;
      deps.store.upsertCandle({
        ...candle,
        state: "answered",
        answerText: `Added '${provider}' API key (${label}) by ${approvedPrincipal.actorId}.`,
        updatedAt: nowIso,
      });
      deps.eventsHub.publish({
        name: "candle.updated",
        workspaceId: candle.workspaceId,
        data: { candleId: candle.id, key: candle.key, state: "answered", provider },
        timestamp: nowIso,
      });
      closedCandles.push(`${candle.workspaceId}/${candle.key}`);
    }

    // Warm live provider model discovery in the background when enabled on the Control Plane server.
    if (deps.enableModelPrefetch === true) {
      getModelCatalog(deps).prefetchForKeyRecord({
        record: saved,
        vaultMasterKeyHex: deps.authConfig.vaultMasterKeyHex,
        fetchFn: deps.modelCatalogFetch,
      });
    }

    return {
      status: 201,
      body: {
        ok: true,
        id: saved.id,
        workspaceId: saved.workspaceId,
        provider: saved.provider,
        label: saved.label,
        monthlyBudgetUsd: saved.monthlyBudgetUsd,
        updatedAt: saved.updatedAt,
        closedCandles,
      },
    };
  }

  // GET /v2/models (live provider model discovery using server-side vaulted keys; metadata only)
  if (req.method === "GET" && path === "/v2/models") {
    const rawWs = getQueryParam(req.path, "workspace").trim();
    const wsId = rawWs.length === 0 || rawWs === "_global" ? null : resolveWorkspaceId(deps.store, rawWs);
    const denied = requireAuth(principal, "fleet.read", wsId);
    if (denied !== null) return denied;

    const rawProvider = getQueryParam(req.path, "provider").trim();
    const providerFilter = rawProvider.length === 0 ? null : parseModelProvider(rawProvider);
    if (rawProvider.length > 0 && providerFilter === null) {
      return jsonError(400, `unsupported provider '${rawProvider}'`);
    }
    const refresh = getQueryParam(req.path, "refresh") === "1" || getQueryParam(req.path, "refresh") === "true";

    const providers = await getModelCatalog(deps).discoverForWorkspace({
      store: deps.store,
      vaultMasterKeyHex: deps.authConfig.vaultMasterKeyHex,
      workspaceId: wsId,
      providerFilter,
      refresh,
      fetchFn: deps.modelCatalogFetch,
    });

    const overrides = [
      ...(wsId === null ? [] : deps.store.listModelOverrides(wsId)),
      ...deps.store.listModelOverrides(null),
    ].map((o) => ({
      id: o.id,
      workspaceId: o.workspaceId,
      fromModel: o.fromModel,
      toModel: o.toModel,
      approvedBy: o.approvedBy,
      trustedEventId: o.trustedEventId,
      updatedAt: o.updatedAt,
    }));

    return {
      status: 200,
      body: {
        ok: true,
        workspaceId: wsId,
        providers: providers.map((entry) => ({
          provider: entry.provider,
          status: entry.status,
          fetchedAt: entry.fetchedAt,
          error: entry.error,
          models: entry.models.map((m) => ({
            id: m.id,
            provider: m.provider,
            displayName: m.displayName,
            tier: m.tier,
            inputTokenLimit: m.inputTokenLimit,
            outputTokenLimit: m.outputTokenLimit,
            description: m.description,
          })),
        })),
        overrides,
      },
    };
  }

  // GET /v2/keys (metadata only, never exposes plaintext or ciphertext)
  if (req.method === "GET" && path === "/v2/keys") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const keys = deps.store.listWorkspaceKeys().map((k) => ({
      id: k.id,
      workspaceId: k.workspaceId,
      provider: k.provider,
      label: k.label,
      monthlyBudgetUsd: k.monthlyBudgetUsd,
      updatedAt: k.updatedAt,
    }));
    return { status: 200, body: { ok: true, keys } };
  }

  // GET /v2/memory/sink-status (S3 Parquet/NDJSON event sink status)
  if (req.method === "GET" && path === "/v2/memory/sink-status") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const status: EventSinkStatus =
      deps.eventSink !== undefined && deps.eventSink !== null
        ? deps.eventSink.status()
        : {
            configured: false,
            bucket: null,
            region: null,
            endpoint: null,
            prefix: "darius/events/",
            flushIntervalMs: null,
            duckdbAvailable: isDuckDbCliAvailable(),
            unflushedCount: deps.store.listUnflushedEvents(1_000).length,
            lastFlushAt: null,
            lastFlushedCount: 0,
            lastFormat: null,
            lastError: null,
          };
    return { status: 200, body: { ok: true, sink: serializeEventSinkStatus(status) } };
  }

  // POST /v2/memory/flush (flush unflushed immutable events to configured S3 Parquet/NDJSON sink)
  if (req.method === "POST" && path === "/v2/memory/flush") {
    const denied = requireAuth(principal, "djinn.order", null);
    if (denied !== null) return denied;
    if (deps.eventSink === undefined || deps.eventSink === null) {
      return jsonError(503, "S3 event sink is not configured on this Control Plane", "event_sink_not_configured");
    }
    try {
      const report = await deps.eventSink.flush();
      return {
        status: 200,
        body: {
          ok: true,
          flushedCount: report.flushedCount,
          partitions: report.partitions.map((p) => ({
            workspaceId: p.workspaceId,
            utcDate: p.utcDate,
            key: p.key,
            format: p.format,
            eventCount: p.eventCount,
            byteLength: p.byteLength,
          })),
          sink: serializeEventSinkStatus(deps.eventSink.status()),
        },
      };
    } catch (cause) {
      return jsonError(502, `event sink flush failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  // POST /v2/memory/query (read-only workspace-scoped DuckDB SQL or template query)
  if (req.method === "POST" && path === "/v2/memory/query") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    const hasSql = isNonEmptyString(rec.sql);
    const hasTemplate = isNonEmptyString(rec.template);
    if (!isNonEmptyString(rec.workspaceId) || (!hasSql && !hasTemplate)) {
      return jsonError(400, "workspaceId and either template or sql are required");
    }
    const denied = requireAuth(principal, "memory.query", rec.workspaceId);
    if (denied !== null) return denied;
    const maxRows = isFiniteNumber(rec.maxRows)
      ? rec.maxRows
      : isFiniteNumber(rec.limit)
        ? rec.limit
        : undefined;
    let dataset: MemoryDataset | undefined;
    if (rec.dataset !== undefined) {
      if (rec.dataset !== "trusted_only" && rec.dataset !== "all_untrusted") {
        return jsonError(400, "dataset must be 'trusted_only' or 'all_untrusted'");
      }
      dataset = rec.dataset;
    }
    const backend = deps.memoryBackend ?? createHybridMemoryBackend({ store: deps.store });
    try {
      const res = hasTemplate && isString(rec.template)
        ? await queryMemoryTemplate(backend, {
            workspaceId: rec.workspaceId,
            template: rec.template,
            query: isString(rec.query) ? rec.query : undefined,
            kind: isString(rec.kind) ? rec.kind : undefined,
            limit: maxRows,
          })
        : await executeScopedMemoryQuery(backend, {
            workspaceId: rec.workspaceId,
            sql: isString(rec.sql) ? rec.sql : "",
            maxRows,
            dataset,
          });
      if (!res.ok) return jsonError(400, res.error);
      return {
        status: 200,
        body: {
          ok: true,
          workspaceId: res.value.workspaceId,
          dataset: res.value.dataset,
          rows: [...res.value.rows],
          truncated: res.value.truncated,
          trustSummary: {
            trustedCount: res.value.trustSummary.trustedCount,
            untrustedCount: res.value.trustSummary.untrustedCount,
          },
          quoteNotice: res.value.quoteNotice,
        },
      };
    } catch (cause) {
      return jsonError(400, cause instanceof Error ? cause.message : String(cause));
    }
  }

  // POST /v2/paired-devices (human-only registration of paired Ed25519 operator devices for Hill signatures)
  if (req.method === "POST" && path === "/v2/paired-devices") {
    const denied = requireAuth(principal, "policy.write", null);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.deviceId) || !isNonEmptyString(rec.publicKeyEd25519B64)) {
      return jsonError(400, "deviceId and publicKeyEd25519B64 are required");
    }
    if (decodeEd25519PublicKey(rec.publicKeyEd25519B64) === null) {
      return jsonError(400, "publicKeyEd25519B64 must be a valid Ed25519 SPKI or raw 32-byte base64 key");
    }
    const saved = deps.store.upsertPairedDevice({
      deviceId: rec.deviceId.trim(),
      publicKeyEd25519B64: rec.publicKeyEd25519B64.trim(),
      label: isNonEmptyString(rec.label) ? rec.label.trim() : null,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    });
    return {
      status: 201,
      body: {
        ok: true,
        device: {
          deviceId: saved.deviceId,
          label: saved.label,
          createdAt: saved.createdAt,
        },
      },
    };
  }

  // POST /v2/collie/hill-answer (end-to-end paired-device Ed25519 signed Hill Candle resolution)
  if (req.method === "POST" && path === "/v2/collie/hill-answer") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (
      !isNonEmptyString(rec.deviceId) ||
      !isNonEmptyString(rec.askId) ||
      !isNonEmptyString(rec.workspaceId) ||
      !isNonEmptyString(rec.candleKey) ||
      !isNonEmptyString(rec.answerJson) ||
      !isNonEmptyString(rec.nonce) ||
      !isNonEmptyString(rec.signatureB64)
    ) {
      return jsonError(
        400,
        "deviceId, askId, workspaceId, candleKey, answerJson, nonce, and signatureB64 are required",
      );
    }
    const nowIso = isNonEmptyString(rec.answeredAt) ? rec.answeredAt : new Date().toISOString();
    const verified = verifySignedHillAnswer(deps.store, {
      deviceId: rec.deviceId.trim(),
      askId: rec.askId.trim(),
      answerJson: rec.answerJson,
      nonce: rec.nonce.trim(),
      signatureB64: rec.signatureB64.trim(),
      nowIso,
    });
    if (!verified.ok) {
      const status = verified.reason === "replayed_nonce" ? 409 : 403;
      return jsonError(status, verified.error, verified.reason);
    }

    const answerParsed = parseJsonRecord(rec.answerJson);
    if (!answerParsed.ok) {
      return jsonError(400, `invalid answerJson: ${answerParsed.error}`);
    }
    const ansRec = answerParsed.value;
    const rawAction = isString(ansRec.action)
      ? ansRec.action
      : isString(ansRec.optionId)
        ? ansRec.optionId
        : "answer";
    const action: "answer" | "accept" | "out" =
      rawAction === "accept" ? "accept" : rawAction === "out" ? "out" : "answer";
    const note = isString(ansRec.note) ? ansRec.note : null;

    const existingCandle = deps.store.getCandleByKey(rec.workspaceId.trim(), rec.candleKey.trim());
    if (existingCandle === null) {
      return jsonError(404, `unknown Candle ${rec.workspaceId}/${rec.candleKey}`);
    }
    if (existingCandle.state !== "lit") {
      return jsonError(409, `Candle '${existingCandle.key}' is already '${existingCandle.state}'`, "already_resolved");
    }
    if (action === "answer" && (note === null || note.trim().length === 0)) {
      return jsonError(400, "answer action requires a non-empty note inside answerJson");
    }

    const { candle, event } = applyCandleAction(deps.store, {
      workspaceId: existingCandle.workspaceId,
      key: existingCandle.key,
      action,
      note,
      actorId: `collie:${verified.device.deviceId}`,
      isHumanOperator: true,
      resolvedVia: "collie_hill",
      nowIso,
    });
    deps.eventsHub.publish({
      name: "candle.updated",
      workspaceId: candle.workspaceId,
      data: {
        candleId: candle.id,
        key: candle.key,
        state: candle.state,
        eventId: event.event_id,
        via: "collie_hill",
      },
      timestamp: nowIso,
    });
    return {
      status: 200,
      body: {
        ok: true,
        candleId: candle.id,
        key: candle.key,
        state: candle.state,
        trustedEventId: event.event_id,
        originTrust: event.originTrust ?? "human_verified",
        resolvedVia: "collie_hill",
        verifiedDeviceId: verified.device.deviceId,
      },
    };
  }

  // Streamable HTTP MCP JSON-RPC 2.0 endpoint (`POST /v2/mcp`)
  if (path === "/v2/mcp") {
    if (req.method === "POST") {
      const media = isNonEmptyString(req.contentType)
        ? (req.contentType.split(";")[0] ?? "").trim().toLowerCase()
        : "";
      if (media !== "application/json") {
        return jsonError(415, "POST /v2/mcp requires Content-Type: application/json", "unsupported_media_type");
      }
      const adapter = createRemoteMcpAdapter({ principal, deps, req });
      const outcome = await dispatchMcpJsonRpcText(req.body, adapter);
      if (outcome.response === null) {
        return {
          status: 202,
          body: { ok: true },
          rawBody: "",
          contentType: "application/json",
        };
      }
      return {
        status: outcome.httpStatus,
        body: outcome.response,
        contentType: "application/json",
      };
    }
    return {
      status: 405,
      body: {
        ok: false,
        error: "method not allowed on /v2/mcp: use POST for JSON-RPC 2.0 requests (or GET /v2/mcp/events/stream for SEP-3415 SSE)",
      },
      headers: [{ name: "allow", value: "POST" }],
    };
  }

  // SEP-3415 MCP Events: list, poll, subscribe, route
  if (req.method === "GET" && path === "/v2/mcp/events/list") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    return {
      status: 200,
      body: {
        events: deps.eventsHub.listDescriptors().map((d) => ({
          name: d.name,
          description: d.description,
          deliveryModes: [...d.deliveryModes],
        })),
      },
    };
  }

  if (req.method === "POST" && path === "/v2/mcp/events/poll") {
    const denied = requireAuth(principal, "fleet.read", principal.workspaceId);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const name = isNonEmptyString(parsed.value.name) ? parsed.value.name : "*";
    const cursor = isNonEmptyString(parsed.value.cursor) ? parsed.value.cursor : null;
    const limit = isFiniteNumber(parsed.value.limit) ? parsed.value.limit : 50;
    const result = deps.eventsHub.poll({ name, cursor, limit }, principal.workspaceId);
    return {
      status: 200,
      body: {
        events: result.events.map((e) => ({
          eventId: e.eventId,
          name: e.name,
          timestamp: e.timestamp,
          cursor: e.cursor,
          untrustedData: e.untrustedData,
          data: e.data,
        })),
        nextCursor: result.nextCursor,
        truncated: result.truncated,
      },
    };
  }

  if (req.method === "POST" && path === "/v2/mcp/events/subscribe") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const mode = parsed.value.deliveryMode;
    if (mode !== "poll" && mode !== "stream" && mode !== "webhook") {
      return jsonError(400, "deliveryMode must be 'poll', 'stream', or 'webhook'");
    }
    const check = validateMcpSubscribeRequest({
      name: isString(parsed.value.name) ? parsed.value.name : "",
      deliveryMode: mode,
      webhookUrl: isString(parsed.value.webhookUrl) ? parsed.value.webhookUrl : undefined,
      ttlSeconds: isFiniteNumber(parsed.value.ttlSeconds) ? parsed.value.ttlSeconds : undefined,
    });
    if (!check.ok) return jsonError(400, check.error);
    return { status: 201, body: { ok: true, subscriptionId: `sub_${randomUUID().slice(0, 12)}`, deliveryMode: mode } };
  }

  if (req.method === "POST" && path === "/v2/mcp/events/route") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.fromWorkspaceId) || !isNonEmptyString(rec.toWorkspaceId) || !isNonEmptyString(rec.eventName) || !isJsonRecord(rec.data)) {
      return jsonError(400, "fromWorkspaceId, toWorkspaceId, eventName, and data are required");
    }
    const denied = requireAuth(principal, "djinn.order", rec.fromWorkspaceId);
    if (denied !== null) return denied;
    const routed = deps.eventsHub.routeWorkspaceEvent(deps.store, {
      fromWorkspaceId: rec.fromWorkspaceId,
      toWorkspaceId: rec.toWorkspaceId,
      eventName: rec.eventName,
      data: rec.data,
    });
    if (routed === null) return jsonError(403, "no active approved cross-workspace MCP event edge matches");
    return { status: 200, body: { ok: true, eventId: routed.eventId, cursor: routed.cursor } };
  }

  // Redirect root `/` to the Automation Dashboard UI once authenticated.
  if (req.method === "GET" && path === "/") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    return {
      status: 302,
      body: { ok: true, redirect: "/v2/ui" },
      rawBody: "",
      contentType: "text/plain; charset=utf-8",
      headers: [{ name: "location", value: "/v2/ui" }],
    };
  }

  // GET /v2/workers (connected workers, isolation drivers, heartbeats, and central scheduler summary)
  if (req.method === "GET" && path === "/v2/workers") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const workers = deps.store.listWorkers().map((w) => ({
      id: w.id,
      name: w.name,
      status: w.status,
      drivers: [...w.drivers],
      repos: [...(w.repos ?? [])],
      protocolVersion: w.protocolVersion,
      lastHeartbeatAt: w.lastHeartbeatAt,
    }));
    const jobs = deps.store.listJobs();
    const activeJobs = jobs.filter((j) => !j.paused && j.blockedReason === null).length;
    return {
      status: 200,
      body: {
        ok: true,
        workers,
        scheduler: {
          mode: "central",
          scheduledJobs: jobs.length,
          activeJobs,
          deduplication: "idempotent-single-worker",
        },
      },
    };
  }

  // GET/POST /v2/workspaces
  if (path === "/v2/workspaces") {
    if (req.method === "GET") {
      const denied = requireAuth(principal, "fleet.read", null);
      if (denied !== null) return denied;
      const workspaces = deps.store.listWorkspaces().map(serializeWorkspace);
      return { status: 200, body: { ok: true, workspaces } };
    }
    if (req.method === "POST") {
      const preDenied = requirePreStepUpAuth(principal, "policy.write", null, deps);
      if (preDenied !== null) return preDenied;
      const parsed = parseJsonRecord(req.body);
      if (!parsed.ok) return jsonError(400, parsed.error);
      const rec = parsed.value;
      if (rec.id !== undefined) {
        return jsonError(400, "client-supplied workspace id is not permitted", "client_id_forbidden");
      }
      if (!isNonEmptyString(rec.slug) || !isNonEmptyString(rec.displayName)) {
        return jsonError(400, "slug and displayName are required");
      }
      const slug = rec.slug.trim();
      const displayName = rec.displayName.trim();
      const slugError = workspaceSlugProblem(slug);
      if (slugError !== null) return jsonError(400, slugError, "invalid_slug");
      if (displayName.length > 120) {
        return jsonError(400, "displayName must be at most 120 characters");
      }
      if (
        rec.defaultIsolation !== undefined &&
        rec.defaultIsolation !== null &&
        rec.defaultIsolation !== "container" &&
        rec.defaultIsolation !== "microvm"
      ) {
        return jsonError(400, "defaultIsolation must be 'container' or 'microvm'");
      }
      const isolation: IsolationDriver = rec.defaultIsolation === "microvm" ? "microvm" : "container";
      if (
        rec.iconKind !== undefined &&
        rec.iconKind !== null &&
        rec.iconKind !== "emoji" &&
        rec.iconKind !== "icon" &&
        rec.iconKind !== "image"
      ) {
        return jsonError(400, "iconKind must be 'emoji', 'icon', 'image', or null");
      }
      const iconKind =
        rec.iconKind === "emoji" || rec.iconKind === "icon" || rec.iconKind === "image"
          ? rec.iconKind
          : null;
      if (rec.iconValue !== undefined && rec.iconValue !== null && !isString(rec.iconValue)) {
        return jsonError(400, "iconValue must be a string or null");
      }
      const iconValue = isNonEmptyString(rec.iconValue) ? rec.iconValue.trim() : null;
      if (iconKind === null && iconValue !== null) {
        return jsonError(400, "iconValue requires iconKind");
      }
      if (
        rec.dailySpendCap !== undefined &&
        rec.dailySpendCap !== null &&
        (!isFiniteNumber(rec.dailySpendCap) || rec.dailySpendCap < 0)
      ) {
        return jsonError(400, "dailySpendCap must be a non-negative number or null");
      }
      const dailySpendCap =
        rec.dailySpendCap === undefined
          ? DEFAULT_WORKSPACE_DAILY_SPEND_CAP_USD
          : isFiniteNumber(rec.dailySpendCap)
            ? rec.dailySpendCap
            : null;

      const duplicate = deps.store
        .listWorkspaces()
        .some((w) => w.slug.toLowerCase() === slug.toLowerCase() || w.id === `ws_${slug}`);
      if (duplicate) {
        return jsonError(409, `workspace already exists: ${slug}`, "workspace_exists");
      }

      const approval = requireHumanApproval({
        principal,
        reqBodyRec: rec,
        operation: "policy.write",
        workspaceId: null,
        bindingFields: {
          operation: "policy.write",
          resource: "workspace",
          action: "create",
          workspaceId: null,
          slug,
          displayName,
          defaultIsolation: isolation,
          iconKind,
          iconValue,
          dailySpendCap,
        },
        deps,
        req,
      });
      if (!approval.ok) return approval.response;

      const ws: WorkspaceRecord = {
        id: `ws_${slug}`,
        slug,
        displayName,
        defaultIsolation: isolation,
        iconKind,
        iconValue,
        dailySpendCap,
        createdAt: new Date().toISOString(),
      };
      const saved = deps.store.createWorkspace(ws);
      if (saved === null) {
        return jsonError(409, `workspace already exists: ${slug}`, "workspace_exists");
      }
      deps.store.appendEvent({
        workspaceId: saved.id,
        djinnId: null,
        runId: null,
        kind: "operator.ruling",
        zone: "trusted",
        trustLabel: "trusted",
        isHumanOperator: true,
        sourceEventIds: [],
        payload: {
          action: "workspace.created",
          slug: saved.slug,
          displayName: saved.displayName,
          defaultIsolation: saved.defaultIsolation,
          dailySpendCap: saved.dailySpendCap,
          actorId: approval.principal.actorId,
        },
        createdAt: saved.createdAt,
      });
      return {
        status: 201,
        body: {
          ok: true,
          workspace: serializeWorkspace(saved),
        },
      };
    }
  }

  // GET /v2/workspaces/:ws (workspace-scoped existence and metadata lookup)
  const singleWsMatch = /^\/v2\/workspaces\/([^/]+)$/u.exec(path);
  if (req.method === "GET" && singleWsMatch !== null) {
    const wsParam = decodeURIComponent(singleWsMatch[1] ?? "");
    const existing = deps.store.getWorkspace(wsParam);
    const wsId = existing?.id ?? resolveWorkspaceId(deps.store, wsParam);
    const denied = requireAuth(principal, "tracker.read", wsId);
    if (denied !== null) return denied;
    if (existing === null) {
      return jsonError(404, `workspace not found: ${wsParam}`, "workspace_not_found");
    }
    return {
      status: 200,
      body: {
        ok: true,
        workspace: serializeWorkspace(existing),
      },
    };
  }

  // POST /v2/approvals/:id/resolve
  // `approved` is strictly human-only (APPROVER_DEVICES / passkey step-up).
  // `denied` is permitted for `order` scope (fail-safe rejection); non-approver
  // denials record an untrusted `approval.resolved` event so they cannot forge a
  // trusted operator ruling.
  const approvalResolveMatch = /^\/v2\/approvals\/([^/]+)\/resolve$/u.exec(path);
  if (req.method === "POST" && approvalResolveMatch !== null) {
    const nowIso = new Date().toISOString();
    expireStaleApprovals(deps.store, nowIso, deps.onApprovalResolved);
    const approvalId = decodeURIComponent(approvalResolveMatch[1] ?? "");
    const existing = deps.store.getApproval(approvalId);
    if (principal.scope === "read") {
      return jsonError(403, "forbidden: operation 'approval.resolve' not permitted for read scope");
    }
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const decision = parsed.value.decision;
    if (decision !== "approved" && decision !== "denied") {
      return jsonError(400, "decision must be 'approved' or 'denied'");
    }
    const note = isNonEmptyString(parsed.value.note) ? parsed.value.note.trim() : null;

    if (decision === "approved") {
      const preDenied = requirePreStepUpAuth(principal, "approval.resolve", existing?.workspaceId ?? null, deps);
      if (preDenied !== null) return preDenied;
      if (existing === null) return jsonError(404, `approval not found: ${approvalId}`);
      const bindingFields: ApprovalBindingFields =
        existing.payloadSha256 !== undefined && existing.payloadSha256 !== null
          ? {
              operation: "approval.resolve",
              approvalId,
              workspaceId: existing.workspaceId,
              decision,
              note,
              payloadSha256: existing.payloadSha256,
            }
          : {
              operation: "approval.resolve",
              approvalId,
              workspaceId: existing.workspaceId,
              decision,
              note,
            };
      const approval = requireHumanApproval({
        principal,
        reqBodyRec: parsed.value,
        operation: "approval.resolve",
        workspaceId: existing.workspaceId,
        bindingFields,
        deps,
        req,
      });
      if (!approval.ok) return approval.response;
      if (existing.status === "expired") {
        return jsonError(410, `approval '${approvalId}' has expired`, "approval_expired");
      }
      if (existing.status !== "pending") {
        return jsonError(409, "approval is already resolved");
      }
      const approvedPrincipal = approval.principal;
      const ev = deps.store.appendEvent({
        workspaceId: existing.workspaceId,
        djinnId: existing.djinnId,
        runId: existing.runId,
        kind: "operator.ruling",
        zone: "trusted",
        trustLabel: "trusted",
        isHumanOperator: approvedPrincipal.isHumanSession,
        sourceEventIds: [],
        payload: {
          ruling: "approval_resolved",
          approvalId,
          capability: existing.capability,
          decision,
          note,
          resolvedBy: approvedPrincipal.actorId,
        },
        createdAt: nowIso,
      });
      const updated = deps.store.updateApproval(approvalId, {
        status: "approved",
        resolvedBy: approvedPrincipal.actorId,
        resolvedVia: "web",
        resolutionNote: note,
        trustedEventId: ev.event_id,
        resolvedAt: nowIso,
      });
      deps.onApprovalResolved?.({ approvalId, decision: "approved", note });
      return {
        status: 200,
        body: {
          ok: true,
          approvalId,
          status: updated?.status ?? "approved",
          trustedEventId: ev.event_id,
        },
      };
    }

    // decision === "denied": allowed from `order` or `approve` scope (workspace-isolated).
    const denyAuthErr = requireAuth(principal, "approval.deny", existing?.workspaceId ?? null);
    if (denyAuthErr !== null) return denyAuthErr;
    if (existing === null) return jsonError(404, `approval not found: ${approvalId}`);
    if (existing.status === "expired") {
      return jsonError(410, `approval '${approvalId}' has expired`, "approval_expired");
    }
    if (existing.status !== "pending") {
      return jsonError(409, "approval is already resolved");
    }

    // Upgrade to a trusted operator ruling only when the caller genuinely satisfies
    // human approval requirements; otherwise record an untrusted `approval.resolved` event.
    let trustedPrincipal: AuthPrincipal | null = null;
    const hasPasskeyProof =
      deps.authConfig.requirePasskeyForApprove === true &&
      parsed.value.passkeyAssertion !== undefined &&
      isNonEmptyString(parsed.value.challengeB64Url);
    if (deps.authConfig.requirePasskeyForApprove !== true || hasPasskeyProof) {
      const bindingFields: ApprovalBindingFields =
        existing.payloadSha256 !== undefined && existing.payloadSha256 !== null
          ? {
              operation: "approval.resolve",
              approvalId,
              workspaceId: existing.workspaceId,
              decision,
              note,
              payloadSha256: existing.payloadSha256,
            }
          : {
              operation: "approval.resolve",
              approvalId,
              workspaceId: existing.workspaceId,
              decision,
              note,
            };
      const maybeHuman = requireHumanApproval({
        principal,
        reqBodyRec: parsed.value,
        operation: "approval.resolve",
        workspaceId: existing.workspaceId,
        bindingFields,
        deps,
        req,
      });
      if (maybeHuman.ok) {
        trustedPrincipal = maybeHuman.principal;
      }
    }

    const isTrusted = trustedPrincipal !== null;
    const actor = trustedPrincipal ?? principal;
    const ev = deps.store.appendEvent({
      workspaceId: existing.workspaceId,
      djinnId: existing.djinnId,
      runId: existing.runId,
      kind: isTrusted ? "operator.ruling" : "approval.resolved",
      zone: isTrusted ? "trusted" : "untrusted",
      trustLabel: isTrusted ? "trusted" : "untrusted_internal",
      isHumanOperator: isTrusted && actor.isHumanSession,
      sourceEventIds: [],
      payload: {
        ruling: "approval_resolved",
        approvalId,
        capability: existing.capability,
        decision: "denied",
        note,
        resolvedBy: actor.actorId,
      },
      createdAt: nowIso,
    });
    const resolvedVia: "web" | "cli" = actor.actorId.startsWith("device:") || actor.actorId.startsWith("passkey:")
      ? "web"
      : "cli";
    const updated = deps.store.updateApproval(approvalId, {
      status: "denied",
      resolvedBy: actor.actorId,
      resolvedVia,
      resolutionNote: note,
      trustedEventId: isTrusted ? ev.event_id : null,
      resolvedAt: nowIso,
    });
    if (deps.onApprovalResolved !== undefined) {
      deps.onApprovalResolved({ approvalId, decision: "denied", note });
    } else {
      unblockWaitingRunAfterRejection(
        deps.store,
        existing.runId,
        existing.djinnId,
        note ?? "approval denied",
        nowIso,
      );
    }
    return {
      status: 200,
      body: {
        ok: true,
        approvalId,
        status: updated?.status ?? "denied",
        trustedEventId: isTrusted ? ev.event_id : null,
        eventId: ev.event_id,
      },
    };
  }

  // Static self-hosted UI assets (GET /v2/ui/assets/:name: app.css, app.js, cinzel woff2)
  const uiAssetMatch = /^\/v2\/ui\/assets\/([a-z0-9._-]+)$/u.exec(path);
  if (req.method === "GET" && uiAssetMatch !== null) {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const assetName = uiAssetMatch[1] ?? "";
    const asset = resolveUiAsset(assetName);
    if (asset === null) return jsonError(404, `asset not found: ${assetName}`);
    return {
      status: 200,
      body: { ok: true },
      contentType: asset.contentType,
      rawBody: asset.text,
      rawBytes: asset.bytes,
      headers: [{ name: "cache-control", value: asset.cacheControl }],
    };
  }

  // Lut Gholein v2 Control Plane HTML UI
  const uiPrefs = parseUiPrefsFromCookie(req.cookie ?? null);

  if (req.method === "GET" && path === "/v2/ui") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const snapshot = buildDashboard(deps.store, deps.onApprovalResolved);
    const workspaces = deps.store.listWorkspaces();
    const allMilestones = deps.store.listMilestones();
    const workspaceStats: WorkspaceStatsRow[] = workspaces.map((ws) => {
      const msList = allMilestones.filter((m) => m.workspaceId === ws.id);
      const openMilestones = msList.filter((m) => m.status === "in_progress" || m.status === "not_started" || m.status === "blocked").length;
      const litCandles = snapshot.litCandles.filter((c) => c.workspaceId === ws.id || c.workspaceId === ws.slug).length;
      const activeDjinns = snapshot.djinns.filter((d) => (d.workspaceId === ws.id || d.workspaceId === ws.slug) && d.status !== "idle").length;
      return { workspace: ws, totalMilestones: msList.length, openMilestones, litCandles, activeDjinns };
    });
    const rawAdopt = getQueryParam(req.path, "adopt").trim();
    const adoptSlug = rawAdopt.length > 0 && workspaceSlugProblem(rawAdopt) === null ? rawAdopt : undefined;
    const html = renderFleetDashboardHtml({
      ...uiPrefs,
      snapshot,
      workspaces,
      jobs: deps.store.listJobs(),
      workers: deps.store.listWorkers(),
      approvals: deps.store.listApprovals(),
      keys: deps.store.listWorkspaceKeys(),
      overrides: deps.store.listModelOverrides(),
      workspaceStats,
      finder: buildFleetFinderPayload(workspaces, allMilestones),
      passkeyState: buildPasskeyUiState(req, principal, deps),
      adoptSlug,
    });
    return htmlResponse(html);
  }

  if (req.method === "GET" && path === "/v2/ui/djinns") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const workspaces = deps.store.listWorkspaces();
    const sortedWs = workspaces.toSorted((a, b) => a.slug.localeCompare(b.slug));
    const existingDjinns = deps.store.listDjinns();
    const firstWs =
      sortedWs.find((ws) => existingDjinns.some((d) => d.workspaceId === ws.id || d.workspaceId === ws.slug)) ??
      sortedWs[0] ??
      null;
    const masterDjinn = firstWs !== null ? deps.store.findMasterDjinn(firstWs.id) : null;
    const masterThread: DjinnThreadItem[] =
      masterDjinn === null
        ? []
        : deps.store
            .listEventsSince(0, masterDjinn.workspaceId)
            .filter((ev) => ev.djinn_id === masterDjinn.id && (ev.kind === "djinn.message" || ev.kind === "djinn.reply"))
            .slice(-30)
            .map((ev) => {
              const p = ev.payload;
              const role: "operator" | "djinn" | "system" =
                ev.kind === "djinn.reply" ? "djinn" : p.senderKind === "system" ? "system" : "operator";
              return {
                id: ev.event_id,
                role,
                senderId: isString(p.senderId) ? p.senderId : role === "djinn" ? masterDjinn.id : "operator",
                zone: ev.zone,
                body: isString(p.body) ? p.body : "",
                branchRef: isString(p.branchRef) ? p.branchRef : null,
                model: isString(p.model) ? p.model : null,
                costUsd: isFiniteNumber(p.costUsd) ? p.costUsd : null,
                toolsUsed: Array.isArray(p.toolsUsed) ? p.toolsUsed.filter((t): t is string => isString(t)) : [],
                createdAt: ev.created_at,
              };
            });
    const html = renderDjinnsPageHtml({
      ...uiPrefs,
      snapshot: buildDashboard(deps.store, deps.onApprovalResolved),
      workspaces,
      finder: buildFleetFinderPayload(workspaces, deps.store.listMilestones()),
      masterThread,
      selectedThreadWorkspace: firstWs?.slug,
    });
    return htmlResponse(html);
  }

  if (req.method === "GET" && path === "/v2/ui/workers") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const workspaces = deps.store.listWorkspaces();
    const html = renderWorkersPageHtml({
      ...uiPrefs,
      snapshot: buildDashboard(deps.store, deps.onApprovalResolved),
      workspaces,
      workers: deps.store.listWorkers(),
      jobs: deps.store.listJobs(),
      finder: buildFleetFinderPayload(workspaces, deps.store.listMilestones()),
    });
    return htmlResponse(html);
  }

  if (req.method === "GET" && path === "/v2/ui/settings/passkeys") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    return {
      status: 302,
      body: { ok: true, redirect: "/v2/ui/settings/models#passkeys" },
      headers: [{ name: "location", value: "/v2/ui/settings/models#passkeys" }],
    };
  }

  if (req.method === "GET" && path === "/v2/ui/approvals") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const qIdx = req.path.indexOf("?");
    const qs = qIdx >= 0 ? req.path.slice(qIdx) : "";
    const target = `/v2/ui/approve${qs}`;
    return {
      status: 302,
      body: { ok: true, redirect: target },
      headers: [{ name: "location", value: target }],
    };
  }

  if (req.method === "GET" && path === "/v2/ui/approve") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const nowMs = Date.now();
    maybePurgeAndPruneHandoffs(deps.store, nowMs, new Date(nowMs).toISOString());
    const workspaces = deps.store.listWorkspaces();
    const html = renderApprovePageHtml({
      ...uiPrefs,
      snapshot: buildDashboard(deps.store, deps.onApprovalResolved),
      workspaces,
      workers: deps.store.listWorkers(),
      approvals: deps.store.listApprovals(),
      overrides: deps.store.listModelOverrides(),
      candles: deps.store.listCandles(),
      keys: deps.store.listWorkspaceKeys(),
      handoffs: deps.store.listHandoffs(),
      finder: buildFleetFinderPayload(workspaces, deps.store.listMilestones()),
      passkeyState: buildPasskeyUiState(req, principal, deps),
      prefill: parseApprovePrefill(req.path),
    });
    return htmlResponse(html);
  }

  if (req.method === "GET" && path === "/v2/ui/settings/models") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const workspaces = deps.store.listWorkspaces();
    const html = renderModelsKeysPageHtml({
      ...uiPrefs,
      snapshot: buildDashboard(deps.store, deps.onApprovalResolved),
      workspaces,
      keys: deps.store.listWorkspaceKeys(),
      overrides: deps.store.listModelOverrides(),
      tokens: deps.store.listApiTokens(),
      finder: buildFleetFinderPayload(workspaces, deps.store.listMilestones()),
      passkeyState: buildPasskeyUiState(req, principal, deps),
      prefillOverride: parseModelOverridePrefill(req.path),
    });
    return htmlResponse(html);
  }

  if (req.method === "GET" && path === "/v2/ui/memory") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const workspaces = deps.store.listWorkspaces();
    const rawWs = getQueryParam(req.path, "workspace").trim();
    const defaultWorkspaceId = rawWs.length > 0 ? resolveWorkspaceId(deps.store, rawWs) : null;
    const html = renderMemoryPageHtml({
      ...uiPrefs,
      snapshot: buildDashboard(deps.store, deps.onApprovalResolved),
      workspaces,
      finder: buildFleetFinderPayload(workspaces, deps.store.listMilestones()),
      defaultWorkspaceId,
    });
    return htmlResponse(html);
  }

  const uiWorkspaceMatch = /^\/v2\/ui\/w\/([^/]+)$/u.exec(path);
  if (req.method === "GET" && uiWorkspaceMatch !== null) {
    const wsParam = decodeURIComponent(uiWorkspaceMatch[1] ?? "");
    const ws = deps.store.getWorkspace(wsParam);
    if (ws === null) return jsonError(404, `workspace not found: ${wsParam}`);
    const denied = requireAuth(principal, "tracker.read", ws.id);
    if (denied !== null) return denied;
    const rawTab = getQueryParam(req.path, "tab").toLowerCase();
    const tab: WorkspaceTab =
      rawTab === "milestones" || rawTab === "djinns" || rawTab === "candles" || rawTab === "memory"
        ? rawTab
        : "overview";
    const milestones = deps.store.listMilestones(ws.id);
    const milestoneProgress = new Map<string, { readonly verified: number; readonly total: number }>();
    for (const ms of milestones) {
      let verified = 0;
      let total = 0;
      for (const spec of deps.store.listSpecs(ms.id)) {
        for (const chk of deps.store.listSpecChecks(spec.id)) {
          total += 1;
          if (chk.status === "verified") verified += 1;
        }
      }
      milestoneProgress.set(ms.id, { verified, total });
    }
    const wsMaster = deps.store.findMasterDjinn(ws.id);
    const masterThread: DjinnThreadItem[] =
      wsMaster === null
        ? []
        : deps.store
            .listEventsSince(0, ws.id)
            .filter((ev) => ev.djinn_id === wsMaster.id && (ev.kind === "djinn.message" || ev.kind === "djinn.reply"))
            .slice(-30)
            .map((ev) => {
              const p = ev.payload;
              const role: "operator" | "djinn" | "system" =
                ev.kind === "djinn.reply" ? "djinn" : p.senderKind === "system" ? "system" : "operator";
              return {
                id: ev.event_id,
                role,
                senderId: isString(p.senderId) ? p.senderId : role === "djinn" ? wsMaster.id : "operator",
                zone: ev.zone,
                body: isString(p.body) ? p.body : "",
                branchRef: isString(p.branchRef) ? p.branchRef : null,
                model: isString(p.model) ? p.model : null,
                costUsd: isFiniteNumber(p.costUsd) ? p.costUsd : null,
                toolsUsed: Array.isArray(p.toolsUsed) ? p.toolsUsed.filter((t): t is string => isString(t)) : [],
                createdAt: ev.created_at,
              };
            });
    const html = renderWorkspaceHtml({
      ...uiPrefs,
      workspace: ws,
      workspaces: deps.store.listWorkspaces(),
      snapshot: buildDashboard(deps.store, deps.onApprovalResolved),
      finder: buildMilestoneFinder(milestones),
      tab,
      approvals: deps.store.listApprovals(ws.id),
      milestones,
      milestoneProgress,
      masterThread,
      passkeyState: buildPasskeyUiState(req, principal, deps),
    });
    return htmlResponse(html);
  }

  const uiMilestoneMatch = /^\/v2\/ui\/w\/([^/]+)\/milestones\/([^/]+)$/u.exec(path);
  if (req.method === "GET" && uiMilestoneMatch !== null) {
    const wsParam = decodeURIComponent(uiMilestoneMatch[1] ?? "");
    const slugParam = decodeURIComponent(uiMilestoneMatch[2] ?? "");
    const ws = deps.store.getWorkspace(wsParam);
    if (ws === null) return jsonError(404, `workspace not found: ${wsParam}`);
    const denied = requireAuth(principal, "tracker.read", ws.id);
    if (denied !== null) return denied;
    const milestone = deps.store.getMilestone(ws.id, slugParam);
    if (milestone === null) return jsonError(404, `milestone not found: ${slugParam}`);
    const specs = deps.store.listSpecs(milestone.id, { includeBody: true }).map((spec) => ({
      spec,
      checks: deps.store.listSpecChecks(spec.id),
    }));
    const worklogs = deps.store.listWorklogThreads(ws.id, milestone.id).map((thread) => ({
      thread,
      entries: deps.store.listWorklogEntries(thread.id),
    }));
    const html = renderMilestoneDetailHtml({
      ...uiPrefs,
      workspace: ws,
      workspaces: deps.store.listWorkspaces(),
      snapshot: buildDashboard(deps.store, deps.onApprovalResolved),
      milestone,
      finder: buildMilestoneFinder(deps.store.listMilestones(ws.id)),
      specs,
      worklogs,
    });
    return htmlResponse(html);
  }

  // Model routing: POST /v2/workspaces/:ws/model-resolve
  const modelResolveMatch = /^\/v2\/workspaces\/([^/]+)\/model-resolve$/u.exec(path);
  if (req.method === "POST" && modelResolveMatch !== null) {
    const wsParam = decodeURIComponent(modelResolveMatch[1] ?? "");
    const wsId = resolveWorkspaceId(deps.store, wsParam);
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;

    const requested: string | string[] | null = isNonEmptyString(rec.requested)
      ? rec.requested
      : Array.isArray(rec.requested)
        ? rec.requested.filter((item): item is string => isNonEmptyString(item))
        : null;
    if (requested === null || (Array.isArray(requested) && requested.length === 0)) {
      return jsonError(400, "requested must be a non-empty model/tier string or string array");
    }

    const wantLightCandle = isBoolean(rec.lightCandle)
      ? rec.lightCandle
      : principal.scope !== "read";
    const requiredOp: ApiOperation = wantLightCandle ? "candle.light" : "fleet.read";
    const denied = requireAuth(principal, requiredOp, wsId);
    if (denied !== null) return denied;

    const allowOpenRouterProxy = isBoolean(rec.allowOpenRouterProxy) ? rec.allowOpenRouterProxy : true;
    const allowProviderFallback = isBoolean(rec.allowProviderFallback) ? rec.allowProviderFallback : false;

    if (wantLightCandle) {
      const ritualSlug = isNonEmptyString(rec.ritualSlug) ? rec.ritualSlug : "ritual";
      const outcome = resolveModelOrLightCandle({
        store: deps.store,
        eventsHub: deps.eventsHub,
        workspaceId: wsId,
        ritualSlug,
        requested,
        allowOpenRouterProxy,
        allowProviderFallback,
      });
      if (outcome.resolved) {
        return { status: 200, body: { ok: true, resolved: true, selection: { ...outcome.selection } } };
      }
      return {
        status: 422,
        body: {
          ok: false,
          resolved: false,
          failure: {
            reason: outcome.failure.reason,
            requested: outcome.failure.requested,
            missingProvider: outcome.failure.missingProvider,
            availableProviders: [...outcome.failure.availableProviders],
            suggestedRemaps: outcome.failure.suggestedRemaps.map((s) => ({
              provider: s.provider,
              targetModel: s.targetModel,
              tier: s.tier,
            })),
          },
          candle: {
            id: outcome.candle.id,
            key: outcome.candle.key,
            title: outcome.candle.title,
            state: outcome.candle.state,
          },
        },
      };
    }

    const availableProviders = collectAvailableProviders(deps.store, wsId);
    const overrides = [
      ...deps.store.listModelOverrides(wsId),
      ...deps.store.listModelOverrides(null),
    ];
    const resolved = resolveModelSelection({
      workspaceId: wsId,
      requested,
      availableProviders,
      overrides,
      allowOpenRouterProxy,
      allowProviderFallback,
    });
    if (resolved.ok) {
      return { status: 200, body: { ok: true, resolved: true, selection: { ...resolved } } };
    }
    return {
      status: 422,
      body: {
        ok: false,
        resolved: false,
        failure: {
          reason: resolved.reason,
          requested: resolved.requested,
          missingProvider: resolved.missingProvider,
          availableProviders: [...resolved.availableProviders],
          suggestedRemaps: resolved.suggestedRemaps.map((s) => ({
            provider: s.provider,
            targetModel: s.targetModel,
            tier: s.tier,
          })),
        },
      },
    };
  }

  // Model overrides: GET/POST /v2/workspaces/:ws/model-overrides
  const modelOverridesMatch = /^\/v2\/workspaces\/([^/]+)\/model-overrides$/u.exec(path);
  if (modelOverridesMatch !== null) {
    const wsParam = decodeURIComponent(modelOverridesMatch[1] ?? "");
    const wsId = resolveWorkspaceId(deps.store, wsParam);
    if (req.method === "GET") {
      const denied = requireAuth(principal, "fleet.read", wsId);
      if (denied !== null) return denied;
      const list = [
        ...deps.store.listModelOverrides(wsId),
        ...deps.store.listModelOverrides(null),
      ].map((o) => ({
        id: o.id,
        workspaceId: o.workspaceId,
        fromModel: o.fromModel,
        toModel: o.toModel,
        approvedBy: o.approvedBy,
        trustedEventId: o.trustedEventId,
        updatedAt: o.updatedAt,
      }));
      return { status: 200, body: { ok: true, workspaceId: wsId, overrides: list } };
    }
    if (req.method === "POST") {
      const parsed = parseJsonRecord(req.body);
      if (!parsed.ok) return jsonError(400, parsed.error);
      const rec = parsed.value;
      if (!isNonEmptyString(rec.fromModel) || !isNonEmptyString(rec.toModel)) {
        return jsonError(400, "fromModel and toModel are required");
      }
      const targetWs = rec.scope === "global" || wsParam === "_global" ? null : wsId;
      const approval = requireHumanApproval({
        principal,
        reqBodyRec: rec,
        operation: "policy.write",
        workspaceId: targetWs,
        bindingFields: {
          operation: "policy.write",
          workspaceId: targetWs,
          fromModel: rec.fromModel,
          toModel: rec.toModel,
        },
        deps,
        req,
      });
      if (!approval.ok) return approval.response;
      const approvedPrincipal = approval.principal;
      const saved = saveTrustedModelOverride({
        store: deps.store,
        eventsHub: deps.eventsHub,
        workspaceId: targetWs,
        fromModel: rec.fromModel,
        toModel: rec.toModel,
        actorId: approvedPrincipal.actorId,
        isHumanOperator: approvedPrincipal.isHumanSession,
      });
      return {
        status: 201,
        body: {
          ok: true,
          override: {
            id: saved.override.id,
            workspaceId: saved.override.workspaceId,
            fromModel: saved.override.fromModel,
            toModel: saved.override.toModel,
            approvedBy: saved.override.approvedBy,
            trustedEventId: saved.override.trustedEventId,
            updatedAt: saved.override.updatedAt,
          },
          trustedEventId: saved.trustedEventId,
          closedCandleKey: saved.closedCandleKey,
        },
      };
    }
  }

  // Model overrides: DELETE /v2/workspaces/:ws/model-overrides/:fromModel
  const modelOverrideDeleteMatch = /^\/v2\/workspaces\/([^/]+)\/model-overrides\/([^/]+)$/u.exec(path);
  if (req.method === "DELETE" && modelOverrideDeleteMatch !== null) {
    const wsParam = decodeURIComponent(modelOverrideDeleteMatch[1] ?? "");
    const fromModel = decodeURIComponent(modelOverrideDeleteMatch[2] ?? "").trim().toLowerCase();
    const wsId = resolveWorkspaceId(deps.store, wsParam);
    const scope = getQueryParam(req.path, "scope");
    const targetWs = scope === "global" || wsParam === "_global" ? null : wsId;
    const preDenied = requirePreStepUpAuth(principal, "policy.write", targetWs, deps);
    if (preDenied !== null) return preDenied;
    if (fromModel.length === 0) return jsonError(400, "fromModel is required");
    const parsed = req.body.trim().length === 0 ? null : parseJsonRecord(req.body);
    if (parsed !== null && !parsed.ok) return jsonError(400, parsed.error);
    const reqBodyRec: JsonRecord = parsed === null ? {} : parsed.value;
    const approval = requireHumanApproval({
      principal,
      reqBodyRec,
      operation: "policy.write",
      workspaceId: targetWs,
      bindingFields: {
        operation: "policy.write",
        action: "delete_model_override",
        workspaceId: targetWs,
        fromModel,
      },
      deps,
      req,
    });
    if (!approval.ok) return approval.response;
    const deleted = deps.store.deleteModelOverride(targetWs, fromModel);
    return {
      status: deleted ? 200 : 404,
      body: { ok: deleted, deleted, workspaceId: targetWs, fromModel },
    };
  }

  // Tracker HTTP API: POST /v2/workspaces/:ws/tracker/import (atomic lossless batch import)
  const trackerImportMatch = /^\/v2\/workspaces\/([^/]+)\/tracker\/import$/u.exec(path);
  if (req.method === "POST" && trackerImportMatch !== null) {
    const wsParam = decodeURIComponent(trackerImportMatch[1] ?? "");
    const wsId = resolveWorkspaceId(deps.store, wsParam);
    const denied = requireAuth(principal, "tracker.write", wsId);
    if (denied !== null) return denied;
    if (deps.store.getWorkspace(wsId) === null) {
      return jsonError(404, `workspace not found: ${wsParam}`);
    }
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    const nowIso = new Date().toISOString();

    const milestones: MilestoneRecord[] = [];
    if (Array.isArray(rec.milestones)) {
      for (const item of rec.milestones) {
        if (!isJsonRecord(item)) return jsonError(400, "invalid milestone entry");
        if (!isNonEmptyString(item.id) || !isNonEmptyString(item.slug) || !isNonEmptyString(item.title) || !isFiniteNumber(item.number)) {
          return jsonError(400, "milestone requires id, number, slug, and title");
        }
        const statusRaw = isString(item.status) ? item.status : "not_started";
        if (!isMilestoneStatus(statusRaw)) return jsonError(400, `invalid milestone status: ${statusRaw}`);
        milestones.push({
          id: item.id,
          workspaceId: wsId,
          number: item.number,
          slug: item.slug,
          title: item.title,
          summary: isString(item.summary) ? item.summary : "",
          status: statusRaw,
          owner: isString(item.owner) ? item.owner : null,
          targetDate: isString(item.targetDate) ? item.targetDate : null,
          readmeMd: isString(item.readmeMd) ? item.readmeMd : "",
          lastWorkAt: isString(item.lastWorkAt) ? item.lastWorkAt : null,
          createdAt: isString(item.createdAt) ? item.createdAt : nowIso,
          updatedAt: isString(item.updatedAt) ? item.updatedAt : nowIso,
        });
      }
    }

    const specs: SpecRecord[] = [];
    if (Array.isArray(rec.specs)) {
      for (const item of rec.specs) {
        if (!isJsonRecord(item)) return jsonError(400, "invalid spec entry");
        if (!isNonEmptyString(item.id) || !isNonEmptyString(item.milestoneId) || !isNonEmptyString(item.slug) || !isNonEmptyString(item.title)) {
          return jsonError(400, "spec requires id, milestoneId, slug, and title");
        }
        const statusRaw = isString(item.status) ? item.status : "pending";
        if (!isSpecStatus(statusRaw)) return jsonError(400, `invalid spec status: ${statusRaw}`);
        const dependsOn: string[] = [];
        if (Array.isArray(item.dependsOn)) {
          for (const dep of item.dependsOn) {
            if (isString(dep)) dependsOn.push(dep);
          }
        }
        specs.push({
          id: item.id,
          milestoneId: item.milestoneId,
          slug: item.slug,
          title: item.title,
          status: statusRaw,
          dependsOn,
          bodyMd: isString(item.bodyMd) ? item.bodyMd : "",
          updatedAt: isString(item.updatedAt) ? item.updatedAt : nowIso,
        });
      }
    }

    const specChecks: SpecCheckRecord[] = [];
    if (Array.isArray(rec.specChecks)) {
      for (const item of rec.specChecks) {
        if (!isJsonRecord(item)) return jsonError(400, "invalid specCheck entry");
        if (!isNonEmptyString(item.id) || !isNonEmptyString(item.specId) || !isFiniteNumber(item.itemIndex) || !isString(item.description)) {
          return jsonError(400, "specCheck requires id, specId, itemIndex, and description");
        }
        const statusRaw = isString(item.status) ? item.status : "pending";
        if (!isSpecCheckStatus(statusRaw)) return jsonError(400, `invalid specCheck status: ${statusRaw}`);
        specChecks.push({
          id: item.id,
          specId: item.specId,
          itemIndex: item.itemIndex,
          description: item.description,
          command: isString(item.command) ? item.command : "",
          expected: isString(item.expected) ? item.expected : "",
          status: statusRaw,
          verifiedAt: isString(item.verifiedAt) ? item.verifiedAt : null,
        });
      }
    }

    const worklogThreads: WorklogThreadRecord[] = [];
    if (Array.isArray(rec.worklogThreads)) {
      for (const item of rec.worklogThreads) {
        if (!isJsonRecord(item)) return jsonError(400, "invalid worklogThread entry");
        if (!isNonEmptyString(item.id) || !isNonEmptyString(item.title)) {
          return jsonError(400, "worklogThread requires id and title");
        }
        const stageRaw = isString(item.stage) ? item.stage : "open";
        if (!isWorklogStage(stageRaw)) return jsonError(400, `invalid worklog stage: ${stageRaw}`);
        worklogThreads.push({
          id: item.id,
          workspaceId: wsId,
          milestoneId: isString(item.milestoneId) ? item.milestoneId : null,
          specId: isString(item.specId) ? item.specId : null,
          title: item.title,
          stage: stageRaw,
          createdAt: isString(item.createdAt) ? item.createdAt : nowIso,
          updatedAt: isString(item.updatedAt) ? item.updatedAt : nowIso,
        });
      }
    }

    const worklogEntries: WorklogEntryRecord[] = [];
    if (Array.isArray(rec.worklogEntries)) {
      for (const item of rec.worklogEntries) {
        if (!isJsonRecord(item)) return jsonError(400, "invalid worklogEntry entry");
        if (!isNonEmptyString(item.id) || !isNonEmptyString(item.threadId) || !isString(item.body)) {
          return jsonError(400, "worklogEntry requires id, threadId, and body");
        }
        const kindRaw = isString(item.kind) ? item.kind : "note";
        if (!isWorklogEntryKind(kindRaw)) return jsonError(400, `invalid worklog entry kind: ${kindRaw}`);
        worklogEntries.push({
          id: item.id,
          threadId: item.threadId,
          kind: kindRaw,
          body: item.body,
          createdAt: isString(item.createdAt) ? item.createdAt : nowIso,
        });
      }
    }

    // Cross-workspace ownership guard: ensure every submitted row and parent reference
    // belongs strictly to `wsId` and cannot overwrite records belonging to another workspace.
    const allMilestones = deps.store.listMilestones();
    const ownedMilestoneIds = new Set<string>();
    const foreignMilestoneIds = new Set<string>();
    for (const existingMs of allMilestones) {
      if (existingMs.workspaceId === wsId) ownedMilestoneIds.add(existingMs.id);
      else foreignMilestoneIds.add(existingMs.id);
    }
    for (const ms of milestones) {
      if (foreignMilestoneIds.has(ms.id)) {
        return jsonError(403, `milestone id '${ms.id}' belongs to another workspace`, "cross_workspace_id");
      }
      ownedMilestoneIds.add(ms.id);
    }

    const ownedSpecIds = new Set<string>();
    const foreignSpecIds = new Set<string>();
    for (const existingMs of allMilestones) {
      const targetSet = existingMs.workspaceId === wsId ? ownedSpecIds : foreignSpecIds;
      for (const existingSp of deps.store.listSpecs(existingMs.id)) {
        targetSet.add(existingSp.id);
      }
    }
    for (const sp of specs) {
      if (!ownedMilestoneIds.has(sp.milestoneId)) {
        return jsonError(403, `spec '${sp.id}' references milestone '${sp.milestoneId}' outside workspace`, "cross_workspace_id");
      }
      if (foreignSpecIds.has(sp.id)) {
        return jsonError(403, `spec id '${sp.id}' belongs to another workspace`, "cross_workspace_id");
      }
      ownedSpecIds.add(sp.id);
    }

    const foreignCheckIds = new Set<string>();
    for (const foreignSpecId of foreignSpecIds) {
      for (const existingChk of deps.store.listSpecChecks(foreignSpecId)) {
        foreignCheckIds.add(existingChk.id);
      }
    }
    for (const chk of specChecks) {
      if (!ownedSpecIds.has(chk.specId)) {
        return jsonError(403, `specCheck '${chk.id}' references spec '${chk.specId}' outside workspace`, "cross_workspace_id");
      }
      if (foreignCheckIds.has(chk.id)) {
        return jsonError(403, `specCheck id '${chk.id}' belongs to another workspace`, "cross_workspace_id");
      }
    }

    const ownedThreadIds = new Set<string>();
    const foreignThreadIds = new Set<string>();
    for (const wsRecord of deps.store.listWorkspaces()) {
      const targetSet = wsRecord.id === wsId ? ownedThreadIds : foreignThreadIds;
      for (const existingTh of deps.store.listWorklogThreads(wsRecord.id)) {
        targetSet.add(existingTh.id);
      }
    }
    for (const th of worklogThreads) {
      if (foreignThreadIds.has(th.id)) {
        return jsonError(403, `worklogThread id '${th.id}' belongs to another workspace`, "cross_workspace_id");
      }
      if (th.milestoneId !== null && !ownedMilestoneIds.has(th.milestoneId)) {
        return jsonError(403, `worklogThread '${th.id}' references milestone '${th.milestoneId}' outside workspace`, "cross_workspace_id");
      }
      if (th.specId !== null && !ownedSpecIds.has(th.specId)) {
        return jsonError(403, `worklogThread '${th.id}' references spec '${th.specId}' outside workspace`, "cross_workspace_id");
      }
      ownedThreadIds.add(th.id);
    }

    const foreignEntryIds = new Set<string>();
    for (const foreignThreadId of foreignThreadIds) {
      for (const existingEn of deps.store.listWorklogEntries(foreignThreadId)) {
        foreignEntryIds.add(existingEn.id);
      }
    }
    for (const en of worklogEntries) {
      if (!ownedThreadIds.has(en.threadId)) {
        return jsonError(403, `worklogEntry '${en.id}' references thread '${en.threadId}' outside workspace`, "cross_workspace_id");
      }
      if (foreignEntryIds.has(en.id)) {
        return jsonError(403, `worklogEntry id '${en.id}' belongs to another workspace`, "cross_workspace_id");
      }
    }

    const imported = deps.store.importTrackerBatch({
      milestones,
      specs,
      specChecks,
      worklogThreads,
      worklogEntries,
    });
    return { status: 200, body: { ok: true, workspaceId: wsId, imported: { ...imported } } };
  }

  // Tracker HTTP API: GET /v2/workspaces/:ws/tracker/export (deterministic markdown snapshot)
  const wsTrackerExportMatch = /^\/v2\/workspaces\/([^/]+)\/tracker\/export$/u.exec(path);
  if (req.method === "GET" && wsTrackerExportMatch !== null) {
    const wsParam = decodeURIComponent(wsTrackerExportMatch[1] ?? "");
    const existing = deps.store.getWorkspace(wsParam);
    const wsId = existing?.id ?? resolveWorkspaceId(deps.store, wsParam);
    const denied = requireAuth(principal, "tracker.read", wsId);
    if (denied !== null) return denied;
    if (existing === null) return jsonError(404, `workspace not found: ${wsParam}`);
    const markdown = exportTrackerSnapshotMarkdown(deps.store, wsId);
    const format = getQueryParam(req.path, "format").toLowerCase();
    if (format === "md" || format === "markdown") {
      return {
        status: 200,
        body: { ok: true },
        contentType: "text/markdown; charset=utf-8",
        rawBody: markdown,
      };
    }
    const milestones = deps.store.listMilestones(wsId);
    const specs = milestones.flatMap((m) => deps.store.listSpecs(m.id));
    const specChecks = specs.flatMap((s) => deps.store.listSpecChecks(s.id));
    const worklogThreads = deps.store.listWorklogThreads(wsId);
    const worklogEntries = worklogThreads.flatMap((t) => deps.store.listWorklogEntries(t.id));
    return {
      status: 200,
      body: {
        ok: true,
        workspaceId: wsId,
        slug: existing.slug,
        markdown,
        counts: {
          milestones: milestones.length,
          specs: specs.length,
          specChecks: specChecks.length,
          worklogThreads: worklogThreads.length,
          worklogEntries: worklogEntries.length,
        },
      },
    };
  }

  // Tracker HTTP API: GET/POST /v2/workspaces/:ws/milestones
  const wsMilestonesMatch = /^\/v2\/workspaces\/([^/]+)\/milestones$/u.exec(path);
  if (wsMilestonesMatch !== null) {
    const wsId = resolveWorkspaceId(deps.store, decodeURIComponent(wsMilestonesMatch[1] ?? ""));
    if (req.method === "GET") {
      const denied = requireAuth(principal, "tracker.read", wsId);
      if (denied !== null) return denied;
      const query = getQueryParam(req.path, "q");
      const finder = buildMilestoneFinder(deps.store.listMilestones(wsId), query);
      return {
        status: 200,
        body: {
          ok: true,
          workspaceId: wsId,
          query: finder.query,
          total: finder.total,
          lastWorkedOn: finder.lastWorkedOn.map(serializeFinderItem),
          newest: finder.newest.map(serializeFinderItem),
          matches: finder.matches.map(serializeFinderItem),
        },
      };
    }
    if (req.method === "POST") {
      const denied = requireAuth(principal, "tracker.write", wsId);
      if (denied !== null) return denied;
      const parsed = parseJsonRecord(req.body);
      if (!parsed.ok) return jsonError(400, parsed.error);
      const rec = parsed.value;
      if (!isFiniteNumber(rec.number) || !Number.isInteger(rec.number) || rec.number < 0) {
        return jsonError(400, "number must be a non-negative integer");
      }
      if (!isNonEmptyString(rec.slug) || !isNonEmptyString(rec.title)) {
        return jsonError(400, "slug and title are required");
      }
      const statusRaw = isString(rec.status) ? rec.status : "not_started";
      if (!isMilestoneStatus(statusRaw)) return jsonError(400, "invalid milestone status");
      const readmeMd = isString(rec.readmeMd) ? rec.readmeMd : "";
      const explicitSummary = isNonEmptyString(rec.summary) ? rec.summary : null;
      const derivedSummary = capText(
        (explicitSummary ?? milestoneSummary(readmeMd) ?? rec.title).replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim(),
      );
      const nowIso = new Date().toISOString();
      const milestone: MilestoneRecord = {
        id: isNonEmptyString(rec.id) ? rec.id : `ms:${wsId}:${rec.slug}`,
        workspaceId: wsId,
        number: rec.number,
        slug: rec.slug,
        title: rec.title,
        summary: derivedSummary,
        status: statusRaw,
        owner: isNonEmptyString(rec.owner) ? rec.owner : null,
        targetDate: isNonEmptyString(rec.targetDate) ? rec.targetDate : null,
        readmeMd,
        lastWorkAt: isNonEmptyString(rec.lastWorkAt) ? rec.lastWorkAt : nowIso,
        createdAt: isNonEmptyString(rec.createdAt) ? rec.createdAt : nowIso,
        updatedAt: nowIso,
      };
      const saved = deps.store.upsertMilestone(milestone);
      return { status: 201, body: { ok: true, milestone: { ...saved } } };
    }
  }

  // Tracker HTTP API: GET /v2/workspaces/:ws/milestones/:slug
  const wsMilestoneDetailMatch = /^\/v2\/workspaces\/([^/]+)\/milestones\/([^/]+)$/u.exec(path);
  if (req.method === "GET" && wsMilestoneDetailMatch !== null) {
    const wsId = resolveWorkspaceId(deps.store, decodeURIComponent(wsMilestoneDetailMatch[1] ?? ""));
    const slug = decodeURIComponent(wsMilestoneDetailMatch[2] ?? "");
    const denied = requireAuth(principal, "tracker.read", wsId);
    if (denied !== null) return denied;
    const milestone = deps.store.getMilestone(wsId, slug);
    if (milestone === null) return jsonError(404, `milestone not found: ${slug}`);

    const specs = deps.store.listSpecs(milestone.id);
    let verifiedChecks = 0;
    let totalChecks = 0;
    const specPayloads = specs.map((spec) => {
      const checks = deps.store.listSpecChecks(spec.id);
      const verified = checks.filter((c) => c.status === "verified").length;
      verifiedChecks += verified;
      totalChecks += checks.length;
      return {
        id: spec.id,
        slug: spec.slug,
        title: spec.title,
        status: spec.status,
        dependsOn: [...spec.dependsOn],
        updatedAt: spec.updatedAt,
        progress: { verified, total: checks.length },
        checks: checks.map((c) => ({
          id: c.id,
          specId: c.specId,
          itemIndex: c.itemIndex,
          description: c.description,
          command: c.command,
          expected: c.expected,
          status: c.status,
          verifiedAt: c.verifiedAt,
        })),
      };
    });

    const worklogThreads = deps.store.listWorklogThreads(wsId, milestone.id).map((thread) => ({
      id: thread.id,
      workspaceId: thread.workspaceId,
      milestoneId: thread.milestoneId,
      specId: thread.specId,
      title: thread.title,
      stage: thread.stage,
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
      entries: deps.store.listWorklogEntries(thread.id).map((e) => ({
        id: e.id,
        threadId: e.threadId,
        kind: e.kind,
        body: e.body,
        createdAt: e.createdAt,
      })),
    }));

    return {
      status: 200,
      body: {
        ok: true,
        summary: milestone.summary,
        progress: { verified: verifiedChecks, total: totalChecks },
        milestone: { ...milestone },
        specs: specPayloads,
        worklogThreads,
      },
    };
  }

  // Tracker HTTP API: POST /v2/workspaces/:ws/specs/:id/claim
  const specClaimMatch = /^\/v2\/workspaces\/([^/]+)\/specs\/([^/]+)\/claim$/u.exec(path);
  if (req.method === "POST" && specClaimMatch !== null) {
    const wsId = resolveWorkspaceId(deps.store, decodeURIComponent(specClaimMatch[1] ?? ""));
    const specId = decodeURIComponent(specClaimMatch[2] ?? "");
    const denied = requireAuth(principal, "tracker.write", wsId);
    if (denied !== null) return denied;
    const parsed = req.body.trim().length === 0 ? { ok: true as const, value: {} } : parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    const holderId = isNonEmptyString(rec.holderId) ? rec.holderId : principal.actorId;
    const ttlSeconds = isFiniteNumber(rec.ttlSeconds) && rec.ttlSeconds > 0 ? rec.ttlSeconds : 600;
    const nowIso = isNonEmptyString(rec.nowIso) ? rec.nowIso : undefined;

    const result = deps.store.acquireSpecClaim({ specId, holderId, ttlSeconds, nowIso });
    if (!result.acquired) {
      return {
        status: 409,
        body: {
          ok: false,
          error: `spec ${specId} is already claimed by ${result.existing.holderId}`,
          existing: { ...result.existing },
        },
      };
    }
    return { status: 200, body: { ok: true, claim: { ...result.claim } } };
  }

  return jsonError(404, `not found: ${req.method} ${path}`);
}

function readHeaderValue(raw: string | readonly string[] | undefined): string | null {
  if (Array.isArray(raw)) {
    return raw.length > 0 ? raw.join(", ") : null;
  }
  return isString(raw) ? raw : null;
}

/** Node/Bun `http.createServer` request listener adapter including SSE for `/v2/mcp/events/stream`. */
export function createControlPlaneNodeHandler(
  deps: ControlPlaneDeps,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const url = req.url ?? "/";
    const path = url.split("?")[0] ?? "/";
    const remoteIp = req.socket.remoteAddress ?? "";
    const host = readHeaderValue(req.headers.host);
    const authorization = readHeaderValue(req.headers.authorization);
    const tailnetDevice = readHeaderValue(req.headers["x-tailnet-device"]);
    const cookie = readHeaderValue(req.headers.cookie);
    const origin = readHeaderValue(req.headers.origin);
    const referer = readHeaderValue(req.headers.referer);
    const secFetchSite = readHeaderValue(req.headers["sec-fetch-site"]);
    const contentType = readHeaderValue(req.headers["content-type"]);

    if (req.method === "GET" && path === "/v2/mcp/events/stream") {
      const auth = authenticateRequest({ host, remoteIp, authorization, tailnetDevice }, deps.authConfig, deps.store);
      if (!auth.ok) {
        res.writeHead(auth.status, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: auth.error }));
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const unsub = deps.eventsHub.subscribeStream(
        null,
        (envelope) => {
          res.write(`id: ${envelope.cursor}\nevent: ${envelope.name}\ndata: ${JSON.stringify(envelope)}\n\n`);
        },
        auth.principal.workspaceId,
      );
      req.on("close", unsub);
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let bodyTooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (bodyTooLarge) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_HTTP_BODY_BYTES) {
        bodyTooLarge = true;
        chunks.length = 0;
        res
          .writeHead(413, { "content-type": "application/json" })
          .end(
            JSON.stringify({
              ok: false,
              code: "payload_too_large",
              error: `request body exceeds ${String(MAX_HTTP_BODY_BYTES)} byte limit`,
            }),
          );
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (bodyTooLarge) return;
      const body = Buffer.concat(chunks).toString("utf8");
      void (async () => {
        try {
          const out = await handleControlPlaneRequest(
            {
              method: req.method ?? "GET",
              path: url,
              host,
              remoteIp,
              authorization,
              tailnetDevice,
              cookie,
              origin,
              referer,
              secFetchSite,
              contentType,
              body,
            },
            deps,
          );
          res.statusCode = out.status;
          if (out.headers !== undefined) {
            for (const hdr of out.headers) {
              res.setHeader(hdr.name, hdr.value);
            }
          }
          if (out.rawBytes !== undefined) {
            res.setHeader("content-type", out.contentType ?? "application/octet-stream");
            res.end(Buffer.from(out.rawBytes));
            return;
          }
          if (out.rawBody !== undefined) {
            res.setHeader("content-type", out.contentType ?? "text/html; charset=utf-8");
            res.end(out.rawBody);
            return;
          }
          res.setHeader("content-type", out.contentType ?? "application/json");
          res.end(JSON.stringify(out.body));
        } catch (cause) {
          if (!res.headersSent) {
            res.writeHead(500, { "content-type": "application/json" });
          }
          res.end(
            JSON.stringify({
              ok: false,
              code: "internal_error",
              error: cause instanceof Error ? cause.message : "internal server error",
            }),
          );
        }
      })();
    });
  };
}
