/**
 * The words of the detail pages (0.145.0, web/app/lib/detail-marks.ts): the
 * state mark a state word maps to, and the one sentence under the title of a
 * run, a ritual, a vigil and a candle: the problem first. Pure.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

const { markOf, runHeadline, ritualHeadline, vigilHeadline, candleHeadline } = await import("../web/app/lib/detail-marks.ts");
const { STATE_MARKS } = await import("../web/app/lib/state-marks.ts");

test("markOf: a state word keeps its own shape, its words and its tone", () => {
  assert.deepEqual(markOf({ tone: "wait", label: "Waits for your answer" }), { state: "waits", label: "Waits for your answer", tone: "wait" });
  assert.equal(markOf({ tone: "bad", label: "Failed" }).state, "failed");
  assert.equal(markOf({ tone: "run", label: "Running" }).state, "running");
  assert.equal(markOf({ tone: "gold", label: "Due today" }).state, "due-today");
  assert.deepEqual(markOf({ tone: "late", label: "3 days late" }), { state: "late", label: "3 days late", tone: "late" });
  assert.equal(markOf({ tone: "idle", label: "Paused until 20 Oct" }).state, "off");
  assert.equal(markOf({ tone: "run", label: "In progress" }).state, "in-progress");
});

test("markOf: 'Not started' is a failure for a refused start and a quiet state for a milestone", () => {
  assert.equal(markOf({ tone: "bad", label: "Not started" }).state, "failed");
  assert.equal(markOf({ tone: "idle", label: "Not started" }).state, "not-started");
});

test("markOf: a word with no state of its own takes the shape of its tone, and every result is a known state", () => {
  for (const tone of ["ok", "wait", "bad", "run", "idle", "late", "gold"] as const) {
    const mark = markOf({ tone, label: "Something else" });
    assert.ok(mark.state in STATE_MARKS, tone);
    assert.equal(mark.label, "Something else");
    assert.equal(mark.tone, tone);
  }
});

const closed = { phase: "closed", outcome: "complete", acknowledged: null } as const;

test("runHeadline: the questions first, then the failure, then calm", () => {
  assert.equal(runHeadline({ ...closed, phase: "held", outcome: null }, 2, false), "This run waits for your answer to 2 questions.");
  assert.equal(runHeadline(closed, 1, false), "This run waits for your answer to 1 question.");
  assert.equal(runHeadline({ ...closed, outcome: "failed" }, 0, false), "This run failed. darius does not retry it, and nobody has seen it yet.");
  assert.equal(runHeadline({ ...closed, outcome: "failed", acknowledged: { who: "web:a", at: "2026-09-28T08:00:00.000Z", note: null } }, 0, false), "This run failed. Someone has seen it.");
  assert.equal(runHeadline({ ...closed, outcome: "abandoned" }, 0, false), "This run was abandoned. darius does not retry it, and nobody has seen it yet.");
  assert.equal(runHeadline({ ...closed, phase: "running", outcome: null }, 0, true), "This run is still running and may be stuck.");
  assert.equal(runHeadline(closed, 0, false), "This run is complete. Nothing needs you.");
});

const ritual = { heldRun: null, openRun: null, failedToday: null, overdueDays: 0, lifecycle: "active" } as const;

test("ritualHeadline: every problem, the worst first, then what is calm", () => {
  assert.equal(ritualHeadline({ ...ritual, heldRun: "01ABC" }, 0, false), "A run waits for your answer.");
  assert.equal(ritualHeadline({ ...ritual, overdueDays: 2 }, 3, false), "The last report asks 3 questions, it is 2 days late.");
  assert.equal(ritualHeadline({ ...ritual, failedToday: { run: "01ABC", acknowledged: null } }, 0, false), "A run failed today.");
  assert.equal(ritualHeadline({ ...ritual, failedToday: { run: "01ABC", acknowledged: { who: "w", at: "2026-09-28T08:00:00.000Z", note: null } } }, 0, false), "Nothing needs you. The timer starts it when it is due.");
  assert.equal(ritualHeadline(ritual, 0, true), "You run this ritual by hand. Nothing needs you.");
});

test("vigilHeadline and candleHeadline: the failed step and the open decision lead", () => {
  const flagged = { state: "open", flagged: true, paused: false, failKind: "broken", verdict: null } as const;
  assert.equal(vigilHeadline(flagged, { index: 3, exit: 1 }), "Step 3 failed, exit 1. Check it now.");
  assert.equal(vigilHeadline({ ...flagged, failKind: "pending" }, { index: 1, exit: 1 }), "Step 1 fails as expected while the event is still ahead, exit 1.");
  assert.equal(vigilHeadline({ ...flagged, flagged: false }, null), "This vigil is open and nothing is wrong.");
  assert.equal(vigilHeadline({ ...flagged, state: "closed", verdict: "held" }, null), "This vigil is closed: held. Nothing needs you.");
  assert.equal(candleHeadline({ status: "lit" }, true), "This candle burns and waits for your decision.");
  assert.equal(candleHeadline({ status: "out" }, false), "This candle is out. Nothing needs you.");
});

test("the detail headlines link a phrase to the block of the page that holds it", async () => {
  const { runHeadlineLinks, ritualHeadlineLinks, vigilHeadlineLinks, candleHeadlineLinks } = await import("../web/app/lib/detail-marks.ts");
  const { href } = await import("../web/app/lib/paths.ts");
  const finished = { phase: "closed" as const, outcome: "complete" as const };
  assert.deepEqual(runHeadlineLinks({ ...finished, phase: "held", outcome: null }, 2, { next: false }), [{ phrase: "your answer", hash: "needs" }]);
  assert.deepEqual(runHeadlineLinks(finished, 1, { next: false }), [{ phrase: "your answer", hash: "questions" }], "a result nobody answered");
  assert.deepEqual(runHeadlineLinks({ ...finished, outcome: "failed" }, 0, { next: true }), [{ phrase: "failed", hash: "next" }]);
  assert.deepEqual(runHeadlineLinks({ ...finished, outcome: "failed" }, 0, { next: false }), [], "no block, no link");
  assert.deepEqual(runHeadlineLinks(finished, 0, { next: true }), []);
  assert.deepEqual(ritualHeadlineLinks({ heldRun: "01ABC", failedToday: null }, 0, { next: false }), [{ phrase: "a run waits for your answer", hash: "needs" }]);
  assert.deepEqual(vigilHeadlineLinks({ state: "open", flagged: true }, { index: 3 }), [{ phrase: "Step 3", hash: "why-flagged" }]);
  assert.deepEqual(vigilHeadlineLinks({ state: "open", flagged: false }, null), []);
  assert.deepEqual(candleHeadlineLinks({ status: "lit" }, true), [{ phrase: "waits for your decision", hash: "decide" }]);
  assert.deepEqual(candleHeadlineLinks({ status: "lit" }, false), []);
  assert.equal(href({ to: "run", ws: "shop", run: "01ABC", hash: "needs" }), "/w/shop/runs/01ABC#needs", "the hash option of a detail page");
});
