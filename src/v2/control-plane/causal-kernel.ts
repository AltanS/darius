/**
 * Causal Capability Kernel for darius v2:
 * - Three-level monotonic trust lattice (`trusted` < `untrusted_internal` < `untrusted_external`).
 * - Content-addressed opaque handles bound to workspace, SHA-256 integrity, and allowed sinks.
 * - Zero-tool bounded-schema quarantine extractor with call budget enforcement.
 * - Monotonic RunTaintRegister that seals outbound writes and dynamic URLs irreversibly.
 * - Canonical SHA-256 approval payload hashing for Bay-side write verification.
 */

import { createHash, randomBytes } from "node:crypto";

import type { TrustZone } from "../contracts/events.ts";
import {
  err,
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  ok,
  type JsonRecord,
  type ParseResult,
} from "../contracts/json.ts";
import { errorMessage } from "../../runtime.ts";

export type TrustLabel = "trusted" | "untrusted_internal" | "untrusted_external";

const TRUST_LABEL_RANK = {
  trusted: 0,
  untrusted_internal: 1,
  untrusted_external: 2,
} as const satisfies { readonly [K in TrustLabel]: number };

/** Map a three-level causal trust label down to the two-zone storage trust zone. */
export function trustLabelToZone(label: TrustLabel): TrustZone {
  return label === "trusted" ? "trusted" : "untrusted";
}

/** Monotonic lattice join: `untrusted_external > untrusted_internal > trusted`. */
export function joinTrustLabels(a: TrustLabel, b: TrustLabel): TrustLabel {
  return TRUST_LABEL_RANK[a] >= TRUST_LABEL_RANK[b] ? a : b;
}

export interface BoundOpaqueHandle {
  readonly handleId: string;
  readonly workspaceId: string;
  readonly contentSha256: string;
  readonly trustLabel: TrustLabel;
  readonly allowedSinks: readonly string[];
  readonly sourceEventIds: readonly string[];
  readonly contentType: string;
  readonly byteLength: number;
  readonly createdAt: string;
}

export interface HandleModelDescription {
  readonly handleId: string;
  readonly token: string;
  readonly contentType: string;
  readonly byteLength: number;
  readonly trustLabel: TrustLabel;
  readonly allowedSinks: readonly string[];
}

export interface CreateOpaqueHandleInput {
  readonly workspaceId: string;
  readonly contentBytes: Uint8Array | string;
  readonly contentType: string;
  readonly trustLabel: TrustLabel;
  readonly allowedSinks: readonly string[];
  readonly sourceEventIds: readonly string[];
  readonly handleId?: string;
  readonly createdAt?: string;
}

export interface CreatedOpaqueHandle {
  readonly handle: BoundOpaqueHandle;
  readonly token: string;
}

export interface OpaqueHandleEntry {
  readonly handle: BoundOpaqueHandle;
  readonly bytes: Buffer;
}

export interface ExpandForExternalSinkOptions {
  readonly workspaceId: string;
  readonly sinkId: string;
  readonly plainTextField: boolean;
}

export type ExternalSinkExpandResult =
  | {
      readonly ok: true;
      readonly expanded: string;
      readonly usedHandleIds: readonly string[];
      readonly sourceEventIds: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

export type HumanViewRenderResult =
  | {
      readonly ok: true;
      readonly rendered: string;
      readonly usedHandleIds: readonly string[];
      readonly sourceEventIds: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

export type QuarantineHandleReadResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly handle: BoundOpaqueHandle;
    }
  | { readonly ok: false; readonly error: string };

const HANDLE_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/u;
const HANDLE_TOKEN_REGEX = /\$h:([a-zA-Z0-9_-]{1,128})/gu;

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function toBufferCopy(value: Uint8Array | string): Buffer {
  if (value instanceof Uint8Array) {
    return Buffer.from(value);
  }
  return Buffer.from(value, "utf8");
}

function uniqueStrings(items: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (item.length === 0 || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function verifyEntryIntegrity(entry: OpaqueHandleEntry): boolean {
  return sha256Hex(entry.bytes) === entry.handle.contentSha256;
}

/**
 * In-memory store for opaque handles.
 * Keeps raw untrusted bytes out of model context and enforces workspace,
 * content SHA-256 integrity, and sink allowlists on every expansion.
 */
export class OpaqueHandleStore {
  private readonly entries: Map<string, OpaqueHandleEntry>;

  constructor(backing?: Map<string, OpaqueHandleEntry>) {
    this.entries = backing ?? new Map<string, OpaqueHandleEntry>();
  }

  /** Store content bytes behind a content-addressed opaque handle token (`$h:<id>`). */
  createHandle(input: CreateOpaqueHandleInput): CreatedOpaqueHandle {
    if (input.workspaceId.trim().length === 0) {
      throw new Error("workspaceId must be non-empty");
    }
    if (input.contentType.trim().length === 0) {
      throw new Error("contentType must be non-empty");
    }
    const handleId = input.handleId ?? `h_${randomBytes(12).toString("hex")}`;
    if (!HANDLE_ID_PATTERN.test(handleId)) {
      throw new Error("handleId must match /^[a-zA-Z0-9_-]{1,128}$/");
    }
    if (this.entries.has(handleId)) {
      throw new Error(`handleId already exists: ${handleId}`);
    }

    const bytes = toBufferCopy(input.contentBytes);
    const handle: BoundOpaqueHandle = {
      handleId,
      workspaceId: input.workspaceId,
      contentSha256: sha256Hex(bytes),
      trustLabel: input.trustLabel,
      allowedSinks: uniqueStrings(input.allowedSinks),
      sourceEventIds: uniqueStrings(input.sourceEventIds),
      contentType: input.contentType,
      byteLength: bytes.byteLength,
      createdAt: input.createdAt ?? new Date().toISOString(),
    };
    this.entries.set(handleId, { handle, bytes });
    return { handle, token: `$h:${handleId}` };
  }

  /** Return ONLY structural metadata for the model. Never returns raw bytes. */
  describeForModel(handleId: string, workspaceId: string): HandleModelDescription | null {
    const entry = this.entries.get(handleId);
    if (entry === undefined) return null;
    if (entry.handle.workspaceId !== workspaceId) return null;
    return {
      handleId: entry.handle.handleId,
      token: `$h:${entry.handle.handleId}`,
      contentType: entry.handle.contentType,
      byteLength: entry.handle.byteLength,
      trustLabel: entry.handle.trustLabel,
      allowedSinks: [...entry.handle.allowedSinks],
    };
  }

  /** Return full handle metadata for kernel checks. Never returns raw bytes. */
  getHandleMetadata(handleId: string, workspaceId: string): BoundOpaqueHandle | null {
    const entry = this.entries.get(handleId);
    if (entry === undefined) return null;
    if (entry.handle.workspaceId !== workspaceId) return null;
    return entry.handle;
  }

  /**
   * Expand `$h:...` tokens ONLY for verified human UI or Candle rendering.
   * Performs single-pass expansion so nested `$h:` tokens inside handle bytes are never expanded.
   */
  renderForHumanView(textWithHandles: string, workspaceId: string): HumanViewRenderResult {
    if (workspaceId.trim().length === 0) {
      return { ok: false, error: "workspaceId must be non-empty" };
    }
    const usedHandleIds: string[] = [];
    const seenHandles = new Set<string>();
    const sourceEventIds: string[] = [];
    const seenEvents = new Set<string>();

    const parts: string[] = [];
    let lastIndex = 0;
    const regex = new RegExp(HANDLE_TOKEN_REGEX.source, "gu");

    for (const match of textWithHandles.matchAll(regex)) {
      const matchIndex = match.index ?? 0;
      const handleId = match[1] ?? "";
      const entry = this.entries.get(handleId);
      if (entry === undefined) {
        return { ok: false, error: `unknown opaque handle: ${handleId}` };
      }
      if (entry.handle.workspaceId !== workspaceId) {
        return { ok: false, error: `opaque handle workspace mismatch: ${handleId}` };
      }
      if (!verifyEntryIntegrity(entry)) {
        return { ok: false, error: `opaque handle content integrity check failed: ${handleId}` };
      }

      parts.push(textWithHandles.slice(lastIndex, matchIndex));
      parts.push(entry.bytes.toString("utf8"));
      lastIndex = matchIndex + match[0].length;

      if (!seenHandles.has(handleId)) {
        seenHandles.add(handleId);
        usedHandleIds.push(handleId);
      }
      for (const evId of entry.handle.sourceEventIds) {
        if (!seenEvents.has(evId)) {
          seenEvents.add(evId);
          sourceEventIds.push(evId);
        }
      }
    }

    parts.push(textWithHandles.slice(lastIndex));
    return {
      ok: true,
      rendered: parts.join(""),
      usedHandleIds,
      sourceEventIds,
    };
  }

  /**
   * Expand `$h:...` tokens for an approved external plain-text sink field.
   * Rejects non-plain-text fields, cross-workspace handles, unapproved sinks, and SHA-256 tampering.
   */
  expandForExternalSink(
    textWithHandles: string,
    opts: ExpandForExternalSinkOptions,
  ): ExternalSinkExpandResult {
    if (opts.plainTextField !== true) {
      return { ok: false, error: "handle expansion requires plainTextField=true" };
    }
    if (opts.workspaceId.trim().length === 0) {
      return { ok: false, error: "workspaceId must be non-empty" };
    }
    if (opts.sinkId.trim().length === 0) {
      return { ok: false, error: "sinkId must be non-empty" };
    }

    const usedHandleIds: string[] = [];
    const seenHandles = new Set<string>();
    const sourceEventIds: string[] = [];
    const seenEvents = new Set<string>();

    const parts: string[] = [];
    let lastIndex = 0;
    const regex = new RegExp(HANDLE_TOKEN_REGEX.source, "gu");

    for (const match of textWithHandles.matchAll(regex)) {
      const matchIndex = match.index ?? 0;
      const handleId = match[1] ?? "";
      const entry = this.entries.get(handleId);
      if (entry === undefined) {
        return { ok: false, error: `unknown opaque handle: ${handleId}` };
      }
      if (entry.handle.workspaceId !== opts.workspaceId) {
        return { ok: false, error: `opaque handle belongs to another workspace: ${handleId}` };
      }
      if (!entry.handle.allowedSinks.includes(opts.sinkId)) {
        return {
          ok: false,
          error: `sink '${opts.sinkId}' is not in allowedSinks for handle '${handleId}'`,
        };
      }
      if (!verifyEntryIntegrity(entry)) {
        return { ok: false, error: `opaque handle content integrity check failed: ${handleId}` };
      }

      parts.push(textWithHandles.slice(lastIndex, matchIndex));
      parts.push(entry.bytes.toString("utf8"));
      lastIndex = matchIndex + match[0].length;

      if (!seenHandles.has(handleId)) {
        seenHandles.add(handleId);
        usedHandleIds.push(handleId);
      }
      for (const evId of entry.handle.sourceEventIds) {
        if (!seenEvents.has(evId)) {
          seenEvents.add(evId);
          sourceEventIds.push(evId);
        }
      }
    }

    parts.push(textWithHandles.slice(lastIndex));
    return {
      ok: true,
      expanded: parts.join(""),
      usedHandleIds,
      sourceEventIds,
    };
  }

  /**
   * Kernel-internal verified UTF-8 read used strictly by the zero-tool quarantine extractor.
   */
  readVerifiedUtf8ForQuarantine(handleId: string, workspaceId: string): QuarantineHandleReadResult {
    const entry = this.entries.get(handleId);
    if (entry === undefined) {
      return { ok: false, error: `unknown opaque handle: ${handleId}` };
    }
    if (entry.handle.workspaceId !== workspaceId) {
      return { ok: false, error: `opaque handle workspace mismatch: ${handleId}` };
    }
    if (!verifyEntryIntegrity(entry)) {
      return { ok: false, error: `opaque handle content integrity check failed: ${handleId}` };
    }
    return {
      ok: true,
      text: entry.bytes.toString("utf8"),
      handle: entry.handle,
    };
  }
}

export type QuarantineFieldSchema =
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "boolean" }
  | { readonly kind: "integer"; readonly min: number; readonly max: number }
  | { readonly kind: "repo_verified_ref"; readonly verifyExists: (ref: string) => boolean };

export type QuarantineSchema = { readonly [fieldName: string]: QuarantineFieldSchema };

export type QuarantineFieldCandidate =
  | QuarantineFieldSchema
  | { readonly kind: string };

export type QuarantineSchemaInput = { readonly [fieldName: string]: QuarantineFieldCandidate };

export type QuarantineExtractedValue = string | number | boolean;
export type QuarantineExtractedValues = { readonly [fieldName: string]: QuarantineExtractedValue };

export interface RunQuarantineExtractorInput {
  readonly handleStore: OpaqueHandleStore;
  readonly workspaceId: string;
  readonly handleId: string;
  readonly schema: QuarantineSchemaInput;
  readonly extractorFn: (rawText: string) => Promise<JsonRecord> | JsonRecord;
  readonly taintRegister: RunTaintRegister;
  readonly maxCalls?: number;
}

export type QuarantineExtractionResult =
  | {
      readonly ok: true;
      readonly values: QuarantineExtractedValues;
      readonly containsRepoRef: boolean;
      readonly resultTrustLabel: TrustLabel;
      readonly sourceEventIds: readonly string[];
    }
  | { readonly ok: false; readonly error: string };

const MAX_ENUM_VALUES = 256;
const MAX_ENUM_VALUE_LENGTH = 128;
const DEFAULT_MAX_QUARANTINE_CALLS = 3;

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isEnumField(
  field: QuarantineFieldCandidate,
): field is { readonly kind: "enum"; readonly values: readonly string[] } {
  return field.kind === "enum" && "values" in field && Array.isArray(field.values);
}

function isIntegerField(
  field: QuarantineFieldCandidate,
): field is { readonly kind: "integer"; readonly min: number; readonly max: number } {
  return field.kind === "integer" && "min" in field && "max" in field;
}

function isRepoVerifiedRefField(
  field: QuarantineFieldCandidate,
): field is { readonly kind: "repo_verified_ref"; readonly verifyExists: (ref: string) => boolean } {
  return field.kind === "repo_verified_ref" && "verifyExists" in field && typeof field.verifyExists === "function";
}

/**
 * Validate a quarantine extraction schema.
 * Rejects `"string"` and any unbounded or unknown field kind fail-closed.
 */
export function validateQuarantineSchema(schema: QuarantineSchemaInput): ParseResult<QuarantineSchema> {
  const entries = Object.entries(schema);
  if (entries.length === 0) {
    return err("quarantine schema must define at least one field");
  }

  const validated: { [fieldName: string]: QuarantineFieldSchema } = {};
  for (const [key, field] of entries) {
    if (key.trim().length === 0) {
      return err("quarantine schema field names must be non-empty");
    }
    if (field.kind === "boolean") {
      validated[key] = { kind: "boolean" };
      continue;
    }
    if (isEnumField(field)) {
      if (field.values.length === 0) {
        return err(`quarantine enum field '${key}' must list at least one allowed value`);
      }
      if (field.values.length > MAX_ENUM_VALUES) {
        return err(`quarantine enum field '${key}' exceeds ${String(MAX_ENUM_VALUES)} allowed values`);
      }
      for (const candidate of field.values) {
        if (!isNonEmptyString(candidate) || candidate.length > MAX_ENUM_VALUE_LENGTH) {
          return err(`quarantine enum field '${key}' contains an invalid or oversized value`);
        }
      }
      validated[key] = { kind: "enum", values: [...field.values] };
      continue;
    }
    if (isIntegerField(field)) {
      if (!isFiniteNumber(field.min) || !isFiniteNumber(field.max)) {
        return err(`quarantine integer field '${key}' requires finite min and max bounds`);
      }
      if (!Number.isInteger(field.min) || !Number.isInteger(field.max)) {
        return err(`quarantine integer field '${key}' requires integer min and max bounds`);
      }
      if (field.min > field.max) {
        return err(`quarantine integer field '${key}' has min > max`);
      }
      validated[key] = { kind: "integer", min: field.min, max: field.max };
      continue;
    }
    if (isRepoVerifiedRefField(field)) {
      validated[key] = { kind: "repo_verified_ref", verifyExists: field.verifyExists };
      continue;
    }
    return err(
      `quarantine schema field '${key}' uses forbidden or unbounded kind '${field.kind}' (only enum, boolean, integer, and repo_verified_ref are allowed)`,
    );
  }

  return ok(validated);
}

/**
 * Run a zero-tool disposable quarantine extractor over an opaque handle.
 * Enforces strict bounded schema validation, call budget, and causal taint updates.
 */
export async function runQuarantineExtractor(
  input: RunQuarantineExtractorInput,
): Promise<QuarantineExtractionResult> {
  const schemaCheck = validateQuarantineSchema(input.schema);
  if (!schemaCheck.ok) {
    return { ok: false, error: schemaCheck.error };
  }
  const validatedSchema = schemaCheck.value;

  const maxCalls = input.maxCalls ?? DEFAULT_MAX_QUARANTINE_CALLS;
  if (!Number.isInteger(maxCalls) || maxCalls < 1) {
    return { ok: false, error: "maxCalls must be a positive integer" };
  }
  if (input.taintRegister.quarantineCallsUsed >= maxCalls) {
    return {
      ok: false,
      error: `quarantine call cap reached (${String(input.taintRegister.quarantineCallsUsed)}/${String(maxCalls)})`,
    };
  }

  const handleRead = input.handleStore.readVerifiedUtf8ForQuarantine(input.handleId, input.workspaceId);
  if (!handleRead.ok) {
    return { ok: false, error: handleRead.error };
  }

  // Consume call budget before running the extractor so failing calls still count against the cap.
  input.taintRegister.recordQuarantineCall();

  let rawOutput: JsonRecord;
  try {
    const candidate = await input.extractorFn(handleRead.text);
    if (!isJsonRecord(candidate)) {
      return { ok: false, error: "quarantine extractor must return a JSON object" };
    }
    rawOutput = candidate;
  } catch (cause) {
    return { ok: false, error: `quarantine extractor failed: ${errorMessage(cause)}` };
  }

  const schemaKeys = Object.keys(validatedSchema);
  const schemaKeySet = new Set(schemaKeys);
  for (const outputKey of Object.keys(rawOutput)) {
    if (!schemaKeySet.has(outputKey)) {
      return { ok: false, error: `quarantine extractor returned undeclared field '${outputKey}'` };
    }
  }

  const values: { [fieldName: string]: QuarantineExtractedValue } = {};
  let containsRepoRef = false;

  for (const key of schemaKeys) {
    const field = validatedSchema[key];
    if (field === undefined) continue;
    const rawVal = rawOutput[key];

    if (field.kind === "boolean") {
      if (!isBoolean(rawVal)) {
        return { ok: false, error: `quarantine field '${key}' must be a boolean` };
      }
      values[key] = rawVal;
      continue;
    }

    if (field.kind === "integer") {
      if (!isFiniteNumber(rawVal) || !Number.isInteger(rawVal)) {
        return { ok: false, error: `quarantine field '${key}' must be an integer` };
      }
      if (rawVal < field.min || rawVal > field.max) {
        return {
          ok: false,
          error: `quarantine field '${key}' value ${String(rawVal)} is outside [${String(field.min)}, ${String(field.max)}]`,
        };
      }
      values[key] = rawVal;
      continue;
    }

    if (field.kind === "enum") {
      if (!isString(rawVal) || !field.values.includes(rawVal)) {
        return { ok: false, error: `quarantine field '${key}' is not one of the allowed enum values` };
      }
      values[key] = rawVal;
      continue;
    }

    if (field.kind === "repo_verified_ref") {
      if (!isNonEmptyString(rawVal) || hasControlChar(rawVal)) {
        return { ok: false, error: `quarantine field '${key}' must be a clean non-empty repo ref string` };
      }
      if (!field.verifyExists(rawVal)) {
        return { ok: false, error: `quarantine repo_verified_ref '${key}' failed existence check` };
      }
      containsRepoRef = true;
      values[key] = rawVal;
    }
  }

  // Existence proves existence, not safety: any repo_verified_ref stays untrusted_external.
  const resultTrustLabel: TrustLabel = containsRepoRef ? "untrusted_external" : "untrusted_internal";
  input.taintRegister.observe(resultTrustLabel, handleRead.handle.sourceEventIds);

  return {
    ok: true,
    values,
    containsRepoRef,
    resultTrustLabel,
    sourceEventIds: [...handleRead.handle.sourceEventIds],
  };
}

export interface RunTaintRegisterInit {
  readonly runId: string;
  readonly workspaceId: string;
  readonly initialTrustLabel?: TrustLabel;
  readonly fixedAllowedUrls?: readonly string[];
}

function tryNormalizeHttpUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Monotonic per-run causal taint register.
 * Once a run observes `untrusted_external`, `sealed` flips to true irreversibly:
 * all non-GET/HEAD writes are blocked and outbound reads must match `fixedAllowedUrls`.
 */
export class RunTaintRegister {
  readonly runId: string;
  readonly workspaceId: string;
  readonly sourceEventIds: Set<string>;
  readonly fixedAllowedUrls: Set<string>;

  private currentTrustLabel: TrustLabel;
  private isSealed: boolean;
  private quarantineCallsCount: number;

  constructor(init: RunTaintRegisterInit) {
    if (init.runId.trim().length === 0) {
      throw new Error("runId must be non-empty");
    }
    if (init.workspaceId.trim().length === 0) {
      throw new Error("workspaceId must be non-empty");
    }
    this.runId = init.runId;
    this.workspaceId = init.workspaceId;
    this.currentTrustLabel = init.initialTrustLabel ?? "trusted";
    this.isSealed = this.currentTrustLabel === "untrusted_external";
    this.sourceEventIds = new Set<string>();
    this.fixedAllowedUrls = new Set<string>(init.fixedAllowedUrls ?? []);
    this.quarantineCallsCount = 0;
  }

  get trustLabel(): TrustLabel {
    return this.currentTrustLabel;
  }

  get sealed(): boolean {
    return this.isSealed;
  }

  get quarantineCallsUsed(): number {
    return this.quarantineCallsCount;
  }

  /** Monotonically record observed trust level and causal source event IDs. */
  observe(label: TrustLabel, eventIds: readonly string[]): void {
    this.currentTrustLabel = joinTrustLabels(this.currentTrustLabel, label);
    for (const evId of eventIds) {
      if (evId.trim().length > 0) {
        this.sourceEventIds.add(evId);
      }
    }
    if (label === "untrusted_external" || this.currentTrustLabel === "untrusted_external") {
      this.isSealed = true;
    }
  }

  /** Increment and return the number of quarantine extractor calls used in this run. */
  recordQuarantineCall(): number {
    this.quarantineCallsCount += 1;
    return this.quarantineCallsCount;
  }

  /**
   * Check whether an outbound HTTP call is permitted under current taint state.
   * When sealed, blocks all non-GET/HEAD writes and requires an exact URL in `fixedAllowedUrls`.
   */
  isUrlAllowed(method: string, url: string): boolean {
    const normalizedTarget = tryNormalizeHttpUrl(url);
    if (normalizedTarget === null) return false;
    const upperMethod = method.trim().toUpperCase();
    if (upperMethod.length === 0) return false;

    if (!this.isSealed) {
      return true;
    }

    if (upperMethod !== "GET" && upperMethod !== "HEAD") {
      return false;
    }

    if (this.fixedAllowedUrls.has(url) || this.fixedAllowedUrls.has(normalizedTarget)) {
      return true;
    }
    for (const allowed of this.fixedAllowedUrls) {
      const normalizedAllowed = tryNormalizeHttpUrl(allowed);
      if (normalizedAllowed !== null && normalizedAllowed === normalizedTarget) {
        return true;
      }
    }
    return false;
  }
}

export interface ApprovalPayloadHashInput {
  readonly capability: string;
  readonly method: string;
  readonly url: string;
  readonly credentialLabel: string;
  readonly finalPayloadBytes: Uint8Array | string;
  readonly attempt: number;
  readonly expiresAt: string;
}

/**
 * Compute a canonical SHA-256 hex digest binding every material field of an
 * approval-gated write request, including exact payload bytes, attempt, and expiry.
 */
export function computeApprovalPayloadHash(input: ApprovalPayloadHashInput): string {
  const bytes = toBufferCopy(input.finalPayloadBytes);
  const payloadSha256 = sha256Hex(bytes);
  const canonical = JSON.stringify({
    v: 1,
    capability: input.capability,
    method: input.method.trim().toUpperCase(),
    url: input.url,
    credentialLabel: input.credentialLabel,
    payloadSha256,
    payloadByteLength: bytes.byteLength,
    attempt: input.attempt,
    expiresAt: input.expiresAt,
  });
  return sha256Hex(Buffer.from(canonical, "utf8"));
}
