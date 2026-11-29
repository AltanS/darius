/**
 * The pieces of the hc client that the hc surface (src/surface/hc.ts) and the watch viewer's
 * terminal (src/surface/watch.ts) share (0.148.0): the target, one JSON-RPC call over
 * `hc connect`, the availability check, one terminal's snapshot, and the removal of the
 * terminals a run dir records. Moved from hc.ts as they were, so the hc surface behaves as
 * before. The facts about `hc connect` are in the header of hc.ts.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { JsonValue } from "../core/model.ts";
import { errorMessage } from "../runtime.ts";

/** The label that names the run on its terminal; cleanup removes only a terminal that carries it. */
export const RUN_LABEL = "darius_run";
/** darius's kill timeout for one hc call that passes hc no timeout. Every call answers in milliseconds. */
const CALL_KILL_MS = 60_000;
/** Added to any timeout darius passes to hc, so darius never kills a call that is about to answer. */
export const CALL_MARGIN_MS = 30_000;
/** How long the synchronous availability check (`darius doctor`) waits for the core. */
const SYNC_CHECK_MS = 5_000;

/** The hc executable and optional isolated session: `$DARIUS_HC`, `$DARIUS_HC_SESSION`. */
export interface HcTarget {
  bin: string;
  session?: string;
}

export function hcTarget(): HcTarget {
  const target: HcTarget = { bin: process.env.DARIUS_HC ?? "hc" };
  const session = process.env.DARIUS_HC_SESSION;
  if (session !== undefined && session !== "") target.session = session;
  return target;
}

export type JsonRecord = { readonly [key: string]: JsonValue };

export function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number";
}

export function parseJson(text: string): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(text.trim());
    return parsed;
  } catch {
    return undefined;
  }
}

/** One answer of the core: its result, or why there is none (hc's error kind and message, or why hc gave no answer). */
export type Reply = { result: JsonRecord } | { failure: string; kind?: string; isSpawn?: true };

/** The first line of `hc connect`'s stdout as one answer. */
export function readReply(stdout: string, code: number | null): Reply {
  const line = stdout.split("\n").find((entry) => entry.trim() !== "");
  const parsed = line === undefined ? undefined : parseJson(line);
  if (!isRecord(parsed)) return { failure: `hc exited ${String(code)} with no answer` };
  if (isRecord(parsed.result)) return { result: parsed.result };
  const error = parsed.error;
  if (!isRecord(error)) return { failure: `hc answered without a result: ${line?.slice(0, 200) ?? ""}` };
  const data = error.data;
  const kind = isRecord(data) && isText(data.kind) ? data.kind : undefined;
  const message = isText(error.message) ? error.message : "";
  return kind === undefined ? { failure: message } : { failure: `${kind}: ${message}`, kind };
}

/** One JSON-RPC call over `hc connect`. Never throws; darius kills the call after `killMs`. */
export function rpc(target: HcTarget, call: { method: string; params: JsonRecord; killMs?: number }): Promise<Reply> {
  const env = target.session === undefined ? process.env : { ...process.env, HC_SESSION: target.session };
  const child = spawn(target.bin, ["connect"], { env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  const timer = setTimeout(() => child.kill("SIGKILL"), call.killMs ?? CALL_KILL_MS);
  // "close" does not always follow an "error" for a process that never started.
  const failedToStart = new Promise<Reply>((resolve) => {
    child.on("error", (cause) => {
      if (child.pid === undefined) resolve({ failure: errorMessage(cause), isSpawn: true });
    });
  });
  const closed = new Promise<Reply>((resolve) => {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.resume();
    child.on("close", (code) => resolve(readReply(stdout, code)));
  });
  child.stdin.on("error", () => {
    // A program that never started has no stdin to write to; failedToStart answers.
  });
  child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: call.method, params: call.params })}\n`);
  return Promise.race([closed, failedToStart]).finally(() => clearTimeout(timer));
}

/** `.result` of a call that succeeded. Throws with hc's own error otherwise. */
export async function callHc(target: HcTarget, call: { method: string; params: JsonRecord; killMs?: number }): Promise<JsonRecord> {
  const reply = await rpc(target, call);
  if ("failure" in reply) throw new Error(`hc ${call.method}: ${reply.failure}`);
  return reply.result;
}

// --- availability ------------------------------------------------------------------

function unavailableWords(reply: Reply): string | null {
  if (!("failure" in reply)) return null;
  if (reply.isSpawn === true) return `hc is not installed here (${reply.failure})`;
  return `the hc core does not answer (${reply.failure})`;
}

/** null when an hc core answers (`hc connect` starts one when none runs), else why not. Never throws. */
export async function hcUnavailable(target: HcTarget = hcTarget()): Promise<string | null> {
  return unavailableWords(await rpc(target, { method: "server.status", params: {} }));
}

/** The same check without an event loop, for `darius doctor`, which runs in an exit hook. Never throws. */
export function hcUnavailableSync(target: HcTarget = hcTarget()): string | null {
  const env = target.session === undefined ? process.env : { ...process.env, HC_SESSION: target.session };
  const request = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server.status", params: {} })}\n`;
  const ran = spawnSync(target.bin, ["connect"], { env, input: request, encoding: "utf8", timeout: SYNC_CHECK_MS, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "ignore"], maxBuffer: 64 * 1024 });
  if (ran.error !== undefined) {
    const isMissing = "code" in ran.error && ran.error.code === "ENOENT";
    return unavailableWords(isMissing ? { failure: errorMessage(ran.error), isSpawn: true } : { failure: errorMessage(ran.error) });
  }
  return unavailableWords(readReply(ran.stdout, ran.status));
}

// --- one terminal --------------------------------------------------------------------

/** What hc shows of one terminal. `gone` is a terminal hc does not know; `unknown` an hc that did not answer. */
export interface Snapshot {
  state: "live" | "finished" | "gone" | "unknown";
  /** The program's OSC 7501 word, or null. */
  status: string | null;
  reported: boolean;
  pid: number | null;
  argv: string[];
  foreground?: { pid: number; name: string };
  labels: { [key: string]: string };
}

export function textList(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((entry) => isText(entry)) : [];
}

function toSnapshot(terminal: JsonRecord): Snapshot {
  const { status, foreground, labels } = terminal;
  const snapshot: Snapshot = {
    state: terminal.state === "live" ? "live" : "finished",
    status: isRecord(status) && isText(status.state) ? status.state : null,
    reported: terminal.reported === true,
    pid: isNumber(terminal.pid) ? terminal.pid : null,
    argv: textList(terminal.argv),
    labels: {},
  };
  if (isRecord(foreground) && isNumber(foreground.pid) && isText(foreground.name)) snapshot.foreground = { pid: foreground.pid, name: foreground.name };
  if (isRecord(labels)) for (const [key, value] of Object.entries(labels)) if (isText(value)) snapshot.labels[key] = value;
  return snapshot;
}

export async function snapshotOf(target: HcTarget, address: string): Promise<Snapshot> {
  const reply = await rpc(target, { method: "terminal.get", params: { terminal: address } });
  if ("result" in reply) return toSnapshot(reply.result);
  return { state: reply.kind === "not_found" ? "gone" : "unknown", status: null, reported: false, pid: null, argv: [], labels: {} };
}

export async function killTerminal(target: HcTarget, address: string): Promise<void> {
  await rpc(target, { method: "terminal.kill", params: { terminal: address } });
}

// --- the terminals a run dir records -----------------------------------------------

/** The terminal addresses the record `file` (`hc.json`, `watch.json`) in `runDir` names, oldest first. Empty when there is none. */
export function recordedTerminalsIn(runDir: string, file: string): string[] {
  const path = join(runDir, file);
  if (!existsSync(path)) return [];
  const parsed = parseJson(readFileSync(path, "utf8"));
  return isRecord(parsed) ? textList(parsed.terminals) : [];
}

/**
 * Removes the terminals the record `file` of one run dir names: kill when live, then rm. Only a
 * terminal that carries the run's label: an address belongs to one core, and a new core can give
 * it to someone else's terminal. Best effort.
 */
export async function removeRecordedTerminals(target: HcTarget, input: { runDir: string; file: string }): Promise<number> {
  const run = basename(input.runDir);
  let removed = 0;
  for (const address of recordedTerminalsIn(input.runDir, input.file)) {
    const snap = await snapshotOf(target, address);
    if (snap.labels[RUN_LABEL] !== run) continue;
    if (snap.state === "live") await killTerminal(target, address);
    const reply = await rpc(target, { method: "terminal.rm", params: { terminal: address } });
    if ("result" in reply) removed += 1;
  }
  return removed;
}
