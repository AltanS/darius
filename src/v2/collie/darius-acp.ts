/**
 * Plug 1: Stateless `darius acp --project <project_id>` ACP JSON-RPC 2.0 server
 * over newline-delimited stdio attached to Bay Postgres.
 *
 * Protocol invariants:
 * - Supports `initialize`, `session/new`, `session/load` (with `after_seq`
 *   idempotent replay), `session/prompt`, `session/cancel`, and streaming
 *   `session/update` notifications carrying strictly monotonic Bay `event_seq`.
 * - Preflight verifies `project_id` (`prj_<16hex>`) against `project_bindings`
 *   (`verified_by IS NOT NULL`); fails closed on mismatch or unverified binding.
 * - Bay disconnect mid-prompt cleanly finishes every open `session/prompt` with
 *   `{ stopReason: "cancelled" }`, keeps stdio alive, and reconnects with bounded
 *   exponential backoff.
 * - Single durable approval path: durable Candles, proposals, and `runner_propose`
 *   go ONLY over Wire v2 Hill (`external_id = candle_id`), NEVER duplicated via
 *   ephemeral ACP `elicitation/create`.
 */

import { randomUUID } from "node:crypto";

import type { JsonValue } from "../../core/model.ts";
import { VERSION } from "../../version.ts";
import {
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  type JsonRecord,
} from "../contracts/json.ts";
import { ensureWorkspaceMasterDjinn } from "../control-plane/djinn-engine.ts";
import type { ControlPlaneStore, StoredEventRecord } from "../control-plane/store.ts";

export const ACP_PROTOCOL_VERSION = "1.0";
export const PROJECT_ID_RE = /^prj_[0-9a-f]{16}$/u;

export interface AcpReplayEvent {
  readonly eventSeq: number;
  readonly eventId: string;
  readonly kind: string;
  readonly originTrust: string;
  readonly text: string;
  readonly createdAt: string;
}

export interface AcpPromptExecutionResult {
  readonly reply: string;
  readonly events: readonly AcpReplayEvent[];
}

export interface AcpBayBackend {
  /** Verify immutable project_id -> workspace_id binding on Bay (must be verified_by != null). */
  verifyProjectBinding(projectId: string): Promise<{
    readonly ok: true;
    readonly workspaceId: string;
    readonly projectId: string;
    readonly verifiedBy: string;
  } | {
    readonly ok: false;
    readonly error: string;
  }>;
  /** List persisted Bay events strictly after `afterSeq` in monotonic `eventSeq` order. */
  listEventsAfter(workspaceId: string, afterSeq: number): Promise<readonly AcpReplayEvent[]>;
  /** Submit a prompt to the workspace Djinn on Bay. */
  sendPrompt(opts: {
    readonly workspaceId: string;
    readonly sessionId: string;
    readonly prompt: string;
    readonly signal: AbortSignal;
  }): Promise<AcpPromptExecutionResult>;
  /** Optional reconnect probe used during bounded backoff recovery. */
  ping?(): Promise<boolean>;
}

export interface AcpBackoffConfig {
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxAttempts: number;
}

export interface DariusAcpServerOptions {
  readonly projectId: string;
  readonly backend: AcpBayBackend;
  readonly emitLine: (jsonLine: string) => void;
  readonly backoff?: Partial<AcpBackoffConfig>;
  readonly sleepFn?: (ms: number) => Promise<void>;
}

interface PendingPromptState {
  readonly rpcId: string | number;
  readonly sessionId: string;
  readonly controller: AbortController;
  settled: boolean;
}

function eventToReplayItem(ev: StoredEventRecord): AcpReplayEvent {
  const text = isString(ev.payload.body)
    ? ev.payload.body
    : isString(ev.payload.summary)
      ? ev.payload.summary
      : isString(ev.payload.note)
        ? ev.payload.note
        : JSON.stringify(ev.payload);
  return {
    eventSeq: ev.seq,
    eventId: ev.event_id,
    kind: ev.kind,
    originTrust: ev.originTrust ?? ev.origin_trust ?? (ev.zone === "trusted" ? "human_verified" : "external_untrusted"),
    text,
    createdAt: ev.created_at,
  };
}

/** Build a direct in-process `AcpBayBackend` backed by `ControlPlaneStore` for local/SSH attach and tests. */
export function createStoreAcpBayBackend(opts: {
  readonly store: ControlPlaneStore;
  readonly onPrompt?: (input: {
    readonly workspaceId: string;
    readonly prompt: string;
    readonly signal: AbortSignal;
  }) => Promise<string>;
}): AcpBayBackend {
  return {
    async verifyProjectBinding(projectId: string) {
      if (!PROJECT_ID_RE.test(projectId)) {
        return { ok: false, error: `invalid Collie project_id '${projectId}' (expected prj_<16hex>)` };
      }
      const binding = opts.store.findWorkspaceByProjectId(projectId);
      if (binding === null) {
        return { ok: false, error: `project_id '${projectId}' has no project_bindings entry on Bay` };
      }
      if (binding.verifiedBy === null || binding.verifiedBy.trim().length === 0) {
        return { ok: false, error: `project_id '${projectId}' binding is unverified (verified_by is null)` };
      }
      return {
        ok: true,
        workspaceId: binding.workspaceId,
        projectId: binding.projectId,
        verifiedBy: binding.verifiedBy,
      };
    },
    async listEventsAfter(workspaceId: string, afterSeq: number): Promise<readonly AcpReplayEvent[]> {
      return opts.store
        .listEventsSince(afterSeq, workspaceId)
        .filter((ev) => (ev.quarantinedAt ?? ev.quarantined_at ?? null) === null)
        .toSorted((a, b) => a.seq - b.seq)
        .map(eventToReplayItem);
    },
    async sendPrompt(req): Promise<AcpPromptExecutionResult> {
      const nowIso = new Date().toISOString();
      const djinn = ensureWorkspaceMasterDjinn(opts.store, req.workspaceId, nowIso);
      const userEv = opts.store.appendEvent({
        workspaceId: req.workspaceId,
        djinnId: djinn.id,
        runId: null,
        kind: "djinn.message",
        zone: "trusted",
        trustLabel: "trusted",
        originTrust: "human_verified",
        parentEventIds: [],
        isHumanOperator: true,
        sourceEventIds: [],
        payload: { body: req.prompt, via: "acp", sessionId: req.sessionId },
        createdAt: nowIso,
      });

      const replyText =
        opts.onPrompt !== undefined
          ? await opts.onPrompt({ workspaceId: req.workspaceId, prompt: req.prompt, signal: req.signal })
          : `Acknowledged: ${req.prompt}`;

      if (req.signal.aborted) {
        throw new Error("prompt aborted");
      }

      const replyEv = opts.store.appendEvent({
        workspaceId: req.workspaceId,
        djinnId: djinn.id,
        runId: null,
        kind: "djinn.reply",
        zone: "untrusted",
        trustLabel: "untrusted_internal",
        originTrust: "internal_tool",
        parentEventIds: [userEv.event_id],
        isHumanOperator: false,
        sourceEventIds: [userEv.event_id],
        payload: { body: replyText, via: "acp", sessionId: req.sessionId },
        createdAt: new Date().toISOString(),
      });

      return {
        reply: replyText,
        events: [eventToReplayItem(userEv), eventToReplayItem(replyEv)],
      };
    },
    async ping(): Promise<boolean> {
      return true;
    },
  };
}

/**
 * Stateless ACP JSON-RPC 2.0 server attached to Bay Postgres via `AcpBayBackend`.
 */
export class DariusAcpServer {
  private readonly projectId: string;
  private readonly backend: AcpBayBackend;
  private readonly emitLine: (jsonLine: string) => void;
  private readonly backoff: AcpBackoffConfig;
  private readonly sleepFn: (ms: number) => Promise<void>;

  private boundWorkspaceId: string | null = null;
  private activeSessionId: string | null = null;
  private lastDeliveredSeq = 0;
  private connected = true;
  private reconnecting = false;
  private reconnectAttempts = 0;
  private readonly pendingPrompts = new Map<string, PendingPromptState>();

  constructor(opts: DariusAcpServerOptions) {
    this.projectId = opts.projectId;
    this.backend = opts.backend;
    this.emitLine = opts.emitLine;
    this.backoff = {
      initialDelayMs: opts.backoff?.initialDelayMs ?? 100,
      maxDelayMs: opts.backoff?.maxDelayMs ?? 5_000,
      maxAttempts: opts.backoff?.maxAttempts ?? 5,
    };
    this.sleepFn = opts.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get reconnectAttemptCount(): number {
    return this.reconnectAttempts;
  }

  get currentLastSeq(): number {
    return this.lastDeliveredSeq;
  }

  /** Preflight binding verification before accepting stdio prompts. */
  async preflight(): Promise<{ readonly ok: true; readonly workspaceId: string } | { readonly ok: false; readonly error: string }> {
    const res = await this.backend.verifyProjectBinding(this.projectId);
    if (!res.ok) return res;
    if (res.projectId !== this.projectId) {
      return { ok: false, error: `project_id mismatch: expected '${this.projectId}', got '${res.projectId}'` };
    }
    this.boundWorkspaceId = res.workspaceId;
    return { ok: true, workspaceId: res.workspaceId };
  }

  private sendJson(payload: JsonValue): void {
    this.emitLine(JSON.stringify(payload));
  }

  private sendResult(id: string | number, result: JsonValue): void {
    this.sendJson({ jsonrpc: "2.0", id, result });
  }

  private sendError(id: string | number | null, code: number, message: string): void {
    this.sendJson({ jsonrpc: "2.0", id, error: { code, message } });
  }

  private emitSessionUpdate(sessionId: string, ev: AcpReplayEvent): boolean {
    if (ev.eventSeq <= this.lastDeliveredSeq) return false;
    this.lastDeliveredSeq = ev.eventSeq;
    this.sendJson({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        event_seq: ev.eventSeq,
        eventId: ev.eventId,
        kind: ev.kind,
        originTrust: ev.originTrust,
        text: ev.text,
        createdAt: ev.createdAt,
      },
    });
    return true;
  }

  /**
   * Handle Bay disconnect: immediately finish EVERY open `session/prompt` with
   * `{ stopReason: "cancelled" }`, keep stdio alive, and reconnect with bounded backoff.
   */
  async handleBayDisconnect(reason: string = "bay_disconnected"): Promise<boolean> {
    this.connected = false;
    for (const [key, pending] of this.pendingPrompts.entries()) {
      if (pending.settled) continue;
      pending.settled = true;
      pending.controller.abort();
      this.pendingPrompts.delete(key);
      this.sendResult(pending.rpcId, {
        stopReason: "cancelled",
        reason,
        lastEventSeq: this.lastDeliveredSeq,
      });
    }

    if (this.reconnecting) return false;
    this.reconnecting = true;
    try {
      let delayMs = this.backoff.initialDelayMs;
      for (let attempt = 1; attempt <= this.backoff.maxAttempts; attempt += 1) {
        this.reconnectAttempts += 1;
        await this.sleepFn(delayMs);
        const healthy =
          this.backend.ping !== undefined
            ? await this.backend.ping().catch(() => false)
            : (await this.backend.verifyProjectBinding(this.projectId).catch(() => ({ ok: false as const }))).ok;
        if (healthy) {
          this.connected = true;
          return true;
        }
        delayMs = Math.min(this.backoff.maxDelayMs, delayMs * 2);
      }
      return false;
    } finally {
      this.reconnecting = false;
    }
  }

  /** Process one newline-delimited JSON-RPC 2.0 ACP line from stdin. */
  async handleLine(rawLine: string): Promise<void> {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) return;

    let parsed: JsonValue;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      this.sendError(null, -32700, "Parse error");
      return;
    }
    if (!isJsonRecord(parsed) || parsed.jsonrpc !== "2.0" || !isString(parsed.method)) {
      this.sendError(null, -32600, "Invalid Request");
      return;
    }

    const rawId = parsed.id;
    const rpcId: string | number | null =
      isString(rawId) || isFiniteNumber(rawId) ? rawId : null;
    const params: JsonRecord = isJsonRecord(parsed.params) ? parsed.params : {};
    const method = parsed.method;

    // Never allow ephemeral ACP elicitation/create; durable approvals go over Wire v2 Hill only.
    if (method === "elicitation/create") {
      if (rpcId !== null) {
        this.sendError(
          rpcId,
          -32601,
          "elicitation/create is disabled; durable approvals route exclusively via Collie Wire v2 Hill",
        );
      }
      return;
    }

    if (method === "initialize") {
      if (rpcId === null) return;
      const check = await this.preflight();
      if (!check.ok) {
        this.sendError(rpcId, -32001, check.error);
        return;
      }
      this.sendResult(rpcId, {
        protocolVersion: ACP_PROTOCOL_VERSION,
        serverInfo: { name: "darius-acp", version: VERSION },
        capabilities: {
          loadSession: true,
          elicitation: false,
          durableApprovalTransport: "collie_wire_v2_hill",
        },
        projectId: this.projectId,
        workspaceId: check.workspaceId,
      });
      return;
    }

    if (this.boundWorkspaceId === null) {
      const check = await this.preflight();
      if (!check.ok) {
        if (rpcId !== null) this.sendError(rpcId, -32001, check.error);
        return;
      }
    }
    const workspaceId = this.boundWorkspaceId ?? "";

    if (method === "session/new") {
      if (rpcId === null) return;
      const reqProject = isString(params.projectId) ? params.projectId : this.projectId;
      if (reqProject !== this.projectId) {
        this.sendError(rpcId, -32602, `project_id mismatch: attached to '${this.projectId}', got '${reqProject}'`);
        return;
      }
      const existing = await this.backend.listEventsAfter(workspaceId, 0);
      const maxSeq = existing.at(-1)?.eventSeq ?? 0;
      this.activeSessionId = `acp_${workspaceId}_${randomUUID().slice(0, 8)}`;
      this.lastDeliveredSeq = maxSeq;
      this.sendResult(rpcId, {
        sessionId: this.activeSessionId,
        workspaceId,
        projectId: this.projectId,
        lastEventSeq: maxSeq,
      });
      return;
    }

    if (method === "session/load") {
      if (rpcId === null) return;
      const sessionId =
        isNonEmptyString(params.sessionId)
          ? params.sessionId
          : (this.activeSessionId ?? `acp_${workspaceId}_${randomUUID().slice(0, 8)}`);
      this.activeSessionId = sessionId;
      const rawAfter = params.after_seq ?? params.afterSeq;
      const afterSeq = isFiniteNumber(rawAfter) && rawAfter >= 0 ? Math.floor(rawAfter) : 0;
      // Ensure idempotent monotonic replay: never re-deliver anything <= max(afterSeq, lastDeliveredSeq).
      const effectiveAfter = Math.max(afterSeq, this.lastDeliveredSeq);
      const events = await this.backend.listEventsAfter(workspaceId, effectiveAfter);
      let replayedCount = 0;
      for (const ev of events) {
        if (this.emitSessionUpdate(sessionId, ev)) {
          replayedCount += 1;
        }
      }
      this.sendResult(rpcId, {
        sessionId,
        workspaceId,
        projectId: this.projectId,
        replayedCount,
        lastEventSeq: this.lastDeliveredSeq,
      });
      return;
    }

    if (method === "session/cancel") {
      const targetSession = isString(params.sessionId) ? params.sessionId : this.activeSessionId;
      let cancelled = 0;
      for (const [key, pending] of this.pendingPrompts.entries()) {
        if (targetSession !== null && pending.sessionId !== targetSession) continue;
        if (pending.settled) continue;
        pending.settled = true;
        pending.controller.abort();
        this.pendingPrompts.delete(key);
        this.sendResult(pending.rpcId, {
          stopReason: "cancelled",
          reason: "client_cancelled",
          lastEventSeq: this.lastDeliveredSeq,
        });
        cancelled += 1;
      }
      if (rpcId !== null) {
        this.sendResult(rpcId, { cancelled });
      }
      return;
    }

    if (method === "session/prompt") {
      if (rpcId === null) return;
      const sessionId =
        isNonEmptyString(params.sessionId)
          ? params.sessionId
          : (this.activeSessionId ?? `acp_${workspaceId}_${randomUUID().slice(0, 8)}`);
      this.activeSessionId = sessionId;
      const prompt = isNonEmptyString(params.prompt)
        ? params.prompt
        : isNonEmptyString(params.text)
          ? params.text
          : "";
      if (prompt.length === 0) {
        this.sendError(rpcId, -32602, "session/prompt requires non-empty 'prompt'");
        return;
      }
      if (!this.connected) {
        this.sendResult(rpcId, {
          stopReason: "cancelled",
          reason: "bay_disconnected",
          lastEventSeq: this.lastDeliveredSeq,
        });
        return;
      }

      const key = `${sessionId}:${String(rpcId)}`;
      const controller = new AbortController();
      const pending: PendingPromptState = { rpcId, sessionId, controller, settled: false };
      this.pendingPrompts.set(key, pending);

      try {
        const res = await this.backend.sendPrompt({
          workspaceId,
          sessionId,
          prompt,
          signal: controller.signal,
        });
        if (pending.settled) return;
        pending.settled = true;
        this.pendingPrompts.delete(key);
        for (const ev of res.events) {
          this.emitSessionUpdate(sessionId, ev);
        }
        this.sendResult(rpcId, {
          stopReason: "end_turn",
          reply: res.reply,
          lastEventSeq: this.lastDeliveredSeq,
        });
      } catch {
        if (pending.settled) return;
        await this.handleBayDisconnect("bay_connection_lost");
      }
      return;
    }

    if (rpcId !== null) {
      this.sendError(rpcId, -32601, `Method not found: ${method}`);
    }
  }
}
