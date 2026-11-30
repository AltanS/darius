/**
 * Orders from the phone (0.155.0, docs/collie.md, "Orders"): the order panes, the starters, the drafts and the texts
 * the phone sends, driven over the SDK's own `core.handle(request)` (no socket) with a fake order core. Also: the caps
 * per switch state, the caller rule on send and starter, the service's choice, the third switch and its CLI.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-orders-collie-"));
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
const { collieCommand, ordersStatus } = await import("../src/cli/collie.ts");
const { UsageError } = await import("../src/cli/registry.ts");
const { readLedger } = await import("../src/core/ledger.ts");
const { GLOBAL_PROJECT, openProject } = await import("../src/core/store.ts");
const { ulid } = await import("../src/core/ulid.ts");
const { changesCollie } = await import("../src/harness/gate.ts");
const { CollieAgent } = await import("../src/collie/agent.ts");
const { PHONE_WHO } = await import("../src/collie/cards.ts");
const { orderHooksFrom } = await import("../src/collie/order-hooks.ts");
const { ANSWER_HOLD, DRAFT_MS, draftHint, ORDER_CLOSED, OrderPanes, orderPaneId, sendRefusal, starterIdOf, STILL_WORKING } = await import("../src/collie/order-panes.ts");
const { AGENT_CAPS, CARDS_CAPS, HttpError, newCore, openOptions, ORDERS_CAPS, WORKSPACE_ID } = await import("../src/collie/sdk.ts");
const { startCollieService } = await import("../src/collie/service.ts");
const { ALL_HOSTS, collieAgentView, collieCardsView, collieOrdersView, COLLIE_ORDERS, setCollieAgent, setCollieCards, wantedOrders } = await import("../src/collie/switch.ts");

import type { Command, ParsedArgs } from "../src/cli/registry.ts";
import type { JsonValue, LedgerLine } from "../src/core/model.ts";
import type { AgentSdk, CardsRule, CollieCore } from "../src/collie/sdk.ts";
import type { AddOrderRequest, ContinueOrderRequest, OrderAct, OrderHooks, OrderState, OrderView } from "../src/collie/order-hooks.ts";

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

const HOST = "host-a";
const PROJECT = "orders-demo";

let storeNumber = 0;
function freshStore(): void {
  storeNumber += 1;
  process.env.DARIUS_STATE_DIR = join(SANDBOX, `state-${String(storeNumber)}`);
  openProject(GLOBAL_PROJECT, { create: true });
  openProject(PROJECT, { create: true });
}

function named<T>(value: JsonValue | undefined): T {
  // SAFETY: a test reads only the fields it names from a reply of the SDK; a wrong one fails the assertion that follows.
  return value as T;
}

interface WireReply {
  status: number;
  body: { [key: string]: JsonValue };
}

/** One request over the SDK's own handler; `refuse` stands for the server's caller check. */
async function wire(core: CollieCore, path: string, body?: JsonValue, refuse?: () => void): Promise<WireReply> {
  const headers = new Headers({ "x-collie-session": "1" });
  if (body !== undefined) headers.set("content-type", "application/json");
  const init: RequestInit = body === undefined ? { method: "GET", headers } : { method: "POST", headers, body: JSON.stringify(body) };
  const call = refuse === undefined ? {} : { refuseAct: refuse };
  const response = await core.handle(new Request(`http://agent/session/v1${path}`, init), call);
  return { status: response.status, body: named<{ [key: string]: JsonValue }>(await response.json()) };
}

interface PaneRow {
  id: string;
  title: string;
  state: string;
  turnId: string;
  sessionId: string | null;
  subtitle?: string;
  badge?: { text?: string };
}

async function snapshot(core: CollieCore): Promise<{ panes: PaneRow[]; starters: { id: string; label: string }[] }> {
  const { body } = await wire(core, "/snapshot");
  return { panes: named<PaneRow[]>(body.panes), starters: named<{ id: string; label: string }[] | undefined>(body.starters) ?? [] };
}

async function pane(core: CollieCore, id: string): Promise<PaneRow | undefined> {
  return (await snapshot(core)).panes.find((row) => row.id === id);
}

interface ItemRow {
  id: string;
  kind: string;
  text?: string;
  requestId?: string;
}

/** The latest version of each item of a pane, in order of first appearance. */
async function items(core: CollieCore, id: string): Promise<ItemRow[]> {
  const hello = await wire(core, "/hello");
  const { body } = await wire(core, `/pane/${id}/events?after=0&epoch=${String(hello.body.epoch)}`);
  const list = named<{ type: string; item?: ItemRow }[]>(body.events);
  const byId = new Map<string, ItemRow>();
  for (const event of list) if (event.type === "item" && event.item !== undefined) byId.set(event.item.id, event.item);
  return [...byId.values()];
}

async function send(core: CollieCore, id: string, text: string, requestId = ulid()): Promise<WireReply> {
  const row = await pane(core, id);
  return wire(core, `/pane/${id}/send`, { requestId, text, turnId: row?.turnId ?? "none" });
}

async function until(what: string, check: () => boolean | Promise<boolean>, limitMs = 5_000): Promise<void> {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

// --- a fake order core ---------------------------------------------------------------------------

class FakeOrders implements OrderHooks {
  readonly views = new Map<string, OrderView>();
  readonly adds: AddOrderRequest[] = [];
  readonly continues: ContinueOrderRequest[] = [];
  readonly keys = new Map<string, string>();
  refuseNext: string | undefined;
  homeHost = HOST;
  private count = 0;

  ordersConfigOf(project: string): { ritual: string; perDay: number } | undefined {
    return project === PROJECT ? { ritual: "djinn", perDay: 20 } : undefined;
  }

  homeHostOf(): string | null {
    return this.homeHost;
  }

  listOrders(project: string): readonly OrderView[] {
    return [...this.views.values()].filter((view) => view.project === project && view.state !== "closed");
  }

  seed(fields: Partial<OrderView> & { order: string }): OrderView {
    const view: OrderView = {
      project: PROJECT,
      title: "Fix the footer",
      state: "idle",
      branch: `darius/order-${fields.order}`,
      worktree: join(SANDBOX, "wt", fields.order),
      ritual: "djinn",
      createdAt: new Date().toISOString(),
      turns: [{ text: "Fix the footer", who: "alice", at: "2026-11-30T10:00:00.000Z" }],
      runs: [],
      commits: [],
      ...fields,
    };
    this.views.set(view.order, view);
    return view;
  }

  setState(order: string, state: OrderState): void {
    const view = this.views.get(order);
    if (view !== undefined) view.state = state;
  }

  private refusal(): OrderAct | undefined {
    const why = this.refuseNext;
    this.refuseNext = undefined;
    return why === undefined ? undefined : { refused: why };
  }

  addOrder(req: AddOrderRequest): Promise<OrderAct> {
    this.adds.push(req);
    const known = req.key === undefined ? undefined : this.keys.get(req.key);
    if (known !== undefined) return Promise.resolve({ order: known, state: this.views.get(known)?.state ?? "queued", replayed: true });
    const refused = this.refusal();
    if (refused !== undefined) return Promise.resolve(refused);
    this.count += 1;
    const order = `o-20261130-ab${String(this.count).padStart(2, "0")}`;
    const turn = req.key === undefined ? { text: req.text, who: req.who, at: new Date().toISOString() } : { text: req.text, who: req.who, at: new Date().toISOString(), key: req.key };
    this.seed({ order, title: req.text.split("\n")[0] ?? "", state: "running", turns: [turn] });
    if (req.key !== undefined) this.keys.set(req.key, order);
    return Promise.resolve({ order, state: "running" });
  }

  continueOrder(req: ContinueOrderRequest): Promise<OrderAct> {
    this.continues.push(req);
    const refused = this.refusal();
    if (refused !== undefined) return Promise.resolve(refused);
    const view = this.views.get(req.order);
    if (view === undefined) return Promise.resolve({ refused: "no such order" });
    const turn = req.key === undefined ? { text: req.text, who: req.who, at: new Date().toISOString() } : { text: req.text, who: req.who, at: new Date().toISOString(), key: req.key };
    view.turns.push(turn);
    view.state = "queued";
    return Promise.resolve({ order: req.order, state: "queued" });
  }
}

interface Shown {
  core: CollieCore;
  agent: InstanceType<typeof CollieAgent>;
  orders: InstanceType<typeof OrderPanes>;
}

let clock = Date.parse("2026-11-30T12:00:00.000Z");
const now = (): number => clock;

function show(fake: FakeOrders): Shown {
  const core = newCore(() => undefined, { units: ["collie.service"], isOrders: true });
  const workspace = core.workspace(WORKSPACE_ID, { title: "darius" });
  const orders = new OrderPanes({ workspace, host: HOST, now, hooks: fake, starters: (list) => core.starters(list) });
  const agent = new CollieAgent({ workspace, host: HOST, now, cards: { answer: () => Promise.reject(new Error("no answers here")) }, orders });
  agent.rebuild();
  core.ready();
  return { core, agent, orders };
}

function quiet(): void {
  // The SDK's notes are not checked here.
}

// --- caps and the caller rule ----------------------------------------------------------------------

test("caps per switch state: read only and cards only stay as before; orders add send and starters, only with the cards' rule", async () => {
  assert.deepEqual(AGENT_CAPS, { history: true });
  assert.deepEqual(CARDS_CAPS, { history: true, asks: true });
  assert.deepEqual(ORDERS_CAPS, { history: true, asks: true, send: true, starters: true });
  const readOnly = openOptions("/run/x.sock", quiet);
  assert.deepEqual(readOnly.caps, AGENT_CAPS);
  assert.equal(readOnly.callerCheck, undefined, "read only keeps the SDK's descendant check and declares no act");
  assert.deepEqual(openOptions("/run/x.sock", quiet, { units: ["collie.service"] }).caps, CARDS_CAPS);
  const files = new Map<number, string>([
    [10, "0::/user.slice/user-1000.slice/user@1000.service/collie.service\n"],
    [11, "0::/user.slice/user-1000.slice/user@1000.service/other.service\n"],
  ]);
  const rule: CardsRule = { units: ["collie.service"], isOrders: true, uid: 1000, readCgroup: (pid) => files.get(pid) ?? "" };
  const withOrders = openOptions("/run/x.sock", quiet, rule);
  assert.deepEqual(withOrders.caps, ORDERS_CAPS);
  const check = withOrders.callerCheck;
  // Orders use darius's own rule, never the SDK default.
  if (check === undefined || check === "descendant" || check === "off") assert.fail(`the caller check is ${String(check)}`);
  assert.equal(await check({ pid: 10, relation: "other" }), true, "a process directly in a cards unit");
  assert.equal(await check({ pid: 11, relation: "other" }), false, "another unit");
  assert.equal(await check({ pid: 10, relation: "descendant" }), false);
  for (const [cards, expected] of [
    [undefined, ["history"]],
    [{ units: ["collie.service"] }, ["asks", "history"]],
    [{ units: ["collie.service"], isOrders: true }, ["asks", "history", "send", "starters"]],
  ] as const) {
    const core = newCore(quiet, cards);
    const caps = named<{ [key: string]: boolean }>((await wire(core, "/hello")).body.caps);
    assert.deepEqual(Object.keys(caps).filter((key) => caps[key] === true).toSorted(), [...expected]);
  }
});

test("the caller rule guards send and starter: a refused caller starts no draft and passes on no text", async () => {
  freshStore();
  const fake = new FakeOrders();
  fake.seed({ order: "o-20261130-aaaa" });
  const { core } = show(fake);
  const refuse = (): void => {
    throw new HttpError(403, "caller-refused");
  };
  const started = await wire(core, `/starter/${starterIdOf(PROJECT)}`, { requestId: ulid() }, refuse);
  assert.equal(started.status, 403);
  assert.equal((await snapshot(core)).panes.length, 1, "no draft pane");
  const id = orderPaneId("o-20261130-aaaa");
  const row = await pane(core, id);
  const sent = await wire(core, `/pane/${id}/send`, { requestId: ulid(), text: "go on", turnId: row?.turnId ?? "" }, refuse);
  assert.equal(sent.status, 403);
  assert.deepEqual(fake.continues, []);
});

// --- starters, drafts, talking ----------------------------------------------------------------------

test("a starter per home project makes a draft; its first send adds an order and the draft becomes that order's pane", async () => {
  freshStore();
  const fake = new FakeOrders();
  const { core, orders } = show(fake);
  const { starters } = await snapshot(core);
  assert.deepEqual(starters, [{ id: starterIdOf(PROJECT), label: `New order: ${PROJECT}` }]);
  const started = await wire(core, `/starter/${starterIdOf(PROJECT)}`, { requestId: ulid() });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  const draft = String(started.body.paneId);
  const row = await pane(core, draft);
  assert.equal(row?.state, "idle");
  assert.equal(row?.title, `New order: ${PROJECT}`);
  assert.deepEqual(await items(core, draft), [{ id: "draft-hint", kind: "notice", text: draftHint(PROJECT) }]);
  const requestId = ulid();
  const reply = await send(core, draft, "Fix the footer\nIt overlaps on phones.", requestId);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  await until("the order", () => fake.adds.length === 1);
  assert.deepEqual(fake.adds[0], { project: PROJECT, text: "Fix the footer\nIt overlaps on phones.", who: PHONE_WHO, key: requestId });
  await until("the pane follows the order", async () => (await pane(core, draft))?.state === "working" && (await pane(core, draft))?.subtitle !== "sending");
  orders.poll();
  orders.discover();
  assert.deepEqual(orders.paneIds(), [draft], "the order keeps the draft's pane: no second pane");
  const said = (await items(core, draft)).filter((item) => item.kind === "user");
  assert.equal(said.length, 1);
  assert.equal(said[0]?.requestId, requestId);
});

test("a draft with no text closes after 60 minutes; a refusal of add is a notice and the draft stays", async () => {
  freshStore();
  const fake = new FakeOrders();
  const { core, orders } = show(fake);
  const draft = String((await wire(core, `/starter/${starterIdOf(PROJECT)}`, { requestId: ulid() })).body.paneId);
  fake.refuseNext = "at most 20 orders per day; try again tomorrow";
  assert.equal((await send(core, draft, "Do it")).status, 200);
  await until("the notice", async () => (await items(core, draft)).some((item) => item.kind === "notice" && item.text === "at most 20 orders per day; try again tomorrow"));
  await until("idle again", async () => (await pane(core, draft))?.state === "idle");
  assert.deepEqual(orders.paneIds(), [draft]);
  clock += DRAFT_MS + 1;
  orders.poll();
  assert.equal(await pane(core, draft), undefined);
  clock -= DRAFT_MS + 1;
});

test("a send on an idle order continues it; on a running one it is refused; the same requestId is a replay", async () => {
  freshStore();
  const fake = new FakeOrders();
  fake.seed({ order: "o-20261130-bbbb", commits: [{ run: "r1", sha: "abc" }] });
  const { core, orders } = show(fake);
  const id = orderPaneId("o-20261130-bbbb");
  const row = await pane(core, id);
  assert.equal(row?.state, "idle");
  assert.equal(row?.subtitle, "1 commit on darius/order-o-20261130-bbbb");
  assert.equal(row?.sessionId, "o-20261130-bbbb");
  const requestId = ulid();
  const turnId = row?.turnId ?? "";
  const first = await wire(core, `/pane/${id}/send`, { requestId, text: "Now the header", turnId });
  assert.equal(first.status, 200);
  const again = await wire(core, `/pane/${id}/send`, { requestId, text: "Now the header", turnId });
  assert.equal(again.status, 200);
  assert.equal(again.body.replayed, true);
  await until("continued", () => fake.continues.length === 1);
  assert.deepEqual(fake.continues[0], { project: PROJECT, order: "o-20261130-bbbb", text: "Now the header", who: PHONE_WHO, key: requestId });
  await until("queued", async () => (await pane(core, id))?.subtitle === "queued");
  assert.equal(fake.continues.length, 1, "the replay passed on nothing");
  // Running: the pane works, and the SDK refuses the send itself (sendWhenIdleOnly).
  fake.setState("o-20261130-bbbb", "running");
  orders.poll();
  assert.equal((await send(core, id, "and more")).status, 409);
  // Idle on the phone, running in the ledger (between two polls): darius refuses with its sentence.
  fake.setState("o-20261130-bbbb", "idle");
  orders.poll();
  fake.setState("o-20261130-bbbb", "running");
  const refused = await send(core, id, "and more");
  assert.equal(refused.status, 409);
  assert.equal(refused.body.message, STILL_WORKING);
  fake.setState("o-20261130-bbbb", "closed");
  const closed = await send(core, id, "and more");
  assert.equal(closed.status, 409);
  assert.equal(closed.body.message, ORDER_CLOSED);
  assert.equal(fake.continues.length, 1);
  assert.equal(sendRefusal(fake.seed({ order: "o-x", state: "held" })), ANSWER_HOLD);
  assert.equal(sendRefusal(undefined), ORDER_CLOSED);
  assert.equal(sendRefusal(fake.seed({ order: "o-y", state: "failed" })), undefined);
});

test("a refusal of continue is a notice on the pane", async () => {
  freshStore();
  const fake = new FakeOrders();
  fake.seed({ order: "o-20261130-cccc", state: "failed", runs: [{ run: "01RUNFAILED", phase: "closed", outcome: "failed", at: "2026-11-30T11:00:00.000Z" }] });
  const { core } = show(fake);
  const id = orderPaneId("o-20261130-cccc");
  const row = await pane(core, id);
  assert.equal(row?.state, "idle");
  assert.equal(row?.badge?.text, "failed");
  fake.refuseNext = "the order ritual is paused";
  assert.equal((await send(core, id, "try again")).status, 200);
  await until("the notice", async () => (await items(core, id)).some((item) => item.kind === "notice" && item.text === "the order ritual is paused"));
  const shown = await items(core, id);
  assert.deepEqual(shown.find((item) => item.id === "run-01RUNFAILED")?.kind, "notice");
});

test("rebuild lays out the order panes before ready, with texts and ended runs; a closed order leaves at the next discover", async () => {
  freshStore();
  const fake = new FakeOrders();
  const key = ulid();
  fake.seed({
    order: "o-20261130-dddd",
    turns: [
      { text: "Fix the footer", who: PHONE_WHO, at: "2026-11-30T10:00:00.000Z", key },
      { text: "Also the header", who: "alice", at: "2026-11-30T10:30:00.000Z" },
    ],
    runs: [
      { run: "01RUNONE", phase: "closed", outcome: "complete", result: "result: ok | footer fixed", at: "2026-11-30T10:01:00.000Z" },
      { run: "01RUNTWO", phase: "running", at: "2026-11-30T10:31:00.000Z" },
    ],
    state: "running",
  });
  fake.seed({ order: "o-20261120-old1", createdAt: "2026-11-20T10:00:00.000Z" });
  fake.homeHost = HOST;
  const { core, orders } = show(fake);
  const id = orderPaneId("o-20261130-dddd");
  assert.deepEqual(orders.paneIds(), [id], "an order older than 7 days gets no pane");
  const row = await pane(core, id);
  assert.equal(row?.title, "order: Fix the footer");
  assert.equal(row?.state, "working");
  const shown = await items(core, id);
  assert.deepEqual(
    shown.map((item) => [item.kind, item.text, item.requestId]),
    [
      ["user", "Fix the footer", key],
      ["markdown", "result: ok | footer fixed", undefined],
      ["user", "Also the header", undefined],
    ],
  );
  fake.setState("o-20261130-dddd", "closed");
  orders.discover();
  assert.equal(await pane(core, id), undefined);
  // Another host is the home: no starter, no pane.
  fake.homeHost = "host-b";
  fake.seed({ order: "o-20261130-eeee" });
  orders.discover();
  assert.deepEqual((await snapshot(core)).starters, []);
  assert.deepEqual(orders.paneIds(), []);
});

test("the hooks over the real store: no marker gives no [orders]; a missing ritual has no home host", () => {
  freshStore();
  const seen: (string | null)[] = [];
  const hooks = orderHooksFrom(
    {
      ordersConfigOf: (marker) => {
        seen.push(marker === null ? null : marker.project);
        return undefined;
      },
      listOrders: () => [],
    },
    { addOrder: () => Promise.resolve({ refused: "no" }), continueOrder: () => Promise.resolve({ refused: "no" }) },
  );
  assert.equal(hooks.ordersConfigOf(PROJECT), undefined);
  assert.deepEqual(seen, [null]);
  assert.equal(hooks.homeHostOf(PROJECT, "djinn"), null);
  assert.deepEqual(hooks.listOrders(PROJECT), []);
});

// --- the service -------------------------------------------------------------------------------------

interface Opened {
  cards: CardsRule | undefined;
}

function fakeOpen(opened: Opened[]): (socket: string, warn: (line: string) => void, cards?: CardsRule) => Promise<AgentSdk> {
  return (_socket, warn, cards) => {
    opened.push({ cards });
    const core = newCore(warn, cards);
    return Promise.resolve({ address: "test", core, workspace: (id, o) => core.workspace(id, o), starters: (list) => core.starters(list), history: (provider) => core.history(provider), ready: () => core.ready(), close: () => Promise.resolve() });
  };
}

test("service: orders only with the cards active, the switch on and an order core; the rule is the cards' units", async () => {
  freshStore();
  const opened: Opened[] = [];
  let orders: ReturnType<typeof wantedOrders> = { orders: false, why: "the orders switch is not set (off by default)" };
  const cards = { cards: true as const, units: ["collie.service"], ownPush: true };
  const service = startCollieService({ host: HOST, socket: join(RUNTIME, "o.sock"), statusFile: null, isOn: () => true, cards: () => cards, orders: () => orders, orderHooks: new FakeOrders(), canRunRule: () => true, open: fakeOpen(opened), intervals: { switchMs: 20, discoverMs: 1_000_000, pollMs: 1_000_000 }, log: () => undefined });
  try {
    await until("open", () => opened.length === 1);
    assert.deepEqual(opened[0]?.cards, { units: ["collie.service"] }, "cards only: exactly today's rule and caps");
    assert.deepEqual(service.status().orders, { active: false, why: "the orders switch is not set (off by default)" });
    orders = { orders: true };
    await until("reopen with orders", () => opened.length === 2);
    assert.deepEqual(opened[1]?.cards, { units: ["collie.service"], isOrders: true });
    assert.deepEqual(service.status().orders, { active: true });
  } finally {
    await service.stop();
  }
  const noCore: Opened[] = [];
  const withoutCore = startCollieService({ host: HOST, socket: join(RUNTIME, "p.sock"), statusFile: null, isOn: () => true, cards: () => cards, orders: () => ({ orders: true }), orderHooks: null, canRunRule: () => true, open: fakeOpen(noCore), intervals: { switchMs: 1_000_000 }, log: () => undefined });
  try {
    await until("open", () => noCore.length === 1);
    assert.deepEqual(noCore[0]?.cards, { units: ["collie.service"] });
    assert.equal(withoutCore.status().orders?.active, false);
  } finally {
    await withoutCore.stop();
  }
  const onNode: Opened[] = [];
  const node = startCollieService({ host: HOST, socket: join(RUNTIME, "q.sock"), statusFile: null, isOn: () => true, cards: () => cards, orders: () => ({ orders: true }), orderHooks: new FakeOrders(), canRunRule: () => false, open: fakeOpen(onNode), intervals: { switchMs: 1_000_000 }, log: () => undefined });
  try {
    await until("open", () => onNode.length === 1);
    assert.equal(onNode[0]?.cards, undefined, "no rule: read only, no send, no starters");
    assert.match(node.status().orders?.why ?? "", /orders need question cards, and the caller rule needs Bun on Linux/u);
  } finally {
    await node.stop();
  }
});

// --- the switch and its CLI ------------------------------------------------------------------------

function line(type: string, fields: { [key: string]: JsonValue }, at: string): LedgerLine {
  return { v: 1, id: ulid(), at, host: HOST, who: "test", project: GLOBAL_PROJECT, type, ...fields };
}

test("orders switch: off by default, needs the cards wanted; a host's own line beats the line for all hosts", () => {
  const agentOn = collieAgentView([line("collie.agent", { target: HOST, value: "on" }, "2026-11-30T09:00:00.000Z")]);
  const cardsOn = collieCardsView([line("collie.cards", { target: HOST, value: "on", units: ["collie.service"] }, "2026-11-30T09:01:00.000Z")]);
  const none = collieOrdersView([]);
  assert.deepEqual(wantedOrders({ agent: agentOn, cards: cardsOn, orders: none, host: HOST }), { orders: false, why: "the orders switch is not set (off by default)" });
  const on = collieOrdersView([line(COLLIE_ORDERS, { target: ALL_HOSTS, value: "on" }, "2026-11-30T09:02:00.000Z"), line(COLLIE_ORDERS, { target: "host-b", value: "off" }, "2026-11-30T09:03:00.000Z")]);
  assert.deepEqual(wantedOrders({ agent: agentOn, cards: cardsOn, orders: on, host: HOST }), { orders: true });
  assert.deepEqual(wantedOrders({ agent: agentOn, cards: cardsOn, orders: on, host: "host-b" }), { orders: false, why: "the orders switch is off for this host" });
  const noCards = wantedOrders({ agent: agentOn, cards: collieCardsView([]), orders: on, host: HOST });
  assert.match(noCards.orders ? "" : noCards.why, /^orders need question cards, and the cards switch is not set/u);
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

function ordersLines(): LedgerLine[] {
  return readLedger(openProject(GLOBAL_PROJECT, { create: true })).filter((entry) => entry.type === COLLIE_ORDERS);
}

test("collie orders CLI: on refuses without cards for the target; writes the line; usage errors exit 2; a run is refused; status says why", async () => {
  freshStore();
  assert.equal((await cli(collieCommand, ["orders"])).code, 2);
  assert.equal((await cli(collieCommand, ["orders", "maybe"])).code, 2);
  assert.equal((await cli(collieCommand, ["orders", "on", "--target"])).code, 2);
  assert.equal((await cli(collieCommand, ["orders", "on", "--project", "p"])).code, 2);
  const refused = await cli(collieCommand, ["orders", "on"]);
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /orders need question cards, and they are off for host host-a/u);
  assert.deepEqual(ordersLines(), []);
  setCollieCards({ target: HOST, value: "on", units: ["collie.service"] });
  assert.equal((await cli(collieCommand, ["orders", "on", "--target", "host-b"])).code, 1, "host-b has no cards");
  const on = await cli(collieCommand, ["orders", "on", "--json"]);
  assert.equal(on.code, 0, on.stdout);
  assert.equal((await cli(collieCommand, ["orders", "off", "--target", ALL_HOSTS])).code, 0);
  assert.equal((await cli(collieCommand, ["orders", "unset"])).code, 0);
  assert.deepEqual(ordersLines().map((entry) => [entry.target, entry.value]), [
    [HOST, "on"],
    [ALL_HOSTS, "off"],
    [HOST, null],
  ]);
  process.env.DARIUS_RUN = "01INSIDE";
  try {
    const inside = await cli(collieCommand, ["orders", "off"]);
    assert.equal(inside.code, 1);
    assert.match(inside.stdout, /darius collie orders is for a person/u);
  } finally {
    delete process.env.DARIUS_RUN;
  }
  assert.equal(ordersLines().length, 3);
  setCollieAgent({ target: HOST, value: "on" });
  assert.equal((await cli(collieCommand, ["orders", "on"])).code, 0);
  const status = named<{ orders: { value: string; active: boolean; why: string } }>(JSON.parse((await cli(collieCommand, ["status", "--json"])).stdout));
  assert.deepEqual([status.orders.value, status.orders.active, status.orders.why], ["on", false, "the web service does not serve the socket"]);
  assert.match((await cli(collieCommand, ["status"])).stdout, /orders: on, not active: the web service does not serve the socket/u);
  const all = readLedger(openProject(GLOBAL_PROJECT));
  const views = { agent: collieAgentView(all), cards: collieCardsView(all), orders: collieOrdersView(all), host: HOST };
  const served = { served: true as const, hostName: "darius", ready: true, panes: 0 };
  assert.equal(ordersStatus({ ...views, probe: { ...served, send: true }, note: null }).active, true);
  assert.equal(ordersStatus({ ...views, probe: { ...served, send: false }, note: { state: "serving", at: "", pid: 1, orders: { active: false, why: "this build has no order core" } } }).why, "this build has no order core");
});

test("the gate denies every darius collie orders write form", () => {
  for (const command of ["darius collie orders on", "darius collie orders off --target host-b", "darius collie --json orders unset", "bash -c 'darius collie orders on'"]) {
    assert.equal(changesCollie(command), true, command);
  }
});
