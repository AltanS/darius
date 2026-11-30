/**
 * darius in Collie as a durable agent, read only (0.149.0, docs/collie.md): the switch, its CLI and its gate
 * line, the layout and the chat items of runs, history, the refusal of every act, the text that reaches the
 * phone, the service, the doctor line and the run changes that make a transcript known. The wire is driven with
 * the SDK's own `core.handle(request)` (no socket) except where a real socket is the point. The real `claude`,
 * `collie` and hc are never started.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, appendFileSync, existsSync, readFileSync, readdirSync, statSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-collie-"));
const STATE = join(SANDBOX, "state");
const CONFIG = join(SANDBOX, "config");
const CLAUDE_HOME = join(SANDBOX, "claude-home");
const RUNTIME = join(SANDBOX, "runtime");
process.env.DARIUS_STATE_DIR = STATE;
process.env.DARIUS_CONFIG_DIR = CONFIG;
process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;
process.env.XDG_RUNTIME_DIR = RUNTIME;
mkdirSync(CONFIG, { recursive: true });
mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
writeFileSync(join(CONFIG, "config.toml"), 'host = "host-a"\n\n[run]\nsandbox = "off"\n');
for (const name of ["DARIUS_PROJECT", "DARIUS_RUN", "DARIUS_RUN_POLICY", "ANTHROPIC_API_KEY"]) delete process.env[name];

const { parseArgs } = await import("../src/cli/args.ts");
const { collieCommand, collieDoctorLines } = await import("../src/cli/collie.ts");
const { UsageError } = await import("../src/cli/registry.ts");
const { loadConfigIfPresent } = await import("../src/core/config.ts");
const { appendLine, readLedger } = await import("../src/core/ledger.ts");
const { GLOBAL_PROJECT, openProject, putBlob } = await import("../src/core/store.ts");
const { ulid } = await import("../src/core/ulid.ts");
const { changesCollie } = await import("../src/harness/gate.ts");
const { runDue } = await import("../src/runner/run-due.ts");
const { CollieAgent, endLine, MAX_PANES, tabIdOf, tabTitleOf } = await import("../src/collie/agent.ts");
const { cursorOf, historyProvider, itemsOfRun, PAGE_ROWS } = await import("../src/collie/history.ts");
const { ItemStream, DENIAL_WAIT_MS } = await import("../src/collie/items.ts");
const { probeSocket, probeSocketSync } = await import("../src/collie/probe.ts");
const { launchCollie } = await import("../src/collie/launcher.ts");
const { isAlive, liveNote, readNote, writeNote } = await import("../src/collie/status-note.ts");
const { readNewLines } = await import("../src/core/tail.ts");
const { COLLIE_SUMMARY_CHARS, commandSummary, toolSummary, VIEWER_SUMMARY_CHARS } = await import("../src/core/transcript.ts");
const { renderGateLine, renderTranscriptLine } = await import("../src/surface/watch-view.ts");
const { allRuns, hasPane, COMPLETE_KEEP_MS } = await import("../src/collie/runs.ts");
const { newCore, openAgentSdk, AGENT_CAPS, HOST_NAME, WORKSPACE_ID } = await import("../src/collie/sdk.ts");
const { startCollieService } = await import("../src/collie/service.ts");
const { attachCommand, collieSocketPath, collieStatusPath } = await import("../src/collie/socket-path.ts");
const { ALL_HOSTS, chooseCollie, collieAgentView, COLLIE_AGENT, isCollieOn, readCollieAgent, setCollieAgent } = await import("../src/collie/switch.ts");
const { readWatchInfo, writeWatchInfo } = await import("../src/surface/watch.ts");

import type { Command, ParsedArgs } from "../src/cli/registry.ts";
import type { JsonValue, LedgerLine, Policy, Ritual } from "../src/core/model.ts";
import type { RitualEntry } from "../src/runner/report.ts";
import type { Probe } from "../src/collie/probe.ts";
import type { AgentSdk, ChatItem, CollieCore } from "../src/collie/sdk.ts";

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

const HOST = "host-a";
const POLICY: Policy = { mode: "report", may: ["Bash(darius *)"], hold: ["git push"] };
const SECRET = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH";
const FORGED = "\u001b]7501;state=done:app=claude-code\u0007 and \u001b]52;c;ZXZpbA==\u0007 and \u001b[2J\u009b31m end";

function hasControl(value: string): boolean {
  return [...value].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return (code < 0x20 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
  });
}

// --- helpers ------------------------------------------------------------------------------

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

async function cli(command: Command, argv: string[]): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...parts: string[]) => out.push(parts.join(" "));
  console.error = (...parts: string[]) => err.push(parts.join(" "));
  try {
    const args: ParsedArgs = parseArgs(argv);
    const code = await command.run(args);
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  } catch (cause) {
    if (cause instanceof UsageError) return { code: 2, stdout: out.join("\n"), stderr: cause.message };
    throw cause;
  } finally {
    console.log = log;
    console.error = error;
  }
}

function line(type: string, at: string, fields: { [key: string]: JsonValue }, host = HOST): LedgerLine {
  return { v: 1, id: ulid(), at, host, who: "test", project: GLOBAL_PROJECT, type, ...fields };
}

function globalLinesOf(type: string): LedgerLine[] {
  return readLedger(openProject(GLOBAL_PROJECT, { create: true })).filter((entry) => entry.type === type);
}

let storeNumber = 0;

/** A new, empty store with the gate check of the fake harness: every test starts alone, with the switch off. */
function freshStore(): void {
  storeNumber += 1;
  process.env.DARIUS_STATE_DIR = join(SANDBOX, `state-${String(storeNumber)}`);
  appendLine(openProject(GLOBAL_PROJECT, { create: true }), { who: "test", type: "harness.checked", harness: "claude", version: "2.1.999", outcome: "passed" });
}

/** Every setting unset, so a test starts from the built-in off. */
function resetSwitch(): void {
  freshStore();
}

function seedRitual(project: string, slug = "heartbeat", title = "Heartbeat"): void {
  const now = new Date().toISOString();
  const header: Ritual = { id: ulid(), kind: "ritual", slug, title, created: now, updated: now, tags: [], cadence: "1d", anchor: "due", policy: POLICY };
  openProject(project, { create: true }).writeItem({ header, body: "Complete the run.\n" }, { who: "test" });
}

interface Seeded {
  project: string;
  run: string;
  item: string;
  dir: string;
  workDir: string;
  transcript: string;
}

let counter = 0;

/** A run that this host started: the ritual, the `run.started` line, a work dir, a transcript path and the run info. */
function seedRun(project: string, options: { slug?: string; title?: string; login?: "plan" | "key" } = {}): Seeded {
  const slug = options.slug ?? "heartbeat";
  if (openProject(project, { create: true }).readItem("ritual", slug) === null) seedRitual(project, slug, options.title ?? "Heartbeat");
  counter += 1;
  // A newer run must start at a later millisecond than an older one, as it does in real use.
  const waitUntil = Date.now() + 2;
  while (Date.now() < waitUntil) {
    // The ledger's timestamps have a millisecond resolution.
  }
  const run = ulid();
  const item = `ritual/${slug}`;
  const p = openProject(project);
  appendLine(p, { who: "test", type: "run.started", item, run, login: options.login ?? "plan" });
  const dir = join(p.root, "runs", run);
  mkdirSync(dir, { recursive: true });
  const workDir = join(SANDBOX, `work-${String(counter)}`);
  mkdirSync(workDir, { recursive: true });
  const transcript = join(SANDBOX, `transcript-${String(counter)}.jsonl`);
  writeFileSync(transcript, "");
  writeWatchInfo(dir, { timeoutMs: 60_000, login: { kind: "plan" }, cwd: workDir, model: "sonnet", transcript: { file: transcript, offset: 0 } });
  return { project, run, item, dir, workDir, transcript };
}

function assistant(uuid: string, blocks: JsonValue[]): string {
  return JSON.stringify({ type: "assistant", uuid, timestamp: "2026-11-29T10:00:01.000Z", message: { role: "assistant", content: blocks } });
}

function text(value: string): JsonValue {
  return { type: "text", text: value };
}

function toolUse(id: string, name: string, input: JsonValue): JsonValue {
  return { type: "tool_use", id, name, input };
}

function toolResult(uuid: string, id: string, isError: boolean): string {
  return JSON.stringify({ type: "user", uuid, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "TOOL-OUTPUT-MUST-NOT-TRAVEL", is_error: isError }] } });
}

function append(file: string, lines: readonly string[]): void {
  appendFileSync(file, `${lines.join("\n")}\n`);
}

function gate(verdict: string, tool: string, extra: { [key: string]: string } = {}): string {
  return JSON.stringify({ at: "2026-11-29T10:00:02.000Z", tool, class: "shell", verdict, ...extra });
}

function complete(seeded: Seeded, outcome: "complete" | "failed", extra: { [key: string]: JsonValue } = {}): void {
  appendLine(openProject(seeded.project), { who: "test", type: "run.completed", item: seeded.item, run: seeded.run, outcome, ...extra });
}

function summaryOf(fixed = 2): JsonValue {
  return { status: "ok", questions: 0, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, fixed };
}

interface Clock {
  at: number;
  now(): number;
}

function clock(): Clock {
  const state: Clock = { at: Date.now(), now: () => state.at };
  return state;
}

interface Shown {
  core: CollieCore;
  agent: InstanceType<typeof CollieAgent>;
  clock: Clock;
}

/** A core with no socket, the history provider and an agent that has shown every run that has a pane. */
function show(options: { clock?: Clock } = {}): Shown {
  const time = options.clock ?? clock();
  const core = newCore(() => undefined);
  core.history(historyProvider({ host: HOST, now: time.now }));
  const agent = new CollieAgent({ workspace: core.workspace(WORKSPACE_ID, { title: "darius" }), host: HOST, now: time.now });
  agent.rebuild();
  core.ready();
  return { core, agent, clock: time };
}

/** A JSON value read as the shape a test names. A wrong shape fails the assertion that uses it. */
function named<T>(value: JsonValue | undefined): T {
  // SAFETY: a test reads only the fields it names from a reply of the SDK; a wrong shape fails the assertion that follows.
  return value as T;
}

interface WireReply {
  status: number;
  body: { [key: string]: JsonValue };
}

async function wire(core: CollieCore, path: string, init: { method?: string; body?: JsonValue } = {}): Promise<WireReply> {
  const headers = new Headers({ "x-collie-session": "1" });
  if (init.body !== undefined) headers.set("content-type", "application/json");
  const request = new Request(`http://agent/session/v1${path}`, init.body === undefined ? { method: init.method ?? "GET", headers } : { method: init.method ?? "POST", headers, body: JSON.stringify(init.body) });
  const response = await core.handle(request);
  return { status: response.status, body: named<{ [key: string]: JsonValue }>(await response.json()) };
}

/** The run `id` of this host, which a test seeded. */
function runById(id: string): ReturnType<typeof allRuns>[number] {
  const found = allRuns(HOST).find((run) => run.run === id);
  assert.ok(found !== undefined, `run ${id}`);
  return found;
}

interface PaneView {
  id: string;
  title: string;
  state: string;
  subtitle?: string;
  badge?: { text?: string; count?: number };
  harness: string;
  cwd?: string;
  tabId: string;
  workspaceId: string;
}

async function snapshot(core: CollieCore): Promise<{ panes: PaneView[]; tabs: { id: string; title: string; workspaceId: string }[]; workspaces: { id: string; title: string }[] }> {
  const { body } = await wire(core, "/snapshot");
  return named<Awaited<ReturnType<typeof snapshot>>>(body);
}

/** The items of a pane as the wire's events say: the latest version of each id, in the order the ids first appeared. */
async function itemsOf(core: CollieCore, pane: string): Promise<ChatItem[]> {
  const hello = await wire(core, "/hello");
  const { body } = await wire(core, `/pane/${pane}/events?after=0&epoch=${String(hello.body.epoch)}`);
  const events = named<{ type: string; item?: ChatItem }[]>(body.events);
  const order: string[] = [];
  const latest = new Map<string, ChatItem>();
  for (const event of events) {
    if (event.type !== "item" || event.item === undefined) continue;
    if (!latest.has(event.item.id)) order.push(event.item.id);
    latest.set(event.item.id, event.item);
  }
  return order.flatMap((id) => {
    const item = latest.get(id);
    return item === undefined ? [] : [item];
  });
}

function kinds(items: readonly ChatItem[]): string[] {
  return items.map((item) => item.kind);
}

// --- 1. the switch ------------------------------------------------------------------------------

test("switch: off by default; a host's own line beats the line for all hosts; null unsets; the newest line per target wins", () => {
  const view = collieAgentView([
    line(COLLIE_AGENT, "2026-11-01T00:00:00.000Z", { target: "*", value: "on" }),
    line(COLLIE_AGENT, "2026-11-02T00:00:00.000Z", { target: "host-b", value: "off" }),
    line(COLLIE_AGENT, "2026-11-03T00:00:00.000Z", { target: "host-c", value: "on" }),
    line(COLLIE_AGENT, "2026-11-04T00:00:00.000Z", { target: "host-c", value: null }),
    line(COLLIE_AGENT, "2026-11-05T00:00:00.000Z", { target: "host-d", value: "off" }),
    line(COLLIE_AGENT, "2026-11-06T00:00:00.000Z", { target: "host-d", value: "on" }),
    line(COLLIE_AGENT, "2026-11-07T00:00:00.000Z", { target: "host-e", value: "maybe" }),
    line(COLLIE_AGENT, "2026-11-07T00:00:00.000Z", { target: "has space", value: "on" }),
    line(COLLIE_AGENT, "2026-11-07T00:00:00.000Z", { value: "on" }),
  ]);
  assert.equal(view.all?.value, "on");
  assert.deepEqual(chooseCollie(view, "host-a"), { value: "on", from: "all-hosts" });
  assert.deepEqual(chooseCollie(view, "host-b"), { value: "off", from: "host" }, "its own off beats the default on");
  assert.deepEqual(chooseCollie(view, "host-c"), { value: "on", from: "all-hosts" }, "unset: the default again");
  assert.deepEqual(chooseCollie(view, "host-d"), { value: "on", from: "host" }, "the newest line wins");
  assert.deepEqual(chooseCollie(view, "host-e"), { value: "on", from: "all-hosts" }, "a line that does not read is passed over");
  assert.deepEqual(chooseCollie(collieAgentView([]), "host-a"), { value: "off", from: "built-in" });
  assert.deepEqual(chooseCollie(collieAgentView([line(COLLIE_AGENT, "2026-11-01T00:00:00.000Z", { target: "*", value: "on" }), line(COLLIE_AGENT, "2026-11-02T00:00:00.000Z", { target: "*", value: null })]), "host-a").value, "off");
});

test("switch: the line is written to _global, read back for this host, and a ledger that cannot be read is off", () => {
  resetSwitch();
  assert.equal(isCollieOn(HOST), false);
  setCollieAgent({ target: HOST, value: "on", who: "test" });
  assert.equal(isCollieOn(HOST), true);
  const written = globalLinesOf(COLLIE_AGENT).at(-1);
  assert.equal(written?.target, HOST);
  assert.equal(written?.value, "on");
  assert.equal(written?.host, HOST, "the line's own host is the writer's");
  setCollieAgent({ target: ALL_HOSTS, value: "on", who: "test" });
  setCollieAgent({ target: HOST, value: "off", who: "test" });
  assert.equal(isCollieOn(HOST), false, "this host's own off wins");
  assert.equal(isCollieOn("host-b"), true, "another host takes the default");
  resetSwitch();
});

test("collie CLI: on, off and unset write one line each; status says on or off, where from, the socket and the attach command", async () => {
  resetSwitch();
  const on = await cli(collieCommand, ["on"]);
  assert.equal(on.code, 0, on.stdout);
  assert.match(on.stdout, /^✓ The collie agent is on for host host-a\. The web service reads this within 60 s\. Attach it to Collie once, yourself: collie durable attach darius --socket .*agent\.sock --restart$/u);
  const all = await cli(collieCommand, ["on", "--all-hosts", "--json"]);
  assert.deepEqual(JSON.parse(all.stdout).target, "*");
  const status = await cli(collieCommand, ["status"]);
  assert.equal(status.code, 0);
  assert.match(status.stdout, /^collie agent on host-a: on \(set for this host, set .* on host-a\)$/mu);
  assert.match(status.stdout, new RegExp(`^socket: ${collieSocketPath()?.replaceAll(".", "\\.") ?? ""}$`, "mu"));
  assert.match(status.stdout, /^web service: does not serve it \(no socket there\)$/mu);
  assert.match(status.stdout, /^! the agent is on, and the web service does not serve the socket/mu);
  assert.match(status.stdout, /^attach it to Collie, once, yourself: collie durable attach darius --socket \S+ --restart$/mu);
  const json = JSON.parse((await cli(collieCommand, ["status", "--json"])).stdout);
  assert.equal(json.value, "on");
  assert.equal(json.from, "host");
  assert.equal(json.served, false);
  assert.equal(json.attach, attachCommand(collieSocketPath() ?? ""));
  assert.equal((await cli(collieCommand, ["off"])).stdout, "✓ The collie agent is off for host host-a. The web service reads this within 60 s.");
  const unset = await cli(collieCommand, ["unset", "--json"]);
  assert.equal(JSON.parse(unset.stdout).value, null);
  assert.equal(chooseCollie(readCollieAgent(), HOST).from, "all-hosts");
  assert.equal((await cli(collieCommand, ["unset", "--all-hosts"])).code, 0);
  assert.equal(chooseCollie(readCollieAgent(), HOST).from, "built-in");
  resetSwitch();
});

test("collie CLI: usage errors exit 2, set verbs refuse --project and refuse inside a run, status still reads", async () => {
  for (const argv of [[], ["nope"], ["on", "now"], ["status", "extra"], ["status", "--all-hosts"], ["on", "--project", "acme-web"], ["off", "--project", "acme-web"], ["unset", "--project", "acme-web"], ["on", "--bogus"]]) {
    assert.equal((await cli(collieCommand, argv)).code, 2, argv.join(" "));
  }
  assert.match((await cli(collieCommand, ["on", "--project", "acme-web"])).stderr, /does not take --project/u);
  resetSwitch();
  process.env.DARIUS_RUN = "01RUN";
  try {
    const before = globalLinesOf(COLLIE_AGENT).length;
    const refused = await cli(collieCommand, ["on", "--json"]);
    assert.equal(refused.code, 1);
    assert.match(JSON.parse(refused.stdout).error, /for a person/u);
    for (const argv of [["off"], ["unset"], ["on", "--all-hosts"]]) assert.equal((await cli(collieCommand, argv)).code, 1, argv.join(" "));
    assert.equal(globalLinesOf(COLLIE_AGENT).length, before, "a run writes no collie.agent line");
    assert.equal((await cli(collieCommand, ["status", "--json"])).code, 0);
  } finally {
    delete process.env.DARIUS_RUN;
  }
  process.env.DARIUS_RUN_POLICY = "/p/policy.json";
  try {
    assert.equal((await cli(collieCommand, ["on"])).code, 1);
  } finally {
    delete process.env.DARIUS_RUN_POLICY;
  }
});

test("the run gate denies darius collie on, off and unset under any prefix, and lets status and the Collie app's own CLI pass", () => {
  for (const command of [
    "darius collie on",
    "darius collie off --all-hosts",
    "darius --json collie unset",
    "darius --project acme-web collie on",
    "./bin/darius collie on",
    "bun src/cli.ts collie off",
    "cd x && darius collie on",
    "env X=1 darius collie on",
    "(darius collie on)",
    "bash -c 'darius collie on'",
    "echo $(darius collie unset)",
    "true; darius collie off",
    "/opt/darius/bin/darius collie on --all-hosts",
  ]) {
    assert.equal(changesCollie(command), true, command);
  }
  for (const command of [
    "darius collie status",
    "darius collie status --json",
    "darius --project acme-web collie status",
    "collie durable attach darius --socket /run/user/1000/darius-collie/agent.sock --restart",
    "collie docs durable-sdk",
    "grep -n collie src/cli/collie.ts",
    "echo darius && collie on",
  ]) {
    assert.equal(changesCollie(command), false, command);
  }
});

// --- 2. the wire: hello, caps, refused acts --------------------------------------------------------

test("hello and caps: the host is darius, the wire is version 1, and the only cap is history", async () => {
  const { core } = show();
  const { status, body } = await wire(core, "/hello");
  assert.equal(status, 200);
  assert.equal(body.service, "collie-durable");
  assert.deepEqual(body.protocol, { min: 1, max: 1 });
  assert.deepEqual(body.host, { name: HOST_NAME });
  assert.equal(body.ready, true);
  const caps = named<{ [key: string]: boolean }>(body.caps);
  assert.deepEqual(Object.keys(caps).filter((name) => caps[name] === true), ["history"]);
  assert.deepEqual(AGENT_CAPS, { history: true });
});

test("every act of the phone is refused or finds nothing: answer (too late), send, stop, action, rename, close, reopen, starter", async () => {
  resetSwitch();
  const seeded = seedRun("co-acts");
  const { core } = show();
  const before = await snapshot(core);
  assert.equal(before.panes.length, 1);
  const ledgerOf = (project: string): string[] => readLedger(openProject(project)).map((entry) => entry.id);
  const projectBefore = ledgerOf("co-acts");
  const globalBefore = ledgerOf(GLOBAL_PROJECT);
  const refused = async (path: string, body: JsonValue): Promise<void> => {
    const reply = await wire(core, path, { body });
    assert.equal(reply.status, 409, `${path}: ${JSON.stringify(reply.body)}`);
    assert.equal(reply.body.code, "not-supported", path);
  };
  // darius raises no ask, so an answer finds none: the SDK says `too-late` (200) and takes nothing.
  const answered = await wire(core, `/pane/${seeded.run}/answer`, { body: { requestId: "r1", askId: "a".repeat(32), revision: 1, answer: { optionId: "allow" } } });
  assert.deepEqual(answered.body, { result: "too-late" });
  await refused(`/pane/${seeded.run}/send`, { requestId: "r2", text: "hello", turnId: "t" });
  await refused(`/pane/${seeded.run}/abort`, { requestId: "r3", turnId: "t" });
  await refused(`/pane/${seeded.run}/action`, { requestId: "r4", actionId: "go" });
  await refused("/rename", { requestId: "r5", kind: "tab", id: `${WORKSPACE_ID}:${tabIdOf("co-acts")}`, title: "x" });
  await refused("/close", { requestId: "r6", kind: "pane", id: seeded.run });
  await refused("/reopen", { requestId: "r7", id: seeded.run });
  // No starter exists, and none is declared: nothing can start.
  const started = await wire(core, "/starter/anything", { body: { requestId: "r8" } });
  assert.equal(started.status, 404);
  assert.equal(started.body.code, "no-such-starter");
  assert.deepEqual((await snapshot(core)).panes.map((pane) => pane.id), [seeded.run], "nothing changed");
  assert.deepEqual(ledgerOf("co-acts"), projectBefore, "no line was written to the project's ledger");
  assert.deepEqual(ledgerOf(GLOBAL_PROJECT), globalBefore, "none to _global");
  assert.equal(before.panes[0]?.state, (await snapshot(core)).panes[0]?.state);
});

// --- 3. the layout ----------------------------------------------------------------------------------

test("layout: one workspace darius, one tab per project (djinn <project>), one pane per run with the ritual's title, harness darius and the work dir", async () => {
  resetSwitch();
  const one = seedRun("workspace-acme-web", { title: "Nightly report", slug: "nightly" });
  const two = seedRun("co-other", { title: "Weekly check", slug: "weekly" });
  const { core } = show();
  const view = await snapshot(core);
  assert.deepEqual(view.workspaces.map((entry) => [entry.id, entry.title]), [["darius", "darius"]]);
  assert.deepEqual(view.tabs.map((tab) => tab.title).toSorted(), ["djinn acme-web", "djinn co-other"]);
  assert.equal(tabTitleOf("workspace-acme-web"), "djinn acme-web");
  const pane = view.panes.find((entry) => entry.id === one.run);
  assert.equal(pane?.title, "Nightly report");
  assert.equal(pane?.harness, "darius");
  assert.equal(pane?.cwd, one.workDir);
  assert.equal(pane?.state, "working");
  assert.equal(pane?.subtitle, "plan login, sonnet");
  assert.equal(pane?.tabId, `${WORKSPACE_ID}:${tabIdOf("workspace-acme-web")}`);
  assert.equal(view.panes.find((entry) => entry.id === two.run)?.title, "Weekly check");
  assert.equal(view.panes.length, 2);
});

test("layout: a run another host started has no pane here; a key run says its fingerprint", async () => {
  resetSwitch();
  const mine = seedRun("co-hosts");
  writeWatchInfo(mine.dir, { timeoutMs: 60_000, login: { kind: "key", fingerprint: "0123456789ab" }, cwd: mine.workDir, model: "sonnet" });
  const foreignRun = ulid();
  appendLine(openProject("co-hosts"), { who: "test", type: "run.started", item: mine.item, run: foreignRun });
  const foreign = readLedger(openProject("co-hosts")).find((entry) => entry.run === foreignRun);
  assert.equal(foreign?.host, HOST, "the test ledger writes this host's id");
  const { core } = show();
  assert.equal((await snapshot(core)).panes.find((entry) => entry.id === mine.run)?.subtitle, "key 0123456789ab, sonnet");
  // The same ledger read as another host shows no run of this host.
  assert.deepEqual(allRuns("host-b").map((run) => run.run), []);
});

test("layout: the pane states of a run that is running, held, failed and complete, with their subtitles, badges and notices", async () => {
  resetSwitch();
  const held = seedRun("co-states", { slug: "held" });
  appendLine(openProject("co-states"), { who: "test", type: "run.held", item: held.item, run: held.run, questions: ["Which site first?", "Delete the old report?"] });
  const failed = seedRun("co-states", { slug: "failed" });
  complete(failed, "failed", { failure: "plan-limit", findings_sha: putBlob(openProject("co-states"), `${JSON.stringify({ reason: "plan-limit: the plan hit its weekly limit", exit_code: 1 })}\n`) });
  const done = seedRun("co-states", { slug: "done" });
  complete(done, "complete", { result: summaryOf(2), findings_sha: putBlob(openProject("co-states"), "All sites checked.\n") });
  const running = seedRun("co-states", { slug: "running" });
  const shown = show();
  const { core, agent, clock: time } = shown;
  const byId = async (id: string): Promise<PaneView | undefined> => (await snapshot(core)).panes.find((pane) => pane.id === id);
  assert.equal((await byId(running.run))?.state, "working");
  const heldPane = await byId(held.run);
  assert.equal(heldPane?.state, "waiting");
  assert.deepEqual(heldPane?.badge, { text: "held" });
  const heldItems = await itemsOf(core, held.run);
  assert.equal(heldItems[0]?.kind, "notice");
  const heldText = heldItems[0]?.kind === "notice" ? heldItems[0].text : "";
  assert.match(heldText, /1\. Which site first\?/u);
  assert.match(heldText, /2\. Delete the old report\?/u);
  assert.match(heldText, /Answer in darius: darius run answer, or the web app\./u);
  // The ledger shows the end: the first poll only reads, the second (after 1.5 s) finalizes.
  time.at += 2_000;
  agent.poll();
  const failedPane = await byId(failed.run);
  assert.equal(failedPane?.state, "idle");
  assert.deepEqual(failedPane?.badge, { text: "failed" });
  const failedItems = await itemsOf(core, failed.run);
  assert.equal(failedItems.at(-1)?.kind, "notice");
  const failedNotice = failedItems.at(-1);
  assert.match(failedNotice?.kind === "notice" ? failedNotice.text : "", /plan-limit: the plan hit its weekly limit/u);
  const donePane = await byId(done.run);
  assert.equal(donePane?.state, "idle");
  assert.equal(donePane?.subtitle, "result: ok | 2 fixed");
  const doneItems = await itemsOf(core, done.run);
  const end = doneItems.at(-1);
  assert.equal(end?.kind, "markdown");
  assert.match(end?.kind === "markdown" ? end.text : "", /^result: ok \| 2 fixed\n\nAll sites checked\./u);
  assert.equal(endLine(runById(done.run)), "result: ok | 2 fixed");
});

test("a held run that is answered and resumed shows working again, and its badge goes", async () => {
  resetSwitch();
  const seeded = seedRun("co-resume");
  const p = openProject("co-resume");
  appendLine(p, { who: "test", type: "run.held", item: seeded.item, run: seeded.run, questions: ["Which?"] });
  const { core, agent } = show();
  assert.equal((await snapshot(core)).panes[0]?.state, "waiting");
  appendLine(p, { who: "test", type: "run.answered", item: seeded.item, run: seeded.run, n: 1, text: "this one" });
  appendLine(p, { who: "test", type: "run.resumed", item: seeded.item, run: seeded.run });
  agent.poll();
  const pane = (await snapshot(core)).panes[0];
  assert.equal(pane?.state, "working");
  assert.equal(pane?.badge, undefined);
});

test("panes: a complete run's pane closes 60 s after its end; a failed run's stays until it is acknowledged, a newer run starts or 48 hours pass", async () => {
  resetSwitch();
  const ok = seedRun("co-close", { slug: "ok" });
  const bad = seedRun("co-close", { slug: "bad" });
  const bad2 = seedRun("co-close", { slug: "bad-two" });
  const shown = show();
  const { core, agent, clock: time } = shown;
  complete(ok, "complete", { result: summaryOf() });
  complete(bad, "failed", { failure: "no-key" });
  complete(bad2, "failed", { failure: "no-key" });
  const ids = async (): Promise<string[]> => (await snapshot(core)).panes.map((pane) => pane.id);
  time.at += 100;
  agent.poll();
  time.at += 2_000;
  agent.poll();
  assert.ok((await ids()).includes(ok.run), "still there after its end");
  time.at += COMPLETE_KEEP_MS + 1_000;
  agent.poll();
  agent.discover();
  const after = await ids();
  assert.equal(after.includes(ok.run), false, "closed 60 s after the end");
  assert.ok(after.includes(bad.run) && after.includes(bad2.run), "failed runs stay");
  // Acknowledged: gone at the next discover.
  appendLine(openProject("co-close"), { who: "test", type: "run.acknowledged", item: bad.item, run: bad.run, note: "seen" });
  agent.discover();
  assert.equal((await ids()).includes(bad.run), false);
  // A newer run of the same ritual started: gone.
  seedRun("co-close", { slug: "bad-two" });
  agent.discover();
  const later = await ids();
  assert.equal(later.includes(bad2.run), false);
  // 48 hours later a failed run with nothing newer goes.
  const old = seedRun("co-close", { slug: "old" });
  complete(old, "failed", { failure: "no-key" });
  agent.discover();
  assert.ok((await ids()).includes(old.run));
  time.at += 49 * 3_600_000;
  agent.discover();
  assert.equal((await ids()).includes(old.run), false);
});

test("hasPane: the rule in one place", () => {
  const base = { project: "p", item: "ritual/a", slug: "a", startedAt: "2026-11-29T10:00:00.000Z", questions: [], holdFrom: 0, isAcknowledged: false, failure: undefined, summary: undefined, findingsSha: undefined, login: null, key: null, outcome: undefined, completedAt: undefined };
  const at = Date.parse("2026-11-29T12:00:00.000Z");
  assert.equal(hasPane({ ...base, run: "r1", phase: "running" }, [], at), true);
  assert.equal(hasPane({ ...base, run: "r2", phase: "held" }, [], at), true);
  assert.equal(hasPane({ ...base, run: "r3", phase: "closed", outcome: "complete", completedAt: "2026-11-29T11:59:30.000Z" }, [], at), true);
  assert.equal(hasPane({ ...base, run: "r4", phase: "closed", outcome: "complete", completedAt: "2026-11-29T11:58:00.000Z" }, [], at), false);
  assert.equal(hasPane({ ...base, run: "r5", phase: "closed", outcome: "abandoned", completedAt: "2026-11-29T11:59:30.000Z" }, [], at), true);
  assert.equal(MAX_PANES <= 200, true, "the wire allows 256 panes");
});

// --- 4. the items --------------------------------------------------------------------------------------

test("items: a reply per text block; ONE tool item per call, running then done or failed; no tool output ever", async () => {
  resetSwitch();
  const seeded = seedRun("co-items");
  const { core, agent } = show();
  append(seeded.transcript, [
    assistant("u1", [text("I will check the date.")]),
    assistant("u2", [toolUse("toolu_a", "Bash", { command: "date --utc", description: "x" })]),
  ]);
  agent.poll();
  let items = await itemsOf(core, seeded.run);
  assert.deepEqual(kinds(items), ["reply", "tool"]);
  const running = items[1];
  assert.equal(running?.kind === "tool" ? running.status : "", "running");
  assert.equal(running?.kind === "tool" ? running.tool.summary : "", "date --utc");
  assert.equal(running?.kind === "tool" ? running.tool.name : "", "Bash");
  append(seeded.transcript, [
    toolResult("u3", "toolu_a", false),
    assistant("u4", [toolUse("toolu_b", "Bash", { command: "false" }), text("It failed.")]),
    toolResult("u5", "toolu_b", true),
    JSON.stringify({ type: "assistant", uuid: "u6", message: { content: [{ type: "thinking", thinking: "private" }] } }),
    JSON.stringify({ type: "api-request-blob", message: { content: [{ type: "text", text: "not an item" }] } }),
  ]);
  agent.poll();
  items = await itemsOf(core, seeded.run);
  assert.deepEqual(kinds(items), ["reply", "tool", "tool", "reply"], "one item per tool call, replaced in place");
  const statuses = items.flatMap((item) => (item.kind === "tool" ? [item.status] : []));
  assert.deepEqual(statuses, ["done", "failed"]);
  assert.equal(JSON.stringify(items).includes("TOOL-OUTPUT-MUST-NOT-TRAVEL"), false, "a tool result's content is never sent");
  assert.equal(JSON.stringify(items).includes("private"), false);
  const wireText = JSON.stringify((await wire(core, `/pane/${seeded.run}/events?after=0&epoch=${String((await wire(core, "/hello")).body.epoch)}`)).body);
  assert.equal(wireText.includes("TOOL-OUTPUT-MUST-NOT-TRAVEL"), false);
  assert.ok(items.every((item) => item.kind !== "tool" || !("output" in item.tool)), "no output field");
});

test("items: a denied call is the tool item's status when the gate log matches it, else one notice per denial", async () => {
  resetSwitch();
  const seeded = seedRun("co-denied");
  const { core, agent, clock: time } = show();
  append(seeded.transcript, [assistant("d1", [toolUse("toolu_p", "Bash", { command: "git push origin main" })]), toolResult("d2", "toolu_p", true)]);
  append(join(seeded.dir, "gate.jsonl"), [gate("deny", "Bash", { reason: "a run never pushes", command: "git push origin main" }), gate("deny", "WebFetch", { reason: "report mode allows no web" })]);
  agent.poll();
  let items = await itemsOf(core, seeded.run);
  const push = items.find((item) => item.kind === "tool");
  assert.equal(push?.kind === "tool" ? push.status : "", "denied", "denied wins over the failed result");
  assert.equal(items.filter((item) => item.kind === "notice").length, 0, "the second denial waits for its call");
  time.at += DENIAL_WAIT_MS + 1;
  agent.poll();
  items = await itemsOf(core, seeded.run);
  const notices = items.filter((item) => item.kind === "notice");
  assert.equal(notices.length, 1);
  assert.match(notices[0]?.kind === "notice" ? notices[0].text : "", /^Denied WebFetch: report mode allows no web$/u);
  // Allow lines are not items: the tool call line is.
  append(join(seeded.dir, "gate.jsonl"), [gate("allow", "Bash", { command: "date" })]);
  agent.poll();
  assert.equal((await itemsOf(core, seeded.run)).length, items.length);
});

test("items: a denial that comes before its tool call is matched when the call arrives", () => {
  const stream = new ItemStream(() => 0);
  assert.deepEqual(stream.feedGate(gate("hold", "Bash", { reason: "hold rule", command: "deploy now" })), []);
  const changed = stream.feedTranscript(assistant("x1", [toolUse("toolu_h", "Bash", { command: "deploy now" })]));
  assert.deepEqual(changed.map((item) => (item.kind === "tool" ? item.status : item.kind)), ["running", "denied"]);
  assert.deepEqual(stream.flush(), [], "nothing is left to flush");
});

test("the end of a run is one markdown item: the result line and the findings, at most 32 KiB", async () => {
  resetSwitch();
  const seeded = seedRun("co-end");
  const big = `${"Findings line.\n".repeat(5_000)}`;
  complete(seeded, "complete", { result: summaryOf(3), findings_sha: putBlob(openProject("co-end"), big) });
  const shown = show();
  shown.clock.at += 2_000;
  shown.agent.poll();
  const items = await itemsOf(shown.core, seeded.run);
  const end = items.filter((item) => item.kind === "markdown");
  assert.equal(end.length, 1);
  const body = end[0]?.kind === "markdown" ? end[0].text : "";
  assert.match(body, /^result: ok \| 3 fixed\n\nFindings line\./u);
  assert.ok(Buffer.byteLength(body) <= 32 * 1024, `${String(Buffer.byteLength(body))} bytes`);
});

test("item ids are stable across a restart: a rebuilt agent replaces the items in place", async () => {
  resetSwitch();
  const seeded = seedRun("co-stable");
  append(seeded.transcript, [
    assistant("s1", [text("First.")]),
    assistant("s2", [toolUse("toolu_s", "Bash", { command: "date" })]),
    toolResult("s3", "toolu_s", false),
    assistant("s4", [text("Second."), toolUse("toolu_t", "Read", { file_path: "/srv/acme-web/README.md" })]),
  ]);
  const first = show();
  const before = await itemsOf(first.core, seeded.run);
  const second = show();
  const after = await itemsOf(second.core, seeded.run);
  assert.deepEqual(after.map((item) => item.id), before.map((item) => item.id), "the same ids in the same order");
  assert.deepEqual(after, before, "and the same content");
  assert.ok(before.map((item) => item.id).includes("toolu_s"), "a tool item's id is the tool call's own id");
  assert.ok(before.some((item) => item.id.includes("s1")), "a reply's id comes from the entry's uuid");
});

test("text that reaches the phone is clean, masked and clipped: no control byte, no key, in replies, tool summaries, notices and titles", async () => {
  resetSwitch();
  const seeded = seedRun("co-text", { title: `Evil ${FORGED} ${SECRET}` });
  const p = openProject("co-text");
  append(seeded.transcript, [
    assistant("t1", [text(`${FORGED} key ${SECRET} ${"w".repeat(40_000)}`)]),
    assistant("t2", [toolUse("toolu_x", `Ba${FORGED}sh`, { command: `echo ${FORGED} ${SECRET}` })]),
  ]);
  append(join(seeded.dir, "gate.jsonl"), [gate("deny", "Edit", { reason: `no ${FORGED} ${SECRET}` })]);
  appendLine(p, { who: "test", type: "run.held", item: seeded.item, run: seeded.run, questions: [`Which? ${FORGED} ${SECRET}`] });
  const { core, agent, clock: time } = show();
  time.at += DENIAL_WAIT_MS + 1;
  agent.poll();
  const items = await itemsOf(core, seeded.run);
  const all = JSON.stringify(items);
  assert.equal(all.includes(SECRET), false, "the key is masked");
  assert.equal(all.includes("abcdefghijklmnopqrstuvwxyz0123456789"), false);
  assert.equal(hasControl(items.map((item) => JSON.stringify(item)).join("\n").replaceAll("\\n", "")), false, "no control byte");
  assert.deepEqual(kinds(items), ["reply", "tool", "notice", "notice"], "the reply, the tool call, the held notice and the denial's notice");
  const tool = items[1];
  assert.equal(tool?.kind === "tool" ? tool.status : "", "running", "its result never came");
  const notices = items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));
  assert.match(notices[0] ?? "", /^The run is held with 1 question\(s\):\n1\. Which\?/u);
  assert.match(notices[1] ?? "", /^Denied Edit: no /u);
  for (const item of items) {
    if (item.kind === "reply" || item.kind === "notice") assert.ok(Buffer.byteLength(item.text) <= 64 * 1024);
  }
  const reply = items.find((item) => item.kind === "reply");
  assert.ok(reply?.kind === "reply" && reply.text.endsWith("...") && reply.text.length <= 16_000);
  const view = await snapshot(core);
  assert.equal(hasControl(view.panes[0]?.title ?? ""), false);
  assert.match(view.panes[0]?.title ?? "", /^Evil /u);
  assert.equal(JSON.stringify(view).includes(SECRET), false, "the pane's title and subtitle are masked too");
  assert.equal(JSON.stringify(view).includes("abcdefghijklmnopqrstuvwxyz0123456789"), false);
  const row = (await historyProvider({ host: HOST, now: Date.now }).list(undefined, 10)).items[0];
  assert.match(row?.title ?? "", /^Evil /u);
  assert.equal(JSON.stringify(row).includes(SECRET), false, "the history row's title is masked");
  assert.equal(tabTitleOf("co-text").includes(SECRET), false);
});

// --- 5. history ---------------------------------------------------------------------------------------

test("history: the runs this host started in the last 14 days, newest first, paged by our cursor; items from the transcript, else from the ledger", async () => {
  resetSwitch();
  const runs: Seeded[] = [];
  for (let index = 0; index < PAGE_ROWS + 3; index += 1) {
    const seeded = seedRun("co-hist", { slug: `r${String(index)}`, title: `Ritual ${String(index)}` });
    complete(seeded, "complete", { result: summaryOf(index + 1), findings_sha: putBlob(openProject("co-hist"), `Findings ${String(index)}\n`) });
    runs.push(seeded);
  }
  const first = runs[0];
  assert.ok(first !== undefined);
  append(first.transcript, [assistant("h1", [text("From the transcript.")]), assistant("h2", [toolUse("toolu_h1", "Bash", { command: "ls" })]), toolResult("h3", "toolu_h1", false)]);
  const time = clock();
  const provider = historyProvider({ host: HOST, now: time.now });
  const page1 = await provider.list(undefined, 100);
  assert.equal(page1.items.length, PAGE_ROWS, "a page is bounded");
  assert.ok(page1.next !== undefined && /^[\x21-\x7e]{1,512}$/u.test(page1.next), "the cursor is printable ASCII without a space");
  assert.equal(page1.items[0]?.id, runs.at(-1)?.run, "newest first");
  const page2 = await provider.list(page1.next, 100);
  assert.equal(page2.items.length, 3);
  assert.equal(page2.next, undefined, "the last page has no next");
  assert.equal(new Set([...page1.items, ...page2.items].map((row) => row.id)).size, PAGE_ROWS + 3, "every run once");
  const row = page2.items.find((entry) => entry.id === first.run);
  assert.equal(row?.title, "Ritual 0");
  assert.equal(row?.subtitle, "result: ok | 1 fixed");
  assert.equal(row?.state, "closed");
  assert.equal(row?.workspaceId, WORKSPACE_ID);
  assert.equal(row?.tabId, `${WORKSPACE_ID}:co-hist`);
  assert.ok(row?.startedAt !== undefined && row.endedAt !== undefined);
  assert.equal(row?.items, 1, "no note from the agent: 1 for a run with a result, and no transcript was opened to count");
  const items = await provider.items(first.run, undefined, 1000);
  assert.deepEqual(items?.items.map((item) => item.kind), ["reply", "tool", "markdown"]);
  assert.equal(items?.items[1]?.kind === "tool" ? items.items[1].status : "", "done");
  // From the ledger alone: no transcript file.
  const second = runs[1];
  assert.ok(second !== undefined);
  rmSync(second.transcript, { force: true });
  const fromLedger = await provider.items(second.run, undefined, 1000);
  assert.deepEqual(fromLedger?.items.map((item) => item.kind), ["markdown"]);
  assert.match(fromLedger?.items[0]?.kind === "markdown" ? fromLedger.items[0].text : "", /Findings 1/u);
  // Paging of items by index.
  const paged = await provider.items(first.run, undefined, 2);
  assert.equal(paged?.items.length, 2);
  assert.equal(paged?.next, "2");
  assert.equal((await provider.items(first.run, paged?.next, 2))?.items.length, 1);
  assert.equal(await provider.items("01NOSUCHRUN", undefined, 10), undefined);
  assert.equal(cursorOf({ startedAt: "2026-11-29T10:00:00.000Z", run: "R1" }), "2026-11-29T10:00:00.000Z~R1");
  // A run older than 14 days is not listed.
  time.at += 15 * 24 * 3_600_000;
  assert.equal((await provider.list(undefined, 100)).items.length, 0);
});

test("history over the wire: /conversations and /conversation/:id/items answer with the rows and the items", async () => {
  resetSwitch();
  const seeded = seedRun("co-wire");
  complete(seeded, "complete", { result: summaryOf(1) });
  append(seeded.transcript, [assistant("w1", [text("Hello.")])]);
  const { core } = show();
  const list = await wire(core, "/conversations?limit=10");
  assert.equal(list.status, 200);
  const rows = named<{ id: string; title: string; state: string }[]>(list.body.items);
  assert.ok(rows.some((row) => row.id === seeded.run && row.state === "closed"));
  const items = await wire(core, `/conversation/${seeded.run}/items?limit=10`);
  assert.equal(items.status, 200);
  assert.deepEqual(named<{ kind: string }[]>(items.body.items).map((item) => item.kind), ["reply", "markdown"]);
  assert.equal((await wire(core, "/conversation/01NOSUCH/items")).status, 404);
  assert.deepEqual((await itemsOfRun(runById(seeded.run), Date.now)).map((item) => item.kind), ["reply", "markdown"]);
});

// --- 6. the service, the socket, the doctor line --------------------------------------------------------

const until = async (check: () => boolean): Promise<void> => {
  for (let index = 0; index < 200 && !check(); index += 1) await new Promise((resolve) => setTimeout(resolve, 10));
};

function shortSocket(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), "dc-"));
  chmodSync(dir, 0o700);
  return join(dir, `${name}.sock`);
}

test("the real SDK serves a socket: the probe says served with the host name and the panes; a missing socket says why (async and sync)", async () => {
  resetSwitch();
  const seeded = seedRun("co-sock");
  const socket = shortSocket("a");
  const sdk = await openAgentSdk(socket, () => undefined);
  const agent = new CollieAgent({ workspace: sdk.workspace(WORKSPACE_ID, { title: "darius" }), host: HOST, now: Date.now });
  sdk.history(historyProvider({ host: HOST, now: Date.now }));
  agent.rebuild();
  sdk.ready();
  try {
    const probe = await probeSocket(socket);
    assert.deepEqual(probe, { served: true, hostName: "darius", ready: true, panes: 1, asks: false, send: false });
    assert.equal(agent.paneCount(), 1);
    assert.ok(agent.runIds().includes(seeded.run));
  } finally {
    await sdk.close();
  }
  // The synchronous probe blocks this process, so it asks a server in another one.
  const other = shortSocket("b");
  const child = spawn(process.execPath, ["-e", `require("node:http").createServer((_q, r) => r.end(JSON.stringify({ service: "collie-durable", host: { name: "darius" }, ready: true }))).listen(${JSON.stringify(other)})`], { stdio: "ignore" });
  try {
    for (let index = 0; index < 200 && !existsSync(other); index += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(probeSocketSync(other), { served: true, hostName: "darius", ready: true, panes: null });
  } finally {
    child.kill("SIGKILL");
  }
  const gone = await probeSocket(socket);
  assert.equal(gone.served, false);
  assert.equal(probeSocketSync(socket).served, false);
  assert.equal(probeSocketSync(join(SANDBOX, "no", "such.sock")).served, false);
});

test("service: on opens the SDK and shows the runs; off closes it; a failure to open is caught, noted and retried; stop closes cleanly", async () => {
  resetSwitch();
  const seeded = seedRun("co-service");
  let isOn = false;
  const opened: AgentSdk[] = [];
  let failNext = true;
  const lines: string[] = [];
  const statusFile = join(SANDBOX, "service-status.json");
  // The panes the agent had made at the moment it said `ready()`.
  const created: string[] = [];
  let atReady: string[] | undefined;
  const open = async (_socket: string, warn: (line: string) => void): Promise<AgentSdk> => {
    if (failNext) throw new Error("the socket's folder has mode 0755, not 0700");
    const core = newCore(warn);
    const handle: AgentSdk = {
      address: "memory",
      core,
      workspace: (id, o) => {
        const workspace = core.workspace(id, o);
        return {
          id: workspace.id,
          tab: (tabId, tabOptions) => {
            const tab = workspace.tab(tabId, tabOptions);
            return {
              id: tab.id,
              pane: (paneId, paneOptions) => {
                created.push(paneId);
                return tab.pane(paneId, paneOptions);
              },
            };
          },
        };
      },
      history: (provider) => core.history(provider),
      ready: () => {
        atReady ??= [...created];
        core.ready();
      },
      close: () => Promise.resolve(),
    };
    opened.push(handle);
    return handle;
  };
  const service = startCollieService({ host: HOST, isOn: () => isOn, open, log: (message) => lines.push(message), statusFile, socket: "/run/user/1000/darius-collie/agent.sock", intervals: { switchMs: 20, discoverMs: 20, pollMs: 20 } });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(service.status().state, "off");
  assert.equal(opened.length, 0, "off: nothing is opened");
  isOn = true;
  await until(() => service.status().state === "error");
  assert.equal(service.status().state, "error");
  assert.match(service.status().error ?? "", /mode 0755, not 0700/u);
  assert.equal(lines.filter((entry) => entry.includes("did not open")).length, 1, "one journal line per message, not one per retry");
  assert.match(readFileSync(statusFile, "utf8"), /"state":"error"/u);
  failNext = false;
  await until(() => service.status().state === "serving");
  assert.equal(service.status().state, "serving", "the next switch read tries again");
  assert.equal(opened.length, 1);
  const core = opened[0]?.core;
  assert.ok(core !== undefined);
  assert.equal((await wire(core, "/hello")).body.ready, true);
  assert.ok(atReady?.includes(seeded.run), "the pane existed at the moment ready() was called");
  assert.ok((await snapshot(core)).panes.some((pane) => pane.id === seeded.run));
  isOn = false;
  await until(() => service.status().state === "off");
  assert.equal(service.status().state, "off");
  isOn = true;
  await until(() => opened.length === 2);
  assert.equal(opened.length, 2);
  await service.stop();
  assert.equal(service.status().state, "off");
  const count = opened.length;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(opened.length, count, "stopped: no more opens");
});

test("service: a failure after the SDK opened closes it, so the next try can listen; the journal gets one line", async () => {
  resetSwitch();
  const lines: string[] = [];
  let closed = 0;
  let opens = 0;
  let isBroken = true;
  const open = (_socket: string, warn: (line: string) => void): Promise<AgentSdk> => {
    opens += 1;
    const core = newCore(warn);
    return Promise.resolve({
      address: "memory",
      core,
      workspace: (id, o) => {
        if (isBroken) throw new Error("the SDK refuses this workspace");
        return core.workspace(id, o);
      },
      history: (provider) => core.history(provider),
      ready: () => core.ready(),
      close: () => {
        closed += 1;
        return Promise.resolve();
      },
    });
  };
  const service = startCollieService({ host: HOST, isOn: () => true, open, log: (message) => lines.push(message), statusFile: null, socket: "/x/agent.sock", intervals: { switchMs: 20, discoverMs: 20, pollMs: 20 } });
  await until(() => opens >= 2);
  assert.ok(opens >= 2, "tried again");
  assert.equal(closed, opens, "every opened SDK that failed after open was closed");
  assert.equal(service.status().state, "error");
  assert.equal(lines.filter((entry) => entry.includes("refuses this workspace")).length, 1, "one line, not one per try");
  isBroken = false;
  await until(() => service.status().state === "serving");
  assert.equal(service.status().state, "serving");
  await service.stop();
});

test("the runner path does not touch the SDK: the run dir of a run with the agent on holds the files of a run with it off, plus watch-run.json, and no module of the SDK is in its import graph", async () => {
  resetSwitch();
  rmSync(ARGV_FILE, { force: true });
  seedRitual("co-runner");
  const off = await realRun("co-runner");
  const names = (run: string | undefined): string[] => readdirSync(join(openProject("co-runner").root, "runs", run ?? "none")).toSorted();
  const offFiles = names(off.run);
  setCollieAgent({ target: HOST, value: "on", who: "test" });
  const on = await realRun("co-runner");
  const onFiles = names(on.run);
  assert.deepEqual(onFiles.filter((name) => !offFiles.includes(name)), ["watch-run.json"], "the only new file");
  assert.deepEqual(offFiles.filter((name) => !onFiles.includes(name)), []);
  assert.equal(on.warnings?.some((warning) => warning.includes("collie")) ?? false, false);
  const graph = staticGraph(join(SRC, "runner", "run-due.ts"));
  assert.deepEqual(graph.filter((file) => file.includes(`${sep}vendor${sep}`) || /collie[\\/](sdk|agent|items|history|service|launcher)\.ts$/u.test(file)), [], "run-due loads neither the SDK nor the agent");
});

// --- 8. review fixes: summary, revisions, long transcripts, matching, loading, notes ------------------

const SRC = join(import.meta.dirname, "..", "src");

/** The files a module imports statically (not `import type`, not `import()`), followed through the repo. */
function staticGraph(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file) || !existsSync(file)) return;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+["'](\.[^"']+)["']|^import\s+["'](\.[^"']+)["']/gmu)) {
      const specifier = match[1] ?? match[2];
      if (specifier === undefined) continue;
      visit(join(dirname(file), specifier.replace(/\.js$/u, ".ts").replace(/\.ts$/u, ".ts")));
    }
  };
  visit(entry);
  return [...seen];
}

test("darius --version and the web service's static imports load nothing of the SDK or the agent; only the launcher's dynamic import does", () => {
  const graph = staticGraph(join(SRC, "cli.ts"));
  assert.ok(graph.length > 100, "the graph was walked");
  const offenders = graph.filter((file) => file.includes(`${sep}vendor${sep}`) || /collie[\\/](sdk|agent|items|history|service)\.ts$/u.test(file));
  assert.deepEqual(offenders, [], "no module that imports the SDK is reachable by a static import from the CLI");
  assert.ok(graph.some((file) => file.endsWith(join("collie", "launcher.ts"))), "serve imports the launcher");
  assert.ok(graph.some((file) => file.endsWith(join("collie", "switch.ts"))));
  assert.match(readFileSync(join(SRC, "collie", "launcher.ts"), "utf8"), /import\("\.\/service\.ts"\)/u, "the service is loaded by a dynamic import");
});

test("launcher: the service module loads only when the switch is on, also when it turns on later; it is stopped with the web service", async () => {
  let isOn = false;
  let loads = 0;
  const started: string[] = [];
  const stopped: string[] = [];
  const load = (): Promise<{ startCollieService: (options?: { host?: string }) => { stop(): Promise<void>; status: () => never } }> => {
    loads += 1;
    return Promise.resolve({
      startCollieService: (options) => {
        started.push(options?.host ?? "?");
        return {
          stop: () => {
            stopped.push("stop");
            return Promise.resolve();
          },
          status: () => {
            throw new Error("not used");
          },
        };
      },
    });
  };
  const launcher = launchCollie({ host: HOST, isOn: () => isOn, load, everyMs: 20, log: () => undefined });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(loads, 0, "off: the SDK is not loaded");
  assert.equal(launcher.isStarted(), false);
  isOn = true;
  await until(() => launcher.isStarted());
  assert.equal(launcher.isStarted(), true, "on later: loaded then");
  assert.equal(loads, 1);
  assert.deepEqual(started, [HOST]);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(loads, 1, "loaded once");
  await launcher.stop();
  assert.deepEqual(stopped, ["stop"]);
  const failing = launchCollie({ host: HOST, isOn: () => true, load: () => Promise.reject(new Error("no module")), everyMs: 20, log: () => undefined });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(failing.isStarted(), false, "a load that fails is caught and tried again");
  await failing.stop();
});

const LEAK = `LEAK-${SECRET}`;

test("a tool's summary comes from allow-listed input fields only: a Write's content, an Edit's old and new text and a Task's prompt never leave, in an item or in a viewer line", async () => {
  resetSwitch();
  const seeded = seedRun("co-leak");
  const lines = [
    assistant("k1", [toolUse("toolu_w", "Write", { file_path: "/srv/acme-web/.env", content: `KEY=${LEAK}` })]),
    assistant("k2", [toolUse("toolu_e", "Edit", { file_path: "/srv/acme-web/app.ts", old_string: "OLD-SECRET-TEXT", new_string: "NEW-SECRET-TEXT" })]),
    assistant("k3", [toolUse("toolu_t", "Task", { subagent_type: "general", description: "check the site", prompt: `P-${"long ".repeat(500)}${LEAK}` })]),
    assistant("k4", [toolUse("toolu_m", "Mystery", { blob: LEAK, other: "x" })]),
    assistant("k5", [toolUse("toolu_s", "Grep", { pattern: "needle", path: "/srv/acme-web", glob: "*.ts", output_mode: "content" })]),
  ];
  append(seeded.transcript, lines);
  const { core } = show();
  const items = await itemsOf(core, seeded.run);
  const serialized = JSON.stringify(items);
  for (const forbidden of ["KEY=", "LEAK-", "OLD-SECRET-TEXT", "NEW-SECRET-TEXT", "P-long", SECRET.slice(0, 20)]) assert.equal(serialized.includes(forbidden), false, forbidden);
  const summaries = items.flatMap((item) => (item.kind === "tool" ? [[item.tool.name, item.tool.summary]] : []));
  assert.deepEqual(summaries, [
    ["Write", "file_path: /srv/acme-web/.env"],
    ["Edit", "file_path: /srv/acme-web/app.ts"],
    ["Task", "subagent_type: general, description: check the site"],
    ["Mystery", ""],
    ["Grep", "path: /srv/acme-web, pattern: needle, glob: *.ts"],
  ]);
  const viewer = lines.flatMap((entry) => renderTranscriptLine(entry));
  assert.deepEqual(viewer, ["tool Write: file_path: /srv/acme-web/.env", "tool Edit: file_path: /srv/acme-web/app.ts", "tool Task: subagent_type: general, description: check the site", "tool Mystery", "tool Grep: path: /srv/acme-web, pattern: needle, glob: *.ts"]);
  assert.equal(viewer.join("\n").includes("LEAK-"), false);
  assert.equal(toolSummary({ command: "x".repeat(1_000) }, COLLIE_SUMMARY_CHARS).length, COLLIE_SUMMARY_CHARS);
  assert.equal(toolSummary({ command: "x".repeat(1_000) }, VIEWER_SUMMARY_CHARS).length, VIEWER_SUMMARY_CHARS);
  assert.equal(toolSummary({ command: `curl -H 'Authorization: Bearer ${SECRET}'` }, 300).includes(SECRET), false, "masked before it is clipped");
  assert.equal(toolSummary("not an object", 100), "");
  assert.equal(toolSummary(undefined, 100), "");
});

test("a command shows its first line only: a heredoc's file content stays on the host, in an item, in a viewer line and in a gate line", async () => {
  resetSwitch();
  const seeded = seedRun("co-heredoc");
  const heredoc = `cat > .env <<EOF\nAPI_TOKEN=${SECRET}\nDB_PASSWORD=hunter2-hunter2\nEOF`;
  const entry = assistant("h1", [toolUse("toolu_hd", "Bash", { command: heredoc }), toolUse("toolu_one", "Bash", { command: "date --utc" }), toolUse("toolu_blank", "Bash", { command: "ls -la\n\n" })]);
  append(seeded.transcript, [entry]);
  const { core } = show();
  const items = await itemsOf(core, seeded.run);
  assert.deepEqual(items.flatMap((item) => (item.kind === "tool" ? [item.tool.summary] : [])), ["cat > .env <<EOF …", "date --utc", "ls -la"], "a one-line command has no mark, trailing blank lines are not more lines");
  const serialized = JSON.stringify(items);
  for (const forbidden of ["API_TOKEN", "DB_PASSWORD", "hunter2", SECRET.slice(0, 20)]) assert.equal(serialized.includes(forbidden), false, forbidden);
  const viewer = renderTranscriptLine(entry);
  assert.deepEqual(viewer, ["tool Bash: cat > .env <<EOF …", "tool Bash: date --utc", "tool Bash: ls -la"]);
  assert.equal(viewer.join("\n").includes("API_TOKEN"), false);
  const gateLine = renderGateLine(gate("allow", "Bash", { command: heredoc }), false);
  assert.equal(gateLine, "gate allow Bash: cat > .env <<EOF …");
  assert.equal(commandSummary(`x\r\nsecret`, 100), "x …", "a carriage return and a line feed end the line");
  assert.equal(commandSummary(`${"a".repeat(400)}\nmore`, 50).length, 50, "the clip includes the mark");
});

test("the snapshot's revision does not move when nothing changed: state, subtitle and badge are set only on a change", async () => {
  resetSwitch();
  const seeded = seedRun("co-rev");
  const { core, agent } = show();
  const revOf = async (): Promise<number> => Number((await wire(core, "/snapshot")).body.rev);
  agent.poll();
  const first = await revOf();
  agent.poll();
  agent.poll();
  assert.equal(await revOf(), first, "two polls with no change leave the revision alone");
  // A change does move it, once.
  appendLine(openProject("co-rev"), { who: "test", type: "run.held", item: seeded.item, run: seeded.run, questions: ["Which?"] });
  agent.poll();
  const moved = await revOf();
  assert.ok(moved > first);
  agent.poll();
  assert.equal(await revOf(), moved);
});

test("a long transcript is read to its end across polls, and the pane is final, with its count in collie.json, only after the end was reached", async () => {
  resetSwitch();
  const seeded = seedRun("co-long");
  const big = "x".repeat(900);
  const total = 12_000;
  const lines: string[] = [];
  for (let index = 0; index < total; index += 1) lines.push(assistant(`long-${String(index)}`, [text(`${String(index)} ${big}`)]));
  append(seeded.transcript, lines);
  assert.ok(statSync(seeded.transcript).size > 2 * 2 * 1024 * 1024, "more than two chunks");
  complete(seeded, "complete", { result: summaryOf() });
  const { core, agent, clock: time } = show();
  const noteFile = join(seeded.dir, "collie.json");
  time.at += 2_000;
  agent.poll();
  assert.equal(existsSync(noteFile), false, "not final: the end of the file is not reached");
  const countAfterFirst = (await itemsOf(core, seeded.run)).length;
  assert.ok(countAfterFirst < total, "only part so far");
  for (let index = 0; index < 40 && !existsSync(noteFile); index += 1) {
    time.at += 2_000;
    agent.poll();
  }
  assert.ok(existsSync(noteFile), "final once the reader reached the end");
  const items = await itemsOf(core, seeded.run);
  // The wire keeps the newest ~2000 items of a pane (the SDK's limit); the last block read is among them, and the note counts all.
  assert.ok(items.some((item) => item.id.includes(`long-${String(total - 1)}`)), "the last block was read");
  assert.ok(items.length >= 1_900 && items.length <= 2_001);
  assert.deepEqual(JSON.parse(readFileSync(noteFile, "utf8")), { items: total + 1 }, "the replies and the end item");
  assert.equal((await snapshot(core)).panes[0]?.state, "idle");
});

test("a reader that cannot reach the end (an unfinished last line) does not hold a pane open for ever", async () => {
  resetSwitch();
  const seeded = seedRun("co-stall");
  append(seeded.transcript, [assistant("s1", [text("Done.")])]);
  appendFileSync(seeded.transcript, '{"type":"assistant","message":{"content":[{"type":"te');
  complete(seeded, "complete", { result: summaryOf() });
  const { core, agent, clock: time } = show();
  for (let index = 0; index < 6; index += 1) {
    time.at += 2_000;
    agent.poll();
  }
  assert.equal((await snapshot(core)).panes[0]?.state, "idle", "finalized after the reader stood still");
  assert.ok(existsSync(join(seeded.dir, "collie.json")));
});

test("at the end of a run a tool item that never got its result line is done, not running", async () => {
  resetSwitch();
  const seeded = seedRun("co-running-tool");
  append(seeded.transcript, [assistant("r1", [toolUse("toolu_never", "Bash", { command: "date" })])]);
  const { core, agent, clock: time } = show();
  const status = async (): Promise<string[]> => (await itemsOf(core, seeded.run)).flatMap((item) => (item.kind === "tool" ? [item.status] : []));
  assert.deepEqual(await status(), ["running"]);
  complete(seeded, "complete", { result: summaryOf() });
  time.at += 2_000;
  agent.poll();
  time.at += 2_000;
  agent.poll();
  assert.deepEqual(await status(), ["done"]);
  const history = await historyProvider({ host: HOST, now: time.now }).items(seeded.run, undefined, 100);
  assert.deepEqual(history?.items.flatMap((item) => (item.kind === "tool" ? [item.status] : [])), ["done"], "history says the same");
});

test("a denial marks the call with no result yet; two such calls fit: a notice and no call marked; one gone is a notice", () => {
  const stream = new ItemStream(() => 0);
  stream.feedTranscript(assistant("a1", [toolUse("toolu_1", "Bash", { command: "git push" })]));
  stream.feedTranscript(toolResult("a2", "toolu_1", false));
  stream.feedTranscript(assistant("a3", [toolUse("toolu_2", "Bash", { command: "git push" })]));
  // Only the second has no result yet: it is the one.
  const marked = stream.feedGate(gate("deny", "Bash", { reason: "no push", command: "git push" }));
  assert.deepEqual(marked.map((item) => (item.kind === "tool" ? `${item.id}:${item.status}` : item.kind)), ["toolu_2:denied"]);

  const two = new ItemStream(() => 0);
  two.feedTranscript(assistant("b1", [toolUse("toolu_a", "Bash", { command: "rm -rf x" })]));
  two.feedTranscript(assistant("b2", [toolUse("toolu_b", "Bash", { command: "rm -rf x" })]));
  const ambiguous = two.feedGate(gate("deny", "Bash", { reason: "no rm", command: "rm -rf x" }));
  assert.deepEqual(ambiguous.map((item) => item.kind), ["notice"], "two calls fit: say so, mark none");
  assert.deepEqual(two.items().flatMap((item) => (item.kind === "tool" ? [item.status] : [])), ["running", "running"], "none was marked");

  const errored = new ItemStream(() => 0);
  errored.feedTranscript(assistant("c1", [toolUse("toolu_c", "Bash", { command: "git push" })]));
  errored.feedTranscript(toolResult("c2", "toolu_c", true));
  assert.deepEqual(errored.feedGate(gate("deny", "Bash", { reason: "no push", command: "git push" })).map((item) => (item.kind === "tool" ? item.status : item.kind)), ["denied"], "a denied call's own error result still matches when it is the only candidate");
  const gone = new ItemStream(() => 0);
  gone.feedTranscript(assistant("d1", [toolUse("toolu_d", "Bash", { command: "ls" })]));
  gone.feedTranscript(toolResult("d2", "toolu_d", false));
  assert.deepEqual(gone.feedGate(gate("deny", "Bash", { reason: "no", command: "ls" })), [], "a call that succeeded is not marked: the denial waits");
  assert.deepEqual(gone.flush().map((item) => item.kind), ["notice"]);
});

test("history list never opens a transcript: it reads the count the agent wrote, or 1 for a result and 0 for none; items reads in steps", async () => {
  resetSwitch();
  const withNote = seedRun("co-count", { slug: "noted" });
  const withResult = seedRun("co-count", { slug: "resulted" });
  const bare = seedRun("co-count", { slug: "bare" });
  for (const seeded of [withNote, withResult, bare]) append(seeded.transcript, Array.from({ length: 2_000 }, (_unused, index) => assistant(`n-${seeded.run}-${String(index)}`, [text(`${String(index)} ${"y".repeat(900)}`)])));
  complete(withNote, "complete", { result: summaryOf() });
  complete(withResult, "complete", { result: summaryOf() });
  writeFileSync(join(withNote.dir, "collie.json"), `${JSON.stringify({ items: 7 })}\n`);
  const reads: string[] = [];
  const provider = historyProvider({
    host: HOST,
    now: Date.now,
    read: (tail, cap) => {
      reads.push(`${tail.file}:${String(cap)}`);
      return readNewLines(tail, cap);
    },
  });
  assert.ok(statSync(withNote.transcript).size > 1_500_000, "a large transcript fixture");
  const list = await provider.list(undefined, 100);
  assert.deepEqual(reads, [], "list opened no transcript");
  const counts = new Map(list.items.map((row) => [row.id, row.items]));
  assert.equal(counts.get(withNote.run), 7, "the agent's note");
  assert.equal(counts.get(withResult.run), 1, "no note, a result");
  assert.equal(counts.get(bare.run), 0, "no note, no result");
  const items = await provider.items(withNote.run, undefined, 1000);
  assert.ok(reads.length >= 1 && reads.every((entry) => entry.startsWith(withNote.transcript)), "items reads the transcript");
  assert.ok(reads.every((entry) => Number(entry.split(":").at(-1)) <= 2 * 1024 * 1024), "no read above 2 MiB");
  assert.ok(reads.length > 1, "in several steps");
  assert.equal(items?.items.filter((item) => item.kind === "reply").length, 1_000, "one page of the items");
  const before = reads.length;
  await provider.items(withNote.run, "5", 3);
  assert.equal(reads.length, before, "cached by run, size and mtime");
});

test("history items: a run older than 14 days is not served", async () => {
  resetSwitch();
  const seeded = seedRun("co-old");
  complete(seeded, "complete", { result: summaryOf() });
  const time = clock();
  const provider = historyProvider({ host: HOST, now: time.now });
  assert.ok((await provider.items(seeded.run, undefined, 10)) !== undefined);
  time.at += 15 * 24 * 3_600_000;
  assert.equal(await provider.items(seeded.run, undefined, 10), undefined);
});

test("the agent drops its own copy of a pane's items when the pane closes", async () => {
  resetSwitch();
  const seeded = seedRun("co-drop");
  append(seeded.transcript, [assistant("p1", [text("One.")]), assistant("p2", [text("Two.")])]);
  const { agent, clock: time } = show();
  assert.equal(agent.sentItemCount(), 2);
  complete(seeded, "complete", { result: summaryOf() });
  time.at += 2_000;
  agent.poll();
  time.at += 2_000;
  agent.poll();
  assert.ok(agent.sentItemCount() >= 3, "the end item too");
  time.at += COMPLETE_KEEP_MS + 1_000;
  agent.poll();
  assert.equal(agent.paneCount(), 0);
  assert.equal(agent.sentItemCount(), 0, "nothing is kept for a closed pane");
});

test("the status note: a live writer's note adds detail, a dead writer's does not, a second service does not overwrite the one that serves, and the hello decides", async () => {
  resetSwitch();
  const file = join(SANDBOX, "note.json");
  const mine = { state: "serving" as const, socket: "/x/agent.sock", at: new Date().toISOString(), pid: process.pid };
  assert.equal(writeNote(file, mine), true);
  assert.equal(readNote(file)?.state, "serving");
  // Another live process that serves (the parent of this test) owns the file: this process may not overwrite it.
  writeFileSync(file, `${JSON.stringify({ ...mine, pid: process.ppid })}\n`);
  assert.equal(writeNote(file, { state: "error", error: "the socket is in use", at: mine.at, pid: process.pid }), false);
  assert.equal(readNote(file)?.state, "serving", "kept");
  assert.equal(liveNote(file)?.pid, process.ppid);
  // A dead writer's note is old news.
  const dead = spawnSync(process.execPath, ["-e", "0"]);
  assert.equal(dead.status, 0);
  writeFileSync(file, `${JSON.stringify({ state: "error", error: "old error", at: mine.at, pid: 2_000_000_000 })}\n`);
  assert.equal(liveNote(file), null);
  assert.equal(writeNote(file, mine), true, "a dead process's file may be overwritten");
  assert.equal(isAlive(2_000_000_000), false);
  assert.equal(isAlive(process.pid), true);
  // The CLI and the doctor line decide by the hello: an error note while the socket answers changes nothing.
  const status = collieStatusPath();
  assert.ok(status !== undefined);
  writeFileSync(status, `${JSON.stringify({ state: "error", error: "FALSE ERROR", at: mine.at, pid: process.pid })}\n`);
  const socket = shortSocket("note");
  const sdk = await openAgentSdk(socket, () => undefined);
  sdk.ready();
  try {
    const view = collieAgentView([line(COLLIE_AGENT, "2026-11-01T00:00:00.000Z", { target: HOST, value: "on" })]);
    assert.deepEqual(collieDoctorLines({ view, host: HOST, socket, probe: () => ({ served: true, hostName: "darius", ready: true, panes: 0 }) }), [], "served: no line, whatever the note says");
    const down = collieDoctorLines({ view, host: HOST, socket: "/no/such.sock", probe: () => ({ served: false, why: "no socket there" }) });
    assert.match(down[0] ?? "", /The web service says: FALSE ERROR\./u, "a live writer's note adds detail when the socket does not answer");
  } finally {
    await sdk.close();
    rmSync(status, { force: true });
  }
  writeFileSync(status, `${JSON.stringify({ state: "error", error: "STALE", at: mine.at, pid: 2_000_000_000 })}\n`);
  assert.doesNotMatch(collieDoctorLines({ view: collieAgentView([line(COLLIE_AGENT, "2026-11-01T00:00:00.000Z", { target: HOST, value: "on" })]), host: HOST, socket: "/no/such.sock", probe: () => ({ served: false, why: "no socket there" }) })[0] ?? "", /STALE/u);
  rmSync(status, { force: true });
});

test("doctor: one line when the agent is on for this host and the web service does not serve the socket, with the fix; none otherwise", () => {
  const off = collieAgentView([]);
  const on = collieAgentView([line(COLLIE_AGENT, "2026-11-01T00:00:00.000Z", { target: HOST, value: "on" })]);
  let asked = 0;
  const served = (): Probe => {
    asked += 1;
    return { served: true, hostName: "darius", ready: true, panes: 2 };
  };
  const down = (): Probe => {
    asked += 1;
    return { served: false, why: "no socket there" };
  };
  assert.deepEqual(collieDoctorLines({ view: off, host: HOST, probe: down }), [], "off: no line, and the socket is not asked");
  assert.equal(asked, 0);
  assert.deepEqual(collieDoctorLines({ view: on, host: HOST, probe: served, socket: "/run/user/1000/darius-collie/agent.sock" }), []);
  const lines = collieDoctorLines({ view: on, host: HOST, probe: down, socket: "/run/user/1000/darius-collie/agent.sock" });
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /^WARN: the Collie agent is on for this host, and the web service does not serve \/run\/user\/1000\/darius-collie\/agent\.sock \(no socket there\)\./u);
  assert.match(lines[0] ?? "", /systemctl --user restart darius-web/u);
  assert.match(lines[0] ?? "", /darius collie off/u);
  assert.match(collieDoctorLines({ view: on, host: HOST, probe: down, socket: undefined })[0] ?? "", /XDG_RUNTIME_DIR is not set/u);
  assert.equal(collieStatusPath()?.startsWith(RUNTIME), true);
});

// --- 9. runs: the transcript is known when the agent is on --------------------------------------------------

const BASH =
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, "bash"))
    .find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/bash";
const BIN = join(SANDBOX, "bin");
mkdirSync(BIN, { recursive: true });
const ARGV_FILE = join(SANDBOX, "claude-argv.txt");
const FAKE_CLAUDE = join(BIN, "fake-claude");
writeFileSync(
  FAKE_CLAUDE,
  `#!${BASH}
if [ "\${1:-}" = --version ]; then printf '2.1.999 (Claude Code)\\n'; exit 0; fi
if [ "\${1:-}" = auth ]; then printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n'; exit 0; fi
printf '%s\\n' "$@" >> "${ARGV_FILE}"
printf -- '--end--\\n' >> "${ARGV_FILE}"
sid=""
prev=""
for arg in "$@"; do
  if [ "$prev" = --session-id ]; then sid="$arg"; fi
  prev="$arg"
done
printf '{"type":"result","subtype":"success","is_error":false,"session_id":"%s","total_cost_usd":0.002,"num_turns":1,"duration_ms":5,"result":"done"}\\n' "\${sid:-no-session-id}"
exit 0
`,
);
chmodSync(FAKE_CLAUDE, 0o755);
process.env.DARIUS_CLAUDE = FAKE_CLAUDE;
symlinkSync(join(import.meta.dirname, "..", "bin", "darius"), join(BIN, "darius"));
process.env.PATH = `${BIN}:${process.env.PATH ?? ""}`;
process.env.DARIUS_HC = join(SANDBOX, "no-hc");

function claudeRuns(): string[][] {
  if (!existsSync(ARGV_FILE)) return [];
  return readFileSync(ARGV_FILE, "utf8").split("--end--\n").filter((chunk) => chunk !== "").map((chunk) => chunk.split("\n").filter((word) => word !== ""));
}

async function realRun(project: string): Promise<RitualEntry> {
  const { report } = await runDue({ projects: [project], isDryRun: false, who: "test", timeoutMs: 60_000, now: {}, only: "heartbeat", inject: { cfg: loadConfigIfPresent(), s3: null } });
  const [entry] = report.projects.flatMap((one) => one.rituals);
  assert.ok(entry !== undefined, JSON.stringify(report));
  return entry;
}

test("a run with the Collie agent on and no watch: --session-id is passed, watch-run.json holds the transcript, model and work dir; off: neither", async () => {
  resetSwitch();
  rmSync(ARGV_FILE, { force: true });
  seedRitual("co-run");
  setCollieAgent({ target: HOST, value: "on", who: "test" });
  const on = await realRun("co-run");
  assert.equal(on.action, "started", JSON.stringify(on));
  const [argv] = claudeRuns();
  const sid = argv?.[(argv?.indexOf("--session-id") ?? -1) + 1];
  assert.match(sid ?? "", /^[0-9a-f-]{36}$/u, "a new uuid per launch");
  assert.equal(on.sessionId, sid);
  const runDir = join(openProject("co-run").root, "runs", on.run ?? "none");
  const info = readWatchInfo(runDir);
  assert.ok(info?.transcript?.file.endsWith(`${sid ?? ""}.jsonl`));
  assert.equal(info?.login.kind, "plan");
  assert.ok(info?.cwd !== undefined && info.cwd !== "");
  assert.equal(on.warnings?.some((warning) => warning.startsWith("watch-fallback")) ?? false, false, "no terminal was asked for");
  // The agent shows that run, with its transcript path from the file.
  const { core } = show();
  assert.ok((await snapshot(core)).panes.some((pane) => pane.id === on.run));

  resetSwitch();
  seedRitual("co-run");
  rmSync(ARGV_FILE, { force: true });
  const off = await realRun("co-run");
  assert.equal(off.action, "started");
  assert.equal(claudeRuns()[0]?.includes("--session-id"), false, "agent off, watch off: no session id");
  assert.equal(existsSync(join(openProject("co-run").root, "runs", off.run ?? "none", "watch-run.json")), false);
});
