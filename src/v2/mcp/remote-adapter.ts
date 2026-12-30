/**
 * Remote v2 Control Plane MCP adapter backing `POST /v2/mcp`.
 *
 * Security invariants enforced on every call:
 * - Every tool checks `canAuthorizeOperation` with scope capped at `order`
 *   and `isHumanSession: false`: MCP agents can NEVER execute `approve`-scope
 *   actions or bypass WebAuthn passkey step-up.
 * - Workspace-scoped tokens cannot read or mutate other workspaces or fleet
 *   endpoints outside their bound workspace.
 * - Djinn messages and orders emitted through MCP are always marked
 *   `senderKind: "mcp"`, `zone: "untrusted"`, `isHumanOperator: false`.
 * - Missing workspaces are never auto-created over MCP; structured
 *   `passkey_required` or `workspace_not_found` guidance with `/v2/ui` links
 *   is returned instead.
 */

import { randomUUID } from "node:crypto";

import type { JsonValue } from "../../core/model.ts";
import { hasRollback, riskReasonsOf } from "../../core/spec-check.ts";
import { capText, milestoneSummary } from "../../web/milestone-summary.ts";
import {
  canAuthorizeOperation,
  workspaceSlugProblem,
  type ApiOperation,
} from "../contracts/api.ts";
import type { CandleSeverity, TokenScope } from "../contracts/events.ts";
import {
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  readStringArray,
  type JsonRecord,
} from "../contracts/json.ts";
import { validateBranchHandoff } from "../contracts/sandbox.ts";
import type { AuthPrincipal } from "../control-plane/auth.ts";
import { isPrivateOrMetadataIpOrHost } from "../control-plane/bay-executor.ts";
import { lightCandle } from "../control-plane/candles.ts";
import { enqueueDjinnMessage, ensureWorkspaceMasterDjinn, spawnTaskDjinn } from "../control-plane/djinn-engine.ts";
import type { ControlPlaneDeps, HttpRequestInput } from "../control-plane/http.ts";
import { computeNextCronDueAt, expireStaleApprovals } from "../control-plane/scheduler.ts";
import type {
  ControlPlaneStore,
  JobRecord,
  MilestoneRecord,
  MilestoneStatus,
  SpecCheckRecord,
  SpecCheckStatus,
  SpecRecord,
  SpecStatus,
  WorklogEntryKind,
  WorklogStage,
  WorklogThreadRecord,
  WorkspaceRecord,
} from "../control-plane/store.ts";
import {
  executeScopedMemoryQuery,
  queryMemoryTemplate,
  UNTRUSTED_QUOTE_NOTICE,
  type MemoryDataset,
} from "../memory/duckdb-memory.ts";
import { createHybridMemoryBackend } from "../memory/hybrid-backend.ts";
import { buildMilestoneFinder } from "../tracker/finder.ts";
import {
  DARIUS_MCP_TOOLS,
  findDariusTool,
  findHumanOnlyAction,
} from "./catalog.ts";
import {
  toolError,
  toolSuccess,
  type McpPromptDefinition,
  type McpPromptResult,
  type McpResourceDefinition,
  type McpResourceReadResult,
  type McpToolDefinition,
  type McpToolResult,
} from "./protocol.ts";
import type { McpServerAdapter } from "./server.ts";
import { createMcpSkillsCatalog, type McpSkillsCatalog } from "./skills.ts";

export interface RemoteMcpAdapterInput {
  readonly principal: AuthPrincipal;
  readonly deps: ControlPlaneDeps;
  readonly req: HttpRequestInput;
  readonly skills?: McpSkillsCatalog;
}

interface UnregisteredRepoEntry {
  readonly slug: string;
  readonly workers: readonly string[];
  readonly slugError: string | null;
  readonly adoptUrl: string;
}

function hostWithoutPort(rawHost: string): string {
  const lower = rawHost.trim().toLowerCase();
  if (lower.startsWith("[")) {
    const close = lower.indexOf("]");
    return close === -1 ? lower : lower.slice(0, close + 1);
  }
  const colon = lower.indexOf(":");
  return colon === -1 ? lower : lower.slice(0, colon);
}

function isLoopbackHostName(host: string): boolean {
  const bare = host.replace(/^\[|\]$/gu, "");
  return bare === "127.0.0.1" || bare === "localhost" || bare === "::1";
}

function resolveUiOrigin(deps: ControlPlaneDeps, req: HttpRequestInput): string {
  const rpId = deps.authConfig.webauthnRpId?.trim().toLowerCase() ?? "";
  const rawHost = req.host?.trim() ?? "";
  if (rawHost.length > 0) {
    const bareHost = hostWithoutPort(rawHost);
    const loopback = isLoopbackHostName(bareHost);
    if (rpId.length === 0 || bareHost === rpId || (loopback && isLoopbackHostName(rpId))) {
      return `${loopback ? "http" : "https"}://${rawHost}`;
    }
  }
  if (rpId.length > 0 && !isLoopbackHostName(rpId)) {
    return `https://${rpId}`;
  }
  if (rawHost.length > 0) {
    const loopback = isLoopbackHostName(hostWithoutPort(rawHost));
    return `${loopback ? "http" : "https"}://${rawHost}`;
  }
  return "";
}

function uiUrl(origin: string, path: string): string {
  return `${origin}${path}`;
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

function collectUnregisteredWorkerRepos(
  store: ControlPlaneStore,
  origin: string,
): readonly UnregisteredRepoEntry[] {
  const registered = new Set(store.listWorkspaces().map((w) => w.slug.toLowerCase()));
  const byLower = new Map<string, { slug: string; workers: Set<string> }>();
  for (const worker of store.listWorkers()) {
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
      adoptUrl: uiUrl(origin, `/v2/ui?adopt=${encodeURIComponent(entry.slug)}`),
    }))
    .toSorted((a, b) => a.slug.localeCompare(b.slug));
}

function workersAdvertisingRepo(store: ControlPlaneStore, slug: string): readonly string[] {
  const lower = slug.trim().toLowerCase();
  const names: string[] = [];
  for (const worker of store.listWorkers()) {
    if ((worker.repos ?? []).some((repo) => repo.trim().toLowerCase() === lower)) {
      names.push(worker.name);
    }
  }
  return names.toSorted((a, b) => a.localeCompare(b));
}

function resolveWorkspaceId(store: ControlPlaneStore, idOrSlug: string): string {
  const ws = store.getWorkspace(idOrSlug);
  if (ws !== null) return ws.id;
  return idOrSlug.startsWith("ws_") ? idOrSlug : `ws_${idOrSlug}`;
}

function strArg(args: JsonRecord, key: string): string | null {
  const v = args[key];
  if (!isNonEmptyString(v)) return null;
  return v.trim();
}

function boolArg(args: JsonRecord, key: string): boolean {
  return isBoolean(args[key]) ? args[key] : false;
}

function intArg(args: JsonRecord, key: string): number | null {
  const v = args[key];
  if (!isFiniteNumber(v) || !Number.isInteger(v)) return null;
  return v;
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

function isSpecCheckStatus(value: string): value is SpecCheckStatus {
  return value === "pending" || value === "verified" || value === "failed" || value === "skipped";
}

function isWorkflowStage(value: string): value is Exclude<WorklogStage, "open" | "done"> {
  return (
    value === "planned" ||
    value === "dispatched" ||
    value === "verified" ||
    value === "committed" ||
    value === "reviewed"
  );
}

const SAFE_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SAFE_SKILL_PATH_RE = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/u;

function isValidTrackerSlug(slug: string): boolean {
  return SAFE_SLUG_RE.test(slug) && !slug.includes("..");
}

function validateJobSkillPath(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 256) return null;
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

function isJobTriggerKind(value: string): value is JobRecord["triggerKind"] {
  return value === "schedule" || value === "order" || value === "vigil" || value === "event";
}

function serializeJob(job: JobRecord): JsonRecord {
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
    skillPath: job.skillPath ?? null,
    instructions: job.instructions ?? null,
    fixedAllowedUrls: job.fixedAllowedUrls !== undefined ? [...job.fixedAllowedUrls] : [],
  };
}

function isValidIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(raw)) return false;
  const parts = raw.split("-");
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function isWorklogEntryKind(value: string): value is WorklogEntryKind {
  return value === "note" || value === "artifact" || value === "decision" || value === "review";
}

function isCandleSeverity(value: string): value is CandleSeverity {
  return value === "critical" || value === "high" || value === "medium" || value === "low" || value === "info";
}

interface ResolvedSpec {
  readonly milestone: MilestoneRecord;
  readonly spec: SpecRecord;
}

function listWorkspaceSpecs(store: ControlPlaneStore, workspaceId: string): readonly ResolvedSpec[] {
  const milestones = store.listMilestones(workspaceId);
  const out: ResolvedSpec[] = [];
  for (const milestone of milestones) {
    for (const spec of store.listSpecs(milestone.id)) {
      out.push({ milestone, spec });
    }
  }
  return out;
}

function normalizeSpecSlug(raw: string): string {
  return raw.replace(/^\.tracker\//u, "").replace(/\.md$/iu, "").trim().toLowerCase();
}

function resolveSpecInWorkspace(
  store: ControlPlaneStore,
  workspaceId: string,
  ref: string,
): ResolvedSpec | null {
  const direct = store.getSpec(ref);
  if (direct !== null) {
    const milestone = store
      .listMilestones(workspaceId)
      .find((m) => m.id === direct.milestoneId);
    if (milestone !== undefined) return { milestone, spec: direct };
  }
  const all = listWorkspaceSpecs(store, workspaceId);
  const norm = normalizeSpecSlug(ref);
  const slash = norm.indexOf("/");
  if (slash !== -1) {
    const msPart = norm.slice(0, slash);
    const spPart = norm.slice(slash + 1);
    const found = all.find(
      (entry) =>
        (entry.milestone.slug.toLowerCase() === msPart ||
          entry.milestone.id.toLowerCase() === msPart) &&
        (normalizeSpecSlug(entry.spec.slug) === spPart || entry.spec.id.toLowerCase() === spPart),
    );
    if (found !== undefined) return found;
  }
  const bySlug = all.filter(
    (entry) => normalizeSpecSlug(entry.spec.slug) === norm || entry.spec.id === ref,
  );
  if (bySlug.length === 1 && bySlug[0] !== undefined) return bySlug[0];
  return null;
}

function isSpecComplete(store: ControlPlaneStore, spec: SpecRecord): boolean {
  if (spec.status === "complete") return true;
  const checks = store.listSpecChecks(spec.id);
  return checks.length > 0 && checks.every((c) => c.status === "verified" || c.status === "skipped");
}

function isDependencySatisfied(
  dep: string,
  ownMilestone: MilestoneRecord,
  all: readonly ResolvedSpec[],
  completedIds: ReadonlySet<string>,
): boolean {
  const trimmed = dep.trim();
  if (trimmed.length === 0) return true;
  const norm = normalizeSpecSlug(trimmed);
  for (const entry of all) {
    if (!completedIds.has(entry.spec.id)) continue;
    const msSlug = entry.milestone.slug.toLowerCase();
    const spSlug = normalizeSpecSlug(entry.spec.slug);
    if (entry.spec.id === trimmed) return true;
    if (norm === `${msSlug}/${spSlug}`) return true;
    if (entry.milestone.id === ownMilestone.id) {
      if (spSlug === norm) return true;
      if (/^\d+$/u.test(norm) && spSlug.startsWith(`${norm}-`)) return true;
    }
  }
  return false;
}

function dependencyExistsInWorkspace(
  dep: string,
  ownMilestone: MilestoneRecord,
  all: readonly ResolvedSpec[],
): boolean {
  const trimmed = dep.trim();
  if (trimmed.length === 0) return true;
  const norm = normalizeSpecSlug(trimmed);
  for (const entry of all) {
    const msSlug = entry.milestone.slug.toLowerCase();
    const spSlug = normalizeSpecSlug(entry.spec.slug);
    if (entry.spec.id === trimmed) return true;
    if (norm === `${msSlug}/${spSlug}`) return true;
    if (entry.milestone.id === ownMilestone.id) {
      if (spSlug === norm) return true;
      if (/^\d+$/u.test(norm) && spSlug.startsWith(`${norm}-`)) return true;
    }
  }
  return false;
}

function runRemoteDeterministicSpecCheck(
  store: ControlPlaneStore,
  workspaceId: string,
  resolved: ResolvedSpec,
): JsonRecord {
  const { milestone, spec } = resolved;
  const all = listWorkspaceSpecs(store, workspaceId);
  const checks = store.listSpecChecks(spec.id);
  const problems: string[] = [];
  const warnings: string[] = [];

  for (const dep of spec.dependsOn) {
    if (!dependencyExistsInWorkspace(dep, milestone, all)) {
      problems.push(`depends_on: ${dep} does not exist in workspace`);
    }
  }

  for (const chk of checks) {
    const cmd = chk.command.trim();
    const exp = chk.expected.trim();
    if (cmd.length === 0 && !exp.toLowerCase().startsWith("manual")) {
      problems.push(`item ${String(chk.itemIndex)}: missing Command`);
    }
    if (exp.length === 0) {
      problems.push(`item ${String(chk.itemIndex)}: missing Expected`);
    }
    if (/^(?:echo(?:\s|$)|true(?:\s|$)|:(?:\s|$))/u.test(cmd) && !exp.toLowerCase().startsWith("manual")) {
      problems.push(`item ${String(chk.itemIndex)}: placeholder or no-op Command '${cmd}'`);
    }
  }

  const openChecks = checks.filter((c) => c.status !== "verified" && c.status !== "skipped").length;
  if (openChecks > 5) {
    warnings.push(`spec has ${String(openChecks)} open checklist items (recommended max: 5)`);
  }

  // Feed both the stored spec body and any check commands into the canonical risk scanner.
  const syntheticCommandLines = checks
    .map((c) => c.command.trim())
    .filter((cmd) => cmd.length > 0 && !spec.bodyMd.includes(cmd))
    .map((cmd) => `  - Command: \`${cmd}\``);
  const scanText =
    syntheticCommandLines.length > 0
      ? `${spec.bodyMd}\n\n${syntheticCommandLines.join("\n")}\n`
      : spec.bodyMd;
  const riskReasons: JsonValue[] = riskReasonsOf(scanText).map((r) => ({
    pattern: r.pattern,
    class: r.class,
    line: r.line,
    text: r.text.slice(0, 120),
  }));
  const risk = riskReasons.length > 0 ? "high" : "low";
  if (risk === "high" && !hasRollback(spec.bodyMd)) {
    problems.push("the spec is high risk and has no ## Rollback section with text");
  }

  return {
    ok: problems.length === 0,
    workspaceId,
    milestoneSlug: milestone.slug,
    specId: spec.id,
    specSlug: spec.slug,
    risk,
    riskReasons,
    problems,
    warnings,
    checkCount: checks.length,
    openCheckCount: openChecks,
  };
}

interface NextSpecOutcome {
  readonly status: "task" | "claimed" | "complete";
  readonly selected: ResolvedSpec | null;
  readonly nextCheck: SpecCheckRecord | null;
  readonly skippedClaimed: readonly JsonRecord[];
}

function findNextSpecInWorkspace(
  store: ControlPlaneStore,
  workspaceId: string,
  holderId: string | null,
  force: boolean,
): NextSpecOutcome {
  const nowIso = new Date().toISOString();
  const activeMilestones = store
    .listMilestones(workspaceId)
    .filter(
      (m) =>
        m.status !== "complete" &&
        m.status !== "archived" &&
        m.status !== "deferred" &&
        m.status !== "closed",
    )
    .toSorted((a, b) => a.number - b.number || a.slug.localeCompare(b.slug));

  const all = listWorkspaceSpecs(store, workspaceId);
  const completedIds = new Set<string>(
    all.filter((entry) => isSpecComplete(store, entry.spec)).map((entry) => entry.spec.id),
  );

  const skippedClaimed: JsonRecord[] = [];
  for (const milestone of activeMilestones) {
    const specs = store
      .listSpecs(milestone.id)
      .toSorted((a, b) => a.slug.localeCompare(b.slug));
    for (const spec of specs) {
      if (completedIds.has(spec.id) || spec.status === "skipped" || spec.status === "blocked") {
        continue;
      }
      const depsOk = spec.dependsOn.every((dep) =>
        isDependencySatisfied(dep, milestone, all, completedIds),
      );
      if (!depsOk) continue;

      const claim = store.getSpecClaim(spec.id, nowIso);
      if (!force && claim !== null && (holderId === null || claim.holderId !== holderId)) {
        skippedClaimed.push({
          specId: spec.id,
          specSlug: spec.slug,
          milestoneSlug: milestone.slug,
          holderId: claim.holderId,
          expiresAt: claim.expiresAt,
        });
        continue;
      }

      const checks = store.listSpecChecks(spec.id);
      const nextCheck =
        checks.find((c) => c.status !== "verified" && c.status !== "skipped") ?? null;
      return {
        status: "task",
        selected: { milestone, spec },
        nextCheck,
        skippedClaimed,
      };
    }
  }

  return {
    status: skippedClaimed.length > 0 ? "claimed" : "complete",
    selected: null,
    nextCheck: null,
    skippedClaimed,
  };
}

function serializeCheck(c: SpecCheckRecord): JsonRecord {
  return {
    id: c.id,
    specId: c.specId,
    itemIndex: c.itemIndex,
    description: c.description,
    command: c.command,
    expected: c.expected,
    status: c.status,
    verifiedAt: c.verifiedAt,
  };
}

function serializeThread(store: ControlPlaneStore, thread: WorklogThreadRecord): JsonRecord {
  const entries = store.listWorklogEntries(thread.id);
  return {
    id: thread.id,
    workspaceId: thread.workspaceId,
    milestoneId: thread.milestoneId,
    specId: thread.specId,
    title: thread.title,
    stage: thread.stage,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    entryCount: entries.length,
    entries: entries.map((e) => ({
      id: e.id,
      threadId: e.threadId,
      kind: e.kind,
      body: e.body,
      createdAt: e.createdAt,
    })),
  };
}

function listAllMcpTools(): readonly McpToolDefinition[] {
  return DARIUS_MCP_TOOLS.map((spec) => spec.definition);
}

function projectFinderItem(item: {
  readonly id: string;
  readonly number: number;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly status: string;
  readonly lastWorkAt: string | null;
  readonly createdAt: string;
}): JsonRecord {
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

/** Create the Control Plane MCP server adapter for one authenticated HTTP request. */
export function createRemoteMcpAdapter(input: RemoteMcpAdapterInput): McpServerAdapter {
  const { principal, deps, req } = input;
  const store = deps.store;
  const skills = input.skills ?? createMcpSkillsCatalog();
  const origin = resolveUiOrigin(deps, req);
  const requirePasskey = deps.authConfig.requirePasskeyForApprove === true;
  const approverRestricted =
    deps.authConfig.approverDevices !== undefined && deps.authConfig.approverDevices.length > 0;
  const passkeysUrl = uiUrl(origin, "/v2/ui/settings/models#passkeys");
  const uiHomeUrl = uiUrl(origin, "/v2/ui");

  // Hard security invariant: MCP execution is capped at `order` and NEVER holds human `approve`.
  const mcpHeldScope: TokenScope = principal.scope === "approve" ? "order" : principal.scope;

  function denyIfForbidden(operation: ApiOperation, targetWorkspaceId: string | null): McpToolResult | null {
    const allowed = canAuthorizeOperation({
      heldScope: mcpHeldScope,
      isHumanSession: false,
      operation,
      tokenWorkspaceId: principal.workspaceId,
      targetWorkspaceId,
    });
    if (allowed) return null;
    // Never echo foreign targetWorkspaceId or token metadata back to a rejected caller.
    return toolError(
      `forbidden: operation '${operation}' is not permitted for principal '${principal.actorId}' (scope=${mcpHeldScope})`,
      {
        code: "forbidden",
        operation,
        heldScope: mcpHeldScope,
      },
    );
  }

  function missingWorkspaceError(rawWorkspace: string): McpToolResult {
    const slug = rawWorkspace.replace(/^ws_/u, "");
    const adoptUrl = uiUrl(origin, `/v2/ui?adopt=${encodeURIComponent(slug)}`);
    const credsCount = store.listPasskeyCredentials().length;
    const bootstrapConfigured = isNonEmptyString(deps.passkeyBootstrapSecret);
    if (requirePasskey) {
      return toolError(
        `workspace '${slug}' is not registered on the Control Plane yet and requires human passkey adoption: open ${adoptUrl}`,
        {
          code: "passkey_required",
          slug,
          adoptUrl,
          passkeysUrl,
          credentialsCount: credsCount,
          canStepUp: principal.canStepUpWithPasskey !== false,
          bootstrapConfigured,
        },
      );
    }
    if (approverRestricted) {
      return toolError(
        `workspace '${slug}' is not registered on the Control Plane yet and requires adoption from an approver device: open ${adoptUrl}`,
        {
          code: "approver_device_required",
          slug,
          adoptUrl,
          canStepUp: principal.canStepUpWithPasskey !== false,
        },
      );
    }
    return toolError(`workspace not found: ${rawWorkspace}`, {
      code: "workspace_not_found",
      slug,
      adoptUrl,
      passkeysUrl,
    });
  }

  function requireExistingWorkspace(
    rawWorkspace: string | null,
    operation: ApiOperation,
  ): { readonly ok: true; readonly ws: WorkspaceRecord } | { readonly ok: false; readonly result: McpToolResult } {
    const target = rawWorkspace ?? principal.workspaceId;
    if (target === null) {
      return {
        ok: false,
        result: toolError("workspace argument is required on the remote Control Plane", {
          code: "invalid_params",
        }),
      };
    }
    const existing = store.getWorkspace(target);
    const wsId = existing?.id ?? resolveWorkspaceId(store, target);
    const denied = denyIfForbidden(operation, wsId);
    if (denied !== null) return { ok: false, result: denied };
    if (existing === null) {
      return { ok: false, result: missingWorkspaceError(target) };
    }
    return { ok: true, ws: existing };
  }

  function listPrompts(): readonly McpPromptDefinition[] {
    return skills.listPrompts();
  }

  async function getPrompt(name: string, args: JsonRecord): Promise<McpPromptResult | null> {
    return skills.getPrompt(name, args);
  }

  function listResources(): readonly McpResourceDefinition[] {
    return skills.listResources();
  }

  async function readResource(uri: string): Promise<McpResourceReadResult | null> {
    return skills.readResource(uri);
  }

  async function callTool(name: string, args: JsonRecord): Promise<McpToolResult> {
    const humanOnly = findHumanOnlyAction(name);
    if (humanOnly !== null) {
      return toolError(
        `${humanOnly.reason} Open ${uiUrl(origin, humanOnly.uiPath)} to complete this action as a human operator.`,
        {
          code: "human_approval_required",
          action: humanOnly.action,
          uiUrl: uiUrl(origin, humanOnly.uiPath),
          passkeysUrl,
        },
      );
    }

    const spec = findDariusTool(name);
    if (spec === null) {
      return toolError(`unknown tool: ${name}`, { code: "unknown_tool" });
    }

    // Central pre-dispatch scope gate derived directly from the tool catalog.
    if (spec.scope === "order" && mcpHeldScope === "read") {
      return toolError(
        `forbidden: tool '${name}' requires 'order' scope (principal '${principal.actorId}' holds 'read')`,
        {
          code: "forbidden",
          operation: spec.operation,
          heldScope: mcpHeldScope,
        },
      );
    }

    switch (name) {
      case "darius_status": {
        const wsArg = strArg(args, "workspace") ?? principal.workspaceId;
        const detailed = boolArg(args, "detailed");
        if (wsArg !== null) {
          const resolved = requireExistingWorkspace(wsArg, "tracker.read");
          if (!resolved.ok) return resolved.result;
          const ws = resolved.ws;
          const milestones = store.listMilestones(ws.id);
          const djinns = store.listDjinns(ws.id);
          const litCandles = store.listCandles(ws.id).filter((c) => c.state === "lit");
          const jobs = store.listJobs(ws.id);
          const basePayload: JsonRecord = detailed
            ? {
                ok: true,
                mode: "remote_control_plane",
                workspace: serializeWorkspace(ws),
                milestones: milestones.length,
                milestoneSlugs: milestones.map((m) => m.slug),
                djinns: djinns.length,
                litCandles: litCandles.length,
                jobs: jobs.length,
                uiUrl: uiUrl(origin, `/v2/ui/w/${encodeURIComponent(ws.slug)}`),
              }
            : {
                ok: true,
                mode: "remote_control_plane",
                workspace: serializeWorkspace(ws),
                milestones: milestones.length,
                djinns: djinns.length,
                litCandles: litCandles.length,
                jobs: jobs.length,
                uiUrl: uiUrl(origin, `/v2/ui/w/${encodeURIComponent(ws.slug)}`),
              };
          return toolSuccess(
            basePayload,
            `Workspace ${ws.slug}: ${String(milestones.length)} milestones, ${String(djinns.length)} djinns, ${String(litCandles.length)} lit candles.`,
          );
        }
        const denied = denyIfForbidden("dashboard.read", null);
        if (denied !== null) return denied;
        expireStaleApprovals(store, new Date().toISOString(), deps.onApprovalResolved);
        const workspaces = store.listWorkspaces();
        const unregistered = collectUnregisteredWorkerRepos(store, origin);
        const workers = store.listWorkers();
        const onlineWorkers = workers.filter((w) => w.status === "online").length;
        const litCandles = store.listCandles().filter((c) => c.state === "lit").length;
        const pendingApprovals = store.listApprovals().filter((a) => a.status === "pending").length;
        const jobs = store.listJobs();
        const dueJobs = jobs.filter((j) => !j.paused && j.blockedReason === null && j.nextDueAt !== null).length;
        const failingVigils = jobs.filter((j) => j.triggerKind === "vigil" && j.consecutiveSameFailures > 0).length;
        const fleetPayload: JsonRecord = detailed
          ? {
              ok: true,
              mode: "remote_control_plane",
              workspaces: workspaces.length,
              workspaceSlugs: workspaces.map((w) => w.slug),
              unregisteredWorkerRepos: unregistered.length,
              djinns: store.listDjinns().length,
              litCandles,
              pendingApprovals,
              dueJobs,
              failingVigils,
              onlineWorkers,
              totalWorkers: workers.length,
              requirePasskeyForApprove: requirePasskey,
              uiUrl: uiHomeUrl,
              passkeysUrl,
            }
          : {
              ok: true,
              mode: "remote_control_plane",
              workspaces: workspaces.length,
              unregisteredWorkerRepos: unregistered.length,
              djinns: store.listDjinns().length,
              litCandles,
              pendingApprovals,
              dueJobs,
              failingVigils,
              onlineWorkers,
              totalWorkers: workers.length,
              requirePasskeyForApprove: requirePasskey,
              uiUrl: uiHomeUrl,
              passkeysUrl,
            };
        return toolSuccess(
          fleetPayload,
          `Control Plane status: ${String(workspaces.length)} workspaces, ${String(onlineWorkers)} online workers, ${String(litCandles)} lit candles, ${String(pendingApprovals)} pending approvals.`,
        );
      }

      case "darius_workspaces_list": {
        const denied = denyIfForbidden("fleet.read", null);
        if (denied !== null) return denied;
        const workspaces = store.listWorkspaces().map((ws) => ({
          id: ws.id,
          slug: ws.slug,
          displayName: ws.displayName,
          defaultIsolation: ws.defaultIsolation,
          iconKind: ws.iconKind,
          iconValue: ws.iconValue,
          dailySpendCap: ws.dailySpendCap,
          createdAt: ws.createdAt,
          workersWithRepo: [...workersAdvertisingRepo(store, ws.slug)],
          uiUrl: uiUrl(origin, `/v2/ui/w/${encodeURIComponent(ws.slug)}`),
        }));
        const unregisteredWorkerRepos = collectUnregisteredWorkerRepos(store, origin).map((entry) => ({
          slug: entry.slug,
          workers: [...entry.workers],
          slugError: entry.slugError,
          adoptUrl: entry.adoptUrl,
        }));
        return toolSuccess(
          {
            ok: true,
            workspaces,
            unregisteredWorkerRepos,
            requirePasskeyForApprove: requirePasskey,
            passkeysUrl,
          },
          `${String(workspaces.length)} registered workspaces, ${String(unregisteredWorkerRepos.length)} unregistered worker repos.`,
        );
      }

      case "darius_workspace_get": {
        const wsArg = strArg(args, "workspace");
        if (wsArg === null) return toolError("workspace is required", { code: "invalid_params" });
        const existing = store.getWorkspace(wsArg);
        const wsId = existing?.id ?? resolveWorkspaceId(store, wsArg);
        const denied = denyIfForbidden("tracker.read", wsId);
        if (denied !== null) return denied;
        const slug = existing?.slug ?? wsArg.replace(/^ws_/u, "");
        const isScopedToken = principal.workspaceId !== null;
        const workersWithRepo = isScopedToken ? [] : workersAdvertisingRepo(store, slug);
        if (existing !== null) {
          const payload: JsonRecord = isScopedToken
            ? {
                ok: true,
                registered: true,
                workspace: serializeWorkspace(existing),
                milestonesCount: store.listMilestones(existing.id).length,
                uiUrl: uiUrl(origin, `/v2/ui/w/${encodeURIComponent(existing.slug)}`),
              }
            : {
                ok: true,
                registered: true,
                workspace: serializeWorkspace(existing),
                workersWithRepo: [...workersWithRepo],
                milestonesCount: store.listMilestones(existing.id).length,
                uiUrl: uiUrl(origin, `/v2/ui/w/${encodeURIComponent(existing.slug)}`),
              };
          return toolSuccess(
            payload,
            `Workspace ${existing.slug} is registered (${String(store.listMilestones(existing.id).length)} milestones).`,
          );
        }
        const adoptUrl = uiUrl(origin, `/v2/ui?adopt=${encodeURIComponent(slug)}`);
        const slugError = workspaceSlugProblem(slug);
        const discoveredOnWorkers = !isScopedToken && workersWithRepo.length > 0;
        const unregPayload: JsonRecord = isScopedToken
          ? {
              ok: true,
              registered: false,
              discoveredOnWorkers: false,
              slug,
              slugError,
              requirePasskeyForApprove: requirePasskey,
              code: requirePasskey ? "passkey_required" : "workspace_not_found",
              adoptUrl,
              passkeysUrl,
            }
          : {
              ok: true,
              registered: false,
              discoveredOnWorkers,
              slug,
              workers: [...workersWithRepo],
              slugError,
              requirePasskeyForApprove: requirePasskey,
              code: requirePasskey ? "passkey_required" : "workspace_not_found",
              adoptUrl,
              passkeysUrl,
              credentialsCount: store.listPasskeyCredentials().length,
              canStepUp: principal.canStepUpWithPasskey !== false,
              bootstrapConfigured: isNonEmptyString(deps.passkeyBootstrapSecret),
            };
        return toolSuccess(
          unregPayload,
          discoveredOnWorkers
            ? `Repository '${slug}' is discovered on workers (${workersWithRepo.join(", ")}) but not registered yet. Adopt at ${adoptUrl}.`
            : `Workspace '${slug}' is not registered on the Control Plane.`,
        );
      }

      case "darius_workers_list": {
        const denied = denyIfForbidden("fleet.read", null);
        if (denied !== null) return denied;
        const workers = store.listWorkers().map((w) => ({
          id: w.id,
          name: w.name,
          status: w.status,
          drivers: [...w.drivers],
          repos: [...(w.repos ?? [])],
          protocolVersion: w.protocolVersion,
          lastHeartbeatAt: w.lastHeartbeatAt,
        }));
        const jobs = store.listJobs();
        const activeJobs = jobs.filter((j) => !j.paused && j.blockedReason === null).length;
        return toolSuccess(
          {
            ok: true,
            workers,
            scheduler: {
              mode: "central",
              scheduledJobs: jobs.length,
              activeJobs,
              deduplication: "idempotent-single-worker",
            },
          },
          `${String(workers.length)} workers (${String(workers.filter((w) => w.status === "online").length)} online), ${String(jobs.length)} scheduled jobs.`,
        );
      }

      case "darius_root": {
        const denied = denyIfForbidden("fleet.read", principal.workspaceId);
        if (denied !== null) return denied;
        return toolSuccess(
          {
            ok: true,
            mode: "remote_control_plane",
            trackerRoot: null,
            project: strArg(args, "project"),
            linked: false,
            belowProjects: [],
            nearbyProjects: [],
            note: "darius_root reports local filesystem tracker trees via `darius mcp` stdio. On the remote Control Plane, tracker state lives in PostgreSQL per workspace.",
          },
          "Remote Control Plane mode: tracker state is stored in PostgreSQL per workspace.",
        );
      }

      case "darius_skills_list": {
        const denied = denyIfForbidden("fleet.read", principal.workspaceId);
        if (denied !== null) return denied;
        const skillItems = skills.listSkillSummaries().map((s) => ({
          slug: s.slug,
          name: s.name,
          uri: s.uri,
          description: s.description,
        }));
        const workflows = skills.listWorkflowPrompts().map((w) => ({
          name: w.name,
          description: w.description,
        }));
        return toolSuccess(
          {
            ok: true,
            mode: "remote_control_plane",
            count: skillItems.length,
            skills: skillItems,
            workflows,
          },
          `${String(skillItems.length)} canonical Darius skills and ${String(workflows.length)} workflow prompts available.`,
        );
      }

      case "darius_skill_get": {
        const denied = denyIfForbidden("fleet.read", principal.workspaceId);
        if (denied !== null) return denied;
        const skillRef = strArg(args, "skill");
        if (skillRef === null) return toolError("skill is required", { code: "invalid_params" });
        const doc = skills.getSkillByRef(skillRef);
        if (doc === null) {
          return toolError(`unknown Darius skill: ${skillRef}`, { code: "not_found" });
        }
        return toolSuccess(
          {
            ok: true,
            mode: "remote_control_plane",
            slug: doc.slug,
            name: doc.name,
            uri: doc.uri,
            description: doc.description,
            text: doc.text,
          },
          `Loaded Darius skill '${doc.name}' (${doc.uri}).`,
        );
      }

      case "darius_milestones_list": {
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.read");
        if (!resolved.ok) return resolved.result;
        const query = strArg(args, "q") ?? "";
        const finder = buildMilestoneFinder(store.listMilestones(resolved.ws.id), query);
        return toolSuccess(
          {
            ok: true,
            workspaceId: resolved.ws.id,
            slug: resolved.ws.slug,
            query: finder.query,
            total: finder.total,
            lastWorkedOn: finder.lastWorkedOn.map(projectFinderItem),
            newest: finder.newest.map(projectFinderItem),
            matches: finder.matches.map(projectFinderItem),
          },
          `Found ${String(finder.matches.length)} of ${String(finder.total)} milestones in ${resolved.ws.slug}.`,
        );
      }

      case "darius_milestone_get": {
        const milestoneRef = strArg(args, "milestone");
        if (milestoneRef === null) return toolError("milestone is required", { code: "invalid_params" });
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.read");
        if (!resolved.ok) return resolved.result;
        const milestone = store.getMilestone(resolved.ws.id, milestoneRef);
        if (milestone === null) {
          return toolError(`milestone not found: ${milestoneRef}`, { code: "not_found" });
        }
        const specs = store.listSpecs(milestone.id);
        let verifiedChecks = 0;
        let totalChecks = 0;
        const specPayloads = specs.map((sp) => {
          const checks = store.listSpecChecks(sp.id);
          const verified = checks.filter((c) => c.status === "verified").length;
          verifiedChecks += verified;
          totalChecks += checks.length;
          return {
            id: sp.id,
            slug: sp.slug,
            title: sp.title,
            status: sp.status,
            dependsOn: [...sp.dependsOn],
            updatedAt: sp.updatedAt,
            progress: { verified, total: checks.length },
            checks: checks.map(serializeCheck),
          };
        });
        const worklogThreads = store
          .listWorklogThreads(resolved.ws.id, milestone.id)
          .map((t) => serializeThread(store, t));
        return toolSuccess(
          {
            ok: true,
            workspaceId: resolved.ws.id,
            summary: milestone.summary,
            progress: { verified: verifiedChecks, total: totalChecks },
            milestone: { ...milestone },
            specs: specPayloads,
            worklogThreads,
          },
          `Milestone ${milestone.slug}: ${String(verifiedChecks)}/${String(totalChecks)} checks verified across ${String(specs.length)} specs.`,
        );
      }

      case "darius_specs_list": {
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.read");
        if (!resolved.ok) return resolved.result;
        const milestoneFilter = strArg(args, "milestone");
        const statusFilter = strArg(args, "status");
        const nowIso = new Date().toISOString();
        let entries = listWorkspaceSpecs(store, resolved.ws.id);
        if (milestoneFilter !== null) {
          const lower = milestoneFilter.toLowerCase();
          entries = entries.filter(
            (e) => e.milestone.slug.toLowerCase() === lower || e.milestone.id === milestoneFilter,
          );
        }
        if (statusFilter !== null) {
          entries = entries.filter((e) => e.spec.status === statusFilter);
        }
        const specs = entries.map(({ milestone, spec: sp }) => {
          const checks = store.listSpecChecks(sp.id);
          const verified = checks.filter((c) => c.status === "verified").length;
          const claim = store.getSpecClaim(sp.id, nowIso);
          return {
            id: sp.id,
            milestoneId: milestone.id,
            milestoneSlug: milestone.slug,
            slug: sp.slug,
            path: `${milestone.slug}/${sp.slug}`,
            title: sp.title,
            status: sp.status,
            dependsOn: [...sp.dependsOn],
            verified,
            total: checks.length,
            claim: claim === null ? null : { ...claim },
            updatedAt: sp.updatedAt,
          };
        });
        return toolSuccess(
          {
            ok: true,
            workspaceId: resolved.ws.id,
            count: specs.length,
            specs,
          },
          `${String(specs.length)} specs in ${resolved.ws.slug}.`,
        );
      }

      case "darius_spec_get": {
        const specRef = strArg(args, "spec");
        if (specRef === null) return toolError("spec is required", { code: "invalid_params" });
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.read");
        if (!resolved.ok) return resolved.result;
        const found = resolveSpecInWorkspace(store, resolved.ws.id, specRef);
        if (found === null) return toolError(`spec not found: ${specRef}`, { code: "not_found" });
        const checks = store.listSpecChecks(found.spec.id);
        const claim = store.getSpecClaim(found.spec.id);
        return toolSuccess(
          {
            ok: true,
            workspaceId: resolved.ws.id,
            milestoneSlug: found.milestone.slug,
            spec: {
              ...found.spec,
              dependsOn: [...found.spec.dependsOn],
            },
            checks: checks.map(serializeCheck),
            claim: claim === null ? null : { ...claim },
          },
          `Spec ${found.milestone.slug}/${found.spec.slug} (${found.spec.status}, ${String(checks.length)} checks).`,
        );
      }

      case "darius_spec_check": {
        const specRef = strArg(args, "spec");
        if (specRef === null) return toolError("spec is required", { code: "invalid_params" });
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.read");
        if (!resolved.ok) return resolved.result;
        const found = resolveSpecInWorkspace(store, resolved.ws.id, specRef);
        if (found === null) return toolError(`spec not found: ${specRef}`, { code: "not_found" });
        const checked = runRemoteDeterministicSpecCheck(store, resolved.ws.id, found);
        return toolSuccess(
          checked,
          `Spec check ${checked.ok === true ? "PASS" : "FAIL"} (${String(checked.risk)} risk) for ${found.milestone.slug}/${found.spec.slug}.`,
        );
      }

      case "darius_next": {
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.read");
        if (!resolved.ok) return resolved.result;
        const session = strArg(args, "session");
        const force = boolArg(args, "force");
        const outcome = findNextSpecInWorkspace(store, resolved.ws.id, session, force);
        return toolSuccess(
          {
            ok: true,
            workspaceId: resolved.ws.id,
            status: outcome.status,
            milestone: outcome.selected === null ? null : { id: outcome.selected.milestone.id, slug: outcome.selected.milestone.slug, title: outcome.selected.milestone.title },
            spec: outcome.selected === null ? null : { id: outcome.selected.spec.id, slug: outcome.selected.spec.slug, path: `${outcome.selected.milestone.slug}/${outcome.selected.spec.slug}`, title: outcome.selected.spec.title, status: outcome.selected.spec.status },
            nextCheck: outcome.nextCheck === null ? null : serializeCheck(outcome.nextCheck),
            skippedClaimed: [...outcome.skippedClaimed],
          },
          outcome.selected !== null
            ? `Next spec in ${resolved.ws.slug}: ${outcome.selected.milestone.slug}/${outcome.selected.spec.slug}.`
            : `No unclaimed ready spec in ${resolved.ws.slug} (status: ${outcome.status}).`,
        );
      }

      case "darius_worklog_list": {
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.read");
        if (!resolved.ok) return resolved.result;
        const milestoneRef = strArg(args, "milestone");
        const activeOnly = boolArg(args, "active");
        let milestoneId: string | undefined;
        if (milestoneRef !== null) {
          const ms = store.getMilestone(resolved.ws.id, milestoneRef);
          if (ms === null) {
            return toolSuccess(
              { ok: true, workspaceId: resolved.ws.id, threads: [] },
              `No milestone '${milestoneRef}' in ${resolved.ws.slug}.`,
            );
          }
          milestoneId = ms.id;
        }
        let threads = store.listWorklogThreads(resolved.ws.id, milestoneId);
        if (activeOnly) threads = threads.filter((t) => t.stage !== "done");
        return toolSuccess(
          {
            ok: true,
            mode: "remote_control_plane",
            workspaceId: resolved.ws.id,
            count: threads.length,
            threads: threads.map((t) => serializeThread(store, t)),
            quoteNotice: threads.length > 0 ? UNTRUSTED_QUOTE_NOTICE : null,
          },
          `${String(threads.length)} worklog threads in ${resolved.ws.slug}.`,
        );
      }

      case "darius_vigils_list": {
        const wsArg = strArg(args, "workspace");
        const all = boolArg(args, "all");
        let targetWsId: string | null = null;
        if (wsArg !== null) {
          const resolved = requireExistingWorkspace(wsArg, "tracker.read");
          if (!resolved.ok) return resolved.result;
          targetWsId = resolved.ws.id;
        } else {
          const denied = denyIfForbidden("fleet.read", null);
          if (denied !== null) return denied;
        }
        let vigils = store
          .listJobs(targetWsId ?? undefined)
          .filter((j) => j.triggerKind === "vigil");
        if (!all) vigils = vigils.filter((j) => !j.paused);
        const serialized = vigils.map((v) => ({
          id: v.id,
          workspaceId: v.workspaceId,
          slug: v.slug,
          title: v.title,
          scheduleCron: v.scheduleCron,
          checkCommand: v.checkCommand,
          paused: v.paused,
          blockedReason: v.blockedReason,
          consecutiveSameFailures: v.consecutiveSameFailures,
          lastFailureReason: v.lastFailureReason,
          nextDueAt: v.nextDueAt,
        }));
        return toolSuccess(
          { ok: true, count: serialized.length, vigils: serialized },
          `${String(serialized.length)} vigils listed.`,
        );
      }

      case "darius_candles_list": {
        const wsArg = strArg(args, "workspace");
        const all = boolArg(args, "all");
        const stateFilter = strArg(args, "state");
        let targetWsId: string | null = null;
        if (wsArg !== null) {
          const resolved = requireExistingWorkspace(wsArg, "tracker.read");
          if (!resolved.ok) return resolved.result;
          targetWsId = resolved.ws.id;
        } else {
          const denied = denyIfForbidden("fleet.read", null);
          if (denied !== null) return denied;
        }
        let candles = store.listCandles(targetWsId ?? undefined);
        if (stateFilter !== null) {
          candles = candles.filter((c) => c.state === stateFilter);
        } else if (!all) {
          candles = candles.filter((c) => c.state === "lit");
        }
        const serialized = candles.map((c) => ({
          id: c.id,
          workspaceId: c.workspaceId,
          key: c.key,
          title: c.title,
          body: c.body,
          severity: c.severity,
          state: c.state,
          owningDjinnId: c.owningDjinnId,
          answerText: c.answerText,
          litAt: c.litAt,
          updatedAt: c.updatedAt,
        }));
        return toolSuccess(
          {
            ok: true,
            mode: "remote_control_plane",
            count: serialized.length,
            candles: serialized,
            uiUrl: uiHomeUrl,
            quoteNotice: serialized.length > 0 ? UNTRUSTED_QUOTE_NOTICE : null,
            note: "Human operators answer, accept, or extinguish Candles in /v2/ui with passkey approval.",
          },
          `${String(serialized.length)} candles matched.`,
        );
      }

      case "darius_due": {
        const wsArg = strArg(args, "workspace");
        let targetWsId: string | null = null;
        if (wsArg !== null) {
          const resolved = requireExistingWorkspace(wsArg, "tracker.read");
          if (!resolved.ok) return resolved.result;
          targetWsId = resolved.ws.id;
        } else {
          const denied = denyIfForbidden("fleet.read", null);
          if (denied !== null) return denied;
        }
        const jobs = store.listJobs(targetWsId ?? undefined);
        const dueJobs = jobs
          .filter((j) => !j.paused && j.blockedReason === null && j.nextDueAt !== null)
          .map((j) => ({
            id: j.id,
            workspaceId: j.workspaceId,
            slug: j.slug,
            title: j.title,
            triggerKind: j.triggerKind,
            scheduleCron: j.scheduleCron,
            nextDueAt: j.nextDueAt,
            consecutiveSameFailures: j.consecutiveSameFailures,
          }));
        return toolSuccess(
          { ok: true, mode: "remote_control_plane", totalJobs: jobs.length, dueJobs },
          `${String(dueJobs.length)} due jobs out of ${String(jobs.length)} scheduled jobs.`,
        );
      }

      case "darius_djinns_list": {
        const wsArg = strArg(args, "workspace");
        let targetWsId: string | null = null;
        if (wsArg !== null) {
          const resolved = requireExistingWorkspace(wsArg, "djinn.status");
          if (!resolved.ok) return resolved.result;
          targetWsId = resolved.ws.id;
        } else {
          const denied = denyIfForbidden("fleet.read", null);
          if (denied !== null) return denied;
        }
        const runs = store.listRuns(targetWsId ?? undefined);
        const djinns = store.listDjinns(targetWsId ?? undefined).map((d) => {
          const djinnRuns = runs.filter((r) => r.djinnId === d.id);
          const active = djinnRuns.find(
            (r) => r.status === "running" || r.status === "waiting_approval" || r.status === "waiting_human",
          );
          const latest = djinnRuns[djinnRuns.length - 1] ?? null;
          const spendTodayUsd = djinnRuns.reduce((acc, r) => acc + r.costUsd, 0);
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
            branchRef: d.branchRef ?? latest?.branchRef ?? null,
            latestCommitSha: latest?.commitSha ?? null,
            spendTodayUsd,
          };
        });
        return toolSuccess(
          { ok: true, count: djinns.length, djinns },
          `${String(djinns.length)} Djinns listed.`,
        );
      }

      case "darius_djinn_thread": {
        const target = strArg(args, "target");
        if (target === null) return toolError("target is required", { code: "invalid_params" });
        const limitRaw = intArg(args, "limit") ?? 50;
        const limit = Math.max(1, Math.min(200, limitRaw));

        const matchedWs = store.getWorkspace(target);
        const djinn =
          store.getDjinn(target) ??
          (matchedWs !== null ? store.findMasterDjinn(matchedWs.id) : store.findMasterDjinn(target));
        const scopeWs = djinn?.workspaceId ?? matchedWs?.id ?? resolveWorkspaceId(store, target);
        const denied = denyIfForbidden("djinn.status", scopeWs);
        if (denied !== null) return denied;
        if (djinn === null) {
          return toolSuccess(
            { ok: true, djinn: null, messages: [], pendingCount: 0, activeRun: null },
            `No Djinn thread found for '${target}'.`,
          );
        }
        const events = store
          .listEventsSince(0, djinn.workspaceId)
          .filter(
            (ev) => ev.djinn_id === djinn.id && (ev.kind === "djinn.message" || ev.kind === "djinn.reply"),
          );
        let hasUntrusted = false;
        const messages = events.slice(-limit).map((ev) => {
          const p = ev.payload;
          const senderKind = isString(p.senderKind)
            ? p.senderKind
            : ev.kind === "djinn.reply"
              ? "djinn"
              : "unknown";
          const role =
            ev.kind === "djinn.reply"
              ? "djinn"
              : senderKind === "system"
                ? "system"
                : senderKind === "mcp"
                  ? "mcp"
                  : senderKind === "master_djinn" || senderKind === "task_djinn"
                    ? "djinn"
                    : senderKind === "operator" && ev.zone === "trusted"
                      ? "operator"
                      : "untrusted_sender";
          const trustLabel =
            ev.trustLabel ?? (ev.zone === "trusted" ? "trusted" : "untrusted_internal");
          if (ev.zone !== "trusted") hasUntrusted = true;
          const toolsUsed = Array.isArray(p.toolsUsed)
            ? p.toolsUsed.filter((t): t is string => isString(t))
            : [];
          return {
            id: ev.event_id,
            role,
            senderKind,
            senderId: isString(p.senderId) ? p.senderId : role === "djinn" ? djinn.id : "unknown",
            zone: ev.zone,
            trustLabel,
            body: isString(p.body) ? p.body : "",
            branchRef: isString(p.branchRef) ? p.branchRef : null,
            model: isString(p.model) ? p.model : null,
            costUsd: isFiniteNumber(p.costUsd) ? p.costUsd : null,
            toolsUsed,
            createdAt: ev.created_at,
          };
        });
        const pendingCount = store.listPendingMessages(djinn.id).length;
        const activeRun =
          store
            .listRuns(djinn.workspaceId)
            .find((r) => r.djinnId === djinn.id && (r.status === "running" || r.status === "queued")) ?? null;
        return toolSuccess(
          {
            ok: true,
            djinn: {
              id: djinn.id,
              workspaceId: djinn.workspaceId,
              role: djinn.role,
              title: djinn.title,
              status: djinn.status,
              model: djinn.model,
            },
            messages,
            pendingCount,
            quoteNotice: hasUntrusted ? UNTRUSTED_QUOTE_NOTICE : null,
            activeRun:
              activeRun === null
                ? null
                : { id: activeRun.id, status: activeRun.status, createdAt: activeRun.createdAt },
          },
          `Djinn ${djinn.id}: ${String(messages.length)} messages (${String(pendingCount)} pending).`,
        );
      }

      case "darius_memory_query": {
        const wsArg = strArg(args, "workspace");
        const sql = strArg(args, "sql");
        const template = strArg(args, "template");
        if (wsArg === null || (sql === null && template === null)) {
          return toolError("workspace and either template or sql are required", { code: "invalid_params" });
        }
        const resolved = requireExistingWorkspace(wsArg, "memory.query");
        if (!resolved.ok) return resolved.result;
        const maxRows = intArg(args, "maxRows") ?? intArg(args, "limit") ?? undefined;
        let dataset: MemoryDataset | undefined;
        const rawDataset = args.dataset;
        if (rawDataset !== undefined) {
          if (rawDataset !== "trusted_only" && rawDataset !== "all_untrusted") {
            return toolError("dataset must be 'trusted_only' or 'all_untrusted'", { code: "invalid_params" });
          }
          dataset = rawDataset;
        }
        const backend = deps.memoryBackend ?? createHybridMemoryBackend({ store });
        const queryRes =
          template !== null
            ? await queryMemoryTemplate(backend, {
                workspaceId: resolved.ws.id,
                template,
                query: strArg(args, "query") ?? undefined,
                kind: strArg(args, "kind") ?? undefined,
                limit: maxRows,
              })
            : await executeScopedMemoryQuery(backend, {
                workspaceId: resolved.ws.id,
                sql: sql ?? "",
                maxRows,
                dataset,
              });
        if (!queryRes.ok) {
          return toolError(queryRes.error, { code: "invalid_query" });
        }
        return toolSuccess(
          {
            ok: true,
            workspaceId: queryRes.value.workspaceId,
            dataset: queryRes.value.dataset,
            rows: [...queryRes.value.rows],
            truncated: queryRes.value.truncated,
            trustSummary: {
              trustedCount: queryRes.value.trustSummary.trustedCount,
              untrustedCount: queryRes.value.trustSummary.untrustedCount,
            },
            quoteNotice: queryRes.value.quoteNotice,
          },
          `Memory query returned ${String(queryRes.value.rows.length)} rows (dataset=${queryRes.value.dataset}).`,
        );
      }

      case "darius_mcp_events_list": {
        const denied = denyIfForbidden("fleet.read", null);
        if (denied !== null) return denied;
        const events = deps.eventsHub.listDescriptors().map((d) => ({
          name: d.name,
          description: d.description,
          deliveryModes: [...d.deliveryModes],
        }));
        return toolSuccess(
          { ok: true, events },
          `${String(events.length)} outbound SEP-3415 MCP event types available.`,
        );
      }

      case "darius_mcp_events_poll": {
        const denied = denyIfForbidden("fleet.read", null);
        if (denied !== null) return denied;
        const eventName = strArg(args, "name") ?? "*";
        const cursor = strArg(args, "cursor");
        const limit = intArg(args, "limit") ?? 50;
        const polled = deps.eventsHub.poll({ name: eventName, cursor, limit });
        return toolSuccess(
          {
            ok: true,
            events: polled.events.map((e) => ({
              eventId: e.eventId,
              name: e.name,
              timestamp: e.timestamp,
              cursor: e.cursor,
              untrustedData: e.untrustedData,
              data: e.data,
            })),
            nextCursor: polled.nextCursor,
            truncated: polled.truncated,
          },
          `Polled ${String(polled.events.length)} MCP events (nextCursor=${polled.nextCursor ?? "none"}).`,
        );
      }

      // --- Order-scope actions ---
      case "darius_milestone_add": {
        const slug = strArg(args, "slug");
        const title = strArg(args, "title");
        if (slug === null || title === null) {
          return toolError("slug and title are required", { code: "invalid_params" });
        }
        if (!isValidTrackerSlug(slug)) {
          return toolError(`invalid milestone slug '${slug}'`, { code: "invalid_params" });
        }
        const targetDateArg = strArg(args, "targetDate");
        if (targetDateArg !== null && !isValidIsoDate(targetDateArg)) {
          return toolError(`invalid targetDate '${targetDateArg}' (expected YYYY-MM-DD)`, {
            code: "invalid_params",
          });
        }
        const explicitNum = intArg(args, "number");
        if (explicitNum !== null && explicitNum < 0) {
          return toolError("number must be a non-negative integer", { code: "invalid_params" });
        }
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const existing = store.listMilestones(resolved.ws.id);
        const existingBySlug = store.getMilestone(resolved.ws.id, slug);
        const statusRaw = strArg(args, "status") ?? existingBySlug?.status ?? "not_started";
        if (!isMilestoneStatus(statusRaw)) {
          return toolError(`invalid milestone status: ${statusRaw}`, { code: "invalid_params" });
        }
        const nextNum =
          explicitNum ??
          existingBySlug?.number ??
          (existing.reduce((max, m) => Math.max(max, m.number), 0) + 1);
        const readmeMd = isString(args.readmeMd) ? args.readmeMd : (existingBySlug?.readmeMd ?? "");
        const explicitSummary = strArg(args, "summary");
        const derivedSummary = capText(
          (explicitSummary ?? milestoneSummary(readmeMd) ?? title)
            .replace(/<[^>]*>/gu, " ")
            .replace(/\s+/gu, " ")
            .trim(),
        );
        const nowIso = new Date().toISOString();
        const saved = store.upsertMilestone({
          id: existingBySlug?.id ?? `ms:${resolved.ws.id}:${slug}`,
          workspaceId: resolved.ws.id,
          number: nextNum,
          slug,
          title,
          summary: derivedSummary,
          status: statusRaw,
          owner: strArg(args, "owner") ?? existingBySlug?.owner ?? null,
          targetDate: targetDateArg ?? existingBySlug?.targetDate ?? null,
          readmeMd,
          lastWorkAt: nowIso,
          createdAt: existingBySlug?.createdAt ?? nowIso,
          updatedAt: nowIso,
        });
        return toolSuccess(
          { ok: true, mode: "remote_control_plane", workspaceId: resolved.ws.id, milestone: { ...saved } },
          `Saved milestone ${saved.slug} (#${String(saved.number)}) in ${resolved.ws.slug}.`,
        );
      }

      case "darius_spec_add": {
        const milestoneRef = strArg(args, "milestone");
        const title = strArg(args, "title");
        if (milestoneRef === null || title === null) {
          return toolError("milestone and title are required", { code: "invalid_params" });
        }
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const milestone = store.getMilestone(resolved.ws.id, milestoneRef);
        if (milestone === null) {
          return toolError(`milestone not found: ${milestoneRef}`, { code: "not_found" });
        }
        const existingSpecs = store.listSpecs(milestone.id);
        const derivedSlug = `${String(existingSpecs.length + 1).padStart(2, "0")}-${
          title
            .toLowerCase()
            .replace(/[^a-z0-9]+/gu, "-")
            .replace(/^-|-$/gu, "") || "spec"
        }`;
        const slugRaw = (strArg(args, "slug") ?? derivedSlug).replace(/\.md$/iu, "");
        if (!isValidTrackerSlug(slugRaw)) {
          return toolError(`invalid spec slug '${slugRaw}'`, { code: "invalid_params" });
        }
        const alreadyExists = existingSpecs.some(
          (existingSpec) => normalizeSpecSlug(existingSpec.slug) === normalizeSpecSlug(slugRaw),
        );
        if (alreadyExists) {
          return toolError(`spec '${slugRaw}' already exists in milestone ${milestone.slug}`, {
            code: "already_exists",
          });
        }
        const depsArr = args.dependsOn === undefined ? [] : readStringArray(args.dependsOn);
        if (depsArr === null) {
          return toolError("dependsOn must be an array of strings", { code: "invalid_params" });
        }
        const nowIso = new Date().toISOString();
        const specId = `sp:${milestone.id}:${slugRaw}`;
        const savedSpec = store.upsertSpec({
          id: specId,
          milestoneId: milestone.id,
          slug: slugRaw,
          title,
          status: "pending",
          dependsOn: depsArr,
          bodyMd: isString(args.bodyMd) ? args.bodyMd : `# ${title}\n`,
          updatedAt: nowIso,
        });
        const savedChecks: SpecCheckRecord[] = [];
        if (Array.isArray(args.checks)) {
          for (let i = 0; i < args.checks.length; i += 1) {
            const rawChk = args.checks[i];
            if (!isJsonRecord(rawChk)) continue;
            const description = strArg(rawChk, "description") ?? `Check ${String(i)}`;
            const command = isString(rawChk.command) ? rawChk.command : "";
            const expected = isString(rawChk.expected) ? rawChk.expected : "";
            savedChecks.push(
              store.upsertSpecCheck({
                id: `chk:${specId}:${String(i)}`,
                specId,
                itemIndex: i,
                description,
                command,
                expected,
                status: "pending",
                verifiedAt: null,
              }),
            );
          }
        }
        return toolSuccess(
          {
            ok: true,
            mode: "remote_control_plane",
            workspaceId: resolved.ws.id,
            spec: { ...savedSpec, dependsOn: [...savedSpec.dependsOn] },
            checks: savedChecks.map(serializeCheck),
          },
          `Added spec ${milestone.slug}/${savedSpec.slug} (${String(savedChecks.length)} checks).`,
        );
      }

      case "darius_spec_mark": {
        const specRef = strArg(args, "spec");
        const itemIndex = intArg(args, "itemIndex");
        const rawStatus = strArg(args, "status");
        if (specRef === null || itemIndex === null || itemIndex < 0 || rawStatus === null) {
          return toolError("spec, non-negative integer itemIndex, and status are required", {
            code: "invalid_params",
          });
        }
        if (
          !isSpecCheckStatus(rawStatus) &&
          rawStatus !== "in_progress" &&
          rawStatus !== "blocked"
        ) {
          return toolError(
            `invalid status '${rawStatus}' (expected verified, in_progress, blocked, skipped, pending, or failed)`,
            { code: "invalid_params" },
          );
        }
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const found = resolveSpecInWorkspace(store, resolved.ws.id, specRef);
        if (found === null) return toolError(`spec not found: ${specRef}`, { code: "not_found" });
        const checks = store.listSpecChecks(found.spec.id);
        const existingCheck = checks.find((c) => c.itemIndex === itemIndex);
        if (existingCheck === undefined) {
          return toolError(`check item ${String(itemIndex)} not found on spec ${found.spec.slug}`, {
            code: "not_found",
          });
        }
        const mappedCheckStatus: SpecCheckStatus = isSpecCheckStatus(rawStatus)
          ? rawStatus
          : rawStatus === "blocked"
            ? "failed"
            : "pending";
        const nowIso = new Date().toISOString();
        const updatedCheck = store.upsertSpecCheck({
          ...existingCheck,
          status: mappedCheckStatus,
          verifiedAt: mappedCheckStatus === "verified" ? nowIso : null,
        });
        const nextSpecStatus: SpecStatus | null =
          rawStatus === "in_progress"
            ? "in_progress"
            : rawStatus === "blocked"
              ? "blocked"
              : null;
        if (nextSpecStatus !== null) {
          store.upsertSpec({ ...found.spec, status: nextSpecStatus, updatedAt: nowIso });
        }
        return toolSuccess(
          {
            ok: true,
            mode: "remote_control_plane",
            workspaceId: resolved.ws.id,
            specId: found.spec.id,
            check: serializeCheck(updatedCheck),
          },
          `Marked ${found.spec.slug}#${String(itemIndex)} as ${updatedCheck.status}.`,
        );
      }

      case "darius_claim": {
        const specRef = strArg(args, "spec");
        if (specRef === null) return toolError("spec is required", { code: "invalid_params" });
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const found = resolveSpecInWorkspace(store, resolved.ws.id, specRef);
        if (found === null) return toolError(`spec not found: ${specRef}`, { code: "not_found" });
        const holderId = strArg(args, "session") ?? principal.actorId;
        const ttlSeconds = Math.max(10, Math.min(86_400, intArg(args, "ttlSeconds") ?? 600));
        const res = store.acquireSpecClaim({
          specId: found.spec.id,
          holderId,
          ttlSeconds,
        });
        if (!res.acquired) {
          return toolError(
            `spec ${found.spec.slug} is already claimed by ${res.existing.holderId}`,
            { code: "already_claimed", existing: { ...res.existing } },
          );
        }
        return toolSuccess(
          { ok: true, workspaceId: resolved.ws.id, claim: { ...res.claim } },
          `Claimed ${found.spec.slug} for ${holderId}.`,
        );
      }

      case "darius_release": {
        const specRef = strArg(args, "spec");
        if (specRef === null) return toolError("spec is required", { code: "invalid_params" });
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const found = resolveSpecInWorkspace(store, resolved.ws.id, specRef);
        if (found === null) return toolError(`spec not found: ${specRef}`, { code: "not_found" });
        const force = boolArg(args, "force");
        const holderId = force ? undefined : (strArg(args, "session") ?? principal.actorId);
        const released = store.releaseSpecClaim(found.spec.id, holderId);
        return toolSuccess(
          { ok: true, workspaceId: resolved.ws.id, specId: found.spec.id, released },
          released ? `Released claim on ${found.spec.slug}.` : `No matching claim held on ${found.spec.slug}.`,
        );
      }

      case "darius_worklog_open": {
        const milestoneRef = strArg(args, "milestone");
        if (milestoneRef === null) return toolError("milestone is required", { code: "invalid_params" });
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const milestone = store.getMilestone(resolved.ws.id, milestoneRef);
        if (milestone === null) return toolError(`milestone not found: ${milestoneRef}`, { code: "not_found" });
        const specRef = strArg(args, "spec");
        const resolvedSpec =
          specRef === null ? null : resolveSpecInWorkspace(store, resolved.ws.id, specRef);
        const nowIso = new Date().toISOString();
        const threadId = `wl_${randomUUID().slice(0, 12)}`;
        const title = strArg(args, "title") ?? (resolvedSpec !== null ? resolvedSpec.spec.title : milestone.title);
        const thread = store.upsertWorklogThread({
          id: threadId,
          workspaceId: resolved.ws.id,
          milestoneId: milestone.id,
          specId: resolvedSpec?.spec.id ?? null,
          title,
          stage: "open",
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        const message = strArg(args, "message");
        if (message !== null) {
          store.appendWorklogEntry({
            id: `wle_${randomUUID().slice(0, 12)}`,
            threadId: thread.id,
            kind: "note",
            body: message,
            createdAt: nowIso,
          });
        }
        return toolSuccess(
          { ok: true, workspaceId: resolved.ws.id, thread: serializeThread(store, thread) },
          `Opened worklog thread ${thread.id} in ${resolved.ws.slug}.`,
        );
      }

      case "darius_worklog_append": {
        const threadId = strArg(args, "threadId");
        const message = strArg(args, "message");
        if (threadId === null || message === null) {
          return toolError("threadId and message are required", { code: "invalid_params" });
        }
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const thread = store.listWorklogThreads(resolved.ws.id).find((t) => t.id === threadId);
        if (thread === undefined) {
          return toolError(`worklog thread not found in workspace: ${threadId}`, { code: "not_found" });
        }
        const kindRaw = strArg(args, "kind") ?? "note";
        if (!isWorklogEntryKind(kindRaw)) {
          return toolError(`invalid worklog entry kind: ${kindRaw}`, { code: "invalid_params" });
        }
        const nowIso = new Date().toISOString();
        const entry = store.appendWorklogEntry({
          id: `wle_${randomUUID().slice(0, 12)}`,
          threadId: thread.id,
          kind: kindRaw,
          body: message,
          createdAt: nowIso,
        });
        store.upsertWorklogThread({ ...thread, updatedAt: nowIso });
        return toolSuccess(
          { ok: true, workspaceId: resolved.ws.id, entry: { ...entry } },
          `Appended ${kindRaw} entry to thread ${thread.id}.`,
        );
      }

      case "darius_worklog_set_stage": {
        const threadId = strArg(args, "threadId");
        const stageRaw = strArg(args, "stage");
        if (threadId === null || stageRaw === null) {
          return toolError("threadId and stage are required", { code: "invalid_params" });
        }
        if (!isWorkflowStage(stageRaw)) {
          return toolError(
            `invalid worklog stage: ${stageRaw} (expected planned, dispatched, verified, committed, or reviewed)`,
            { code: "invalid_params" },
          );
        }
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const thread = store.listWorklogThreads(resolved.ws.id).find((t) => t.id === threadId);
        if (thread === undefined) {
          return toolError(`worklog thread not found in workspace: ${threadId}`, { code: "not_found" });
        }
        const nowIso = new Date().toISOString();
        const updated = store.upsertWorklogThread({
          ...thread,
          stage: stageRaw,
          updatedAt: nowIso,
        });
        return toolSuccess(
          { ok: true, workspaceId: resolved.ws.id, thread: serializeThread(store, updated) },
          `Set worklog thread ${thread.id} stage to ${stageRaw}.`,
        );
      }

      case "darius_worklog_close": {
        const threadId = strArg(args, "threadId");
        if (threadId === null) return toolError("threadId is required", { code: "invalid_params" });
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const thread = store.listWorklogThreads(resolved.ws.id).find((t) => t.id === threadId);
        if (thread === undefined) {
          return toolError(`worklog thread not found in workspace: ${threadId}`, { code: "not_found" });
        }
        const nowIso = new Date().toISOString();
        const closeNote = strArg(args, "note") ?? (strArg(args, "status") !== null ? `Closed with status: ${strArg(args, "status") ?? "done"}` : null);
        if (closeNote !== null) {
          store.appendWorklogEntry({
            id: `wle_${randomUUID().slice(0, 12)}`,
            threadId: thread.id,
            kind: "note",
            body: closeNote,
            createdAt: nowIso,
          });
        }
        const updated = store.upsertWorklogThread({
          ...thread,
          stage: "done",
          updatedAt: nowIso,
        });
        return toolSuccess(
          { ok: true, workspaceId: resolved.ws.id, thread: serializeThread(store, updated) },
          `Closed worklog thread ${thread.id}.`,
        );
      }

      case "darius_work_plan": {
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "tracker.write");
        if (!resolved.ok) return resolved.result;
        const holderId = strArg(args, "session") ?? principal.actorId;
        const ttlSeconds = Math.max(10, Math.min(86_400, intArg(args, "ttlSeconds") ?? 600));
        const outcome = findNextSpecInWorkspace(store, resolved.ws.id, holderId, false);
        if (outcome.selected === null) {
          return toolSuccess(
            {
              ok: true,
              workspaceId: resolved.ws.id,
              status: outcome.status,
              skippedClaimed: [...outcome.skippedClaimed],
            },
            `No unclaimed ready spec in ${resolved.ws.slug} (status=${outcome.status}).`,
          );
        }
        const check = runRemoteDeterministicSpecCheck(store, resolved.ws.id, outcome.selected);
        if (check.ok !== true) {
          return toolError(
            `spec ${outcome.selected.milestone.slug}/${outcome.selected.spec.slug} failed deterministic spec check; fix spec problems before claiming`,
            {
              code: "spec_check_failed",
              workspaceId: resolved.ws.id,
              milestone: {
                id: outcome.selected.milestone.id,
                slug: outcome.selected.milestone.slug,
                title: outcome.selected.milestone.title,
              },
              spec: {
                id: outcome.selected.spec.id,
                slug: outcome.selected.spec.slug,
                path: `${outcome.selected.milestone.slug}/${outcome.selected.spec.slug}`,
                title: outcome.selected.spec.title,
              },
              check,
            },
          );
        }
        const claimRes = store.acquireSpecClaim({
          specId: outcome.selected.spec.id,
          holderId,
          ttlSeconds,
        });
        if (!claimRes.acquired) {
          return toolError(
            `spec ${outcome.selected.spec.slug} is already claimed by ${claimRes.existing.holderId}`,
            { code: "already_claimed", existing: { ...claimRes.existing } },
          );
        }
        const nowIso = new Date().toISOString();
        const existingThread = store
          .listWorklogThreads(resolved.ws.id, outcome.selected.milestone.id)
          .find((t) => t.specId === outcome.selected?.spec.id && t.stage !== "done");
        const thread =
          existingThread !== undefined
            ? store.upsertWorklogThread({ ...existingThread, stage: "planned", updatedAt: nowIso })
            : store.upsertWorklogThread({
                id: `wl_${randomUUID().slice(0, 12)}`,
                workspaceId: resolved.ws.id,
                milestoneId: outcome.selected.milestone.id,
                specId: outcome.selected.spec.id,
                title: outcome.selected.spec.title,
                stage: "planned",
                createdAt: nowIso,
                updatedAt: nowIso,
              });
        return toolSuccess(
          {
            ok: true,
            workspaceId: resolved.ws.id,
            status: "planned",
            milestone: { id: outcome.selected.milestone.id, slug: outcome.selected.milestone.slug, title: outcome.selected.milestone.title },
            spec: { id: outcome.selected.spec.id, slug: outcome.selected.spec.slug, path: `${outcome.selected.milestone.slug}/${outcome.selected.spec.slug}`, title: outcome.selected.spec.title },
            check,
            claim: { ...claimRes.claim },
            thread: serializeThread(store, thread),
          },
          `Planned ${outcome.selected.milestone.slug}/${outcome.selected.spec.slug} (thread ${thread.id}).`,
        );
      }

      case "darius_work_commit_check": {
        const wsArg = strArg(args, "workspace");
        if (wsArg !== null) {
          const resolved = requireExistingWorkspace(wsArg, "tracker.read");
          if (!resolved.ok) return resolved.result;
        } else {
          const denied = denyIfForbidden("tracker.read", principal.workspaceId);
          if (denied !== null) return denied;
        }
        return toolError(
          `${name} inspects files and git status in a local git checkout. Run it via local \`darius mcp\` stdio in the repository checkout, or dispatch a sandboxed Task Djinn with \`darius_djinn_order\`.`,
          {
            code: "local_checkout_required",
            tool: name,
          },
        );
      }

      case "darius_verify_item":
      case "darius_verify":
      case "darius_work_verify": {
        const wsArg = strArg(args, "workspace");
        if (wsArg !== null) {
          const resolved = requireExistingWorkspace(wsArg, "tracker.write");
          if (!resolved.ok) return resolved.result;
        } else {
          const denied = denyIfForbidden("tracker.write", principal.workspaceId);
          if (denied !== null) return denied;
        }
        return toolError(
          `${name} executes shell checks or scans files in a local git checkout. Run it via local \`darius mcp\` stdio in the repository checkout, or dispatch a sandboxed Task Djinn with \`darius_djinn_order\`.`,
          {
            code: "local_checkout_required",
            tool: name,
          },
        );
      }

      case "darius_candle_light": {
        const key = strArg(args, "key");
        const title = strArg(args, "title");
        const body = strArg(args, "body");
        if (key === null || title === null || body === null) {
          return toolError("key, title, and body are required", { code: "invalid_params" });
        }
        const sevRaw = strArg(args, "severity") ?? "medium";
        if (!isCandleSeverity(sevRaw)) {
          return toolError(`invalid severity: ${sevRaw}`, { code: "invalid_params" });
        }
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "candle.light");
        if (!resolved.ok) return resolved.result;
        const { candle } = lightCandle(store, {
          workspaceId: resolved.ws.id,
          key,
          title,
          body,
          severity: sevRaw,
        });
        deps.eventsHub.publish({
          name: "candle.lit",
          workspaceId: candle.workspaceId,
          data: {
            candleId: candle.id,
            workspaceId: candle.workspaceId,
            key: candle.key,
            title: candle.title,
            severity: candle.severity,
          },
        });
        return toolSuccess(
          {
            ok: true,
            workspaceId: candle.workspaceId,
            candleId: candle.id,
            key: candle.key,
            state: candle.state,
            severity: candle.severity,
            uiUrl: uiHomeUrl,
          },
          `Lit Candle '${candle.key}' (${candle.severity}) in ${resolved.ws.slug}. Human review: ${uiHomeUrl}`,
        );
      }

      case "darius_djinn_message": {
        const target = strArg(args, "target");
        const body = strArg(args, "body");
        if (target === null || body === null) {
          return toolError("target and body are required", { code: "invalid_params" });
        }
        const existingDjinn = store.getDjinn(target);
        const matchedWs = existingDjinn !== null ? store.getWorkspace(existingDjinn.workspaceId) : store.getWorkspace(target);
        const wsId = existingDjinn?.workspaceId ?? matchedWs?.id ?? resolveWorkspaceId(store, target);
        const denied = denyIfForbidden("djinn.steer", wsId);
        if (denied !== null) return denied;
        if (existingDjinn === null && matchedWs === null) {
          return missingWorkspaceError(target);
        }
        const djinn = existingDjinn ?? ensureWorkspaceMasterDjinn(store, matchedWs?.id ?? wsId);
        const branchRef = strArg(args, "branchRef");
        const msg = enqueueDjinnMessage(store, {
          djinnId: djinn.id,
          senderKind: "mcp",
          senderId: principal.actorId,
          zone: "untrusted",
          isHumanOperator: false,
          body,
          branchRef,
        });
        deps.onDjinnMessage?.(msg);
        return toolSuccess(
          {
            ok: true,
            djinnId: djinn.id,
            workspaceId: djinn.workspaceId,
            messageId: msg.id,
            seq: msg.seq,
            senderKind: msg.senderKind,
            zone: msg.zone,
          },
          `Enqueued MCP message #${String(msg.seq)} to Djinn ${djinn.id}.`,
        );
      }

      case "darius_djinn_order": {
        const title = strArg(args, "title");
        if (title === null) return toolError("title is required", { code: "invalid_params" });
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "djinn.handoff");
        if (!resolved.ok) return resolved.result;
        const ws = resolved.ws;
        const branchRef = strArg(args, "branchRef") ?? `darius/task-${randomUUID().slice(0, 8)}`;
        const repoSlug = strArg(args, "repoSlug") ?? ws.slug;
        const baseCommitSha = strArg(args, "baseCommitSha") ?? "HEAD";
        const checked = validateBranchHandoff({
          repoSlug,
          branchRef,
          baseCommitSha,
          source: "djinn",
        });
        if (!checked.ok) {
          return toolError(checked.error, { code: "invalid_branch_handoff" });
        }
        const nowIso = new Date().toISOString();
        const requestedModel = strArg(args, "model");
        const task = spawnTaskDjinn(store, {
          workspaceId: ws.id,
          title,
          model: requestedModel,
          handoff: checked.value,
          nowIso,
        });
        const instructions = strArg(args, "instructions");
        if (instructions !== null) {
          enqueueDjinnMessage(store, {
            djinnId: task.id,
            senderKind: "mcp",
            senderId: principal.actorId,
            zone: "untrusted",
            isHumanOperator: false,
            body: instructions,
            branchRef: task.branchRef,
            nowIso,
          });
        }
        const run = store.createRun({
          id: `run_${randomUUID().slice(0, 12)}`,
          workspaceId: ws.id,
          djinnId: task.id,
          jobId: null,
          workerId: null,
          idempotencyKey: `mcp-order:${task.id}:${nowIso}`,
          status: "queued",
          isolation: ws.defaultIsolation,
          branchRef: task.branchRef,
          commitSha: null,
          failureReason: null,
          costUsd: 0,
          createdAt: nowIso,
          finishedAt: null,
        });
        deps.onTaskDjinnSpawned?.(task, run);
        return toolSuccess(
          {
            ok: true,
            workspaceId: ws.id,
            djinnId: task.id,
            runId: run.id,
            branchRef: task.branchRef,
            status: store.getRun(run.id)?.status ?? run.status,
          },
          `Spawned Task Djinn ${task.id} (run ${run.id}) on branch ${task.branchRef ?? branchRef}.`,
        );
      }

      case "darius_jobs_list": {
        const wsArg = strArg(args, "workspace") ?? principal.workspaceId;
        if (wsArg !== null) {
          const resolved = requireExistingWorkspace(wsArg, "fleet.read");
          if (!resolved.ok) return resolved.result;
          const jobs = store.listJobs(resolved.ws.id).map(serializeJob);
          return toolSuccess(
            { ok: true, workspaceId: resolved.ws.id, count: jobs.length, jobs },
            `${String(jobs.length)} v2 job(s) in ${resolved.ws.slug}.`,
          );
        }
        const denied = denyIfForbidden("fleet.read", null);
        if (denied !== null) return denied;
        const jobs = store.listJobs().map(serializeJob);
        return toolSuccess(
          { ok: true, count: jobs.length, jobs },
          `${String(jobs.length)} v2 job(s) across all workspaces.`,
        );
      }

      case "darius_job_upsert": {
        const slug = strArg(args, "slug");
        const title = strArg(args, "title");
        if (slug === null || title === null) {
          return toolError("slug and title are required", { code: "invalid_params" });
        }
        if (!isValidTrackerSlug(slug)) {
          return toolError("invalid job slug: must match [A-Za-z0-9._-] without '..'", { code: "invalid_params" });
        }
        const resolved = requireExistingWorkspace(strArg(args, "workspace"), "djinn.order");
        if (!resolved.ok) return resolved.result;
        const ws = resolved.ws;
        const triggerRaw = strArg(args, "triggerKind") ?? "schedule";
        if (!isJobTriggerKind(triggerRaw)) {
          return toolError("triggerKind must be 'schedule', 'order', 'vigil', or 'event'", { code: "invalid_params" });
        }
        const existing = store.listJobs(ws.id).find((j) => j.slug === slug) ?? null;

        let djinnId: string | null = existing?.djinnId ?? null;
        if (args.djinnId === null) {
          djinnId = null;
        } else if (args.djinnId !== undefined) {
          const requestedDjinn = strArg(args, "djinnId");
          if (requestedDjinn === null) {
            return toolError("djinnId must be a non-empty string or null", { code: "invalid_params" });
          }
          const targetDjinn = store.getDjinn(requestedDjinn);
          if (targetDjinn === null) {
            return toolError(`djinn not found: ${requestedDjinn}`, { code: "not_found" });
          }
          if (targetDjinn.workspaceId !== ws.id) {
            return toolError("forbidden: djinn belongs to another workspace", { code: "cross_workspace_id" });
          }
          djinnId = targetDjinn.id;
        }
        const scheduleCron =
          args.scheduleCron === null
            ? null
            : strArg(args, "scheduleCron") ?? (args.scheduleCron === undefined ? (existing?.scheduleCron ?? null) : null);
        const checkCommand =
          args.checkCommand === null
            ? null
            : strArg(args, "checkCommand") ?? (args.checkCommand === undefined ? (existing?.checkCommand ?? null) : null);

        let nextDueAt: string | null = existing?.nextDueAt ?? null;
        if (scheduleCron !== null) {
          const computed = computeNextCronDueAt(scheduleCron, new Date());
          if (computed === null) {
            return toolError(`invalid scheduleCron expression: ${scheduleCron}`, { code: "invalid_params" });
          }
          nextDueAt = computed;
        } else if (args.scheduleCron === null) {
          nextDueAt = null;
        }
        if (args.nextDueAt === null) {
          nextDueAt = null;
        } else if (args.nextDueAt !== undefined) {
          const rawDue = strArg(args, "nextDueAt");
          if (rawDue === null || Number.isNaN(Date.parse(rawDue))) {
            return toolError("nextDueAt must be a valid ISO timestamp or null", { code: "invalid_params" });
          }
          nextDueAt = rawDue;
        }

        let skillPath: string | null = existing?.skillPath ?? null;
        if (args.skillPath === null) {
          skillPath = null;
        } else if (args.skillPath !== undefined) {
          const rawSkill = strArg(args, "skillPath");
          const validSkill = rawSkill !== null ? validateJobSkillPath(rawSkill) : null;
          if (validSkill === null) {
            return toolError("invalid skillPath: must be a safe relative repo path without '..' or leading '/'", {
              code: "invalid_params",
            });
          }
          skillPath = validSkill;
        }

        let instructions: string | null = existing?.instructions ?? null;
        if (args.instructions === null) {
          instructions = null;
        } else if (args.instructions !== undefined) {
          const rawInstr = isString(args.instructions) ? args.instructions.trim() : null;
          if (rawInstr === null || rawInstr.length > 32_768) {
            return toolError("instructions must be a string up to 32768 characters", { code: "invalid_params" });
          }
          instructions = rawInstr.length > 0 ? rawInstr : null;
        }

        let fixedAllowedUrls: readonly string[] = existing?.fixedAllowedUrls ?? [];
        if (args.fixedAllowedUrls !== undefined) {
          const rawFixed = readStringArray(args.fixedAllowedUrls);
          if (rawFixed === null || rawFixed.length > 64) {
            return toolError("fixedAllowedUrls must be an array of up to 64 public https:// URLs", {
              code: "invalid_params",
            });
          }
          const validated: string[] = [];
          for (const item of rawFixed) {
            const validUrl = validateJobFixedAllowedUrl(item);
            if (validUrl === null) {
              return toolError(`invalid fixedAllowedUrls entry '${item}': must be a public https:// URL without query/fragment/credentials`, {
                code: "invalid_params",
              });
            }
            if (!validated.includes(validUrl)) validated.push(validUrl);
          }
          fixedAllowedUrls = validated;
        }

        const isoRaw = args.isolationOverride;
        const isolationOverride =
          isoRaw === "container" || isoRaw === "microvm"
            ? isoRaw
            : isoRaw === null
              ? null
              : (existing?.isolationOverride ?? null);

        const readsUntrustedExt =
          fixedAllowedUrls.length > 0
            ? true
            : isBoolean(args.readsUntrustedExt)
              ? args.readsUntrustedExt
              : (existing?.readsUntrustedExt ?? false);

        const saved = store.upsertJob({
          id: existing?.id ?? `job_${randomUUID().slice(0, 12)}`,
          workspaceId: ws.id,
          djinnId,
          slug,
          title,
          triggerKind: triggerRaw,
          scheduleCron,
          checkCommand,
          isolationOverride,
          readsUntrustedExt,
          paused: isBoolean(args.paused) ? args.paused : (existing?.paused ?? false),
          blockedReason: existing?.blockedReason ?? null,
          consecutiveSameFailures: existing?.consecutiveSameFailures ?? 0,
          lastFailureReason: existing?.lastFailureReason ?? null,
          nextDueAt,
          fastPathPin: existing?.fastPathPin ?? null,
          skillPath,
          instructions,
          fixedAllowedUrls,
        });
        return toolSuccess(
          { ok: true, workspaceId: ws.id, created: existing === null, job: serializeJob(saved) },
          `${existing === null ? "Created" : "Updated"} v2 job '${saved.slug}' in ${ws.slug}${saved.paused ? " (paused)" : ""}.`,
        );
      }

      case "darius_memory_flush": {
        const denied = denyIfForbidden("djinn.order", null);
        if (denied !== null) return denied;
        if (deps.eventSink === undefined || deps.eventSink === null) {
          return toolError("S3 event sink is not configured on this Control Plane", {
            code: "event_sink_not_configured",
          });
        }
        try {
          const report = await deps.eventSink.flush();
          const sink = deps.eventSink.status();
          return toolSuccess(
            {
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
              sink: {
                configured: sink.configured,
                bucket: sink.bucket,
                region: sink.region,
                prefix: sink.prefix,
                duckdbAvailable: sink.duckdbAvailable,
                unflushedCount: sink.unflushedCount,
                lastFlushAt: sink.lastFlushAt,
                lastFlushedCount: sink.lastFlushedCount,
                lastFormat: sink.lastFormat,
              },
            },
            report.flushedCount === 0
              ? "Event sink is up to date (0 unflushed events)."
              : `Flushed ${String(report.flushedCount)} event(s) into ${String(report.partitions.length)} partition(s).`,
          );
        } catch (cause) {
          return toolError(`event sink flush failed: ${cause instanceof Error ? cause.message : String(cause)}`, {
            code: "event_sink_flush_failed",
          });
        }
      }

      case "darius_v2_push_tracker": {
        const denied = denyIfForbidden("tracker.write", principal.workspaceId);
        if (denied !== null) return denied;
        return toolError(
          "darius_v2_push_tracker reads local v1 markdown tracker files from your workstation. Run it via local `darius mcp` stdio or `darius v2 push-tracker` on the host that holds the local tracker tree.",
          {
            code: "local_checkout_required",
            tool: name,
          },
        );
      }

      default: {
        return toolError(`unsupported tool: ${spec.definition.name}`, { code: "unknown_tool" });
      }
    }
  }

  return {
    listTools: listAllMcpTools,
    callTool,
    listPrompts,
    getPrompt,
    listResources,
    readResource,
  };
}
