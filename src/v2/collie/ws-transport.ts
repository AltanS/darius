/**
 * Live Collie Wire v2 WebSocket (`/v2/ws`) RPC transport for Darius Hub.
 *
 * Implements:
 * - Native RFC 6455 WebSocket connection via Bun/Node built-in `WebSocket` (zero deps).
 * - Byte-exact Collie Wire v2 Ed25519 challenge-response authentication using
 *   `collie token mint` JSON key bundles (plus optional bearer `ct_*` fallback).
 * - Automatic server `ping` -> `pong` heartbeat and lazy reconnect on drop.
 * - Bidirectional request/response translation between Darius `CollieWireV2RpcCall`
 *   and live Collie v2 `WireMessage` (`hello`, `auth`, `rpc_request`, `rpc_response`).
 * - Live `GET /v2/schema` parser supporting Collie JSON Schema `$defs` format.
 */

import { createPrivateKey, randomUUID, sign as cryptoSign } from "node:crypto";

import type { JsonValue } from "../../core/model.ts";
import {
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  type JsonRecord,
} from "../contracts/json.ts";
import type {
  CollieWireSchemaDocument,
  CollieWireV2RpcCall,
  CollieWireV2RpcTransport,
} from "./schema-client.ts";

/** Domain separator matching `collie-core/src/auth.rs` `AUTH_CHALLENGE_DOMAIN`. */
export const COLLIE_AUTH_CHALLENGE_DOMAIN = "collie-wire-v2-auth\0";

/** PKCS#8 DER prefix for a raw 32-byte Ed25519 private seed (RFC 8410). */
const ED25519_PKCS8_DER_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

const DEFAULT_RPC_TIMEOUT_MS = 15_000;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;

export interface CollieDeviceKeyBundle {
  readonly version: 1;
  readonly algorithm: "ed25519";
  readonly deviceId: string;
  readonly secretB64: string;
  readonly publicB64: string;
}

export interface CollieWsTransportOptions {
  /** HTTP(S) or WS(S) base URL of the target Collie v2 daemon (e.g. `https://collie-v2.ts.sprqvntrs.com`). */
  readonly baseUrl: string;
  /** Ed25519 device key bundle minted via `collie token mint --name darius-hub --level control`. */
  readonly deviceKey?: CollieDeviceKeyBundle | null;
  /** Optional fallback device ID when authenticating via `bearerToken` instead of `deviceKey`. */
  readonly deviceId?: string | null;
  /** Optional fallback bearer client token (`ct_*`) when `deviceKey` is omitted. */
  readonly bearerToken?: string | null;
  /** Default Collie `member_id` attached to sanitized runners when not included per row. */
  readonly machineId?: string;
  /** Optional client name sent in Wire v2 `Hello`. */
  readonly clientName?: string;
  /** Optional client version sent in Wire v2 `Hello`. */
  readonly clientVersion?: string;
  /** Timeout in milliseconds for WebSocket open + auth handshake. */
  readonly connectTimeoutMs?: number;
  /** Timeout in milliseconds per RPC call. */
  readonly rpcTimeoutMs?: number;
  /** Optional `fetch` override for `GET /v2/schema`. */
  readonly fetchFn?: typeof fetch;
  /** Optional `WebSocket` constructor override for deterministic unit tests. */
  readonly webSocketCtor?: typeof WebSocket;
}

export interface CloseableCollieWsRpcTransport extends CollieWireV2RpcTransport {
  close(): void;
  isConnected(): boolean;
}

interface PendingRpc {
  readonly resolve: (value: JsonRecord) => void;
  readonly reject: (err: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Parse a `collie token mint` JSON key bundle (accepts raw JSON or base64-encoded JSON).
 */
export function parseCollieDeviceKeyJson(raw: string, fallbackDeviceId?: string | null): CollieDeviceKeyBundle {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error("Collie device key JSON must not be empty");
  }
  const jsonText = trimmed.startsWith("{")
    ? trimmed
    : Buffer.from(trimmed, "base64").toString("utf8").trim();

  let parsed: JsonValue;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Collie device key must be valid JSON (or base64-encoded JSON)");
  }
  if (!isJsonRecord(parsed)) {
    throw new Error("Collie device key must be a JSON object");
  }
  if (parsed.version !== 1 || parsed.algorithm !== "ed25519") {
    throw new Error("Collie device key must have version=1 and algorithm='ed25519'");
  }
  if (!isNonEmptyString(parsed.secret_b64) || !isNonEmptyString(parsed.public_b64)) {
    throw new Error("Collie device key requires non-empty secret_b64 and public_b64");
  }
  const secretBytes = Buffer.from(parsed.secret_b64.trim(), "base64");
  const publicBytes = Buffer.from(parsed.public_b64.trim(), "base64");
  if (secretBytes.length !== 32 || publicBytes.length !== 32) {
    throw new Error("Collie device key secret_b64 and public_b64 must decode to 32 bytes each");
  }
  const deviceId = isNonEmptyString(parsed.device_id)
    ? parsed.device_id.trim()
    : isNonEmptyString(fallbackDeviceId)
      ? fallbackDeviceId.trim()
      : "";
  if (deviceId.length === 0) {
    throw new Error("Collie device key requires device_id (either inside JSON or via COLLIE_DEVICE_ID)");
  }
  return {
    version: 1,
    algorithm: "ed25519",
    deviceId,
    secretB64: parsed.secret_b64.trim(),
    publicB64: parsed.public_b64.trim(),
  };
}

/**
 * Build canonical bytes matching Rust `collie_core::auth::canonical_auth_challenge_bytes`:
 * `b"collie-wire-v2-auth\0" || u32be(len(device_id)) || device_id || u64be(timestamp_ms) || u32be(len(nonce)) || nonce`.
 */
export function canonicalCollieAuthChallengeBytes(
  deviceId: string,
  timestampMs: number,
  nonce: string,
): Buffer {
  const domainBuf = Buffer.from(COLLIE_AUTH_CHALLENGE_DOMAIN, "utf8");
  const deviceBuf = Buffer.from(deviceId, "utf8");
  const nonceBuf = Buffer.from(nonce, "utf8");
  const out = Buffer.allocUnsafe(domainBuf.length + 4 + deviceBuf.length + 8 + 4 + nonceBuf.length);
  let offset = 0;
  domainBuf.copy(out, offset);
  offset += domainBuf.length;
  out.writeUInt32BE(deviceBuf.length, offset);
  offset += 4;
  deviceBuf.copy(out, offset);
  offset += deviceBuf.length;
  out.writeBigUInt64BE(BigInt(Math.trunc(timestampMs)), offset);
  offset += 8;
  out.writeUInt32BE(nonceBuf.length, offset);
  offset += 4;
  nonceBuf.copy(out, offset);
  return out;
}

/** Sign a Collie Wire v2 `Auth` challenge with an Ed25519 device key bundle, returning standard base64. */
export function signCollieAuthChallenge(
  bundle: CollieDeviceKeyBundle,
  timestampMs: number,
  nonce: string,
): string {
  const seed = Buffer.from(bundle.secretB64, "base64");
  if (seed.length !== 32) {
    throw new Error("invalid Ed25519 secret seed length");
  }
  const pkcs8Der = Buffer.concat([ED25519_PKCS8_DER_PREFIX, seed]);
  const privateKey = createPrivateKey({ key: pkcs8Der, format: "der", type: "pkcs8" });
  const challenge = canonicalCollieAuthChallengeBytes(bundle.deviceId, timestampMs, nonce);
  return cryptoSign(null, challenge, privateKey).toString("base64");
}

export interface CollieEndpoints {
  readonly wsUrl: string;
  readonly httpBaseUrl: string;
}

export interface TranslatedLiveWireCall {
  readonly liveOp: string;
  readonly liveParams: JsonRecord;
}

/** Resolve HTTP(S) or WS(S) base URL into canonical `/v2/ws` WebSocket URL and HTTP schema base URL. */
export function resolveCollieEndpoints(baseUrl: string): CollieEndpoints {
  const parsed = new URL(baseUrl.trim());
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error("COLLIE_BASE_URL must not embed credentials");
  }
  const basePath = parsed.pathname.replace(/\/+$/u, "").replace(/\/v2\/ws$/u, "");
  let wsProtocol: string;
  let httpProtocol: string;
  if (parsed.protocol === "https:" || parsed.protocol === "wss:") {
    wsProtocol = "wss:";
    httpProtocol = "https:";
  } else if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
    wsProtocol = "ws:";
    httpProtocol = "http:";
  } else {
    throw new Error(`unsupported Collie base URL protocol: ${parsed.protocol}`);
  }
  return {
    wsUrl: `${wsProtocol}//${parsed.host}${basePath}/v2/ws`,
    httpBaseUrl: `${httpProtocol}//${parsed.host}${basePath}`,
  };
}

/** Parse either Collie v2 JSON Schema (`$defs`) or legacy `{ version, ops }` schema documents. */
export function parseCollieSchemaDocument(parsed: JsonValue): CollieWireSchemaDocument {
  if (!isJsonRecord(parsed)) {
    throw new Error("Collie /v2/schema returned non-object JSON");
  }
  const version = isFiniteNumber(parsed["x-protocol-version"])
    ? parsed["x-protocol-version"]
    : isFiniteNumber(parsed.version)
      ? parsed.version
      : 2;

  if (isJsonRecord(parsed.$defs)) {
    const ops: { readonly op: string; readonly requiredParams?: readonly string[] }[] = [];
    for (const [opName, rawDef] of Object.entries(parsed.$defs)) {
      if (!isNonEmptyString(opName)) continue;
      if (isJsonRecord(rawDef) && Array.isArray(rawDef.required)) {
        const requiredParams = rawDef.required.filter((item): item is string => isString(item));
        ops.push({ op: opName, requiredParams });
      } else {
        ops.push({ op: opName });
      }
    }
    return { version, ops };
  }

  if (Array.isArray(parsed.ops)) {
    const ops: { readonly op: string; readonly requiredParams?: readonly string[] }[] = [];
    for (const item of parsed.ops) {
      if (!isJsonRecord(item) || !isNonEmptyString(item.op)) continue;
      const requiredParams = Array.isArray(item.requiredParams)
        ? item.requiredParams.filter((v): v is string => isString(v))
        : undefined;
      ops.push(requiredParams !== undefined ? { op: item.op, requiredParams } : { op: item.op });
    }
    return { version, ops };
  }

  throw new Error("Collie /v2/schema missing both $defs and ops");
}

function mapSanitizedRunnerToDarius(raw: JsonRecord, defaultMachineId: string): JsonRecord | null {
  const runnerId = isNonEmptyString(raw.id)
    ? raw.id
    : isNonEmptyString(raw.runnerId)
      ? raw.runnerId
      : isNonEmptyString(raw.runner_id)
        ? raw.runner_id
        : null;
  if (runnerId === null) return null;

  const machineId = isNonEmptyString(raw.machine)
    ? raw.machine
    : isNonEmptyString(raw.machineId)
      ? raw.machineId
      : isNonEmptyString(raw.machine_id)
        ? raw.machine_id
        : defaultMachineId;

  let status = "ready";
  let loginCommand: string | null = null;
  if (isJsonRecord(raw.health)) {
    const healthState = raw.health.state;
    if (healthState === "needs_login") {
      status = "needs_login";
      if (isNonEmptyString(raw.health.login_cmd)) {
        loginCommand = raw.health.login_cmd;
      }
    } else if (healthState === "unhealthy") {
      status = "degraded";
    } else if (healthState === "ready") {
      status = "ready";
    }
  } else if (isNonEmptyString(raw.status)) {
    status = raw.status;
  }
  if (loginCommand === null && isNonEmptyString(raw.loginCommand)) {
    loginCommand = raw.loginCommand;
  }

  let bucketPerHour: number | null = null;
  if (isJsonRecord(raw.limits) && isFiniteNumber(raw.limits.per_hour) && raw.limits.per_hour > 0) {
    bucketPerHour = Math.floor(raw.limits.per_hour);
  } else if (isFiniteNumber(raw.bucketPerHour) && raw.bucketPerHour > 0) {
    bucketPerHour = Math.floor(raw.bucketPerHour);
  }

  const transport = isNonEmptyString(raw.transport) ? raw.transport : "acp";
  const sandbox = isNonEmptyString(raw.sandbox)
    ? raw.sandbox
    : isNonEmptyString(raw.sandboxMode)
      ? raw.sandboxMode
      : "bwrap_net_none";
  const authMode = isNonEmptyString(raw.auth_mode) ? raw.auth_mode : "";
  const online = isBoolean(raw.online) ? raw.online : status !== "offline";

  const out: { [k: string]: JsonValue } = {};
  out.runnerId = runnerId;
  out.machineId = machineId;
  out.harness = transport === "acp" ? runnerId : transport;
  out.status = online ? status : "offline";
  out.online = online;
  out.sandboxMode = sandbox;
  out.bucket = isNonEmptyString(raw.bucket) ? raw.bucket : null;
  out.bucketPerHour = bucketPerHour;
  out.loginCommand = loginCommand;
  out.isFallbackApi = authMode === "api_key" || raw.isFallbackApi === true;
  return out;
}

/** Translate a Darius `CollieWireV2RpcCall` into the live Collie v2 Wire op name and snake_case params. */
export function translateDariusCallToLiveWire(req: CollieWireV2RpcCall): TranslatedLiveWireCall {
  const p = req.params;
  if (req.op === "runners.list") {
    const liveParams: { [k: string]: JsonValue } = {};
    if (isNonEmptyString(p.machine)) liveParams.machine = p.machine;
    if (isNonEmptyString(p.role)) liveParams.role = p.role;
    return { liveOp: "runners.list", liveParams };
  }
  if (req.op === "runners.discover") {
    const liveParams: { [k: string]: JsonValue } = {};
    const machine = isNonEmptyString(p.machineId) ? p.machineId : isNonEmptyString(p.machine) ? p.machine : null;
    if (machine !== null) liveParams.machine = machine;
    return { liveOp: "runners.discover", liveParams };
  }
  if (req.op === "runners.doctor") {
    const liveParams: { [k: string]: JsonValue } = {};
    const runner = isNonEmptyString(p.runnerId) ? p.runnerId : isNonEmptyString(p.runner) ? p.runner : null;
    if (runner !== null) liveParams.runner = runner;
    const machine = isNonEmptyString(p.machineId) ? p.machineId : isNonEmptyString(p.machine) ? p.machine : null;
    if (machine !== null) liveParams.machine = machine;
    liveParams.probe = false;
    return { liveOp: "runners.doctor", liveParams };
  }
  if (req.op === "runners.propose") {
    return { liveOp: "runners.propose", liveParams: p };
  }
  if (req.op === "session.run") {
    const runnerId = isNonEmptyString(p.runnerId) ? p.runnerId : "claude";
    const projectId = isNonEmptyString(p.projectId) ? p.projectId : "";
    const cause = isNonEmptyString(p.cause) ? p.cause : "cron_job";
    const originPrincipal = isNonEmptyString(p.originPrincipal) ? p.originPrincipal : "darius-hub";
    const intake: { [k: string]: JsonValue } = {};
    intake.cause = cause;
    intake.origin_principal = originPrincipal;
    intake.runner_id = runnerId;
    intake.project_id = projectId;
    intake.chain_depth = isFiniteNumber(p.chainDepth) ? Math.max(0, Math.floor(p.chainDepth)) : 0;
    if (isNonEmptyString(p.orderId)) intake.order_id = p.orderId;

    const liveParams: { [k: string]: JsonValue } = {};
    liveParams.command = [runnerId];
    liveParams.project_id = projectId;
    liveParams.warrant_id = req.warrant;
    liveParams.intake = intake;
    if (isNonEmptyString(p.sandboxMode)) {
      liveParams.sandbox = p.sandboxMode === "bwrap_net_proxy" ? "bwrap_egress" : p.sandboxMode;
    }
    if (isNonEmptyString(p.machineId)) liveParams.machine = p.machineId;
    if (isNonEmptyString(p.cwd)) liveParams.cwd = p.cwd;
    if (isBoolean(p.worktree)) liveParams.worktree = p.worktree;
    if (isNonEmptyString(p.prompt)) {
      liveParams.briefing = p.prompt;
    } else if (isNonEmptyString(p.command)) {
      liveParams.briefing = `Run check command: ${p.command}`;
    } else if (isNonEmptyString(p.scriptPath)) {
      liveParams.briefing = `Run fast-path script: ${p.scriptPath}`;
    }
    return { liveOp: "session.run", liveParams };
  }
  if (req.op === "session.send") {
    const liveParams: { [k: string]: JsonValue } = {};
    if (isNonEmptyString(p.sessionId)) liveParams.session_id = p.sessionId;
    if (isString(p.body)) liveParams.text = p.body;
    liveParams.client_msg_id = `darius_${randomUUID().slice(0, 12)}`;
    liveParams.submit = true;
    return { liveOp: "session.send", liveParams };
  }
  if (req.op === "session.stop") {
    const liveParams: { [k: string]: JsonValue } = {};
    if (isNonEmptyString(p.sessionId)) liveParams.session_id = p.sessionId;
    liveParams.force = false;
    return { liveOp: "session.stop", liveParams };
  }
  if (req.op === "session.chat") {
    const liveParams: { [k: string]: JsonValue } = {};
    if (isNonEmptyString(p.sessionId)) liveParams.session_id = p.sessionId;
    liveParams.limit = 20;
    return { liveOp: "session.chat", liveParams };
  }
  if (req.op === "asks.post") {
    const liveParams: { [k: string]: JsonValue } = {};
    if (isNonEmptyString(p.title)) liveParams.title = p.title;
    if (isNonEmptyString(p.body)) liveParams.prompt = p.body;
    if (isNonEmptyString(p.key)) liveParams.why = p.key;
    liveParams.kind = "decision";
    if (Array.isArray(p.options)) {
      liveParams.options = p.options;
    }
    if (isNonEmptyString(p.sessionId)) liveParams.session_id = p.sessionId;
    return { liveOp: "ask.post", liveParams };
  }
  if (req.op === "warrant.verify") {
    const liveParams: { [k: string]: JsonValue } = {};
    if (isNonEmptyString(p.warrant)) liveParams.warrant_id = p.warrant;
    return { liveOp: "warrant.verify", liveParams };
  }
  if (req.op === "tree.publish") {
    const liveParams: { [k: string]: JsonValue } = {};
    for (const [k, v] of Object.entries(p)) liveParams[k] = v;
    liveParams.warrant_id = req.warrant;
    return { liveOp: "tree.publish", liveParams };
  }
  return { liveOp: req.op, liveParams: p };
}

/** Translate a live Collie v2 `rpc_response.result` payload back to Darius `CollieWireV2Client` shape. */
export function translateLiveWireResultToDarius(
  op: CollieWireV2RpcCall["op"],
  rawResult: JsonRecord,
  defaultMachineId: string,
): JsonRecord {
  if (op === "runners.list") {
    const rawList = Array.isArray(rawResult.runners) ? rawResult.runners : [];
    const mapped: JsonValue[] = [];
    for (const item of rawList) {
      if (!isJsonRecord(item)) continue;
      const converted = mapSanitizedRunnerToDarius(item, defaultMachineId);
      if (converted !== null) mapped.push(converted);
    }
    return { ok: true, runners: mapped };
  }
  if (op === "runners.discover") {
    const rawList = Array.isArray(rawResult.candidates)
      ? rawResult.candidates
      : Array.isArray(rawResult.runners)
        ? rawResult.runners
        : [];
    const mapped: JsonValue[] = [];
    for (const item of rawList) {
      if (!isJsonRecord(item)) continue;
      const id = isNonEmptyString(item.candidate_id)
        ? item.candidate_id
        : isNonEmptyString(item.id)
          ? item.id
          : null;
      if (id === null) continue;
      const converted = mapSanitizedRunnerToDarius({ ...item, id }, defaultMachineId);
      if (converted !== null) mapped.push(converted);
    }
    return { ok: true, discoveredCount: mapped.length, runners: mapped };
  }
  if (op === "runners.doctor") {
    const reports = Array.isArray(rawResult.reports) ? rawResult.reports : [];
    const first = reports.length > 0 && isJsonRecord(reports[0]) ? reports[0] : rawResult;
    const healthy = isBoolean(first.ok) ? first.ok : isBoolean(rawResult.healthy) ? rawResult.healthy : true;
    const detail = isString(first.detail)
      ? first.detail
      : isString(first.summary)
        ? first.summary
        : "";
    const runnerId = isNonEmptyString(first.id)
      ? first.id
      : isNonEmptyString(first.runnerId)
        ? first.runnerId
        : "";
    return { ok: true, runnerId, healthy, detail };
  }
  if (op === "session.run") {
    const sess = isJsonRecord(rawResult.session) ? rawResult.session : null;
    const sessionId =
      sess !== null && isNonEmptyString(sess.id)
        ? sess.id
        : isNonEmptyString(rawResult.sessionId)
          ? rawResult.sessionId
          : null;
    const status = isNonEmptyString(rawResult.status) ? rawResult.status : "running";
    const out: { [k: string]: JsonValue } = {};
    out.ok = true;
    out.sessionId = sessionId;
    out.status = status;
    out.exitCode = isFiniteNumber(rawResult.exitCode) ? rawResult.exitCode : null;
    out.summary = isString(rawResult.summary) ? rawResult.summary : null;
    out.failureReason = isString(rawResult.failureReason) ? rawResult.failureReason : null;
    out.holdReason = isString(rawResult.holdReason) ? rawResult.holdReason : null;
    out.costUsd = isFiniteNumber(rawResult.costUsd) ? rawResult.costUsd : 0;
    return out;
  }
  if (op === "asks.post") {
    const ask = isJsonRecord(rawResult.ask) ? rawResult.ask : null;
    const askId =
      ask !== null && isNonEmptyString(ask.id)
        ? ask.id
        : isNonEmptyString(rawResult.askId)
          ? rawResult.askId
          : "";
    return { ok: true, askId, deduplicated: false };
  }
  if (op === "warrant.verify") {
    const warrant = isJsonRecord(rawResult.warrant) ? rawResult.warrant : null;
    const scopes: JsonValue[] =
      warrant !== null && Array.isArray(warrant.ops)
        ? warrant.ops.filter((v): v is string => isString(v))
        : Array.isArray(rawResult.scopes)
          ? rawResult.scopes.filter((v): v is string => isString(v))
          : [];
    const expiresAt =
      warrant !== null && isFiniteNumber(warrant.expires_at_ms)
        ? new Date(warrant.expires_at_ms).toISOString()
        : isString(rawResult.expiresAt)
          ? rawResult.expiresAt
          : null;
    return {
      ok: true,
      valid: rawResult.valid === true,
      scopes,
      expiresAt,
    };
  }
  return rawResult;
}

/**
 * Create a live Wire v2 WebSocket RPC transport against `wss://<collie-host>/v2/ws`.
 * Connects lazily on first call, authenticates via Ed25519 challenge-response (or
 * bearer token), answers server `ping` frames, and reconnects cleanly after drops.
 */
export function createCollieWsRpcTransport(
  opts: CollieWsTransportOptions,
): CloseableCollieWsRpcTransport {
  const { wsUrl, httpBaseUrl } = resolveCollieEndpoints(opts.baseUrl);
  const deviceKey = opts.deviceKey ?? null;
  const bearerToken = isNonEmptyString(opts.bearerToken) ? opts.bearerToken.trim() : null;
  if (deviceKey === null && bearerToken === null) {
    throw new Error("Collie WS transport requires either deviceKey (Ed25519) or bearerToken");
  }
  const defaultMachineId = isNonEmptyString(opts.machineId) ? opts.machineId.trim() : "minibuch-v2";
  const clientName = isNonEmptyString(opts.clientName) ? opts.clientName.trim() : "darius-hub";
  const clientVersion = isNonEmptyString(opts.clientVersion) ? opts.clientVersion.trim() : "2.0.0";
  const connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const rpcTimeoutMs = opts.rpcTimeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const fetchFn = opts.fetchFn ?? fetch;
  const WsCtor = opts.webSocketCtor ?? WebSocket;

  let socket: WebSocket | null = null;
  let authenticated = false;
  let connectPromise: Promise<WebSocket> | null = null;
  let rpcCounter = 0;
  const pending = new Map<string, PendingRpc>();

  const failAllPending = (reason: string): void => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`Collie WS connection closed before RPC '${id}' completed: ${reason}`));
    }
    pending.clear();
  };

  const resetSocket = (reason: string): void => {
    authenticated = false;
    const prev = socket;
    socket = null;
    connectPromise = null;
    failAllPending(reason);
    if (prev !== null) {
      try {
        prev.close();
      } catch {
        // Ignore close errors during teardown.
      }
    }
  };

  const handleServerMessage = (rawData: string): void => {
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }
    if (!isJsonRecord(parsed) || !isString(parsed.type)) return;

    if (parsed.type === "ping" && isFiniteNumber(parsed.ts_ms)) {
      if (socket !== null && socket.readyState === WsCtor.OPEN) {
        socket.send(JSON.stringify({ type: "pong", ts_ms: parsed.ts_ms }));
      }
      return;
    }

    if (parsed.type === "rpc_response" && isString(parsed.id)) {
      const waiter = pending.get(parsed.id);
      if (waiter === undefined) return;
      pending.delete(parsed.id);
      clearTimeout(waiter.timer);
      if (parsed.ok === true) {
        const resObj = isJsonRecord(parsed.result) ? parsed.result : { ok: true };
        waiter.resolve(resObj);
      } else {
        const errObj = isJsonRecord(parsed.error) ? parsed.error : null;
        const code = errObj !== null && isString(errObj.code) ? errObj.code : "rpc_error";
        const message =
          errObj !== null && isString(errObj.message) ? errObj.message : "Collie RPC rejected";
        waiter.reject(new Error(`Collie Wire v2 ${code}: ${message}`));
      }
      return;
    }

    if (parsed.type === "error") {
      const code = isString(parsed.code) ? parsed.code : "wire_error";
      const message = isString(parsed.message) ? parsed.message : "Collie wire error";
      failAllPending(`${code}: ${message}`);
    }
  };

  const ensureConnected = async (): Promise<WebSocket> => {
    if (socket !== null && authenticated && socket.readyState === WsCtor.OPEN) {
      return socket;
    }
    if (connectPromise !== null) {
      return connectPromise;
    }

    connectPromise = new Promise<WebSocket>((resolve, reject) => {
      const ws = new WsCtor(wsUrl);
      let settled = false;

      const finishReject = (err: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(openTimer);
        pending.delete("auth");
        connectPromise = null;
        if (socket === ws) {
          socket = null;
          authenticated = false;
        }
        try {
          ws.close();
        } catch {
          // Ignore close errors.
        }
        reject(err);
      };

      const openTimer = setTimeout(() => {
        finishReject(new Error(`Collie WS connect/auth timed out after ${String(connectTimeoutMs)}ms`));
      }, connectTimeoutMs);

      ws.addEventListener("open", () => {
        socket = ws;
        const nowMs = Date.now();
        const nonce = randomUUID();
        const helloPayload = {
          type: "hello",
          protocol_version: 2,
          client_name: clientName,
          client_version: clientVersion,
          capabilities: ["rpc.v2"],
        };
        const authPayload: { [k: string]: JsonValue } = {};
        authPayload.type = "auth";
        authPayload.timestamp_ms = nowMs;
        authPayload.nonce = nonce;
        if (deviceKey !== null) {
          authPayload.device_id = deviceKey.deviceId;
          authPayload.signature_b64 = signCollieAuthChallenge(deviceKey, nowMs, nonce);
        } else if (bearerToken !== null) {
          authPayload.device_id = isNonEmptyString(opts.deviceId) ? opts.deviceId.trim() : "darius-hub";
          authPayload.token = bearerToken;
        }

        const authTimer = setTimeout(() => {
          finishReject(new Error("Collie WS auth response timed out"));
        }, connectTimeoutMs);

        pending.set("auth", {
          timer: authTimer,
          resolve: () => {
            if (settled) return;
            settled = true;
            clearTimeout(openTimer);
            authenticated = true;
            connectPromise = null;
            resolve(ws);
          },
          reject: (err) => finishReject(err),
        });

        try {
          ws.send(JSON.stringify(helloPayload));
          ws.send(JSON.stringify(authPayload));
        } catch (cause) {
          finishReject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      });

      ws.addEventListener("message", (event) => {
        if (isString(event.data)) {
          handleServerMessage(event.data);
        }
      });

      ws.addEventListener("error", () => {
        const err = new Error(`Collie WS transport error on ${wsUrl}`);
        if (!settled) {
          finishReject(err);
        } else {
          resetSocket(err.message);
        }
      });

      ws.addEventListener("close", (event) => {
        const reason = `code=${String(event.code)}`;
        if (!settled) {
          finishReject(new Error(`Collie WS closed during handshake (${reason})`));
        } else if (socket === ws) {
          resetSocket(reason);
        }
      });
    });

    return connectPromise;
  };

  return {
    async call(req: CollieWireV2RpcCall): Promise<JsonRecord> {
      const ws = await ensureConnected();
      const { liveOp, liveParams } = translateDariusCallToLiveWire(req);
      rpcCounter += 1;
      const id = `darius_rpc_${String(rpcCounter)}`;

      const rawResult = await new Promise<JsonRecord>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Collie Wire v2 RPC '${liveOp}' timed out after ${String(rpcTimeoutMs)}ms`));
        }, rpcTimeoutMs);
        pending.set(id, { resolve, reject, timer });

        try {
          ws.send(
            JSON.stringify({
              type: "rpc_request",
              id,
              op: liveOp,
              params: liveParams,
            }),
          );
        } catch (cause) {
          clearTimeout(timer);
          pending.delete(id);
          reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      });

      return translateLiveWireResultToDarius(req.op, rawResult, defaultMachineId);
    },

    async fetchSchema(): Promise<CollieWireSchemaDocument> {
      const response = await fetchFn(`${httpBaseUrl}/v2/schema`, {
        method: "GET",
        headers: { accept: "application/json" },
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`Collie GET /v2/schema failed: HTTP ${String(response.status)}`);
      }
      return parseCollieSchemaDocument(JSON.parse(text));
    },

    close(): void {
      resetSocket("client_closed");
    },

    isConnected(): boolean {
      return socket !== null && authenticated && socket.readyState === WsCtor.OPEN;
    },
  };
}
