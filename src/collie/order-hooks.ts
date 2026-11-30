/**
 * What the Collie agent needs of orders (0.155.0, docs/collie.md, "Orders"): the reads and the two acts, injected as
 * one hooks object, in the pattern of `CardHooks` (src/collie/agent.ts). The agent never imports the order core; a
 * test passes fakes.
 *
 * MERGE SEAM. The order core (`src/core/orders.ts`, the pure reads, and `src/runner/orders.ts`, the acts) is built in
 * parallel with this file. Until it is in this tree, the types below are a copy of exactly its interface, and
 * `defaultOrderHooks()` has no core to wire, so the service says the orders are not active and why. At the merge the
 * copied types become re-exports of the core's, and `defaultOrderHooks()` returns
 * `orderHooksFrom({ ordersConfigOf, listOrders }, { addOrder, continueOrder })`.
 */

import { readLedgerShared } from "../core/ledger.ts";
import type { Marker } from "../core/marker.ts";
import type { LedgerLine, Ritual } from "../core/model.ts";
import { openProject, type Project } from "../core/store.ts";
import { projectWorkdir, ritualHost } from "../core/workdir.ts";

// --- a copy of the order core's interface (src/core/orders.ts, src/runner/orders.ts) ------------

export type OrderState = "queued" | "running" | "held" | "idle" | "failed" | "closed";
export interface OrderTurn {
  text: string;
  who: string;
  at: string;
  key?: string;
}
export interface OrderRun {
  run: string;
  phase: "running" | "held" | "closed";
  outcome?: string;
  result?: string;
  at: string;
}
export interface OrderView {
  project: string;
  order: string;
  title: string;
  state: OrderState;
  branch: string;
  worktree: string;
  ritual: string;
  createdAt: string;
  turns: OrderTurn[];
  runs: OrderRun[];
  commits: { run: string; sha: string }[];
}
export interface OrdersConfig {
  ritual: string;
  base?: string;
  perDay: number;
}
export type OrderAct = { order: string; state: OrderState; replayed?: true } | { refused: string };

/** The pure reads of the order core, with its signatures. */
export interface OrderCore {
  ordersConfigOf(marker: Marker | null): OrdersConfig | undefined;
  listOrders(project: Project, ledger: readonly LedgerLine[], o?: { includeClosed?: boolean }): OrderView[];
}

/** A request of `order add`, as the core takes it. */
export interface AddOrderRequest {
  project: string;
  text: string;
  who: string;
  key?: string;
  isWait?: boolean;
}

/** A request of `order continue`, as the core takes it. */
export interface ContinueOrderRequest {
  project: string;
  order: string;
  text: string;
  who: string;
  key?: string;
  isWait?: boolean;
}

/** The acts of the order core, with its signatures. */
export interface OrderActs {
  addOrder(req: AddOrderRequest): Promise<OrderAct>;
  continueOrder(req: ContinueOrderRequest): Promise<OrderAct>;
}

// --- what the agent takes ------------------------------------------------------------------------

/** What the agent needs, by project name: each read is a cached ledger read, as the run panes do. */
export interface OrderHooks extends OrderActs {
  /** The project's `[orders]` table, from its checkout's marker on this host; undefined without one. */
  ordersConfigOf(project: string): OrdersConfig | undefined;
  /** The home host of the project's ritual `ritual` (pinned, else where its checkout is linked); null when none is known. */
  homeHostOf(project: string, ritual: string): string | null;
  /** The project's open orders. */
  listOrders(project: string): readonly OrderView[];
}

/** The hooks over the real order core: the marker of the checkout, the ritual's home host and the shared ledger. */
export function orderHooksFrom(core: OrderCore, acts: OrderActs): OrderHooks {
  // A changed ledger is a new array (readLedgerShared), so the orders derived from one are kept on it.
  const derived = new WeakMap<readonly LedgerLine[], readonly OrderView[]>();
  return {
    ordersConfigOf(project) {
      const opened = openProject(project);
      const where = projectWorkdir(opened, readLedgerShared(opened));
      return core.ordersConfigOf("dir" in where ? where.marker : null);
    },
    homeHostOf(project, ritual) {
      const opened = openProject(project);
      const doc = opened.readItem<Ritual>("ritual", ritual);
      if (doc === null) return null;
      return ritualHost(opened, readLedgerShared(opened), doc)?.host ?? null;
    },
    listOrders(project) {
      const opened = openProject(project);
      const ledger = readLedgerShared(opened);
      const known = derived.get(ledger);
      if (known !== undefined) return known;
      const orders = core.listOrders(opened, ledger);
      derived.set(ledger, orders);
      return orders;
    },
    addOrder: (req) => acts.addOrder(req),
    continueOrder: (req) => acts.continueOrder(req),
  };
}

/** The order core of this build, or undefined while it is not in this tree (see MERGE SEAM above). */
export function defaultOrderHooks(): OrderHooks | undefined {
  return undefined;
}

/** Why the orders are off when this build has no order core. */
export const NO_ORDER_CORE = "this build has no order core";
