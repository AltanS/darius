/**
 * What a run cost (0.146.0, docs/keys.md). The agent writes `run.completed`
 * itself, from inside the session, before the harness exits, so the cost
 * cannot go on that line. The runner writes one `run.cost` line after each
 * harness exit, for every outcome (complete, failed, held):
 *
 *   run          the run id, as every run line names it
 *   item         the ritual, as on the run's other lines
 *   cost_usd     what the harness reported, absent when it reported nothing
 *   cost_source  `harness` (a key run: the provider bills it), `notional` (a
 *                plan run: an API-equivalent figure, not a bill), or `none`
 *   login        `key` or `plan`
 *   key          the key's fingerprint, only for a key run
 *   provider     `anthropic` for Claude Code
 *   model        what the profile asked for, when it named one
 *   turns        the harness's turn count, when known
 *   duration_ms  how long the harness ran, when known
 *   limit_usd    the spend limit the launch got (`--max-budget-usd`): every
 *                key run has one, a plan run only with the profile's max_usd
 *
 * A resumed run writes one more line for the part after the resume; the
 * run's cost is the sum. The key's monthly spend (src/core/keys.ts,
 * monthSpend) sums the same lines.
 */

import type { JsonValue, LedgerLine, RunLoginKind } from "./model.ts";

export const RUN_COST = "run.cost";

/** Where a run's cost figure comes from. */
export type CostSource = "harness" | "notional" | "none";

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
  limit_usd?: number;
}

/** The `run.cost` payload for one harness exit. */
export function costLine(run: string, item: string | undefined, facts: CostFacts): CostLine {
  const source: CostSource = facts.costUsd === undefined ? "none" : facts.login === "key" ? "harness" : "notional";
  const line: CostLine = { run, cost_source: source, login: facts.login, provider: facts.provider };
  if (item !== undefined) line.item = item;
  if (facts.costUsd !== undefined) line.cost_usd = facts.costUsd;
  if (facts.login === "key" && facts.key !== undefined) line.key = facts.key;
  if (facts.model !== undefined) line.model = facts.model;
  if (facts.turns !== undefined) line.turns = facts.turns;
  if (facts.durationMs !== undefined) line.duration_ms = facts.durationMs;
  if (facts.limitUsd !== undefined) line.limit_usd = facts.limitUsd;
  return line;
}

/** What a run cost, as `run show`, `run list` and the web read it. */
export interface RunCost {
  /** The sum of `cost_usd` over the run's `run.cost` lines; null when none carries a figure. */
  cost: { usd: number; source: string } | null;
  /** The login of the run's newest `run.cost` line; null before the first. */
  login: string | null;
  /** The key fingerprint of the run's newest `run.cost` line; null for a plan run. */
  key: string | null;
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
  const source = isText(line.cost_source) ? line.cost_source : "none";
  next.cost = { usd: (cost.cost?.usd ?? 0) + line.cost_usd, source };
  return next;
}

/** The cost of the run whose lines these are. */
export function runCost(lines: readonly LedgerLine[]): RunCost {
  return lines.reduce(addCost, { cost: null, login: null, key: null });
}
