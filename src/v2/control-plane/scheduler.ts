/**
 * Control Plane scheduler: queues idempotent runs for due jobs, re-arms recurring
 * 5-field UTC cron schedules, and enforces three-strike auto-blocking that lights
 * one keyed Candle.
 */

import { randomUUID } from "node:crypto";

import { resolveIsolationDriver } from "../contracts/sandbox.ts";
import { lightCandle } from "./candles.ts";
import { ensureWorkspaceMasterDjinn, transitionDjinnStatus } from "./djinn-engine.ts";
import type { ControlPlaneStore, JobRecord, RunRecord } from "./store.ts";

export const FAILURE_BLOCK_THRESHOLD = 3;

const MS_PER_MINUTE = 60_000;
const MAX_CRON_SEARCH_DAYS = 366;
const MAX_CRON_SEARCH_MS = MAX_CRON_SEARCH_DAYS * 24 * 60 * MS_PER_MINUTE;
const MAX_CRON_SEARCH_STEPS = MAX_CRON_SEARCH_DAYS * 24 * 60;
const DIGITS_RE = /^\d+$/u;

interface ParsedCronField {
  readonly values: ReadonlySet<number>;
  readonly isWildcard: boolean;
}

interface ParsedCronSchedule {
  readonly minutes: ParsedCronField;
  readonly hours: ParsedCronField;
  readonly dom: ParsedCronField;
  readonly months: ParsedCronField;
  readonly dow: ParsedCronField;
}

function parseCronInt(raw: string): number | null {
  if (!DIGITS_RE.test(raw)) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed)) return null;
  return parsed;
}

function parseCronField(
  rawField: string,
  min: number,
  max: number,
  normalizeValue?: (value: number) => number,
): ParsedCronField | null {
  const field = rawField.trim();
  if (field.length === 0) return null;
  const isWildcard = field === "*";
  const values = new Set<number>();

  for (const part of field.split(",")) {
    if (part.length === 0) return null;
    const slashParts = part.split("/");
    if (slashParts.length > 2) return null;

    const rangeExpr = slashParts[0] ?? "";
    let step = 1;
    if (slashParts.length === 2) {
      const parsedStep = parseCronInt(slashParts[1] ?? "");
      if (parsedStep === null || parsedStep <= 0) return null;
      step = parsedStep;
    }

    let start: number;
    let end: number;
    if (rangeExpr === "*") {
      start = min;
      end = max;
    } else if (rangeExpr.includes("-")) {
      const bounds = rangeExpr.split("-");
      if (bounds.length !== 2) return null;
      const a = parseCronInt(bounds[0] ?? "");
      const b = parseCronInt(bounds[1] ?? "");
      if (a === null || b === null || a < min || b > max || a > b) return null;
      start = a;
      end = b;
    } else {
      const exact = parseCronInt(rangeExpr);
      if (exact === null || exact < min || exact > max) return null;
      start = exact;
      end = slashParts.length === 2 ? max : exact;
    }

    for (let value = start; value <= end; value += step) {
      values.add(normalizeValue !== undefined ? normalizeValue(value) : value);
    }
  }

  if (values.size === 0) return null;
  return { values, isWildcard };
}

function parseCronExpression(cronExpr: string): ParsedCronSchedule | null {
  const parts = cronExpr.trim().split(/\s+/u);
  if (parts.length !== 5) return null;

  const minutes = parseCronField(parts[0] ?? "", 0, 59);
  const hours = parseCronField(parts[1] ?? "", 0, 23);
  const dom = parseCronField(parts[2] ?? "", 1, 31);
  const months = parseCronField(parts[3] ?? "", 1, 12);
  const dow = parseCronField(parts[4] ?? "", 0, 7, (value) => (value === 7 ? 0 : value));

  if (minutes === null || hours === null || dom === null || months === null || dow === null) {
    return null;
  }
  return { minutes, hours, dom, months, dow };
}

function matchesCronDay(schedule: ParsedCronSchedule, cursor: Date): boolean {
  const domMatch = schedule.dom.values.has(cursor.getUTCDate());
  const dowMatch = schedule.dow.values.has(cursor.getUTCDay());
  if (!schedule.dom.isWildcard && !schedule.dow.isWildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

/**
 * Compute the next UTC ISO timestamp strictly after `after` matching a 5-field
 * cron expression (`min hour dom month dow`). Searches up to 366 days ahead.
 */
export function computeNextCronDueAt(cronExpr: string, after: Date): string | null {
  const afterMs = after.getTime();
  if (Number.isNaN(afterMs)) return null;
  const schedule = parseCronExpression(cronExpr);
  if (schedule === null) return null;

  let cursorMs = Math.floor(afterMs / MS_PER_MINUTE) * MS_PER_MINUTE + MS_PER_MINUTE;
  const limitMs = cursorMs + MAX_CRON_SEARCH_MS;

  for (let step = 0; step < MAX_CRON_SEARCH_STEPS && cursorMs < limitMs; step += 1) {
    const cursor = new Date(cursorMs);
    const month = cursor.getUTCMonth() + 1;
    if (!schedule.months.values.has(month)) {
      cursorMs = Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1, 0, 0, 0, 0);
      continue;
    }
    if (!matchesCronDay(schedule, cursor)) {
      cursorMs = Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), cursor.getUTCDate() + 1, 0, 0, 0, 0);
      continue;
    }
    if (!schedule.hours.values.has(cursor.getUTCHours())) {
      cursorMs = Date.UTC(
        cursor.getUTCFullYear(),
        cursor.getUTCMonth(),
        cursor.getUTCDate(),
        cursor.getUTCHours() + 1,
        0,
        0,
        0,
      );
      continue;
    }
    if (!schedule.minutes.values.has(cursor.getUTCMinutes())) {
      cursorMs += MS_PER_MINUTE;
      continue;
    }
    return cursor.toISOString();
  }

  return null;
}

function resolveRearmedDueAt(job: JobRecord, now: Date): string | null {
  if (job.scheduleCron === null) return null;
  return computeNextCronDueAt(job.scheduleCron, now);
}

/** Queue one idempotent run for every active due job at `now` and re-arm its next due slot. */
export function tickDueJobs(store: ControlPlaneStore, now: Date = new Date()): readonly RunRecord[] {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const queued: RunRecord[] = [];

  for (const job of store.listJobs()) {
    if ((job.executor ?? "worker") === "collie") continue;
    if (job.paused || job.blockedReason !== null) continue;
    if (job.nextDueAt === null) continue;
    const dueMs = Date.parse(job.nextDueAt);
    if (Number.isNaN(dueMs) || dueMs > nowMs) continue;

    const idempotencyKey = `job:${job.id}:${job.nextDueAt}`;
    if (store.findRunByIdempotencyKey(idempotencyKey) !== null) {
      store.upsertJob({ ...job, nextDueAt: resolveRearmedDueAt(job, now) });
      continue;
    }

    const ws = store.getWorkspace(job.workspaceId);
    const isolation = resolveIsolationDriver({
      workspaceDefault: ws?.defaultIsolation ?? null,
      jobOverride: job.isolationOverride,
    });
    const djinnId = job.djinnId ?? ensureWorkspaceMasterDjinn(store, job.workspaceId, nowIso).id;

    const baseRun: RunRecord = {
      id: `run_${randomUUID().slice(0, 12)}`,
      workspaceId: job.workspaceId,
      djinnId,
      jobId: job.id,
      workerId: null,
      idempotencyKey,
      status: "queued",
      isolation,
      branchRef: null,
      commitSha: null,
      failureReason: null,
      costUsd: 0,
      createdAt: nowIso,
      finishedAt: null,
      attempt: 1,
    };
    const run = store.createRun(
      job.readsUntrustedExt ? { ...baseRun, trustLabel: "untrusted_external" } : baseRun,
    );
    queued.push(run);
    store.upsertJob({ ...job, nextDueAt: resolveRearmedDueAt(job, now) });
  }

  return queued;
}

export interface FailureBlockOutcome {
  readonly job: JobRecord;
  readonly blockedNow: boolean;
}

/**
 * Record a job run failure. Three consecutive identical failures block the job
 * and light one keyed Candle (`job-blocked:<slug>`).
 */
export function recordRunFailureAndCheckBlock(
  store: ControlPlaneStore,
  opts: { readonly jobId: string; readonly reason: string; readonly runId?: string | null; readonly nowIso?: string },
): FailureBlockOutcome {
  const job = store.getJob(opts.jobId);
  if (job === null) throw new Error(`unknown job: ${opts.jobId}`);
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const sameReason = job.lastFailureReason === opts.reason;
  const count = sameReason ? job.consecutiveSameFailures + 1 : 1;
  const shouldBlock = count >= FAILURE_BLOCK_THRESHOLD;
  const newlyBlocked = shouldBlock && job.blockedReason === null;

  const updated = store.upsertJob({
    ...job,
    consecutiveSameFailures: count,
    lastFailureReason: opts.reason,
    blockedReason: shouldBlock ? opts.reason : job.blockedReason,
  });

  if (newlyBlocked) {
    lightCandle(store, {
      workspaceId: job.workspaceId,
      key: `job-blocked:${job.slug}`,
      title: `Job '${job.title}' blocked after ${String(FAILURE_BLOCK_THRESHOLD)} equal failures`,
      body: `Repeated failure reason: ${opts.reason}. Fix the root cause and unblock the job.`,
      severity: "high",
      owningDjinnId: job.djinnId,
      sourceRunId: opts.runId ?? null,
      nowIso,
    });
  }

  return { job: updated, blockedNow: newlyBlocked };
}

/** Reset a job's consecutive failure streak after a passing run. */
export function recordRunSuccess(store: ControlPlaneStore, jobId: string): JobRecord {
  const job = store.getJob(jobId);
  if (job === null) throw new Error(`unknown job: ${jobId}`);
  return store.upsertJob({
    ...job,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
  });
}

export interface ExpiredApprovalSummary {
  readonly approvalId: string;
  readonly workspaceId: string;
  readonly djinnId: string;
  readonly runId: string;
  readonly expiresAt: string;
}

/**
 * Unblock a `waiting_approval` / `waiting_human` run and its owning Djinn when an
 * approval is denied or expires without an active worker holding the run.
 */
export function unblockWaitingRunAfterRejection(
  store: ControlPlaneStore,
  runId: string,
  djinnId: string,
  reason: string,
  nowIso: string = new Date().toISOString(),
): void {
  const otherPending = store
    .listApprovals()
    .some((a) => a.runId === runId && a.status === "pending");
  if (otherPending) return;

  const run = store.getRun(runId);
  if (run !== null && (run.status === "waiting_approval" || run.status === "waiting_human")) {
    store.updateRun(run.id, {
      status: "failed",
      failureReason: reason,
      finishedAt: nowIso,
    });
  }

  const djinn = store.getDjinn(djinnId);
  if (djinn !== null && djinn.status === "waiting_human") {
    const hasOtherActiveRun = store
      .listRuns(djinn.workspaceId)
      .some(
        (r) =>
          r.djinnId === djinn.id &&
          r.id !== runId &&
          (r.status === "running" || r.status === "waiting_approval" || r.status === "waiting_human"),
      );
    if (!hasOtherActiveRun) {
      transitionDjinnStatus(store, djinn.id, "idle", nowIso);
    }
  }
}

/**
 * Sweep all `pending` approvals whose `expiresAt` has elapsed, transitioning them
 * to `expired`, appending an audit event, and unblocking the owning worker or Djinn.
 */
export function expireStaleApprovals(
  store: ControlPlaneStore,
  nowIso: string = new Date().toISOString(),
  onApprovalResolved?: (opts: {
    readonly approvalId: string;
    readonly decision: "approved" | "denied";
    readonly note: string | null;
  }) => void,
): readonly ExpiredApprovalSummary[] {
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(nowMs)) return [];
  const expired: ExpiredApprovalSummary[] = [];

  for (const approval of store.listApprovals()) {
    if (approval.status !== "pending") continue;
    const exp = approval.expiresAt ?? null;
    if (exp === null) continue;
    const expMs = Date.parse(exp);
    if (Number.isNaN(expMs) || expMs > nowMs) continue;

    store.updateApproval(approval.id, {
      status: "expired",
      resolvedBy: "system:expiry",
      resolvedVia: null,
      resolutionNote: "approval expired",
      resolvedAt: nowIso,
    });
    store.appendEvent({
      workspaceId: approval.workspaceId,
      djinnId: approval.djinnId,
      runId: approval.runId,
      kind: "approval.resolved",
      zone: "untrusted",
      trustLabel: "untrusted_internal",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: {
        ruling: "approval_expired",
        approvalId: approval.id,
        capability: approval.capability,
        decision: "expired",
        expiresAt: exp,
        resolvedBy: "system:expiry",
      },
      createdAt: nowIso,
    });
    expired.push({
      approvalId: approval.id,
      workspaceId: approval.workspaceId,
      djinnId: approval.djinnId,
      runId: approval.runId,
      expiresAt: exp,
    });

    if (onApprovalResolved !== undefined) {
      onApprovalResolved({
        approvalId: approval.id,
        decision: "denied",
        note: "approval expired",
      });
    } else {
      unblockWaitingRunAfterRejection(store, approval.runId, approval.djinnId, "approval expired", nowIso);
    }
  }

  return expired;
}
