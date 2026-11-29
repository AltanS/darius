/**
 * The append-only ledger (docs/plan-tonight.md, "Ledger line"; docs/concept.md,
 * "Write path" and "Conflict rules").
 *
 * Each host appends to its own `ledger/<host>/open.jsonl` under the project
 * lock. Sync closes that file into an immutable `<ulid>.jsonl` chunk and
 * writes chunks pulled from other hosts under `ledger/<their host>/`. Reads
 * take the union of every host dir, open and closed files alike, dedupe by
 * `id` and sort by `id`. Lines never conflict: two hosts never write the same
 * file.
 *
 * Helpers beyond the module contract, for sync (T5), import (T7) and the
 * commands:
 *
 *   hostId(): string
 *       `host` from config.toml when one exists, else the short hostname.
 *   defaultWho(): string
 *       $USER, else the OS user name.
 *   appendLines(project: Project, lines: readonly LedgerLineInput[]): LedgerLine[]
 *       Many lines under one lock acquisition (import).
 *   parseLedgerText(text: string, source: string): LedgerLine[]
 *       Validates chunk text; throws naming `source:line` on a bad line.
 *   closeOpenChunk(project: Project): string | null
 *       Renames this host's open.jsonl to `<ulid>.jsonl` and returns that
 *       file name, or null when there is nothing to close.
 *   listChunks(project: Project): LedgerChunk[]
 *       Every closed chunk, all hosts, sorted by host then name.
 *   readHostLines(project: Project, host: string): LedgerLine[]
 *       The lines of one host dir, for sync's `host.version` rule.
 *   writeRemoteChunk(project: Project, chunk: RemoteChunk): "written" | "exists"
 *       Stores a pulled chunk under `ledger/<chunk.host>/<chunk.name>`.
 *       Validates every line first. Identical content already there is
 *       "exists"; different content under the same name throws.
 *
 * `LedgerLineInput.at` backdates a line (import). The line's id then encodes
 * that time, so the "id time equals at" rule holds for every line.
 */

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";

import { loadConfig } from "./config.ts";
import type { JsonValue, LedgerLine } from "./model.ts";
import { configDir } from "./paths.ts";
import type { Project } from "./store.ts";
import { ulid, ulidTime } from "./ulid.ts";

/**
 * What a caller hands to `appendLine`. The contract spells this
 * `Omit<LedgerLine, "v" | "id" | "at" | "host" | "project">`, but `Omit`
 * over an interface with an index signature drops every named field (keyof
 * is just `string`), which would leave `who` and `type` optional and untyped.
 * This is the same set of fields, spelled out. `at` is optional: set it only
 * to backdate a line.
 */
export interface LedgerLineInput {
  who: string;
  type: string;
  item?: string;
  at?: string;
  [k: string]: JsonValue | undefined;
}

export interface LedgerChunk {
  readonly host: string;
  readonly name: string;
  readonly path: string;
}

export interface RemoteChunk {
  readonly host: string;
  readonly name: string;
  readonly text: string;
}

type JsonObject = { readonly [key: string]: JsonValue };

const OPEN_FILE = "open.jsonl";
const CHUNK_FILE = /^[0-9A-HJKMNP-TV-Z]{26}\.jsonl$/u;
const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/u;
const HOST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u;
const RESERVED_KEYS = new Set(["v", "id", "host", "project"]);

// --- host and who -------------------------------------------------------------

function shortHostname(): string {
  const name = hostname();
  const first = name.split(".")[0];
  return first !== undefined && first !== "" ? first : name;
}

/** True when `host` can be a host id: it names a ledger directory, so it is one path segment of letters, digits, `.`, `_` and `-`. */
export function isHostId(host: string): boolean {
  return HOST_PATTERN.test(host);
}

function assertHost(host: string, where: string): void {
  if (!isHostId(host)) {
    throw new Error(`${where}: host id '${host}' cannot name a ledger directory`);
  }
}

let cachedHost: { readonly configDir: string; readonly host: string } | null = null;

/** `host` from config.toml when the file exists, else the short hostname. Cached per config dir. */
export function hostId(): string {
  const dir = configDir();
  if (cachedHost?.configDir === dir) return cachedHost.host;
  const hasConfig = existsSync(join(dir, "config.toml"));
  const host = hasConfig ? loadConfig().host : shortHostname();
  assertHost(host, hasConfig ? join(dir, "config.toml") : "hostname");
  cachedHost = { configDir: dir, host };
  return host;
}

/** Who a line is attributed to when the caller does not say: $DARIUS_WHO (set by the runner), else $USER, else the OS user. */
export function defaultWho(): string {
  const explicit = process.env.DARIUS_WHO;
  if (explicit !== undefined && explicit !== "") return explicit;
  const fromEnv = process.env.USER;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  return userInfo().username;
}

// --- append ------------------------------------------------------------------

function lineTime(at: string | undefined): number {
  if (at === undefined) return Date.now();
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) throw new Error(`ledger line 'at' is not a date: '${at}'`);
  return ms;
}

function buildLine(project: Project, input: LedgerLineInput): LedgerLine {
  if (input.who === "") throw new Error("ledger line needs a non-empty 'who'");
  if (input.type === "") throw new Error("ledger line needs a non-empty 'type'");
  const ms = lineTime(input.at);
  const line: LedgerLine = {
    v: 1,
    id: ulid(ms),
    at: new Date(ms).toISOString(),
    host: hostId(),
    who: input.who,
    project: project.name,
    type: input.type,
  };
  if (input.item !== undefined) line.item = input.item;
  for (const [key, value] of Object.entries(input)) {
    if (RESERVED_KEYS.has(key)) throw new Error(`ledger line payload may not set '${key}'`);
    if (key === "who" || key === "type" || key === "item" || key === "at") continue;
    if (value !== undefined) line[key] = value;
  }
  return line;
}

/** Appends `inputs` to this host's open.jsonl under one lock acquisition. */
export function appendLines(project: Project, inputs: readonly LedgerLineInput[]): LedgerLine[] {
  return project.withLock(() => {
    const lines = inputs.map((input) => buildLine(project, input));
    if (lines.length === 0) return lines;
    const dir = join(project.root, "ledger", hostId());
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, OPEN_FILE), lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    return lines;
  });
}

/** Appends one line, filling v, id, at, host and project. Returns the line as written. */
export function appendLine(project: Project, line: LedgerLineInput): LedgerLine {
  const [written] = appendLines(project, [line]);
  if (written === undefined) throw new Error("appendLine wrote nothing");
  return written;
}

// --- read --------------------------------------------------------------------

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonString(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function requireText(object: JsonObject, key: string, where: string): string {
  const value = object[key];
  if (!isJsonString(value) || value === "") throw new Error(`${where}: '${key}' must be a non-empty string`);
  return value;
}

function decodeLine(value: JsonValue, where: string): LedgerLine {
  if (!isJsonObject(value)) throw new Error(`${where}: a ledger line must be a JSON object`);
  if (value.v !== 1) throw new Error(`${where}: unsupported ledger version ${JSON.stringify(value.v)}`);
  const id = requireText(value, "id", where);
  const at = requireText(value, "at", where);
  if (!ULID_PATTERN.test(id)) throw new Error(`${where}: '${id}' is not a ULID`);
  if (ulidTime(id) !== Date.parse(at)) throw new Error(`${where}: id time does not match at ${at}`);
  if (value.item !== undefined && !isJsonString(value.item)) throw new Error(`${where}: 'item' must be a string`);
  return {
    ...value,
    v: 1,
    id,
    at,
    host: requireText(value, "host", where),
    who: requireText(value, "who", where),
    project: requireText(value, "project", where),
    type: requireText(value, "type", where),
  };
}

/** Parses JSONL text into validated ledger lines. Throws naming `source:line` on a bad line. */
export function parseLedgerText(text: string, source: string): LedgerLine[] {
  const lines: LedgerLine[] = [];
  const rows = text.split("\n");
  for (const [index, row] of rows.entries()) {
    if (row.trim() === "") continue;
    const where = `${source}:${index + 1}`;
    let parsed: JsonValue;
    try {
      parsed = JSON.parse(row);
    } catch (cause) {
      throw new Error(`${where}: not valid JSON`, { cause });
    }
    lines.push(decodeLine(parsed, where));
  }
  return lines;
}

function ledgerRoot(project: Project): string {
  return join(project.root, "ledger");
}

function hostDirs(project: Project): string[] {
  const root = ledgerRoot(project);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted();
}

function ledgerFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => name === OPEN_FILE || CHUNK_FILE.test(name))
    .toSorted();
}

/** Every ledger file of a project, host dir by host dir, each in name order. */
function ledgerPaths(project: Project): string[] {
  return hostDirs(project).flatMap((host) => {
    const dir = join(ledgerRoot(project), host);
    return ledgerFiles(dir).map((file) => join(dir, file));
  });
}

let ledgerCacheOn = false;
const ledgerCache = new Map<string, { readonly signature: string; readonly lines: readonly LedgerLine[] }>();

/**
 * Turns the ledger read cache on or off, and forgets what it holds (0.141.4). `darius serve`
 * turns it on while it listens: every page reads every ledger several times, and the biggest
 * stores parse in hundreds of milliseconds. The CLI and the tests leave it off.
 */
export function useLedgerCache(on: boolean): void {
  ledgerCacheOn = on;
  ledgerCache.clear();
}

/** Forgets the cached ledgers: the next read parses the files again. */
export function clearLedgerCache(): void {
  ledgerCache.clear();
}

/**
 * What the files of a ledger are now: every file name, and the inode, size and change times of
 * each host dir and each `open.jsonl`. Closed chunks are immutable and only ever appear by a
 * rename into their dir, which changes the name list and the dir's times; an append changes the
 * open file's size. So equal signatures mean equal lines, without a stat per chunk (a big
 * project has thousands).
 */
function ledgerSignature(paths: readonly string[]): string | null {
  const parts: string[] = [...paths];
  const dirs = new Set(paths.map((path) => dirname(path)));
  const watched = [...dirs, ...paths.filter((path) => basename(path) === OPEN_FILE)];
  for (const path of watched) {
    try {
      const stat = statSync(path, { bigint: true });
      parts.push(`${path}\u0000${String(stat.ino)}\u0000${String(stat.size)}\u0000${String(stat.mtimeNs)}\u0000${String(stat.ctimeNs)}`);
    } catch {
      // A file that went away between the listing and the stat: read without the cache.
      return null;
    }
  }
  return parts.join("\n");
}

/**
 * A cheap stamp of the project's ledger files (0.151.0): equal stamps mean equal lines. null when
 * a file went away during the look; read the ledger then. The headless surface uses it to read a
 * run's phase every 2 s without parsing the ledger each time.
 */
export function ledgerStamp(project: Project): string | null {
  return ledgerSignature(ledgerPaths(project));
}

/**
 * Every line from every host dir, open and closed chunks, deduped by id, sorted by id. With the
 * cache on, a ledger whose files did not change since the last read comes from memory, as a new
 * array of the same line objects.
 */
export function readLedger(project: Project): LedgerLine[] {
  return [...readLedgerShared(project)];
}

/**
 * `readLedger` without the copy, for readers that only read. With the cache on, the same array
 * comes back until the ledger changes, so a reader may key a memo of what it derives on it
 * (a WeakMap): a changed ledger is a new array. With the cache off every call parses again.
 */
export function readLedgerShared(project: Project): readonly LedgerLine[] {
  return readSnapshot(() => {
    const paths = ledgerPaths(project);
    if (!ledgerCacheOn) return parseLedgerFiles(paths);
    const key = ledgerRoot(project);
    const signature = ledgerSignature(paths);
    const cached = ledgerCache.get(key);
    if (signature !== null && cached?.signature === signature) return cached.lines;
    // A read that throws never reaches the store below: a retry never caches a half-read result.
    const lines = parseLedgerFiles(paths);
    if (signature === null) ledgerCache.delete(key);
    else ledgerCache.set(key, { signature, lines });
    return lines;
  });
}

const READ_ATTEMPTS = 3;
let afterListing: ((paths: readonly string[]) => void) | null = null;

/**
 * Test seam: runs `hook` after a reader listed the ledger files and before it reads the first one,
 * once per attempt. This is the window in which another process renames `open.jsonl`.
 */
export function onLedgerListed(hook: ((paths: readonly string[]) => void) | null): void {
  afterListing = hook;
}

function missingFile(error: Error): boolean {
  return "code" in error && error.code === "ENOENT";
}

/**
 * Runs a read that lists the ledger files and then reads them. Another process may rename the
 * open file to a chunk between the two steps (`closeOpenChunk`), so a file that is gone (ENOENT)
 * is not an error yet: the whole read, listing included, starts again, at most three attempts in
 * total. The lines of the vanished file are in a file the new listing has. Any other error throws at once.
 * A file that stays gone for all three attempts throws the first ENOENT.
 */
function readSnapshot<T>(read: () => T): T {
  let first: Error | null = null;
  for (let attempt = 1; attempt < READ_ATTEMPTS; attempt += 1) {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof Error) || !missingFile(error)) throw error;
      first ??= error;
    }
  }
  try {
    return read();
  } catch (error) {
    if (!(error instanceof Error) || !missingFile(error)) throw error;
    throw first ?? error;
  }
}

/** The one place that reads listed ledger files: each file's lines, in the order of `paths`. */
function readListedFiles(paths: readonly string[]): { readonly path: string; readonly lines: LedgerLine[] }[] {
  afterListing?.(paths);
  return paths.map((path) => ({ path, lines: parseLedgerText(readFileSync(path, "utf8"), path) }));
}

function parseLedgerFiles(paths: readonly string[]): LedgerLine[] {
  const byId = new Map<string, { readonly line: LedgerLine; readonly text: string; readonly where: string }>();
  for (const { path, lines } of readListedFiles(paths)) {
    for (const line of lines) {
      const text = JSON.stringify(line);
      const seen = byId.get(line.id);
      if (seen === undefined) {
        byId.set(line.id, { line, text, where: path });
        continue;
      }
      if (seen.text !== text) {
        throw new Error(`${path}: line ${line.id} differs from the line with the same id in ${seen.where}`);
      }
    }
  }
  return [...byId.values()].map((entry) => entry.line).toSorted(compareById);
}

/**
 * The lines in one host's dir, open file and closed chunks, unsorted and not
 * deduped. Cheaper than `readLedger` when only that host's own lines matter
 * (sync's `host.version` rule): a host's lines live in its own dir only.
 */
export function readHostLines(project: Project, host: string): LedgerLine[] {
  assertHost(host, "readHostLines");
  const dir = join(ledgerRoot(project), host);
  return readSnapshot(() => {
    if (!existsSync(dir)) return [];
    return readListedFiles(ledgerFiles(dir).map((file) => join(dir, file))).flatMap((entry) => entry.lines);
  });
}

function compareById(a: LedgerLine, b: LedgerLine): number {
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** The lines about one item, e.g. "ritual/heartbeat", in ledger order. */
export function linesFor(ledger: LedgerLine[], item: string): LedgerLine[] {
  return ledger.filter((line) => line.item === item);
}

/** The lines of each value of one text field (`item`, `run`), in ledger order: one pass, where a filter per value reads the whole ledger each time. */
export function linesBy(ledger: readonly LedgerLine[], field: "item" | "run"): Map<string, LedgerLine[]> {
  const groups = new Map<string, LedgerLine[]>();
  for (const line of ledger) {
    const value = line[field];
    if (!isJsonString(value)) continue;
    const lines = groups.get(value) ?? [];
    if (lines.length === 0) groups.set(value, lines);
    lines.push(line);
  }
  return groups;
}

// --- chunks, for sync --------------------------------------------------------

/**
 * Renames this host's open.jsonl to `<ulid>.jsonl` under the project lock and
 * returns the new file name. Null when there is no open file; an empty one
 * is deleted.
 */
export function closeOpenChunk(project: Project): string | null {
  return project.withLock(() => {
    const dir = join(ledgerRoot(project), hostId());
    const open = join(dir, OPEN_FILE);
    const stats = statSync(open, { throwIfNoEntry: false });
    if (stats === undefined) return null;
    if (stats.size === 0) {
      unlinkSync(open);
      return null;
    }
    const name = `${ulid()}.jsonl`;
    renameSync(open, join(dir, name));
    return name;
  });
}

/** Every closed chunk on disk, all hosts, sorted by host then name. */
export function listChunks(project: Project): LedgerChunk[] {
  const chunks: LedgerChunk[] = [];
  for (const host of hostDirs(project)) {
    const dir = join(ledgerRoot(project), host);
    for (const name of ledgerFiles(dir)) {
      if (name === OPEN_FILE) continue;
      chunks.push({ host, name, path: join(dir, name) });
    }
  }
  return chunks;
}

/**
 * Stores a chunk pulled from the bucket under `ledger/<host>/<name>`. Every
 * line is validated before anything is written. Returns "exists" when the
 * same content is already there; throws when different content is.
 */
export function writeRemoteChunk(project: Project, chunk: RemoteChunk): "written" | "exists" {
  assertHost(chunk.host, "remote chunk");
  if (!CHUNK_FILE.test(chunk.name)) throw new Error(`remote chunk name '${chunk.name}' is not <ulid>.jsonl`);
  const dir = join(ledgerRoot(project), chunk.host);
  const path = join(dir, chunk.name);
  parseLedgerText(chunk.text, path);
  return project.withLock(() => {
    if (existsSync(path)) {
      if (readFileSync(path, "utf8") === chunk.text) return "exists";
      throw new Error(`${path}: already exists with different content`);
    }
    mkdirSync(dir, { recursive: true });
    const temp = `${path}.tmp-${process.pid}`;
    writeFileSync(temp, chunk.text);
    renameSync(temp, path);
    return "written";
  });
}
