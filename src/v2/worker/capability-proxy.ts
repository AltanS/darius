/**
 * Outside-the-sandbox HTTP Capability Proxy for darius v2 workers.
 * - Enforces domain and HTTP method allowlists (`CapabilityProxyRule`).
 * - Blocks mutating methods unconditionally when `readsUntrustedExternal: true`.
 * - Blocks private, loopback, and metadata IPs (SSRF protection).
 * - Injects scoped auth headers strictly outside the sandbox so raw keys never enter it.
 */

import { lookup } from "node:dns/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP, type AddressInfo } from "node:net";
import { rmSync } from "node:fs";

import { isString } from "../contracts/json.ts";
import type { CapabilityProxyRule } from "../contracts/sandbox.ts";
import { errorMessage } from "../../runtime.ts";

export interface ProxyHeaderEntry {
  readonly name: string;
  readonly value: string;
}

export type ProxyHeaderResolver = (keyLabel: string) => readonly ProxyHeaderEntry[];

export interface CapabilityProxyConfig {
  readonly socketPath?: string;
  readonly listenHost?: string;
  readonly listenPort?: number;
  readonly readsUntrustedExternal: boolean;
  readonly proxyRules: readonly CapabilityProxyRule[];
  readonly resolveAuthHeaders?: ProxyHeaderResolver;
  readonly allowLoopbackForTest?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly lookupHostIps?: (hostname: string) => Promise<readonly string[]>;
}

export interface ProxyEvalInput {
  readonly targetUrl: string;
  readonly method: string;
  readonly readsUntrustedExternal: boolean;
  readonly proxyRules: readonly CapabilityProxyRule[];
  readonly allowLoopbackForTest?: boolean;
}

export type ProxyDecision =
  | { readonly allowed: true; readonly matchedRule: CapabilityProxyRule; readonly parsedUrl: URL }
  | { readonly allowed: false; readonly status: 400 | 403; readonly reason: string };

export interface ProxyHopCheckInput {
  readonly rawUrl: string;
  readonly url: string;
  readonly method: string;
  readonly matchedRule: CapabilityProxyRule;
  readonly hop: number;
}

export type ProxyHopCheckDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly status: 400 | 403; readonly reason: string };

export interface ProxyFetchInput {
  readonly targetUrl: string;
  readonly method: string;
  readonly accept?: string;
  readonly contentType?: string;
  readonly body?: Uint8Array;
  readonly readsUntrustedExternal: boolean;
  readonly proxyRules: readonly CapabilityProxyRule[];
  readonly resolveAuthHeaders?: ProxyHeaderResolver;
  readonly allowLoopbackForTest?: boolean;
  readonly fetchFn?: typeof fetch;
  readonly lookupHostIps?: (hostname: string) => Promise<readonly string[]>;
  readonly maxRedirects?: number;
  readonly validateHop?: (hop: ProxyHopCheckInput) => ProxyHopCheckDecision;
}

export type ProxyFetchResult =
  | {
      readonly ok: true;
      readonly status: number;
      readonly contentType: string | null;
      readonly body: Uint8Array;
      readonly finalUrl: string;
      readonly initialRule: CapabilityProxyRule;
      readonly matchedRule: CapabilityProxyRule;
      readonly redirectCount: number;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 502;
      readonly error: string;
    };

export interface ProxyStats {
  readonly allowedCount: number;
  readonly deniedCount: number;
  readonly bytesForwarded: number;
}

export interface RunningCapabilityProxy {
  readonly server: Server;
  readonly socketPath: string | null;
  readonly port: number | null;
  stats(): ProxyStats;
  close(): Promise<void>;
}

export const MAX_PROXY_REDIRECTS = 5;
const PROXY_FETCH_TIMEOUT_MS = 30_000;
const MAX_PROXY_RESPONSE_BYTES = 2 * 1024 * 1024;

const WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

function normalizeHost(hostname: string): string {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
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
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function parseIpv6GroupList(raw: string, allowTrailingIpv4: boolean): readonly number[] | null {
  if (raw.length === 0) return [];
  const tokens = raw.split(":");
  const out: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || token.length === 0) return null;
    if (token.includes(".")) {
      if (!allowTrailingIpv4 || i !== tokens.length - 1) return null;
      const ipv4 = parseIpv4Dotted(token);
      if (ipv4 === null) return null;
      out.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/u.test(token)) return null;
    out.push(Number.parseInt(token, 16));
  }
  return out;
}

function expandIpv6Hextets(host: string): readonly number[] | null {
  if (!host.includes(":") || host.includes("%")) return null;
  const halves = host.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    const groups = parseIpv6GroupList(halves[0] ?? "", true);
    if (groups === null || groups.length !== 8) return null;
    return groups;
  }
  const left = parseIpv6GroupList(halves[0] ?? "", false);
  const right = parseIpv6GroupList(halves[1] ?? "", true);
  if (left === null || right === null) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  const zeros: number[] = [];
  for (let i = 0; i < missing; i += 1) {
    zeros.push(0);
  }
  return [...left, ...zeros, ...right];
}

function hextetsToIpv4String(high: number, low: number): string {
  return `${String((high >> 8) & 0xff)}.${String(high & 0xff)}.${String((low >> 8) & 0xff)}.${String(low & 0xff)}`;
}

function isLoopbackHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  const ipv4 = parseIpv4Dotted(host);
  if (ipv4 !== null) return ipv4[0] === 127;
  if (host.includes(":")) {
    const hextets = expandIpv6Hextets(host);
    if (hextets !== null) {
      return (
        hextets[0] === 0 &&
        hextets[1] === 0 &&
        hextets[2] === 0 &&
        hextets[3] === 0 &&
        hextets[4] === 0 &&
        hextets[5] === 0 &&
        hextets[6] === 0 &&
        hextets[7] === 1
      );
    }
  }
  return false;
}

/** Return true if a hostname or IP literal targets loopback, private, CGNAT, or metadata space. */
export function isPrivateOrMetadataHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (host.length === 0) return true;
  if (isLoopbackHost(host)) return true;
  if (
    host === "metadata.google.internal" ||
    host === "metadata.internal" ||
    host === "instance-data" ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  const ipv4 = parseIpv4Dotted(host);
  if (ipv4 !== null) {
    return isPrivateIpv4Octets(ipv4[0], ipv4[1], ipv4[2], ipv4[3]);
  }

  if (host.includes(":")) {
    const hextets = expandIpv6Hextets(host);
    if (hextets === null) return true;
    const h0 = hextets[0] ?? 0;
    const h1 = hextets[1] ?? 0;
    const h2 = hextets[2] ?? 0;
    const h3 = hextets[3] ?? 0;
    const h4 = hextets[4] ?? 0;
    const h5 = hextets[5] ?? 0;
    const h6 = hextets[6] ?? 0;
    const h7 = hextets[7] ?? 0;

    // Unspecified (::) and loopback (::1)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0 && h6 === 0 && (h7 === 0 || h7 === 1)) {
      return true;
    }
    // IPv4-mapped (::ffff:0:0/96): recursively check mapped IPv4
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
      return isPrivateOrMetadataHost(hextetsToIpv4String(h6, h7));
    }
    // Deprecated IPv4-compatible (::/96)
    if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return true;
    }
    // NAT64 well-known prefix (64:ff9b::/96): recursively check embedded IPv4
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
      return isPrivateOrMetadataHost(hextetsToIpv4String(h6, h7));
    }
    // 6to4 (2002::/16): recursively check embedded IPv4
    if (h0 === 0x2002) {
      return isPrivateOrMetadataHost(hextetsToIpv4String(h1, h2));
    }
    // ULA fc00::/7 (fc00..fdff)
    if ((h0 & 0xfe00) === 0xfc00) return true;
    // Link-local fe80::/10 (fe80..febf)
    if ((h0 & 0xffc0) === 0xfe80) return true;
    // Multicast ff00::/8
    if ((h0 & 0xff00) === 0xff00) return true;
  }

  return false;
}

function hostMatchesDomain(hostname: string, ruleDomain: string): boolean {
  const h = normalizeHost(hostname);
  const r = normalizeHost(ruleDomain);
  if (h.length === 0 || r.length === 0) return false;
  if (r.startsWith("*.")) {
    const suffix = r.slice(1);
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  return h === r;
}

/** Find the first proxy rule whose domain matches `targetUrl`. */
export function findMatchingProxyRule(
  targetUrl: string,
  proxyRules: readonly CapabilityProxyRule[],
): CapabilityProxyRule | null {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return null;
  }
  for (const rule of proxyRules) {
    if (hostMatchesDomain(parsed.hostname, rule.domain)) return rule;
  }
  return null;
}

/** Pure policy evaluation for one outbound sandbox proxy request. */
export function evaluateProxyRequest(input: ProxyEvalInput): ProxyDecision {
  let parsed: URL;
  try {
    parsed = new URL(input.targetUrl);
  } catch {
    return { allowed: false, status: 400, reason: "invalid target URL" };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { allowed: false, status: 403, reason: `disallowed protocol: ${parsed.protocol}` };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return { allowed: false, status: 403, reason: "embedded URL credentials are not allowed" };
  }

  const method = input.method.toUpperCase();
  if (input.readsUntrustedExternal && WRITE_METHODS.has(method)) {
    return { allowed: false, status: 403, reason: `untrusted external input job cannot execute ${method}` };
  }

  const allowLoopback = input.allowLoopbackForTest === true && isLoopbackHost(parsed.hostname);
  if (isPrivateOrMetadataHost(parsed.hostname) && !allowLoopback) {
    return { allowed: false, status: 403, reason: `blocked private or metadata target: ${parsed.hostname}` };
  }

  for (const rule of input.proxyRules) {
    if (!hostMatchesDomain(parsed.hostname, rule.domain)) continue;
    const methodAllowed = rule.methods.some((allowed) => allowed === method);
    if (!methodAllowed) {
      return { allowed: false, status: 403, reason: `method ${method} not allowed for ${rule.domain}` };
    }
    return { allowed: true, matchedRule: rule, parsedUrl: parsed };
  }

  return { allowed: false, status: 403, reason: `host ${parsed.hostname} is not in proxy allowlist` };
}

function buildHopHeaders(opts: {
  readonly accept?: string;
  readonly contentType?: string;
  readonly matchedRule: CapabilityProxyRule;
  readonly resolveAuthHeaders?: ProxyHeaderResolver;
}): Headers {
  const headers = new Headers();
  if (opts.contentType !== undefined && opts.contentType.length > 0) {
    headers.set("content-type", opts.contentType);
  }
  if (opts.accept !== undefined && opts.accept.length > 0) {
    headers.set("accept", opts.accept);
  }
  if (opts.matchedRule.keyLabel !== undefined && opts.resolveAuthHeaders !== undefined) {
    for (const entry of opts.resolveAuthHeaders(opts.matchedRule.keyLabel)) {
      headers.set(entry.name, entry.value);
    }
  }
  return headers;
}

async function verifyHopDns(
  hostname: string,
  opts: {
    readonly allowLoopbackForTest?: boolean;
    readonly lookupHostIps?: (hostname: string) => Promise<readonly string[]>;
    readonly useDefaultDns: boolean;
  },
): Promise<{ readonly ok: true } | { readonly ok: false; readonly status: 403 | 502; readonly error: string }> {
  if (opts.allowLoopbackForTest === true) {
    return { ok: true };
  }
  const cleanHost = normalizeHost(hostname);
  if (isIP(cleanHost) !== 0) {
    return { ok: true };
  }
  if (opts.lookupHostIps === undefined && !opts.useDefaultDns) {
    return { ok: true };
  }

  let resolvedIps: readonly string[];
  try {
    if (opts.lookupHostIps !== undefined) {
      resolvedIps = await opts.lookupHostIps(cleanHost);
    } else {
      const records = await lookup(cleanHost, { all: true });
      resolvedIps = records.map((record) => record.address);
    }
  } catch (cause) {
    return { ok: false, status: 502, error: `DNS lookup failed for '${cleanHost}': ${errorMessage(cause)}` };
  }

  if (resolvedIps.length === 0) {
    return { ok: false, status: 403, error: `DNS lookup returned no addresses for '${cleanHost}'` };
  }
  for (const ip of resolvedIps) {
    if (isPrivateOrMetadataHost(ip)) {
      return {
        ok: false,
        status: 403,
        error: `DNS resolved '${cleanHost}' to private or metadata IP '${ip}'`,
      };
    }
  }
  return { ok: true };
}

/**
 * Execute one outbound HTTP request with manual redirect handling.
 * Re-evaluates allowlist, SSRF rules, DNS resolution, and per-host auth headers on every hop.
 */
export async function executeProxyFetch(input: ProxyFetchInput): Promise<ProxyFetchResult> {
  const maxRedirects = input.maxRedirects ?? MAX_PROXY_REDIRECTS;
  const fetchImpl = input.fetchFn ?? fetch;
  const useDefaultDns = input.fetchFn === undefined;

  let currentUrl = input.targetUrl;
  let currentMethod = input.method.trim().toUpperCase();
  let currentBody: Uint8Array | undefined =
    currentMethod === "GET" || currentMethod === "HEAD" ? undefined : input.body;
  let currentContentType: string | undefined =
    currentBody !== undefined && input.contentType !== undefined && input.contentType.length > 0
      ? input.contentType
      : undefined;
  let initialRule: CapabilityProxyRule | null = null;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const decision = evaluateProxyRequest({
      targetUrl: currentUrl,
      method: currentMethod,
      readsUntrustedExternal: input.readsUntrustedExternal,
      proxyRules: input.proxyRules,
      allowLoopbackForTest: input.allowLoopbackForTest,
    });
    if (!decision.allowed) {
      return { ok: false, status: decision.status, error: decision.reason };
    }

    const dnsCheck = await verifyHopDns(decision.parsedUrl.hostname, {
      allowLoopbackForTest: input.allowLoopbackForTest,
      lookupHostIps: input.lookupHostIps,
      useDefaultDns,
    });
    if (!dnsCheck.ok) {
      return { ok: false, status: dnsCheck.status, error: dnsCheck.error };
    }

    if (input.validateHop !== undefined) {
      const hopCheck = input.validateHop({
        rawUrl: currentUrl,
        url: decision.parsedUrl.toString(),
        method: currentMethod,
        matchedRule: decision.matchedRule,
        hop,
      });
      if (!hopCheck.allowed) {
        return { ok: false, status: hopCheck.status, error: hopCheck.reason };
      }
    }

    if (initialRule === null) {
      initialRule = decision.matchedRule;
    }

    const forwardHeaders = buildHopHeaders({
      accept: input.accept,
      contentType: currentContentType,
      matchedRule: decision.matchedRule,
      resolveAuthHeaders: input.resolveAuthHeaders,
    });

    let upstream: Response;
    try {
      upstream = await fetchImpl(decision.parsedUrl, {
        method: currentMethod,
        headers: forwardHeaders,
        body: currentBody === undefined ? undefined : Buffer.from(currentBody),
        redirect: "manual",
        signal: AbortSignal.timeout(PROXY_FETCH_TIMEOUT_MS),
      });
    } catch (cause) {
      return { ok: false, status: 502, error: errorMessage(cause) };
    }

    if (REDIRECT_STATUSES.has(upstream.status)) {
      await upstream.body?.cancel().catch(() => {});
      if (hop >= maxRedirects) {
        return { ok: false, status: 502, error: `too many redirects (max ${String(maxRedirects)})` };
      }
      const location = upstream.headers.get("location");
      if (location === null || location.trim().length === 0) {
        return { ok: false, status: 502, error: "redirect response missing Location header" };
      }
      let nextUrl: URL;
      try {
        nextUrl = new URL(location.trim(), decision.parsedUrl);
      } catch {
        return { ok: false, status: 502, error: "invalid redirect Location header" };
      }
      if (
        upstream.status === 303 ||
        ((upstream.status === 301 || upstream.status === 302) && currentMethod === "POST")
      ) {
        currentMethod = "GET";
        currentBody = undefined;
        currentContentType = undefined;
      }
      currentUrl = nextUrl.toString();
      continue;
    }

    const rawLenHeader = upstream.headers.get("content-length");
    if (rawLenHeader !== null) {
      const parsedLen = Number.parseInt(rawLenHeader, 10);
      if (Number.isFinite(parsedLen) && parsedLen > MAX_PROXY_RESPONSE_BYTES) {
        await upstream.body?.cancel().catch(() => {});
        return {
          ok: false,
          status: 502,
          error: `upstream response exceeds ${String(MAX_PROXY_RESPONSE_BYTES)} byte limit`,
        };
      }
    }
    const respBody = new Uint8Array(await upstream.arrayBuffer());
    if (respBody.byteLength > MAX_PROXY_RESPONSE_BYTES) {
      return {
        ok: false,
        status: 502,
        error: `upstream response exceeds ${String(MAX_PROXY_RESPONSE_BYTES)} byte limit`,
      };
    }
    return {
      ok: true,
      status: upstream.status,
      contentType: upstream.headers.get("content-type"),
      body: respBody,
      finalUrl: decision.parsedUrl.toString(),
      initialRule,
      matchedRule: decision.matchedRule,
      redirectCount: hop,
    };
  }

  return { ok: false, status: 502, error: `too many redirects (max ${String(maxRedirects)})` };
}

function isAddressInfo(addr: string | AddressInfo | null): addr is AddressInfo {
  return addr !== null && typeof addr !== "string";
}

function readTargetUrl(req: IncomingMessage): string | null {
  const headerTarget = req.headers["x-darius-target"];
  if (isString(headerTarget) && headerTarget.trim().length > 0) return headerTarget.trim();
  if (req.url !== undefined && (req.url.startsWith("http://") || req.url.startsWith("https://"))) {
    return req.url;
  }
  return null;
}

/** Start the outside-the-sandbox Capability Proxy on a Unix socket or loopback port. */
export async function startCapabilityProxy(config: CapabilityProxyConfig): Promise<RunningCapabilityProxy> {
  let allowedCount = 0;
  let deniedCount = 0;
  let bytesForwarded = 0;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const targetUrl = readTargetUrl(req);
    if (targetUrl === null) {
      deniedCount += 1;
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "missing target URL" }));
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();
    const decision = evaluateProxyRequest({
      targetUrl,
      method,
      readsUntrustedExternal: config.readsUntrustedExternal,
      proxyRules: config.proxyRules,
      allowLoopbackForTest: config.allowLoopbackForTest,
    });

    if (!decision.allowed) {
      deniedCount += 1;
      res.writeHead(decision.status, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: decision.reason }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      void (async () => {
        try {
          const bodyBuf = Buffer.concat(chunks);
          const ct = req.headers["content-type"];
          const accept = req.headers.accept;

          const result = await executeProxyFetch({
            targetUrl,
            method,
            accept: isString(accept) ? accept : undefined,
            contentType: isString(ct) ? ct : undefined,
            body: method === "GET" || method === "HEAD" ? undefined : new Uint8Array(bodyBuf),
            readsUntrustedExternal: config.readsUntrustedExternal,
            proxyRules: config.proxyRules,
            resolveAuthHeaders: config.resolveAuthHeaders,
            allowLoopbackForTest: config.allowLoopbackForTest,
            fetchFn: config.fetchFn,
            lookupHostIps: config.lookupHostIps,
          });

          if (!result.ok) {
            deniedCount += 1;
            res
              .writeHead(result.status, { "content-type": "application/json" })
              .end(JSON.stringify({ ok: false, error: result.error }));
            return;
          }

          allowedCount += 1;
          bytesForwarded += bodyBuf.length + result.body.length;

          const outHeaders: { [key: string]: string } = {};
          if (result.contentType !== null) outHeaders["content-type"] = result.contentType;
          res.writeHead(result.status, outHeaders).end(Buffer.from(result.body));
        } catch (cause) {
          deniedCount += 1;
          res
            .writeHead(502, { "content-type": "application/json" })
            .end(JSON.stringify({ ok: false, error: errorMessage(cause) }));
        }
      })();
    });
  });

  if (config.socketPath !== undefined) {
    rmSync(config.socketPath, { force: true });
    await new Promise<void>((resolve) => server.listen(config.socketPath, resolve));
    return {
      server,
      socketPath: config.socketPath,
      port: null,
      stats: () => ({ allowedCount, deniedCount, bytesForwarded }),
      async close(): Promise<void> {
        await new Promise<void>((resolve, reject) => server.close((e) => (e === undefined ? resolve() : reject(e))));
        rmSync(config.socketPath ?? "", { force: true });
      },
    };
  }

  await new Promise<void>((resolve) => {
    server.listen(config.listenPort ?? 0, config.listenHost ?? "127.0.0.1", resolve);
  });
  const addr = server.address();
  const boundPort = isAddressInfo(addr) ? addr.port : (config.listenPort ?? 0);

  return {
    server,
    socketPath: null,
    port: boundPort,
    stats: () => ({ allowedCount, deniedCount, bytesForwarded }),
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => server.close((e) => (e === undefined ? resolve() : reject(e))));
    },
  };
}
