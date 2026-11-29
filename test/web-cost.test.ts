/**
 * Cost on the run pages and the words for the key skip and failure reasons
 * (0.146.0): `runRows` reads the `run.cost` lines and the `failure` of a
 * run, web/app/lib/cost.ts words them, and web/app/lib/reasons.ts says the
 * reasons in plain words.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RunRow } from "../src/web/api.ts";
import { costFact, costLast30Days, costNumber, isNotional, loginFact } from "../web/app/lib/cost.ts";
import { failureSentence, skipLabel, skipSentence } from "../web/app/lib/reasons.ts";
import { runWord } from "../web/app/lib/state-words.ts";
import { outcomeTone } from "../web/app/lib/tone.ts";
import { lastRunWord } from "../web/app/lib/lists.ts";
import { FAILED_OUTCOMES, healthOf, isFailedOutcome, type HealthFacts } from "../src/web/health.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-web-cost-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");

const { appendLine, readLedger } = await import("../src/core/ledger.ts");
const { openProject } = await import("../src/core/store.ts");
const { runRows } = await import("../src/web/status.ts");

const KEY_PRINT = "a1b2c3d4e5f6";
const NOW = Date.parse("2026-11-28T12:00:00.000Z");
const DAY = 24 * 3_600_000;

function iso(ago: number): string {
  return new Date(NOW - ago).toISOString();
}

test("the cost number has two decimals, and below one cent it says so", () => {
  assert.equal(costNumber(0.42), "0.42");
  assert.equal(costNumber(12), "12.00");
  assert.equal(costNumber(1.005), "1.00");
  assert.equal(costNumber(0.01), "0.01");
  assert.equal(costNumber(0.0099), "< 0.01");
  assert.equal(costNumber(0.0001), "< 0.01");
  assert.equal(costNumber(0), "0.00", "an exact zero is a zero, not a fraction of a cent");
});

test("the Cost fact says the amount and where the figure comes from", () => {
  assert.deepEqual(costFact({ usd: 0.42, source: "harness" }), { amount: "0.42 USD", note: "reported by the harness" });
  assert.deepEqual(costFact({ usd: 0.42, source: "notional" }), { amount: "0.42 USD", note: "not billed (plan login, API equivalent)" });
  assert.deepEqual(costFact({ usd: 0.003, source: "harness" }), { amount: "< 0.01 USD", note: "reported by the harness" });
  assert.equal(costFact(null), null, "no cost was recorded");
  assert.equal(isNotional({ usd: 1, source: "notional" }), true);
  assert.equal(isNotional({ usd: 1, source: "harness" }), false);
  assert.equal(isNotional(null), false);
});

test("the Login fact is the key's fingerprint or the Claude plan", () => {
  assert.equal(loginFact({ login: "key", key: KEY_PRINT }), `key ${KEY_PRINT}`);
  assert.equal(loginFact({ login: "plan", key: null }), "Claude plan");
  assert.equal(loginFact({ login: null, key: null }), null);
});

test("Cost, last 30 days sums the billed costs of the window and nothing else", () => {
  const run = (cost: RunRow["cost"], ago: number): Pick<RunRow, "cost" | "startedAt"> => ({ cost, startedAt: iso(ago) });
  const runs = [
    run({ usd: 0.5, source: "harness" }, 1 * DAY),
    run({ usd: 1.25, source: "harness" }, 29 * DAY),
    run({ usd: 9, source: "notional" }, 2 * DAY),
    run({ usd: 7, source: "harness" }, 31 * DAY),
    run(null, 3 * DAY),
  ];
  assert.equal(costLast30Days(runs, NOW), 1.75, "notional and older costs are not counted");
  assert.equal(costLast30Days([run({ usd: 3, source: "notional" }, DAY), run(null, DAY)], NOW), null, "no billed cost: no figure");
  assert.equal(costLast30Days([], NOW), null);
  assert.equal(costLast30Days([run({ usd: 0, source: "harness" }, DAY)], NOW), 0, "a billed run of zero is a sum of zero");
});

test("runRows carries the cost, the login, the key and the failure reason of a run", () => {
  const project = openProject("web-cost", { create: true });
  const paid = "01JCOST0000000000000000001";
  const resumed = "01JCOST0000000000000000002";
  const plan = "01JCOST0000000000000000003";
  const failed = "01JCOST0000000000000000004";
  const plain = "01JCOST0000000000000000005";
  appendLine(project, { who: "timer", type: "run.started", item: "ritual/daily", run: paid });
  appendLine(project, { who: "timer", type: "run.cost", item: "ritual/daily", run: paid, cost_usd: 0.4, cost_source: "harness", login: "key", key: KEY_PRINT, provider: "anthropic" });
  appendLine(project, { who: "timer", type: "run.started", item: "ritual/daily", run: resumed });
  appendLine(project, { who: "timer", type: "run.cost", item: "ritual/daily", run: resumed, cost_usd: 0.25, cost_source: "harness", login: "key", key: KEY_PRINT, provider: "anthropic" });
  appendLine(project, { who: "timer", type: "run.cost", item: "ritual/daily", run: resumed, cost_usd: 0.25, cost_source: "harness", login: "key", key: KEY_PRINT, provider: "anthropic" });
  appendLine(project, { who: "timer", type: "run.started", item: "ritual/daily", run: plan });
  appendLine(project, { who: "timer", type: "run.cost", item: "ritual/daily", run: plan, cost_usd: 0.31, cost_source: "notional", login: "plan", provider: "anthropic" });
  appendLine(project, { who: "timer", type: "run.started", item: "ritual/daily", run: failed });
  appendLine(project, { who: "timer", type: "run.cost", item: "ritual/daily", run: failed, cost_source: "none", login: "key", key: KEY_PRINT, provider: "anthropic" });
  appendLine(project, { who: "timer", type: "run.completed", item: "ritual/daily", run: failed, outcome: "failed", failure: "no-credit" });
  appendLine(project, { who: "timer", type: "run.started", item: "ritual/daily", run: plain });
  const rows = new Map(runRows(readLedger(project)).map((row) => [row.run, row]));
  assert.deepEqual([rows.get(paid)?.cost, rows.get(paid)?.login, rows.get(paid)?.key], [{ usd: 0.4, source: "harness" }, "key", KEY_PRINT]);
  assert.equal(rows.get(resumed)?.cost?.usd, 0.5, "a resumed run adds the lines up");
  assert.deepEqual([rows.get(plan)?.cost, rows.get(plan)?.login, rows.get(plan)?.key], [{ usd: 0.31, source: "notional" }, "plan", null]);
  assert.deepEqual([rows.get(failed)?.cost, rows.get(failed)?.login, rows.get(failed)?.failure], [null, "key", "no-credit"], "a figureless run has no cost; the failure reason is kept");
  assert.deepEqual([rows.get(plain)?.cost, rows.get(plain)?.login, rows.get(plain)?.key, rows.get(plain)?.failure], [null, null, null, null]);
});

test("the five skip reasons are worded in plain words with what to do", () => {
  const reasons = ["no-key", "key-blocked", "key-unreadable", "budget-used-up", "plan-limit"];
  for (const reason of reasons) {
    const sentence = skipSentence(reason) ?? "";
    assert.match(sentence, /\.$/u, reason);
    assert.doesNotMatch(sentence, /—|\bhost\b|\bproject\b|\bdjinn\b/iu, `${reason}: the web app says machine and workspace`);
    assert.ok(skipLabel(reason) !== null, reason);
  }
  assert.equal(skipSentence("no-key"), "No key is set for this workspace. Set one in Settings, Keys.");
  assert.equal(skipSentence("box-broken"), null, "a reason this file does not word stays unworded");
  assert.equal(skipLabel("budget-used-up"), "budget used up");
});

test("the five failure reasons are worded; no reason and an unknown reason give no sentence", () => {
  for (const reason of ["key-rejected", "no-credit", "plan-limit", "rate-limit", "spend-limit"]) {
    const sentence = failureSentence(reason) ?? "";
    assert.match(sentence, /\.$/u, reason);
    assert.doesNotMatch(sentence, /—|\bhost\b|\bproject\b|\bdjinn\b/iu, reason);
  }
  assert.match(failureSentence("rate-limit") ?? "", /Nothing is blocked/u);
  assert.equal(failureSentence("spend-limit"), "The run stopped at its spend limit. Nothing is blocked. The default is 5 USD for one run. Set max_usd in the profile if the run needs more.");
  assert.equal(failureSentence(null), null);
  assert.equal(failureSentence("something-new"), null);
});

test("the key skip reasons are failing outcomes in the red tone, with their words in a list and in a run state", () => {
  for (const reason of ["no-key", "key-blocked", "key-unreadable", "budget-used-up", "plan-limit"]) {
    assert.ok(FAILED_OUTCOMES.has(reason), reason);
    assert.equal(isFailedOutcome(reason), true, reason);
    assert.equal(outcomeTone(reason), "bad", reason);
    assert.equal(lastRunWord(reason).tone, "bad", reason);
  }
  assert.equal(lastRunWord("no-key").label, "no key");
  const run: RunRow = { run: "r", item: "ritual/a", phase: "closed", outcome: "budget-used-up", startedAt: "2026-11-28T01:00:00Z", endedAt: "2026-11-28T01:01:00Z", who: "timer", questions: [], findingsSha: null, result: null, acknowledged: null, followUpOf: null, startedBy: "timer", ackKind: null, host: "host-a", cost: null, login: null, key: null, failure: null };
  assert.deepEqual(runWord(run, false), { tone: "bad", label: "Budget used up" });
});

test("a workspace that cannot start a ritual for a key says so in short words", () => {
  const facts: HealthFacts = { error: null, candlesHigh: 0, candlesLow: 0, vigilsFlagged: 0, vigilsDue: 0, ritualsFailing: 0, ritualsFailedOnce: 0, ritualsLate: 0, runsHeld: 0, findingsNeedYou: 0, activeRituals: 1, openVigils: 0, lastActivity: iso(3_600_000), treeConflicts: 0, cannotStart: [] };
  const words: ReadonlyArray<readonly [string, string]> = [
    ["no-key", "no key set"],
    ["key-blocked", "key blocked"],
    ["key-unreadable", "key unreadable"],
    ["budget-used-up", "key budget used up"],
    ["plan-limit", "plan limit reached"],
  ];
  for (const [reason, phrase] of words) assert.deepEqual(healthOf({ ...facts, cannotStart: [reason] }, NOW), { health: "needs-you", reasons: [phrase] }, reason);
});
