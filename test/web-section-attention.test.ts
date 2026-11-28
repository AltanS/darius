/**
 * The problems of the Rituals and Vigils sections (0.145.0): the rows of the
 * agenda that need a look are pulled out of the day list into the block that
 * comes first, and the headline counts them. Also the state a badge of the
 * old row words gives its mark. Pure: web/app/lib/section-attention.ts and
 * web/app/lib/agenda-state.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { Agenda, AgendaGroup, AgendaRow, WaitingRow } from "../web/app/lib/agenda.ts";

const attention = await import("../web/app/lib/section-attention.ts");
const { rowState } = await import("../web/app/lib/agenda-state.ts");
const { headlineWords } = await import("../web/app/lib/headline.ts");

function row(change: Partial<AgendaRow> & Pick<AgendaRow, "slug" | "kind">): AgendaRow {
  return {
    key: `demo/${change.kind}/${change.slug}`,
    manual: false,
    project: "demo",
    title: change.slug,
    href: `/w/demo/${change.kind}s/${change.slug}`,
    date: "2026-11-28",
    rail: null,
    state: null,
    facts: "",
    until: null,
    note: null,
    flagged: false,
    paused: false,
    overdueDays: 0,
    off: false,
    ...change,
  };
}

function waiting(change: Partial<WaitingRow> & Pick<WaitingRow, "slug">): WaitingRow {
  return { key: `demo/vigil/${change.slug}`, project: "demo", title: change.slug, href: `/w/demo/vigils/${change.slug}`, until: null, flagged: false, paused: false, state: null, note: null, ...change };
}

function agendaOf(rows: AgendaRow[], waits: WaitingRow[] = []): Agenda {
  const groups: AgendaGroup[] = [{ key: "all", kind: "today", label: "Today", rows }];
  return { groups, waiting: waits, showProject: false, next: null, overdue: 0, dueToday: 0, armed: rows.length + waits.length };
}

const LATE = { tone: "late", label: "13 days late" } as const;

test("ritual problems: waits for an answer, failed today and late, each one group, the calm rows stay", () => {
  const agenda = agendaOf([
    row({ kind: "ritual", slug: "weekly", state: LATE, overdueDays: 13, facts: "every 7 days, last done 14 Sep" }),
    row({ kind: "ritual", slug: "nightly", state: { tone: "wait", label: "Waiting for you" } }),
    row({ kind: "ritual", slug: "backup", state: { tone: "bad", label: "Failed" } }),
    row({ kind: "ritual", slug: "calm" }),
    row({ kind: "ritual", slug: "off", state: null, overdueDays: 0, off: true }),
  ]);
  const groups = attention.ritualProblems(agenda);
  assert.deepEqual(
    groups.map((group) => [group.key, group.state, group.lead, group.problems.map((problem) => problem.slug)]),
    [
      ["waits", "waits", "Waits for your answer", ["nightly"]],
      ["failed", "failed", "Failed", ["backup"]],
      ["late", "late", "Late", ["weekly"]],
    ],
  );
  assert.equal(groups[2]?.problems[0]?.sentence, "13 days late, every 7 days, last done 14 Sep");
  const calm = attention.withoutProblems(agenda, groups);
  assert.deepEqual(calm.groups[0]?.rows.map((one) => one.slug), ["calm", "off"], "a problem shows once: the calm list leaves it out");
  assert.equal(attention.problemTotal(groups), 3);
});

test("ritual headline: problems counted first, each part a link to the block", () => {
  const agenda = agendaOf([row({ kind: "ritual", slug: "a", state: LATE, overdueDays: 2 }), row({ kind: "ritual", slug: "b", state: LATE, overdueDays: 1 }), row({ kind: "ritual", slug: "c", state: { tone: "bad", label: "Failed" } })]);
  const parts = attention.ritualHeadParts(attention.ritualProblems(agenda), "demo");
  assert.equal(headlineWords(parts), "1 ritual failed and 2 rituals late");
  assert.deepEqual(parts.map((part) => part.to), [{ to: "section", ws: "demo", section: "rituals", hash: "attention" }, { to: "section", ws: "demo", section: "rituals", hash: "attention" }]);
  assert.deepEqual(attention.ritualHeadParts([], null), []);
});

test("vigil problems: a flagged vigil leads, a paused one is snoozed and stays calm, a late one with no flag is late", () => {
  const agenda = agendaOf(
    [
      row({ kind: "vigil", slug: "deploy", flagged: true, state: { tone: "bad", label: "Flagged" }, note: "step 3 failed, exit 1", until: "release tag" }),
      row({ kind: "vigil", slug: "snoozed", flagged: true, paused: true, state: { tone: "idle", label: "Paused until 20 Oct" } }),
      row({ kind: "vigil", slug: "overdue", state: { tone: "late", label: "3 days late" }, overdueDays: 3 }),
      row({ kind: "vigil", slug: "fine" }),
    ],
    [waiting({ slug: "open-ended", flagged: true, state: { tone: "bad", label: "Check broken" }, note: "timeout" }), waiting({ slug: "plain" })],
  );
  const groups = attention.vigilProblems(agenda);
  assert.deepEqual(
    groups.map((group) => [group.key, group.problems.map((problem) => problem.slug)]),
    [
      ["flagged", ["deploy", "open-ended"]],
      ["late", ["overdue"]],
    ],
  );
  assert.equal(groups[0]?.problems[0]?.sentence, "Flagged: step 3 failed, exit 1, waits for release tag");
  assert.equal(groups[0]?.problems[1]?.sentence, "Check broken: timeout");
  assert.equal(groups[1]?.problems[0]?.sentence, "3 days late");
  const calm = attention.withoutProblems(agenda, groups);
  assert.deepEqual(calm.groups[0]?.rows.map((one) => one.slug), ["snoozed", "fine"]);
  assert.deepEqual(calm.waiting.map((one) => one.slug), ["plain"]);
  assert.equal(headlineWords(attention.vigilHeadParts(groups, null)), "2 flagged vigils and 1 vigil late");
});

test("the verb agrees with the count, and a list page asks for the whole list with all=1", () => {
  assert.equal(attention.lookVerb(1), "needs a look");
  assert.equal(attention.lookVerb(2), "need a look");
  assert.equal(attention.withAll("/w/demo/candles"), "/w/demo/candles?all=1");
  assert.equal(attention.withAll("/findings?view=open"), "/findings?view=open&all=1");
  assert.equal(attention.readAll(new URLSearchParams("all=1")), true);
  assert.equal(attention.readAll(new URLSearchParams("")), false);
});

test("row state: a word of the old rows is the state it names; a date is next due; a quiet word is quiet", () => {
  assert.deepEqual(rowState({ tone: "late", label: "13 days late" }), { state: "late", label: "13 days late" });
  assert.deepEqual(rowState({ tone: "run", label: "Checking" }), { state: "running", label: "Checking" });
  assert.deepEqual(rowState({ tone: "gold", label: "Due today" }), { state: "due-today", label: "Due today" });
  assert.deepEqual(rowState({ tone: "bad", label: "Check broken" }), { state: "failed", label: "Check broken" });
  assert.deepEqual(rowState({ tone: "wait", label: "Waiting for you" }), { state: "waits", label: "Waiting for you" });
  assert.deepEqual(rowState({ tone: "idle", label: "Paused until 20 Oct" }), { state: "off", label: "Paused until 20 Oct" });
  assert.deepEqual(rowState({ tone: "idle", label: "Fri 2 Oct" }), { state: "next-due", label: "Fri 2 Oct" });
  assert.deepEqual(rowState({ tone: "idle", label: "tomorrow" }), { state: "next-due", label: "tomorrow" });
  assert.deepEqual(rowState({ tone: "idle", label: "No schedule" }), { state: "quiet", label: "No schedule" });
  assert.deepEqual(rowState({ tone: "ok", label: "Held" }), { state: "ok", label: "Held" });
});
