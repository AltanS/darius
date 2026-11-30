/**
 * The Collie agent inside the web service (0.149.0, docs/collie.md): `darius serve` starts it through
 * src/collie/launcher.ts, which loads this module (and so the SDK) only when the switch is on, and stops it when
 * it shuts down.
 *
 * The service reads the switch (src/collie/switch.ts) at start and every SWITCH_MS, so `darius collie on`
 * takes effect without a restart. When it is on for this host the service opens the SDK on the private socket,
 * shows the runs (src/collie/agent.ts) and calls `ready()` once every pane is there. When it turns off, it
 * closes the socket. A failure to open (a folder with the wrong mode, a path that is too long, an SDK error) is
 * caught: one journal line per new message, a note in the runtime dir for `darius collie status` and
 * `darius doctor`, and a new try at the next switch read. The web service works as before.
 *
 * The agent must never slow the service: runs are discovered at most every DISCOVER_MS and the files of open
 * panes read at most every POLL_MS, from the ledger cache the web service already keeps (`readLedgerShared`),
 * and a tick that throws is caught. The timers do not keep the process alive.
 *
 * QUESTION CARDS (0.152.0): the service reads the cards switch with the agent switch. Cards are active only when
 * the agent is on, the cards switch is on with a unit, and the SDK takes the caller rule at start (Bun on Linux):
 * then the caps are `{ history, asks }` and the caller rule allows only the named units. Otherwise the agent runs
 * read only as in 0.149.0, with `{ history }` and the SDK's default descendant check, and the note says why. A
 * change of the switches that changes the caps or the rule closes the SDK and opens it again.
 *
 * ORDERS (0.155.0): the service reads the orders switch with the other two. Orders are active only when the cards
 * are active (the same caller rule, with the cards' units, guards every act), the orders switch is on, and this
 * build has an order core: then the caps are ORDERS_CAPS (`history`, `asks`, `send`, `starters`) and the agent lays
 * out the order panes and the starters (src/collie/order-panes.ts). Otherwise the caps are exactly the cards' or the
 * read-only ones, and the note says why orders are off.
 */

import { hostId } from "../core/ledger.ts";
import { errorMessage, isBun } from "../runtime.ts";
import { answerHeldRun } from "../runner/answer-held.ts";
import { heldAnswerDeps } from "../web/action-api.ts";
import { CollieAgent, type AgentOptions, type CardHooks } from "./agent.ts";
import { historyProvider } from "./history.ts";
import { defaultOrderHooks, NO_ORDER_CORE, type OrderHooks } from "./order-hooks.ts";
import { OrderPanes } from "./order-panes.ts";
import { canRunCallerRule, openAgentSdk, WORKSPACE_ID, type AgentSdk, type CardsRule } from "./sdk.ts";
import { collieSocketPath, collieStatusPath } from "./socket-path.ts";
import { writeNote, type CardsNote, type StatusNote } from "./status-note.ts";
import { chooseCollie, readCollieAgent, readCollieCards, readCollieOrders, wantedCards, wantedOrders, type CardsWanted, type OrdersWanted } from "./switch.ts";

/** How often the switch is read again, in milliseconds. */
export const SWITCH_MS = 60_000;
/** How often new runs are looked for. */
export const DISCOVER_MS = 10_000;
/** How often the files of open panes are read. */
export const POLL_MS = 2_000;

/** What the service is doing now: the note it leaves in the runtime dir. */
export type ServiceStatus = StatusNote;

export interface CollieService {
  stop(): Promise<void>;
  /** What the service is doing now. */
  status(): ServiceStatus;
}

export interface ServiceOptions {
  host?: string;
  socket?: string | undefined;
  now?: () => number;
  /** Whether the agent is on for this host; default: the switch in the `_global` ledger. */
  isOn?: () => boolean;
  /** What the switches ask for cards; default: the `collie.agent` and `collie.cards` lines in the `_global` ledger. */
  cards?: () => CardsWanted;
  /** Whether this runtime can run the caller rule; default: Bun on Linux. */
  canRunRule?: () => boolean;
  /** What the switches ask for orders; default: the three switch lines in the `_global` ledger. */
  orders?: () => OrdersWanted;
  /** The order core's reads and acts; default: the core of this build (src/collie/order-hooks.ts). `null`: none. */
  orderHooks?: OrderHooks | null;
  /** The shared answer path for a card's answer; default: src/runner/answer-held.ts with the web app's processes. */
  answer?: CardHooks["answer"];
  /** Opens the SDK; default: the vendored SDK on the socket. A test passes a core without a socket. With `cards`, it declares asks and the caller rule. */
  open?: (socket: string, warn: (line: string) => void, cards?: CardsRule) => Promise<AgentSdk>;
  log?: (line: string) => void;
  /** Where the status note goes; default: the runtime dir. `null`: nowhere. */
  statusFile?: string | null;
  intervals?: { switchMs?: number; discoverMs?: number; pollMs?: number };
}

interface Running {
  sdk: AgentSdk;
  agent: CollieAgent;
  timers: ReturnType<typeof setInterval>[];
  /** What the switches asked for when it opened: a change opens the SDK again. */
  key: string;
}

/** The part of the cards wish that changes the SDK: on with these units, or off. */
function cardsKey(wanted: CardsWanted): string {
  return wanted.cards ? JSON.stringify(wanted.units.toSorted()) : "off";
}

/** What opens the SDK: the cards' wish, and whether orders ride on it (wanted and an order core here), or why not. */
interface Wish {
  cards: CardsWanted;
  orders: { on: true } | { on: false; why: string };
}

/** The part of the wish that changes the SDK: the cards' units, and orders on or off. */
function wishKey(wish: Wish): string {
  return `${cardsKey(wish.cards)}|${wish.orders.on ? "orders" : "-"}`;
}

/** True when the SDK refused the caller rule itself: its error names `callerCheck`. */
function isRuleRefusal(cause: unknown): boolean {
  return errorMessage(cause).includes("callerCheck");
}

export function startCollieService(options: ServiceOptions = {}): CollieService {
  const host = options.host ?? hostId();
  const now = options.now ?? ((): number => Date.now());
  const log = options.log ?? ((line: string): void => console.error(line));
  const isOn = options.isOn ?? ((): boolean => chooseCollie(readCollieAgent(), host).value === "on");
  const open = options.open ?? openAgentSdk;
  const cardsOf = options.cards ?? ((): CardsWanted => wantedCards({ agent: readCollieAgent(), cards: readCollieCards(), host }));
  const canRunRule = options.canRunRule ?? ((): boolean => canRunCallerRule({ isBun, platform: process.platform }));
  const ordersOf = options.orders ?? ((): OrdersWanted => wantedOrders({ agent: readCollieAgent(), cards: readCollieCards(), orders: readCollieOrders(), host }));
  const orderHooks = options.orderHooks === undefined ? defaultOrderHooks() : (options.orderHooks ?? undefined);
  const answer = options.answer ?? ((request): ReturnType<CardHooks["answer"]> => answerHeldRun(request, heldAnswerDeps()));
  const statusFile = options.statusFile === undefined ? collieStatusPath() : options.statusFile;
  let status: ServiceStatus = { state: "off", at: new Date(now()).toISOString(), pid: process.pid };
  let running: Running | undefined;
  let isOpening = false;
  let isStopped = false;
  const logged = new Set<string>();

  const note = (next: Omit<ServiceStatus, "at" | "pid">): void => {
    status = { ...next, at: new Date(now()).toISOString(), pid: process.pid };
    if (statusFile === null || statusFile === undefined) return;
    // Another web service that serves keeps its note (src/collie/status-note.ts).
    writeNote(statusFile, status);
  };

  /** One journal line per new message: a tick that fails every 2 s must not fill the journal. */
  const logOnce = (line: string): void => {
    if (logged.has(line)) return;
    logged.add(line);
    if (logged.size > 50) logged.clear();
    log(line);
  };

  const guard = (what: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      logOnce(`darius collie: ${what}: ${errorMessage(cause)}`);
    }
  };

  const close = async (): Promise<void> => {
    const current = running;
    running = undefined;
    if (current === undefined) return;
    for (const timer of current.timers) clearInterval(timer);
    try {
      await current.sdk.close();
    } catch (cause) {
      logOnce(`darius collie: closing the socket: ${errorMessage(cause)}`);
    }
  };

  /**
   * Opens the SDK with cards when they are wanted and the runtime and the SDK take the rule, and with orders on top
   * when they are wanted too; else read only, with why. Orders never open without the cards' rule.
   */
  const openFor = async (socket: string, wish: Wish): Promise<{ sdk: AgentSdk; cards: CardsNote; orders: CardsNote }> => {
    const warn = (line: string): void => logOnce(line);
    const { cards: wanted } = wish;
    const ordersOff = (why: string): CardsNote => ({ active: false, why: wish.orders.on ? `orders need question cards, and ${why}` : wish.orders.why });
    if (!wanted.cards) return { sdk: await open(socket, warn), cards: { active: false, why: wanted.why }, orders: ordersOff(wanted.why) };
    if (!canRunRule()) {
      const why = `the caller rule needs Bun on Linux, and this web service runs on ${isBun ? "Bun" : "Node"} on ${process.platform}`;
      return { sdk: await open(socket, warn), cards: { active: false, why }, orders: ordersOff(why) };
    }
    const rule: CardsRule = wish.orders.on ? { units: wanted.units, isOrders: true } : { units: wanted.units };
    try {
      return { sdk: await open(socket, warn, rule), cards: { active: true }, orders: wish.orders.on ? { active: true } : { active: false, why: wish.orders.why } };
    } catch (cause) {
      if (!isRuleRefusal(cause)) throw cause;
      const why = `the SDK refused the caller rule: ${errorMessage(cause)}`;
      return { sdk: await open(socket, warn), cards: { active: false, why }, orders: ordersOff(why) };
    }
  };

  const start = async (wish: Wish): Promise<void> => {
    const wanted = wish.cards;
    const socket = options.socket ?? collieSocketPath();
    if (socket === undefined) {
      note({ state: "error", error: "XDG_RUNTIME_DIR is not set to an absolute path, so there is no place for the socket" });
      logOnce(`darius collie: ${status.error ?? ""}`);
      return;
    }
    isOpening = true;
    let sdk: AgentSdk | undefined;
    try {
      const opened = await openFor(socket, wish);
      const current = opened.sdk;
      sdk = current;
      current.history(historyProvider({ host, now }));
      const workspace = current.workspace(WORKSPACE_ID, { title: "darius" });
      const orders = opened.orders.active && orderHooks !== undefined ? new OrderPanes({ workspace, host, now, log: logOnce, hooks: orderHooks, starters: (list) => current.starters(list) }) : undefined;
      const agentOptions: AgentOptions = { workspace, host, now, log: logOnce };
      if (opened.cards.active) agentOptions.cards = { answer };
      if (orders !== undefined) agentOptions.orders = orders;
      const agent = new CollieAgent(agentOptions);
      if (!opened.cards.active && wanted.cards) logOnce(`darius collie: question cards are off: ${opened.cards.why ?? ""}`);
      guard("showing the runs", () => agent.rebuild());
      sdk.ready();
      const intervals = options.intervals ?? {};
      const timers = [
        setInterval(() => guard("looking for runs", () => agent.discover()), intervals.discoverMs ?? DISCOVER_MS),
        setInterval(() => guard("reading the runs", () => agent.poll()), intervals.pollMs ?? POLL_MS),
      ];
      for (const timer of timers) timer.unref();
      running = { sdk, agent, timers, key: wishKey(wish) };
      note({ state: "serving", socket, cards: opened.cards, orders: opened.orders });
      if (isStopped) await close();
    } catch (cause) {
      // The socket was opened and something after it failed: close it, or the next try cannot listen.
      if (sdk !== undefined) {
        try {
          await sdk.close();
        } catch (closing) {
          logOnce(`darius collie: closing the socket: ${errorMessage(closing)}`);
        }
      }
      note({ state: "error", error: errorMessage(cause), socket });
      logOnce(`darius collie: the agent did not open at ${socket}: ${errorMessage(cause)}; the web app works as before`);
    } finally {
      isOpening = false;
    }
  };

  const evaluate = async (): Promise<void> => {
    if (isStopped || isOpening) return;
    let isWanted = false;
    try {
      isWanted = isOn();
    } catch (cause) {
      logOnce(`darius collie: cannot read the switch: ${errorMessage(cause)}`);
    }
    let cards: CardsWanted = { cards: false, why: "the cards switch could not be read" };
    try {
      cards = cardsOf();
    } catch (cause) {
      logOnce(`darius collie: cannot read the cards switch: ${errorMessage(cause)}`);
    }
    let orders: OrdersWanted = { orders: false, why: "the orders switch could not be read" };
    try {
      orders = ordersOf();
    } catch (cause) {
      logOnce(`darius collie: cannot read the orders switch: ${errorMessage(cause)}`);
    }
    const wish: Wish = { cards, orders: !orders.orders ? { on: false, why: orders.why } : orderHooks === undefined ? { on: false, why: NO_ORDER_CORE } : { on: true } };
    // A change of the caps or the caller rule: close, then open again with the new ones.
    if (isWanted && running !== undefined && running.key !== wishKey(wish)) await close();
    if (isWanted && running === undefined) await start(wish);
    if (!isWanted && running !== undefined) {
      await close();
      note({ state: "off" });
    }
    if (!isWanted && running === undefined && status.state === "error") note({ state: "off" });
  };

  void evaluate().catch((cause: unknown) => logOnce(`darius collie: ${errorMessage(cause)}`));
  const switchTimer = setInterval(() => void evaluate().catch((cause: unknown) => logOnce(`darius collie: ${errorMessage(cause)}`)), options.intervals?.switchMs ?? SWITCH_MS);
  switchTimer.unref();

  return {
    status: () => status,
    async stop(): Promise<void> {
      isStopped = true;
      clearInterval(switchTimer);
      await close();
      note({ state: "off" });
    },
  };
}
