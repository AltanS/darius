/**
 * Closed-loop Candle lifecycle connecting Djinns, immutable event memory,
 * and the human operator.
 */

import { randomUUID } from "node:crypto";

import type { CandleSeverity, CandleState, EventKind } from "../contracts/events.ts";
import { ensureWorkspaceMasterDjinn, enqueueDjinnMessage } from "./djinn-engine.ts";
import type {
  CandleRecord,
  ControlPlaneStore,
  DjinnMessageRecord,
  JobRecord,
  StoredEventRecord,
} from "./store.ts";

export interface LightCandleInput {
  readonly workspaceId: string;
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly severity: CandleSeverity;
  readonly owningDjinnId?: string | null;
  readonly sourceRunId?: string | null;
  readonly nowIso?: string;
}

export interface CandleMutationResult {
  readonly candle: CandleRecord;
  readonly event: StoredEventRecord;
  readonly wakeMessage?: DjinnMessageRecord | null;
  readonly unblockedJob?: JobRecord | null;
}

/** Light (or refresh) one keyed Candle for a workspace, linked to its owning Djinn. */
export function lightCandle(store: ControlPlaneStore, input: LightCandleInput): CandleMutationResult {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const existing = store.getCandleByKey(input.workspaceId, input.key);
  const owningDjinnId = input.owningDjinnId ?? existing?.owningDjinnId ?? ensureWorkspaceMasterDjinn(store, input.workspaceId, nowIso).id;

  const candle = store.upsertCandle({
    id: existing?.id ?? `cnd_${randomUUID().slice(0, 12)}`,
    workspaceId: input.workspaceId,
    key: input.key,
    title: input.title,
    body: input.body,
    severity: input.severity,
    state: "lit",
    owningDjinnId,
    sourceRunId: input.sourceRunId ?? existing?.sourceRunId ?? null,
    answerText: null,
    trustedEventId: existing?.trustedEventId ?? null,
    litAt: existing?.state === "lit" ? existing.litAt : nowIso,
    updatedAt: nowIso,
  });

  const event = store.appendEvent({
    workspaceId: input.workspaceId,
    djinnId: owningDjinnId,
    runId: candle.sourceRunId,
    kind: "candle.lit",
    zone: "untrusted",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: {
      candleId: candle.id,
      key: candle.key,
      title: candle.title,
      severity: candle.severity,
      state: candle.state,
    },
    createdAt: nowIso,
  });

  return { candle, event };
}

export interface ApplyCandleActionInput {
  readonly workspaceId: string;
  readonly key: string;
  readonly action: "answer" | "accept" | "out";
  readonly note: string | null;
  readonly actorId: string;
  readonly isHumanOperator: boolean;
  readonly resolvedVia?: "web" | "collie_hill" | "cli";
  readonly nowIso?: string;
}

const ACTION_TO_STATE = {
  answer: "answered",
  accept: "accepted",
  out: "out",
} as const satisfies { readonly [K in ApplyCandleActionInput["action"]]: CandleState };

const ACTION_TO_EVENT = {
  answer: "candle.answered",
  accept: "candle.accepted",
  out: "candle.out",
} as const satisfies { readonly [K in ApplyCandleActionInput["action"]]: EventKind };

/**
 * Resolve a Candle (`answer`, `accept`, or `out`).
 * `answer` and `accept` require a verified human operator, append a `trusted` ruling
 * event, and wake the owning Djinn via its durable mailbox.
 */
export function applyCandleAction(
  store: ControlPlaneStore,
  input: ApplyCandleActionInput,
): CandleMutationResult {
  const existing = store.getCandleByKey(input.workspaceId, input.key);
  if (existing === null) throw new Error(`no Candle ${input.workspaceId}/${input.key}`);
  if ((input.action === "answer" || input.action === "accept") && !input.isHumanOperator) {
    throw new Error(`only a verified human operator can ${input.action} a Candle`);
  }
  if (input.action === "answer" && (input.note === null || input.note.trim().length === 0)) {
    throw new Error("answering a Candle requires a non-empty note");
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const nextState = ACTION_TO_STATE[input.action];
  const zone = input.isHumanOperator ? "trusted" : "untrusted";

  const event = store.appendEvent({
    workspaceId: input.workspaceId,
    djinnId: existing.owningDjinnId,
    runId: existing.sourceRunId,
    kind: ACTION_TO_EVENT[input.action],
    zone,
    isHumanOperator: input.isHumanOperator,
    sourceEventIds: [],
    payload: {
      candleId: existing.id,
      key: existing.key,
      title: existing.title,
      severity: existing.severity,
      state: nextState,
      decision: input.action,
      note: input.note,
      actorId: input.actorId,
      resolvedVia: input.resolvedVia ?? null,
    },
    createdAt: nowIso,
  });

  const candle = store.upsertCandle({
    ...existing,
    state: nextState,
    answerText: input.note ?? existing.answerText,
    trustedEventId: zone === "trusted" ? event.event_id : existing.trustedEventId,
    updatedAt: nowIso,
  });

  // Wake the owning Djinn immediately on a human answer or accept.
  let wakeMessage: DjinnMessageRecord | null = null;
  if (input.isHumanOperator && (input.action === "answer" || input.action === "accept") && candle.owningDjinnId !== null) {
    wakeMessage = enqueueDjinnMessage(store, {
      djinnId: candle.owningDjinnId,
      senderKind: "operator",
      senderId: input.actorId,
      zone: "trusted",
      isHumanOperator: true,
      body: `Candle ${candle.key} ${nextState}: ${input.note ?? "(no note)"}`,
      nowIso,
    });
  }

  // Resolving a job-blocked:<slug> Candle as a human operator clears the job block.
  let unblockedJob: JobRecord | null = null;
  if (input.isHumanOperator && candle.key.startsWith("job-blocked:")) {
    const blockedSlug = candle.key.slice("job-blocked:".length);
    const matchingJob = store
      .listJobs(candle.workspaceId)
      .find((job) => job.slug === blockedSlug && job.blockedReason !== null);
    if (matchingJob !== undefined) {
      unblockedJob = store.upsertJob({
        ...matchingJob,
        blockedReason: null,
        consecutiveSameFailures: 0,
      });
    }
  }

  return { candle, event, wakeMessage, unblockedJob };
}
