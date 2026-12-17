/**
 * Worker-side `http_fetch` executor with HTTP Cassette recording and offline replay.
 * Enforces sealed-taint exact URL allowlists, fork-shared read caches, strict offline
 * replay with fail-closed 599 misses, and manual-redirect capability policy checks.
 * Cassettes store raw response bodies without claiming body scrubbing. Bay encrypts
 * cassettes at rest.
 */

import { createHash } from "node:crypto";

import type { ParseResult } from "../contracts/json.ts";
import { err, isFiniteNumber, isJsonRecord, isString, ok, parseJsonRecord } from "../contracts/json.ts";
import type { CapabilityProxyRule } from "../contracts/sandbox.ts";
import {
  executeProxyFetch,
  findMatchingProxyRule,
  type ProxyHeaderResolver,
  type ProxyHopCheckDecision,
  type ProxyHopCheckInput,
} from "./capability-proxy.ts";

export type HttpFetchMode = "live_record" | "strict_replay" | "fork_shared";

export interface CassetteEntry {
  readonly key: string;
  readonly ordinal: number;
  readonly method: string;
  readonly url: string;
  readonly accept: string;
  readonly contentType: string;
  readonly requestBodySha256: string;
  readonly keyLabel: string | null;
  readonly status: number;
  readonly responseContentType: string | null;
  readonly responseBodyBase64: string;
  readonly recordedAt: string;
}

export interface HttpCassette {
  readonly version: 1;
  readonly entries: readonly CassetteEntry[];
}

export interface CassetteKeyInput {
  readonly method: string;
  readonly url: string;
  readonly accept: string;
  readonly contentType: string;
  readonly bodyBytes: Uint8Array;
  readonly keyLabel: string | null;
  readonly ordinal: number;
}

export interface SealInput {
  readonly fixedAllowedUrls: readonly string[];
}

export interface HttpFetchRequest {
  readonly method: string;
  readonly url: string;
  readonly accept?: string;
  readonly contentType?: string;
  readonly body?: string | Uint8Array;
}

export interface HttpFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly contentType: string | null;
  readonly bodyBytes: Uint8Array;
  readonly bodyText: string;
  readonly fromCassette: boolean;
  readonly fromForkCache: boolean;
  readonly error?: string;
}

export interface HttpFetchClientOptions {
  readonly mode: HttpFetchMode;
  readonly readsUntrustedExternal: boolean;
  readonly proxyRules: readonly CapabilityProxyRule[];
  readonly resolveAuthHeaders?: ProxyHeaderResolver;
  readonly sealed?: boolean;
  readonly fixedAllowedUrls?: readonly string[];
  readonly initialCassette?: HttpCassette;
  readonly sharedForkCache?: Map<string, CassetteEntry>;
  readonly fetchFn?: typeof fetch;
  readonly lookupHostIps?: (hostname: string) => Promise<readonly string[]>;
  readonly allowLoopbackForTest?: boolean;
}

const WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function encodeBodyBytes(body: string | Uint8Array | undefined): Uint8Array {
  if (body === undefined) return new Uint8Array(0);
  if (body instanceof Uint8Array) return body;
  return TEXT_ENCODER.encode(body);
}

function computeBaseKey(opts: {
  readonly method: string;
  readonly url: string;
  readonly accept: string;
  readonly contentType: string;
  readonly requestBodySha256: string;
  readonly keyLabel: string | null;
}): string {
  return sha256Text(
    JSON.stringify([
      opts.method.trim().toUpperCase(),
      opts.url,
      opts.accept,
      opts.contentType,
      opts.requestBodySha256,
      opts.keyLabel,
    ]),
  );
}

/** Compute the deterministic SHA-256 hex cassette lookup key for one request ordinal. */
export function computeCassetteKey(input: CassetteKeyInput): string {
  const requestBodySha256 = sha256Bytes(input.bodyBytes);
  return sha256Text(
    JSON.stringify([
      input.method.trim().toUpperCase(),
      input.url,
      input.accept,
      input.contentType,
      requestBodySha256,
      input.keyLabel,
      input.ordinal,
    ]),
  );
}

/** Serialize an `HttpCassette` to JSON for encrypted storage on Bay or offline thaw. */
export function serializeCassette(cassette: HttpCassette): string {
  return JSON.stringify(cassette, null, 2);
}

/** Parse and validate a serialized `HttpCassette` JSON document. */
export function parseCassette(raw: string): ParseResult<HttpCassette> {
  const parsed = parseJsonRecord(raw);
  if (!parsed.ok) return parsed;
  const record = parsed.value;
  if (record.version !== 1) {
    return err("cassette version must be 1");
  }
  if (!Array.isArray(record.entries)) {
    return err("cassette entries must be an array");
  }

  const entries: CassetteEntry[] = [];
  for (let idx = 0; idx < record.entries.length; idx += 1) {
    const item = record.entries[idx];
    if (!isJsonRecord(item)) {
      return err(`cassette entry at index ${String(idx)} must be an object`);
    }
    if (!isString(item.key) || item.key.length === 0) {
      return err(`cassette entry ${String(idx)} missing non-empty key`);
    }
    if (!isFiniteNumber(item.ordinal) || !Number.isInteger(item.ordinal) || item.ordinal < 0) {
      return err(`cassette entry ${String(idx)} ordinal must be a non-negative integer`);
    }
    if (!isString(item.method) || item.method.length === 0) {
      return err(`cassette entry ${String(idx)} missing method`);
    }
    if (!isString(item.url) || item.url.length === 0) {
      return err(`cassette entry ${String(idx)} missing url`);
    }
    if (!isString(item.accept)) {
      return err(`cassette entry ${String(idx)} accept must be a string`);
    }
    if (!isString(item.contentType)) {
      return err(`cassette entry ${String(idx)} contentType must be a string`);
    }
    if (!isString(item.requestBodySha256)) {
      return err(`cassette entry ${String(idx)} requestBodySha256 must be a string`);
    }
    if (item.keyLabel !== null && !isString(item.keyLabel)) {
      return err(`cassette entry ${String(idx)} keyLabel must be a string or null`);
    }
    if (!isFiniteNumber(item.status) || !Number.isInteger(item.status) || item.status < 100 || item.status > 599) {
      return err(`cassette entry ${String(idx)} status must be an integer HTTP status code`);
    }
    if (item.responseContentType !== null && !isString(item.responseContentType)) {
      return err(`cassette entry ${String(idx)} responseContentType must be a string or null`);
    }
    if (!isString(item.responseBodyBase64)) {
      return err(`cassette entry ${String(idx)} responseBodyBase64 must be a string`);
    }
    if (!isString(item.recordedAt)) {
      return err(`cassette entry ${String(idx)} recordedAt must be a string`);
    }

    entries.push({
      key: item.key,
      ordinal: item.ordinal,
      method: item.method,
      url: item.url,
      accept: item.accept,
      contentType: item.contentType,
      requestBodySha256: item.requestBodySha256,
      keyLabel: item.keyLabel,
      status: item.status,
      responseContentType: item.responseContentType,
      responseBodyBase64: item.responseBodyBase64,
      recordedAt: item.recordedAt,
    });
  }

  return ok({ version: 1, entries });
}

function errorResponse(status: number, error: string): HttpFetchResponse {
  return {
    ok: false,
    status,
    contentType: null,
    bodyBytes: new Uint8Array(0),
    bodyText: "",
    fromCassette: false,
    fromForkCache: false,
    error,
  };
}

function responseFromEntry(
  entry: CassetteEntry,
  source: { readonly fromCassette: boolean; readonly fromForkCache: boolean },
): HttpFetchResponse {
  const bodyBytes = new Uint8Array(Buffer.from(entry.responseBodyBase64, "base64"));
  return {
    ok: entry.status >= 200 && entry.status < 300,
    status: entry.status,
    contentType: entry.responseContentType,
    bodyBytes,
    bodyText: TEXT_DECODER.decode(bodyBytes),
    fromCassette: source.fromCassette,
    fromForkCache: source.fromForkCache,
  };
}

/**
 * Worker-side `http_fetch` executor supporting live recording, strict offline replay,
 * sibling fork-shared read caching, and monotonic taint sealing.
 */
export class HttpFetchClient {
  readonly #mode: HttpFetchMode;
  readonly #readsUntrustedExternal: boolean;
  readonly #proxyRules: readonly CapabilityProxyRule[];
  readonly #resolveAuthHeaders: ProxyHeaderResolver | undefined;
  readonly #fetchFn: typeof fetch | undefined;
  readonly #lookupHostIps: ((hostname: string) => Promise<readonly string[]>) | undefined;
  readonly #allowLoopbackForTest: boolean | undefined;
  readonly #sharedForkCache: Map<string, CassetteEntry>;
  readonly #cassetteByKey: Map<string, CassetteEntry>;
  readonly #ordinalCounts: Map<string, number>;
  readonly #recordedEntries: CassetteEntry[];
  #sealed: boolean;
  #fixedAllowedUrls: Set<string>;

  constructor(options: HttpFetchClientOptions) {
    this.#mode = options.mode;
    this.#readsUntrustedExternal = options.readsUntrustedExternal;
    this.#proxyRules = [...options.proxyRules];
    this.#resolveAuthHeaders = options.resolveAuthHeaders;
    this.#fetchFn = options.fetchFn;
    this.#lookupHostIps = options.lookupHostIps;
    this.#allowLoopbackForTest = options.allowLoopbackForTest;
    this.#sharedForkCache = options.sharedForkCache ?? new Map<string, CassetteEntry>();
    this.#cassetteByKey = new Map<string, CassetteEntry>();
    this.#ordinalCounts = new Map<string, number>();
    this.#recordedEntries = [];
    this.#sealed = options.sealed === true;
    this.#fixedAllowedUrls = new Set(options.fixedAllowedUrls ?? []);

    if (options.initialCassette !== undefined) {
      for (const entry of options.initialCassette.entries) {
        this.#cassetteByKey.set(entry.key, entry);
        this.#recordedEntries.push(entry);
        if (options.mode === "live_record") {
          const baseKey = computeBaseKey({
            method: entry.method,
            url: entry.url,
            accept: entry.accept,
            contentType: entry.contentType,
            requestBodySha256: entry.requestBodySha256,
            keyLabel: entry.keyLabel,
          });
          const existing = this.#ordinalCounts.get(baseKey) ?? 0;
          if (entry.ordinal + 1 > existing) {
            this.#ordinalCounts.set(baseKey, entry.ordinal + 1);
          }
        }
      }
    }
  }

  /** Monotonically seal this executor when Bay sends `taint.sealed` or external taint arrives. */
  seal(input: SealInput): void {
    if (!this.#sealed) {
      this.#sealed = true;
      this.#fixedAllowedUrls = new Set(input.fixedAllowedUrls);
      return;
    }
    const incoming = new Set(input.fixedAllowedUrls);
    const narrowed = new Set<string>();
    for (const existing of this.#fixedAllowedUrls) {
      if (incoming.has(existing)) {
        narrowed.add(existing);
      }
    }
    this.#fixedAllowedUrls = narrowed;
  }

  isSealed(): boolean {
    return this.#sealed;
  }

  fixedAllowedUrls(): readonly string[] {
    return [...this.#fixedAllowedUrls];
  }

  getCassette(): HttpCassette {
    return {
      version: 1,
      entries: [...this.#recordedEntries],
    };
  }

  #checkSealedPolicy(method: string, rawUrl: string, normalizedUrl?: string): ProxyHopCheckDecision {
    if (!this.#sealed) return { allowed: true };
    if (WRITE_METHODS.has(method)) {
      return { allowed: false, status: 403, reason: `sealed session blocks mutating HTTP method ${method}` };
    }
    const exactRaw = this.#fixedAllowedUrls.has(rawUrl);
    const exactNormalized = normalizedUrl !== undefined && this.#fixedAllowedUrls.has(normalizedUrl);
    if (!exactRaw && !exactNormalized) {
      return {
        allowed: false,
        status: 403,
        reason: `sealed session blocks URL outside fixedAllowedUrls: ${rawUrl}`,
      };
    }
    return { allowed: true };
  }

  #validateHop(hop: ProxyHopCheckInput): ProxyHopCheckDecision {
    return this.#checkSealedPolicy(hop.method, hop.rawUrl, hop.url);
  }

  async execute(req: HttpFetchRequest): Promise<HttpFetchResponse> {
    const method = req.method.trim().toUpperCase();
    const url = req.url.trim();
    const accept = req.accept ?? "";
    const contentType = req.contentType ?? "";
    const bodyBytes = encodeBodyBytes(req.body);
    const requestBodySha256 = sha256Bytes(bodyBytes);

    const sealedCheck = this.#checkSealedPolicy(method, url);
    if (!sealedCheck.allowed) {
      return errorResponse(sealedCheck.status, sealedCheck.reason);
    }

    if (this.#mode === "strict_replay") {
      return this.#executeStrictReplay({ method, url, accept, contentType, bodyBytes, requestBodySha256 });
    }

    if (this.#mode === "fork_shared") {
      return this.#executeForkShared({ method, url, accept, contentType, bodyBytes, requestBodySha256, hasBody: req.body !== undefined });
    }

    return this.#executeLiveRecord({ method, url, accept, contentType, bodyBytes, requestBodySha256, hasBody: req.body !== undefined });
  }

  #executeStrictReplay(ctx: {
    readonly method: string;
    readonly url: string;
    readonly accept: string;
    readonly contentType: string;
    readonly bodyBytes: Uint8Array;
    readonly requestBodySha256: string;
  }): HttpFetchResponse {
    const matchedRule = findMatchingProxyRule(ctx.url, this.#proxyRules);
    const keyLabel = matchedRule?.keyLabel ?? null;
    const baseKey = computeBaseKey({
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      requestBodySha256: ctx.requestBodySha256,
      keyLabel,
    });
    const ordinal = this.#ordinalCounts.get(baseKey) ?? 0;
    const key = computeCassetteKey({
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      bodyBytes: ctx.bodyBytes,
      keyLabel,
      ordinal,
    });
    const entry = this.#cassetteByKey.get(key);
    if (entry === undefined) {
      return errorResponse(599, "cassette miss in strict_replay mode");
    }
    this.#ordinalCounts.set(baseKey, ordinal + 1);
    return responseFromEntry(entry, { fromCassette: true, fromForkCache: false });
  }

  async #executeForkShared(ctx: {
    readonly method: string;
    readonly url: string;
    readonly accept: string;
    readonly contentType: string;
    readonly bodyBytes: Uint8Array;
    readonly requestBodySha256: string;
    readonly hasBody: boolean;
  }): Promise<HttpFetchResponse> {
    if (WRITE_METHODS.has(ctx.method) || (ctx.method !== "GET" && ctx.method !== "HEAD")) {
      return errorResponse(403, `mutating HTTP method ${ctx.method} is blocked in fork_shared mode`);
    }

    const matchedRule = findMatchingProxyRule(ctx.url, this.#proxyRules);
    const keyLabel = matchedRule?.keyLabel ?? null;
    const baseKey = computeBaseKey({
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      requestBodySha256: ctx.requestBodySha256,
      keyLabel,
    });
    const ordinal = this.#ordinalCounts.get(baseKey) ?? 0;
    const key = computeCassetteKey({
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      bodyBytes: ctx.bodyBytes,
      keyLabel,
      ordinal,
    });

    const cassetteHit = this.#cassetteByKey.get(key);
    if (cassetteHit !== undefined) {
      this.#ordinalCounts.set(baseKey, ordinal + 1);
      return responseFromEntry(cassetteHit, { fromCassette: true, fromForkCache: false });
    }

    const sharedHit = this.#sharedForkCache.get(key);
    if (sharedHit !== undefined) {
      this.#ordinalCounts.set(baseKey, ordinal + 1);
      this.#recordedEntries.push(sharedHit);
      return responseFromEntry(sharedHit, { fromCassette: false, fromForkCache: true });
    }

    const live = await executeProxyFetch({
      targetUrl: ctx.url,
      method: ctx.method,
      accept: ctx.accept.length > 0 ? ctx.accept : undefined,
      contentType: ctx.contentType.length > 0 ? ctx.contentType : undefined,
      body: ctx.hasBody ? ctx.bodyBytes : undefined,
      readsUntrustedExternal: this.#readsUntrustedExternal,
      proxyRules: this.#proxyRules,
      resolveAuthHeaders: this.#resolveAuthHeaders,
      allowLoopbackForTest: this.#allowLoopbackForTest,
      fetchFn: this.#fetchFn,
      lookupHostIps: this.#lookupHostIps,
      validateHop: (hop) => this.#validateHop(hop),
    });

    if (!live.ok) {
      return errorResponse(live.status, live.error);
    }

    const effectiveKeyLabel = live.initialRule.keyLabel ?? null;
    const effectiveKey = computeCassetteKey({
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      bodyBytes: ctx.bodyBytes,
      keyLabel: effectiveKeyLabel,
      ordinal,
    });

    const entry: CassetteEntry = {
      key: effectiveKey,
      ordinal,
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      requestBodySha256: ctx.requestBodySha256,
      keyLabel: effectiveKeyLabel,
      status: live.status,
      responseContentType: live.contentType,
      responseBodyBase64: Buffer.from(live.body).toString("base64"),
      recordedAt: new Date().toISOString(),
    };

    this.#ordinalCounts.set(baseKey, ordinal + 1);
    this.#sharedForkCache.set(effectiveKey, entry);
    this.#recordedEntries.push(entry);

    return {
      ok: live.status >= 200 && live.status < 300,
      status: live.status,
      contentType: live.contentType,
      bodyBytes: live.body,
      bodyText: TEXT_DECODER.decode(live.body),
      fromCassette: false,
      fromForkCache: false,
    };
  }

  async #executeLiveRecord(ctx: {
    readonly method: string;
    readonly url: string;
    readonly accept: string;
    readonly contentType: string;
    readonly bodyBytes: Uint8Array;
    readonly requestBodySha256: string;
    readonly hasBody: boolean;
  }): Promise<HttpFetchResponse> {
    const live = await executeProxyFetch({
      targetUrl: ctx.url,
      method: ctx.method,
      accept: ctx.accept.length > 0 ? ctx.accept : undefined,
      contentType: ctx.contentType.length > 0 ? ctx.contentType : undefined,
      body: ctx.hasBody ? ctx.bodyBytes : undefined,
      readsUntrustedExternal: this.#readsUntrustedExternal,
      proxyRules: this.#proxyRules,
      resolveAuthHeaders: this.#resolveAuthHeaders,
      allowLoopbackForTest: this.#allowLoopbackForTest,
      fetchFn: this.#fetchFn,
      lookupHostIps: this.#lookupHostIps,
      validateHop: (hop) => this.#validateHop(hop),
    });

    if (!live.ok) {
      return errorResponse(live.status, live.error);
    }

    const keyLabel = live.initialRule.keyLabel ?? null;
    const baseKey = computeBaseKey({
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      requestBodySha256: ctx.requestBodySha256,
      keyLabel,
    });
    const ordinal = this.#ordinalCounts.get(baseKey) ?? 0;
    const key = computeCassetteKey({
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      bodyBytes: ctx.bodyBytes,
      keyLabel,
      ordinal,
    });

    const entry: CassetteEntry = {
      key,
      ordinal,
      method: ctx.method,
      url: ctx.url,
      accept: ctx.accept,
      contentType: ctx.contentType,
      requestBodySha256: ctx.requestBodySha256,
      keyLabel,
      status: live.status,
      responseContentType: live.contentType,
      responseBodyBase64: Buffer.from(live.body).toString("base64"),
      recordedAt: new Date().toISOString(),
    };

    this.#ordinalCounts.set(baseKey, ordinal + 1);
    this.#recordedEntries.push(entry);

    return {
      ok: live.status >= 200 && live.status < 300,
      status: live.status,
      contentType: live.contentType,
      bodyBytes: live.body,
      bodyText: TEXT_DECODER.decode(live.body),
      fromCassette: false,
      fromForkCache: false,
    };
  }
}

/** Create an `HttpFetchClient` instance for worker-side `http_fetch` execution. */
export function createHttpFetchExecutor(options: HttpFetchClientOptions): HttpFetchClient {
  return new HttpFetchClient(options);
}
