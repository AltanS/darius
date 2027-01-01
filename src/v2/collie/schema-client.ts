/**
 * Typed Collie Wire v2 RPC client aligned with Collie v2 `/v2/schema`.
 *
 * Covers all 11 canonical ops (`runners.list`, `runners.discover`, `runners.doctor`,
 * `session.run`, `session.send`, `session.stop`, `session.chat`, `asks.post`,
 * `asks.list`, `warrant.verify`, `tree.publish`), carrying a signed `dispatch`
 * Warrant for execution ops and a separate narrow `candle_push` Warrant for
 * Collie Hill Candle/Ask pushes when configured.
 */

import type { JsonValue } from "../../core/model.ts";
import type { CandleSeverity } from "../contracts/events.ts";
import {
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyString,
  isString,
  type JsonRecord,
} from "../contracts/json.ts";
import type { OrderCause } from "../control-plane/store.ts";
import { parseCollieSchemaDocument } from "./ws-transport.ts";

export type CollieWireOpName =
  | "runners.list"
  | "runners.discover"
  | "runners.doctor"
  | "runners.propose"
  | "session.run"
  | "session.send"
  | "session.stop"
  | "session.chat"
  | "asks.post"
  | "asks.list"
  | "warrant.verify"
  | "tree.publish";

export type CollieWarrantScope = "dispatch" | "candle_push";

export interface CollieOpSchemaEntry {
  readonly op: CollieWireOpName;
  readonly warrantScope: CollieWarrantScope;
  readonly requiredParams: readonly string[];
  readonly description: string;
}

/** Canonical Collie Wire v2 `/v2/schema` op catalog verified by `scripts/gen_collie_wire_client.ts`. */
export const COLLIE_WIRE_V2_OPS: readonly CollieOpSchemaEntry[] = [
  {
    op: "runners.list",
    warrantScope: "dispatch",
    requiredParams: [],
    description: "List sanitized fleet runners, online status, buckets, and login health.",
  },
  {
    op: "runners.discover",
    warrantScope: "dispatch",
    requiredParams: [],
    description: "Trigger fresh runner discovery across connected Collie hosts.",
  },
  {
    op: "runners.doctor",
    warrantScope: "dispatch",
    requiredParams: ["runnerId"],
    description: "Run health and sandbox diagnostics for one runner.",
  },
  {
    op: "runners.propose",
    warrantScope: "dispatch",
    requiredParams: ["candidate_id", "project_id", "wake_trust"],
    description: "Propose a host-discovered runner candidate for signed human Hill approval into runners.d/.",
  },
  {
    op: "session.run",
    warrantScope: "dispatch",
    requiredParams: ["projectId", "orderId", "runnerId", "cause", "originPrincipal"],
    description: "Launch a sandboxed check, fast-path script, or agent session on a target runner.",
  },
  {
    op: "session.send",
    warrantScope: "dispatch",
    requiredParams: ["sessionId", "body"],
    description: "Send a follow-up steering input to a running Collie session.",
  },
  {
    op: "session.stop",
    warrantScope: "dispatch",
    requiredParams: ["sessionId"],
    description: "Gracefully stop an active Collie session.",
  },
  {
    op: "session.chat",
    warrantScope: "dispatch",
    requiredParams: ["sessionId", "message"],
    description: "Post a chat turn into an active interactive Collie session.",
  },
  {
    op: "asks.post",
    warrantScope: "candle_push",
    requiredParams: ["externalId", "projectId", "title", "body", "severity"],
    description: "Push a deduplicated Candle or approval ask onto Collie Hill.",
  },
  {
    op: "asks.list",
    warrantScope: "candle_push",
    requiredParams: [],
    description: "List active or recently resolved Collie Hill asks.",
  },
  {
    op: "warrant.verify",
    warrantScope: "dispatch",
    requiredParams: ["warrant"],
    description: "Verify a signed Collie Warrant token and return its scopes and expiry.",
  },
  {
    op: "tree.publish",
    warrantScope: "candle_push",
    requiredParams: ["screen_id", "title", "tree"],
    description: "Publish a Trick-safe Hub Tree screen (`tree/jobs`, `tree/tracker`, `tree/spend`) to Collie.",
  },
];

export type CollieRunnerStatus = "ready" | "needs_login" | "offline" | "degraded";
export type CollieSandboxMode = "bwrap_net_none" | "bwrap_egress" | "bwrap_net_proxy" | "container";

export interface CollieRunnerInfo {
  readonly runnerId: string;
  readonly machineId: string;
  readonly harness: string;
  readonly status: CollieRunnerStatus;
  readonly online: boolean;
  readonly sandboxMode: CollieSandboxMode;
  readonly bucket: string | null;
  readonly bucketPerHour: number | null;
  readonly loginCommand: string | null;
  readonly isFallbackApi: boolean;
}

export interface RunnersListRequest {
  readonly projectId?: string;
}

export interface RunnersListResponse {
  readonly ok: boolean;
  readonly runners: readonly CollieRunnerInfo[];
}

export interface RunnersDiscoverRequest {
  readonly machineId?: string;
}

export interface RunnersDiscoverResponse {
  readonly ok: boolean;
  readonly discoveredCount: number;
  readonly runners: readonly CollieRunnerInfo[];
}

export interface RunnersDoctorRequest {
  readonly runnerId: string;
  readonly machineId?: string;
}

export interface RunnersDoctorResponse {
  readonly ok: boolean;
  readonly runnerId: string;
  readonly healthy: boolean;
  readonly detail: string;
}

export interface SessionRunRequest {
  readonly projectId: string;
  readonly orderId: string;
  readonly runnerId: string;
  readonly machineId?: string;
  readonly cause: OrderCause;
  readonly originPrincipal: string;
  readonly sandboxMode?: CollieSandboxMode;
  readonly command?: string;
  readonly scriptPath?: string;
  readonly prompt?: string;
  readonly cwd?: string;
  readonly worktree?: boolean;
  readonly runEpoch?: number;
  readonly chainDepth?: number;
  readonly idempotencyKey?: string;
}

export type SessionRunStatus =
  | "running"
  | "completed"
  | "failed"
  | "human_held"
  | "needs_login"
  | "offline";

export interface SessionRunResponse {
  readonly ok: boolean;
  readonly sessionId: string | null;
  readonly status: SessionRunStatus;
  readonly exitCode: number | null;
  readonly summary: string | null;
  readonly failureReason: string | null;
  readonly holdReason: string | null;
  readonly costUsd: number;
}

export interface SessionSendRequest {
  readonly sessionId: string;
  readonly body: string;
}

export interface SessionSendResponse {
  readonly ok: boolean;
  readonly delivered: boolean;
}

export interface SessionStopRequest {
  readonly sessionId: string;
  readonly reason?: string;
}

export interface SessionStopResponse {
  readonly ok: boolean;
  readonly stopped: boolean;
}

export interface SessionChatRequest {
  readonly sessionId: string;
  readonly message: string;
}

export interface SessionChatResponse {
  readonly ok: boolean;
  readonly reply: string | null;
}

export interface AsksPostOption {
  readonly id: string;
  readonly label: string;
}

export interface AsksPostRequest {
  readonly externalId: string;
  readonly projectId: string;
  readonly workspaceSlug?: string;
  readonly kind?: "candle" | "approval";
  readonly key?: string;
  readonly title: string;
  readonly body: string;
  readonly severity: CandleSeverity;
  readonly options?: readonly AsksPostOption[];
  readonly allowFreeText?: boolean;
}

export interface AsksPostResponse {
  readonly ok: boolean;
  readonly askId: string;
  readonly externalId: string;
  readonly deduplicated: boolean;
}

export interface AsksListRequest {
  readonly projectId?: string;
  readonly status?: "open" | "answered" | "dismissed";
}

export interface CollieHillAskSummary {
  readonly askId: string;
  readonly externalId: string | null;
  readonly projectId: string;
  readonly title: string;
  readonly status: string;
}

export interface AsksListResponse {
  readonly ok: boolean;
  readonly asks: readonly CollieHillAskSummary[];
}

export interface WarrantVerifyRequest {
  readonly warrant: string;
}

export interface WarrantVerifyResponse {
  readonly ok: boolean;
  readonly valid: boolean;
  readonly scopes: readonly string[];
  readonly expiresAt: string | null;
}

export interface RunnersProposeRequest {
  readonly candidateId: string;
  readonly projectId: string;
  readonly wakeTrust: "human_verified";
  readonly name?: string;
  readonly targetRole?: "worker" | "brain";
  readonly unattended?: "never" | "boxed";
  readonly sandbox?: "bwrap_net_none" | "bwrap_egress";
}

export interface RunnersProposeResponse {
  readonly ok: boolean;
  readonly proposalId: string;
  readonly askId: string;
  readonly stanzaSha256: string;
}

export interface CollieTrickTreeNode {
  readonly kind: string;
  readonly id?: string;
  readonly text?: string;
  readonly attrs?: { readonly [k: string]: string };
  readonly kids?: readonly CollieTrickTreeNode[];
}

export interface TreePublishRequest {
  readonly screenId: "tree/jobs" | "tree/tracker" | "tree/spend";
  readonly title: string;
  readonly tree: CollieTrickTreeNode;
  readonly projectId?: string;
}

export interface TreePublishResponse {
  readonly ok: boolean;
  readonly publishedRef: string;
  readonly rev: number;
}

function serializeTrickTreeNode(node: CollieTrickTreeNode): JsonRecord {
  const out: { [k: string]: JsonValue } = {};
  out.kind = node.kind;
  if (node.id !== undefined) out.id = node.id;
  if (node.text !== undefined) out.text = node.text;
  if (node.attrs !== undefined) {
    const attrsObj: { [k: string]: JsonValue } = {};
    for (const [k, v] of Object.entries(node.attrs)) attrsObj[k] = v;
    out.attrs = attrsObj;
  }
  if (node.kids !== undefined && node.kids.length > 0) {
    out.kids = node.kids.map(serializeTrickTreeNode);
  }
  return out;
}

export interface CollieWireSchemaDocument {
  readonly version: number;
  readonly ops: readonly {
    readonly op: string;
    readonly requiredParams?: readonly string[];
  }[];
}

export interface CollieWireV2RpcCall {
  readonly op: CollieWireOpName;
  readonly warrant: string;
  readonly warrantScope: CollieWarrantScope;
  readonly params: JsonRecord;
}

export interface CollieWireV2RpcTransport {
  call(req: CollieWireV2RpcCall): Promise<JsonRecord>;
  fetchSchema?(): Promise<CollieWireSchemaDocument>;
}

export interface CollieWireV2ClientOptions {
  /** Base URL of Collie v2 HTTP Wire endpoint (required if `transport` is omitted). */
  readonly baseUrl?: string;
  /** Signed Collie `dispatch` Warrant used for runner, session, warrant, and tree ops. */
  readonly dispatchWarrant: string;
  /**
   * Optional map of immutable Collie `project_id` (`prj_<16hex>`) -> project-scoped
   * signed `dispatch` Warrant so multi-workspace hubs obey strict per-project Warrant scope.
   */
  readonly dispatchWarrantsByProject?: ReadonlyMap<string, string> | Readonly<Record<string, string>> | null;
  /**
   * Optional separate narrow `candle_push` Warrant used exclusively for `asks.post`,
   * `asks.list`, and `tree.publish` so Hill/Tree ops never carry dispatch privileges.
   */
  readonly candlePushWarrant?: string | null;
  /** Optional custom RPC transport (for tests or Unix socket adapters). */
  readonly transport?: CollieWireV2RpcTransport;
  /** Optional fetch override when using default HTTP transport. */
  readonly fetchFn?: typeof fetch;
}

export interface CollieWireV2Client {
  runnersList(params?: RunnersListRequest): Promise<RunnersListResponse>;
  runnersDiscover(params?: RunnersDiscoverRequest): Promise<RunnersDiscoverResponse>;
  runnersDoctor(params: RunnersDoctorRequest): Promise<RunnersDoctorResponse>;
  runnersPropose(params: RunnersProposeRequest): Promise<RunnersProposeResponse>;
  sessionRun(params: SessionRunRequest): Promise<SessionRunResponse>;
  sessionSend(params: SessionSendRequest): Promise<SessionSendResponse>;
  sessionStop(params: SessionStopRequest): Promise<SessionStopResponse>;
  sessionChat(params: SessionChatRequest): Promise<SessionChatResponse>;
  asksPost(params: AsksPostRequest): Promise<AsksPostResponse>;
  asksList(params?: AsksListRequest): Promise<AsksListResponse>;
  warrantVerify(params: WarrantVerifyRequest): Promise<WarrantVerifyResponse>;
  treePublish(params: TreePublishRequest): Promise<TreePublishResponse>;
  fetchSchema(): Promise<CollieWireSchemaDocument>;
}

function asRunnerStatus(val: JsonValue | undefined): CollieRunnerStatus {
  if (val === "ready" || val === "needs_login" || val === "offline" || val === "degraded") {
    return val;
  }
  return "offline";
}

function asSandboxMode(val: JsonValue | undefined): CollieSandboxMode {
  if (
    val === "bwrap_net_none" ||
    val === "bwrap_egress" ||
    val === "bwrap_net_proxy" ||
    val === "container"
  ) {
    return val;
  }
  return "bwrap_net_none";
}

function asSessionRunStatus(val: JsonValue | undefined): SessionRunStatus {
  if (
    val === "running" ||
    val === "completed" ||
    val === "failed" ||
    val === "human_held" ||
    val === "needs_login" ||
    val === "offline"
  ) {
    return val;
  }
  return "failed";
}

function sanitizeOptionalString(val: JsonValue | undefined, maxLen: number = 256): string | null {
  if (!isString(val)) return null;
  const trimmed = val.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, maxLen);
}

/**
 * Sanitize raw `runners.list` output to allowlisted typed fields only, stripping
 * any unexpected host metadata or sensitive fields before scheduling decisions.
 */
export function sanitizeRunnersList(raw: JsonValue | undefined): readonly CollieRunnerInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: CollieRunnerInfo[] = [];
  for (const item of raw) {
    if (!isJsonRecord(item)) continue;
    const runnerId = sanitizeOptionalString(item.runnerId ?? item.runner_id, 128);
    const machineId = sanitizeOptionalString(item.machineId ?? item.machine_id, 128);
    if (runnerId === null || machineId === null) continue;
    const status = asRunnerStatus(item.status);
    const onlineRaw = item.online;
    const online = isBoolean(onlineRaw) ? onlineRaw : status !== "offline";
    const bucket = sanitizeOptionalString(item.bucket, 64);
    const rawPerHour = item.bucketPerHour ?? item.bucket_per_hour;
    const bucketPerHour = isFiniteNumber(rawPerHour) && rawPerHour > 0 ? Math.floor(rawPerHour) : null;
    const loginCommand = sanitizeOptionalString(item.loginCommand ?? item.login_command, 256);
    const isFallbackApi = isBoolean(item.isFallbackApi)
      ? item.isFallbackApi
      : isBoolean(item.is_fallback_api)
        ? item.is_fallback_api
        : false;
    out.push({
      runnerId,
      machineId,
      harness: sanitizeOptionalString(item.harness, 64) ?? "collie",
      status: online ? status : "offline",
      online,
      sandboxMode: asSandboxMode(item.sandboxMode ?? item.sandbox_mode),
      bucket,
      bucketPerHour,
      loginCommand,
      isFallbackApi,
    });
  }
  return out;
}

function createHttpCollieRpcTransport(
  baseUrl: string,
  fetchFn: typeof fetch,
): CollieWireV2RpcTransport {
  const cleanBase = baseUrl.replace(/\/+$/u, "");
  return {
    async call(req: CollieWireV2RpcCall): Promise<JsonRecord> {
      const response = await fetchFn(`${cleanBase}/v2/rpc`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${req.warrant}`,
          "x-collie-warrant-scope": req.warrantScope,
        },
        body: JSON.stringify({
          op: req.op,
          params: req.params,
        }),
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`Collie Wire v2 op '${req.op}' failed: HTTP ${String(response.status)} ${text.slice(0, 200)}`);
      }
      const parsed: JsonValue = text.trim().length > 0 ? JSON.parse(text) : {};
      if (!isJsonRecord(parsed)) {
        throw new Error(`Collie Wire v2 op '${req.op}' returned non-object JSON`);
      }
      return parsed;
    },
    async fetchSchema(): Promise<CollieWireSchemaDocument> {
      const response = await fetchFn(`${cleanBase}/v2/schema`, {
        method: "GET",
        headers: { accept: "application/json" },
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`Collie Wire v2 GET /v2/schema failed: HTTP ${String(response.status)}`);
      }
      return parseCollieSchemaDocument(JSON.parse(text));
    },
  };
}

/** Create a strict typed Collie Wire v2 client with separate dispatch and narrow candle_push Warrants. */
export function createCollieWireV2Client(opts: CollieWireV2ClientOptions): CollieWireV2Client {
  if (!isNonEmptyString(opts.dispatchWarrant)) {
    throw new Error("dispatchWarrant must be a non-empty signed Warrant token");
  }
  const candleWarrant =
    opts.candlePushWarrant !== undefined && opts.candlePushWarrant !== null && opts.candlePushWarrant.trim().length > 0
      ? opts.candlePushWarrant.trim()
      : opts.dispatchWarrant;

  let transport: CollieWireV2RpcTransport;
  if (opts.transport !== undefined) {
    transport = opts.transport;
  } else {
    if (!isNonEmptyString(opts.baseUrl)) {
      throw new Error("CollieWireV2Client requires either baseUrl or transport");
    }
    transport = createHttpCollieRpcTransport(opts.baseUrl, opts.fetchFn ?? fetch);
  }

  const projectWarrants = new Map<string, string>();
  if (opts.dispatchWarrantsByProject !== undefined && opts.dispatchWarrantsByProject !== null) {
    const entries =
      opts.dispatchWarrantsByProject instanceof Map
        ? Array.from(opts.dispatchWarrantsByProject.entries())
        : Object.entries(opts.dispatchWarrantsByProject);
    for (const [projectId, token] of entries) {
      if (isNonEmptyString(projectId) && isNonEmptyString(token)) {
        projectWarrants.set(projectId.trim(), token.trim());
      }
    }
  }

  const callOp = (
    op: CollieWireOpName,
    warrantScope: CollieWarrantScope,
    params: JsonRecord,
  ): Promise<JsonRecord> => {
    let warrant: string;
    if (warrantScope === "candle_push") {
      warrant = candleWarrant;
    } else {
      const targetProject = isNonEmptyString(params.projectId)
        ? params.projectId.trim()
        : isNonEmptyString(params.project_id)
          ? params.project_id.trim()
          : null;
      const scoped = targetProject !== null ? projectWarrants.get(targetProject) : undefined;
      warrant = scoped ?? opts.dispatchWarrant;
    }
    return transport.call({ op, warrant, warrantScope, params });
  };

  return {
    async runnersList(params: RunnersListRequest = {}): Promise<RunnersListResponse> {
      const payload: { [k: string]: JsonValue } = {};
      if (params.projectId !== undefined) payload.projectId = params.projectId;
      const res = await callOp("runners.list", "dispatch", payload);
      return {
        ok: res.ok !== false,
        runners: sanitizeRunnersList(res.runners),
      };
    },

    async runnersDiscover(params: RunnersDiscoverRequest = {}): Promise<RunnersDiscoverResponse> {
      const payload: { [k: string]: JsonValue } = {};
      if (params.machineId !== undefined) payload.machineId = params.machineId;
      const res = await callOp("runners.discover", "dispatch", payload);
      const runners = sanitizeRunnersList(res.runners);
      return {
        ok: res.ok !== false,
        discoveredCount: isFiniteNumber(res.discoveredCount) ? res.discoveredCount : runners.length,
        runners,
      };
    },

    async runnersDoctor(params: RunnersDoctorRequest): Promise<RunnersDoctorResponse> {
      const payload: { [k: string]: JsonValue } = {};
      payload.runnerId = params.runnerId;
      if (params.machineId !== undefined) payload.machineId = params.machineId;
      const res = await callOp("runners.doctor", "dispatch", payload);
      return {
        ok: res.ok !== false,
        runnerId: isString(res.runnerId) ? res.runnerId : params.runnerId,
        healthy: isBoolean(res.healthy) ? res.healthy : res.ok === true,
        detail: isString(res.detail) ? res.detail : "",
      };
    },

    async sessionRun(params: SessionRunRequest): Promise<SessionRunResponse> {
      const payload: { [k: string]: JsonValue } = {};
      payload.projectId = params.projectId;
      payload.orderId = params.orderId;
      payload.runnerId = params.runnerId;
      payload.cause = params.cause;
      payload.originPrincipal = params.originPrincipal;
      if (params.machineId !== undefined) payload.machineId = params.machineId;
      if (params.sandboxMode !== undefined) payload.sandboxMode = params.sandboxMode;
      if (params.command !== undefined) payload.command = params.command;
      if (params.scriptPath !== undefined) payload.scriptPath = params.scriptPath;
      if (params.prompt !== undefined) payload.prompt = params.prompt;
      if (params.cwd !== undefined) payload.cwd = params.cwd;
      if (params.worktree !== undefined) payload.worktree = params.worktree;
      if (params.runEpoch !== undefined) payload.runEpoch = params.runEpoch;
      if (params.chainDepth !== undefined) payload.chainDepth = params.chainDepth;
      if (params.idempotencyKey !== undefined) payload.idempotencyKey = params.idempotencyKey;

      const res = await callOp("session.run", "dispatch", payload);
      const status = asSessionRunStatus(res.status);
      return {
        ok: isBoolean(res.ok) ? res.ok : status === "completed" || status === "running",
        sessionId: isString(res.sessionId) ? res.sessionId : null,
        status,
        exitCode: isFiniteNumber(res.exitCode) ? res.exitCode : null,
        summary: isString(res.summary) ? res.summary : null,
        failureReason: isString(res.failureReason) ? res.failureReason : null,
        holdReason: isString(res.holdReason) ? res.holdReason : null,
        costUsd: isFiniteNumber(res.costUsd) && res.costUsd >= 0 ? res.costUsd : 0,
      };
    },

    async sessionSend(params: SessionSendRequest): Promise<SessionSendResponse> {
      const res = await callOp("session.send", "dispatch", {
        sessionId: params.sessionId,
        body: params.body,
      });
      return {
        ok: res.ok !== false,
        delivered: isBoolean(res.delivered) ? res.delivered : res.ok !== false,
      };
    },

    async sessionStop(params: SessionStopRequest): Promise<SessionStopResponse> {
      const payload: { [k: string]: JsonValue } = {};
      payload.sessionId = params.sessionId;
      if (params.reason !== undefined) payload.reason = params.reason;
      const res = await callOp("session.stop", "dispatch", payload);
      return {
        ok: res.ok !== false,
        stopped: isBoolean(res.stopped) ? res.stopped : res.ok !== false,
      };
    },

    async sessionChat(params: SessionChatRequest): Promise<SessionChatResponse> {
      const res = await callOp("session.chat", "dispatch", {
        sessionId: params.sessionId,
        message: params.message,
      });
      return {
        ok: res.ok !== false,
        reply: isString(res.reply) ? res.reply : null,
      };
    },

    async asksPost(params: AsksPostRequest): Promise<AsksPostResponse> {
      const payload: { [k: string]: JsonValue } = {};
      payload.externalId = params.externalId;
      payload.projectId = params.projectId;
      payload.title = params.title;
      payload.body = params.body;
      payload.severity = params.severity;
      if (params.workspaceSlug !== undefined) payload.workspaceSlug = params.workspaceSlug;
      if (params.kind !== undefined) payload.kind = params.kind;
      if (params.key !== undefined) payload.key = params.key;
      if (params.options !== undefined) {
        payload.options = params.options.map((o) => ({ id: o.id, label: o.label }));
      }
      if (params.allowFreeText !== undefined) payload.allowFreeText = params.allowFreeText;

      const res = await callOp("asks.post", "candle_push", payload);
      return {
        ok: res.ok !== false,
        askId: isString(res.askId) ? res.askId : `ask:${params.externalId}`,
        externalId: isString(res.externalId) ? res.externalId : params.externalId,
        deduplicated: isBoolean(res.deduplicated) ? res.deduplicated : false,
      };
    },

    async asksList(params: AsksListRequest = {}): Promise<AsksListResponse> {
      const payload: { [k: string]: JsonValue } = {};
      if (params.projectId !== undefined) payload.projectId = params.projectId;
      if (params.status !== undefined) payload.status = params.status;
      const res = await callOp("asks.list", "candle_push", payload);
      const asks: CollieHillAskSummary[] = [];
      if (Array.isArray(res.asks)) {
        for (const item of res.asks) {
          if (!isJsonRecord(item) || !isString(item.askId)) continue;
          asks.push({
            askId: item.askId,
            externalId: isString(item.externalId) ? item.externalId : null,
            projectId: isString(item.projectId) ? item.projectId : "",
            title: isString(item.title) ? item.title : "",
            status: isString(item.status) ? item.status : "open",
          });
        }
      }
      return { ok: res.ok !== false, asks };
    },

    async warrantVerify(params: WarrantVerifyRequest): Promise<WarrantVerifyResponse> {
      const res = await callOp("warrant.verify", "dispatch", { warrant: params.warrant });
      const scopes = Array.isArray(res.scopes)
        ? res.scopes.filter((item): item is string => isString(item))
        : [];
      return {
        ok: res.ok !== false,
        valid: isBoolean(res.valid) ? res.valid : res.ok === true,
        scopes,
        expiresAt: isString(res.expiresAt) ? res.expiresAt : null,
      };
    },

    async runnersPropose(params: RunnersProposeRequest): Promise<RunnersProposeResponse> {
      const payload: { [k: string]: JsonValue } = {};
      payload.candidate_id = params.candidateId;
      payload.project_id = params.projectId;
      payload.wake_trust = params.wakeTrust;
      if (params.name !== undefined) payload.name = params.name;
      if (params.targetRole !== undefined) payload.target_role = params.targetRole;
      if (params.unattended !== undefined) payload.unattended = params.unattended;
      if (params.sandbox !== undefined) payload.sandbox = params.sandbox;
      const res = await callOp("runners.propose", "dispatch", payload);
      return {
        ok: res.ok !== false,
        proposalId: isString(res.proposal_id)
          ? res.proposal_id
          : isString(res.proposalId)
            ? res.proposalId
            : "",
        askId: isString(res.ask_id) ? res.ask_id : isString(res.askId) ? res.askId : "",
        stanzaSha256: isString(res.stanza_sha256)
          ? res.stanza_sha256
          : isString(res.stanzaSha256)
            ? res.stanzaSha256
            : "",
      };
    },

    async treePublish(params: TreePublishRequest): Promise<TreePublishResponse> {
      const payload: { [k: string]: JsonValue } = {};
      payload.screen_id = params.screenId;
      payload.title = params.title;
      payload.tree = serializeTrickTreeNode(params.tree);
      if (params.projectId !== undefined) payload.project_id = params.projectId;
      const res = await callOp("tree.publish", "candle_push", payload);
      return {
        ok: res.ok !== false,
        publishedRef: isString(res.screen_id)
          ? res.screen_id
          : isString(res.publishedRef)
            ? res.publishedRef
            : params.screenId,
        rev: isFiniteNumber(res.rev) ? res.rev : 1,
      };
    },

    async fetchSchema(): Promise<CollieWireSchemaDocument> {
      if (transport.fetchSchema !== undefined) {
        return transport.fetchSchema();
      }
      return {
        version: 2,
        ops: COLLIE_WIRE_V2_OPS.map((entry) => ({
          op: entry.op,
          requiredParams: [...entry.requiredParams],
        })),
      };
    },
  };
}
