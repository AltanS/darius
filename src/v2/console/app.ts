/**
 * Interactive `darius console` TUI shell (agy-style slash commands + Djinn chat).
 * Pure command execution sits in `executeConsoleLine` so every flow is testable
 * without a real TTY; `runConsole` owns terminal raw-mode prompts and cleanup.
 */

import { createInterface, type Interface as ReadlineInterface } from "node:readline";

import type { DashboardSnapshot } from "../contracts/api.ts";
import {
  completeSlashCommand,
  CONSOLE_SLASH_COMMANDS,
  looksLikeRawSecret,
  parseSlashInput,
  type ConsoleConfig,
} from "../contracts/console.ts";
import { parseModelProvider } from "../control-plane/model-routing.ts";
import { VERSION } from "../../version.ts";
import {
  consoleConfigPath,
  loadConsoleConfig,
  removeConsoleSecret,
  saveConsoleConfig,
  saveConsoleSecret,
} from "./config-store.ts";
import {
  createHttpConsoleBackend,
  type ConsoleBackend,
  type RemoteKeySummary,
} from "./http-backend.ts";

export { createHttpConsoleBackend } from "./http-backend.ts";
export type {
  ConsoleBackend,
  DeleteRemoteModelOverrideInput,
  DeleteRemoteModelOverrideOutput,
  RemoteKeySummary,
  RemoteModelOverrideSummary,
  RemoteModelResolveInput,
  RemoteModelResolveOutput,
  RemoteSuggestedRemap,
  RemoteWorkspaceSummary,
  SaveRemoteKeyInput,
  SaveRemoteKeyOutput,
  SaveRemoteModelOverrideInput,
  SaveRemoteModelOverrideOutput,
} from "./http-backend.ts";

export interface ConsoleSessionContext {
  config: ConsoleConfig;
  readonly promptSecret: (label: string) => Promise<string | null>;
  readonly saveConfig: (cfg: ConsoleConfig) => { readonly ok: boolean; readonly error?: string };
  readonly saveSecret: (slot: string, secret: string) => void;
  readonly removeSecret: (slot: string) => boolean;
  readonly backend: ConsoleBackend;
}

export interface ConsoleCommandResult {
  readonly lines: readonly string[];
  readonly exit: boolean;
}

export interface MaskedInputState {
  buffer: string;
  inEscape: boolean;
  inCsi: boolean;
  done: boolean;
  cancelled: boolean;
}

export function createMaskedInputState(): MaskedInputState {
  return { buffer: "", inEscape: false, inCsi: false, done: false, cancelled: false };
}

/**
 * Consume one chunk of raw TTY bytes for a masked secret prompt.
 * Strips ANSI escape and bracketed-paste sequences (`\x1b[200~` / `\x1b[201~`)
 * so pasting an API key never corrupts the stored secret.
 */
export function processMaskedInputChunk(state: MaskedInputState, text: string): void {
  for (const ch of text) {
    if (state.done) return;
    const code = ch.charCodeAt(0);

    if (state.inEscape) {
      if (!state.inCsi) {
        if (ch === "[") {
          state.inCsi = true;
          continue;
        }
        state.inEscape = false;
        continue;
      }
      if (code >= 0x40 && code <= 0x7e) {
        state.inEscape = false;
        state.inCsi = false;
      }
      continue;
    }

    if (ch === "\u001b") {
      state.inEscape = true;
      state.inCsi = false;
      continue;
    }
    if (ch === "\u0003" || ch === "\u0004") {
      state.cancelled = true;
      state.done = true;
      return;
    }
    if (ch === "\r" || ch === "\n") {
      state.done = true;
      return;
    }
    if (ch === "\u007f" || ch === "\b") {
      if (state.buffer.length > 0) state.buffer = state.buffer.slice(0, -1);
      continue;
    }
    if (code >= 0x20) {
      state.buffer += ch;
    }
  }
}

function formatKeyLine(key: RemoteKeySummary): string {
  const scope = key.workspaceId ?? "global";
  const budget = key.monthlyBudgetUsd === null ? "" : `  budget=$${String(key.monthlyBudgetUsd)}/mo`;
  return `  ${key.provider.padEnd(11)} ${key.label.padEnd(18)} [${scope}]${budget}`;
}

function formatStatus(
  cfg: ConsoleConfig,
  dash: DashboardSnapshot | null,
  remoteKeys: readonly RemoteKeySummary[] | null,
): readonly string[] {
  const target =
    cfg.mode === "remote"
      ? `remote (${cfg.db.remoteUrl ?? "unset"})`
      : `local (${cfg.db.localPostgresUrl ?? cfg.db.localDataDir ?? "unset"})`;
  const backup =
    cfg.backup.bucket === null
      ? "not configured (run /backup set <bucket>)"
      : `s3://${cfg.backup.bucket}/${cfg.backup.prefix} (parquet: ${cfg.backup.parquetPrefix}, remote_prune: ${cfg.backup.remotePrune ? "on" : "off"})`;

  const providerSet = new Set<string>(cfg.auth.providersConfigured);
  if (remoteKeys !== null) {
    for (const key of remoteKeys) providerSet.add(key.provider);
  }
  const providers = providerSet.size === 0 ? "none" : [...providerSet].toSorted().join(", ");

  const lines: string[] = [
    `darius console ${VERSION}`,
    `  mode:       ${target}`,
    `  auth:       ${cfg.auth.mode}${cfg.auth.tokenLabel === null ? "" : ` (${cfg.auth.tokenLabel})`} | keys: ${providers}`,
    `  backups:    ${backup}`,
    `  workspace:  ${cfg.activeWorkspace ?? "(none attached; use /djinn use <workspace>)"}`,
    `  config:     ${consoleConfigPath()}`,
  ];

  if (dash === null) {
    lines.push("  fleet:      offline or local standalone (start Control Plane or set /db remote <url>)");
    return lines;
  }

  lines.push(
    `  fleet:      ${String(dash.onlineWorkers)} workers, ${String(dash.djinns.length)} djinns, ${String(dash.litCandles.length)} lit candles, ${String(dash.pendingApprovals)} approvals, ${String(dash.failingVigils)} failing vigils`,
  );
  return lines;
}

function formatHelp(): readonly string[] {
  const lines = ["Commands:"];
  for (const item of CONSOLE_SLASH_COMMANDS) {
    lines.push(`  ${item.usage.padEnd(56)} ${item.summary}`);
  }
  lines.push("Type plain text (without /) to message the active workspace Master Djinn.");
  return lines;
}

async function handleDbCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const sub = args[0]?.toLowerCase() ?? "status";
  if (sub === "status") {
    return [
      `mode: ${ctx.config.mode}`,
      `remoteUrl: ${ctx.config.db.remoteUrl ?? "(unset)"}`,
      `localPostgresUrl: ${ctx.config.db.localPostgresUrl ?? "(unset)"}`,
      `localDataDir: ${ctx.config.db.localDataDir ?? "(unset)"}`,
    ];
  }
  if (sub === "remote") {
    const url = args[1];
    if (url === undefined || url.trim().length === 0) return ["usage: /db remote <https://control-plane-url>"];
    const next: ConsoleConfig = {
      ...ctx.config,
      mode: "remote",
      db: { ...ctx.config.db, remoteUrl: url.trim() },
    };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid config"}`];
    ctx.config = next;
    return [`Switched to remote mode: ${url.trim()}`];
  }
  if (sub === "local") {
    const target = args[1] ?? ctx.config.db.localPostgresUrl ?? "postgres://127.0.0.1:5432/darius";
    const next: ConsoleConfig = {
      ...ctx.config,
      mode: "local",
      db: { ...ctx.config.db, localPostgresUrl: target },
    };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid config"}`];
    ctx.config = next;
    return [`Switched to local mode: ${target}`];
  }
  return ["usage: /db [status | local <postgres-dsn> | remote <url>]"];
}

async function handleBackupCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const sub = args[0]?.toLowerCase() ?? "status";
  if (sub === "status") {
    return [
      `bucket:        ${ctx.config.backup.bucket ?? "(unset)"}`,
      `endpoint:      ${ctx.config.backup.endpoint ?? "(default S3)"}`,
      `region:        ${ctx.config.backup.region ?? "auto"}`,
      `backup prefix: ${ctx.config.backup.prefix}`,
      `events prefix: ${ctx.config.backup.parquetPrefix}`,
      `remote_prune:  ${ctx.config.backup.remotePrune ? "on" : "off (no-delete safe)"}`,
    ];
  }
  if (sub === "set") {
    const bucket = args[1];
    if (bucket === undefined || bucket.trim().length === 0) return ["usage: /backup set <bucket> [https://endpoint] [region]"];
    const endpoint = args[2] ?? ctx.config.backup.endpoint;
    const region = args[3] ?? ctx.config.backup.region ?? "auto";
    const next: ConsoleConfig = {
      ...ctx.config,
      backup: { ...ctx.config.backup, bucket: bucket.trim(), endpoint, region },
    };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid backup config"}`];
    ctx.config = next;
    return [`Saved backup destination: s3://${bucket.trim()}/${next.backup.prefix} (events: ${next.backup.parquetPrefix})`];
  }
  if (sub === "prune") {
    const flag = args[1]?.toLowerCase();
    if (flag !== "on" && flag !== "off") return ["usage: /backup prune <on|off>"];
    const next: ConsoleConfig = {
      ...ctx.config,
      backup: { ...ctx.config.backup, remotePrune: flag === "on" },
    };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid backup config"}`];
    ctx.config = next;
    return [`Set remote_prune = ${flag}.`];
  }
  return ["usage: /backup [status | set <bucket> [endpoint] [region] | prune <on|off>]"];
}

interface ParsedAuthKeyArgs {
  readonly ok: true;
  readonly provider: string;
  readonly label: string;
  readonly workspaceId: string | null;
  readonly monthlyBudgetUsd: number | null;
  readonly localOnly: boolean;
}

interface ParsedAuthKeyError {
  readonly ok: false;
  readonly error: string;
}

function parseAuthKeyArgs(args: readonly string[], activeWorkspace: string | null): ParsedAuthKeyArgs | ParsedAuthKeyError {
  const rawProvider = args[1];
  if (rawProvider === undefined || rawProvider.trim().length === 0) {
    return { ok: false, error: "usage: /auth key <gemini|anthropic|openai|openrouter> [label] [--workspace <ws>|--global] [--budget <usd>] [--local-only]" };
  }
  const provider = parseModelProvider(rawProvider);
  if (provider === null) {
    return { ok: false, error: `unsupported provider '${rawProvider}'. Use gemini, anthropic, openai, or openrouter.` };
  }

  let label = `default-${provider}`;
  let workspaceId: string | null = null;
  let monthlyBudgetUsd: number | null = null;
  let localOnly = false;
  let labelSet = false;

  for (let i = 2; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (looksLikeRawSecret(token)) {
      return { ok: false, error: "error: never pass API keys on the command line. Run '/auth key <provider>' and paste at the masked prompt." };
    }
    if (token === "--local-only") {
      localOnly = true;
      continue;
    }
    if (token === "--global") {
      workspaceId = null;
      continue;
    }
    if (token === "--workspace" || token === "--ws") {
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        workspaceId = next.trim();
        i += 1;
        continue;
      }
      if (activeWorkspace === null) {
        return { ok: false, error: "error: --workspace needs a workspace slug (or attach one with /djinn use <workspace>)." };
      }
      workspaceId = activeWorkspace;
      continue;
    }
    if (token === "--budget") {
      const next = args[i + 1];
      const parsed = next === undefined ? Number.NaN : Number(next);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { ok: false, error: "error: --budget must be a positive USD number." };
      }
      monthlyBudgetUsd = parsed;
      i += 1;
      continue;
    }
    if (token.startsWith("--")) {
      return { ok: false, error: `unknown option '${token}'. Use --workspace <ws>, --global, --budget <usd>, or --local-only.` };
    }
    if (!labelSet) {
      label = token.trim();
      labelSet = true;
      continue;
    }
    return { ok: false, error: `unexpected argument '${token}'.` };
  }

  return { ok: true, provider, label, workspaceId, monthlyBudgetUsd, localOnly };
}

async function handleAuthCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const sub = args[0]?.toLowerCase() ?? "status";
  if (sub === "status") {
    const localProviders =
      ctx.config.auth.providersConfigured.length === 0 ? "none" : ctx.config.auth.providersConfigured.join(", ");
    const lines = [
      `auth mode:     ${ctx.config.auth.mode}`,
      `token:         ${ctx.config.auth.tokenLabel ?? "(none)"}`,
      `local vault:   ${localProviders}`,
    ];
    if (ctx.config.mode === "remote" && ctx.backend.listRemoteKeys !== undefined) {
      const remoteKeys = await ctx.backend.listRemoteKeys(ctx.config);
      if (remoteKeys === null) {
        lines.push("remote vault:  unreachable");
      } else if (remoteKeys.length === 0) {
        lines.push("remote vault:  none");
      } else {
        lines.push(`remote vault:  ${String(remoteKeys.length)} key(s)`);
        for (const key of remoteKeys) lines.push(formatKeyLine(key));
      }
    }
    lines.push("Use '/auth key <gemini|anthropic|openai|openrouter> [label] [--workspace <ws>] [--budget <usd>]' (masked input).");
    return lines;
  }

  if (sub === "keys" || sub === "list") {
    if (ctx.config.mode === "remote" && ctx.backend.listRemoteKeys !== undefined) {
      const remoteKeys = await ctx.backend.listRemoteKeys(ctx.config);
      if (remoteKeys === null) return ["Control Plane unreachable."];
      if (remoteKeys.length === 0) return ["No API keys stored in the remote Control Plane vault yet. Run '/auth key gemini' to add one."];
      return ["Vaulted Control Plane keys:", ...remoteKeys.map(formatKeyLine)];
    }
    const localProviders = ctx.config.auth.providersConfigured;
    if (localProviders.length === 0) return ["No API keys stored in the local 0o600 vault yet."];
    return ["Local 0o600 vault providers:", ...localProviders.map((p) => `  ${p}`)];
  }

  if (sub === "login") {
    const mode = args[1]?.toLowerCase() ?? "tailnet";
    if (mode === "tailnet") {
      const next: ConsoleConfig = {
        ...ctx.config,
        auth: { ...ctx.config.auth, mode: "tailnet", tokenLabel: null },
      };
      const saved = ctx.saveConfig(next);
      if (!saved.ok) return [`error: ${saved.error ?? "invalid auth config"}`];
      ctx.config = next;
      return ["Auth mode set to tailnet (X-Tailnet-Device)."];
    }
    if (mode === "token") {
      const label = args[2] ?? "operator-token";
      const token = await ctx.promptSecret(`Paste scoped token for '${label}' (input masked): `);
      if (token === null || token.trim().length === 0) return ["Cancelled. No token saved."];
      ctx.saveSecret("control_plane_token", token);
      const next: ConsoleConfig = {
        ...ctx.config,
        auth: { ...ctx.config.auth, mode: "token", tokenLabel: label },
      };
      const saved = ctx.saveConfig(next);
      if (!saved.ok) return [`error: ${saved.error ?? "invalid auth config"}`];
      ctx.config = next;
      return [`Saved token '${label}' in local 0o600 vault.`];
    }
    return ["usage: /auth login <tailnet|token> [label]"];
  }

  if (sub === "key") {
    const parsed = parseAuthKeyArgs(args, ctx.config.activeWorkspace);
    if (!parsed.ok) return [parsed.error];
    const scopeLabel = parsed.workspaceId ?? "global";
    const secret = await ctx.promptSecret(`Enter API key for ${parsed.provider} (${scopeLabel}, input masked): `);
    if (secret === null || secret.trim().length === 0) return ["Cancelled. No key saved."];

    ctx.saveSecret(`provider:${parsed.provider}`, secret);
    const providers = new Set(ctx.config.auth.providersConfigured);
    providers.add(parsed.provider);
    const next: ConsoleConfig = {
      ...ctx.config,
      auth: { ...ctx.config.auth, providersConfigured: [...providers].toSorted() },
    };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid auth config"}`];
    ctx.config = next;

    const lines: string[] = [];
    if (ctx.config.mode === "remote" && !parsed.localOnly && ctx.backend.saveRemoteKey !== undefined) {
      const uploaded = await ctx.backend.saveRemoteKey(ctx.config, {
        workspaceId: parsed.workspaceId,
        provider: parsed.provider,
        label: parsed.label,
        secret: secret.trim(),
        monthlyBudgetUsd: parsed.monthlyBudgetUsd,
      });
      if (!uploaded.ok) {
        lines.push(`Saved ${parsed.provider} API key in local 0o600 vault.`);
        lines.push(`Warning: failed to upload key to remote Control Plane (${uploaded.error ?? "unknown error"}).`);
        return lines;
      }
      const remoteScope = uploaded.workspaceId ?? "global";
      const idText = uploaded.id === undefined ? "" : ` id=${uploaded.id}`;
      lines.push(`Saved ${parsed.provider} API key (label=${parsed.label}, scope=${remoteScope}${idText}) in local 0o600 vault and remote Control Plane vault.`);
      if (uploaded.closedCandles !== undefined && uploaded.closedCandles.length > 0) {
        lines.push(`Answered open Candles: ${uploaded.closedCandles.join(", ")}`);
      }
      return lines;
    }

    return [`Saved ${parsed.provider} API key in local 0o600 vault.`];
  }

  if (sub === "logout") {
    ctx.removeSecret("control_plane_token");
    const next: ConsoleConfig = {
      ...ctx.config,
      auth: { ...ctx.config.auth, mode: "local", tokenLabel: null },
    };
    ctx.saveConfig(next);
    ctx.config = next;
    return ["Cleared saved Control Plane token."];
  }

  return ["usage: /auth [status | keys | login <tailnet|token> | key <provider> [label] [--workspace <ws>] | logout]"];
}

interface ParsedModelScope {
  readonly ok: true;
  readonly positional: readonly string[];
  readonly scope: "workspace" | "global";
  readonly workspace: string | null;
  readonly lightCandle: boolean;
}

interface ParsedModelScopeError {
  readonly ok: false;
  readonly error: string;
}

function parseModelFlags(args: readonly string[], activeWorkspace: string | null): ParsedModelScope | ParsedModelScopeError {
  const positional: string[] = [];
  let scope: "workspace" | "global" = "workspace";
  let workspace: string | null = activeWorkspace;
  let lightCandle = false;

  for (let i = 1; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (token === "--global") {
      scope = "global";
      workspace = "_global";
      continue;
    }
    if (token === "--light-candle") {
      lightCandle = true;
      continue;
    }
    if (token === "--workspace" || token === "--ws") {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("--")) {
        return { ok: false, error: "error: --workspace requires a workspace slug." };
      }
      scope = "workspace";
      workspace = next.trim();
      i += 1;
      continue;
    }
    if (token.startsWith("--")) {
      return { ok: false, error: `unknown option '${token}'.` };
    }
    positional.push(token);
  }

  return { ok: true, positional, scope, workspace, lightCandle };
}

async function handleModelCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const sub = args[0]?.toLowerCase() ?? "list";

  if (sub === "list" || sub === "status") {
    if (ctx.config.mode !== "remote" || ctx.backend.listModelOverrides === undefined) {
      return ["Model routing requires a connected remote Control Plane (/db remote <url>)."];
    }
    const ws = args[1]?.trim() || ctx.config.activeWorkspace || "_global";
    const [overrides, keys] = await Promise.all([
      ctx.backend.listModelOverrides(ctx.config, ws),
      ctx.backend.listRemoteKeys === undefined ? Promise.resolve(null) : ctx.backend.listRemoteKeys(ctx.config),
    ]);
    if (overrides === null) return ["Control Plane unreachable."];

    const lines: string[] = [];
    if (keys !== null) {
      const providers = [...new Set(keys.map((k) => k.provider))].toSorted();
      lines.push(`Configured providers: ${providers.length === 0 ? "none" : providers.join(", ")}`);
    }
    if (overrides.length === 0) {
      lines.push(`No trusted model overrides for ${ws === "_global" ? "global scope" : `workspace '${ws}'`}.`);
      lines.push("Use '/model resolve <sonnet|balanced>' to test routing or '/model remap <from> <to> [--global]' to approve a remap.");
      return lines;
    }
    lines.push(`Trusted model overrides (${ws === "_global" ? "global" : ws}):`);
    for (const item of overrides) {
      const scopeLabel = item.workspaceId ?? "global";
      lines.push(`  ${item.fromModel} -> ${item.toModel}  [${scopeLabel}]  approved=${item.approvedBy}`);
    }
    return lines;
  }

  if (sub === "resolve" || sub === "check" || sub === "test") {
    if (ctx.config.mode !== "remote" || ctx.backend.resolveModel === undefined) {
      return ["Model resolution requires a connected remote Control Plane (/db remote <url>)."];
    }
    const parsed = parseModelFlags(args, ctx.config.activeWorkspace);
    if (!parsed.ok) return [parsed.error];
    const requestedRaw = parsed.positional[0];
    if (requestedRaw === undefined || requestedRaw.trim().length === 0) {
      return ["usage: /model resolve <model|tier|a,b> [workspace] [--light-candle]"];
    }
    const explicitWs = parsed.positional[1]?.trim() ?? parsed.workspace;
    if (parsed.lightCandle && (explicitWs === null || explicitWs === "_global")) {
      return ["error: --light-candle requires a workspace slug (pass one or run /djinn use <workspace>)."];
    }
    const targetWs = explicitWs ?? "_global";
    const requested: string | readonly string[] = requestedRaw.includes(",")
      ? requestedRaw.split(",").map((s) => s.trim()).filter((s) => s.length > 0)
      : requestedRaw.trim();

    const out = await ctx.backend.resolveModel(ctx.config, {
      workspace: targetWs,
      requested,
      lightCandle: parsed.lightCandle,
    });
    if (out.error !== undefined) return [`error: ${out.error}`];
    if (out.resolved) {
      return [
        `Resolved '${out.requested ?? requestedRaw}' -> ${out.provider ?? "?"}/${out.model ?? "?"} (tier: ${out.tier ?? "?"}, source: ${out.source ?? "?"})`,
      ];
    }

    const available =
      out.availableProviders !== undefined && out.availableProviders.length > 0
        ? out.availableProviders.join(", ")
        : "none";
    const lines: string[] = [
      out.reason === "no_providers_configured"
        ? `Blocked: no model API keys are configured on the Control Plane.`
        : `Blocked: '${out.requested ?? requestedRaw}' requires '${out.missingProvider ?? "?"}' (configured: ${available}).`,
    ];
    if (out.candleKey !== undefined && out.candleKey !== null) {
      lines.push(`Lit Candle: ${out.candleKey}`);
    }
    const firstRemap = out.suggestedRemaps?.[0];
    const scopeHint = targetWs === "_global" ? " --global" : "";
    if (firstRemap !== undefined) {
      lines.push(`Approve a trusted remap: /model remap ${out.requested ?? requestedRaw} ${firstRemap.targetModel}${scopeHint}`);
    }
    const keyTarget = out.missingProvider !== undefined && out.missingProvider !== "any" ? out.missingProvider : "gemini";
    lines.push(`Or add a provider key:   /auth key ${keyTarget}`);
    return lines;
  }

  if (sub === "remap" || sub === "override" || sub === "map" || sub === "approve") {
    if (ctx.config.mode !== "remote" || ctx.backend.saveModelOverride === undefined) {
      return ["Model overrides require a connected remote Control Plane (/db remote <url>)."];
    }
    const parsed = parseModelFlags(args, ctx.config.activeWorkspace);
    if (!parsed.ok) return [parsed.error];
    const fromModel = parsed.positional[0];
    const toModel = parsed.positional[1];
    if (fromModel === undefined || toModel === undefined) {
      return ["usage: /model remap <fromModel> <toModel> [--workspace <ws> | --global]"];
    }
    if (parsed.scope === "workspace" && (parsed.workspace === null || parsed.workspace === "_global")) {
      return ["No workspace attached. Run /djinn use <workspace>, pass --workspace <ws>, or pass --global."];
    }
    const targetWs = parsed.scope === "global" ? "_global" : (parsed.workspace ?? "_global");
    const saved = await ctx.backend.saveModelOverride(ctx.config, {
      workspace: targetWs,
      fromModel,
      toModel,
      scope: parsed.scope,
    });
    if (!saved.ok) return [`error: ${saved.error ?? "failed to save model override"}`];
    const scopeText = parsed.scope === "global" ? "global" : targetWs;
    const eventText = saved.trustedEventId === undefined ? "" : ` (event: ${saved.trustedEventId})`;
    const lines = [`Approved trusted remap [${scopeText}]: ${fromModel} -> ${toModel}${eventText}`];
    if (saved.closedCandleKey !== undefined && saved.closedCandleKey !== null) {
      lines.push(`Answered open Candle: ${saved.closedCandleKey}`);
    }
    return lines;
  }

  if (sub === "clear" || sub === "remove" || sub === "unmap" || sub === "delete") {
    if (ctx.config.mode !== "remote" || ctx.backend.deleteModelOverride === undefined) {
      return ["Model overrides require a connected remote Control Plane (/db remote <url>)."];
    }
    const parsed = parseModelFlags(args, ctx.config.activeWorkspace);
    if (!parsed.ok) return [parsed.error];
    const fromModel = parsed.positional[0];
    if (fromModel === undefined) {
      return ["usage: /model clear <fromModel> [--workspace <ws> | --global]"];
    }
    if (parsed.scope === "workspace" && (parsed.workspace === null || parsed.workspace === "_global")) {
      return ["No workspace attached. Run /djinn use <workspace>, pass --workspace <ws>, or pass --global."];
    }
    const targetWs = parsed.scope === "global" ? "_global" : (parsed.workspace ?? "_global");
    const res = await ctx.backend.deleteModelOverride(ctx.config, {
      workspace: targetWs,
      fromModel,
      scope: parsed.scope,
    });
    if (!res.ok) return [`error: ${res.error ?? "failed to delete model override"}`];
    const scopeText = parsed.scope === "global" ? "global" : targetWs;
    if (!res.deleted) return [`No model override found for '${fromModel}' [${scopeText}].`];
    return [`Removed model override '${fromModel}' [${scopeText}].`];
  }

  return ["usage: /model [list [ws] | resolve <model|tier> [ws] [--light-candle] | remap <from> <to> [--global] | clear <from> [--global]]"];
}

async function handleDjinnCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const sub = args[0]?.toLowerCase() ?? "list";
  if (sub === "use") {
    const ws = args[1];
    if (ws === undefined || ws.trim().length === 0) return ["usage: /djinn use <workspace>"];
    const next: ConsoleConfig = { ...ctx.config, activeWorkspace: ws.trim() };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid config"}`];
    ctx.config = next;
    return [`Attached console to workspace '${ws.trim()}'. Type plain text to talk to its Master Djinn.`];
  }
  if (sub === "list") {
    const dash = await ctx.backend.fetchDashboard(ctx.config);
    if (dash === null) return ["Control Plane unreachable. Set /db remote <url> or start the local server."];
    if (dash.djinns.length === 0) return ["No Djinns registered yet."];
    return dash.djinns.map(
      (d) =>
        `  ${d.workspaceId}/${d.role}  ${d.id}  [${d.status}]  ${d.harness}${d.model === null ? "" : `:${d.model}`}  pending=${String(d.pendingMessages)}`,
    );
  }
  if (sub === "steer" || sub === "say") {
    const target = args[1];
    const text = args.slice(2).join(" ").trim();
    if (target === undefined || text.length === 0) return ["usage: /djinn steer <workspace-or-djinn> <message>"];
    const reply = await ctx.backend.sendDjinnMessage(ctx.config, target, text);
    return [reply];
  }
  return ["usage: /djinn [list | use <workspace> | steer <workspace-or-djinn> <message>]"];
}

async function handleCandlesCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const sub = args[0]?.toLowerCase() ?? "list";
  if (sub === "list") {
    const dash = await ctx.backend.fetchDashboard(ctx.config);
    if (dash === null) return ["Control Plane unreachable."];
    if (dash.litCandles.length === 0) return ["No lit Candles."];
    return dash.litCandles.map(
      (c) => `  [${c.severity}] ${c.workspaceId} ${c.key}  ${c.title}`,
    );
  }
  if (sub === "answer" || sub === "accept" || sub === "out") {
    const ws = args[1];
    const key = args[2];
    const note = args.slice(3).join(" ").trim();
    if (ws === undefined || key === undefined) return [`usage: /candles ${sub} <workspace> <key> [note]`];
    if (sub === "answer" && note.length === 0) return ["error: /candles answer requires a note"];
    const res = await ctx.backend.applyCandleAction(ctx.config, {
      workspace: ws,
      key,
      action: sub,
      note: note.length === 0 ? null : note,
    });
    return [res];
  }
  return ["usage: /candles [list | answer <ws> <key> <note> | accept <ws> <key> | out <ws> <key>]"];
}

async function handleMemoryCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const ws = ctx.config.activeWorkspace;
  if (ws === null) return ["No workspace attached. Run /djinn use <workspace> first."];
  if (ctx.backend.queryMemory === undefined) return ["Memory query backend is not attached."];

  const first = args[0]?.toLowerCase() ?? "rulings";
  let sql: string;
  if (first === "rulings") {
    sql = "SELECT * FROM v_trusted_rulings LIMIT 20";
  } else if (first === "candles") {
    sql = "SELECT * FROM v_lit_candles LIMIT 20";
  } else if (first === "findings") {
    sql = "SELECT * FROM v_recent_findings LIMIT 20";
  } else if (first === "vigils") {
    sql = "SELECT * FROM v_vigil_latest LIMIT 20";
  } else {
    sql = args.join(" ").trim();
  }
  return ctx.backend.queryMemory(ctx.config, ws, sql);
}

async function handleWorkspacesCommand(ctx: ConsoleSessionContext): Promise<readonly string[]> {
  if (ctx.backend.listWorkspaces !== undefined) {
    const workspaces = await ctx.backend.listWorkspaces(ctx.config);
    if (workspaces !== null) {
      if (workspaces.length === 0) return ["No workspaces yet."];
      return workspaces
        .toSorted((a, b) => a.slug.localeCompare(b.slug))
        .map((ws) => {
          const active = ctx.config.activeWorkspace === ws.slug || ctx.config.activeWorkspace === ws.id ? "*" : " ";
          return `${active} ${ws.slug.padEnd(22)} ${ws.displayName.padEnd(24)} [${ws.defaultIsolation}]`;
        });
    }
  }
  const dash = await ctx.backend.fetchDashboard(ctx.config);
  if (dash === null) return ["Control Plane unreachable."];
  const names = [...new Set(dash.djinns.map((d) => d.workspaceId))].toSorted();
  return names.length === 0 ? ["No workspaces yet."] : names.map((w) => `  ${w}`);
}

/** Execute one line inside `darius console`. Pure over injected context and backend. */
export async function executeConsoleLine(line: string, ctx: ConsoleSessionContext): Promise<ConsoleCommandResult> {
  const parsed = parseSlashInput(line);
  if (parsed.kind === "empty") return { lines: [], exit: false };
  if (parsed.kind === "unknown_slash") {
    return { lines: [`Unknown command ${parsed.rawCommand}. Type /help to list commands.`], exit: false };
  }
  if (parsed.kind === "chat") {
    if (ctx.config.activeWorkspace === null) {
      return { lines: ["No workspace attached. Run /djinn use <workspace> first, or type /help."], exit: false };
    }
    const reply = await ctx.backend.sendDjinnMessage(ctx.config, ctx.config.activeWorkspace, parsed.text);
    return { lines: [reply], exit: false };
  }

  switch (parsed.command) {
    case "help":
      return { lines: formatHelp(), exit: false };
    case "quit":
      return { lines: ["Goodbye."], exit: true };
    case "status": {
      const [dash, remoteKeys] = await Promise.all([
        ctx.backend.fetchDashboard(ctx.config),
        ctx.backend.listRemoteKeys === undefined ? Promise.resolve(null) : ctx.backend.listRemoteKeys(ctx.config),
      ]);
      return { lines: formatStatus(ctx.config, dash, remoteKeys), exit: false };
    }
    case "db":
      return { lines: await handleDbCommand(parsed.args, ctx), exit: false };
    case "backup":
      return { lines: await handleBackupCommand(parsed.args, ctx), exit: false };
    case "auth":
      return { lines: await handleAuthCommand(parsed.args, ctx), exit: false };
    case "model":
      return { lines: await handleModelCommand(parsed.args, ctx), exit: false };
    case "djinn":
      return { lines: await handleDjinnCommand(parsed.args, ctx), exit: false };
    case "candles":
      return { lines: await handleCandlesCommand(parsed.args, ctx), exit: false };
    case "memory":
      return { lines: await handleMemoryCommand(parsed.args, ctx), exit: false };
    case "workspaces":
      return { lines: await handleWorkspacesCommand(ctx), exit: false };
    case "workers": {
      const dash = await ctx.backend.fetchDashboard(ctx.config);
      if (dash === null) return { lines: ["Control Plane unreachable."], exit: false };
      return { lines: [`Online workers: ${String(dash.onlineWorkers)}`], exit: false };
    }
  }
}

/** Read one secret line from piped non-TTY stdin (for scripted `--exec` without secrets in argv). */
async function readLineFromNonTtyStdin(): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    let raw = "";
    const finish = (): void => {
      process.stdin.off("data", onData);
      process.stdin.off("end", onEnd);
      process.stdin.pause();
      const firstLine = raw.split(/\r?\n/u)[0]?.trim() ?? "";
      resolve(firstLine.length === 0 ? null : firstLine);
    };
    const onData = (chunk: Buffer): void => {
      raw += chunk.toString("utf8");
      if (raw.includes("\n")) finish();
    };
    const onEnd = (): void => finish();
    process.stdin.on("data", onData);
    process.stdin.once("end", onEnd);
    process.stdin.resume();
  });
}

/** Read a masked secret line directly from a TTY without echoing characters. */
async function readMaskedFromTty(label: string): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return readLineFromNonTtyStdin();
  }
  process.stdout.write(label);
  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise<string | null>((resolve) => {
    const state = createMaskedInputState();
    const cleanup = (): void => {
      process.stdin.off("data", onData);
      if (process.stdin.isTTY) process.stdin.setRawMode(wasRaw);
    };
    const onData = (chunk: Buffer): void => {
      processMaskedInputChunk(state, chunk.toString("utf8"));
      if (!state.done) return;
      cleanup();
      process.stdout.write("\n");
      resolve(state.cancelled ? null : state.buffer);
    };
    process.stdin.on("data", onData);
  });
}

export function createDefaultConsoleContext(): ConsoleSessionContext {
  return {
    config: loadConsoleConfig(),
    promptSecret: readMaskedFromTty,
    saveConfig: saveConsoleConfig,
    saveSecret: saveConsoleSecret,
    removeSecret: removeConsoleSecret,
    backend: createHttpConsoleBackend(),
  };
}

function createConsoleReadline(): ReadlineInterface {
  return createInterface({
    input: process.stdin,
    output: process.stdout,
    completer: (line: string): [string[], string] => [[...completeSlashCommand(line)], line],
  });
}

/** Run the interactive `darius console` terminal loop with tab completion and clean signal teardown. */
export async function runConsole(ctx: ConsoleSessionContext = createDefaultConsoleContext()): Promise<number> {
  const initial = await executeConsoleLine("/status", ctx);
  for (const line of initial.lines) console.log(line);
  console.log("Type /help for commands, Tab to complete, /quit to exit.\n");

  let rl = createConsoleReadline();
  let closingForSecret = false;

  const sessionCtx: ConsoleSessionContext = {
    get config() {
      return ctx.config;
    },
    set config(next: ConsoleConfig) {
      ctx.config = next;
    },
    saveConfig: ctx.saveConfig,
    saveSecret: ctx.saveSecret,
    removeSecret: ctx.removeSecret,
    backend: ctx.backend,
    async promptSecret(label: string): Promise<string | null> {
      // Detach readline while reading a masked secret so readline never echoes or buffers keystrokes.
      closingForSecret = true;
      rl.close();
      try {
        return await ctx.promptSecret(label);
      } finally {
        closingForSecret = false;
        rl = createConsoleReadline();
      }
    },
  };

  const promptLabel = (): string =>
    sessionCtx.config.activeWorkspace === null ? "darius> " : `darius(${sessionCtx.config.activeWorkspace})> `;

  const onSignal = (): void => {
    rl.close();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    for (;;) {
      const line = await new Promise<string | null>((resolve) => {
        let settled = false;
        const onClose = (): void => {
          if (settled || closingForSecret) return;
          settled = true;
          resolve(null);
        };
        rl.once("close", onClose);
        rl.question(promptLabel(), (answer) => {
          if (settled) return;
          settled = true;
          rl.off("close", onClose);
          resolve(answer);
        });
      });
      if (line === null) break;
      const result = await executeConsoleLine(line, sessionCtx);
      for (const out of result.lines) console.log(out);
      if (result.exit) break;
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    rl.close();
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  }
  return 0;
}
