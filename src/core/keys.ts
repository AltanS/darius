/**
 * API keys that darius stores and hands to an agent run (docs/keys.md).
 *
 * FILES. Two files in `<config>/keys/` (mode 0700), both mode 0600, both
 * written through a temp file and a rename under one file lock in that folder:
 *   master.key  32 random bytes, base64. Made on first use with an exclusive
 *               create (a hard link of a temp file, which fails when the name
 *               exists), so two processes never make two.
 *   keys.json   `{ v: 1, keys: [...] }`, one record per provider and scope,
 *               with the key sealed by AES-256-GCM under the master key.
 * A file whose mode grants group or other any access is refused, as
 * credentials.ts refuses one, and so is the /dev/null that masks it in a run.
 * The box and the mask hide the folder as a whole with a tmpfs, on every launch
 * (src/core/sandbox.ts, maskedPaths): the runner makes the folder first, so a key
 * set while a run goes on lands under that tmpfs and the run never sees it.
 * The files lay directly in the config dir before the folder; the first use
 * moves them once (`migrateOldFiles`).
 *
 * ENCRYPTION. WebCrypto AES-256-GCM, a fresh 12-byte IV per write, and the
 * additional data `darius-key:v1:<provider>:<scope>`, so a record copied to
 * another provider or scope does not decrypt. It keeps the key out of a
 * backup, a copied file, a log and a search. It does not stop a person who
 * can use the operator's Unix account: the master key sits next to the file.
 *
 * SYNCED FACTS. The secret never leaves this machine. The `_global` ledger
 * gets `key.set`, `key.removed`, `key.checked`, `key.blocked`,
 * `key.unblocked` and `key.budget` lines, which name a key by its
 * fingerprint (the first 12 hex characters of its SHA-256). `keyView` builds
 * the shared state from them; `monthSpend` sums what runs with a key cost
 * (`run.cost` lines, src/core/run-cost.ts). The runner adds `login.blocked`
 * and `login.unblocked` for the plan login of one host (`loginBlockOf`).
 *
 * SECRETS IN MEMORY. `resolveKey` is the one function that returns the
 * plain key, wrapped in a `Secret` that prints as `[secret]` everywhere.
 */

import { webcrypto } from "node:crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "../runtime.ts";
import { GROUP_OTHER_BITS, isMaskedFile } from "./credentials.ts";
import { checkWith, isProviderId, provider, type FetchImpl, type KeyCheck, type KeyCredit, type KeyState, type ProviderId } from "./key-providers.ts";
import { appendLines, defaultWho, hostId, readLedgerShared, type LedgerLineInput } from "./ledger.ts";
import { UsageError, type JsonValue, type LedgerLine } from "./model.ts";
import { assertKeysDir, configDir, ensureKeysDir, keysDir, projectDir } from "./paths.ts";
import { GLOBAL_PROJECT, isProjectName, listProjects, openProject, sha256Hex, withFileLock, type Project } from "./store.ts";
import { ulid } from "./ulid.ts";

const { subtle } = webcrypto;

type Bytes = Uint8Array<ArrayBuffer>;
type JsonObject = { readonly [key: string]: JsonValue };

export const MASTER_KEY_FILE = "master.key";
export const KEYS_FILE = "keys.json";
const LOCK_FILE = "keys.lock";
const MASTER_BYTES = 32;
const IV_BYTES = 12;
const MIN_SECRET_LENGTH = 16;
const MAX_LABEL_LENGTH = 80;
/**
 * The share of a budget from which a key needs a look (0.146.2: the one value). The runner sends
 * one alert per key and period from here (src/runner/login.ts), `GET /api/keys.json` adds a
 * `budget-near` need, and the Keys page marks the row, with the value it gets in `KeysStatus`.
 */
export const BUDGET_WARN_SHARE = 0.8;

/** A check of the same key on this host younger than this is reused, so a key costs one request a day. */
export const CHECK_CACHE_MS = 24 * 60 * 60 * 1000;

// --- the secret wrapper -------------------------------------------------------------

const INSPECT = Symbol.for("nodejs.util.inspect.custom");

/** A plain key. It prints as `[secret]` in a template, in JSON and in `console.log`; only `reveal()` gives the value. */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return "[secret]";
  }

  toJSON(): string {
    return "[secret]";
  }

  [INSPECT](): string {
    return "[secret]";
  }
}

// --- scopes -------------------------------------------------------------------------

/** Which runs a key serves: every project on this host, or one project. */
export type KeyScope = { kind: "global" } | { kind: "workspace"; project: string };

export const GLOBAL_SCOPE: KeyScope = { kind: "global" };

/** The one text form of a scope: `global` or `workspace:<project>`. */
export function scopeString(scope: KeyScope): string {
  return scope.kind === "global" ? "global" : `workspace:${scope.project}`;
}

/** The scope a text form names. Throws on anything else. */
export function parseScope(text: string): KeyScope {
  if (text === "global") return GLOBAL_SCOPE;
  if (text.startsWith("workspace:")) return workspaceScope(text.slice("workspace:".length));
  throw new Error(`'${text}' is not a key scope: use global or workspace:<project>`);
}

/** A workspace scope; refuses a name that cannot be a project. */
export function workspaceScope(project: string): KeyScope {
  if (!isProjectName(project)) throw new UsageError(`'${project}' cannot name a project`);
  return { kind: "workspace", project };
}

// --- records ------------------------------------------------------------------------

/** One stored key, without the secret. Safe to print and to put in `--json`. */
export interface KeyRecord {
  id: string;
  provider: ProviderId;
  scope: string;
  label: string;
  kind: "api_key";
  fingerprint: string;
  added_at: string;
}

/** A record as `keys.json` holds it: the sealed key with its IV, both base64. */
interface StoredKey extends KeyRecord {
  iv: string;
  ct: string;
}

interface KeysFile {
  v: 1;
  keys: StoredKey[];
}

export function masterKeyFile(): string {
  return join(keysDir(), MASTER_KEY_FILE);
}

export function keysFile(): string {
  return join(keysDir(), KEYS_FILE);
}

/** Where the files lay before 0.146.0: directly in the config dir. */
const OLD_NAMES: readonly string[] = [MASTER_KEY_FILE, KEYS_FILE];

/**
 * Moves `master.key` and `keys.json` from the config dir into `<config>/keys/`, once.
 * Only a developer machine can have them there: the feature was not released before the
 * folder. A file that the new folder holds already is left where it is, and a masked file
 * (a run's /dev/null) is never touched. Runs under the lock in the new folder.
 */
function migrateOldFiles(): void {
  assertKeysDir();
  const pending = OLD_NAMES.filter((name) => {
    const old = join(configDir(), name);
    return existsSync(old) && !isMaskedFile(old) && !existsSync(join(keysDir(), name));
  });
  if (pending.length === 0) return;
  ensureKeysDir();
  withFileLock(join(keysDir(), LOCK_FILE), () => {
    for (const name of pending) {
      const old = join(configDir(), name);
      const target = join(keysDir(), name);
      if (existsSync(old) && !existsSync(target)) renameSync(old, target);
    }
  });
  removeQuietly(join(configDir(), LOCK_FILE));
}

/** Runs `fn` under the key file lock, in `<config>/keys/` (made 0700 when it is missing). */
function locked<R>(fn: () => R): R {
  migrateOldFiles();
  ensureKeysDir();
  return withFileLock(join(keysDir(), LOCK_FILE), fn);
}

/** The first 12 hex characters of the key's SHA-256. Safe to show and to sync. */
export function fingerprint(secret: string): string {
  return sha256Hex(secret).slice(0, 12);
}

function publicRecord(stored: StoredKey): KeyRecord {
  const { id, provider: providerId, scope, label, kind, fingerprint: print, added_at } = stored;
  return { id, provider: providerId, scope, label, kind, fingerprint: print, added_at };
}

// --- file rules ---------------------------------------------------------------------

function hasErrnoCode(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

/** Refuses a masked file and a file whose mode grants group or other any access, as credentials.ts does. */
function assertOwnerOnly(path: string, what: string): void {
  if (isMaskedFile(path)) throw new Error(`${path}: the sandbox mask hides this file from an unattended run. Run this verb outside the run.`);
  const mode = statSync(path).mode & 0o777;
  if ((mode & GROUP_OTHER_BITS) !== 0) {
    throw new Error(`${path}: ${what} must be readable by its owner only (mode 0600 or 0400), found ${mode.toString(8).padStart(4, "0")}. Run: chmod 600 ${path}`);
  }
}

function tempName(path: string): string {
  return `${path}.tmp-${String(process.pid)}-${Math.random().toString(36).slice(2, 10)}`;
}

function removeQuietly(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/** Refuses a symlink (or anything but a plain file) at `path` before darius writes over it. */
function assertNotLink(path: string): void {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (cause) {
    if (hasErrnoCode(cause, "ENOENT")) return;
    throw cause;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${path}: this is a symlink or not a plain file, so darius does not write the key file through it. Move it away, then run the verb again`);
}

/** Flushes the folder's entry for a rename to disk. A file system that cannot sync a folder is left as it is. */
function syncDir(dir: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(dir, "r");
    fsyncSync(fd);
  } catch {
    // Some file systems refuse fsync on a folder; the rename itself is atomic there.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Writes `text` to a new file `path` (mode 0600) and flushes it to disk before it closes. */
function writeSynced(path: string, text: string): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Writes `path` with mode 0600 through a temp file in the same folder and a rename. The
 * temp file is flushed before the rename and the folder after it, so a crash leaves the
 * old file or the new one, never a half-written one. A symlink at `path` is refused.
 */
function writeOwnerOnly(path: string, content: string): void {
  const dir = ensureKeysDir();
  assertNotLink(path);
  const temp = tempName(path);
  try {
    writeSynced(temp, content);
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  } catch (cause) {
    removeQuietly(temp);
    throw cause;
  }
  syncDir(dir);
}

// --- master key ---------------------------------------------------------------------

function decodeMaster(text: string, path: string): Bytes {
  const bytes = new Uint8Array(Buffer.from(text.trim(), "base64"));
  if (bytes.length !== MASTER_BYTES) {
    throw new Error(`${path}: the master key is broken (it must be ${String(MASTER_BYTES)} bytes of base64), so the stored keys cannot be read any more and must be set again. Run darius key set <provider> --replace-broken: it moves the broken file aside and starts a new one`);
  }
  return bytes;
}

function readMaster(path: string): Bytes {
  assertOwnerOnly(path, "the master key");
  return decodeMaster(readFileSync(path, "utf8"), path);
}

/**
 * This machine's master key; makes it on first use. The new file is a hard link of a
 * finished temp file: the link fails when the name exists, so a second process that raced
 * this one reads the winner's key instead of writing its own.
 */
function loadOrCreateMaster(replaceBroken = false): Bytes {
  const path = masterKeyFile();
  if (replaceBroken && isBrokenMaster(path)) moveAside(path);
  if (existsSync(path) || isMaskedFile(path)) return readMaster(path);
  const dir = ensureKeysDir();
  assertNotLink(path);
  const temp = tempName(path);
  try {
    writeSynced(temp, `${Buffer.from(webcrypto.getRandomValues(new Uint8Array(MASTER_BYTES))).toString("base64")}\n`);
    chmodSync(temp, 0o600);
    try {
      linkSync(temp, path);
    } catch (cause) {
      if (!hasErrnoCode(cause, "EEXIST")) throw cause;
    }
  } finally {
    removeQuietly(temp);
  }
  syncDir(dir);
  return readMaster(path);
}

/** The master key without making one. Null when there is none yet. */
function existingMaster(): Bytes | null {
  migrateOldFiles();
  const path = masterKeyFile();
  if (!existsSync(path) && !isMaskedFile(path)) return null;
  return readMaster(path);
}

// --- keys.json ----------------------------------------------------------------------

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isString(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isFiniteNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function field(object: JsonObject, key: string, where: string): string {
  const value = object[key];
  if (!isString(value)) throw new Error(`${where}: '${key}' must be a string`);
  return value;
}

function decodeStored(value: JsonValue, where: string): StoredKey {
  if (!isObject(value)) throw new Error(`${where}: a key record must be an object`);
  const providerId = field(value, "provider", where);
  if (!isProviderId(providerId)) throw new Error(`${where}: unknown provider '${providerId}'`);
  if (value.kind !== "api_key") throw new Error(`${where}: kind must be api_key`);
  const scope = field(value, "scope", where);
  parseScope(scope);
  return {
    id: field(value, "id", where),
    provider: providerId,
    scope,
    label: field(value, "label", where),
    kind: "api_key",
    iv: field(value, "iv", where),
    ct: field(value, "ct", where),
    fingerprint: field(value, "fingerprint", where),
    added_at: field(value, "added_at", where),
  };
}

/** The remedy for a broken key file or master key: the flag that moves it aside. */
const REPLACE_BROKEN = "Run darius key set <provider> --replace-broken: it moves the broken file aside and starts a new one, and each key in it must then be set again";

/** `keys.json` is empty or broken: `key set --replace-broken` moves it aside. The message names the path and the remedy. */
export class BrokenKeysFileError extends Error {}

function broken(path: string, why: string, cause?: unknown): BrokenKeysFileError {
  return new BrokenKeysFileError(`${path}: the key file is ${why}. ${REPLACE_BROKEN}`, cause === undefined ? undefined : { cause });
}

/** `keys.json`, or an empty file when it does not exist. A broken or unknown file is an error that names the path. */
function readKeysFile(): KeysFile {
  migrateOldFiles();
  const path = keysFile();
  if (!existsSync(path) && !isMaskedFile(path)) return { v: 1, keys: [] };
  assertOwnerOnly(path, "the key file");
  let raw: JsonValue;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (cause) {
    throw new Error(`${path}: cannot read the key file, ${errorMessage(cause)}`, { cause });
  }
  if (text.trim() === "") throw broken(path, "empty");
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw broken(path, "not valid JSON (broken)", cause);
  }
  if (!isObject(raw)) throw broken(path, "broken: it must hold a JSON object");
  if (raw.v !== 1) throw new Error(`${path}: the key file has version ${JSON.stringify(raw.v) ?? "none"}; this darius reads version 1. Update darius`);
  if (!Array.isArray(raw.keys)) throw broken(path, "broken: it needs a keys list");
  const keys: readonly JsonValue[] = raw.keys;
  let decoded: StoredKey[];
  try {
    decoded = keys.map((entry, index) => decodeStored(entry, `key ${String(index + 1)}`));
  } catch (cause) {
    throw broken(path, `broken: ${errorMessage(cause)}`, cause);
  }
  const seen = new Set<string>();
  for (const entry of decoded) {
    const slot = `${entry.provider} ${entry.scope}`;
    if (seen.has(slot)) throw new Error(`${path}: two keys for ${entry.provider} in ${entry.scope}`);
    seen.add(slot);
  }
  return { v: 1, keys: decoded };
}

function writeKeysFile(file: KeysFile): void {
  writeOwnerOnly(keysFile(), `${JSON.stringify(file, null, 2)}\n`);
}

/** Moves a broken file aside to `<path>.broken-<time>` (mode 0600) and returns the new path. */
function moveAside(path: string): string {
  const aside = `${path}.broken-${new Date().toISOString().replaceAll(/[:.]/gu, "-")}`;
  renameSync(path, aside);
  chmodSync(aside, 0o600);
  syncDir(keysDir());
  return aside;
}

/** True when the master key file exists but does not hold a master key (its mode is fine). */
function isBrokenMaster(path: string): boolean {
  if (!existsSync(path) || isMaskedFile(path)) return false;
  assertOwnerOnly(path, "the master key");
  try {
    decodeMaster(readFileSync(path, "utf8"), path);
    return false;
  } catch {
    return true;
  }
}

/**
 * Why the stored keys cannot be read any more, or undefined: keys exist in `keys.json`,
 * but `master.key` is missing or broken. Those keys must be set again.
 */
export function masterKeyProblem(): string | undefined {
  let count: number;
  try {
    count = readKeysFile().keys.length;
  } catch {
    return undefined;
  }
  if (count === 0) return undefined;
  const path = masterKeyFile();
  const isMissing = !existsSync(path) && !isMaskedFile(path);
  if (!isMissing && !isBrokenMaster(path)) return undefined;
  const what = isMissing ? "is missing" : "is broken";
  return `${path}: the master key ${what}, so the ${String(count)} stored key(s) in ${keysFile()} cannot be read any more and must be set again. ${isMissing ? "Run darius key set <provider> for each key" : REPLACE_BROKEN}`;
}

// --- encryption ---------------------------------------------------------------------

const encoder = new TextEncoder();

function additionalData(providerId: ProviderId, scope: string): Bytes {
  return encoder.encode(`darius-key:v1:${providerId}:${scope}`);
}

async function aesKey(master: Bytes): Promise<webcrypto.CryptoKey> {
  return subtle.importKey("raw", master, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function seal(master: Bytes, secret: string, providerId: ProviderId, scope: string): Promise<{ iv: string; ct: string }> {
  const iv = webcrypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: additionalData(providerId, scope) }, await aesKey(master), encoder.encode(secret));
  return { iv: Buffer.from(iv).toString("base64"), ct: Buffer.from(sealed).toString("base64") };
}

async function unseal(master: Bytes, stored: StoredKey): Promise<string> {
  try {
    const iv = new Uint8Array(Buffer.from(stored.iv, "base64"));
    const ct = new Uint8Array(Buffer.from(stored.ct, "base64"));
    const plain = await subtle.decrypt({ name: "AES-GCM", iv, additionalData: additionalData(stored.provider, stored.scope) }, await aesKey(master), ct);
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error(`${keysFile()}: the key file does not match this machine's master key`);
  }
}

// --- input checks -------------------------------------------------------------------

/** The trimmed key, or a UsageError that never quotes it. */
export function cleanSecret(raw: string): string {
  const secret = raw.trim();
  if (secret === "") throw new UsageError("the key is empty");
  if (/\s/u.test(secret)) throw new UsageError("the key holds a blank or a line break; give only the key");
  if (secret.length < MIN_SECRET_LENGTH) throw new UsageError(`the key is shorter than ${String(MIN_SECRET_LENGTH)} characters, so it cannot be a real key`);
  return secret;
}

/** Warnings, never refusals: providers change their key formats. */
function secretWarnings(providerId: ProviderId, secret: string): string[] {
  if (providerId === "anthropic" && !secret.startsWith("sk-ant-")) return ["an Anthropic key usually starts with sk-ant-; check that this is the right key"];
  return [];
}

function cleanLabel(label: string | undefined): string {
  const value = (label ?? "").trim();
  if (value.length > MAX_LABEL_LENGTH) throw new UsageError(`the label is longer than ${String(MAX_LABEL_LENGTH)} characters`);
  if ([...value].some((char) => char.charCodeAt(0) < 32)) throw new UsageError("the label holds a control character or a line break");
  return value;
}

// --- the ledger ---------------------------------------------------------------------

/** What happened to the shared ledger line after a file change. The file is the truth for this machine either way. */
export type LedgerWrite = { ok: true } | { ok: false; error: string };

function globalProject(): Project {
  return openProject(GLOBAL_PROJECT, { create: true });
}

/** The `_global` ledger, or nothing when the project does not exist yet. */
export function globalLines(): readonly LedgerLine[] {
  if (!existsSync(projectDir(GLOBAL_PROJECT))) return [];
  return readLedgerShared(openProject(GLOBAL_PROJECT));
}

function writeLines(lines: readonly LedgerLineInput[]): void {
  appendLines(globalProject(), lines);
}

function tryWriteLines(lines: readonly LedgerLineInput[]): LedgerWrite {
  try {
    writeLines(lines);
    return { ok: true };
  } catch (cause) {
    return { ok: false, error: errorMessage(cause) };
  }
}

// --- the API ------------------------------------------------------------------------

export interface SetKeyInput {
  provider: ProviderId;
  scope: KeyScope;
  label?: string;
  secret: string;
  /** Move a broken `keys.json` or `master.key` aside and start a new one (`key set --replace-broken`). */
  replaceBroken?: boolean;
}

export interface SetKeyResult {
  record: KeyRecord;
  warnings: string[];
  /** Whether the `key.set` line reached the `_global` ledger. */
  ledger: LedgerWrite;
}

/** Stores a key, replacing the one for the same provider and scope, then writes `key.set`. */
export async function setKey(input: SetKeyInput): Promise<SetKeyResult> {
  const secret = cleanSecret(input.secret);
  const label = cleanLabel(input.label);
  const scope = scopeString(input.scope);
  const isReplacing = input.replaceBroken === true;
  const master = locked(() => loadOrCreateMaster(isReplacing));
  const sealed = await seal(master, secret, input.provider, scope);
  const stored: StoredKey = {
    id: ulid(),
    provider: input.provider,
    scope,
    label,
    kind: "api_key",
    iv: sealed.iv,
    ct: sealed.ct,
    fingerprint: fingerprint(secret),
    added_at: new Date().toISOString(),
  };
  locked(() => {
    const file = readKeysOrReplace(isReplacing);
    const keys = file.keys.filter((entry) => !(entry.provider === input.provider && entry.scope === scope));
    writeKeysFile({ v: 1, keys: [...keys, stored] });
  });
  const record = publicRecord(stored);
  const ledger = tryWriteLines([{ who: defaultWho(), type: "key.set", provider: record.provider, scope, label, fingerprint: record.fingerprint }]);
  return { record, warnings: secretWarnings(input.provider, secret), ledger };
}

export interface RemoveKeyResult {
  /** The record that was removed; null when there was none. */
  removed: KeyRecord | null;
  ledger: LedgerWrite;
}

/** `keys.json`; with `replaceBroken`, an empty or broken one is moved aside and the list starts empty. */
function readKeysOrReplace(replaceBroken: boolean): KeysFile {
  try {
    return readKeysFile();
  } catch (cause) {
    if (!replaceBroken || !(cause instanceof BrokenKeysFileError)) throw cause;
    moveAside(keysFile());
    return { v: 1, keys: [] };
  }
}

/** Removes the key for one provider and scope, then writes `key.removed`. */
export function removeKey(providerId: ProviderId, scope: KeyScope): RemoveKeyResult {
  const scopeText = scopeString(scope);
  const removed = locked(() => {
    const file = readKeysFile();
    const found = file.keys.find((entry) => entry.provider === providerId && entry.scope === scopeText);
    if (found === undefined) return null;
    writeKeysFile({ v: 1, keys: file.keys.filter((entry) => entry !== found) });
    return publicRecord(found);
  });
  if (removed === null) return { removed, ledger: { ok: true } };
  return { removed, ledger: tryWriteLines([{ who: defaultWho(), type: "key.removed", provider: providerId, scope: scopeText }]) };
}

/** Every key of this machine, without secrets. Decrypts nothing. */
export function listKeys(): KeyRecord[] {
  return readKeysFile().keys.map(publicRecord);
}

/** The key record for one provider and scope, or undefined. */
export function findKey(providerId: ProviderId, scope: KeyScope): KeyRecord | undefined {
  const scopeText = scopeString(scope);
  return listKeys().find((entry) => entry.provider === providerId && entry.scope === scopeText);
}

async function revealStored(providerId: ProviderId, scope: string): Promise<{ stored: StoredKey; secret: string } | null> {
  const stored = readKeysFile().keys.find((entry) => entry.provider === providerId && entry.scope === scope);
  if (stored === undefined) return null;
  const master = existingMaster();
  if (master === null) throw new Error(`${masterKeyFile()}: the master key is missing, so the stored keys in ${keysFile()} cannot be read any more and must be set again. Run darius key set ${providerId}`);
  return { stored, secret: await unseal(master, stored) };
}

export type ResolvedKey =
  | { ok: true; secret: Secret; record: KeyRecord }
  | { ok: false; reason: "no-key" | "blocked" | "unreadable"; detail: string; record?: KeyRecord };

export interface ResolveOptions {
  now?: Date;
  /** The `_global` ledger lines, when the caller has read them already. */
  lines?: readonly LedgerLine[];
}

/**
 * The key a run of `project` takes for `providerId`: the project's own key first, then the
 * global key. A blocked key is refused, and the run does not fall back to the other scope:
 * the operator chose that key for that project.
 */
export async function resolveKey(providerId: ProviderId, project: string, options: ResolveOptions = {}): Promise<ResolvedKey> {
  const label = provider(providerId).label;
  let records: KeyRecord[];
  try {
    records = listKeys();
  } catch (cause) {
    return { ok: false, reason: "unreadable", detail: `${errorMessage(cause)}` };
  }
  const workspace = isProjectName(project) ? scopeString(workspaceScope(project)) : undefined;
  const record = records.find((entry) => entry.provider === providerId && entry.scope === workspace) ?? records.find((entry) => entry.provider === providerId && entry.scope === "global");
  if (record === undefined) {
    return { ok: false, reason: "no-key", detail: `no ${label} key for ${project} on ${hostId()}. Run: darius key set ${providerId} --global (or --workspace ${project})` };
  }
  const now = options.now ?? new Date();
  const block = activeBlock(keyView(options.lines ?? globalLines(), now), record.fingerprint);
  if (block !== undefined) return { ok: false, reason: "blocked", detail: `the ${label} key for ${record.scope} is blocked: ${blockWords(block)}. ${blockFix(block, providerId, record.scope)}`, record };
  try {
    const found = await revealStored(providerId, record.scope);
    if (found === null) return { ok: false, reason: "no-key", detail: `no ${label} key for ${project} on ${hostId()}. Run: darius key set ${providerId} --global`, record };
    return { ok: true, secret: new Secret(found.secret), record };
  } catch (cause) {
    return { ok: false, reason: "unreadable", detail: errorMessage(cause), record };
  }
}

/** The CLI flags that name a scope: `--global` or `--workspace <project>`. */
export function scopeFlags(scope: string): string {
  return scope === "global" ? "--global" : `--workspace ${scope.slice("workspace:".length)}`;
}

function blockFix(block: KeyBlock, providerId: ProviderId, scope: string): string {
  if (block.reason === "budget") return `Raise the budget (darius key budget ${providerId} ${scopeFlags(scope)} <usd>) or run darius key unblock ${providerId} ${scopeFlags(scope)}`;
  return `Set a new key (darius key set ${providerId} ${scopeFlags(scope)}), or run darius key check ${providerId} --live`;
}

// --- the view of the ledger ---------------------------------------------------------

export type BlockReason = "rejected" | "no-credit" | "budget";

export interface KeyBlock {
  fingerprint: string;
  reason: BlockReason;
  until?: string;
  detail: string;
  at: string;
  host: string;
  /** The budget in force when a budget block was written: a higher one ends the block. */
  budgetAt?: number;
}

export interface KeyBudget {
  fingerprint: string;
  monthly_usd: number;
  reset_day: number;
  at: string;
}

export interface LastCheck {
  fingerprint: string;
  at: string;
  host: string;
  state: KeyState;
  credit: KeyCredit;
  detail: string;
}

/** One key as the ledger knows it: per host, provider and scope. */
export interface KeyFact {
  host: string;
  provider: ProviderId;
  scope: string;
  fingerprint: string;
  label: string;
  set_at: string;
  /** The newest check of this fingerprint on this host. */
  lastCheck?: LastCheck;
  /** The block in force at `now`, if any. */
  blocked?: KeyBlock;
  budget?: KeyBudget;
}

export interface KeyView {
  now: string;
  keys: KeyFact[];
  /** The newest check of each fingerprint on each host. */
  checks: LastCheck[];
  /** Blocks by fingerprint, before `until` is applied: `activeBlock` applies it. */
  blocks: Record<string, KeyBlock>;
  budgets: Record<string, KeyBudget>;
}

const BLOCK_REASONS: readonly BlockReason[] = ["rejected", "no-credit", "budget"];
const STATES: readonly KeyState[] = ["accepted", "rejected", "no-credit", "unreachable"];
const CREDITS: readonly KeyCredit[] = ["unknown", "ok", "none"];

function str(line: LedgerLine, key: string): string | undefined {
  const value = line[key];
  return isString(value) ? value : undefined;
}

function num(line: LedgerLine, key: string): number | undefined {
  const value = line[key];
  return isFiniteNumber(value) ? value : undefined;
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  return allowed.find((entry) => entry === value);
}

function slotOf(host: string, providerId: string, scope: string): string {
  return `${host}\u0000${providerId}\u0000${scope}`;
}

/**
 * True when an accepted check ends `block`: a rejected block ends on any accepted check; a
 * no-credit block only on one that reports credit "ok" (Anthropic's check cannot see the
 * credit, so its "unknown" never ends it); a budget block never.
 */
function endsByCheck(block: KeyBlock | undefined, credit: KeyCredit): boolean {
  if (block === undefined) return false;
  if (block.reason === "rejected") return true;
  return block.reason === "no-credit" && credit === "ok";
}

/** The block of `fingerprint` in force at the view's `now`, if any. */
export function activeBlock(view: KeyView, print: string): KeyBlock | undefined {
  const block = view.blocks[print];
  if (block === undefined) return undefined;
  if (block.until !== undefined && Date.parse(block.until) <= Date.parse(view.now)) return undefined;
  return block;
}

interface Slot {
  host: string;
  provider: ProviderId;
  scope: string;
  fingerprint: string;
  label: string;
  set_at: string;
}

/**
 * The shared state of every key, from the `_global` ledger lines in ledger order. A block
 * is per fingerprint, on every host: one key is one account. It ends at its `until`, on
 * `key.unblocked`, or with a later accepted check of that fingerprint on any host (a
 * no-credit block only with a check that reports credit "ok", endsByCheck). A budget
 * block ends only at its `until`, by the operator (`key.unblocked` by operator or reset), or
 * by a higher budget. A budget is per fingerprint too: one key on two hosts spends one budget.
 */
export function keyView(lines: readonly LedgerLine[], now: Date): KeyView {
  const slots = new Map<string, Slot>();
  const checks = new Map<string, LastCheck>();
  const blocks: Record<string, KeyBlock> = {};
  const budgets: Record<string, KeyBudget> = {};
  for (const line of lines) {
    if (!line.type.startsWith("key.")) continue;
    const print = str(line, "fingerprint");
    const providerId = str(line, "provider");
    const scope = str(line, "scope");
    switch (line.type) {
      case "key.set": {
        if (print === undefined || providerId === undefined || !isProviderId(providerId) || scope === undefined) break;
        slots.set(slotOf(line.host, providerId, scope), { host: line.host, provider: providerId, scope, fingerprint: print, label: str(line, "label") ?? "", set_at: line.at });
        break;
      }
      case "key.removed": {
        if (providerId === undefined || scope === undefined) break;
        slots.delete(slotOf(line.host, providerId, scope));
        break;
      }
      case "key.checked": {
        const state = oneOf(str(line, "state"), STATES);
        if (print === undefined || state === undefined) break;
        checks.set(`${line.host}\u0000${print}`, { fingerprint: print, at: line.at, host: line.host, state, credit: oneOf(str(line, "credit"), CREDITS) ?? "unknown", detail: str(line, "detail") ?? "" });
        if (state === "accepted" && endsByCheck(blocks[print], oneOf(str(line, "credit"), CREDITS) ?? "unknown")) delete blocks[print];
        break;
      }
      case "key.blocked": {
        const reason = oneOf(str(line, "reason"), BLOCK_REASONS);
        if (print === undefined || reason === undefined) break;
        const block: KeyBlock = { fingerprint: print, reason, detail: str(line, "detail") ?? "", at: line.at, host: line.host };
        const until = str(line, "until");
        if (until !== undefined && !Number.isNaN(Date.parse(until))) block.until = until;
        const budget = budgets[print];
        if (reason === "budget" && budget !== undefined) block.budgetAt = budget.monthly_usd;
        blocks[print] = block;
        break;
      }
      case "key.unblocked": {
        if (print === undefined) break;
        const by = str(line, "by");
        // A check ends only what endsByCheck allows; an old line by check never ends a budget or no-credit block.
        if (by === "check" && blocks[print] !== undefined && blocks[print].reason !== "rejected") break;
        delete blocks[print];
        break;
      }
      case "key.budget": {
        const monthly = num(line, "monthly_usd");
        if (print === undefined || monthly === undefined) break;
        const block = blocks[print];
        if (monthly <= 0) {
          delete budgets[print];
          if (block?.reason === "budget") delete blocks[print];
          break;
        }
        const resetDay = num(line, "reset_day") ?? 1;
        budgets[print] = { fingerprint: print, monthly_usd: monthly, reset_day: Number.isInteger(resetDay) && resetDay >= 1 && resetDay <= 28 ? resetDay : 1, at: line.at };
        if (block?.reason === "budget" && monthly > (block.budgetAt ?? Number.POSITIVE_INFINITY)) delete blocks[print];
        break;
      }
      default:
        break;
    }
  }
  const view: KeyView = { now: now.toISOString(), keys: [], checks: [...checks.values()], blocks, budgets };
  view.keys = [...slots.values()].map((slot) => {
    const fact: KeyFact = { host: slot.host, provider: slot.provider, scope: slot.scope, fingerprint: slot.fingerprint, label: slot.label, set_at: slot.set_at };
    const check = checks.get(`${slot.host}\u0000${slot.fingerprint}`);
    if (check !== undefined) fact.lastCheck = check;
    const block = activeBlock(view, slot.fingerprint);
    if (block !== undefined) fact.blocked = block;
    const budget = budgets[slot.fingerprint];
    if (budget !== undefined) fact.budget = budget;
    return fact;
  });
  return view;
}

/** The newest check of `print` on `host`, if any. */
export function lastCheckOf(view: KeyView, host: string, print: string): LastCheck | undefined {
  return view.checks.find((check) => check.host === host && check.fingerprint === print);
}

/** The shared view, read from the `_global` ledger now. */
export function readKeyView(now: Date = new Date()): KeyView {
  return keyView(globalLines(), now);
}

// --- spend --------------------------------------------------------------------------

/** The start of the budget month that holds `now`: the last `resetDay` at 00:00 UTC. */
export function periodStart(now: Date, resetDay: number): Date {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const thisMonth = Date.UTC(year, month, resetDay);
  return new Date(thisMonth <= now.getTime() ? thisMonth : Date.UTC(year, month - 1, resetDay));
}

/** The next reset after `now`. */
export function nextReset(now: Date, resetDay: number): Date {
  const start = periodStart(now, resetDay);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, resetDay));
}

/** The line the runner writes once per harness exit with what that part of the run cost (src/core/run-cost.ts). */
const RUN_COST = "run.cost";

/** How far in the future a `run.cost` line may be dated and still count: clock skew between machines. */
const SPEND_SKEW_MS = 24 * 3_600_000;

/**
 * What runs with this key cost since the last reset: the sum of `cost_usd` over the
 * `run.cost` lines whose `key` is the fingerprint, from the reset day on, up to one day
 * after `now` (another machine's clock may run ahead). A line without a usable
 * `cost_usd` (absent, negative, not finite) costs nothing. A resumed run has one line
 * per part, and each counts.
 */
export function monthSpend(lines: readonly LedgerLine[], print: string, now: Date, resetDay: number): number {
  const from = periodStart(now, resetDay).getTime();
  const to = now.getTime() + SPEND_SKEW_MS;
  let sum = 0;
  for (const line of lines) {
    if (line.type !== RUN_COST || line.key !== print) continue;
    const at = Date.parse(line.at);
    if (Number.isNaN(at) || at < from || at > to) continue;
    const cost = num(line, "cost_usd");
    if (cost !== undefined && cost >= 0) sum += cost;
  }
  return sum;
}

/**
 * `monthSpend` over the ledgers of every project of this host, as `darius due --all-projects`
 * walks them, and `_global`, which holds the gate checks per harness version.
 * One unreadable project is skipped so it cannot break key listing or other workspaces.
 */
export function readMonthSpend(print: string, now: Date, resetDay: number): number {
  let sum = 0;
  for (const name of listProjects()) {
    try {
      sum += monthSpend(readLedgerShared(openProject(name)), print, now, resetDay);
    } catch {
      // One unreadable project must not break key reads for other workspaces.
    }
  }
  return sum + monthSpend(globalLines(), print, now, resetDay);
}

// --- check, budget, unblock ---------------------------------------------------------

export interface CheckOptions {
  /** Ask the provider even when a check younger than a day exists. */
  live?: boolean;
  fetchImpl?: FetchImpl;
  now?: () => Date;
  timeoutMs?: number;
}

export type CheckOutcome =
  | { ok: true; record: KeyRecord; check: KeyCheck; at: string; cached: boolean }
  | { ok: false; provider: ProviderId; scope: string; reason: "no-key" | "unreadable"; detail: string; record?: KeyRecord };

/** The newest check of `print` on this host, when it is younger than a day. */
function cachedCheck(lines: readonly LedgerLine[], print: string, now: Date): { check: KeyCheck; at: string } | undefined {
  const host = hostId();
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line === undefined || line.type !== "key.checked" || line.host !== host || str(line, "fingerprint") !== print) continue;
    const age = now.getTime() - Date.parse(line.at);
    const state = oneOf(str(line, "state"), STATES);
    if (state === undefined || age < 0 || age >= CHECK_CACHE_MS) return undefined;
    return { check: { state, credit: oneOf(str(line, "credit"), CREDITS) ?? "unknown", detail: str(line, "detail") ?? "" }, at: line.at };
  }
  return undefined;
}

/**
 * Checks one key with its provider and writes `key.checked`. Rejected or no credit also
 * writes `key.blocked`; accepted ends a block that is not a budget block with
 * `key.unblocked` (by check). Unreachable writes the check line and nothing else: a
 * provider that does not answer never blocks a key. Without `live`, a check of the same key
 * on this host younger than a day is returned from the ledger and no request is made.
 */
export async function checkKey(providerId: ProviderId, scope: KeyScope, options: CheckOptions = {}): Promise<CheckOutcome> {
  const scopeText = scopeString(scope);
  const now = (options.now ?? (() => new Date()))();
  let found: { stored: StoredKey; secret: string } | null;
  let record: KeyRecord | undefined;
  try {
    record = findKey(providerId, scope);
    found = await revealStored(providerId, scopeText);
  } catch (cause) {
    const failed: CheckOutcome = { ok: false, provider: providerId, scope: scopeText, reason: "unreadable", detail: errorMessage(cause) };
    if (record !== undefined) failed.record = record;
    return failed;
  }
  if (found === null) return { ok: false, provider: providerId, scope: scopeText, reason: "no-key", detail: `no ${provider(providerId).label} key for ${scopeText} on ${hostId()}. Run: darius key set ${providerId} ${scopeFlags(scopeText)}` };
  const kept = publicRecord(found.stored);
  const lines = globalLines();
  if (options.live !== true) {
    const cached = cachedCheck(lines, kept.fingerprint, now);
    if (cached !== undefined) return { ok: true, record: kept, check: cached.check, at: cached.at, cached: true };
  }
  const check = await checkWith(providerId, found.secret, options.fetchImpl ?? fetch, options.timeoutMs);
  const at = now.toISOString();
  const who = defaultWho();
  const out: LedgerLineInput[] = [{ who, type: "key.checked", at, provider: providerId, scope: scopeText, fingerprint: kept.fingerprint, state: check.state, credit: check.credit, detail: check.detail }];
  const block = activeBlock(keyView(lines, now), kept.fingerprint);
  if (check.state === "rejected" || check.state === "no-credit") {
    if (block?.reason !== check.state) out.push({ who, type: "key.blocked", at, fingerprint: kept.fingerprint, reason: check.state, detail: check.detail });
  } else if (check.state === "accepted" && endsByCheck(block, check.credit)) {
    out.push({ who, type: "key.unblocked", at, fingerprint: kept.fingerprint, by: "check" });
  }
  writeLines(out);
  return { ok: true, record: kept, check, at, cached: false };
}

/** Sets the monthly budget of the key for one provider and scope; 0 clears it. Writes `key.budget`. */
export function setBudget(providerId: ProviderId, scope: KeyScope, monthlyUsd: number, resetDay = 1): KeyRecord {
  if (!Number.isFinite(monthlyUsd) || monthlyUsd < 0) throw new UsageError("the budget must be a number of US dollars, 0 or more");
  if (!Number.isInteger(resetDay) || resetDay < 1 || resetDay > 28) throw new UsageError("the reset day must be a whole number from 1 to 28");
  const record = findKey(providerId, scope);
  if (record === undefined) throw new UsageError(`no ${provider(providerId).label} key for ${scopeString(scope)} on this host: darius key set ${providerId} ${scopeFlags(scopeString(scope))}`);
  writeLines([{ who: defaultWho(), type: "key.budget", fingerprint: record.fingerprint, monthly_usd: monthlyUsd, reset_day: resetDay }]);
  return record;
}

/** Ends the block of the key for one provider and scope, as the operator. Null when it was not blocked. */
export function unblockKey(providerId: ProviderId, scope: KeyScope, now: Date = new Date()): KeyBlock | null {
  const record = findKey(providerId, scope);
  if (record === undefined) throw new UsageError(`no ${provider(providerId).label} key for ${scopeString(scope)} on this host`);
  const block = activeBlock(readKeyView(now), record.fingerprint);
  if (block === undefined) return null;
  writeLines([{ who: defaultWho(), type: "key.unblocked", fingerprint: record.fingerprint, by: "operator" }]);
  return block;
}

// --- blocks the runner writes --------------------------------------------------------

/**
 * Writes `key.blocked` for `print` with `reason`, unless a block with the same reason holds
 * already: one block, one line, one alert. Returns true when it wrote the line.
 */
export function recordKeyBlock(input: { print: string; reason: BlockReason; detail: string; now: Date; who: string; until?: Date; monthlyUsd?: number }): boolean {
  const lines = globalLines();
  const block = activeBlock(keyView(lines, input.now), input.print);
  if (block?.reason === input.reason) return false;
  const line: LedgerLineInput = { who: input.who, type: "key.blocked", fingerprint: input.print, reason: input.reason, detail: input.detail };
  if (input.until !== undefined) line.until = input.until.toISOString();
  if (input.monthlyUsd !== undefined) line.monthly_usd = input.monthlyUsd;
  writeLines([line]);
  return true;
}

// --- the budget gate ----------------------------------------------------------------

/** Where a key stands against its budget this month. */
export interface BudgetState {
  budget: KeyBudget;
  /** What runs with the key spent since the reset, in USD. */
  spent: number;
  /** `spent / monthly_usd`: 1 is all of it. */
  share: number;
  periodStart: Date;
  resetAt: Date;
}

/** The budget of `print` and the month's spend; undefined when the key has no budget. */
export function budgetState(view: KeyView, print: string, now: Date, spend: (print: string, now: Date, resetDay: number) => number = readMonthSpend): BudgetState | undefined {
  const budget = view.budgets[print];
  if (budget === undefined) return undefined;
  const spent = spend(print, now, budget.reset_day);
  return { budget, spent, share: spent / budget.monthly_usd, periodStart: periodStart(now, budget.reset_day), resetAt: nextReset(now, budget.reset_day) };
}

/**
 * True when the operator let `print` run over its budget in this period: a `key.unblocked`
 * line by the operator comes after BOTH the newest budget block of this period (from
 * `from` on) and the newest `key.budget` line, in ledger order. No budget block in this
 * period means there was nothing to unblock. So a budget changed back and forth, or set
 * to 0 and back, never reads as an unblock: only the operator's own line does.
 */
export function operatorAllowsOverBudget(lines: readonly LedgerLine[], print: string, from: Date): boolean {
  let block = -1;
  let budget = -1;
  let unblock = -1;
  lines.forEach((line, index) => {
    if (str(line, "fingerprint") !== print) return;
    if (line.type === "key.blocked" && str(line, "reason") === "budget" && Date.parse(line.at) >= from.getTime()) block = index;
    if (line.type === "key.budget") budget = index;
    if (line.type === "key.unblocked" && str(line, "by") === "operator") unblock = index;
  });
  return block !== -1 && unblock > block && unblock > budget;
}

// --- the plan login block -----------------------------------------------------------

/** Why the Claude plan login of one host is blocked: usage limit (default) or authentication failure. */
export type PlanBlockReason = "plan-limit" | "auth-failed";

/** The Claude plan login of one host is blocked: plan runs there wait until `until`. */
export interface LoginBlock {
  login: "plan";
  host: string;
  until: string;
  detail: string;
  at: string;
  /** Why it is blocked; lines without `reason` mean `plan-limit`. */
  reason: PlanBlockReason;
}

/**
 * The plan login block of `host` in force at `now`, from the `_global` lines in ledger order:
 * the newest `login.blocked` of that host, unless a later `login.unblocked` of that host ended
 * it or its `until` has passed (the block ends by time; no line is written for that).
 */
export function loginBlockOf(lines: readonly LedgerLine[], host: string, now: Date): LoginBlock | undefined {
  let block: LoginBlock | undefined;
  for (const line of lines) {
    if (line.host !== host || str(line, "login") !== "plan") continue;
    if (line.type === "login.unblocked") block = undefined;
    if (line.type !== "login.blocked") continue;
    const until = str(line, "until");
    if (until === undefined || Number.isNaN(Date.parse(until))) continue;
    const reason: PlanBlockReason = str(line, "reason") === "auth-failed" ? "auth-failed" : "plan-limit";
    block = { login: "plan", host, until, detail: str(line, "detail") ?? "", at: line.at, reason };
  }
  if (block === undefined || Date.parse(block.until) <= now.getTime()) return undefined;
  return block;
}

/** This host's plan login block in force now, read from the `_global` ledger. */
export function readLoginBlock(now: Date = new Date()): LoginBlock | undefined {
  return loginBlockOf(globalLines(), hostId(), now);
}

/**
 * Writes `login.blocked` for this host's plan login, unless a block of the same reason that holds
 * at least as long is in force: one failure, one line, one alert. Returns true when it wrote the line.
 */
export function blockPlanLogin(input: { until: Date; detail: string; now: Date; who: string; reason?: PlanBlockReason }): boolean {
  const reason = input.reason ?? "plan-limit";
  const block = loginBlockOf(globalLines(), hostId(), input.now);
  if (block !== undefined && block.reason === reason && Date.parse(block.until) >= input.until.getTime()) return false;
  const line: LedgerLineInput = { who: input.who, type: "login.blocked", login: "plan", until: input.until.toISOString(), detail: input.detail };
  if (reason !== "plan-limit") line.reason = reason;
  writeLines([line]);
  return true;
}

/** Ends this host's plan login block, as the operator (`darius key unblock plan`). Null when there was none. */
export function unblockPlanLogin(now: Date = new Date()): LoginBlock | null {
  const block = readLoginBlock(now);
  if (block === undefined) return null;
  writeLines([{ who: defaultWho(), type: "login.unblocked", login: "plan", by: "operator" }]);
  return block;
}

// --- words --------------------------------------------------------------------------

/** The words for a block, as people read them. */
export function blockWords(block: KeyBlock): string {
  if (block.reason === "rejected") return "rejected by the provider";
  if (block.reason === "no-credit") return "no credit left";
  return block.until === undefined ? "budget used up" : `budget used up until ${block.until.slice(0, 10)}`;
}

/** The words for a check, as people read them. */
export function checkWords(check: Pick<KeyCheck, "state" | "credit">): string {
  switch (check.state) {
    case "accepted":
      return check.credit === "unknown" ? "accepted, credit unknown" : "accepted";
    case "rejected":
      return "rejected by the provider";
    case "no-credit":
      return "no credit left";
    case "unreachable":
      return "provider not reachable (does not block)";
    default:
      return "not checked yet";
  }
}
