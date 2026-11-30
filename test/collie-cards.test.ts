/**
 * Question cards (0.152.0, docs/collie.md): one card per hold, raised by the Collie agent, answered on the phone
 * through the web app's own answer path, closed when the hold was answered elsewhere, raised again after a restart.
 * The wire is driven with the SDK's own `core.handle(request)` (no socket). The answer path runs the real CLI for
 * `darius run answer` and a fake starter for `darius run resume`. Also: the second switch and its CLI, the caller
 * rule, the service's choice of caps, the shared answer path, and darius's own push for a held run.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-cards-"));
const CONFIG = join(SANDBOX, "config");
const RUNTIME = join(SANDBOX, "runtime");
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state-0");
process.env.DARIUS_CONFIG_DIR = CONFIG;
process.env.CLAUDE_CONFIG_DIR = join(SANDBOX, "claude-home");
process.env.XDG_RUNTIME_DIR = RUNTIME;
mkdirSync(CONFIG, { recursive: true });
mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
writeFileSync(join(CONFIG, "config.toml"), 'host = "host-a"\n\n[run]\nsandbox = "off"\n');
for (const name of ["DARIUS_PROJECT", "DARIUS_RUN", "DARIUS_RUN_POLICY", "ANTHROPIC_API_KEY"]) delete process.env[name];

const { parseArgs } = await import("../src/cli/args.ts");
const { collieCommand, cardsStatus } = await import("../src/cli/collie.ts");
const { UsageError } = await import("../src/cli/registry.ts");
const { appendLine, readLedger } = await import("../src/core/ledger.ts");
const { GLOBAL_PROJECT, openProject } = await import("../src/core/store.ts");
const { ulid } = await import("../src/core/ulid.ts");
const { heldPushReplaced, holdGetsCard, ledgerAlerts } = await import("../src/core/alerts.ts");
const { changesCollie } = await import("../src/harness/gate.ts");
const { CollieAgent, MAX_CARD_RAISES } = await import("../src/collie/agent.ts");
const { CARD_NOTE, cappedHolds, cardFor, normaliseAnswer, NOT_USABLE, SAVED_CONTINUES, ANSWERED_ELSEWHERE, PHONE_WHO, REASON_BYTES } = await import("../src/collie/cards.ts");
const { askIdFor, cardsCallerCheck, canRunCallerRule, userUnitOf, newCore, CARDS_CAPS, AGENT_CAPS, WORKSPACE_ID } = await import("../src/collie/sdk.ts");
const { startCollieService } = await import("../src/collie/service.ts");
const { chooseCards, collieCardsView, collieAgentView, COLLIE_CARDS, setCollieAgent, setCollieCards, wantedCards, cardsReplacePush, ALL_HOSTS } = await import("../src/collie/switch.ts");
const { answerHeldRun } = await import("../src/runner/answer-held.ts");
const { heldAnswerDeps, runCli } = await import("../src/web/action-api.ts");
const { RESUME_STARTED_PREFIX } = await import("../src/cli/run-due.ts");

import type { Command, ParsedArgs } from "../src/cli/registry.ts";
import type { JsonValue, LedgerLine, Policy, Ritual } from "../src/core/model.ts";
import type { AgentSdk, CollieCore } from "../src/collie/sdk.ts";
import type { HeldAnswerRequest, ResumeOutcome } from "../src/runner/answer-held.ts";
import type { CardHooks } from "../src/collie/agent.ts";

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

const HOST = "host-a";
const POLICY: Policy = { mode: "report", may: ["Bash(darius *)"], hold: ["git push"] };

let storeNumber = 0;
function freshStore(): void {
  storeNumber += 1;
  process.env.DARIUS_STATE_DIR = join(SANDBOX, `state-${String(storeNumber)}`);
  openProject(GLOBAL_PROJECT, { create: true });
}

interface Held {
  project: string;
  run: string;
  item: string;
}

function seedHeld(project: string, questions: readonly string[], title = "Nightly report"): Held {
  const slug = "nightly";
  const p = openProject(project, { create: true });
  if (p.readItem("ritual", slug) === null) {
    const now = new Date().toISOString();
    const header: Ritual = { id: ulid(), kind: "ritual", slug, title, created: now, updated: now, tags: [], cadence: "1d", anchor: "due", policy: POLICY };
    p.writeItem({ header, body: "Hold, then complete.\n" }, { who: "test" });
  }
  const run = ulid();
  const item = `ritual/${slug}`;
  appendLine(p, { who: "test", type: "run.started", item, run, login: "plan" });
  mkdirSync(join(p.root, "runs", run), { recursive: true });
  appendLine(p, { who: "claude:1", type: "run.held", item, run, questions: [...questions] });
  return { project, run, item };
}

function named<T>(value: JsonValue | undefined): T {
  // SAFETY: a test reads only the fields it names from a reply of the SDK; a wrong shape fails the assertion that follows.
  return value as T;
}

interface WireReply {
  status: number;
  body: { [key: string]: JsonValue };
}

async function wire(core: CollieCore, path: string, body?: JsonValue): Promise<WireReply> {
  const headers = new Headers({ "x-collie-session": "1" });
  if (body !== undefined) headers.set("content-type", "application/json");
  const init: RequestInit = body === undefined ? { method: "GET", headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const response = await core.handle(new Request(`http://agent/session/v1${path}`, init));
  return { status: response.status, body: named<{ [key: string]: JsonValue }>(await response.json()) };
}

interface AskView {
  id: string;
  kind: string;
  toolCallId: string;
  title: string;
  itemId: string;
  reason?: string;
  maxLength?: number;
  fields?: { id: string; label: string; kind: string; required?: boolean; maxLength?: number }[];
  push?: { title?: string; line?: string };
  revision: number;
}

interface PaneEvents {
  asks: AskView[];
  closed: { askId: string; decidedBy?: string }[];
  notices: string[];
}

async function events(core: CollieCore, pane: string): Promise<PaneEvents> {
  const hello = await wire(core, "/hello");
  const { body } = await wire(core, `/pane/${pane}/events?after=0&epoch=${String(hello.body.epoch)}`);
  const list = named<{ type: string; ask?: AskView; askId?: string; decidedBy?: string; item?: { id: string; kind: string; text?: string } }[]>(body.events);
  return {
    asks: list.flatMap((event) => (event.type === "ask" && event.ask !== undefined ? [event.ask] : [])),
    closed: list.flatMap((event) => (event.type === "ask-closed" && event.askId !== undefined ? [{ askId: event.askId, decidedBy: event.decidedBy }] : [])),
    notices: list.flatMap((event) => (event.type === "item" && event.item?.kind === "notice" && event.item.id.startsWith("card-") ? [event.item.text ?? ""] : [])),
  };
}

async function openAsks(core: CollieCore): Promise<string[]> {
  const { body } = await wire(core, "/snapshot");
  const panes = named<{ id: string; openAsks?: { id: string }[] }[]>(body.panes);
  return panes.flatMap((pane) => (pane.openAsks ?? []).map((ask) => ask.id));
}

/** The resume starts: the fake starter writes the CLI's "started run" line, as `darius run resume` does. */
interface Starts {
  argv: string[][];
}

function answerHooks(starts: Starts): CardHooks {
  const deps = heldAnswerDeps({
    readiness: () => Promise.reject(new Error("no follow-up here")),
    start: (argv, log) => {
      starts.argv.push([...argv]);
      const run = argv.at(-1) ?? "";
      appendFileSync(log, `${RESUME_STARTED_PREFIX}${run} on ${HOST}\n`);
      return { exited: new Promise(() => undefined) };
    },
    run: runCli,
    waitMs: 2_000,
    nowHost: () => undefined,
  });
  return { answer: (request: HeldAnswerRequest) => answerHeldRun<ResumeOutcome>(request, deps) };
}

interface Shown {
  core: CollieCore;
  agent: InstanceType<typeof CollieAgent>;
  starts: Starts;
}

function show(options: { cards?: boolean; hooks?: CardHooks } = {}): Shown {
  const starts: Starts = { argv: [] };
  const isCards = options.cards !== false;
  const core = newCore(() => undefined, isCards ? { units: ["collie.service"] } : undefined);
  const workspace = core.workspace(WORKSPACE_ID, { title: "darius" });
  const agent = isCards ? new CollieAgent({ workspace, host: HOST, now: Date.now, cards: options.hooks ?? answerHooks(starts) }) : new CollieAgent({ workspace, host: HOST, now: Date.now });
  agent.rebuild();
  core.ready();
  return { core, agent, starts };
}

async function until(what: string, check: () => boolean | Promise<boolean>, limitMs = 15_000): Promise<void> {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
}

function answered(project: string, run: string): LedgerLine[] {
  return readLedger(openProject(project)).filter((line) => line.type === "run.answered" && line.run === run);
}

async function answer(core: CollieCore, pane: string, ask: AskView, reply: JsonValue, requestId = ulid()): Promise<WireReply> {
  return wire(core, `/pane/${pane}/answer`, { requestId, askId: ask.id, revision: ask.revision, answer: reply });
}

// --- the card --------------------------------------------------------------------------------

test("a held run with 1 question raises one text card: title, reason, push, ids", async () => {
  freshStore();
  const held = seedHeld("cards-one", ["Which site first?"]);
  const { core } = show();
  const { asks } = await events(core, held.run);
  assert.equal(asks.length, 1);
  const ask = asks[0];
  assert.ok(ask !== undefined);
  assert.equal(ask.kind, "text");
  assert.equal(ask.toolCallId, "hold-0");
  assert.equal(ask.id, askIdFor(held.run, "hold-0"));
  assert.equal(ask.itemId, "held-0");
  assert.equal(ask.title, "Nightly report: 1 question");
  assert.equal(ask.reason, "1. Which site first?");
  assert.equal(ask.maxLength, 500);
  assert.deepEqual(ask.push, { title: "Nightly report waits for you", line: "Which site first?" });
  assert.deepEqual(await openAsks(core), [ask.id]);
  const hello = await wire(core, "/hello");
  assert.deepEqual(hello.body.caps, { ...Object.fromEntries(Object.keys(named<object>(hello.body.caps)).map((key) => [key, false])), ...CARDS_CAPS });
});

test("3 questions raise a form with one required text field per question, numbered as run answer numbers them", async () => {
  freshStore();
  const p = openProject("cards-three", { create: true });
  const held = seedHeld("cards-three", ["First?"]);
  // A second hold: its questions are 2 to 4.
  appendLine(p, { who: "test", type: "run.answered", item: held.item, run: held.run, n: 1, text: "yes" });
  appendLine(p, { who: "test", type: "run.resumed", item: held.item, run: held.run });
  appendLine(p, { who: "claude:1", type: "run.held", item: held.item, run: held.run, questions: ["Which site?", "Delete the old report?", "Mail whom?"] });
  const { core } = show();
  const { asks } = await events(core, held.run);
  assert.equal(asks.length, 1);
  const ask = asks[0];
  assert.equal(ask?.kind, "form");
  assert.equal(ask?.toolCallId, "hold-1");
  assert.equal(ask?.title, "Nightly report: 3 questions");
  assert.deepEqual(ask?.fields, [
    { id: "q2", label: "Question 2", kind: "text", required: true, maxLength: 500 },
    { id: "q3", label: "Question 3", kind: "text", required: true, maxLength: 500 },
    { id: "q4", label: "Question 4", kind: "text", required: true, maxLength: 500 },
  ]);
  assert.equal(ask?.reason, "2. Which site?\n3. Delete the old report?\n4. Mail whom?");
});

test("7 questions raise no card; the held notice stays", async () => {
  freshStore();
  const held = seedHeld("cards-seven", ["a?", "b?", "c?", "d?", "e?", "f?", "g?"]);
  const { core } = show();
  assert.deepEqual((await events(core, held.run)).asks, []);
  assert.deepEqual(await openAsks(core), []);
});

test("the card's texts are cleaned, masked and clipped to the SDK's limits; one question too empty to show gives no card", () => {
  const secret = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH";
  const long = `${"x".repeat(3000)} ${secret}`;
  const card = cardFor({ run: "r", holdFrom: 0, questions: [`\u001b]52;c;evil\u0007Use ${secret}?`, long, "ok?"] }, "T".repeat(400), "held-0");
  assert.ok(card !== undefined);
  const reason = card.input.reason ?? "";
  assert.ok(new TextEncoder().encode(reason).length <= REASON_BYTES);
  assert.doesNotMatch(reason, /sk-ant-api03-abcdef/u);
  assert.ok(!reason.includes("\u001b") && !reason.includes("\u0007"));
  assert.match(reason, /^1\. .*\n2\. x+…\n3\. ok\?$/u);
  assert.ok(new TextEncoder().encode(card.input.title).length <= 256);
  assert.ok([...(card.input.push?.title ?? "")].length <= 60);
  assert.ok([...(card.input.push?.line ?? "")].length <= 120);
  assert.equal(cardFor({ run: "r", holdFrom: 0, questions: ["ok?", "\u0007 \u001b"] }, "T", "held-0"), undefined);
  assert.equal(normaliseAnswer("  a\n\tb \u0000 c  "), "a b c");
});

// --- the answer ------------------------------------------------------------------------------

test("an answer over the wire writes run.answered with who collie:phone, starts the resume, and says so in the pane", async () => {
  freshStore();
  const held = seedHeld("cards-answer", ["Which site first?"]);
  const { core, starts } = show();
  const ask = (await events(core, held.run)).asks[0];
  assert.ok(ask !== undefined);
  const reply = await answer(core, held.run, ask, { text: "  the  blog\nfirst " });
  assert.deepEqual(reply.body, { result: "taken" });
  await until("the notice", async () => (await events(core, held.run)).notices.length > 0);
  const lines = answered(held.project, held.run);
  assert.equal(lines.length, 1);
  assert.equal(lines[0]?.who, PHONE_WHO);
  assert.equal(lines[0]?.n, 1);
  assert.equal(lines[0]?.text, "the blog first");
  assert.equal(starts.argv.length, 1);
  assert.deepEqual(starts.argv[0], ["run", "resume", `--project=${held.project}`, `--who=${PHONE_WHO}`, "--", held.run]);
  assert.deepEqual((await events(core, held.run)).notices, [SAVED_CONTINUES]);
  // A second tap finds the card decided.
  const again = await answer(core, held.run, ask, { text: "other" });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "decided");
  assert.equal(answered(held.project, held.run).length, 1);
});

test("a form's answer writes one line per question; an unusable answer writes nothing and raises the card again", async () => {
  freshStore();
  const held = seedHeld("cards-form", ["Which?", "When?"]);
  const { core, agent } = show();
  const first = (await events(core, held.run)).asks[0];
  assert.ok(first !== undefined);
  // Blanks only: the SDK takes it (it is not empty), darius does not.
  const blank = await answer(core, held.run, first, { values: { q1: "  \t ", q2: "now" } });
  assert.deepEqual(blank.body, { result: "taken" });
  await until("the card again", async () => (await events(core, held.run)).asks.length === 2);
  const view = await events(core, held.run);
  assert.deepEqual(view.notices, [NOT_USABLE]);
  assert.deepEqual(answered(held.project, held.run), []);
  const second = view.asks[1];
  assert.equal(second?.toolCallId, "hold-0-r1");
  assert.deepEqual(agent.openCardIds(), [askIdFor(held.run, "hold-0-r1")]);
  assert.ok(second !== undefined);
  await answer(core, held.run, second, { values: { q1: "the blog", q2: "now" } });
  await until("two answers", () => answered(held.project, held.run).length === 2);
  assert.deepEqual(answered(held.project, held.run).map((line) => [line.n, line.text, line.who]), [
    [1, "the blog", PHONE_WHO],
    [2, "now", PHONE_WHO],
  ]);
  assert.ok(MAX_CARD_RAISES >= 2);
});

test("an answer after the hold was answered in the ledger writes nothing", async () => {
  freshStore();
  const held = seedHeld("cards-late", ["Which?"]);
  const calls: HeldAnswerRequest[] = [];
  const { core } = show({ hooks: { answer: (request) => (calls.push(request), Promise.reject(new Error("must not be called"))) } });
  const ask = (await events(core, held.run)).asks[0];
  assert.ok(ask !== undefined);
  // The web app answered, and the agent has not polled since.
  appendLine(openProject(held.project), { who: "web:owner", type: "run.answered", item: held.item, run: held.run, n: 1, text: "from the web" });
  await answer(core, held.run, ask, { text: "from the phone" });
  await until("the notice", async () => (await events(core, held.run)).notices.length > 0);
  assert.deepEqual((await events(core, held.run)).notices, [ANSWERED_ELSEWHERE]);
  assert.deepEqual(calls, []);
  assert.deepEqual(answered(held.project, held.run).map((line) => line.who), ["web:owner"]);
});

test("answered elsewhere: the next poll closes the card as decided by the program, and a late tap gets decided", async () => {
  freshStore();
  const held = seedHeld("cards-elsewhere", ["Which?"]);
  const { core, agent } = show();
  const ask = (await events(core, held.run)).asks[0];
  assert.ok(ask !== undefined);
  appendLine(openProject(held.project), { who: "web:owner", type: "run.answered", item: held.item, run: held.run, n: 1, text: "from the web" });
  agent.poll();
  const view = await events(core, held.run);
  assert.deepEqual(view.closed, [{ askId: ask.id, decidedBy: "program" }]);
  assert.deepEqual(await openAsks(core), []);
  const late = await answer(core, held.run, ask, { text: "late" });
  assert.equal(late.status, 409);
  assert.equal(late.body.code, "decided");
  assert.equal(named<{ decidedBy: string }>(late.body.outcome).decidedBy, "program");
  // A run that is resumed and running: nothing is raised again.
  appendLine(openProject(held.project), { who: "test", type: "run.resumed", item: held.item, run: held.run });
  agent.poll();
  assert.deepEqual(await openAsks(core), []);
  assert.deepEqual(view.notices, []);
});

test("a card whose run is no longer held is closed without an answer", async () => {
  freshStore();
  const held = seedHeld("cards-gone", ["Which?"]);
  const { core, agent } = show();
  const ask = (await events(core, held.run)).asks[0];
  appendLine(openProject(held.project), { who: "test", type: "run.completed", item: held.item, run: held.run, outcome: "abandoned" });
  agent.poll();
  assert.deepEqual((await events(core, held.run)).closed, [{ askId: ask?.id ?? "", decidedBy: "program" }]);
});

test("a restart raises the card again before ready() with the same id; an answered hold gets none", async () => {
  freshStore();
  const held = seedHeld("cards-restart", ["Which?"]);
  const answeredRun = seedHeld("cards-restart", ["Other?"]);
  appendLine(openProject(answeredRun.project), { who: "web:owner", type: "run.answered", item: answeredRun.item, run: answeredRun.run, n: 1, text: "x" });
  const before = show();
  const id = (await events(before.core, held.run)).asks[0]?.id;
  // A new process: a new core and agent, rebuilt before ready().
  const core = newCore(() => undefined, { units: ["collie.service"] });
  const agent = new CollieAgent({ workspace: core.workspace(WORKSPACE_ID, { title: "darius" }), host: HOST, now: Date.now, cards: answerHooks({ argv: [] }) });
  agent.rebuild();
  assert.deepEqual(agent.openCardIds(), [id], "raised before ready()");
  assert.equal((await wire(core, "/snapshot")).status, 503);
  core.ready();
  assert.deepEqual(await openAsks(core), [id]);
  // poll() every 2 s raises nothing twice: a duplicate open id would throw in the SDK.
  agent.poll();
  agent.discover();
  agent.poll();
  assert.deepEqual(await openAsks(core), [id]);
});

test("cards off: the caps have no asks, no card is raised, and the answer route changes nothing", async () => {
  freshStore();
  const held = seedHeld("cards-off", ["Which?"]);
  const { core } = show({ cards: false });
  const hello = await wire(core, "/hello");
  const caps = named<{ [key: string]: boolean }>(hello.body.caps);
  assert.deepEqual(Object.keys(caps).filter((key) => caps[key] === true), ["history"]);
  assert.deepEqual(AGENT_CAPS, { history: true });
  assert.deepEqual(await openAsks(core), []);
  const reply = await wire(core, `/pane/${held.run}/answer`, { requestId: "r1", askId: askIdFor(held.run, "hold-0"), revision: 1, answer: { text: "x" } });
  assert.deepEqual(reply.body, { result: "too-late" });
  assert.deepEqual(answered(held.project, held.run), []);
});

// --- the caller rule ---------------------------------------------------------------------------

test("the caller rule reads the cgroup itself: only a process directly in a named unit of darius's own user manager", () => {
  const UID = 1000;
  const files = new Map<number, string>([
    [10, "0::/user.slice/user-1000.slice/user@1000.service/collie.service\n"],
    [11, "0::/user.slice/user-1000.slice/user@1000.service/app.slice/collie.service\n"],
    [12, "0::/user.slice/user-1000.slice/user@1000.service/other.service\n"],
    [13, "0::/user.slice/user-1000.slice/user@1000.service/collie.service/sub\n"],
    [14, "0::/user.slice/user-1000.slice/user@1000.service/evil.service/collie.service\n"],
    [15, "0::/system.slice/collie.service\n"],
    [16, "0::/user.slice/user-1001.slice/user@1001.service/collie.service\n"],
    [17, "12:pids:/user.slice/user-1000.slice/user@1000.service/collie.service\n0::/user.slice/user-1000.slice/user@1000.service/collie.service\n"],
    [18, "1:name=systemd:/user.slice/user-1000.slice/user@1000.service/collie.service\n"],
    [19, "0::/user.slice/user-1000.slice/user@1000.service/app.slice/../collie.service\n"],
    [20, "0::/user.slice/user-1000.slice/user@1000.service/notaslice/collie.service\n"],
    [21, "0::/user.slice/user-1000.slice/session-3.scope\n"],
    [22, "0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-collie.scope\n"],
  ]);
  const check = cardsCallerCheck({ units: ["collie.service", "app-collie.scope"], uid: UID, readCgroup: (pid) => {
    const text = files.get(pid);
    if (text === undefined) throw new Error("ENOENT");
    return text;
  } });
  const verdict = (pid: number | undefined, relation: "other" | "descendant" | "self" | "unknown" = "other"): boolean => check({ pid, relation });
  assert.equal(verdict(10), true, "directly in the unit");
  assert.equal(verdict(11), true, "below slices only");
  assert.equal(verdict(22), true, "a named scope");
  assert.equal(verdict(12), false, "another unit");
  assert.equal(verdict(13), false, "deeper than the unit");
  assert.equal(verdict(14), false, "a nested fake");
  assert.equal(verdict(15), false, "a system unit");
  assert.equal(verdict(16), false, "another uid");
  assert.equal(verdict(17), false, "a hybrid file");
  assert.equal(verdict(18), false, "a v1 file");
  assert.equal(verdict(19), false, "a dot segment");
  assert.equal(verdict(20), false, "a middle segment that is no slice");
  assert.equal(verdict(21), false, "a login session scope");
  assert.equal(verdict(99), false, "an unreadable file");
  assert.equal(verdict(undefined), false, "no pid");
  assert.equal(verdict(10, "descendant"), false);
  assert.equal(verdict(10, "self"), false);
  assert.equal(userUnitOf("0::/user.slice/user-1000.slice/user@1000.service/collie.service", 1000), "collie.service");
  assert.equal(userUnitOf("0::/", 1000), undefined);
  // The default reader is the real file: this test process is in no unit named so.
  assert.equal(cardsCallerCheck({ units: ["collie.service"] })({ pid: process.pid, relation: "other" }), false);
  assert.equal(canRunCallerRule({ isBun: true, platform: "linux" }), true);
  assert.equal(canRunCallerRule({ isBun: false, platform: "linux" }), false);
  assert.equal(canRunCallerRule({ isBun: true, platform: "darwin" }), false);
});

// --- the service ---------------------------------------------------------------------------------

interface Opened {
  cards: { units: readonly string[] } | undefined;
}

function fakeOpen(opened: Opened[], refuseRule = false): (socket: string, warn: (line: string) => void, cards?: { units: readonly string[] }) => Promise<AgentSdk> {
  return (_socket, warn, cards) => {
    if (cards !== undefined && refuseRule) return Promise.reject(new Error("callerCheck: a function needs Bun on Linux"));
    opened.push({ cards });
    const core = newCore(warn, cards);
    return Promise.resolve({ address: "test", core, workspace: (id, o) => core.workspace(id, o), history: (provider) => core.history(provider), ready: () => core.ready(), close: () => Promise.resolve() });
  };
}

test("service: cards only with both switches, a unit and the rule taken; else read only with the reason; a change reopens the SDK", async () => {
  freshStore();
  const opened: Opened[] = [];
  let wanted: ReturnType<typeof wantedCards> = { cards: false, why: "the cards switch is not set (off by default)" };
  const service = startCollieService({ host: HOST, socket: join(RUNTIME, "x.sock"), statusFile: null, isOn: () => true, cards: () => wanted, canRunRule: () => true, open: fakeOpen(opened), intervals: { switchMs: 20, discoverMs: 1_000_000, pollMs: 1_000_000 }, log: () => undefined });
  try {
    await until("open", () => opened.length === 1);
    assert.equal(opened[0]?.cards, undefined);
    assert.deepEqual(service.status().cards, { active: false, why: "the cards switch is not set (off by default)" });
    wanted = { cards: true, units: ["darius-cards-test.service"], ownPush: true };
    await until("reopen with cards", () => opened.length === 2);
    assert.deepEqual(opened[1]?.cards, { units: ["darius-cards-test.service"] });
    assert.deepEqual(service.status().cards, { active: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(opened.length, 2, "an unchanged switch does not reopen");
    wanted = { cards: false, why: "the cards switch is off for this host" };
    await until("reopen read only", () => opened.length === 3);
    assert.equal(opened[2]?.cards, undefined);
  } finally {
    await service.stop();
  }
  const refusedOpened: Opened[] = [];
  const refused = startCollieService({ host: HOST, socket: join(RUNTIME, "y.sock"), statusFile: null, isOn: () => true, cards: () => ({ cards: true, units: ["collie.service"], ownPush: true }), canRunRule: () => true, open: fakeOpen(refusedOpened, true), intervals: { switchMs: 1_000_000 }, log: () => undefined });
  try {
    await until("open", () => refusedOpened.length === 1);
    assert.equal(refusedOpened[0]?.cards, undefined);
    assert.match(refused.status().cards?.why ?? "", /the SDK refused the caller rule: callerCheck/u);
  } finally {
    await refused.stop();
  }
  const nodeOpened: Opened[] = [];
  const onNode = startCollieService({ host: HOST, socket: join(RUNTIME, "z.sock"), statusFile: null, isOn: () => true, cards: () => ({ cards: true, units: ["collie.service"], ownPush: true }), canRunRule: () => false, open: fakeOpen(nodeOpened), intervals: { switchMs: 1_000_000 }, log: () => undefined });
  try {
    await until("open", () => nodeOpened.length === 1);
    assert.equal(nodeOpened[0]?.cards, undefined);
    assert.match(onNode.status().cards?.why ?? "", /the caller rule needs Bun on Linux/u);
  } finally {
    await onNode.stop();
  }
});

// --- the switch and its CLI --------------------------------------------------------------------

function cardsLine(fields: { [key: string]: JsonValue }, at: string): LedgerLine {
  return { v: 1, id: ulid(), at, host: HOST, who: "test", project: GLOBAL_PROJECT, type: COLLIE_CARDS, ...fields };
}

test("cards switch: off by default; a host's own line beats the line for all hosts; null unsets; bad lines are passed over", () => {
  assert.deepEqual(chooseCards(collieCardsView([]), HOST), { value: "off", from: "built-in", units: [], ownPush: true });
  const lines = [
    cardsLine({ target: ALL_HOSTS, value: "on", units: ["collie.service"] }, "2026-11-30T10:00:00.000Z"),
    cardsLine({ target: HOST, value: "off", units: [] }, "2026-11-30T10:01:00.000Z"),
    cardsLine({ target: "host-b", value: "on", units: ["../evil"] }, "2026-11-30T10:02:00.000Z"),
    cardsLine({ target: "host-c", value: "on", units: ["a.service"], own_push: "no" }, "2026-11-30T10:03:00.000Z"),
  ];
  const view = collieCardsView(lines);
  assert.deepEqual(chooseCards(view, HOST), { value: "off", from: "host", units: [], ownPush: true });
  assert.deepEqual(chooseCards(view, "host-b"), { value: "on", from: "all-hosts", units: ["collie.service"], ownPush: true });
  assert.deepEqual(chooseCards(view, "host-c").from, "all-hosts");
  const unset = collieCardsView([...lines, cardsLine({ target: HOST, value: null }, "2026-11-30T10:04:00.000Z")]);
  assert.equal(chooseCards(unset, HOST).from, "all-hosts");
  const agentOn = collieAgentView([{ v: 1, id: ulid(), at: "2026-11-30T09:00:00.000Z", host: HOST, who: "t", project: GLOBAL_PROJECT, type: "collie.agent", target: HOST, value: "on" }]);
  assert.deepEqual(wantedCards({ agent: agentOn, cards: unset, host: HOST }), { cards: true, units: ["collie.service"], ownPush: true });
  assert.deepEqual(wantedCards({ agent: collieAgentView([]), cards: unset, host: HOST }), { cards: false, why: "the Collie agent is off for this host" });
  const noUnit = collieCardsView([cardsLine({ target: HOST, value: "on", units: [] }, "2026-11-30T10:05:00.000Z")]);
  assert.deepEqual(wantedCards({ agent: agentOn, cards: noUnit, host: HOST }), { cards: false, why: "the cards switch names no unit that may answer" });
});

async function cli(command: Command, argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const out: string[] = [];
  const { log } = console;
  console.log = (...parts: string[]) => out.push(parts.join(" "));
  try {
    const args: ParsedArgs = parseArgs(argv);
    return { code: await command.run(args), stdout: out.join("\n"), stderr: "" };
  } catch (cause) {
    if (cause instanceof UsageError) return { code: 2, stdout: out.join("\n"), stderr: cause.message };
    throw cause;
  } finally {
    console.log = log;
  }
}

function cardsLines(): LedgerLine[] {
  return readLedger(openProject(GLOBAL_PROJECT, { create: true })).filter((entry) => entry.type === COLLIE_CARDS);
}

test("collie cards CLI: on needs a unit, writes the units and own_push; off and unset; usage errors exit 2; a run is refused; status says why not active", async () => {
  freshStore();
  assert.equal((await cli(collieCommand, ["cards", "on"])).code, 2);
  assert.equal((await cli(collieCommand, ["cards", "on", "--unit", "not a unit"])).code, 2);
  assert.equal((await cli(collieCommand, ["cards", "off", "--unit", "collie.service"])).code, 2);
  assert.equal((await cli(collieCommand, ["cards", "maybe"])).code, 2);
  assert.equal((await cli(collieCommand, ["cards", "on", "--unit", "collie.service", "--project", "p"])).code, 2);
  assert.deepEqual(cardsLines(), []);
  const on = await cli(collieCommand, ["cards", "on", "--unit", "collie.service", "--unit", "darius-cards-test.service", "--no-own-push", "--json"]);
  assert.equal(on.code, 0, on.stdout);
  const written = cardsLines();
  assert.equal(written.length, 1);
  assert.deepEqual([written[0]?.target, written[0]?.value, written[0]?.units, written[0]?.own_push], [HOST, "on", ["collie.service", "darius-cards-test.service"], false]);
  assert.equal((await cli(collieCommand, ["cards", "off", "--all-hosts"])).code, 0);
  assert.equal((await cli(collieCommand, ["cards", "unset"])).code, 0);
  assert.deepEqual(cardsLines().map((line) => [line.target, line.value]), [
    [HOST, "on"],
    [ALL_HOSTS, "off"],
    [HOST, null],
  ]);
  for (const name of ["DARIUS_RUN", "DARIUS_RUN_POLICY"]) {
    process.env[name] = "01INSIDE";
    try {
      const refused = await cli(collieCommand, ["cards", "on", "--unit", "collie.service"]);
      assert.equal(refused.code, 1);
      assert.match(refused.stdout, /darius collie cards is for a person/u);
    } finally {
      delete process.env[name];
    }
  }
  assert.equal(cardsLines().length, 3, "nothing written inside a run");
  setCollieAgent({ target: HOST, value: "on" });
  setCollieCards({ target: HOST, value: "on", units: ["collie.service"] });
  const status = await cli(collieCommand, ["status", "--json"]);
  const body = named<{ cards: { value: string; active: boolean; why: string; units: string[] } }>(JSON.parse(status.stdout));
  assert.equal(body.cards.value, "on");
  assert.equal(body.cards.active, false);
  assert.equal(body.cards.why, "the web service does not serve the socket");
  assert.match((await cli(collieCommand, ["status"])).stdout, /question cards: on \(units collie\.service; darius also sends its own push\), not active: the web service does not serve the socket/u);
  const served = { served: true as const, hostName: "darius", ready: true, panes: 0 };
  const agent = collieAgentView(readLedger(openProject(GLOBAL_PROJECT)));
  const cards = collieCardsView(readLedger(openProject(GLOBAL_PROJECT)));
  assert.equal(cardsStatus({ agent, cards, host: HOST, probe: { ...served, asks: true }, note: null }).active, true);
  assert.equal(cardsStatus({ agent, cards, host: HOST, probe: { ...served, asks: false }, note: { state: "serving", at: "", pid: 1, cards: { active: false, why: "the caller rule needs Bun on Linux" } } }).why, "the caller rule needs Bun on Linux");
});

test("the gate denies every darius collie cards write form and lets status pass", () => {
  for (const command of [
    "darius collie cards on --unit collie.service",
    "darius collie cards off",
    "darius collie cards unset --all-hosts",
    "darius collie --json cards on --unit x.service --no-own-push",
    "env -u DARIUS_RUN darius collie cards on --unit collie.service",
    "bash -c 'darius collie cards on --unit collie.service'",
    "darius collie -- status cards on",
  ]) {
    assert.equal(changesCollie(command), true, command);
  }
  for (const command of ["darius collie status", "darius collie status --json", "darius collie --help", "collie durable attach darius --socket /run/x.sock"]) {
    assert.equal(changesCollie(command), false, command);
  }
});

// --- darius's own push -----------------------------------------------------------------------------

test("with own_push false, a hold that gets no card keeps darius's push: more than 6 questions, an empty question, the raise cap reached", () => {
  freshStore();
  const count = (held: Held): number => {
    const project = openProject(held.project);
    const ledger = readLedger(project);
    return ledgerAlerts(project, ledger, "2000-01-01T00:00:00.000Z", HOST, Date.now(), true).filter((alert) => alert.title.endsWith("waits for you") && alert.url.includes(held.run)).length;
  };
  const one = seedHeld("cards-push-holds", ["Which?"]);
  assert.equal(count(one), 0);
  assert.equal(holdGetsCard(openProject(one.project), readLedger(openProject(one.project)), readLedger(openProject(one.project)).findLast((line) => line.type === "run.held") ?? named<LedgerLine>(null)), true);
  assert.equal(count(seedHeld("cards-push-holds", ["a?", "b?", "c?", "d?", "e?", "f?", "g?"])), 1, "7 questions: no card");
  assert.equal(count(seedHeld("cards-push-holds", ["ok?", "\u0007 "])), 1, "an empty question: no card");
  const capped = seedHeld("cards-push-holds", ["Which?"]);
  assert.equal(count(capped), 0);
  writeFileSync(join(openProject(capped.project).root, "runs", capped.run, CARD_NOTE), `${JSON.stringify({ capped: [0] })}\n`);
  assert.equal(count(capped), 1, "the raise cap reached: darius's push goes out at the next flush");
  // A second hold of the same run numbers on: its card is hold-1, which is not capped.
  const p = openProject(capped.project);
  appendLine(p, { who: "test", type: "run.resumed", item: capped.item, run: capped.run });
  appendLine(p, { who: "claude:1", type: "run.held", item: capped.item, run: capped.run, questions: ["Next?"] });
  const ledger = readLedger(p);
  const holds = ledger.filter((line) => line.type === "run.held" && line.run === capped.run);
  assert.deepEqual(holds.map((line) => holdGetsCard(p, ledger, line)), [false, true]);
});

test("the raise cap: after MAX_CARD_RAISES cards for one hold the agent raises none and notes the hold in the run dir", async () => {
  freshStore();
  const held = seedHeld("cards-cap", ["Which?"]);
  const { core } = show({ hooks: { answer: () => Promise.reject(new Error("must not be called")) } });
  for (let raise = 0; raise < MAX_CARD_RAISES; raise += 1) {
    const asks = (await events(core, held.run)).asks;
    const open = asks.at(-1);
    assert.ok(open !== undefined && asks.length === raise + 1, `raise ${String(raise)}`);
    await answer(core, held.run, open, { text: "   " });
    await until(`raise ${String(raise + 1)}`, async () => raise + 1 === MAX_CARD_RAISES ? (await events(core, held.run)).notices.length === MAX_CARD_RAISES + 1 : (await events(core, held.run)).asks.length === raise + 2);
  }
  assert.deepEqual(await openAsks(core), []);
  assert.deepEqual(cappedHolds(join(openProject(held.project).root, "runs", held.run, CARD_NOTE)), [0]);
  assert.match((await events(core, held.run)).notices.at(-1) ?? "", /No more cards for this hold/u);
});

test("darius's own push for a held run: sent by default; left out (not failed) when cards replace it and are active", () => {
  freshStore();
  const held = seedHeld("cards-push", ["Which?"]);
  const ledger = readLedger(openProject(held.project));
  const heldAlerts = (skip: boolean): number => ledgerAlerts(openProject(held.project), ledger, "2000-01-01T00:00:00.000Z", HOST, Date.now(), skip).filter((alert) => alert.title.endsWith("waits for you")).length;
  assert.equal(heldAlerts(false), 1);
  assert.equal(heldAlerts(true), 0, "the hold gets a card: no push of darius's own");
  assert.equal(heldPushReplaced(HOST, { isCardsActive: () => true }), false, "nothing set: the push stays");
  setCollieAgent({ target: HOST, value: "on" });
  setCollieCards({ target: HOST, value: "on", units: ["collie.service"] });
  assert.equal(heldPushReplaced(HOST, { isCardsActive: () => true }), false, "own_push true by default: the push stays");
  setCollieCards({ target: HOST, value: "on", units: ["collie.service"], ownPush: false });
  assert.equal(cardsReplacePush(HOST), true);
  assert.equal(heldPushReplaced(HOST, { isCardsActive: () => true }), true);
  assert.equal(heldPushReplaced(HOST, { isCardsActive: () => false }), false, "cards not active: the push stays");
  assert.equal(heldPushReplaced(HOST), false, "no live note of the web service: the push stays");
  assert.equal(heldPushReplaced("host-b", { isCardsActive: () => true }), false, "another host's hold keeps its push");
  setCollieAgent({ target: HOST, value: "off" });
  assert.equal(heldPushReplaced(HOST, { isCardsActive: () => true }), false, "the agent off: the push stays");
});

// --- the shared answer path ---------------------------------------------------------------------

test("the shared answer path: refusals write nothing and say whether the run still waits; the web app and the card build the same argv", async () => {
  freshStore();
  const held = seedHeld("cards-shared", ["Which?"]);
  const ran: string[][] = [];
  const deps = {
    run: (argv: readonly string[]) => (ran.push([...argv]), Promise.resolve({ code: 0, error: "" })),
    targetHost: () => ({ on: undefined }),
    resume: () => Promise.resolve<ResumeOutcome>({ pending: true }),
  };
  const stray = await answerHeldRun({ project: held.project, run: held.run, answers: [{ n: 2, text: "x" }], who: PHONE_WHO }, deps);
  assert.deepEqual(stray, { refused: { status: 400, error: "question 2 is not a question of the current hold (1 to 1)", notHeld: false } });
  const ok = await answerHeldRun({ project: held.project, run: held.run, answers: [{ n: 1, text: "--project=evil" }], who: PHONE_WHO }, deps);
  assert.deepEqual(ok, { written: true, host: HOST, resumed: { pending: true } });
  assert.deepEqual(ran, [["run", "answer", `--project=${held.project}`, `--who=${PHONE_WHO}`, "--json", "--answer=1=--project=evil", "--", held.run]]);
  appendLine(openProject(held.project), { who: "test", type: "run.resumed", item: held.item, run: held.run });
  const late = await answerHeldRun({ project: held.project, run: held.run, answers: [{ n: 1, text: "x" }], who: PHONE_WHO }, deps);
  assert.deepEqual(late, { refused: { status: 409, error: `run ${held.run} does not wait for your answer (phase: running)`, notHeld: true } });
  assert.equal(ran.length, 1);
});
