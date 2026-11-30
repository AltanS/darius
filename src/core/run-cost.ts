/**
 * What a run cost (0.146.0, docs/keys.md). The agent writes `run.completed`
 * itself, from inside the session, before the harness exits, so the cost
 * cannot go on that line. The runner writes one `run.cost` line after each
 * harness exit, for every outcome (complete, failed, held):
 *
 *   run          the run id, as every run line names it
 *   item         the ritual, as on the run's other lines
 *   cost_usd     what this harness process cost, absent when the harness
 *                reported nothing (0.151.0: the session's figure minus what the
 *                session had spent before a resume, see below)
 *   cost_source  `harness` (a key run: the provider bills it), `notional` (a
 *                plan run: an API-equivalent figure, not a bill), `partial`
 *                (0.151.0: darius stopped the session after the run ended and
 *                no turn had reported since, or a turn ended on a line too
 *                long to read, so the figure may be too low), or `none`
 *   login        `key` or `plan`
 *   key          the key's fingerprint, only for a key run
 *   provider     `anthropic` for Claude Code
 *   model        what the profile asked for, when it named one
 *   turns        the harness's turn count, summed over its results, when known
 *   duration_ms  how long the harness process ran, as darius measured it
 *                (0.151.0; before, the harness's figure for its last turn)
 *   api_ms       the harness's API time for this process (0.151.0), when known
 *   results      how many results the harness gave (0.151.0): one per turn end
 *   limit_usd    the spend limit the launch got (`--max-budget-usd`): every
 *                key run has one, a plan run only with the profile's max_usd
 *   session_id         the harness session (0.151.0)
 *   session_total_usd  the raw figure the harness gave for its session (0.151.0)
 *   session_api_ms     the raw API time the harness gave for its session (0.151.0)
 *   stopped      `after-run-end` when darius stopped the session because its
 *                run had ended (0.151.0)
 *   ended        `clean` when the process ended with an exit code that is not
 *                137, with no signal and no spawn error; else `killed` (0.151.0)
 *
 * RESUME (0.151.0). Claude Code's `total_cost_usd` counts the whole session,
 * also the part before a `--resume`, but it saves the total only when a
 * process ends cleanly: by itself, or by its own SIGTERM handling (exit 143).
 * After a SIGKILL it saves nothing, also 5 s after the result. A resumed
 * process starts from the total of the LAST cleanly ended process of the
 * session, or from 0 when there is none (measured on 2.1.332, 2026-11-30). So
 * the baseline of a process that resumed a session is the `session_total_usd`
 * of the LATEST earlier `run.cost` line of the same run and session that has a
 * figure and is not `ended: "killed"`; a line without `ended` is from before
 * this rule and counts as clean, and a line without `session_total_usd` gives
 * its `cost_usd`. With no such line the baseline is 0. When the new total is
 * below the baseline, the counter started again, and the line holds the total
 * itself. `api_ms` follows the same rule with `session_api_ms`; with a baseline
 * line that has none, `api_ms` is left out. A fresh session has baseline 0.
 *
 * A line without `session_id` (before 0.151.0) counts as the resumed session,
 * unless a `run.resumed` line after it says the session changed (`fresh`, or
 * another `session_id`).
 *
 * The run's cost is the sum of its lines, and the key's monthly spend
 * (src/core/keys.ts, monthSpend) sums the same lines. Lines before 0.151.0 are
 * not rewritten: a run that was held and resumed then counts its first part
 * twice.
 */

import type { JsonValue, LedgerLine, RunLoginKind } from "./model.ts";

export const RUN_COST = "run.cost";

/** Where a run's cost figure comes from. */
export type CostSource = "harness" | "notional" | "partial" | "none";

/** The source of a figure that may be too low (0.151.0). */
export const PARTIAL = "partial";

/** Why darius stopped a session (0.151.0). */
export type StopReason = "after-run-end";

/** How a harness process ended (0.151.0): `clean` saves the session's cost total, `killed` saves nothing. */
export type EndKind = "clean" | "killed";

/** The end of one launch: an exit code that is not 137, no signal and no spawn error is clean. */
export function endKind(exit: { exitCode: number | null; signal: string | null; spawnError?: string | undefined }): EndKind {
  const isClean = exit.exitCode !== null && exit.exitCode !== 137 && exit.signal === null && exit.spawnError === undefined;
  return isClean ? "clean" : "killed";
}

/** What one harness exit cost, as the runner records it. */
export interface CostFacts {
  login: RunLoginKind;
  provider: string;
  /** The key's fingerprint; only for a key run. */
  key?: string;
  model?: string;
  costUsd?: number;
  turns?: number;
  durationMs?: number;
  /** The spend limit the launch got, in USD. */
  limitUsd?: number;
  apiMs?: number;
  results?: number;
  sessionId?: string;
  sessionTotalUsd?: number;
  sessionApiMs?: number;
  stopped?: StopReason;
  ended?: EndKind;
  /** darius stopped the session with no turn end after the run ended: the figure may be too low. */
  isPartial?: boolean;
}

/** The payload of one `run.cost` line, as the module header lists it. */
export interface CostLine {
  run: string;
  item?: string;
  cost_usd?: number;
  cost_source: CostSource;
  login: RunLoginKind;
  key?: string;
  provider: string;
  model?: string;
  turns?: number;
  duration_ms?: number;
  api_ms?: number;
  results?: number;
  limit_usd?: number;
  session_id?: string;
  session_total_usd?: number;
  session_api_ms?: number;
  stopped?: StopReason;
  ended?: EndKind;
}

/** The `run.cost` payload for one harness exit. */
export function costLine(run: string, item: string | undefined, facts: CostFacts): CostLine {
  const source: CostSource = facts.costUsd === undefined ? "none" : facts.isPartial === true ? PARTIAL : facts.login === "key" ? "harness" : "notional";
  const line: CostLine = { run, cost_source: source, login: facts.login, provider: facts.provider };
  if (item !== undefined) line.item = item;
  if (facts.costUsd !== undefined) line.cost_usd = facts.costUsd;
  if (facts.login === "key" && facts.key !== undefined) line.key = facts.key;
  if (facts.model !== undefined) line.model = facts.model;
  if (facts.turns !== undefined) line.turns = facts.turns;
  if (facts.durationMs !== undefined) line.duration_ms = facts.durationMs;
  if (facts.apiMs !== undefined) line.api_ms = facts.apiMs;
  if (facts.results !== undefined) line.results = facts.results;
  if (facts.limitUsd !== undefined) line.limit_usd = facts.limitUsd;
  if (facts.sessionId !== undefined) line.session_id = facts.sessionId;
  if (facts.sessionTotalUsd !== undefined) line.session_total_usd = facts.sessionTotalUsd;
  if (facts.sessionApiMs !== undefined) line.session_api_ms = facts.sessionApiMs;
  if (facts.stopped !== undefined) line.stopped = facts.stopped;
  if (facts.ended !== undefined) line.ended = facts.ended;
  return line;
}

/** What a session had spent before this process resumed it (0.151.0). */
export interface SessionBaseline {
  usd: number;
  /** The session's API time so far; undefined when an earlier line has no raw figure, so the time of this process is not known. */
  apiMs: number | undefined;
}

/**
 * The baseline of a process that resumed `sessionId` in `run` (module header, RESUME): the raw
 * figures of the latest earlier `run.cost` line of the run and session whose process ended clean.
 * A fresh session (`isResumed` false: no `--resume`, or the harness reported another session) has
 * baseline 0. `earlier` (0.155.0) names more runs to read: the earlier runs of an order, whose session
 * a new run of the order resumes.
 */
export function sessionBaseline(lines: readonly LedgerLine[], at: { run: string; sessionId: string | undefined; isResumed: boolean; earlier?: ReadonlySet<string> }): SessionBaseline {
  if (!at.isResumed) return { usd: 0, apiMs: 0 };
  let latest: LedgerLine | undefined;
  for (const line of lines) {
    // 0.155.0: a run of an order goes on with the session of the order's earlier runs (`earlier`), so their figures count too.
    const isEarlier = isText(line.run) && at.earlier?.has(line.run) === true;
    if (line.run !== at.run && !isEarlier) continue;
    const isOther = line.type === "run.resumed" && (line.fresh === true || (isText(line.session_id) && line.session_id !== at.sessionId));
    // The session changed after an older line that names none: that line is of another session.
    if (isOther && latest !== undefined && !isText(latest.session_id)) latest = undefined;
    if (line.type !== RUN_COST || line.ended === "killed") continue;
    if (isText(line.session_id) && line.session_id !== at.sessionId) continue;
    if (isAmount(line.session_total_usd) || isAmount(line.cost_usd)) latest = line;
  }
  if (latest === undefined) return { usd: 0, apiMs: 0 };
  const usd = isAmount(latest.session_total_usd) ? latest.session_total_usd : isAmount(latest.cost_usd) ? latest.cost_usd : 0;
  return { usd, apiMs: isAmount(latest.session_api_ms) ? latest.session_api_ms : undefined };
}

/** What this process added to a session figure: the new total minus the baseline, or the total itself when it is below (a counter that started again). */
export function sinceBaseline(total: number, baseline: number): number {
  if (total < baseline) return total;
  // Rounded to 10 decimals, so 0.025 - 0.01 reads 0.015 and not 0.015000000000000001; the harness gives 8.
  return Math.round((total - baseline) * 1e10) / 1e10;
}

/** What a run cost, as `run show`, `run list` and the web read it. */
export interface RunCost {
  /** The sum of `cost_usd` over the run's `run.cost` lines; null when none carries a figure. */
  cost: { usd: number; source: string } | null;
  /** The login of the run's newest `run.cost` line; null before the first. */
  login: string | null;
  /** The key fingerprint of the run's newest `run.cost` line; null for a plan run. */
  key: string | null;
  /** Some line's figure is `partial` (0.151.0): the sum may be too low. `cost.source` then says billed or notional, by the line's login. */
  isPartial?: boolean;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isAmount(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Folds one more line of the run into `cost`; lines of other types pass. */
export function addCost(cost: RunCost, line: LedgerLine): RunCost {
  if (line.type !== RUN_COST) return cost;
  const next: RunCost = { ...cost, login: isText(line.login) ? line.login : cost.login, key: isText(line.key) ? line.key : null };
  if (!isAmount(line.cost_usd)) return next;
  const isPartial = line.cost_source === PARTIAL;
  const source = isPartial ? (line.login === "key" ? "harness" : "notional") : isText(line.cost_source) ? line.cost_source : "none";
  next.cost = { usd: (cost.cost?.usd ?? 0) + line.cost_usd, source };
  if (isPartial) next.isPartial = true;
  return next;
}

/** The cost of the run whose lines these are. */
export function runCost(lines: readonly LedgerLine[]): RunCost {
  return lines.reduce(addCost, { cost: null, login: null, key: null });
}
