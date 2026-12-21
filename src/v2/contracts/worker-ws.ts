/**
 * Worker-to-Control-Plane WebSocket protocol contract.
 * Workers connect outbound over the tailnet with 25-second heartbeats and
 * idempotency keys for reconnect and resume across Control Plane deploys.
 */

import type { JsonValue } from "../../core/model.ts";
import type { IsolationDriver, TrustLabel, TrustZone } from "./events.ts";
import { isTrustLabel, isTrustZone } from "./events.ts";
import type { JsonRecord, ParseResult } from "./json.ts";
import { err, isBoolean, isFiniteNumber, isJsonRecord, isNonEmptyString, isString, ok, parseJsonRecord, readStringArray } from "./json.ts";
import type { FastPathPin } from "./sandbox.ts";

export const WS_PROTOCOL_VERSION = 1;
export const WS_HEARTBEAT_INTERVAL_MS = 25_000;

export type DispatchHttpFetchMode = "live_record" | "strict_replay" | "fork_shared";

export type WorkerToControlFrame =
  | {
      readonly type: "worker.hello";
      readonly protocolVersion: number;
      readonly workerId: string;
      readonly drivers: readonly IsolationDriver[];
      readonly repos?: readonly string[];
    }
  | {
      readonly type: "worker.heartbeat";
      readonly workerId: string;
      readonly activeRunIds: readonly string[];
      readonly sentAt: string;
    }
  | {
      readonly type: "run.event";
      readonly runId: string;
      readonly djinnId: string;
      readonly kind: string;
      readonly zone: TrustZone;
      readonly payload: JsonRecord;
      readonly attempt?: number;
    }
  | {
      readonly type: "run.branch_committed";
      readonly runId: string;
      readonly repoSlug: string;
      readonly branchRef: string;
      readonly commitSha: string;
      readonly attempt?: number;
    }
  | {
      readonly type: "run.checkpointed";
      readonly runId: string;
      readonly attempt: number;
      readonly turnIndex: number;
      readonly wipCommitSha: string | null;
      readonly bundleBlobId: string | null;
      readonly cassetteBlobId: string | null;
    }
  | {
      readonly type: "run.completed";
      readonly runId: string;
      readonly summary: string;
      readonly costUsd: number;
      readonly attempt?: number;
    }
  | {
      readonly type: "run.failed";
      readonly runId: string;
      readonly reason: string;
      readonly costUsd: number;
      readonly attempt?: number;
    }
  | {
      readonly type: "approval.requested";
      readonly runId: string;
      readonly djinnId: string;
      readonly approvalId: string;
      readonly capability: string;
      readonly summary: string;
      readonly attempt?: number;
      readonly payloadSha256?: string;
      readonly method?: string;
      readonly targetUrl?: string;
      readonly credentialLabel?: string;
      readonly expiresAt?: string;
      readonly sourceEventIds?: readonly string[];
    };

export interface JobDispatchFrame {
  readonly type: "job.dispatch";
  readonly runId: string;
  readonly djinnId: string;
  readonly workspaceId: string;
  readonly idempotencyKey: string;
  readonly driver: IsolationDriver;
  readonly branchRef: string | null;
  readonly attempt?: number;
  readonly runStartSha?: string | null;
  readonly pinnedImageDigest?: string | null;
  readonly fastPathPin?: FastPathPin | null;
  readonly bundleBlobId?: string | null;
  readonly cassetteBlobId?: string | null;
  readonly httpFetchMode?: DispatchHttpFetchMode;
  readonly trustLabel?: TrustLabel;
  readonly repoSlug?: string;
  readonly prompt?: string;
  readonly checkCommand?: readonly string[];
  readonly requestedModel?: string | null;
  readonly skillPath?: string | null;
  readonly readsUntrustedExt?: boolean;
  readonly fixedAllowedUrls?: readonly string[];
}

interface MutableJobDispatchFrame {
  type: "job.dispatch";
  runId: string;
  djinnId: string;
  workspaceId: string;
  idempotencyKey: string;
  driver: IsolationDriver;
  branchRef: string | null;
  attempt?: number;
  runStartSha?: string | null;
  pinnedImageDigest?: string | null;
  fastPathPin?: FastPathPin | null;
  bundleBlobId?: string | null;
  cassetteBlobId?: string | null;
  httpFetchMode?: DispatchHttpFetchMode;
  trustLabel?: TrustLabel;
  repoSlug?: string;
  prompt?: string;
  checkCommand?: readonly string[];
  requestedModel?: string | null;
  skillPath?: string | null;
  readsUntrustedExt?: boolean;
  fixedAllowedUrls?: readonly string[];
}

/** Build a validated `job.dispatch` frame omitting unset optional fields cleanly. */
export function buildJobDispatchFrame(input: {
  readonly runId: string;
  readonly djinnId: string;
  readonly workspaceId: string;
  readonly idempotencyKey: string;
  readonly driver: IsolationDriver;
  readonly branchRef: string | null;
  readonly attempt?: number;
  readonly runStartSha?: string | null;
  readonly pinnedImageDigest?: string | null;
  readonly fastPathPin?: FastPathPin | null;
  readonly bundleBlobId?: string | null;
  readonly cassetteBlobId?: string | null;
  readonly httpFetchMode?: DispatchHttpFetchMode;
  readonly trustLabel?: TrustLabel;
  readonly repoSlug?: string;
  readonly prompt?: string;
  readonly checkCommand?: readonly string[];
  readonly requestedModel?: string | null;
  readonly skillPath?: string | null;
  readonly readsUntrustedExt?: boolean;
  readonly fixedAllowedUrls?: readonly string[];
}): JobDispatchFrame {
  const frame: MutableJobDispatchFrame = {
    type: "job.dispatch",
    runId: input.runId,
    djinnId: input.djinnId,
    workspaceId: input.workspaceId,
    idempotencyKey: input.idempotencyKey,
    driver: input.driver,
    branchRef: input.branchRef,
  };
  if (input.attempt !== undefined) frame.attempt = input.attempt;
  if (input.runStartSha !== undefined) frame.runStartSha = input.runStartSha;
  if (input.pinnedImageDigest !== undefined) frame.pinnedImageDigest = input.pinnedImageDigest;
  if (input.fastPathPin !== undefined) frame.fastPathPin = input.fastPathPin;
  if (input.bundleBlobId !== undefined) frame.bundleBlobId = input.bundleBlobId;
  if (input.cassetteBlobId !== undefined) frame.cassetteBlobId = input.cassetteBlobId;
  if (input.httpFetchMode !== undefined) frame.httpFetchMode = input.httpFetchMode;
  if (input.trustLabel !== undefined) frame.trustLabel = input.trustLabel;
  if (input.repoSlug !== undefined) frame.repoSlug = input.repoSlug;
  if (input.prompt !== undefined) frame.prompt = input.prompt;
  if (input.checkCommand !== undefined) frame.checkCommand = input.checkCommand;
  if (input.requestedModel !== undefined) frame.requestedModel = input.requestedModel;
  if (input.skillPath !== undefined) frame.skillPath = input.skillPath;
  if (input.readsUntrustedExt !== undefined) frame.readsUntrustedExt = input.readsUntrustedExt;
  if (input.fixedAllowedUrls !== undefined && input.fixedAllowedUrls.length > 0) {
    frame.fixedAllowedUrls = [...input.fixedAllowedUrls];
  }
  return frame;
}

export interface JobThawFrame {
  readonly type: "job.thaw";
  readonly runId: string;
  readonly djinnId: string;
  readonly workspaceId: string;
  readonly attempt: number;
  readonly driver: IsolationDriver;
  readonly branchRef: string | null;
  readonly runStartSha: string | null;
  readonly pinnedImageDigest: string | null;
  readonly bundleBlobId: string | null;
  readonly cassetteBlobId: string | null;
  readonly resumeFromTurn: number;
  readonly trustLabel?: TrustLabel;
  readonly taintSourceEventIds?: readonly string[];
  readonly repoSlug?: string;
  readonly prompt?: string;
  readonly checkCommand?: readonly string[];
  readonly requestedModel?: string | null;
  readonly skillPath?: string | null;
  readonly readsUntrustedExt?: boolean;
  readonly fixedAllowedUrls?: readonly string[];
}

interface MutableJobThawFrame {
  type: "job.thaw";
  runId: string;
  djinnId: string;
  workspaceId: string;
  attempt: number;
  driver: IsolationDriver;
  branchRef: string | null;
  runStartSha: string | null;
  pinnedImageDigest: string | null;
  bundleBlobId: string | null;
  cassetteBlobId: string | null;
  resumeFromTurn: number;
  trustLabel?: TrustLabel;
  taintSourceEventIds?: readonly string[];
  repoSlug?: string;
  prompt?: string;
  checkCommand?: readonly string[];
  requestedModel?: string | null;
  skillPath?: string | null;
  readsUntrustedExt?: boolean;
  fixedAllowedUrls?: readonly string[];
}

export type ControlToWorkerFrame =
  | {
      readonly type: "control.welcome";
      readonly protocolVersion: number;
      readonly heartbeatIntervalMs: number;
    }
  | {
      readonly type: "control.pong";
      readonly receivedAt: string;
    }
  | JobDispatchFrame
  | JobThawFrame
  | {
      readonly type: "job.cancel";
      readonly runId: string;
      readonly reason: string;
    }
  | {
      readonly type: "taint.sealed";
      readonly runId: string;
      readonly attempt: number;
      readonly trustLabel: "untrusted_external";
      readonly fixedAllowedUrls: readonly string[];
      readonly sourceEventIds: readonly string[];
    }
  | {
      readonly type: "djinn.mailbox_deliver";
      readonly djinnId: string;
      readonly messageId: string;
      readonly zone: TrustZone;
      readonly trustLabel?: TrustLabel;
      readonly body: string;
      readonly branchRef: string | null;
    }
  | {
      readonly type: "approval.resolved";
      readonly approvalId: string;
      readonly decision: "approved" | "denied";
      readonly note: string | null;
    };

function parseDrivers(record: JsonRecord): readonly IsolationDriver[] | null {
  const raw = readStringArray(record.drivers);
  if (raw === null || raw.length === 0) return null;
  const out: IsolationDriver[] = [];
  for (const item of raw) {
    if (item !== "container" && item !== "microvm") return null;
    out.push(item);
  }
  return out;
}

function parseOptionalAttempt(value: JsonValue | undefined): ParseResult<number | undefined> {
  if (value === undefined) return ok(undefined);
  if (!isFiniteNumber(value) || !Number.isInteger(value) || value < 1) {
    return err("attempt must be a positive integer when provided");
  }
  return ok(value);
}

function parseRequiredAttempt(value: JsonValue | undefined): ParseResult<number> {
  if (!isFiniteNumber(value) || !Number.isInteger(value) || value < 1) {
    return err("attempt must be a positive integer");
  }
  return ok(value);
}

function parseOptionalNullableNonEmpty(
  value: JsonValue | undefined,
  field: string,
): ParseResult<string | null | undefined> {
  if (value === undefined) return ok(undefined);
  if (value === null) return ok(null);
  if (!isNonEmptyString(value)) return err(`${field} must be a non-empty string or null when provided`);
  return ok(value);
}

function parseNullableNonEmpty(value: JsonValue | undefined, field: string): ParseResult<string | null> {
  if (value === undefined || value === null) return ok(null);
  if (!isNonEmptyString(value)) return err(`${field} must be a non-empty string or null`);
  return ok(value);
}

function parseOptionalFastPathPin(value: JsonValue | undefined): ParseResult<FastPathPin | null | undefined> {
  if (value === undefined) return ok(undefined);
  if (value === null) return ok(null);
  if (!isJsonRecord(value)) return err("fastPathPin must be an object or null when provided");
  if (!isNonEmptyString(value.blobSha)) return err("fastPathPin.blobSha must be non-empty");
  if (!isNonEmptyString(value.imageDigest)) return err("fastPathPin.imageDigest must be non-empty");
  const command = readStringArray(value.command);
  if (command === null || command.length === 0) return err("fastPathPin.command must be a non-empty string array");
  if (!isString(value.policyJson)) return err("fastPathPin.policyJson must be a string");
  if (!isNonEmptyString(value.trustedEventId)) return err("fastPathPin.trustedEventId must be non-empty");
  return ok({
    blobSha: value.blobSha,
    imageDigest: value.imageDigest,
    command,
    policyJson: value.policyJson,
    trustedEventId: value.trustedEventId,
  });
}

function parseOptionalHttpFetchMode(
  value: JsonValue | undefined,
): ParseResult<DispatchHttpFetchMode | undefined> {
  if (value === undefined) return ok(undefined);
  if (value !== "live_record" && value !== "strict_replay" && value !== "fork_shared") {
    return err("httpFetchMode must be 'live_record', 'strict_replay', or 'fork_shared'");
  }
  return ok(value);
}

function parseOptionalTrustLabel(value: JsonValue | undefined): ParseResult<TrustLabel | undefined> {
  if (value === undefined) return ok(undefined);
  if (!isString(value) || !isTrustLabel(value)) {
    return err("trustLabel must be 'trusted', 'untrusted_internal', or 'untrusted_external'");
  }
  return ok(value);
}

interface MutableApprovalRequestedFrame {
  type: "approval.requested";
  runId: string;
  djinnId: string;
  approvalId: string;
  capability: string;
  summary: string;
  attempt?: number;
  payloadSha256?: string;
  method?: string;
  targetUrl?: string;
  credentialLabel?: string;
  expiresAt?: string;
  sourceEventIds?: readonly string[];
}

interface MutableRunEventFrame {
  type: "run.event";
  runId: string;
  djinnId: string;
  kind: string;
  zone: TrustZone;
  payload: JsonRecord;
  attempt?: number;
}

interface MutableRunBranchCommittedFrame {
  type: "run.branch_committed";
  runId: string;
  repoSlug: string;
  branchRef: string;
  commitSha: string;
  attempt?: number;
}

interface MutableRunCompletedFrame {
  type: "run.completed";
  runId: string;
  summary: string;
  costUsd: number;
  attempt?: number;
}

interface MutableRunFailedFrame {
  type: "run.failed";
  runId: string;
  reason: string;
  costUsd: number;
  attempt?: number;
}

function parseApprovalRequestedFrame(rec: JsonRecord): ParseResult<WorkerToControlFrame> {
  if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
  if (!isNonEmptyString(rec.djinnId)) return err("djinnId must be non-empty");
  if (!isNonEmptyString(rec.approvalId)) return err("approvalId must be non-empty");
  if (!isNonEmptyString(rec.capability)) return err("capability must be non-empty");
  if (!isNonEmptyString(rec.summary)) return err("summary must be non-empty");

  const attempt = parseOptionalAttempt(rec.attempt);
  if (!attempt.ok) return attempt;
  if (rec.payloadSha256 !== undefined && !isNonEmptyString(rec.payloadSha256)) {
    return err("payloadSha256 must be non-empty when provided");
  }
  if (rec.method !== undefined && !isNonEmptyString(rec.method)) {
    return err("method must be non-empty when provided");
  }
  if (rec.targetUrl !== undefined && !isNonEmptyString(rec.targetUrl)) {
    return err("targetUrl must be non-empty when provided");
  }
  if (rec.credentialLabel !== undefined && !isNonEmptyString(rec.credentialLabel)) {
    return err("credentialLabel must be non-empty when provided");
  }
  if (rec.expiresAt !== undefined && !isNonEmptyString(rec.expiresAt)) {
    return err("expiresAt must be non-empty when provided");
  }
  const sourceEventIds = rec.sourceEventIds === undefined ? undefined : readStringArray(rec.sourceEventIds);
  if (rec.sourceEventIds !== undefined && sourceEventIds === null) {
    return err("sourceEventIds must be a string array when provided");
  }

  const out: MutableApprovalRequestedFrame = {
    type: "approval.requested",
    runId: rec.runId,
    djinnId: rec.djinnId,
    approvalId: rec.approvalId,
    capability: rec.capability,
    summary: rec.summary,
  };
  if (attempt.value !== undefined) out.attempt = attempt.value;
  if (rec.payloadSha256 !== undefined) out.payloadSha256 = rec.payloadSha256;
  if (rec.method !== undefined) out.method = rec.method;
  if (rec.targetUrl !== undefined) out.targetUrl = rec.targetUrl;
  if (rec.credentialLabel !== undefined) out.credentialLabel = rec.credentialLabel;
  if (rec.expiresAt !== undefined) out.expiresAt = rec.expiresAt;
  if (sourceEventIds !== undefined && sourceEventIds !== null) out.sourceEventIds = sourceEventIds;
  return ok(out);
}

const MAX_WORKER_REPOS = 200;
const MAX_WORKER_REPO_NAME_LEN = 128;

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Sanitize and bound worker-advertised repo slugs on `worker.hello`. */
export function sanitizeWorkerRepos(raw: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_WORKER_REPOS) break;
    const trimmed = entry.trim();
    if (trimmed.length === 0 || trimmed.length > MAX_WORKER_REPO_NAME_LEN) continue;
    if (trimmed.includes("/") || trimmed.includes("\\") || trimmed.includes("..")) continue;
    if (hasControlChar(trimmed)) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/** Parse and validate a Worker-to-Control-Plane WebSocket frame from JSON text. */
export function parseWorkerFrameJson(raw: string): ParseResult<WorkerToControlFrame> {
  const parsed = parseJsonRecord(raw);
  if (!parsed.ok) return parsed;
  const rec = parsed.value;
  if (!isString(rec.type)) return err("frame type must be a string");

  switch (rec.type) {
    case "worker.hello": {
      if (!isFiniteNumber(rec.protocolVersion) || rec.protocolVersion !== WS_PROTOCOL_VERSION) {
        return err(`unsupported protocolVersion, expected ${String(WS_PROTOCOL_VERSION)}`);
      }
      if (!isNonEmptyString(rec.workerId)) return err("workerId must be non-empty");
      const drivers = parseDrivers(rec);
      if (drivers === null) return err("drivers must be a non-empty list of 'container' or 'microvm'");
      const rawRepos = rec.repos === undefined ? [] : readStringArray(rec.repos);
      if (rawRepos === null) return err("repos must be a string array when provided");
      const repos = sanitizeWorkerRepos(rawRepos);
      return ok({
        type: "worker.hello",
        protocolVersion: rec.protocolVersion,
        workerId: rec.workerId,
        drivers,
        repos,
      });
    }
    case "worker.heartbeat": {
      if (!isNonEmptyString(rec.workerId)) return err("workerId must be non-empty");
      const activeRunIds = readStringArray(rec.activeRunIds);
      if (activeRunIds === null) return err("activeRunIds must be a string array");
      if (!isNonEmptyString(rec.sentAt)) return err("sentAt must be non-empty");
      return ok({ type: "worker.heartbeat", workerId: rec.workerId, activeRunIds, sentAt: rec.sentAt });
    }
    case "run.event": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.djinnId)) return err("djinnId must be non-empty");
      if (!isNonEmptyString(rec.kind)) return err("kind must be non-empty");
      if (!isString(rec.zone) || !isTrustZone(rec.zone)) return err("zone must be 'trusted' or 'untrusted'");
      if (!isJsonRecord(rec.payload)) return err("payload must be an object");
      const attempt = parseOptionalAttempt(rec.attempt);
      if (!attempt.ok) return attempt;
      const out: MutableRunEventFrame = {
        type: "run.event",
        runId: rec.runId,
        djinnId: rec.djinnId,
        kind: rec.kind,
        zone: rec.zone,
        payload: rec.payload,
      };
      if (attempt.value !== undefined) out.attempt = attempt.value;
      return ok(out);
    }
    case "run.branch_committed": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.repoSlug)) return err("repoSlug must be non-empty");
      if (!isNonEmptyString(rec.branchRef)) return err("branchRef must be non-empty");
      if (!isNonEmptyString(rec.commitSha)) return err("commitSha must be non-empty");
      const attempt = parseOptionalAttempt(rec.attempt);
      if (!attempt.ok) return attempt;
      const out: MutableRunBranchCommittedFrame = {
        type: "run.branch_committed",
        runId: rec.runId,
        repoSlug: rec.repoSlug,
        branchRef: rec.branchRef,
        commitSha: rec.commitSha,
      };
      if (attempt.value !== undefined) out.attempt = attempt.value;
      return ok(out);
    }
    case "run.checkpointed": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      const attempt = parseRequiredAttempt(rec.attempt);
      if (!attempt.ok) return attempt;
      if (!isFiniteNumber(rec.turnIndex) || !Number.isInteger(rec.turnIndex) || rec.turnIndex < 0) {
        return err("turnIndex must be a non-negative integer");
      }
      const wipCommitSha = parseNullableNonEmpty(rec.wipCommitSha, "wipCommitSha");
      if (!wipCommitSha.ok) return wipCommitSha;
      const bundleBlobId = parseNullableNonEmpty(rec.bundleBlobId, "bundleBlobId");
      if (!bundleBlobId.ok) return bundleBlobId;
      const cassetteBlobId = parseNullableNonEmpty(rec.cassetteBlobId, "cassetteBlobId");
      if (!cassetteBlobId.ok) return cassetteBlobId;
      return ok({
        type: "run.checkpointed",
        runId: rec.runId,
        attempt: attempt.value,
        turnIndex: rec.turnIndex,
        wipCommitSha: wipCommitSha.value,
        bundleBlobId: bundleBlobId.value,
        cassetteBlobId: cassetteBlobId.value,
      });
    }
    case "run.completed": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isString(rec.summary)) return err("summary must be a string");
      if (!isFiniteNumber(rec.costUsd) || rec.costUsd < 0) return err("costUsd must be a non-negative number");
      const attempt = parseOptionalAttempt(rec.attempt);
      if (!attempt.ok) return attempt;
      const out: MutableRunCompletedFrame = {
        type: "run.completed",
        runId: rec.runId,
        summary: rec.summary,
        costUsd: rec.costUsd,
      };
      if (attempt.value !== undefined) out.attempt = attempt.value;
      return ok(out);
    }
    case "run.failed": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.reason)) return err("reason must be non-empty");
      if (!isFiniteNumber(rec.costUsd) || rec.costUsd < 0) return err("costUsd must be a non-negative number");
      const attempt = parseOptionalAttempt(rec.attempt);
      if (!attempt.ok) return attempt;
      const out: MutableRunFailedFrame = {
        type: "run.failed",
        runId: rec.runId,
        reason: rec.reason,
        costUsd: rec.costUsd,
      };
      if (attempt.value !== undefined) out.attempt = attempt.value;
      return ok(out);
    }
    case "approval.requested":
      return parseApprovalRequestedFrame(rec);
    default:
      return err(`unknown worker frame type: ${rec.type}`);
  }
}

function parseJobDispatchFrame(rec: JsonRecord): ParseResult<JobDispatchFrame> {
  if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
  if (!isNonEmptyString(rec.djinnId)) return err("djinnId must be non-empty");
  if (!isNonEmptyString(rec.workspaceId)) return err("workspaceId must be non-empty");
  if (!isNonEmptyString(rec.idempotencyKey)) return err("idempotencyKey must be non-empty");
  if (rec.driver !== "container" && rec.driver !== "microvm") return err("driver must be 'container' or 'microvm'");
  const branch = rec.branchRef;
  if (branch !== undefined && branch !== null && !isNonEmptyString(branch)) return err("branchRef must be a non-empty string or null");
  const attempt = parseOptionalAttempt(rec.attempt);
  if (!attempt.ok) return attempt;
  const runStartSha = parseOptionalNullableNonEmpty(rec.runStartSha, "runStartSha");
  if (!runStartSha.ok) return runStartSha;
  const pinnedImageDigest = parseOptionalNullableNonEmpty(rec.pinnedImageDigest, "pinnedImageDigest");
  if (!pinnedImageDigest.ok) return pinnedImageDigest;
  const fastPathPin = parseOptionalFastPathPin(rec.fastPathPin);
  if (!fastPathPin.ok) return fastPathPin;
  const bundleBlobId = parseOptionalNullableNonEmpty(rec.bundleBlobId, "bundleBlobId");
  if (!bundleBlobId.ok) return bundleBlobId;
  const cassetteBlobId = parseOptionalNullableNonEmpty(rec.cassetteBlobId, "cassetteBlobId");
  if (!cassetteBlobId.ok) return cassetteBlobId;
  const httpFetchMode = parseOptionalHttpFetchMode(rec.httpFetchMode);
  if (!httpFetchMode.ok) return httpFetchMode;
  const trustLabel = parseOptionalTrustLabel(rec.trustLabel);
  if (!trustLabel.ok) return trustLabel;
  const rawTrustLabel = rec.trustLabel;
  if (rawTrustLabel !== undefined && (!isString(rawTrustLabel) || !isTrustLabel(rawTrustLabel))) {
    return err("trustLabel must be 'trusted', 'untrusted_internal', or 'untrusted_external' when provided");
  }
  const rawTaintIds = rec.taintSourceEventIds === undefined ? undefined : readStringArray(rec.taintSourceEventIds);
  if (rec.taintSourceEventIds !== undefined && rawTaintIds === null) {
    return err("taintSourceEventIds must be a string array when provided");
  }
  const rawRepoSlug = rec.repoSlug;
  if (rawRepoSlug !== undefined && !isNonEmptyString(rawRepoSlug)) return err("repoSlug must be a non-empty string when provided");
  const rawPrompt = rec.prompt;
  if (rawPrompt !== undefined && !isString(rawPrompt)) return err("prompt must be a string when provided");
  const rawCheck = rec.checkCommand === undefined ? undefined : readStringArray(rec.checkCommand);
  if (rec.checkCommand !== undefined && rawCheck === null) return err("checkCommand must be a string array when provided");
  const rawModel = rec.requestedModel;
  if (rawModel !== undefined && rawModel !== null && !isNonEmptyString(rawModel)) {
    return err("requestedModel must be a non-empty string or null when provided");
  }
  const rawSkillPath = parseOptionalNullableNonEmpty(rec.skillPath, "skillPath");
  if (!rawSkillPath.ok) return rawSkillPath;
  if (rec.readsUntrustedExt !== undefined && !isBoolean(rec.readsUntrustedExt)) {
    return err("readsUntrustedExt must be a boolean when provided");
  }
  const rawFixedUrls = rec.fixedAllowedUrls === undefined ? undefined : readStringArray(rec.fixedAllowedUrls);
  if (rec.fixedAllowedUrls !== undefined && rawFixedUrls === null) {
    return err("fixedAllowedUrls must be a string array when provided");
  }
  return ok(
    buildJobDispatchFrame({
      runId: rec.runId,
      djinnId: rec.djinnId,
      workspaceId: rec.workspaceId,
      idempotencyKey: rec.idempotencyKey,
      driver: rec.driver,
      branchRef: branch ?? null,
      attempt: attempt.value,
      runStartSha: runStartSha.value,
      pinnedImageDigest: pinnedImageDigest.value,
      fastPathPin: fastPathPin.value,
      bundleBlobId: bundleBlobId.value,
      cassetteBlobId: cassetteBlobId.value,
      httpFetchMode: httpFetchMode.value,
      trustLabel: trustLabel.value,
      repoSlug: rawRepoSlug,
      prompt: rawPrompt,
      checkCommand: rawCheck ?? undefined,
      requestedModel: rawModel,
      skillPath: rawSkillPath.value,
      readsUntrustedExt: isBoolean(rec.readsUntrustedExt) ? rec.readsUntrustedExt : undefined,
      fixedAllowedUrls: rawFixedUrls ?? undefined,
    }),
  );
}

function parseJobThawFrame(rec: JsonRecord): ParseResult<JobThawFrame> {
  if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
  if (!isNonEmptyString(rec.djinnId)) return err("djinnId must be non-empty");
  if (!isNonEmptyString(rec.workspaceId)) return err("workspaceId must be non-empty");
  const attempt = parseRequiredAttempt(rec.attempt);
  if (!attempt.ok) return attempt;
  if (rec.driver !== "container" && rec.driver !== "microvm") return err("driver must be 'container' or 'microvm'");
  const branchRef = parseNullableNonEmpty(rec.branchRef, "branchRef");
  if (!branchRef.ok) return branchRef;
  const runStartSha = parseNullableNonEmpty(rec.runStartSha, "runStartSha");
  if (!runStartSha.ok) return runStartSha;
  const pinnedImageDigest = parseNullableNonEmpty(rec.pinnedImageDigest, "pinnedImageDigest");
  if (!pinnedImageDigest.ok) return pinnedImageDigest;
  const bundleBlobId = parseNullableNonEmpty(rec.bundleBlobId, "bundleBlobId");
  if (!bundleBlobId.ok) return bundleBlobId;
  const cassetteBlobId = parseNullableNonEmpty(rec.cassetteBlobId, "cassetteBlobId");
  if (!cassetteBlobId.ok) return cassetteBlobId;
  if (!isFiniteNumber(rec.resumeFromTurn) || !Number.isInteger(rec.resumeFromTurn) || rec.resumeFromTurn < 0) {
    return err("resumeFromTurn must be a non-negative integer");
  }
  const rawTrustLabel = rec.trustLabel;
  if (rawTrustLabel !== undefined && (!isString(rawTrustLabel) || !isTrustLabel(rawTrustLabel))) {
    return err("trustLabel must be 'trusted', 'untrusted_internal', or 'untrusted_external' when provided");
  }
  const rawTaintIds = rec.taintSourceEventIds === undefined ? undefined : readStringArray(rec.taintSourceEventIds);
  if (rec.taintSourceEventIds !== undefined && rawTaintIds === null) {
    return err("taintSourceEventIds must be a string array when provided");
  }
  const rawRepoSlug = rec.repoSlug;
  if (rawRepoSlug !== undefined && !isNonEmptyString(rawRepoSlug)) return err("repoSlug must be a non-empty string when provided");
  const rawPrompt = rec.prompt;
  if (rawPrompt !== undefined && !isString(rawPrompt)) return err("prompt must be a string when provided");
  const rawCheck = rec.checkCommand === undefined ? undefined : readStringArray(rec.checkCommand);
  if (rec.checkCommand !== undefined && rawCheck === null) return err("checkCommand must be a string array when provided");
  const rawModel = rec.requestedModel;
  if (rawModel !== undefined && rawModel !== null && !isNonEmptyString(rawModel)) {
    return err("requestedModel must be a non-empty string or null when provided");
  }
  const rawSkillPath = parseOptionalNullableNonEmpty(rec.skillPath, "skillPath");
  if (!rawSkillPath.ok) return rawSkillPath;
  if (rec.readsUntrustedExt !== undefined && !isBoolean(rec.readsUntrustedExt)) {
    return err("readsUntrustedExt must be a boolean when provided");
  }
  const rawFixedUrls = rec.fixedAllowedUrls === undefined ? undefined : readStringArray(rec.fixedAllowedUrls);
  if (rec.fixedAllowedUrls !== undefined && rawFixedUrls === null) {
    return err("fixedAllowedUrls must be a string array when provided");
  }

  const out: MutableJobThawFrame = {
    type: "job.thaw",
    runId: rec.runId,
    djinnId: rec.djinnId,
    workspaceId: rec.workspaceId,
    attempt: attempt.value,
    driver: rec.driver,
    branchRef: branchRef.value,
    runStartSha: runStartSha.value,
    pinnedImageDigest: pinnedImageDigest.value,
    bundleBlobId: bundleBlobId.value,
    cassetteBlobId: cassetteBlobId.value,
    resumeFromTurn: rec.resumeFromTurn,
  };
  if (rawTrustLabel !== undefined) out.trustLabel = rawTrustLabel;
  if (rawTaintIds !== undefined && rawTaintIds !== null) out.taintSourceEventIds = rawTaintIds;
  if (rawRepoSlug !== undefined) out.repoSlug = rawRepoSlug;
  if (rawPrompt !== undefined) out.prompt = rawPrompt;
  if (rawCheck !== undefined && rawCheck !== null) out.checkCommand = rawCheck;
  if (rawModel !== undefined) out.requestedModel = rawModel;
  if (rawSkillPath.value !== undefined) out.skillPath = rawSkillPath.value;
  if (isBoolean(rec.readsUntrustedExt)) out.readsUntrustedExt = rec.readsUntrustedExt;
  if (rawFixedUrls !== undefined && rawFixedUrls !== null && rawFixedUrls.length > 0) {
    out.fixedAllowedUrls = [...rawFixedUrls];
  }
  return ok(out);
}

/** Parse and validate a Control-Plane-to-Worker WebSocket frame from JSON text. */
export function parseControlFrameJson(raw: string): ParseResult<ControlToWorkerFrame> {
  const parsed = parseJsonRecord(raw);
  if (!parsed.ok) return parsed;
  const rec = parsed.value;
  if (!isString(rec.type)) return err("frame type must be a string");

  switch (rec.type) {
    case "control.welcome": {
      if (!isFiniteNumber(rec.protocolVersion) || rec.protocolVersion !== WS_PROTOCOL_VERSION) {
        return err(`unsupported protocolVersion, expected ${String(WS_PROTOCOL_VERSION)}`);
      }
      if (!isFiniteNumber(rec.heartbeatIntervalMs) || rec.heartbeatIntervalMs <= 0) {
        return err("heartbeatIntervalMs must be positive");
      }
      return ok({ type: "control.welcome", protocolVersion: rec.protocolVersion, heartbeatIntervalMs: rec.heartbeatIntervalMs });
    }
    case "control.pong": {
      if (!isNonEmptyString(rec.receivedAt)) return err("receivedAt must be non-empty");
      return ok({ type: "control.pong", receivedAt: rec.receivedAt });
    }
    case "job.dispatch":
      return parseJobDispatchFrame(rec);
    case "job.thaw":
      return parseJobThawFrame(rec);
    case "job.cancel": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.reason)) return err("reason must be non-empty");
      return ok({ type: "job.cancel", runId: rec.runId, reason: rec.reason });
    }
    case "taint.sealed": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      const attempt = parseRequiredAttempt(rec.attempt);
      if (!attempt.ok) return attempt;
      if (rec.trustLabel !== "untrusted_external") {
        return err("taint.sealed trustLabel must be 'untrusted_external'");
      }
      const fixedAllowedUrls = readStringArray(rec.fixedAllowedUrls);
      if (fixedAllowedUrls === null) return err("fixedAllowedUrls must be a string array");
      const sourceEventIds = readStringArray(rec.sourceEventIds);
      if (sourceEventIds === null) return err("sourceEventIds must be a string array");
      return ok({
        type: "taint.sealed",
        runId: rec.runId,
        attempt: attempt.value,
        trustLabel: "untrusted_external",
        fixedAllowedUrls,
        sourceEventIds,
      });
    }
    case "djinn.mailbox_deliver": {
      if (!isNonEmptyString(rec.djinnId)) return err("djinnId must be non-empty");
      if (!isNonEmptyString(rec.messageId)) return err("messageId must be non-empty");
      if (!isString(rec.zone) || !isTrustZone(rec.zone)) return err("zone must be 'trusted' or 'untrusted'");
      if (!isNonEmptyString(rec.body)) return err("body must be non-empty");
      const branch = rec.branchRef;
      if (branch !== undefined && branch !== null && !isNonEmptyString(branch)) return err("branchRef must be a non-empty string or null");
      const rawTrust = rec.trustLabel;
      if (rawTrust !== undefined && (!isString(rawTrust) || !isTrustLabel(rawTrust))) {
        return err("trustLabel must be 'trusted', 'untrusted_internal', or 'untrusted_external' when provided");
      }
      if (rawTrust !== undefined) {
        return ok({
          type: "djinn.mailbox_deliver",
          djinnId: rec.djinnId,
          messageId: rec.messageId,
          zone: rec.zone,
          trustLabel: rawTrust,
          body: rec.body,
          branchRef: branch ?? null,
        });
      }
      return ok({
        type: "djinn.mailbox_deliver",
        djinnId: rec.djinnId,
        messageId: rec.messageId,
        zone: rec.zone,
        body: rec.body,
        branchRef: branch ?? null,
      });
    }
    case "approval.resolved": {
      if (!isNonEmptyString(rec.approvalId)) return err("approvalId must be non-empty");
      if (rec.decision !== "approved" && rec.decision !== "denied") return err("decision must be 'approved' or 'denied'");
      const note = rec.note;
      if (note !== undefined && note !== null && !isString(note)) return err("note must be a string or null");
      return ok({ type: "approval.resolved", approvalId: rec.approvalId, decision: rec.decision, note: note ?? null });
    }
    default:
      return err(`unknown control frame type: ${rec.type}`);
  }
}
