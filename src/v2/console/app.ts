/**
 * Interactive `darius console` TUI shell (agy-style slash commands, searchable
 * arrow-key pickers, live provider model discovery, and Djinn chat).
 * Pure command execution sits in `executeConsoleLine` so every flow is testable
 * without a real TTY; `runConsole` owns terminal raw-mode prompts and cleanup.
 */

import { hostname } from "node:os";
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
import {
  HandoffHttpError,
  readHandoffMetaNumber,
  readHandoffMetaString,
  stagePairDeviceHandoff,
  stageStoreKeyHandoff,
  waitForHandoffResult,
} from "../handoff-client.ts";
import { tryNormalizeOrigin } from "../mcp/origin.ts";
import { tryRenderQrTerminal } from "../qr.ts";
import { VERSION } from "../../version.ts";
import { summarizeSkillState, type SkillSummary } from "../../cli/skill.ts";
import {
  consoleConfigPath,
  loadConsoleConfig,
  readConsoleSecret,
  removeConsoleSecret,
  saveConsoleConfig,
  saveConsoleSecret,
} from "./config-store.ts";
import {
  createHttpConsoleBackend,
  type ConsoleBackend,
  type RemoteKeySummary,
  type RemoteModelOverrideSummary,
  type RemoteWorkersOverview,
  type RemoteWorkspaceSummary,
} from "./http-backend.ts";
import {
  pickAuthKeyTarget,
  runInteractiveCandlesMenu,
  runInteractiveModelMenu,
  runInteractiveModelSelect,
  runInteractiveWorkspaceSwitcher,
  runPostKeyModelWizard,
  type InteractiveFlowContext,
} from "./interactive.ts";
import {
  createAnsiStyle,
  formatTokenCount,
  promptSelectOnTty,
  promptTextOnTty,
  renderBoxCard,
  withTtySpinner,
  type BannerRow,
  type PromptSelectOptions,
} from "./tui-ui.ts";

export { createHttpConsoleBackend } from "./http-backend.ts";
export type {
  ConsoleBackend,
  DeleteRemoteModelOverrideInput,
  DeleteRemoteModelOverrideOutput,
  FetchAvailableModelsInput,
  FetchAvailableModelsOutput,
  RemoteDiscoveredModel,
  RemoteKeySummary,
  RemoteModelOverrideSummary,
  RemoteModelResolveInput,
  RemoteModelResolveOutput,
  RemoteProviderModelCatalog,
  RemoteSchedulerSummary,
  RemoteSuggestedRemap,
  RemoteWorkerSummary,
  RemoteWorkersOverview,
  RemoteWorkspaceSummary,
  SaveRemoteKeyInput,
  SaveRemoteKeyOutput,
  SaveRemoteModelOverrideInput,
  SaveRemoteModelOverrideOutput,
} from "./http-backend.ts";
export {
  createSelectMenuState,
  getFilteredOptions,
  renderBoxCard,
  renderSelectMenuFrame,
  stepSelectMenu,
  stripAnsi,
  type PromptSelectOptions,
  type SelectMenuState,
  type SelectOption,
} from "./tui-ui.ts";

export interface ConsoleSessionContext {
  config: ConsoleConfig;
  readonly promptSecret: (label: string) => Promise<string | null>;
  readonly promptSelect?: (opts: PromptSelectOptions) => Promise<string | null>;
  readonly promptText?: (label: string, defaultValue?: string) => Promise<string | null>;
  readonly withSpinner?: <T>(message: string, work: () => Promise<T>) => Promise<T>;
  readonly interactive?: boolean;
  readonly saveConfig: (cfg: ConsoleConfig) => { readonly ok: boolean; readonly error?: string };
  readonly saveSecret: (slot: string, secret: string) => void;
  readonly removeSecret: (slot: string) => boolean;
  readonly backend: ConsoleBackend;
  readonly skillSummary?: () => SkillSummary | null;
  readonly handoffFetch?: typeof fetch;
  readonly handoffPollIntervalMs?: number;
  readonly writeLine?: (line: string) => void;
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

function toInteractiveFlow(ctx: ConsoleSessionContext): InteractiveFlowContext | null {
  if (ctx.promptSelect === undefined) return null;
  const promptSelect = ctx.promptSelect;
  const promptText = ctx.promptText ?? (async () => null);
  const withSpinner = ctx.withSpinner ?? (async <T>(_msg: string, work: () => Promise<T>): Promise<T> => work());
  return {
    get config() {
      return ctx.config;
    },
    set config(next: ConsoleConfig) {
      ctx.config = next;
    },
    backend: ctx.backend,
    promptSecret: ctx.promptSecret,
    promptSelect,
    promptText,
    withSpinner,
    saveConfig: ctx.saveConfig,
  };
}

function formatKeyLine(key: RemoteKeySummary): string {
  const scope = key.workspaceId ?? "global";
  const budget = key.monthlyBudgetUsd === null ? "" : `  budget=$${String(key.monthlyBudgetUsd)}/mo`;
  return `  ${key.provider.padEnd(11)} ${key.label.padEnd(18)} [${scope}]${budget}`;
}

interface FormatStatusInput {
  readonly cfg: ConsoleConfig;
  readonly dash: DashboardSnapshot | null;
  readonly remoteKeys: readonly RemoteKeySummary[] | null;
  readonly workspaces: readonly RemoteWorkspaceSummary[] | null;
  readonly overrides: readonly RemoteModelOverrideSummary[] | null;
  readonly workersOverview: RemoteWorkersOverview | null;
  readonly skillSummary: SkillSummary | null;
  readonly interactive: boolean;
}

function defaultSkillSummary(): SkillSummary | null {
  try {
    return summarizeSkillState();
  } catch {
    return null;
  }
}

function summarizeWorkers(dash: DashboardSnapshot | null, overview: RemoteWorkersOverview | null): string {
  if (overview !== null) {
    const online = overview.workers.filter((w) => w.status === "online");
    if (online.length === 0) return "0 online (start darius-v2-worker on any machine)";
    const labels = online.map((w) => `${w.name} [${w.drivers.join(", ")}]`).join(", ");
    return `${String(online.length)} online: ${labels}`;
  }
  if (dash === null) return "unknown (Control Plane unreachable)";
  return `${String(dash.onlineWorkers)} online`;
}

function summarizeModels(overrides: readonly RemoteModelOverrideSummary[] | null): string {
  if (overrides === null || overrides.length === 0) return "neutral tiers auto-route (/model to pick)";
  const shown = overrides
    .slice(0, 3)
    .map((o) => `${o.fromModel} -> ${o.toModel} [${o.workspaceId ?? "global"}]`)
    .join(", ");
  return overrides.length > 3 ? `${shown} (+${String(overrides.length - 3)} more)` : shown;
}

function formatStatus(input: FormatStatusInput): readonly string[] {
  const { cfg, dash, remoteKeys, workspaces, overrides, workersOverview, skillSummary, interactive } = input;
  const providerSet = new Set<string>(cfg.auth.providersConfigured);
  const remoteProviders = new Set<string>();
  if (remoteKeys !== null) {
    for (const key of remoteKeys) {
      providerSet.add(key.provider);
      remoteProviders.add(key.provider);
    }
  }
  const providers = providerSet.size === 0 ? "none" : [...providerSet].toSorted().join(", ");
  const keyScopeSuffix =
    cfg.mode === "remote" && remoteProviders.size > 0 ? " (global vault)" : "";
  const wsCount = workspaces?.length ?? null;
  const workersSummary = summarizeWorkers(dash, workersOverview);
  const modelsSummary = summarizeModels(overrides);

  if (interactive) {
    const style = createAnsiStyle();
    const targetUrl =
      cfg.mode === "remote"
        ? (cfg.db.remoteUrl ?? "unset")
        : (cfg.db.localPostgresUrl ?? cfg.db.localDataDir ?? "local");
    const onlineBadge = dash !== null ? style.green("● online") : style.yellow("○ offline");
    const stateScopeLine =
      cfg.mode === "remote"
        ? "global on Control Plane (keys, models, workspaces shared)"
        : style.dim("local standalone on this machine (/db remote <url> to share)");
    const schedulerLine =
      workersOverview !== null
        ? `central single-dispatch · ${String(workersOverview.scheduler.activeJobs)}/${String(workersOverview.scheduler.scheduledJobs)} v2 jobs · no double-runs`
        : dash !== null
          ? "central single-dispatch · idempotent across workers"
          : style.dim("offline");
    const fleetLine =
      dash === null
        ? style.dim("standalone or offline (/db remote <url>)")
        : `${wsCount === null ? "" : `${String(wsCount)} synced workspaces · `}${String(dash.djinns.length)} djinns · ${String(dash.litCandles.length)} candles`;
    const keyLine =
      providerSet.size === 0
        ? style.yellow("none  (run /auth to add a provider key)")
        : `${style.green(providers)}${style.dim(keyScopeSuffix)}`;
    const modelLine =
      overrides !== null && overrides.length > 0 ? modelsSummary : style.dim(modelsSummary);
    const chatFocusLine =
      cfg.activeWorkspace !== null
        ? `${style.cyan(cfg.activeWorkspace)} ${style.dim("(plain text talks to its Master Djinn · /ws to switch)")}`
        : wsCount !== null && wsCount > 0
          ? style.dim(`all fleet (${String(wsCount)} synced · /ws to focus one for Djinn chat)`)
          : style.dim("none selected (/ws to pick a workspace for Djinn chat)");
    const backupLine =
      cfg.backup.bucket === null
        ? style.dim("not configured (/backup set <bucket>)")
        : `s3://${cfg.backup.bucket}/${cfg.backup.prefix}`;
    const skillLine =
      skillSummary === null
        ? style.dim("unknown")
        : !skillSummary.installed
          ? style.dim(skillSummary.label)
          : skillSummary.needsRefresh
            ? style.yellow(skillSummary.label)
            : style.green(skillSummary.label);

    const rows: BannerRow[] = [
      { label: "Control Plane", value: `${targetUrl}  ${onlineBadge}` },
      { label: "State scope", value: stateScopeLine },
      { label: "Scheduler", value: schedulerLine },
      { label: "Workers", value: workersSummary },
      { label: "Fleet", value: fleetLine },
      { label: "Keys", value: keyLine },
      { label: "Models", value: modelLine },
      { label: "Chat focus", value: chatFocusLine },
      { label: "Backups", value: backupLine },
      { label: "Skills", value: skillLine },
    ];
    return renderBoxCard(`darius console v${VERSION}`, rows, style);
  }

  const target =
    cfg.mode === "remote"
      ? `remote (${cfg.db.remoteUrl ?? "unset"})`
      : `local (${cfg.db.localPostgresUrl ?? cfg.db.localDataDir ?? "unset"})`;
  const stateLine =
    cfg.mode === "remote"
      ? "global on Control Plane (keys, models, workspaces shared across devices; only chat focus & remote URL are local)"
      : "local standalone on this machine";
  const schedulerLine =
    workersOverview !== null
      ? `central single-dispatch (${String(workersOverview.scheduler.activeJobs)}/${String(workersOverview.scheduler.scheduledJobs)} v2 jobs, idempotent per due slot; workers never self-schedule)`
      : "central single-dispatch (idempotent per due slot; workers never self-schedule)";
  const workspacesLine =
    cfg.activeWorkspace !== null
      ? wsCount !== null
        ? `${String(wsCount)} synced (chat focus: ${cfg.activeWorkspace})`
        : `chat focus: ${cfg.activeWorkspace}`
      : wsCount !== null && wsCount > 0
        ? `${String(wsCount)} synced (chat focus: none; use /ws <workspace> to talk to one Master Djinn)`
        : "none selected (use /ws <workspace> to focus one for Djinn chat)";
  const backup =
    cfg.backup.bucket === null
      ? "not configured (run /backup set <bucket>)"
      : `s3://${cfg.backup.bucket}/${cfg.backup.prefix} (parquet: ${cfg.backup.parquetPrefix}, remote_prune: ${cfg.backup.remotePrune ? "on" : "off"})`;

  const lines: string[] = [
    `darius console ${VERSION}`,
    `  mode:       ${target}`,
    `  state:      ${stateLine}`,
    `  scheduler:  ${schedulerLine}`,
    `  workers:    ${workersSummary}`,
    `  auth:       ${cfg.auth.mode}${cfg.auth.tokenLabel === null ? "" : ` (${cfg.auth.tokenLabel})`} | keys: ${providers}${keyScopeSuffix}`,
    `  models:     ${modelsSummary}`,
    `  workspaces: ${workspacesLine}`,
    `  backups:    ${backup}`,
    ...(skillSummary === null ? [] : [`  skills:     ${skillSummary.label}`]),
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
  lines.push("Type / for the interactive palette, or plain text (without /) to message the active Master Djinn.");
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
    const trimmed = url.trim();
    const prevOrigin = tryNormalizeOrigin(ctx.config.db.remoteUrl);
    const nextOrigin = tryNormalizeOrigin(trimmed);
    const originChanged = prevOrigin !== null && nextOrigin !== null && prevOrigin !== nextOrigin;
    const nextAuth =
      originChanged && ctx.config.auth.mode === "token"
        ? { ...ctx.config.auth, mode: "tailnet" as const, tokenLabel: null }
        : ctx.config.auth;
    const next: ConsoleConfig = {
      ...ctx.config,
      mode: "remote",
      db: { ...ctx.config.db, remoteUrl: trimmed },
      auth: nextAuth,
    };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid config"}`];
    if (originChanged && ctx.config.auth.mode === "token") {
      ctx.removeSecret("control_plane_token");
    }
    ctx.config = next;
    if (originChanged && nextAuth.mode !== "token") {
      return [
        `Switched to remote mode: ${trimmed}`,
        "Cleared previous server token to prevent cross-origin leakage (run /auth login qr to pair this server).",
      ];
    }
    return [`Switched to remote mode: ${trimmed}`];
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
    const lines = [
      `bucket:        ${ctx.config.backup.bucket ?? "(unset)"}`,
      `endpoint:      ${ctx.config.backup.endpoint ?? "(default S3)"}`,
      `region:        ${ctx.config.backup.region ?? "auto"}`,
      `backup prefix: ${ctx.config.backup.prefix}`,
      `events prefix: ${ctx.config.backup.parquetPrefix}`,
      `remote_prune:  ${ctx.config.backup.remotePrune ? "on" : "off (no-delete safe)"}`,
    ];
    if (ctx.backend.getEventSinkStatus !== undefined) {
      const sink = await ctx.backend.getEventSinkStatus(ctx.config);
      if (sink !== null) {
        lines.push(
          `control-plane sink: ${sink.configured ? `s3://${sink.bucket ?? ""}/${sink.prefix} (region=${sink.region ?? ""}, duckdb=${sink.duckdbAvailable ? "parquet" : "ndjson"})` : "not configured"}`,
          `unflushed events:   ${String(sink.unflushedCount)}${sink.lastFlushAt !== null ? ` (last flush: ${sink.lastFlushAt}, ${String(sink.lastFlushedCount)} events)` : ""}`,
        );
      }
    }
    return lines;
  }
  if (sub === "flush") {
    if (ctx.backend.flushEventSink === undefined) {
      return ["Event sink flush backend is not attached."];
    }
    const res = await ctx.backend.flushEventSink(ctx.config);
    if (!res.ok) return [`Flush failed: ${res.error ?? "unknown error"}`];
    if (res.flushedCount === 0) return ["Event sink is up to date (0 unflushed events)."];
    return [
      `Flushed ${String(res.flushedCount)} event(s) into ${String(res.partitionCount)} ${res.format ?? "object"} partition(s):`,
      ...res.keys.map((k) => `  - ${k}`),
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
  return ["usage: /backup [status | flush | set <bucket> [endpoint] [region] | prune <on|off>]"];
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

function consoleRemoteOrigin(cfg: ConsoleConfig): string | null {
  if (cfg.mode !== "remote" || cfg.db.remoteUrl === null) return null;
  return tryNormalizeOrigin(cfg.db.remoteUrl);
}

function consoleBearerForOrigin(cfg: ConsoleConfig, origin: string): string | null {
  if (cfg.auth.mode !== "token") return null;
  const savedOrigin = tryNormalizeOrigin(loadConsoleConfig().db.remoteUrl);
  if (savedOrigin !== null && savedOrigin !== origin) return null;
  return readConsoleSecret("control_plane_token");
}

function isApproverGateError(code: string | undefined, errText: string | undefined): boolean {
  if (code === "approver_device_required" || code === "passkey_required") return true;
  if (errText === undefined) return false;
  return errText.includes("approver_device_required") || errText.includes("passkey_required");
}

function buildQrLinkLines(label: string, approveUrl: string, interactive: boolean): string[] {
  const lines: string[] = [];
  if (interactive) {
    const qr = tryRenderQrTerminal(approveUrl, { maxColumns: process.stdout.columns });
    if (qr.ok) {
      lines.push("", qr.rendered, "");
    }
  }
  lines.push(`${label}: ${approveUrl}`);
  return lines;
}

async function runConsoleQrPair(ctx: ConsoleSessionContext, customName?: string): Promise<readonly string[]> {
  const origin = consoleRemoteOrigin(ctx.config);
  if (origin === null) {
    return ["QR pairing requires a remote Control Plane (/db remote https://<control-plane>)."];
  }
  if (ctx.interactive !== true) {
    return [`Run 'darius pair --url ${origin}' in an interactive terminal to pair via QR code.`];
  }
  const write = ctx.writeLine ?? ((line: string) => console.log(line));
  const rawName = (customName ?? hostname().trim() ?? "paired-device").trim().slice(0, 64) || "paired-device";
  let bearer = consoleBearerForOrigin(ctx.config, origin);

  let staged;
  try {
    staged = await stagePairDeviceHandoff({
      controlPlaneUrl: origin,
      bearerToken: bearer,
      deviceName: rawName,
      scope: "order",
      workspace: null,
      fetchFn: ctx.handoffFetch,
    });
  } catch (cause) {
    if (cause instanceof HandoffHttpError && (cause.status === 401 || cause.status === 403) && bearer !== null) {
      bearer = null;
      try {
        staged = await stagePairDeviceHandoff({
          controlPlaneUrl: origin,
          bearerToken: null,
          deviceName: rawName,
          scope: "order",
          workspace: null,
          fetchFn: ctx.handoffFetch,
        });
      } catch (retryErr) {
        return [`QR pairing failed: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`];
      }
    } else {
      return [`QR pairing failed: ${cause instanceof Error ? cause.message : String(cause)}`];
    }
  }

  const qr = tryRenderQrTerminal(staged.approveUrl, { maxColumns: process.stdout.columns });
  write("");
  if (qr.ok) {
    write(qr.rendered);
    write("");
  }
  write(`  Pair device:  ${rawName} (scope: order, fleet-wide)`);
  write(`  Verify code:  ${staged.verifyCode}`);
  write(`  Approve URL:  ${staged.approveUrl}`);
  write("Scan on your approver phone and hold 1 second to confirm (expires in 5 min)...");

  try {
    const claimed = await waitForHandoffResult({
      controlPlaneUrl: origin,
      bearerToken: bearer,
      handoffId: staged.id,
      claimSecret: staged.claimSecret,
      expiresAt: staged.expiresAt,
      pollIntervalMs: ctx.handoffPollIntervalMs,
      fetchFn: ctx.handoffFetch,
    });
    if (claimed.status === "approved" && claimed.kind === "pair_device") {
      const token = claimed.token ?? staged.clientToken;
      if (token === undefined || token.length === 0) {
        return ["QR pairing approved but no token was available."];
      }
      ctx.saveSecret("control_plane_token", token);
      const next: ConsoleConfig = {
        ...ctx.config,
        mode: "remote",
        auth: { ...ctx.config.auth, mode: "token", tokenLabel: claimed.deviceName },
      };
      const saved = ctx.saveConfig(next);
      if (!saved.ok) return [`error: ${saved.error ?? "invalid auth config"}`];
      ctx.config = next;
      return [`Paired '${claimed.deviceName}' (scope: ${claimed.scope}) and stored token in 0o600 vault.`];
    }
    if (claimed.status === "denied") return ["Pairing request was denied on approver device."];
    if (claimed.status === "expired") return ["Pairing handoff expired after 5 minutes."];
    return ["Pairing cancelled; no token saved."];
  } catch (cause) {
    return [`QR pairing failed: ${cause instanceof Error ? cause.message : String(cause)}`];
  }
}

async function saveAndUploadProviderKey(
  ctx: ConsoleSessionContext,
  opts: {
    readonly provider: string;
    readonly label: string;
    readonly workspaceId: string | null;
    readonly monthlyBudgetUsd: number | null;
    readonly localOnly: boolean;
  },
): Promise<readonly string[]> {
  const scopeLabel = opts.workspaceId ?? "global";
  const secret = await ctx.promptSecret(`Enter API key for ${opts.provider} (${scopeLabel}, input masked): `);
  if (secret === null || secret.trim().length === 0) return ["Cancelled. No key saved."];

  const lines: string[] = [];
  if (ctx.config.mode === "remote" && !opts.localOnly && ctx.backend.saveRemoteKey !== undefined) {
    const saveRemote = ctx.backend.saveRemoteKey;
    const runUpload = async () =>
      saveRemote(ctx.config, {
        workspaceId: opts.workspaceId,
        provider: opts.provider,
        label: opts.label,
        secret: secret.trim(),
        monthlyBudgetUsd: opts.monthlyBudgetUsd,
      });
    const uploaded =
      ctx.withSpinner !== undefined
        ? await ctx.withSpinner(`Encrypting and storing ${opts.provider} key on Control Plane...`, runUpload)
        : await runUpload();
    if (!uploaded.ok && isApproverGateError(uploaded.code, uploaded.error)) {
      const origin = consoleRemoteOrigin(ctx.config);
      if (origin !== null && ctx.interactive === true) {
        const write = ctx.writeLine ?? ((line: string) => console.log(line));
        const bearer = consoleBearerForOrigin(ctx.config, origin);
        try {
          const staged = await stageStoreKeyHandoff({
            controlPlaneUrl: origin,
            bearerToken: bearer,
            workspace: opts.workspaceId,
            provider: opts.provider,
            label: opts.label,
            secret: secret.trim(),
            monthlyBudgetUsd: opts.monthlyBudgetUsd,
            fetchFn: ctx.handoffFetch,
          });
          const qr = tryRenderQrTerminal(staged.approveUrl, { maxColumns: process.stdout.columns });
          write("");
          if (qr.ok) {
            write(qr.rendered);
            write("");
          }
          const fp = readHandoffMetaString(staged.meta, "secretSha256Prefix");
          const len = readHandoffMetaNumber(staged.meta, "secretLength");
          write("  Approver device required. Confirm via QR:");
          write(`  Vault target: ${opts.provider}/${opts.label} (${scopeLabel})`);
          write(`  Verify code:  ${staged.verifyCode}`);
          write(`  Fingerprint:  hmac:${fp} (${String(len)} chars)`);
          write(`  Approve URL:  ${staged.approveUrl}`);
          write("Scan on your approver phone and hold 1 second to store (expires in 5 min)...");

          const claimed = await waitForHandoffResult({
            controlPlaneUrl: origin,
            bearerToken: bearer,
            handoffId: staged.id,
            claimSecret: staged.claimSecret,
            expiresAt: staged.expiresAt,
            pollIntervalMs: ctx.handoffPollIntervalMs,
            fetchFn: ctx.handoffFetch,
          });
          if (claimed.status !== "approved") {
            return [
              claimed.status === "denied"
                ? "Credential handoff was denied on approver device. Nothing stored."
                : "Credential handoff expired or cancelled. Nothing stored.",
            ];
          }
          ctx.saveSecret(`provider:${opts.provider}`, secret);
          const providers = new Set(ctx.config.auth.providersConfigured);
          providers.add(opts.provider);
          const next: ConsoleConfig = {
            ...ctx.config,
            auth: { ...ctx.config.auth, providersConfigured: [...providers].toSorted() },
          };
          const saved = ctx.saveConfig(next);
          if (saved.ok) ctx.config = next;
          lines.push(`Stored ${opts.provider}/${opts.label} (${scopeLabel}) in Control Plane vault via phone QR approval.`);
          const flow = toInteractiveFlow(ctx);
          if (flow !== null && ctx.backend.fetchAvailableModels !== undefined) {
            const wizardLines = await runPostKeyModelWizard(flow, {
              provider: opts.provider,
              workspaceId: opts.workspaceId,
            });
            lines.push(...wizardLines);
          }
          return lines;
        } catch (cause) {
          return [
            `Warning: QR vault handoff failed (${cause instanceof Error ? cause.message : String(cause)}).`,
            `Run 'darius vault push --provider ${opts.provider} --label ${opts.label}${opts.workspaceId !== null ? ` --workspace ${opts.workspaceId}` : " --global"}' from your shell.`,
          ];
        }
      }
      const approveLink =
        origin !== null
          ? `${origin}/v2/ui/approve?action=store-key&provider=${encodeURIComponent(opts.provider)}&label=${encodeURIComponent(opts.label)}${opts.workspaceId !== null ? `&workspace=${encodeURIComponent(opts.workspaceId)}` : "&scope=global"}`
          : "/v2/ui/approve";
      return [
        `Approver device required (${uploaded.error ?? "approver_device_required"}).`,
        `Approve on your phone: ${approveLink}`,
        `Or run: darius vault push --provider ${opts.provider} --label ${opts.label}${opts.workspaceId !== null ? ` --workspace ${opts.workspaceId}` : " --global"}`,
      ];
    }

    ctx.saveSecret(`provider:${opts.provider}`, secret);
    const providers = new Set(ctx.config.auth.providersConfigured);
    providers.add(opts.provider);
    const next: ConsoleConfig = {
      ...ctx.config,
      auth: { ...ctx.config.auth, providersConfigured: [...providers].toSorted() },
    };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid auth config"}`];
    ctx.config = next;

    if (!uploaded.ok) {
      lines.push(`Saved ${opts.provider} API key in local 0o600 vault.`);
      lines.push(`Warning: failed to upload key to remote Control Plane (${uploaded.error ?? "unknown error"}).`);
      return lines;
    }
    const remoteScope = uploaded.workspaceId ?? "global";
    const idText = uploaded.id === undefined ? "" : ` id=${uploaded.id}`;
    lines.push(
      `Saved ${opts.provider} API key (label=${opts.label}, scope=${remoteScope}${idText}) in local 0o600 vault and remote Control Plane vault.`,
    );
    if (uploaded.closedCandles !== undefined && uploaded.closedCandles.length > 0) {
      lines.push(`Answered open Candles: ${uploaded.closedCandles.join(", ")}`);
    }

    // In interactive TTY mode, immediately query live provider models and let the operator pick!
    const flow = toInteractiveFlow(ctx);
    if (flow !== null && ctx.backend.fetchAvailableModels !== undefined) {
      const wizardLines = await runPostKeyModelWizard(flow, {
        provider: opts.provider,
        workspaceId: opts.workspaceId,
      });
      lines.push(...wizardLines);
    }
    return lines;
  }

  ctx.saveSecret(`provider:${opts.provider}`, secret);
  const providers = new Set(ctx.config.auth.providersConfigured);
  providers.add(opts.provider);
  const next: ConsoleConfig = {
    ...ctx.config,
    auth: { ...ctx.config.auth, providersConfigured: [...providers].toSorted() },
  };
  const saved = ctx.saveConfig(next);
  if (!saved.ok) return [`error: ${saved.error ?? "invalid auth config"}`];
  ctx.config = next;
  return [`Saved ${opts.provider} API key in local 0o600 vault.`];
}

async function formatAuthStatus(ctx: ConsoleSessionContext): Promise<readonly string[]> {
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

async function handleAuthCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const flow = toInteractiveFlow(ctx);
  if (args.length === 0 && flow !== null) {
    const action = await flow.promptSelect({
      title: "Authentication & provider API keys",
      options: [
        { value: "key", label: "Add or update a provider API key", hint: "Store in Bay vault (auto-QR on non-approver hosts)" },
        { value: "login_qr", label: "Pair this device via QR code", hint: "Scan on approver phone to issue a scoped token" },
        { value: "status", label: "View vaulted keys and auth status" },
        { value: "login_tailnet", label: "Use Tailscale identity auth (tailnet)" },
        { value: "login_token", label: "Save a scoped Bearer token manually (token)" },
      ],
      filterable: false,
    });
    if (action === null) return [];
    if (action === "key") {
      const target = await pickAuthKeyTarget(flow);
      if (target === null) return [];
      return saveAndUploadProviderKey(ctx, {
        provider: target.provider,
        label: `default-${target.provider}`,
        workspaceId: target.workspaceId,
        monthlyBudgetUsd: null,
        localOnly: false,
      });
    }
    if (action === "login_qr") return runConsoleQrPair(ctx);
    if (action === "status") return formatAuthStatus(ctx);
    if (action === "login_tailnet") return handleAuthCommand(["login", "tailnet"], ctx);
    if (action === "login_token") return handleAuthCommand(["login", "token"], ctx);
  }

  const sub = args[0]?.toLowerCase() ?? "status";
  if (sub === "status") return formatAuthStatus(ctx);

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
    if (mode === "qr") {
      return runConsoleQrPair(ctx, args[2]);
    }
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
    return ["usage: /auth login <tailnet|qr|token> [label]"];
  }

  if (sub === "key") {
    if (args[1] === undefined && flow !== null) {
      const target = await pickAuthKeyTarget(flow);
      if (target === null) return [];
      return saveAndUploadProviderKey(ctx, {
        provider: target.provider,
        label: `default-${target.provider}`,
        workspaceId: target.workspaceId,
        monthlyBudgetUsd: null,
        localOnly: false,
      });
    }
    const parsed = parseAuthKeyArgs(args, ctx.config.activeWorkspace);
    if (!parsed.ok) return [parsed.error];
    return saveAndUploadProviderKey(ctx, parsed);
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

  return ["usage: /auth [status | keys | login <tailnet|token> | key [provider] [label] [--workspace <ws>] | logout]"];
}

interface ParsedModelScope {
  readonly ok: true;
  readonly positional: readonly string[];
  readonly scope: "workspace" | "global";
  readonly workspace: string | null;
  readonly lightCandle: boolean;
  readonly refresh: boolean;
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
  let refresh = false;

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
    if (token === "--refresh") {
      refresh = true;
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

  return { ok: true, positional, scope, workspace, lightCandle, refresh };
}

async function handleModelCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const flow = toInteractiveFlow(ctx);
  if (args.length === 0 && flow !== null) {
    return runInteractiveModelMenu(flow);
  }

  const sub = args[0]?.toLowerCase() ?? "list";

  if (sub === "available" || sub === "catalog" || sub === "browse" || sub === "models") {
    const fetchModels = ctx.backend.fetchAvailableModels;
    if (ctx.config.mode !== "remote" || fetchModels === undefined) {
      return ["Live model discovery requires a connected remote Control Plane (/db remote <url>)."];
    }
    const parsed = parseModelFlags(args, ctx.config.activeWorkspace);
    if (!parsed.ok) return [parsed.error];
    const providerArg = parsed.positional[0] ?? null;
    const providerFilter = providerArg === null ? null : parseModelProvider(providerArg);
    if (providerArg !== null && providerFilter === null) {
      return [`unsupported provider '${providerArg}'. Use gemini, anthropic, openai, or openrouter.`];
    }

    const runFetch = () =>
      fetchModels(ctx.config, {
        provider: providerFilter,
        workspace: parsed.scope === "global" ? null : parsed.workspace,
        refresh: parsed.refresh,
      });
    const out =
      ctx.withSpinner !== undefined
        ? await ctx.withSpinner(`Querying ${providerFilter ?? "configured providers"} for available models...`, runFetch)
        : await runFetch();

    if (!out.ok) return [`error: ${out.error ?? "failed to query available models"}`];
    if (out.providers.length === 0) {
      return ["No provider API keys are vaulted on the Control Plane yet. Run /auth key gemini to add one."];
    }

    const lines: string[] = [];
    for (const entry of out.providers) {
      if (entry.status === "error") {
        lines.push(`${entry.provider}: error (${entry.error ?? "unknown"})`);
        continue;
      }
      lines.push(`${entry.provider} (${String(entry.models.length)} available):`);
      for (const m of entry.models) {
        const ctxText = formatTokenCount(m.inputTokenLimit);
        const detail = ctxText.length > 0 ? `  ${ctxText}` : "";
        const display = m.displayName !== m.id ? `  ${m.displayName}` : "";
        lines.push(`  ${m.id.padEnd(32)} [${m.tier.padEnd(8)}]${detail}${display}`);
      }
    }
    return lines;
  }

  if (sub === "select" || sub === "pick") {
    if (flow === null) {
      return ["Interactive selection needs a TTY. Use '/model available' and '/model remap <from> <to> [--global]'."];
    }
    const parsed = parseModelFlags(args, ctx.config.activeWorkspace);
    if (!parsed.ok) return [parsed.error];
    const fromModel = parsed.positional[0] ?? "balanced";
    const providerArg = parsed.positional[1] ?? null;
    const providerFilter = providerArg === null ? null : parseModelProvider(providerArg);
    if (providerArg !== null && providerFilter === null) {
      return [`unsupported provider '${providerArg}'. Use gemini, anthropic, openai, or openrouter.`];
    }
    const scope: "workspace" | "global" =
      parsed.scope === "global" || parsed.workspace === null || parsed.workspace === "_global" ? "global" : "workspace";
    return runInteractiveModelSelect(flow, {
      fromModel,
      providerFilter,
      scope,
      workspace: parsed.workspace ?? "_global",
      refresh: parsed.refresh,
    });
  }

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
      lines.push("Use '/model available' to inspect live provider models, '/model select' to pick interactively, or '/model remap <from> <to> [--global]'.");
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
        ? "Blocked: no model API keys are configured on the Control Plane."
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
    if (!saved.ok) {
      if (isApproverGateError(saved.code, saved.error)) {
        const origin = consoleRemoteOrigin(ctx.config);
        if (origin !== null) {
          const qs = new URLSearchParams({
            action: "model-override",
            from: fromModel,
            to: toModel,
            scope: parsed.scope,
          });
          if (parsed.scope === "workspace") qs.set("workspace", targetWs);
          const approveUrl = `${origin}/v2/ui/approve?${qs.toString()}`;
          return [
            `Approver device required to confirm remap (${fromModel} -> ${toModel}).`,
            ...buildQrLinkLines("Approve on phone", approveUrl, ctx.interactive === true),
          ];
        }
      }
      return [`error: ${saved.error ?? "failed to save model override"}`];
    }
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
    if (!res.ok) {
      if (isApproverGateError(res.code, res.error)) {
        const origin = consoleRemoteOrigin(ctx.config);
        if (origin !== null) {
          const qs = new URLSearchParams({
            action: "delete-model-override",
            from: fromModel,
            scope: parsed.scope,
          });
          if (parsed.scope === "workspace") qs.set("workspace", targetWs);
          const approveUrl = `${origin}/v2/ui/approve?${qs.toString()}`;
          return [
            `Approver device required to remove override '${fromModel}'.`,
            ...buildQrLinkLines("Approve on phone", approveUrl, ctx.interactive === true),
          ];
        }
      }
      return [`error: ${res.error ?? "failed to delete model override"}`];
    }
    const scopeText = parsed.scope === "global" ? "global" : targetWs;
    if (!res.deleted) return [`No model override found for '${fromModel}' [${scopeText}].`];
    return [`Removed model override '${fromModel}' [${scopeText}].`];
  }

  return ["usage: /model [available [provider] | select [tier|pin] | list [ws] | resolve <m> | remap <from> <to> | clear <from>]"];
}

async function sendAndPollDjinnReply(
  ctx: ConsoleSessionContext,
  target: string,
  text: string,
): Promise<readonly string[]> {
  const before =
    ctx.backend.getDjinnThread === undefined
      ? null
      : await ctx.backend.getDjinnThread(ctx.config, target, 30);
  const prevDjinnCount = before === null ? 0 : before.messages.filter((m) => m.role === "djinn").length;

  const sent = await ctx.backend.sendDjinnMessage(ctx.config, target, text);
  if (ctx.backend.getDjinnThread === undefined || !sent.startsWith("Delivered to")) {
    return [sent];
  }

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 600));
    const after = await ctx.backend.getDjinnThread(ctx.config, target, 30);
    if (after === null) break;
    const djinnMsgs = after.messages.filter((m) => m.role === "djinn");
    if (djinnMsgs.length > prevDjinnCount) {
      const latest = djinnMsgs[djinnMsgs.length - 1];
      if (latest !== undefined) {
        const metaParts: string[] = [];
        if (latest.model !== null) metaParts.push(latest.model);
        if (latest.costUsd !== null && latest.costUsd > 0) metaParts.push(`$${latest.costUsd.toFixed(4)}`);
        if (latest.toolsUsed.length > 0) metaParts.push(`${String(latest.toolsUsed.length)} tools`);
        const header = metaParts.length > 0 ? `[Master Djinn | ${metaParts.join(" · ")}]` : "[Master Djinn]";
        return [header, latest.body];
      }
    }
  }
  return [sent];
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
  if (sub === "thread") {
    const target = args[1]?.trim() || ctx.config.activeWorkspace;
    if (target === null || target === undefined || target.length === 0) {
      return ["usage: /djinn thread <workspace-or-djinn> (or run /djinn use <workspace> first)"];
    }
    if (ctx.backend.getDjinnThread === undefined) {
      return ["Thread view is unavailable in this backend."];
    }
    const thread = await ctx.backend.getDjinnThread(ctx.config, target, 30);
    if (thread === null) return ["Control Plane unreachable."];
    if (thread.messages.length === 0) return [`No messages in thread for '${target}' yet.`];
    return thread.messages.map((m) => {
      const who = m.role === "operator" ? "You" : m.role === "system" ? "System" : "Master Djinn";
      const meta = m.model !== null ? ` (${m.model})` : "";
      return `  [${who}${meta}] ${m.body}`;
    });
  }
  if (sub === "steer" || sub === "say") {
    const target = args[1];
    const text = args.slice(2).join(" ").trim();
    if (target === undefined || text.length === 0) return ["usage: /djinn steer <workspace-or-djinn> <message>"];
    return sendAndPollDjinnReply(ctx, target, text);
  }
  return ["usage: /djinn [list | use <workspace> | thread [target] | steer <workspace-or-djinn> <message>]"];
}

async function handleCandlesCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const flow = toInteractiveFlow(ctx);
  if (args.length === 0 && flow !== null) {
    return runInteractiveCandlesMenu(flow);
  }
  const sub = args[0]?.toLowerCase() ?? "list";
  if (sub === "list") {
    const dash = await ctx.backend.fetchDashboard(ctx.config);
    if (dash === null) return ["Control Plane unreachable."];
    if (dash.litCandles.length === 0) return ["No lit Candles."];
    return dash.litCandles.map((c) => `  [${c.severity}] ${c.workspaceId} ${c.key}  ${c.title}`);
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
    if (isApproverGateError(undefined, res)) {
      const origin = consoleRemoteOrigin(ctx.config);
      if (origin !== null) {
        // Keep Candle ruling notes out of QR URLs so private or long notes never enter URLs.
        const qs = new URLSearchParams({
          action: "candle",
          workspace: ws,
          key,
          decision: sub,
        });
        const approveUrl = `${origin}/v2/ui/approve?${qs.toString()}`;
        return [
          `Approver device required to ${sub} Candle '${key}' (${ws}).`,
          ...buildQrLinkLines("Approve on phone", approveUrl, ctx.interactive === true),
        ];
      }
    }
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

async function handleWorkspacesCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const directWs = args[0]?.trim();
  if (directWs !== undefined && directWs.length > 0) {
    const next: ConsoleConfig = { ...ctx.config, activeWorkspace: directWs };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid config"}`];
    ctx.config = next;
    return [`Attached console to workspace '${directWs}'. Type plain text to talk to its Master Djinn.`];
  }

  const flow = toInteractiveFlow(ctx);
  if (flow !== null && ctx.backend.listWorkspaces !== undefined) {
    return runInteractiveWorkspaceSwitcher(flow);
  }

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

async function handleMenuCommand(ctx: ConsoleSessionContext): Promise<ConsoleCommandResult> {
  const flow = toInteractiveFlow(ctx);
  if (flow === null) return { lines: formatHelp(), exit: false };

  const choice = await flow.promptSelect({
    title: "darius console actions",
    subtitle: "Pick an action or press Esc to return to the prompt",
    options: [
      { value: "/ws", label: "Focus workspace for Djinn chat", hint: "Pick which workspace receives plain-text messages" },
      { value: "/auth", label: "Manage API keys & authentication", hint: "Add Gemini, Anthropic, OpenAI, or OpenRouter keys" },
      { value: "/model", label: "Select & remap live models", hint: "Query configured providers and pick defaults" },
      { value: "/candles", label: "Inspect & resolve lit Candles", hint: "Answer, accept, or put out operator requests" },
      { value: "/djinn", label: "List active Djinns", hint: "See running Master and Task Djinns" },
      { value: "/workers", label: "Inspect connected workers & scheduler", hint: "See online machines, drivers, and central dedupe" },
      { value: "/status", label: "Refresh fleet status card" },
      { value: "/help", label: "Show all slash commands" },
      { value: "/quit", label: "Exit darius console" },
    ],
    filterable: false,
  });
  if (choice === null) return { lines: [], exit: false };
  return executeConsoleLine(choice, ctx);
}

/** Execute one line inside `darius console`. Pure over injected context and backend. */
export async function executeConsoleLine(line: string, ctx: ConsoleSessionContext): Promise<ConsoleCommandResult> {
  const parsed = parseSlashInput(line);
  if (parsed.kind === "empty") return { lines: [], exit: false };
  if (parsed.kind === "unknown_slash") {
    return { lines: [`Unknown command ${parsed.rawCommand}. Type / for the menu or /help to list commands.`], exit: false };
  }
  if (parsed.kind === "chat") {
    if (ctx.config.activeWorkspace === null) {
      return {
        lines: ["No chat workspace focused yet. Run /ws (or /djinn use <workspace>) to pick which Master Djinn receives plain-text messages."],
        exit: false,
      };
    }
    const lines = await sendAndPollDjinnReply(ctx, ctx.config.activeWorkspace, parsed.text);
    return { lines, exit: false };
  }

  switch (parsed.command) {
    case "palette":
      return handleMenuCommand(ctx);
    case "help":
      return { lines: formatHelp(), exit: false };
    case "quit":
      return { lines: ["Goodbye."], exit: true };
    case "status": {
      const wsScope = ctx.config.activeWorkspace ?? "_global";
      const [dash, remoteKeys, workspaces, overrides, workersOverview] = await Promise.all([
        ctx.backend.fetchDashboard(ctx.config),
        ctx.backend.listRemoteKeys === undefined ? Promise.resolve(null) : ctx.backend.listRemoteKeys(ctx.config),
        ctx.backend.listWorkspaces === undefined ? Promise.resolve(null) : ctx.backend.listWorkspaces(ctx.config),
        ctx.backend.listModelOverrides === undefined
          ? Promise.resolve(null)
          : ctx.backend.listModelOverrides(ctx.config, wsScope),
        ctx.backend.listWorkers === undefined ? Promise.resolve(null) : ctx.backend.listWorkers(ctx.config),
      ]);
      return {
        lines: formatStatus({
          cfg: ctx.config,
          dash,
          remoteKeys,
          workspaces,
          overrides,
          workersOverview,
          skillSummary: ctx.skillSummary === undefined ? defaultSkillSummary() : ctx.skillSummary(),
          interactive: ctx.interactive === true,
        }),
        exit: false,
      };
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
      return { lines: await handleWorkspacesCommand(parsed.args, ctx), exit: false };
    case "workers": {
      if (ctx.backend.listWorkers !== undefined) {
        const overview = await ctx.backend.listWorkers(ctx.config);
        if (overview !== null) {
          const lines: string[] = [
            `Scheduler: ${overview.scheduler.mode} (${String(overview.scheduler.activeJobs)}/${String(overview.scheduler.scheduledJobs)} v2 jobs, ${overview.scheduler.deduplication})`,
          ];
          if (overview.workers.length === 0) {
            lines.push("No machine workers registered yet.");
            return { lines, exit: false };
          }
          lines.push("Machine workers:");
          for (const w of overview.workers) {
            const dot = w.status === "online" ? "●" : "○";
            lines.push(
              `  ${dot} ${w.name.padEnd(18)} [${w.status}]  drivers=${w.drivers.join(", ")}  heartbeat=${w.lastHeartbeatAt}`,
            );
          }
          return { lines, exit: false };
        }
      }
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

/** Run the interactive `darius console` terminal loop with pickers, tab completion, and clean teardown. */
export async function runConsole(ctx: ConsoleSessionContext = createDefaultConsoleContext()): Promise<number> {
  const isTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const style = createAnsiStyle(isTty);

  let rl = createConsoleReadline();
  let closingForWidget = false;

  const runOutsideReadline = async <T>(work: () => Promise<T>): Promise<T> => {
    closingForWidget = true;
    rl.close();
    try {
      return await work();
    } finally {
      closingForWidget = false;
      rl = createConsoleReadline();
    }
  };

  const baseSelect = ctx.promptSelect ?? (isTty ? promptSelectOnTty : undefined);
  const baseText = ctx.promptText ?? (isTty ? promptTextOnTty : undefined);

  const sessionCtx: ConsoleSessionContext = {
    get config() {
      return ctx.config;
    },
    set config(next: ConsoleConfig) {
      ctx.config = next;
    },
    interactive: ctx.interactive ?? isTty,
    saveConfig: ctx.saveConfig,
    saveSecret: ctx.saveSecret,
    removeSecret: ctx.removeSecret,
    backend: ctx.backend,
    withSpinner: ctx.withSpinner ?? (isTty ? withTtySpinner : undefined),
    promptSecret: (label) => runOutsideReadline(() => ctx.promptSecret(label)),
    promptSelect: baseSelect === undefined ? undefined : (opts) => runOutsideReadline(() => baseSelect(opts)),
    promptText: baseText === undefined ? undefined : (label, def) => runOutsideReadline(() => baseText(label, def)),
  };

  const initial = await executeConsoleLine("/status", sessionCtx);
  for (const line of initial.lines) console.log(line);
  console.log(style.dim("Type / for interactive menu · Tab to complete · /model to pick live models · /quit to exit.\n"));

  const promptLabel = (): string => {
    const ws = sessionCtx.config.activeWorkspace;
    if (ws === null) return `${style.cyan("darius")}${style.dim(">")} `;
    return `${style.cyan("darius")}${style.dim("(")}${style.bold(ws)}${style.dim(")>")} `;
  };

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
          if (settled || closingForWidget) return;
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
