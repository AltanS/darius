/**
 * Scoped HTTP, Automation Dashboard, Key Vault, and SEP-3415 MCP Events router
 * for the darius v2 Control Plane.
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { JsonValue } from "../../core/model.ts";
import {
  canAuthorizeOperation,
  parseCandleActionJson,
  type ApiOperation,
  type DashboardCandleSummary,
  type DashboardDjinnSummary,
  type DashboardSnapshot,
} from "../contracts/api.ts";
import type { CandleSeverity } from "../contracts/events.ts";
import { isFiniteNumber, isJsonRecord, isNonEmptyString, isString, parseJsonRecord } from "../contracts/json.ts";
import { validateMcpSubscribeRequest } from "../contracts/mcp-events.ts";
import { validateBranchHandoff } from "../contracts/sandbox.ts";
import {
  authenticateRequest,
  encryptVaultSecret,
  type AuthConfig,
  type AuthPrincipal,
} from "./auth.ts";
import { applyCandleAction, lightCandle } from "./candles.ts";
import { enqueueDjinnMessage, ensureWorkspaceMasterDjinn, spawnTaskDjinn } from "./djinn-engine.ts";
import type { McpEventsHub } from "./mcp-events-hub.ts";
import type { ControlPlaneStore, DjinnMessageRecord } from "./store.ts";
import {
  createStoreMemoryBackend,
  executeScopedMemoryQuery,
  type DuckDbSqlBackend,
} from "../memory/duckdb-memory.ts";

export interface HttpRequestInput {
  readonly method: string;
  readonly path: string;
  readonly host: string | null;
  readonly remoteIp: string;
  readonly authorization: string | null;
  readonly tailnetDevice: string | null;
  readonly body: string;
}

export interface HttpResponseOutput {
  readonly status: number;
  readonly body: JsonValue;
}

export interface ControlPlaneDeps {
  readonly store: ControlPlaneStore;
  readonly authConfig: AuthConfig;
  readonly eventsHub: McpEventsHub;
  readonly memoryBackend?: DuckDbSqlBackend;
  readonly onDjinnMessage?: (msg: DjinnMessageRecord) => void;
}

function jsonError(status: number, error: string): HttpResponseOutput {
  return { status, body: { ok: false, error } };
}

function requireAuth(
  principal: AuthPrincipal,
  operation: ApiOperation,
  targetWorkspaceId: string | null,
): HttpResponseOutput | null {
  const allowed = canAuthorizeOperation({
    heldScope: principal.scope,
    isHumanSession: principal.isHumanSession,
    operation,
    tokenWorkspaceId: principal.workspaceId,
    targetWorkspaceId,
  });
  return allowed ? null : jsonError(403, `forbidden: operation '${operation}' not permitted for principal`);
}

function buildDashboard(store: ControlPlaneStore): DashboardSnapshot {
  const runs = store.listRuns();
  const djinns: DashboardDjinnSummary[] = store.listDjinns().map((d) => {
    const active = runs.find((r) => r.djinnId === d.id && (r.status === "running" || r.status === "waiting_approval" || r.status === "waiting_human"));
    const spendToday = runs.filter((r) => r.djinnId === d.id).reduce((acc, r) => acc + r.costUsd, 0);
    return {
      id: d.id,
      workspaceId: d.workspaceId,
      role: d.role,
      title: d.title,
      status: d.status,
      harness: d.harness,
      model: d.model,
      pendingMessages: store.listPendingMessages(d.id).length,
      activeRunId: active?.id ?? null,
      spendTodayUsd: spendToday,
    };
  });

  const litCandles: DashboardCandleSummary[] = store
    .listCandles()
    .filter((c) => c.state === "lit")
    .map((c) => ({
      id: c.id,
      workspaceId: c.workspaceId,
      key: c.key,
      title: c.title,
      severity: c.severity,
      state: c.state,
      owningDjinnId: c.owningDjinnId,
      litAt: c.litAt,
    }));

  const pendingApprovals = store.listApprovals().filter((a) => a.status === "pending").length;
  const jobs = store.listJobs();
  const dueJobs = jobs.filter((j) => !j.paused && j.blockedReason === null && j.nextDueAt !== null).length;
  const failingVigils = jobs.filter((j) => j.triggerKind === "vigil" && j.consecutiveSameFailures > 0).length;
  const onlineWorkers = store.listWorkers().filter((w) => w.status === "online").length;

  return {
    generatedAt: new Date().toISOString(),
    djinns,
    litCandles,
    pendingApprovals,
    dueJobs,
    failingVigils,
    onlineWorkers,
  };
}

function isSeverity(value: string): value is CandleSeverity {
  return value === "critical" || value === "high" || value === "medium" || value === "low" || value === "info";
}

/** Pure HTTP request dispatcher for the Control Plane API and SEP-3415 MCP Events. */
export async function handleControlPlaneRequest(
  req: HttpRequestInput,
  deps: ControlPlaneDeps,
): Promise<HttpResponseOutput> {
  const path = req.path.split("?")[0] ?? req.path;

  if (req.method === "GET" && path === "/healthcheck") {
    return { status: 200, body: { ok: true, service: "darius-v2" } };
  }

  const auth = authenticateRequest(
    {
      host: req.host,
      remoteIp: req.remoteIp,
      authorization: req.authorization,
      tailnetDevice: req.tailnetDevice,
    },
    deps.authConfig,
    deps.store,
  );
  if (!auth.ok) return jsonError(auth.status, auth.error);
  const { principal } = auth;

  if (req.method === "GET" && path === "/v2/dashboard") {
    const denied = requireAuth(principal, "dashboard.read", null);
    if (denied !== null) return denied;
    const snap = buildDashboard(deps.store);
    return {
      status: 200,
      body: {
        generatedAt: snap.generatedAt,
        djinns: snap.djinns.map((d) => ({ ...d })),
        litCandles: snap.litCandles.map((c) => ({ ...c })),
        pendingApprovals: snap.pendingApprovals,
        dueJobs: snap.dueJobs,
        failingVigils: snap.failingVigils,
        onlineWorkers: snap.onlineWorkers,
      },
    };
  }

  // POST /v2/djinns/:idOrWorkspace/messages
  const msgMatch = /^\/v2\/djinns\/([^/]+)\/messages$/u.exec(path);
  if (req.method === "POST" && msgMatch !== null) {
    const target = decodeURIComponent(msgMatch[1] ?? "");
    const existing = deps.store.getDjinn(target) ?? ensureWorkspaceMasterDjinn(deps.store, target);
    const denied = requireAuth(principal, "djinn.steer", existing.workspaceId);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok || !isNonEmptyString(parsed.value.body)) return jsonError(400, "body must be a non-empty string");
    const branch = parsed.value.branchRef;
    const branchRef = branch === undefined || branch === null ? null : isNonEmptyString(branch) ? branch : null;

    const msg = enqueueDjinnMessage(deps.store, {
      djinnId: existing.id,
      senderKind: principal.isHumanSession ? "operator" : "mcp",
      senderId: principal.actorId,
      zone: principal.isHumanSession ? "trusted" : "untrusted",
      isHumanOperator: principal.isHumanSession,
      body: parsed.value.body,
      branchRef,
    });
    deps.onDjinnMessage?.(msg);
    return { status: 200, body: { ok: true, messageId: msg.id, djinnId: existing.id, seq: msg.seq } };
  }

  // POST /v2/djinns/:workspace/handoff
  const handoffMatch = /^\/v2\/djinns\/([^/]+)\/handoff$/u.exec(path);
  if (req.method === "POST" && handoffMatch !== null) {
    const wsId = decodeURIComponent(handoffMatch[1] ?? "");
    const denied = requireAuth(principal, "djinn.handoff", wsId);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.title) || !isNonEmptyString(rec.repoSlug) || !isNonEmptyString(rec.branchRef) || !isNonEmptyString(rec.baseCommitSha)) {
      return jsonError(400, "title, repoSlug, branchRef, and baseCommitSha are required");
    }
    const checked = validateBranchHandoff({
      repoSlug: rec.repoSlug,
      branchRef: rec.branchRef,
      baseCommitSha: rec.baseCommitSha,
      source: principal.isHumanSession ? "operator_manual" : "djinn",
    });
    if (!checked.ok) return jsonError(400, checked.error);
    const task = spawnTaskDjinn(deps.store, { workspaceId: wsId, title: rec.title, handoff: checked.value });
    return { status: 201, body: { ok: true, djinnId: task.id, branchRef: task.branchRef } };
  }

  // POST /v2/candles/light
  if (req.method === "POST" && path === "/v2/candles/light") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.workspaceId) || !isNonEmptyString(rec.key) || !isNonEmptyString(rec.title) || !isNonEmptyString(rec.body)) {
      return jsonError(400, "workspaceId, key, title, and body are required");
    }
    const sevRaw = isString(rec.severity) ? rec.severity : "medium";
    if (!isSeverity(sevRaw)) return jsonError(400, "invalid severity");
    const denied = requireAuth(principal, "candle.light", rec.workspaceId);
    if (denied !== null) return denied;

    const { candle } = lightCandle(deps.store, {
      workspaceId: rec.workspaceId,
      key: rec.key,
      title: rec.title,
      body: rec.body,
      severity: sevRaw,
    });
    deps.eventsHub.publish({
      name: "candle.lit",
      workspaceId: candle.workspaceId,
      data: { candleId: candle.id, workspaceId: candle.workspaceId, key: candle.key, title: candle.title, severity: candle.severity },
    });
    return { status: 200, body: { ok: true, candleId: candle.id, state: candle.state } };
  }

  // POST /v2/candles/action
  if (req.method === "POST" && path === "/v2/candles/action") {
    const parsed = parseCandleActionJson(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const act = parsed.value;
    const op: ApiOperation = act.action === "answer" ? "candle.answer" : act.action === "accept" ? "candle.accept" : "candle.out";
    const denied = requireAuth(principal, op, act.workspaceId);
    if (denied !== null) return denied;

    try {
      const { candle, event } = applyCandleAction(deps.store, {
        workspaceId: act.workspaceId,
        key: act.key,
        action: act.action,
        note: act.note,
        actorId: principal.actorId,
        isHumanOperator: principal.isHumanSession,
      });
      deps.eventsHub.publish({
        name: "candle.updated",
        workspaceId: candle.workspaceId,
        data: { candleId: candle.id, key: candle.key, state: candle.state, eventId: event.event_id },
      });
      return { status: 200, body: { ok: true, candleId: candle.id, state: candle.state, trustedEventId: candle.trustedEventId } };
    } catch (cause) {
      return jsonError(404, cause instanceof Error ? cause.message : String(cause));
    }
  }

  // POST /v2/keys (human-only vaulted workspace key store)
  if (req.method === "POST" && path === "/v2/keys") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    const wsId = rec.workspaceId === undefined || rec.workspaceId === null ? null : isNonEmptyString(rec.workspaceId) ? rec.workspaceId : null;
    const denied = requireAuth(principal, "policy.write", wsId);
    if (denied !== null) return denied;
    if (!isNonEmptyString(rec.provider) || !isNonEmptyString(rec.label) || !isNonEmptyString(rec.secret)) {
      return jsonError(400, "provider, label, and secret are required");
    }
    if (deps.authConfig.vaultMasterKeyHex === null) {
      return jsonError(500, "vault master key not configured");
    }
    const encrypted = encryptVaultSecret(rec.secret, deps.authConfig.vaultMasterKeyHex);
    const budget = isFiniteNumber(rec.monthlyBudgetUsd) ? rec.monthlyBudgetUsd : null;
    const saved = deps.store.upsertWorkspaceKey({
      id: `key_${randomUUID().slice(0, 12)}`,
      workspaceId: wsId,
      provider: rec.provider,
      label: rec.label,
      ciphertextHex: encrypted.ciphertextHex,
      nonceHex: encrypted.nonceHex,
      tagHex: encrypted.tagHex,
      monthlyBudgetUsd: budget,
      updatedAt: new Date().toISOString(),
    });
    return {
      status: 201,
      body: { ok: true, id: saved.id, workspaceId: saved.workspaceId, provider: saved.provider, label: saved.label },
    };
  }

  // GET /v2/keys (metadata only, never exposes plaintext or ciphertext)
  if (req.method === "GET" && path === "/v2/keys") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const keys = deps.store.listWorkspaceKeys().map((k) => ({
      id: k.id,
      workspaceId: k.workspaceId,
      provider: k.provider,
      label: k.label,
      monthlyBudgetUsd: k.monthlyBudgetUsd,
      updatedAt: k.updatedAt,
    }));
    return { status: 200, body: { ok: true, keys } };
  }

  // POST /v2/memory/query (read-only workspace-scoped DuckDB SQL query)
  if (req.method === "POST" && path === "/v2/memory/query") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.workspaceId) || !isNonEmptyString(rec.sql)) {
      return jsonError(400, "workspaceId and sql are required");
    }
    const denied = requireAuth(principal, "memory.query", rec.workspaceId);
    if (denied !== null) return denied;
    const maxRows = isFiniteNumber(rec.maxRows) ? rec.maxRows : undefined;
    const backend = deps.memoryBackend ?? createStoreMemoryBackend(deps.store);
    try {
      const res = await executeScopedMemoryQuery(backend, {
        workspaceId: rec.workspaceId,
        sql: rec.sql,
        maxRows,
      });
      if (!res.ok) return jsonError(400, res.error);
      return {
        status: 200,
        body: {
          ok: true,
          workspaceId: res.value.workspaceId,
          rows: [...res.value.rows],
          truncated: res.value.truncated,
          trustSummary: {
            trustedCount: res.value.trustSummary.trustedCount,
            untrustedCount: res.value.trustSummary.untrustedCount,
          },
          quoteNotice: res.value.quoteNotice,
        },
      };
    } catch (cause) {
      return jsonError(400, cause instanceof Error ? cause.message : String(cause));
    }
  }

  // SEP-3415 MCP Events: list, poll, subscribe, route
  if (req.method === "GET" && path === "/v2/mcp/events/list") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    return {
      status: 200,
      body: {
        events: deps.eventsHub.listDescriptors().map((d) => ({
          name: d.name,
          description: d.description,
          deliveryModes: [...d.deliveryModes],
        })),
      },
    };
  }

  if (req.method === "POST" && path === "/v2/mcp/events/poll") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const name = isNonEmptyString(parsed.value.name) ? parsed.value.name : "*";
    const cursor = isNonEmptyString(parsed.value.cursor) ? parsed.value.cursor : null;
    const limit = isFiniteNumber(parsed.value.limit) ? parsed.value.limit : 50;
    const result = deps.eventsHub.poll({ name, cursor, limit });
    return {
      status: 200,
      body: {
        events: result.events.map((e) => ({
          eventId: e.eventId,
          name: e.name,
          timestamp: e.timestamp,
          cursor: e.cursor,
          untrustedData: e.untrustedData,
          data: e.data,
        })),
        nextCursor: result.nextCursor,
        truncated: result.truncated,
      },
    };
  }

  if (req.method === "POST" && path === "/v2/mcp/events/subscribe") {
    const denied = requireAuth(principal, "fleet.read", null);
    if (denied !== null) return denied;
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const mode = parsed.value.deliveryMode;
    if (mode !== "poll" && mode !== "stream" && mode !== "webhook") {
      return jsonError(400, "deliveryMode must be 'poll', 'stream', or 'webhook'");
    }
    const check = validateMcpSubscribeRequest({
      name: isString(parsed.value.name) ? parsed.value.name : "",
      deliveryMode: mode,
      webhookUrl: isString(parsed.value.webhookUrl) ? parsed.value.webhookUrl : undefined,
      ttlSeconds: isFiniteNumber(parsed.value.ttlSeconds) ? parsed.value.ttlSeconds : undefined,
    });
    if (!check.ok) return jsonError(400, check.error);
    return { status: 201, body: { ok: true, subscriptionId: `sub_${randomUUID().slice(0, 12)}`, deliveryMode: mode } };
  }

  if (req.method === "POST" && path === "/v2/mcp/events/route") {
    const parsed = parseJsonRecord(req.body);
    if (!parsed.ok) return jsonError(400, parsed.error);
    const rec = parsed.value;
    if (!isNonEmptyString(rec.fromWorkspaceId) || !isNonEmptyString(rec.toWorkspaceId) || !isNonEmptyString(rec.eventName) || !isJsonRecord(rec.data)) {
      return jsonError(400, "fromWorkspaceId, toWorkspaceId, eventName, and data are required");
    }
    const denied = requireAuth(principal, "djinn.order", rec.fromWorkspaceId);
    if (denied !== null) return denied;
    const routed = deps.eventsHub.routeWorkspaceEvent(deps.store, {
      fromWorkspaceId: rec.fromWorkspaceId,
      toWorkspaceId: rec.toWorkspaceId,
      eventName: rec.eventName,
      data: rec.data,
    });
    if (routed === null) return jsonError(403, "no active approved cross-workspace MCP event edge matches");
    return { status: 200, body: { ok: true, eventId: routed.eventId, cursor: routed.cursor } };
  }

  return jsonError(404, `not found: ${req.method} ${path}`);
}

/** Node/Bun `http.createServer` request listener adapter including SSE for `/v2/mcp/events/stream`. */
export function createControlPlaneNodeHandler(
  deps: ControlPlaneDeps,
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const url = req.url ?? "/";
    const path = url.split("?")[0] ?? "/";
    const remoteIp = req.socket.remoteAddress ?? "";
    const host = isString(req.headers.host) ? req.headers.host : null;
    const authorization = isString(req.headers.authorization) ? req.headers.authorization : null;
    const rawDev = req.headers["x-tailnet-device"];
    const tailnetDevice = isString(rawDev) ? rawDev : null;

    if (req.method === "GET" && path === "/v2/mcp/events/stream") {
      const auth = authenticateRequest({ host, remoteIp, authorization, tailnetDevice }, deps.authConfig, deps.store);
      if (!auth.ok) {
        res.writeHead(auth.status, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: auth.error }));
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const unsub = deps.eventsHub.subscribeStream(null, (envelope) => {
        res.write(`id: ${envelope.cursor}\nevent: ${envelope.name}\ndata: ${JSON.stringify(envelope)}\n\n`);
      });
      req.on("close", unsub);
      return;
    }

    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      void (async () => {
        const out = await handleControlPlaneRequest(
          { method: req.method ?? "GET", path, host, remoteIp, authorization, tailnetDevice, body },
          deps,
        );
        res.writeHead(out.status, { "content-type": "application/json" }).end(JSON.stringify(out.body));
      })();
    });
  };
}
