/**
 * Model routing, neutral capability tiers (`fast` / `balanced` / `deep`),
 * explicit opt-in fallback lists, human-approved `trusted` workspace remaps,
 * and fail-closed `missing-key:<provider>` Candle lighting.
 *
 * Security invariant: never silently swap a pinned vendor model (`sonnet`)
 * to another vendor (`gemini`) unless the operator explicitly opted into
 * a fallback list, enabled `allowProviderFallback`, or ratified a `trusted`
 * workspace override.
 */

import { randomUUID } from "node:crypto";

import { isString } from "../contracts/json.ts";
import { lightCandle } from "./candles.ts";
import type { McpEventsHub } from "./mcp-events-hub.ts";
import type { CandleRecord, ControlPlaneStore, ModelOverrideRecord } from "./store.ts";

export type ModelProvider = "anthropic" | "gemini" | "openai" | "openrouter";
export type ModelTier = "fast" | "balanced" | "deep";

export interface CatalogModelEntry {
  readonly provider: Exclude<ModelProvider, "openrouter">;
  readonly canonicalModel: string;
  readonly openRouterModel: string;
  readonly tier: ModelTier;
}

export interface ModelRemapSuggestion {
  readonly provider: ModelProvider;
  readonly targetModel: string;
  readonly tier: ModelTier;
}

export interface ResolveModelInput {
  readonly workspaceId: string;
  readonly requested: string | readonly string[];
  readonly availableProviders: ReadonlySet<ModelProvider>;
  readonly overrides: readonly ModelOverrideRecord[];
  readonly allowOpenRouterProxy?: boolean;
  readonly allowProviderFallback?: boolean;
}

export type ModelResolutionSource =
  | "direct"
  | "tier"
  | "openrouter_proxy"
  | "trusted_override"
  | "fallback_list"
  | "explicit_provider_fallback";

export interface ResolvedModelSelection {
  readonly ok: true;
  readonly provider: ModelProvider;
  readonly model: string;
  readonly tier: ModelTier;
  readonly source: ModelResolutionSource;
  readonly requested: string;
  readonly overrideId: string | null;
}

export interface UnresolvedModelSelection {
  readonly ok: false;
  readonly reason: "missing_provider_key" | "no_providers_configured";
  readonly requested: string;
  readonly missingProvider: ModelProvider | "any";
  readonly availableProviders: readonly ModelProvider[];
  readonly suggestedRemaps: readonly ModelRemapSuggestion[];
}

export type ModelResolutionResult = ResolvedModelSelection | UnresolvedModelSelection;

export interface ConcreteModelDescription {
  readonly provider: ModelProvider;
  readonly canonicalModel: string;
  readonly openRouterModel: string | null;
  readonly tier: ModelTier;
}

const TIER_ALIASES = new Map<string, ModelTier>([
  ["fast", "fast"],
  ["balanced", "balanced"],
  ["default", "balanced"],
  ["deep", "deep"],
]);

const MODEL_CATALOG = new Map<string, CatalogModelEntry>([
  ["haiku", { provider: "anthropic", canonicalModel: "claude-haiku-4-5", openRouterModel: "anthropic/claude-haiku-4.5", tier: "fast" }],
  ["claude-haiku-4-5", { provider: "anthropic", canonicalModel: "claude-haiku-4-5", openRouterModel: "anthropic/claude-haiku-4.5", tier: "fast" }],
  ["sonnet", { provider: "anthropic", canonicalModel: "claude-sonnet-4-6", openRouterModel: "anthropic/claude-sonnet-4.6", tier: "balanced" }],
  ["claude-sonnet-4-5", { provider: "anthropic", canonicalModel: "claude-sonnet-4-5", openRouterModel: "anthropic/claude-sonnet-4.5", tier: "balanced" }],
  ["claude-sonnet-4-6", { provider: "anthropic", canonicalModel: "claude-sonnet-4-6", openRouterModel: "anthropic/claude-sonnet-4.6", tier: "balanced" }],
  ["opus", { provider: "anthropic", canonicalModel: "claude-opus-4-6", openRouterModel: "anthropic/claude-opus-4.6", tier: "deep" }],
  ["claude-opus-4-6", { provider: "anthropic", canonicalModel: "claude-opus-4-6", openRouterModel: "anthropic/claude-opus-4.6", tier: "deep" }],
  ["gemini-flash", { provider: "gemini", canonicalModel: "gemini-2.5-flash", openRouterModel: "google/gemini-2.5-flash", tier: "fast" }],
  ["gemini-2.5-flash", { provider: "gemini", canonicalModel: "gemini-2.5-flash", openRouterModel: "google/gemini-2.5-flash", tier: "fast" }],
  ["gemini", { provider: "gemini", canonicalModel: "gemini-2.5-pro", openRouterModel: "google/gemini-2.5-pro", tier: "balanced" }],
  ["gemini-pro", { provider: "gemini", canonicalModel: "gemini-2.5-pro", openRouterModel: "google/gemini-2.5-pro", tier: "balanced" }],
  ["gemini-2.5-pro", { provider: "gemini", canonicalModel: "gemini-2.5-pro", openRouterModel: "google/gemini-2.5-pro", tier: "balanced" }],
  ["gpt-mini", { provider: "openai", canonicalModel: "gpt-4.1-mini", openRouterModel: "openai/gpt-4.1-mini", tier: "fast" }],
  ["gpt-4.1-mini", { provider: "openai", canonicalModel: "gpt-4.1-mini", openRouterModel: "openai/gpt-4.1-mini", tier: "fast" }],
  ["gpt", { provider: "openai", canonicalModel: "gpt-4.1", openRouterModel: "openai/gpt-4.1", tier: "balanced" }],
  ["gpt-4.1", { provider: "openai", canonicalModel: "gpt-4.1", openRouterModel: "openai/gpt-4.1", tier: "balanced" }],
  ["o3", { provider: "openai", canonicalModel: "o3", openRouterModel: "openai/o3", tier: "deep" }],
]);

const TIER_DEFAULTS = {
  anthropic: { fast: "claude-haiku-4-5", balanced: "claude-sonnet-4-6", deep: "claude-opus-4-6" },
  gemini: { fast: "gemini-2.5-flash", balanced: "gemini-2.5-pro", deep: "gemini-2.5-pro" },
  openai: { fast: "gpt-4.1-mini", balanced: "gpt-4.1", deep: "o3" },
  openrouter: {
    fast: "anthropic/claude-haiku-4.5",
    balanced: "anthropic/claude-sonnet-4.6",
    deep: "anthropic/claude-opus-4.6",
  },
} as const satisfies { readonly [P in ModelProvider]: { readonly [T in ModelTier]: string } };

const PROVIDER_PREFERENCE: readonly ModelProvider[] = ["anthropic", "gemini", "openai", "openrouter"];

/** Parse a normalized provider name, or null if unsupported. */
export function parseModelProvider(raw: string): ModelProvider | null {
  const norm = raw.trim().toLowerCase();
  if (norm === "anthropic" || norm === "claude") return "anthropic";
  if (norm === "gemini" || norm === "google") return "gemini";
  if (norm === "openai") return "openai";
  if (norm === "openrouter") return "openrouter";
  return null;
}

/** Infer provider, canonical model ID, OpenRouter slug, and tier from a concrete model string. */
export function describeConcreteModel(rawModel: string): ConcreteModelDescription {
  const key = rawModel.trim().toLowerCase();
  const known = MODEL_CATALOG.get(key);
  if (known !== undefined) {
    return {
      provider: known.provider,
      canonicalModel: known.canonicalModel,
      openRouterModel: known.openRouterModel,
      tier: known.tier,
    };
  }
  if (key.includes("/")) {
    return { provider: "openrouter", canonicalModel: rawModel.trim(), openRouterModel: rawModel.trim(), tier: "balanced" };
  }
  if (key.startsWith("claude")) {
    const tier: ModelTier = key.includes("haiku") ? "fast" : key.includes("opus") ? "deep" : "balanced";
    return { provider: "anthropic", canonicalModel: rawModel.trim(), openRouterModel: `anthropic/${rawModel.trim()}`, tier };
  }
  if (key.startsWith("gemini")) {
    const tier: ModelTier =
      key.includes("thinking") || key.includes("ultra")
        ? "deep"
        : key.includes("flash") || key.includes("lite")
          ? "fast"
          : "balanced";
    return { provider: "gemini", canonicalModel: rawModel.trim(), openRouterModel: `google/${rawModel.trim()}`, tier };
  }
  if (key.startsWith("gpt") || key.startsWith("o1") || key.startsWith("o3") || key.startsWith("o4")) {
    const tier: ModelTier = key.includes("mini") ? "fast" : key.startsWith("o") ? "deep" : "balanced";
    return { provider: "openai", canonicalModel: rawModel.trim(), openRouterModel: `openai/${rawModel.trim()}`, tier };
  }
  return { provider: "openrouter", canonicalModel: rawModel.trim(), openRouterModel: rawModel.trim(), tier: "balanced" };
}

/** Collect all configured provider keys for a workspace (workspace-specific plus global fallback). */
export function collectAvailableProviders(store: ControlPlaneStore, workspaceId: string): ReadonlySet<ModelProvider> {
  const providers = new Set<ModelProvider>();
  const wsKeys = store.listWorkspaceKeys(workspaceId);
  const globalKeys = store.listWorkspaceKeys(null);
  for (const key of [...wsKeys, ...globalKeys]) {
    const parsed = parseModelProvider(key.provider);
    if (parsed !== null) providers.add(parsed);
  }
  return providers;
}

function findApplicableOverride(
  overrides: readonly ModelOverrideRecord[],
  workspaceId: string,
  candidate: string,
): ModelOverrideRecord | null {
  const norm = candidate.trim().toLowerCase();
  const candidates = norm === "default" ? ["default", "balanced"] : [norm];
  for (const target of candidates) {
    const wsMatch = overrides.find(
      (o) => o.workspaceId === workspaceId && o.fromModel.trim().toLowerCase() === target,
    );
    if (wsMatch !== undefined) return wsMatch;
    const globalMatch = overrides.find(
      (o) => o.workspaceId === null && o.fromModel.trim().toLowerCase() === target,
    );
    if (globalMatch !== undefined) return globalMatch;
  }
  return null;
}

function suggestRemaps(
  availableProviders: ReadonlySet<ModelProvider>,
  desiredTier: ModelTier,
): readonly ModelRemapSuggestion[] {
  const out: ModelRemapSuggestion[] = [];
  for (const provider of PROVIDER_PREFERENCE) {
    if (!availableProviders.has(provider)) continue;
    out.push({
      provider,
      targetModel: TIER_DEFAULTS[provider][desiredTier],
      tier: desiredTier,
    });
  }
  return out;
}

/**
 * Pure model resolution engine implementing Option A:
 * 1. Check human-approved `trusted` workspace/global overrides first.
 * 2. Resolve neutral tiers (`fast`, `balanced`, `deep`, `default`) to any configured provider.
 * 3. Resolve concrete model pins (`sonnet`) strictly to their vendor (or OpenRouter proxy for the exact same model).
 * 4. Walk explicit opt-in fallback lists in order; never silently swap vendors otherwise.
 */
export function resolveModelSelection(input: ResolveModelInput): ModelResolutionResult {
  const candidates = (isString(input.requested) ? [input.requested] : [...input.requested])
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const effectiveList = candidates.length > 0 ? candidates : ["balanced"];
  const allowOpenRouterProxy = input.allowOpenRouterProxy ?? true;
  const allowProviderFallback = input.allowProviderFallback ?? false;

  let firstMissingProvider: ModelProvider | "any" = "any";
  let firstRequested = effectiveList[0] ?? "balanced";
  let firstTier: ModelTier = "balanced";

  for (let idx = 0; idx < effectiveList.length; idx += 1) {
    const rawCandidate = effectiveList[idx] ?? "balanced";
    const isFallbackEntry = idx > 0;
    const override = findApplicableOverride(input.overrides, input.workspaceId, rawCandidate);
    const effectiveName = override !== null ? override.toModel : rawCandidate;
    const lower = effectiveName.trim().toLowerCase();

    // Neutral capability tier (`fast` | `balanced` | `deep` | `default`).
    const tier = TIER_ALIASES.get(lower);
    if (tier !== undefined) {
      if (idx === 0) firstTier = tier;
      for (const provider of PROVIDER_PREFERENCE) {
        if (!input.availableProviders.has(provider)) continue;
        return {
          ok: true,
          provider,
          model: TIER_DEFAULTS[provider][tier],
          tier,
          source: override !== null ? "trusted_override" : isFallbackEntry ? "fallback_list" : "tier",
          requested: rawCandidate,
          overrideId: override?.id ?? null,
        };
      }
      continue;
    }

    // Concrete model pin (e.g. `sonnet`, `gemini-2.5-pro`, `claude-sonnet-4-6`).
    const desc = describeConcreteModel(effectiveName);
    if (idx === 0) {
      firstMissingProvider = desc.provider;
      firstRequested = rawCandidate;
      firstTier = desc.tier;
    }

    if (input.availableProviders.has(desc.provider)) {
      return {
        ok: true,
        provider: desc.provider,
        model: desc.canonicalModel,
        tier: desc.tier,
        source: override !== null ? "trusted_override" : isFallbackEntry ? "fallback_list" : "direct",
        requested: rawCandidate,
        overrideId: override?.id ?? null,
      };
    }

    if (allowOpenRouterProxy && desc.openRouterModel !== null && input.availableProviders.has("openrouter")) {
      return {
        ok: true,
        provider: "openrouter",
        model: desc.openRouterModel,
        tier: desc.tier,
        source: override !== null ? "trusted_override" : "openrouter_proxy",
        requested: rawCandidate,
        overrideId: override?.id ?? null,
      };
    }
  }

  // Explicit opt-in provider failover (never enabled by default).
  if (allowProviderFallback) {
    for (const provider of PROVIDER_PREFERENCE) {
      if (!input.availableProviders.has(provider)) continue;
      return {
        ok: true,
        provider,
        model: TIER_DEFAULTS[provider][firstTier],
        tier: firstTier,
        source: "explicit_provider_fallback",
        requested: firstRequested,
        overrideId: null,
      };
    }
  }

  const available = PROVIDER_PREFERENCE.filter((p) => input.availableProviders.has(p));
  return {
    ok: false,
    reason: available.length === 0 ? "no_providers_configured" : "missing_provider_key",
    requested: firstRequested,
    missingProvider: available.length === 0 ? "any" : firstMissingProvider,
    availableProviders: available,
    suggestedRemaps: suggestRemaps(input.availableProviders, firstTier),
  };
}

export interface ResolveWithCandleInput {
  readonly store: ControlPlaneStore;
  readonly eventsHub: McpEventsHub;
  readonly workspaceId: string;
  readonly ritualSlug: string;
  readonly requested: string | readonly string[];
  readonly allowOpenRouterProxy?: boolean;
  readonly allowProviderFallback?: boolean;
  readonly nowIso?: string;
}

export type ResolveWithCandleOutcome =
  | { readonly resolved: true; readonly selection: ResolvedModelSelection }
  | { readonly resolved: false; readonly failure: UnresolvedModelSelection; readonly candle: CandleRecord };

/**
 * Resolve a ritual's model against configured workspace/global keys and trusted overrides.
 * When a concrete pin lacks a key, fail closed and light one deduplicated `missing-key:<provider>` Candle.
 */
export function resolveModelOrLightCandle(input: ResolveWithCandleInput): ResolveWithCandleOutcome {
  const availableProviders = collectAvailableProviders(input.store, input.workspaceId);
  const overrides = [
    ...input.store.listModelOverrides(input.workspaceId),
    ...input.store.listModelOverrides(null),
  ];

  const result = resolveModelSelection({
    workspaceId: input.workspaceId,
    requested: input.requested,
    availableProviders,
    overrides,
    allowOpenRouterProxy: input.allowOpenRouterProxy,
    allowProviderFallback: input.allowProviderFallback,
  });

  if (result.ok) {
    return { resolved: true, selection: result };
  }

  const key = `missing-key:${result.missingProvider}`;
  const availableList =
    result.availableProviders.length === 0 ? "none" : result.availableProviders.join(", ");
  const remapHints =
    result.suggestedRemaps.length === 0
      ? "Add a provider API key in darius console (/auth) or POST /v2/keys."
      : `Suggested trusted remap: map '${result.requested}' -> '${result.suggestedRemaps[0]?.targetModel ?? "balanced"}' via POST /v2/workspaces/${input.workspaceId}/model-overrides, or add a '${result.missingProvider}' (or 'openrouter') key.`;

  const { candle } = lightCandle(input.store, {
    workspaceId: input.workspaceId,
    key,
    title:
      result.missingProvider === "any"
        ? `No model API keys configured (${input.ritualSlug})`
        : `Missing ${result.missingProvider} API key for '${result.requested}' (${input.ritualSlug})`,
    body: [
      `Ritual '${input.ritualSlug}' requested '${result.requested}', which requires '${result.missingProvider}'.`,
      `Configured providers: ${availableList}.`,
      remapHints,
      "Choices: (1) approve a trusted model override, (2) add the missing API key, or (3) pause this ritual.",
    ].join(" "),
    severity: "high",
    nowIso: input.nowIso,
  });

  input.eventsHub.publish({
    name: "candle.lit",
    workspaceId: candle.workspaceId,
    data: {
      candleId: candle.id,
      workspaceId: candle.workspaceId,
      key: candle.key,
      title: candle.title,
      severity: candle.severity,
      missingProvider: result.missingProvider,
      requestedModel: result.requested,
    },
    timestamp: input.nowIso,
  });

  return { resolved: false, failure: result, candle };
}

export interface SaveTrustedModelOverrideInput {
  readonly store: ControlPlaneStore;
  readonly eventsHub: McpEventsHub;
  readonly workspaceId: string | null;
  readonly fromModel: string;
  readonly toModel: string;
  readonly actorId: string;
  readonly isHumanOperator: boolean;
  readonly nowIso?: string;
}

export interface SaveTrustedModelOverrideResult {
  readonly override: ModelOverrideRecord;
  readonly trustedEventId: string;
  readonly closedCandleKey: string | null;
}

/**
 * Record a human-approved `trusted` model override (`sonnet -> gemini-2.5-pro`),
 * log a `trusted` operator ruling event, and resolve any matching `missing-key:<provider>` Candle.
 */
export function saveTrustedModelOverride(
  input: SaveTrustedModelOverrideInput,
): SaveTrustedModelOverrideResult {
  if (!input.isHumanOperator) {
    throw new Error("only a verified human operator can approve a model override");
  }
  const nowIso = input.nowIso ?? new Date().toISOString();
  const fromNorm = input.fromModel.trim().toLowerCase();
  const toClean = input.toModel.trim();
  if (fromNorm.length === 0 || toClean.length === 0) {
    throw new Error("fromModel and toModel must be non-empty");
  }

  const eventWorkspace = input.workspaceId ?? "_global";
  let trustedEventId: string;
  if (input.workspaceId !== null && input.store.getWorkspace(input.workspaceId) !== null) {
    const ev = input.store.appendEvent({
      workspaceId: input.workspaceId,
      djinnId: null,
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      isHumanOperator: true,
      sourceEventIds: [],
      payload: {
        ruling: "model_override",
        fromModel: fromNorm,
        toModel: toClean,
        approvedBy: input.actorId,
      },
      createdAt: nowIso,
    });
    trustedEventId = ev.event_id;
  } else {
    trustedEventId = `ruling_${eventWorkspace}_${randomUUID().slice(0, 12)}`;
  }

  const override = input.store.upsertModelOverride({
    id: `mov_${randomUUID().slice(0, 12)}`,
    workspaceId: input.workspaceId,
    fromModel: fromNorm,
    toModel: toClean,
    approvedBy: input.actorId,
    trustedEventId,
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  // If this remap satisfies an open `missing-key:<provider>` Candle for this workspace, mark it answered.
  let closedCandleKey: string | null = null;
  if (input.workspaceId !== null) {
    const missingProv = describeConcreteModel(fromNorm).provider;
    const candleKey = `missing-key:${missingProv}`;
    const open = input.store.getCandleByKey(input.workspaceId, candleKey);
    if (open !== null && open.state === "lit") {
      input.store.upsertCandle({
        ...open,
        state: "answered",
        answerText: `Mapped '${fromNorm}' -> '${toClean}' (${input.actorId})`,
        trustedEventId,
        updatedAt: nowIso,
      });
      input.eventsHub.publish({
        name: "candle.updated",
        workspaceId: input.workspaceId,
        data: {
          candleId: open.id,
          key: candleKey,
          state: "answered",
          trustedEventId,
        },
        timestamp: nowIso,
      });
      closedCandleKey = candleKey;
    }
  }

  return { override, trustedEventId, closedCandleKey };
}
