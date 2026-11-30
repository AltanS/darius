/**
 * The runs the Collie agent shows (0.149.0, docs/collie.md): the runs THIS host started, read from the
 * project ledgers. The reads are `readLedgerShared`, which the web service runs with its ledger cache on:
 * an unchanged ledger costs a stat of its host folders, and a changed one is parsed once. What is derived
 * from a ledger is memoized on the shared array, so a changed ledger is a new array and a new derivation.
 *
 * Which runs: those whose `run.started` line names this host (the line's own `host`). A run that started on
 * another host is shown by that host's agent.
 *
 * Which of them has a pane (`hasPane`): a running or held run; a run that ended complete or abandoned for 60
 * seconds after its end; a failed run until it is acknowledged, a newer run of the same ritual started, or 48
 * hours passed (the rule of an hc terminal, `isTabDue`).
 */

import { join } from "node:path";

import { readLedgerShared } from "../core/ledger.ts";
import type { JsonValue, LedgerLine, Ritual } from "../core/model.ts";
import { type ResultSummary } from "../core/result.ts";
import { safeText } from "../core/transcript.ts";
import { GLOBAL_PROJECT, listProjects, openProject, type Project } from "../core/store.ts";
import { projectWorkdir } from "../core/workdir.ts";
import { viewRun } from "../runner/run-due.ts";
import { isTabDue, type TabRun } from "../surface/attended.ts";
import { readWatchInfo, type WatchInfo } from "../surface/watch.ts";

/** How long a run that ended complete keeps its pane. */
export const COMPLETE_KEEP_MS = 60_000;
/** The longest title sent, in characters (the wire cuts at 256 bytes). */
export const TITLE_CHARS = 200;
/** How long a run counts for history: 14 days. */
export const HISTORY_DAYS_MS = 14 * 24 * 60 * 60 * 1000;

export interface AgentRun {
  project: string;
  run: string;
  /** `ritual/<slug>`. */
  item: string;
  slug: string;
  startedAt: string;
  phase: "running" | "held" | "closed";
  outcome: string | undefined;
  completedAt: string | undefined;
  /** The questions of the current hold, numbered by `run answer` from `holdFrom + 1`. */
  questions: string[];
  holdFrom: number;
  /** True when the current hold has an answer in the ledger (web app, CLI or a card), not yet used by a resume. */
  isAnswered: boolean;
  /** The latest answer per question number, over every hold. */
  answers: ReadonlyMap<number, string>;
  isAcknowledged: boolean;
  /** The `failure` word of the `run.completed` line. */
  failure: string | undefined;
  summary: ResultSummary | undefined;
  /** `findings_sha` of the `run.completed` line: the findings text, or a failed run's record. */
  findingsSha: string | undefined;
  /** `plan` or `key` from the run's lines; null before the harness started. */
  login: string | null;
  key: string | null;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function groupByRun(ledger: readonly LedgerLine[]): Map<string, LedgerLine[]> {
  const byRun = new Map<string, LedgerLine[]>();
  for (const line of ledger) {
    if (!isText(line.run)) continue;
    const lines = byRun.get(line.run);
    if (lines === undefined) byRun.set(line.run, [line]);
    else lines.push(line);
  }
  return byRun;
}

function runOf(project: string, run: string, lines: readonly LedgerLine[]): AgentRun | undefined {
  const started = lines.find((line) => line.type === "run.started");
  if (started?.item === undefined) return undefined;
  const view = viewRun(lines, run);
  if (view.phase === undefined) return undefined;
  const completed = lines.findLast((line) => line.type === "run.completed");
  const failure = completed?.failure;
  const startedLogin = started.login;
  const login = view.login ?? (isText(startedLogin) ? startedLogin : null);
  return {
    project,
    run,
    item: started.item,
    slug: started.item.slice(started.item.indexOf("/") + 1),
    startedAt: started.at,
    phase: view.phase,
    outcome: view.outcome,
    completedAt: view.completedAt,
    questions: view.questions.slice(view.holdFrom),
    holdFrom: view.holdFrom,
    isAnswered: view.phase === "held" && view.isAnswered,
    answers: view.answers,
    isAcknowledged: view.acknowledged !== undefined,
    failure: isText(failure) ? failure : undefined,
    summary: view.result,
    findingsSha: isText(completed?.findings_sha) ? completed.findings_sha : undefined,
    login,
    key: view.key,
  };
}

interface Derived {
  /** Every run this host started in the ledger, oldest first. */
  runs: AgentRun[];
}

const derived = new WeakMap<readonly LedgerLine[], Map<string, Derived>>();

/** The runs of one project's ledger that `host` started, oldest first. Memoized on the shared ledger array. */
export function runsOfLedger(project: string, ledger: readonly LedgerLine[], host: string): AgentRun[] {
  const perHost = derived.get(ledger) ?? new Map<string, Derived>();
  derived.set(ledger, perHost);
  const known = perHost.get(host);
  if (known !== undefined) return known.runs;
  const runs: AgentRun[] = [];
  for (const [run, lines] of groupByRun(ledger)) {
    if (lines.find((line) => line.type === "run.started")?.host !== host) continue;
    const found = runOf(project, run, lines);
    if (found !== undefined) runs.push(found);
  }
  runs.sort((left, right) => (left.startedAt < right.startedAt ? -1 : left.startedAt > right.startedAt ? 1 : 0));
  perHost.set(host, { runs });
  return runs;
}

/** The project's runs of this host. A project that cannot be read has none. */
export function projectRuns(project: string, host: string): AgentRun[] {
  try {
    return runsOfLedger(project, readLedgerShared(openProject(project)), host);
  } catch {
    return [];
  }
}

/** Every run this host started, in every project, oldest first. */
export function allRuns(host: string): AgentRun[] {
  return listProjects()
    .filter((name) => name !== GLOBAL_PROJECT)
    .flatMap((name) => projectRuns(name, host));
}

/** The one run `run` of this host, or undefined. */
export function findRun(run: string, host: string): AgentRun | undefined {
  return allRuns(host).find((candidate) => candidate.run === run);
}

function tabRun(run: AgentRun): TabRun {
  const tab: TabRun = { run: run.run, item: run.item, phase: run.phase, startedAt: run.startedAt };
  if (run.completedAt !== undefined) tab.endedAt = run.completedAt;
  return tab;
}

/** True when `run` has a pane at `now` (ms), among the runs of its project. */
export function hasPane(run: AgentRun, siblings: readonly AgentRun[], now: number): boolean {
  if (run.phase !== "closed") return true;
  const endedMs = run.completedAt === undefined ? Number.NaN : Date.parse(run.completedAt);
  if (run.outcome === "failed") return !run.isAcknowledged && !isTabDue(tabRun(run), siblings.map(tabRun), now);
  return !Number.isNaN(endedMs) && now - endedMs < COMPLETE_KEEP_MS;
}

// --- what the run dir and the store say about one run ----------------------------------

/** The title of the run's ritual, else its slug: cleaned, masked and clipped like every text that reaches the phone. */
export function ritualTitle(run: AgentRun): string {
  try {
    return safeText(openProject(run.project).readItem<Ritual>("ritual", run.slug)?.header.title ?? run.slug, TITLE_CHARS);
  } catch {
    return safeText(run.slug, TITLE_CHARS);
  }
}

export function runDirOf(run: AgentRun): string {
  return join(openProject(run.project).root, "runs", run.run);
}

/** What the runner left in the run dir for a viewer: the login, the model, the work dir and the transcript. */
export function infoOf(run: AgentRun): WatchInfo | undefined {
  try {
    return readWatchInfo(runDirOf(run));
  } catch {
    return undefined;
  }
}

/** The run's work dir: the one the runner recorded, else the project's work dir on this host. */
export function workDirOf(run: AgentRun, info: WatchInfo | undefined): string | undefined {
  if (info?.cwd !== undefined) return info.cwd;
  try {
    const project: Project = openProject(run.project);
    const where = projectWorkdir(project, readLedgerShared(project));
    return "dir" in where ? where.dir : undefined;
  } catch {
    return undefined;
  }
}
