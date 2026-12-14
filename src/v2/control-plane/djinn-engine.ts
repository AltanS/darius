/**
 * Speakable durable Djinn lifecycle: Master Djinn ensure, child Task Djinn spawn,
 * ordered mailbox enqueue/drain, status transitions, and plain git branch handoff.
 */

import { randomUUID } from "node:crypto";

import type { DjinnStatus, IsolationDriver, TrustZone } from "../contracts/events.ts";
import { validateBranchHandoff, type GitBranchHandoff } from "../contracts/sandbox.ts";
import type { ControlPlaneStore, DjinnMessageRecord, DjinnRecord } from "./store.ts";

/** Return the workspace's one Master Djinn, creating it idempotently if absent. */
export function ensureWorkspaceMasterDjinn(
  store: ControlPlaneStore,
  workspaceId: string,
  nowIso: string = new Date().toISOString(),
): DjinnRecord {
  const existing = store.findMasterDjinn(workspaceId);
  if (existing !== null) return existing;
  return store.createDjinn({
    id: `dj_master_${workspaceId}`,
    workspaceId,
    role: "master",
    parentDjinnId: null,
    title: `Master Djinn (${workspaceId})`,
    status: "idle",
    harness: "pi",
    model: null,
    isolation: null,
    branchRef: null,
    baseCommitSha: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
}

export interface SpawnTaskDjinnInput {
  readonly workspaceId: string;
  readonly title: string;
  readonly harness?: "pi" | "claude" | "agy" | "codex";
  readonly model?: string | null;
  readonly isolation?: IsolationDriver | null;
  readonly handoff?: GitBranchHandoff | null;
  readonly nowIso?: string;
}

/** Spawn a sandboxed child Task Djinn under the workspace Master Djinn. */
export function spawnTaskDjinn(store: ControlPlaneStore, input: SpawnTaskDjinnInput): DjinnRecord {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const master = ensureWorkspaceMasterDjinn(store, input.workspaceId, nowIso);

  let branchRef: string | null = null;
  let baseCommitSha: string | null = null;
  if (input.handoff !== undefined && input.handoff !== null) {
    const checked = validateBranchHandoff(input.handoff);
    if (!checked.ok) throw new Error(checked.error);
    branchRef = checked.value.branchRef;
    baseCommitSha = checked.value.baseCommitSha;
  }

  return store.createDjinn({
    id: `dj_task_${randomUUID().slice(0, 12)}`,
    workspaceId: input.workspaceId,
    role: "task",
    parentDjinnId: master.id,
    title: input.title,
    status: "idle",
    harness: input.harness ?? "pi",
    model: input.model ?? null,
    isolation: input.isolation ?? null,
    branchRef,
    baseCommitSha,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
}

export interface EnqueueDjinnMessageInput {
  readonly djinnId: string;
  readonly senderKind: "operator" | "master_djinn" | "task_djinn" | "system" | "mcp";
  readonly senderId: string;
  readonly zone: TrustZone;
  readonly isHumanOperator: boolean;
  readonly body: string;
  readonly branchRef?: string | null;
  readonly nowIso?: string;
}

/** Enqueue an ordered durable mailbox message and record it in the immutable event log. */
export function enqueueDjinnMessage(
  store: ControlPlaneStore,
  input: EnqueueDjinnMessageInput,
): DjinnMessageRecord {
  const djinn = store.getDjinn(input.djinnId);
  if (djinn === null) throw new Error(`unknown Djinn: ${input.djinnId}`);
  const nowIso = input.nowIso ?? new Date().toISOString();

  store.appendEvent({
    workspaceId: djinn.workspaceId,
    djinnId: djinn.id,
    runId: null,
    kind: "djinn.message",
    zone: input.zone,
    isHumanOperator: input.isHumanOperator,
    sourceEventIds: [],
    payload: {
      senderKind: input.senderKind,
      senderId: input.senderId,
      body: input.body,
      branchRef: input.branchRef ?? null,
    },
    createdAt: nowIso,
  });

  return store.enqueueMessage({
    djinnId: djinn.id,
    senderKind: input.senderKind,
    senderId: input.senderId,
    zone: input.zone,
    body: input.body,
    branchRef: input.branchRef ?? null,
    createdAt: nowIso,
  });
}

/** Drain all pending messages for a Djinn in sequence order and mark them consumed. */
export function drainDjinnMailbox(
  store: ControlPlaneStore,
  djinnId: string,
  nowIso: string = new Date().toISOString(),
): readonly DjinnMessageRecord[] {
  const pending = store.listPendingMessages(djinnId);
  if (pending.length === 0) return [];
  store.markMessagesConsumed(
    pending.map((m) => m.id),
    nowIso,
  );
  return pending;
}

/** Transition a Djinn's status cleanly. */
export function transitionDjinnStatus(
  store: ControlPlaneStore,
  djinnId: string,
  status: DjinnStatus,
  nowIso: string = new Date().toISOString(),
): DjinnRecord {
  const updated = store.updateDjinn(djinnId, { status, updatedAt: nowIso });
  if (updated === null) throw new Error(`unknown Djinn: ${djinnId}`);
  return updated;
}
