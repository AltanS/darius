/**
 * Non-red started-run notices and live interactive TTY progress for manual
 * `darius run now`, `darius run resume`, `darius run follow-up`, and
 * `darius order --wait` invocations.
 *
 * Non-TTY and `--json` callers write the exact plain `started run <id>` line
 * directly to `process.stderr.write` (never `console.error`, which Bun tints
 * red in terminals) with zero timers so `src/web/action-api.ts` and scripts
 * keep their exact contract.
 *
 * Interactive TTY runs print a positive green `✓` started line, then stream
 * masked tool/gate/log activity lines above a live elapsed-time spinner until
 * the run finishes.
 */

import { existsSync } from "node:fs";
import { basename, join } from "node:path";

import { claudeHarness } from "../harness/claude.ts";
import { readSessionNote } from "../runner/resume.ts";
import { readWatchInfo } from "../surface/watch.ts";
import {
  readNewLines,
  renderGateLine,
  renderTranscriptLine,
  safeText,
  type Tail,
} from "../surface/watch-view.ts";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const DEFAULT_SPINNER_MS = 200;
const DEFAULT_POLL_MS = 750;
const ACTIVITY_MAX_CHARS = 120;
const STATUS_MAX_CHARS = 64;

const ANSI_RESET = "\u001b[0m";
const ANSI_GREEN = "\u001b[32m";
const ANSI_CYAN = "\u001b[36m";
const ANSI_DIM = "\u001b[2m";
const ANSI_CLEAR_LINE = "\r\u001b[2K";

export interface ProgressIo {
  readonly write: (text: string) => void;
  readonly isTty: boolean;
  readonly noColor: boolean;
  readonly columns?: number;
}

export interface StartedLineOptions {
  readonly prefix: string;
  readonly run: string;
  readonly host?: string;
  readonly label?: string;
  readonly isTty: boolean;
  readonly isJson: boolean;
  readonly noColor: boolean;
}

export interface RunProgressOptions {
  readonly prefix: string;
  readonly run: string;
  readonly host?: string;
  readonly label: string;
  readonly runDir: string;
  readonly isJson: boolean;
  readonly io?: ProgressIo;
  readonly now?: () => number;
  readonly spinnerMs?: number;
  readonly pollMs?: number;
}

export interface RunProgressHandle {
  readonly poll: () => void;
  readonly stop: () => void;
}

export interface RunProgressSlot {
  readonly start: (opts: RunProgressOptions) => void;
  readonly stop: () => void;
}

/** Mutable slot that owns at most one active `RunProgressHandle`, cleanly stopping any prior handle. */
export function createRunProgressSlot(): RunProgressSlot {
  let active: RunProgressHandle | null = null;
  return {
    start: (opts: RunProgressOptions) => {
      active?.stop();
      active = startRunProgress(opts);
    },
    stop: () => {
      active?.stop();
      active = null;
    },
  };
}

function defaultProgressIo(): ProgressIo {
  const noColor = process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "";
  const isTty = process.stderr.isTTY === true;
  return {
    write: (text: string) => {
      if (isTty) {
        process.stderr.write(text);
      } else {
        console.error(text.endsWith("\n") ? text.slice(0, -1) : text);
      }
    },
    isTty,
    noColor,
    columns: process.stderr.columns,
  };
}

/** Format elapsed milliseconds as `m:ss` (or `h:mm:ss` past one hour). */
export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const sec = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${String(hours)}:${String(minutes).padStart(2, "0")}:${sec}`;
  }
  return `${String(minutes)}:${sec}`;
}

/**
 * Format the initial started-run notice.
 * Non-TTY and `--json` return the exact machine-readable prefix line;
 * interactive TTY returns a positive green `✓` notice (never red).
 */
export function formatStartedLine(opts: StartedLineOptions): string {
  const hostSuffix = opts.host === undefined ? "" : ` on ${opts.host}`;
  if (!opts.isTty || opts.isJson) {
    return `${opts.prefix}${opts.run}${hostSuffix}`;
  }
  const labelPart = opts.label === undefined || opts.label === "" ? "" : ` (${opts.label})`;
  const mark = opts.noColor ? "✓" : `${ANSI_GREEN}✓${ANSI_RESET}`;
  return `${mark} started run ${opts.run}${labelPart}${hostSuffix}`;
}

function clipSingleLine(text: string, maxChars: number): string {
  const single = text.replaceAll(/\s+/gu, " ").trim();
  if (single.length <= maxChars) return single;
  return `${single.slice(0, Math.max(1, maxChars - 3))}...`;
}

function resolveTranscriptPath(runDir: string): { readonly file: string; readonly offset: number } | null {
  const info = readWatchInfo(runDir);
  if (info?.transcript !== undefined) {
    if (existsSync(info.transcript.file)) {
      return { file: info.transcript.file, offset: info.transcript.offset };
    }
    const id = basename(info.transcript.file, ".jsonl");
    for (const isBox of [false, true]) {
      const candidate = claudeHarness.sessionFile({ workDir: process.cwd(), sessionId: id, isBox });
      if (candidate !== undefined && existsSync(candidate)) {
        return { file: candidate, offset: info.transcript.offset };
      }
    }
  }
  const note = readSessionNote(runDir);
  if (note !== null && note.harness === claudeHarness.id) {
    const file = claudeHarness.sessionFile({ workDir: process.cwd(), sessionId: note.session_id, isBox: false });
    if (file !== undefined && existsSync(file)) {
      return { file, offset: 0 };
    }
  }
  return null;
}

/**
 * Print the started-run notice (without Bun's red `console.error` tint) and,
 * when running interactively in a TTY without `--json`, stream live elapsed
 * progress and masked run activity until `stop()` is called.
 */
export function startRunProgress(opts: RunProgressOptions): RunProgressHandle {
  const io = opts.io ?? defaultProgressIo();
  const now = opts.now ?? (() => Date.now());
  const startedLine = formatStartedLine({
    prefix: opts.prefix,
    run: opts.run,
    host: opts.host,
    label: opts.label,
    isTty: io.isTty,
    isJson: opts.isJson,
    noColor: io.noColor,
  });
  io.write(`${startedLine}\n`);

  if (!io.isTty || opts.isJson) {
    return {
      poll: () => {},
      stop: () => {},
    };
  }

  const startedAtMs = now();
  const logTail: Tail = { file: join(opts.runDir, "run.log"), offset: 0 };
  const gateTail: Tail = { file: join(opts.runDir, "gate.jsonl"), offset: 0 };
  let transcriptTail: Tail | null = null;

  let frameIdx = 0;
  let spinnerDrawn = false;
  let stopped = false;
  let latestStatus = "waiting for agent...";

  const paintColor = (code: string, text: string): string =>
    io.noColor ? text : `${code}${text}${ANSI_RESET}`;

  const clearSpinner = (): void => {
    if (!spinnerDrawn) return;
    io.write(ANSI_CLEAR_LINE);
    spinnerDrawn = false;
  };

  const drawSpinner = (): void => {
    if (stopped) return;
    const frame = SPINNER_FRAMES[frameIdx % SPINNER_FRAMES.length] ?? "⠋";
    frameIdx += 1;
    const elapsed = formatElapsed(now() - startedAtMs);
    const maxCols = Math.max(40, (io.columns ?? 100) - 2);
    const statusChunk = clipSingleLine(latestStatus, STATUS_MAX_CHARS);
    const plainLine = `${frame} running ${opts.label} · ${elapsed} · ${statusChunk}`;
    const trimmed = plainLine.length > maxCols ? `${plainLine.slice(0, maxCols - 3)}...` : plainLine;
    const rendered = io.noColor
      ? trimmed
      : `${paintColor(ANSI_CYAN, frame)} running ${opts.label} ${paintColor(ANSI_DIM, `· ${elapsed} · ${statusChunk}`)}`;
    io.write(`${ANSI_CLEAR_LINE}${rendered}`);
    spinnerDrawn = true;
  };

  const emitActivity = (raw: string): void => {
    const cleanLine = clipSingleLine(raw, ACTIVITY_MAX_CHARS);
    if (cleanLine.length === 0) return;
    latestStatus = cleanLine;
    clearSpinner();
    const elapsed = formatElapsed(now() - startedAtMs);
    const prefix = paintColor(ANSI_DIM, `  ${elapsed}`);
    io.write(`${prefix}  ${cleanLine}\n`);
  };

  const poll = (): void => {
    if (stopped) return;
    let emitted = false;

    if (transcriptTail === null) {
      const found = resolveTranscriptPath(opts.runDir);
      if (found !== null) {
        transcriptTail = { file: found.file, offset: found.offset };
      }
    }

    if (transcriptTail !== null) {
      for (const line of readNewLines(transcriptTail)) {
        for (const rendered of renderTranscriptLine(line)) {
          emitActivity(rendered);
          emitted = true;
        }
      }
    }

    const hasTranscript = transcriptTail !== null;
    for (const line of readNewLines(gateTail)) {
      const rendered = renderGateLine(line, hasTranscript);
      if (rendered !== null) {
        emitActivity(rendered);
        emitted = true;
      }
    }

    for (const line of readNewLines(logTail)) {
      const cleaned = safeText(line, ACTIVITY_MAX_CHARS).trim();
      if (cleaned.length > 0) {
        emitActivity(cleaned);
        emitted = true;
      }
    }

    if (emitted) {
      drawSpinner();
    }
  };

  drawSpinner();

  const spinnerTimer = setInterval(drawSpinner, opts.spinnerMs ?? DEFAULT_SPINNER_MS);
  spinnerTimer.unref();
  const pollTimer = setInterval(poll, opts.pollMs ?? DEFAULT_POLL_MS);
  pollTimer.unref();

  const stop = (): void => {
    if (stopped) return;
    poll();
    stopped = true;
    clearInterval(spinnerTimer);
    clearInterval(pollTimer);
    clearSpinner();
  };

  return { poll, stop };
}
