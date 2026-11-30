/**
 * Needs you from the server inbox (0.154.0, web/app/lib/inbox.ts and homeView in web/app/lib/home.ts): the
 * app draws one card for each inbox item, in the order of the inbox, and counts the same items. The items here are
 * written by hand, so the tests do not depend on how the server finds them (test/inbox.test.ts proves that).
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import type { InboxItem } from "../src/core/inbox.ts";
import type { CandleRow, HostStatus, ProjectStatus, RitualRow, RunDetail, RunResult, RunResultSummary, RunRow, VigilRow } from "../src/web/api.ts";
import { homeView, needGroups, workspaceRows } from "../web/app/lib/home.ts";
import { ageLabel, needCounts, needPartsOf, scopeInbox, STALE_DAYS } from "../web/app/lib/inbox.ts";
import { href } from "../web/app/lib/paths.ts";

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const hoursAgo = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const daysAgo = (days: number): string => hoursAgo(days * 24);

function item(kind: InboxItem["kind"], owner: string | null, extra: Partial<InboxItem> = {}): InboxItem {
  const slug = extra.ref?.ritual ?? extra.ref?.vigil ?? extra.ref?.run ?? kind;
  return { id: `${kind}:${owner ?? "_global"}:${slug}`, kind, project: owner, title: `Title of ${slug}`, severity: "medium", since: hoursAgo(3), ref: {}, act: "darius inbox", href: `/w/${owner ?? "x"}/${slug}`, ...extra };
}

function ritual(slug: string): RitualRow {
  return { slug, title: `Title of ${slug}`, lifecycle: "active", mode: "report", cadence: "1d", nextDue: "2026-12-02", isDue: false, overdueDays: 0, skill: slug, profile: null, host: null, lastCompleted: null, heldRun: null, openRun: null, failedToday: null, source: null, defCommit: null, defHost: null, defAt: null, defDirty: false, at: null, zone: null, args: null, timeout: null, nextDueAt: "2026-12-02T05:00:00.000Z", warnings: [] };
}

function vigil(slug: string): VigilRow {
  return { slug, title: `Vigil ${slug}`, state: "armed", verdict: null, flagged: true, lastOutcome: "failed", due: null, until: null, lastFailure: null, failKind: "broken", paused: false, pausedUntil: null };
}

function runRow(id: string, extra: Partial<RunRow> = {}): RunRow {
  return { run: id, item: "ritual/report", phase: "closed", outcome: "complete", startedAt: hoursAgo(5), endedAt: hoursAgo(4.9), who: "timer", questions: [], findingsSha: null, result: null, acknowledged: null, followUpOf: null, startedBy: "timer", ackKind: null, host: "host-a", cost: null, login: null, key: null, failure: null, reason: null, ...extra };
}

function project(name: string, runs: RunRow[] = [], vigils: VigilRow[] = []): ProjectStatus {
  return { name, icon: null, checkout: null, maxMode: null, lastSync: null, rituals: [ritual("report")], runs, vigils, milestones: [], milestonesArchived: 0, findings: { needsYou: 0, open: 0 }, candles: { lit: 0 }, error: null };
}

function status(projects: ProjectStatus[]): HostStatus {
  return { host: "testhost", version: "9.9.9", generatedAt: new Date(NOW).toISOString(), today: "2026-12-01", utcOffset: 0, profiles: [], projects, keys: [] };
}

const FEED = { activity: [], pending: [] };

// --- the filter and the counts ------------------------------------------------------------------------

const MIXED: InboxItem[] = [
  item("hold", "shop", { ref: { run: "R1", ritual: "report" } }),
  item("question", "shop", { ref: { run: "R2", ritual: "report" } }),
  item("failed-run", "docs", { ref: { run: "R3", ritual: "report" } }),
  item("vigil", "docs", { ref: { vigil: "soak" } }),
  item("candle", "darius-selftest", { ref: { candle: "k" } }),
  item("key-blocked", null, { ref: { key: "a1b2c3d4e5f6" }, href: "/settings/keys" }),
  item("key-blocked", "shop", { ref: { key: "f6e5d4c3b2a1" }, href: "/settings/keys" }),
  item("unreadable-project", "broken"),
];

test("the filter of a workspace keeps the items of its project, and no key for all workspaces", () => {
  assert.deepEqual(scopeInbox(MIXED, { workspace: "shop", includeSelftest: false }).map((one) => one.kind), ["hold", "question", "key-blocked"]);
  assert.deepEqual(scopeInbox(MIXED, { workspace: "docs", includeSelftest: false }).map((one) => one.kind), ["failed-run", "vigil"]);
  assert.deepEqual(scopeInbox(MIXED, { workspace: "darius-selftest", includeSelftest: false }).map((one) => one.kind), ["candle"], "a self-test workspace page lists its own items");
  assert.deepEqual(scopeInbox(MIXED, { workspace: "nowhere", includeSelftest: false }), []);
});

test("the filter of all workspaces leaves the self-test project out unless it is shown, and keeps the key for all workspaces", () => {
  const all = scopeInbox(MIXED, { workspace: null, includeSelftest: false });
  assert.equal(all.length, 7);
  assert.ok(all.some((one) => one.project === null));
  assert.ok(all.every((one) => one.project !== "darius-selftest"));
  assert.equal(scopeInbox(MIXED, { workspace: null, includeSelftest: true }).length, 8);
});

test("each kind counts as the part the badges and the headline name: a hold and a question are both an answer", () => {
  assert.deepEqual(needPartsOf(MIXED), [
    { kind: "answer", count: 2 },
    { kind: "failed", count: 1 },
    { kind: "vigil", count: 1 },
    { kind: "candle", count: 1 },
    { kind: "key", count: 2 },
    { kind: "unreadable", count: 1 },
  ]);
  assert.deepEqual(needPartsOf([]), []);
});

test("the counts: the total leaves the self-test project out, a key for all workspaces is in the total only, every project with an item has its parts", () => {
  const counts = needCounts(MIXED);
  assert.equal(counts.total, 7);
  assert.deepEqual(counts.byProject, { shop: 3, docs: 2, "darius-selftest": 1, broken: 1 });
  assert.deepEqual(counts.partsByProject["shop"], [{ kind: "answer", count: 2 }, { kind: "key", count: 1 }]);
  assert.equal(needCounts(MIXED, true).total, 8);
  assert.deepEqual(needCounts([]), { total: 0, byProject: {}, partsByProject: {} });
});

test("an item waits a quiet age after 14 days, and not before", () => {
  assert.equal(STALE_DAYS, 14);
  assert.equal(ageLabel(daysAgo(60), NOW), "60 d");
  assert.equal(ageLabel(daysAgo(14.5), NOW), "14 d");
  assert.equal(ageLabel(daysAgo(14), NOW), null);
  assert.equal(ageLabel(daysAgo(2), NOW), null);
  assert.equal(ageLabel("not a time", NOW), null);
});

// --- the mapping of each kind to its card -------------------------------------------------------------

const SUMMARY: RunResultSummary = { status: "ok", questions: 2, fixed: 0, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } };
const OPEN_ASK = runRow("RASK", { result: SUMMARY });
const HELD = runRow("RHELD", { phase: "held", outcome: null, endedAt: null, questions: ["which branch?", "which tag?"] });
const FAILED = runRow("RFAIL", { outcome: "failed", findingsSha: null });
const STUCK = runRow("RSTUCK", { phase: "running", outcome: null, endedAt: null, startedAt: hoursAgo(5) });
const SHOP = project("shop", [OPEN_ASK, HELD, FAILED, STUCK, runRow("ROLD", { result: SUMMARY })], [vigil("soak")]);

function candle(key: string): CandleRow {
  return { project: "shop", key, title: "Cert expires", severity: "high", status: "lit", source: "ci:nightly", firstSeen: { at: hoursAgo(30), line: "L1" }, lastSeen: { at: hoursAgo(1), line: "L2" }, reports: 3, stillReported: false, history: [], target: "web-1" };
}

const KINDS: InboxItem[] = [
  item("hold", "shop", { ref: { run: "RHELD", ritual: "report" }, detail: "which branch?", since: hoursAgo(5) }),
  item("question", "shop", { ref: { run: "RASK", ritual: "report" }, earlier: ["ROLD"], detail: "which one?", since: hoursAgo(4.9) }),
  item("failed-run", "shop", { ref: { run: "RFAIL", ritual: "report" }, detail: "timeout", since: hoursAgo(4.9) }),
  item("stuck-run", "shop", { ref: { run: "RSTUCK", ritual: "report" }, detail: "running for 5 h", since: hoursAgo(5) }),
  item("candle", "shop", { ref: { candle: "cert" }, detail: "high web-1", severity: "high", href: href({ to: "candle", ws: "shop", key: "cert" }) }),
  item("vigil", "shop", { ref: { vigil: "soak" }, detail: "its check is flagged (broken)", href: href({ to: "vigil", ws: "shop", slug: "soak" }) }),
  item("key-blocked", null, { ref: { key: "a1b2c3d4e5f6" }, title: "Anthropic key", detail: "no credit left", fix: "Add credit with the provider, then check it again.", href: "/settings/keys" }),
  item("unreadable-project", "broken", { title: "broken", detail: "store is not readable" }),
];

const RESULT: RunResult = { v: 1, status: "ok", summary: "Two things to settle.", metrics: [], items: [], questions: [{ text: "which one?" }, { text: "which other?" }], actions: [] };

function detailOf(row: RunRow): RunDetail {
  return { project: "shop", row, itemKind: "ritual", itemSlug: "report", findings: null, result: row.run === "RASK" ? RESULT : null, followUpOf: null, followUps: [], origin: { kind: "manual", who: "robin" }, readBy: [], children: [], skillHash: null };
}

const read = (name: string, run: string): RunDetail | null => {
  const row = SHOP.runs.find((candidate) => candidate.run === run);
  return name === "shop" && row !== undefined ? detailOf(row) : null;
};

test("one card for each item, in the order of the inbox, each with the link, the title and the kind of card the app drew before", () => {
  const view = homeView(status([SHOP, project("broken")]), read, { workspace: null, includeSelftest: false }, { ...FEED, inbox: KINDS, candles: [candle("cert")] });
  assert.deepEqual(view.needs.map((card) => card.kind), ["held", "asks", "failed", "stuck", "candle", "flagged", "key", "unreadable"]);
  assert.deepEqual(view.needs.map((card) => card.href), KINDS.map((one) => one.href));
  assert.deepEqual(view.needs.map((card) => card.title), KINDS.map((one) => one.title));
  assert.equal(view.needTotal, KINDS.length, "the count of the headline is the list");
  assert.equal(view.needParts.reduce((sum, part) => sum + part.count, 0), view.needs.length);
  assert.deepEqual(view.needs.map((card) => card.project), ["shop", "shop", "shop", "shop", "shop", "shop", "", "broken"]);
  assert.deepEqual(needGroups(view.needs).map((group) => group.lead), ["Waits for your answer", "Failed", "Stuck", "Lit", "Flagged", "Key blocked", "Unreadable"]);
});

test("a held item: the questions of its run, the answer form and the commands", () => {
  const card = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: KINDS }).needs[0];
  assert.equal(card?.sentence, "It stopped to ask you 2 questions 5 h ago.");
  assert.deepEqual(card?.questions.map((question) => question.text), ["which branch?", "which tag?"]);
  assert.equal(card?.held?.row.run, "RHELD");
  assert.equal(card?.id, "held-RHELD");
});

test("an asking item: the answer form for the run, and the older asks the item names, folded under it", () => {
  const card = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: KINDS }).needs[1];
  assert.equal(card?.sentence, "It finished 4 h ago and asks you 2 questions.");
  assert.equal(card?.ask?.run, "RASK");
  assert.deepEqual(card?.ask?.questions.map((question) => question.text), ["which one?", "which other?"]);
  assert.deepEqual(card?.ask?.earlier.map((older) => older.run), ["ROLD"]);
  assert.equal(card?.meta2, "Two things to settle.");
  assert.equal(card?.ask?.canRunNow, true);
});

test("a failed item: the Acknowledge button for a failed run, none for a refused start", () => {
  const view = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: KINDS });
  const failed = view.needs[2];
  assert.deepEqual(failed?.ack, { project: "shop", run: "RFAIL" });
  assert.equal(failed?.word.text, "Failed");
  assert.match(failed?.sentence ?? "", /^Its last run failed 4 h ago, took 6 min\.$/u);
  const refused = project("shop", [runRow("RREF", { outcome: "refused" })]);
  const card = homeView(status([refused]), () => null, undefined, { ...FEED, inbox: [item("failed-run", "shop", { ref: { run: "RREF", ritual: "report" } })] }).needs[0];
  assert.equal(card?.ack, null, "darius run ack takes a failed or abandoned run only");
});

test("a stuck item says how long it ran, from the time it started", () => {
  const card = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: KINDS }).needs[3];
  assert.equal(card?.sentence, "Running for 5 h. Runs stop after 20 min, so this one may be stuck.");
  assert.equal(card?.side?.text, "stuck, 5 h");
});

test("a candle item takes its row for the buttons; a row that is missing leaves the link to the candle", () => {
  const withRow = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: KINDS, candles: [candle("cert")] }).needs[4];
  assert.equal(withRow?.candle?.key, "cert");
  assert.equal(withRow?.sentence, "Lit on 30 Nov: web-1, seen 3 times.");
  const without = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: KINDS }).needs[4];
  assert.equal(without?.candle, null);
  assert.equal(without?.href, href({ to: "candle", ws: "shop", key: "cert" }));
});

test("a vigil item draws the check line from the vigil of the status, and a key item says its fix", () => {
  const view = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: KINDS });
  assert.deepEqual([view.needs[5]?.check?.project, view.needs[5]?.check?.slug], ["shop", "soak"]);
  assert.equal(view.needs[6]?.sentence, "No credit left, so runs that need it stop. Add credit with the provider, then check it again.");
  assert.equal(view.needs[6]?.href, "/settings/keys");
  assert.equal(view.needs[7]?.error, "store is not readable");
});

test("an item that waited more than 14 days shows its age on its card; a younger one shows none", () => {
  const old = item("stuck-run", "shop", { ref: { run: "RSTUCK", ritual: "report" }, since: daysAgo(60) });
  const young = item("stuck-run", "shop", { ref: { run: "RSTUCK2", ritual: "report" }, since: daysAgo(3) });
  const cards = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: [old, young] }).needs;
  assert.deepEqual(cards.map((card) => card.age), ["60 d", null]);
});

test("the Overview of one workspace shows the items of that project; the rows of all workspaces count the same items", () => {
  const view = homeView(status([SHOP, project("docs")]), read, { workspace: "docs", includeSelftest: false }, { ...FEED, inbox: [...KINDS, item("vigil", "docs", { ref: { vigil: "soak" } })] });
  assert.deepEqual(view.needs.map((card) => card.kind), ["flagged"]);
  assert.equal(view.needTotal, 1);
  const rows = workspaceRows(status([SHOP, project("docs"), project("quiet")]), KINDS.concat(item("vigil", "docs")), undefined);
  assert.deepEqual(rows.map((row) => [row.name, row.needs]), [["shop", 6], ["docs", 1], ["quiet", 0]]);
  assert.deepEqual(rows[0]?.needParts.map((part) => part.kind), ["answer", "failed", "stuck", "vigil", "candle"]);
});

test("nothing in the inbox: no card, a count of zero, and a feed without an inbox is the same", () => {
  const view = homeView(status([SHOP]), read, undefined, { ...FEED, inbox: [] });
  assert.deepEqual([view.needs.length, view.needTotal, view.needParts], [0, 0, []]);
  assert.equal(homeView(status([SHOP]), read).needs.length, 0);
});
