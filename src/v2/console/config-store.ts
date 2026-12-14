/**
 * File-backed store for `darius console` settings and 0o600 local secret vault.
 * Keeps raw secrets strictly out of `v2-console.json`.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import {
  defaultConsoleConfig,
  parseConsoleConfigJson,
  validateConsoleConfig,
  type ConsoleConfig,
} from "../contracts/console.ts";
import { isJsonRecord, isString, parseJsonRecord, type ParseResult } from "../contracts/json.ts";

/** Resolve config directory, honoring `DARIUS_CONFIG_DIR` for isolated tests. */
export function consoleConfigDir(): string {
  const envDir = process.env.DARIUS_CONFIG_DIR;
  if (envDir !== undefined && envDir.trim().length > 0) return envDir;
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg !== undefined && xdg.trim().length > 0) return join(xdg, "darius");
  return join(homedir(), ".config", "darius");
}

export function consoleConfigPath(): string {
  return join(consoleConfigDir(), "v2-console.json");
}

export function consoleSecretsPath(): string {
  return join(consoleConfigDir(), "v2-secrets.json");
}

function writeAtomicSecure(path: string, content: string): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp.${String(process.pid)}.${String(Date.now())}`;
  writeFileSync(tmp, content, { encoding: "utf8", mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/** Load `v2-console.json` or return defaults when it does not exist yet. */
export function loadConsoleConfig(): ConsoleConfig {
  const path = consoleConfigPath();
  if (!existsSync(path)) return defaultConsoleConfig();
  const raw = readFileSync(path, "utf8");
  const parsed = parseConsoleConfigJson(raw);
  if (!parsed.ok) return defaultConsoleConfig();
  return parsed.value;
}

/** Validate and save `v2-console.json` atomically. */
export function saveConsoleConfig(cfg: ConsoleConfig): ParseResult<ConsoleConfig> {
  const checked = validateConsoleConfig(cfg);
  if (!checked.ok) return checked;
  writeAtomicSecure(consoleConfigPath(), `${JSON.stringify(checked.value, null, 2)}\n`);
  return checked;
}

function readSecretMap(): Map<string, string> {
  const path = consoleSecretsPath();
  const map = new Map<string, string>();
  if (!existsSync(path)) return map;
  const parsed = parseJsonRecord(readFileSync(path, "utf8"));
  if (!parsed.ok || !isJsonRecord(parsed.value)) return map;
  for (const [key, val] of Object.entries(parsed.value)) {
    if (isString(val)) map.set(key, val);
  }
  return map;
}

/** Store a secret in the 0o600 local secret file (never in v2-console.json). */
export function saveConsoleSecret(slot: string, secret: string): void {
  const trimmed = secret.trim();
  if (trimmed.length === 0) throw new Error("secret must not be empty");
  const map = readSecretMap();
  map.set(slot, trimmed);
  const out: { [key: string]: string } = {};
  for (const [k, v] of map.entries()) out[k] = v;
  writeAtomicSecure(consoleSecretsPath(), `${JSON.stringify(out, null, 2)}\n`);
}

/** Delete a secret slot from the local secret file. */
export function removeConsoleSecret(slot: string): boolean {
  const map = readSecretMap();
  const deleted = map.delete(slot);
  if (!deleted) return false;
  const out: { [key: string]: string } = {};
  for (const [k, v] of map.entries()) out[k] = v;
  writeAtomicSecure(consoleSecretsPath(), `${JSON.stringify(out, null, 2)}\n`);
  return true;
}

/** Read a stored secret slot, or null when unset. */
export function readConsoleSecret(slot: string): string | null {
  return readSecretMap().get(slot) ?? null;
}

/** List configured secret slot names without exposing secret values. */
export function listConsoleSecretSlots(): readonly string[] {
  return [...readSecretMap().keys()].toSorted();
}
