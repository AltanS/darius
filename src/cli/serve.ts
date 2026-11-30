/**
 * `darius serve [--bind ADDR] [--port N]`: the web status page of this host
 * (docs/concept.md, "App design" > "Web status page"). It shows the local
 * store, the djinns, rituals, recent runs with their findings, held
 * questions and open vigils, and the machine and its snapshots. The pages only
 * read; the API prefixes below are the only writes. `setup --systemd` installs it as the user
 * service `darius-web.service`.
 *
 *   GET /healthz             "ok", without an access check
 *   GET /api/status.json     the status as JSON (always a fresh read)
 *   GET /api/keys.json       the state of the API keys on this host and the keys
 *                            other hosts report (0.146.0, src/web/keys.ts): the
 *                            Keys page's model. Same access as a page. No key, no
 *                            ciphertext, no path
 *   GET /api/inbox.json      everything that waits for the operator, built on the
 *                            server (0.153.0, src/web/inbox-api.ts); `?project=`
 *                            narrows it. Same access as a page
 *   GET /api/login.json      the login defaults, this host's plan login and the
 *                            plan blocks (0.147.0, src/web/login.ts). Same access
 *                            as a page. No email, no organization, no key
 *   POST /api/login/set|unset  change a login default (0.147.0, src/web/login-api.ts)
 *   GET /api/host.json       this host's live facts (0.139.0, src/web/fleet.ts):
 *                            version, runtime, uptime, load, open runs, box
 *                            check, pinned rituals. No path, no env. The host
 *                            strip of the other hosts reads it (src/web/peers.ts)
 *   GET /api/pending?ids=a,b the states of those pending starts, nothing else
 *                            (0.104.0, src/web/action-api.ts, pendingApi)
 *   /api/push/...            the notification button's endpoints
 *                            (src/web/push-api.ts)
 *   /api/snapshots/...       the backup controls: run now, settings, key
 *                            pair, bucket check, delete (src/web/snapshot-api.ts)
 *   POST /api/run/follow-up  the run page's follow-up button (0.48.0,
 *                            src/web/action-api.ts)
 *   POST /api/run/ack        the answer form and the Acknowledge button
 *                            (0.68.0; answers and "Send and run now" 0.80.0,
 *                            src/web/action-api.ts)
 *   POST /api/run/ack-earlier  "Dismiss all earlier asks" (0.80.0,
 *                            src/web/action-api.ts)
 *   POST /api/run/answer     "Answer and resume" of a held run (0.80.0,
 *                            src/web/action-api.ts)
 *   POST /api/finding/close  the findings page's close button (0.62.0,
 *                            src/web/action-api.ts)
 *   GET /api/candles, GET /api/candle
 *                            the candles as JSON, for any viewer that passed
 *                            the access check (0.111.0, src/web/action-api.ts)
 *   POST /api/candle/answer, POST /api/candle/accept
 *                            settle a candle from the page (0.111.0,
 *                            src/web/action-api.ts)
 *   POST /api/candle/light    a CI job or a script on the tailnet lights a
 *                            candle: the one write a non-browser calls (0.111.0,
 *                            src/web/action-api.ts)
 *   GET /api/workspace-icon/<project>
 *                            the image icon a project's marker names
 *                            (0.70.0, src/web/workspace-icon.ts); 404 for
 *                            anything that is not a checked image
 *   GET <file>               a file of the built app (web/build/client)
 *   GET anything else        the web app (web/, React Router framework
 *                            mode): darius imports its committed server
 *                            build and hands it a WebContext (src/web/api.ts)
 *
 * When `git pull` puts another version or web build on disk, the next
 * request gets a 503 and the process exits 75, so systemd restarts it with
 * the new code (a Bun process cannot re-import a changed module).
 *
 * `--bind` (`$DARIUS_WEB_BIND`) takes one address, a comma list, or `auto`
 * (the default): loopback plus this host's tailnet address. When Tailscale
 * is not up yet, `auto` listens on loopback and tries the tailnet address
 * again every 30 s. Port 4747 (`$DARIUS_WEB_PORT`). An address that listens
 * on every interface (`0.0.0.0`, `::`) is refused.
 *
 * Every request but /healthz must name this host in its Host header first
 * (src/web/auth.ts, HostCheck, 0.86.1): another name gets 421, on GET as
 * well as POST, which stops DNS rebinding. Then it passes src/web/auth.ts: loopback always,
 * a tailnet caller only when its device belongs to an allowed login
 * (`$DARIUS_WEB_ALLOW`, else the owner of this host). The rest get 403.
 * Behind a reverse proxy, `$DARIUS_WEB_PROXY` names the proxy, and a request
 * from it passes by the device the proxy names (see src/web/auth.ts).
 * `$DARIUS_WEB_URL` is the address people open, for example the proxy's
 * HTTPS name; serve prints it at start.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { gzipSync } from "node:zlib";

import { launchCollie } from "../collie/launcher.ts";
import { clearLedgerCache, useLedgerCache } from "../core/ledger.ts";
import { ANY_ADDRESS, splitWebBind } from "../core/web-bind.ts";
import { errorMessage } from "../runtime.ts";
import { HostCheck, allowedLogins, authorizeRequest, cachedWhois, proxyTrust, tailnetAddress, tailscaleWhois, type ProxyTrust, type WhoisLookup } from "../web/auth.ts";
import { ACTION_API_PREFIX, FINDING_API_PREFIX, PENDING_API_PATH, VIGIL_API_PREFIX, actionApi, findingApi, candleApi, isCandlePath, pendingApi, vigilApi } from "../web/action-api.ts";
import type { WebHandler } from "../web/api.ts";
import { clearStatusCache, useStatusCache, webContext } from "../web/context.ts";
import { collectHostLive, markServeStarted } from "../web/fleet.ts";
import { enablePeerProbe, HOST_JSON_PATH, PEER_REFRESH_MS } from "../web/peers.ts";
import { plainPage, renderForbidden, renderWrongHost } from "../web/html.ts";
import { MAX_BODY, PUSH_API_PREFIX, pushApi } from "../web/push-api.ts";
import { KEY_API_PREFIX, keyApi } from "../web/key-api.ts";
import { INBOX_JSON_PATH, inboxApi } from "../web/inbox-api.ts";
import { KEYS_JSON_PATH, keysJson } from "../web/keys.ts";
import { LOGIN_API_PREFIX, loginApi } from "../web/login-api.ts";
import { LOGIN_JSON_PATH, webLogin } from "../web/login.ts";
import { SNAPSHOT_API_PREFIX, snapshotApi } from "../web/snapshot-api.ts";
import { collectStatus } from "../web/status.ts";
import { WORKSPACE_ICON_PREFIX, workspaceIconReply } from "../web/workspace-icon.ts";
import { VERSION } from "../version.ts";
import { UsageError, type Command, type ParsedArgs } from "./registry.ts";

export const DEFAULT_WEB_BIND = "auto";
const LOOPBACK = "127.0.0.1";
const TAILNET_RETRY_MS = 30_000;
/**
 * How long an idle keep-alive connection stays open. A reverse proxy keeps idle upstream
 * connections for up to 90 s (Traefik's and Go's default). Node and Bun close them after 5 s,
 * so the proxy could send a request down a socket we had just closed. A proxy retries a GET on
 * its own but not a POST, so the POST failed as a 502 and never reached us (the 0.136.0 phone
 * push subscribe). We must outlast the proxy.
 */
export const IDLE_KEEP_ALIVE_MS = 120_000;

function noRetry(): void {
  // Nothing to stop: no tailnet retry is pending.
}
export const DEFAULT_WEB_PORT = 4747;

function stringFlag(args: ParsedArgs, name: string): string | undefined {
  const value = args.flags[name];
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError(`--${name} needs a value`);
  return value;
}

/** The addresses to listen on, or "auto". Refuses any address that means every interface. */
export function webBind(flag: string | undefined): string[] | "auto" {
  const raw = flag ?? process.env.DARIUS_WEB_BIND ?? DEFAULT_WEB_BIND;
  if (raw === "auto") return "auto";
  const binds = splitWebBind(raw);
  for (const bind of binds) {
    if (ANY_ADDRESS.has(bind)) {
      throw new UsageError(`--bind ${bind || '""'} would listen on every interface; use auto, 127.0.0.1 or this host's tailnet address`);
    }
  }
  return binds;
}

export function webPort(flag: string | undefined): number {
  const raw = flag ?? process.env.DARIUS_WEB_PORT ?? String(DEFAULT_WEB_PORT);
  if (!/^\d{1,5}$/u.test(raw) || Number(raw) < 1 || Number(raw) > 65_535) throw new UsageError(`--port must be 1 to 65535, got '${raw}'`);
  return Number(raw);
}

const PLAIN_CSP = "default-src 'none'; style-src 'unsafe-inline'";

/** The CSP of every page of the app: its own files, plus the inline scripts that carry this request's nonce. */
export function appCsp(nonce: string): string {
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** `web/build`: next to `src/` in a checkout and in the Nix package. */
export const WEB_BUILD = fileURLToPath(new URL("../../web/build/", import.meta.url));

const TYPES: ReadonlyMap<string, string> = new Map([
  [".js", "text/javascript"],
  [".css", "text/css"],
  [".html", "text/html"],
  [".json", "application/json"],
  [".webmanifest", "application/manifest+json"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
  [".woff", "font/woff"],
  [".txt", "text/plain"],
]);

/** The answer to one request, before it goes on the socket. */
export interface WebReply {
  status: number;
  headers: Headers;
  body: string | Uint8Array;
}

function reply(status: number, type: string, body: string | Uint8Array, csp: string = PLAIN_CSP): WebReply {
  const headers = new Headers({ "content-type": type.startsWith("text/") || type.endsWith("json") ? `${type}; charset=utf-8` : type });
  headers.set("cache-control", "no-store");
  headers.set("content-security-policy", csp);
  return { status, headers, body };
}

/** A file under `<build>/client` for this path, or null. Never a path outside that directory. */
export function staticFile(build: string, path: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.endsWith("/")) return null;
  const root = join(build, "client");
  const file = join(root, decoded);
  if (!file.startsWith(`${root}${sep}`) || !existsSync(file) || !statSync(file).isFile()) return null;
  return file;
}

/**
 * The CSP of a static file. The service worker runs under its own CSP, and it
 * fetches the pages it saves, so it needs connect-src. The offline page it
 * shows has one inline style and nothing else.
 */
const FILE_CSP: ReadonlyMap<string, string> = new Map([
  ["/sw.js", "default-src 'none'; connect-src 'self'"],
  ["/offline.html", PLAIN_CSP],
]);

function fileReply(file: string, path: string): WebReply {
  const answer = reply(200, TYPES.get(extname(file)) ?? "application/octet-stream", readFileSync(file), FILE_CSP.get(path) ?? "default-src 'none'");
  // Vite puts a content hash in every file name under /assets/, so such a file never changes.
  answer.headers.set("cache-control", path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
  return answer;
}

/** What identifies the code this process runs: the version and the web build's source hash. */
function fingerprint(build: string): string {
  const info = join(build, "build-info.json");
  return `${VERSION} ${existsSync(info) ? readFileSync(info, "utf8").trim() : "no build"}`;
}

function versionOnDisk(): string {
  const manifest = fileURLToPath(new URL("../../package.json", import.meta.url));
  const parsed: { version?: string } = JSON.parse(readFileSync(manifest, "utf8"));
  return parsed.version ?? "?";
}

type LoadedApp = { ok: true; handler: WebHandler } | { ok: false; error: string };

/** The app's request handler from `<build>/server/index.js`, loaded once. */
export class WebApp {
  readonly build: string;
  readonly startedAs: string;
  /** Set when this process must exit 75 so systemd restarts it with the code on disk. */
  restart = false;
  private handler: Promise<LoadedApp> | undefined;

  constructor(build: string = WEB_BUILD) {
    this.build = build;
    this.startedAs = fingerprint(build);
  }

  /** True when a `git pull` put another version or another build on disk than this process started with. */
  isStale(): boolean {
    return versionOnDisk() !== VERSION || fingerprint(this.build) !== this.startedAs;
  }

  load(): Promise<LoadedApp> {
    this.handler ??= this.import();
    return this.handler;
  }

  private async import(): Promise<LoadedApp> {
    const entry = join(this.build, "server", "index.js");
    if (!existsSync(entry)) return { ok: false, error: `the web app is not built: ${entry} is missing` };
    let loaded: { default?: WebHandler };
    try {
      loaded = await import(pathToFileURL(entry).href);
    } catch (cause) {
      return { ok: false, error: `${entry} did not load: ${errorMessage(cause)}` };
    }
    return loaded.default === undefined ? { ok: false, error: `${entry} has no default export` } : { ok: true, handler: loaded.default };
  }
}

/** Only these request headers reach the app: it reads nothing else. */
const FORWARDED_HEADERS = ["accept", "accept-language", "if-none-match"];

/**
 * The one cookie the app may read: the operator's display settings (theme,
 * density, default workspace), so a page renders in the chosen theme with no
 * flash. Every other cookie stays out. The web app names it SETTINGS_COOKIE in
 * web/app/lib/settings.ts; test/web.test.ts keeps the two names equal.
 */
export const SETTINGS_COOKIE = "darius-settings";

/** The settings pair of a `Cookie` header, alone, or null when it has none. */
export function settingsCookie(header: string | null): string | null {
  if (header === null) return null;
  const pair = header
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SETTINGS_COOKIE}=`));
  return pair === undefined || pair.length > 512 ? null : pair;
}

/**
 * One request, already allowed. Exported for tests, which call it without a
 * socket. `requestHeaders` holds the raw request headers darius forwards.
 */
export async function respond(method: string, url: URL, requestHeaders: Headers, viewer: string, app: WebApp, local = false): Promise<WebReply> {
  if (method !== "GET" && method !== "HEAD") return reply(405, "text/plain", "read-only\n");
  const path = url.pathname;
  if (path === "/healthz") return reply(200, "text/plain", "ok\n");
  if (path === "/api/status.json") return reply(200, "application/json", `${JSON.stringify(collectStatus())}\n`, "default-src 'none'");
  // Past the Host check and the identity check of `handle`, like every page: the keys JSON holds the state of the keys, never a key.
  if (path === KEYS_JSON_PATH) return reply(200, "application/json", `${JSON.stringify(keysJson())}\n`, "default-src 'none'");
  // The same access as the keys JSON (0.147.0): the login defaults and plan blocks, never an email, an organization or a key.
  if (path === LOGIN_JSON_PATH) return reply(200, "application/json", `${JSON.stringify(webLogin())}\n`, "default-src 'none'");
  // The inbox (0.153.0): what waits for the operator, built on the server. The same access as the keys JSON; `?project=` narrows it.
  if (path === INBOX_JSON_PATH) {
    const answer = inboxApi(url.searchParams);
    return reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'");
  }
  if (path === HOST_JSON_PATH) return reply(200, "application/json", `${JSON.stringify(collectHostLive())}\n`, "default-src 'none'");
  // The path names the project only; the file comes from its marker (src/web/workspace-icon.ts).
  if (path.startsWith(WORKSPACE_ICON_PREFIX)) return workspaceIconReply(path, requestHeaders.get("if-none-match"));
  const file = staticFile(app.build, path);
  if (file !== null) return fileReply(file, path);
  const loaded = await app.load();
  if (!loaded.ok) return reply(503, "text/html", plainPage("not built", loaded.error, "Run `bun run web:build` in the darius checkout."));
  const context = webContext(viewer, undefined, local);
  const headers = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = requestHeaders.get(name);
    if (value !== null) headers.set(name, value);
  }
  const settings = settingsCookie(requestHeaders.get("cookie"));
  if (settings !== null) headers.set("cookie", settings);
  const response = await loaded.handler(new Request(url.href, { method, headers }), context);
  const answer: WebReply = { status: response.status, headers: new Headers(response.headers), body: new Uint8Array(await response.arrayBuffer()) };
  answer.headers.set("content-security-policy", appCsp(context.nonce));
  if (!answer.headers.has("cache-control")) answer.headers.set("cache-control", "no-store");
  return answer;
}

/** A body shorter than this is sent as it is: gzip would save little. */
export const GZIP_MIN_BYTES = 1024;

function isCompressible(type: string): boolean {
  return type.startsWith("text/") || type.startsWith("application/json") || type.includes("+json") || type.startsWith("image/svg+xml");
}

/** Whether an `Accept-Encoding` header allows gzip: the token is there and its q is not 0. */
export function acceptsGzip(header: string | null | undefined): boolean {
  if (header === null || header === undefined) return false;
  return header.split(",").some((part) => {
    const [token, ...params] = part.trim().toLowerCase().split(";");
    if (token?.trim() !== "gzip") return false;
    const q = params.map((param) => param.trim()).find((param) => param.startsWith("q="));
    return q === undefined || Number(q.slice(2)) > 0;
  });
}

/**
 * The reply with its body gzipped (level 6) when the caller accepts it and the body is text, JSON or a
 * turbo-stream payload (`text/x-script`) of more than GZIP_MIN_BYTES. Such a reply always says
 * `Vary: Accept-Encoding`. A 304, a HEAD, a body that is already encoded and a binary type stay as they are.
 */
export function compressedReply(answer: WebReply, acceptEncoding: string | null | undefined, isHead: boolean): WebReply {
  const type = answer.headers.get("content-type") ?? "";
  if (!isCompressible(type)) return answer;
  answer.headers.append("vary", "Accept-Encoding");
  if (isHead || answer.status === 304 || answer.status === 204 || answer.headers.has("content-encoding") || !acceptsGzip(acceptEncoding)) return answer;
  const bytes = answer.body instanceof Uint8Array ? answer.body : Buffer.from(answer.body, "utf8");
  if (bytes.length <= GZIP_MIN_BYTES) return answer;
  answer.headers.set("content-encoding", "gzip");
  return { status: answer.status, headers: answer.headers, body: gzipSync(bytes, { level: 6 }) };
}

function send(response: ServerResponse, original: WebReply, isHead: boolean, acceptEncoding?: string): void {
  const answer = compressedReply(original, acceptEncoding, isHead);
  answer.headers.set("x-content-type-options", "nosniff");
  answer.headers.set("referrer-policy", "no-referrer");
  answer.headers.delete("content-length");
  response.writeHead(answer.status, Object.fromEntries(answer.headers));
  response.end(isHead ? "" : answer.body);
}

interface Gate {
  hosts: HostCheck;
  allow: Set<string>;
  whois: WhoisLookup;
  proxy: ProxyTrust | null;
}

/** Allowed logins are read again while none are known: Tailscale may come up after darius. */
async function gateFor(gate: Gate): Promise<Gate> {
  if (gate.allow.size === 0) gate.allow = await allowedLogins(gate.whois);
  return gate;
}

function headersOf(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
}

/** The request body as text, cut off after MAX_BODY + 1 bytes: more is refused anyway. */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    chunks.push(part);
    size += part.length;
    if (size > MAX_BODY) break;
  }
  return Buffer.concat(chunks).toString("utf8").slice(0, MAX_BODY + 1);
}

/** A write POST changed the store: the next page read must not come from the status cache or the ledger cache. */
function afterWrite(method: string | undefined): void {
  if (method !== "POST") return;
  clearStatusCache();
  clearLedgerCache();
}

async function handle(request: IncomingMessage, response: ServerResponse, gate: Gate, app: WebApp): Promise<void> {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "darius.invalid"}`);
  const isHead = request.method === "HEAD";
  const acceptEncoding = request.headers["accept-encoding"];
  const sendTo = (answer: WebReply): void => {
    send(response, answer, isHead, Array.isArray(acceptEncoding) ? acceptEncoding.join(", ") : acceptEncoding);
  };
  try {
    if (url.pathname === "/healthz") {
      sendTo(reply(200, "text/plain", "ok\n"));
      return;
    }
    if (!(await gate.hosts.allows(request.headers.host))) {
      const host = request.headers.host ?? "";
      console.error(`darius serve: refused ${url.pathname}: Host '${host.slice(0, 100)}' does not name this host (to allow it, add it to DARIUS_WEB_HOSTS)`);
      sendTo(reply(421, "text/html", renderWrongHost(host.slice(0, 100))));
      return;
    }
    const access = await authorizeRequest(request.socket.remoteAddress ?? "", headersOf(request), await gateFor(gate));
    if (!access.allowed) {
      console.error(`darius serve: refused ${url.pathname}: ${access.reason}`);
      sendTo(reply(403, "text/html", renderForbidden(access.reason)));
      return;
    }
    if (app.isStale()) {
      sendTo(reply(503, "text/html", plainPage("restarting", "darius was updated on this host, so the page restarts.", "Reload in a few seconds.")));
      console.error("darius serve: another version or web build is on disk; exiting so the service restarts with it");
      app.restart = true;
      process.emit("SIGTERM");
      return;
    }
    if (url.pathname.startsWith(PUSH_API_PREFIX)) {
      const body = await readBody(request);
      const answer = pushApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body }, access.who);
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    if (url.pathname === PENDING_API_PATH) {
      const answer = pendingApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body: "", query: url.search });
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    if (url.pathname.startsWith(ACTION_API_PREFIX)) {
      const body = await readBody(request);
      const answer = await actionApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body, query: url.search }, { who: access.who, local: access.local === true });
      afterWrite(request.method);
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    if (url.pathname.startsWith(FINDING_API_PREFIX)) {
      const body = await readBody(request);
      const answer = await findingApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body }, { who: access.who, local: access.local === true });
      afterWrite(request.method);
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    if (isCandlePath(url.pathname)) {
      const body = await readBody(request);
      const answer = await candleApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body, query: url.search }, { who: access.who, local: access.local === true });
      afterWrite(request.method);
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    if (url.pathname.startsWith(VIGIL_API_PREFIX)) {
      const body = await readBody(request);
      const answer = await vigilApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body }, { who: access.who, local: access.local === true });
      afterWrite(request.method);
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    if (url.pathname.startsWith(KEY_API_PREFIX)) {
      // The body of /api/key/set holds a key: it is read, handed to the CLI on stdin and dropped. Nothing here logs it.
      const body = await readBody(request);
      const answer = await keyApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body }, { who: access.who, local: access.local === true });
      afterWrite(request.method);
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    if (url.pathname.startsWith(LOGIN_API_PREFIX)) {
      const body = await readBody(request);
      const answer = await loginApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body }, { who: access.who, local: access.local === true });
      afterWrite(request.method);
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    if (url.pathname.startsWith(SNAPSHOT_API_PREFIX)) {
      const body = await readBody(request);
      const answer = await snapshotApi({ method: request.method ?? "GET", path: url.pathname, headers: headersOf(request), body });
      afterWrite(request.method);
      sendTo(reply(answer.status, "application/json", `${JSON.stringify(answer.body)}\n`, "default-src 'none'"));
      return;
    }
    sendTo(await respond(request.method ?? "GET", url, headersOf(request), access.who, app, access.local === true));
  } catch (cause) {
    // A write that threw may have changed the store before it did.
    afterWrite(request.method);
    console.error(`darius serve: ${url.pathname}: ${errorMessage(cause)}`);
    sendTo(reply(500, "text/plain", "darius could not answer; see the journal\n"));
  }
}

/** Keep idle connections open longer than a proxy in front does; see IDLE_KEEP_ALIVE_MS. */
export function keepIdleConnections(server: Server): void {
  server.keepAliveTimeout = IDLE_KEEP_ALIVE_MS;
  // Node wants the header timeout above the keep-alive one, or it may cut a slow next request.
  server.headersTimeout = IDLE_KEEP_ALIVE_MS + 1_000;
}

function listen(address: string, port: number, gate: Gate, app: WebApp): Promise<Server> {
  const server = createServer((request, response) => {
    void handle(request, response, gate, app);
  });
  keepIdleConnections(server);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => {
      server.off("error", reject);
      const host = address.includes(":") ? `[${address}]` : address;
      console.log(`✓ darius web on http://${host}:${String(port)}/`);
      resolve(server);
    });
  });
}

/** `auto`: loopback now, the tailnet address as soon as Tailscale has one. */
async function listenAuto(port: number, gate: Gate, app: WebApp, servers: Server[]): Promise<() => void> {
  servers.push(await listen(LOOPBACK, port, gate, app));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tryTailnet = async (): Promise<void> => {
    const address = await tailnetAddress();
    try {
      if (address === null) throw new Error("Tailscale has no address here yet");
      servers.push(await listen(address, port, gate, app));
    } catch (cause) {
      console.error(`darius serve: not on the tailnet yet (${errorMessage(cause)}); trying again in 30 s`);
      timer = setTimeout(() => void tryTailnet(), TAILNET_RETRY_MS);
    }
  };
  await tryTailnet();
  return () => {
    if (timer !== undefined) clearTimeout(timer);
  };
}

export const serveCommand: Command = {
  name: "serve",
  summary: "serve this host's status page and its few action buttons: --bind auto|127.0.0.1|<tailnet ip>[,...], --port 4747",
  async run(args: ParsedArgs): Promise<number> {
    const binds = webBind(stringFlag(args, "bind"));
    const port = webPort(stringFlag(args, "port"));
    const gate: Gate = { hosts: new HostCheck({ binds: binds === "auto" ? [] : binds }), allow: new Set(), whois: cachedWhois(tailscaleWhois), proxy: proxyTrust() };
    const app = new WebApp();
    const servers: Server[] = [];
    useStatusCache(true);
    useLedgerCache(true);
    markServeStarted();
    enablePeerProbe(port, PEER_REFRESH_MS);
    let stopRetry: () => void = noRetry;
    try {
      if (binds === "auto") stopRetry = await listenAuto(port, gate, app, servers);
      else for (const bind of binds) servers.push(await listen(bind, port, gate, app));
    } catch (cause) {
      console.error(`darius serve: ${errorMessage(cause)}`);
      for (const server of servers) server.close();
      useStatusCache(false);
      useLedgerCache(false);
      enablePeerProbe(null);
      return 1;
    }
    const loaded = await app.load();
    if (!loaded.ok) console.error(`darius serve: ${loaded.error}; every page but /healthz and /api/status.json answers 503`);
    const allowed = [...(await gateFor(gate)).allow];
    console.log(`  tailnet callers allowed: ${allowed.length === 0 ? "none known yet" : allowed.join(", ")}; stop: Ctrl-C, or systemctl --user stop darius-web`);
    if (gate.proxy !== null) {
      const devices = gate.proxy.devices.size === 0 ? "none yet, so every proxied request is refused (DARIUS_WEB_PROXY_DEVICES)" : [...gate.proxy.devices].join(", ");
      console.log(`  proxy at ${[...gate.proxy.addresses].join(", ")}; devices it may name: ${devices}`);
    }
    const publicUrl = process.env.DARIUS_WEB_URL?.trim();
    if (publicUrl) console.log(`  opened as ${publicUrl}`);
    // 0.149.0: the Collie agent, when it is on for this host (src/collie/launcher.ts loads it then, and not before). It never stops the page.
    const collie = launchCollie();
    return new Promise((resolve) => {
      const stop = (): void => {
        stopRetry();
        useStatusCache(false);
        useLedgerCache(false);
        enablePeerProbe(null);
        const code = app.restart ? 75 : 0;
        let open = servers.length + 1;
        const done = (): void => {
          open -= 1;
          if (open === 0) resolve(code);
        };
        void collie.stop().finally(done);
        for (const server of servers) server.close(done);
        for (const server of servers) server.closeIdleConnections();
      };
      process.once("SIGTERM", stop);
      process.once("SIGINT", stop);
    });
  },
};
