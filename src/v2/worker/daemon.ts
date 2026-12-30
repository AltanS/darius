/**
 * Thin Machine Worker daemon for darius v2.
 * Connects outbound to the Control Plane over WebSocket, sends 25-second heartbeats,
 * enforces fail-closed driver selection, preserves steering trust zones, executes
 * pinned fast-paths and Pi runs inside SandboxDriver + git worktrees, enforces
 * monotonic taint sealing and exact approval hashing, supports per-turn checkpointing
 * and cross-host job thaw, and commits changes outside the sandbox.
 */

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { errorMessage } from "../../runtime.ts";
import type { IsolationDriver, TrustLabel } from "../contracts/events.ts";
import { isString, parseJsonRecord, readStringArray } from "../contracts/json.ts";
import type {
  DepCacheMount,
  FastPathMount,
  FastPathPin,
  FastPathWriteIntent,
  SandboxDriver,
} from "../contracts/sandbox.ts";
import {
  parseControlFrameJson,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_PROTOCOL_VERSION,
  type DispatchHttpFetchMode,
  type JobDispatchFrame,
  type JobThawFrame,
  type WorkerToControlFrame,
} from "../contracts/worker-ws.ts";
import { computeApprovalPayloadHash } from "../control-plane/causal-kernel.ts";
import { createRunBundle, hydrateRunBundle } from "./git-bundle.ts";
import {
  parseCassette,
  serializeCassette,
  type HttpCassette,
  type HttpFetchClient,
  type HttpFetchMode,
} from "./http-fetch.ts";
import { assertNoSymlinkEscape } from "./oci-driver.ts";
import {
  runPiJob,
  SANDBOX_TOOL_DEFS,
  type ApprovalDecision,
  type CapabilityPolicyMap,
  type FastPathWriteApplyResult,
  type PiModelProvider,
  type PiToolCall,
  type PiToolDefinition,
  type PiTurnMessage,
  type SteeringMessageRecord,
} from "./pi-runtime.ts";
import {
  commitWorktreeChanges,
  prepareRepoWorktree,
  recreateWorktreeFromStartSha,
  removeRepoWorktree,
  TAINTED_BRANCH_PREFIX,
  taintedBranchRefFor,
  validateCommitPaths,
  verifyWorktreeDotGit,
  type CommitWorktreeResult,
  type WorktreeLease,
} from "./worktree.ts";
import { connectWorkerWebSocket, type WorkerWsClient } from "./ws-client.ts";

export const DEFAULT_APPROVAL_TTL_MS = 12 * 60 * 60_000;
export const MIN_APPROVAL_TTL_MS = 60_000;
export const MAX_APPROVAL_TTL_MS = 7 * 24 * 60 * 60_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_PENDING_OUTBOUND_FRAMES = 256;
const MAX_SKILL_FILE_BYTES = 64 * 1024;
const MAX_HTTP_FETCH_MODEL_BODY_CHARS = 64 * 1024;
const MAX_HTTP_FETCH_CONTAINS_NEEDLES = 20;
const MAX_HTTP_FETCH_CONTAINS_NEEDLE_CHARS = 256;
const MAX_APPROVAL_BODY_PREVIEW_CHARS = 400;
const ALLOWED_EXTERNAL_WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const SEALED_SAFE_ACCEPT_VALUES: ReadonlySet<string> = new Set([
  "application/json",
  "text/html",
  "text/plain",
  "application/xml",
  "application/rss+xml",
  "*/*",
]);
const ALLOWED_WRITE_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "text/plain",
  "application/x-www-form-urlencoded",
  "application/xml",
]);
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export const PROPOSE_EXTERNAL_WRITE_TOOL_DEF: PiToolDefinition = {
  name: "propose_external_write",
  description:
    "Propose a single-use human-approved external HTTP write executed directly by Bay after human approval. Secrets never enter the sandbox.",
  parameters: {
    type: "object",
    properties: {
      capability: {
        type: "string",
        description: "Short capability label (for example 'wordpress.publish_draft').",
      },
      summary: {
        type: "string",
        description: "Clear human-readable summary of the write to approve.",
      },
      method: {
        type: "string",
        description: "HTTP method (POST, PUT, PATCH, DELETE).",
      },
      url: {
        type: "string",
        description: "Target HTTPS URL.",
      },
      credentialLabel: {
        type: "string",
        description: "Vaulted Bay credential label or provider name.",
      },
      contentType: {
        type: "string",
        description: "Optional Content-Type request header (default 'application/json').",
      },
      body: {
        type: "string",
        description: "Exact UTF-8 request body to hash and execute upon human approval.",
      },
    },
    required: ["capability", "summary", "method", "url", "credentialLabel", "body"],
  },
};

export interface ExecuteApprovedWriteInput {
  readonly approvalId: string;
  readonly method: string;
  readonly url: string;
  readonly credentialLabel: string;
  readonly contentType: string;
  readonly body: string;
  readonly attempt: number;
  readonly expiresAt: string;
  readonly sourceEventIds: readonly string[];
}

export interface ExecuteApprovedWriteResult {
  readonly ok: boolean;
  readonly status: number;
  readonly responsePreview?: string;
  readonly error?: string;
}

export interface LightCandleInput {
  readonly workspaceId: string;
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly severity: "low" | "medium" | "high";
}

export interface LightCandleResult {
  readonly ok: boolean;
  readonly status: number;
  readonly candleId?: string;
  readonly state?: string;
  readonly error?: string;
}

export const LIGHT_CANDLE_TOOL_DEF: PiToolDefinition = {
  name: "light_candle",
  description:
    "Light a keyed Candle on the Control Plane to alert the human operator when a vigil check fails, drifts, or needs a ruling. Never resolves a Candle.",
  parameters: {
    type: "object",
    properties: {
      key: {
        type: "string",
        description: "Stable lowercase key for deduplication (for example 'vigil-promo-missing').",
      },
      title: {
        type: "string",
        description: "Short human-readable headline for the Candle.",
      },
      body: {
        type: "string",
        description: "Concise details and evidence explaining why the Candle was lit.",
      },
      severity: {
        type: "string",
        description: "Severity level: 'low', 'medium', or 'high' (default 'medium').",
      },
    },
    required: ["key", "title", "body"],
  },
};

export const HTTP_FETCH_TOOL_DEF: PiToolDefinition = {
  name: "http_fetch",
  description:
    "Execute a policy-mediated HTTP request outside the zero-network sandbox. Supports extractText for stripping HTML head/script/style boilerplate and full-body contains checks before truncation.",
  parameters: {
    type: "object",
    properties: {
      method: {
        type: "string",
        description: "HTTP method (GET, HEAD, POST, PUT, PATCH, DELETE).",
      },
      url: {
        type: "string",
        description: "Target HTTP or HTTPS URL.",
      },
      accept: {
        type: "string",
        description: "Optional Accept request header.",
      },
      contentType: {
        type: "string",
        description: "Optional Content-Type request header.",
      },
      body: {
        type: "string",
        description: "Optional UTF-8 request body.",
      },
      extractText: {
        type: "boolean",
        description:
          "Optional. When true, strips HTML <head>, <script>, <style>, <noscript>, <svg>, comments, and tags so visible page content fits within the 64 KiB body limit.",
      },
      contains: {
        type: "array",
        items: { type: "string" },
        description:
          "Optional list of up to 20 substrings checked case-insensitively against the full response body (up to 2 MiB) before truncation; returned in containsMatches.",
      },
    },
    required: ["url"],
  },
};

export interface WorkerJobPlan {
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly repoPath: string;
  readonly repoSlug: string;
  readonly checkCommand?: readonly string[];
  readonly readsUntrustedExternal?: boolean;
  readonly capabilityPolicy?: CapabilityPolicyMap;
  readonly maxTurns?: number;
  readonly maxSpendUsd?: number;
  readonly fastPathPin?: FastPathPin | null;
  readonly fastPathMount?: FastPathMount | null;
  readonly fastPathCwd?: string;
  readonly depCacheMounts?: readonly DepCacheMount[];
  readonly tools?: readonly PiToolDefinition[];
  readonly httpFetchClient?: HttpFetchClient;
  readonly onExternalTool?: (call: PiToolCall) => Promise<string>;
}

export interface FetchedRunBlob {
  readonly data: Uint8Array;
  readonly sha256: string;
  readonly expectedHeadSha?: string;
}

export interface FetchRunBlobInput {
  readonly runId: string;
  readonly workspaceId: string;
  readonly attempt: number;
  readonly blobId: string;
  readonly blobKind: "git_bundle" | "http_cassette";
}

export interface UploadRunBlobInput {
  readonly runId: string;
  readonly workspaceId: string;
  readonly attempt: number;
  readonly turnIndex: number;
  readonly blobKind: "git_bundle" | "http_cassette";
  readonly data: Uint8Array;
  readonly sha256: string;
}

export interface FetchRunJournalInput {
  readonly runId: string;
  readonly workspaceId: string;
  readonly attempt: number;
  readonly resumeFromTurn: number;
}

export interface CreateHttpFetchClientInput {
  readonly runId: string;
  readonly workspaceId: string;
  readonly attempt: number;
  readonly mode: HttpFetchMode;
  readonly readsUntrustedExternal: boolean;
  readonly initialCassette?: HttpCassette;
  readonly sealed: boolean;
  readonly fixedAllowedUrls: readonly string[];
}

export interface WorkerProviderFactoryInput {
  readonly runId: string;
  readonly workspaceId: string;
  readonly djinnId: string;
  readonly attempt: number;
  readonly requestedModel?: string | null;
  readonly getExternalTaintEventIds: () => readonly string[];
}

export interface ResolveJobPlanInput {
  readonly runId: string;
  readonly djinnId: string;
  readonly workspaceId: string;
  readonly attempt: number;
  readonly repoSlug?: string;
  readonly branchRef: string | null;
  readonly prompt?: string;
  readonly checkCommand?: readonly string[];
  readonly requestedModel?: string | null;
  readonly fastPathPin?: FastPathPin | null;
  readonly pinnedImageDigest?: string | null;
  readonly runStartSha?: string | null;
  readonly httpFetchMode?: DispatchHttpFetchMode;
  readonly trustLabel?: TrustLabel;
  readonly resumeFromTurn?: number;
  readonly skillPath?: string | null;
  readonly readsUntrustedExt?: boolean;
  readonly fixedAllowedUrls?: readonly string[];
}

export interface WorkerDaemonConfig {
  readonly workerId: string;
  readonly controlPlaneWsUrl: string;
  readonly authToken?: string | null;
  readonly drivers: readonly IsolationDriver[];
  readonly repos?: readonly string[];
  readonly sandboxDriver?: SandboxDriver;
  readonly sandboxDrivers?: ReadonlyMap<IsolationDriver, SandboxDriver>;
  readonly provider: PiModelProvider;
  readonly providerFactory?: (opts: WorkerProviderFactoryInput) => PiModelProvider;
  readonly resolveJobPlan: (opts: ResolveJobPlanInput) => WorkerJobPlan;
  readonly createHttpFetchClient?: (opts: CreateHttpFetchClientInput) => HttpFetchClient | null;
  readonly executeApprovedWrite?: (input: ExecuteApprovedWriteInput) => Promise<ExecuteApprovedWriteResult>;
  readonly lightCandle?: (input: LightCandleInput) => Promise<LightCandleResult>;
  readonly fetchRunBlob?: (input: FetchRunBlobInput) => Promise<FetchedRunBlob | null>;
  readonly uploadRunBlob?: (input: UploadRunBlobInput) => Promise<string | null>;
  readonly fetchRunJournal?: (input: FetchRunJournalInput) => Promise<readonly PiTurnMessage[]>;
  readonly approvalTtlMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly onWelcome?: () => void;
  readonly onDisconnect?: () => void;
}

/** Bounded jittered exponential backoff for worker WebSocket reconnects (1s to 30s). */
export function computeReconnectDelayMs(attempt: number, randomFraction: number = Math.random()): number {
  const base = Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt));
  const jitter = Math.floor(base * 0.25 * Math.max(0, Math.min(1, randomFraction)));
  return base + jitter;
}

interface PendingApprovalEntry {
  readonly resolve: (decision: ApprovalDecision) => void;
  readonly timer: ReturnType<typeof setTimeout> | null;
}

interface ActiveRunState {
  readonly runId: string;
  readonly djinnId: string;
  readonly attempt: number;
  readonly steeringQueue: SteeringMessageRecord[];
  readonly pendingApprovals: Map<string, PendingApprovalEntry>;
  taintedExternal: boolean;
  readonly taintSourceEventIds: Set<string>;
  sealedFixedAllowedUrls: readonly string[];
  httpFetchClient: HttpFetchClient | null;
}

type DispatchedRunFrame = JobDispatchFrame | JobThawFrame;

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

const SAFE_GIT_ARGS: readonly string[] = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.sshCommand=false",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.hooksPath=/dev/null",
];

interface GitCommandOutput {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runGitInWorktreeRaw(cwd: string, args: readonly string[]): GitCommandOutput {
  const res = spawnSync("git", [...SAFE_GIT_ARGS, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (res.error !== undefined) throw res.error;
  return {
    status: res.status ?? 1,
    stdout: res.stdout,
    stderr: res.stderr,
  };
}

function runGitInWorktree(cwd: string, args: readonly string[]): string {
  const res = runGitInWorktreeRaw(cwd, args);
  if (res.status !== 0) {
    throw new Error(`git ${args[0] ?? ""} failed (${String(res.status)}): ${(res.stderr || res.stdout).trim()}`);
  }
  return res.stdout.trim();
}

function branchRefExists(repoPath: string, branchRef: string): boolean {
  const check = runGitInWorktreeRaw(repoPath, ["show-ref", "--verify", "--quiet", `refs/heads/${branchRef}`]);
  return check.status === 0;
}

function isBranchCheckedOutInWorktree(repoPath: string, branchRef: string): boolean {
  const listed = runGitInWorktreeRaw(repoPath, ["worktree", "list", "--porcelain"]);
  if (listed.status !== 0) return false;
  const targetLine = `branch refs/heads/${branchRef}`;
  return listed.stdout.split("\n").some((line) => line.trim() === targetLine);
}

function allocateUniqueTaintedBranchRef(repoPath: string, baseTaintedRef: string): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate = `${baseTaintedRef}-${randomUUID().slice(0, 6)}`;
    if (!branchRefExists(repoPath, candidate)) {
      return candidate;
    }
  }
  return `${baseTaintedRef}-${randomUUID().slice(0, 12)}`;
}

function switchWorktreeToTaintedBranch(lease: WorktreeLease): WorktreeLease {
  if (lease.branchRef.startsWith(TAINTED_BRANCH_PREFIX)) {
    return { ...lease, trustLabel: "untrusted_external" };
  }
  verifyWorktreeDotGit(lease.worktreePath, lease.repoPath);
  const taintedRef = taintedBranchRefFor(lease.branchRef);
  if (!branchRefExists(lease.repoPath, taintedRef)) {
    runGitInWorktree(lease.worktreePath, ["checkout", "-b", taintedRef, "HEAD"]);
    return {
      ...lease,
      branchRef: taintedRef,
      trustLabel: "untrusted_external",
    };
  }

  const existingSha = runGitInWorktree(lease.repoPath, ["rev-parse", "--verify", `refs/heads/${taintedRef}^{commit}`]);
  const headSha = runGitInWorktree(lease.worktreePath, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const ancestorCheck = runGitInWorktreeRaw(lease.repoPath, ["merge-base", "--is-ancestor", existingSha, headSha]);
  if (ancestorCheck.status !== 0 || isBranchCheckedOutInWorktree(lease.repoPath, taintedRef)) {
    const uniqueRef = allocateUniqueTaintedBranchRef(lease.repoPath, taintedRef);
    runGitInWorktree(lease.worktreePath, ["checkout", "-b", uniqueRef, "HEAD"]);
    return {
      ...lease,
      branchRef: uniqueRef,
      trustLabel: "untrusted_external",
    };
  }

  if (existingSha !== headSha) {
    runGitInWorktree(lease.repoPath, ["update-ref", `refs/heads/${taintedRef}`, headSha, existingSha]);
  }
  runGitInWorktree(lease.worktreePath, ["checkout", taintedRef]);
  return {
    ...lease,
    branchRef: taintedRef,
    trustLabel: "untrusted_external",
  };
}

function commitTaintedMarker(
  lease: WorktreeLease,
  message: string,
  sourceEventIds: readonly string[],
): string {
  verifyWorktreeDotGit(lease.worktreePath, lease.repoPath);
  const eventIds = sourceEventIds.map((id) => id.trim()).filter((id) => id.length > 0);
  const fullMessage = [
    message.trimEnd(),
    "",
    "Darius-Trust-Label: untrusted_external",
    `Darius-Source-Events: ${eventIds.length > 0 ? eventIds.join(",") : "none"}`,
  ].join("\n");
  runGitInWorktree(lease.worktreePath, [
    "-c",
    "user.name=darius djinn",
    "-c",
    "user.email=djinn@darius.local",
    "commit",
    "--allow-empty",
    "--no-verify",
    "-m",
    fullMessage,
  ]);
  return runGitInWorktree(lease.worktreePath, ["rev-parse", "HEAD"]);
}

function normalizeWritePath(rawPath: string): string {
  return rawPath.replace(/\\/gu, "/").replace(/^\.\//u, "");
}

function parseAllowedWritePrefixes(
  policyJson: string,
): { readonly ok: true; readonly prefixes: readonly string[] } | { readonly ok: false; readonly reason: string } {
  const trimmed = policyJson.trim();
  if (trimmed.length === 0) return { ok: true, prefixes: [] };
  const parsed = parseJsonRecord(trimmed);
  if (!parsed.ok) {
    return { ok: false, reason: `invalid fastPathPin.policyJson: ${parsed.error}` };
  }
  if (parsed.value.allowedWritePrefixes === undefined) {
    return { ok: true, prefixes: [] };
  }
  const prefixes = readStringArray(parsed.value.allowedWritePrefixes);
  if (prefixes === null) {
    return { ok: false, reason: "fastPathPin.policyJson allowedWritePrefixes must be a string array" };
  }
  return { ok: true, prefixes };
}

function isWorktreeClean(lease: WorktreeLease): boolean {
  verifyWorktreeDotGit(lease.worktreePath, lease.repoPath);
  const status = runGitInWorktree(lease.worktreePath, ["status", "--porcelain=v1", "--untracked-files=all"]);
  return status.length === 0;
}

function applyFastPathWrites(
  lease: WorktreeLease,
  pin: FastPathPin,
  writes: readonly FastPathWriteIntent[],
): FastPathWriteApplyResult {
  try {
    if (!isWorktreeClean(lease)) {
      return {
        ok: false,
        reason: "fast-path script mutated worktree directly on disk instead of returning structured writes",
      };
    }
  } catch (cause) {
    return { ok: false, reason: errorMessage(cause) };
  }

  const worktreePath = lease.worktreePath;
  const pathCheck = validateCommitPaths(
    writes.map((w) => w.path),
    worktreePath,
  );
  if (!pathCheck.ok) {
    return { ok: false, reason: pathCheck.reason };
  }

  const prefixCheck = parseAllowedWritePrefixes(pin.policyJson);
  if (!prefixCheck.ok) {
    return { ok: false, reason: prefixCheck.reason };
  }

  const normalizedTargets: Array<{ readonly normPath: string; readonly content: string }> = [];
  for (const write of writes) {
    const normPath = normalizeWritePath(write.path);
    if (
      prefixCheck.prefixes.length > 0 &&
      !prefixCheck.prefixes.some((prefix) => normPath.startsWith(prefix))
    ) {
      return { ok: false, reason: `write path outside allowedWritePrefixes: ${write.path}` };
    }
    try {
      assertNoSymlinkEscape(worktreePath, normPath);
    } catch (cause) {
      return { ok: false, reason: errorMessage(cause) };
    }
    normalizedTargets.push({ normPath, content: write.content });
  }

  const filesWritten: string[] = [];
  for (const target of normalizedTargets) {
    try {
      const targetAbs = assertNoSymlinkEscape(worktreePath, target.normPath);
      mkdirSync(dirname(targetAbs), { recursive: true });
      const verifiedAbs = assertNoSymlinkEscape(worktreePath, target.normPath);
      const existing = lstatSync(verifiedAbs, { throwIfNoEntry: false });
      if (existing !== undefined && existing.isSymbolicLink()) {
        return { ok: false, reason: `fast-path symlink write blocked: ${target.normPath}` };
      }
      writeFileSync(verifiedAbs, target.content, "utf8");
      filesWritten.push(target.normPath);
    } catch (cause) {
      return { ok: false, reason: errorMessage(cause) };
    }
  }

  return { ok: true, filesWritten };
}

function loadWorktreeSkillFile(worktreePath: string, rawSkillPath: string): string {
  const rel = rawSkillPath.trim().replace(/\\/gu, "/");
  if (rel.length === 0 || rel.startsWith("/") || rel.includes("\0")) {
    throw new Error(`illegal skillPath: ${rawSkillPath}`);
  }
  const segments = rel.split("/");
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
      throw new Error(`illegal skillPath segment '${seg}': ${rawSkillPath}`);
    }
  }
  const resolved = assertNoSymlinkEscape(worktreePath, rel);
  const stat = lstatSync(resolved, { throwIfNoEntry: false });
  if (stat === undefined) {
    throw new Error(`skillPath not found in repo worktree: ${rel}`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`skillPath must be a regular file inside the repo worktree: ${rel}`);
  }
  if (stat.size > MAX_SKILL_FILE_BYTES) {
    throw new Error(`skillPath exceeds ${String(MAX_SKILL_FILE_BYTES)} byte limit: ${rel}`);
  }
  return readFileSync(resolved, "utf8");
}

function decodeHtmlEntity(match: string, hexCode?: string, decCode?: string): string {
  if (hexCode !== undefined) {
    const code = Number.parseInt(hexCode, 16);
    if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
      return String.fromCodePoint(code);
    }
    return match;
  }
  if (decCode !== undefined) {
    const code = Number.parseInt(decCode, 10);
    if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
      return String.fromCodePoint(code);
    }
    return match;
  }
  const lower = match.toLowerCase();
  if (lower === "&nbsp;") return " ";
  if (lower === "&amp;") return "&";
  if (lower === "&lt;") return "<";
  if (lower === "&gt;") return ">";
  if (lower === "&quot;") return '"';
  if (lower === "&apos;" || lower === "&#39;") return "'";
  if (lower === "&ndash;") return "-";
  if (lower === "&mdash;") return "-";
  return match;
}

/** Strip HTML boilerplate (<head>, <script>, <style>, <noscript>, <svg>, tags) to visible text. */
export function extractVisibleHtmlText(html: string): string {
  let text = html;
  text = text.replace(/<!--[\s\S]*?-->/gu, " ");
  text = text.replace(/<head\b[^>]*>[\s\S]*?<\/head>/giu, " ");
  text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/giu, " ");
  text = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/giu, " ");
  text = text.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/giu, " ");
  text = text.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/giu, " ");
  text = text.replace(/<(?:br|hr)\s*\/?>/giu, "\n");
  text = text.replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|main|nav|aside|blockquote|pre)>/giu, "\n");
  text = text.replace(/<[^>]+>/gu, " ");
  text = text.replace(/&#x([0-9a-f]{1,6});|&#([0-9]{1,7});|&(?:nbsp|amp|lt|gt|quot|apos|ndash|mdash);/giu, decodeHtmlEntity);
  text = text.replace(/[ \t\r\f\v]+/gu, " ");
  text = text.replace(/ *\n */gu, "\n");
  text = text.replace(/\n{3,}/gu, "\n\n");
  return text.trim();
}

async function executeHttpFetchTool(
  call: PiToolCall,
  client: HttpFetchClient,
  onResponseOk?: () => void,
): Promise<string> {
  const url = call.input.url;
  if (!isString(url) || url.trim().length === 0) {
    return JSON.stringify({
      ok: false,
      status: 400,
      error: "http_fetch requires a non-empty string url",
    });
  }
  const method = isString(call.input.method) && call.input.method.trim().length > 0 ? call.input.method : "GET";
  const rawAccept = isString(call.input.accept) ? call.input.accept.trim() : undefined;
  const accept =
    rawAccept === undefined || rawAccept.length === 0
      ? undefined
      : client.isSealed()
        ? SEALED_SAFE_ACCEPT_VALUES.has(rawAccept.toLowerCase())
          ? rawAccept.toLowerCase()
          : undefined
        : rawAccept;
  const contentType = isString(call.input.contentType) ? call.input.contentType : undefined;
  const body = isString(call.input.body) ? call.input.body : undefined;
  const extractText = call.input.extractText === true;
  const rawContains = call.input.contains !== undefined ? readStringArray(call.input.contains) : null;
  const containsNeedles: string[] = [];
  if (rawContains !== null) {
    for (const raw of rawContains) {
      const needle = raw.trim();
      if (needle.length === 0 || needle.length > MAX_HTTP_FETCH_CONTAINS_NEEDLE_CHARS) continue;
      if (!containsNeedles.includes(needle)) containsNeedles.push(needle);
      if (containsNeedles.length >= MAX_HTTP_FETCH_CONTAINS_NEEDLES) break;
    }
  }

  const res = await client.execute({ method, url, accept, contentType, body });
  if (res.ok) {
    onResponseOk?.();
  }

  const fullBodyChars = res.bodyText.length;
  const processedText = extractText ? extractVisibleHtmlText(res.bodyText) : res.bodyText;
  let containsMatches: Readonly<Record<string, boolean>> | undefined;
  if (containsNeedles.length > 0) {
    const rawLower = res.bodyText.toLowerCase();
    const extractedLower = extractText ? processedText.toLowerCase() : null;
    const matchEntries: Array<[string, boolean]> = [];
    for (const needle of containsNeedles) {
      const lowerNeedle = needle.toLowerCase();
      const matched =
        rawLower.includes(lowerNeedle) || (extractedLower !== null && extractedLower.includes(lowerNeedle));
      matchEntries.push([needle, matched]);
    }
    containsMatches = Object.fromEntries(matchEntries);
  }

  const truncated = processedText.length > MAX_HTTP_FETCH_MODEL_BODY_CHARS;
  const bodyText = truncated
    ? `${processedText.slice(0, MAX_HTTP_FETCH_MODEL_BODY_CHARS)}\n[truncated at ${String(MAX_HTTP_FETCH_MODEL_BODY_CHARS)} chars]`
    : processedText;
  return JSON.stringify({
    ok: res.ok,
    status: res.status,
    contentType: res.contentType,
    bodyText,
    fullBodyChars,
    extractedText: extractText,
    containsMatches,
    truncated,
    fromCassette: res.fromCassette,
    fromForkCache: res.fromForkCache,
    error: res.error,
  });
}

export class WorkerDaemon {
  private readonly cfg: WorkerDaemonConfig;
  private client: WorkerWsClient | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private readonly activeRuns = new Map<string, ActiveRunState>();
  private readonly activeByDjinn = new Map<string, ActiveRunState>();
  private readonly pendingOutboundFrames: WorkerToControlFrame[] = [];

  constructor(cfg: WorkerDaemonConfig) {
    this.cfg = cfg;
  }

  private resolveSandboxDriver(driver: IsolationDriver): SandboxDriver {
    if (this.cfg.sandboxDrivers !== undefined) {
      const matched = this.cfg.sandboxDrivers.get(driver);
      if (matched === undefined || matched.kind !== driver) {
        throw new Error(`worker does not support driver '${driver}'`);
      }
      return matched;
    }
    if (this.cfg.sandboxDriver !== undefined && this.cfg.sandboxDriver.kind === driver) {
      return this.cfg.sandboxDriver;
    }
    throw new Error(`worker does not support driver '${driver}'`);
  }

  private sendFrame(frame: WorkerToControlFrame): void {
    if (this.client !== null) {
      try {
        this.client.send(JSON.stringify(frame));
        return;
      } catch {
        // Buffer critical run frames if the socket closed mid-send.
      }
    }
    if (this.stopped) return;
    if (frame.type === "worker.hello" || frame.type === "worker.heartbeat") return;
    if (this.pendingOutboundFrames.length >= MAX_PENDING_OUTBOUND_FRAMES) {
      this.pendingOutboundFrames.shift();
    }
    this.pendingOutboundFrames.push(frame);
  }

  private async openAndAttachSocket(): Promise<void> {
    const prevClient = this.client;
    this.stopHeartbeat();
    this.client = null;
    prevClient?.close();

    let attachedClient: WorkerWsClient | null = null;
    const nextClient = await connectWorkerWebSocket(this.cfg.controlPlaneWsUrl, {
      authToken: this.cfg.authToken,
      onMessage: (text) => {
        this.handleControlMessage(text);
      },
      onClose: () => {
        if (attachedClient !== null && this.client === attachedClient) {
          this.client = null;
          this.stopHeartbeat();
          if (!this.stopped) {
            this.cfg.onDisconnect?.();
          }
        }
      },
    });
    attachedClient = nextClient;

    if (this.stopped) {
      nextClient.close();
      return;
    }

    this.client = nextClient;
    const helloFrame: WorkerToControlFrame =
      this.cfg.repos !== undefined
        ? {
            type: "worker.hello",
            protocolVersion: WS_PROTOCOL_VERSION,
            workerId: this.cfg.workerId,
            drivers: this.cfg.drivers,
            repos: this.cfg.repos,
          }
        : {
            type: "worker.hello",
            protocolVersion: WS_PROTOCOL_VERSION,
            workerId: this.cfg.workerId,
            drivers: this.cfg.drivers,
          };
    this.sendFrame(helloFrame);

    const queued = this.pendingOutboundFrames.splice(0, this.pendingOutboundFrames.length);
    for (const pending of queued) {
      this.sendFrame(pending);
    }

    const interval = this.cfg.heartbeatIntervalMs ?? WS_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimer = setInterval(() => {
      this.sendFrame({
        type: "worker.heartbeat",
        workerId: this.cfg.workerId,
        activeRunIds: [...this.activeRuns.keys()],
        sentAt: new Date().toISOString(),
      });
    }, interval);
    this.heartbeatTimer.unref();
  }

  /** Connect to the Control Plane and register with `worker.hello`. */
  async start(): Promise<void> {
    this.stopped = false;
    await this.openAndAttachSocket();
  }

  /** Reconnect the outbound WebSocket while keeping active runs, steering queues, and approvals intact. */
  async reattachSocket(): Promise<void> {
    if (this.stopped) {
      throw new Error("cannot reattach socket on a stopped WorkerDaemon");
    }
    await this.openAndAttachSocket();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private awaitApprovalDecision(
    state: ActiveRunState,
    approvalId: string,
    ttlMs: number,
  ): Promise<ApprovalDecision> {
    return new Promise<ApprovalDecision>((resolve) => {
      // Give the Control Plane's 15s expiry sweep a grace buffer on normal TTLs
      // so it transitions `waiting_approval` -> `running` before our local timeout fires.
      const graceMs = ttlMs >= 60_000 ? 20_000 : 0;
      const delayMs = Math.max(1, Math.min(Math.floor(ttlMs) + graceMs, MAX_TIMEOUT_MS));
      const timer = setTimeout(() => {
        if (state.pendingApprovals.delete(approvalId)) {
          resolve({ approved: false, note: "approval expired" });
        }
      }, delayMs);
      timer.unref?.();
      state.pendingApprovals.set(approvalId, { resolve, timer });
    });
  }

  private settlePendingApproval(
    state: ActiveRunState,
    approvalId: string,
    decision: ApprovalDecision,
  ): boolean {
    const entry = state.pendingApprovals.get(approvalId);
    if (entry === undefined) return false;
    state.pendingApprovals.delete(approvalId);
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.resolve(decision);
    return true;
  }

  private clearPendingApprovals(state: ActiveRunState, note: string): void {
    const entries = [...state.pendingApprovals.values()];
    state.pendingApprovals.clear();
    for (const entry of entries) {
      if (entry.timer !== null) clearTimeout(entry.timer);
      entry.resolve({ approved: false, note });
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopHeartbeat();
    this.pendingOutboundFrames.length = 0;
    for (const active of this.activeRuns.values()) {
      this.clearPendingApprovals(active, "worker daemon stopped");
    }
    const current = this.client;
    this.client = null;
    current?.close();
  }

  private handleControlMessage(rawText: string): void {
    const parsed = parseControlFrameJson(rawText);
    if (!parsed.ok) return;
    const frame = parsed.value;

    switch (frame.type) {
      case "control.welcome":
        this.cfg.onWelcome?.();
        return;
      case "control.pong":
        return;
      case "djinn.mailbox_deliver": {
        const active = this.activeByDjinn.get(frame.djinnId);
        if (active !== undefined) {
          active.steeringQueue.push({
            zone: frame.trustLabel ?? frame.zone,
            body: frame.body,
            sourceEventIds: [frame.messageId],
          });
        }
        return;
      }
      case "approval.resolved": {
        for (const run of this.activeRuns.values()) {
          if (
            this.settlePendingApproval(run, frame.approvalId, {
              approved: frame.decision === "approved",
              note: frame.note,
            })
          ) {
            return;
          }
        }
        return;
      }
      case "taint.sealed": {
        const active = this.activeRuns.get(frame.runId);
        if (active === undefined || active.attempt !== frame.attempt) return;
        for (const evId of frame.sourceEventIds) {
          const trimmed = evId.trim();
          if (trimmed.length > 0) active.taintSourceEventIds.add(trimmed);
        }
        if (active.taintedExternal) {
          const incoming = new Set(frame.fixedAllowedUrls);
          active.sealedFixedAllowedUrls = active.sealedFixedAllowedUrls.filter((u) => incoming.has(u));
        } else {
          active.taintedExternal = true;
          active.sealedFixedAllowedUrls = [...frame.fixedAllowedUrls];
        }
        active.httpFetchClient?.seal({ fixedAllowedUrls: active.sealedFixedAllowedUrls });
        return;
      }
      case "job.cancel": {
        const active = this.activeRuns.get(frame.runId);
        if (active !== undefined) {
          this.clearPendingApprovals(active, frame.reason);
        }
        return;
      }
      case "job.dispatch": {
        void this.executeDispatchedRun(frame);
        return;
      }
      case "job.thaw": {
        void this.executeDispatchedRun(frame);
      }
    }
  }

  private async hydrateCassette(opts: {
    readonly runId: string;
    readonly workspaceId: string;
    readonly attempt: number;
    readonly cassetteBlobId: string | null;
  }): Promise<HttpCassette | undefined> {
    if (opts.cassetteBlobId === null) return undefined;
    if (this.cfg.fetchRunBlob === undefined) {
      throw new Error(`cannot hydrate cassette blob '${opts.cassetteBlobId}': fetchRunBlob is not configured`);
    }
    const blob = await this.cfg.fetchRunBlob({
      runId: opts.runId,
      workspaceId: opts.workspaceId,
      attempt: opts.attempt,
      blobId: opts.cassetteBlobId,
      blobKind: "http_cassette",
    });
    if (blob === null) {
      throw new Error(`cassette blob not found: ${opts.cassetteBlobId}`);
    }
    const actualSha = sha256Hex(blob.data);
    if (actualSha !== blob.sha256.trim().toLowerCase()) {
      throw new Error(`cassette blob SHA-256 mismatch for ${opts.cassetteBlobId}`);
    }
    const parsed = parseCassette(TEXT_DECODER.decode(blob.data));
    if (!parsed.ok) {
      throw new Error(`invalid cassette blob '${opts.cassetteBlobId}': ${parsed.error}`);
    }
    return parsed.value;
  }

  private async executeDispatchedRun(frame: DispatchedRunFrame): Promise<void> {
    const attempt = frame.attempt ?? 1;
    const isThaw = frame.type === "job.thaw";
    const initialTrustLabel = frame.trustLabel;
    const initialTaintSourceEventIds = new Set<string>();
    if (frame.type === "job.thaw" && frame.taintSourceEventIds !== undefined) {
      for (const evId of frame.taintSourceEventIds) {
        const trimmed = evId.trim();
        if (trimmed.length > 0) initialTaintSourceEventIds.add(trimmed);
      }
    }

    const initialFixedUrls = frame.fixedAllowedUrls !== undefined ? [...frame.fixedAllowedUrls] : [];
    const state: ActiveRunState = {
      runId: frame.runId,
      djinnId: frame.djinnId,
      attempt,
      steeringQueue: [],
      pendingApprovals: new Map(),
      taintedExternal: initialTrustLabel === "untrusted_external" || frame.readsUntrustedExt === true,
      taintSourceEventIds: initialTaintSourceEventIds,
      sealedFixedAllowedUrls: initialFixedUrls,
      httpFetchClient: null,
    };
    this.activeRuns.set(frame.runId, state);
    this.activeByDjinn.set(frame.djinnId, state);

    const worktreeRoot = mkdtempSync(join(tmpdir(), "darius-v2-run-"));
    let lease: WorktreeLease | null = null;

    try {
      const sandboxDriver = this.resolveSandboxDriver(frame.driver);
      const frameFastPathPin = frame.type === "job.dispatch" ? (frame.fastPathPin ?? null) : null;
      const frameHttpMode = frame.type === "job.dispatch" ? frame.httpFetchMode : undefined;
      const resumeFromTurn = isThaw ? frame.resumeFromTurn : undefined;

      const plan = this.cfg.resolveJobPlan({
        runId: frame.runId,
        djinnId: frame.djinnId,
        workspaceId: frame.workspaceId,
        attempt: state.attempt,
        repoSlug: frame.repoSlug,
        branchRef: frame.branchRef,
        prompt: frame.prompt,
        checkCommand: frame.checkCommand,
        requestedModel: frame.requestedModel,
        fastPathPin: frameFastPathPin,
        pinnedImageDigest: frame.pinnedImageDigest ?? null,
        runStartSha: frame.runStartSha ?? null,
        httpFetchMode: frameHttpMode,
        trustLabel: initialTrustLabel,
        resumeFromTurn,
        skillPath: frame.skillPath,
        readsUntrustedExt: frame.readsUntrustedExt,
        fixedAllowedUrls: frame.fixedAllowedUrls,
      });

      const rawBranchRef = frame.branchRef ?? `darius/run-${frame.runId}`;
      const initialBranchRef = state.taintedExternal ? taintedBranchRefFor(rawBranchRef) : rawBranchRef;

      const bundleBlobId = frame.bundleBlobId ?? null;
      if (bundleBlobId !== null) {
        if (this.cfg.fetchRunBlob === undefined) {
          throw new Error(`cannot hydrate bundle blob '${bundleBlobId}': fetchRunBlob is not configured`);
        }
        const blob = await this.cfg.fetchRunBlob({
          runId: frame.runId,
          workspaceId: frame.workspaceId,
          attempt: state.attempt,
          blobId: bundleBlobId,
          blobKind: "git_bundle",
        });
        if (blob === null) {
          throw new Error(`bundle blob not found: ${bundleBlobId}`);
        }
        hydrateRunBundle({
          repoPath: plan.repoPath,
          bundleBytes: blob.data,
          expectedSha256: blob.sha256,
          targetBranchRef: initialBranchRef,
          expectedHeadSha: blob.expectedHeadSha,
        });
      }

      const initialCassette = await this.hydrateCassette({
        runId: frame.runId,
        workspaceId: frame.workspaceId,
        attempt: state.attempt,
        cassetteBlobId: frame.cassetteBlobId ?? null,
      });

      const initialMessages =
        isThaw && this.cfg.fetchRunJournal !== undefined
          ? await this.cfg.fetchRunJournal({
              runId: frame.runId,
              workspaceId: frame.workspaceId,
              attempt: state.attempt,
              resumeFromTurn: frame.resumeFromTurn,
            })
          : undefined;

      let activeLease: WorktreeLease = prepareRepoWorktree({
        repoPath: plan.repoPath,
        repoSlug: plan.repoSlug,
        worktreeRoot,
        branchRef: initialBranchRef,
        source: initialBranchRef.startsWith("darius/") ? "djinn" : "operator_manual",
        trustLabel: state.taintedExternal ? "untrusted_external" : initialTrustLabel,
      });
      lease = activeLease;

      let effectivePrompt = plan.prompt;
      if (frame.skillPath !== undefined && frame.skillPath !== null && frame.skillPath.trim().length > 0) {
        const skillText = loadWorktreeSkillFile(activeLease.worktreePath, frame.skillPath);
        effectivePrompt = `Skill (${frame.skillPath.trim()}):\n${skillText.trim()}\n\n${plan.prompt}`;
      }

      const resolvedHttpClient =
        plan.httpFetchClient ??
        this.cfg.createHttpFetchClient?.({
          runId: frame.runId,
          workspaceId: frame.workspaceId,
          attempt: state.attempt,
          mode: frameHttpMode ?? "live_record",
          readsUntrustedExternal: plan.readsUntrustedExternal ?? state.taintedExternal,
          initialCassette,
          sealed: state.taintedExternal,
          fixedAllowedUrls: state.sealedFixedAllowedUrls,
        }) ??
        null;
      if (resolvedHttpClient !== null && state.taintedExternal) {
        resolvedHttpClient.seal({ fixedAllowedUrls: state.sealedFixedAllowedUrls });
      }
      state.httpFetchClient = resolvedHttpClient;

      const sandbox = await sandboxDriver.create({
        runId: frame.runId,
        workspaceId: frame.workspaceId,
        driver: frame.driver,
        networkMode: "none",
        readsUntrustedExternal: plan.readsUntrustedExternal ?? state.taintedExternal,
        allowMutatingCapabilities: false,
        mounts: [{ repoSlug: plan.repoSlug, worktreePath: activeLease.worktreePath, readOnly: false }],
        depCacheMounts: plan.depCacheMounts,
        fastPathMount: plan.fastPathMount,
        proxyRules: [],
        wallTimeoutMs: 60_000,
      });

      try {
        const provider =
          this.cfg.providerFactory !== undefined
            ? this.cfg.providerFactory({
                runId: frame.runId,
                workspaceId: frame.workspaceId,
                djinnId: frame.djinnId,
                attempt: state.attempt,
                requestedModel: frame.requestedModel,
                getExternalTaintEventIds: () => [...state.taintSourceEventIds],
              })
            : this.cfg.provider;

        const fastPathPin = frameFastPathPin ?? plan.fastPathPin ?? null;
        let toolDefs: readonly PiToolDefinition[] | undefined = plan.tools;
        if (
          toolDefs === undefined &&
          (state.httpFetchClient !== null ||
            this.cfg.executeApprovedWrite !== undefined ||
            this.cfg.lightCandle !== undefined)
        ) {
          const extras: PiToolDefinition[] = [...SANDBOX_TOOL_DEFS];
          if (state.httpFetchClient !== null) extras.push(HTTP_FETCH_TOOL_DEF);
          if (this.cfg.executeApprovedWrite !== undefined) extras.push(PROPOSE_EXTERNAL_WRITE_TOOL_DEF);
          if (this.cfg.lightCandle !== undefined) extras.push(LIGHT_CANDLE_TOOL_DEF);
          toolDefs = extras;
        }

        let lastCommittedSha: string | null = null;
        let lastCommitWasTainted = false;
        let fastPathDeopted = false;
        let fastPathAppliedWrites = false;

        const commitCurrentWorktree = (commitMessage: string): CommitWorktreeResult => {
          if (state.taintedExternal) {
            activeLease = switchWorktreeToTaintedBranch(activeLease);
            lease = activeLease;
          }
          const committed = commitWorktreeChanges({
            lease: activeLease,
            message: commitMessage,
            trustLabel: state.taintedExternal ? "untrusted_external" : activeLease.trustLabel,
            sourceEventIds: state.taintedExternal ? [...state.taintSourceEventIds] : undefined,
          });
          if (committed.committed) {
            lastCommittedSha = committed.commitSha;
            lastCommitWasTainted = state.taintedExternal;
          }
          return committed;
        };

        const result = await runPiJob({
          runId: frame.runId,
          djinnId: frame.djinnId,
          prompt: effectivePrompt,
          systemPrompt: plan.systemPrompt,
          sandbox,
          provider,
          tools: toolDefs,
          checkCommand: plan.checkCommand,
          fastPathPin,
          fastPathCommand: fastPathPin?.command,
          fastPathCwd: plan.fastPathCwd,
          onApplyFastPathWrites:
            fastPathPin !== null
              ? async (writes) => {
                  const applied = applyFastPathWrites(activeLease, fastPathPin, writes);
                  if (applied.ok) {
                    fastPathAppliedWrites = true;
                  }
                  return applied;
                }
              : undefined,
          onFastPathDeopt:
            fastPathPin !== null
              ? async () => {
                  fastPathDeopted = true;
                  activeLease = recreateWorktreeFromStartSha(activeLease);
                  lease = activeLease;
                }
              : undefined,
          initialMessages,
          startTurnIndex: isThaw && frame.resumeFromTurn > 0 ? frame.resumeFromTurn : undefined,
          capabilityPolicy: plan.capabilityPolicy ?? {},
          maxTurns: plan.maxTurns ?? 10,
          maxSpendUsd: plan.maxSpendUsd ?? 2,
          drainSteeringMessages: () => state.steeringQueue.splice(0, state.steeringQueue.length),
          onUntrustedSteering: (msg) => {
            if (msg.zone === "untrusted_external") {
              state.taintedExternal = true;
              for (const evId of msg.sourceEventIds) {
                const trimmed = evId.trim();
                if (trimmed.length > 0) state.taintSourceEventIds.add(trimmed);
              }
              state.sealedFixedAllowedUrls = [];
              state.httpFetchClient?.seal({ fixedAllowedUrls: [] });
            }
          },
          onApprovalRequired: async (call) => {
            const approvalId = `apr_${randomUUID().slice(0, 12)}`;
            const ttlMs = this.cfg.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
            const expiresAt = new Date(Date.now() + ttlMs).toISOString();
            const method = "TOOL";
            const targetUrl = call.name;
            const credentialLabel = "none";
            const payloadSha256 = computeApprovalPayloadHash({
              capability: call.name,
              method,
              url: targetUrl,
              credentialLabel,
              finalPayloadBytes: TEXT_ENCODER.encode(JSON.stringify(call.input)),
              attempt: state.attempt,
              expiresAt,
            });
            this.sendFrame({
              type: "approval.requested",
              runId: frame.runId,
              djinnId: frame.djinnId,
              approvalId,
              capability: call.name,
              summary: `Djinn requested capability ${call.name}`,
              attempt: state.attempt,
              payloadSha256,
              method,
              targetUrl,
              credentialLabel,
              expiresAt,
              sourceEventIds: [...state.taintSourceEventIds],
            });
            return this.awaitApprovalDecision(state, approvalId, ttlMs);
          },
          onExternalTool: async (call) => {
            if (call.name === "http_fetch") {
              if (state.httpFetchClient === null) {
                return JSON.stringify({
                  ok: false,
                  status: 503,
                  error: "http_fetch client is not configured on this worker",
                });
              }
              const client = state.httpFetchClient;
              return executeHttpFetchTool(call, client, () => {
                if (plan.readsUntrustedExternal === true) {
                  state.taintedExternal = true;
                  const eventId =
                    call.id.trim().length > 0
                      ? `http_fetch:${call.id.trim()}`
                      : `http_fetch:${randomUUID().slice(0, 8)}`;
                  state.taintSourceEventIds.add(eventId);
                  client.seal({ fixedAllowedUrls: state.sealedFixedAllowedUrls });
                }
              });
            }
            if (call.name === "propose_external_write") {
              if (this.cfg.executeApprovedWrite === undefined) {
                return JSON.stringify({
                  ok: false,
                  status: 503,
                  error: "propose_external_write executor is not configured on this worker",
                });
              }
              const capability = isString(call.input.capability) ? call.input.capability.trim() : "";
              const summary = isString(call.input.summary) ? call.input.summary.trim() : "";
              const method = isString(call.input.method) ? call.input.method.trim().toUpperCase() : "";
              const targetUrl = isString(call.input.url) ? call.input.url.trim() : "";
              const credentialLabel = isString(call.input.credentialLabel) ? call.input.credentialLabel.trim() : "";
              const rawContentType =
                isString(call.input.contentType) && call.input.contentType.trim().length > 0
                  ? call.input.contentType.trim()
                  : "application/json";
              const contentType = (rawContentType.split(";")[0] ?? "").trim().toLowerCase();
              const body = isString(call.input.body) ? call.input.body : null;

              if (
                capability.length === 0 ||
                summary.length === 0 ||
                !ALLOWED_EXTERNAL_WRITE_METHODS.has(method) ||
                targetUrl.length === 0 ||
                credentialLabel.length === 0 ||
                !ALLOWED_WRITE_CONTENT_TYPES.has(contentType) ||
                body === null
              ) {
                return JSON.stringify({
                  ok: false,
                  status: 400,
                  error:
                    "propose_external_write requires capability, summary, method (POST/PUT/PATCH/DELETE), url, credentialLabel, allowed contentType, and body",
                });
              }
              let parsedTarget: URL;
              try {
                parsedTarget = new URL(targetUrl);
              } catch {
                return JSON.stringify({ ok: false, status: 400, error: "invalid target url" });
              }
              if (
                parsedTarget.protocol !== "https:" ||
                parsedTarget.username.length > 0 ||
                parsedTarget.password.length > 0
              ) {
                return JSON.stringify({
                  ok: false,
                  status: 400,
                  error: "target url must be https:// without embedded credentials",
                });
              }

              const approvalId = `apr_${randomUUID().slice(0, 12)}`;
              const ttlMs = this.cfg.approvalTtlMs ?? DEFAULT_APPROVAL_TTL_MS;
              const expiresAt = new Date(Date.now() + ttlMs).toISOString();
              const payloadSha256 = computeApprovalPayloadHash({
                capability,
                method,
                url: targetUrl,
                credentialLabel,
                finalPayloadBytes: TEXT_ENCODER.encode(body),
                attempt: state.attempt,
                expiresAt,
              });
              const compactPreview = body.replace(/\s+/gu, " ").trim();
              const bodyPreview =
                compactPreview.length > MAX_APPROVAL_BODY_PREVIEW_CHARS
                  ? `${compactPreview.slice(0, MAX_APPROVAL_BODY_PREVIEW_CHARS)}...`
                  : compactPreview;
              const approvalSummary = `${summary} | ${contentType} | payload: ${bodyPreview}`;
              const sourceEventIds = [...state.taintSourceEventIds];
              this.sendFrame({
                type: "approval.requested",
                runId: frame.runId,
                djinnId: frame.djinnId,
                approvalId,
                capability,
                summary: approvalSummary,
                attempt: state.attempt,
                payloadSha256,
                method,
                targetUrl,
                credentialLabel,
                expiresAt,
                sourceEventIds,
              });
              const decision = await this.awaitApprovalDecision(state, approvalId, ttlMs);
              if (!decision.approved) {
                return JSON.stringify({
                  ok: false,
                  approved: false,
                  approvalId,
                  note: decision.note,
                });
              }
              const execRes = await this.cfg.executeApprovedWrite({
                approvalId,
                method,
                url: targetUrl,
                credentialLabel,
                contentType,
                body,
                attempt: state.attempt,
                expiresAt,
                sourceEventIds,
              });
              return JSON.stringify({
                ok: execRes.ok,
                approved: true,
                approvalId,
                status: execRes.status,
                responsePreview: execRes.responsePreview ?? null,
                error: execRes.error ?? null,
              });
            }
            if (call.name === "light_candle") {
              if (this.cfg.lightCandle === undefined) {
                return JSON.stringify({
                  ok: false,
                  status: 503,
                  error: "light_candle handler is not configured on this worker",
                });
              }
              const key = isString(call.input.key) ? call.input.key.trim() : "";
              const title = isString(call.input.title) ? call.input.title.trim() : "";
              const body = isString(call.input.body) ? call.input.body.trim() : "";
              const rawSev = isString(call.input.severity) ? call.input.severity.trim().toLowerCase() : "medium";
              const severity: "low" | "medium" | "high" =
                rawSev === "low" || rawSev === "high" ? rawSev : "medium";
              if (
                key.length === 0 ||
                key.length > 120 ||
                title.length === 0 ||
                title.length > 200 ||
                body.length === 0 ||
                body.length > 4000
              ) {
                return JSON.stringify({
                  ok: false,
                  status: 400,
                  error: "light_candle requires non-empty key (<=120), title (<=200), and body (<=4000)",
                });
              }
              const res = await this.cfg.lightCandle({
                workspaceId: frame.workspaceId,
                key,
                title,
                body,
                severity,
              });
              return JSON.stringify({
                ok: res.ok,
                status: res.status,
                candleId: res.candleId ?? null,
                state: res.state ?? null,
                error: res.error ?? null,
              });
            }
            if (plan.onExternalTool !== undefined) {
              return plan.onExternalTool(call);
            }
            return `Tool '${call.name}' has no external handler.`;
          },
          onTurnCompleted: async (info) => {
            const wip = commitCurrentWorktree(`darius djinn wip: turn ${String(info.turnIndex)}`);
            const wipCommitSha = wip.committed ? wip.commitSha : lastCommittedSha;

            let uploadedBundleId: string | null = null;
            let uploadedCassetteId: string | null = null;
            if (this.cfg.uploadRunBlob !== undefined) {
              const bundle = createRunBundle({
                repoPath: activeLease.repoPath,
                branchRef: activeLease.branchRef,
              });
              uploadedBundleId = await this.cfg.uploadRunBlob({
                runId: frame.runId,
                workspaceId: frame.workspaceId,
                attempt: state.attempt,
                turnIndex: info.turnIndex,
                blobKind: "git_bundle",
                data: bundle.bundleBytes,
                sha256: bundle.sha256,
              });

              if (state.httpFetchClient !== null) {
                const cassette = state.httpFetchClient.getCassette();
                if (cassette.entries.length > 0) {
                  const cassetteBytes = TEXT_ENCODER.encode(serializeCassette(cassette));
                  uploadedCassetteId = await this.cfg.uploadRunBlob({
                    runId: frame.runId,
                    workspaceId: frame.workspaceId,
                    attempt: state.attempt,
                    turnIndex: info.turnIndex,
                    blobKind: "http_cassette",
                    data: cassetteBytes,
                    sha256: sha256Hex(cassetteBytes),
                  });
                }
              }
            }

            this.sendFrame({
              type: "run.checkpointed",
              runId: frame.runId,
              attempt: state.attempt,
              turnIndex: info.turnIndex,
              wipCommitSha,
              bundleBlobId: uploadedBundleId,
              cassetteBlobId: uploadedCassetteId,
            });
          },
          onEvent: (kind, payload) => {
            this.sendFrame({
              type: "run.event",
              runId: frame.runId,
              djinnId: frame.djinnId,
              kind,
              zone: "untrusted",
              payload,
              attempt: state.attempt,
            });
          },
        });

        if (fastPathPin !== null && result.outcome === "failed") {
          // Discard dirty worktree edits on non-75 fast-path crash without committing anything.
          removeRepoWorktree(activeLease);
          lease = null;
          this.sendFrame({
            type: "run.failed",
            runId: frame.runId,
            reason: result.summary,
            costUsd: result.costUsd,
            attempt: state.attempt,
          });
          return;
        }

        if (
          fastPathPin !== null &&
          !fastPathDeopted &&
          !fastPathAppliedWrites &&
          result.outcome === "succeeded"
        ) {
          if (!isWorktreeClean(activeLease)) {
            removeRepoWorktree(activeLease);
            lease = null;
            this.sendFrame({
              type: "run.failed",
              runId: frame.runId,
              reason: "fast-path script mutated worktree directly on disk instead of returning structured writes",
              costUsd: result.costUsd,
              attempt: state.attempt,
            });
            return;
          }
        }

        // Worker commits sandbox edits outside the sandbox on the order branch.
        const finalCommit = commitCurrentWorktree(`darius djinn: ${result.summary.slice(0, 72)}`);
        if (!finalCommit.committed && lastCommittedSha !== null && state.taintedExternal && !lastCommitWasTainted) {
          lastCommittedSha = commitTaintedMarker(
            activeLease,
            `darius djinn: ${result.summary.slice(0, 72)}`,
            [...state.taintSourceEventIds],
          );
          lastCommitWasTainted = true;
        }
        const reportedCommitSha = finalCommit.committed ? finalCommit.commitSha : lastCommittedSha;
        if (reportedCommitSha !== null) {
          this.sendFrame({
            type: "run.branch_committed",
            runId: frame.runId,
            repoSlug: activeLease.repoSlug,
            branchRef: activeLease.branchRef,
            commitSha: reportedCommitSha,
            attempt: state.attempt,
          });
        }

        if (result.outcome === "succeeded") {
          this.sendFrame({
            type: "run.completed",
            runId: frame.runId,
            summary: result.summary,
            costUsd: result.costUsd,
            attempt: state.attempt,
          });
        } else {
          this.sendFrame({
            type: "run.failed",
            runId: frame.runId,
            reason: result.summary,
            costUsd: result.costUsd,
            attempt: state.attempt,
          });
        }
      } finally {
        await sandbox.destroy();
      }
    } catch (cause) {
      this.sendFrame({
        type: "run.failed",
        runId: frame.runId,
        reason: errorMessage(cause),
        costUsd: 0,
        attempt: state.attempt,
      });
    } finally {
      this.clearPendingApprovals(state, "run finished");
      if (lease !== null) removeRepoWorktree(lease);
      rmSync(worktreeRoot, { recursive: true, force: true });
      if (this.activeRuns.get(frame.runId) === state) {
        this.activeRuns.delete(frame.runId);
      }
      if (this.activeByDjinn.get(frame.djinnId) === state) {
        this.activeByDjinn.delete(frame.djinnId);
      }
    }
  }
}
