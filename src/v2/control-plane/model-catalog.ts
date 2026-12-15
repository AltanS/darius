/**
 * Live upstream provider model catalog discovery with in-memory TTL caching
 * and single-flight request deduplication.
 *
 * Uses decrypted vaulted API keys strictly inside the Control Plane process
 * so secret material never leaves the server; returns only public model metadata.
 */

import type { JsonValue } from "../../core/model.ts";
import { errorMessage } from "../../runtime.ts";
import { isFiniteNumber, isJsonRecord, isString, readStringArray } from "../contracts/json.ts";
import { decryptVaultSecret } from "./auth.ts";
import { parseModelProvider, type ModelProvider, type ModelTier } from "./model-routing.ts";
import type { ControlPlaneStore, EncryptedWorkspaceKeyRecord } from "./store.ts";

export interface DiscoveredProviderModel {
  readonly id: string;
  readonly provider: ModelProvider;
  readonly displayName: string;
  readonly tier: ModelTier;
  readonly inputTokenLimit: number | null;
  readonly outputTokenLimit: number | null;
  readonly description: string | null;
}

export interface ProviderModelCatalogEntry {
  readonly provider: ModelProvider;
  readonly status: "ok" | "error";
  readonly fetchedAt: string;
  readonly models: readonly DiscoveredProviderModel[];
  readonly error: string | null;
}

export interface FetchProviderModelsInput {
  readonly provider: ModelProvider;
  readonly apiKey: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}

const GEMINI_MODELS_URL = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200";
const ANTHROPIC_MODELS_URL = "https://api.anthropic.com/v1/models?limit=100";
const OPENAI_MODELS_URL = "https://api.openai.com/v1/models";
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 10_000;

const GEMINI_EXCLUDE_TERMS: readonly string[] = [
  "embedding",
  "aqa",
  "imagen",
  "image",
  "nano-banana",
  "veo",
  "lyria",
  "tts",
  "transcribe",
  "native-audio",
  "robotics",
  "bisociative",
];

const OPENAI_EXCLUDE_TERMS: readonly string[] = [
  "audio",
  "realtime",
  "transcribe",
  "tts",
  "search",
  "image",
  "instruct",
  "embed",
  "moderation",
  "whisper",
  "dall-e",
  "babbage",
  "davinci",
];

const OPENROUTER_FEATURED_PREFIXES: readonly string[] = [
  "anthropic/",
  "google/",
  "openai/",
  "deepseek/",
  "x-ai/",
];

function capDescription(raw: string | null): string | null {
  if (raw === null) return null;
  const compact = raw.replace(/\s+/gu, " ").trim();
  if (compact.length === 0) return null;
  if (compact.length <= 120) return compact;
  return `${compact.slice(0, 117)}...`;
}

export function inferDiscoveredModelTier(id: string): ModelTier {
  const lower = id.trim().toLowerCase();
  if (
    lower.includes("opus") ||
    lower.includes("thinking") ||
    lower.includes("ultra") ||
    lower.includes("deep") ||
    /(?:^|[-_/])neon(?:$|[-_/])/u.test(lower) ||
    /(?:^|\/|-)o[134](?:$|[-.])/u.test(lower)
  ) {
    return "deep";
  }
  if (
    lower.includes("haiku") ||
    lower.includes("flash") ||
    /(?:^|[-_/])(mini|nano|lite|hydrogen)(?:$|[-_/])/u.test(lower)
  ) {
    return "fast";
  }
  return "balanced";
}

function modelVersionScore(id: string): number {
  const match = /(\d+)(?:\.(\d+))?/u.exec(id);
  if (match === null) return 0;
  const major = Number(match[1] ?? "0");
  const minor = Number(match[2] ?? "0");
  return major * 1000 + minor * 100;
}

function geminiRank(model: DiscoveredProviderModel): number {
  const lower = model.id.toLowerCase();
  let score = 0;
  if (lower.startsWith("gemini-")) score += 100_000;
  score += modelVersionScore(lower);
  if (!lower.includes("exp") && !lower.includes("preview") && !lower.includes("001") && !lower.includes("002")) {
    score += 50;
  }
  if (lower.includes("-pro") || lower.includes("-neon") || lower.includes("-carbon")) score += 30;
  if (lower.includes("-flash") && !lower.includes("lite")) score += 20;
  if (lower.includes("lite")) score -= 10;
  return score;
}

async function fetchJsonBody(
  url: string,
  headers: Headers,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<JsonValue> {
  const res = await fetchFn(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${String(res.status)}: ${text.slice(0, 200)}`);
  }
  const parsed: JsonValue = JSON.parse(text);
  return parsed;
}

async function fetchGeminiModels(
  apiKey: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<readonly DiscoveredProviderModel[]> {
  const headers = new Headers();
  headers.set("x-goog-api-key", apiKey);
  const parsed = await fetchJsonBody(GEMINI_MODELS_URL, headers, fetchFn, timeoutMs);
  const root = isJsonRecord(parsed) ? parsed : {};
  const rawModels = Array.isArray(root.models) ? root.models : [];

  const models: DiscoveredProviderModel[] = [];
  for (const item of rawModels) {
    if (!isJsonRecord(item) || !isString(item.name)) continue;
    const methods = readStringArray(item.supportedGenerationMethods) ?? [];
    if (methods.length > 0 && !methods.includes("generateContent")) continue;
    const id = item.name.replace(/^models\//u, "").trim();
    if (id.length === 0) continue;
    const lower = id.toLowerCase();
    if (GEMINI_EXCLUDE_TERMS.some((term) => lower.includes(term))) continue;

    models.push({
      id,
      provider: "gemini",
      displayName: isString(item.displayName) && item.displayName.trim().length > 0 ? item.displayName.trim() : id,
      tier: inferDiscoveredModelTier(id),
      inputTokenLimit: isFiniteNumber(item.inputTokenLimit) ? item.inputTokenLimit : null,
      outputTokenLimit: isFiniteNumber(item.outputTokenLimit) ? item.outputTokenLimit : null,
      description: capDescription(isString(item.description) ? item.description : null),
    });
  }

  return models.toSorted((a, b) => {
    const diff = geminiRank(b) - geminiRank(a);
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
}

async function fetchAnthropicModels(
  apiKey: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<readonly DiscoveredProviderModel[]> {
  const headers = new Headers();
  headers.set("x-api-key", apiKey);
  headers.set("anthropic-version", "2023-06-01");
  const parsed = await fetchJsonBody(ANTHROPIC_MODELS_URL, headers, fetchFn, timeoutMs);
  const root = isJsonRecord(parsed) ? parsed : {};
  const rawModels = Array.isArray(root.data) ? root.data : [];

  const models: DiscoveredProviderModel[] = [];
  for (const item of rawModels) {
    if (!isJsonRecord(item) || !isString(item.id)) continue;
    const id = item.id.trim();
    if (id.length === 0) continue;
    models.push({
      id,
      provider: "anthropic",
      displayName: isString(item.display_name) && item.display_name.trim().length > 0 ? item.display_name.trim() : id,
      tier: inferDiscoveredModelTier(id),
      inputTokenLimit: null,
      outputTokenLimit: null,
      description: null,
    });
  }
  return models;
}

async function fetchOpenAiModels(
  apiKey: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<readonly DiscoveredProviderModel[]> {
  const headers = new Headers();
  headers.set("authorization", `Bearer ${apiKey}`);
  const parsed = await fetchJsonBody(OPENAI_MODELS_URL, headers, fetchFn, timeoutMs);
  const root = isJsonRecord(parsed) ? parsed : {};
  const rawModels = Array.isArray(root.data) ? root.data : [];

  interface RankedOpenAi {
    readonly created: number;
    readonly model: DiscoveredProviderModel;
  }

  const ranked: RankedOpenAi[] = [];
  for (const item of rawModels) {
    if (!isJsonRecord(item) || !isString(item.id)) continue;
    const id = item.id.trim();
    const lower = id.toLowerCase();
    const isChatModel =
      lower.startsWith("gpt-") ||
      lower.startsWith("chatgpt-") ||
      /^o[134](?:$|-)/u.test(lower);
    if (!isChatModel) continue;
    if (OPENAI_EXCLUDE_TERMS.some((term) => lower.includes(term))) continue;

    ranked.push({
      created: isFiniteNumber(item.created) ? item.created : 0,
      model: {
        id,
        provider: "openai",
        displayName: id,
        tier: inferDiscoveredModelTier(id),
        inputTokenLimit: null,
        outputTokenLimit: null,
        description: null,
      },
    });
  }

  return ranked
    .toSorted((a, b) => (b.created !== a.created ? b.created - a.created : a.model.id.localeCompare(b.model.id)))
    .map((entry) => entry.model);
}

async function fetchOpenRouterModels(
  apiKey: string,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<readonly DiscoveredProviderModel[]> {
  const headers = new Headers();
  headers.set("authorization", `Bearer ${apiKey}`);
  const parsed = await fetchJsonBody(OPENROUTER_MODELS_URL, headers, fetchFn, timeoutMs);
  const root = isJsonRecord(parsed) ? parsed : {};
  const rawModels = Array.isArray(root.data) ? root.data : [];

  const models: DiscoveredProviderModel[] = [];
  for (const item of rawModels) {
    if (!isJsonRecord(item) || !isString(item.id)) continue;
    const id = item.id.trim();
    if (id.length === 0) continue;
    models.push({
      id,
      provider: "openrouter",
      displayName: isString(item.name) && item.name.trim().length > 0 ? item.name.trim() : id,
      tier: inferDiscoveredModelTier(id),
      inputTokenLimit: isFiniteNumber(item.context_length) ? item.context_length : null,
      outputTokenLimit: null,
      description: capDescription(isString(item.description) ? item.description : null),
    });
  }

  const prefixScore = (id: string): number => {
    const idx = OPENROUTER_FEATURED_PREFIXES.findIndex((prefix) => id.startsWith(prefix));
    return idx === -1 ? 99 : idx;
  };

  return models
    .toSorted((a, b) => {
      const diff = prefixScore(a.id) - prefixScore(b.id);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    })
    .slice(0, 120);
}

/** Query one upstream provider's `/models` endpoint directly with zero external dependencies. */
export async function fetchProviderModels(input: FetchProviderModelsInput): Promise<ProviderModelCatalogEntry> {
  const fetchFn = input.fetchFn ?? fetch;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchedAt = new Date().toISOString();
  try {
    let models: readonly DiscoveredProviderModel[];
    switch (input.provider) {
      case "gemini":
        models = await fetchGeminiModels(input.apiKey, fetchFn, timeoutMs);
        break;
      case "anthropic":
        models = await fetchAnthropicModels(input.apiKey, fetchFn, timeoutMs);
        break;
      case "openai":
        models = await fetchOpenAiModels(input.apiKey, fetchFn, timeoutMs);
        break;
      case "openrouter":
        models = await fetchOpenRouterModels(input.apiKey, fetchFn, timeoutMs);
        break;
    }
    return { provider: input.provider, status: "ok", fetchedAt, models, error: null };
  } catch (cause) {
    return {
      provider: input.provider,
      status: "error",
      fetchedAt,
      models: [],
      error: errorMessage(cause),
    };
  }
}

interface CachedCatalogRecord {
  readonly expiresAtMs: number;
  readonly entry: ProviderModelCatalogEntry;
}

export interface DiscoverWorkspaceModelsInput {
  readonly store: ControlPlaneStore;
  readonly vaultMasterKeyHex: string | null;
  readonly workspaceId: string | null;
  readonly providerFilter?: ModelProvider | null;
  readonly refresh?: boolean;
  readonly fetchFn?: typeof fetch;
}

/**
 * In-memory TTL + single-flight cache for live upstream provider model discovery.
 */
export class ProviderModelCatalogCache {
  private readonly entries = new Map<string, CachedCatalogRecord>();
  private readonly inFlight = new Map<string, Promise<ProviderModelCatalogEntry>>();
  private readonly ttlMs: number;

  constructor(ttlMs = DEFAULT_CACHE_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  private cacheKey(record: EncryptedWorkspaceKeyRecord, provider: ModelProvider): string {
    return `${record.workspaceId ?? "__global__"}\0${provider}\0${record.id}\0${record.updatedAt}`;
  }

  /** Fetch or return cached models for one vaulted key record, deduplicating concurrent requests. */
  async fetchForKeyRecord(opts: {
    readonly record: EncryptedWorkspaceKeyRecord;
    readonly provider: ModelProvider;
    readonly vaultMasterKeyHex: string;
    readonly refresh?: boolean;
    readonly fetchFn?: typeof fetch;
  }): Promise<ProviderModelCatalogEntry> {
    const key = this.cacheKey(opts.record, opts.provider);
    const now = Date.now();
    if (opts.refresh !== true) {
      const cached = this.entries.get(key);
      if (cached !== undefined && cached.expiresAtMs > now) {
        return cached.entry;
      }
    }
    const existing = this.inFlight.get(key);
    if (existing !== undefined) return existing;

    const promise = (async (): Promise<ProviderModelCatalogEntry> => {
      let apiKey: string;
      try {
        apiKey = decryptVaultSecret(opts.record, opts.vaultMasterKeyHex);
      } catch (cause) {
        return {
          provider: opts.provider,
          status: "error",
          fetchedAt: new Date().toISOString(),
          models: [],
          error: `failed to decrypt vaulted key: ${errorMessage(cause)}`,
        };
      }
      const entry = await fetchProviderModels({
        provider: opts.provider,
        apiKey,
        fetchFn: opts.fetchFn,
      });
      if (entry.status === "ok") {
        this.entries.set(key, { expiresAtMs: Date.now() + this.ttlMs, entry });
      }
      return entry;
    })().finally(() => {
      this.inFlight.delete(key);
    });

    this.inFlight.set(key, promise);
    return promise;
  }

  /** Fire-and-forget cache warm triggered right after a key is stored via `POST /v2/keys`. */
  prefetchForKeyRecord(opts: {
    readonly record: EncryptedWorkspaceKeyRecord;
    readonly vaultMasterKeyHex: string | null;
    readonly fetchFn?: typeof fetch;
  }): void {
    if (opts.vaultMasterKeyHex === null) return;
    const provider = parseModelProvider(opts.record.provider);
    if (provider === null) return;
    void this.fetchForKeyRecord({
      record: opts.record,
      provider,
      vaultMasterKeyHex: opts.vaultMasterKeyHex,
      refresh: true,
      fetchFn: opts.fetchFn,
    }).catch(() => undefined);
  }

  /** Discover available models across all configured providers for a workspace (+ global keys). */
  async discoverForWorkspace(input: DiscoverWorkspaceModelsInput): Promise<readonly ProviderModelCatalogEntry[]> {
    if (input.vaultMasterKeyHex === null) return [];

    // Prefer workspace-scoped key over global key when both exist for the same provider.
    const orderedKeys =
      input.workspaceId === null
        ? [...input.store.listWorkspaceKeys(null)]
        : [...input.store.listWorkspaceKeys(input.workspaceId), ...input.store.listWorkspaceKeys(null)];

    const keyByProvider = new Map<ModelProvider, EncryptedWorkspaceKeyRecord>();
    for (const record of orderedKeys) {
      const provider = parseModelProvider(record.provider);
      if (provider === null) continue;
      if (input.providerFilter !== undefined && input.providerFilter !== null && provider !== input.providerFilter) {
        continue;
      }
      if (!keyByProvider.has(provider)) {
        keyByProvider.set(provider, record);
      }
    }

    const tasks = [...keyByProvider.entries()].map(([provider, record]) =>
      this.fetchForKeyRecord({
        record,
        provider,
        vaultMasterKeyHex: input.vaultMasterKeyHex ?? "",
        refresh: input.refresh,
        fetchFn: input.fetchFn,
      }),
    );

    const results = await Promise.all(tasks);
    return results.toSorted((a, b) => a.provider.localeCompare(b.provider));
  }
}
