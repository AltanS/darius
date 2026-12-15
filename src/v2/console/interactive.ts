/**
 * Interactive TTY workflows for `darius console`:
 * - Post-key live provider model discovery & arrow-key model picker
 * - Interactive `/model` hub (select default/fast/deep, remap pinned models, browse, clear)
 * - Interactive `/auth` wizard (provider picker -> scope -> masked key -> live models)
 * - Interactive `/workspaces` (`/ws`) switcher, `/candles` triage, and `/` palette
 *
 * Every workflow runs purely over injected `InteractiveContext` callbacks so
 * all flows are unit-testable without a real TTY and never fire in non-TTY agent mode.
 */

import type { ConsoleConfig } from "../contracts/console.ts";
import type {
  ConsoleBackend,
  RemoteDiscoveredModel,
  RemoteModelOverrideSummary,
  RemoteProviderModelCatalog,
} from "./http-backend.ts";
import { formatTokenCount, type PromptSelectOptions, type SelectOption } from "./tui-ui.ts";

export interface InteractiveFlowContext {
  config: ConsoleConfig;
  readonly backend: ConsoleBackend;
  readonly promptSecret: (label: string) => Promise<string | null>;
  readonly promptSelect: (opts: PromptSelectOptions) => Promise<string | null>;
  readonly promptText: (label: string, defaultValue?: string) => Promise<string | null>;
  readonly withSpinner: <T>(message: string, work: () => Promise<T>) => Promise<T>;
  readonly saveConfig: (cfg: ConsoleConfig) => { readonly ok: boolean; readonly error?: string };
}

export interface LiveCatalogResult {
  readonly ok: boolean;
  readonly providers: readonly RemoteProviderModelCatalog[];
  readonly models: readonly RemoteDiscoveredModel[];
  readonly overrides: readonly RemoteModelOverrideSummary[];
  readonly error?: string;
}

export async function fetchLiveModelsWithSpinner(
  ctx: InteractiveFlowContext,
  opts?: { readonly provider?: string | null; readonly workspace?: string | null; readonly refresh?: boolean },
): Promise<LiveCatalogResult> {
  const fetchModels = ctx.backend.fetchAvailableModels;
  if (ctx.config.mode !== "remote" || fetchModels === undefined) {
    return { ok: false, providers: [], models: [], overrides: [], error: "not connected to a remote Control Plane" };
  }
  const providerLabel = opts?.provider ?? "configured providers";
  const res = await ctx.withSpinner(`Querying ${providerLabel} for available models...`, () =>
    fetchModels(ctx.config, {
      provider: opts?.provider ?? null,
      workspace: opts?.workspace ?? ctx.config.activeWorkspace ?? null,
      refresh: opts?.refresh === true,
    }),
  );
  if (!res.ok) {
    return { ok: false, providers: [], models: [], overrides: [], error: res.error ?? "failed to query models" };
  }
  const models: RemoteDiscoveredModel[] = [];
  for (const prov of res.providers) {
    for (const m of prov.models) models.push(m);
  }
  return { ok: true, providers: res.providers, models, overrides: res.overrides };
}

function buildModelSelectOptions(
  models: readonly RemoteDiscoveredModel[],
  opts?: { readonly includeSkip?: boolean; readonly showProvider?: boolean },
): readonly SelectOption[] {
  const showProvider = opts?.showProvider ?? false;
  const items: SelectOption[] = models.map((m) => {
    const ctxText = formatTokenCount(m.inputTokenLimit);
    const namePart = m.displayName !== m.id ? m.displayName : "";
    const hintParts = [namePart, ctxText].filter((part) => part.length > 0);
    return {
      value: m.id,
      label: showProvider ? `${m.provider}/${m.id}` : m.id,
      badge: m.tier,
      hint: hintParts.length > 0 ? hintParts.join(" · ") : undefined,
    };
  });
  if (opts?.includeSkip === true) {
    items.push({ value: "__skip__", label: "Skip for now", hint: "Keep built-in tier defaults" });
  }
  return items;
}

async function applyModelOverride(
  ctx: InteractiveFlowContext,
  opts: {
    readonly fromModel: string;
    readonly toModel: string;
    readonly scope: "workspace" | "global";
    readonly workspace: string;
  },
): Promise<readonly string[]> {
  const saveOverride = ctx.backend.saveModelOverride;
  if (saveOverride === undefined) {
    return ["Model override backend is unavailable."];
  }
  const saved = await ctx.withSpinner(`Saving trusted remap ${opts.fromModel} -> ${opts.toModel}...`, () =>
    saveOverride(ctx.config, {
      workspace: opts.scope === "global" ? "_global" : opts.workspace,
      fromModel: opts.fromModel,
      toModel: opts.toModel,
      scope: opts.scope,
    }),
  );
  if (!saved.ok) {
    return [`error: ${saved.error ?? "failed to save model override"}`];
  }
  const scopeLabel = opts.scope === "global" ? "global" : opts.workspace;
  const lines = [`Approved trusted model mapping [${scopeLabel}]: ${opts.fromModel} -> ${opts.toModel}`];
  if (saved.closedCandleKey !== undefined && saved.closedCandleKey !== null) {
    lines.push(`Answered open Candle: ${saved.closedCandleKey}`);
  }
  return lines;
}

/**
 * Right after storing a provider API key on Bay, query the provider's real `/models`
 * endpoint and let the operator pick their preferred live model(s) with arrow keys.
 */
export async function runPostKeyModelWizard(
  ctx: InteractiveFlowContext,
  opts: { readonly provider: string; readonly workspaceId: string | null },
): Promise<readonly string[]> {
  const catalog = await fetchLiveModelsWithSpinner(ctx, {
    provider: opts.provider,
    workspace: opts.workspaceId,
    refresh: true,
  });
  if (!catalog.ok) {
    return [`Note: could not query live ${opts.provider} models yet (${catalog.error ?? "unknown error"}). Run /model later to pick.`];
  }
  const providerEntry = catalog.providers.find((p) => p.provider === opts.provider);
  if (providerEntry === undefined || providerEntry.status === "error") {
    const errText = providerEntry?.error ?? "no models returned";
    return [`Note: live ${opts.provider} model query returned an error (${errText}). Verify the key or run /model later.`];
  }
  if (providerEntry.models.length === 0) {
    return [`Connected to ${opts.provider}, but no chat models were returned.`];
  }

  const scope: "workspace" | "global" = opts.workspaceId === null ? "global" : "workspace";
  const targetWs = opts.workspaceId ?? "_global";
  const lines: string[] = [
    `Discovered ${String(providerEntry.models.length)} live ${opts.provider} model(s).`,
  ];

  const pickedBalanced = await ctx.promptSelect({
    title: `Select default (balanced) model for ${opts.provider}`,
    subtitle: `Saved as trusted ${scope} mapping for 'balanced' and 'default' rituals`,
    options: buildModelSelectOptions(providerEntry.models, { includeSkip: true }),
    filterable: true,
  });

  if (pickedBalanced === null || pickedBalanced === "__skip__") {
    lines.push("Kept built-in defaults. Run /model anytime to choose or remap live models.");
    return lines;
  }

  lines.push(
    ...(await applyModelOverride(ctx, {
      fromModel: "balanced",
      toModel: pickedBalanced,
      scope,
      workspace: targetWs,
    })),
  );

  // Offer one quick follow-up for fast/deep tiers or remapping pinned 'sonnet' rituals.
  const followUp = await ctx.promptSelect({
    title: "Configure another tier or pinned ritual remap?",
    options: [
      { value: "done", label: "Done", hint: "Return to console prompt" },
      { value: "fast", label: "Pick a fast tier model", hint: "Used by 'fast' vigils and quick checks" },
      { value: "deep", label: "Pick a deep tier model", hint: "Used by 'deep' planning and review rituals" },
      { value: "sonnet", label: "Remap pinned 'sonnet' rituals", hint: `Route 'sonnet' rituals to a live ${opts.provider} model` },
    ],
    filterable: false,
  });

  if (followUp === null || followUp === "done") return lines;

  const targetModel = await ctx.promptSelect({
    title: followUp === "sonnet" ? `Map 'sonnet' -> which ${opts.provider} model?` : `Select '${followUp}' tier model`,
    options: buildModelSelectOptions(providerEntry.models),
    filterable: true,
  });
  if (targetModel === null) return lines;

  lines.push(
    ...(await applyModelOverride(ctx, {
      fromModel: followUp,
      toModel: targetModel,
      scope,
      workspace: targetWs,
    })),
  );
  return lines;
}

/** Interactive provider + scope selector for `/auth key` when no provider arg was passed. */
export async function pickAuthKeyTarget(
  ctx: InteractiveFlowContext,
): Promise<{ readonly provider: string; readonly workspaceId: string | null } | null> {
  const provider = await ctx.promptSelect({
    title: "Select model provider",
    options: [
      { value: "gemini", label: "Gemini (Google)", hint: "generativelanguage.googleapis.com" },
      { value: "anthropic", label: "Anthropic (Claude)", hint: "api.anthropic.com" },
      { value: "openai", label: "OpenAI", hint: "api.openai.com" },
      { value: "openrouter", label: "OpenRouter", hint: "Proxies Claude, Gemini, OpenAI, and more" },
    ],
    filterable: false,
  });
  if (provider === null) return null;

  let workspaceId: string | null = null;
  if (ctx.config.mode === "remote" && ctx.backend.listWorkspaces !== undefined) {
    const workspaces = await ctx.backend.listWorkspaces(ctx.config);
    if (workspaces !== null && workspaces.length > 0) {
      const scopeOptions: SelectOption[] = [
        { value: "__global__", label: "Global (all workspaces)", badge: "recommended", hint: "Usable across your whole fleet" },
        ...workspaces.toSorted((a, b) => a.slug.localeCompare(b.slug)).map((ws) => ({
          value: ws.slug,
          label: ws.slug,
          hint: ws.displayName,
        })),
      ];
      const pickedScope = await ctx.promptSelect({
        title: `Key scope for ${provider}`,
        options: scopeOptions,
        filterable: scopeOptions.length > 8,
      });
      if (pickedScope === null) return null;
      workspaceId = pickedScope === "__global__" ? null : pickedScope;
    }
  }

  return { provider, workspaceId };
}

/** Pick a live model from configured providers and save it as a trusted override for `fromModel`. */
export async function runInteractiveModelSelect(
  ctx: InteractiveFlowContext,
  opts: {
    readonly fromModel: string;
    readonly providerFilter?: string | null;
    readonly scope: "workspace" | "global";
    readonly workspace: string;
    readonly refresh?: boolean;
  },
): Promise<readonly string[]> {
  const catalog = await fetchLiveModelsWithSpinner(ctx, {
    provider: opts.providerFilter ?? null,
    workspace: opts.scope === "global" ? null : opts.workspace,
    refresh: opts.refresh,
  });
  if (!catalog.ok) return [`error: ${catalog.error ?? "failed to query live models"}`];
  if (catalog.providers.length === 0) {
    return ["No provider API keys are vaulted on the Control Plane yet. Run /auth to add a key first."];
  }
  if (catalog.models.length === 0) {
    const errors = catalog.providers
      .filter((p) => p.error !== null)
      .map((p) => `${p.provider}: ${p.error ?? "error"}`);
    return [
      errors.length > 0
        ? `Could not load live models (${errors.join("; ")}).`
        : "No chat models were returned by your configured providers.",
    ];
  }

  const multiProvider = catalog.providers.length > 1;
  const picked = await ctx.promptSelect({
    title: `Select live model for '${opts.fromModel}'`,
    subtitle: `Scope: ${opts.scope === "global" ? "global (all workspaces)" : opts.workspace}`,
    options: buildModelSelectOptions(catalog.models, { showProvider: multiProvider }),
    filterable: true,
  });
  if (picked === null) return ["Cancelled."];

  return applyModelOverride(ctx, {
    fromModel: opts.fromModel,
    toModel: picked,
    scope: opts.scope,
    workspace: opts.workspace,
  });
}

/** Interactive `/model` menu hub. */
export async function runInteractiveModelMenu(ctx: InteractiveFlowContext): Promise<readonly string[]> {
  if (ctx.config.mode !== "remote") {
    return ["Model routing requires a connected remote Control Plane (/db remote <url>)."];
  }

  const ws = ctx.config.activeWorkspace;
  const defaultScope: "workspace" | "global" = ws === null ? "global" : "workspace";
  const targetWs = ws ?? "_global";

  const existingOverrides =
    ctx.backend.listModelOverrides === undefined
      ? []
      : (await ctx.backend.listModelOverrides(ctx.config, targetWs)) ?? [];

  const menuOptions: SelectOption[] = [
    { value: "balanced", label: "Select default (balanced) model", hint: "Query live provider models and pick default" },
    { value: "fast", label: "Select fast tier model", hint: "Pick a fast live model for lightweight vigils" },
    { value: "deep", label: "Select deep tier model", hint: "Pick a deep live model for heavy reasoning" },
    { value: "remap", label: "Remap a pinned ritual model", hint: "e.g. map 'sonnet' -> a live Gemini model" },
    { value: "browse", label: "Browse & refresh live provider catalog", hint: "Inspect all available models from your keys" },
    { value: "resolve", label: "Test model resolution", hint: "Check how a ritual model resolves right now" },
  ];
  if (existingOverrides.length > 0) {
    menuOptions.push({
      value: "clear",
      label: "Remove a saved model override",
      badge: String(existingOverrides.length),
      hint: "Restore direct provider routing",
    });
  }
  menuOptions.push({ value: "list", label: "Show current routing summary" });

  const action = await ctx.promptSelect({
    title: "Model routing & live selection",
    subtitle: ws === null ? "Global scope (run /ws to attach a workspace)" : `Active workspace: ${ws}`,
    options: menuOptions,
    filterable: false,
  });
  if (action === null) return [];

  if (action === "balanced" || action === "fast" || action === "deep") {
    const scopePick =
      ws === null
        ? "global"
        : await ctx.promptSelect({
            title: `Apply '${action}' selection to which scope?`,
            options: [
              { value: "global", label: "Global (all workspaces)", badge: "default" },
              { value: "workspace", label: `Workspace '${ws}' only` },
            ],
            filterable: false,
          });
    if (scopePick === null) return [];
    const scope: "workspace" | "global" = scopePick === "workspace" ? "workspace" : "global";
    return runInteractiveModelSelect(ctx, { fromModel: action, scope, workspace: targetWs });
  }

  if (action === "remap") {
    const sourcePin = await ctx.promptSelect({
      title: "Which pinned model do you want to remap?",
      options: [
        { value: "sonnet", label: "sonnet", hint: "Anthropic balanced pin" },
        { value: "haiku", label: "haiku", hint: "Anthropic fast pin" },
        { value: "opus", label: "opus", hint: "Anthropic deep pin" },
        { value: "gpt", label: "gpt", hint: "OpenAI balanced pin" },
        { value: "o3", label: "o3", hint: "OpenAI deep pin" },
        { value: "__custom__", label: "Custom model name...", hint: "Type any exact model slug" },
      ],
      filterable: false,
    });
    if (sourcePin === null) return [];
    let fromModel = sourcePin;
    if (sourcePin === "__custom__") {
      const typed = await ctx.promptText("Pinned model name to remap (e.g. claude-sonnet-4-6)");
      if (typed === null || typed.trim().length === 0) return ["Cancelled."];
      fromModel = typed.trim();
    }
    const scopePick =
      ws === null
        ? "global"
        : await ctx.promptSelect({
            title: `Apply '${fromModel}' remap to which scope?`,
            options: [
              { value: "global", label: "Global (all workspaces)" },
              { value: "workspace", label: `Workspace '${ws}' only` },
            ],
            filterable: false,
          });
    if (scopePick === null) return [];
    const scope: "workspace" | "global" = scopePick === "workspace" ? "workspace" : "global";
    return runInteractiveModelSelect(ctx, { fromModel, scope, workspace: targetWs });
  }

  if (action === "browse") {
    const catalog = await fetchLiveModelsWithSpinner(ctx, { workspace: ws, refresh: true });
    if (!catalog.ok) return [`error: ${catalog.error ?? "failed to load models"}`];
    if (catalog.models.length === 0) return ["No live models found. Add a key with /auth first."];
    const picked = await ctx.promptSelect({
      title: `Live provider models (${String(catalog.models.length)} available)`,
      subtitle: "Press Enter on any model to set it as your default (balanced) model, or Esc to close",
      options: buildModelSelectOptions(catalog.models, { showProvider: catalog.providers.length > 1 }),
      filterable: true,
    });
    if (picked === null) return [];
    return applyModelOverride(ctx, {
      fromModel: "balanced",
      toModel: picked,
      scope: defaultScope,
      workspace: targetWs,
    });
  }

  if (action === "resolve") {
    const target = await ctx.promptSelect({
      title: "Test resolution for which model or tier?",
      options: [
        { value: "balanced", label: "balanced", hint: "Neutral balanced tier" },
        { value: "fast", label: "fast", hint: "Neutral fast tier" },
        { value: "deep", label: "deep", hint: "Neutral deep tier" },
        { value: "sonnet", label: "sonnet", hint: "Pinned Anthropic model" },
        { value: "opus", label: "opus", hint: "Pinned Anthropic deep model" },
        { value: "__custom__", label: "Custom model name..." },
      ],
      filterable: false,
    });
    if (target === null) return [];
    const requested =
      target === "__custom__" ? (await ctx.promptText("Model or tier to test", "sonnet")) ?? "" : target;
    if (requested.trim().length === 0) return ["Cancelled."];
    if (ctx.backend.resolveModel === undefined) return ["Model resolution backend unavailable."];
    const res = await ctx.backend.resolveModel(ctx.config, {
      workspace: targetWs,
      requested: requested.trim(),
      lightCandle: false,
    });
    if (res.error !== undefined) return [`error: ${res.error}`];
    if (res.resolved) {
      return [
        `Resolved '${res.requested ?? requested}' -> ${res.provider ?? "?"}/${res.model ?? "?"} (tier: ${res.tier ?? "?"}, source: ${res.source ?? "?"})`,
      ];
    }
    const available =
      res.availableProviders !== undefined && res.availableProviders.length > 0
        ? res.availableProviders.join(", ")
        : "none";
    return [
      `Blocked: '${res.requested ?? requested}' requires '${res.missingProvider ?? "?"}' (configured: ${available}).`,
      "Run /model -> 'Remap a pinned ritual model' or add the missing key with /auth.",
    ];
  }

  if (action === "clear") {
    if (ctx.backend.deleteModelOverride === undefined) return ["Override delete unavailable."];
    const pick = await ctx.promptSelect({
      title: "Select model override to remove",
      options: existingOverrides.map((o) => ({
        value: `${o.workspaceId === null ? "global" : "workspace"}\0${o.fromModel}`,
        label: `${o.fromModel} -> ${o.toModel}`,
        badge: o.workspaceId ?? "global",
        hint: `approved by ${o.approvedBy}`,
      })),
      filterable: false,
    });
    if (pick === null) return [];
    const [scopePart, fromModel] = pick.split("\0");
    if (fromModel === undefined) return [];
    const scope: "workspace" | "global" = scopePart === "global" ? "global" : "workspace";
    const del = await ctx.backend.deleteModelOverride(ctx.config, {
      workspace: scope === "global" ? "_global" : targetWs,
      fromModel,
      scope,
    });
    if (!del.ok) return [`error: ${del.error ?? "failed to remove override"}`];
    return [del.deleted ? `Removed override '${fromModel}' [${scope}].` : `Override '${fromModel}' was already absent.`];
  }

  // Fallback "list" summary
  const lines: string[] = [];
  if (existingOverrides.length === 0) {
    lines.push("No trusted model overrides configured.");
  } else {
    lines.push("Trusted model overrides:");
    for (const o of existingOverrides) {
      lines.push(`  ${o.fromModel} -> ${o.toModel}  [${o.workspaceId ?? "global"}]  approved=${o.approvedBy}`);
    }
  }
  return lines;
}

/** Interactive workspace switcher for `/ws` or `/workspaces` with no args. */
export async function runInteractiveWorkspaceSwitcher(ctx: InteractiveFlowContext): Promise<readonly string[]> {
  const listWs = ctx.backend.listWorkspaces;
  if (listWs === undefined) return ["Control Plane unreachable."];
  const workspaces = await ctx.withSpinner("Loading workspaces...", () => listWs(ctx.config));
  if (workspaces === null) return ["Control Plane unreachable."];
  if (workspaces.length === 0) return ["No workspaces registered yet."];

  const sorted = workspaces.toSorted((a, b) => a.slug.localeCompare(b.slug));
  const picked = await ctx.promptSelect({
    title: "Switch active workspace",
    subtitle: "Plain text messages go to the attached workspace Master Djinn",
    options: sorted.map((ws) => ({
      value: ws.slug,
      label: ws.slug,
      badge: ws.defaultIsolation,
      hint: ws.displayName,
    })),
    initialValue: ctx.config.activeWorkspace ?? undefined,
    filterable: sorted.length > 6,
  });
  if (picked === null) return [];

  const next: ConsoleConfig = { ...ctx.config, activeWorkspace: picked };
  const saved = ctx.saveConfig(next);
  if (!saved.ok) return [`error: ${saved.error ?? "invalid config"}`];
  ctx.config = next;
  return [`Attached console to workspace '${picked}'. Type plain text to talk to its Master Djinn.`];
}

/** Interactive Candle triage picker when running `/candles` with no args on a TTY. */
export async function runInteractiveCandlesMenu(ctx: InteractiveFlowContext): Promise<readonly string[]> {
  const dash = await ctx.backend.fetchDashboard(ctx.config);
  if (dash === null) return ["Control Plane unreachable."];
  if (dash.litCandles.length === 0) return ["No lit Candles."];

  const picked = await ctx.promptSelect({
    title: `Lit Candles (${String(dash.litCandles.length)})`,
    subtitle: "Select a Candle to answer, accept, or put out",
    options: dash.litCandles.map((c) => ({
      value: `${c.workspaceId}\0${c.key}`,
      label: `${c.workspaceId} / ${c.key}`,
      badge: c.severity,
      hint: c.title,
    })),
    filterable: dash.litCandles.length > 6,
  });
  if (picked === null) return [];
  const [workspace, key] = picked.split("\0");
  if (workspace === undefined || key === undefined) return [];

  const action = await ctx.promptSelect({
    title: `Action for ${workspace}/${key}`,
    options: [
      { value: "answer", label: "Answer with a trusted ruling", hint: "Writes a trusted operator ruling and wakes Djinn" },
      { value: "accept", label: "Accept as-is", hint: "Approve current state" },
      { value: "out", label: "Put out (dismiss)", hint: "Close without changing policy" },
    ],
    filterable: false,
  });
  if (action !== "answer" && action !== "accept" && action !== "out") return [];

  let note: string | null = null;
  if (action === "answer") {
    const text = await ctx.promptText("Trusted ruling note");
    if (text === null || text.trim().length === 0) return ["Cancelled. Answer requires a note."];
    note = text.trim();
  }
  const msg = await ctx.backend.applyCandleAction(ctx.config, { workspace, key, action, note });
  return [msg];
}
