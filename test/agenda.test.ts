/**
 * The agenda of the web app (web/app/lib/agenda.ts): every active ritual once
 * at its next date, dated vigils among them, event vigils apart. Pure data in,
 * plain data out, so no handler and no build is needed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { ProjectStatus, RitualRow, RunRow, VigilRow } from "../src/web/api.ts";
import { buildAgenda, nextLine, phoneHidden, vigilsDue, type Agenda } from "../web/app/lib/agenda.ts";
import { tabCounts } from "../web/app/lib/scope.ts";
import { asksYou, cadenceText, runState } from "../web/app/lib/view.ts";

const TODAY = "2026-09-30";

function ritual(slug: string, extra: Partial<RitualRow> = {}): RitualRow {
  return {
    slug,
    title: slug,
    lifecycle: "active",
    mode: "off",
    cadence: "7d",
    nextDue: null,
    isDue: false,
    overdueDays: 0,
    skill: null,
    profile: null,
    host: null,
    lastCompleted: null,
    heldRun: null,
    openRun: null,
    failedToday: null,
    source: null,
    defCommit: null,
    defHost: null,
    defAt: null,
    defDirty: false,
    at: null,
    zone: null,
    args: null,
    timeout: null,
    nextDueAt: null,
    warnings: [],
    ...extra,
  };
}

function vigil(slug: string, extra: Partial<VigilRow> = {}): VigilRow {
  return { slug, title: slug, state: "armed", verdict: null, flagged: false, lastOutcome: null, due: null, until: null, lastFailure: null, failKind: null, paused: false, pausedUntil: null, ...extra };
}

function project(name: string, rituals: RitualRow[], vigils: VigilRow[] = [], runs: RunRow[] = []): ProjectStatus {
  return { name, icon: null, checkout: null, maxMode: null, lastSync: null, rituals, runs, vigils, milestones: [], milestonesArchived: 0, findings: { needsYou: 0, open: 0 }, candles: { lit: 0 }, error: null };
}

function build(projects: ProjectStatus[]): Agenda {
  return buildAgenda({ projects, today: TODAY });
}

function labels(agenda: Agenda): string[] {
  return agenda.groups.map((group) => group.label);
}

function titles(agenda: Agenda, label: string): string[] {
  return agenda.groups.find((group) => group.label === label)?.rows.map((row) => row.title) ?? [];
}

const SAMPLE = project(
  "shop",
  [
    ritual("late-most", { mode: "report", nextDue: "2026-09-17", overdueDays: 13 }),
    ritual("late-less", { mode: "report", nextDue: "2026-09-25", overdueDays: 5 }),
    ritual("due-hand", { nextDue: TODAY, isDue: true }),
    ritual("due-djinn", { mode: "report", skill: "due-djinn", nextDue: TODAY, isDue: true }),
    ritual("next-day", { nextDue: "2026-10-01" }),
    ritual("in-six", { nextDue: "2026-10-06" }),
    ritual("in-forty", { nextDue: "2026-11-09", cadence: "180d" }),
    ritual("loose", { cadence: null }),
    ritual("gone", { lifecycle: "retired", nextDue: "2026-10-02" }),
  ],
  [
    vigil("dated-late", { due: "2026-09-29", flagged: true, lastOutcome: "failed" }),
    vigil("dated-today", { due: TODAY, until: "the batch" }),
    vigil("dated-far", { due: "2027-02-26" }),
    vigil("event-a", { until: "the first real batch" }),
    vigil("event-flagged", { flagged: true, until: "the next deploy" }),
    vigil("closed-one", { state: "closed", due: "2026-10-03" }),
  ],
);

test("every active ritual appears exactly once, retired ones never", () => {
  const agenda = build([SAMPLE]);
  const rows = agenda.groups.flatMap((group) => group.rows).filter((row) => row.kind !== "vigil");
  const slugs = rows.map((row) => row.slug).toSorted();
  assert.deepEqual(slugs, ["due-djinn", "due-hand", "in-forty", "in-six", "late-less", "late-most", "loose", "next-day"]);
});

test("the groups run from Overdue through the days to Later and No schedule", () => {
  const agenda = build([SAMPLE]);
  assert.deepEqual(labels(agenda), ["Overdue", "Today", "Tomorrow", "Tue 6 Oct", "Later", "No schedule"]);
  assert.deepEqual(agenda.groups.map((group) => group.kind), ["overdue", "today", "tomorrow", "day", "later", "none"]);
});

test("Overdue runs from the most overdue; other groups put rituals darius runs first, then the title", () => {
  const agenda = build([SAMPLE]);
  assert.deepEqual(titles(agenda, "Overdue"), ["late-most", "late-less", "dated-late"]);
  assert.deepEqual(titles(agenda, "Today"), ["due-djinn", "dated-today", "due-hand"], "the ritual darius runs first, then by title");
  assert.equal(agenda.groups[1]?.rows[0]?.kind, "ritual", "the ritual darius runs leads Today");
});

test("vigils: dated ones join the agenda, event ones wait apart, closed ones vanish", () => {
  const agenda = build([SAMPLE]);
  const dated = agenda.groups.flatMap((group) => group.rows).filter((row) => row.kind === "vigil").map((row) => row.slug);
  assert.deepEqual(dated.toSorted(), ["dated-far", "dated-late", "dated-today"]);
  assert.deepEqual(agenda.waiting.map((row) => row.slug), ["event-flagged", "event-a"], "flagged first");
  assert.equal(agenda.armed, 5);
  const late = agenda.groups[0]?.rows.find((row) => row.slug === "dated-late");
  assert.equal(late?.note, "last check failed, 1 day late");
  assert.equal(late?.state?.label, "Flagged");
  assert.equal(late?.rail, "bad");
  assert.equal(late?.overdueDays, 1);
});

function failure(extra: Partial<NonNullable<VigilRow["lastFailure"]>>): NonNullable<VigilRow["lastFailure"]> {
  return { index: 1, text: "the page loads", exit: 1, outcome: "fail", at: "2026-09-30T04:31:00.000Z", failKind: "unknown", ...extra };
}

test("a flagged vigil says which step failed, when, and why; a paused one says until when", () => {
  const vigils = [
    vigil("pending", { due: "2026-09-29", flagged: true, lastOutcome: "failed", failKind: "pending", lastFailure: failure({ failKind: "pending" }) }),
    vigil("broken", { due: TODAY, flagged: true, lastOutcome: "failed", failKind: "broken", lastFailure: failure({ outcome: "timeout", exit: null, failKind: "broken" }) }),
    vigil("unknown", { due: TODAY, flagged: true, lastOutcome: "failed", failKind: "unknown", lastFailure: failure({ at: "2026-09-29T04:31:00.000Z" }) }),
    vigil("snoozed", { due: "2026-09-29", flagged: true, lastOutcome: "failed", failKind: "broken", paused: true, pausedUntil: "2026-10-20", lastFailure: failure({ failKind: "broken" }) }),
    vigil("waiting", { flagged: true, lastOutcome: "failed", failKind: "pending", until: "the batch", lastFailure: failure({ failKind: "pending" }) }),
  ];
  const agenda = buildAgenda({ projects: [project("shop", [], vigils)], today: TODAY, offset: 120 });
  const rows = new Map(agenda.groups.flatMap((group) => group.rows).map((row) => [row.slug, row]));
  assert.deepEqual([rows.get("pending")?.state, rows.get("pending")?.rail, rows.get("pending")?.note], [{ tone: "wait", label: "Pending" }, "wait", "step 1 failed, exit 1, 06:31, 1 day late"]);
  assert.deepEqual([rows.get("broken")?.state, rows.get("broken")?.rail, rows.get("broken")?.note], [{ tone: "bad", label: "Check broken" }, "bad", "step 1 timed out, 06:31"]);
  assert.deepEqual([rows.get("unknown")?.state, rows.get("unknown")?.note], [{ tone: "bad", label: "Flagged" }, "step 1 failed, exit 1, 29 Sep 06:31"]);
  assert.deepEqual([rows.get("snoozed")?.state, rows.get("snoozed")?.rail], [{ tone: "idle", label: "Paused until 20 Oct" }, null]);
  assert.equal(rows.get("snoozed")?.note, "step 1 failed, exit 1, 06:31, 1 day late", "the days late and the failure stay in the note");
  assert.deepEqual([agenda.waiting[0]?.state, agenda.waiting[0]?.note, agenda.waiting[0]?.href], [{ tone: "wait", label: "Pending" }, "step 1 failed, exit 1, 06:31", "/w/shop/vigils/waiting"]);
  assert.equal(rows.get("pending")?.href, "/w/shop/vigils/pending", "a row links to the vigil page");
});

test("the counts and the Next line: overdue first, then the first thing that is not overdue", () => {
  const agenda = build([SAMPLE]);
  assert.equal(agenda.overdue, 3, "two rituals and one dated vigil");
  assert.equal(agenda.dueToday, 3);
  assert.equal(agenda.next?.title, "due-djinn");
  assert.deepEqual(nextLine(agenda, TODAY), { title: "due-djinn", href: "/w/shop/rituals/due-djinn", kind: "ritual", manual: false, when: "today", isToday: true });
  const quiet = build([project("shop", [ritual("only", { nextDue: "2026-10-01" })])]);
  const tomorrow = nextLine(quiet, TODAY);
  assert.equal(tomorrow?.when, "tomorrow");
  assert.equal(tomorrow?.isToday, false);
  assert.equal(tomorrow?.manual, true, "a ritual in mode off is manual: the Next line shows the ritual icon, the manual modifier is on the row");
  assert.equal(nextLine(build([project("shop", [])]), TODAY), null);
  const long = build([project("shop", [ritual("long", { title: "Partner App of the Month booking ends (no date window exists)", nextDue: "2026-10-01" })])]);
  assert.equal(nextLine(long, TODAY)?.title, "Partner App of the Month booking ends (no date window exists)", "the title is whole: the page wraps it");
  assert.equal(nextLine(build([project("shop", [ritual("far", { nextDue: "2026-11-15" })])]), TODAY)?.when, "15 Nov");
});

test("running and held djinns sit in Today with their state word; a failure today waits until tomorrow", () => {
  const agenda = build([
    project("shop", [
      ritual("runs", { mode: "report", skill: "runs", nextDue: TODAY, openRun: "r1" }),
      ritual("holds", { mode: "report", skill: "holds", nextDue: "2026-09-20", overdueDays: 10, heldRun: "r2" }),
      ritual("broke", { mode: "report", skill: "broke", nextDue: TODAY, isDue: true, failedToday: { run: "r3", acknowledged: null } }),
    ]),
  ]);
  assert.deepEqual(titles(agenda, "Today"), ["holds", "runs"]);
  assert.deepEqual(agenda.groups.find((group) => group.label === "Today")?.rows.map((row) => row.state?.label), ["Waits for your answer", "Running"]);
  assert.deepEqual(titles(agenda, "Tomorrow"), ["broke"]);
  assert.equal(agenda.groups.find((group) => group.label === "Tomorrow")?.rows[0]?.state?.label, "Failed");
  assert.equal(agenda.overdue, 0, "a held djinn is not overdue");
  assert.equal(agenda.dueToday, 0, "running and held rows are not due today");
});

test("a complete run that asks the operator something shows as Asks you", () => {
  const asks: RunRow = {
    run: "01ASK",
    item: "ritual/report",
    phase: "closed",
    outcome: "complete",
    startedAt: "2026-09-30T05:00:00.000Z",
    endedAt: "2026-09-30T05:04:00.000Z",
    who: "timer",
    questions: [],
    findingsSha: "x",
    result: { status: "attention", questions: 1, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, fixed: 0 },
    acknowledged: null,
    followUpOf: null,
    startedBy: "timer",
    ackKind: null,
    cost: null,
    login: null,
    key: null,
    failure: null,
  };
  const agenda = build([project("shop", [ritual("report", { mode: "report", skill: "report", nextDue: "2026-10-01" })], [], [asks])]);
  assert.equal(agenda.groups[0]?.rows[0]?.state?.label, "Waits for your answer");
});

test("the project name shows only when more than one project contributes", () => {
  assert.equal(build([SAMPLE]).showProject, false);
  const other = project("docs", [ritual("x", { nextDue: "2026-10-01" })]);
  assert.equal(build([SAMPLE, other]).showProject, true);
  assert.equal(build([SAMPLE, project("empty", [])]).showProject, false, "a project without rows does not count");
});

test("cadence and last done are in words", () => {
  const row = build([project("shop", [ritual("a", { cadence: "1d", nextDue: "2026-10-01", lastCompleted: "2026-09-14" })])]).groups[0]?.rows[0];
  assert.equal(row?.facts, "every day, last done 14 Sep");
  assert.equal(cadenceText("7d"), "every 7 days");
  assert.equal(cadenceText("1w"), "every week");
  assert.equal(cadenceText("3m"), "every 3 months");
  assert.equal(cadenceText("180d"), "every 180 days");
  assert.equal(cadenceText(null), null);
  const never = build([project("shop", [ritual("b", { cadence: null })])]).groups[0]?.rows[0];
  assert.equal(never?.facts, "not done yet");
});

test("the horizon: day 14 has its own group, day 15 is Later", () => {
  const agenda = build([project("shop", [ritual("edge", { nextDue: "2026-10-14" }), ritual("past", { nextDue: "2026-10-15" })])]);
  assert.deepEqual(labels(agenda), ["Wed 14 Oct", "Later"]);
});

test("a phone shows Overdue, Today and Tomorrow in full, then six more rows", () => {
  const many = Array.from({ length: 10 }, (_, index) => ritual(`later-${String(index).padStart(2, "0")}`, { nextDue: `2026-10-${String(3 + index).padStart(2, "0")}` }));
  const agenda = build([project("shop", [ritual("late", { mode: "report", nextDue: "2026-09-20", overdueDays: 10 }), ritual("soon", { nextDue: "2026-10-01" }), ...many])]);
  const hidden = phoneHidden(agenda);
  assert.equal(hidden.size, 4);
  assert.equal(hidden.has("shop/ritual/later-09"), true);
  assert.equal(hidden.has("shop/ritual/late"), false);
  assert.equal(hidden.has("shop/ritual/soon"), false);
});

test("a late ritual with mode off is not overdue: it sits in the quiet Off group, after the others, and no count shows it", () => {
  const shop = project("shop", [
    ritual("hand-late", { nextDue: "2026-09-20", overdueDays: 10 }),
    ritual("djinn-late", { mode: "report", skill: "djinn-late", nextDue: "2026-09-25", overdueDays: 5 }),
    ritual("loose", { cadence: null }),
  ]);
  const agenda = build([shop]);
  assert.deepEqual(agenda.groups.map((group) => group.kind), ["overdue", "none", "off"]);
  assert.deepEqual(titles(agenda, "Overdue"), ["djinn-late"]);
  assert.deepEqual(titles(agenda, "Off"), ["hand-late"], "still listed");
  const off = agenda.groups.find((group) => group.kind === "off")?.rows[0];
  assert.equal(off?.state, null, "no late word");
  assert.equal(off?.rail, null);
  assert.equal(off?.overdueDays, 0);
  assert.equal(agenda.overdue, 1, "the late tile counts the ritual darius runs only");
  assert.equal(build([project("shop", [ritual("hand-late", { nextDue: "2026-09-20", overdueDays: 10 })])]).overdue, 0);
  assert.equal(tabCounts([shop], TODAY).rituals, 1, "the Rituals badge too");
  assert.equal(tabCounts([project("shop", [ritual("hand-late", { nextDue: "2026-09-20", overdueDays: 10 })])], TODAY).rituals, 0);
  assert.equal(nextLine(build([project("shop", [ritual("hand-late", { nextDue: "2026-09-20", overdueDays: 10 })])]), TODAY), null, "the Next line skips it");
  const phone = build([project("shop", [ritual("hand-late", { nextDue: "2026-09-20", overdueDays: 10 })])]);
  assert.equal(phoneHidden(phone).size, 0);
});

test("a ritual with mode off that is due today or later keeps its day group", () => {
  const agenda = build([project("shop", [ritual("today-hand", { nextDue: TODAY, isDue: true }), ritual("soon-hand", { nextDue: "2026-10-01" })])]);
  assert.deepEqual(labels(agenda), ["Today", "Tomorrow"]);
});

test("the vigils due count is the late plus the due-today vigils, and leaves out event vigils and far ones", () => {
  const vigils = [vigil("late", { due: "2026-09-29" }), vigil("today", { due: TODAY }), vigil("far", { due: "2027-01-01" }), vigil("event", { until: "a batch" }), vigil("done", { state: "closed", due: TODAY })];
  const shop = project("shop", [], vigils);
  assert.equal(vigilsDue([shop], TODAY), 2);
  assert.equal(vigilsDue([shop], TODAY), tabCounts([shop], TODAY).vigils, "the same number as the Vigils badge");
  assert.equal(build([shop]).armed, 4, "the Vigils page still counts every armed vigil");
  assert.equal(vigilsDue([project("shop", [], [vigil("event", { until: "a batch" })])], TODAY), 0);
});

// --- a question card goes away when a newer complete run replaces it ------------------------

const RESULT = { status: "attention" as const, questions: 1, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, fixed: 0 };

function run(id: string, startedAt: string, extra: Partial<RunRow> = {}): RunRow {
  return { run: id, item: "ritual/report", phase: "closed", outcome: "complete", startedAt, endedAt: startedAt, who: "timer", questions: [], findingsSha: "x", result: RESULT, acknowledged: null, followUpOf: null, startedBy: "timer", ackKind: null, cost: null, login: null, key: null, failure: null, ...extra };
}

const OLD_ASKS = run("01OLD", "2026-09-29T05:00:00.000Z");
const NEWER = (extra: Partial<RunRow> = {}): RunRow => run("01NEW", "2026-09-30T05:00:00.000Z", { result: null, ...extra });

test("asksYou: a complete run with open questions asks, until a newer complete run of the same ritual replaces it", () => {
  assert.equal(asksYou(OLD_ASKS, [OLD_ASKS]), true);
  assert.equal(asksYou(OLD_ASKS, [NEWER(), OLD_ASKS]), false, "a newer complete run hides it");
  assert.equal(asksYou(OLD_ASKS, [NEWER({ who: "darius" }), OLD_ASKS]), false, "a follow-up run is a run of the same ritual, so it counts, whoever started it");
  assert.equal(runState(OLD_ASKS, [NEWER(), OLD_ASKS]).label, "Complete", "the state word is plain too");
  assert.equal(runState(OLD_ASKS, [OLD_ASKS]).label, "Waits for your answer");
});

test("asksYou: a newer run that failed, is held, is still running, or belongs to another ritual or project does not hide it", () => {
  for (const other of [NEWER({ outcome: "failed" }), NEWER({ phase: "held", outcome: null }), NEWER({ phase: "running", outcome: null }), NEWER({ item: "ritual/other" })]) {
    assert.equal(asksYou(OLD_ASKS, [other, OLD_ASKS]), true, JSON.stringify([other.phase, other.outcome, other.item]));
  }
  const here = { ...OLD_ASKS, project: "shop" };
  assert.equal(asksYou(here, [{ ...NEWER(), project: "docs" }, here]), true, "another project");
  assert.equal(asksYou(here, [{ ...NEWER(), project: "shop" }, here]), false, "the same project");
  assert.equal(asksYou(OLD_ASKS, [run("01OLDER", "2026-09-28T05:00:00.000Z", { result: null }), OLD_ASKS]), true, "an older complete run does not");
  assert.equal(asksYou({ ...OLD_ASKS, acknowledged: { at: "2026-09-29T06:00:00.000Z", who: "tester", note: null } }, [OLD_ASKS]), false, "an answered run asks nothing");
});

test("the agenda row of a ritual drops Asks you once a newer complete run replaced the question", () => {
  const report = ritual("report", { mode: "report", skill: "report", nextDue: "2026-10-01" });
  const asks = build([project("shop", [report], [], [OLD_ASKS])]);
  assert.equal(asks.groups[0]?.rows[0]?.state?.label, "Waits for your answer");
  const gone = build([project("shop", [report], [], [NEWER(), OLD_ASKS])]);
  assert.equal(gone.groups[0]?.rows[0]?.state, null);
});
