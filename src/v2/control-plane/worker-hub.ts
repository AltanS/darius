/**
 * Control Plane Worker WebSocket Hub:
 * - Tracks online workers, advertised drivers (`container`, `microvm`), and 25s heartbeats.
 * - Routes runs strictly to workers supporting the required isolation driver.
 * - Forces all worker-emitted run events into `zone = 'untrusted'`.
 * - Delivers mid-flight operator steering frames to active runs immediately.
 */

import type { IsolationDriver } from "../contracts/events.ts";
import {
  buildJobDispatchFrame,
  parseWorkerFrameJson,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_PROTOCOL_VERSION,
  type ControlToWorkerFrame,
} from "../contracts/worker-ws.ts";
import { drainDjinnMailbox, transitionDjinnStatus } from "./djinn-engine.ts";
import type { McpEventsHub } from "./mcp-events-hub.ts";
import { recordRunFailureAndCheckBlock, recordRunSuccess } from "./scheduler.ts";
import type { ControlPlaneStore, DjinnMessageRecord, RunRecord } from "./store.ts";

export interface WorkerSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export interface WorkerConnection {
  readonly workerId: string;
  readonly drivers: readonly IsolationDriver[];
  readonly repos: readonly string[];
  readonly socket: WorkerSocket;
  lastHeartbeatMs: number;
}

export type HandleMessageResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export const WORKER_STALE_MULTIPLIER = 3;

export class WorkerHub {
  private readonly store: ControlPlaneStore;
  private readonly eventsHub: McpEventsHub;
  private readonly byWorkerId = new Map<string, WorkerConnection>();
  private readonly socketToWorkerId = new Map<WorkerSocket, string>();

  constructor(store: ControlPlaneStore, eventsHub: McpEventsHub) {
    this.store = store;
    this.eventsHub = eventsHub;
  }

  private sendFrame(socket: WorkerSocket, frame: ControlToWorkerFrame): void {
    socket.send(JSON.stringify(frame));
  }

  /** Disconnect a closed worker socket and mark the worker offline cleanly. */
  handleDisconnect(socket: WorkerSocket): void {
    const workerId = this.socketToWorkerId.get(socket);
    this.socketToWorkerId.delete(socket);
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
        const prev = this.byWorkerId.get(frame.workerId);
        if (prev !== undefined && prev.socket !== socket) {
          this.socketToWorkerId.delete(prev.socket);
          prev.socket.close(1000, "replaced by reconnect");
        }
        const repos = frame.repos ?? [];
        const conn: WorkerConnection = {
          workerId: frame.workerId,
          drivers: frame.drivers,
          repos,
          socket,
          lastHeartbeatMs: now.getTime(),
        };
        this.byWorkerId.set(frame.workerId, conn);
        this.socketToWorkerId.set(socket, frame.workerId);
        this.store.upsertWorker({
          id: frame.workerId,
          name: frame.workerId,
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
        return { ok: true };
      }
      case "worker.heartbeat": {
        const conn = this.byWorkerId.get(frame.workerId);
        if (conn !== undefined) conn.lastHeartbeatMs = now.getTime();
        const existing = this.store.getWorker(frame.workerId);
        if (existing !== null) {
          this.store.upsertWorker({ ...existing, status: "online", lastHeartbeatAt: nowIso });
        }
        this.sendFrame(socket, { type: "control.pong", receivedAt: nowIso });
        return { ok: true };
      }
      case "run.event": {
        const run = this.store.getRun(frame.runId);
        if (run === null) return { ok: false, error: `unknown run ${frame.runId}` };
        // Security invariant: worker frames can never author `trusted` events.
        this.store.appendEvent({
          workspaceId: run.workspaceId,
          djinnId: frame.djinnId,
          runId: frame.runId,
          kind: "djinn.turn",
          zone: "untrusted",
          isHumanOperator: false,
          sourceEventIds: [],
          payload: { workerKind: frame.kind, data: frame.payload },
          createdAt: nowIso,
        });
        return { ok: true };
      }
      case "run.branch_committed": {
        this.store.updateRun(frame.runId, { branchRef: frame.branchRef, commitSha: frame.commitSha });
        return { ok: true };
      }
      case "run.completed": {
        const run = this.store.updateRun(frame.runId, {
          status: "succeeded",
          costUsd: frame.costUsd,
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
          isHumanOperator: false,
          sourceEventIds: [],
          payload: {
            body: frame.summary,
            branchRef: run.branchRef,
            commitSha: run.commitSha,
            costUsd: frame.costUsd,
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
            costUsd: frame.costUsd,
          },
          timestamp: nowIso,
        });
        return { ok: true };
      }
      case "run.failed": {
        const run = this.store.updateRun(frame.runId, {
          status: "failed",
          failureReason: frame.reason,
          costUsd: frame.costUsd,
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
          isHumanOperator: false,
          sourceEventIds: [],
          payload: {
            body: `Task Djinn failed: ${frame.reason}`,
            branchRef: run.branchRef,
            commitSha: run.commitSha,
            costUsd: frame.costUsd,
            toolsUsed: [],
          },
          createdAt: nowIso,
        });
        return { ok: true };
      }
      case "approval.requested": {
        const run = this.store.getRun(frame.runId);
        if (run === null) return { ok: false, error: `unknown run ${frame.runId}` };
        this.store.createApproval({
          id: frame.approvalId,
          workspaceId: run.workspaceId,
          djinnId: frame.djinnId,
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
        });
        this.store.updateRun(frame.runId, { status: "waiting_approval" });
        if (this.store.getDjinn(frame.djinnId) !== null) {
          transitionDjinnStatus(this.store, frame.djinnId, "waiting_human", nowIso);
        }
        this.eventsHub.publish({
          name: "approval.requested",
          workspaceId: run.workspaceId,
          data: {
            approvalId: frame.approvalId,
            runId: frame.runId,
            djinnId: frame.djinnId,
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
   * and satisfies repo-affinity routing for `workspaceSlug` when provided.
   */
  selectWorkerForDriver(driver: IsolationDriver, workspaceSlug?: string): WorkerConnection | null {
    const capable: WorkerConnection[] = [];
    for (const conn of this.byWorkerId.values()) {
      if (conn.drivers.includes(driver)) capable.push(conn);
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

  /** Dispatch a queued or resumable run to a capable online worker. */
  dispatchRun(run: RunRecord, nowIso: string = new Date().toISOString()): WorkerConnection | null {
    const ws = this.store.getWorkspace(run.workspaceId);
    const wsSlug = ws?.slug ?? run.workspaceId;
    const conn = this.selectWorkerForDriver(run.isolation, wsSlug);
    if (conn === null) return null;
    this.store.updateRun(run.id, { workerId: conn.workerId, status: "running" });
    const djinn = this.store.getDjinn(run.djinnId);
    if (djinn !== null) {
      transitionDjinnStatus(this.store, run.djinnId, "running", nowIso);
    }
    const job = run.jobId !== null ? this.store.getJob(run.jobId) : null;
    const initialMessages = djinn !== null && djinn.role === "task" ? drainDjinnMailbox(this.store, djinn.id, nowIso) : [];
    const promptLines: string[] = [];
    if (djinn !== null) promptLines.push(`Task: ${djinn.title}`);
    if (job !== null) promptLines.push(`Job: ${job.title} (${job.slug})`);
    if (run.branchRef !== null) promptLines.push(`Branch: ${run.branchRef}`);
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

    this.sendFrame(
      conn.socket,
      buildJobDispatchFrame({
        runId: run.id,
        djinnId: run.djinnId,
        workspaceId: run.workspaceId,
        idempotencyKey: run.idempotencyKey,
        driver: run.isolation,
        branchRef: run.branchRef,
        repoSlug: wsSlug,
        prompt,
        checkCommand,
        requestedModel: djinn?.model,
      }),
    );
    return conn;
  }

  /** Forward a steering mailbox message immediately to the worker running `msg.djinnId`. */
  deliverMailboxToRunningDjinn(msg: DjinnMessageRecord): boolean {
    const active = this.store
      .listRuns()
      .find((r) => r.djinnId === msg.djinnId && (r.status === "running" || r.status === "waiting_human"));
    if (active === undefined || active.workerId === null) return false;
    const conn = this.byWorkerId.get(active.workerId);
    if (conn === undefined) return false;
    this.sendFrame(conn.socket, {
      type: "djinn.mailbox_deliver",
      djinnId: msg.djinnId,
      messageId: msg.id,
      zone: msg.zone,
      body: msg.body,
      branchRef: msg.branchRef,
    });
    return true;
  }

  /** Send a human approval resolution back to the worker holding the run. */
  notifyApprovalResolved(opts: {
    readonly approvalId: string;
    readonly decision: "approved" | "denied";
    readonly note: string | null;
  }): boolean {
    const approval = this.store.getApproval(opts.approvalId);
    if (approval === null) return false;
    const run = this.store.getRun(approval.runId);
    if (run === null || run.workerId === null) return false;
    const conn = this.byWorkerId.get(run.workerId);
    if (conn === undefined) return false;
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
