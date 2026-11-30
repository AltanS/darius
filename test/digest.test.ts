/**
 * The digest (0.153.0, src/core/digest.ts): the sums over the ledgers of two workspaces for a window. A key run, a
 * plan run, a resumed run with two `run.cost` lines, a `partial` line, failures of three reasons, and a run that
 * started before the window with a cost line inside it. Also the headline, the text form and the CLI.
 *
 * SAFETY: the state and config dirs are `mkdtemp` dirs. Every name and key is a placeholder.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sandbox = mkdtempSync(join(tmpdir(), "darius-digest-test-"));
process.env.DARIUS_STATE_DIR = join(sandbox, "state");
process.env.DARIUS_CONFIG_DIR = join(sandbox, "config");
process.env.DARIUS_TAILSCALE = join(sandbox, "no-tailscale");
mkdirSync(process.env.DARIUS_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.DARIUS_CONFIG_DIR, "config.toml"), 'host = "host-a"\n');
for (const name of ["DARIUS_PROJECT", "DARIUS_RUN", "DARIUS_RUN_POLICY"]) delete process.env[name];
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

const { appendLine } = await import("../src/core/ledger.ts");
const { openProject } = await import("../src/core/store.ts");
const { GLOBAL_SCOPE, setBudget, setKey } = await import("../src/core/keys.ts");
const { collectDigest, digestHeadline, digestText, parseSince } = await import("../src/core/digest.ts");
const { collectInbox } = await import("../src/core/inbox.ts");
const { ulid } = await import("../src/core/ulid.ts");

import type { LedgerLineInput } from "../src/core/ledger.ts";
import type { Project } from "../src/core/store.ts";

const SINCE = new Date("2026-12-01T00:00:00.000Z");
const UNTIL = new Date("2026-12-02T00:00:00.000Z");
const at = (hhmm: string, day = "2026-12-01"): string => `${day}T${hhmm}:00.000Z`;

const stored = await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, label: "team", secret: "sk-ant-test-placeholder-00000000000003" });
setBudget("anthropic", GLOBAL_SCOPE, 100, 1);
const KEY = stored.record.fingerprint;

function ritual(project: Project, slug: string, title = `Title of ${slug}`): void {
  project.writeItem({ header: { id: ulid(), kind: "ritual", slug, title, created: at("00:00", "2026-11-01"), updated: at("00:00", "2026-11-01"), tags: [], cadence: "1d", anchor: "due", skill: slug, policy: { mode: "report", may: [], hold: [] } }, body: "x\n" }, { who: "test" });
}

function start(project: Project, slug: string, when: string): string {
  const run = ulid();
  appendLine(project, { who: "timer", type: "run.started", item: `ritual/${slug}`, run, at: when });
  return run;
}

function end(project: Project, slug: string, run: string, when: string, outcome: string, reason?: string): void {
  const line: LedgerLineInput = { who: "claude:1", type: "run.completed", item: `ritual/${slug}`, run, outcome, findings_sha: null, at: when };
  if (reason !== undefined) line.reason = reason;
  appendLine(project, line);
}

function cost(project: Project, slug: string, run: string, when: string, more: LedgerLineInput): void {
  appendLine(project, { item: `ritual/${slug}`, run, at: when, provider: "anthropic", ...more, who: "darius:runner", type: "run.cost" });
}

const keyLine = (usd: number, more: LedgerLineInput = { who: "x", type: "x" }): LedgerLineInput => ({ who: "x", type: "x", cost_usd: usd, cost_source: "harness", login: "key", key: KEY, ...more });
const planLine = (usd: number): LedgerLineInput => ({ who: "x", type: "x", cost_usd: usd, cost_source: "notional", login: "plan" });

const shop = openProject("shop", { create: true });
const docs = openProject("docs", { create: true });
ritual(shop, "a");
ritual(docs, "d");

// shop
const r1 = start(shop, "a", at("06:00"));
end(shop, "a", r1, at("06:05"), "complete");
cost(shop, "a", r1, at("06:10"), keyLine(0.5));

const r2 = start(shop, "a", at("07:00"));
end(shop, "a", r2, at("07:05"), "failed", "timeout");
cost(shop, "a", r2, at("07:10"), planLine(1.25));

// A resumed run: held, resumed, completed, two cost lines, the second stopped by darius.
const r3 = start(shop, "a", at("08:00"));
appendLine(shop, { who: "claude:1", type: "run.held", item: "ritual/a", run: r3, questions: ["q?"], at: at("08:05") });
cost(shop, "a", r3, at("08:06"), keyLine(0.3));
appendLine(shop, { who: "web:x", type: "run.resumed", item: "ritual/a", run: r3, at: at("09:00") });
end(shop, "a", r3, at("09:05"), "complete");
cost(shop, "a", r3, at("09:06"), keyLine(0.2, { who: "x", type: "x", stopped: "after-run-end" }));

// A partial line of a key run.
const r4 = start(shop, "a", at("10:00"));
end(shop, "a", r4, at("10:05"), "complete");
cost(shop, "a", r4, at("10:06"), keyLine(0.1, { who: "x", type: "x", cost_source: "partial", stopped: "after-run-end" }));

// Started before the window; its cost line falls inside it.
const r5 = start(shop, "a", at("22:00", "2026-11-30"));
end(shop, "a", r5, at("22:30", "2026-11-30"), "complete");
cost(shop, "a", r5, at("01:00"), keyLine(0.4));

const r6 = start(shop, "a", at("11:00"));
end(shop, "a", r6, at("11:05"), "failed", "no-hand-in");
const r7 = start(shop, "a", at("12:00"));
appendLine(shop, { who: "claude:1", type: "run.held", item: "ritual/a", run: r7, questions: ["which?"], at: at("12:05") });
start(shop, "a", at("20:00"));
const r9 = start(shop, "a", at("13:00"));
end(shop, "a", r9, at("13:05"), "abandoned");

// An outcome that is not complete, failed or abandoned counts under other, not under failed.
const rOther = start(shop, "a", at("14:00"));
end(shop, "a", rOther, at("14:05"), "inconclusive");

// An imported run: neither the run nor its cost line counts.
const imported = ulid();
appendLine(shop, { who: "import", type: "run.started", item: "ritual/a", run: imported, at: at("04:00") });
cost(shop, "a", imported, at("04:10"), keyLine(5));

// The project that tests darius itself is left out.
const selftest = openProject("darius-selftest", { create: true });
ritual(selftest, "beat");
end(selftest, "beat", start(selftest, "beat", at("05:00")), at("05:01"), "complete");

// After the window: neither the run nor its cost counts.
const r10 = start(shop, "a", at("03:00", "2026-12-02"));
cost(shop, "a", r10, at("03:10", "2026-12-02"), keyLine(0.25));

// docs
const d1 = start(docs, "d", at("05:00"));
end(docs, "d", d1, at("05:05"), "complete");
cost(docs, "d", d1, at("05:10"), planLine(2));
const d2 = start(docs, "d", at("15:00"));
end(docs, "d", d2, at("15:05"), "failed", "spend-limit");

const digest = collectDigest({ since: SINCE, until: UNTIL });
const shopRow = digest.workspaces.find((entry) => entry.project === "shop");
const docsRow = digest.workspaces.find((entry) => entry.project === "docs");

test("runs count once, in the window of their start, by the state they have now", () => {
  assert.ok(shopRow && docsRow);
  assert.equal(digest.workspaces.some((entry) => entry.project === "darius-selftest"), false, "the project that tests darius is left out");
  assert.equal(shopRow.other, 1, "inconclusive is other");
  assert.equal(docsRow.other, 0);
  assert.deepEqual([shopRow.total, shopRow.complete, shopRow.failed, shopRow.held, shopRow.running, shopRow.abandoned], [9, 3, 2, 1, 1, 1], "r1 r2 r3 r4 r6 r7 other running abandoned; r5, the imported run and r10 are outside");
  assert.deepEqual([docsRow.total, docsRow.complete, docsRow.failed], [2, 1, 1]);
  assert.deepEqual([digest.totals.total, digest.totals.failed, digest.totals.other], [11, 3, 1]);
});

test("failures by reason, per workspace and in total", () => {
  assert.deepEqual(shopRow?.failures, { timeout: 1, "no-hand-in": 1 });
  assert.deepEqual(docsRow?.failures, { "spend-limit": 1 });
  assert.deepEqual(digest.totals.failures, { timeout: 1, "no-hand-in": 1, "spend-limit": 1 });
});

/** Money sums are rounded to 6 decimals, so they compare exactly. */
function near(actual: number, expected: number): void {
  assert.equal(actual, expected);
}

test("cost counts by the time of each run.cost line, split billed (key, harness and partial) and notional (plan)", () => {
  assert.ok(shopRow && docsRow);
  near(shopRow.billedUsd, 1.5);
  near(shopRow.notionalUsd, 1.25);
  near(docsRow.billedUsd, 0);
  near(docsRow.notionalUsd, 2);
  near(digest.totals.billedUsd, 1.5);
  near(digest.totals.notionalUsd, 3.25);
  assert.deepEqual([shopRow.stopped, shopRow.partial, docsRow.stopped, docsRow.partial], [2, 1, 0, 0]);
  assert.deepEqual([digest.totals.stopped, digest.totals.partial], [2, 1]);
});

test("the key's month spend against its budget, and the inbox: counts per kind and the first items in the inbox order", () => {
  assert.equal(digest.keys.length, 1);
  assert.deepEqual([digest.keys[0]?.provider, digest.keys[0]?.workspace, digest.keys[0]?.monthlyUsd, digest.keys[0]?.resetDay], ["anthropic", null, 100, 1]);
  assert.equal(digest.keys[0]?.spendUsd, 1.75 + 5, "every key line of the month up to a day past now, the line after the window too and the line of the imported run (the key spend counts every line of the key)");
  const inbox = collectInbox({ now: UNTIL });
  assert.equal(digest.inbox.total, inbox.length);
  assert.deepEqual(digest.inbox.first.map((item) => item.id), inbox.slice(0, 5).map((item) => item.id));
  assert.ok(digest.inbox.counts.hold === 1 && digest.inbox.counts["stuck-run"] === 1 && digest.inbox.counts["failed-run"] === 1);
  assert.equal(shopRow?.waiting, 2);
  assert.equal(docsRow?.waiting, 1);
});

test("the headline and the text form: at most about 40 lines and no line wider than 100 columns", () => {
  assert.equal(digestHeadline(digest), "11 runs, 3 failed, 3 wait for you, $1.50 billed, $3.25 notional");
  const text = digestText(digest, UNTIL);
  assert.equal(text[1], "11 runs, 3 failed, 3 wait for you, $1.50 billed, $3.25 notional");
  assert.ok(text.length <= 40, String(text.length));
  assert.ok(text.every((line) => line.length <= 100));
  assert.ok(text.includes("Workspaces") && text.includes("Failures by reason") && text.includes("Keys"));
  assert.ok(text.some((line) => line.startsWith("Waiting for you")));
  assert.ok(text.some((line) => /^ {2}shop {2}9 runs, 2 failed, 1 held, \$1\.50 billed, \$1\.25 notional, 2 wait, 1 other$/u.test(line)), text.join("\n"));
  assert.ok(text.some((line) => line.startsWith("Cost notes: 2 sessions stopped")));
});

test("a long list is cut so the text stays short and narrow", () => {
  assert.ok(shopRow);
  const workspaces = Array.from({ length: 30 }, (_, index) => ({ ...shopRow, project: `workspace-with-a-long-name-${String(index)}-${"x".repeat(80)}` }));
  const failures = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`reason-${String(index)}`, 1]));
  const text = digestText({ ...digest, workspaces, totals: { ...digest.totals, failures } }, UNTIL);
  assert.ok(text.length <= 60, String(text.length));
  assert.ok(text.every((line) => line.length <= 100));
});

test("--since reads 24h, 7d and an ISO time; a bad window is refused", () => {
  const now = new Date("2026-12-02T12:00:00.000Z");
  assert.equal(parseSince("24h", now).toISOString(), "2026-12-01T12:00:00.000Z");
  assert.equal(parseSince("7d", now).toISOString(), "2026-11-25T12:00:00.000Z");
  assert.equal(parseSince("2026-12-01T00:00:00Z", now).toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(parseSince("2026-12-01", now).toISOString(), "2026-12-01T00:00:00.000Z");
  for (const bad of ["", "0h", "abc", "5m", "2027-01-01", "-3d", "yesterday"]) assert.throws(() => parseSince(bad, now), undefined, bad);
});

test("every string that comes from a ledger or an error is one clean line: no escape sequence, no key", () => {
  const evil = "\u001b]52;c;QUFB\u0007 sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123";
  // A ritual title, an outcome and a reason from a ledger: the title shows in an inbox item, the others are counted.
  ritual(docs, "evil", `Evil title${evil}`);
  const held = start(docs, "evil", at("00:30"));
  appendLine(docs, { who: "claude:1", type: "run.held", item: "ritual/evil", run: held, questions: [`which${evil}?`], at: at("00:40") });
  end(shop, "a", start(shop, "a", at("16:00")), at("16:05"), `odd${evil}`, `boom${evil}`);
  // A workspace whose ledger cannot be read: the error may quote the line.
  const broken = openProject("broken", { create: true });
  const dir = join(broken.root, "ledger", "host-a");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "open.jsonl"), `{"v":1,${evil}\n`);
  const result = collectDigest({ since: SINCE, until: UNTIL });
  const text = digestText(result, UNTIL).join("\n");
  for (const out of [JSON.stringify(result), text]) {
    assert.equal(/\p{Cc}/u.test(out.replaceAll("\\u001b", "").replaceAll("\\u0007", "").replaceAll("\\n", "").replaceAll("\n", "")), false, "no control character");
    assert.equal(out.includes("\\u001b") || out.includes("\\u0007"), false, "no escape or bell, also as JSON");
    assert.equal(out.includes("abcdefghijklmnopqrstuvwxyz0123"), false, "no key");
  }
  const item = result.inbox.first.find((one) => one.title.startsWith("Evil title"));
  assert.ok(item, "the title is there, cleaned");
  assert.equal(/\p{Cc}/u.test(item.title + (item.detail ?? "")), false);
  assert.equal(result.workspaces.find((entry) => entry.project === "shop")?.other, 2, "an outcome that is not a known word is counted as other, its text is not shown");
  assert.equal(result.workspaces.find((entry) => entry.project === "broken")?.error !== undefined, true);
  assert.ok(result.inbox.first.every((one) => one.title.length <= 160));
});

// --- the CLI ---------------------------------------------------------------------------------------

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

test("darius digest: text and JSON, any folder, exit 0; a bad --since is a usage error (2); inside a run it refuses", () => {
  const text = darius(["digest", "--since", "30d"]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout.split("\n")[1] ?? "", /^\d+ runs?, \d+ failed, \d+ waits? for you, \$\d+\.\d\d billed, \$\d+\.\d\d notional$/u);
  const json = darius(["digest", "--json"]);
  assert.equal(json.status, 0);
  const body = JSON.parse(json.stdout);
  assert.equal(body.ok, true);
  assert.deepEqual(Object.keys(body).toSorted(), ["host", "inbox", "keys", "ok", "since", "totals", "until", "workspaces"]);
  assert.equal(darius(["digest", "--since", "soon"]).status, 2);
  assert.equal(darius(["digest", "--project", "shop"]).status, 2);
  for (const name of ["DARIUS_RUN", "DARIUS_RUN_POLICY"]) {
    const ran = darius(["digest"], { [name]: "x" });
    assert.equal(ran.status, 1);
    assert.match(ran.stdout, /^! darius digest is for a person/u);
  }
});
