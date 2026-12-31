/**
 * Full PostgreSQL 17 read/write persistence implementation of `ControlPlaneStore`.
 *
 * Strategy:
 * - Hydrates all operational and tracker tables in a single PostgreSQL round-trip on boot.
 * - Keeps a synchronized in-memory mirror (`MemoryControlPlaneStore`) for instant reads.
 * - Writes every mutation durably to PostgreSQL via `psql` over stdin (`PG*` env auth,
 *   zero secrets in argv, zero external runtime dependencies).
 */

import { randomUUID } from "node:crypto";

import type { JsonValue } from "../../core/model.ts";
import {
  canWriteTrustZone,
  deriveOriginTrust,
  isBeliefTopic,
  isEventKind,
  isOriginTrust,
  isTrustLabel,
  type BeliefTopic,
  type CandleSeverity,
  type CandleState,
  type DjinnRole,
  type DjinnStatus,
  type EventKind,
  type IsolationDriver,
  type OriginTrust,
  type TokenScope,
  type TrustLabel,
  type TrustZone,
} from "../contracts/events.ts";
import {
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  type JsonRecord,
} from "../contracts/json.ts";
import type { WorkspaceEventEdge } from "../contracts/mcp-events.ts";
import type { FastPathPin } from "../contracts/sandbox.ts";
import { scrubJsonRecord } from "../memory/scrubber.ts";
import {
  runPsqlSync,
  sqlByteaHex,
  sqlJsonb,
  sqlLiteral,
  sqlTextArray,
} from "./db.ts";
import {
  MemoryControlPlaneStore,
  type AcquireSpecClaimInput,
  type AcquireSpecClaimResult,
  type AcquireWakeLeaseInput,
  type AcquireWakeLeaseResult,
  type ApiTokenRecord,
  type AppendEventInput,
  type ApprovalHandoffRecord,
  type ApprovalRecord,
  type ApprovalUpdatePatch,
  type BeliefRecord,
  type BeliefStatus,
  type BucketUsageRecord,
  type CandleRecord,
  type ClaudeMdPinRecord,
  type ControlPlaneStore,
  type DjinnMessageRecord,
  type DjinnRecord,
  type EncryptedWorkspaceKeyRecord,
  type EventLineageRecord,
  type HandoffKind,
  type HandoffStatus,
  type JobExecutor,
  type JobOnOfflinePolicy,
  type JobRecord,
  type MemoryWatermarkRecord,
  type MilestoneRecord,
  type MilestoneStatus,
  type ModelOverrideRecord,
  type OperatorAuditRecord,
  type OrderCause,
  type OrderRecord,
  type OrderStatus,
  type OrderUpdatePatch,
  type PairedDeviceRecord,
  type ProjectBindingRecord,
  type ProposalRecord,
  type ProposalStatus,
  type ReleaseWakeLeaseResult,
  type ResolveHandoffPatch,
  type RunBlobKind,
  type RunBlobRecord,
  type RunJournalRecord,
  type RunRecord,
  type RunUpdatePatch,
  type SpecCheckRecord,
  type SpecCheckStatus,
  type SpecClaimRecord,
  type SpecRecord,
  type SpecStatus,
  type StoredEventRecord,
  type TrackerBatchInput,
  type TrackerBatchResult,
  type WakeLeaseRecord,
  type WakeReadRecord,
  type WorkerRecord,
  type WorklogEntryKind,
  type WorklogEntryRecord,
  type WorklogStage,
  type WorklogThreadRecord,
  type WorkspaceRecord,
} from "./store.ts";
import type { PasskeyAlgorithm, PasskeyCredentialRecord } from "./webauthn.ts";

export interface SyncSqlDriver {
  exec(sql: string): void;
  queryJsonValue(sql: string): JsonValue;
}

export interface PostgresHydrateCounts {
  readonly workspaces: number;
  readonly workers: number;
  readonly djinns: number;
  readonly messages: number;
  readonly jobs: number;
  readonly runs: number;
  readonly candles: number;
  readonly approvals: number;
  readonly apiTokens: number;
  readonly workspaceKeys: number;
  readonly modelOverrides: number;
  readonly mcpEdges: number;
  readonly events: number;
  readonly milestones: number;
  readonly specs: number;
  readonly specChecks: number;
  readonly worklogThreads: number;
  readonly worklogEntries: number;
  readonly specClaims: number;
  readonly runJournal: number;
  readonly runBlobs: number;
  readonly passkeyCredentials: number;
}

/** Build a zero-dependency synchronous PostgreSQL driver backed by `psql` over stdin. */
export function createPsqlSyncDriver(databaseUrl: string): SyncSqlDriver {
  return {
    exec(sql: string): void {
      runPsqlSync(databaseUrl, sql);
    },
    queryJsonValue(sql: string): JsonValue {
      const out = runPsqlSync(databaseUrl, sql).trim();
      if (out.length === 0) return null;
      const parsed: JsonValue = JSON.parse(out);
      return parsed;
    },
  };
}

export const HYDRATE_ALL_SQL = `
SELECT json_build_object(
  'workspaces', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, slug, display_name, default_isolation, icon_kind, icon_value,
           daily_spend_cap::double precision AS daily_spend_cap, created_at
    FROM workspaces ORDER BY created_at ASC
  ) t), '[]'::json),
  'workers', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, name, drivers, COALESCE(repos, '[]'::jsonb) AS repos, status, protocol_version,
           COALESCE(last_heartbeat_at, updated_at) AS last_heartbeat_at
    FROM workers ORDER BY id ASC
  ) t), '[]'::json),
  'djinns', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, role, parent_djinn_id, title, status, harness,
           model, isolation, branch_ref, base_commit_sha, created_at, updated_at
    FROM djinns ORDER BY created_at ASC
  ) t), '[]'::json),
  'djinn_messages', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, djinn_id, seq, sender_kind, sender_id, zone, trust_label, body, branch_ref,
           consumed_at, created_at
    FROM djinn_messages ORDER BY seq ASC
  ) t), '[]'::json),
  'jobs', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, djinn_id, slug, title, trigger_kind, schedule_cron,
           check_command, isolation_override, reads_untrusted_ext, paused,
           blocked_reason, consecutive_same_failures, last_failure_reason, next_due_at,
           fast_path_pin_json, skill_path, instructions, fixed_allowed_urls,
           executor, on_offline, runner_id, missed_periods,
           consecutive_equal_failures, last_failure_hash
    FROM jobs ORDER BY created_at ASC
  ) t), '[]'::json),
  'runs', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, djinn_id, job_id, worker_id, idempotency_key, status,
           isolation, branch_ref, commit_sha, failure_reason,
           cost_usd::double precision AS cost_usd, created_at, finished_at,
           attempt, run_start_sha, pinned_image_digest, parent_run_id, fork_from_turn,
           worker_reported_cost_usd::double precision AS worker_reported_cost_usd,
           trust_label, taint_source_event_ids
    FROM runs ORDER BY created_at ASC
  ) t), '[]'::json),
  'candles', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, key, title, body, severity, state, owning_djinn_id,
           source_run_id, answer_text, trusted_event_id, lit_at, updated_at
    FROM candles ORDER BY lit_at ASC
  ) t), '[]'::json),
  'approvals', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, djinn_id, run_id, capability, summary, status,
           resolved_by, resolved_via, resolution_note, trusted_event_id, created_at, resolved_at,
           attempt, payload_sha256, method, target_url, credential_label,
           source_event_ids, expires_at, consumed_at
    FROM approvals ORDER BY created_at ASC
  ) t), '[]'::json),
  'api_tokens', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, label, token_hash, scope, is_human, workspace_id, expires_at, revoked_at, created_at
    FROM api_tokens ORDER BY created_at ASC
  ) t), '[]'::json),
  'workspace_keys', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, provider, label,
           encode(encrypted_key, 'hex') AS encrypted_hex,
           encode(key_nonce, 'hex') AS nonce_hex,
           monthly_budget_usd::double precision AS monthly_budget_usd,
           updated_at
    FROM workspace_keys ORDER BY updated_at ASC
  ) t), '[]'::json),
  'model_overrides', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, from_model, to_model, approved_by, trusted_event_id,
           created_at, updated_at
    FROM workspace_model_overrides ORDER BY updated_at ASC
  ) t), '[]'::json),
  'mcp_event_edges', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, from_workspace_id, to_workspace_id, event_name, enabled
    FROM mcp_event_edges ORDER BY created_at ASC
  ) t), '[]'::json),
  'events', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT event_id, seq, workspace_id, djinn_id, run_id, kind, zone, trust_label,
           origin_trust, parent_event_ids, quarantined_at,
           source_event_ids, payload_json, created_at, flushed_parquet_key
    FROM events ORDER BY seq ASC
  ) t), '[]'::json),
  'project_bindings', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT workspace_id, project_id, bound_at, verified_by
    FROM project_bindings ORDER BY bound_at ASC
  ) t), '[]'::json),
  'event_lineage', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT event_id, seq, workspace_id, parent_event_ids, origin_trust, quarantined_at
    FROM event_lineage ORDER BY seq ASC
  ) t), '[]'::json),
  'wake_reads', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT wake_id, workspace_id, input_event_ids, input_belief_ids, card_hash,
           wake_trust, emitted_event_ids, created_at
    FROM wake_reads ORDER BY created_at ASC
  ) t), '[]'::json),
  'beliefs', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT belief_id, workspace_id, topic, key, value, valid_from, valid_to,
           recorded_at, superseded_at, supersedes_id, origin_trust,
           source_event_ids, quote, status
    FROM beliefs ORDER BY recorded_at ASC
  ) t), '[]'::json),
  'proposals', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT proposal_id, workspace_id, topic, key, value, supersedes_id,
           origin_trust, source_event_ids, quote, status, decided_by,
           decided_at, created_at
    FROM proposals ORDER BY created_at ASC
  ) t), '[]'::json),
  'claude_md_pins', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT workspace_id, approved_sha256, approved_by, approved_at
    FROM claude_md_pins ORDER BY workspace_id ASC
  ) t), '[]'::json),
  'project_wake_leases', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT workspace_id, holder_id, acquired_at, expires_at, wake_pending
    FROM project_wake_leases ORDER BY workspace_id ASC
  ) t), '[]'::json),
  'memory_watermarks', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT workspace_id, cold_max_seq, updated_at
    FROM memory_watermarks ORDER BY workspace_id ASC
  ) t), '[]'::json),
  'orders', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT order_id, workspace_id, project_id, cause, job_id, runner_id, machine_id,
           collie_session_id, status, run_epoch, chain_depth, origin_principal,
           hold_reason, result_summary, created_at, updated_at
    FROM orders ORDER BY created_at ASC
  ) t), '[]'::json),
  'paired_devices', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT device_id, public_key_ed25519_b64, label, revoked_at, created_at
    FROM paired_devices ORDER BY device_id ASC
  ) t), '[]'::json),
  'hill_nonces', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT nonce, ask_id, used_at
    FROM hill_nonces ORDER BY used_at DESC LIMIT 10000
  ) t), '[]'::json),
  'bucket_usage_log', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, bucket, machine_id, order_id, started_at
    FROM bucket_usage_log
    WHERE started_at > NOW() - INTERVAL '24 hours'
    ORDER BY id ASC
  ) t), '[]'::json),
  'milestones', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, number, slug, title, summary, status, owner,
           target_date::text AS target_date, '' AS readme_md, last_work_at, created_at, updated_at
    FROM milestones ORDER BY number ASC
  ) t), '[]'::json),
  'specs', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, milestone_id, slug, title, status, depends_on_refs, '' AS body_md, updated_at
    FROM specs ORDER BY slug ASC
  ) t), '[]'::json),
  'spec_checks', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, spec_id, item_index, description, command, expected, status, verified_at
    FROM spec_checks ORDER BY spec_id ASC, item_index ASC
  ) t), '[]'::json),
  'worklog_threads', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, milestone_id, spec_id, title, stage, created_at, updated_at
    FROM worklog_threads ORDER BY created_at ASC
  ) t), '[]'::json),
  'worklog_entries', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, thread_id, kind, left(body, 4000) AS body, created_at
    FROM worklog_entries ORDER BY created_at ASC
  ) t), '[]'::json),
  'spec_claims', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT spec_id, holder_id, expires_at, created_at
    FROM spec_claims ORDER BY created_at ASC
  ) t), '[]'::json),
  'run_journal', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, run_id, workspace_id, attempt, turn_index, trust_label,
           source_event_ids, wip_commit_sha, bundle_blob_id, cassette_blob_id,
           encrypted_exchange_json, cost_usd::double precision AS cost_usd, created_at
    FROM run_journal ORDER BY run_id ASC, attempt ASC, turn_index ASC
  ) t), '[]'::json),
  'run_blobs', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, workspace_id, run_id, attempt, turn_index, blob_kind,
           sha256, byte_length, encrypted_blob_json, created_at
    FROM run_blobs ORDER BY created_at ASC
  ) t), '[]'::json),
  'webauthn_credentials', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, label, rp_id, algorithm, public_key_pem, sign_count, created_at, last_used_at
    FROM webauthn_credentials ORDER BY created_at ASC
  ) t), '[]'::json),
  'approval_handoffs', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, kind, status, requested_by, workspace_id, verify_code, claim_secret_sha256,
           meta_json, staged_ciphertext_hex, staged_nonce_hex, staged_tag_hex,
           result_ciphertext_hex, result_nonce_hex, result_tag_hex,
           resolved_by, trusted_event_id, expires_at, created_at, resolved_at, claimed_at
    FROM approval_handoffs
    WHERE status IN ('pending', 'approved') OR created_at > NOW() - INTERVAL '24 hours'
    ORDER BY created_at ASC
  ) t), '[]'::json),
  'operator_audit_log', COALESCE((SELECT json_agg(row_to_json(t)) FROM (
    SELECT id, ruling, actor_id, workspace_id, payload_json, created_at
    FROM operator_audit_log ORDER BY created_at DESC LIMIT 500
  ) t), '[]'::json)
)::text;
`;

function asRecords(val: JsonValue | undefined): readonly JsonRecord[] {
  if (!Array.isArray(val)) return [];
  const out: JsonRecord[] = [];
  for (const item of val) {
    if (isJsonRecord(item)) out.push(item);
  }
  return out;
}

function asStringArray(val: JsonValue | undefined): readonly string[] {
  if (!Array.isArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (isString(item)) out.push(item);
  }
  return out;
}

function strOr(val: JsonValue | undefined, fallback: string = ""): string {
  return isString(val) ? val : fallback;
}

function nullableStr(val: JsonValue | undefined): string | null {
  return isString(val) ? val : null;
}

function numOr(val: JsonValue | undefined, fallback: number = 0): number {
  return isFiniteNumber(val) ? val : fallback;
}

function nullableNum(val: JsonValue | undefined): number | null {
  return isFiniteNumber(val) ? val : null;
}

function boolOr(val: JsonValue | undefined, fallback: boolean = false): boolean {
  return isBoolean(val) ? val : fallback;
}

function asIsolation(val: JsonValue | undefined): IsolationDriver {
  return val === "microvm" ? "microvm" : "container";
}

function asNullableIsolation(val: JsonValue | undefined): IsolationDriver | null {
  return val === "container" || val === "microvm" ? val : null;
}

function asIconKind(val: JsonValue | undefined): "emoji" | "icon" | "image" | null {
  return val === "emoji" || val === "icon" || val === "image" ? val : null;
}

function asWorkerStatus(val: JsonValue | undefined): WorkerRecord["status"] {
  return val === "online" || val === "draining" ? val : "offline";
}

function asDjinnRole(val: JsonValue | undefined): DjinnRole {
  return val === "master" ? "master" : "task";
}

function asDjinnStatus(val: JsonValue | undefined): DjinnStatus {
  if (
    val === "idle" ||
    val === "running" ||
    val === "waiting_human" ||
    val === "blocked" ||
    val === "completed" ||
    val === "failed" ||
    val === "cancelled"
  ) {
    return val;
  }
  return "idle";
}

function asHarness(val: JsonValue | undefined): DjinnRecord["harness"] {
  if (val === "pi" || val === "claude" || val === "agy" || val === "codex") return val;
  return "pi";
}

function asSenderKind(val: JsonValue | undefined): DjinnMessageRecord["senderKind"] {
  if (val === "operator" || val === "master_djinn" || val === "task_djinn" || val === "system" || val === "mcp") {
    return val;
  }
  return "system";
}

function asTrustZone(val: JsonValue | undefined): TrustZone {
  return val === "trusted" ? "trusted" : "untrusted";
}

function asTriggerKind(val: JsonValue | undefined): JobRecord["triggerKind"] {
  if (val === "schedule" || val === "order" || val === "vigil" || val === "event") return val;
  return "schedule";
}

function asRunStatus(val: JsonValue | undefined): RunRecord["status"] {
  if (
    val === "queued" ||
    val === "running" ||
    val === "waiting_approval" ||
    val === "waiting_human" ||
    val === "succeeded" ||
    val === "failed" ||
    val === "cancelled"
  ) {
    return val;
  }
  return "queued";
}

function asCandleSeverity(val: JsonValue | undefined): CandleSeverity {
  if (val === "critical" || val === "high" || val === "medium" || val === "low" || val === "info") return val;
  return "medium";
}

function asCandleState(val: JsonValue | undefined): CandleState {
  if (val === "lit" || val === "answered" || val === "accepted" || val === "out") return val;
  return "lit";
}

function asApprovalStatus(val: JsonValue | undefined): ApprovalRecord["status"] {
  if (val === "pending" || val === "approved" || val === "denied" || val === "expired") return val;
  return "pending";
}

function asResolvedVia(val: JsonValue | undefined): ApprovalRecord["resolvedVia"] {
  if (val === "web" || val === "collie_hill" || val === "cli") return val;
  return null;
}

function asTokenScope(val: JsonValue | undefined): TokenScope {
  if (val === "read" || val === "order" || val === "approve") return val;
  return "read";
}

function asEventKind(val: JsonValue | undefined): EventKind {
  return isString(val) && isEventKind(val) ? val : "djinn.turn";
}

function asTrustLabel(val: JsonValue | undefined, fallback: TrustLabel = "untrusted_internal"): TrustLabel {
  return isString(val) && isTrustLabel(val) ? val : fallback;
}

function asOriginTrust(val: JsonValue | undefined, fallback: OriginTrust = "external_untrusted"): OriginTrust {
  return isString(val) && isOriginTrust(val) ? val : fallback;
}

function asBeliefTopic(val: JsonValue | undefined): BeliefTopic {
  return isString(val) && isBeliefTopic(val) ? val : "decision";
}

function asBeliefStatus(val: JsonValue | undefined): BeliefStatus {
  if (val === "superseded" || val === "quarantined") return val;
  return "active";
}

function asProposalStatus(val: JsonValue | undefined): ProposalStatus {
  if (val === "approved" || val === "rejected" || val === "quarantined") return val;
  return "pending";
}

function asJobExecutor(val: JsonValue | undefined): JobExecutor {
  return val === "collie" ? "collie" : "worker";
}

function asJobOnOffline(val: JsonValue | undefined): JobOnOfflinePolicy {
  if (val === "queue") return "queue";
  if (isString(val) && val.startsWith("fallback:") && val.length > "fallback:".length) {
    return `fallback:${val.slice("fallback:".length)}`;
  }
  return "skip";
}

function asOrderCause(val: JsonValue | undefined): OrderCause {
  if (val === "djinn_wake" || val === "operator") return val;
  return "cron_job";
}

function asOrderStatus(val: JsonValue | undefined): OrderStatus {
  if (
    val === "queued" ||
    val === "running" ||
    val === "human_held" ||
    val === "completed" ||
    val === "failed" ||
    val === "cancelled" ||
    val === "skipped_offline"
  ) {
    return val;
  }
  return "queued";
}

function asRunBlobKind(val: JsonValue | undefined): RunBlobKind {
  if (val === "git_bundle" || val === "http_cassette" || val === "fast_path_script" || val === "opaque_handle") {
    return val;
  }
  return "opaque_handle";
}

function asPasskeyAlgorithm(val: JsonValue | undefined): PasskeyAlgorithm {
  return val === "EdDSA" ? "EdDSA" : "ES256";
}

function asHandoffKind(val: JsonValue | undefined): HandoffKind {
  return val === "pair_device" ? "pair_device" : "store_key";
}

function asHandoffStatus(val: JsonValue | undefined): HandoffStatus {
  if (val === "approved" || val === "denied" || val === "claimed" || val === "expired") return val;
  return "pending";
}

function asFastPathPin(val: JsonValue | undefined): FastPathPin | null {
  if (!isJsonRecord(val)) return null;
  if (!isNonEmptyString(val.blobSha)) return null;
  if (!isNonEmptyString(val.imageDigest)) return null;
  const command = asStringArray(val.command);
  if (command.length === 0) return null;
  if (!isString(val.policyJson)) return null;
  if (!isNonEmptyString(val.trustedEventId)) return null;
  return {
    blobSha: val.blobSha,
    imageDigest: val.imageDigest,
    command,
    policyJson: val.policyJson,
    trustedEventId: val.trustedEventId,
  };
}

function fastPathPinToJsonRecord(pin: FastPathPin): JsonRecord {
  return {
    blobSha: pin.blobSha,
    imageDigest: pin.imageDigest,
    command: [...pin.command],
    policyJson: pin.policyJson,
    trustedEventId: pin.trustedEventId,
  };
}

function defaultTrustLabelForZone(zone: TrustZone, label?: TrustLabel): TrustLabel {
  if (label !== undefined) return label;
  return zone === "trusted" ? "trusted" : "untrusted_internal";
}

function asMilestoneStatus(val: JsonValue | undefined): MilestoneStatus {
  if (
    val === "not_started" ||
    val === "in_progress" ||
    val === "blocked" ||
    val === "complete" ||
    val === "archived" ||
    val === "deferred" ||
    val === "closed"
  ) {
    return val;
  }
  return "not_started";
}

function asSpecStatus(val: JsonValue | undefined): SpecStatus {
  if (val === "pending" || val === "in_progress" || val === "blocked" || val === "complete" || val === "skipped") {
    return val;
  }
  return "pending";
}

function asSpecCheckStatus(val: JsonValue | undefined): SpecCheckStatus {
  if (val === "pending" || val === "verified" || val === "failed" || val === "skipped") return val;
  return "pending";
}

function asWorklogStage(val: JsonValue | undefined): WorklogStage {
  if (
    val === "open" ||
    val === "planned" ||
    val === "dispatched" ||
    val === "verified" ||
    val === "committed" ||
    val === "reviewed" ||
    val === "done"
  ) {
    return val;
  }
  return "open";
}

function asWorklogEntryKind(val: JsonValue | undefined): WorklogEntryKind {
  if (val === "note" || val === "artifact" || val === "decision" || val === "review") return val;
  return "note";
}

/** PostgreSQL-persisted ControlPlaneStore with instant in-memory read cache. */
export class PostgresControlPlaneStore implements ControlPlaneStore {
  private readonly driver: SyncSqlDriver;
  private readonly cache = new MemoryControlPlaneStore();
  private readonly hydrated: PostgresHydrateCounts;

  constructor(driver: SyncSqlDriver) {
    this.driver = driver;
    this.hydrated = this.hydrate();
  }

  /** Connect to PostgreSQL using `databaseUrl` and hydrate all tables immediately. */
  static connect(databaseUrl: string): PostgresControlPlaneStore {
    return new PostgresControlPlaneStore(createPsqlSyncDriver(databaseUrl));
  }

  /** Report row counts loaded during startup hydration. */
  hydrateCounts(): PostgresHydrateCounts {
    return this.hydrated;
  }

  private hydrate(): PostgresHydrateCounts {
    const raw = this.driver.queryJsonValue(HYDRATE_ALL_SQL);
    const snap: JsonRecord = isJsonRecord(raw) ? raw : {};

    const workspaces = asRecords(snap.workspaces);
    for (const row of workspaces) {
      this.cache.upsertWorkspace({
        id: strOr(row.id),
        slug: strOr(row.slug),
        displayName: strOr(row.display_name),
        defaultIsolation: asIsolation(row.default_isolation),
        iconKind: asIconKind(row.icon_kind),
        iconValue: nullableStr(row.icon_value),
        dailySpendCap: nullableNum(row.daily_spend_cap),
        createdAt: strOr(row.created_at),
      });
    }

    const workers = asRecords(snap.workers);
    for (const row of workers) {
      const drivers = asStringArray(row.drivers).map((d) => asIsolation(d));
      const repos = asStringArray(row.repos);
      this.cache.upsertWorker({
        id: strOr(row.id),
        name: strOr(row.name),
        drivers: drivers.length > 0 ? drivers : ["container"],
        repos,
        status: asWorkerStatus(row.status),
        protocolVersion: numOr(row.protocol_version, 1),
        lastHeartbeatAt: strOr(row.last_heartbeat_at),
      });
    }

    const djinns = asRecords(snap.djinns);
    for (const row of djinns) {
      this.cache.createDjinn({
        id: strOr(row.id),
        workspaceId: strOr(row.workspace_id),
        role: asDjinnRole(row.role),
        parentDjinnId: nullableStr(row.parent_djinn_id),
        title: strOr(row.title),
        status: asDjinnStatus(row.status),
        harness: asHarness(row.harness),
        model: nullableStr(row.model),
        isolation: asNullableIsolation(row.isolation),
        branchRef: nullableStr(row.branch_ref),
        baseCommitSha: nullableStr(row.base_commit_sha),
        createdAt: strOr(row.created_at),
        updatedAt: strOr(row.updated_at),
      });
    }

    const messages = asRecords(snap.djinn_messages);
    for (const row of messages) {
      const zone = asTrustZone(row.zone);
      this.cache.hydrateMessage({
        id: strOr(row.id),
        djinnId: strOr(row.djinn_id),
        seq: numOr(row.seq, 0),
        senderKind: asSenderKind(row.sender_kind),
        senderId: strOr(row.sender_id),
        zone,
        trustLabel: asTrustLabel(row.trust_label, defaultTrustLabelForZone(zone)),
        body: strOr(row.body),
        branchRef: nullableStr(row.branch_ref),
        consumedAt: nullableStr(row.consumed_at),
        createdAt: strOr(row.created_at),
      });
    }

    const jobs = asRecords(snap.jobs);
    for (const row of jobs) {
      this.cache.upsertJob({
        id: strOr(row.id),
        workspaceId: strOr(row.workspace_id),
        djinnId: nullableStr(row.djinn_id),
        slug: strOr(row.slug),
        title: strOr(row.title),
        triggerKind: asTriggerKind(row.trigger_kind),
        scheduleCron: nullableStr(row.schedule_cron),
        checkCommand: nullableStr(row.check_command),
        isolationOverride: asNullableIsolation(row.isolation_override),
        readsUntrustedExt: boolOr(row.reads_untrusted_ext),
        paused: boolOr(row.paused),
        blockedReason: nullableStr(row.blocked_reason),
        consecutiveSameFailures: numOr(row.consecutive_same_failures, 0),
        lastFailureReason: nullableStr(row.last_failure_reason),
        nextDueAt: nullableStr(row.next_due_at),
        fastPathPin: asFastPathPin(row.fast_path_pin_json),
        skillPath: nullableStr(row.skill_path),
        instructions: nullableStr(row.instructions),
        fixedAllowedUrls: asStringArray(row.fixed_allowed_urls),
        executor: asJobExecutor(row.executor),
        onOffline: asJobOnOffline(row.on_offline),
        runnerId: nullableStr(row.runner_id),
        missedPeriods: numOr(row.missed_periods, 0),
        consecutiveEqualFailures: numOr(row.consecutive_equal_failures, 0),
        lastFailureHash: nullableStr(row.last_failure_hash),
      });
    }

    const runs = asRecords(snap.runs);
    for (const row of runs) {
      this.cache.createRun({
        id: strOr(row.id),
        workspaceId: strOr(row.workspace_id),
        djinnId: strOr(row.djinn_id),
        jobId: nullableStr(row.job_id),
        workerId: nullableStr(row.worker_id),
        idempotencyKey: strOr(row.idempotency_key),
        status: asRunStatus(row.status),
        isolation: asIsolation(row.isolation),
        branchRef: nullableStr(row.branch_ref),
        commitSha: nullableStr(row.commit_sha),
        failureReason: nullableStr(row.failure_reason),
        costUsd: numOr(row.cost_usd, 0),
        createdAt: strOr(row.created_at),
        finishedAt: nullableStr(row.finished_at),
        attempt: numOr(row.attempt, 1),
        runStartSha: nullableStr(row.run_start_sha),
        pinnedImageDigest: nullableStr(row.pinned_image_digest),
        parentRunId: nullableStr(row.parent_run_id),
        forkFromTurn: nullableNum(row.fork_from_turn),
        workerReportedCostUsd: numOr(row.worker_reported_cost_usd, 0),
        trustLabel: asTrustLabel(row.trust_label),
        taintSourceEventIds: asStringArray(row.taint_source_event_ids),
      });
    }

    const candles = asRecords(snap.candles);
    for (const row of candles) {
      this.cache.upsertCandle({
        id: strOr(row.id),
        workspaceId: strOr(row.workspace_id),
        key: strOr(row.key),
        title: strOr(row.title),
        body: strOr(row.body),
        severity: asCandleSeverity(row.severity),
        state: asCandleState(row.state),
        owningDjinnId: nullableStr(row.owning_djinn_id),
        sourceRunId: nullableStr(row.source_run_id),
        answerText: nullableStr(row.answer_text),
        trustedEventId: nullableStr(row.trusted_event_id),
        litAt: strOr(row.lit_at),
        updatedAt: strOr(row.updated_at),
      });
    }

    const approvals = asRecords(snap.approvals);
    for (const row of approvals) {
      this.cache.createApproval({
        id: strOr(row.id),
        workspaceId: strOr(row.workspace_id),
        djinnId: strOr(row.djinn_id),
        runId: strOr(row.run_id),
        capability: strOr(row.capability),
        summary: strOr(row.summary),
        status: asApprovalStatus(row.status),
        resolvedBy: nullableStr(row.resolved_by),
        resolvedVia: asResolvedVia(row.resolved_via),
        resolutionNote: nullableStr(row.resolution_note),
        trustedEventId: nullableStr(row.trusted_event_id),
        createdAt: strOr(row.created_at),
        resolvedAt: nullableStr(row.resolved_at),
        attempt: numOr(row.attempt, 1),
        payloadSha256: nullableStr(row.payload_sha256),
        method: nullableStr(row.method),
        targetUrl: nullableStr(row.target_url),
        credentialLabel: nullableStr(row.credential_label),
        sourceEventIds: asStringArray(row.source_event_ids),
        expiresAt: nullableStr(row.expires_at),
        consumedAt: nullableStr(row.consumed_at),
      });
    }

    const apiTokens = asRecords(snap.api_tokens);
    for (const row of apiTokens) {
      this.cache.addApiToken({
        id: strOr(row.id),
        label: strOr(row.label),
        tokenHash: strOr(row.token_hash),
        scope: asTokenScope(row.scope),
        isHuman: boolOr(row.is_human),
        workspaceId: nullableStr(row.workspace_id),
        expiresAt: nullableStr(row.expires_at),
        revokedAt: nullableStr(row.revoked_at),
        createdAt: nullableStr(row.created_at),
      });
    }

    const workspaceKeys = asRecords(snap.workspace_keys);
    for (const row of workspaceKeys) {
      const combinedHex = strOr(row.encrypted_hex);
      const tagHex = combinedHex.length >= 32 ? combinedHex.slice(-32) : "";
      const ciphertextHex = combinedHex.length >= 32 ? combinedHex.slice(0, -32) : combinedHex;
      this.cache.upsertWorkspaceKey({
        id: strOr(row.id),
        workspaceId: nullableStr(row.workspace_id),
        provider: strOr(row.provider),
        label: strOr(row.label),
        ciphertextHex,
        nonceHex: strOr(row.nonce_hex),
        tagHex,
        monthlyBudgetUsd: nullableNum(row.monthly_budget_usd),
        updatedAt: strOr(row.updated_at),
      });
    }

    const modelOverrides = asRecords(snap.model_overrides);
    for (const row of modelOverrides) {
      this.cache.upsertModelOverride({
        id: strOr(row.id),
        workspaceId: nullableStr(row.workspace_id),
        fromModel: strOr(row.from_model),
        toModel: strOr(row.to_model),
        approvedBy: strOr(row.approved_by),
        trustedEventId: nullableStr(row.trusted_event_id),
        createdAt: strOr(row.created_at),
        updatedAt: strOr(row.updated_at),
      });
    }

    const mcpEdges = asRecords(snap.mcp_event_edges);
    for (const row of mcpEdges) {
      this.cache.upsertMcpEdge({
        id: strOr(row.id),
        fromWorkspaceId: strOr(row.from_workspace_id),
        toWorkspaceId: strOr(row.to_workspace_id),
        eventName: strOr(row.event_name),
        enabled: boolOr(row.enabled, true),
      });
    }

    const events = asRecords(snap.events);
    for (const row of events) {
      const payload = isJsonRecord(row.payload_json) ? row.payload_json : {};
      const zone = asTrustZone(row.zone);
      const trustLabel = asTrustLabel(row.trust_label, defaultTrustLabelForZone(zone));
      const fallbackOrigin: OriginTrust = zone === "trusted" ? "human_verified" : "external_untrusted";
      const originTrust = asOriginTrust(row.origin_trust, fallbackOrigin);
      const parentEventIds = asStringArray(row.parent_event_ids);
      const sourceEventIds = asStringArray(row.source_event_ids);
      const quarantinedAt = nullableStr(row.quarantined_at);
      this.cache.hydrateEvent({
        seq: numOr(row.seq, 0),
        event_id: strOr(row.event_id),
        workspace_id: strOr(row.workspace_id),
        djinn_id: nullableStr(row.djinn_id),
        run_id: nullableStr(row.run_id),
        kind: asEventKind(row.kind),
        zone,
        trust_label: trustLabel,
        trustLabel,
        origin_trust: originTrust,
        originTrust,
        parent_event_ids: parentEventIds.length > 0 ? parentEventIds : sourceEventIds,
        parentEventIds: parentEventIds.length > 0 ? parentEventIds : sourceEventIds,
        quarantined_at: quarantinedAt,
        quarantinedAt,
        source_event_ids: sourceEventIds,
        payload,
        created_at: strOr(row.created_at),
        flushedParquetKey: nullableStr(row.flushed_parquet_key),
      });
    }

    for (const row of asRecords(snap.project_bindings)) {
      this.cache.upsertProjectBinding({
        workspaceId: strOr(row.workspace_id),
        projectId: strOr(row.project_id),
        boundAt: strOr(row.bound_at),
        verifiedBy: nullableStr(row.verified_by),
      });
    }

    for (const row of asRecords(snap.event_lineage)) {
      this.cache.hydrateEventLineage({
        eventId: strOr(row.event_id),
        seq: numOr(row.seq, 0),
        workspaceId: strOr(row.workspace_id),
        parentEventIds: asStringArray(row.parent_event_ids),
        originTrust: asOriginTrust(row.origin_trust, "external_untrusted"),
        quarantinedAt: nullableStr(row.quarantined_at),
      });
    }

    for (const row of asRecords(snap.wake_reads)) {
      this.cache.recordWakeRead({
        wakeId: strOr(row.wake_id),
        workspaceId: strOr(row.workspace_id),
        inputEventIds: asStringArray(row.input_event_ids),
        inputBeliefIds: asStringArray(row.input_belief_ids),
        cardHash: nullableStr(row.card_hash),
        wakeTrust: asOriginTrust(row.wake_trust, "external_untrusted"),
        emittedEventIds: asStringArray(row.emitted_event_ids),
        createdAt: strOr(row.created_at),
      });
    }

    for (const row of asRecords(snap.beliefs)) {
      this.cache.upsertBelief({
        beliefId: strOr(row.belief_id),
        workspaceId: strOr(row.workspace_id),
        topic: asBeliefTopic(row.topic),
        key: strOr(row.key),
        value: strOr(row.value),
        validFrom: strOr(row.valid_from),
        validTo: nullableStr(row.valid_to),
        recordedAt: strOr(row.recorded_at),
        supersededAt: nullableStr(row.superseded_at),
        supersedesId: nullableStr(row.supersedes_id),
        originTrust: asOriginTrust(row.origin_trust, "external_untrusted"),
        sourceEventIds: asStringArray(row.source_event_ids),
        quote: nullableStr(row.quote),
        status: asBeliefStatus(row.status),
      });
    }

    for (const row of asRecords(snap.proposals)) {
      this.cache.upsertProposal({
        proposalId: strOr(row.proposal_id),
        workspaceId: strOr(row.workspace_id),
        topic: asBeliefTopic(row.topic),
        key: strOr(row.key),
        value: strOr(row.value),
        supersedesId: nullableStr(row.supersedes_id),
        originTrust: asOriginTrust(row.origin_trust, "external_untrusted"),
        sourceEventIds: asStringArray(row.source_event_ids),
        quote: nullableStr(row.quote),
        status: asProposalStatus(row.status),
        decidedBy: nullableStr(row.decided_by),
        decidedAt: nullableStr(row.decided_at),
        createdAt: strOr(row.created_at),
      });
    }

    for (const row of asRecords(snap.claude_md_pins)) {
      const sha = strOr(row.approved_sha256);
      if (/^[0-9a-f]{64}$/iu.test(sha)) {
        this.cache.upsertClaudeMdPin({
          workspaceId: strOr(row.workspace_id),
          approvedSha256: sha,
          approvedBy: strOr(row.approved_by),
          approvedAt: strOr(row.approved_at),
        });
      }
    }

    for (const row of asRecords(snap.project_wake_leases)) {
      this.cache.hydrateWakeLease({
        workspaceId: strOr(row.workspace_id),
        holderId: strOr(row.holder_id),
        acquiredAt: strOr(row.acquired_at),
        expiresAt: strOr(row.expires_at),
        wakePending: boolOr(row.wake_pending, false),
      });
    }

    for (const row of asRecords(snap.memory_watermarks)) {
      this.cache.hydrateMemoryWatermark({
        workspaceId: strOr(row.workspace_id),
        coldMaxSeq: numOr(row.cold_max_seq, 0),
        updatedAt: strOr(row.updated_at),
      });
    }

    for (const row of asRecords(snap.orders)) {
      this.cache.createOrder({
        orderId: strOr(row.order_id),
        workspaceId: strOr(row.workspace_id),
        projectId: strOr(row.project_id),
        cause: asOrderCause(row.cause),
        jobId: nullableStr(row.job_id),
        runnerId: strOr(row.runner_id),
        machineId: nullableStr(row.machine_id),
        collieSessionId: nullableStr(row.collie_session_id),
        status: asOrderStatus(row.status),
        runEpoch: numOr(row.run_epoch, 1),
        chainDepth: numOr(row.chain_depth, 0),
        originPrincipal: strOr(row.origin_principal),
        holdReason: nullableStr(row.hold_reason),
        resultSummary: nullableStr(row.result_summary),
        createdAt: strOr(row.created_at),
        updatedAt: strOr(row.updated_at),
      });
    }

    for (const row of asRecords(snap.paired_devices)) {
      this.cache.upsertPairedDevice({
        deviceId: strOr(row.device_id),
        publicKeyEd25519B64: strOr(row.public_key_ed25519_b64),
        label: nullableStr(row.label),
        revokedAt: nullableStr(row.revoked_at),
        createdAt: strOr(row.created_at),
      });
    }

    for (const row of asRecords(snap.hill_nonces)) {
      this.cache.hydrateHillNonce({
        nonce: strOr(row.nonce),
        askId: strOr(row.ask_id),
        usedAt: strOr(row.used_at),
      });
    }

    for (const row of asRecords(snap.bucket_usage_log)) {
      this.cache.hydrateBucketUsage({
        id: numOr(row.id, 0),
        bucket: strOr(row.bucket),
        machineId: strOr(row.machine_id),
        orderId: strOr(row.order_id),
        startedAt: strOr(row.started_at),
      });
    }

    const milestones = asRecords(snap.milestones);
    for (const row of milestones) {
      this.cache.upsertMilestone({
        id: strOr(row.id),
        workspaceId: strOr(row.workspace_id),
        number: numOr(row.number, 0),
        slug: strOr(row.slug),
        title: strOr(row.title),
        summary: strOr(row.summary),
        status: asMilestoneStatus(row.status),
        owner: nullableStr(row.owner),
        targetDate: nullableStr(row.target_date),
        readmeMd: strOr(row.readme_md),
        lastWorkAt: nullableStr(row.last_work_at),
        createdAt: strOr(row.created_at),
        updatedAt: strOr(row.updated_at),
      });
    }

    const specs = asRecords(snap.specs);
    for (const row of specs) {
      this.cache.upsertSpec({
        id: strOr(row.id),
        milestoneId: strOr(row.milestone_id),
        slug: strOr(row.slug),
        title: strOr(row.title),
        status: asSpecStatus(row.status),
        dependsOn: asStringArray(row.depends_on_refs),
        bodyMd: strOr(row.body_md),
        updatedAt: strOr(row.updated_at),
      });
    }

    const specChecks = asRecords(snap.spec_checks);
    for (const row of specChecks) {
      this.cache.upsertSpecCheck({
        id: strOr(row.id),
        specId: strOr(row.spec_id),
        itemIndex: numOr(row.item_index, 0),
        description: strOr(row.description),
        command: strOr(row.command),
        expected: strOr(row.expected),
        status: asSpecCheckStatus(row.status),
        verifiedAt: nullableStr(row.verified_at),
      });
    }

    const worklogThreads = asRecords(snap.worklog_threads);
    for (const row of worklogThreads) {
      this.cache.upsertWorklogThread({
        id: strOr(row.id),
        workspaceId: strOr(row.workspace_id),
        milestoneId: nullableStr(row.milestone_id),
        specId: nullableStr(row.spec_id),
        title: strOr(row.title),
        stage: asWorklogStage(row.stage),
        createdAt: strOr(row.created_at),
        updatedAt: strOr(row.updated_at),
      });
    }

    const worklogEntries = asRecords(snap.worklog_entries);
    for (const row of worklogEntries) {
      this.cache.appendWorklogEntry({
        id: strOr(row.id),
        threadId: strOr(row.thread_id),
        kind: asWorklogEntryKind(row.kind),
        body: strOr(row.body),
        createdAt: strOr(row.created_at),
      });
    }

    const specClaims = asRecords(snap.spec_claims);
    for (const row of specClaims) {
      this.cache.hydrateSpecClaim({
        specId: strOr(row.spec_id),
        holderId: strOr(row.holder_id),
        expiresAt: strOr(row.expires_at),
        createdAt: strOr(row.created_at),
      });
    }

    const runJournal = asRecords(snap.run_journal);
    for (const row of runJournal) {
      const encryptedExchangeJson = isJsonRecord(row.encrypted_exchange_json) ? row.encrypted_exchange_json : {};
      this.cache.hydrateJournalEntry({
        id: strOr(row.id),
        runId: strOr(row.run_id),
        workspaceId: strOr(row.workspace_id),
        attempt: numOr(row.attempt, 1),
        turnIndex: numOr(row.turn_index, 0),
        trustLabel: asTrustLabel(row.trust_label),
        sourceEventIds: asStringArray(row.source_event_ids),
        wipCommitSha: nullableStr(row.wip_commit_sha),
        bundleBlobId: nullableStr(row.bundle_blob_id),
        cassetteBlobId: nullableStr(row.cassette_blob_id),
        encryptedExchangeJson,
        costUsd: numOr(row.cost_usd, 0),
        createdAt: strOr(row.created_at),
      });
    }

    const runBlobs = asRecords(snap.run_blobs);
    for (const row of runBlobs) {
      const encryptedBlobJson = isJsonRecord(row.encrypted_blob_json) ? row.encrypted_blob_json : {};
      this.cache.putRunBlob({
        id: strOr(row.id),
        workspaceId: strOr(row.workspace_id),
        runId: strOr(row.run_id),
        attempt: numOr(row.attempt, 1),
        turnIndex: numOr(row.turn_index, 0),
        blobKind: asRunBlobKind(row.blob_kind),
        sha256: strOr(row.sha256),
        byteLength: numOr(row.byte_length, 0),
        encryptedBlobJson,
        createdAt: strOr(row.created_at),
      });
    }

    const passkeyCredentials = asRecords(snap.webauthn_credentials);
    for (const row of passkeyCredentials) {
      this.cache.upsertPasskeyCredential({
        id: strOr(row.id),
        label: strOr(row.label),
        rpId: strOr(row.rp_id),
        algorithm: asPasskeyAlgorithm(row.algorithm),
        publicKeyPem: strOr(row.public_key_pem),
        signCount: numOr(row.sign_count, 0),
        createdAt: strOr(row.created_at),
        lastUsedAt: nullableStr(row.last_used_at),
      });
    }

    const handoffs = asRecords(snap.approval_handoffs);
    for (const row of handoffs) {
      this.cache.createHandoff({
        id: strOr(row.id),
        kind: asHandoffKind(row.kind),
        status: asHandoffStatus(row.status),
        requestedBy: strOr(row.requested_by),
        workspaceId: nullableStr(row.workspace_id),
        verifyCode: strOr(row.verify_code),
        claimSecretSha256: strOr(row.claim_secret_sha256),
        meta: isJsonRecord(row.meta_json) ? row.meta_json : {},
        stagedCiphertextHex: nullableStr(row.staged_ciphertext_hex),
        stagedNonceHex: nullableStr(row.staged_nonce_hex),
        stagedTagHex: nullableStr(row.staged_tag_hex),
        resultCiphertextHex: nullableStr(row.result_ciphertext_hex),
        resultNonceHex: nullableStr(row.result_nonce_hex),
        resultTagHex: nullableStr(row.result_tag_hex),
        resolvedBy: nullableStr(row.resolved_by),
        trustedEventId: nullableStr(row.trusted_event_id),
        expiresAt: strOr(row.expires_at),
        createdAt: strOr(row.created_at),
        resolvedAt: nullableStr(row.resolved_at),
        claimedAt: nullableStr(row.claimed_at),
      });
    }

    const globalAudits = asRecords(snap.operator_audit_log);
    for (const row of globalAudits) {
      this.cache.appendGlobalAudit({
        id: strOr(row.id),
        ruling: strOr(row.ruling),
        actorId: strOr(row.actor_id),
        workspaceId: nullableStr(row.workspace_id),
        payload: isJsonRecord(row.payload_json) ? row.payload_json : {},
        createdAt: strOr(row.created_at),
      });
    }

    return {
      workspaces: workspaces.length,
      workers: workers.length,
      djinns: djinns.length,
      messages: messages.length,
      jobs: jobs.length,
      runs: runs.length,
      candles: candles.length,
      approvals: approvals.length,
      apiTokens: apiTokens.length,
      workspaceKeys: workspaceKeys.length,
      modelOverrides: modelOverrides.length,
      mcpEdges: mcpEdges.length,
      events: events.length,
      milestones: milestones.length,
      specs: specs.length,
      specChecks: specChecks.length,
      worklogThreads: worklogThreads.length,
      worklogEntries: worklogEntries.length,
      specClaims: specClaims.length,
      runJournal: runJournal.length,
      runBlobs: runBlobs.length,
      passkeyCredentials: passkeyCredentials.length,
    };
  }

  createWorkspace(ws: WorkspaceRecord): WorkspaceRecord | null {
    if (this.cache.getWorkspace(ws.id) !== null) return null;
    const normSlug = ws.slug.toLowerCase();
    for (const existing of this.cache.listWorkspaces()) {
      if (existing.slug.toLowerCase() === normSlug) return null;
    }
    this.driver.exec(`
      INSERT INTO workspaces (id, slug, display_name, default_isolation, icon_kind, icon_value, daily_spend_cap, created_at, updated_at)
      VALUES (${sqlLiteral(ws.id)}, ${sqlLiteral(ws.slug)}, ${sqlLiteral(ws.displayName)}, ${sqlLiteral(ws.defaultIsolation)},
              ${sqlLiteral(ws.iconKind)}, ${sqlLiteral(ws.iconValue)}, ${sqlLiteral(ws.dailySpendCap)},
              ${sqlLiteral(ws.createdAt)}::TIMESTAMPTZ, now())
      ON CONFLICT DO NOTHING;
    `);
    return this.cache.createWorkspace(ws);
  }

  upsertWorkspace(ws: WorkspaceRecord): WorkspaceRecord {
    this.driver.exec(`
      INSERT INTO workspaces (id, slug, display_name, default_isolation, icon_kind, icon_value, daily_spend_cap, created_at, updated_at)
      VALUES (${sqlLiteral(ws.id)}, ${sqlLiteral(ws.slug)}, ${sqlLiteral(ws.displayName)}, ${sqlLiteral(ws.defaultIsolation)},
              ${sqlLiteral(ws.iconKind)}, ${sqlLiteral(ws.iconValue)}, ${sqlLiteral(ws.dailySpendCap)},
              ${sqlLiteral(ws.createdAt)}::TIMESTAMPTZ, now())
      ON CONFLICT (id) DO UPDATE SET
        slug = EXCLUDED.slug,
        display_name = EXCLUDED.display_name,
        default_isolation = EXCLUDED.default_isolation,
        icon_kind = EXCLUDED.icon_kind,
        icon_value = EXCLUDED.icon_value,
        daily_spend_cap = EXCLUDED.daily_spend_cap,
        updated_at = now();
    `);
    return this.cache.upsertWorkspace(ws);
  }

  getWorkspace(idOrSlug: string): WorkspaceRecord | null {
    return this.cache.getWorkspace(idOrSlug);
  }

  listWorkspaces(): readonly WorkspaceRecord[] {
    return this.cache.listWorkspaces();
  }

  upsertWorker(worker: WorkerRecord): WorkerRecord {
    const reposJson = JSON.stringify(worker.repos ?? []);
    this.driver.exec(`
      INSERT INTO workers (id, name, drivers, repos, status, protocol_version, last_heartbeat_at, updated_at)
      VALUES (${sqlLiteral(worker.id)}, ${sqlLiteral(worker.name)}, ${sqlTextArray(worker.drivers)},
              ${sqlLiteral(reposJson)}::JSONB,
              ${sqlLiteral(worker.status)}, ${sqlLiteral(worker.protocolVersion)},
              ${sqlLiteral(worker.lastHeartbeatAt)}::TIMESTAMPTZ, now())
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        drivers = EXCLUDED.drivers,
        repos = EXCLUDED.repos,
        status = EXCLUDED.status,
        protocol_version = EXCLUDED.protocol_version,
        last_heartbeat_at = EXCLUDED.last_heartbeat_at,
        updated_at = now();
    `);
    return this.cache.upsertWorker({ ...worker, repos: worker.repos ?? [] });
  }

  getWorker(id: string): WorkerRecord | null {
    return this.cache.getWorker(id);
  }

  listWorkers(): readonly WorkerRecord[] {
    return this.cache.listWorkers();
  }

  createDjinn(djinn: DjinnRecord): DjinnRecord {
    if (djinn.role === "master" && this.cache.findMasterDjinn(djinn.workspaceId) !== null) {
      throw new Error(`workspace ${djinn.workspaceId} already has a master Djinn`);
    }
    this.driver.exec(`
      INSERT INTO djinns (id, workspace_id, role, parent_djinn_id, title, status, harness, model, isolation, branch_ref, base_commit_sha, created_at, updated_at)
      VALUES (${sqlLiteral(djinn.id)}, ${sqlLiteral(djinn.workspaceId)}, ${sqlLiteral(djinn.role)},
              ${sqlLiteral(djinn.parentDjinnId)}, ${sqlLiteral(djinn.title)}, ${sqlLiteral(djinn.status)},
              ${sqlLiteral(djinn.harness)}, ${sqlLiteral(djinn.model)}, ${sqlLiteral(djinn.isolation)},
              ${sqlLiteral(djinn.branchRef)}, ${sqlLiteral(djinn.baseCommitSha)},
              ${sqlLiteral(djinn.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(djinn.updatedAt)}::TIMESTAMPTZ);
    `);
    return this.cache.createDjinn(djinn);
  }

  updateDjinn(
    id: string,
    patch: Partial<Pick<DjinnRecord, "status" | "model" | "branchRef" | "baseCommitSha" | "updatedAt">>,
  ): DjinnRecord | null {
    const current = this.cache.getDjinn(id);
    if (current === null) return null;
    const next: DjinnRecord = { ...current, ...patch };
    this.driver.exec(`
      UPDATE djinns SET
        status = ${sqlLiteral(next.status)},
        model = ${sqlLiteral(next.model)},
        branch_ref = ${sqlLiteral(next.branchRef)},
        base_commit_sha = ${sqlLiteral(next.baseCommitSha)},
        updated_at = ${sqlLiteral(next.updatedAt)}::TIMESTAMPTZ
      WHERE id = ${sqlLiteral(id)};
    `);
    return this.cache.updateDjinn(id, patch);
  }

  getDjinn(id: string): DjinnRecord | null {
    return this.cache.getDjinn(id);
  }

  findMasterDjinn(workspaceId: string): DjinnRecord | null {
    return this.cache.findMasterDjinn(workspaceId);
  }

  listDjinns(workspaceId?: string): readonly DjinnRecord[] {
    return this.cache.listDjinns(workspaceId);
  }

  enqueueMessage(input: Omit<DjinnMessageRecord, "id" | "seq" | "consumedAt">): DjinnMessageRecord {
    const id = `msg_${randomUUID().slice(0, 12)}`;
    const trustLabel = defaultTrustLabelForZone(input.zone, input.trustLabel);
    const returned = this.driver.queryJsonValue(`
      INSERT INTO djinn_messages (id, djinn_id, sender_kind, sender_id, zone, trust_label, body, branch_ref, created_at)
      VALUES (${sqlLiteral(id)}, ${sqlLiteral(input.djinnId)}, ${sqlLiteral(input.senderKind)},
              ${sqlLiteral(input.senderId)}, ${sqlLiteral(input.zone)}, ${sqlLiteral(trustLabel)},
              ${sqlLiteral(input.body)}, ${sqlLiteral(input.branchRef)}, ${sqlLiteral(input.createdAt)}::TIMESTAMPTZ)
      RETURNING json_build_object('seq', seq)::text;
    `);
    const seq = isJsonRecord(returned) && isFiniteNumber(returned.seq) ? returned.seq : 1;
    const record: DjinnMessageRecord = { ...input, trustLabel, id, seq, consumedAt: null };
    this.cache.hydrateMessage(record);
    return record;
  }

  listPendingMessages(djinnId: string): readonly DjinnMessageRecord[] {
    return this.cache.listPendingMessages(djinnId);
  }

  markMessagesConsumed(messageIds: readonly string[], consumedAt: string): void {
    if (messageIds.length === 0) return;
    this.driver.exec(`
      UPDATE djinn_messages
      SET consumed_at = ${sqlLiteral(consumedAt)}::TIMESTAMPTZ
      WHERE id = ANY(${sqlTextArray(messageIds)}) AND consumed_at IS NULL;
    `);
    this.cache.markMessagesConsumed(messageIds, consumedAt);
  }

  upsertJob(job: JobRecord): JobRecord {
    const fastPathSql =
      job.fastPathPin !== undefined && job.fastPathPin !== null
        ? sqlJsonb(fastPathPinToJsonRecord(job.fastPathPin))
        : "NULL";
    const fixedUrlsSql =
      job.fixedAllowedUrls !== undefined && job.fixedAllowedUrls.length > 0
        ? sqlTextArray(job.fixedAllowedUrls)
        : "NULL";
    const executor = job.executor ?? "worker";
    const onOffline = job.onOffline ?? "skip";
    const runnerId = job.runnerId ?? null;
    const missedPeriods = job.missedPeriods ?? 0;
    const consecutiveEqualFailures = job.consecutiveEqualFailures ?? 0;
    const lastFailureHash = job.lastFailureHash ?? null;
    this.driver.exec(`
      INSERT INTO jobs (id, workspace_id, djinn_id, slug, title, trigger_kind, schedule_cron, check_command,
                        isolation_override, reads_untrusted_ext, paused, blocked_reason,
                        consecutive_same_failures, last_failure_reason, next_due_at, fast_path_pin_json,
                        skill_path, instructions, fixed_allowed_urls,
                        executor, on_offline, runner_id, missed_periods,
                        consecutive_equal_failures, last_failure_hash, updated_at)
      VALUES (${sqlLiteral(job.id)}, ${sqlLiteral(job.workspaceId)}, ${sqlLiteral(job.djinnId)},
              ${sqlLiteral(job.slug)}, ${sqlLiteral(job.title)}, ${sqlLiteral(job.triggerKind)},
              ${sqlLiteral(job.scheduleCron)}, ${sqlLiteral(job.checkCommand)}, ${sqlLiteral(job.isolationOverride)},
              ${sqlLiteral(job.readsUntrustedExt)}, ${sqlLiteral(job.paused)}, ${sqlLiteral(job.blockedReason)},
              ${sqlLiteral(job.consecutiveSameFailures)}, ${sqlLiteral(job.lastFailureReason)},
              ${sqlLiteral(job.nextDueAt)}::TIMESTAMPTZ, ${fastPathSql},
              ${sqlLiteral(job.skillPath ?? null)}, ${sqlLiteral(job.instructions ?? null)}, ${fixedUrlsSql},
              ${sqlLiteral(executor)}, ${sqlLiteral(onOffline)}, ${sqlLiteral(runnerId)},
              ${sqlLiteral(missedPeriods)}, ${sqlLiteral(consecutiveEqualFailures)},
              ${sqlLiteral(lastFailureHash)}, now())
      ON CONFLICT (id) DO UPDATE SET
        djinn_id = EXCLUDED.djinn_id,
        slug = EXCLUDED.slug,
        title = EXCLUDED.title,
        trigger_kind = EXCLUDED.trigger_kind,
        schedule_cron = EXCLUDED.schedule_cron,
        check_command = EXCLUDED.check_command,
        isolation_override = EXCLUDED.isolation_override,
        reads_untrusted_ext = EXCLUDED.reads_untrusted_ext,
        paused = EXCLUDED.paused,
        blocked_reason = EXCLUDED.blocked_reason,
        consecutive_same_failures = EXCLUDED.consecutive_same_failures,
        last_failure_reason = EXCLUDED.last_failure_reason,
        next_due_at = EXCLUDED.next_due_at,
        fast_path_pin_json = EXCLUDED.fast_path_pin_json,
        skill_path = EXCLUDED.skill_path,
        instructions = EXCLUDED.instructions,
        fixed_allowed_urls = EXCLUDED.fixed_allowed_urls,
        executor = EXCLUDED.executor,
        on_offline = EXCLUDED.on_offline,
        runner_id = EXCLUDED.runner_id,
        missed_periods = EXCLUDED.missed_periods,
        consecutive_equal_failures = EXCLUDED.consecutive_equal_failures,
        last_failure_hash = EXCLUDED.last_failure_hash,
        updated_at = now();
    `);
    return this.cache.upsertJob(job);
  }

  getJob(id: string): JobRecord | null {
    return this.cache.getJob(id);
  }

  listJobs(workspaceId?: string): readonly JobRecord[] {
    return this.cache.listJobs(workspaceId);
  }

  createRun(run: RunRecord): RunRecord {
    const existing = this.cache.findRunByIdempotencyKey(run.idempotencyKey);
    if (existing !== null) return existing;
    const attempt = run.attempt ?? 1;
    const runStartSha = run.runStartSha ?? null;
    const pinnedImageDigest = run.pinnedImageDigest ?? null;
    const parentRunId = run.parentRunId ?? null;
    const forkFromTurn = run.forkFromTurn ?? null;
    const workerReportedCostUsd = run.workerReportedCostUsd ?? 0;
    const trustLabel = run.trustLabel ?? "untrusted_internal";
    const taintSourceEventIds = run.taintSourceEventIds ?? [];
    this.driver.exec(`
      INSERT INTO runs (id, workspace_id, djinn_id, job_id, worker_id, idempotency_key, status,
                        isolation, branch_ref, commit_sha, failure_reason, cost_usd, created_at, finished_at,
                        attempt, run_start_sha, pinned_image_digest, parent_run_id, fork_from_turn,
                        worker_reported_cost_usd, trust_label, taint_source_event_ids)
      VALUES (${sqlLiteral(run.id)}, ${sqlLiteral(run.workspaceId)}, ${sqlLiteral(run.djinnId)},
              ${sqlLiteral(run.jobId)}, ${sqlLiteral(run.workerId)}, ${sqlLiteral(run.idempotencyKey)},
              ${sqlLiteral(run.status)}, ${sqlLiteral(run.isolation)}, ${sqlLiteral(run.branchRef)},
              ${sqlLiteral(run.commitSha)}, ${sqlLiteral(run.failureReason)}, ${sqlLiteral(run.costUsd)},
              ${sqlLiteral(run.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(run.finishedAt)}::TIMESTAMPTZ,
              ${sqlLiteral(attempt)}, ${sqlLiteral(runStartSha)}, ${sqlLiteral(pinnedImageDigest)},
              ${sqlLiteral(parentRunId)}, ${sqlLiteral(forkFromTurn)},
              ${sqlLiteral(workerReportedCostUsd)}, ${sqlLiteral(trustLabel)}, ${sqlTextArray(taintSourceEventIds)})
      ON CONFLICT (idempotency_key) DO NOTHING;
    `);
    return this.cache.createRun(run);
  }

  updateRun(id: string, patch: RunUpdatePatch): RunRecord | null {
    const current = this.cache.getRun(id);
    if (current === null) return null;
    const next: RunRecord = { ...current, ...patch };
    this.driver.exec(`
      UPDATE runs SET
        worker_id = ${sqlLiteral(next.workerId)},
        status = ${sqlLiteral(next.status)},
        branch_ref = ${sqlLiteral(next.branchRef)},
        commit_sha = ${sqlLiteral(next.commitSha)},
        failure_reason = ${sqlLiteral(next.failureReason)},
        cost_usd = ${sqlLiteral(next.costUsd)},
        finished_at = ${sqlLiteral(next.finishedAt)}::TIMESTAMPTZ,
        attempt = ${sqlLiteral(next.attempt ?? 1)},
        run_start_sha = ${sqlLiteral(next.runStartSha ?? null)},
        pinned_image_digest = ${sqlLiteral(next.pinnedImageDigest ?? null)},
        worker_reported_cost_usd = ${sqlLiteral(next.workerReportedCostUsd ?? 0)},
        trust_label = ${sqlLiteral(next.trustLabel ?? "untrusted_internal")},
        taint_source_event_ids = ${sqlTextArray(next.taintSourceEventIds ?? [])}
      WHERE id = ${sqlLiteral(id)};
    `);
    return this.cache.updateRun(id, patch);
  }

  addRunCost(runId: string, deltaUsd: number): RunRecord | null {
    if (!Number.isFinite(deltaUsd) || deltaUsd < 0) {
      throw new Error("deltaUsd must be a non-negative finite number");
    }
    const current = this.cache.getRun(runId);
    if (current === null) return null;
    const returned = this.driver.queryJsonValue(`
      UPDATE runs
      SET cost_usd = cost_usd + ${sqlLiteral(deltaUsd)}
      WHERE id = ${sqlLiteral(runId)}
      RETURNING json_build_object('cost_usd', cost_usd::double precision)::text;
    `);
    if (isJsonRecord(returned) && isFiniteNumber(returned.cost_usd)) {
      return this.cache.updateRun(runId, { costUsd: returned.cost_usd });
    }
    return this.cache.addRunCost(runId, deltaUsd);
  }

  getRun(id: string): RunRecord | null {
    return this.cache.getRun(id);
  }

  findRunByIdempotencyKey(key: string): RunRecord | null {
    return this.cache.findRunByIdempotencyKey(key);
  }

  listRuns(workspaceId?: string): readonly RunRecord[] {
    return this.cache.listRuns(workspaceId);
  }

  upsertCandle(candle: CandleRecord): CandleRecord {
    this.driver.exec(`
      INSERT INTO candles (id, workspace_id, key, title, body, severity, state, owning_djinn_id,
                           source_run_id, answer_text, trusted_event_id, lit_at, updated_at)
      VALUES (${sqlLiteral(candle.id)}, ${sqlLiteral(candle.workspaceId)}, ${sqlLiteral(candle.key)},
              ${sqlLiteral(candle.title)}, ${sqlLiteral(candle.body)}, ${sqlLiteral(candle.severity)},
              ${sqlLiteral(candle.state)}, ${sqlLiteral(candle.owningDjinnId)}, ${sqlLiteral(candle.sourceRunId)},
              ${sqlLiteral(candle.answerText)}, ${sqlLiteral(candle.trustedEventId)},
              ${sqlLiteral(candle.litAt)}::TIMESTAMPTZ, ${sqlLiteral(candle.updatedAt)}::TIMESTAMPTZ)
      ON CONFLICT (workspace_id, key) DO UPDATE SET
        title = EXCLUDED.title,
        body = EXCLUDED.body,
        severity = EXCLUDED.severity,
        state = EXCLUDED.state,
        owning_djinn_id = EXCLUDED.owning_djinn_id,
        source_run_id = EXCLUDED.source_run_id,
        answer_text = EXCLUDED.answer_text,
        trusted_event_id = EXCLUDED.trusted_event_id,
        lit_at = EXCLUDED.lit_at,
        updated_at = EXCLUDED.updated_at;
    `);
    return this.cache.upsertCandle(candle);
  }

  getCandleByKey(workspaceId: string, key: string): CandleRecord | null {
    return this.cache.getCandleByKey(workspaceId, key);
  }

  listCandles(workspaceId?: string): readonly CandleRecord[] {
    return this.cache.listCandles(workspaceId);
  }

  createApproval(approval: ApprovalRecord): ApprovalRecord {
    this.driver.exec(`
      INSERT INTO approvals (id, workspace_id, djinn_id, run_id, capability, summary, status,
                             resolved_by, resolved_via, resolution_note, trusted_event_id, created_at, resolved_at,
                             attempt, payload_sha256, method, target_url, credential_label,
                             source_event_ids, expires_at, consumed_at)
      VALUES (${sqlLiteral(approval.id)}, ${sqlLiteral(approval.workspaceId)}, ${sqlLiteral(approval.djinnId)},
              ${sqlLiteral(approval.runId)}, ${sqlLiteral(approval.capability)}, ${sqlLiteral(approval.summary)},
              ${sqlLiteral(approval.status)}, ${sqlLiteral(approval.resolvedBy)}, ${sqlLiteral(approval.resolvedVia)},
              ${sqlLiteral(approval.resolutionNote)}, ${sqlLiteral(approval.trustedEventId)},
              ${sqlLiteral(approval.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(approval.resolvedAt)}::TIMESTAMPTZ,
              ${sqlLiteral(approval.attempt ?? 1)}, ${sqlLiteral(approval.payloadSha256 ?? null)},
              ${sqlLiteral(approval.method ?? null)}, ${sqlLiteral(approval.targetUrl ?? null)},
              ${sqlLiteral(approval.credentialLabel ?? null)}, ${sqlTextArray(approval.sourceEventIds ?? [])},
              ${sqlLiteral(approval.expiresAt ?? null)}::TIMESTAMPTZ,
              ${sqlLiteral(approval.consumedAt ?? null)}::TIMESTAMPTZ)
      ON CONFLICT (id) DO NOTHING;
    `);
    return this.cache.createApproval(approval);
  }

  updateApproval(id: string, patch: ApprovalUpdatePatch): ApprovalRecord | null {
    const current = this.cache.getApproval(id);
    if (current === null) return null;
    const next: ApprovalRecord = { ...current, ...patch };
    this.driver.exec(`
      UPDATE approvals SET
        status = ${sqlLiteral(next.status)},
        resolved_by = ${sqlLiteral(next.resolvedBy)},
        resolved_via = ${sqlLiteral(next.resolvedVia)},
        resolution_note = ${sqlLiteral(next.resolutionNote)},
        trusted_event_id = ${sqlLiteral(next.trustedEventId)},
        resolved_at = ${sqlLiteral(next.resolvedAt)}::TIMESTAMPTZ,
        consumed_at = ${sqlLiteral(next.consumedAt ?? null)}::TIMESTAMPTZ
      WHERE id = ${sqlLiteral(id)};
    `);
    return this.cache.updateApproval(id, patch);
  }

  consumeApprovalOnce(approvalId: string, nowIso: string): ApprovalRecord | null {
    const current = this.cache.getApproval(approvalId);
    if (current === null) return null;
    if (current.status !== "approved") return null;
    if ((current.consumedAt ?? null) !== null) return null;
    if (current.expiresAt !== undefined && current.expiresAt !== null) {
      const expiresMs = Date.parse(current.expiresAt);
      const nowMs = Date.parse(nowIso);
      if (!Number.isNaN(expiresMs) && !Number.isNaN(nowMs) && nowMs > expiresMs) {
        return null;
      }
    }
    const returned = this.driver.queryJsonValue(`
      WITH updated AS (
        UPDATE approvals
        SET consumed_at = ${sqlLiteral(nowIso)}::TIMESTAMPTZ
        WHERE id = ${sqlLiteral(approvalId)}
          AND status = 'approved'
          AND consumed_at IS NULL
          AND (expires_at IS NULL OR expires_at >= ${sqlLiteral(nowIso)}::TIMESTAMPTZ)
        RETURNING consumed_at
      )
      SELECT json_build_object(
        'consumed', EXISTS(SELECT 1 FROM updated),
        'consumed_at', (SELECT consumed_at FROM updated LIMIT 1)
      )::text;
    `);
    if (!isJsonRecord(returned) || returned.consumed !== true) {
      return null;
    }
    const consumedAt = isString(returned.consumed_at) ? returned.consumed_at : nowIso;
    return this.cache.consumeApprovalOnce(approvalId, consumedAt);
  }

  getApproval(id: string): ApprovalRecord | null {
    return this.cache.getApproval(id);
  }

  listApprovals(workspaceId?: string): readonly ApprovalRecord[] {
    return this.cache.listApprovals(workspaceId);
  }

  createHandoff(handoff: ApprovalHandoffRecord): ApprovalHandoffRecord {
    this.driver.exec(`
      INSERT INTO approval_handoffs (
        id, kind, status, requested_by, workspace_id, verify_code, claim_secret_sha256,
        meta_json, staged_ciphertext_hex, staged_nonce_hex, staged_tag_hex,
        result_ciphertext_hex, result_nonce_hex, result_tag_hex,
        resolved_by, trusted_event_id, expires_at, created_at, resolved_at, claimed_at
      )
      VALUES (
        ${sqlLiteral(handoff.id)}, ${sqlLiteral(handoff.kind)}, ${sqlLiteral(handoff.status)},
        ${sqlLiteral(handoff.requestedBy)}, ${sqlLiteral(handoff.workspaceId)}, ${sqlLiteral(handoff.verifyCode)},
        ${sqlLiteral(handoff.claimSecretSha256)}, ${sqlJsonb(handoff.meta)},
        ${sqlLiteral(handoff.stagedCiphertextHex)}, ${sqlLiteral(handoff.stagedNonceHex)}, ${sqlLiteral(handoff.stagedTagHex)},
        ${sqlLiteral(handoff.resultCiphertextHex)}, ${sqlLiteral(handoff.resultNonceHex)}, ${sqlLiteral(handoff.resultTagHex)},
        ${sqlLiteral(handoff.resolvedBy)}, ${sqlLiteral(handoff.trustedEventId)},
        ${sqlLiteral(handoff.expiresAt)}::TIMESTAMPTZ, ${sqlLiteral(handoff.createdAt)}::TIMESTAMPTZ,
        ${sqlLiteral(handoff.resolvedAt)}::TIMESTAMPTZ, ${sqlLiteral(handoff.claimedAt)}::TIMESTAMPTZ
      );
    `);
    return this.cache.createHandoff(handoff);
  }

  getHandoff(id: string): ApprovalHandoffRecord | null {
    return this.cache.getHandoff(id);
  }

  listHandoffs(status?: HandoffStatus): readonly ApprovalHandoffRecord[] {
    return this.cache.listHandoffs(status);
  }

  resolveHandoffOnce(id: string, patch: ResolveHandoffPatch): ApprovalHandoffRecord | null {
    const existing = this.cache.getHandoff(id);
    if (existing === null || existing.status !== "pending") return null;
    const row = this.driver.queryJsonValue(`
      UPDATE approval_handoffs
      SET status = ${sqlLiteral(patch.status)},
          resolved_by = ${sqlLiteral(patch.resolvedBy)},
          trusted_event_id = ${sqlLiteral(patch.trustedEventId)},
          resolved_at = ${sqlLiteral(patch.resolvedAt)}::TIMESTAMPTZ,
          staged_ciphertext_hex = NULL,
          staged_nonce_hex = NULL,
          staged_tag_hex = NULL,
          result_ciphertext_hex = ${sqlLiteral(patch.resultCiphertextHex ?? null)},
          result_nonce_hex = ${sqlLiteral(patch.resultNonceHex ?? null)},
          result_tag_hex = ${sqlLiteral(patch.resultTagHex ?? null)}
      WHERE id = ${sqlLiteral(id)} AND status = 'pending'
      RETURNING json_build_object('id', id)::text;
    `);
    if (!isJsonRecord(row) || !isString(row.id)) return null;
    return this.cache.resolveHandoffOnce(id, patch);
  }

  claimHandoffOnce(id: string, claimedAt: string): ApprovalHandoffRecord | null {
    const existing = this.cache.getHandoff(id);
    if (existing === null || existing.status !== "approved" || existing.claimedAt !== null) return null;
    const row = this.driver.queryJsonValue(`
      UPDATE approval_handoffs
      SET status = 'claimed',
          claimed_at = ${sqlLiteral(claimedAt)}::TIMESTAMPTZ,
          result_ciphertext_hex = NULL,
          result_nonce_hex = NULL,
          result_tag_hex = NULL
      WHERE id = ${sqlLiteral(id)} AND status = 'approved' AND claimed_at IS NULL
      RETURNING json_build_object('id', id)::text;
    `);
    if (!isJsonRecord(row) || !isString(row.id)) return null;
    return this.cache.claimHandoffOnce(id, claimedAt);
  }

  cancelHandoffOnce(id: string, cancelledAt: string): ApprovalHandoffRecord | null {
    const existing = this.cache.getHandoff(id);
    if (existing === null || existing.status !== "pending") return null;
    const row = this.driver.queryJsonValue(`
      UPDATE approval_handoffs
      SET status = 'expired',
          resolved_at = ${sqlLiteral(cancelledAt)}::TIMESTAMPTZ,
          staged_ciphertext_hex = NULL,
          staged_nonce_hex = NULL,
          staged_tag_hex = NULL
      WHERE id = ${sqlLiteral(id)} AND status = 'pending'
      RETURNING json_build_object('id', id)::text;
    `);
    if (!isJsonRecord(row) || !isString(row.id)) return null;
    return this.cache.cancelHandoffOnce(id, cancelledAt);
  }

  purgeExpiredHandoffs(nowIso: string): number {
    this.driver.exec(`
      UPDATE approval_handoffs
      SET status = 'expired',
          staged_ciphertext_hex = NULL,
          staged_nonce_hex = NULL,
          staged_tag_hex = NULL
      WHERE status = 'pending' AND expires_at <= ${sqlLiteral(nowIso)}::TIMESTAMPTZ;
    `);
    return this.cache.purgeExpiredHandoffs(nowIso);
  }

  pruneTerminalHandoffs(olderThanIso: string): number {
    this.driver.exec(`
      DELETE FROM approval_handoffs
      WHERE status IN ('claimed', 'denied', 'expired')
        AND created_at < ${sqlLiteral(olderThanIso)}::TIMESTAMPTZ;
    `);
    return this.cache.pruneTerminalHandoffs(olderThanIso);
  }

  appendJournalEntry(entry: RunJournalRecord): RunJournalRecord {
    const duplicate = this.cache
      .listJournalEntries(entry.runId, entry.attempt)
      .some((item) => item.turnIndex === entry.turnIndex);
    if (duplicate) {
      throw new Error(
        `run journal entry already exists for run ${entry.runId} attempt ${String(entry.attempt)} turn ${String(entry.turnIndex)}`,
      );
    }
    this.driver.exec(`
      INSERT INTO run_journal (id, run_id, workspace_id, attempt, turn_index, trust_label,
                               source_event_ids, wip_commit_sha, bundle_blob_id, cassette_blob_id,
                               encrypted_exchange_json, cost_usd, created_at)
      VALUES (${sqlLiteral(entry.id)}, ${sqlLiteral(entry.runId)}, ${sqlLiteral(entry.workspaceId)},
              ${sqlLiteral(entry.attempt)}, ${sqlLiteral(entry.turnIndex)}, ${sqlLiteral(entry.trustLabel)},
              ${sqlTextArray(entry.sourceEventIds)}, ${sqlLiteral(entry.wipCommitSha)},
              ${sqlLiteral(entry.bundleBlobId)}, ${sqlLiteral(entry.cassetteBlobId)},
              ${sqlJsonb(entry.encryptedExchangeJson)}, ${sqlLiteral(entry.costUsd)},
              ${sqlLiteral(entry.createdAt)}::TIMESTAMPTZ);
    `);
    return this.cache.appendJournalEntry(entry);
  }

  listJournalEntries(runId: string, attempt?: number): readonly RunJournalRecord[] {
    return this.cache.listJournalEntries(runId, attempt);
  }

  putRunBlob(blob: RunBlobRecord): RunBlobRecord {
    this.driver.exec(`
      INSERT INTO run_blobs (id, workspace_id, run_id, attempt, turn_index, blob_kind,
                             sha256, byte_length, encrypted_blob_json, created_at)
      VALUES (${sqlLiteral(blob.id)}, ${sqlLiteral(blob.workspaceId)}, ${sqlLiteral(blob.runId)},
              ${sqlLiteral(blob.attempt)}, ${sqlLiteral(blob.turnIndex)}, ${sqlLiteral(blob.blobKind)},
              ${sqlLiteral(blob.sha256)}, ${sqlLiteral(blob.byteLength)},
              ${sqlJsonb(blob.encryptedBlobJson)}, ${sqlLiteral(blob.createdAt)}::TIMESTAMPTZ)
      ON CONFLICT (id) DO UPDATE SET
        sha256 = EXCLUDED.sha256,
        byte_length = EXCLUDED.byte_length,
        encrypted_blob_json = EXCLUDED.encrypted_blob_json;
    `);
    return this.cache.putRunBlob(blob);
  }

  getRunBlob(blobId: string): RunBlobRecord | null {
    return this.cache.getRunBlob(blobId);
  }

  upsertPasskeyCredential(cred: PasskeyCredentialRecord): PasskeyCredentialRecord {
    this.driver.exec(`
      INSERT INTO webauthn_credentials (id, label, rp_id, algorithm, public_key_pem, sign_count, created_at, last_used_at)
      VALUES (${sqlLiteral(cred.id)}, ${sqlLiteral(cred.label)}, ${sqlLiteral(cred.rpId)},
              ${sqlLiteral(cred.algorithm)}, ${sqlLiteral(cred.publicKeyPem)}, ${sqlLiteral(cred.signCount)},
              ${sqlLiteral(cred.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(cred.lastUsedAt)}::TIMESTAMPTZ)
      ON CONFLICT (id) DO UPDATE SET
        label = EXCLUDED.label,
        rp_id = EXCLUDED.rp_id,
        algorithm = EXCLUDED.algorithm,
        public_key_pem = EXCLUDED.public_key_pem,
        sign_count = EXCLUDED.sign_count,
        last_used_at = EXCLUDED.last_used_at;
    `);
    return this.cache.upsertPasskeyCredential(cred);
  }

  getPasskeyCredential(id: string): PasskeyCredentialRecord | null {
    return this.cache.getPasskeyCredential(id);
  }

  listPasskeyCredentials(): readonly PasskeyCredentialRecord[] {
    return this.cache.listPasskeyCredentials();
  }

  deletePasskeyCredential(id: string): boolean {
    if (this.cache.getPasskeyCredential(id) === null) return false;
    this.driver.exec(`DELETE FROM webauthn_credentials WHERE id = ${sqlLiteral(id)};`);
    return this.cache.deletePasskeyCredential(id);
  }

  addApiToken(token: ApiTokenRecord): ApiTokenRecord {
    if (token.scope === "approve" && !token.isHuman) {
      throw new Error("approve scope tokens must belong to a verified human operator");
    }
    this.driver.exec(`
      INSERT INTO api_tokens (id, label, token_hash, scope, is_human, workspace_id, expires_at, revoked_at)
      VALUES (${sqlLiteral(token.id)}, ${sqlLiteral(token.label)}, ${sqlLiteral(token.tokenHash)},
              ${sqlLiteral(token.scope)}, ${sqlLiteral(token.isHuman)}, ${sqlLiteral(token.workspaceId)},
              ${sqlLiteral(token.expiresAt ?? null)}::TIMESTAMPTZ, ${sqlLiteral(token.revokedAt)}::TIMESTAMPTZ);
    `);
    return this.cache.addApiToken(token);
  }

  findApiTokenByHash(hash: string): ApiTokenRecord | null {
    return this.cache.findApiTokenByHash(hash);
  }

  listApiTokens(): readonly ApiTokenRecord[] {
    return this.cache.listApiTokens();
  }

  revokeApiToken(id: string, revokedAt: string): ApiTokenRecord | null {
    const row = this.driver.queryJsonValue(`
      UPDATE api_tokens
      SET revoked_at = ${sqlLiteral(revokedAt)}::TIMESTAMPTZ
      WHERE id = ${sqlLiteral(id)} AND revoked_at IS NULL
      RETURNING json_build_object('id', id)::text;
    `);
    if (!isJsonRecord(row) || !isString(row.id)) return null;
    return this.cache.revokeApiToken(id, revokedAt);
  }

  appendGlobalAudit(record: OperatorAuditRecord): OperatorAuditRecord {
    this.driver.exec(`
      INSERT INTO operator_audit_log (id, ruling, actor_id, workspace_id, payload_json, created_at)
      VALUES (${sqlLiteral(record.id)}, ${sqlLiteral(record.ruling)}, ${sqlLiteral(record.actorId)},
              ${sqlLiteral(record.workspaceId)}, ${sqlJsonb(record.payload)}, ${sqlLiteral(record.createdAt)}::TIMESTAMPTZ);
    `);
    return this.cache.appendGlobalAudit(record);
  }

  listGlobalAudits(): readonly OperatorAuditRecord[] {
    return this.cache.listGlobalAudits();
  }

  upsertWorkspaceKey(record: EncryptedWorkspaceKeyRecord): EncryptedWorkspaceKeyRecord {
    const combinedHex = `${record.ciphertextHex}${record.tagHex}`;
    this.driver.exec(`
      INSERT INTO workspace_keys (id, workspace_id, provider, label, encrypted_key, key_nonce, monthly_budget_usd, updated_at)
      VALUES (${sqlLiteral(record.id)}, ${sqlLiteral(record.workspaceId)}, ${sqlLiteral(record.provider)},
              ${sqlLiteral(record.label)}, ${sqlByteaHex(combinedHex)}, ${sqlByteaHex(record.nonceHex)},
              ${sqlLiteral(record.monthlyBudgetUsd)}, ${sqlLiteral(record.updatedAt)}::TIMESTAMPTZ)
      ON CONFLICT (COALESCE(workspace_id, '__global__'), provider, label) DO UPDATE SET
        encrypted_key = EXCLUDED.encrypted_key,
        key_nonce = EXCLUDED.key_nonce,
        monthly_budget_usd = EXCLUDED.monthly_budget_usd,
        updated_at = EXCLUDED.updated_at;
    `);
    return this.cache.upsertWorkspaceKey(record);
  }

  listWorkspaceKeys(workspaceId?: string | null): readonly EncryptedWorkspaceKeyRecord[] {
    return this.cache.listWorkspaceKeys(workspaceId);
  }

  upsertModelOverride(record: ModelOverrideRecord): ModelOverrideRecord {
    const fromNorm = record.fromModel.trim().toLowerCase();
    this.driver.exec(`
      INSERT INTO workspace_model_overrides (id, workspace_id, from_model, to_model, approved_by, trusted_event_id, created_at, updated_at)
      VALUES (${sqlLiteral(record.id)}, ${sqlLiteral(record.workspaceId)}, ${sqlLiteral(fromNorm)},
              ${sqlLiteral(record.toModel)}, ${sqlLiteral(record.approvedBy)}, ${sqlLiteral(record.trustedEventId)},
              ${sqlLiteral(record.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(record.updatedAt)}::TIMESTAMPTZ)
      ON CONFLICT (COALESCE(workspace_id, '__global__'), from_model) DO UPDATE SET
        to_model = EXCLUDED.to_model,
        approved_by = EXCLUDED.approved_by,
        trusted_event_id = EXCLUDED.trusted_event_id,
        updated_at = EXCLUDED.updated_at;
    `);
    return this.cache.upsertModelOverride({ ...record, fromModel: fromNorm });
  }

  listModelOverrides(workspaceId?: string | null): readonly ModelOverrideRecord[] {
    return this.cache.listModelOverrides(workspaceId);
  }

  deleteModelOverride(workspaceId: string | null, fromModel: string): boolean {
    const fromNorm = fromModel.trim().toLowerCase();
    const scope = workspaceId ?? "__global__";
    this.driver.exec(`
      DELETE FROM workspace_model_overrides
      WHERE COALESCE(workspace_id, '__global__') = ${sqlLiteral(scope)}
        AND from_model = ${sqlLiteral(fromNorm)};
    `);
    return this.cache.deleteModelOverride(workspaceId, fromNorm);
  }

  upsertMcpEdge(edge: WorkspaceEventEdge): WorkspaceEventEdge {
    if (edge.fromWorkspaceId === edge.toWorkspaceId) {
      throw new Error("cross-workspace MCP event edge cannot point to the same workspace");
    }
    this.driver.exec(`
      INSERT INTO mcp_event_edges (id, from_workspace_id, to_workspace_id, event_name, approved_by, enabled)
      VALUES (${sqlLiteral(edge.id)}, ${sqlLiteral(edge.fromWorkspaceId)}, ${sqlLiteral(edge.toWorkspaceId)},
              ${sqlLiteral(edge.eventName)}, 'operator', ${sqlLiteral(edge.enabled)})
      ON CONFLICT (from_workspace_id, to_workspace_id, event_name) DO UPDATE SET
        enabled = EXCLUDED.enabled;
    `);
    return this.cache.upsertMcpEdge(edge);
  }

  listMcpEdges(): readonly WorkspaceEventEdge[] {
    return this.cache.listMcpEdges();
  }

  appendEvent(input: AppendEventInput): StoredEventRecord {
    if (!canWriteTrustZone(input.zone, input.isHumanOperator)) {
      throw new Error("only verified human operator sessions may write trusted events");
    }
    const originTrust = deriveOriginTrust({
      zone: input.zone,
      trustLabel: input.trustLabel,
      isHumanOperator: input.isHumanOperator,
      requestedOriginTrust: input.originTrust,
    });
    const knownSecrets =
      input.knownSecrets !== undefined && input.knownSecrets.length > 0
        ? [...this.cache.getScrubberSecrets(), ...input.knownSecrets]
        : [...this.cache.getScrubberSecrets()];
    const scrubbedPayload = scrubJsonRecord(input.payload, { knownSecrets });
    const parentEventIds = [...new Set((input.parentEventIds ?? input.sourceEventIds).filter((id) => id.length > 0))];

    const createdAt = input.createdAt ?? new Date().toISOString();
    const eventId = `ev_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const trustLabel = defaultTrustLabelForZone(input.zone, input.trustLabel);
    const returned = this.driver.queryJsonValue(`
      WITH ins AS (
        INSERT INTO events (event_id, workspace_id, djinn_id, run_id, kind, zone, trust_label, origin_trust, parent_event_ids, source_event_ids, payload_json, created_at)
        VALUES (${sqlLiteral(eventId)}, ${sqlLiteral(input.workspaceId)}, ${sqlLiteral(input.djinnId)},
                ${sqlLiteral(input.runId)}, ${sqlLiteral(input.kind)}, ${sqlLiteral(input.zone)},
                ${sqlLiteral(trustLabel)}, ${sqlLiteral(originTrust)}, ${sqlTextArray(parentEventIds)},
                ${sqlTextArray(input.sourceEventIds)}, ${sqlJsonb(scrubbedPayload)},
                ${sqlLiteral(createdAt)}::TIMESTAMPTZ)
        RETURNING event_id, seq, workspace_id, parent_event_ids, origin_trust
      ),
      lin AS (
        INSERT INTO event_lineage (event_id, seq, workspace_id, parent_event_ids, origin_trust)
        SELECT event_id, seq, workspace_id, parent_event_ids, origin_trust FROM ins
        ON CONFLICT (event_id) DO NOTHING
      )
      SELECT json_build_object('seq', seq)::text FROM ins;
    `);
    const seq = isJsonRecord(returned) && isFiniteNumber(returned.seq) ? returned.seq : 1;
    const record: StoredEventRecord = {
      seq,
      event_id: eventId,
      workspace_id: input.workspaceId,
      djinn_id: input.djinnId,
      run_id: input.runId,
      kind: input.kind,
      zone: input.zone,
      trust_label: trustLabel,
      trustLabel,
      origin_trust: originTrust,
      originTrust,
      parent_event_ids: parentEventIds,
      parentEventIds,
      quarantined_at: null,
      quarantinedAt: null,
      source_event_ids: [...input.sourceEventIds],
      payload: scrubbedPayload,
      created_at: createdAt,
      flushedParquetKey: null,
    };
    this.cache.hydrateEvent(record);
    return record;
  }

  listEventsSince(afterSeq: number, workspaceId?: string): readonly StoredEventRecord[] {
    return this.cache.listEventsSince(afterSeq, workspaceId);
  }

  listUnflushedEvents(limit?: number): readonly StoredEventRecord[] {
    return this.cache.listUnflushedEvents(limit);
  }

  markEventsFlushed(eventIds: readonly string[], objectKey: string): number {
    if (eventIds.length === 0) return 0;
    this.driver.exec(`
      UPDATE events
      SET flushed_parquet_key = ${sqlLiteral(objectKey)}
      WHERE event_id = ANY(${sqlTextArray(eventIds)}) AND flushed_parquet_key IS NULL;
    `);
    return this.cache.markEventsFlushed(eventIds, objectKey);
  }

  registerScrubberSecrets(secrets: readonly string[]): void {
    this.cache.registerScrubberSecrets(secrets);
  }

  getScrubberSecrets(): readonly string[] {
    return this.cache.getScrubberSecrets();
  }

  upsertProjectBinding(binding: ProjectBindingRecord): ProjectBindingRecord {
    this.driver.exec(`
      INSERT INTO project_bindings (workspace_id, project_id, bound_at, verified_by)
      VALUES (${sqlLiteral(binding.workspaceId)}, ${sqlLiteral(binding.projectId)},
              ${sqlLiteral(binding.boundAt)}::TIMESTAMPTZ, ${sqlLiteral(binding.verifiedBy)})
      ON CONFLICT (workspace_id) DO UPDATE SET
        project_id = EXCLUDED.project_id,
        bound_at = EXCLUDED.bound_at,
        verified_by = EXCLUDED.verified_by;
    `);
    return this.cache.upsertProjectBinding(binding);
  }

  getProjectBinding(workspaceId: string): ProjectBindingRecord | null {
    return this.cache.getProjectBinding(workspaceId);
  }

  findWorkspaceByProjectId(projectId: string): ProjectBindingRecord | null {
    return this.cache.findWorkspaceByProjectId(projectId);
  }

  getEventLineage(eventId: string): EventLineageRecord | null {
    return this.cache.getEventLineage(eventId);
  }

  listEventLineage(workspaceId?: string): readonly EventLineageRecord[] {
    return this.cache.listEventLineage(workspaceId);
  }

  listQuarantinedEventIds(workspaceId: string): readonly string[] {
    return this.cache.listQuarantinedEventIds(workspaceId);
  }

  markEventsQuarantined(workspaceId: string, eventIds: readonly string[], quarantinedAt: string): number {
    if (eventIds.length === 0) return 0;
    this.driver.exec(`
      BEGIN;
      UPDATE events
      SET quarantined_at = COALESCE(quarantined_at, ${sqlLiteral(quarantinedAt)}::TIMESTAMPTZ)
      WHERE workspace_id = ${sqlLiteral(workspaceId)} AND event_id = ANY(${sqlTextArray(eventIds)});
      UPDATE event_lineage
      SET quarantined_at = COALESCE(quarantined_at, ${sqlLiteral(quarantinedAt)}::TIMESTAMPTZ)
      WHERE workspace_id = ${sqlLiteral(workspaceId)} AND event_id = ANY(${sqlTextArray(eventIds)});
      COMMIT;
    `);
    return this.cache.markEventsQuarantined(workspaceId, eventIds, quarantinedAt);
  }

  tombstoneEvent(workspaceId: string, eventId: string, purgedAt: string): boolean {
    const tombstonePayload = { tombstone: true, purgedAt };
    this.driver.exec(`
      BEGIN;
      UPDATE events
      SET payload_json = ${sqlJsonb(tombstonePayload)},
          quarantined_at = COALESCE(quarantined_at, ${sqlLiteral(purgedAt)}::TIMESTAMPTZ)
      WHERE workspace_id = ${sqlLiteral(workspaceId)} AND event_id = ${sqlLiteral(eventId)};
      UPDATE event_lineage
      SET quarantined_at = COALESCE(quarantined_at, ${sqlLiteral(purgedAt)}::TIMESTAMPTZ)
      WHERE workspace_id = ${sqlLiteral(workspaceId)} AND event_id = ${sqlLiteral(eventId)};
      COMMIT;
    `);
    return this.cache.tombstoneEvent(workspaceId, eventId, purgedAt);
  }

  recordWakeRead(record: WakeReadRecord): WakeReadRecord {
    this.driver.exec(`
      INSERT INTO wake_reads (wake_id, workspace_id, input_event_ids, input_belief_ids, card_hash, wake_trust, emitted_event_ids, created_at)
      VALUES (${sqlLiteral(record.wakeId)}, ${sqlLiteral(record.workspaceId)},
              ${sqlTextArray(record.inputEventIds)}, ${sqlTextArray(record.inputBeliefIds)},
              ${sqlLiteral(record.cardHash)}, ${sqlLiteral(record.wakeTrust)},
              ${sqlTextArray(record.emittedEventIds)}, ${sqlLiteral(record.createdAt)}::TIMESTAMPTZ)
      ON CONFLICT (wake_id) DO UPDATE SET
        input_event_ids = EXCLUDED.input_event_ids,
        input_belief_ids = EXCLUDED.input_belief_ids,
        card_hash = EXCLUDED.card_hash,
        wake_trust = EXCLUDED.wake_trust,
        emitted_event_ids = EXCLUDED.emitted_event_ids;
    `);
    return this.cache.recordWakeRead(record);
  }

  appendWakeEmittedEvents(wakeId: string, emittedEventIds: readonly string[]): WakeReadRecord | null {
    const updated = this.cache.appendWakeEmittedEvents(wakeId, emittedEventIds);
    if (updated === null) return null;
    this.driver.exec(`
      UPDATE wake_reads
      SET emitted_event_ids = ${sqlTextArray(updated.emittedEventIds)}
      WHERE wake_id = ${sqlLiteral(wakeId)};
    `);
    return updated;
  }

  listWakeReads(workspaceId: string): readonly WakeReadRecord[] {
    return this.cache.listWakeReads(workspaceId);
  }

  upsertBelief(belief: BeliefRecord): BeliefRecord {
    if (belief.quote !== null && belief.quote.length > 300) {
      throw new Error("belief quote must be at most 300 characters");
    }
    this.driver.exec(`
      INSERT INTO beliefs (belief_id, workspace_id, topic, key, value, valid_from, valid_to, recorded_at, superseded_at, supersedes_id, origin_trust, source_event_ids, quote, status)
      VALUES (${sqlLiteral(belief.beliefId)}, ${sqlLiteral(belief.workspaceId)}, ${sqlLiteral(belief.topic)},
              ${sqlLiteral(belief.key)}, ${sqlLiteral(belief.value)}, ${sqlLiteral(belief.validFrom)}::TIMESTAMPTZ,
              ${sqlLiteral(belief.validTo)}::TIMESTAMPTZ, ${sqlLiteral(belief.recordedAt)}::TIMESTAMPTZ,
              ${sqlLiteral(belief.supersededAt)}::TIMESTAMPTZ, ${sqlLiteral(belief.supersedesId)},
              ${sqlLiteral(belief.originTrust)}, ${sqlTextArray(belief.sourceEventIds)},
              ${sqlLiteral(belief.quote)}, ${sqlLiteral(belief.status)})
      ON CONFLICT (belief_id) DO UPDATE SET
        topic = EXCLUDED.topic,
        key = EXCLUDED.key,
        value = EXCLUDED.value,
        valid_from = EXCLUDED.valid_from,
        valid_to = EXCLUDED.valid_to,
        superseded_at = EXCLUDED.superseded_at,
        supersedes_id = EXCLUDED.supersedes_id,
        origin_trust = EXCLUDED.origin_trust,
        source_event_ids = EXCLUDED.source_event_ids,
        quote = EXCLUDED.quote,
        status = EXCLUDED.status;
    `);
    return this.cache.upsertBelief(belief);
  }

  getBelief(beliefId: string): BeliefRecord | null {
    return this.cache.getBelief(beliefId);
  }

  listBeliefs(
    workspaceId: string,
    opts?: { readonly status?: BeliefStatus; readonly currentOnly?: boolean; readonly topic?: BeliefTopic },
  ): readonly BeliefRecord[] {
    return this.cache.listBeliefs(workspaceId, opts);
  }

  upsertProposal(proposal: ProposalRecord): ProposalRecord {
    if (proposal.quote !== null && proposal.quote.length > 300) {
      throw new Error("proposal quote must be at most 300 characters");
    }
    this.driver.exec(`
      INSERT INTO proposals (proposal_id, workspace_id, topic, key, value, supersedes_id, origin_trust, source_event_ids, quote, status, decided_by, decided_at, created_at)
      VALUES (${sqlLiteral(proposal.proposalId)}, ${sqlLiteral(proposal.workspaceId)}, ${sqlLiteral(proposal.topic)},
              ${sqlLiteral(proposal.key)}, ${sqlLiteral(proposal.value)}, ${sqlLiteral(proposal.supersedesId)},
              ${sqlLiteral(proposal.originTrust)}, ${sqlTextArray(proposal.sourceEventIds)},
              ${sqlLiteral(proposal.quote)}, ${sqlLiteral(proposal.status)},
              ${sqlLiteral(proposal.decidedBy)}, ${sqlLiteral(proposal.decidedAt)}::TIMESTAMPTZ,
              ${sqlLiteral(proposal.createdAt)}::TIMESTAMPTZ)
      ON CONFLICT (proposal_id) DO UPDATE SET
        topic = EXCLUDED.topic,
        key = EXCLUDED.key,
        value = EXCLUDED.value,
        supersedes_id = EXCLUDED.supersedes_id,
        origin_trust = EXCLUDED.origin_trust,
        source_event_ids = EXCLUDED.source_event_ids,
        quote = EXCLUDED.quote,
        status = EXCLUDED.status,
        decided_by = EXCLUDED.decided_by,
        decided_at = EXCLUDED.decided_at;
    `);
    return this.cache.upsertProposal(proposal);
  }

  getProposal(proposalId: string): ProposalRecord | null {
    return this.cache.getProposal(proposalId);
  }

  listProposals(workspaceId: string, status?: ProposalStatus): readonly ProposalRecord[] {
    return this.cache.listProposals(workspaceId, status);
  }

  upsertClaudeMdPin(pin: ClaudeMdPinRecord): ClaudeMdPinRecord {
    if (!/^[0-9a-f]{64}$/iu.test(pin.approvedSha256)) {
      throw new Error("approvedSha256 must be a 64-character hex SHA-256 digest");
    }
    const shaLower = pin.approvedSha256.toLowerCase();
    this.driver.exec(`
      INSERT INTO claude_md_pins (workspace_id, approved_sha256, approved_by, approved_at)
      VALUES (${sqlLiteral(pin.workspaceId)}, ${sqlLiteral(shaLower)},
              ${sqlLiteral(pin.approvedBy)}, ${sqlLiteral(pin.approvedAt)}::TIMESTAMPTZ)
      ON CONFLICT (workspace_id) DO UPDATE SET
        approved_sha256 = EXCLUDED.approved_sha256,
        approved_by = EXCLUDED.approved_by,
        approved_at = EXCLUDED.approved_at;
    `);
    return this.cache.upsertClaudeMdPin({ ...pin, approvedSha256: shaLower });
  }

  getClaudeMdPin(workspaceId: string): ClaudeMdPinRecord | null {
    return this.cache.getClaudeMdPin(workspaceId);
  }

  getWakeLease(workspaceId: string): WakeLeaseRecord | null {
    return this.cache.getWakeLease(workspaceId);
  }

  acquireWakeLeaseRow(input: AcquireWakeLeaseInput): AcquireWakeLeaseResult {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const ttlMs = Math.max(1, Math.floor(input.ttlMs));
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const returned = this.driver.queryJsonValue(`
      WITH upsert AS (
        INSERT INTO project_wake_leases (workspace_id, holder_id, acquired_at, expires_at, wake_pending)
        VALUES (${sqlLiteral(input.workspaceId)}, ${sqlLiteral(input.holderId)},
                ${sqlLiteral(nowIso)}::TIMESTAMPTZ, ${sqlLiteral(expiresAt)}::TIMESTAMPTZ, false)
        ON CONFLICT (workspace_id) DO UPDATE SET
          holder_id = EXCLUDED.holder_id,
          acquired_at = EXCLUDED.acquired_at,
          expires_at = EXCLUDED.expires_at,
          wake_pending = false
        WHERE project_wake_leases.expires_at <= ${sqlLiteral(nowIso)}::TIMESTAMPTZ
           OR project_wake_leases.holder_id = EXCLUDED.holder_id
        RETURNING workspace_id, holder_id, acquired_at, expires_at, wake_pending
      ),
      current_row AS (
        SELECT workspace_id, holder_id, acquired_at, expires_at, wake_pending
        FROM project_wake_leases
        WHERE workspace_id = ${sqlLiteral(input.workspaceId)}
        LIMIT 1
      )
      SELECT json_build_object(
        'acquired', EXISTS (SELECT 1 FROM upsert),
        'lease', (SELECT row_to_json(u) FROM upsert u LIMIT 1),
        'existing', (SELECT row_to_json(c) FROM current_row c LIMIT 1)
      )::text;
    `);
    if (isJsonRecord(returned) && isBoolean(returned.acquired)) {
      if (returned.acquired && isJsonRecord(returned.lease)) {
        const lease: WakeLeaseRecord = {
          workspaceId: strOr(returned.lease.workspace_id, input.workspaceId),
          holderId: strOr(returned.lease.holder_id, input.holderId),
          acquiredAt: strOr(returned.lease.acquired_at, nowIso),
          expiresAt: strOr(returned.lease.expires_at, expiresAt),
          wakePending: boolOr(returned.lease.wake_pending, false),
        };
        this.cache.hydrateWakeLease(lease);
        return { acquired: true, lease };
      }
      if (!returned.acquired && isJsonRecord(returned.existing)) {
        const existing: WakeLeaseRecord = {
          workspaceId: strOr(returned.existing.workspace_id, input.workspaceId),
          holderId: strOr(returned.existing.holder_id),
          acquiredAt: strOr(returned.existing.acquired_at),
          expiresAt: strOr(returned.existing.expires_at),
          wakePending: boolOr(returned.existing.wake_pending, false),
        };
        this.cache.hydrateWakeLease(existing);
        return { acquired: false, existing };
      }
    }
    return this.cache.acquireWakeLeaseRow({ ...input, nowIso });
  }

  heartbeatWakeLeaseRow(input: {
    readonly workspaceId: string;
    readonly holderId: string;
    readonly ttlMs: number;
    readonly nowIso?: string;
  }): WakeLeaseRecord | null {
    const nowIso = input.nowIso ?? new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const ttlMs = Math.max(1, Math.floor(input.ttlMs));
    const expiresAt = new Date(nowMs + ttlMs).toISOString();
    const returned = this.driver.queryJsonValue(`
      UPDATE project_wake_leases
      SET expires_at = ${sqlLiteral(expiresAt)}::TIMESTAMPTZ
      WHERE workspace_id = ${sqlLiteral(input.workspaceId)}
        AND holder_id = ${sqlLiteral(input.holderId)}
      RETURNING row_to_json(project_wake_leases)::text;
    `);
    if (isJsonRecord(returned) && isString(returned.workspace_id)) {
      const updated: WakeLeaseRecord = {
        workspaceId: strOr(returned.workspace_id, input.workspaceId),
        holderId: strOr(returned.holder_id, input.holderId),
        acquiredAt: strOr(returned.acquired_at, nowIso),
        expiresAt: strOr(returned.expires_at, expiresAt),
        wakePending: boolOr(returned.wake_pending, false),
      };
      this.cache.hydrateWakeLease(updated);
      return updated;
    }
    return this.cache.heartbeatWakeLeaseRow({ ...input, nowIso });
  }

  markWakeLeasePendingRow(workspaceId: string): WakeLeaseRecord | null {
    const returned = this.driver.queryJsonValue(`
      UPDATE project_wake_leases
      SET wake_pending = true
      WHERE workspace_id = ${sqlLiteral(workspaceId)}
      RETURNING row_to_json(project_wake_leases)::text;
    `);
    if (isJsonRecord(returned) && isString(returned.workspace_id)) {
      const updated: WakeLeaseRecord = {
        workspaceId: strOr(returned.workspace_id, workspaceId),
        holderId: strOr(returned.holder_id),
        acquiredAt: strOr(returned.acquired_at),
        expiresAt: strOr(returned.expires_at),
        wakePending: boolOr(returned.wake_pending, true),
      };
      this.cache.hydrateWakeLease(updated);
      return updated;
    }
    return this.cache.markWakeLeasePendingRow(workspaceId);
  }

  releaseWakeLeaseRow(input: { readonly workspaceId: string; readonly holderId: string }): ReleaseWakeLeaseResult {
    const returned = this.driver.queryJsonValue(`
      WITH del AS (
        DELETE FROM project_wake_leases
        WHERE workspace_id = ${sqlLiteral(input.workspaceId)}
          AND holder_id = ${sqlLiteral(input.holderId)}
        RETURNING wake_pending
      )
      SELECT json_build_object(
        'released', EXISTS (SELECT 1 FROM del),
        'wake_pending', COALESCE((SELECT wake_pending FROM del LIMIT 1), false)
      )::text;
    `);
    if (isJsonRecord(returned) && isBoolean(returned.released)) {
      if (returned.released) {
        this.cache.releaseWakeLeaseRow(input);
      }
      return {
        released: returned.released,
        wakePending: boolOr(returned.wake_pending, false),
      };
    }
    return this.cache.releaseWakeLeaseRow(input);
  }

  getMemoryWatermark(workspaceId: string): MemoryWatermarkRecord | null {
    return this.cache.getMemoryWatermark(workspaceId);
  }

  advanceMemoryWatermark(
    workspaceId: string,
    coldMaxSeq: number,
    updatedAt: string = new Date().toISOString(),
  ): MemoryWatermarkRecord {
    const safeSeq = Math.max(0, Math.floor(coldMaxSeq));
    this.driver.exec(`
      INSERT INTO memory_watermarks (workspace_id, cold_max_seq, updated_at)
      VALUES (${sqlLiteral(workspaceId)}, ${sqlLiteral(safeSeq)}, ${sqlLiteral(updatedAt)}::TIMESTAMPTZ)
      ON CONFLICT (workspace_id) DO UPDATE SET
        cold_max_seq = GREATEST(memory_watermarks.cold_max_seq, EXCLUDED.cold_max_seq),
        updated_at = EXCLUDED.updated_at;
    `);
    return this.cache.advanceMemoryWatermark(workspaceId, safeSeq, updatedAt);
  }

  createOrder(order: OrderRecord): OrderRecord {
    this.driver.exec(`
      INSERT INTO orders (
        order_id, workspace_id, project_id, cause, job_id, runner_id, machine_id,
        collie_session_id, status, run_epoch, chain_depth, origin_principal,
        hold_reason, result_summary, created_at, updated_at
      )
      VALUES (
        ${sqlLiteral(order.orderId)}, ${sqlLiteral(order.workspaceId)}, ${sqlLiteral(order.projectId)},
        ${sqlLiteral(order.cause)}, ${sqlLiteral(order.jobId)}, ${sqlLiteral(order.runnerId)},
        ${sqlLiteral(order.machineId)}, ${sqlLiteral(order.collieSessionId)}, ${sqlLiteral(order.status)},
        ${sqlLiteral(order.runEpoch)}, ${sqlLiteral(order.chainDepth)}, ${sqlLiteral(order.originPrincipal)},
        ${sqlLiteral(order.holdReason)}, ${sqlLiteral(order.resultSummary)},
        ${sqlLiteral(order.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(order.updatedAt)}::TIMESTAMPTZ
      )
      ON CONFLICT (order_id) DO UPDATE SET
        machine_id = EXCLUDED.machine_id,
        collie_session_id = EXCLUDED.collie_session_id,
        status = EXCLUDED.status,
        run_epoch = EXCLUDED.run_epoch,
        hold_reason = EXCLUDED.hold_reason,
        result_summary = EXCLUDED.result_summary,
        updated_at = EXCLUDED.updated_at;
    `);
    return this.cache.createOrder(order);
  }

  updateOrder(orderId: string, patch: OrderUpdatePatch): OrderRecord | null {
    const updated = this.cache.updateOrder(orderId, patch);
    if (updated === null) return null;
    this.driver.exec(`
      UPDATE orders
      SET machine_id = ${sqlLiteral(updated.machineId)},
          collie_session_id = ${sqlLiteral(updated.collieSessionId)},
          status = ${sqlLiteral(updated.status)},
          run_epoch = ${sqlLiteral(updated.runEpoch)},
          hold_reason = ${sqlLiteral(updated.holdReason)},
          result_summary = ${sqlLiteral(updated.resultSummary)},
          updated_at = ${sqlLiteral(updated.updatedAt)}::TIMESTAMPTZ
      WHERE order_id = ${sqlLiteral(orderId)};
    `);
    return updated;
  }

  getOrder(orderId: string): OrderRecord | null {
    return this.cache.getOrder(orderId);
  }

  listOrders(
    workspaceId?: string,
    opts?: { readonly jobId?: string; readonly status?: OrderStatus },
  ): readonly OrderRecord[] {
    return this.cache.listOrders(workspaceId, opts);
  }

  upsertPairedDevice(device: PairedDeviceRecord): PairedDeviceRecord {
    this.driver.exec(`
      INSERT INTO paired_devices (device_id, public_key_ed25519_b64, label, revoked_at, created_at)
      VALUES (${sqlLiteral(device.deviceId)}, ${sqlLiteral(device.publicKeyEd25519B64)},
              ${sqlLiteral(device.label)}, ${sqlLiteral(device.revokedAt)}::TIMESTAMPTZ,
              ${sqlLiteral(device.createdAt)}::TIMESTAMPTZ)
      ON CONFLICT (device_id) DO UPDATE SET
        public_key_ed25519_b64 = EXCLUDED.public_key_ed25519_b64,
        label = EXCLUDED.label,
        revoked_at = EXCLUDED.revoked_at;
    `);
    return this.cache.upsertPairedDevice(device);
  }

  getPairedDevice(deviceId: string): PairedDeviceRecord | null {
    return this.cache.getPairedDevice(deviceId);
  }

  listPairedDevices(): readonly PairedDeviceRecord[] {
    return this.cache.listPairedDevices();
  }

  revokePairedDevice(deviceId: string, revokedAt: string): PairedDeviceRecord | null {
    const updated = this.cache.revokePairedDevice(deviceId, revokedAt);
    if (updated === null) return null;
    this.driver.exec(`
      UPDATE paired_devices
      SET revoked_at = ${sqlLiteral(revokedAt)}::TIMESTAMPTZ
      WHERE device_id = ${sqlLiteral(deviceId)};
    `);
    return updated;
  }

  consumeHillNonceOnce(nonce: string, askId: string, usedAt: string): boolean {
    if (nonce.trim().length === 0) return false;
    const returned = this.driver.queryJsonValue(`
      INSERT INTO hill_nonces (nonce, ask_id, used_at)
      VALUES (${sqlLiteral(nonce)}, ${sqlLiteral(askId)}, ${sqlLiteral(usedAt)}::TIMESTAMPTZ)
      ON CONFLICT (nonce) DO NOTHING
      RETURNING json_build_object('nonce', nonce)::text;
    `);
    if (isJsonRecord(returned)) {
      if (!isString(returned.nonce)) return false;
      this.cache.hydrateHillNonce({ nonce, askId, usedAt });
      return true;
    }
    if (returned === false) return false;
    return this.cache.consumeHillNonceOnce(nonce, askId, usedAt);
  }

  recordBucketUsage(entry: Omit<BucketUsageRecord, "id">): BucketUsageRecord {
    const returned = this.driver.queryJsonValue(`
      INSERT INTO bucket_usage_log (bucket, machine_id, order_id, started_at)
      VALUES (${sqlLiteral(entry.bucket)}, ${sqlLiteral(entry.machineId)},
              ${sqlLiteral(entry.orderId)}, ${sqlLiteral(entry.startedAt)}::TIMESTAMPTZ)
      RETURNING json_build_object('id', id)::text;
    `);
    if (isJsonRecord(returned) && isFiniteNumber(returned.id)) {
      const rec: BucketUsageRecord = {
        id: returned.id,
        bucket: entry.bucket,
        machineId: entry.machineId,
        orderId: entry.orderId,
        startedAt: entry.startedAt,
      };
      this.cache.hydrateBucketUsage(rec);
      return rec;
    }
    return this.cache.recordBucketUsage(entry);
  }

  countBucketUsageSince(bucket: string, sinceIso: string): number {
    const returned = this.driver.queryJsonValue(`
      SELECT json_build_object('count', COUNT(*)::int)::text
      FROM bucket_usage_log
      WHERE bucket = ${sqlLiteral(bucket)}
        AND started_at >= ${sqlLiteral(sinceIso)}::TIMESTAMPTZ;
    `);
    if (isJsonRecord(returned) && isFiniteNumber(returned.count)) {
      return returned.count;
    }
    return this.cache.countBucketUsageSince(bucket, sinceIso);
  }

  listBucketUsage(bucket?: string): readonly BucketUsageRecord[] {
    return this.cache.listBucketUsage(bucket);
  }

  upsertMilestone(milestone: MilestoneRecord): MilestoneRecord {
    this.driver.exec(`
      INSERT INTO milestones (id, workspace_id, number, slug, title, summary, status, owner, target_date, readme_md, last_work_at, created_at, updated_at)
      VALUES (${sqlLiteral(milestone.id)}, ${sqlLiteral(milestone.workspaceId)}, ${sqlLiteral(milestone.number)},
              ${sqlLiteral(milestone.slug)}, ${sqlLiteral(milestone.title)}, ${sqlLiteral(milestone.summary)},
              ${sqlLiteral(milestone.status)}, ${sqlLiteral(milestone.owner)}, ${sqlLiteral(milestone.targetDate)}::DATE,
              ${sqlLiteral(milestone.readmeMd)}, ${sqlLiteral(milestone.lastWorkAt)}::TIMESTAMPTZ,
              ${sqlLiteral(milestone.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(milestone.updatedAt)}::TIMESTAMPTZ)
      ON CONFLICT (workspace_id, slug) DO UPDATE SET
        number = EXCLUDED.number,
        title = EXCLUDED.title,
        summary = EXCLUDED.summary,
        status = EXCLUDED.status,
        owner = EXCLUDED.owner,
        target_date = EXCLUDED.target_date,
        readme_md = EXCLUDED.readme_md,
        last_work_at = EXCLUDED.last_work_at,
        updated_at = EXCLUDED.updated_at;
    `);
    return this.cache.upsertMilestone(milestone);
  }

  getMilestone(workspaceId: string, slugOrId: string): MilestoneRecord | null {
    const cached = this.cache.getMilestone(workspaceId, slugOrId);
    if (cached === null) return null;
    if (cached.readmeMd.length > 0) return cached;
    const raw = this.driver.queryJsonValue(
      `SELECT to_json(COALESCE(readme_md, '')) FROM milestones WHERE id = ${sqlLiteral(cached.id)} LIMIT 1;`,
    );
    if (isString(raw) && raw.length > 0) {
      return { ...cached, readmeMd: raw };
    }
    return cached;
  }

  listMilestones(workspaceId?: string): readonly MilestoneRecord[] {
    return this.cache.listMilestones(workspaceId);
  }

  upsertSpec(spec: SpecRecord): SpecRecord {
    this.driver.exec(`
      INSERT INTO specs (id, milestone_id, slug, title, status, depends_on_refs, body_md, updated_at)
      VALUES (${sqlLiteral(spec.id)}, ${sqlLiteral(spec.milestoneId)}, ${sqlLiteral(spec.slug)},
              ${sqlLiteral(spec.title)}, ${sqlLiteral(spec.status)}, ${sqlTextArray(spec.dependsOn)},
              ${sqlLiteral(spec.bodyMd)}, ${sqlLiteral(spec.updatedAt)}::TIMESTAMPTZ)
      ON CONFLICT (milestone_id, slug) DO UPDATE SET
        title = EXCLUDED.title,
        status = EXCLUDED.status,
        depends_on_refs = EXCLUDED.depends_on_refs,
        body_md = EXCLUDED.body_md,
        updated_at = EXCLUDED.updated_at;
    `);
    return this.cache.upsertSpec(spec);
  }

  getSpec(id: string): SpecRecord | null {
    return this.cache.getSpec(id);
  }

  listSpecs(milestoneId?: string, opts?: { readonly includeBody?: boolean }): readonly SpecRecord[] {
    const cached = this.cache.listSpecs(milestoneId);
    if (opts?.includeBody !== true || milestoneId === undefined || cached.length === 0) return cached;
    if (cached.every((s) => s.bodyMd.length > 0)) return cached;
    const raw = this.driver.queryJsonValue(
      `SELECT COALESCE(json_agg(json_build_object('id', id, 'body_md', COALESCE(body_md, ''))), '[]'::json) FROM specs WHERE milestone_id = ${sqlLiteral(milestoneId)};`,
    );
    if (!Array.isArray(raw)) return cached;
    const byId = new Map<string, string>();
    for (const item of raw) {
      if (isJsonRecord(item) && isString(item.id) && isString(item.body_md)) {
        byId.set(item.id, item.body_md);
      }
    }
    const out: SpecRecord[] = [];
    for (const spec of cached) {
      const bodyMd = byId.get(spec.id);
      if (bodyMd !== undefined && bodyMd.length > 0) {
        out.push({
          id: spec.id,
          milestoneId: spec.milestoneId,
          slug: spec.slug,
          title: spec.title,
          status: spec.status,
          dependsOn: spec.dependsOn,
          bodyMd,
          updatedAt: spec.updatedAt,
        });
      } else {
        out.push(spec);
      }
    }
    return out;
  }

  upsertSpecCheck(check: SpecCheckRecord): SpecCheckRecord {
    this.driver.exec(`
      INSERT INTO spec_checks (id, spec_id, item_index, description, command, expected, status, verified_at)
      VALUES (${sqlLiteral(check.id)}, ${sqlLiteral(check.specId)}, ${sqlLiteral(check.itemIndex)},
              ${sqlLiteral(check.description)}, ${sqlLiteral(check.command)}, ${sqlLiteral(check.expected)},
              ${sqlLiteral(check.status)}, ${sqlLiteral(check.verifiedAt)}::TIMESTAMPTZ)
      ON CONFLICT (spec_id, item_index) DO UPDATE SET
        description = EXCLUDED.description,
        command = EXCLUDED.command,
        expected = EXCLUDED.expected,
        status = EXCLUDED.status,
        verified_at = EXCLUDED.verified_at;
    `);
    return this.cache.upsertSpecCheck(check);
  }

  listSpecChecks(specId: string): readonly SpecCheckRecord[] {
    return this.cache.listSpecChecks(specId);
  }

  upsertWorklogThread(thread: WorklogThreadRecord): WorklogThreadRecord {
    this.driver.exec(`
      INSERT INTO worklog_threads (id, workspace_id, milestone_id, spec_id, title, stage, created_at, updated_at)
      VALUES (${sqlLiteral(thread.id)}, ${sqlLiteral(thread.workspaceId)}, ${sqlLiteral(thread.milestoneId)},
              ${sqlLiteral(thread.specId)}, ${sqlLiteral(thread.title)}, ${sqlLiteral(thread.stage)},
              ${sqlLiteral(thread.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(thread.updatedAt)}::TIMESTAMPTZ)
      ON CONFLICT (id) DO UPDATE SET
        milestone_id = EXCLUDED.milestone_id,
        spec_id = EXCLUDED.spec_id,
        title = EXCLUDED.title,
        stage = EXCLUDED.stage,
        updated_at = EXCLUDED.updated_at;
    `);
    return this.cache.upsertWorklogThread(thread);
  }

  listWorklogThreads(workspaceId?: string, milestoneId?: string): readonly WorklogThreadRecord[] {
    return this.cache.listWorklogThreads(workspaceId, milestoneId);
  }

  appendWorklogEntry(entry: WorklogEntryRecord): WorklogEntryRecord {
    this.driver.exec(`
      INSERT INTO worklog_entries (id, thread_id, kind, body, created_at)
      VALUES (${sqlLiteral(entry.id)}, ${sqlLiteral(entry.threadId)}, ${sqlLiteral(entry.kind)},
              ${sqlLiteral(entry.body)}, ${sqlLiteral(entry.createdAt)}::TIMESTAMPTZ)
      ON CONFLICT (id) DO UPDATE SET
        kind = EXCLUDED.kind,
        body = EXCLUDED.body;
    `);
    return this.cache.appendWorklogEntry(entry);
  }

  listWorklogEntries(threadId: string): readonly WorklogEntryRecord[] {
    return this.cache.listWorklogEntries(threadId);
  }

  acquireSpecClaim(input: AcquireSpecClaimInput): AcquireSpecClaimResult {
    const result = this.cache.acquireSpecClaim(input);
    if (!result.acquired) return result;
    const { claim } = result;
    this.driver.exec(`
      INSERT INTO spec_claims (spec_id, holder_id, expires_at, created_at)
      VALUES (${sqlLiteral(claim.specId)}, ${sqlLiteral(claim.holderId)},
              ${sqlLiteral(claim.expiresAt)}::TIMESTAMPTZ, ${sqlLiteral(claim.createdAt)}::TIMESTAMPTZ)
      ON CONFLICT (spec_id) DO UPDATE SET
        holder_id = EXCLUDED.holder_id,
        expires_at = EXCLUDED.expires_at,
        created_at = EXCLUDED.created_at;
    `);
    return result;
  }

  releaseSpecClaim(specId: string, holderId?: string): boolean {
    const removed = this.cache.releaseSpecClaim(specId, holderId);
    if (!removed) return false;
    this.driver.exec(`DELETE FROM spec_claims WHERE spec_id = ${sqlLiteral(specId)};`);
    return true;
  }

  getSpecClaim(specId: string, nowIso?: string): SpecClaimRecord | null {
    return this.cache.getSpecClaim(specId, nowIso);
  }

  /** Atomically persist an entire workspace tracker batch in one PostgreSQL transaction. */
  importTrackerBatch(batch: TrackerBatchInput): TrackerBatchResult {
    const statements: string[] = [];

    for (const milestone of batch.milestones) {
      statements.push(`
        INSERT INTO milestones (id, workspace_id, number, slug, title, summary, status, owner, target_date, readme_md, last_work_at, created_at, updated_at)
        VALUES (${sqlLiteral(milestone.id)}, ${sqlLiteral(milestone.workspaceId)}, ${sqlLiteral(milestone.number)},
                ${sqlLiteral(milestone.slug)}, ${sqlLiteral(milestone.title)}, ${sqlLiteral(milestone.summary)},
                ${sqlLiteral(milestone.status)}, ${sqlLiteral(milestone.owner)}, ${sqlLiteral(milestone.targetDate)}::DATE,
                ${sqlLiteral(milestone.readmeMd)}, ${sqlLiteral(milestone.lastWorkAt)}::TIMESTAMPTZ,
                ${sqlLiteral(milestone.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(milestone.updatedAt)}::TIMESTAMPTZ)
        ON CONFLICT (workspace_id, slug) DO UPDATE SET
          number = EXCLUDED.number,
          title = EXCLUDED.title,
          summary = EXCLUDED.summary,
          status = EXCLUDED.status,
          owner = EXCLUDED.owner,
          target_date = EXCLUDED.target_date,
          readme_md = EXCLUDED.readme_md,
          last_work_at = EXCLUDED.last_work_at,
          updated_at = EXCLUDED.updated_at;
      `);
    }

    for (const spec of batch.specs) {
      statements.push(`
        INSERT INTO specs (id, milestone_id, slug, title, status, depends_on_refs, body_md, updated_at)
        VALUES (${sqlLiteral(spec.id)}, ${sqlLiteral(spec.milestoneId)}, ${sqlLiteral(spec.slug)},
                ${sqlLiteral(spec.title)}, ${sqlLiteral(spec.status)}, ${sqlTextArray(spec.dependsOn)},
                ${sqlLiteral(spec.bodyMd)}, ${sqlLiteral(spec.updatedAt)}::TIMESTAMPTZ)
        ON CONFLICT (milestone_id, slug) DO UPDATE SET
          title = EXCLUDED.title,
          status = EXCLUDED.status,
          depends_on_refs = EXCLUDED.depends_on_refs,
          body_md = EXCLUDED.body_md,
          updated_at = EXCLUDED.updated_at;
      `);
    }

    for (const check of batch.specChecks) {
      statements.push(`
        INSERT INTO spec_checks (id, spec_id, item_index, description, command, expected, status, verified_at)
        VALUES (${sqlLiteral(check.id)}, ${sqlLiteral(check.specId)}, ${sqlLiteral(check.itemIndex)},
                ${sqlLiteral(check.description)}, ${sqlLiteral(check.command)}, ${sqlLiteral(check.expected)},
                ${sqlLiteral(check.status)}, ${sqlLiteral(check.verifiedAt)}::TIMESTAMPTZ)
        ON CONFLICT (spec_id, item_index) DO UPDATE SET
          description = EXCLUDED.description,
          command = EXCLUDED.command,
          expected = EXCLUDED.expected,
          status = EXCLUDED.status,
          verified_at = EXCLUDED.verified_at;
      `);
    }

    for (const thread of batch.worklogThreads) {
      statements.push(`
        INSERT INTO worklog_threads (id, workspace_id, milestone_id, spec_id, title, stage, created_at, updated_at)
        VALUES (${sqlLiteral(thread.id)}, ${sqlLiteral(thread.workspaceId)}, ${sqlLiteral(thread.milestoneId)},
                ${sqlLiteral(thread.specId)}, ${sqlLiteral(thread.title)}, ${sqlLiteral(thread.stage)},
                ${sqlLiteral(thread.createdAt)}::TIMESTAMPTZ, ${sqlLiteral(thread.updatedAt)}::TIMESTAMPTZ)
        ON CONFLICT (id) DO UPDATE SET
          milestone_id = EXCLUDED.milestone_id,
          spec_id = EXCLUDED.spec_id,
          title = EXCLUDED.title,
          stage = EXCLUDED.stage,
          updated_at = EXCLUDED.updated_at;
      `);
    }

    for (const entry of batch.worklogEntries) {
      statements.push(`
        INSERT INTO worklog_entries (id, thread_id, kind, body, created_at)
        VALUES (${sqlLiteral(entry.id)}, ${sqlLiteral(entry.threadId)}, ${sqlLiteral(entry.kind)},
                ${sqlLiteral(entry.body)}, ${sqlLiteral(entry.createdAt)}::TIMESTAMPTZ)
        ON CONFLICT (id) DO UPDATE SET
          kind = EXCLUDED.kind,
          body = EXCLUDED.body;
      `);
    }

    if (statements.length > 0) {
      this.driver.exec(`BEGIN;\n${statements.join("\n")}\nCOMMIT;`);
    }
    return this.cache.importTrackerBatch(batch);
  }
}
