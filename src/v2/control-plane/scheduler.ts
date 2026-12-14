/**
 * Control Plane scheduler: queues idempotent runs for due jobs and enforces
 * three-strike auto-blocking that lights one keyed Candle.
 */

import { randomUUID } from "node:crypto";

import { resolveIsolationDriver } from "../contracts/sandbox.ts";
import { lightCandle } from "./candles.ts";
import { ensureWorkspaceMasterDjinn } from "./djinn-engine.ts";
import type { ControlPlaneStore, JobRecord, RunRecord } from "./store.ts";

export const FAILURE_BLOCK_THRESHOLD = 3;

/** Queue one idempotent run for every active due job at `now`. */
export function tickDueJobs(store: ControlPlaneStore, now: Date = new Date()): readonly RunRecord[] {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  const queued: RunRecord[] = [];

  for (const job of store.listJobs()) {
    if (job.paused || job.blockedReason !== null) continue;
    if (job.nextDueAt === null) continue;
    const dueMs = Date.parse(job.nextDueAt);
    if (Number.isNaN(dueMs) || dueMs > nowMs) continue;

    const idempotencyKey = `job:${job.id}:${job.nextDueAt}`;
    if (store.findRunByIdempotencyKey(idempotencyKey) !== null) continue;

    const ws = store.getWorkspace(job.workspaceId);
    const isolation = resolveIsolationDriver({
      workspaceDefault: ws?.defaultIsolation ?? null,
      jobOverride: job.isolationOverride,
    });
    const djinnId = job.djinnId ?? ensureWorkspaceMasterDjinn(store, job.workspaceId, nowIso).id;

    const run = store.createRun({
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
    });
    queued.push(run);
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
