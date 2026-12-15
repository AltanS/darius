/**
 * Thin Machine Worker daemon for darius v2.
 * Connects outbound to the Control Plane over WebSocket, sends 25-second heartbeats,
 * executes dispatched jobs inside `SandboxDriver` + git worktrees + `PiModelProvider`,
 * handles mid-flight steering and approval frames, and commits changes outside the sandbox.
 */

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { IsolationDriver } from "../contracts/events.ts";
import type { SandboxDriver } from "../contracts/sandbox.ts";
import {
  parseControlFrameJson,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_PROTOCOL_VERSION,
  type WorkerToControlFrame,
} from "../contracts/worker-ws.ts";
import { errorMessage } from "../../runtime.ts";
import {
  runPiJob,
  type ApprovalDecision,
  type CapabilityPolicyMap,
  type PiModelProvider,
} from "./pi-runtime.ts";
import { commitWorktreeChanges, prepareRepoWorktree, removeRepoWorktree, type WorktreeLease } from "./worktree.ts";
import { connectWorkerWebSocket, type WorkerWsClient } from "./ws-client.ts";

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
}

export interface WorkerDaemonConfig {
  readonly workerId: string;
  readonly controlPlaneWsUrl: string;
  readonly authToken?: string | null;
  readonly drivers: readonly IsolationDriver[];
  readonly repos?: readonly string[];
  readonly sandboxDriver: SandboxDriver;
  readonly provider: PiModelProvider;
  readonly providerFactory?: (opts: {
    readonly runId: string;
    readonly workspaceId: string;
    readonly djinnId: string;
    readonly requestedModel?: string | null;
  }) => PiModelProvider;
  readonly resolveJobPlan: (opts: {
    readonly runId: string;
    readonly djinnId: string;
    readonly workspaceId: string;
    readonly repoSlug?: string;
    readonly branchRef: string | null;
    readonly prompt?: string;
    readonly checkCommand?: readonly string[];
    readonly requestedModel?: string | null;
  }) => WorkerJobPlan;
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

interface ActiveRunState {
  readonly runId: string;
  readonly djinnId: string;
  readonly steeringQueue: string[];
  readonly pendingApprovals: Map<string, (decision: ApprovalDecision) => void>;
}

export class WorkerDaemon {
  private readonly cfg: WorkerDaemonConfig;
  private client: WorkerWsClient | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private readonly activeRuns = new Map<string, ActiveRunState>();
  private readonly activeByDjinn = new Map<string, ActiveRunState>();

  constructor(cfg: WorkerDaemonConfig) {
    this.cfg = cfg;
  }

  private sendFrame(frame: WorkerToControlFrame): void {
    this.client?.send(JSON.stringify(frame));
  }

  /** Connect to the Control Plane and register with `worker.hello`. */
  async start(): Promise<void> {
    this.stopped = false;
    this.client = await connectWorkerWebSocket(this.cfg.controlPlaneWsUrl, {
      authToken: this.cfg.authToken,
      onMessage: (text) => {
        this.handleControlMessage(text);
      },
      onClose: () => {
        if (!this.stopped) {
          this.stopHeartbeat();
          this.cfg.onDisconnect?.();
        }
      },
    });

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

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopHeartbeat();
    this.client?.close();
    this.client = null;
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
        if (active !== undefined) active.steeringQueue.push(frame.body);
        return;
      }
      case "approval.resolved": {
        for (const run of this.activeRuns.values()) {
          const resolver = run.pendingApprovals.get(frame.approvalId);
          if (resolver !== undefined) {
            run.pendingApprovals.delete(frame.approvalId);
            resolver({ approved: frame.decision === "approved", note: frame.note });
            return;
          }
        }
        return;
      }
      case "job.cancel": {
        const active = this.activeRuns.get(frame.runId);
        if (active !== undefined) {
          for (const resolveApproval of active.pendingApprovals.values()) {
            resolveApproval({ approved: false, note: frame.reason });
          }
          active.pendingApprovals.clear();
        }
        return;
      }
      case "job.dispatch": {
        void this.executeDispatchedRun(frame);
      }
    }
  }

  private async executeDispatchedRun(frame: {
    readonly runId: string;
    readonly djinnId: string;
    readonly workspaceId: string;
    readonly driver: IsolationDriver;
    readonly branchRef: string | null;
    readonly repoSlug?: string;
    readonly prompt?: string;
    readonly checkCommand?: readonly string[];
    readonly requestedModel?: string | null;
  }): Promise<void> {
    const state: ActiveRunState = {
      runId: frame.runId,
      djinnId: frame.djinnId,
      steeringQueue: [],
      pendingApprovals: new Map(),
    };
    this.activeRuns.set(frame.runId, state);
    this.activeByDjinn.set(frame.djinnId, state);

    const worktreeRoot = mkdtempSync(join(tmpdir(), "darius-v2-run-"));
    let lease: WorktreeLease | null = null;

    try {
      const plan = this.cfg.resolveJobPlan({
        runId: frame.runId,
        djinnId: frame.djinnId,
        workspaceId: frame.workspaceId,
        repoSlug: frame.repoSlug,
        branchRef: frame.branchRef,
        prompt: frame.prompt,
        checkCommand: frame.checkCommand,
        requestedModel: frame.requestedModel,
      });

      const branchRef = frame.branchRef ?? `darius/run-${frame.runId}`;
      lease = prepareRepoWorktree({
        repoPath: plan.repoPath,
        repoSlug: plan.repoSlug,
        worktreeRoot,
        branchRef,
        source: branchRef.startsWith("darius/") ? "djinn" : "operator_manual",
      });

      const sandbox = await this.cfg.sandboxDriver.create({
        runId: frame.runId,
        workspaceId: frame.workspaceId,
        driver: frame.driver,
        networkMode: "none",
        readsUntrustedExternal: plan.readsUntrustedExternal ?? false,
        allowMutatingCapabilities: false,
        mounts: [{ repoSlug: plan.repoSlug, worktreePath: lease.worktreePath, readOnly: false }],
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
                requestedModel: frame.requestedModel,
              })
            : this.cfg.provider;
        const result = await runPiJob({
          runId: frame.runId,
          djinnId: frame.djinnId,
          prompt: plan.prompt,
          systemPrompt: plan.systemPrompt,
          sandbox,
          provider,
          checkCommand: plan.checkCommand,
          capabilityPolicy: plan.capabilityPolicy ?? {},
          maxTurns: plan.maxTurns ?? 10,
          maxSpendUsd: plan.maxSpendUsd ?? 2,
          drainSteeringMessages: () => state.steeringQueue.splice(0, state.steeringQueue.length),
          onApprovalRequired: async (call) => {
            const approvalId = `apr_${randomUUID().slice(0, 12)}`;
            this.sendFrame({
              type: "approval.requested",
              runId: frame.runId,
              djinnId: frame.djinnId,
              approvalId,
              capability: call.name,
              summary: `Djinn requested capability ${call.name}`,
            });
            return new Promise<ApprovalDecision>((resolve) => {
              state.pendingApprovals.set(approvalId, resolve);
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
            });
          },
        });

        // Worker commits sandbox edits outside the sandbox on the order branch.
        const commit = commitWorktreeChanges({
          lease,
          message: `darius djinn: ${result.summary.slice(0, 72)}`,
        });
        if (commit.committed) {
          this.sendFrame({
            type: "run.branch_committed",
            runId: frame.runId,
            repoSlug: lease.repoSlug,
            branchRef: lease.branchRef,
            commitSha: commit.commitSha,
          });
        }

        if (result.outcome === "succeeded") {
          this.sendFrame({
            type: "run.completed",
            runId: frame.runId,
            summary: result.summary,
            costUsd: result.costUsd,
          });
        } else {
          this.sendFrame({
            type: "run.failed",
            runId: frame.runId,
            reason: result.summary,
            costUsd: result.costUsd,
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
      });
    } finally {
      if (lease !== null) removeRepoWorktree(lease);
      rmSync(worktreeRoot, { recursive: true, force: true });
      this.activeRuns.delete(frame.runId);
      this.activeByDjinn.delete(frame.djinnId);
    }
  }
}
