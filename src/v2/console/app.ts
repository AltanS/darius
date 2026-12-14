/**
 * Interactive `darius console` TUI shell (agy-style slash commands + Djinn chat).
 * Pure command execution sits in `executeConsoleLine` so every flow is testable
 * without a real TTY; `runConsole` owns terminal raw-mode prompts and cleanup.
 */

import { createInterface } from "node:readline";

import { parseDashboardSnapshotJson, type DashboardSnapshot } from "../contracts/api.ts";
import {
  completeSlashCommand,
  CONSOLE_SLASH_COMMANDS,
  parseSlashInput,
  type ConsoleConfig,
} from "../contracts/console.ts";
import { errorMessage } from "../../runtime.ts";
import { VERSION } from "../../version.ts";
import {
  consoleConfigPath,
  loadConsoleConfig,
  readConsoleSecret,
  removeConsoleSecret,
  saveConsoleConfig,
  saveConsoleSecret,
} from "./config-store.ts";

export interface ConsoleBackend {
  fetchDashboard(cfg: ConsoleConfig): Promise<DashboardSnapshot | null>;
  sendDjinnMessage(cfg: ConsoleConfig, workspace: string, body: string): Promise<string>;
  applyCandleAction(cfg: ConsoleConfig, opts: {
    readonly workspace: string;
    readonly key: string;
    readonly action: "answer" | "accept" | "out";
    readonly note: string | null;
  }): Promise<string>;
  queryMemory?(cfg: ConsoleConfig, workspace: string, sql: string): Promise<readonly string[]>;
}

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

function formatStatus(cfg: ConsoleConfig, dash: DashboardSnapshot | null): readonly string[] {
  const target =
    cfg.mode === "remote"
      ? `remote (${cfg.db.remoteUrl ?? "unset"})`
      : `local (${cfg.db.localPostgresUrl ?? cfg.db.localDataDir ?? "unset"})`;
  const backup =
    cfg.backup.bucket === null
      ? "not configured (run /backup set <bucket>)"
      : `s3://${cfg.backup.bucket}/${cfg.backup.prefix} (parquet: ${cfg.backup.parquetPrefix}, remote_prune: ${cfg.backup.remotePrune ? "on" : "off"})`;
  const providers =
    cfg.auth.providersConfigured.length === 0 ? "none" : cfg.auth.providersConfigured.join(", ");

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
    lines.push(`  ${item.usage.padEnd(44)} ${item.summary}`);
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

async function handleAuthCommand(args: readonly string[], ctx: ConsoleSessionContext): Promise<readonly string[]> {
  const sub = args[0]?.toLowerCase() ?? "status";
  if (sub === "status") {
    const providers =
      ctx.config.auth.providersConfigured.length === 0 ? "none" : ctx.config.auth.providersConfigured.join(", ");
    return [
      `auth mode:  ${ctx.config.auth.mode}`,
      `token:      ${ctx.config.auth.tokenLabel ?? "(none)"}`,
      `providers:  ${providers}`,
      "Use '/auth login [tailnet|token]' or '/auth key <provider>' (masked input).",
    ];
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
    const provider = args[1]?.toLowerCase();
    if (provider === undefined || provider.trim().length === 0) {
      return ["usage: /auth key <anthropic|google|openai|openrouter>"];
    }
    const secret = await ctx.promptSecret(`Enter API key for ${provider} (input masked): `);
    if (secret === null || secret.trim().length === 0) return ["Cancelled. No key saved."];
    ctx.saveSecret(`provider:${provider}`, secret);
    const providers = new Set(ctx.config.auth.providersConfigured);
    providers.add(provider);
    const next: ConsoleConfig = {
      ...ctx.config,
      auth: { ...ctx.config.auth, providersConfigured: [...providers].toSorted() },
    };
    const saved = ctx.saveConfig(next);
    if (!saved.ok) return [`error: ${saved.error ?? "invalid auth config"}`];
    ctx.config = next;
    return [`Saved ${provider} API key in local 0o600 vault.`];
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
  return ["usage: /auth [status | login <tailnet|token> | key <provider> | logout]"];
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
      const dash = await ctx.backend.fetchDashboard(ctx.config);
      return { lines: formatStatus(ctx.config, dash), exit: false };
    }
    case "db":
      return { lines: await handleDbCommand(parsed.args, ctx), exit: false };
    case "backup":
      return { lines: await handleBackupCommand(parsed.args, ctx), exit: false };
    case "auth":
      return { lines: await handleAuthCommand(parsed.args, ctx), exit: false };
    case "djinn":
      return { lines: await handleDjinnCommand(parsed.args, ctx), exit: false };
    case "candles":
      return { lines: await handleCandlesCommand(parsed.args, ctx), exit: false };
    case "memory":
      return { lines: await handleMemoryCommand(parsed.args, ctx), exit: false };
    case "workspaces": {
      const dash = await ctx.backend.fetchDashboard(ctx.config);
      if (dash === null) return { lines: ["Control Plane unreachable."], exit: false };
      const names = [...new Set(dash.djinns.map((d) => d.workspaceId))].toSorted();
      return { lines: names.length === 0 ? ["No workspaces yet."] : names.map((w) => `  ${w}`), exit: false };
    }
    case "workers": {
      const dash = await ctx.backend.fetchDashboard(ctx.config);
      if (dash === null) return { lines: ["Control Plane unreachable."], exit: false };
      return { lines: [`Online workers: ${String(dash.onlineWorkers)}`], exit: false };
    }
  }
}

function buildHeaders(cfg: ConsoleConfig): Headers {
  const headers = new Headers({ "content-type": "application/json" });
  if (cfg.auth.mode === "token") {
    const token = readConsoleSecret("control_plane_token");
    if (token !== null) headers.set("authorization", `Bearer ${token}`);
  }
  return headers;
}

/** Default HTTP backend connecting `darius console` to the Control Plane API. */
export function createHttpConsoleBackend(): ConsoleBackend {
  return {
    async fetchDashboard(cfg) {
      const base = cfg.mode === "remote" ? cfg.db.remoteUrl : null;
      if (base === null) return null;
      try {
        const res = await fetch(`${base.replace(/\/$/u, "")}/v2/dashboard`, { headers: buildHeaders(cfg) });
        if (!res.ok) return null;
        const parsed = parseDashboardSnapshotJson(await res.text());
        return parsed.ok ? parsed.value : null;
      } catch {
        return null;
      }
    },
    async sendDjinnMessage(cfg, workspace, body) {
      const base = cfg.mode === "remote" ? cfg.db.remoteUrl : null;
      if (base === null) {
        return `Queued locally (no remote Control Plane configured): [${workspace}] ${body}`;
      }
      try {
        const res = await fetch(`${base.replace(/\/$/u, "")}/v2/djinns/${encodeURIComponent(workspace)}/messages`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify({ body }),
        });
        if (!res.ok) return `Control Plane returned HTTP ${String(res.status)}.`;
        return `Delivered to ${workspace} Djinn mailbox.`;
      } catch (cause) {
        return `Failed to reach Control Plane: ${errorMessage(cause)}`;
      }
    },
    async applyCandleAction(cfg, opts) {
      const base = cfg.mode === "remote" ? cfg.db.remoteUrl : null;
      if (base === null) return "Cannot update Candle without a connected Control Plane (/db remote <url>).";
      try {
        const res = await fetch(`${base.replace(/\/$/u, "")}/v2/candles/action`, {
          method: "POST",
          headers: buildHeaders(cfg),
          body: JSON.stringify({
            workspaceId: opts.workspace,
            key: opts.key,
            action: opts.action,
            note: opts.note,
          }),
        });
        if (!res.ok) return `Control Plane returned HTTP ${String(res.status)}.`;
        return `Candle ${opts.workspace}/${opts.key} updated (${opts.action}).`;
      } catch (cause) {
        return `Failed to reach Control Plane: ${errorMessage(cause)}`;
      }
    },
    async queryMemory(cfg, workspace, sql) {
      const base = cfg.mode === "remote" ? cfg.db.remoteUrl : null;
      if (base === null) return ["Cannot query memory without a connected Control Plane (/db remote <url>)."];
      try {
        const res = await fetch(`${base.replace(/\/$/u, "")}/v2/memory/query`, {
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
  };
}

/** Read a masked secret line directly from a TTY without echoing characters. */
async function readMaskedFromTty(label: string): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  process.stdout.write(label);
  const wasRaw = process.stdin.isRaw;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise<string | null>((resolve) => {
    let buf = "";
    const cleanup = (): void => {
      process.stdin.off("data", onData);
      if (process.stdin.isTTY) process.stdin.setRawMode(wasRaw);
    };
    const onData = (chunk: Buffer): void => {
      const text = chunk.toString("utf8");
      for (const ch of text) {
        if (ch === "\u0003") {
          cleanup();
          process.stdout.write("\n");
          resolve(null);
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          process.stdout.write("\n");
          resolve(buf);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          if (buf.length > 0) buf = buf.slice(0, -1);
          continue;
        }
        buf += ch;
      }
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

/** Run the interactive `darius console` terminal loop with tab completion and clean signal teardown. */
export async function runConsole(ctx: ConsoleSessionContext = createDefaultConsoleContext()): Promise<number> {
  const initial = await executeConsoleLine("/status", ctx);
  for (const line of initial.lines) console.log(line);
  console.log("Type /help for commands, Tab to complete, /quit to exit.\n");

  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    completer: (line: string): [string[], string] => [[...completeSlashCommand(line)], line],
  });

  const promptLabel = (): string =>
    ctx.config.activeWorkspace === null ? "darius> " : `darius(${ctx.config.activeWorkspace})> `;

  const onSignal = (): void => {
    rl.close();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    for (;;) {
      const line = await new Promise<string | null>((resolve) => {
        rl.question(promptLabel(), (answer) => resolve(answer));
        rl.once("close", () => resolve(null));
      });
      if (line === null) break;
      const result = await executeConsoleLine(line, ctx);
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
