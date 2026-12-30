/**
 * Durable per-workspace Postgres wake lease manager (`project_wake_leases`).
 *
 * Replaces connection-pooled session advisory locks with durable row leases
 * supporting lease acquisition, periodic heartbeat renewal, `wake_pending`
 * coalescing under contention, automatic expiry recovery for crashed holders,
 * and cross-workspace parallel execution.
 */

import { randomUUID } from "node:crypto";

import type {
  AcquireWakeLeaseResult,
  ControlPlaneStore,
  ReleaseWakeLeaseResult,
  WakeLeaseRecord,
} from "../control-plane/store.ts";

export const DEFAULT_WAKE_LEASE_TTL_MS = 60_000;
const DEFAULT_MAX_COALESCED_PASSES = 16;

export interface AcquireWakeLeaseOptions {
  readonly workspaceId: string;
  readonly holderId: string;
  readonly ttlMs?: number;
  readonly nowIso?: string;
}

export interface HeartbeatWakeLeaseOptions {
  readonly workspaceId: string;
  readonly holderId: string;
  readonly ttlMs?: number;
  readonly nowIso?: string;
}

export interface ReleaseWakeLeaseOptions {
  readonly workspaceId: string;
  readonly holderId: string;
}

/** Attempt to acquire the durable wake lease for `workspaceId`. */
export function acquireWakeLease(
  store: ControlPlaneStore,
  opts: AcquireWakeLeaseOptions,
): AcquireWakeLeaseResult {
  return store.acquireWakeLeaseRow({
    workspaceId: opts.workspaceId,
    holderId: opts.holderId,
    ttlMs: opts.ttlMs ?? DEFAULT_WAKE_LEASE_TTL_MS,
    nowIso: opts.nowIso,
  });
}

/** Extend `expires_at` on an active wake lease owned by `holderId`. */
export function heartbeatWakeLease(
  store: ControlPlaneStore,
  opts: HeartbeatWakeLeaseOptions,
): WakeLeaseRecord | null {
  return store.heartbeatWakeLeaseRow({
    workspaceId: opts.workspaceId,
    holderId: opts.holderId,
    ttlMs: opts.ttlMs ?? DEFAULT_WAKE_LEASE_TTL_MS,
    nowIso: opts.nowIso,
  });
}

/** Coalesce a contending wake by setting `wake_pending = true` on the active lease row. */
export function markWakePending(
  store: ControlPlaneStore,
  workspaceId: string,
): WakeLeaseRecord | null {
  return store.markWakeLeasePendingRow(workspaceId);
}

/** Release the wake lease if owned by `holderId` and return whether a coalesced wake was pending. */
export function releaseWakeLease(
  store: ControlPlaneStore,
  opts: ReleaseWakeLeaseOptions,
): ReleaseWakeLeaseResult {
  return store.releaseWakeLeaseRow(opts);
}

export interface RunWithWakeLeaseOptions<T> {
  readonly store: ControlPlaneStore;
  readonly workspaceId: string;
  readonly holderId?: string;
  readonly ttlMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly maxCoalescedPasses?: number;
  readonly now?: () => string;
  readonly run: (passIndex: number) => Promise<T>;
}

export type RunWithWakeLeaseResult<T> =
  | {
      readonly status: "executed";
      readonly holderId: string;
      readonly passes: number;
      readonly lastResult: T;
    }
  | {
      readonly status: "coalesced";
      readonly existingHolderId: string;
    };

/**
 * Acquire a workspace wake lease and execute `run`.
 *
 * - If another holder currently owns an unexpired lease, marks `wake_pending = true`
 *   and returns `{ status: "coalesced" }` without overlapping execution.
 * - While running, optionally heartbeats the lease so long wakes never lose ownership.
 * - On release, if `wake_pending` was flagged by one or more contending wakes, re-acquires
 *   and executes a single coalesced follow-up pass (up to `maxCoalescedPasses`).
 */
export async function runWithWorkspaceWakeLease<T>(
  opts: RunWithWakeLeaseOptions<T>,
): Promise<RunWithWakeLeaseResult<T>> {
  const holderId = opts.holderId ?? `holder_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const ttlMs = opts.ttlMs ?? DEFAULT_WAKE_LEASE_TTL_MS;
  const maxPasses = Math.max(1, opts.maxCoalescedPasses ?? DEFAULT_MAX_COALESCED_PASSES);
  const nowFn = opts.now ?? (() => new Date().toISOString());

  const initial = acquireWakeLease(opts.store, {
    workspaceId: opts.workspaceId,
    holderId,
    ttlMs,
    nowIso: nowFn(),
  });
  if (!initial.acquired) {
    markWakePending(opts.store, opts.workspaceId);
    return {
      status: "coalesced",
      existingHolderId: initial.existing.holderId,
    };
  }

  let passes = 0;
  let resultBox: { readonly value: T } | null = null;

  for (let pass = 0; pass < maxPasses; pass += 1) {
    if (pass > 0) {
      const reacquired = acquireWakeLease(opts.store, {
        workspaceId: opts.workspaceId,
        holderId,
        ttlMs,
        nowIso: nowFn(),
      });
      if (!reacquired.acquired) {
        markWakePending(opts.store, opts.workspaceId);
        break;
      }
    }

    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    if (opts.heartbeatIntervalMs !== undefined && opts.heartbeatIntervalMs > 0) {
      heartbeatTimer = setInterval(() => {
        heartbeatWakeLease(opts.store, {
          workspaceId: opts.workspaceId,
          holderId,
          ttlMs,
          nowIso: nowFn(),
        });
      }, opts.heartbeatIntervalMs);
      heartbeatTimer.unref();
    }

    let shouldContinue = false;
    try {
      const value = await opts.run(pass);
      resultBox = { value };
      passes += 1;
    } finally {
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
      }
      const released = releaseWakeLease(opts.store, {
        workspaceId: opts.workspaceId,
        holderId,
      });
      shouldContinue = released.released && released.wakePending;
    }

    if (!shouldContinue) break;
  }

  if (resultBox === null) {
    throw new Error(`wake lease execution completed without result for workspace ${opts.workspaceId}`);
  }
  return {
    status: "executed",
    holderId,
    passes,
    lastResult: resultBox.value,
  };
}
