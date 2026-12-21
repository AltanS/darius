/**
 * HTTP backend connecting `darius console` to a remote Control Plane API
 * (dashboard, Djinn mailbox, Candles, DuckDB memory, workspaces, vaulted keys, and model routing).
 */

import type { JsonValue } from "../../core/model.ts";
import { parseDashboardSnapshotJson, type DashboardSnapshot } from "../contracts/api.ts";
import type { ConsoleConfig } from "../contracts/console.ts";
import {
  isBoolean,
  isFiniteNumber,
  isJsonRecord,
  isString,
  parseJsonRecord,
  readStringArray,
} from "../contracts/json.ts";
import { errorMessage } from "../../runtime.ts";
import { tryNormalizeOrigin } from "../mcp/origin.ts";
import { loadConsoleConfig, readConsoleSecret } from "./config-store.ts";

export interface RemoteWorkspaceSummary {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly defaultIsolation: string;
}

export interface RemoteWorkerSummary {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly drivers: readonly string[];
  readonly protocolVersion: number;
  readonly lastHeartbeatAt: string;
}

export interface RemoteSchedulerSummary {
  readonly mode: string;
  readonly scheduledJobs: number;
  readonly activeJobs: number;
  readonly deduplication: string;
}

export interface RemoteWorkersOverview {
  readonly workers: readonly RemoteWorkerSummary[];
  readonly scheduler: RemoteSchedulerSummary;
}

export interface RemoteKeySummary {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly provider: string;
  readonly label: string;
  readonly monthlyBudgetUsd: number | null;
  readonly updatedAt: string;
}

export interface SaveRemoteKeyInput {
  readonly workspaceId: string | null;
  readonly provider: string;
  readonly label: string;
  readonly secret: string;
  readonly monthlyBudgetUsd: number | null;
}

export interface SaveRemoteKeyOutput {
  readonly ok: boolean;
  readonly id?: string;
  readonly workspaceId?: string | null;
  readonly provider?: string;
  readonly label?: string;
  readonly closedCandles?: readonly string[];
  readonly code?: string;
  readonly error?: string;
}

export interface RemoteModelOverrideSummary {
  readonly id: string;
  readonly workspaceId: string | null;
  readonly fromModel: string;
  readonly toModel: string;
  readonly approvedBy: string;
  readonly trustedEventId: string;
  readonly updatedAt: string;
}

export interface RemoteDiscoveredModel {
  readonly id: string;
  readonly provider: string;
  readonly displayName: string;
  readonly tier: string;
  readonly inputTokenLimit: number | null;
  readonly outputTokenLimit: number | null;
  readonly description: string | null;
}

export interface RemoteProviderModelCatalog {
  readonly provider: string;
  readonly status: "ok" | "error";
  readonly fetchedAt: string;
  readonly error: string | null;
  readonly models: readonly RemoteDiscoveredModel[];
}

export interface FetchAvailableModelsInput {
  readonly workspace?: string | null;
  readonly provider?: string | null;
  readonly refresh?: boolean;
}

export interface FetchAvailableModelsOutput {
  readonly ok: boolean;
  readonly providers: readonly RemoteProviderModelCatalog[];
  readonly overrides: readonly RemoteModelOverrideSummary[];
  readonly error?: string;
}

export interface RemoteSuggestedRemap {
  readonly provider: string;
  readonly targetModel: string;
  readonly tier: string;
}

export interface RemoteModelResolveInput {
  readonly workspace: string;
  readonly requested: string | readonly string[];
  readonly lightCandle: boolean;
  readonly ritualSlug?: string;
}

export interface RemoteModelResolveOutput {
  readonly ok: boolean;
  readonly resolved: boolean;
  readonly provider?: string;
  readonly model?: string;
  readonly tier?: string;
  readonly source?: string;
  readonly reason?: string;
  readonly requested?: string;
  readonly missingProvider?: string;
  readonly availableProviders?: readonly string[];
  readonly suggestedRemaps?: readonly RemoteSuggestedRemap[];
  readonly candleKey?: string | null;
  readonly error?: string;
}

export interface SaveRemoteModelOverrideInput {
  readonly workspace: string;
  readonly fromModel: string;
  readonly toModel: string;
  readonly scope: "workspace" | "global";
}

export interface SaveRemoteModelOverrideOutput {
  readonly ok: boolean;
  readonly override?: RemoteModelOverrideSummary;
  readonly trustedEventId?: string;
  readonly closedCandleKey?: string | null;
  readonly code?: string;
  readonly error?: string;
}

export interface DeleteRemoteModelOverrideInput {
  readonly workspace: string;
  readonly fromModel: string;
  readonly scope: "workspace" | "global";
}

export interface DeleteRemoteModelOverrideOutput {
  readonly ok: boolean;
  readonly deleted: boolean;
  readonly code?: string;
  readonly error?: string;
}

export interface RemoteDjinnThreadMessage {
  readonly id: string;
  readonly role: "operator" | "djinn" | "system";
  readonly zone: string;
  readonly body: string;
  readonly model: string | null;
  readonly costUsd: number | null;
  readonly toolsUsed: readonly string[];
  readonly createdAt: string;
}

export interface RemoteDjinnThread {
  readonly djinnId: string | null;
  readonly status: string | null;
  readonly messages: readonly RemoteDjinnThreadMessage[];
  readonly pendingCount: number;
}

export interface RemoteEventSinkStatus {
  readonly configured: boolean;
  readonly bucket: string | null;
  readonly region: string | null;
  readonly endpoint: string | null;
  readonly prefix: string;
  readonly flushIntervalMs: number | null;
  readonly duckdbAvailable: boolean;
  readonly unflushedCount: number;
  readonly lastFlushAt: string | null;
  readonly lastFlushedCount: number;
  readonly lastFormat: string | null;
  readonly lastError: string | null;
}

export interface FlushRemoteEventSinkOutput {
  readonly ok: boolean;
  readonly flushedCount: number;
  readonly partitionCount: number;
  readonly keys: readonly string[];
  readonly format: string | null;
  readonly error?: string;
}

export interface ConsoleBackend {
  fetchDashboard(cfg: ConsoleConfig): Promise<DashboardSnapshot | null>;
  sendDjinnMessage(cfg: ConsoleConfig, workspace: string, body: string): Promise<string>;
  getDjinnThread?(cfg: ConsoleConfig, target: string, limit?: number): Promise<RemoteDjinnThread | null>;
  applyCandleAction(
    cfg: ConsoleConfig,
    opts: {
      readonly workspace: string;
      readonly key: string;
      readonly action: "answer" | "accept" | "out";
      readonly note: string | null;
    },
  ): Promise<string>;
  queryMemory?(cfg: ConsoleConfig, workspace: string, sql: string): Promise<readonly string[]>;
  getEventSinkStatus?(cfg: ConsoleConfig): Promise<RemoteEventSinkStatus | null>;
  flushEventSink?(cfg: ConsoleConfig): Promise<FlushRemoteEventSinkOutput>;
  listWorkspaces?(cfg: ConsoleConfig): Promise<readonly RemoteWorkspaceSummary[] | null>;
  listWorkers?(cfg: ConsoleConfig): Promise<RemoteWorkersOverview | null>;
  listRemoteKeys?(cfg: ConsoleConfig): Promise<readonly RemoteKeySummary[] | null>;
  saveRemoteKey?(cfg: ConsoleConfig, input: SaveRemoteKeyInput): Promise<SaveRemoteKeyOutput>;
  listModelOverrides?(cfg: ConsoleConfig, workspace: string): Promise<readonly RemoteModelOverrideSummary[] | null>;
  fetchAvailableModels?(cfg: ConsoleConfig, input?: FetchAvailableModelsInput): Promise<FetchAvailableModelsOutput>;
  resolveModel?(cfg: ConsoleConfig, input: RemoteModelResolveInput): Promise<RemoteModelResolveOutput>;
  saveModelOverride?(cfg: ConsoleConfig, input: SaveRemoteModelOverrideInput): Promise<SaveRemoteModelOverrideOutput>;
  deleteModelOverride?(cfg: ConsoleConfig, input: DeleteRemoteModelOverrideInput): Promise<DeleteRemoteModelOverrideOutput>;
}

function remoteBase(cfg: ConsoleConfig): string | null {
  if (cfg.mode !== "remote" || cfg.db.remoteUrl === null) return null;
  return cfg.db.remoteUrl.replace(/\/+$/u, "");
}

function buildHeaders(cfg: ConsoleConfig): Headers {
  const headers = new Headers({ "content-type": "application/json" });
  if (cfg.auth.mode === "token") {
    const targetOrigin = tryNormalizeOrigin(cfg.db.remoteUrl);
    const savedOrigin = tryNormalizeOrigin(loadConsoleConfig().db.remoteUrl);
    if (targetOrigin !== null && (savedOrigin === null || savedOrigin === targetOrigin)) {
      const token = readConsoleSecret("control_plane_token");
      if (token !== null) headers.set("authorization", `Bearer ${token}`);
    }
  }
  return headers;
}

function extractApiErrorCode(text: string): string | undefined {
  const parsed = parseJsonRecord(text);
  if (parsed.ok && isString(parsed.value.code) && parsed.value.code.trim().length > 0) {
    return parsed.value.code.trim();
  }
  return undefined;
}

function extractApiError(text: string, status: number, baseUrl?: string | null): string {
  const parsed = parseJsonRecord(text);
  const uiBase = baseUrl !== undefined && baseUrl !== null && baseUrl.length > 0 ? `${baseUrl}/v2/ui` : "/v2/ui";
  if (parsed.ok) {
    const code = isString(parsed.value.code) ? parsed.value.code : "";
    if (code === "approver_device_required") {
      return `HTTP ${String(status)} (approver_device_required): this action requires an approver device. Open ${uiBase} on your approver device.`;
    }
    if (code === "passkey_required") {
      return `HTTP ${String(status)} (passkey_required): open ${uiBase} to complete passkey step-up.`;
    }
    if (isString(parsed.value.error)) return `HTTP ${String(status)}: ${parsed.value.error}`;
  }
  return `HTTP ${String(status)}`;
}

function parseOverrideSummary(raw: JsonValue): RemoteModelOverrideSummary | null {
  if (!isJsonRecord(raw)) return null;
  if (
    !isString(raw.id) ||
    !isString(raw.fromModel) ||
    !isString(raw.toModel) ||
    !isString(raw.approvedBy) ||
    !isString(raw.trustedEventId) ||
    !isString(raw.updatedAt)
  ) {
    return null;
  }
  const workspaceId = isString(raw.workspaceId) ? raw.workspaceId : null;
  return {
    id: raw.id,
    workspaceId,
    fromModel: raw.fromModel,
    toModel: raw.toModel,
    approvedBy: raw.approvedBy,
    trustedEventId: raw.trustedEventId,
    updatedAt: raw.updatedAt,
  };
}

/** Default HTTP backend connecting `darius console` to the Control Plane API. */
export function createHttpConsoleBackend(opts?: { readonly fetchFn?: typeof fetch }): ConsoleBackend {
  const doFetch = opts?.fetchFn ?? fetch;

  return {
    async fetchDashboard(cfg) {
      const base = remoteBase(cfg);
      if (base === null) return null;
      try {
        const res = await doFetch(`${base}/v2/dashboard`, { headers: buildHeaders(cfg) });
        if (!res.ok) return null;
        const parsed = parseDashboardSnapshotJson(await res.text());
        return parsed.ok ? parsed.value : null;
      } catch {
        return null;
      }
    },

    async sendDjinnMessage(cfg, workspace, body) {
      const base = remoteBase(cfg);
      if (base === null) {
        return `Queued locally (no remote Control Plane configured): [${workspace}] ${body}`;
      }
      try {
        const res = await doFetch(`${base}/v2/djinns/${encodeURIComponent(workspace)}/messages`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify({ body }),
        });
        if (!res.ok) return `Control Plane returned ${extractApiError(await res.text(), res.status)}.`;
        return `Delivered to ${workspace} Djinn mailbox.`;
      } catch (cause) {
        return `Failed to reach Control Plane: ${errorMessage(cause)}`;
      }
    },

    async getDjinnThread(cfg, target, limit = 30) {
      const base = remoteBase(cfg);
      if (base === null) return null;
      try {
        const res = await doFetch(
          `${base}/v2/djinns/${encodeURIComponent(target)}/thread?limit=${String(limit)}`,
          { method: "GET", headers: buildHeaders(cfg) },
        );
        if (!res.ok) return null;
        const parsed = parseJsonRecord(await res.text());
        if (!parsed.ok) return null;
        const rawDjinn = isJsonRecord(parsed.value.djinn) ? parsed.value.djinn : null;
        const rawMsgs = Array.isArray(parsed.value.messages) ? parsed.value.messages : [];
        const messages: RemoteDjinnThreadMessage[] = [];
        for (const item of rawMsgs) {
          if (!isJsonRecord(item) || !isString(item.body)) continue;
          const role: "operator" | "djinn" | "system" =
            item.role === "operator" || item.role === "djinn" || item.role === "system" ? item.role : "djinn";
          messages.push({
            id: isString(item.id) ? item.id : "",
            role,
            zone: isString(item.zone) ? item.zone : "untrusted",
            body: item.body,
            model: isString(item.model) ? item.model : null,
            costUsd: isFiniteNumber(item.costUsd) ? item.costUsd : null,
            toolsUsed: Array.isArray(item.toolsUsed) ? item.toolsUsed.filter((t): t is string => isString(t)) : [],
            createdAt: isString(item.createdAt) ? item.createdAt : "",
          });
        }
        return {
          djinnId: rawDjinn !== null && isString(rawDjinn.id) ? rawDjinn.id : null,
          status: rawDjinn !== null && isString(rawDjinn.status) ? rawDjinn.status : null,
          messages,
          pendingCount: isFiniteNumber(parsed.value.pendingCount) ? parsed.value.pendingCount : 0,
        };
      } catch {
        return null;
      }
    },

    async applyCandleAction(cfg, actionOpts) {
      const base = remoteBase(cfg);
      if (base === null) return "Cannot update Candle without a connected Control Plane (/db remote <url>).";
      try {
        const res = await doFetch(`${base}/v2/candles/action`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify({
            workspaceId: actionOpts.workspace,
            key: actionOpts.key,
            action: actionOpts.action,
            note: actionOpts.note,
          }),
        });
        if (!res.ok) return `Control Plane returned ${extractApiError(await res.text(), res.status, base)}.`;
        return `Candle ${actionOpts.workspace}/${actionOpts.key} updated (${actionOpts.action}).`;
      } catch (cause) {
        return `Failed to reach Control Plane: ${errorMessage(cause)}`;
      }
    },

    async queryMemory(cfg, workspace, sql) {
      const base = remoteBase(cfg);
      if (base === null) return ["Cannot query memory without a connected Control Plane (/db remote <url>)."];
      try {
        const res = await doFetch(`${base}/v2/memory/query`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify({ workspaceId: workspace, sql, maxRows: 50 }),
        });
        const text = await res.text();
        if (!res.ok) return [`Control Plane returned HTTP ${String(res.status)}: ${text}`];
        return [text];
      } catch (cause) {
        return [`Failed to reach Control Plane: ${errorMessage(cause)}`];
      }
    },

    async getEventSinkStatus(cfg) {
      const base = remoteBase(cfg);
      if (base === null) return null;
      try {
        const res = await doFetch(`${base}/v2/memory/sink-status`, { headers: buildHeaders(cfg) });
        if (!res.ok) return null;
        const parsed = parseJsonRecord(await res.text());
        if (!parsed.ok || !isJsonRecord(parsed.value.sink)) return null;
        const s = parsed.value.sink;
        return {
          configured: s.configured === true,
          bucket: isString(s.bucket) ? s.bucket : null,
          region: isString(s.region) ? s.region : null,
          endpoint: isString(s.endpoint) ? s.endpoint : null,
          prefix: isString(s.prefix) ? s.prefix : "darius/events/",
          flushIntervalMs: isFiniteNumber(s.flushIntervalMs) ? s.flushIntervalMs : null,
          duckdbAvailable: s.duckdbAvailable === true,
          unflushedCount: isFiniteNumber(s.unflushedCount) ? s.unflushedCount : 0,
          lastFlushAt: isString(s.lastFlushAt) ? s.lastFlushAt : null,
          lastFlushedCount: isFiniteNumber(s.lastFlushedCount) ? s.lastFlushedCount : 0,
          lastFormat: isString(s.lastFormat) ? s.lastFormat : null,
          lastError: isString(s.lastError) ? s.lastError : null,
        };
      } catch {
        return null;
      }
    },

    async flushEventSink(cfg) {
      const base = remoteBase(cfg);
      if (base === null) {
        return { ok: false, flushedCount: 0, partitionCount: 0, keys: [], format: null, error: "not in remote mode (/db remote <url>)" };
      }
      try {
        const res = await doFetch(`${base}/v2/memory/flush`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: "{}",
        });
        const text = await res.text();
        if (!res.ok) {
          return { ok: false, flushedCount: 0, partitionCount: 0, keys: [], format: null, error: extractApiError(text, res.status, base) };
        }
        const parsed = parseJsonRecord(text);
        if (!parsed.ok) {
          return { ok: false, flushedCount: 0, partitionCount: 0, keys: [], format: null, error: "invalid JSON from Control Plane" };
        }
        const keys: string[] = [];
        let format: string | null = null;
        if (Array.isArray(parsed.value.partitions)) {
          for (const part of parsed.value.partitions) {
            if (!isJsonRecord(part)) continue;
            if (isString(part.key)) keys.push(part.key);
            if (format === null && isString(part.format)) format = part.format;
          }
        }
        return {
          ok: true,
          flushedCount: isFiniteNumber(parsed.value.flushedCount) ? parsed.value.flushedCount : 0,
          partitionCount: keys.length,
          keys,
          format,
        };
      } catch (cause) {
        return { ok: false, flushedCount: 0, partitionCount: 0, keys: [], format: null, error: errorMessage(cause) };
      }
    },

    async listWorkspaces(cfg) {
      const base = remoteBase(cfg);
      if (base === null) return null;
      try {
        const res = await doFetch(`${base}/v2/workspaces`, { headers: buildHeaders(cfg) });
        if (!res.ok) return null;
        const parsed = parseJsonRecord(await res.text());
        if (!parsed.ok || !Array.isArray(parsed.value.workspaces)) return null;
        const out: RemoteWorkspaceSummary[] = [];
        for (const item of parsed.value.workspaces) {
          if (!isJsonRecord(item)) continue;
          if (!isString(item.id) || !isString(item.slug) || !isString(item.displayName)) continue;
          out.push({
            id: item.id,
            slug: item.slug,
            displayName: item.displayName,
            defaultIsolation: isString(item.defaultIsolation) ? item.defaultIsolation : "container",
          });
        }
        return out;
      } catch {
        return null;
      }
    },

    async listWorkers(cfg) {
      const base = remoteBase(cfg);
      if (base === null) return null;
      try {
        const res = await doFetch(`${base}/v2/workers`, { headers: buildHeaders(cfg) });
        if (!res.ok) return null;
        const parsed = parseJsonRecord(await res.text());
        if (!parsed.ok || !Array.isArray(parsed.value.workers)) return null;
        const workers: RemoteWorkerSummary[] = [];
        for (const item of parsed.value.workers) {
          if (!isJsonRecord(item)) continue;
          if (!isString(item.id) || !isString(item.name) || !isString(item.status) || !isString(item.lastHeartbeatAt)) continue;
          workers.push({
            id: item.id,
            name: item.name,
            status: item.status,
            drivers: readStringArray(item.drivers) ?? [],
            protocolVersion: isFiniteNumber(item.protocolVersion) ? item.protocolVersion : 1,
            lastHeartbeatAt: item.lastHeartbeatAt,
          });
        }
        const rawSched = isJsonRecord(parsed.value.scheduler) ? parsed.value.scheduler : {};
        const scheduler: RemoteSchedulerSummary = {
          mode: isString(rawSched.mode) ? rawSched.mode : "central",
          scheduledJobs: isFiniteNumber(rawSched.scheduledJobs) ? rawSched.scheduledJobs : 0,
          activeJobs: isFiniteNumber(rawSched.activeJobs) ? rawSched.activeJobs : 0,
          deduplication: isString(rawSched.deduplication) ? rawSched.deduplication : "idempotent-single-worker",
        };
        return { workers, scheduler };
      } catch {
        return null;
      }
    },

    async listRemoteKeys(cfg) {
      const base = remoteBase(cfg);
      if (base === null) return null;
      try {
        const res = await doFetch(`${base}/v2/keys`, { headers: buildHeaders(cfg) });
        if (!res.ok) return null;
        const parsed = parseJsonRecord(await res.text());
        if (!parsed.ok || !Array.isArray(parsed.value.keys)) return null;
        const out: RemoteKeySummary[] = [];
        for (const item of parsed.value.keys) {
          if (!isJsonRecord(item)) continue;
          if (!isString(item.id) || !isString(item.provider) || !isString(item.label) || !isString(item.updatedAt)) continue;
          out.push({
            id: item.id,
            workspaceId: isString(item.workspaceId) ? item.workspaceId : null,
            provider: item.provider,
            label: item.label,
            monthlyBudgetUsd: isFiniteNumber(item.monthlyBudgetUsd) ? item.monthlyBudgetUsd : null,
            updatedAt: item.updatedAt,
          });
        }
        return out;
      } catch {
        return null;
      }
    },

    async saveRemoteKey(cfg, input) {
      const base = remoteBase(cfg);
      if (base === null) return { ok: false, error: "not in remote mode (/db remote <url>)" };
      try {
        const res = await doFetch(`${base}/v2/keys`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify({
            workspaceId: input.workspaceId,
            provider: input.provider,
            label: input.label,
            secret: input.secret,
            monthlyBudgetUsd: input.monthlyBudgetUsd,
          }),
        });
        const text = await res.text();
        if (!res.ok) {
          return {
            ok: false,
            code: extractApiErrorCode(text),
            error: extractApiError(text, res.status, base),
          };
        }
        const parsed = parseJsonRecord(text);
        if (!parsed.ok) return { ok: false, error: "invalid JSON from Control Plane" };
        const closed = readStringArray(parsed.value.closedCandles) ?? [];
        return {
          ok: true,
          id: isString(parsed.value.id) ? parsed.value.id : undefined,
          workspaceId: isString(parsed.value.workspaceId) ? parsed.value.workspaceId : null,
          provider: isString(parsed.value.provider) ? parsed.value.provider : input.provider,
          label: isString(parsed.value.label) ? parsed.value.label : input.label,
          closedCandles: closed,
        };
      } catch (cause) {
        return { ok: false, error: errorMessage(cause) };
      }
    },

    async listModelOverrides(cfg, workspace) {
      const base = remoteBase(cfg);
      if (base === null) return null;
      try {
        const res = await doFetch(`${base}/v2/workspaces/${encodeURIComponent(workspace)}/model-overrides`, {
          headers: buildHeaders(cfg),
        });
        if (!res.ok) return null;
        const parsed = parseJsonRecord(await res.text());
        if (!parsed.ok || !Array.isArray(parsed.value.overrides)) return null;
        const out: RemoteModelOverrideSummary[] = [];
        for (const item of parsed.value.overrides) {
          const parsedItem = parseOverrideSummary(item);
          if (parsedItem !== null) out.push(parsedItem);
        }
        return out;
      } catch {
        return null;
      }
    },

    async fetchAvailableModels(cfg, input) {
      const base = remoteBase(cfg);
      if (base === null) {
        return { ok: false, providers: [], overrides: [], error: "not in remote mode (/db remote <url>)" };
      }
      try {
        const params = new URLSearchParams();
        if (input?.workspace !== undefined && input.workspace !== null && input.workspace.length > 0) {
          params.set("workspace", input.workspace);
        }
        if (input?.provider !== undefined && input.provider !== null && input.provider.length > 0) {
          params.set("provider", input.provider);
        }
        if (input?.refresh === true) params.set("refresh", "1");
        const qs = params.toString();
        const url = qs.length === 0 ? `${base}/v2/models` : `${base}/v2/models?${qs}`;
        const res = await doFetch(url, { headers: buildHeaders(cfg) });
        const text = await res.text();
        if (!res.ok) return { ok: false, providers: [], overrides: [], error: extractApiError(text, res.status) };
        const parsed = parseJsonRecord(text);
        if (!parsed.ok) return { ok: false, providers: [], overrides: [], error: "invalid JSON from Control Plane" };

        const providers: RemoteProviderModelCatalog[] = [];
        if (Array.isArray(parsed.value.providers)) {
          for (const rawProv of parsed.value.providers) {
            if (!isJsonRecord(rawProv) || !isString(rawProv.provider) || !isString(rawProv.fetchedAt)) continue;
            const status = rawProv.status === "ok" ? "ok" : "error";
            const models: RemoteDiscoveredModel[] = [];
            if (Array.isArray(rawProv.models)) {
              for (const rawModel of rawProv.models) {
                if (!isJsonRecord(rawModel) || !isString(rawModel.id) || !isString(rawModel.displayName)) continue;
                models.push({
                  id: rawModel.id,
                  provider: isString(rawModel.provider) ? rawModel.provider : rawProv.provider,
                  displayName: rawModel.displayName,
                  tier: isString(rawModel.tier) ? rawModel.tier : "balanced",
                  inputTokenLimit: isFiniteNumber(rawModel.inputTokenLimit) ? rawModel.inputTokenLimit : null,
                  outputTokenLimit: isFiniteNumber(rawModel.outputTokenLimit) ? rawModel.outputTokenLimit : null,
                  description: isString(rawModel.description) ? rawModel.description : null,
                });
              }
            }
            providers.push({
              provider: rawProv.provider,
              status,
              fetchedAt: rawProv.fetchedAt,
              error: isString(rawProv.error) ? rawProv.error : null,
              models,
            });
          }
        }

        const overrides: RemoteModelOverrideSummary[] = [];
        if (Array.isArray(parsed.value.overrides)) {
          for (const item of parsed.value.overrides) {
            const parsedItem = parseOverrideSummary(item);
            if (parsedItem !== null) overrides.push(parsedItem);
          }
        }
        return { ok: true, providers, overrides };
      } catch (cause) {
        return { ok: false, providers: [], overrides: [], error: errorMessage(cause) };
      }
    },

    async resolveModel(cfg, input) {
      const base = remoteBase(cfg);
      if (base === null) return { ok: false, resolved: false, error: "not in remote mode (/db remote <url>)" };
      try {
        const res = await doFetch(`${base}/v2/workspaces/${encodeURIComponent(input.workspace)}/model-resolve`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify({
            requested: input.requested,
            lightCandle: input.lightCandle,
            ritualSlug: input.ritualSlug ?? "console-check",
          }),
        });
        const text = await res.text();
        const parsed = parseJsonRecord(text);
        if (!parsed.ok) return { ok: false, resolved: false, error: extractApiError(text, res.status) };
        const rec = parsed.value;
        if (res.ok && rec.resolved === true && isJsonRecord(rec.selection)) {
          const sel = rec.selection;
          return {
            ok: true,
            resolved: true,
            provider: isString(sel.provider) ? sel.provider : undefined,
            model: isString(sel.model) ? sel.model : undefined,
            tier: isString(sel.tier) ? sel.tier : undefined,
            source: isString(sel.source) ? sel.source : undefined,
            requested: isString(sel.requested) ? sel.requested : undefined,
          };
        }
        if (res.status === 422 && isJsonRecord(rec.failure)) {
          const fail = rec.failure;
          const remaps: RemoteSuggestedRemap[] = [];
          if (Array.isArray(fail.suggestedRemaps)) {
            for (const s of fail.suggestedRemaps) {
              if (!isJsonRecord(s)) continue;
              if (!isString(s.provider) || !isString(s.targetModel) || !isString(s.tier)) continue;
              remaps.push({ provider: s.provider, targetModel: s.targetModel, tier: s.tier });
            }
          }
          const candleKey = isJsonRecord(rec.candle) && isString(rec.candle.key) ? rec.candle.key : null;
          return {
            ok: false,
            resolved: false,
            reason: isString(fail.reason) ? fail.reason : undefined,
            requested: isString(fail.requested) ? fail.requested : undefined,
            missingProvider: isString(fail.missingProvider) ? fail.missingProvider : undefined,
            availableProviders: readStringArray(fail.availableProviders) ?? [],
            suggestedRemaps: remaps,
            candleKey,
          };
        }
        return { ok: false, resolved: false, error: extractApiError(text, res.status) };
      } catch (cause) {
        return { ok: false, resolved: false, error: errorMessage(cause) };
      }
    },

    async saveModelOverride(cfg, input) {
      const base = remoteBase(cfg);
      if (base === null) return { ok: false, error: "not in remote mode (/db remote <url>)" };
      try {
        const res = await doFetch(`${base}/v2/workspaces/${encodeURIComponent(input.workspace)}/model-overrides`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify({
            fromModel: input.fromModel,
            toModel: input.toModel,
            scope: input.scope,
          }),
        });
        const text = await res.text();
        if (!res.ok) {
          return {
            ok: false,
            code: extractApiErrorCode(text),
            error: extractApiError(text, res.status, base),
          };
        }
        const parsed = parseJsonRecord(text);
        if (!parsed.ok) return { ok: false, error: "invalid JSON from Control Plane" };
        const override = parseOverrideSummary(parsed.value.override ?? null) ?? undefined;
        return {
          ok: true,
          override,
          trustedEventId: isString(parsed.value.trustedEventId) ? parsed.value.trustedEventId : undefined,
          closedCandleKey: isString(parsed.value.closedCandleKey) ? parsed.value.closedCandleKey : null,
        };
      } catch (cause) {
        return { ok: false, error: errorMessage(cause) };
      }
    },

    async deleteModelOverride(cfg, input) {
      const base = remoteBase(cfg);
      if (base === null) return { ok: false, deleted: false, error: "not in remote mode (/db remote <url>)" };
      try {
        const qs = input.scope === "global" ? "?scope=global" : "";
        const url = `${base}/v2/workspaces/${encodeURIComponent(input.workspace)}/model-overrides/${encodeURIComponent(input.fromModel)}${qs}`;
        const res = await doFetch(url, { method: "DELETE", headers: buildHeaders(cfg) });
        const text = await res.text();
        if (res.status === 404) return { ok: true, deleted: false };
        if (!res.ok) {
          return {
            ok: false,
            deleted: false,
            code: extractApiErrorCode(text),
            error: extractApiError(text, res.status, base),
          };
        }
        const parsed = parseJsonRecord(text);
        const deleted = parsed.ok && isBoolean(parsed.value.deleted) ? parsed.value.deleted : true;
        return { ok: true, deleted };
      } catch (cause) {
        return { ok: false, deleted: false, error: errorMessage(cause) };
      }
    },
  };
}
