/**
 * The watch terminal (0.148.0, docs/concept.md, "Harnesses, profiles and surfaces" > "Surfaces"):
 * a viewer of a headless run in an hc terminal. The run stays headless and unchanged in every
 * respect, so it keeps its cost, its limits, its failure classes and the plan-to-key fall-over.
 * Next to it darius asks the hc core for one terminal that runs `darius run watch <run>`
 * (src/cli/run-watch.ts); the viewer ends when the run does.
 *
 * A viewer that cannot start, or that dies, must never fail or delay a run. `startWatchTerminal`
 * never throws and answers within WATCH_LIMIT_MS for the whole hc exchange (the name retry
 * included). The runner starts it, spawns the harness at once, and only afterwards looks at the
 * answer: any failure is one `run.log` line and one `watch-fallback` warning in the batch report.
 *
 * The terminal: argv is the darius executable running now and `run watch <run> --project <name>`;
 * cwd is the run's work dir; no parent, no notify, not `--rm`. The store dirs go in the API's
 * `env`, not on a command line. Its name is readable (`watchName`) and unique among live terminals
 * only: hc refuses a taken name (`name_taken`), and darius retries once with the end of the run id.
 * Its labels are named in WATCH_LABELS. `watch.json` in the run dir records the address, as
 * `hc.json` does for the hc surface, so run-due removes the terminal by the same rule (isTabDue)
 * and only when its `darius_run` label names the run.
 *
 * `watch-run.json` in the run dir carries what the viewer cannot read from the ledger: the run's
 * timeout, the login in use, and the transcript to follow.
 */

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { JsonValue } from "../core/model.ts";
import { errorMessage } from "../runtime.ts";
import { closeDueRuns, isTabDue, type TabRun } from "./attended.ts";
import { hcTarget, isRecord, isText, killTerminal, parseJson, recordedTerminalsIn, removeRecordedTerminals, RUN_LABEL, rpc, snapshotOf, type HcTarget, type Reply } from "./hc-rpc.ts";
import type { ChildEnv } from "./headless.ts";

/** The whole hc exchange of one start, in milliseconds. */
export const WATCH_LIMIT_MS = 5_000;
/** The most a configured limit may be, in milliseconds: a longer one would hold the end of a run. */
export const WATCH_LIMIT_MAX_MS = 30_000;
/** The limit for the hc exchange of a start, from a configured number: at least 1 ms, at most WATCH_LIMIT_MAX_MS. */
export function watchLimit(configuredMs: number): number {
  return Math.min(Math.max(1, configuredMs), WATCH_LIMIT_MAX_MS);
}

/** The mark that the label sweep of a run's terminals ran, so a due run costs one list call once. */
const SWEPT_FILE = "watch-swept";
/** The record of a run's watch terminals in the run dir. */
export const WATCH_FILE = "watch.json";
/** What the viewer needs and the ledger lacks, in the run dir. */
export const WATCH_INFO_FILE = "watch-run.json";
/** The hc space every watch terminal goes to. */
export const WATCH_SPACE = "djinns";
/** The longest hc terminal name. */
const NAME_MAX = 32;
/** The variables the viewer's terminal gets: where the store and the config are. None is a secret. */
const WATCH_ENV_KEYS: readonly string[] = ["DARIUS_STATE_DIR", "DARIUS_CONFIG_DIR"];

/** Every label key a watch terminal carries, in one place: the last one may be renamed. */
export const WATCH_LABELS = {
  project: "darius_project",
  ritual: "darius_ritual",
  run: RUN_LABEL,
  watch: "darius_watch",
  space: "herdr.space",
  tab: "herdr.tab",
  sessionFile: "claude.session_file",
} as const;

// --- names -----------------------------------------------------------------------------------

/** A project name without the `workspace-` prefix its workspaces carry. */
export function projectWords(project: string): string {
  return project.startsWith("workspace-") ? project.slice("workspace-".length) : project;
}

/**
 * The name of a watch terminal: the project without `workspace-`, `-`, the ritual slug, lowercased,
 * every character outside `a-z 0-9 - _` replaced by `-`, a leading `-` or `_` dropped (hc names
 * start with a letter or a digit), cut to 32. With `run`: the front part is cut to leave room for
 * `-` and the last 4 characters of the run id, so the total stays within 32 (the retry name).
 */
export function watchName(input: { project: string; slug: string; run?: string }): string {
  const base = `${projectWords(input.project)}-${input.slug}`.toLowerCase().replaceAll(/[^a-z0-9_-]/gu, "-").replace(/^[-_]+/u, "");
  const front = base === "" ? "watch" : base;
  if (input.run === undefined) return front.slice(0, NAME_MAX);
  const tail = `-${input.run.toLowerCase().replaceAll(/[^a-z0-9]/gu, "").slice(-4)}`;
  return `${front.slice(0, NAME_MAX - tail.length)}${tail}`;
}

/** The labels of a terminal: key to value. */
export interface Labels {
  [key: string]: string;
}

/** The labels of a watch terminal. `sessionFile` only when darius knows the transcript. */
export function watchLabels(input: { project: string; slug: string; run: string; sessionFile?: string | undefined }): Labels {
  const labels: Labels = {
    [WATCH_LABELS.project]: input.project,
    [WATCH_LABELS.ritual]: input.slug,
    [WATCH_LABELS.run]: input.run,
    [WATCH_LABELS.watch]: "1",
    [WATCH_LABELS.space]: WATCH_SPACE,
    [WATCH_LABELS.tab]: projectWords(input.project),
  };
  if (input.sessionFile !== undefined) labels[WATCH_LABELS.sessionFile] = input.sessionFile;
  return labels;
}

/** The variables of `env` the viewer's terminal gets. */
export function watchEnv(env: ChildEnv): ChildEnv {
  const picked: ChildEnv = {};
  for (const key of WATCH_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) picked[key] = value;
  }
  return picked;
}

// --- the info file ---------------------------------------------------------------------------

/** What the runner tells the viewer through the run dir. */
export interface WatchInfo {
  timeoutMs: number;
  /** `plan`, or `key` with the key's fingerprint. */
  login: { kind: "plan" } | { kind: "key"; fingerprint: string };
  /** The transcript file, and where this launch starts in it (a resume appends to an earlier file). */
  transcript?: { file: string; offset: number };
  /** The run's work dir (0.149.0): the Collie agent's pane `cwd`. */
  cwd?: string;
  /** The profile's model (0.149.0), for the pane's subtitle. */
  model?: string;
  /** The sizes of `run.log` and the gate log when this launch began: a resume must not show the earlier launches again. */
  offsets?: { log: number; gate: number };
}

function isNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number";
}

export function writeWatchInfo(runDir: string, info: WatchInfo): void {
  // A new launch may start a new terminal: the run is not swept until it is due again.
  rmSync(join(runDir, SWEPT_FILE), { force: true });
  writeFileSync(join(runDir, WATCH_INFO_FILE), `${JSON.stringify(info)}\n`);
}

/** The info of a run dir, or undefined when there is none or it does not read. */
export function readWatchInfo(runDir: string): WatchInfo | undefined {
  const file = join(runDir, WATCH_INFO_FILE);
  if (!existsSync(file)) return undefined;
  const parsed = parseJson(readFileSync(file, "utf8"));
  if (!isRecord(parsed) || !isNumber(parsed.timeoutMs) || !isRecord(parsed.login)) return undefined;
  const { login, transcript } = parsed;
  const read: WatchInfo = { timeoutMs: parsed.timeoutMs, login: login.kind === "key" && isText(login.fingerprint) ? { kind: "key", fingerprint: login.fingerprint } : { kind: "plan" } };
  if (isRecord(transcript) && isText(transcript.file) && isNumber(transcript.offset)) read.transcript = { file: transcript.file, offset: transcript.offset };
  if (isText(parsed.cwd)) read.cwd = parsed.cwd;
  if (isText(parsed.model)) read.model = parsed.model;
  const { offsets } = parsed;
  if (isRecord(offsets) && isNumber(offsets.log) && isNumber(offsets.gate)) read.offsets = { log: offsets.log, gate: offsets.gate };
  return read;
}

// --- starting one ------------------------------------------------------------------------------

/** What the viewer's start needs. */
export interface WatchPlan {
  target: HcTarget;
  /** The darius executable that is running now (src/runner/launch.ts, dariusBin). */
  dariusBin: string;
  project: string;
  slug: string;
  run: string;
  /** The run's work dir: the terminal's cwd. */
  cwd: string;
  runDir: string;
  /** Only the store dirs are taken from it. */
  env: ChildEnv;
  sessionFile?: string | undefined;
  /** The limit for the whole exchange; tests shorten it. */
  limitMs?: number;
}

export type WatchStart = { isStarted: true; address: string; name: string } | { isStarted: false; why: string };

function terminalRun(plan: WatchPlan, input: { name: string; killMs: number }): Promise<Reply> {
  return rpc(plan.target, {
    method: "terminal.run",
    params: {
      argv: [plan.dariusBin, "run", "watch", plan.run, "--project", plan.project],
      cwd: plan.cwd,
      name: input.name,
      no_parent: true,
      no_notify: true,
      env: { ...watchEnv(plan.env) },
      labels: watchLabels(plan),
    },
    killMs: input.killMs,
  });
}

/** One try at the name, and one more when hc says it is taken. Throws with hc's words when the terminal does not start. */
async function openTerminal(plan: WatchPlan, deadline: number): Promise<{ address: string; name: string }> {
  const left = (): number => Math.max(1, deadline - Date.now());
  let name = watchName({ project: plan.project, slug: plan.slug });
  let reply = await terminalRun(plan, { name, killMs: left() });
  if ("failure" in reply && reply.kind === "name_taken") {
    name = watchName({ project: plan.project, slug: plan.slug, run: plan.run });
    reply = await terminalRun(plan, { name, killMs: left() });
  }
  if ("failure" in reply) throw new Error(`hc terminal.run: ${reply.failure}`);
  const { address } = reply.result;
  if (!isText(address)) throw new Error("hc terminal.run: no terminal address");
  const earlier = recordedTerminalsIn(plan.runDir, WATCH_FILE);
  writeFileSync(join(plan.runDir, WATCH_FILE), `${JSON.stringify({ terminals: [...earlier, address], name } satisfies { terminals: JsonValue[]; name: string })}\n`);
  return { address, name };
}

/**
 * Starts the viewer's terminal. Never throws and never takes longer than the limit: any failure
 * (no hc, no core, a refused name twice, a thrown error, a core that does not answer) is `why`.
 * `openTerminal` kills `hc connect` at the deadline, so a terminal the core makes after that is not
 * recorded in `watch.json` and stays as an orphan. Cleanup finds it by its labels instead
 * (`closeFinishedWatchTerminals`).
 */
export async function startWatchTerminal(plan: WatchPlan): Promise<WatchStart> {
  const limit = plan.limitMs ?? WATCH_LIMIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<WatchStart>((resolve) => {
    timer = setTimeout(() => resolve({ isStarted: false, why: `hc did not answer within ${String(limit / 1_000)} s` }), limit);
  });
  const opened = openTerminal(plan, Date.now() + limit).then(
    (terminal): WatchStart => ({ isStarted: true, ...terminal }),
    (cause): WatchStart => ({ isStarted: false, why: errorMessage(cause) }),
  );
  try {
    return await Promise.race([opened, timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

// --- cleanup -----------------------------------------------------------------------------------

/** The terminals that carry `darius_watch=1` and `darius_run` of one of `runs`, found with one list call. undefined when hc does not answer. */
async function watchTerminalsOf(target: HcTarget, runs: ReadonlySet<string>): Promise<string[] | undefined> {
  const reply = await rpc(target, { method: "terminal.list", params: { all: true, labels: { [WATCH_LABELS.watch]: "1" } } });
  if ("failure" in reply || !Array.isArray(reply.result.terminals)) return undefined;
  const addresses: string[] = [];
  for (const terminal of reply.result.terminals) {
    if (!isRecord(terminal) || !isRecord(terminal.labels) || !isText(terminal.address)) continue;
    const run = terminal.labels[WATCH_LABELS.run];
    // Both labels, always: a terminal of the hc surface carries `darius_run` and no `darius_watch`.
    if (terminal.labels[WATCH_LABELS.watch] === "1" && isText(run) && runs.has(run)) addresses.push(terminal.address);
  }
  return addresses;
}

/** Kills (when live) and removes terminals by address. Returns how many were removed. */
async function removeAddresses(target: HcTarget, addresses: readonly string[]): Promise<number> {
  let removed = 0;
  for (const address of addresses) {
    const snap = await snapshotOf(target, address);
    if (snap.state === "live") await killTerminal(target, address);
    const reply = await rpc(target, { method: "terminal.rm", params: { terminal: address } });
    if ("result" in reply) removed += 1;
  }
  return removed;
}

/**
 * Removes the watch terminals of every finished run in `runsDir` that isTabDue (a newer run of the
 * ritual started, or the run ended over 48 hours ago), and forgets them: kill when live, then rm.
 * Two passes. First the terminals `watch.json` records, only those whose `darius_run` label names
 * the run. Then, for each due run that was watched (it has `watch-run.json`), every terminal that
 * carries both `darius_watch=1` and `darius_run=<run>`, found with ONE list call for the whole pass,
 * so an orphan whose answer came after the 5 s limit is removed too. No due watched run: no list
 * call. A running or held run keeps its terminal.
 */
export async function closeFinishedWatchTerminals(runsDir: string, runs: readonly TabRun[], now: number = Date.now(), target: HcTarget = hcTarget()): Promise<number> {
  const recorded = await closeDueRuns(runsDir, runs, now, { file: WATCH_FILE, close: (runDir) => removeRecordedTerminals(target, { runDir, file: WATCH_FILE }) });
  const due = runs.filter((run) => existsSync(join(runsDir, run.run, WATCH_INFO_FILE)) && !existsSync(join(runsDir, run.run, SWEPT_FILE)) && isTabDue(run, runs, now));
  if (due.length === 0) return recorded;
  const addresses = await watchTerminalsOf(target, new Set(due.map((run) => run.run)));
  // hc did not answer: the next pass asks again.
  if (addresses === undefined) return recorded;
  const swept = await removeAddresses(target, addresses);
  for (const run of due) writeFileSync(join(runsDir, run.run, SWEPT_FILE), "");
  return recorded + swept;
}
