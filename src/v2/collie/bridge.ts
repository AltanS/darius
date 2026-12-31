/**
 * Collie v2 Bridge connecting the darius Control Plane (`ControlPlaneStore`,
 * `McpEventsHub`, `WorkerHub`) with `CollieWireClient`:
 * - Syncs Djinns and workspace avatars to Collie v2.
 * - Pushes lit Candles and pending capability approvals to Collie Hill.
 * - Enforces fail-closed verified operator device checks and first-answer-wins
 *   parity between Collie Hill and the Automation Dashboard Web App.
 * - Routes inbound Collie operator steering messages directly into the Djinn
 *   mailbox and running worker stream.
 */

import { randomUUID } from "node:crypto";

import {
  ALLOWED_ICON_NAMES,
  candleToFormAsk,
  validateCanonicalDjinnId,
  type DjinnAccent,
  type DjinnAvatar,
  type DjinnOperatorMessage,
  type FormAskPayload,
} from "../contracts/collie-wire.ts";
import { applyCandleAction } from "../control-plane/candles.ts";
import { enqueueDjinnMessage } from "../control-plane/djinn-engine.ts";
import type { McpEventsHub } from "../control-plane/mcp-events-hub.ts";
import type {
  ApprovalRecord,
  CandleRecord,
  ControlPlaneStore,
  DjinnRecord,
  WorkspaceRecord,
} from "../control-plane/store.ts";
import type { WorkerHub } from "../control-plane/worker-hub.ts";
import { verifySignedHillAnswer } from "./hill-auth.ts";
import type { CollieFormAskAnswer, CollieWireTransport } from "./wire-client.ts";

export interface CollieV2BridgeOptions {
  readonly memberId: string;
  readonly allowedDevices: readonly string[];
  readonly store: ControlPlaneStore;
  readonly eventsHub: McpEventsHub;
  readonly workerHub: WorkerHub;
  readonly transport: CollieWireTransport;
  /** Require paired-device Ed25519 signature + single-use nonce on every Hill answer. */
  readonly requireSignedHillAnswers?: boolean;
}

export type HillAnswerOutcome =
  | { readonly ok: true; readonly kind: "candle"; readonly state: string; readonly trustedEventId: string }
  | { readonly ok: true; readonly kind: "approval"; readonly status: "approved" | "denied"; readonly trustedEventId: string }
  | {
      readonly ok: false;
      readonly reason:
        | "unauthorized_device"
        | "unknown_ask"
        | "already_resolved"
        | "invalid_answer"
        | "invalid_signature"
        | "replayed_nonce";
    };

export type OperatorSteerOutcome =
  | { readonly ok: true; readonly djinnId: string; readonly messageId: string; readonly deliveredLive: boolean }
  | { readonly ok: false; readonly reason: "unauthorized_device" | "unknown_djinn" };

interface TrackedCandleAsk {
  readonly kind: "candle";
  readonly workspaceId: string;
  readonly key: string;
}

interface TrackedApprovalAsk {
  readonly kind: "approval";
  readonly approvalId: string;
}

type TrackedAsk = TrackedCandleAsk | TrackedApprovalAsk;

function deriveWorkspaceAvatar(ws: WorkspaceRecord | null): DjinnAvatar | undefined {
  if (ws === null || ws.iconKind === null || ws.iconValue === null) return undefined;
  const val = ws.iconValue.trim();
  if (val.length === 0) return undefined;
  if (ws.iconKind === "emoji") return { kind: "emoji", value: val };
  if (ws.iconKind === "icon" && ALLOWED_ICON_NAMES.has(val)) return { kind: "icon", name: val };
  return undefined;
}

function accentForDjinn(djinn: DjinnRecord): DjinnAccent {
  if (djinn.status === "blocked" || djinn.status === "failed") return "rose";
  if (djinn.status === "waiting_human") return "amber";
  if (djinn.status === "running") return "blue";
  return djinn.role === "master" ? "violet" : "green";
}

/** Bridge between darius v2 Control Plane and Collie v2 Wire v2 live cockpit. */
export class CollieV2Bridge {
  private readonly memberId: string;
  private readonly allowedDevices: ReadonlySet<string>;
  private readonly store: ControlPlaneStore;
  private readonly eventsHub: McpEventsHub;
  private readonly workerHub: WorkerHub;
  private readonly transport: CollieWireTransport;
  private readonly requireSignedHillAnswers: boolean;
  private readonly trackedAsks = new Map<string, TrackedAsk>();

  constructor(opts: CollieV2BridgeOptions) {
    this.memberId = opts.memberId;
    this.allowedDevices = new Set(opts.allowedDevices);
    this.store = opts.store;
    this.eventsHub = opts.eventsHub;
    this.workerHub = opts.workerHub;
    this.transport = opts.transport;
    this.requireSignedHillAnswers = opts.requireSignedHillAnswers === true;

    this.transport.onFormAskAnswer((answer) => {
      this.handleHillAnswer(answer);
    });
    this.transport.onOperatorMessage((msg) => {
      this.handleOperatorMessage(msg);
    });
  }

  /** Build the Wire v2 canonical Djinn identifier (`<memberId>/djinn:<djinnId>`). */
  canonicalIdFor(djinnId: string): string {
    const id = `${this.memberId}/djinn:${djinnId}`;
    const check = validateCanonicalDjinnId(id);
    if (!check.ok) throw new Error(check.error);
    return check.value;
  }

  /** Register or update one Djinn with its workspace avatar on Collie v2. */
  syncDjinn(djinn: DjinnRecord): string {
    const ws = this.store.getWorkspace(djinn.workspaceId);
    const canonicalId = this.canonicalIdFor(djinn.id);
    this.transport.registerDjinn({
      requestId: `reg_${randomUUID().slice(0, 12)}`,
      canonicalId,
      workspaceSlug: ws?.slug ?? djinn.workspaceId,
      role: djinn.role,
      title: djinn.title,
      status: djinn.status,
      avatar: deriveWorkspaceAvatar(ws),
      accent: accentForDjinn(djinn),
      badge: djinn.role === "master" ? "master" : "task",
    });
    return canonicalId;
  }

  /** Sync every registered Djinn to Collie v2. */
  syncAllDjinns(): number {
    const djinns = this.store.listDjinns();
    for (const djinn of djinns) this.syncDjinn(djinn);
    return djinns.length;
  }

  /** Push a lit Candle onto Collie Hill linked to its owning Djinn. */
  pushCandleToHill(candle: CandleRecord): FormAskPayload {
    const ws = this.store.getWorkspace(candle.workspaceId);
    const djinnId = candle.owningDjinnId ?? this.store.findMasterDjinn(candle.workspaceId)?.id ?? `master_${candle.workspaceId}`;
    const ask = candleToFormAsk({
      candleId: candle.id,
      workspaceSlug: ws?.slug ?? candle.workspaceId,
      key: candle.key,
      title: candle.title,
      body: candle.body,
      severity: candle.severity,
      owningDjinnId: djinnId,
      options: [
        { id: "accept", label: "Accept risk" },
        { id: "out", label: "Blow out candle" },
      ],
    });
    this.trackedAsks.set(ask.askId, { kind: "candle", workspaceId: candle.workspaceId, key: candle.key });
    this.transport.emitItem(this.canonicalIdFor(djinnId), { kind: "FormAsk", ask });
    return ask;
  }

  /** Push a pending capability approval card onto Collie Hill. */
  pushApprovalToHill(approval: ApprovalRecord): FormAskPayload {
    const ws = this.store.getWorkspace(approval.workspaceId);
    const ask: FormAskPayload = {
      askId: `approval:${approval.id}`,
      kind: "approval",
      title: `[${ws?.slug ?? approval.workspaceId}] Approve ${approval.capability}`,
      body: approval.summary,
      severity: "high",
      djinnId: approval.djinnId,
      options: [
        { id: "approve", label: "Approve" },
        { id: "deny", label: "Deny" },
      ],
      allowFreeText: true,
    };
    this.trackedAsks.set(ask.askId, { kind: "approval", approvalId: approval.id });
    this.transport.emitItem(this.canonicalIdFor(approval.djinnId), { kind: "FormAsk", ask });
    return ask;
  }

  /** Dismiss a Hill card when the Web App or CLI already won first-answer-wins. */
  notifyWebResolution(askId: string, reason: string): void {
    this.trackedAsks.delete(askId);
    this.transport.dismissFormAsk(askId, reason);
  }

  /** Handle an inbound Hill FormAsk answer with fail-closed auth, Ed25519 device signature verification, and first-answer-wins parity. */
  handleHillAnswer(answer: CollieFormAskAnswer): HillAnswerOutcome {
    if (!this.allowedDevices.has(answer.operatorDevice)) {
      return { ok: false, reason: "unauthorized_device" };
    }
    const hasPairedDevice = this.store.getPairedDevice(answer.operatorDevice) !== null;
    const hasSignatureFields =
      answer.signatureB64 !== undefined || answer.nonce !== undefined || answer.answerJson !== undefined;
    if (this.requireSignedHillAnswers || hasPairedDevice || hasSignatureFields) {
      const answerJson =
        answer.answerJson ?? JSON.stringify({ optionId: answer.optionId, note: answer.note });
      const verified = verifySignedHillAnswer(this.store, {
        deviceId: answer.operatorDevice,
        askId: answer.askId,
        answerJson,
        nonce: answer.nonce ?? "",
        signatureB64: answer.signatureB64 ?? "",
        nowIso: answer.answeredAt,
      });
      if (!verified.ok) {
        if (verified.reason === "replayed_nonce") return { ok: false, reason: "replayed_nonce" };
        if (verified.reason === "unknown_device" || verified.reason === "revoked_device") {
          return { ok: false, reason: "unauthorized_device" };
        }
        return { ok: false, reason: "invalid_signature" };
      }
    }
    const tracked = this.trackedAsks.get(answer.askId);
    if (tracked === undefined) {
      return { ok: false, reason: "unknown_ask" };
    }

    if (tracked.kind === "candle") {
      const current = this.store.getCandleByKey(tracked.workspaceId, tracked.key);
      if (current === null) return { ok: false, reason: "unknown_ask" };
      if (current.state !== "lit") {
        this.trackedAsks.delete(answer.askId);
        return { ok: false, reason: "already_resolved" };
      }

      const action =
        answer.optionId === "accept" ? "accept" : answer.optionId === "out" ? "out" : "answer";
      if (action === "answer" && (answer.note === null || answer.note.trim().length === 0)) {
        return { ok: false, reason: "invalid_answer" };
      }

      const { candle, event } = applyCandleAction(this.store, {
        workspaceId: tracked.workspaceId,
        key: tracked.key,
        action,
        note: answer.note,
        actorId: `collie:${answer.operatorDevice}`,
        isHumanOperator: true,
        resolvedVia: "collie_hill",
        nowIso: answer.answeredAt,
      });
      this.trackedAsks.delete(answer.askId);

      // Push the newly queued mailbox wakeup immediately if the owning Djinn is currently running.
      if (candle.owningDjinnId !== null) {
        const pending = this.store.listPendingMessages(candle.owningDjinnId);
        const latest = pending.at(-1);
        if (latest !== undefined) {
          this.workerHub.deliverMailboxToRunningDjinn(latest);
        }
      }

      this.eventsHub.publish({
        name: "candle.updated",
        workspaceId: candle.workspaceId,
        data: {
          candleId: candle.id,
          key: candle.key,
          state: candle.state,
          eventId: event.event_id,
          via: "collie_hill",
        },
        timestamp: answer.answeredAt,
      });

      return {
        ok: true,
        kind: "candle",
        state: candle.state,
        trustedEventId: event.event_id,
      };
    }

    // Approval FormAsk resolution with first-answer-wins parity.
    const approval = this.store.getApproval(tracked.approvalId);
    if (approval === null) return { ok: false, reason: "unknown_ask" };
    if (approval.status !== "pending") {
      this.trackedAsks.delete(answer.askId);
      return { ok: false, reason: "already_resolved" };
    }
    const status: "approved" | "denied" = answer.optionId === "approve" ? "approved" : "denied";
    const ev = this.store.appendEvent({
      workspaceId: approval.workspaceId,
      djinnId: approval.djinnId,
      runId: approval.runId,
      kind: "approval.resolved",
      zone: "trusted",
      isHumanOperator: true,
      sourceEventIds: [],
      payload: {
        approvalId: approval.id,
        capability: approval.capability,
        status,
        resolvedBy: answer.operatorDevice,
        resolvedVia: "collie_hill",
        note: answer.note,
      },
      createdAt: answer.answeredAt,
    });
    this.store.updateApproval(approval.id, {
      status,
      resolvedBy: `collie:${answer.operatorDevice}`,
      resolvedVia: "collie_hill",
      resolutionNote: answer.note,
      trustedEventId: ev.event_id,
      resolvedAt: answer.answeredAt,
    });
    this.workerHub.notifyApprovalResolved({
      approvalId: approval.id,
      decision: status,
      note: answer.note,
    });
    this.trackedAsks.delete(answer.askId);

    return { ok: true, kind: "approval", status, trustedEventId: ev.event_id };
  }

  /** Route an inbound Collie operator chat/steering message into the Djinn mailbox and active worker. */
  handleOperatorMessage(msg: DjinnOperatorMessage): OperatorSteerOutcome {
    if (!this.allowedDevices.has(msg.operatorDevice)) {
      return { ok: false, reason: "unauthorized_device" };
    }
    const marker = "/djinn:";
    const idx = msg.canonicalId.indexOf(marker);
    if (idx === -1) return { ok: false, reason: "unknown_djinn" };
    const djinnId = msg.canonicalId.slice(idx + marker.length);
    const djinn = this.store.getDjinn(djinnId);
    if (djinn === null) return { ok: false, reason: "unknown_djinn" };

    const queued = enqueueDjinnMessage(this.store, {
      djinnId: djinn.id,
      senderKind: "operator",
      senderId: `collie:${msg.operatorDevice}`,
      zone: "trusted",
      isHumanOperator: true,
      body: msg.body,
      nowIso: msg.sentAt,
    });
    const deliveredLive = this.workerHub.deliverMailboxToRunningDjinn(queued);
    return {
      ok: true,
      djinnId: djinn.id,
      messageId: queued.id,
      deliveredLive,
    };
  }
}
