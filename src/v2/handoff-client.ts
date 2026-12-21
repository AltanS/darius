/**
 * Shared Control Plane HTTP client for short-lived QR approval handoffs
 * (`darius pair` and `darius vault push`).
 *
 * Security invariants:
 * - Generates a fresh 32-byte random `claimSecret` in memory and sends only its
 *   SHA-256 digest when staging a handoff.
 * - Never includes secrets or claim secrets in approval URLs or QR codes.
 */

import { createHash, randomBytes } from "node:crypto";

import type { JsonValue } from "../core/model.ts";
import { errorMessage } from "../runtime.ts";
import { isFiniteNumber, isJsonRecord, isNonEmptyString, isString, parseJsonRecord, type JsonRecord } from "./contracts/json.ts";

export interface HandoffAuthHeaders {
  readonly bearerToken: string | null;
}

export interface StagedHandoffResponse {
  readonly id: string;
  readonly kind: "store_key" | "pair_device";
  readonly verifyCode: string;
  readonly approvePath: string;
  readonly approveUrl: string;
  readonly workspaceId: string | null;
  readonly meta: JsonRecord;
  readonly expiresAt: string;
  readonly claimSecret: string;
  /** Client-generated `dar_...` token held only in local RAM for zero-wire pairing. */
  readonly clientToken?: string;
}

export type ClaimHandoffResult =
  | { readonly status: "pending"; readonly expiresAt: string }
  | {
      readonly status: "approved";
      readonly kind: "pair_device";
      readonly token?: string;
      readonly tokenActivated?: boolean;
      readonly deviceName: string;
      readonly scope: "read" | "order";
      readonly workspaceId: string | null;
      readonly resolvedBy: string | null;
    }
  | {
      readonly status: "approved";
      readonly kind: "store_key";
      readonly provider: string;
      readonly label: string;
      readonly workspaceId: string | null;
      readonly resolvedBy: string | null;
    }
  | { readonly status: "denied"; readonly resolvedBy: string | null }
  | { readonly status: "expired" }
  | { readonly status: "already_claimed" };

export class HandoffHttpError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "HandoffHttpError";
    this.status = status;
    this.code = code;
  }
}

export interface ClaimSecretPair {
  readonly claimSecret: string;
  readonly claimSecretSha256: string;
}

export function generateClaimSecret(): ClaimSecretPair {
  const claimSecret = randomBytes(32).toString("base64url");
  const claimSecretSha256 = createHash("sha256").update(claimSecret, "utf8").digest("hex");
  return { claimSecret, claimSecretSha256 };
}

function buildHeaders(bearerToken: string | null): Headers {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json",
  });
  if (bearerToken !== null && bearerToken.trim().length > 0) {
    headers.set("authorization", `Bearer ${bearerToken.trim()}`);
  }
  return headers;
}

async function postHandoffJson(opts: {
  readonly url: string;
  readonly bearerToken: string | null;
  readonly body: JsonRecord;
  readonly fetchFn: typeof fetch;
}): Promise<{ readonly status: number; readonly record: JsonRecord }> {
  let response: Response;
  try {
    response = await opts.fetchFn(opts.url, {
      method: "POST",
      headers: buildHeaders(opts.bearerToken),
      body: JSON.stringify(opts.body),
      redirect: "error",
    });
  } catch (cause) {
    throw new HandoffHttpError(0, `failed to reach Control Plane at ${opts.url}: ${errorMessage(cause)}`, "network_error");
  }
  const text = await response.text();
  const parsed = parseJsonRecord(text);
  if (!parsed.ok) {
    throw new HandoffHttpError(
      response.status,
      `Control Plane returned HTTP ${String(response.status)} with non-JSON response`,
      null,
    );
  }
  return { status: response.status, record: parsed.value };
}

export async function stageStoreKeyHandoff(opts: {
  readonly controlPlaneUrl: string;
  readonly bearerToken: string | null;
  readonly workspace: string | null;
  readonly provider: string;
  readonly label: string;
  readonly secret: string;
  readonly monthlyBudgetUsd: number | null;
  readonly fetchFn?: typeof fetch;
}): Promise<StagedHandoffResponse> {
  const fetchFn = opts.fetchFn ?? fetch;
  const { claimSecret, claimSecretSha256 } = generateClaimSecret();
  const payload: JsonRecord = {
    kind: "store_key",
    workspace: opts.workspace,
    provider: opts.provider,
    label: opts.label,
    secret: opts.secret,
    monthlyBudgetUsd: opts.monthlyBudgetUsd,
    claimSecretSha256,
  };
  const res = await postHandoffJson({
    url: `${opts.controlPlaneUrl}/v2/handoffs`,
    bearerToken: opts.bearerToken,
    body: payload,
    fetchFn,
  });
  return parseStagedResponse(opts.controlPlaneUrl, claimSecret, res.status, res.record);
}

export async function stagePairDeviceHandoff(opts: {
  readonly controlPlaneUrl: string;
  readonly bearerToken: string | null;
  readonly deviceName: string;
  readonly scope: "read" | "order";
  readonly workspace: string | null;
  readonly ttlDays?: number;
  readonly fetchFn?: typeof fetch;
}): Promise<StagedHandoffResponse> {
  const fetchFn = opts.fetchFn ?? fetch;
  const { claimSecret, claimSecretSha256 } = generateClaimSecret();
  // Generate the raw API token locally and send ONLY its SHA-256 hash so the raw
  // bearer token never crosses the wire in either direction.
  const clientToken = `dar_${randomBytes(24).toString("base64url")}`;
  const tokenHash = createHash("sha256").update(clientToken, "utf8").digest("hex");
  const payload: JsonRecord = {
    kind: "pair_device",
    deviceName: opts.deviceName,
    scope: opts.scope,
    workspace: opts.workspace,
    claimSecretSha256,
    tokenHash,
    ttlDays: opts.ttlDays ?? 90,
  };
  const res = await postHandoffJson({
    url: `${opts.controlPlaneUrl}/v2/handoffs`,
    bearerToken: opts.bearerToken,
    body: payload,
    fetchFn,
  });
  return {
    ...parseStagedResponse(opts.controlPlaneUrl, claimSecret, res.status, res.record),
    clientToken,
  };
}

export async function cancelHandoffClient(opts: {
  readonly controlPlaneUrl: string;
  readonly bearerToken: string | null;
  readonly handoffId: string;
  readonly claimSecret: string;
  readonly fetchFn?: typeof fetch;
}): Promise<void> {
  const fetchFn = opts.fetchFn ?? fetch;
  try {
    await postHandoffJson({
      url: `${opts.controlPlaneUrl}/v2/handoffs/${encodeURIComponent(opts.handoffId)}/cancel`,
      bearerToken: opts.bearerToken,
      body: { claimSecret: opts.claimSecret },
      fetchFn,
    });
  } catch {
    // Best-effort cancellation on Ctrl-C.
  }
}

function parseStagedResponse(
  controlPlaneUrl: string,
  claimSecret: string,
  status: number,
  rec: JsonRecord,
): StagedHandoffResponse {
  if (status < 200 || status >= 300 || rec.ok !== true) {
    const errText = isString(rec.error) ? rec.error : `handoff request failed (HTTP ${String(status)})`;
    const code = isString(rec.code) ? rec.code : null;
    throw new HandoffHttpError(status, errText, code);
  }
  if (
    !isNonEmptyString(rec.id) ||
    (rec.kind !== "store_key" && rec.kind !== "pair_device") ||
    !isNonEmptyString(rec.verifyCode) ||
    !isNonEmptyString(rec.approvePath) ||
    !isNonEmptyString(rec.expiresAt)
  ) {
    throw new HandoffHttpError(status, "Control Plane returned an incomplete handoff response", null);
  }
  const meta = isJsonRecord(rec.meta) ? rec.meta : {};
  const workspaceId = isString(rec.workspaceId) ? rec.workspaceId : null;
  return {
    id: rec.id,
    kind: rec.kind,
    verifyCode: rec.verifyCode,
    approvePath: rec.approvePath,
    approveUrl: `${controlPlaneUrl}${rec.approvePath}`,
    workspaceId,
    meta,
    expiresAt: rec.expiresAt,
    claimSecret,
  };
}

export async function claimHandoffOnceClient(opts: {
  readonly controlPlaneUrl: string;
  readonly bearerToken: string | null;
  readonly handoffId: string;
  readonly claimSecret: string;
  readonly fetchFn?: typeof fetch;
}): Promise<ClaimHandoffResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const res = await postHandoffJson({
    url: `${opts.controlPlaneUrl}/v2/handoffs/${encodeURIComponent(opts.handoffId)}/claim`,
    bearerToken: opts.bearerToken,
    body: { claimSecret: opts.claimSecret },
    fetchFn,
  });

  if (res.status === 410 || res.record.code === "handoff_expired") {
    return { status: "expired" };
  }
  if (res.status === 409 || res.record.code === "handoff_already_claimed") {
    return { status: "already_claimed" };
  }
  if (res.status < 200 || res.status >= 300 || res.record.ok !== true) {
    const errText = isString(res.record.error) ? res.record.error : `claim failed (HTTP ${String(res.status)})`;
    const code = isString(res.record.code) ? res.record.code : null;
    throw new HandoffHttpError(res.status, errText, code);
  }

  const st = res.record.status;
  if (st === "pending") {
    return { status: "pending", expiresAt: isString(res.record.expiresAt) ? res.record.expiresAt : "" };
  }
  if (st === "denied") {
    return { status: "denied", resolvedBy: isString(res.record.resolvedBy) ? res.record.resolvedBy : null };
  }
  if (st === "approved") {
    const workspaceId = isString(res.record.workspaceId) ? res.record.workspaceId : null;
    const resolvedBy = isString(res.record.resolvedBy) ? res.record.resolvedBy : null;
    if (res.record.kind === "pair_device") {
      const deviceName = isString(res.record.deviceName) ? res.record.deviceName : "paired-device";
      const scope = res.record.scope === "read" ? "read" : "order";
      if (res.record.tokenActivated === true) {
        return {
          status: "approved",
          kind: "pair_device",
          tokenActivated: true,
          deviceName,
          scope,
          workspaceId,
          resolvedBy,
        };
      }
      if (!isNonEmptyString(res.record.token)) {
        throw new HandoffHttpError(500, "Control Plane approved pairing without activating or returning a token", null);
      }
      return {
        status: "approved",
        kind: "pair_device",
        token: res.record.token,
        deviceName,
        scope,
        workspaceId,
        resolvedBy,
      };
    }
    const provider = isString(res.record.provider) ? res.record.provider : "external-http";
    const label = isString(res.record.label) ? res.record.label : "";
    return {
      status: "approved",
      kind: "store_key",
      provider,
      label,
      workspaceId,
      resolvedBy,
    };
  }
  throw new HandoffHttpError(res.status, `unexpected claim status: ${String(st)}`, null);
}

export async function waitForHandoffResult(opts: {
  readonly controlPlaneUrl: string;
  readonly bearerToken: string | null;
  readonly handoffId: string;
  readonly claimSecret: string;
  readonly expiresAt: string;
  readonly pollIntervalMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly signal?: AbortSignal;
}): Promise<ClaimHandoffResult | { readonly status: "cancelled" }> {
  const intervalMs = opts.pollIntervalMs ?? 1_500;
  const deadlineMs = Date.parse(opts.expiresAt);
  const hardLimitMs = Number.isFinite(deadlineMs) ? deadlineMs + 5_000 : Date.now() + 310_000;
  let consecutiveErrors = 0;

  while (Date.now() <= hardLimitMs) {
    if (opts.signal?.aborted === true) {
      await cancelHandoffClient({
        controlPlaneUrl: opts.controlPlaneUrl,
        bearerToken: opts.bearerToken,
        handoffId: opts.handoffId,
        claimSecret: opts.claimSecret,
        fetchFn: opts.fetchFn,
      });
      return { status: "cancelled" };
    }
    try {
      const result = await claimHandoffOnceClient({
        controlPlaneUrl: opts.controlPlaneUrl,
        bearerToken: opts.bearerToken,
        handoffId: opts.handoffId,
        claimSecret: opts.claimSecret,
        fetchFn: opts.fetchFn,
      });
      consecutiveErrors = 0;
      if (result.status !== "pending") return result;
    } catch (cause) {
      const transient =
        cause instanceof HandoffHttpError && (cause.status === 0 || cause.status >= 500 || cause.status === 429);
      consecutiveErrors += 1;
      if (!transient || consecutiveErrors >= 4) throw cause;
    }

    const remainingMs = hardLimitMs - Date.now();
    if (remainingMs <= 0) break;
    const backoffMs = consecutiveErrors > 0 ? intervalMs * (consecutiveErrors + 1) : intervalMs;
    const waitMs = Math.min(backoffMs, remainingMs);
    const cancelled = await sleepAbortable(waitMs, opts.signal);
    if (cancelled) {
      await cancelHandoffClient({
        controlPlaneUrl: opts.controlPlaneUrl,
        bearerToken: opts.bearerToken,
        handoffId: opts.handoffId,
        claimSecret: opts.claimSecret,
        fetchFn: opts.fetchFn,
      });
      return { status: "cancelled" };
    }
  }
  return { status: "expired" };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted === true) return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = (aborted: boolean): void => {
      resolve(aborted);
    };
    const onAbort = (): void => {
      clearTimeout(timer);
      settle(true);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      settle(false);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function collectJsonPrefixMatches(value: JsonValue, prefix: string, depth: number, out: Set<string>): void {
  if (depth > 16 || out.size > 16) return;
  if (isString(value)) {
    const trimmed = value.trim();
    if (trimmed.startsWith(prefix) && trimmed.length > prefix.length) {
      out.add(trimmed);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectJsonPrefixMatches(item, prefix, depth + 1, out);
    }
    return;
  }
  if (isJsonRecord(value)) {
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (child !== undefined) {
        collectJsonPrefixMatches(child, prefix, depth + 1, out);
      }
    }
  }
}

export type JsonPrefixMatchResult =
  | { readonly status: "matched"; readonly value: string }
  | { readonly status: "none" }
  | { readonly status: "ambiguous"; readonly count: number };

/**
 * Extract a unique string value starting with `prefix` from a JSON document.
 * Refuses ambiguous matches (2+ distinct strings) so a staging key can never be
 * silently uploaded in place of a production key. Never quotes file contents.
 */
export function matchJsonPrefixSecret(jsonText: string, prefix: string): JsonPrefixMatchResult {
  const parsed = parseJsonRecord(jsonText);
  if (!parsed.ok) return { status: "none" };
  const matches = new Set<string>();
  collectJsonPrefixMatches(parsed.value, prefix, 0, matches);
  if (matches.size === 0) return { status: "none" };
  if (matches.size > 1) return { status: "ambiguous", count: matches.size };
  const first = matches.values().next().value;
  return isString(first) ? { status: "matched", value: first } : { status: "none" };
}

/**
 * Extract a unique string value starting with `prefix` from a JSON document,
 * returning null when missing or ambiguous.
 */
export function extractJsonPrefixSecret(jsonText: string, prefix: string): string | null {
  const res = matchJsonPrefixSecret(jsonText, prefix);
  return res.status === "matched" ? res.value : null;
}

/**
 * Extract a string value at a dot-separated object path (for example
 * `environments.prod.apiKey`) from a JSON document without quoting file contents.
 */
export function extractJsonPathSecret(jsonText: string, dotPath: string): string | null {
  const parsed = parseJsonRecord(jsonText);
  if (!parsed.ok) return null;
  const segments = dotPath
    .split(".")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (segments.length === 0) return null;
  let current: JsonValue = parsed.value;
  for (const seg of segments) {
    if (!isJsonRecord(current)) return null;
    const next: JsonValue | undefined = current[seg];
    if (next === undefined) return null;
    current = next;
  }
  if (!isString(current)) return null;
  const trimmed = current.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Read numeric secret length from handoff metadata safely without `typeof`. */
export function readHandoffMetaNumber(meta: JsonRecord, key: string): number {
  const val = meta[key];
  return isFiniteNumber(val) ? val : 0;
}

/** Read string field from handoff metadata safely without `typeof`. */
export function readHandoffMetaString(meta: JsonRecord, key: string): string {
  const val = meta[key];
  return isString(val) ? val : "";
}
