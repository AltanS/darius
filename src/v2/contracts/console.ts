/**
 * Config and slash-command contracts for `darius console` (the interactive TUI).
 * Pure zero-dependency contract module.
 */

import type { ParseResult } from "./json.ts";
import { err, isBoolean, isJsonRecord, isNonEmptyString, isString, ok, parseJsonRecord, readStringArray } from "./json.ts";

export type ConsoleMode = "local" | "remote";
export type ConsoleAuthMode = "local" | "tailnet" | "token";

export interface ConsoleDbConfig {
  readonly remoteUrl: string | null;
  readonly localPostgresUrl: string | null;
  readonly localDataDir: string | null;
}

export interface ConsoleBackupConfig {
  readonly bucket: string | null;
  readonly region: string | null;
  readonly endpoint: string | null;
  readonly prefix: string;
  readonly parquetPrefix: string;
  readonly remotePrune: boolean;
}

export interface ConsoleAuthMetadata {
  readonly mode: ConsoleAuthMode;
  readonly tokenLabel: string | null;
  readonly providersConfigured: readonly string[];
}

export interface ConsoleConfig {
  readonly version: 1;
  readonly mode: ConsoleMode;
  readonly activeWorkspace: string | null;
  readonly db: ConsoleDbConfig;
  readonly backup: ConsoleBackupConfig;
  readonly auth: ConsoleAuthMetadata;
}

export type ConsoleSlashCommandName =
  | "palette"
  | "status"
  | "auth"
  | "model"
  | "db"
  | "backup"
  | "djinn"
  | "candles"
  | "memory"
  | "workspaces"
  | "workers"
  | "help"
  | "quit";

export interface ConsoleSlashSpec {
  readonly name: ConsoleSlashCommandName;
  readonly usage: string;
  readonly summary: string;
}

export const CONSOLE_SLASH_COMMANDS: readonly ConsoleSlashSpec[] = [
  { name: "palette", usage: "/ (or /menu)", summary: "Open interactive quick-action palette" },
  { name: "status", usage: "/status", summary: "Show mode, DB target, backups, workers, Djinns, and Candles" },
  { name: "auth", usage: "/auth [status|keys|login|key [provider]|logout]", summary: "Authenticate or store provider API keys and pick live models" },
  { name: "model", usage: "/model [available|select|list|resolve|remap|clear]", summary: "Browse live provider models, pick defaults, or remap pins" },
  { name: "db", usage: "/db [status|local <dsn>|remote <url>]", summary: "Switch between local Postgres and remote Control Plane" },
  { name: "backup", usage: "/backup [status|flush|set <bucket> [endpoint]|prune on|off]", summary: "Configure or flush S3 backup and Parquet event-log destinations" },
  { name: "djinn", usage: "/djinn [list|use <workspace>|steer <id> <text>]", summary: "List Djinns, attach to a workspace Djinn, or steer a run" },
  { name: "candles", usage: "/candles [list|answer|accept|out]", summary: "Inspect and act on lit Candles" },
  { name: "memory", usage: "/memory [rulings|candles|findings|vigils|<SQL>]", summary: "Query workspace DuckDB memory and trusted rulings" },
  { name: "workspaces", usage: "/workspaces (or /ws)", summary: "Browse or interactively switch active workspace" },
  { name: "workers", usage: "/workers", summary: "List connected machine workers, drivers, and heartbeats" },
  { name: "help", usage: "/help", summary: "Show all console slash commands" },
  { name: "quit", usage: "/quit", summary: "Exit darius console" },
];

const SLASH_NAMES: ReadonlySet<string> = new Set(CONSOLE_SLASH_COMMANDS.map((item) => item.name));

export type ParsedConsoleLine =
  | { readonly kind: "empty" }
  | { readonly kind: "slash"; readonly command: ConsoleSlashCommandName; readonly args: readonly string[] }
  | { readonly kind: "unknown_slash"; readonly rawCommand: string }
  | { readonly kind: "chat"; readonly text: string };

export function defaultConsoleConfig(): ConsoleConfig {
  return {
    version: 1,
    mode: "local",
    activeWorkspace: null,
    db: {
      remoteUrl: null,
      localPostgresUrl: "postgres://127.0.0.1:5432/darius",
      localDataDir: null,
    },
    backup: {
      bucket: null,
      region: "auto",
      endpoint: null,
      prefix: "darius/backups/",
      parquetPrefix: "darius/events/",
      remotePrune: false,
    },
    auth: {
      mode: "local",
      tokenLabel: null,
      providersConfigured: [],
    },
  };
}

function isAllowedRemoteUrl(url: string): boolean {
  if (url.startsWith("https://")) return url.length > "https://".length;
  if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) return true;
  return false;
}

const SECRET_PREFIXES: readonly string[] = [
  ["sk", "ant", ""].join("-"),
  ["sk", "or", "v1", ""].join("-"),
  ["sk", "proj", ""].join("-"),
  ["ghp", ""].join("_"),
  ["AI", "za"].join(""),
];

export function looksLikeRawSecret(text: string): boolean {
  return SECRET_PREFIXES.some((prefix) => text.includes(prefix));
}

function containsSecretPattern(text: string): boolean {
  return looksLikeRawSecret(text);
}

/** Validate a ConsoleConfig before persisting or using it. */
export function validateConsoleConfig(cfg: ConsoleConfig): ParseResult<ConsoleConfig> {
  const serialized = JSON.stringify(cfg);
  if (containsSecretPattern(serialized)) {
    return err("console config must never store raw API keys or tokens");
  }
  if (cfg.mode === "remote") {
    if (cfg.db.remoteUrl === null || !isAllowedRemoteUrl(cfg.db.remoteUrl)) {
      return err("remote mode requires an https:// remoteUrl (or localhost for dev)");
    }
  }
  if (cfg.mode === "local") {
    const hasPg = cfg.db.localPostgresUrl !== null && cfg.db.localPostgresUrl.trim().length > 0;
    const hasDir = cfg.db.localDataDir !== null && cfg.db.localDataDir.trim().length > 0;
    if (!hasPg && !hasDir) {
      return err("local mode requires localPostgresUrl or localDataDir");
    }
  }
  if (cfg.backup.endpoint !== null && !isAllowedRemoteUrl(cfg.backup.endpoint)) {
    return err("backup endpoint must use https:// (or localhost for dev)");
  }
  return ok(cfg);
}

/** Parse and validate a ConsoleConfig JSON string. */
export function parseConsoleConfigJson(raw: string): ParseResult<ConsoleConfig> {
  const parsed = parseJsonRecord(raw);
  if (!parsed.ok) return parsed;
  const rec = parsed.value;
  if (rec.version !== 1) return err("console config version must be 1");
  if (rec.mode !== "local" && rec.mode !== "remote") return err("mode must be 'local' or 'remote'");
  const activeWs = rec.activeWorkspace;
  if (activeWs !== undefined && activeWs !== null && !isNonEmptyString(activeWs)) {
    return err("activeWorkspace must be a non-empty string or null");
  }
  if (!isJsonRecord(rec.db)) return err("db must be an object");
  if (!isJsonRecord(rec.backup)) return err("backup must be an object");
  if (!isJsonRecord(rec.auth)) return err("auth must be an object");

  const remoteUrl = rec.db.remoteUrl;
  const localPostgresUrl = rec.db.localPostgresUrl;
  const localDataDir = rec.db.localDataDir;
  if (remoteUrl !== undefined && remoteUrl !== null && !isString(remoteUrl)) return err("db.remoteUrl must be string or null");
  if (localPostgresUrl !== undefined && localPostgresUrl !== null && !isString(localPostgresUrl)) return err("db.localPostgresUrl must be string or null");
  if (localDataDir !== undefined && localDataDir !== null && !isString(localDataDir)) return err("db.localDataDir must be string or null");

  const bucket = rec.backup.bucket;
  const region = rec.backup.region;
  const endpoint = rec.backup.endpoint;
  if (bucket !== undefined && bucket !== null && !isString(bucket)) return err("backup.bucket must be string or null");
  if (region !== undefined && region !== null && !isString(region)) return err("backup.region must be string or null");
  if (endpoint !== undefined && endpoint !== null && !isString(endpoint)) return err("backup.endpoint must be string or null");
  if (!isString(rec.backup.prefix)) return err("backup.prefix must be a string");
  if (!isString(rec.backup.parquetPrefix)) return err("backup.parquetPrefix must be a string");
  if (!isBoolean(rec.backup.remotePrune)) return err("backup.remotePrune must be a boolean");

  if (rec.auth.mode !== "local" && rec.auth.mode !== "tailnet" && rec.auth.mode !== "token") {
    return err("auth.mode must be 'local', 'tailnet', or 'token'");
  }
  const tokenLabel = rec.auth.tokenLabel;
  if (tokenLabel !== undefined && tokenLabel !== null && !isString(tokenLabel)) {
    return err("auth.tokenLabel must be string or null");
  }
  const providers = readStringArray(rec.auth.providersConfigured);
  if (providers === null) return err("auth.providersConfigured must be a string array");

  return validateConsoleConfig({
    version: 1,
    mode: rec.mode,
    activeWorkspace: activeWs ?? null,
    db: {
      remoteUrl: remoteUrl ?? null,
      localPostgresUrl: localPostgresUrl ?? null,
      localDataDir: localDataDir ?? null,
    },
    backup: {
      bucket: bucket ?? null,
      region: region ?? null,
      endpoint: endpoint ?? null,
      prefix: rec.backup.prefix,
      parquetPrefix: rec.backup.parquetPrefix,
      remotePrune: rec.backup.remotePrune,
    },
    auth: {
      mode: rec.auth.mode,
      tokenLabel: tokenLabel ?? null,
      providersConfigured: providers,
    },
  });
}

function isSlashCommandName(value: string): value is ConsoleSlashCommandName {
  return SLASH_NAMES.has(value);
}

/** Parse one user input line in `darius console` into a slash command or Djinn chat text. */
export function parseSlashInput(line: string): ParsedConsoleLine {
  const trimmed = line.trim();
  if (trimmed.length === 0) return { kind: "empty" };
  if (!trimmed.startsWith("/")) return { kind: "chat", text: trimmed };

  const tokens = trimmed.slice(1).split(/\s+/u).filter((t) => t.length > 0);
  const first = tokens[0]?.toLowerCase() ?? "";
  if (first.length === 0 || first === "menu") return { kind: "slash", command: "palette", args: [] };
  if (first === "exit" || first === "q") return { kind: "slash", command: "quit", args: [] };
  if (first === "?") return { kind: "slash", command: "help", args: [] };
  if (first === "ws") return { kind: "slash", command: "workspaces", args: tokens.slice(1) };
  if (!isSlashCommandName(first)) return { kind: "unknown_slash", rawCommand: `/${first}` };
  return { kind: "slash", command: first, args: tokens.slice(1) };
}

const SUBCOMMAND_COMPLETIONS = new Map<string, readonly string[]>([
  ["auth", ["status", "keys", "key", "login", "logout"]],
  ["auth key", ["gemini", "anthropic", "openai", "openrouter"]],
  ["auth login", ["tailnet", "token"]],
  ["model", ["available", "select", "list", "resolve", "remap", "clear"]],
  ["model available", ["gemini", "anthropic", "openai", "openrouter"]],
  ["db", ["status", "remote", "local"]],
  ["backup", ["status", "set", "prune"]],
  ["djinn", ["list", "use", "steer"]],
  ["candles", ["list", "answer", "accept", "out"]],
  ["memory", ["rulings", "candles", "findings", "vigils"]],
]);

/** Return matching `/command` and subcommand completions for tab completion in `darius console`. */
export function completeSlashCommand(prefix: string): readonly string[] {
  const trimmed = prefix.trimStart();
  if (!trimmed.startsWith("/")) return [];
  const raw = trimmed.slice(1);
  if (!raw.includes(" ")) {
    const lower = raw.toLowerCase();
    return CONSOLE_SLASH_COMMANDS.map((item) => item.name)
      .filter((name) => name.startsWith(lower))
      .map((name) => `/${name}`);
  }

  const trailingSpace = /\s$/u.test(raw);
  const parts = raw.trim().split(/\s+/u).filter((p) => p.length > 0);
  const head = parts.map((p) => p.toLowerCase());

  if (trailingSpace) {
    const key = head.join(" ");
    const subs = SUBCOMMAND_COMPLETIONS.get(key);
    if (subs === undefined) return [];
    return subs.map((s) => `/${key} ${s}`);
  }

  const parent = head.slice(0, -1).join(" ");
  const partial = head[head.length - 1] ?? "";
  const subs = SUBCOMMAND_COMPLETIONS.get(parent);
  if (subs === undefined) return [];
  return subs.filter((s) => s.startsWith(partial)).map((s) => `/${parent} ${s}`);
}
