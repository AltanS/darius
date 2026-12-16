/**
 * The inbox (0.153.0, src/core/inbox.ts): one store fixture with every kind and its near misses, with the
 * expected count per kind (0.154.0: the web app no longer counts on its own, so the count is written out);
 * stable ids, the order, `--project`, text cleaning, the CLI, the guard inside a run and the API route.
 *
 * SAFETY: the state and config dirs are `mkdtemp` dirs. Nothing is sent. Every key and name is a placeholder.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sandbox = mkdtempSync(join(tmpdir(), "darius-inbox-test-"));
const STATE = join(sandbox, "state");
const CONFIG = join(sandbox, "config");
process.env.DARIUS_STATE_DIR = STATE;
process.env.DARIUS_CONFIG_DIR = CONFIG;
process.env.DARIUS_TAILSCALE = join(sandbox, "no-tailscale");
mkdirSync(CONFIG, { recursive: true });
writeFileSync(join(CONFIG, "config.toml"), 'host = "host-a"\n');
for (const name of ["DARIUS_PROJECT", "DARIUS_RUN", "DARIUS_RUN_POLICY"]) delete process.env[name];
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

const { appendLine, hostId } = await import("../src/core/ledger.ts");
const { openProject, putBlob, GLOBAL_PROJECT } = await import("../src/core/store.ts");
const { addVigil, pauseVigil } = await import("../src/core/sweep.ts");
const { GLOBAL_SCOPE, setKey, workspaceScope } = await import("../src/core/keys.ts");
const { collectInbox, inboxCounts, inboxId, inboxJson, INBOX_KINDS, inboxLine } = await import("../src/core/inbox.ts");
const { href } = await import("../web/app/lib/paths.ts");
const { WebApp, respond } = await import("../src/cli/serve.ts");
const { ulid } = await import("../src/core/ulid.ts");

import type { LedgerLineInput } from "../src/core/ledger.ts";
import type { Ritual } from "../src/core/model.ts";
import type { Project } from "../src/core/store.ts";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const hoursAgo = (hours: number): string => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

function ritual(project: Project, slug: string, options: { mode?: "report" | "off"; skill?: string | null; title?: string } = {}): void {
  const created = hoursAgo(500);
  const header: Ritual = { id: ulid(), kind: "ritual", slug, title: options.title ?? `Title of ${slug}`, created, updated: created, tags: [], cadence: "1d", anchor: "due", policy: { mode: options.mode ?? "report", may: [], hold: [] } };
  if (options.skill !== null) header.skill = options.skill ?? slug;
  project.writeItem({ header, body: "x\n" }, { who: "test" });
}

const SUMMARY = (questions: number) => ({ status: "ok", questions, fixed: 0, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } });

interface RunSpec {
  slug: string;
  startedHoursAgo: number;
  end?: { outcome: string; reason?: string; questions?: number; result?: object };
  held?: string[];
  ack?: boolean;
  item?: string;
}

/** One run: its start, an optional hold, an optional end, an optional acknowledgement. */
function run(project: Project, spec: RunSpec): string {
  const id = ulid();
  const item = spec.item ?? `ritual/${spec.slug}`;
  const start = spec.startedHoursAgo;
  appendLine(project, { who: "timer", type: "run.started", item, run: id, at: hoursAgo(start) });
  if (spec.held !== undefined) appendLine(project, { who: "claude:1", type: "run.held", item, run: id, questions: spec.held, at: hoursAgo(start - 0.1) });
  if (spec.end !== undefined) {
    const line: LedgerLineInput = { who: "claude:1", type: "run.completed", item, run: id, outcome: spec.end.outcome, findings_sha: null, at: hoursAgo(start - 0.2) };
    if (spec.end.reason !== undefined) line.reason = spec.end.reason;
    if (spec.end.questions !== undefined) {
      line.result = SUMMARY(spec.end.questions);
      line.result_sha = putBlob(project, `${JSON.stringify({ v: 1, status: "ok", summary: "s", items: [], questions: Array.from({ length: spec.end.questions }, (_, index) => ({ text: `Question ${String(index + 1)}: which one?` })), actions: [] })}\n`);
    }
    appendLine(project, line);
  }
  if (spec.ack === true) appendLine(project, { who: "op", type: "run.acknowledged", item, run: id, note: "seen", at: hoursAgo(start - 0.5) });
  return id;
}

function failSweep(project: Project, slug: string): void {
  const item = `vigil/${slug}`;
  appendLine(project, { who: "sweep", type: "evidence", item, check: `${item}#0`, exit: 1, outcome: "fail", output_sha: putBlob(project, "boom\n"), duration_ms: 1, at: hoursAgo(3) });
  appendLine(project, { who: "sweep", type: "vigil.swept", item, outcome: "failed", fail_kind: "broken", gate: "n/a", checks: [{ index: 0, outcome: "fail", exit: 1, fail_kind: "broken" }], at: hoursAgo(3) });
}

const VIGIL_BODY = "# checks\n\n## Verification Checklist\n\n- [ ] the page loads\n  - Command: `curl -sf http://localhost/`\n  - Expected: `exit 0`\n";

function vigil(project: Project, slug: string): void {
  addVigil(project, { slug, title: `Vigil ${slug}`, body: VIGIL_BODY, due: "2026-12-30", heavy: false, who: "test" });
}

function candle(project: Project, key: string, severity: string, more: LedgerLineInput = { who: "script", type: "candle.lit" }): void {
  appendLine(project, { who: "script", type: "candle.lit", key, title: `Candle ${key}`, severity, source: "ci:nightly", deliver: [], at: hoursAgo(10), ...more });
}

interface Seeded {
  held: string;
  ask: string;
  olderAsk: string;
  fail: string;
  stuck: string;
  docsFail: string;
  pausedStuck: string;
}

async function seed(): Promise<Seeded> {
  const shop = openProject("shop", { create: true });
  for (const slug of ["r-held", "r-ask", "r-ask-acked", "r-fail", "r-fail-acked", "r-stuck", "r-young", "r-ok"]) ritual(shop, slug);
  ritual(shop, "r-manual", { mode: "off" });
  ritual(shop, "r-noskill", { skill: null });
  const held = run(shop, { slug: "r-held", startedHoursAgo: 5, held: ["may I push the branch?"] });
  run(shop, { slug: "r-held", startedHoursAgo: 40, held: ["old question"], end: { outcome: "complete" } });
  const ask = run(shop, { slug: "r-ask", startedHoursAgo: 8, end: { outcome: "complete", questions: 2 } });
  const olderAsk = run(shop, { slug: "r-ask", startedHoursAgo: 30, end: { outcome: "complete", questions: 1 } });
  run(shop, { slug: "r-ask-acked", startedHoursAgo: 9, end: { outcome: "complete", questions: 1 }, ack: true });
  const fail = run(shop, { slug: "r-fail", startedHoursAgo: 6, end: { outcome: "failed", reason: "timeout" } });
  run(shop, { slug: "r-fail-acked", startedHoursAgo: 7, end: { outcome: "failed", reason: "timeout" }, ack: true });
  const stuck = run(shop, { slug: "r-stuck", startedHoursAgo: 3 });
  run(shop, { slug: "r-young", startedHoursAgo: 1 });
  run(shop, { slug: "r-ok", startedHoursAgo: 2, end: { outcome: "complete" } });
  run(shop, { slug: "r-manual", startedHoursAgo: 4, end: { outcome: "failed", reason: "unknown" } });
  run(shop, { slug: "r-noskill", startedHoursAgo: 4, end: { outcome: "failed", reason: "unknown" } });
  appendLine(shop, { who: "import", type: "run.started", item: "ritual/r-imported", run: ulid(), at: hoursAgo(20) });

  vigil(shop, "v-flag");
  vigil(shop, "v-ok");
  vigil(shop, "v-paused");
  failSweep(shop, "v-flag");
  failSweep(shop, "v-paused");
  pauseVigil(shop, { slug: "v-paused", reason: "waiting on the vendor", until: "2999-01-01", who: "test" });
  // A stuck check of a flagged vigil shows on the vigil's card only. A paused vigil has no card, so its stuck check is a stuck run.
  run(shop, { slug: "v-flag", startedHoursAgo: 4, item: "vigil/v-flag" });
  const pausedStuck = run(shop, { slug: "v-paused", startedHoursAgo: 5, item: "vigil/v-paused" });

  candle(shop, "c-lit", "high", { who: "script", type: "candle.lit", target: "web-1" });
  candle(shop, "c-out", "high");
  appendLine(shop, { who: "op", type: "candle.blown-out", key: "c-out", at: hoursAgo(5) });
  candle(shop, "c-answered", "high");
  appendLine(shop, { who: "op", type: "candle.answered", key: "c-answered", note: "looked", severity: "high", at: hoursAgo(5) });

  const docs = openProject("docs", { create: true });
  ritual(docs, "d-fail");
  const docsFail = run(docs, { slug: "d-fail", startedHoursAgo: 30, end: { outcome: "failed" } });
  candle(docs, "disk-full", "critical");

  const broken = openProject("broken", { create: true });
  const ledgerDir = join(broken.root, "ledger", "host-a");
  mkdirSync(ledgerDir, { recursive: true });
  writeFileSync(join(ledgerDir, "open.jsonl"), "this is not a ledger line\n");

  const rejected = await setKey({ provider: "openai", scope: workspaceScope("shop"), label: "", secret: "sk-test-placeholder-0000000000000001" });
  const noCredit = await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, label: "", secret: "sk-ant-test-placeholder-00000000000002" });
  const global = openProject(GLOBAL_PROJECT, { create: true });
  appendLine(global, { who: "t", type: "key.blocked", fingerprint: rejected.record.fingerprint, reason: "rejected", detail: "HTTP 401.", at: hoursAgo(9) });
  appendLine(global, { who: "t", type: "key.blocked", fingerprint: noCredit.record.fingerprint, reason: "no-credit", detail: "HTTP 402.", at: hoursAgo(11) });
  return { held, ask, olderAsk, fail, stuck, docsFail, pausedStuck };
}

const seeded = await seed();

// --- the fixture ---------------------------------------------------------------

test("the count per kind for the fixture store: the near misses are not in it", () => {
  const items = collectInbox({ now: NOW });
  assert.deepEqual(inboxCounts(items), { hold: 1, question: 1, "failed-run": 2, "stuck-run": 2, candle: 2, vigil: 1, "key-blocked": 2, "unreadable-project": 1 });
  assert.equal(items.length, 12, "the total is the badge of Places");
});

test("an older open ask of the same ritual folds under the newest and is no item of its own (`earlier`, newest first)", () => {
  const ask = collectInbox({ now: NOW }).find((item) => item.kind === "question" && item.ref.ritual === "r-ask");
  assert.equal(ask?.ref.run, seeded.ask);
  assert.deepEqual(ask?.earlier, [seeded.olderAsk]);
  assert.equal(collectInbox({ now: NOW }).filter((item) => item.ref.run === seeded.olderAsk).length, 0);
  assert.equal(collectInbox({ now: NOW }).find((item) => item.kind === "question" && item.ref.ritual !== "r-ask")?.earlier, undefined, "no older ask: the field is absent");
});

test("the near misses wait for nobody: an answered ask, an acknowledged failure, a manual ritual, a ritual with no skill, a young run, a candle that is out or answered, a paused vigil, a passing vigil, an imported run", () => {
  const items = collectInbox({ now: NOW });
  const slugs = new Set(items.flatMap((item) => [item.ref.ritual, item.ref.vigil, item.ref.candle]).filter((slug) => slug !== undefined));
  for (const near of ["r-ask-acked", "r-fail-acked", "r-manual", "r-noskill", "r-young", "r-ok", "r-imported", "c-out", "c-answered", "v-ok"]) assert.equal(slugs.has(near), false, near);
  assert.equal(items.some((item) => item.kind === "vigil" && item.ref.vigil === "v-paused"), false, "a paused vigil asks nothing");
  assert.equal(items.some((item) => item.kind === "stuck-run" && item.ref.vigil === "v-flag"), false, "the stuck check of a flagged vigil shows on the vigil");
  assert.equal(items.find((item) => item.kind === "stuck-run" && item.ref.vigil === "v-paused")?.ref.run, seeded.pausedStuck, "the stuck check of a paused vigil is a stuck run, ");
  assert.equal(items.find((item) => item.kind === "hold")?.ref.run, seeded.held, "the older held-then-completed run is not held");
});

// --- the shape of an item ---------------------------------------------------------------------------

test("an item has its id, severity, since, host, ref, act and the href of its card", () => {
  const items = collectInbox({ now: NOW });
  const byId = new Map(items.map((item) => [item.id, item]));
  const hold = byId.get(inboxId("hold", "shop", seeded.held));
  assert.ok(hold);
  assert.deepEqual([hold.kind, hold.project, hold.severity, hold.host, hold.title, hold.detail], ["hold", "shop", "high", "host-a", "Title of r-held", "may I push the branch?"]);
  assert.equal(hold.since, hoursAgo(4.9), "the time of the run.held line");
  assert.deepEqual(hold.ref, { run: seeded.held, ritual: "r-held" });
  assert.equal(hold.act, `darius run show ${seeded.held} --project shop`);
  assert.equal(hold.href, href({ to: "run", ws: "shop", run: seeded.held }));

  const ask = byId.get(inboxId("question", "shop", seeded.ask));
  assert.ok(ask);
  assert.deepEqual([ask.severity, ask.detail, ask.since], ["high", "Question 1: which one?", hoursAgo(7.8)]);

  const fail = byId.get(inboxId("failed-run", "shop", seeded.fail));
  assert.ok(fail);
  assert.deepEqual([fail.severity, fail.detail, fail.href], ["medium", "timeout", href({ to: "run", ws: "shop", run: seeded.fail })]);
  assert.equal(byId.get(inboxId("failed-run", "docs", seeded.docsFail))?.detail, "unknown", "a failed run with no reason reads unknown");

  const stuck = byId.get(inboxId("stuck-run", "shop", seeded.stuck));
  assert.deepEqual([stuck?.severity, stuck?.detail], ["medium", "running for 3 h"]);

  const lit = byId.get(inboxId("candle", "shop", "c-lit"));
  assert.ok(lit);
  assert.deepEqual([lit.severity, lit.detail, lit.href, lit.act], ["high", "high web-1", href({ to: "candle", ws: "shop", key: "c-lit" }), "darius candle show c-lit --project shop"]);
  assert.equal(byId.get(inboxId("candle", "docs", "disk-full"))?.severity, "critical");

  const flagged = byId.get(inboxId("vigil", "shop", "v-flag"));
  assert.ok(flagged);
  assert.deepEqual([flagged.severity, flagged.href, flagged.act, flagged.since], ["medium", href({ to: "vigil", ws: "shop", slug: "v-flag" }), "darius vigil show v-flag --project shop", hoursAgo(3)]);

  const keys = items.filter((item) => item.kind === "key-blocked");
  assert.deepEqual(keys.map((item) => [item.project, item.severity, item.href, item.act, item.title, item.detail]).toSorted(), [
    [null, "high", "/settings/keys", "darius key list", "Anthropic key", "no credit left"],
    ["shop", "high", "/settings/keys", "darius key list", "OpenAI key", "rejected by the provider"],
  ]);
  assert.deepEqual(keys.map((item) => [item.title, item.fix]).toSorted(), [["Anthropic key", "Add credit with the provider, then check it again."], ["OpenAI key", "Set a new key."]]);
  assert.ok(keys.every((item) => item.id.startsWith("key-blocked:") && /:[0-9a-f]{12}:[0-9a-f]{8}$/u.test(item.id)), "the id ends with the fingerprint and the hash of it");
  assert.ok(keys.some((item) => item.id.startsWith("key-blocked:_global:")), "a global key has the project _global in its id");

  const broken = byId.get(inboxId("unreadable-project", "broken", "broken"));
  assert.ok(broken);
  assert.deepEqual([broken.severity, broken.href, broken.project], ["high", href({ to: "overview", ws: "broken" }), "broken"]);
  assert.ok(items.every((item) => item.title.length <= 160 && (item.detail ?? "").length <= 160));
});

test("ids are stable across two reads, and the order is severity first (critical first), then the oldest since first", () => {
  const first = collectInbox({ now: NOW });
  const second = collectInbox({ now: new Date(NOW.getTime() + 1000) });
  assert.deepEqual(first.map((item) => item.id), second.map((item) => item.id));
  const rank = ["critical", "high", "medium", "low", "info"];
  for (let index = 1; index < first.length; index += 1) {
    const [before, after] = [first[index - 1], first[index]];
    assert.ok(before !== undefined && after !== undefined);
    const [one, two] = [rank.indexOf(before.severity), rank.indexOf(after.severity)];
    assert.ok(one <= two, `${before.id} before ${after.id}`);
    if (one === two && before.kind !== "unreadable-project" && after.kind !== "unreadable-project") assert.ok(before.since <= after.since, `${before.id} is older than ${after.id}`);
  }
  assert.equal(first[0]?.severity, "critical");
  assert.equal(first[0]?.id, inboxId("candle", "docs", "disk-full"));
});

test("--project narrows to one workspace and leaves out the keys for all workspaces", () => {
  const shop = collectInbox({ project: "shop", now: NOW });
  assert.ok(shop.length > 0 && shop.every((item) => item.project === "shop"));
  assert.deepEqual(shop.filter((item) => item.kind === "key-blocked").map((item) => item.title), ["OpenAI key"]);
  assert.deepEqual(collectInbox({ project: "docs", now: NOW }).map((item) => item.kind).toSorted(), ["candle", "failed-run"]);
});

test("the project that tests darius itself is left out, as in the web app's total, unless it is named or includeSelftest is set", () => {
  const selftest = openProject("darius-selftest", { create: true });
  candle(selftest, "self", "high");
  assert.equal(collectInbox({ now: NOW }).some((item) => item.project === "darius-selftest"), false);
  assert.equal(collectInbox({ project: "darius-selftest", now: NOW }).length, 1);
  assert.equal(collectInbox({ includeSelftest: true, now: NOW }).filter((item) => item.project === "darius-selftest").length, 1, "includeSelftest lists it for the web app, which filters by its setting");
});

// --- text ------------------------------------------------------------------------------------------

test("a title is one line with no control character and no secret, at most 160 characters", () => {
  const dirty = `Disk \u001b[31mfull\u0007 on\nthe host\ttoken=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123 ${"x".repeat(400)}`;
  const line = inboxLine(dirty);
  assert.equal(/\p{Cc}/u.test(line), false);
  assert.equal(line.includes("abcdefghijklmnopqrstuvwxyz0123"), false);
  assert.ok(line.length <= 160);
  assert.match(line, /^Disk .*full on the host/u);

  const project = openProject("shop");
  candle(project, "dirty", "low", { who: "script", type: "candle.lit", title: dirty });
  const item = collectInbox({ now: NOW }).find((entry) => entry.id === inboxId("candle", "shop", "dirty"));
  assert.ok(item);
  assert.equal(/\p{Cc}/u.test(item.title), false);
  assert.equal(item.title.includes("abcdefghijklmnopqrstuvwxyz0123"), false);
  assert.ok(item.title.length <= 160);
});

test("a candle key that is not safe to show stays out of the ref and the act, its href is the candle list, and every id ends with a hash of the raw reference", () => {
  const project = openProject("shop");
  candle(project, "odd key\u001b[2J", "low");
  candle(project, "plain key", "low");
  // Two keys that show alike once the control character is dropped.
  candle(project, "dup\u0001key", "low");
  candle(project, "dup\u0002key", "low");
  const items = collectInbox({ now: NOW });
  const odd = items.find((item) => item.id === inboxId("candle", "shop", "odd key\u001b[2J"));
  assert.ok(odd);
  assert.equal(odd.act, "darius candle list --project shop");
  assert.deepEqual(odd.ref, {});
  assert.equal(odd.href, "/w/shop/candles");
  assert.equal(/\p{Cc}/u.test(odd.id), false);
  const plain = items.find((item) => item.ref.candle === "plain key");
  assert.equal(plain?.act, "darius candle show 'plain key' --project shop");
  assert.equal(plain?.href, "/w/shop/candles/plain%20key");
  const dups = items.filter((item) => item.id.startsWith("candle:shop:dupkey:"));
  assert.equal(dups.length, 2, "two keys that mask to the same text");
  assert.notEqual(dups[0]?.id, dups[1]?.id, "give two ids");
  assert.ok(items.every((item) => /:[0-9a-f]{8}$/u.test(item.id)), "every id ends with 8 hex of a hash");
  assert.equal(inboxId("candle", "shop", "dup\u0001key"), inboxId("candle", "shop", "dup\u0001key"), "the same at each read");
});

// --- the CLI and the API ----------------------------------------------------------------------------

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

test("darius inbox: text lines, the act command under each, a last line of counts; exit 0; works from any folder", () => {
  const ran = darius(["inbox"]);
  assert.equal(ran.status, 0, ran.stderr);
  const lines = ran.stdout.trimEnd().split("\n");
  assert.match(lines[0] ?? "", /^CRITICAL {2}candle {2}docs {2}Candle disk-full {2}\(2026-\d\d-\d\d \d\d:\d\d UTC, (?:now|\d+ (?:min|h|d))\)$/u);
  assert.equal(lines[1]?.startsWith("    "), true);
  assert.match(lines.at(-1) ?? "", /^\d+ waiting: .*\d+ hold, \d+ question, \d+ failed-run/u);
  assert.ok(ran.stdout.includes("    darius run show"), "the act command is indented");
  const one = darius(["inbox", "--project", "docs"]);
  assert.equal(one.status, 0);
  assert.match(one.stdout.trimEnd().split("\n").at(-1) ?? "", /^2 waiting: 1 failed-run, 1 candle$/u);
});

test("darius inbox --json has the counts and the items; an empty project says so in words; an unknown project is refused", () => {
  const ran = darius(["inbox", "--json"]);
  assert.equal(ran.status, 0);
  const body = JSON.parse(ran.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.host, hostId());
  assert.equal(body.count, body.items.length);
  assert.deepEqual(Object.keys(body.counts), [...INBOX_KINDS]);
  assert.deepEqual(Object.keys(body.items[0]).toSorted(), ["act", "detail", "host", "href", "id", "kind", "project", "ref", "severity", "since", "title"]);
  openProject("quiet", { create: true });
  const quiet = darius(["inbox", "--project", "quiet"]);
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stdout, "Nothing waits for you.\n");
  const missing = darius(["inbox", "--project", "nope"]);
  assert.equal(missing.status, 1);
});

test("darius inbox refuses inside a run, by DARIUS_RUN or DARIUS_RUN_POLICY, and says so as JSON too", () => {
  for (const name of ["DARIUS_RUN", "DARIUS_RUN_POLICY"]) {
    const ran = darius(["inbox"], { [name]: "x" });
    assert.equal(ran.status, 1, name);
    assert.match(ran.stdout, /^! darius inbox is for a person/u);
    const json = darius(["inbox", "--json"], { [name]: "x" });
    assert.equal(JSON.parse(json.stdout).ok, false);
  }
});

const APP = new WebApp(join(sandbox, "no-build"));

interface ApiBody {
  generatedAt?: string;
  host?: string;
  count?: number;
  counts?: object;
  items?: { project: string | null }[];
  error?: string;
}

interface ApiAnswer {
  status: number;
  body: ApiBody;
}

async function api(path: string): Promise<ApiAnswer> {
  const reply = await respond("GET", new URL(path, "http://host-a:4747"), new Headers(), "owner on host-b", APP);
  const text = reply.body instanceof Uint8Array ? new TextDecoder().decode(reply.body) : reply.body;
  assert.match(reply.headers.get("content-type") ?? "", /^application\/json/u);
  assert.equal(reply.headers.get("cache-control"), "no-store");
  return { status: reply.status, body: JSON.parse(text) };
}

test("GET /api/inbox.json answers like the CLI, ?project= narrows it, an unknown project is 404, POST is refused", async () => {
  const all = await api("/api/inbox.json");
  assert.equal(all.status, 200);
  assert.equal(all.body.count, inboxJson().count);
  assert.deepEqual(Object.keys(all.body).toSorted(), ["count", "counts", "generatedAt", "host", "items"]);
  const shop = await api("/api/inbox.json?project=shop");
  assert.equal(shop.status, 200);
  assert.ok((shop.body.items ?? []).length > 0 && (shop.body.items ?? []).every((item) => item.project === "shop"));
  assert.equal((await api("/api/inbox.json?project=nope")).status, 404);
  assert.equal((await api("/api/inbox.json?project=")).status, 400);
  const post = await respond("POST", new URL("http://host-a:4747/api/inbox.json"), new Headers(), "owner on host-b", APP);
  assert.equal(post.status === 405 || post.status === 404 || post.status === 403, true);
});

/** Splits a single-quoted shell command emitted by `inbox.act` into argv tokens (dropping the leading `darius`). */
function parseActArgv(act: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inSingle = false;
  for (let index = 0; index < act.length; index += 1) {
    const ch = act[index] ?? "";
    if (inSingle) {
      if (ch === "'" && act.slice(index, index + 4) === "'\\''") {
        current += "'";
        index += 3;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
        continue;
      }
      current += ch;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (current !== "") {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }
  if (current !== "") tokens.push(current);
  assert.equal(tokens[0], "darius", `expected darius command: ${act}`);
  return tokens.slice(1);
}

test("every darius inbox action hint parses and executes cleanly both outside a project dir and inside a ritual-only checkout", () => {
  const ran = darius(["inbox", "--json"]);
  assert.equal(ran.status, 0, ran.stderr);
  const body: { items: { kind: string; act: string; project: string | null }[] } = JSON.parse(ran.stdout);
  assert.ok(body.items.length > 0);
  // Also test from inside a linked checkout whose marker does NOT own vigil.
  const ritualOnlyRepo = join(sandbox, "ritual-only-repo");
  mkdirSync(ritualOnlyRepo, { recursive: true });
  writeFileSync(join(ritualOnlyRepo, ".darius.toml"), 'v = 3\nproject = "ritual-only-repo"\ntz = "UTC"\nkinds = ["ritual"]\n');

  for (const cwd of [sandbox, ritualOnlyRepo]) {
    for (const item of body.items) {
      const argv = parseActArgv(item.act);
      const result = spawnSync(BIN, argv, { encoding: "utf8", env: { ...process.env }, cwd });
      assert.notEqual(result.status, 2, `${item.kind} (${item.act}) in ${cwd} failed with usage error: ${result.stderr}`);
      if (item.kind === "unreadable-project") {
        assert.equal(result.status, 1, `unreadable project doctor reports unhealthy: ${result.stdout} ${result.stderr}`);
        assert.match(result.stdout, /FAIL: project broken is unreadable/u);
      } else {
        assert.equal(result.status, 0, `${item.kind} (${item.act}) in ${cwd} failed: ${result.stderr}`);
      }
    }
    // Also verify `darius vigil list --project shop` works from both directories.
    const listed = spawnSync(BIN, ["vigil", "list", "--project", "shop"], { encoding: "utf8", env: { ...process.env }, cwd });
    assert.equal(listed.status, 0, `vigil list --project shop in ${cwd}: ${listed.stderr}`);
    assert.match(listed.stdout, /v-flag/u);
  }
});

test("inbox vigil detail uses plain words for unknown, pending, and broken failKind values", () => {
  const plain = openProject("vigil-words", { create: true });
  for (const [slug, failKind] of [
    ["v-real-fail", "unknown"],
    ["v-pending", "pending"],
    ["v-broken", "broken"],
  ] as const) {
    vigil(plain, slug);
    const item = `vigil/${slug}`;
    appendLine(plain, { who: "sweep", type: "evidence", item, check: `${item}#0`, exit: 1, outcome: "fail", output_sha: putBlob(plain, "out\n"), duration_ms: 1, at: hoursAgo(2) });
    appendLine(plain, { who: "sweep", type: "vigil.swept", item, outcome: "failed", fail_kind: failKind, gate: "n/a", checks: [{ index: 0, outcome: "fail", exit: 1, fail_kind: failKind }], at: hoursAgo(2) });
  }
  const items = collectInbox({ project: "vigil-words", now: NOW });
  const bySlug = new Map(items.map((item) => [item.ref.vigil, item.detail]));
  assert.equal(bySlug.get("v-real-fail"), "a check failed");
  assert.equal(bySlug.get("v-pending"), "a check is still pending");
  assert.equal(bySlug.get("v-broken"), "a check could not run (broken)");
});
