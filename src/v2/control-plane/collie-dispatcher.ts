/**
 * 4-Step Scheduled Job Dispatcher over Collie Wire v2 with fleet-wide bucket
 * budgets, `needs_login` non-retry handling, `on_offline` policies (`skip`,
 * single-coalesced `queue`, `fallback:<runner>`), `human_held` non-failure skips,
 * deduplicated Collie Hill Candles (via narrow `candle_push` Warrant), and
 * single-shot offline fallback email alerts.
 */

import { createHash, randomUUID } from "node:crypto";

import type {
  CollieRunnerInfo,
  CollieWireV2Client,
} from "../collie/schema-client.ts";
import { lightCandle } from "./candles.ts";
import { computeWorkspaceSpendToday } from "./djinn-runner.ts";
import type { McpEventsHub } from "./mcp-events-hub.ts";
import { computeNextCronDueAt, FAILURE_BLOCK_THRESHOLD } from "./scheduler.ts";
import type {
  CandleRecord,
  ControlPlaneStore,
  JobOnOfflinePolicy,
  JobRecord,
  OrderRecord,
} from "./store.ts";

export const OFFLINE_ALERT_MISSED_PERIODS = 2;
const ONE_HOUR_MS = 60 * 60 * 1_000;

export interface OfflineEmailAlertPayload {
  readonly workspaceId: string;
  readonly jobId: string;
  readonly jobSlug: string;
  readonly missedPeriods: number;
  readonly candleId: string;
  readonly reason: string;
  readonly triggeredAt: string;
}

export interface CollieDispatcherDeps {
  readonly store: ControlPlaneStore;
  readonly collieClient: CollieWireV2Client;
  readonly eventsHub?: McpEventsHub;
  readonly onOfflineEmailAlert?: (alert: OfflineEmailAlertPayload) => Promise<void> | void;
}

export type CollieDispatchOutcome =
  | { readonly outcome: "skipped_paused"; readonly reason: string }
  | { readonly outcome: "skipped_blocked"; readonly reason: string }
  | { readonly outcome: "skipped_human_held"; readonly heldOrderId: string; readonly reason: string }
  | { readonly outcome: "missing_project_binding"; readonly error: string }
  | { readonly outcome: "check_ok"; readonly step: 1; readonly order: OrderRecord; readonly costUsd: 0 }
  | { readonly outcome: "fast_path_ok"; readonly step: 2; readonly order: OrderRecord; readonly costUsd: 0 }
  | { readonly outcome: "needs_login"; readonly step: 3; readonly runnerId: string; readonly machineId: string; readonly candle: CandleRecord }
  | { readonly outcome: "skipped_offline"; readonly step: 3; readonly order: OrderRecord; readonly offlineAlertSent: boolean }
  | { readonly outcome: "queued_offline"; readonly step: 3; readonly order: OrderRecord; readonly coalesced: boolean; readonly offlineAlertSent: boolean }
  | { readonly outcome: "spend_cap_exceeded"; readonly step: 3; readonly spentTodayUsd: number; readonly capUsd: number }
  | { readonly outcome: "bucket_rate_limited"; readonly step: 3; readonly bucket: string; readonly usedInLastHour: number; readonly limitPerHour: number }
  | { readonly outcome: "completed"; readonly step: 3; readonly order: OrderRecord; readonly costUsd: number }
  | { readonly outcome: "human_held"; readonly step: 3; readonly order: OrderRecord; readonly holdReason: string }
  | { readonly outcome: "failed"; readonly step: 2 | 3 | 4; readonly order: OrderRecord; readonly blockedNow: boolean; readonly candle: CandleRecord | null };

/** Compute a stable SHA-256 hash of a normalized failure reason for 3-equal-failure tracking. */
export function computeFailureHash(reason: string): string {
  const normalized = reason.trim().replace(/\s+/gu, " ").toLowerCase();
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export interface FleetBucketCheckResult {
  readonly allowed: boolean;
  readonly bucket: string;
  readonly usedInLastHour: number;
  readonly limitPerHour: number;
}

/** Check fleet-wide `bucket_usage_log` count across all Collie hosts over the trailing 1-hour window. */
export function checkFleetBucketBudget(
  store: ControlPlaneStore,
  bucket: string,
  limitPerHour: number,
  nowMs: number,
): FleetBucketCheckResult {
  const sinceIso = new Date(nowMs - ONE_HOUR_MS).toISOString();
  const usedInLastHour = store.countBucketUsageSince(bucket, sinceIso);
  return {
    allowed: usedInLastHour < limitPerHour,
    bucket,
    usedInLastHour,
    limitPerHour,
  };
}

async function pushCandleToHillSafely(
  deps: CollieDispatcherDeps,
  projectId: string,
  candle: CandleRecord,
): Promise<void> {
  const ws = deps.store.getWorkspace(candle.workspaceId);
  try {
    await deps.collieClient.asksPost({
      externalId: candle.id,
      projectId,
      workspaceSlug: ws?.slug ?? candle.workspaceId,
      kind: "candle",
      key: candle.key,
      title: candle.title,
      body: candle.body,
      severity: candle.severity,
      options: [
        { id: "accept", label: "Accept risk" },
        { id: "out", label: "Blow out candle" },
      ],
      allowFreeText: true,
    });
  } catch {
    // Best-effort Hill push when Collie members are unreachable; local Candle remains durable.
  }
}

async function emitNeedsLoginCandle(
  deps: CollieDispatcherDeps,
  projectId: string,
  job: JobRecord,
  runner: CollieRunnerInfo,
  nowIso: string,
): Promise<CandleRecord> {
  const key = `needs-login:${runner.machineId}:${runner.runnerId}`;
  const existing = deps.store.getCandleByKey(job.workspaceId, key);
  const alreadyLit = existing !== null && existing.state === "lit";
  const loginCmd = runner.loginCommand ?? `collie runner login ${runner.runnerId}`;
  const { candle } = lightCandle(deps.store, {
    workspaceId: job.workspaceId,
    key,
    title: `Runner '${runner.runnerId}' on '${runner.machineId}' needs login`,
    body: `Host: ${runner.machineId}\nRunner: ${runner.runnerId}\nRun: ${loginCmd}`,
    severity: "high",
    owningDjinnId: job.djinnId,
    nowIso,
  });
  if (!alreadyLit) {
    await pushCandleToHillSafely(deps, projectId, candle);
    deps.eventsHub?.publish({
      name: "candle.lit",
      workspaceId: candle.workspaceId,
      data: { candleId: candle.id, key: candle.key, title: candle.title, severity: candle.severity },
      timestamp: nowIso,
    });
  }
  return candle;
}

async function maybeTriggerOfflineAlert(
  deps: CollieDispatcherDeps,
  projectId: string,
  job: JobRecord,
  missedPeriods: number,
  zeroMembersReachable: boolean,
  nowIso: string,
): Promise<boolean> {
  if (!zeroMembersReachable || missedPeriods < OFFLINE_ALERT_MISSED_PERIODS) {
    return false;
  }
  const key = `member-offline:${job.workspaceId}`;
  const existing = deps.store.getCandleByKey(job.workspaceId, key);
  const alreadyLit = existing !== null && existing.state === "lit";

  const { candle } = lightCandle(deps.store, {
    workspaceId: job.workspaceId,
    key,
    title: `No Collie members reachable for workspace '${job.workspaceId}'`,
    body: `Job '${job.slug}' missed ${String(missedPeriods)} consecutive periods with zero reachable Collie members.`,
    severity: "high",
    owningDjinnId: job.djinnId,
    nowIso,
  });

  if (alreadyLit) {
    // Single-shot alert per outage episode.
    return false;
  }

  await pushCandleToHillSafely(deps, projectId, candle);
  deps.store.appendEvent({
    workspaceId: job.workspaceId,
    djinnId: job.djinnId,
    runId: null,
    kind: "job.offline_alert",
    zone: "untrusted",
    trustLabel: "untrusted_internal",
    originTrust: "internal_tool",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: {
      jobId: job.id,
      slug: job.slug,
      missedPeriods,
      candleId: candle.id,
    },
    createdAt: nowIso,
  });

  if (deps.onOfflineEmailAlert !== undefined) {
    await deps.onOfflineEmailAlert({
      workspaceId: job.workspaceId,
      jobId: job.id,
      jobSlug: job.slug,
      missedPeriods,
      candleId: candle.id,
      reason: `zero Collie members reachable after ${String(missedPeriods)} missed periods`,
      triggeredAt: nowIso,
    });
  }
  return true;
}

async function recordStepFailureAndCheckBlock(
  deps: CollieDispatcherDeps,
  projectId: string,
  job: JobRecord,
  reason: string,
  nowIso: string,
): Promise<{ readonly blockedNow: boolean; readonly candle: CandleRecord | null }> {
  const hash = computeFailureHash(reason);
  const prevCount = job.consecutiveEqualFailures ?? job.consecutiveSameFailures;
  const sameHash = job.lastFailureHash !== undefined && job.lastFailureHash !== null
    ? job.lastFailureHash === hash
    : job.lastFailureReason === reason;
  const nextCount = sameHash ? prevCount + 1 : 1;
  const shouldBlock = nextCount >= FAILURE_BLOCK_THRESHOLD;
  const blockedNow = shouldBlock && job.blockedReason === null;

  deps.store.upsertJob({
    ...job,
    consecutiveSameFailures: nextCount,
    consecutiveEqualFailures: nextCount,
    lastFailureReason: reason,
    lastFailureHash: hash,
    blockedReason: shouldBlock ? reason : job.blockedReason,
  });

  if (!blockedNow) {
    return { blockedNow: false, candle: null };
  }

  const key = `job-blocked:${job.slug}`;
  const existing = deps.store.getCandleByKey(job.workspaceId, key);
  const alreadyLit = existing !== null && existing.state === "lit";
  const { candle } = lightCandle(deps.store, {
    workspaceId: job.workspaceId,
    key,
    title: `Job '${job.title}' blocked after ${String(FAILURE_BLOCK_THRESHOLD)} equal failures`,
    body: `Repeated failure: ${reason}\nHash: ${hash.slice(0, 16)}`,
    severity: "high",
    owningDjinnId: job.djinnId,
    nowIso,
  });

  if (!alreadyLit) {
    await pushCandleToHillSafely(deps, projectId, candle);
    deps.eventsHub?.publish({
      name: "candle.lit",
      workspaceId: candle.workspaceId,
      data: { candleId: candle.id, key: candle.key, title: candle.title, severity: candle.severity },
      timestamp: nowIso,
    });
  }

  return { blockedNow: true, candle };
}

function makeOrder(opts: {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly jobId: string;
  readonly runnerId: string;
  readonly machineId: string | null;
  readonly status: OrderRecord["status"];
  readonly holdReason?: string | null;
  readonly resultSummary?: string | null;
  readonly nowIso: string;
}): OrderRecord {
  return {
    orderId: `ord_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
    workspaceId: opts.workspaceId,
    projectId: opts.projectId,
    cause: "cron_job",
    jobId: opts.jobId,
    runnerId: opts.runnerId,
    machineId: opts.machineId,
    collieSessionId: null,
    status: opts.status,
    runEpoch: 1,
    chainDepth: 0,
    originPrincipal: "scheduler:cron_job",
    holdReason: opts.holdReason ?? null,
    resultSummary: opts.resultSummary ?? null,
    createdAt: opts.nowIso,
    updatedAt: opts.nowIso,
  };
}

function resetJobHealthy(store: ControlPlaneStore, job: JobRecord): void {
  store.upsertJob({
    ...job,
    consecutiveSameFailures: 0,
    consecutiveEqualFailures: 0,
    lastFailureReason: null,
    lastFailureHash: null,
    missedPeriods: 0,
  });
}

function parseFallbackRunner(policy: JobOnOfflinePolicy): string | null {
  if (!policy.startsWith("fallback:")) return null;
  const target = policy.slice("fallback:".length).trim();
  return target.length > 0 ? target : null;
}

/**
 * Execute the 4-step Collie scheduled job dispatch ladder for one job.
 */
export async function dispatchCollieJob(
  deps: CollieDispatcherDeps,
  job: JobRecord,
  now: Date = new Date(),
): Promise<CollieDispatchOutcome> {
  const { store, collieClient } = deps;
  const nowIso = now.toISOString();
  const nowMs = now.getTime();

  if (job.paused) {
    return { outcome: "skipped_paused", reason: `job '${job.slug}' is paused` };
  }
  if (job.blockedReason !== null) {
    return { outcome: "skipped_blocked", reason: job.blockedReason };
  }

  // If the job already has a `human_held` order, skip cleanly with visible reason (not a failure!).
  const existingHeld = store.listOrders(job.workspaceId, { jobId: job.id, status: "human_held" })[0];
  if (existingHeld !== undefined) {
    return {
      outcome: "skipped_human_held",
      heldOrderId: existingHeld.orderId,
      reason: `active human_held order '${existingHeld.orderId}' is awaiting human resolution`,
    };
  }

  // Resolve immutable workspace_id -> Collie project_id via project_bindings.
  const binding = store.getProjectBinding(job.workspaceId);
  if (binding === null) {
    return {
      outcome: "missing_project_binding",
      error: `no project_bindings row for workspace '${job.workspaceId}'`,
    };
  }
  const projectId = binding.projectId;

  // Fetch sanitized fleet runner inventory once for Steps 1 to 3.
  let runners: readonly CollieRunnerInfo[] = [];
  let fleetReachable = true;
  try {
    const listed = await collieClient.runnersList({ projectId });
    runners = listed.runners;
    fleetReachable = listed.ok && runners.some((r) => r.online);
  } catch {
    runners = [];
    fleetReachable = false;
  }

  const onlineRunners = runners.filter((r) => r.online);
  const zeroMembersReachable = !fleetReachable || onlineRunners.length === 0;

  // Helper to apply on_offline policy when target host or whole fleet is offline.
  const handleOffline = async (targetRunnerId: string, reason: string): Promise<CollieDispatchOutcome> => {
    const nextMissed = (job.missedPeriods ?? 0) + 1;
    const updatedJob = store.upsertJob({ ...job, missedPeriods: nextMissed });
    const policy: JobOnOfflinePolicy = job.onOffline ?? "skip";

    if (policy === "queue") {
      const existingQueued = store.listOrders(job.workspaceId, { jobId: job.id, status: "queued" })[0];
      const alertSent = await maybeTriggerOfflineAlert(deps, projectId, updatedJob, nextMissed, zeroMembersReachable, nowIso);
      if (existingQueued !== undefined) {
        return {
          outcome: "queued_offline",
          step: 3,
          order: existingQueued,
          coalesced: true,
          offlineAlertSent: alertSent,
        };
      }
      const queuedOrder = store.createOrder(
        makeOrder({
          workspaceId: job.workspaceId,
          projectId,
          jobId: job.id,
          runnerId: targetRunnerId,
          machineId: null,
          status: "queued",
          holdReason: reason,
          nowIso,
        }),
      );
      store.appendEvent({
        workspaceId: job.workspaceId,
        djinnId: job.djinnId,
        runId: null,
        kind: "job.offline_queued",
        zone: "untrusted",
        trustLabel: "untrusted_internal",
        originTrust: "internal_tool",
        isHumanOperator: false,
        sourceEventIds: [],
        payload: { jobId: job.id, slug: job.slug, orderId: queuedOrder.orderId, reason },
        createdAt: nowIso,
      });
      return {
        outcome: "queued_offline",
        step: 3,
        order: queuedOrder,
        coalesced: false,
        offlineAlertSent: alertSent,
      };
    }

    // Default `skip` (or fallback runner also offline).
    const skippedOrder = store.createOrder(
      makeOrder({
        workspaceId: job.workspaceId,
        projectId,
        jobId: job.id,
        runnerId: targetRunnerId,
        machineId: null,
        status: "skipped_offline",
        holdReason: reason,
        resultSummary: reason,
        nowIso,
      }),
    );
    store.appendEvent({
      workspaceId: job.workspaceId,
      djinnId: job.djinnId,
      runId: null,
      kind: "job.offline_skipped",
      zone: "untrusted",
      trustLabel: "untrusted_internal",
      originTrust: "internal_tool",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { jobId: job.id, slug: job.slug, orderId: skippedOrder.orderId, reason },
      createdAt: nowIso,
    });
    const alertSent = await maybeTriggerOfflineAlert(deps, projectId, updatedJob, nextMissed, zeroMembersReachable, nowIso);
    return {
      outcome: "skipped_offline",
      step: 3,
      order: skippedOrder,
      offlineAlertSent: alertSent,
    };
  };

  if (zeroMembersReachable) {
    return handleOffline(job.runnerId ?? "default", "zero Collie members reachable");
  }

  // Pick a host capable of running net-none checks/fast-path if needed.
  const preferredRunnerId = job.runnerId ?? null;
  const preferredEntry =
    preferredRunnerId !== null
      ? runners.find((r) => r.runnerId === preferredRunnerId)
      : onlineRunners[0];
  const checkHostMachineId =
    (preferredEntry !== undefined && preferredEntry.online ? preferredEntry.machineId : onlineRunners[0]?.machineId) ??
    null;

  // -------------------------------------------------------------------------
  // Step 1: Deterministic net-none check (`bwrap-check`, $0 LLM)
  // -------------------------------------------------------------------------
  if (job.checkCommand !== null && job.checkCommand.trim().length > 0) {
    const checkOrder = store.createOrder(
      makeOrder({
        workspaceId: job.workspaceId,
        projectId,
        jobId: job.id,
        runnerId: "bwrap-check",
        machineId: checkHostMachineId,
        status: "running",
        nowIso,
      }),
    );
    const checkRes = await collieClient.sessionRun({
      projectId,
      orderId: checkOrder.orderId,
      runnerId: "bwrap-check",
      machineId: checkHostMachineId ?? undefined,
      cause: "cron_job",
      originPrincipal: "scheduler:cron_job",
      sandboxMode: "bwrap_net_none",
      command: job.checkCommand,
      idempotencyKey: `check:${job.id}:${nowIso}`,
    });
    if (checkRes.exitCode === 0) {
      const done =
        store.updateOrder(checkOrder.orderId, {
          collieSessionId: checkRes.sessionId,
          status: "completed",
          resultSummary: checkRes.summary ?? "check_ok",
          updatedAt: nowIso,
        }) ?? checkOrder;
      resetJobHealthy(store, job);
      store.appendEvent({
        workspaceId: job.workspaceId,
        djinnId: job.djinnId,
        runId: null,
        kind: "job.check_ok",
        zone: "untrusted",
        trustLabel: "untrusted_internal",
        originTrust: "internal_tool",
        isHumanOperator: false,
        sourceEventIds: [],
        payload: {
          jobId: job.id,
          slug: job.slug,
          orderId: done.orderId,
          checkCommand: job.checkCommand,
          costUsd: 0,
        },
        createdAt: nowIso,
      });
      return { outcome: "check_ok", step: 1, order: done, costUsd: 0 };
    }
    store.updateOrder(checkOrder.orderId, {
      collieSessionId: checkRes.sessionId,
      status: "completed",
      resultSummary: `check exit ${String(checkRes.exitCode ?? 1)}; escalating`,
      updatedAt: nowIso,
    });
  }

  // -------------------------------------------------------------------------
  // Step 2: Pinned Git fast-path script in `bwrap_net_none` (exit 75 falls through)
  // -------------------------------------------------------------------------
  if (job.fastPathPin !== undefined && job.fastPathPin !== null) {
    const fastOrder = store.createOrder(
      makeOrder({
        workspaceId: job.workspaceId,
        projectId,
        jobId: job.id,
        runnerId: "bwrap-fast-path",
        machineId: checkHostMachineId,
        status: "running",
        nowIso,
      }),
    );
    const fastRes = await collieClient.sessionRun({
      projectId,
      orderId: fastOrder.orderId,
      runnerId: "bwrap-fast-path",
      machineId: checkHostMachineId ?? undefined,
      cause: "cron_job",
      originPrincipal: "scheduler:cron_job",
      sandboxMode: "bwrap_net_none",
      scriptPath: job.fastPathPin.command.join(" "),
      command: job.fastPathPin.command.join(" "),
      idempotencyKey: `fastpath:${job.id}:${nowIso}`,
    });
    if (fastRes.exitCode === 0) {
      const done =
        store.updateOrder(fastOrder.orderId, {
          collieSessionId: fastRes.sessionId,
          status: "completed",
          resultSummary: fastRes.summary ?? "fast_path_ok",
          updatedAt: nowIso,
        }) ?? fastOrder;
      resetJobHealthy(store, job);
      return { outcome: "fast_path_ok", step: 2, order: done, costUsd: 0 };
    }
    if (fastRes.exitCode === 75) {
      // Exit 75: deterministic deopt -> cleanly fall through to Step 3!
      store.updateOrder(fastOrder.orderId, {
        collieSessionId: fastRes.sessionId,
        status: "completed",
        resultSummary: "fast-path exit 75 fallthrough to Step 3",
        updatedAt: nowIso,
      });
      store.appendEvent({
        workspaceId: job.workspaceId,
        djinnId: job.djinnId,
        runId: null,
        kind: "jit.deopt",
        zone: "untrusted",
        trustLabel: "untrusted_internal",
        originTrust: "internal_tool",
        isHumanOperator: false,
        sourceEventIds: [],
        payload: {
          jobId: job.id,
          slug: job.slug,
          orderId: fastOrder.orderId,
          exitCode: 75,
        },
        createdAt: nowIso,
      });
    } else {
      const reason = fastRes.failureReason ?? `fast-path failed with exit code ${String(fastRes.exitCode ?? 1)}`;
      const failedOrder =
        store.updateOrder(fastOrder.orderId, {
          collieSessionId: fastRes.sessionId,
          status: "failed",
          resultSummary: reason,
          updatedAt: nowIso,
        }) ?? fastOrder;
      const blockRes = await recordStepFailureAndCheckBlock(deps, projectId, job, reason, nowIso);
      return {
        outcome: "failed",
        step: blockRes.blockedNow ? 4 : 2,
        order: failedOrder,
        blockedNow: blockRes.blockedNow,
        candle: blockRes.candle,
      };
    }
  }

  // -------------------------------------------------------------------------
  // Step 3: Target catalog runner selection, needs_login, on_offline, fleet bucket
  // -------------------------------------------------------------------------
  let selectedRunner: CollieRunnerInfo | null = null;
  let usedFallback = false;

  if (preferredRunnerId !== null) {
    const target = runners.find((r) => r.runnerId === preferredRunnerId) ?? null;
    if (target !== null && target.online) {
      if (target.status === "needs_login") {
        // DO NOT retry and DO NOT increment fail count.
        const candle = await emitNeedsLoginCandle(deps, projectId, job, target, nowIso);
        return {
          outcome: "needs_login",
          step: 3,
          runnerId: target.runnerId,
          machineId: target.machineId,
          candle,
        };
      }
      if (target.status === "ready") {
        selectedRunner = target;
      }
    }

    if (selectedRunner === null) {
      // Target host/runner is offline: enforce on_offline policy.
      const fallbackId = parseFallbackRunner(job.onOffline ?? "skip");
      if (fallbackId === null) {
        return handleOffline(
          preferredRunnerId,
          `target runner '${preferredRunnerId}' is offline (on_offline=${job.onOffline ?? "skip"})`,
        );
      }
      const fallbackRunner = runners.find((r) => r.runnerId === fallbackId) ?? null;
      if (fallbackRunner === null || !fallbackRunner.online || fallbackRunner.status === "offline") {
        return handleOffline(
          fallbackId,
          `target runner '${preferredRunnerId}' and fallback '${fallbackId}' are offline`,
        );
      }
      if (fallbackRunner.status === "needs_login") {
        const candle = await emitNeedsLoginCandle(deps, projectId, job, fallbackRunner, nowIso);
        return {
          outcome: "needs_login",
          step: 3,
          runnerId: fallbackRunner.runnerId,
          machineId: fallbackRunner.machineId,
          candle,
        };
      }
      selectedRunner = fallbackRunner;
      usedFallback = true;
    }
  } else {
    const readyRunner = onlineRunners.find((r) => r.status === "ready") ?? null;
    if (readyRunner === null) {
      const loginRunner = onlineRunners.find((r) => r.status === "needs_login") ?? null;
      if (loginRunner !== null) {
        const candle = await emitNeedsLoginCandle(deps, projectId, job, loginRunner, nowIso);
        return {
          outcome: "needs_login",
          step: 3,
          runnerId: loginRunner.runnerId,
          machineId: loginRunner.machineId,
          candle,
        };
      }
      return handleOffline("default", "no ready Collie runner online");
    }
    selectedRunner = readyRunner;
  }

  // Enforce workspace daily spend cap when using an opt-in fallback API runner (or any billed runner).
  const ws = store.getWorkspace(job.workspaceId);
  if ((usedFallback || selectedRunner.isFallbackApi) && ws !== null && ws.dailySpendCap !== null) {
    const spentToday = computeWorkspaceSpendToday(store, ws.id, nowIso);
    if (spentToday >= ws.dailySpendCap) {
      return {
        outcome: "spend_cap_exceeded",
        step: 3,
        spentTodayUsd: spentToday,
        capUsd: ws.dailySpendCap,
      };
    }
  }

  // Enforce fleet-wide `bucket` `per_hour` limit across ALL Collie hosts before dispatching.
  const bucket = job.bucket ?? selectedRunner.bucket;
  const limitPerHour = job.bucketPerHour ?? selectedRunner.bucketPerHour;
  if (bucket !== null && bucket.trim().length > 0 && limitPerHour !== null && limitPerHour > 0) {
    const budget = checkFleetBucketBudget(store, bucket, limitPerHour, nowMs);
    if (!budget.allowed) {
      return {
        outcome: "bucket_rate_limited",
        step: 3,
        bucket: budget.bucket,
        usedInLastHour: budget.usedInLastHour,
        limitPerHour: budget.limitPerHour,
      };
    }
  }

  // Create durable order, log fleet bucket usage, and invoke Collie Wire v2 `session.run`.
  const order = store.createOrder(
    makeOrder({
      workspaceId: job.workspaceId,
      projectId,
      jobId: job.id,
      runnerId: selectedRunner.runnerId,
      machineId: selectedRunner.machineId,
      status: "running",
      nowIso,
    }),
  );

  if (bucket !== null && bucket.trim().length > 0) {
    store.recordBucketUsage({
      bucket,
      machineId: selectedRunner.machineId,
      orderId: order.orderId,
      startedAt: nowIso,
    });
  }

  const runRes = await collieClient.sessionRun({
    projectId,
    orderId: order.orderId,
    runnerId: selectedRunner.runnerId,
    machineId: selectedRunner.machineId,
    cause: "cron_job",
    originPrincipal: "scheduler:cron_job",
    sandboxMode: selectedRunner.sandboxMode,
    prompt: job.instructions ?? job.title,
    idempotencyKey: `order:${order.orderId}`,
  });

  if (runRes.status === "needs_login") {
    store.updateOrder(order.orderId, {
      collieSessionId: runRes.sessionId,
      status: "cancelled",
      resultSummary: "runner reported needs_login",
      updatedAt: nowIso,
    });
    const candle = await emitNeedsLoginCandle(deps, projectId, job, selectedRunner, nowIso);
    return {
      outcome: "needs_login",
      step: 3,
      runnerId: selectedRunner.runnerId,
      machineId: selectedRunner.machineId,
      candle,
    };
  }

  if (runRes.status === "human_held") {
    const holdReason = runRes.holdReason ?? "session paused for human input";
    const heldOrder =
      store.updateOrder(order.orderId, {
        collieSessionId: runRes.sessionId,
        status: "human_held",
        holdReason,
        updatedAt: nowIso,
      }) ?? order;
    return { outcome: "human_held", step: 3, order: heldOrder, holdReason };
  }

  if (runRes.ok && (runRes.status === "completed" || runRes.status === "running")) {
    const completedOrder =
      store.updateOrder(order.orderId, {
        collieSessionId: runRes.sessionId,
        status: runRes.status === "running" ? "running" : "completed",
        resultSummary: runRes.summary ?? "ok",
        updatedAt: nowIso,
      }) ?? order;
    if (runRes.costUsd > 0 && job.djinnId !== null) {
      store.createRun({
        id: `run_collie_${order.orderId}`,
        workspaceId: job.workspaceId,
        djinnId: job.djinnId,
        jobId: job.id,
        workerId: null,
        idempotencyKey: `collie_cost:${order.orderId}`,
        status: "succeeded",
        isolation: "container",
        branchRef: null,
        commitSha: null,
        failureReason: null,
        costUsd: runRes.costUsd,
        createdAt: nowIso,
        finishedAt: nowIso,
      });
    }
    resetJobHealthy(store, job);
    return { outcome: "completed", step: 3, order: completedOrder, costUsd: runRes.costUsd };
  }

  // Step 4: Failure tracking (3 consecutive equal failures -> deduplicated Hill Candle).
  const failureReason = runRes.failureReason ?? `runner '${selectedRunner.runnerId}' failed`;
  const failedOrder =
    store.updateOrder(order.orderId, {
      collieSessionId: runRes.sessionId,
      status: "failed",
      resultSummary: failureReason,
      updatedAt: nowIso,
    }) ?? order;
  const blockRes = await recordStepFailureAndCheckBlock(deps, projectId, job, failureReason, nowIso);
  return {
    outcome: "failed",
    step: blockRes.blockedNow ? 4 : 3,
    order: failedOrder,
    blockedNow: blockRes.blockedNow,
    candle: blockRes.candle,
  };
}

/** Scheduled tick driver for `executor === 'collie'` jobs (leaves `worker` jobs untouched for `tickDueJobs`). */
export class CollieJobDispatcher {
  private readonly deps: CollieDispatcherDeps;
  private ticking = false;

  constructor(deps: CollieDispatcherDeps) {
    this.deps = deps;
  }

  /** Dispatch one Collie job immediately through the 4-step ladder. */
  async dispatchJob(job: JobRecord, now: Date = new Date()): Promise<CollieDispatchOutcome> {
    return dispatchCollieJob(this.deps, job, now);
  }

  /** Find all due active jobs with `executor === 'collie'`, dispatch each, and re-arm its next cron slot. */
  async tickDueJobs(now: Date = new Date()): Promise<readonly { readonly jobId: string; readonly result: CollieDispatchOutcome }[]> {
    if (this.ticking) return [];
    this.ticking = true;
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const results: { readonly jobId: string; readonly result: CollieDispatchOutcome }[] = [];

    try {
      for (const job of this.deps.store.listJobs()) {
        if ((job.executor ?? "worker") !== "collie") continue;
        if (job.paused || job.blockedReason !== null) continue;
        if (job.nextDueAt === null) continue;
        const dueMs = Date.parse(job.nextDueAt);
        if (Number.isNaN(dueMs) || dueMs > nowMs) continue;

        let result: CollieDispatchOutcome;
        try {
          result = await dispatchCollieJob(this.deps, job, now);
        } catch (cause) {
          const reason = cause instanceof Error ? cause.message : String(cause);
          const binding = this.deps.store.getProjectBinding(job.workspaceId);
          const projectId = binding?.projectId ?? job.workspaceId;
          const failedOrder = this.deps.store.createOrder(
            makeOrder({
              workspaceId: job.workspaceId,
              projectId,
              jobId: job.id,
              runnerId: job.runnerId ?? "default",
              machineId: null,
              status: "failed",
              resultSummary: reason,
              nowIso,
            }),
          );
          const blockRes = await recordStepFailureAndCheckBlock(this.deps, projectId, job, reason, nowIso);
          result = {
            outcome: "failed",
            step: blockRes.blockedNow ? 4 : 3,
            order: failedOrder,
            blockedNow: blockRes.blockedNow,
            candle: blockRes.candle,
          };
        } finally {
          const refreshed = this.deps.store.getJob(job.id) ?? job;
          const nextDueAt = refreshed.scheduleCron !== null ? computeNextCronDueAt(refreshed.scheduleCron, now) : null;
          this.deps.store.upsertJob({ ...refreshed, nextDueAt });
        }
        results.push({ jobId: job.id, result });
      }
    } finally {
      this.ticking = false;
    }

    return results;
  }
}
