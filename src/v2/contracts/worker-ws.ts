/**
 * Worker-to-Control-Plane WebSocket protocol contract.
 * Workers connect outbound over the tailnet with 25-second heartbeats and
 * idempotency keys for reconnect and resume across Control Plane deploys.
 */

import type { IsolationDriver, TrustZone } from "./events.ts";
import { isTrustZone } from "./events.ts";
import type { JsonRecord, ParseResult } from "./json.ts";
import { err, isFiniteNumber, isJsonRecord, isNonEmptyString, isString, ok, parseJsonRecord, readStringArray } from "./json.ts";

export const WS_PROTOCOL_VERSION = 1;
export const WS_HEARTBEAT_INTERVAL_MS = 25_000;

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
    }
  | {
      readonly type: "run.branch_committed";
      readonly runId: string;
      readonly repoSlug: string;
      readonly branchRef: string;
      readonly commitSha: string;
    }
  | {
      readonly type: "run.completed";
      readonly runId: string;
      readonly summary: string;
      readonly costUsd: number;
    }
  | {
      readonly type: "run.failed";
      readonly runId: string;
      readonly reason: string;
      readonly costUsd: number;
    }
  | {
      readonly type: "approval.requested";
      readonly runId: string;
      readonly djinnId: string;
      readonly approvalId: string;
      readonly capability: string;
      readonly summary: string;
    };

export interface JobDispatchFrame {
  readonly type: "job.dispatch";
  readonly runId: string;
  readonly djinnId: string;
  readonly workspaceId: string;
  readonly idempotencyKey: string;
  readonly driver: IsolationDriver;
  readonly branchRef: string | null;
  readonly repoSlug?: string;
  readonly prompt?: string;
  readonly checkCommand?: readonly string[];
  readonly requestedModel?: string | null;
}

interface MutableJobDispatchFrame {
  type: "job.dispatch";
  runId: string;
  djinnId: string;
  workspaceId: string;
  idempotencyKey: string;
  driver: IsolationDriver;
  branchRef: string | null;
  repoSlug?: string;
  prompt?: string;
  checkCommand?: readonly string[];
  requestedModel?: string | null;
}

/** Build a validated `job.dispatch` frame omitting unset optional fields cleanly. */
export function buildJobDispatchFrame(input: {
  readonly runId: string;
  readonly djinnId: string;
  readonly workspaceId: string;
  readonly idempotencyKey: string;
  readonly driver: IsolationDriver;
  readonly branchRef: string | null;
  readonly repoSlug?: string;
  readonly prompt?: string;
  readonly checkCommand?: readonly string[];
  readonly requestedModel?: string | null;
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
  if (input.repoSlug !== undefined) frame.repoSlug = input.repoSlug;
  if (input.prompt !== undefined) frame.prompt = input.prompt;
  if (input.checkCommand !== undefined) frame.checkCommand = input.checkCommand;
  if (input.requestedModel !== undefined) frame.requestedModel = input.requestedModel;
  return frame;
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
  | {
      readonly type: "job.cancel";
      readonly runId: string;
      readonly reason: string;
    }
  | {
      readonly type: "djinn.mailbox_deliver";
      readonly djinnId: string;
      readonly messageId: string;
      readonly zone: TrustZone;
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
      return ok({
        type: "worker.hello",
        protocolVersion: rec.protocolVersion,
        workerId: rec.workerId,
        drivers,
        repos: rawRepos,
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
      return ok({ type: "run.event", runId: rec.runId, djinnId: rec.djinnId, kind: rec.kind, zone: rec.zone, payload: rec.payload });
    }
    case "run.branch_committed": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.repoSlug)) return err("repoSlug must be non-empty");
      if (!isNonEmptyString(rec.branchRef)) return err("branchRef must be non-empty");
      if (!isNonEmptyString(rec.commitSha)) return err("commitSha must be non-empty");
      return ok({
        type: "run.branch_committed",
        runId: rec.runId,
        repoSlug: rec.repoSlug,
        branchRef: rec.branchRef,
        commitSha: rec.commitSha,
      });
    }
    case "run.completed": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isString(rec.summary)) return err("summary must be a string");
      if (!isFiniteNumber(rec.costUsd) || rec.costUsd < 0) return err("costUsd must be a non-negative number");
      return ok({ type: "run.completed", runId: rec.runId, summary: rec.summary, costUsd: rec.costUsd });
    }
    case "run.failed": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.reason)) return err("reason must be non-empty");
      if (!isFiniteNumber(rec.costUsd) || rec.costUsd < 0) return err("costUsd must be a non-negative number");
      return ok({ type: "run.failed", runId: rec.runId, reason: rec.reason, costUsd: rec.costUsd });
    }
    case "approval.requested": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.djinnId)) return err("djinnId must be non-empty");
      if (!isNonEmptyString(rec.approvalId)) return err("approvalId must be non-empty");
      if (!isNonEmptyString(rec.capability)) return err("capability must be non-empty");
      if (!isNonEmptyString(rec.summary)) return err("summary must be non-empty");
      return ok({
        type: "approval.requested",
        runId: rec.runId,
        djinnId: rec.djinnId,
        approvalId: rec.approvalId,
        capability: rec.capability,
        summary: rec.summary,
      });
    }
    default:
      return err(`unknown worker frame type: ${rec.type}`);
  }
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
    case "job.dispatch": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.djinnId)) return err("djinnId must be non-empty");
      if (!isNonEmptyString(rec.workspaceId)) return err("workspaceId must be non-empty");
      if (!isNonEmptyString(rec.idempotencyKey)) return err("idempotencyKey must be non-empty");
      if (rec.driver !== "container" && rec.driver !== "microvm") return err("driver must be 'container' or 'microvm'");
      const branch = rec.branchRef;
      if (branch !== undefined && branch !== null && !isNonEmptyString(branch)) return err("branchRef must be a non-empty string or null");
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
      return ok(
        buildJobDispatchFrame({
          runId: rec.runId,
          djinnId: rec.djinnId,
          workspaceId: rec.workspaceId,
          idempotencyKey: rec.idempotencyKey,
          driver: rec.driver,
          branchRef: branch ?? null,
          repoSlug: rawRepoSlug,
          prompt: rawPrompt,
          checkCommand: rawCheck ?? undefined,
          requestedModel: rawModel,
        }),
      );
    }
    case "job.cancel": {
      if (!isNonEmptyString(rec.runId)) return err("runId must be non-empty");
      if (!isNonEmptyString(rec.reason)) return err("reason must be non-empty");
      return ok({ type: "job.cancel", runId: rec.runId, reason: rec.reason });
    }
    case "djinn.mailbox_deliver": {
      if (!isNonEmptyString(rec.djinnId)) return err("djinnId must be non-empty");
      if (!isNonEmptyString(rec.messageId)) return err("messageId must be non-empty");
      if (!isString(rec.zone) || !isTrustZone(rec.zone)) return err("zone must be 'trusted' or 'untrusted'");
      if (!isNonEmptyString(rec.body)) return err("body must be non-empty");
      const branch = rec.branchRef;
      if (branch !== undefined && branch !== null && !isNonEmptyString(branch)) return err("branchRef must be a non-empty string or null");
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
