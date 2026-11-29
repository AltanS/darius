/**
 * What a run cost (0.146.0, docs/keys.md): the words for the run page, the
 * number for the runs list, and the sum for the ritual page. A billed cost is
 * one a key paid (`harness`). A notional cost is a plan run's API equivalent
 * that nobody billed. Pure: the tests read the text.
 */

import type { RunCostView, RunRow } from "../../../src/web/api.ts";

/** The window of "Cost, last 30 days". */
export const COST_DAYS = 30;
const DAY_MS = 24 * 3_600_000;

/** The word of a source that nobody billed. */
const NOTIONAL = "notional";

/** A cost that is not a bill: a plan run's API-equivalent figure. */
export function isNotional(cost: RunCostView | null): boolean {
  return cost !== null && cost.source === NOTIONAL;
}

/** The number only: two decimals, "< 0.01" for an amount above zero and below one cent. */
export function costNumber(usd: number): string {
  if (usd > 0 && usd < 0.01) return "< 0.01";
  return usd.toFixed(2);
}

/** The cost of a run as the Cost fact says it: the amount, then what kind of figure it is. Null when no cost was recorded. */
export function costFact(cost: RunCostView | null): { amount: string; note: string } | null {
  if (cost === null) return null;
  const amount = `${costNumber(cost.usd)} USD`;
  if (isNotional(cost)) return { amount, note: "not billed (plan login, API equivalent)" };
  if (cost.source === "harness") return { amount, note: "reported by the harness" };
  return { amount, note: "" };
}

/** The Login fact: "key a1b2c3d4e5f6" or "Claude plan"; null when the run recorded no login. */
export function loginFact(row: Pick<RunRow, "login" | "key">): string | null {
  if (row.login === "plan") return "Claude plan";
  if (row.login === "key") return row.key === null ? "key" : `key ${row.key}`;
  return null;
}

/** The sum of the billed costs of runs started in the last 30 days before `now` (ms); null when no billed cost exists in the window. */
export function costLast30Days(runs: readonly Pick<RunRow, "cost" | "startedAt">[], now: number): number | null {
  const since = now - COST_DAYS * DAY_MS;
  let sum = 0;
  let found = false;
  for (const run of runs) {
    if (run.cost === null || run.cost.source !== "harness") continue;
    if (Date.parse(run.startedAt) < since) continue;
    sum += run.cost.usd;
    found = true;
  }
  return found ? sum : null;
}
