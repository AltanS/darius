/**
 * `darius run watch <run> [--project <name>]` (0.148.0): the viewer of a headless run. The runner
 * starts it in an hc terminal next to a watched run (src/surface/watch.ts), and a person may run
 * it by hand in any terminal. It follows the run, prints its header and its end, and exits 0 when
 * the run is complete, failed or held, at the run's timeout plus 2 minutes with no end seen, or on
 * SIGTERM and SIGINT. What it prints and from where is in src/surface/watch-view.ts.
 *
 * It only reads the store. A line typed into it gets one answer and goes nowhere. The status
 * report for the terminal (OSC 7501) goes out only when stdout is a TTY.
 */

import { existsSync } from "node:fs";
import { basename, join } from "node:path";

import { readLedger } from "../core/ledger.ts";
import { resolveProject } from "../core/paths.ts";
import type { JsonValue, LedgerLine, Ritual } from "../core/model.ts";
import { openProject, type Project } from "../core/store.ts";
import { claudeHarness } from "../harness/claude.ts";
import { followUpOf } from "../runner/follow-up.ts";
import { readSessionNote } from "../runner/resume.ts";
import { DEFAULT_RUN_TIMEOUT_MS, viewRun } from "../runner/run-due.ts";
import { sleep } from "../surface/attended.ts";
import { NO_INPUT_LINE, watchRun, type Header, type RunState, type WatchInput } from "../surface/watch-view.ts";
import { readWatchInfo, type WatchInfo } from "../surface/watch.ts";
import { NotFoundError, UsageError, type ParsedArgs } from "./registry.ts";

/** How long a viewer in a terminal stays after it reported the end of a run, so the report can be seen. */
const END_LINGER_MS = 2_000;

/** How long the viewer waits after the ledger shows the end before it reads the files once more. */
const END_SETTLE_MS = 1_500;

/** How often the viewer looks at the files: about once a second. `DARIUS_WATCH_POLL_MS` changes it, `DARIUS_WATCH_LINGER_MS` the stay at the end. */
const DEFAULT_POLL_MS = 1_000;

function projectFlag(args: ParsedArgs): string | undefined {
  const value = args.flags.project;
  if (value === undefined || value === false) return undefined;
  if (value === true) throw new UsageError("--project needs a project name");
  return value;
}

/** A number of milliseconds from the environment, or the fallback. `0` is allowed. */
function envMs(name: string, fallback: number): number {
  const raw = process.env[name];
  return raw !== undefined && /^\d+$/u.test(raw) ? Number(raw) : fallback;
}

/** `Claude plan login`, `API key <fingerprint>` or `login not recorded`, as `run show` words them. */
function loginWords(input: { info: WatchInfo | undefined; lines: readonly LedgerLine[] }): string {
  const { info, lines } = input;
  if (info?.login.kind === "key") return `API key ${info.login.fingerprint}`;
  if (info !== undefined) return "Claude plan login";
  const cost = lines.findLast((line) => line.type === "run.cost");
  const kind = cost?.login ?? lines.find((line) => line.type === "run.started")?.login;
  if (kind === "key") return `API key ${isText(cost?.key) ? cost.key : "?"}`;
  return kind === "plan" ? "Claude plan login" : "login not recorded";
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** Where the viewer writes: the process's stdout, or a stub in a test. */
export interface WatchIo {
  write(text: string): void;
  isTty: boolean;
}

function stdoutIo(): WatchIo {
  return {
    write: (text) => {
      process.stdout.write(text);
    },
    isTty: process.stdout.isTTY,
  };
}

/** The ledger's view of one run, in the shape the viewer reads. */
function stateOf(project: Project, run: string): RunState {
  const ledger = readLedger(project);
  const view = viewRun(ledger, run);
  const lines = ledger.filter((line) => line.run === run);
  const state: RunState = { phase: view.phase, questions: view.questions.slice(view.holdFrom), holdFrom: view.holdFrom };
  if (view.outcome !== undefined) state.outcome = view.outcome;
  if (view.result !== undefined) state.summary = view.result;
  const failure = lines.findLast((line) => line.type === "run.completed")?.failure;
  if (isText(failure)) state.failure = failure;
  const started = lines.findLast((line) => line.type === "run.started" || line.type === "run.resumed");
  if (started !== undefined) state.startedAt = started.at;
  const parent = followUpOf(lines, run);
  if (parent !== undefined) state.followUpOf = parent;
  return state;
}

/**
 * The transcript to follow: the one the runner recorded in `watch-run.json`, else, for a viewer by
 * hand on a run that ended, the session of the run's `session.json` when its file exists.
 */
function transcriptOf(input: { info: WatchInfo | undefined; runDir: string }): { file: string; offset: number } | undefined {
  if (input.info?.transcript !== undefined) return input.info.transcript;
  const note = readSessionNote(input.runDir);
  if (note === null || note.harness !== claudeHarness.id) return undefined;
  const file = claudeHarness.sessionFile({ workDir: process.cwd(), sessionId: note.session_id, isBox: false });
  return file !== undefined && existsSync(file) ? { file, offset: 0 } : undefined;
}

/**
 * The transcript by its session id (the file's name) in the projects folder of this host's config dir and
 * of the box's fixed home, when the predicted folder was wrong, a work dir that is a link, say.
 */
function locateTranscript(predicted: string): string | undefined {
  const id = basename(predicted, ".jsonl");
  for (const isBox of [false, true]) {
    const file = claudeHarness.sessionFile({ workDir: process.cwd(), sessionId: id, isBox });
    if (file !== undefined && existsSync(file)) return file;
  }
  return undefined;
}

/** The viewer's own input: a line typed into it is answered once and goes nowhere. */
function refuseInput(out: (text: string) => void): () => void {
  let isTold = false;
  const onData = (): void => {
    if (isTold) return;
    isTold = true;
    out(NO_INPUT_LINE);
  };
  process.stdin.on("data", onData);
  process.stdin.on("error", () => {
    // A closed or missing stdin is not a problem for a viewer.
  });
  return () => {
    process.stdin.off("data", onData);
    process.stdin.pause();
  };
}

export async function runWatchVerb(args: ParsedArgs, io: WatchIo = stdoutIo()): Promise<number> {
  const run = args.positional[1];
  if (run === undefined || run === "") throw new UsageError("run watch: missing <run> id");
  if (args.positional.length > 2) throw new UsageError("run watch takes one run id");
  const project = openProject(resolveProject(projectFlag(args)));
  const lines = readLedger(project).filter((line) => line.run === run);
  const started = lines.find((line) => line.type === "run.started");
  if (started === undefined || started.item === undefined) throw new NotFoundError(`no run '${run}' in ${project.name}`);
  const slug = started.item.slice(started.item.indexOf("/") + 1);
  const runDir = join(project.root, "runs", run);
  const info = readWatchInfo(runDir);
  const state = stateOf(project, run);
  const title = project.readItem<Ritual>("ritual", slug)?.header.title ?? slug;
  const header: Header = { project: project.name, ritual: { slug, title }, run, login: loginWords({ info, lines }), startedAt: state.startedAt };
  const transcript = transcriptOf({ info, runDir });
  const stop = new AbortController();
  const onSignal = (): void => stop.abort();
  process.once("SIGTERM", onSignal);
  process.once("SIGINT", onSignal);
  process.stdout.on("error", () => {
    // A terminal that went away must not turn the viewer's end into a crash.
  });
  const input: WatchInput = {
    header,
    state: () => stateOf(project, run),
    runDir,
    timeoutMs: info?.timeoutMs ?? DEFAULT_RUN_TIMEOUT_MS,
    pollMs: Math.max(1, envMs("DARIUS_WATCH_POLL_MS", DEFAULT_POLL_MS)),
    settleMs: envMs("DARIUS_WATCH_SETTLE_MS", END_SETTLE_MS),
    lingerMs: io.isTty ? envMs("DARIUS_WATCH_LINGER_MS", END_LINGER_MS) : 0,
    out: (text) => {
      io.write(`${text}\n`);
    },
    status: (report) => {
      if (io.isTty) io.write(report);
    },
    now: () => Date.now(),
    sleep,
    signal: stop.signal,
  };
  if (transcript !== undefined) {
    input.transcript = transcript;
    input.locate = () => locateTranscript(transcript.file);
  }
  if (info?.offsets !== undefined) input.offsets = info.offsets;
  const forget = refuseInput((text) => {
    io.write(`${text}\n`);
  });
  try {
    await watchRun(input);
  } finally {
    forget();
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
  }
  return 0;
}
