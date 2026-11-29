/**
 * The viewer of a headless run (0.148.0, `darius run watch <run>`): what the hc terminal next to a
 * watched run shows, and what a person may also run by hand in any terminal. It follows the run
 * until the ledger says it is complete, failed or held, then prints the sign-off banner of
 * `run complete` (src/core/signoff.ts) and ends. It never writes to the store, never reads a
 * tool result, and never forwards input anywhere.
 *
 * SOURCES, in order of value:
 *   (a) the Claude session transcript, when darius knows its path (`transcript` in `watch-run.json`
 *       of the run dir, written by the runner): each assistant text block (clipped to CLIP_TEXT
 *       characters) and each tool call as one line, `tool <name>: <command or input, CLIP_INPUT
 *       characters>`. Entries of any other type, and every tool result, are skipped.
 *   (b) the lines darius itself writes for the run: `run.log` as it is, and the gate log
 *       (`gate.jsonl`): deny and hold decisions always, allow decisions only when there is no
 *       transcript (with one, every allowed call is a tool call line already).
 * Both are polled; a file that does not exist yet is waited for. Every printed line has obvious
 * secrets masked (src/core/mask-secrets.ts): the terminal may be read on a phone.
 *
 * STATUS. `oscReport` is the one small function that builds the OSC 7501 report hc reads
 * (facts in its comment). The loop calls `input.status` at the start and at the end.
 *
 * This module has no store, no process and no clock of its own: the caller (src/cli/run-watch.ts)
 * passes them, so tests drive it with a fixed clock.
 */

import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { join } from "node:path";

import { maskSecrets } from "../core/mask-secrets.ts";
import type { JsonValue } from "../core/model.ts";
import type { ResultSummary } from "../core/result.ts";
import { signoffBanner } from "../core/signoff.ts";
import { clean } from "../tui/text.ts";

/** Longest assistant text block the viewer prints, in characters. */
export const CLIP_TEXT = 600;
/** Longest command or input of a tool call line, in characters. */
export const CLIP_INPUT = 160;
/** How long the viewer waits for the predicted transcript file before it looks for it by session id. */
export const TRANSCRIPT_WAIT_MS = 10_000;
/** How often it looks again after that. */
const LOCATE_EVERY_MS = 5_000;
/** How long after the run's timeout the viewer waits for an end before it stops by itself. */
export const TIMEOUT_GRACE_MS = 2 * 60_000;
/** The one line a person gets when they type into the view. */
export const NO_INPUT_LINE = "This view takes no input. Answer a held run with darius or in the web app.";
/** The most bytes of a growing file one poll reads. A line longer than this is skipped. */
const READ_CAP = 8 * 1024 * 1024;

/** The app word of the OSC 7501 report. Not `claude-code`: the viewer is not Claude Code. */
export const OSC_APP = "darius";

// --- the OSC 7501 report ---------------------------------------------------------------

/** The states hc knows. */
export type OscState = "idle" | "working" | "done" | "blocked" | "error";

/** A field value of the report: `:` and `;` split fields, so they and every control character become a space. */
function oscValue(text: string): string {
  return text.replaceAll(/[:;\p{Cc}]/gu, " ");
}

/**
 * The status report of a terminal: `ESC ] 7501 ; state=<state>:app=<app>[:kind=..][:title=..][:msg=..] BEL`
 * (format from the phone app's maintainer, verified on hc 0.1.14 with `hc get <t> --json`: `status`
 * and `reported` change). `kind` (`question`) goes with `blocked` only. hc 0.1.14 drops the whole
 * report when `title` or `msg` has no space in it, so callers give a value with a space. The
 * terminal's own `title` field does not change on 0.1.14; a newer hc may read it.
 */
export function oscReport(input: { state: OscState; title?: string; msg?: string; kind?: "question" }): string {
  const fields = [`state=${input.state}`, `app=${OSC_APP}`];
  if (input.kind !== undefined && input.state === "blocked") fields.push(`kind=${input.kind}`);
  if (input.title !== undefined) fields.push(`title=${oscValue(input.title)}`);
  if (input.msg !== undefined) fields.push(`msg=${oscValue(input.msg)}`);
  return `\u001b]7501;${fields.join(":")}\u0007`;
}

// --- rendering a transcript ------------------------------------------------------------------

type JsonRecord = { readonly [key: string]: JsonValue };

function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** `text` cut to `max` characters, with `...` when it was cut. */
export function clipText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

/**
 * Text of a transcript, a log, the ledger or the marker made safe to print on a terminal: control
 * characters go first (ESC, BEL, the other C0 controls but newline, DEL, the C1 range and bidi
 * controls: a forged OSC 7501 report or an OSC 52 clipboard write cannot reach the PTY), then secrets
 * are masked, and only then is the text clipped, so a cut cannot split a key the mask would match.
 */
export function safeText(text: string, max: number): string {
  return clipText(maskSecrets(clean(text)), max);
}

/** The text of a tool call's input: its command when it has one, else its JSON, on one line. */
function inputWords(input: JsonValue | undefined): string {
  if (isRecord(input) && isText(input.command)) return input.command.replaceAll(/\s+/gu, " ").trim();
  if (input === undefined) return "";
  return JSON.stringify(input).replaceAll(/\s+/gu, " ").trim();
}

function parseJson(line: string): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(line);
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * The lines to print for one line of the transcript. Only an `assistant` entry prints anything:
 * each text block, and each tool call as `tool <name>: <input>`. A tool result sits in a `user`
 * entry and is never printed, nor is a thinking block. A line that is not JSON prints nothing.
 */
export function renderTranscriptLine(line: string): string[] {
  const entry = parseJson(line);
  if (!isRecord(entry) || entry.type !== "assistant" || !isRecord(entry.message) || !Array.isArray(entry.message.content)) return [];
  const lines: string[] = [];
  for (const block of entry.message.content) {
    if (!isRecord(block)) continue;
    if (block.type === "text" && isText(block.text) && block.text.trim() !== "") lines.push(safeText(block.text.trim(), CLIP_TEXT));
    if (block.type === "tool_use" && isText(block.name)) lines.push(`tool ${safeText(block.name, CLIP_INPUT)}: ${safeText(inputWords(block.input), CLIP_INPUT)}`);
  }
  return lines;
}

// --- tailing a growing file -------------------------------------------------------------------

/** How far into a file the viewer has read. Only whole lines count. */
export interface Tail {
  file: string;
  offset: number;
}

/**
 * The whole lines appended to `tail.file` since its offset; moves the offset past them. A file
 * that does not exist yet gives none, and a file cut shorter starts again from its start. An
 * unfinished last line stays unread until its newline arrives.
 */
export function readNewLines(tail: Tail): string[] {
  if (!existsSync(tail.file)) return [];
  const size = statSync(tail.file).size;
  if (size < tail.offset) tail.offset = 0;
  const length = Math.min(size - tail.offset, READ_CAP);
  if (length <= 0) return [];
  const buffer = Buffer.alloc(length);
  const fd = openSync(tail.file, "r");
  try {
    readSync(fd, buffer, 0, length, tail.offset);
  } finally {
    closeSync(fd);
  }
  const end = buffer.lastIndexOf(0x0a);
  if (end === -1) {
    // A line longer than the cap can never complete in one read: skip it.
    if (length === READ_CAP) tail.offset += length;
    return [];
  }
  tail.offset += end + 1;
  return buffer.subarray(0, end).toString("utf8").split("\n").filter((line) => line.trim() !== "");
}

/** The size of a file now, or 0 when it does not exist: where a viewer of a resumed run starts. */
export function fileSize(file: string): number {
  return existsSync(file) ? statSync(file).size : 0;
}

// --- darius's own lines -----------------------------------------------------------------------

/** One gate decision as a line, or null when the viewer does not print it. `hasTranscript`: an allow is already a tool call line. */
export function renderGateLine(line: string, hasTranscript: boolean): string | null {
  const entry = parseJson(line);
  if (!isRecord(entry) || !isText(entry.verdict) || !isText(entry.tool)) return null;
  if (entry.verdict === "allow" && hasTranscript) return null;
  const detail = isText(entry.verdict) && entry.verdict !== "allow" && isText(entry.reason) ? entry.reason : isText(entry.command) ? entry.command : "";
  return `gate ${safeText(entry.verdict, 20)} ${safeText(entry.tool, CLIP_INPUT)}: ${safeText(detail.replaceAll(/\s+/gu, " ").trim(), CLIP_INPUT)}`;
}

// --- the run, as the ledger shows it ----------------------------------------------------------

/** What the loop needs from the ledger, read fresh each poll. */
export interface RunState {
  phase: "running" | "held" | "closed" | undefined;
  outcome?: string;
  /** The questions of the current hold. `run answer` numbers them from `holdFrom + 1`. */
  questions: string[];
  holdFrom: number;
  /** The `failure` word of a failed run, when darius could tell. */
  failure?: string;
  summary?: ResultSummary;
  /** ISO time of the newest run.started or run.resumed line. */
  startedAt?: string;
  followUpOf?: string;
}

/** The facts the header prints. */
export interface Header {
  project: string;
  ritual: { slug: string; title: string };
  run: string;
  /** `Claude plan login`, `API key <fingerprint>`, or `login not recorded`. */
  login: string;
  startedAt: string | undefined;
}

export type WatchOutcome = "complete" | "failed" | "abandoned" | "held" | "timeout" | "stopped";

export interface WatchInput {
  header: Header;
  /** Reads the ledger's view of the run. May throw; the loop then tries again at the next poll. */
  state(): RunState;
  runDir: string;
  /** The transcript to follow, and where to start in it. Absent: darius's own lines only. */
  transcript?: { file: string; offset: number };
  /** Where to start in `run.log` and the gate log: a resumed launch must not print the earlier launches again. Absent: from the start. */
  offsets?: { log: number; gate: number };
  /**
   * Looks for the transcript elsewhere, by its session id, when the predicted file does not exist
   * after TRANSCRIPT_WAIT_MS (a work dir that is a link, say). Absent: no second look.
   */
  locate?: () => string | undefined;
  /** How long after the ledger shows the end the viewer reads the sources once more, so the session's last lines are not cut. Absent: at once. */
  settleMs?: number;
  /** The run's timeout; the viewer stops at this plus TIMEOUT_GRACE_MS after the run's start. */
  timeoutMs: number;
  pollMs: number;
  /**
   * How long the viewer stays after it sent the status of an end, so an observer of the terminal can
   * read `done`, `blocked` or `error` before the terminal finishes and hc forgets the status.
   * Absent: it leaves at once.
   */
  lingerMs?: number;
  out(text: string): void;
  /** One status report for the terminal (the CLI sends it only when stdout is a TTY). */
  status(report: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  signal: AbortSignal;
}

function whenText(iso: string | undefined): string {
  return iso === undefined ? "not known" : `${iso.slice(0, 16).replace("T", " ")} UTC`;
}

/** The header of the view: who and what is watched. */
export function headerLines(header: Header): string[] {
  return [
    `darius watch: ${header.project}`,
    `ritual: ${header.ritual.title} (${header.ritual.slug})`,
    `run: ${header.run}`,
    `login: ${header.login}`,
    `started: ${whenText(header.startedAt)}`,
    "",
  ];
}

/** The status title of a run: `project / ritual`. */
function reportTitle(header: Header): string {
  return `${header.project} / ${header.ritual.slug}`;
}

/** The lines of the end of a run: the result line, the questions and how to answer, and the banner. */
export function endLines(input: { header: Header; state: RunState; now: Date }): string[] {
  const { header, state } = input;
  const common = { ritual: header.ritual.slug, run: header.run, project: header.project, now: input.now };
  const withStart = header.startedAt === undefined ? common : { ...common, startedAt: header.startedAt };
  const follow = state.followUpOf === undefined ? withStart : { ...withStart, followUpOf: state.followUpOf };
  if (state.phase === "held") {
    const numbered = state.questions.map((question, index) => `  ${String(state.holdFrom + index + 1)}. ${safeText(question, CLIP_TEXT)}`);
    return [
      "",
      `The run is held with ${String(state.questions.length)} question(s):`,
      ...numbered,
      `Answer: darius run answer ${header.run} <n> <text> --project ${header.project}, or in the web app.`,
      signoffBanner({ ...follow, kind: "held", questions: state.questions.length }),
    ];
  }
  const outcome = state.outcome === "failed" || state.outcome === "abandoned" ? state.outcome : "complete";
  const why = state.failure === undefined ? "" : `, ${safeText(state.failure, CLIP_INPUT)}`;
  const summary = state.summary === undefined ? {} : { summary: state.summary };
  return ["", outcome === "complete" ? "The run completed." : `The run ${outcome}${why}.`, signoffBanner({ ...follow, kind: "complete", outcome, ...summary })];
}

function statusFor(outcome: WatchOutcome, header: Header): string {
  const title = reportTitle(header);
  if (outcome === "complete") return oscReport({ state: "done", title, msg: "run complete" });
  if (outcome === "held") return oscReport({ state: "blocked", kind: "question", title, msg: "run held" });
  return oscReport({ state: "error", title, msg: "run failed" });
}

/** A promise that settles when the signal aborts: made once, so a long watch adds no listener per poll. */
function abortion(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** The files the viewer follows. The transcript is absent when darius does not know it. */
interface Tails {
  transcript: Tail | undefined;
  gate: Tail;
  log: Tail;
}

/** Prints what the sources have added since the last poll. `show` cleans every line again on its way out. */
function drain(show: (text: string) => void, tails: Tails): void {
  const hasTranscript = tails.transcript !== undefined;
  if (tails.transcript !== undefined) {
    for (const line of readNewLines(tails.transcript)) for (const text of renderTranscriptLine(line)) show(text);
  }
  for (const line of readNewLines(tails.log)) show(safeText(line, CLIP_TEXT));
  for (const line of readNewLines(tails.gate)) {
    const text = renderGateLine(line, hasTranscript);
    if (text !== null) show(text);
  }
}

function readState(input: WatchInput): RunState | undefined {
  try {
    return input.state();
  } catch {
    // A ledger read can fail while a sync or a writer holds it; the next poll tries again.
    return undefined;
  }
}

function deadlineOf(input: WatchInput, state: RunState | undefined, fallbackStart: number): number {
  const parsed = state?.startedAt === undefined ? Number.NaN : Date.parse(state.startedAt);
  return (Number.isNaN(parsed) ? fallbackStart : parsed) + input.timeoutMs + TIMEOUT_GRACE_MS;
}

/** When the predicted transcript is still missing after TRANSCRIPT_WAIT_MS, follows the file `locate` finds by session id instead. Returns when it looked. */
function relocate(input: WatchInput, tail: Tail | undefined, clock: { started: number; lastLook: number }): number {
  if (tail === undefined || input.locate === undefined || existsSync(tail.file)) return clock.lastLook;
  const now = input.now();
  if (now - clock.started < TRANSCRIPT_WAIT_MS || now - clock.lastLook < LOCATE_EVERY_MS) return clock.lastLook;
  const found = input.locate();
  if (found !== undefined && found !== tail.file) {
    tail.file = found;
    tail.offset = 0;
  }
  return now;
}

/**
 * Follows the run until the ledger shows it complete, failed or held (it prints the end and returns
 * that outcome), until the run's timeout plus TIMEOUT_GRACE_MS (one line, `timeout`), or until the
 * signal aborts (quiet, `stopped`). Never throws for a missing file or a ledger it cannot read.
 *
 * Every line the viewer prints goes through `clean` (src/tui/text.ts): no control byte of a
 * transcript, a log, the ledger or the marker reaches the terminal. Only the viewer's own OSC 7501
 * report (`input.status`) bypasses it.
 */
export async function watchRun(input: WatchInput): Promise<WatchOutcome> {
  const started = input.now();
  const show = (text: string): void => {
    input.out(clean(text));
  };
  for (const line of headerLines(input.header)) show(line);
  input.status(oscReport({ state: "working", title: reportTitle(input.header), msg: "run working" }));
  const tails: Tails = {
    transcript: input.transcript === undefined ? undefined : { file: input.transcript.file, offset: input.transcript.offset },
    gate: { file: join(input.runDir, "gate.jsonl"), offset: input.offsets?.gate ?? 0 },
    log: { file: join(input.runDir, "run.log"), offset: input.offsets?.log ?? 0 },
  };
  const clock = { started, lastLook: Number.NEGATIVE_INFINITY };
  const aborted = abortion(input.signal);
  while (!input.signal.aborted) {
    clock.lastLook = relocate(input, tails.transcript, clock);
    drain(show, tails);
    const state = readState(input);
    if (state?.phase === "held" || state?.phase === "closed") {
      // The session's last lines may still be on their way to the files.
      if ((input.settleMs ?? 0) > 0) await Promise.race([input.sleep(input.settleMs ?? 0), aborted]);
      if (input.signal.aborted) return "stopped";
      drain(show, tails);
      const outcome: WatchOutcome = state.phase === "held" ? "held" : toOutcome(state.outcome);
      for (const line of endLines({ header: input.header, state, now: new Date(input.now()) })) show(line);
      input.status(statusFor(outcome, input.header));
      if ((input.lingerMs ?? 0) > 0) await Promise.race([input.sleep(input.lingerMs ?? 0), aborted]);
      return outcome;
    }
    if (input.now() > deadlineOf(input, state, started)) {
      show("The run's timeout plus 2 minutes has passed and the ledger shows no end. This view stops.");
      return "timeout";
    }
    await Promise.race([input.sleep(input.pollMs), aborted]);
  }
  return "stopped";
}

function toOutcome(outcome: string | undefined): WatchOutcome {
  if (outcome === "failed" || outcome === "abandoned") return outcome;
  return "complete";
}
