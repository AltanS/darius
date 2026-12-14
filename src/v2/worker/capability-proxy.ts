/**
 * Outside-the-sandbox HTTP Capability Proxy for darius v2 workers.
 * - Enforces domain and HTTP method allowlists (`CapabilityProxyRule`).
 * - Blocks mutating methods unconditionally when `readsUntrustedExternal: true`.
 * - Blocks private, loopback, and metadata IPs (SSRF protection).
 * - Injects scoped auth headers strictly outside the sandbox so raw keys never enter it.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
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

const WRITE_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function isPrivateOrMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  if (host === "localhost" || host === "::1" || host === "0.0.0.0" || host.endsWith(".localhost")) return true;
  if (host.startsWith("127.") || host.startsWith("10.") || host.startsWith("169.254.") || host.startsWith("192.168.")) return true;
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  const m172 = /^172\.(\d+)\./u.exec(host);
  if (m172 !== null) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function hostMatchesDomain(hostname: string, ruleDomain: string): boolean {
  const h = hostname.toLowerCase();
  const r = ruleDomain.toLowerCase();
  if (r.startsWith("*.")) {
    const suffix = r.slice(1);
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  return h === r;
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

  const method = input.method.toUpperCase();
  if (input.readsUntrustedExternal && WRITE_METHODS.has(method)) {
    return { allowed: false, status: 403, reason: `untrusted external input job cannot execute ${method}` };
  }

  if (isPrivateOrMetadataHost(parsed.hostname) && input.allowLoopbackForTest !== true) {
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

    const decision = evaluateProxyRequest({
      targetUrl,
      method: req.method ?? "GET",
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
          const forwardHeaders = new Headers();
          const ct = req.headers["content-type"];
          if (isString(ct)) forwardHeaders.set("content-type", ct);
          const accept = req.headers.accept;
          if (isString(accept)) forwardHeaders.set("accept", accept);

          // Inject scoped auth headers strictly outside the sandbox.
          if (decision.matchedRule.keyLabel !== undefined && config.resolveAuthHeaders !== undefined) {
            for (const entry of config.resolveAuthHeaders(decision.matchedRule.keyLabel)) {
              forwardHeaders.set(entry.name, entry.value);
            }
          }

          const method = (req.method ?? "GET").toUpperCase();
          const upstream = await fetch(decision.parsedUrl, {
            method,
            headers: forwardHeaders,
            body: method === "GET" || method === "HEAD" ? undefined : bodyBuf,
          });
          const respBuf = Buffer.from(await upstream.arrayBuffer());
          allowedCount += 1;
          bytesForwarded += bodyBuf.length + respBuf.length;

          const outHeaders: { [key: string]: string } = {};
          const upstreamCt = upstream.headers.get("content-type");
          if (upstreamCt !== null) outHeaders["content-type"] = upstreamCt;
          res.writeHead(upstream.status, outHeaders).end(respBuf);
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
