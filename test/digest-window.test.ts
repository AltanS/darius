/**
 * The window of the daily digest (0.153.0, src/core/digest-daily.ts, `dailyDigest`): from the send time of the local
 * day before to the send time of today, both edges from one local-time function. On a day with a clock change the
 * window is 23 or 25 hours long, and the end of one window is the start of the next: no hour twice, none missed.
 * The time zone is set for this test process only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

process.env.TZ = "Europe/Berlin";

const { dailyDigest, momentOf } = await import("../src/core/digest-daily.ts");

import type { collectDigest } from "../src/core/digest.ts";

const HOUR = 3_600_000;

const empty = (window: Parameters<typeof collectDigest>[0]): ReturnType<typeof collectDigest> => ({
  since: window.since.toISOString(),
  until: window.until.toISOString(),
  workspaces: [],
  totals: { total: 0, complete: 0, failed: 0, held: 0, running: 0, abandoned: 0, other: 0, billedUsd: 0, notionalUsd: 0, stopped: 0, partial: 0, failures: {}, blocked: 0, lit: 0 },
  keys: [],
  inbox: { total: 0, counts: { hold: 0, question: 0, "failed-run": 0, "stuck-run": 0, candle: 0, vigil: 0, "key-blocked": 0, "unreadable-project": 0 }, first: [] },
});

/** The windows of the days from `first` for `days` days, as [since, until] in ms. */
function windows(first: Date, days: number, at: string): [number, number][] {
  return Array.from({ length: days }, (_, index) => {
    const now = new Date(first.getFullYear(), first.getMonth(), first.getDate() + index, 12, 0);
    const digest = dailyDigest(now, at, empty);
    return [Date.parse(digest.since), Date.parse(digest.until)];
  });
}

test("the zone of the test is Europe/Berlin", () => {
  assert.equal(new Date(2026, 2, 29, 12).getTimezoneOffset(), -120, "summer time");
  assert.equal(new Date(2026, 0, 15, 12).getTimezoneOffset(), -60, "winter time");
});

for (const [name, first, lengths] of [
  ["spring (2026-03-29, clocks forward)", new Date(2026, 2, 27), [24, 24, 23, 24, 24]],
  ["autumn (2026-10-25, clocks back)", new Date(2026, 9, 23), [24, 24, 25, 24, 24]],
] as const) {
  for (const at of ["07:30", "02:30", "00:00", "23:30"]) {
    test(`${name} at ${at}: the windows meet, no hour twice and none missed`, () => {
      const list = windows(first, 5, at);
      for (let index = 1; index < list.length; index += 1) assert.equal(list[index]?.[0], list[index - 1]?.[1], "the start of a window is the end of the one before");
      const sizes = list.map(([since, until]) => (until - since) / HOUR);
      if (at === "07:30" || at === "23:30") assert.deepEqual(sizes, [...lengths], `${at} on the change day`);
      assert.equal(
        list.reduce((sum, [since, until]) => sum + (until - since), 0),
        (list.at(-1)?.[1] ?? 0) - (list[0]?.[0] ?? 0),
        "the sum of the windows is the whole span",
      );
    });
  }
}

test("a window is not until minus 24 hours: on the change day that rule would repeat or miss an hour", () => {
  const now = new Date(2026, 2, 29, 12, 0);
  const digest = dailyDigest(now, "07:30", empty);
  assert.equal(Date.parse(digest.until) - Date.parse(digest.since), 23 * HOUR);
  assert.equal(Date.parse(digest.since), momentOf(now, "07:30", -1).getTime());
  assert.notEqual(Date.parse(digest.since), Date.parse(digest.until) - 24 * HOUR);
});
