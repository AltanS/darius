/**
 * The daily digest (0.153.0, src/core/digest-daily.ts): the `digest.daily` switch and its precedence, the send with an
 * injected clock and sender (not before `at`, once at or after it, not twice on one day, not on a host that is not the
 * watcher, three failed tries then quiet, again the next day), the channels, `status`, the doctor line, the CLI and one
 * run-due batch against a fake mail endpoint.
 *
 * SAFETY: the state and config dirs are `mkdtemp` dirs. Nothing real is sent: the senders are fakes, and the mail
 * endpoint is a throwaway listener on loopback. Every address and key is a placeholder.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sandbox = mkdtempSync(join(tmpdir(), "darius-digest-daily-test-"));
const CONFIG = join(sandbox, "config");
process.env.DARIUS_STATE_DIR = join(sandbox, "state");
process.env.DARIUS_CONFIG_DIR = CONFIG;
process.env.DARIUS_TAILSCALE = join(sandbox, "no-tailscale");
mkdirSync(CONFIG, { recursive: true });
writeFileSync(join(CONFIG, "config.toml"), 'host = "host-a"\n');
for (const name of ["DARIUS_PROJECT", "DARIUS_RUN", "DARIUS_RUN_POLICY"]) delete process.env[name];
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

const { appendLine, readLedger } = await import("../src/core/ledger.ts");
const { GLOBAL_PROJECT, openProject } = await import("../src/core/store.ts");
const { freePort } = await import("./helpers/free-port.ts");
const daily = await import("../src/core/digest-daily.ts");
const { DEFAULT_AT, DIGEST_FAILED, DIGEST_SENT, DIGEST_TRY, chooseDaily, dailyStatus, dailyView, digestDoctorLines, digestWatcher, readDaily, sendDailyDigest, setDaily } = daily;

import type { LedgerLineInput } from "../src/core/ledger.ts";
import type { LedgerLine } from "../src/core/model.ts";
import type { DigestChannels, DigestMail } from "../src/core/digest-daily.ts";
import type { Notice } from "../src/core/push.ts";

// --- the switch ---------------------------------------------------------------------------------------

let counter = 0;
function line(fields: { [key: string]: string | boolean | null }, host = "host-a"): LedgerLine {
  counter += 1;
  return { v: 1, id: `L${String(counter).padStart(3, "0")}`, at: `2026-12-01T00:00:${String(counter % 60).padStart(2, "0")}.000Z`, host, who: "op", project: "_global", type: "digest.daily", ...fields };
}

test("with nothing set the digest is off, at 07:30, by push", () => {
  assert.deepEqual(chooseDaily(dailyView([]), "host-a"), { value: "off", from: "built-in", at: "07:30", email: false });
  assert.equal(DEFAULT_AT, "07:30");
});

test("a host's own line beats the line for all hosts, the newest line per target wins, null unsets", () => {
  const lines = [line({ target: "*", value: "on", time: "06:00", email: true }), line({ target: "host-b", value: "off" })];
  assert.deepEqual(chooseDaily(dailyView(lines), "host-a"), { value: "on", from: "all-hosts", at: "06:00", email: true });
  assert.deepEqual(chooseDaily(dailyView(lines), "host-b"), { value: "off", from: "host", at: "07:30", email: false });
  const newer = [...lines, line({ target: "host-b", value: "on", time: "09:15" }), line({ target: "*", value: "off" })];
  assert.deepEqual(chooseDaily(dailyView(newer), "host-b"), { value: "on", from: "host", at: "09:15", email: false });
  assert.equal(chooseDaily(dailyView(newer), "host-a").value, "off");
  const unset = [...newer, line({ target: "host-b", value: null }), line({ target: "*", value: null })];
  assert.deepEqual(chooseDaily(dailyView(unset), "host-b"), { value: "off", from: "built-in", at: "07:30", email: false });
  assert.deepEqual(dailyView(unset), { all: null, hosts: [] });
});

test("a line whose target, value, time or email does not read is passed over", () => {
  const good = line({ target: "host-a", value: "on", time: "08:00" });
  const bad = [line({ target: "host-a", value: "maybe" }), line({ target: "host-a", value: "on", time: "25:00" }), line({ target: "host-a", value: "on", time: "23:45" }), line({ target: "host-a", value: "on", time: "7:30" }), line({ target: "host-a", value: "on", email: "yes" }), line({ target: "has space", value: "off" }), line({ value: "off" })];
  assert.deepEqual(chooseDaily(dailyView([good, ...bad]), "host-a"), { value: "on", from: "host", at: "08:00", email: false });
  assert.equal(dailyView([...bad]).hosts.length, 0);
  assert.equal(chooseDaily(dailyView([line({ type: "collie.agent", target: "host-a", value: "on" })]), "host-a").value, "off", "another line type is not the switch");
});

test("setDaily writes a digest.daily line in _global; a bad time is refused and writes nothing", () => {
  assert.throws(() => setDaily({ target: "*", value: "on", at: "7.30" }), /not a time/u);
  assert.throws(() => setDaily({ target: "*", value: "on", at: "23:45" }), /must be 00:00 to 23:30: the 15-minute timer needs a batch after the send time on the same day/u);
  assert.equal(readLedger(openProject(GLOBAL_PROJECT, { create: true })).filter((entry) => entry.type === "digest.daily").length, 0);
  setDaily({ target: "*", value: "on", at: "07:30", email: false });
  assert.deepEqual(chooseDaily(readDaily(), "host-z"), { value: "on", from: "all-hosts", at: "07:30", email: false });
});

// --- the send -------------------------------------------------------------------------------------------

interface Fake {
  notices: Notice[];
  mails: DigestMail[];
  channels: DigestChannels;
}

function fake(options: { push?: "ok" | "fail" | "closed"; email?: "ok" | "fail" | "closed"; pushUp?: () => boolean } = {}): Fake {
  const state: Fake = { notices: [], mails: [], channels: { push: null, email: null } };
  const push = options.push ?? "ok";
  const email = options.email ?? "closed";
  if (push !== "closed") {
    state.channels.push = (notice) => {
      state.notices.push(notice);
      const isUp = push === "ok" && (options.pushUp?.() ?? true);
      return Promise.resolve(isUp ? { delivered: 2, error: "" } : { delivered: 0, error: "push.example answered 500" });
    };
  }
  if (email !== "closed") {
    state.channels.email = (mail) => {
      state.mails.push(mail);
      return Promise.resolve(email === "ok" ? { delivered: 1, error: "" } : { delivered: 0, error: "mail.example answered 502" });
    };
  }
  return state;
}

const at = (day: number, hours: number, minutes: number): Date => new Date(2026, 11, day, hours, minutes, 0, 0);
const globalLines = (): LedgerLine[] => readLedger(openProject(GLOBAL_PROJECT, { create: true }));
const ofType = (type: string): LedgerLine[] => globalLines().filter((entry) => entry.type === type);
const onDay = (type: string, day: string): LedgerLine[] => ofType(type).filter((entry) => entry.day === day);

/** A recent line of host-a in `_global`: the host that wrote it is a candidate for the watcher. */
function beat(when: Date): void {
  appendLine(openProject(GLOBAL_PROJECT, { create: true }), { who: "t", type: "host.version", at: when.toISOString(), version: "0.0.0" });
}

/** A line of another host in `_global`: it names itself by its config's host. */
function beatAs(host: string, when: Date): void {
  const there = join(sandbox, `config-${host}`);
  mkdirSync(there, { recursive: true });
  writeFileSync(join(there, "config.toml"), `host = "${host}"\n`);
  const here = process.env.DARIUS_CONFIG_DIR;
  process.env.DARIUS_CONFIG_DIR = there;
  try {
    beat(when);
  } finally {
    process.env.DARIUS_CONFIG_DIR = here;
  }
}

function writerFailing(types: readonly string[]): (line: LedgerLineInput) => void {
  return (written) => {
    if (types.includes(written.type)) throw new Error("disk full");
    appendLine(openProject(GLOBAL_PROJECT, { create: true }), written);
  };
}

const HEADLINE = "4 runs, 1 failed, 3 wait for you, $1.20 billed, $4.10 notional";

const stub: typeof import("../src/core/digest.ts").collectDigest = (window) => ({
  since: window.since.toISOString(),
  until: window.until.toISOString(),
  workspaces: [],
  totals: { total: 4, complete: 3, failed: 1, held: 0, running: 0, abandoned: 0, other: 0, billedUsd: 1.2, notionalUsd: 4.1, stopped: 0, partial: 0, failures: { timeout: 1 }, blocked: 0, lit: 0 },
  keys: [],
  inbox: { total: 3, counts: { hold: 1, question: 0, "failed-run": 1, "stuck-run": 0, candle: 1, vigil: 0, "key-blocked": 0, "unreadable-project": 0 }, first: [] },
});

const throwingCollect: typeof stub = () => {
  throw new Error("ledger unreadable");
};

test("the daily send: not before at, once at or after it, not twice on one day, not on a host that is not the watcher", async () => {
  setDaily({ target: "*", value: "on", at: "07:30", email: false });
  beat(at(1, 6, 0));
  const sender = fake();

  assert.equal((await sendDailyDigest({ now: at(1, 7, 29), host: "host-a", channels: sender.channels })).status, "before");
  assert.equal(sender.notices.length, 0);

  // host-a is the watcher (the only host with a line); host-b and host-q are on too, by the default for all hosts, but are not the watcher.
  assert.equal((await sendDailyDigest({ now: at(1, 7, 31), host: "host-b", channels: sender.channels })).status, "not-watcher");
  assert.equal((await sendDailyDigest({ now: at(1, 7, 31), host: "host-q", channels: sender.channels })).status, "not-watcher");
  assert.equal(sender.notices.length, 0);

  const windows: { since: Date; until: Date }[] = [];
  const collect: typeof stub = (window) => {
    windows.push({ since: window.since, until: window.until });
    return stub(window);
  };
  const first = await sendDailyDigest({ now: at(1, 7, 31), host: "host-a", channels: sender.channels, collect });
  assert.deepEqual([first.status, first.channels], ["sent", ["push"]]);
  assert.equal(sender.notices.length, 1);
  assert.deepEqual({ ...sender.notices[0] }, { title: "darius: daily digest", body: HEADLINE, url: "/all", tag: "digest:2026-12-01" });
  assert.deepEqual(windows[0], { since: at(0, 7, 30), until: at(1, 7, 30) }, "from at of the day before to at of today");
  const sent = onDay(DIGEST_SENT, "2026-12-01");
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0]?.host, sent[0]?.channels, sent[0]?.failed_channels], ["host-a", ["push"], undefined]);
  assert.deepEqual(onDay(DIGEST_TRY, "2026-12-01").map((entry) => entry.n), [1], "the try line comes first");

  for (const [hours, minutes] of [[7, 45], [12, 0], [23, 59]] as const) {
    assert.equal((await sendDailyDigest({ now: at(1, hours, minutes), host: "host-a", channels: sender.channels })).status, "done");
  }
  assert.equal(sender.notices.length, 1, "once on one day");
  assert.equal(onDay(DIGEST_SENT, "2026-12-01").length, 1);
});

test("the try line is written before the send: the order in the ledger, and a failed try write sends nothing", async () => {
  beat(at(2, 6, 0));
  const order: string[] = [];
  const sender = fake();
  const push = sender.channels.push;
  assert.ok(push !== null);
  const spied: DigestChannels = { push: (notice) => (order.push("send"), push(notice)), email: null };
  const write = (written: LedgerLineInput): void => {
    order.push(written.type);
    appendLine(openProject(GLOBAL_PROJECT, { create: true }), written);
  };
  assert.equal((await sendDailyDigest({ now: at(2, 7, 30), host: "host-a", channels: spied, write })).status, "sent");
  assert.deepEqual(order, [DIGEST_TRY, "send", DIGEST_SENT]);

  beat(at(3, 6, 0));
  const closed = fake();
  const result = await sendDailyDigest({ now: at(3, 7, 30), host: "host-a", channels: closed.channels, write: writerFailing([DIGEST_TRY]) });
  assert.equal(result.status, "failed");
  assert.match(result.failures[0] ?? "", /try line could not be written, so nothing was sent: disk full/u);
  assert.equal(closed.notices.length, 0, "no push when the try write fails");
  assert.equal(onDay(DIGEST_TRY, "2026-12-03").length, 0);
});

test("with the outcome write failing after the send, four batches send at most three times", async () => {
  beat(at(4, 6, 0));
  const sender = fake();
  const write = writerFailing([DIGEST_SENT, DIGEST_FAILED]);
  const statuses: string[] = [];
  for (const [hours, minutes] of [[7, 30], [8, 30], [9, 30], [10, 30]] as const) {
    const now = at(4, hours, minutes);
    beat(now);
    statuses.push((await sendDailyDigest({ now, host: "host-a", channels: sender.channels, write })).status);
  }
  assert.deepEqual(statuses, ["sent", "sent", "sent", "quiet"]);
  assert.equal(sender.notices.length, 3, "the try lines cap the day");
  assert.equal(onDay(DIGEST_TRY, "2026-12-04").length, 3);
  assert.equal(onDay(DIGEST_SENT, "2026-12-04").length, 0, "no sent line was written");
});

test("the next try comes 60 minutes after the last: push down from 07:30, back at 09:00, tries at 07:30, 08:30 and 09:30, the third succeeds", async () => {
  beat(at(5, 6, 0));
  let clock = at(5, 7, 30);
  const sender = fake({ pushUp: () => clock.getTime() >= at(5, 9, 0).getTime() });
  const seen: [string, string][] = [];
  for (let minutes = 7 * 60 + 30; minutes <= 10 * 60; minutes += 15) {
    clock = at(5, Math.floor(minutes / 60), minutes % 60);
    beat(clock);
    const result = await sendDailyDigest({ now: clock, host: "host-a", channels: sender.channels });
    seen.push([`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`, result.status]);
  }
  const attempts = seen.filter(([, status]) => status === "sent" || status === "failed").map(([time, status]) => `${time} ${status}`);
  assert.deepEqual(attempts, ["07:30 failed", "08:30 failed", "09:30 sent"]);
  assert.ok(seen.filter(([time]) => !["07:30", "08:30", "09:30"].includes(time)).every(([time, status]) => status === (time > "09:30" ? "done" : "wait")), JSON.stringify(seen));
  assert.equal(sender.notices.length, 3);
  assert.deepEqual(onDay(DIGEST_TRY, "2026-12-05").map((entry) => entry.n), [1, 2, 3]);
  assert.equal(onDay(DIGEST_FAILED, "2026-12-05").length, 2);
  assert.equal(onDay(DIGEST_SENT, "2026-12-05").length, 1);
});

test("three tries without success in one day, then quiet until the next day, which sends again", async () => {
  const sender = fake({ push: "fail" });
  const statuses: string[] = [];
  for (const [hours, minutes] of [[7, 30], [7, 45], [8, 30], [9, 30], [10, 30], [23, 0]] as const) {
    const now = at(6, hours, minutes);
    beat(now);
    const result = await sendDailyDigest({ now, host: "host-a", channels: sender.channels });
    statuses.push(result.status);
    if (result.status === "failed") assert.match(result.failures[0] ?? "", /push: push\.example answered 500/u);
  }
  assert.deepEqual(statuses, ["failed", "wait", "failed", "failed", "quiet", "quiet"]);
  assert.equal(sender.notices.length, 3, "no fourth try");
  const failed = onDay(DIGEST_FAILED, "2026-12-06");
  assert.equal(failed.length, 3);
  assert.deepEqual([failed[0]?.host, failed[0]?.error], ["host-a", "push: push.example answered 500"]);
  assert.equal(onDay(DIGEST_SENT, "2026-12-06").length, 0, "nothing sent on the day that failed");

  const next = fake();
  beat(at(7, 6, 0));
  const result = await sendDailyDigest({ now: at(7, 7, 30), host: "host-a", channels: next.channels });
  assert.equal(result.status, "sent");
  assert.equal(next.notices.length, 1);
});

test("a throw while building the digest happens after the try line: it counts as a try and writes digest.failed", async () => {
  beat(at(8, 6, 0));
  const sender = fake();
  const result = await sendDailyDigest({ now: at(8, 7, 30), host: "host-a", channels: sender.channels, collect: throwingCollect });
  assert.equal(result.status, "failed");
  assert.match(result.failures[0] ?? "", /ledger unreadable/u);
  assert.equal(sender.notices.length, 0);
  assert.equal(onDay(DIGEST_TRY, "2026-12-08").length, 1);
  assert.equal(onDay(DIGEST_FAILED, "2026-12-08").length, 1);
  assert.equal((await sendDailyDigest({ now: at(8, 7, 45), host: "host-a", channels: sender.channels })).status, "wait");
});

test("a host with no channel the switch asks for sends nothing and writes nothing, so the tries are not used up", async () => {
  beat(at(9, 6, 0));
  const none = fake({ push: "closed", email: "closed" });
  const before = globalLines().length;
  assert.equal((await sendDailyDigest({ now: at(9, 8, 0), host: "host-a", channels: none.channels })).status, "no-channel");
  assert.equal(globalLines().length, before);
  // Email closed and not asked for, push closed: the same.
  const emailOnly = fake({ push: "closed", email: "ok" });
  assert.equal((await sendDailyDigest({ now: at(9, 8, 0), host: "host-a", channels: emailOnly.channels })).status, "no-channel", "the switch did not ask for email");
  assert.equal(emailOnly.mails.length, 0);
});

test("with email chosen the full text goes by mail too; a partial send is done for the day and names the channel that failed", async () => {
  setDaily({ target: "host-a", value: "on", at: "07:30", email: true });
  beat(at(10, 6, 0));
  const both = fake({ push: "ok", email: "ok" });
  const result = await sendDailyDigest({ now: at(10, 7, 30), host: "host-a", channels: both.channels });
  assert.deepEqual([result.status, result.channels], ["sent", ["push", "email"]]);
  assert.equal(both.mails.length, 1);
  assert.equal(both.mails[0]?.key, "digest:2026-12-10");
  assert.match(both.mails[0]?.text ?? "", /^darius digest, /u);
  assert.ok((both.mails[0]?.text ?? "").split("\n")[1]?.includes(both.notices[0]?.body ?? "?"), "the mail's headline is the push line");

  beat(at(11, 6, 0));
  const mixed = fake({ push: "fail", email: "ok" });
  const next = await sendDailyDigest({ now: at(11, 7, 30), host: "host-a", channels: mixed.channels });
  assert.deepEqual([next.status, next.channels], ["sent", ["email"]]);
  assert.match(next.failures[0] ?? "", /push: push\.example answered 500/u);
  const partialLine = onDay(DIGEST_SENT, "2026-12-11")[0];
  assert.deepEqual([partialLine?.channels, partialLine?.failed_channels], [["email"], ["push"]]);
  assert.equal((await sendDailyDigest({ now: at(11, 9, 0), host: "host-a", channels: mixed.channels })).status, "done", "no retry that day");
  assert.equal(mixed.notices.length, 1, "no second push");
  assert.equal(onDay(DIGEST_FAILED, "2026-12-11").length, 0);

  beat(at(12, 6, 0));
  const emailOnly = fake({ push: "closed", email: "ok" });
  assert.deepEqual((await sendDailyDigest({ now: at(12, 7, 30), host: "host-a", channels: emailOnly.channels })).channels, ["email"]);
});

test("a sender that throws is a failed try with its message, never a throw", async () => {
  beat(at(13, 6, 0));
  const channels: DigestChannels = { push: () => Promise.reject(new Error("socket hang up")), email: null };
  const result = await sendDailyDigest({ now: at(13, 7, 30), host: "host-a", channels });
  assert.equal(result.status, "failed");
  assert.match(result.failures[0] ?? "", /socket hang up/u);
});

test("the watcher is chosen only among hosts whose own switch is on: when the smallest host turns it off for itself, the next sends", async () => {
  setDaily({ target: "host-a", value: "on", at: "07:30", email: false });
  const day14 = at(14, 6, 0);
  beat(day14);
  beatAs("host-b", day14);
  const sender = fake();
  assert.equal((await sendDailyDigest({ now: at(14, 7, 30), host: "host-b", channels: sender.channels })).status, "not-watcher");
  assert.equal(digestWatcher(globalLines(), at(14, 7, 30).getTime()), "host-a");
  assert.equal((await sendDailyDigest({ now: at(14, 7, 30), host: "host-a", channels: sender.channels })).status, "sent");

  setDaily({ target: "host-a", value: "off" });
  const day15 = at(15, 6, 0);
  beat(day15);
  beatAs("host-b", day15);
  assert.equal(digestWatcher(globalLines(), at(15, 7, 30).getTime()), "host-b");
  assert.equal((await sendDailyDigest({ now: at(15, 7, 30), host: "host-a", channels: sender.channels })).status, "off");
  const other = await sendDailyDigest({ now: at(15, 7, 30), host: "host-b", channels: sender.channels });
  assert.deepEqual([other.status, other.channels], ["sent", ["push"]]);
  assert.equal(onDay(DIGEST_SENT, "2026-12-15")[0]?.host, "host-a", "the line's host here is the process's own host; the sender in this test is injected");

  // Back on for host-a, for the tests that follow.
  setDaily({ target: "host-a", value: "on", at: "07:30", email: true });
});

// --- status and doctor ----------------------------------------------------------------------------------

const closed = (): string[] => ["push is not set up on this host (no push keys)"];
const open = (): string[] => [];

test("status says the watcher, the last day sent, the tries, a partial send and the next time", () => {
  const now = at(16, 7, 0);
  const before = dailyStatus({ now, host: "host-a" });
  assert.deepEqual([before.value, before.at, before.isWatcher, before.watcher, before.today], ["on", "07:30", true, "host-a", "2026-12-16"]);
  assert.equal(before.lastSent?.day, "2026-12-15");
  assert.equal(before.next, at(16, 7, 30).toISOString());
  assert.match(before.words, /today after 07:30/u);
  const other = dailyStatus({ now, host: "host-b" });
  assert.equal(other.isWatcher, false);
  assert.equal(other.next, null);
  assert.match(other.words, /only the watcher host \(host-a\)/u);
  const done = dailyStatus({ now: at(7, 9, 0), host: "host-a" });
  assert.match(done.words, /^Sent today/u);
  assert.equal(done.next, at(8, 7, 30).toISOString());
  const partial = dailyStatus({ now: at(11, 9, 0), host: "host-a" });
  assert.deepEqual([partial.sentToday?.channels, partial.sentToday?.failedChannels], [["email"], ["push"]]);
  assert.match(partial.words, /push did not take it, and it is not sent again today/u);
  const quiet = dailyStatus({ now: at(6, 12, 0), host: "host-a" });
  assert.deepEqual([quiet.triesToday, quiet.sentToday], [3, null]);
  assert.match(quiet.words, /tried 3 times without success/u);
  const waiting = dailyStatus({ now: at(8, 7, 45), host: "host-a" });
  assert.equal(waiting.triesToday, 1);
  assert.equal(waiting.next, at(8, 8, 30).toISOString(), "60 minutes after the last try");
  assert.match(waiting.words, /at least 60 minutes/u);
});

test("the doctor line: switch on, this host the watcher, a channel closed; nothing else", () => {
  const now = at(8, 9, 0);
  const lines = globalLines();
  const [warn] = digestDoctorLines({ now, host: "host-a", lines, gaps: closed });
  assert.match(warn ?? "", /^WARN: the daily digest is on and this host is the watcher that sends it, but push is not set up on this host/u);
  assert.match(warn ?? "", /darius digest daily off/u);
  assert.deepEqual(digestDoctorLines({ now, host: "host-a", lines, gaps: open }), []);
  assert.deepEqual(digestDoctorLines({ now, host: "host-b", lines, gaps: closed }), [], "a host that is not the watcher sends nothing, so it has nothing to fix");
  const off = lines.concat(line({ target: "host-a", value: "off" }));
  assert.deepEqual(digestDoctorLines({ now, host: "host-a", lines: off, gaps: closed }), []);
  const wants: boolean[] = [];
  digestDoctorLines({ now, host: "host-a", lines, gaps: (wantEmail) => (wants.push(wantEmail), []) });
  assert.deepEqual(wants, [true], "email is checked only when the switch chose it");
});

test("channelGaps on this empty host names push, and email when asked", () => {
  const gaps = daily.channelGaps({ wantEmail: true });
  assert.ok(gaps.some((gap) => gap.startsWith("push is not set up")));
  assert.ok(gaps.some((gap) => gap.startsWith("email is not set up")));
  assert.equal(daily.channelGaps({ wantEmail: false }).some((gap) => gap.startsWith("email")), false);
});

// --- the CLI --------------------------------------------------------------------------------------------

const BIN = join(import.meta.dirname, "..", "bin", "darius");

interface Ran {
  status: number | null;
  stdout: string;
  stderr: string;
}

function darius(argv: string[], env: Record<string, string> = {}): Ran {
  const ran = spawnSync(BIN, argv, { encoding: "utf8", env: { ...process.env, ...env }, cwd: sandbox });
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
}

test("darius digest daily on|off|unset|status: person only, usage errors, JSON", () => {
  const on = darius(["digest", "daily", "on", "--at", "08:15", "--email", "--all-hosts", "--json"]);
  assert.equal(on.status, 0, on.stderr);
  assert.deepEqual({ ...JSON.parse(on.stdout), message: undefined }, { ok: true, target: "*", value: "on", at: "08:15", email: true, message: undefined });
  const status = JSON.parse(darius(["digest", "daily", "status", "--json"]).stdout);
  assert.deepEqual([status.ok, status.host, status.at, status.email], [true, "host-a", "07:30", true], "this host's own line (email on, 07:30) still beats the default for all hosts");
  const text = darius(["digest", "daily", "status"]);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /^daily digest on host-a: on at 07:30 local time, push and email \(set for this host\)\nwatcher host: host-a \(this host\)/u);
  assert.match(text.stdout, /\nlast sent: 2026-12-\d\d by host-a/u);

  assert.equal(darius(["digest", "daily", "on", "--at", "7.30"]).status, 2);
  const late = darius(["digest", "daily", "on", "--at", "23:45"]);
  assert.equal(late.status, 2);
  assert.match(late.stderr, /--at must be 00:00 to 23:30: the 15-minute timer needs a batch after the send time on the same day/u);
  assert.equal(darius(["digest", "daily", "on", "--at", "23:30", "--all-hosts"]).status, 0);
  assert.equal(darius(["digest", "daily", "on", "--at", "00:00", "--all-hosts"]).status, 0);
  assert.equal(darius(["digest", "daily", "on", "--project", "x"]).status, 2);
  assert.equal(darius(["digest", "daily", "off", "--at", "08:00"]).status, 2);
  assert.equal(darius(["digest", "daily"]).status, 2);
  assert.equal(darius(["digest", "daily", "sometimes"]).status, 2);

  const off = darius(["digest", "daily", "off", "--all-hosts"]);
  assert.equal(off.status, 0);
  assert.match(off.stdout, /^✓ The daily digest is off for all hosts\./u);
  assert.equal(darius(["digest", "daily", "unset"]).status, 0);
  assert.equal(chooseDaily(readDaily(), "host-a").from, "all-hosts", "the host's own line is unset, the default for all hosts (off) shows");
});

test("darius digest daily on, off, unset and status refuse inside a run and write nothing", () => {
  const before = ofType("digest.daily").length;
  for (const name of ["DARIUS_RUN", "DARIUS_RUN_POLICY"]) {
    for (const argv of [["daily", "on"], ["daily", "off"], ["daily", "unset"], ["daily", "status"]]) {
      const ran = darius(["digest", ...argv], { [name]: "x" });
      assert.equal(ran.status, 1, `${name} ${argv.join(" ")}`);
      assert.match(ran.stdout, /^! darius digest is for a person/u);
    }
  }
  assert.equal(ofType("digest.daily").length, before);
});

// --- one run-due batch ---------------------------------------------------------------------------------

test("only the timer batch sends: run now, run resume and run follow-up send no digest; a run-due batch sends it by mail once, and a second batch the same day sends nothing", async () => {
  const prevState = process.env.DARIUS_STATE_DIR;
  const batchState = join(sandbox, "state-batch");
  mkdirSync(batchState, { recursive: true });
  process.env.DARIUS_STATE_DIR = batchState;
  const mails: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      mails.push(Buffer.concat(chunks).toString("utf8"));
      response.writeHead(200).end("{}");
    });
  });
  const port = await freePort();
  await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  const emailFile = join(CONFIG, "email.json");
  writeFileSync(emailFile, JSON.stringify({ url: `http://127.0.0.1:${String(port)}/send`, token: "placeholder-token", from: "darius@example.com", to: ["ops@example.com"], since: "2026-01-01T00:00:00.000Z" }));
  chmodSync(emailFile, 0o600);
  setDaily({ target: "*", value: "on", at: "00:00", email: true });
  setDaily({ target: "host-a", value: null });

  const { alertBatch } = await import("../src/cli/run-due.ts");
  const report = { ok: true, date: "2099-01-01", host: "host-a", dryRun: false, projects: [], errors: [] };
  const today = new Date().toLocaleDateString("sv");
  try {
    for (const verb of ["run now", "run resume", "run follow-up"]) await alertBatch(report, verb);
    assert.deepEqual([mails.length, onDay(DIGEST_SENT, today).length, onDay(DIGEST_TRY, today).length], [0, 0, 0], "no digest from a batch that did not ask for it");
    const source = readFileSync(join(import.meta.dirname, "..", "src", "cli", "run-due.ts"), "utf8");
    assert.match(source, /alertBatch\(report, "run-due", \{ withDigest: true \}\)/u, "the run-due command asks for it");
    assert.equal(source.match(/withDigest: true/gu)?.length, 1, "and nothing else does");
    for (const verb of ["run now", "run resume", "run follow-up"]) assert.match(source, new RegExp(`alertBatch\\(report, "${verb}"\\)`, "u"), `${verb} passes no flag`);

    const batch = (): Promise<number | null> =>
      new Promise((done) => {
        const child = spawn(BIN, ["run-due", "--unattended"], { env: { ...process.env, DARIUS_STATE_DIR: batchState, DARIUS_BOX_BROKER: join(sandbox, "no-broker") }, cwd: sandbox, stdio: "ignore" });
        child.on("close", done);
      });
    await batch();
    assert.equal(mails.length, 1, "one mail");
    const mail = JSON.parse(mails[0] ?? "{}");
    assert.equal(mail.subject, "[darius] Daily digest");
    assert.deepEqual(mail.to, ["ops@example.com"]);
    assert.match(mail.text, /^darius digest, /u);
    const sentNow = ofType(DIGEST_SENT).filter((entry) => entry.day === new Date().toLocaleDateString("sv"));
    assert.equal(sentNow.length, 1);
    assert.deepEqual(sentNow[0]?.channels, ["email"]);
    await batch();
    assert.equal(mails.length, 1, "a second batch on the same day sends nothing");
  } finally {
    server.close();
    process.env.DARIUS_STATE_DIR = prevState;
  }
});
