/**
 * Control Plane store contract and strict in-memory implementation enforcing
 * every Postgres invariant (1 master Djinn per workspace, keyed Candles,
 * human-only trusted events, human-only approve tokens, idempotent runs).
 */

import { randomUUID } from "node:crypto";

import type {
  CandleSeverity,
  CandleState,
  DjinnRole,
  DjinnStatus,
  EventKind,
  ImmutableEvent,
  IsolationDriver,
  TokenScope,
  TrustLabel,
  TrustZone,
} from "../contracts/events.ts";
import { canWriteTrustZone } from "../contracts/events.ts";
import type { JsonRecord } from "../contracts/json.ts";
import type { WorkspaceEventEdge } from "../contracts/mcp-events.ts";
import type { FastPathPin } from "../contracts/sandbox.ts";
import type { PasskeyCredentialRecord } from "./webauthn.ts";

export interface WorkspaceRecord {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly defaultIsolation: IsolationDriver;
  readonly iconKind: "emoji" | "icon" | "image" | null;
  readonly iconValue: string | null;
  readonly dailySpendCap: number | null;
  readonly createdAt: string;
}

export interface WorkerRecord {
  readonly id: string;
  readonly name: string;
  readonly drivers: readonly IsolationDriver[];
  readonly repos?: readonly string[];
  readonly status: "online" | "draining" | "offline";
  readonly protocolVersion: number;
  readonly lastHeartbeatAt: string;
}

export interface DjinnRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly role: DjinnRole;
  readonly parentDjinnId: string | null;
  readonly title: string;
  readonly status: DjinnStatus;
  readonly harness: "pi" | "claude" | "agy" | "codex";
  readonly model: string | null;
  readonly isolation: IsolationDriver | null;
  readonly branchRef: string | null;
  readonly baseCommitSha: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DjinnMessageRecord {
  readonly id: string;
  readonly djinnId: string;
  readonly seq: number;
  readonly senderKind: "operator" | "master_djinn" | "task_djinn" | "system" | "mcp";
  readonly senderId: string;
  readonly zone: TrustZone;
  readonly trustLabel?: TrustLabel;
  readonly body: string;
  readonly branchRef: string | null;
  readonly consumedAt: string | null;
  readonly createdAt: string;
}

export interface JobRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly djinnId: string | null;
  readonly slug: string;
  readonly title: string;
  readonly triggerKind: "schedule" | "order" | "vigil" | "event";
  readonly scheduleCron: string | null;
  readonly checkCommand: string | null;
  readonly isolationOverride: IsolationDriver | null;
  readonly readsUntrustedExt: boolean;
  readonly paused: boolean;
  readonly blockedReason: string | null;
  readonly consecutiveSameFailures: number;
  readonly lastFailureReason: string | null;
  readonly nextDueAt: string | null;
  readonly fastPathPin?: FastPathPin | null;
  readonly skillPath?: string | null;
  readonly instructions?: string | null;
  readonly fixedAllowedUrls?: readonly string[];
}

export interface RunRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly djinnId: string;
  readonly jobId: string | null;
  readonly workerId: string | null;
  readonly idempotencyKey: string;
  readonly status: "queued" | "running" | "waiting_approval" | "waiting_human" | "succeeded" | "failed" | "cancelled";
  readonly isolation: IsolationDriver;
  readonly branchRef: string | null;
  readonly commitSha: string | null;
  readonly failureReason: string | null;
  readonly costUsd: number;
  readonly createdAt: string;
  readonly finishedAt: string | null;
  readonly attempt?: number;
  readonly runStartSha?: string | null;
  readonly pinnedImageDigest?: string | null;
  readonly parentRunId?: string | null;
  readonly forkFromTurn?: number | null;
  readonly workerReportedCostUsd?: number;
  readonly trustLabel?: TrustLabel;
  readonly taintSourceEventIds?: readonly string[];
}

export interface CandleRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly severity: CandleSeverity;
  readonly state: CandleState;
  readonly owningDjinnId: string | null;
  readonly sourceRunId: string | null;
  readonly answerText: string | null;
  readonly trustedEventId: string | null;
  readonly litAt: string;
  readonly updatedAt: string;
}

export interface ApprovalRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly djinnId: string;
  readonly runId: string;
  readonly capability: string;
  readonly summary: string;
  readonly status: "pending" | "approved" | "denied" | "expired";
  readonly resolvedBy: string | null;
  readonly resolvedVia: "web" | "collie_hill" | "cli" | null;
  readonly resolutionNote: string | null;
  readonly trustedEventId: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly attempt?: number;
  readonly payloadSha256?: string | null;
  readonly method?: string | null;
  readonly targetUrl?: string | null;
  readonly credentialLabel?: string | null;
  readonly sourceEventIds?: readonly string[];
  readonly expiresAt?: string | null;
  readonly consumedAt?: string | null;
}

export type RunBlobKind = "git_bundle" | "http_cassette" | "fast_path_script" | "opaque_handle";

export interface RunJournalRecord {
  readonly id: string;
  readonly runId: string;
  readonly workspaceId: string;
  readonly attempt: number;
  readonly turnIndex: number;
  readonly trustLabel: TrustLabel;
  readonly sourceEventIds: readonly string[];
  readonly wipCommitSha: string | null;
  readonly bundleBlobId: string | null;
  readonly cassetteBlobId: string | null;
  readonly encryptedExchangeJson: JsonRecord;
  readonly costUsd: number;
  readonly createdAt: string;
}

export interface RunBlobRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly turnIndex: number;
  readonly blobKind: RunBlobKind;
  readonly sha256: string;
  readonly byteLength: number;
  readonly encryptedBlobJson: JsonRecord;
  readonly createdAt: string;
}

export type HandoffKind = "store_key" | "pair_device";
export type HandoffStatus = "pending" | "approved" | "denied" | "claimed" | "expired";

export interface ApprovalHandoffRecord {
  readonly id: string;
  readonly kind: HandoffKind;
  readonly status: HandoffStatus;
  readonly requestedBy: string;
  readonly workspaceId: string | null;
  readonly verifyCode: string;
  readonly claimSecretSha256: string;
  readonly meta: JsonRecord;
  readonly stagedCiphertextHex: string | null;
  readonly stagedNonceHex: string | null;
  readonly stagedTagHex: string | null;
  readonly resultCiphertextHex: string | null;
  readonly resultNonceHex: string | null;
  readonly resultTagHex: string | null;
  readonly resolvedBy: string | null;
  readonly trustedEventId: string | null;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
  readonly claimedAt: string | null;
}

export interface ResolveHandoffPatch {
  readonly status: "approved" | "denied";
  readonly resolvedBy: string;
  readonly trustedEventId: string | null;
  readonly resolvedAt: string;
  readonly resultCiphertextHex?: string | null;
  readonly resultNonceHex?: string | null;
  readonly resultTagHex?: string | null;
}

export interface ApiTokenRecord {
  readonly id: string;
  readonly label: string;
  readonly tokenHash: string;
  readonly scope: TokenScope;
  readonly isHuman: boolean;
  readonly workspaceId: string | null;
  readonly expiresAt?: string | null;
  readonly revokedAt: string | null;
  readonly createdAt?: string | null;
}

export interface OperatorAuditRecord {
  readonly id: string;
  readonly ruling: string;
  readonly actorId: string;
  readonly workspaceId: string | null;
  readonly payload: JsonRecord;
  readonly createdAt: string;
}

export interface EncryptedWorkspaceKeyRecord {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly provider: string;
  readonly label: string;
  readonly ciphertextHex: string;
  readonly nonceHex: string;
  readonly tagHex: string;
  readonly monthlyBudgetUsd: number | null;
  readonly updatedAt: string;
}

export interface ModelOverrideRecord {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly fromModel: string;
  readonly toModel: string;
  readonly approvedBy: string;
  readonly trustedEventId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface StoredEventRecord extends ImmutableEvent {
  readonly seq: number;
  readonly trustLabel?: TrustLabel;
  readonly flushedParquetKey: string | null;
}

export type MilestoneStatus =
  | "not_started"
  | "in_progress"
  | "blocked"
  | "complete"
  | "archived"
  | "deferred"
  | "closed";

export interface MilestoneRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly number: number;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly status: MilestoneStatus;
  readonly owner: string | null;
  readonly targetDate: string | null;
  readonly readmeMd: string;
  readonly lastWorkAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type SpecStatus = "pending" | "in_progress" | "blocked" | "complete" | "skipped";

export interface SpecRecord {
  readonly id: string;
  readonly milestoneId: string;
  readonly slug: string;
  readonly title: string;
  readonly status: SpecStatus;
  readonly dependsOn: readonly string[];
  readonly bodyMd: string;
  readonly updatedAt: string;
}

export type SpecCheckStatus = "pending" | "verified" | "failed" | "skipped";

export interface SpecCheckRecord {
  readonly id: string;
  readonly specId: string;
  readonly itemIndex: number;
  readonly description: string;
  readonly command: string;
  readonly expected: string;
  readonly status: SpecCheckStatus;
  readonly verifiedAt: string | null;
}

export type WorklogStage = "open" | "planned" | "dispatched" | "verified" | "committed" | "reviewed" | "done";

export interface WorklogThreadRecord {
  readonly id: string;
  readonly workspaceId: string;
  readonly milestoneId: string | null;
  readonly specId: string | null;
  readonly title: string;
  readonly stage: WorklogStage;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type WorklogEntryKind = "note" | "artifact" | "decision" | "review";

export interface WorklogEntryRecord {
  readonly id: string;
  readonly threadId: string;
  readonly kind: WorklogEntryKind;
  readonly body: string;
  readonly createdAt: string;
}

export interface SpecClaimRecord {
  readonly specId: string;
  readonly holderId: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface AcquireSpecClaimInput {
  readonly specId: string;
  readonly holderId: string;
  readonly ttlSeconds: number;
  readonly nowIso?: string;
}

export type AcquireSpecClaimResult =
  | { readonly acquired: true; readonly claim: SpecClaimRecord }
  | { readonly acquired: false; readonly existing: SpecClaimRecord };

export interface TrackerBatchInput {
  readonly milestones: readonly MilestoneRecord[];
  readonly specs: readonly SpecRecord[];
  readonly specChecks: readonly SpecCheckRecord[];
  readonly worklogThreads: readonly WorklogThreadRecord[];
  readonly worklogEntries: readonly WorklogEntryRecord[];
}

export interface TrackerBatchResult {
  readonly milestones: number;
  readonly specs: number;
  readonly specChecks: number;
  readonly worklogThreads: number;
  readonly worklogEntries: number;
}

export interface AppendEventInput {
  readonly workspaceId: string;
  readonly djinnId: string | null;
  readonly runId: string | null;
  readonly kind: EventKind;
  readonly zone: TrustZone;
  readonly trustLabel?: TrustLabel;
  readonly isHumanOperator: boolean;
  readonly sourceEventIds: readonly string[];
  readonly payload: JsonRecord;
  readonly createdAt?: string;
}

export type RunUpdatePatch = Partial<
  Pick<
    RunRecord,
    | "workerId"
    | "status"
    | "branchRef"
    | "commitSha"
    | "failureReason"
    | "costUsd"
    | "finishedAt"
    | "attempt"
    | "runStartSha"
    | "pinnedImageDigest"
    | "workerReportedCostUsd"
    | "trustLabel"
    | "taintSourceEventIds"
  >
>;

export type ApprovalUpdatePatch = Partial<
  Pick<
    ApprovalRecord,
    "status" | "resolvedBy" | "resolvedVia" | "resolutionNote" | "trustedEventId" | "resolvedAt" | "consumedAt"
  >
>;

export interface ControlPlaneStore {
  createWorkspace(ws: WorkspaceRecord): WorkspaceRecord | null;
  upsertWorkspace(ws: WorkspaceRecord): WorkspaceRecord;
  getWorkspace(idOrSlug: string): WorkspaceRecord | null;
  listWorkspaces(): readonly WorkspaceRecord[];

  upsertWorker(worker: WorkerRecord): WorkerRecord;
  getWorker(id: string): WorkerRecord | null;
  listWorkers(): readonly WorkerRecord[];

  createDjinn(djinn: DjinnRecord): DjinnRecord;
  updateDjinn(id: string, patch: Partial<Pick<DjinnRecord, "status" | "model" | "branchRef" | "baseCommitSha" | "updatedAt">>): DjinnRecord | null;
  getDjinn(id: string): DjinnRecord | null;
  findMasterDjinn(workspaceId: string): DjinnRecord | null;
  listDjinns(workspaceId?: string): readonly DjinnRecord[];

  enqueueMessage(input: Omit<DjinnMessageRecord, "id" | "seq" | "consumedAt">): DjinnMessageRecord;
  listPendingMessages(djinnId: string): readonly DjinnMessageRecord[];
  markMessagesConsumed(messageIds: readonly string[], consumedAt: string): void;

  upsertJob(job: JobRecord): JobRecord;
  getJob(id: string): JobRecord | null;
  listJobs(workspaceId?: string): readonly JobRecord[];

  createRun(run: RunRecord): RunRecord;
  updateRun(id: string, patch: RunUpdatePatch): RunRecord | null;
  addRunCost(runId: string, deltaUsd: number): RunRecord | null;
  getRun(id: string): RunRecord | null;
  findRunByIdempotencyKey(key: string): RunRecord | null;
  listRuns(workspaceId?: string): readonly RunRecord[];

  upsertCandle(candle: CandleRecord): CandleRecord;
  getCandleByKey(workspaceId: string, key: string): CandleRecord | null;
  listCandles(workspaceId?: string): readonly CandleRecord[];

  createApproval(approval: ApprovalRecord): ApprovalRecord;
  updateApproval(id: string, patch: ApprovalUpdatePatch): ApprovalRecord | null;
  consumeApprovalOnce(approvalId: string, nowIso: string): ApprovalRecord | null;
  getApproval(id: string): ApprovalRecord | null;
  listApprovals(workspaceId?: string): readonly ApprovalRecord[];

  createHandoff(handoff: ApprovalHandoffRecord): ApprovalHandoffRecord;
  getHandoff(id: string): ApprovalHandoffRecord | null;
  listHandoffs(status?: HandoffStatus): readonly ApprovalHandoffRecord[];
  resolveHandoffOnce(id: string, patch: ResolveHandoffPatch): ApprovalHandoffRecord | null;
  claimHandoffOnce(id: string, claimedAt: string): ApprovalHandoffRecord | null;
  cancelHandoffOnce(id: string, cancelledAt: string): ApprovalHandoffRecord | null;
  purgeExpiredHandoffs(nowIso: string): number;
  pruneTerminalHandoffs(olderThanIso: string): number;

  appendJournalEntry(entry: RunJournalRecord): RunJournalRecord;
  listJournalEntries(runId: string, attempt?: number): readonly RunJournalRecord[];

  putRunBlob(blob: RunBlobRecord): RunBlobRecord;
  getRunBlob(blobId: string): RunBlobRecord | null;

  upsertPasskeyCredential(cred: PasskeyCredentialRecord): PasskeyCredentialRecord;
  getPasskeyCredential(id: string): PasskeyCredentialRecord | null;
  listPasskeyCredentials(): readonly PasskeyCredentialRecord[];
  deletePasskeyCredential(id: string): boolean;

  addApiToken(token: ApiTokenRecord): ApiTokenRecord;
  findApiTokenByHash(hash: string): ApiTokenRecord | null;
  listApiTokens(): readonly ApiTokenRecord[];
  revokeApiToken(id: string, revokedAt: string): ApiTokenRecord | null;

  appendGlobalAudit(record: OperatorAuditRecord): OperatorAuditRecord;
  listGlobalAudits(): readonly OperatorAuditRecord[];

  upsertWorkspaceKey(record: EncryptedWorkspaceKeyRecord): EncryptedWorkspaceKeyRecord;
  listWorkspaceKeys(workspaceId?: string | null): readonly EncryptedWorkspaceKeyRecord[];

  upsertModelOverride(record: ModelOverrideRecord): ModelOverrideRecord;
  listModelOverrides(workspaceId?: string | null): readonly ModelOverrideRecord[];
  deleteModelOverride(workspaceId: string | null, fromModel: string): boolean;

  upsertMcpEdge(edge: WorkspaceEventEdge): WorkspaceEventEdge;
  listMcpEdges(): readonly WorkspaceEventEdge[];

  appendEvent(input: AppendEventInput): StoredEventRecord;
  listEventsSince(afterSeq: number, workspaceId?: string): readonly StoredEventRecord[];
  listUnflushedEvents(limit?: number): readonly StoredEventRecord[];
  markEventsFlushed(eventIds: readonly string[], objectKey: string): number;

  upsertMilestone(milestone: MilestoneRecord): MilestoneRecord;
  getMilestone(workspaceId: string, slugOrId: string): MilestoneRecord | null;
  listMilestones(workspaceId?: string): readonly MilestoneRecord[];

  upsertSpec(spec: SpecRecord): SpecRecord;
  getSpec(id: string): SpecRecord | null;
  listSpecs(milestoneId?: string, opts?: { readonly includeBody?: boolean }): readonly SpecRecord[];

  upsertSpecCheck(check: SpecCheckRecord): SpecCheckRecord;
  listSpecChecks(specId: string): readonly SpecCheckRecord[];

  upsertWorklogThread(thread: WorklogThreadRecord): WorklogThreadRecord;
  listWorklogThreads(workspaceId?: string, milestoneId?: string): readonly WorklogThreadRecord[];
  appendWorklogEntry(entry: WorklogEntryRecord): WorklogEntryRecord;
  listWorklogEntries(threadId: string): readonly WorklogEntryRecord[];

  acquireSpecClaim(input: AcquireSpecClaimInput): AcquireSpecClaimResult;
  releaseSpecClaim(specId: string, holderId?: string): boolean;
  getSpecClaim(specId: string, nowIso?: string): SpecClaimRecord | null;
  importTrackerBatch(batch: TrackerBatchInput): TrackerBatchResult;
}

interface MutableStoredEventRecord {
  seq: number;
  event_id: string;
  workspace_id: string;
  djinn_id: string | null;
  run_id: string | null;
  kind: EventKind;
  zone: TrustZone;
  trust_label?: TrustLabel;
  trustLabel?: TrustLabel;
  source_event_ids: readonly string[];
  payload: JsonRecord;
  created_at: string;
  flushedParquetKey: string | null;
}

/** Strict in-memory ControlPlaneStore enforcing all schema invariants for fast tests and local dev. */
export class MemoryControlPlaneStore implements ControlPlaneStore {
  private readonly workspaces = new Map<string, WorkspaceRecord>();
  private readonly workers = new Map<string, WorkerRecord>();
  private readonly djinns = new Map<string, DjinnRecord>();
  private readonly messages: DjinnMessageRecord[] = [];
  private readonly jobs = new Map<string, JobRecord>();
  private readonly runs = new Map<string, RunRecord>();
  private readonly runByIdem = new Map<string, string>();
  private readonly candles = new Map<string, CandleRecord>();
  private readonly approvals = new Map<string, ApprovalRecord>();
  private readonly handoffs = new Map<string, ApprovalHandoffRecord>();
  private readonly tokensByHash = new Map<string, ApiTokenRecord>();
  private readonly globalAudits: OperatorAuditRecord[] = [];
  private readonly keys = new Map<string, EncryptedWorkspaceKeyRecord>();
  private readonly modelOverrides = new Map<string, ModelOverrideRecord>();
  private readonly mcpEdges = new Map<string, WorkspaceEventEdge>();
  private readonly events: StoredEventRecord[] = [];
  private readonly milestones = new Map<string, MilestoneRecord>();
  private readonly specs = new Map<string, SpecRecord>();
  private readonly specChecks = new Map<string, SpecCheckRecord>();
  private readonly worklogThreads = new Map<string, WorklogThreadRecord>();
  private readonly worklogEntries = new Map<string, WorklogEntryRecord>();
  private readonly specClaims = new Map<string, SpecClaimRecord>();
  private readonly runJournal = new Map<string, RunJournalRecord>();
  private readonly runBlobs = new Map<string, RunBlobRecord>();
  private readonly passkeyCredentials = new Map<string, PasskeyCredentialRecord>();
  private msgSeq = 0;
  private eventSeq = 0;

  createWorkspace(ws: WorkspaceRecord): WorkspaceRecord | null {
    if (this.workspaces.has(ws.id)) return null;
    const normSlug = ws.slug.toLowerCase();
    for (const existing of this.workspaces.values()) {
      if (existing.slug.toLowerCase() === normSlug) return null;
    }
    this.workspaces.set(ws.id, ws);
    return ws;
  }

  upsertWorkspace(ws: WorkspaceRecord): WorkspaceRecord {
    this.workspaces.set(ws.id, ws);
    return ws;
  }

  getWorkspace(idOrSlug: string): WorkspaceRecord | null {
    const direct = this.workspaces.get(idOrSlug);
    if (direct !== undefined) return direct;
    for (const ws of this.workspaces.values()) {
      if (ws.slug === idOrSlug) return ws;
    }
    return null;
  }

  listWorkspaces(): readonly WorkspaceRecord[] {
    return [...this.workspaces.values()];
  }

  upsertWorker(worker: WorkerRecord): WorkerRecord {
    this.workers.set(worker.id, worker);
    return worker;
  }

  getWorker(id: string): WorkerRecord | null {
    return this.workers.get(id) ?? null;
  }

  listWorkers(): readonly WorkerRecord[] {
    return [...this.workers.values()];
  }

  createDjinn(djinn: DjinnRecord): DjinnRecord {
    if (djinn.role === "master" && this.findMasterDjinn(djinn.workspaceId) !== null) {
      throw new Error(`workspace ${djinn.workspaceId} already has a master Djinn`);
    }
    this.djinns.set(djinn.id, djinn);
    return djinn;
  }

  updateDjinn(
    id: string,
    patch: Partial<Pick<DjinnRecord, "status" | "model" | "branchRef" | "baseCommitSha" | "updatedAt">>,
  ): DjinnRecord | null {
    const current = this.djinns.get(id);
    if (current === undefined) return null;
    const next: DjinnRecord = { ...current, ...patch };
    this.djinns.set(id, next);
    return next;
  }

  getDjinn(id: string): DjinnRecord | null {
    return this.djinns.get(id) ?? null;
  }

  findMasterDjinn(workspaceId: string): DjinnRecord | null {
    for (const djinn of this.djinns.values()) {
      if (djinn.workspaceId === workspaceId && djinn.role === "master") return djinn;
    }
    return null;
  }

  listDjinns(workspaceId?: string): readonly DjinnRecord[] {
    const all = [...this.djinns.values()];
    return workspaceId === undefined ? all : all.filter((d) => d.workspaceId === workspaceId);
  }

  enqueueMessage(input: Omit<DjinnMessageRecord, "id" | "seq" | "consumedAt">): DjinnMessageRecord {
    this.msgSeq += 1;
    const record: DjinnMessageRecord = {
      ...input,
      id: `msg_${randomUUID().slice(0, 12)}`,
      seq: this.msgSeq,
      consumedAt: null,
    };
    this.messages.push(record);
    return record;
  }

  listPendingMessages(djinnId: string): readonly DjinnMessageRecord[] {
    return this.messages.filter((m) => m.djinnId === djinnId && m.consumedAt === null);
  }

  markMessagesConsumed(messageIds: readonly string[], consumedAt: string): void {
    const targets = new Set(messageIds);
    for (let i = 0; i < this.messages.length; i += 1) {
      const msg = this.messages[i];
      if (msg !== undefined && targets.has(msg.id) && msg.consumedAt === null) {
        this.messages[i] = { ...msg, consumedAt };
      }
    }
  }

  upsertJob(job: JobRecord): JobRecord {
    this.jobs.set(job.id, job);
    return job;
  }

  getJob(id: string): JobRecord | null {
    return this.jobs.get(id) ?? null;
  }

  listJobs(workspaceId?: string): readonly JobRecord[] {
    const all = [...this.jobs.values()];
    return workspaceId === undefined ? all : all.filter((j) => j.workspaceId === workspaceId);
  }

  createRun(run: RunRecord): RunRecord {
    const existingId = this.runByIdem.get(run.idempotencyKey);
    if (existingId !== undefined) {
      const existing = this.runs.get(existingId);
      if (existing !== undefined) return existing;
    }
    this.runs.set(run.id, run);
    this.runByIdem.set(run.idempotencyKey, run.id);
    return run;
  }

  updateRun(id: string, patch: RunUpdatePatch): RunRecord | null {
    const current = this.runs.get(id);
    if (current === undefined) return null;
    const next: RunRecord = { ...current, ...patch };
    this.runs.set(id, next);
    return next;
  }

  addRunCost(runId: string, deltaUsd: number): RunRecord | null {
    if (!Number.isFinite(deltaUsd) || deltaUsd < 0) {
      throw new Error("deltaUsd must be a non-negative finite number");
    }
    const current = this.runs.get(runId);
    if (current === undefined) return null;
    const nextCost = Math.round((current.costUsd + deltaUsd) * 1_000_000) / 1_000_000;
    const next: RunRecord = { ...current, costUsd: nextCost };
    this.runs.set(runId, next);
    return next;
  }

  getRun(id: string): RunRecord | null {
    return this.runs.get(id) ?? null;
  }

  findRunByIdempotencyKey(key: string): RunRecord | null {
    const id = this.runByIdem.get(key);
    return id === undefined ? null : (this.runs.get(id) ?? null);
  }

  listRuns(workspaceId?: string): readonly RunRecord[] {
    const all = [...this.runs.values()];
    return workspaceId === undefined ? all : all.filter((r) => r.workspaceId === workspaceId);
  }

  upsertCandle(candle: CandleRecord): CandleRecord {
    const composite = `${candle.workspaceId}\0${candle.key}`;
    this.candles.set(composite, candle);
    return candle;
  }

  getCandleByKey(workspaceId: string, key: string): CandleRecord | null {
    return this.candles.get(`${workspaceId}\0${key}`) ?? null;
  }

  listCandles(workspaceId?: string): readonly CandleRecord[] {
    const all = [...this.candles.values()];
    return workspaceId === undefined ? all : all.filter((c) => c.workspaceId === workspaceId);
  }

  createApproval(approval: ApprovalRecord): ApprovalRecord {
    this.approvals.set(approval.id, approval);
    return approval;
  }

  updateApproval(id: string, patch: ApprovalUpdatePatch): ApprovalRecord | null {
    const current = this.approvals.get(id);
    if (current === undefined) return null;
    const next: ApprovalRecord = { ...current, ...patch };
    this.approvals.set(id, next);
    return next;
  }

  consumeApprovalOnce(approvalId: string, nowIso: string): ApprovalRecord | null {
    const current = this.approvals.get(approvalId);
    if (current === undefined) return null;
    if (current.status !== "approved") return null;
    if ((current.consumedAt ?? null) !== null) return null;
    if (current.expiresAt !== undefined && current.expiresAt !== null) {
      const expiresMs = Date.parse(current.expiresAt);
      const nowMs = Date.parse(nowIso);
      if (!Number.isNaN(expiresMs) && !Number.isNaN(nowMs) && nowMs > expiresMs) {
        return null;
      }
    }
    const next: ApprovalRecord = { ...current, consumedAt: nowIso };
    this.approvals.set(approvalId, next);
    return next;
  }

  getApproval(id: string): ApprovalRecord | null {
    return this.approvals.get(id) ?? null;
  }

  listApprovals(workspaceId?: string): readonly ApprovalRecord[] {
    const all = [...this.approvals.values()];
    return workspaceId === undefined ? all : all.filter((a) => a.workspaceId === workspaceId);
  }

  createHandoff(handoff: ApprovalHandoffRecord): ApprovalHandoffRecord {
    const copy: ApprovalHandoffRecord = { ...handoff };
    this.handoffs.set(handoff.id, copy);
    return copy;
  }

  getHandoff(id: string): ApprovalHandoffRecord | null {
    return this.handoffs.get(id) ?? null;
  }

  listHandoffs(status?: HandoffStatus): readonly ApprovalHandoffRecord[] {
    const all = [...this.handoffs.values()];
    return status === undefined ? all : all.filter((h) => h.status === status);
  }

  resolveHandoffOnce(id: string, patch: ResolveHandoffPatch): ApprovalHandoffRecord | null {
    const existing = this.handoffs.get(id);
    if (existing === undefined || existing.status !== "pending") return null;
    const updated: ApprovalHandoffRecord = {
      ...existing,
      status: patch.status,
      resolvedBy: patch.resolvedBy,
      trustedEventId: patch.trustedEventId,
      resolvedAt: patch.resolvedAt,
      // Always wipe staged secret ciphertext once resolved.
      stagedCiphertextHex: null,
      stagedNonceHex: null,
      stagedTagHex: null,
      resultCiphertextHex: patch.resultCiphertextHex ?? null,
      resultNonceHex: patch.resultNonceHex ?? null,
      resultTagHex: patch.resultTagHex ?? null,
    };
    this.handoffs.set(id, updated);
    return updated;
  }

  claimHandoffOnce(id: string, claimedAt: string): ApprovalHandoffRecord | null {
    const existing = this.handoffs.get(id);
    if (existing === undefined || existing.status !== "approved" || existing.claimedAt !== null) return null;
    // Return snapshot with result ciphertext intact to caller while wiping stored copy immediately.
    const burned: ApprovalHandoffRecord = {
      ...existing,
      status: "claimed",
      claimedAt,
      resultCiphertextHex: null,
      resultNonceHex: null,
      resultTagHex: null,
    };
    this.handoffs.set(id, burned);
    return {
      ...existing,
      status: "claimed",
      claimedAt,
    };
  }

  cancelHandoffOnce(id: string, cancelledAt: string): ApprovalHandoffRecord | null {
    const existing = this.handoffs.get(id);
    if (existing === undefined || existing.status !== "pending") return null;
    const cancelled: ApprovalHandoffRecord = {
      ...existing,
      status: "expired",
      resolvedAt: cancelledAt,
      stagedCiphertextHex: null,
      stagedNonceHex: null,
      stagedTagHex: null,
    };
    this.handoffs.set(id, cancelled);
    return cancelled;
  }

  purgeExpiredHandoffs(nowIso: string): number {
    const nowMs = Date.parse(nowIso);
    let count = 0;
    for (const [id, rec] of this.handoffs.entries()) {
      const expMs = Date.parse(rec.expiresAt);
      if (rec.status === "pending" && Number.isFinite(expMs) && expMs <= nowMs) {
        this.handoffs.set(id, {
          ...rec,
          status: "expired",
          stagedCiphertextHex: null,
          stagedNonceHex: null,
          stagedTagHex: null,
        });
        count += 1;
      }
    }
    return count;
  }

  pruneTerminalHandoffs(olderThanIso: string): number {
    const cutoffMs = Date.parse(olderThanIso);
    if (!Number.isFinite(cutoffMs)) return 0;
    let deleted = 0;
    for (const [id, rec] of this.handoffs.entries()) {
      if (rec.status === "claimed" || rec.status === "denied" || rec.status === "expired") {
        const createdMs = Date.parse(rec.createdAt);
        if (Number.isFinite(createdMs) && createdMs < cutoffMs) {
          this.handoffs.delete(id);
          deleted += 1;
        }
      }
    }
    return deleted;
  }

  appendJournalEntry(entry: RunJournalRecord): RunJournalRecord {
    const slot = `${entry.runId}\0${String(entry.attempt)}\0${String(entry.turnIndex)}`;
    if (this.runJournal.has(slot)) {
      throw new Error(
        `run journal entry already exists for run ${entry.runId} attempt ${String(entry.attempt)} turn ${String(entry.turnIndex)}`,
      );
    }
    const stored: RunJournalRecord = {
      ...entry,
      sourceEventIds: [...entry.sourceEventIds],
    };
    this.runJournal.set(slot, stored);
    return stored;
  }

  listJournalEntries(runId: string, attempt?: number): readonly RunJournalRecord[] {
    return [...this.runJournal.values()]
      .filter((entry) => entry.runId === runId && (attempt === undefined || entry.attempt === attempt))
      .toSorted((a, b) => a.attempt - b.attempt || a.turnIndex - b.turnIndex);
  }

  putRunBlob(blob: RunBlobRecord): RunBlobRecord {
    this.runBlobs.set(blob.id, blob);
    return blob;
  }

  getRunBlob(blobId: string): RunBlobRecord | null {
    return this.runBlobs.get(blobId) ?? null;
  }

  upsertPasskeyCredential(cred: PasskeyCredentialRecord): PasskeyCredentialRecord {
    this.passkeyCredentials.set(cred.id, cred);
    return cred;
  }

  getPasskeyCredential(id: string): PasskeyCredentialRecord | null {
    return this.passkeyCredentials.get(id) ?? null;
  }

  listPasskeyCredentials(): readonly PasskeyCredentialRecord[] {
    return [...this.passkeyCredentials.values()];
  }

  deletePasskeyCredential(id: string): boolean {
    return this.passkeyCredentials.delete(id);
  }

  addApiToken(token: ApiTokenRecord): ApiTokenRecord {
    if (token.scope === "approve" && !token.isHuman) {
      throw new Error("approve scope tokens must belong to a verified human operator");
    }
    if (this.tokensByHash.has(token.tokenHash)) {
      throw new Error("API token hash already exists");
    }
    this.tokensByHash.set(token.tokenHash, token);
    return token;
  }

  findApiTokenByHash(hash: string): ApiTokenRecord | null {
    return this.tokensByHash.get(hash) ?? null;
  }

  listApiTokens(): readonly ApiTokenRecord[] {
    return [...this.tokensByHash.values()];
  }

  revokeApiToken(id: string, revokedAt: string): ApiTokenRecord | null {
    for (const [hash, rec] of this.tokensByHash.entries()) {
      if (rec.id !== id) continue;
      if (rec.revokedAt !== null) return null;
      const updated: ApiTokenRecord = { ...rec, revokedAt };
      this.tokensByHash.set(hash, updated);
      return updated;
    }
    return null;
  }

  appendGlobalAudit(record: OperatorAuditRecord): OperatorAuditRecord {
    this.globalAudits.push(record);
    return record;
  }

  listGlobalAudits(): readonly OperatorAuditRecord[] {
    return [...this.globalAudits];
  }

  upsertWorkspaceKey(record: EncryptedWorkspaceKeyRecord): EncryptedWorkspaceKeyRecord {
    const slot = `${record.workspaceId ?? "__global__"}\0${record.provider}\0${record.label}`;
    this.keys.set(slot, record);
    return record;
  }

  listWorkspaceKeys(workspaceId?: string | null): readonly EncryptedWorkspaceKeyRecord[] {
    const all = [...this.keys.values()];
    if (workspaceId === undefined) return all;
    return all.filter((k) => k.workspaceId === workspaceId);
  }

  upsertModelOverride(record: ModelOverrideRecord): ModelOverrideRecord {
    const slot = `${record.workspaceId ?? "__global__"}\0${record.fromModel.trim().toLowerCase()}`;
    this.modelOverrides.set(slot, record);
    return record;
  }

  listModelOverrides(workspaceId?: string | null): readonly ModelOverrideRecord[] {
    const all = [...this.modelOverrides.values()];
    if (workspaceId === undefined) return all;
    return all.filter((o) => o.workspaceId === workspaceId);
  }

  deleteModelOverride(workspaceId: string | null, fromModel: string): boolean {
    const slot = `${workspaceId ?? "__global__"}\0${fromModel.trim().toLowerCase()}`;
    return this.modelOverrides.delete(slot);
  }

  upsertMcpEdge(edge: WorkspaceEventEdge): WorkspaceEventEdge {
    if (edge.fromWorkspaceId === edge.toWorkspaceId) {
      throw new Error("cross-workspace MCP event edge cannot point to the same workspace");
    }
    this.mcpEdges.set(`${edge.fromWorkspaceId}\0${edge.toWorkspaceId}\0${edge.eventName}`, edge);
    return edge;
  }

  listMcpEdges(): readonly WorkspaceEventEdge[] {
    return [...this.mcpEdges.values()];
  }

  appendEvent(input: AppendEventInput): StoredEventRecord {
    if (!canWriteTrustZone(input.zone, input.isHumanOperator)) {
      throw new Error("only verified human operator sessions may write trusted events");
    }
    this.eventSeq += 1;
    const record: MutableStoredEventRecord = {
      seq: this.eventSeq,
      event_id: `ev_${String(this.eventSeq).padStart(8, "0")}_${randomUUID().slice(0, 8)}`,
      workspace_id: input.workspaceId,
      djinn_id: input.djinnId,
      run_id: input.runId,
      kind: input.kind,
      zone: input.zone,
      source_event_ids: [...input.sourceEventIds],
      payload: input.payload,
      created_at: input.createdAt ?? new Date().toISOString(),
      flushedParquetKey: null,
    };
    if (input.trustLabel !== undefined) {
      record.trust_label = input.trustLabel;
      record.trustLabel = input.trustLabel;
    }
    this.events.push(record);
    return record;
  }

  listEventsSince(afterSeq: number, workspaceId?: string): readonly StoredEventRecord[] {
    return this.events.filter(
      (ev) => ev.seq > afterSeq && (workspaceId === undefined || ev.workspace_id === workspaceId),
    );
  }

  listUnflushedEvents(limit: number = 1_000): readonly StoredEventRecord[] {
    const cap = Math.max(1, limit);
    return this.events.filter((ev) => ev.flushedParquetKey === null).slice(0, cap);
  }

  markEventsFlushed(eventIds: readonly string[], objectKey: string): number {
    const targets = new Set(eventIds);
    let updated = 0;
    for (let i = 0; i < this.events.length; i += 1) {
      const ev = this.events[i];
      if (ev !== undefined && targets.has(ev.event_id) && ev.flushedParquetKey === null) {
        this.events[i] = { ...ev, flushedParquetKey: objectKey };
        updated += 1;
      }
    }
    return updated;
  }

  upsertMilestone(milestone: MilestoneRecord): MilestoneRecord {
    for (const existing of this.milestones.values()) {
      if (existing.workspaceId === milestone.workspaceId && existing.slug === milestone.slug && existing.id !== milestone.id) {
        this.milestones.delete(existing.id);
      }
    }
    this.milestones.set(milestone.id, milestone);
    return milestone;
  }

  getMilestone(workspaceId: string, slugOrId: string): MilestoneRecord | null {
    const direct = this.milestones.get(slugOrId);
    if (direct !== undefined && direct.workspaceId === workspaceId) return direct;
    for (const ms of this.milestones.values()) {
      if (ms.workspaceId === workspaceId && (ms.slug === slugOrId || ms.id === slugOrId)) {
        return ms;
      }
    }
    return null;
  }

  listMilestones(workspaceId?: string): readonly MilestoneRecord[] {
    const all = [...this.milestones.values()];
    return workspaceId === undefined ? all : all.filter((m) => m.workspaceId === workspaceId);
  }

  upsertSpec(spec: SpecRecord): SpecRecord {
    for (const existing of this.specs.values()) {
      if (existing.milestoneId === spec.milestoneId && existing.slug === spec.slug && existing.id !== spec.id) {
        this.specs.delete(existing.id);
      }
    }
    this.specs.set(spec.id, { ...spec, dependsOn: [...spec.dependsOn] });
    return this.specs.get(spec.id) ?? spec;
  }

  getSpec(id: string): SpecRecord | null {
    return this.specs.get(id) ?? null;
  }

  listSpecs(milestoneId?: string, _opts?: { readonly includeBody?: boolean }): readonly SpecRecord[] {
    const all = [...this.specs.values()];
    const filtered = milestoneId === undefined ? all : all.filter((s) => s.milestoneId === milestoneId);
    return filtered.toSorted((a, b) => a.slug.localeCompare(b.slug));
  }

  upsertSpecCheck(check: SpecCheckRecord): SpecCheckRecord {
    const key = `${check.specId}\0${String(check.itemIndex)}`;
    this.specChecks.set(key, check);
    return check;
  }

  listSpecChecks(specId: string): readonly SpecCheckRecord[] {
    return [...this.specChecks.values()]
      .filter((c) => c.specId === specId)
      .toSorted((a, b) => a.itemIndex - b.itemIndex);
  }

  upsertWorklogThread(thread: WorklogThreadRecord): WorklogThreadRecord {
    this.worklogThreads.set(thread.id, thread);
    return thread;
  }

  listWorklogThreads(workspaceId?: string, milestoneId?: string): readonly WorklogThreadRecord[] {
    return [...this.worklogThreads.values()].filter(
      (t) =>
        (workspaceId === undefined || t.workspaceId === workspaceId) &&
        (milestoneId === undefined || t.milestoneId === milestoneId),
    );
  }

  appendWorklogEntry(entry: WorklogEntryRecord): WorklogEntryRecord {
    this.worklogEntries.set(entry.id, entry);
    return entry;
  }

  listWorklogEntries(threadId: string): readonly WorklogEntryRecord[] {
    return [...this.worklogEntries.values()]
      .filter((e) => e.threadId === threadId)
      .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  acquireSpecClaim(input: AcquireSpecClaimInput): AcquireSpecClaimResult {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const existing = this.specClaims.get(input.specId);
    if (existing !== undefined) {
      const expiresMs = Date.parse(existing.expiresAt);
      if (expiresMs > nowMs && existing.holderId !== input.holderId) {
        return { acquired: false, existing };
      }
    }
    const ttlMs = Math.max(1, input.ttlSeconds) * 1_000;
    const claim: SpecClaimRecord = {
      specId: input.specId,
      holderId: input.holderId,
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      createdAt: nowIso,
    };
    this.specClaims.set(input.specId, claim);
    return { acquired: true, claim };
  }

  releaseSpecClaim(specId: string, holderId?: string): boolean {
    const existing = this.specClaims.get(specId);
    if (existing === undefined) return false;
    if (holderId !== undefined && existing.holderId !== holderId) return false;
    this.specClaims.delete(specId);
    return true;
  }

  getSpecClaim(specId: string, nowIso?: string): SpecClaimRecord | null {
    const existing = this.specClaims.get(specId);
    if (existing === undefined) return null;
    const nowMs = Date.parse(nowIso ?? new Date().toISOString());
    if (Date.parse(existing.expiresAt) <= nowMs) return null;
    return existing;
  }

  importTrackerBatch(batch: TrackerBatchInput): TrackerBatchResult {
    for (const ms of batch.milestones) this.upsertMilestone(ms);
    for (const sp of batch.specs) this.upsertSpec(sp);
    for (const chk of batch.specChecks) this.upsertSpecCheck(chk);
    for (const th of batch.worklogThreads) this.upsertWorklogThread(th);
    for (const en of batch.worklogEntries) this.appendWorklogEntry(en);
    return {
      milestones: batch.milestones.length,
      specs: batch.specs.length,
      specChecks: batch.specChecks.length,
      worklogThreads: batch.worklogThreads.length,
      worklogEntries: batch.worklogEntries.length,
    };
  }

  /** Hydrate a persisted Djinn message row directly into the in-memory cache with its original seq. */
  hydrateMessage(record: DjinnMessageRecord): void {
    this.messages.push(record);
    if (record.seq > this.msgSeq) this.msgSeq = record.seq;
  }

  /** Hydrate a persisted immutable event row directly into the in-memory cache with its original seq. */
  hydrateEvent(record: StoredEventRecord): void {
    this.events.push(record);
    if (record.seq > this.eventSeq) this.eventSeq = record.seq;
  }

  /** Hydrate a persisted spec claim directly into the in-memory cache. */
  hydrateSpecClaim(record: SpecClaimRecord): void {
    this.specClaims.set(record.specId, record);
  }

  /** Hydrate a persisted run journal entry directly into the in-memory cache. */
  hydrateJournalEntry(entry: RunJournalRecord): void {
    const slot = `${entry.runId}\0${String(entry.attempt)}\0${String(entry.turnIndex)}`;
    this.runJournal.set(slot, {
      ...entry,
      sourceEventIds: [...entry.sourceEventIds],
    });
  }
}
