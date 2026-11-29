/**
 * The headless surface: the harness as a background child process
 * (docs/concept.md, "Harnesses, profiles and surfaces" > "Surfaces"). It runs
 * in its own process group. Nothing here knows which harness it runs.
 *
 * A masked launch (src/core/sandbox.ts) puts bwrap in front, and the box
 * (0.120.0) puts bwrap in front with `--new-session` and its own pid
 * namespace. An exit code passes through bwrap; a harness killed by a signal
 * reads as exit 128 + the signal.
 *
 * THE STOP (0.151.0). One function ends a launch, at the run timeout and at the
 * end of the session (below). (a) It takes the launch's process tree from /proc
 * (src/surface/process-tree.ts). (b) It sends SIGTERM to the harness process
 * itself: the child in the off form, else the first processes behind the
 * sandbox prefix whose `comm` is not a wrapper (bwrap, or the prefix's own
 * program). In the box that is `darius box enter`, which passes the signal to
 * the harness and its exit code back. (c) It waits up to TERM_FIRST_MS for the
 * child to exit. (d) Then the group gets SIGTERM, and SIGKILL KILL_GRACE_MS
 * later, as before 0.151.0. (e) Last, every process of the tree from (a) that
 * is still alive with the same start time gets SIGKILL: a background command
 * runs in its own process group, and in the mask it would outlive the group
 * signal. With no /proc, or no process behind the prefix, (b) and (c) are
 * skipped. Before 0.151.0 the group got the SIGTERM first: bwrap died of it,
 * and the harness got SIGKILL with no grace, so it saved nothing.
 *
 * STDOUT (0.151.0). The harness streams one event per line, and the stream
 * repeats the transcript, so it can be many megabytes. darius never holds it:
 * each line goes to the harness adapter's reader as it arrives, and only a
 * tail of the last lines stays (`stdout`, at most STDOUT_TAIL characters). A
 * line longer than LINE_CAP is not handed on; its end goes to the tail. A line
 * the reader says ends a turn (`endsTurn`, from its first characters) may grow
 * to TURN_LINE_CAP; one that grows past even that still counts as a turn end,
 * and the reader hears that it missed it (`missed`).
 *
 * THE END OF THE SESSION (0.151.0). A session can stay alive after its run
 * ended in the ledger: a background command keeps it, and it wakes up when the
 * command ends. With `sessionEnd`, darius reads the run's phase at most every
 * `checkMs` and at each turn end. Once the phase is not `running` (closed or
 * held) and a turn ended after darius saw that, no turn is in flight: darius
 * waits `graceMs` for the process to exit by itself, then stops it as above.
 * When no turn ends within `waitMs` of the phase change, it stops it anyway,
 * and the result says `isPartial`: a turn may have been in flight, and its cost
 * is then missing.
 */

import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { basename, delimiter, join } from "node:path";

import { errorMessage } from "../runtime.ts";
import { behindWrappers, processTree, signalMark, type ProcessMark } from "./process-tree.ts";

/** The environment handed to the harness child: every variable a plain string. */
export interface ChildEnv {
  [name: string]: string;
}

export interface LaunchPlan {
  bin: string;
  argv: string[];
  cwd: string;
  env: ChildEnv;
  timeoutMs: number;
  /** The argv of the sandbox to run the harness in (src/core/sandbox.ts), when it is masked. */
  sandbox?: readonly string[] | undefined;
  /** What the child reads on stdin, then end of file; absent: no stdin. A boxed key run's secret hand-over. */
  stdin?: string | undefined;
  /** Gets each line of stdout as it arrives (the harness adapter's OutputReader); absent: lines only go to the tail. */
  reader?: LineReader | undefined;
  /** Stops the session once its run has ended (module header); absent: the harness runs to exit or timeout. */
  sessionEnd?: SessionEnd | undefined;
}

/** What the surface asks of the harness adapter about stdout (OutputReader in src/harness/contract.ts). */
export interface LineReader {
  /** Reads one line, without its newline; true when it ended a turn. */
  line(text: string): boolean;
  /** True when a line that starts with `head` (its first TURN_HEAD characters) would end a turn. */
  endsTurn(head: string): boolean;
  /** A line that `endsTurn` named grew past TURN_LINE_CAP and was not read. */
  missed(): void;
}

/** When darius stops a session whose run has ended (module header). */
export interface SessionEnd {
  /** The run's phase in the ledger. Called at most every `checkMs`, and at each turn end. */
  phase(): "running" | "held" | "closed";
  /** How long a session gets to exit by itself after a turn ended past the run's end. */
  graceMs: number;
  /** How long darius waits for a turn to end once the run has ended. */
  waitMs: number;
  /** How often darius reads the phase. */
  checkMs: number;
}

export interface LaunchResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  durationMs: number;
  /** The tail of stdout: the last lines, at most STDOUT_TAIL characters (0.151.0; before, the first megabyte). */
  stdout: string;
  stderrTail: string;
  spawnError?: string;
  /** The herdr surface could not prove the box (0.120.0): the tab was closed. Why. */
  boxBroken?: string;
  /** darius stopped the session because its run had ended (0.151.0): not a failure, and never with `timedOut`. */
  stopped?: "after-run-end";
  /** The stop came with no turn end after the run ended: a turn may have been in flight, so the cost may be too low. */
  isPartial?: boolean;
}

const KILL_GRACE_MS = 5_000;
/** How long the harness gets to exit after its own SIGTERM, before the group gets one (module header). */
const TERM_FIRST_MS = 3_000;
const GROUP_POLL_MS = 100;
/** The longest line handed to the reader: a result event is far smaller, a repeated transcript line can be larger. */
export const LINE_CAP = 1_048_576;
/** The longest line that ends a turn: such a line carries the session's figures, so it gets more room. */
export const TURN_LINE_CAP = 32 * 1_048_576;
/** How many characters of a line `endsTurn` sees. */
const TURN_HEAD = 64;
/** How much of the end of stdout a launch keeps, for the failure blob and the login check. */
export const STDOUT_TAIL = 16_384;
const STDERR_TAIL = 8_192;
/** How much of the end of a line over LINE_CAP the tail keeps. */
const CUT_LINE_KEPT = STDOUT_TAIL / 4;

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone.
  }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Waits for what is left of a timed-out group until `deadline`, then kills it.
 * The leader can end long before the grace time: a child that ignores SIGTERM
 * and holds no pipe lets "close" fire, and darius may exit right after, so the
 * timer's SIGKILL alone would never come.
 */
async function endGroup(pid: number | undefined, deadline: number): Promise<void> {
  if (pid === undefined) return;
  while (groupAlive(pid) && Date.now() < deadline) {
    await new Promise((resolve) => {
      setTimeout(resolve, GROUP_POLL_MS);
    });
  }
  signalGroup(pid, "SIGKILL");
}

/** The spawn failure as one line that names the fix when the program is missing. */
export function spawnFailure(bin: string, cause: unknown): string {
  const message = errorMessage(cause);
  if (!message.includes("ENOENT")) return message;
  const name = bin.split("/").pop() ?? bin;
  return `${name} is not on PATH: install ${name === "claude" ? "Claude Code" : name} or set the profile's command`;
}

interface ChildEnd {
  code: number | null;
  signal: string | null;
}

function isProgram(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** True when the program would start with this env. bwrap would hide a missing one behind its own exit code. */
function canStart(bin: string, env: ChildEnv): boolean {
  if (bin.includes("/")) return isProgram(bin);
  return (env.PATH ?? "").split(delimiter).some((dir) => isProgram(join(dir, bin)));
}

/** The program and its arguments, program first. A harness that cannot start spawns bare, so the failure reads as it always did. */
function launchLine(plan: LaunchPlan): string[] {
  if (plan.sandbox === undefined || !canStart(plan.bin, plan.env)) return [plan.bin, ...plan.argv];
  return [...plan.sandbox, plan.bin, ...plan.argv];
}

/**
 * Splits stdout into lines as chunks arrive. Each line goes to the reader; the tail keeps
 * the last STDOUT_TAIL characters of every line, also a line the reader never saw.
 */
class LineSplitter {
  tail = "";
  private pending = "";
  private overflow = 0;
  /** The cap of the current line: LINE_CAP, or TURN_LINE_CAP once its head says it ends a turn. */
  private cap = LINE_CAP;
  private isHeadRead = false;
  private readonly reader: LineReader | undefined;
  private readonly onTurnEnd: () => void;

  constructor(reader: LineReader | undefined, onTurnEnd: () => void) {
    this.reader = reader;
    this.onTurnEnd = onTurnEnd;
  }

  push(chunk: string): void {
    let from = 0;
    for (let at = chunk.indexOf("\n"); at !== -1; at = chunk.indexOf("\n", from)) {
      this.add(chunk.slice(from, at));
      this.end();
      from = at + 1;
    }
    this.add(chunk.slice(from));
  }

  /** The last line, when stdout ended without a newline. */
  flush(): void {
    if (this.pending !== "" || this.overflow > 0) this.end();
  }

  private add(piece: string): void {
    if (this.overflow === 0) {
      if (!this.isHeadRead && this.pending.length + piece.length >= TURN_HEAD) this.readHead(`${this.pending}${piece.slice(0, TURN_HEAD)}`);
      if (this.pending.length + piece.length <= this.cap) {
        this.pending += piece;
        return;
      }
    }
    // Over the cap: only the end of the line is kept, a quarter of the tail, so the other lines before it stay.
    this.overflow += this.pending.length + piece.length;
    this.pending = (this.pending + piece).slice(-CUT_LINE_KEPT);
    this.overflow -= this.pending.length;
  }

  private readHead(head: string): void {
    this.isHeadRead = true;
    if (this.reader?.endsTurn(head.slice(0, TURN_HEAD)) === true) this.cap = TURN_LINE_CAP;
  }

  private end(): void {
    const line = this.pending;
    const cut = this.overflow;
    const isTurnLine = this.cap === TURN_LINE_CAP;
    this.pending = "";
    this.overflow = 0;
    this.cap = LINE_CAP;
    this.isHeadRead = false;
    if (cut > 0) {
      this.keep(`[${String(cut)} characters cut]${line}`);
      if (!isTurnLine) return;
      // A turn ended, and darius could not read its figures.
      this.reader?.missed();
      this.onTurnEnd();
      return;
    }
    this.keep(line);
    if (this.reader?.line(line) === true) this.onTurnEnd();
  }

  private keep(line: string): void {
    this.tail = `${this.tail}${line}\n`.slice(-STDOUT_TAIL);
  }
}

/** The session-end watch of one launch: the hook for a turn end, and the end of the watch. */
interface EndWatcher {
  onTurnEnd: () => void;
  close: () => void;
}

/** What the session-end watch decided (module header). */
interface EndWatch {
  /** When darius first saw the run's phase other than `running`. */
  endedAt?: number;
  /** A turn ended after that. */
  hasTurnEnd: boolean;
  lastCheck: number;
  /** The launch is over: no timer may start any more. */
  isClosed: boolean;
}

/**
 * Watches the run's phase for one launch and calls `stop` by the rule in the module header.
 * Returns the function the line splitter calls at each turn end, and a function that ends the watch.
 */
function watchSessionEnd(end: SessionEnd, stop: (isPartial: boolean) => void): EndWatcher {
  const state: EndWatch = { hasTurnEnd: false, lastCheck: 0, isClosed: false };
  let grace: ReturnType<typeof setTimeout> | undefined;
  const look = (isForced: boolean): void => {
    const now = Date.now();
    if (!isForced && now - state.lastCheck < end.checkMs) return;
    state.lastCheck = now;
    let phase: ReturnType<SessionEnd["phase"]> = "running";
    try {
      phase = end.phase();
    } catch {
      // A ledger that cannot be read now stops nothing; the next look tries again.
    }
    if (phase !== "running") state.endedAt ??= now;
  };
  const onTurnEnd = (): void => {
    if (state.isClosed) return;
    look(true);
    if (state.endedAt === undefined || state.hasTurnEnd) return;
    state.hasTurnEnd = true;
    grace = setTimeout(() => stop(false), end.graceMs);
    grace.unref();
  };
  const ticker = setInterval(() => {
    look(false);
    if (state.endedAt !== undefined && !state.hasTurnEnd && Date.now() - state.endedAt >= end.waitMs) stop(true);
  }, end.checkMs);
  const close = (): void => {
    state.isClosed = true;
    clearInterval(ticker);
    if (grace !== undefined) clearTimeout(grace);
  };
  return { onTurnEnd, close };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The process names a sandbox prefix puts in front of the harness: bwrap, and the prefix's own program. */
function wrapperNames(sandbox: readonly string[] | undefined): ReadonlySet<string> {
  if (sandbox === undefined) return new Set();
  const [program] = sandbox;
  // The kernel keeps 15 characters of a process name.
  return new Set(["bwrap", ...(program === undefined ? [] : [basename(program).slice(0, 15)])]);
}

/**
 * Ends a launch (module header, "THE STOP"). Resolves once the group is gone and the
 * tree's survivors got SIGKILL. `exited` resolves when the child has exited.
 */
async function stopLaunch(pid: number | undefined, plan: LaunchPlan, exited: Promise<void>): Promise<void> {
  if (pid === undefined) return;
  const tree: ProcessMark[] = processTree(pid);
  const harness = behindWrappers(pid, wrapperNames(plan.sandbox));
  const sent = harness.filter((mark) => signalMark(mark, "SIGTERM"));
  if (sent.length > 0) await Promise.race([exited, sleepMs(TERM_FIRST_MS)]);
  signalGroup(pid, "SIGTERM");
  await endGroup(pid, Date.now() + KILL_GRACE_MS);
  for (const mark of tree) signalMark(mark, "SIGKILL");
}

/** Runs the harness to exit or timeout. Never throws: a spawn failure comes back as `spawnError`. */
export async function launchHeadless(plan: LaunchPlan): Promise<LaunchResult> {
  const started = Date.now();
  let stderr = "";
  let timedOut = false;
  let spawnError: string | undefined;
  let stop: { isPartial: boolean } | undefined;
  let stopping: Promise<void> | undefined;
  const [program = plan.bin, ...args] = launchLine(plan);
  const options = { cwd: plan.cwd, env: plan.env, detached: true };
  const child =
    plan.stdin === undefined ? spawn(program, args, { ...options, stdio: ["ignore", "pipe", "pipe"] }) : spawn(program, args, { ...options, stdio: ["pipe", "pipe", "pipe"] });
  // The secret hand-over of a boxed key run (src/core/box-inside.ts): written once, then the pipe closes.
  if (plan.stdin !== undefined && child.stdin !== null) {
    child.stdin.on("error", () => {
      // A harness that exits before it reads stdin closes the pipe; its exit says what happened.
    });
    child.stdin.end(plan.stdin);
  }
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });
  const end = (): void => {
    stopping ??= stopLaunch(child.pid, plan, exited);
  };
  const stopSession = (isPartial: boolean): void => {
    if (stop !== undefined || timedOut) return;
    stop = { isPartial };
    end();
  };
  const watch = plan.sessionEnd === undefined ? undefined : watchSessionEnd(plan.sessionEnd, stopSession);
  const lines = new LineSplitter(plan.reader, () => watch?.onTurnEnd());
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => lines.push(chunk));
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-STDERR_TAIL);
  });
  const killTimer = setTimeout(() => {
    if (stop !== undefined) return;
    timedOut = true;
    end();
  }, plan.timeoutMs);
  const closed = new Promise<ChildEnd>((resolve) => {
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
  // No pid: the process never started, and "close" is not guaranteed to follow.
  const failedToStart = new Promise<ChildEnd>((resolve) => {
    child.on("error", (cause) => {
      spawnError = spawnFailure(plan.bin, cause);
      if (child.pid === undefined) resolve({ code: null, signal: null });
    });
  });
  const ended = await Promise.race([closed, failedToStart]);
  clearTimeout(killTimer);
  // The last line first: it may end a turn, and the watch must still hear it, then close for good.
  lines.flush();
  watch?.close();
  if (stopping !== undefined) await stopping;
  const result: LaunchResult = {
    exitCode: ended.code,
    signal: ended.signal,
    timedOut,
    durationMs: Date.now() - started,
    stdout: lines.tail,
    stderrTail: stderr,
  };
  if (spawnError !== undefined) result.spawnError = spawnError;
  if (stop !== undefined) {
    result.stopped = "after-run-end";
    if (stop.isPartial) result.isPartial = true;
  }
  return result;
}
