/**
 * Control Plane Worker WebSocket Hub:
 * - Tracks online workers, advertised drivers (`container`, `microvm`), and 25s heartbeats.
 * - Routes runs strictly to workers supporting the required isolation driver.
 * - Forces all worker-emitted run events into `zone = 'untrusted'`.
 * - Delivers mid-flight operator steering frames to active runs immediately.
 */

import type { IsolationDriver, TrustLabel } from "../contracts/events.ts";
import {
  buildJobDispatchFrame,
  parseWorkerFrameJson,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_PROTOCOL_VERSION,
  type ControlToWorkerFrame,
} from "../contracts/worker-ws.ts";
import { drainDjinnMailbox, transitionDjinnStatus } from "./djinn-engine.ts";
import type { McpEventsHub } from "./mcp-events-hub.ts";
import { recordRunFailureAndCheckBlock, recordRunSuccess, unblockWaitingRunAfterRejection } from "./scheduler.ts";
import type { ControlPlaneStore, DjinnMessageRecord, DjinnRecord, JobRecord, RunRecord } from "./store.ts";

export interface WorkerSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export interface WorkerSocketAuth {
  readonly boundDevice: string | null;
  readonly actorId: string | null;
  readonly allowedWorkspaceId: string | null;
}

export interface WorkerConnection {
  readonly workerId: string;
  readonly drivers: readonly IsolationDriver[];
  readonly repos: readonly string[];
  readonly socket: WorkerSocket;
  readonly actorId: string | null;
  readonly allowedWorkspaceId: string | null;
  lastHeartbeatMs: number;
}

export type HandleMessageResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export const WORKER_STALE_MULTIPLIER = 3;

interface PreparedRunPrompt {
  readonly djinn: DjinnRecord | null;
  readonly job: JobRecord | null;
  readonly prompt: string;
  readonly checkCommand: readonly string[] | undefined;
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

function isTerminalRunStatus(status: RunRecord["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}

function workerEventTrustLabel(run: RunRecord): "untrusted_internal" | "untrusted_external" {
  return run.trustLabel === "untrusted_external" ? "untrusted_external" : "untrusted_internal";
}

function mergeSourceEventIds(
  base: readonly string[] | undefined,
  extra: readonly string[] | undefined,
): readonly string[] {
  if ((base === undefined || base.length === 0) && (extra === undefined || extra.length === 0)) {
    return [];
  }
  return [...new Set([...(base ?? []), ...(extra ?? [])])];
}

function isStaleAttempt(run: RunRecord, frameAttempt: number | undefined): boolean {
  const expected = run.attempt ?? 1;
  const actual = frameAttempt ?? 1;
  return actual !== expected;
}

function staleAttemptResult(run: RunRecord, frameAttempt: number | undefined): HandleMessageResult {
  const expected = run.attempt ?? 1;
  const actual = frameAttempt ?? 1;
  return {
    ok: false,
    error: `stale run attempt ${String(actual)} for run ${run.id} (expected ${String(expected)})`,
  };
}

export class WorkerHub {
  private readonly store: ControlPlaneStore;
  private readonly eventsHub: McpEventsHub;
  private readonly byWorkerId = new Map<string, WorkerConnection>();
  private readonly socketToWorkerId = new Map<WorkerSocket, string>();
  private readonly socketAuth = new Map<WorkerSocket, WorkerSocketAuth>();

  constructor(store: ControlPlaneStore, eventsHub: McpEventsHub) {
    this.store = store;
    this.eventsHub = eventsHub;
  }

  /**
   * Bind an authenticated WebSocket's identity (tailnet device, actorId, and optional
   * workspace restriction) so `worker.hello` cannot spoof another device, hijack an
   * active worker owned by a different principal, or receive runs outside its workspace.
   */
  bindSocketAuth(socket: WorkerSocket, auth: WorkerSocketAuth): void {
    this.socketAuth.set(socket, {
      boundDevice: auth.boundDevice !== null && auth.boundDevice.trim().length > 0 ? auth.boundDevice.trim().toLowerCase() : null,
      actorId: auth.actorId !== null && auth.actorId.trim().length > 0 ? auth.actorId.trim() : null,
      allowedWorkspaceId:
        auth.allowedWorkspaceId !== null && auth.allowedWorkspaceId.trim().length > 0
          ? auth.allowedWorkspaceId.trim()
          : null,
    });
  }

  /** Convenience helper binding a WebSocket authenticated via `X-Tailnet-Device`. */
  bindSocketDevice(socket: WorkerSocket, deviceName: string): void {
    const normalized = deviceName.trim().toLowerCase();
    if (normalized.length > 0) {
      this.bindSocketAuth(socket, {
        boundDevice: normalized,
        actorId: `device:${normalized}`,
        allowedWorkspaceId: null,
      });
    }
  }

  private sendFrame(socket: WorkerSocket, frame: ControlToWorkerFrame): void {
    socket.send(JSON.stringify(frame));
  }

  private verifyActiveRunOwner(
    socket: WorkerSocket,
    run: RunRecord,
    frameAttempt: number | undefined,
  ): HandleMessageResult | null {
    if (isStaleAttempt(run, frameAttempt)) {
      return staleAttemptResult(run, frameAttempt);
    }
    const senderWorkerId = this.socketToWorkerId.get(socket);
    if (senderWorkerId === undefined) {
      return { ok: false, error: `unauthenticated worker socket for run ${run.id}` };
    }
    if (run.workerId === null || run.workerId !== senderWorkerId) {
      return { ok: false, error: `worker ${senderWorkerId} does not own run ${run.id}` };
    }
    if (isTerminalRunStatus(run.status)) {
      return { ok: false, error: `run ${run.id} is already terminal (${run.status})` };
    }
    return null;
  }

  /** Disconnect a closed worker socket and mark the worker offline cleanly. */
  handleDisconnect(socket: WorkerSocket): void {
    const workerId = this.socketToWorkerId.get(socket);
    this.socketToWorkerId.delete(socket);
    this.socketAuth.delete(socket);
    if (workerId === undefined) return;
    const current = this.byWorkerId.get(workerId);
    if (current?.socket === socket) {
      this.byWorkerId.delete(workerId);
      const record = this.store.getWorker(workerId);
      if (record !== null) {
        this.store.upsertWorker({ ...record, status: "offline" });
      }
    }
  }

  /** Process one raw JSON WebSocket message from a worker connection. */
  handleMessage(socket: WorkerSocket, rawText: string, now: Date = new Date()): HandleMessageResult {
    const parsed = parseWorkerFrameJson(rawText);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const frame = parsed.value;
    const nowIso = now.toISOString();

    switch (frame.type) {
      case "worker.hello": {
        const auth = this.socketAuth.get(socket);
        const boundDevice = auth?.boundDevice ?? null;
        const incomingWorkerId = boundDevice !== null ? boundDevice : frame.workerId.trim();
        if (boundDevice !== null && frame.workerId.trim().toLowerCase() !== boundDevice) {
          socket.close(1008, "workerId does not match authenticated tailnet device");
          return {
            ok: false,
            error: `workerId '${frame.workerId}' does not match authenticated tailnet device '${boundDevice}'`,
          };
        }
        const incomingActorId = auth?.actorId ?? null;
        const lowerIncoming = incomingWorkerId.toLowerCase();
        let prevKey: string | null = null;
        let prev: WorkerConnection | undefined;
        for (const [k, existingConn] of this.byWorkerId.entries()) {
          if (k.toLowerCase() === lowerIncoming) {
            prevKey = k;
            prev = existingConn;
            break;
          }
        }
        if (prev !== undefined && prev.socket !== socket) {
          if (prev.actorId !== null && prev.actorId !== incomingActorId) {
            socket.close(1008, "workerId is already owned by another authenticated principal");
            return {
              ok: false,
              error: `workerId '${incomingWorkerId}' is already owned by another principal`,
            };
          }
          if (prevKey !== null && prevKey !== incomingWorkerId) {
            this.byWorkerId.delete(prevKey);
          }
          this.socketToWorkerId.delete(prev.socket);
          this.socketAuth.delete(prev.socket);
          prev.socket.close(1000, "replaced by reconnect");
        }
        const repos = frame.repos ?? [];
        const conn: WorkerConnection = {
          workerId: incomingWorkerId,
          drivers: frame.drivers,
          repos,
          socket,
          actorId: incomingActorId,
          allowedWorkspaceId: auth?.allowedWorkspaceId ?? null,
          lastHeartbeatMs: now.getTime(),
        };
        this.byWorkerId.set(incomingWorkerId, conn);
        this.socketToWorkerId.set(socket, incomingWorkerId);
        this.store.upsertWorker({
          id: incomingWorkerId,
          name: incomingWorkerId,
          drivers: frame.drivers,
          repos,
          status: "online",
          protocolVersion: frame.protocolVersion,
          lastHeartbeatAt: nowIso,
        });
        this.sendFrame(socket, {
          type: "control.welcome",
          protocolVersion: WS_PROTOCOL_VERSION,
          heartbeatIntervalMs: WS_HEARTBEAT_INTERVAL_MS,
        });
        this.dispatchQueuedRuns(nowIso);
        return { ok: true };
      }
      case "worker.heartbeat": {
        const ownerWorkerId = this.socketToWorkerId.get(socket);
        if (ownerWorkerId === undefined) {
          return {
            ok: false,
            error: "worker.heartbeat rejected before worker.hello",
          };
        }
        if (ownerWorkerId.toLowerCase() !== frame.workerId.trim().toLowerCase()) {
          return {
            ok: false,
            error: `heartbeat workerId '${frame.workerId}' does not match registered socket worker '${ownerWorkerId}'`,
          };
        }
        const conn = this.byWorkerId.get(ownerWorkerId);
        if (conn !== undefined) conn.lastHeartbeatMs = now.getTime();
        const existing = this.store.getWorker(ownerWorkerId);
        if (existing !== null) {
          this.store.upsertWorker({ ...existing, status: "online", lastHeartbeatAt: nowIso });
        }
        this.sendFrame(socket, { type: "control.pong", receivedAt: nowIso });
        return { ok: true };
      }
      case "run.event": {
        const run = this.store.getRun(frame.runId);
        if (run === null) return { ok: false, error: `unknown run ${frame.runId}` };
        const fenceError = this.verifyActiveRunOwner(socket, run, frame.attempt);
        if (fenceError !== null) return fenceError;
        // Security invariant: worker frames can never author `trusted` events.
        this.store.appendEvent({
          workspaceId: run.workspaceId,
          djinnId: run.djinnId,
          runId: frame.runId,
          kind: "djinn.turn",
          zone: "untrusted",
          trustLabel: workerEventTrustLabel(run),
          isHumanOperator: false,
          sourceEventIds: mergeSourceEventIds(run.taintSourceEventIds, undefined),
          payload: { workerKind: frame.kind, data: frame.payload },
          createdAt: nowIso,
        });
        return { ok: true };
      }
      case "run.branch_committed": {
        const existing = this.store.getRun(frame.runId);
        if (existing === null) return { ok: false, error: `unknown run ${frame.runId}` };
        const fenceError = this.verifyActiveRunOwner(socket, existing, frame.attempt);
        if (fenceError !== null) return fenceError;
        this.store.updateRun(frame.runId, { branchRef: frame.branchRef, commitSha: frame.commitSha });
        return { ok: true };
      }
      case "run.checkpointed": {
        const run = this.store.getRun(frame.runId);
        if (run === null) return { ok: false, error: `unknown run ${frame.runId}` };
        const fenceError = this.verifyActiveRunOwner(socket, run, frame.attempt);
        if (fenceError !== null) return fenceError;
        this.store.appendEvent({
          workspaceId: run.workspaceId,
          djinnId: run.djinnId,
          runId: run.id,
          kind: "run.checkpointed",
          zone: "untrusted",
          trustLabel: workerEventTrustLabel(run),
          isHumanOperator: false,
          sourceEventIds: mergeSourceEventIds(run.taintSourceEventIds, undefined),
          payload: {
            attempt: frame.attempt,
            turnIndex: frame.turnIndex,
            wipCommitSha: frame.wipCommitSha,
            bundleBlobId: frame.bundleBlobId,
            cassetteBlobId: frame.cassetteBlobId,
          },
          createdAt: nowIso,
        });
        if (frame.wipCommitSha !== null) {
          this.store.updateRun(run.id, { commitSha: frame.wipCommitSha });
        }
        return { ok: true };
      }
      case "run.completed": {
        const existing = this.store.getRun(frame.runId);
        if (existing === null) return { ok: false, error: `unknown run ${frame.runId}` };
        const fenceError = this.verifyActiveRunOwner(socket, existing, frame.attempt);
        if (fenceError !== null) return fenceError;
        // Security invariant: runs.cost_usd is strictly Bay-authoritative via addRunCost.
        const authoritativeCostUsd = existing.costUsd;
        const run = this.store.updateRun(frame.runId, {
          status: "succeeded",
          costUsd: authoritativeCostUsd,
          workerReportedCostUsd: frame.costUsd,
          finishedAt: nowIso,
        });
        if (run === null) return { ok: false, error: `unknown run ${frame.runId}` };
        if (run.jobId !== null) recordRunSuccess(this.store, run.jobId);
        if (this.store.getDjinn(run.djinnId) !== null) {
          transitionDjinnStatus(this.store, run.djinnId, "idle", nowIso);
        }
        this.store.appendEvent({
          workspaceId: run.workspaceId,
          djinnId: run.djinnId,
          runId: run.id,
          kind: "djinn.reply",
          zone: "untrusted",
          trustLabel: workerEventTrustLabel(run),
          isHumanOperator: false,
          sourceEventIds: mergeSourceEventIds(run.taintSourceEventIds, undefined),
          payload: {
            body: frame.summary,
            branchRef: run.branchRef,
            commitSha: run.commitSha,
            costUsd: authoritativeCostUsd,
            workerReportedCostUsd: frame.costUsd,
            toolsUsed: [],
          },
          createdAt: nowIso,
        });
        this.eventsHub.publish({
          name: "djinn.completed",
          workspaceId: run.workspaceId,
          data: {
            runId: run.id,
            djinnId: run.djinnId,
            summary: frame.summary,
            branchRef: run.branchRef,
            commitSha: run.commitSha,
            costUsd: authoritativeCostUsd,
          },
          timestamp: nowIso,
        });
        return { ok: true };
      }
      case "run.failed": {
        const existing = this.store.getRun(frame.runId);
        if (existing === null) return { ok: false, error: `unknown run ${frame.runId}` };
        const fenceError = this.verifyActiveRunOwner(socket, existing, frame.attempt);
        if (fenceError !== null) return fenceError;
        // Security invariant: runs.cost_usd is strictly Bay-authoritative via addRunCost.
        const authoritativeCostUsd = existing.costUsd;
        const run = this.store.updateRun(frame.runId, {
          status: "failed",
          failureReason: frame.reason,
          costUsd: authoritativeCostUsd,
          workerReportedCostUsd: frame.costUsd,
          finishedAt: nowIso,
        });
        if (run === null) return { ok: false, error: `unknown run ${frame.runId}` };
        if (run.jobId !== null) {
          recordRunFailureAndCheckBlock(this.store, {
            jobId: run.jobId,
            reason: frame.reason,
            runId: run.id,
            nowIso,
          });
        }
        if (this.store.getDjinn(run.djinnId) !== null) {
          transitionDjinnStatus(this.store, run.djinnId, "failed", nowIso);
        }
        this.store.appendEvent({
          workspaceId: run.workspaceId,
          djinnId: run.djinnId,
          runId: run.id,
          kind: "djinn.reply",
          zone: "untrusted",
          trustLabel: workerEventTrustLabel(run),
          isHumanOperator: false,
          sourceEventIds: mergeSourceEventIds(run.taintSourceEventIds, undefined),
          payload: {
            body: `Task Djinn failed: ${frame.reason}`,
            branchRef: run.branchRef,
            commitSha: run.commitSha,
            costUsd: authoritativeCostUsd,
            workerReportedCostUsd: frame.costUsd,
            toolsUsed: [],
          },
          createdAt: nowIso,
        });
        return { ok: true };
      }
      case "approval.requested": {
        const run = this.store.getRun(frame.runId);
        if (run === null) return { ok: false, error: `unknown run ${frame.runId}` };
        const fenceError = this.verifyActiveRunOwner(socket, run, frame.attempt);
        if (fenceError !== null) return fenceError;
        this.store.createApproval({
          id: frame.approvalId,
          workspaceId: run.workspaceId,
          djinnId: run.djinnId,
          runId: frame.runId,
          capability: frame.capability,
          summary: frame.summary,
          status: "pending",
          resolvedBy: null,
          resolvedVia: null,
          resolutionNote: null,
          trustedEventId: null,
          createdAt: nowIso,
          resolvedAt: null,
          attempt: frame.attempt ?? (run.attempt ?? 1),
          payloadSha256: frame.payloadSha256 ?? null,
          method: frame.method ?? null,
          targetUrl: frame.targetUrl ?? null,
          credentialLabel: frame.credentialLabel ?? null,
          expiresAt: frame.expiresAt ?? null,
          sourceEventIds: mergeSourceEventIds(run.taintSourceEventIds, frame.sourceEventIds),
          consumedAt: null,
        });
        this.store.updateRun(frame.runId, { status: "waiting_approval" });
        if (this.store.getDjinn(run.djinnId) !== null) {
          transitionDjinnStatus(this.store, run.djinnId, "waiting_human", nowIso);
        }
        this.eventsHub.publish({
          name: "approval.requested",
          workspaceId: run.workspaceId,
          data: {
            approvalId: frame.approvalId,
            runId: frame.runId,
            djinnId: run.djinnId,
            capability: frame.capability,
            summary: frame.summary,
          },
          timestamp: nowIso,
        });
        return { ok: true };
      }
    }
  }

  /**
   * Pick an online connected worker that advertises the requested isolation driver
   * and satisfies workspace-token isolation and repo-affinity routing.
   */
  selectWorkerForDriver(
    driver: IsolationDriver,
    workspaceSlug?: string,
    workspaceId?: string,
  ): WorkerConnection | null {
    const capable: WorkerConnection[] = [];
    for (const conn of this.byWorkerId.values()) {
      if (!conn.drivers.includes(driver)) continue;
      if (conn.allowedWorkspaceId !== null && workspaceId !== undefined && conn.allowedWorkspaceId !== workspaceId) {
        continue;
      }
      capable.push(conn);
    }
    if (capable.length === 0) return null;
    if (workspaceSlug === undefined || workspaceSlug.trim().length === 0) {
      return capable[0] ?? null;
    }

    const norm = workspaceSlug.trim().toLowerCase();
    // 1. Prefer a worker that explicitly advertises this repo slug.
    const exact = capable.find((c) => c.repos.some((r) => r.trim().toLowerCase() === norm));
    if (exact !== undefined) return exact;

    // 2. Fallback to a generic/legacy worker (empty repos) only if one is online.
    // If all capable workers advertise non-empty repos and none matches, refuse to misroute!
    const generic = capable.find((c) => c.repos.length === 0);
    return generic ?? null;
  }

  private prepareRunPrompt(run: RunRecord, wsSlug: string, nowIso: string): PreparedRunPrompt {
    const djinn = this.store.getDjinn(run.djinnId);
    const job = run.jobId !== null ? this.store.getJob(run.jobId) : null;
    const initialMessages = djinn !== null && djinn.role === "task" ? drainDjinnMailbox(this.store, djinn.id, nowIso) : [];
    const promptLines: string[] = [];
    if (djinn !== null) promptLines.push(`Task: ${djinn.title}`);
    if (job !== null) promptLines.push(`Job: ${job.title} (${job.slug})`);
    if (run.branchRef !== null) promptLines.push(`Branch: ${run.branchRef}`);
    if (job !== null && job.instructions !== undefined && job.instructions !== null && job.instructions.trim().length > 0) {
      promptLines.push("Job instructions:", job.instructions.trim());
    }
    if (initialMessages.length > 0) {
      promptLines.push("Instructions:");
      for (const m of initialMessages) {
        promptLines.push(m.body);
      }
    }
    const prompt = promptLines.length > 0 ? promptLines.join("\n") : `Run ${run.id} for ${wsSlug}`;
    const checkCommand =
      job !== null && job.checkCommand !== null && job.checkCommand.trim().length > 0
        ? ["sh", "-c", job.checkCommand]
        : undefined;
    return { djinn, job, prompt, checkCommand };
  }

  /** Dispatch a queued or resumable run to a capable online worker. */
  dispatchRun(run: RunRecord, nowIso: string = new Date().toISOString()): WorkerConnection | null {
    const ws = this.store.getWorkspace(run.workspaceId);
    const wsSlug = ws?.slug ?? run.workspaceId;
    const conn = this.selectWorkerForDriver(run.isolation, wsSlug, run.workspaceId);
    if (conn === null) return null;
    const { djinn, job, prompt, checkCommand } = this.prepareRunPrompt(run, wsSlug, nowIso);
    const effectiveTrustLabel =
      run.trustLabel ?? (job?.readsUntrustedExt === true ? "untrusted_external" : undefined);
    this.store.updateRun(
      run.id,
      effectiveTrustLabel !== undefined && run.trustLabel === undefined
        ? { workerId: conn.workerId, status: "running", trustLabel: effectiveTrustLabel }
        : { workerId: conn.workerId, status: "running" },
    );
    if (djinn !== null) {
      transitionDjinnStatus(this.store, run.djinnId, "running", nowIso);
    }

    this.sendFrame(
      conn.socket,
      buildJobDispatchFrame({
        runId: run.id,
        djinnId: run.djinnId,
        workspaceId: run.workspaceId,
        idempotencyKey: run.idempotencyKey,
        driver: run.isolation,
        branchRef: run.branchRef,
        attempt: run.attempt ?? 1,
        runStartSha: run.runStartSha ?? null,
        pinnedImageDigest: run.pinnedImageDigest ?? null,
        fastPathPin: job !== null ? (job.fastPathPin ?? null) : undefined,
        trustLabel: effectiveTrustLabel,
        repoSlug: wsSlug,
        prompt,
        checkCommand,
        requestedModel: djinn?.model,
        skillPath: job?.skillPath ?? undefined,
        readsUntrustedExt: job?.readsUntrustedExt === true ? true : undefined,
        fixedAllowedUrls:
          job !== null && job.fixedAllowedUrls !== undefined && job.fixedAllowedUrls.length > 0
            ? job.fixedAllowedUrls
            : undefined,
      }),
    );
    return conn;
  }

  /** Dispatch all queued runs that match a currently online worker. */
  dispatchQueuedRuns(nowIso: string = new Date().toISOString()): number {
    let dispatched = 0;
    for (const run of this.store.listRuns()) {
      if (run.status !== "queued") continue;
      if (this.dispatchRun(run, nowIso) !== null) {
        dispatched += 1;
      }
    }
    return dispatched;
  }

  /** Dispatch a `job.thaw` frame for an existing run to a capable online worker. */
  thawRun(opts: {
    readonly run: RunRecord;
    readonly resumeFromTurn: number;
    readonly bundleBlobId: string | null;
    readonly cassetteBlobId: string | null;
    readonly nowIso?: string;
  }): WorkerConnection | null {
    const nowIso = opts.nowIso ?? new Date().toISOString();
    const ws = this.store.getWorkspace(opts.run.workspaceId);
    const wsSlug = ws?.slug ?? opts.run.workspaceId;
    const conn = this.selectWorkerForDriver(opts.run.isolation, wsSlug, opts.run.workspaceId);
    if (conn === null) return null;

    const { djinn, job, prompt, checkCommand } = this.prepareRunPrompt(opts.run, wsSlug, nowIso);
    const effectiveTrustLabel =
      opts.run.trustLabel ?? (job?.readsUntrustedExt === true ? "untrusted_external" : undefined);
    this.store.updateRun(
      opts.run.id,
      effectiveTrustLabel !== undefined && opts.run.trustLabel === undefined
        ? { workerId: conn.workerId, status: "running", trustLabel: effectiveTrustLabel }
        : { workerId: conn.workerId, status: "running" },
    );
    if (djinn !== null) {
      transitionDjinnStatus(this.store, opts.run.djinnId, "running", nowIso);
    }

    const frame: MutableJobThawFrame = {
      type: "job.thaw",
      runId: opts.run.id,
      djinnId: opts.run.djinnId,
      workspaceId: opts.run.workspaceId,
      attempt: opts.run.attempt ?? 1,
      driver: opts.run.isolation,
      branchRef: opts.run.branchRef,
      runStartSha: opts.run.runStartSha ?? null,
      pinnedImageDigest: opts.run.pinnedImageDigest ?? null,
      bundleBlobId: opts.bundleBlobId,
      cassetteBlobId: opts.cassetteBlobId,
      resumeFromTurn: opts.resumeFromTurn,
      repoSlug: wsSlug,
      prompt,
    };
    if (effectiveTrustLabel !== undefined) frame.trustLabel = effectiveTrustLabel;
    if (opts.run.taintSourceEventIds !== undefined) {
      frame.taintSourceEventIds = [...opts.run.taintSourceEventIds];
    }
    if (checkCommand !== undefined) frame.checkCommand = checkCommand;
    if (djinn?.model !== undefined) frame.requestedModel = djinn.model;
    if (job?.skillPath !== undefined && job.skillPath !== null) frame.skillPath = job.skillPath;
    if (job?.readsUntrustedExt === true) frame.readsUntrustedExt = true;
    if (job !== null && job.fixedAllowedUrls !== undefined && job.fixedAllowedUrls.length > 0) {
      frame.fixedAllowedUrls = [...job.fixedAllowedUrls];
    }

    this.sendFrame(conn.socket, frame);
    return conn;
  }

  /** Send a `taint.sealed` frame to the active worker holding `runId`. */
  sendTaintSealed(opts: {
    readonly runId: string;
    readonly attempt: number;
    readonly fixedAllowedUrls: readonly string[];
    readonly sourceEventIds: readonly string[];
  }): boolean {
    const run = this.store.getRun(opts.runId);
    if (run === null || run.workerId === null) return false;
    if (isStaleAttempt(run, opts.attempt)) return false;
    const conn = this.byWorkerId.get(run.workerId);
    if (conn === undefined) return false;
    this.sendFrame(conn.socket, {
      type: "taint.sealed",
      runId: opts.runId,
      attempt: opts.attempt,
      trustLabel: "untrusted_external",
      fixedAllowedUrls: [...opts.fixedAllowedUrls],
      sourceEventIds: [...opts.sourceEventIds],
    });
    return true;
  }

  /** Forward a steering mailbox message immediately to the worker running `msg.djinnId`. */
  deliverMailboxToRunningDjinn(msg: DjinnMessageRecord): boolean {
    const active = this.store
      .listRuns()
      .find((r) => r.djinnId === msg.djinnId && (r.status === "running" || r.status === "waiting_human"));
    if (active === undefined || active.workerId === null) return false;
    const conn = this.byWorkerId.get(active.workerId);
    if (conn === undefined) return false;
    const frame: ControlToWorkerFrame =
      msg.trustLabel !== undefined
        ? {
            type: "djinn.mailbox_deliver",
            djinnId: msg.djinnId,
            messageId: msg.id,
            zone: msg.zone,
            trustLabel: msg.trustLabel,
            body: msg.body,
            branchRef: msg.branchRef,
          }
        : {
            type: "djinn.mailbox_deliver",
            djinnId: msg.djinnId,
            messageId: msg.id,
            zone: msg.zone,
            body: msg.body,
            branchRef: msg.branchRef,
          };
    this.sendFrame(conn.socket, frame);
    return true;
  }

  /** Send an approval resolution back to the worker holding the run, or unblock an orphaned run on denial/expiry. */
  notifyApprovalResolved(opts: {
    readonly approvalId: string;
    readonly decision: "approved" | "denied";
    readonly note: string | null;
  }): boolean {
    const approval = this.store.getApproval(opts.approvalId);
    if (approval === null) return false;
    const run = this.store.getRun(approval.runId);
    if (run === null) return false;
    if ((approval.attempt ?? 1) !== (run.attempt ?? 1)) return false;
    const nowIso = new Date().toISOString();
    const conn = run.workerId !== null ? this.byWorkerId.get(run.workerId) : undefined;
    if (conn === undefined) {
      if (opts.decision === "denied") {
        unblockWaitingRunAfterRejection(
          this.store,
          run.id,
          run.djinnId,
          opts.note ?? "approval denied",
          nowIso,
        );
      }
      return false;
    }
    if (run.status === "waiting_approval") {
      this.store.updateRun(run.id, { status: "running" });
      if (this.store.getDjinn(run.djinnId) !== null) {
        transitionDjinnStatus(this.store, run.djinnId, "running", nowIso);
      }
    }
    this.sendFrame(conn.socket, {
      type: "approval.resolved",
      approvalId: opts.approvalId,
      decision: opts.decision,
      note: opts.note,
    });
    return true;
  }

  /** Mark workers silent past `maxSilentMs` offline so interrupted runs can resume on reconnect. */
  pruneStaleWorkers(
    nowMs: number = Date.now(),
    maxSilentMs: number = WORKER_STALE_MULTIPLIER * WS_HEARTBEAT_INTERVAL_MS,
  ): readonly string[] {
    const pruned: string[] = [];
    for (const [workerId, conn] of this.byWorkerId.entries()) {
      if (nowMs - conn.lastHeartbeatMs <= maxSilentMs) continue;
      pruned.push(workerId);
      this.byWorkerId.delete(workerId);
      this.socketToWorkerId.delete(conn.socket);
      conn.socket.close(1001, "heartbeat timeout");
      const record = this.store.getWorker(workerId);
      if (record !== null) {
        this.store.upsertWorker({ ...record, status: "offline" });
      }
    }
    // Also mark orphaned 'online' worker rows (e.g. hydrated from Postgres across restart) offline.
    for (const record of this.store.listWorkers()) {
      if (record.status !== "online" || this.byWorkerId.has(record.id)) continue;
      const hbMs = Date.parse(record.lastHeartbeatAt);
      if (Number.isNaN(hbMs) || nowMs - hbMs > maxSilentMs) {
        this.store.upsertWorker({ ...record, status: "offline" });
        pruned.push(record.id);
      }
    }
    return pruned;
  }

  onlineCount(): number {
    return this.byWorkerId.size;
  }
}
