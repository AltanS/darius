/**
 * Bay-side Control Plane executor for approval-gated external writes.
 * Approval-gated credentials stay strictly on Bay and are never sent to workers.
 * Enforces human approval status, single-use replay protection, run attempt binding,
 * expiry, exact canonical payload SHA-256 verification, domain allowlists, SSRF blocks,
 * and manual redirect loops that recompute auth headers on every hop.
 */

import { timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { errorMessage } from "../../runtime.ts";
import { computeApprovalPayloadHash } from "./causal-kernel.ts";
import type { ApprovalRecord } from "./store.ts";

export interface BayApprovalWriteRequest {
  readonly approvalId: string;
  readonly workspaceId: string;
  readonly runId: string;
  readonly attempt: number;
  readonly capability: string;
  readonly method: string;
  readonly url: string;
  readonly credentialLabel: string;
  readonly contentType: string;
  readonly finalPayloadBytes: Uint8Array | string;
  readonly sourceEventIds: readonly string[];
  readonly expiresAt: string;
}

export interface CredentialHeaderEntry {
  readonly name: string;
  readonly value: string;
}

export type CredentialHeaderMap = { readonly [name: string]: string };

export interface CredentialResolveInput {
  readonly credentialLabel: string;
  readonly workspaceId: string;
  readonly targetUrl: URL;
  readonly targetHost: string;
}

export type CredentialHeaderResolver = (
  input: CredentialResolveInput,
) =>
  | Promise<readonly CredentialHeaderEntry[] | CredentialHeaderMap>
  | readonly CredentialHeaderEntry[]
  | CredentialHeaderMap;

export type BayFetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ExecuteApprovedWriteOnBayOptions {
  readonly request: BayApprovalWriteRequest;
  readonly approvalRecord: ApprovalRecord;
  readonly currentRunAttempt: number;
  readonly expectedPayloadSha256: string;
  readonly resolveCredentialHeaders: CredentialHeaderResolver;
  readonly fetchFn?: BayFetchFn;
  readonly allowedDomains: readonly string[];
  readonly nowMs?: number;
  readonly consumedApprovals?: Set<string>;
  readonly resolveHostIps?: (hostname: string) => Promise<readonly string[]>;
  readonly maxRedirects?: number;
}

export type BayApprovedWriteResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly responsePreview: string;
      readonly payloadSha256: string;
      readonly sourceEventIds: readonly string[];
      readonly redirectCount: number;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

const DEFAULT_MAX_REDIRECTS = 5;
const MAX_PREVIEW_CHARS = 2048;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/iu;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
const ALLOWED_WRITE_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "GET",
  "HEAD",
]);

const defaultConsumedApprovals = new Set<string>();

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return true;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / tailnet)
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function parseIpv4Dotted(host: string): readonly [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    nums.push(value);
  }
  const a = nums[0];
  const b = nums[1];
  const c = nums[2];
  const d = nums[3];
  if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
  return [a, b, c, d];
}

function parseMappedIpv6ToIpv4(host: string): readonly [number, number, number, number] | null {
  if (!host.startsWith("::ffff:")) return null;
  const tail = host.slice("::ffff:".length);
  const dotted = parseIpv4Dotted(tail);
  if (dotted !== null) return dotted;
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/iu.exec(tail);
  if (hexMatch === null) return null;
  const high = Number.parseInt(hexMatch[1] ?? "", 16);
  const low = Number.parseInt(hexMatch[2] ?? "", 16);
  if (Number.isNaN(high) || Number.isNaN(low)) return null;
  return [(high >> 8) & 0xff, high & 0xff, (low >> 8) & 0xff, low & 0xff];
}

/** Return true if a hostname or IP literal targets loopback, private, tailnet, or metadata space. */
export function isPrivateOrMetadataIpOrHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  if (host.length === 0) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "metadata.google.internal" ||
    host === "metadata.internal" ||
    host === "instance-data"
  ) {
    return true;
  }

  const ipv4 = parseIpv4Dotted(host);
  if (ipv4 !== null) {
    return isPrivateIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }

  const mapped = parseMappedIpv6ToIpv4(host);
  if (mapped !== null) {
    return isPrivateIpv4Octets(mapped[0], mapped[1], mapped[2], mapped[3]);
  }

  if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:0" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }

  if (host.includes(":")) {
    const firstHextet = host.split(":")[0] ?? "";
    const parsedHextet = firstHextet.length > 0 ? Number.parseInt(firstHextet, 16) : 0;
    if (Number.isNaN(parsedHextet)) return true;
    // fc00::/7 ULA (includes fd00::/8 tailnet IPv6)
    if ((parsedHextet & 0xfe00) === 0xfc00) return true;
    // fe80::/10 link-local
    if ((parsedHextet & 0xffc0) === 0xfe80) return true;
    // ff00::/8 multicast
    if ((parsedHextet & 0xff00) === 0xff00) return true;
    // ::/96 deprecated IPv4-compatible
    if (host.startsWith("::") && host.includes(".")) return true;
  }

  return false;
}

/** Check whether `hostname` matches an exact domain or wildcard `*.example.com` rule. */
export function hostMatchesAllowedDomain(hostname: string, allowedDomain: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/u, "");
  const rule = allowedDomain.trim().toLowerCase().replace(/\.$/u, "");
  if (host.length === 0 || rule.length === 0) return false;
  if (rule.startsWith("*.")) {
    const suffix = rule.slice(1);
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return host === rule;
}

function validateTargetUrl(
  rawUrl: string,
  allowedDomains: readonly string[],
): { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly status: 400 | 403; readonly error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, status: 400, error: "invalid target URL" };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, status: 403, error: `disallowed protocol '${parsed.protocol}' (https required)` };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { ok: false, status: 403, error: "embedded URL credentials are not allowed" };
  }

  if (isPrivateOrMetadataIpOrHost(parsed.hostname)) {
    return { ok: false, status: 403, error: `blocked private or metadata target: ${parsed.hostname}` };
  }

  if (allowedDomains.length === 0) {
    return { ok: false, status: 403, error: "allowedDomains is empty (fail-closed)" };
  }

  const matched = allowedDomains.some((domain) => hostMatchesAllowedDomain(parsed.hostname, domain));
  if (!matched) {
    return { ok: false, status: 403, error: `host '${parsed.hostname}' is not in allowedDomains` };
  }

  return { ok: true, url: parsed };
}

async function verifyResolvedIps(
  hostname: string,
  opts: {
    readonly resolveHostIps?: (hostname: string) => Promise<readonly string[]>;
    readonly useDefaultDns: boolean;
  },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  const cleanHost = hostname.trim().replace(/^\[|\]$/gu, "");
  if (isIP(cleanHost) !== 0) {
    if (isPrivateOrMetadataIpOrHost(cleanHost)) {
      return { ok: false, error: `blocked private or metadata IP target: ${cleanHost}` };
    }
    return { ok: true };
  }

  if (opts.resolveHostIps !== undefined) {
    const ips = await opts.resolveHostIps(cleanHost);
    if (ips.length === 0) {
      return { ok: false, error: `DNS lookup returned no addresses for '${cleanHost}'` };
    }
    for (const ip of ips) {
      if (isPrivateOrMetadataIpOrHost(ip)) {
        return { ok: false, error: `DNS resolved '${cleanHost}' to private or metadata IP '${ip}'` };
      }
    }
    return { ok: true };
  }

  if (opts.useDefaultDns) {
    const records = await lookup(cleanHost, { all: true });
    if (records.length === 0) {
      return { ok: false, error: `DNS lookup returned no addresses for '${cleanHost}'` };
    }
    for (const record of records) {
      if (isPrivateOrMetadataIpOrHost(record.address)) {
        return {
          ok: false,
          error: `DNS resolved '${cleanHost}' to private or metadata IP '${record.address}'`,
        };
      }
    }
  }

  return { ok: true };
}

function hashesEqual(computedHex: string, expectedHex: string): boolean {
  if (!SHA256_HEX_REGEX.test(computedHex) || !SHA256_HEX_REGEX.test(expectedHex)) {
    return false;
  }
  const a = Buffer.from(computedHex.toLowerCase(), "hex");
  const b = Buffer.from(expectedHex.toLowerCase(), "hex");
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

function applyResolvedHeaders(
  headers: Headers,
  resolved: readonly CredentialHeaderEntry[] | CredentialHeaderMap,
): void {
  if (Array.isArray(resolved)) {
    for (const entry of resolved) {
      if (entry.name.trim().length > 0) {
        headers.set(entry.name, entry.value);
      }
    }
    return;
  }
  for (const [name, value] of Object.entries(resolved)) {
    if (name.trim().length > 0) {
      headers.set(name, value);
    }
  }
}

function toPayloadBytes(payload: Uint8Array | string): Uint8Array<ArrayBuffer> {
  if (payload instanceof Uint8Array) {
    const out = new Uint8Array(payload.byteLength);
    out.set(payload);
    return out;
  }
  return new TextEncoder().encode(payload);
}

/**
 * Execute an approval-gated external write strictly on the Bay Control Plane.
 * Fails closed on unapproved records, replay, wrong run attempt, expiry, payload hash
 * mismatch, disallowed domain, SSRF private/metadata target, or excessive redirects.
 */
export async function executeApprovedWriteOnBay(
  opts: ExecuteApprovedWriteOnBayOptions,
): Promise<BayApprovedWriteResult> {
  const { request, approvalRecord } = opts;

  if (approvalRecord.status !== "approved") {
    return {
      ok: false,
      status: 403,
      error: `approval '${request.approvalId}' is not approved (status=${approvalRecord.status})`,
    };
  }

  if (approvalRecord.consumedAt !== undefined && approvalRecord.consumedAt !== null) {
    return {
      ok: false,
      status: 409,
      error: `approval '${request.approvalId}' was already consumed (single-use replay rejected)`,
    };
  }

  if (
    approvalRecord.id !== request.approvalId ||
    approvalRecord.workspaceId !== request.workspaceId ||
    approvalRecord.runId !== request.runId ||
    approvalRecord.capability !== request.capability
  ) {
    return {
      ok: false,
      status: 403,
      error: "approval record does not match request workspace, run, capability, or id",
    };
  }

  if (
    !Number.isInteger(opts.currentRunAttempt) ||
    !Number.isInteger(request.attempt) ||
    opts.currentRunAttempt !== request.attempt
  ) {
    return {
      ok: false,
      status: 409,
      error: `run attempt mismatch (expected ${String(request.attempt)}, current ${String(opts.currentRunAttempt)})`,
    };
  }

  const expiresMs = Date.parse(request.expiresAt);
  if (Number.isNaN(expiresMs)) {
    return { ok: false, status: 400, error: "invalid request.expiresAt timestamp" };
  }
  const nowMs = opts.nowMs ?? Date.now();
  if (nowMs > expiresMs) {
    return { ok: false, status: 410, error: `approval '${request.approvalId}' has expired` };
  }

  const initialMethod = request.method.trim().toUpperCase();
  if (!ALLOWED_WRITE_METHODS.has(initialMethod)) {
    return { ok: false, status: 400, error: `unsupported HTTP method '${request.method}'` };
  }

  const computedHash = computeApprovalPayloadHash({
    capability: request.capability,
    method: initialMethod,
    url: request.url,
    credentialLabel: request.credentialLabel,
    finalPayloadBytes: request.finalPayloadBytes,
    attempt: request.attempt,
    expiresAt: request.expiresAt,
  });

  if (!hashesEqual(computedHash, opts.expectedPayloadSha256)) {
    return {
      ok: false,
      status: 403,
      error: "approval payload SHA-256 mismatch (request tampered or stale)",
    };
  }

  const initialUrlCheck = validateTargetUrl(request.url, opts.allowedDomains);
  if (!initialUrlCheck.ok) {
    return { ok: false, status: initialUrlCheck.status, error: initialUrlCheck.error };
  }

  // Atomic single-use check-and-consume synchronously before any async I/O.
  const consumed = opts.consumedApprovals ?? defaultConsumedApprovals;
  if (consumed.has(request.approvalId)) {
    return {
      ok: false,
      status: 409,
      error: `approval '${request.approvalId}' was already consumed (single-use replay rejected)`,
    };
  }
  consumed.add(request.approvalId);

  const maxRedirects = Math.min(opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS, DEFAULT_MAX_REDIRECTS);
  const fetchImpl: BayFetchFn = opts.fetchFn ?? fetch;
  const useDefaultDns = opts.fetchFn === undefined;

  const initialOrigin = initialUrlCheck.url.origin;
  let currentUrl = initialUrlCheck.url;
  let currentMethod = initialMethod;
  let currentBody: Uint8Array<ArrayBuffer> | undefined =
    currentMethod === "GET" || currentMethod === "HEAD"
      ? undefined
      : toPayloadBytes(request.finalPayloadBytes);
  let redirectCount = 0;

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const dnsCheck = await verifyResolvedIps(currentUrl.hostname, {
        resolveHostIps: opts.resolveHostIps,
        useDefaultDns,
      });
      if (!dnsCheck.ok) {
        return { ok: false, status: 403, error: dnsCheck.error };
      }

      // Fresh headers on every hop; never attach credentials on cross-origin redirect hops.
      const headers = new Headers();
      if (currentBody !== undefined && request.contentType.trim().length > 0) {
        headers.set("content-type", request.contentType);
      }
      if (currentUrl.origin === initialOrigin) {
        const resolvedAuth = await opts.resolveCredentialHeaders({
          credentialLabel: request.credentialLabel,
          workspaceId: request.workspaceId,
          targetUrl: currentUrl,
          targetHost: currentUrl.hostname,
        });
        applyResolvedHeaders(headers, resolvedAuth);
      }

      const response = await fetchImpl(currentUrl, {
        method: currentMethod,
        headers,
        body: currentBody,
        redirect: "manual",
      });

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get("location");
        if (location === null || location.trim().length === 0) {
          return {
            ok: false,
            status: 502,
            error: `upstream returned redirect ${String(response.status)} without Location header`,
          };
        }
        redirectCount += 1;
        if (redirectCount > maxRedirects) {
          return {
            ok: false,
            status: 502,
            error: `redirect limit exceeded (max ${String(maxRedirects)} hops)`,
          };
        }

        let nextRawUrl: string;
        try {
          nextRawUrl = new URL(location, currentUrl).href;
        } catch {
          return { ok: false, status: 502, error: "upstream returned an invalid redirect URL" };
        }

        const nextUrlCheck = validateTargetUrl(nextRawUrl, opts.allowedDomains);
        if (!nextUrlCheck.ok) {
          return {
            ok: false,
            status: nextUrlCheck.status,
            error: `redirect target blocked: ${nextUrlCheck.error}`,
          };
        }

        currentUrl = nextUrlCheck.url;
        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && currentMethod === "POST")
        ) {
          currentMethod = "GET";
          currentBody = undefined;
        }
        continue;
      }

      const rawText = await response.text();
      const responsePreview =
        rawText.length > MAX_PREVIEW_CHARS ? `${rawText.slice(0, MAX_PREVIEW_CHARS)}...` : rawText;

      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          status: response.status,
          error: `upstream write failed with status ${String(response.status)}: ${responsePreview}`,
        };
      }

      return {
        ok: true,
        status: response.status,
        responsePreview,
        payloadSha256: computedHash,
        sourceEventIds: [...request.sourceEventIds],
        redirectCount,
      };
    }

    return {
      ok: false,
      status: 502,
      error: `redirect limit exceeded (max ${String(maxRedirects)} hops)`,
    };
  } catch (cause) {
    return {
      ok: false,
      status: 502,
      error: `Bay write execution failed: ${errorMessage(cause)}`,
    };
  }
}
