/**
 * Context-bound encrypted run journal, encrypted run blobs, and fork run preparation
 * for darius v2 autonomous membrane execution.
 */

import { createHash, randomUUID } from "node:crypto";

import type { JsonValue } from "../../core/model.ts";
import type { TrustLabel } from "../contracts/events.ts";
import {
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  parseJsonRecord,
  type JsonRecord,
} from "../contracts/json.ts";
import { decryptContextBlob, encryptContextBlob, type BlobEncryptionContext } from "./auth.ts";
import { describeConcreteModel, parseModelProvider } from "./model-routing.ts";
import type {
  ControlPlaneStore,
  RunBlobKind,
  RunBlobRecord,
  RunJournalRecord,
  RunRecord,
  StoredEventRecord,
} from "./store.ts";

export const MAX_FORK_COUNT = 8;

const JOURNAL_BLOB_KIND = "run_journal";
const ENCRYPTED_FORMAT = "aes-256-gcm-v1";
const PLAINTEXT_TEST_FORMAT = "plaintext-test-v1";
const NEUTRAL_TIERS: ReadonlySet<string> = new Set(["fast", "balanced", "deep", "default"]);
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

export interface JournalExchangePayload {
  readonly messages: readonly JsonRecord[];
  readonly assistantText: string;
  readonly toolCalls: readonly JsonRecord[];
  readonly model: string;
  readonly provider: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface DecryptedJournalEntry {
  readonly record: RunJournalRecord;
  readonly exchange: JournalExchangePayload;
}

export interface RecordEncryptedTurnInput {
  readonly store: ControlPlaneStore;
  readonly runId: string;
  readonly workspaceId: string;
  readonly attempt: number;
  readonly turnIndex: number;
  readonly trustLabel: TrustLabel;
  readonly sourceEventIds: readonly string[];
  readonly wipCommitSha?: string | null;
  readonly bundleBlobId?: string | null;
  readonly cassetteBlobId?: string | null;
  readonly exchange: JournalExchangePayload;
  readonly costUsd?: number;
  readonly vaultMasterKeyHex: string | null;
  readonly allowPlaintextForTest?: boolean;
  readonly id?: string;
  readonly createdAt?: string;
}

export interface ReadDecryptedJournalInput {
  readonly store: ControlPlaneStore;
  readonly runId: string;
  readonly attempt?: number;
  readonly vaultMasterKeyHex: string | null;
  readonly allowPlaintextForTest?: boolean;
}

export interface StoreEncryptedRunBlobInput {
  readonly store: ControlPlaneStore;
  readonly workspaceId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly turnIndex: number;
  readonly blobKind: RunBlobKind;
  readonly data: Uint8Array;
  readonly vaultMasterKeyHex: string | null;
  readonly allowPlaintextForTest?: boolean;
  readonly id?: string;
  readonly createdAt?: string;
}

export interface LoadDecryptedRunBlobInput {
  readonly store: ControlPlaneStore;
  readonly blobId: string;
  readonly expectedContext?: Partial<BlobEncryptionContext>;
  readonly vaultMasterKeyHex: string | null;
  readonly allowPlaintextForTest?: boolean;
}

export interface LoadedRunBlob {
  readonly record: RunBlobRecord;
  readonly data: Uint8Array;
}

export interface PrepareForkRunsInput {
  readonly store: ControlPlaneStore;
  readonly parentRunId: string;
  readonly forkFromTurn: number;
  readonly forkCount: number;
  readonly requestedModels?: readonly string[];
  readonly vaultMasterKeyHex?: string | null;
  readonly allowPlaintextForTest?: boolean;
  readonly nowIso?: string;
}

export interface PreparedForkRun {
  readonly run: RunRecord;
  readonly forkIndex: number;
  readonly requestedModel: string | null;
}

export interface PrepareForkRunsResult {
  readonly parentRun: RunRecord;
  readonly forkFromTurn: number;
  readonly runs: readonly RunRecord[];
  readonly forks: readonly PreparedForkRun[];
  readonly event: StoredEventRecord;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function validateTurnCoordinates(workspaceId: string, runId: string, attempt: number, turnIndex: number): void {
  if (workspaceId.trim().length === 0) throw new Error("workspaceId must be non-empty");
  if (runId.trim().length === 0) throw new Error("runId must be non-empty");
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error("attempt must be a positive integer");
  if (!Number.isInteger(turnIndex) || turnIndex < 0) throw new Error("turnIndex must be a non-negative integer");
}

function readJsonRecordArray(value: JsonValue | undefined, field: string): readonly JsonRecord[] {
  if (!Array.isArray(value)) throw new Error(`journal exchange ${field} must be an array`);
  const out: JsonRecord[] = [];
  for (const item of value) {
    if (!isJsonRecord(item)) throw new Error(`journal exchange ${field} entries must be JSON objects`);
    out.push(item);
  }
  return out;
}

function parseJournalExchangePayload(rawText: string): JournalExchangePayload {
  const parsed = parseJsonRecord(rawText);
  if (!parsed.ok) throw new Error(`invalid decrypted journal exchange JSON: ${parsed.error}`);
  const rec = parsed.value;
  const messages = readJsonRecordArray(rec.messages, "messages");
  if (!isString(rec.assistantText)) throw new Error("journal exchange assistantText must be a string");
  const toolCalls = readJsonRecordArray(rec.toolCalls, "toolCalls");
  if (!isNonEmptyString(rec.model)) throw new Error("journal exchange model must be non-empty");
  if (!isNonEmptyString(rec.provider)) throw new Error("journal exchange provider must be non-empty");
  if (!isFiniteNumber(rec.inputTokens) || rec.inputTokens < 0) {
    throw new Error("journal exchange inputTokens must be a non-negative finite number");
  }
  if (!isFiniteNumber(rec.outputTokens) || rec.outputTokens < 0) {
    throw new Error("journal exchange outputTokens must be a non-negative finite number");
  }
  return {
    messages,
    assistantText: rec.assistantText,
    toolCalls,
    model: rec.model,
    provider: rec.provider,
    inputTokens: rec.inputTokens,
    outputTokens: rec.outputTokens,
  };
}

function decryptEnvelopeBytes(opts: {
  readonly envelope: JsonRecord;
  readonly ctx: BlobEncryptionContext;
  readonly vaultMasterKeyHex: string | null;
  readonly allowPlaintextForTest: boolean;
  readonly payloadFieldName: string;
}): Uint8Array {
  const format = opts.envelope.format;
  if (format === ENCRYPTED_FORMAT) {
    if (opts.vaultMasterKeyHex === null) {
      throw new Error(`vaultMasterKeyHex is required to decrypt ${opts.ctx.blobKind}`);
    }
    if (
      !isNonEmptyString(opts.envelope.ciphertextHex) ||
      !isNonEmptyString(opts.envelope.nonceHex) ||
      !isNonEmptyString(opts.envelope.tagHex)
    ) {
      throw new Error(`encrypted ${opts.ctx.blobKind} envelope is missing ciphertext fields`);
    }
    return decryptContextBlob(
      {
        ciphertextHex: opts.envelope.ciphertextHex,
        nonceHex: opts.envelope.nonceHex,
        tagHex: opts.envelope.tagHex,
      },
      opts.vaultMasterKeyHex,
      opts.ctx,
    );
  }

  if (format === PLAINTEXT_TEST_FORMAT) {
    if (!opts.allowPlaintextForTest) {
      throw new Error(`plaintext ${opts.ctx.blobKind} is rejected unless allowPlaintextForTest is enabled`);
    }
    const rawB64 = opts.envelope[opts.payloadFieldName];
    if (!isString(rawB64)) {
      throw new Error(`plaintext ${opts.ctx.blobKind} envelope is missing ${opts.payloadFieldName}`);
    }
    const buf = Buffer.from(rawB64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  throw new Error(`unsupported encrypted ${opts.ctx.blobKind} format`);
}

/**
 * Encrypt and append one run journal turn bound via AES-256-GCM AAD to
 * `{ workspaceId, runId, turnIndex, attempt, blobKind: "run_journal" }`.
 */
export function recordEncryptedTurn(input: RecordEncryptedTurnInput): RunJournalRecord {
  validateTurnCoordinates(input.workspaceId, input.runId, input.attempt, input.turnIndex);
  const costUsd = input.costUsd ?? 0;
  if (!Number.isFinite(costUsd) || costUsd < 0) {
    throw new Error("costUsd must be a non-negative finite number");
  }
  if (input.exchange.model.trim().length === 0) throw new Error("exchange.model must be non-empty");
  if (input.exchange.provider.trim().length === 0) throw new Error("exchange.provider must be non-empty");

  const payloadBytes = TEXT_ENCODER.encode(JSON.stringify(input.exchange));
  const ctx: BlobEncryptionContext = {
    workspaceId: input.workspaceId,
    runId: input.runId,
    turnIndex: input.turnIndex,
    attempt: input.attempt,
    blobKind: JOURNAL_BLOB_KIND,
  };

  let encryptedExchangeJson: JsonRecord;
  if (input.vaultMasterKeyHex !== null) {
    const encrypted = encryptContextBlob(payloadBytes, input.vaultMasterKeyHex, ctx);
    encryptedExchangeJson = {
      format: ENCRYPTED_FORMAT,
      provider: input.exchange.provider,
      model: input.exchange.model,
      ciphertextHex: encrypted.ciphertextHex,
      nonceHex: encrypted.nonceHex,
      tagHex: encrypted.tagHex,
    };
  } else if (input.allowPlaintextForTest === true) {
    encryptedExchangeJson = {
      format: PLAINTEXT_TEST_FORMAT,
      provider: input.exchange.provider,
      model: input.exchange.model,
      payloadBase64: Buffer.from(payloadBytes).toString("base64"),
    };
  } else {
    throw new Error("vaultMasterKeyHex is required to encrypt run journal entries");
  }

  const record: RunJournalRecord = {
    id: input.id ?? `rj_${randomUUID().slice(0, 12)}`,
    runId: input.runId,
    workspaceId: input.workspaceId,
    attempt: input.attempt,
    turnIndex: input.turnIndex,
    trustLabel: input.trustLabel,
    sourceEventIds: [...input.sourceEventIds],
    wipCommitSha: input.wipCommitSha ?? null,
    bundleBlobId: input.bundleBlobId ?? null,
    cassetteBlobId: input.cassetteBlobId ?? null,
    encryptedExchangeJson,
    costUsd,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  return input.store.appendJournalEntry(record);
}

/** Read and decrypt all journal entries for a run (optionally scoped to one attempt). */
export function readDecryptedJournal(input: ReadDecryptedJournalInput): readonly DecryptedJournalEntry[] {
  const entries = input.store.listJournalEntries(input.runId, input.attempt);
  const allowPlaintextForTest = input.allowPlaintextForTest === true;
  const decrypted: DecryptedJournalEntry[] = [];

  for (const record of entries) {
    const ctx: BlobEncryptionContext = {
      workspaceId: record.workspaceId,
      runId: record.runId,
      turnIndex: record.turnIndex,
      attempt: record.attempt,
      blobKind: JOURNAL_BLOB_KIND,
    };
    const plainBytes = decryptEnvelopeBytes({
      envelope: record.encryptedExchangeJson,
      ctx,
      vaultMasterKeyHex: input.vaultMasterKeyHex,
      allowPlaintextForTest,
      payloadFieldName: "payloadBase64",
    });
    const exchange = parseJournalExchangePayload(TEXT_DECODER.decode(plainBytes));
    if (
      isString(record.encryptedExchangeJson.provider) &&
      record.encryptedExchangeJson.provider !== exchange.provider
    ) {
      throw new Error("journal exchange provider metadata mismatch");
    }
    if (
      isString(record.encryptedExchangeJson.model) &&
      record.encryptedExchangeJson.model !== exchange.model
    ) {
      throw new Error("journal exchange model metadata mismatch");
    }
    decrypted.push({ record, exchange });
  }

  return decrypted;
}

/** Encrypt and persist a binary run blob bound via AES-256-GCM AAD to its execution context. */
export function storeEncryptedRunBlob(input: StoreEncryptedRunBlobInput): RunBlobRecord {
  validateTurnCoordinates(input.workspaceId, input.runId, input.attempt, input.turnIndex);

  const sha256 = sha256Hex(input.data);
  const byteLength = input.data.byteLength;
  const ctx: BlobEncryptionContext = {
    workspaceId: input.workspaceId,
    runId: input.runId,
    turnIndex: input.turnIndex,
    attempt: input.attempt,
    blobKind: input.blobKind,
  };

  let encryptedBlobJson: JsonRecord;
  if (input.vaultMasterKeyHex !== null) {
    const encrypted = encryptContextBlob(input.data, input.vaultMasterKeyHex, ctx);
    encryptedBlobJson = {
      format: ENCRYPTED_FORMAT,
      ciphertextHex: encrypted.ciphertextHex,
      nonceHex: encrypted.nonceHex,
      tagHex: encrypted.tagHex,
    };
  } else if (input.allowPlaintextForTest === true) {
    encryptedBlobJson = {
      format: PLAINTEXT_TEST_FORMAT,
      dataBase64: Buffer.from(input.data).toString("base64"),
    };
  } else {
    throw new Error("vaultMasterKeyHex is required to encrypt run blobs");
  }

  const record: RunBlobRecord = {
    id: input.id ?? `blob_${randomUUID().slice(0, 12)}`,
    workspaceId: input.workspaceId,
    runId: input.runId,
    attempt: input.attempt,
    turnIndex: input.turnIndex,
    blobKind: input.blobKind,
    sha256,
    byteLength,
    encryptedBlobJson,
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  return input.store.putRunBlob(record);
}

/** Load, decrypt, and verify SHA-256 and AAD context integrity for a stored run blob. */
export function loadDecryptedRunBlob(input: LoadDecryptedRunBlobInput): LoadedRunBlob | null {
  const record = input.store.getRunBlob(input.blobId);
  if (record === null) return null;

  const ctx: BlobEncryptionContext = {
    workspaceId: input.expectedContext?.workspaceId ?? record.workspaceId,
    runId: input.expectedContext?.runId ?? record.runId,
    turnIndex: input.expectedContext?.turnIndex ?? record.turnIndex,
    attempt: input.expectedContext?.attempt ?? record.attempt,
    blobKind: input.expectedContext?.blobKind ?? record.blobKind,
  };
  const data = decryptEnvelopeBytes({
    envelope: record.encryptedBlobJson,
    ctx,
    vaultMasterKeyHex: input.vaultMasterKeyHex,
    allowPlaintextForTest: input.allowPlaintextForTest === true,
    payloadFieldName: "dataBase64",
  });

  if (data.byteLength !== record.byteLength || sha256Hex(data) !== record.sha256) {
    throw new Error(`run blob integrity check failed for ${record.id}`);
  }
  return { record, data };
}

/** Resolve a canonical model vendor name (for example "gemini", "anthropic", or "openai"). */
export function inferModelVendor(modelOrProvider: string): string | null {
  const norm = modelOrProvider.trim().toLowerCase();
  if (norm.length === 0 || NEUTRAL_TIERS.has(norm)) return null;

  const direct = parseModelProvider(norm);
  if (direct !== null && direct !== "openrouter") return direct;

  const slashIdx = norm.indexOf("/");
  if (slashIdx > 0) {
    const prefix = norm.slice(0, slashIdx);
    const parsedPrefix = parseModelProvider(prefix);
    if (parsedPrefix !== null && parsedPrefix !== "openrouter") return parsedPrefix;
    return prefix;
  }

  const desc = describeConcreteModel(norm);
  if (desc.provider !== "openrouter") return desc.provider;
  return null;
}

function detectParentJournalVendor(
  parent: RunRecord,
  input: PrepareForkRunsInput,
): string | null {
  const attempt = parent.attempt ?? 1;
  const scoped = input.store.listJournalEntries(parent.id, attempt);
  const allEntries = scoped.length > 0 ? scoped : input.store.listJournalEntries(parent.id);
  const priorEntries = allEntries.filter((entry) => entry.turnIndex <= input.forkFromTurn);
  if (priorEntries.length === 0) return null;

  const vendors = new Set<string>();
  for (const entry of priorEntries) {
    let vendor: string | null = null;
    if (isNonEmptyString(entry.encryptedExchangeJson.provider)) {
      vendor = inferModelVendor(entry.encryptedExchangeJson.provider);
    }
    if (vendor === null && isNonEmptyString(entry.encryptedExchangeJson.model)) {
      vendor = inferModelVendor(entry.encryptedExchangeJson.model);
    }
    if (vendor === null && (input.vaultMasterKeyHex !== undefined || input.allowPlaintextForTest === true)) {
      const ctx: BlobEncryptionContext = {
        workspaceId: entry.workspaceId,
        runId: entry.runId,
        turnIndex: entry.turnIndex,
        attempt: entry.attempt,
        blobKind: JOURNAL_BLOB_KIND,
      };
      const plainBytes = decryptEnvelopeBytes({
        envelope: entry.encryptedExchangeJson,
        ctx,
        vaultMasterKeyHex: input.vaultMasterKeyHex ?? null,
        allowPlaintextForTest: input.allowPlaintextForTest === true,
        payloadFieldName: "payloadBase64",
      });
      const exchange = parseJournalExchangePayload(TEXT_DECODER.decode(plainBytes));
      vendor = inferModelVendor(exchange.provider) ?? inferModelVendor(exchange.model);
    }
    if (vendor !== null) vendors.add(vendor);
  }

  if (vendors.size === 0) return null;
  if (vendors.size > 1) {
    throw new Error(`parent run ${parent.id} has mixed vendors in journal before turn ${String(input.forkFromTurn)}`);
  }
  const [onlyVendor] = vendors;
  return onlyVendor ?? null;
}

function allocateForkBranch(parentRunId: string, usedBranches: Set<string>, startIndex: number): string {
  let slot = startIndex;
  for (let guard = 0; guard < 1_000; guard += 1) {
    const candidate = `darius/fork-${parentRunId}-${String(slot)}`;
    if (!usedBranches.has(candidate)) {
      usedBranches.add(candidate);
      return candidate;
    }
    slot += 1;
  }
  throw new Error(`could not allocate unique fork branch for parent run ${parentRunId}`);
}

interface MutableForkEventPayload {
  parentRunId: string;
  forkFromTurn: number;
  forkCount: number;
  childRunIds: readonly string[];
  branches: readonly string[];
  requestedModels?: readonly string[];
}

/**
 * Prepare N child fork runs from a parent run at `forkFromTurn`.
 * Enforces `forkCount` bounds (1..8), enforces same-vendor compatibility on mid-run forks
 * (`forkFromTurn > 0`), assigns unique child run IDs and `darius/fork-<parentRunId>-<n>`
 * branches, and appends a `run.forked` event.
 */
export function prepareForkRuns(input: PrepareForkRunsInput): PrepareForkRunsResult {
  if (!Number.isInteger(input.forkCount) || input.forkCount < 1 || input.forkCount > MAX_FORK_COUNT) {
    throw new Error(`forkCount must be an integer between 1 and ${String(MAX_FORK_COUNT)}`);
  }
  if (!Number.isInteger(input.forkFromTurn) || input.forkFromTurn < 0) {
    throw new Error("forkFromTurn must be a non-negative integer");
  }

  const parent = input.store.getRun(input.parentRunId);
  if (parent === null) {
    throw new Error(`unknown parent run: ${input.parentRunId}`);
  }

  const requestedModels = input.requestedModels ?? [];
  for (const model of requestedModels) {
    if (model.trim().length === 0) {
      throw new Error("requestedModels entries must be non-empty strings");
    }
  }

  if (input.forkFromTurn > 0 && requestedModels.length > 0) {
    const parentVendor = detectParentJournalVendor(parent, input);
    if (parentVendor !== null) {
      for (const requestedModel of requestedModels) {
        const targetVendor = inferModelVendor(requestedModel);
        if (targetVendor === null || targetVendor !== parentVendor) {
          throw new Error(
            `mid-run fork from turn ${String(input.forkFromTurn)} requires same vendor '${parentVendor}', cannot switch to '${requestedModel}'`,
          );
        }
      }
    }
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const usedBranches = new Set<string>();
  for (const existing of input.store.listRuns(parent.workspaceId)) {
    if (existing.branchRef !== null) usedBranches.add(existing.branchRef);
  }

  const runs: RunRecord[] = [];
  const forks: PreparedForkRun[] = [];
  const childRunIds: string[] = [];
  const childBranches: string[] = [];

  for (let i = 0; i < input.forkCount; i += 1) {
    const childId = `run_fork_${randomUUID().slice(0, 12)}`;
    const branchRef = allocateForkBranch(parent.id, usedBranches, i + 1);
    const requestedModel =
      requestedModels.length === 0
        ? null
        : (requestedModels[i] ?? requestedModels[i % requestedModels.length] ?? null);

    const childRun = input.store.createRun({
      id: childId,
      workspaceId: parent.workspaceId,
      djinnId: parent.djinnId,
      jobId: parent.jobId,
      workerId: null,
      idempotencyKey: `fork:${parent.id}:t${String(input.forkFromTurn)}:${String(i + 1)}:${randomUUID().slice(0, 8)}`,
      status: "queued",
      isolation: parent.isolation,
      branchRef,
      commitSha: null,
      failureReason: null,
      costUsd: 0,
      createdAt: nowIso,
      finishedAt: null,
      attempt: 1,
      runStartSha: parent.runStartSha ?? null,
      pinnedImageDigest: parent.pinnedImageDigest ?? null,
      parentRunId: parent.id,
      forkFromTurn: input.forkFromTurn,
      workerReportedCostUsd: 0,
      trustLabel: parent.trustLabel ?? "untrusted_internal",
      taintSourceEventIds: [...(parent.taintSourceEventIds ?? [])],
    });

    runs.push(childRun);
    forks.push({ run: childRun, forkIndex: i + 1, requestedModel });
    childRunIds.push(childRun.id);
    childBranches.push(branchRef);
  }

  const payload: MutableForkEventPayload = {
    parentRunId: parent.id,
    forkFromTurn: input.forkFromTurn,
    forkCount: input.forkCount,
    childRunIds,
    branches: childBranches,
  };
  if (requestedModels.length > 0) {
    payload.requestedModels = [...requestedModels];
  }

  const eventPayload: JsonRecord =
    payload.requestedModels !== undefined
      ? {
          parentRunId: payload.parentRunId,
          forkFromTurn: payload.forkFromTurn,
          forkCount: payload.forkCount,
          childRunIds: payload.childRunIds,
          branches: payload.branches,
          requestedModels: payload.requestedModels,
        }
      : {
          parentRunId: payload.parentRunId,
          forkFromTurn: payload.forkFromTurn,
          forkCount: payload.forkCount,
          childRunIds: payload.childRunIds,
          branches: payload.branches,
        };

  const event = input.store.appendEvent({
    workspaceId: parent.workspaceId,
    djinnId: parent.djinnId,
    runId: parent.id,
    kind: "run.forked",
    zone: "untrusted",
    trustLabel: parent.trustLabel ?? "untrusted_internal",
    isHumanOperator: false,
    sourceEventIds: [...(parent.taintSourceEventIds ?? [])],
    payload: eventPayload,
    createdAt: nowIso,
  });

  return {
    parentRun: parent,
    forkFromTurn: input.forkFromTurn,
    runs,
    forks,
    event,
  };
}
