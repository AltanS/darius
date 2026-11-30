/**
 * Orders (0.155.0, docs/concept.md, "Orders"): a job the operator gives the
 * djinn of one workspace. An order has an id, a branch, a git worktree, the
 * operator's texts (turns) and a history of runs. This file holds the pure
 * reads: the `[orders]` config of the marker and the order views, derived
 * from the project's own ledger. The acts (add, continue, work, done,
 * cancel) are in src/runner/orders.ts.
 *
 * Ledger lines:
 *
 *   order.created   { order, title, text, ritual, branch, base, base_sha, worktree, key?, who }
 *   order.said      { order, text, key?, who }        one per `order continue`
 *   run.started     { ..., order }                    a run of the order
 *   order.committed { order, run, sha, files }        darius committed the run's changes
 *   order.closed    { order, why: "done" | "cancelled", who }
 *
 * `base_sha` and `sha` are git commit ids (40 hex), never store blobs: sync
 * takes only a 64-hex value of a `_sha` key for a blob reference.
 *
 * The state follows from the lines: `closed` once closed; `running` or
 * `held` while the newest run is; `queued` while a turn came after the
 * newest run started (a text waits for a run); else `idle` when the newest
 * run ended complete (the djinn waits for the operator) or `failed`.
 */

import { getBlobText, itemRef, type Project } from "./store.ts";
import type { Marker } from "./marker.ts";
import { parseResult } from "./result.ts";
import type { JsonValue, LedgerLine } from "./model.ts";

export type OrderState = "queued" | "running" | "held" | "idle" | "failed" | "closed";
export interface OrderTurn { text: string; who: string; at: string; key?: string }
export interface OrderRun { run: string; phase: "running" | "held" | "closed"; outcome?: string; result?: string; at: string }
export interface OrderView {
  project: string; order: string; title: string; state: OrderState; branch: string; worktree: string;
  ritual: string; createdAt: string; turns: OrderTurn[]; runs: OrderRun[]; commits: { run: string; sha: string }[];
}
export interface OrdersConfig { ritual: string; base?: string; perDay: number }

export const ORDER_CREATED = "order.created";
export const ORDER_SAID = "order.said";
export const ORDER_COMMITTED = "order.committed";
export const ORDER_CLOSED = "order.closed";

/** An order id: `o-<YYYYMMDD>-<4 lowercase base36>`. */
export const ORDER_ID = /^o-\d{8}-[0-9a-z]{4}$/u;
/** The longest title, in characters: the first line of the first text, clipped. */
export const ORDER_TITLE_MAX = 80;

/** The `[orders]` table of the checkout's marker, or undefined when orders are off there. */
export function ordersConfigOf(marker: Marker | null): OrdersConfig | undefined {
  const orders = marker?.orders;
  if (orders === undefined) return undefined;
  const config: OrdersConfig = { ritual: orders.ritual, perDay: orders.perDay };
  if (orders.base !== undefined) config.base = orders.base;
  return config;
}

/** The title of an order: the first non-empty line of its first text, clipped to ORDER_TITLE_MAX characters. */
export function orderTitle(text: string): string {
  const first = text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";
  const chars = [...first];
  return chars.length <= ORDER_TITLE_MAX ? first : `${chars.slice(0, ORDER_TITLE_MAX - 1).join("")}…`;
}

/** The branch darius makes for an order. */
export function orderBranch(order: string): string {
  return `darius/order-${order}`;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** One order as the lines built it, with the ledger position of its newest turn and run. */
interface Building {
  view: OrderView;
  /** Position in the ledger of the newest turn, and of the newest `run.started` of the order. */
  lastTurn: number;
  lastRun: number;
  /** The ledger position of each turn, in the order of `view.turns`. */
  turnAt: number[];
  closed: boolean;
}

function turnOf(line: LedgerLine): OrderTurn | undefined {
  if (!isText(line.text)) return undefined;
  const turn: OrderTurn = { text: line.text, who: line.who, at: line.at };
  if (isText(line.key)) turn.key = line.key;
  return turn;
}

function startOrder(project: Project, line: LedgerLine, order: string, index: number): Building | undefined {
  const turn = turnOf(line);
  if (turn === undefined) return undefined;
  const view: OrderView = {
    project: project.name,
    order,
    title: isText(line.title) ? line.title : orderTitle(turn.text),
    state: "queued",
    branch: isText(line.branch) ? line.branch : orderBranch(order),
    worktree: isText(line.worktree) ? line.worktree : "",
    ritual: isText(line.ritual) ? line.ritual : "",
    createdAt: line.at,
    turns: [turn],
    runs: [],
    commits: [],
  };
  return { view, lastTurn: index, lastRun: -1, turnAt: [index], closed: false };
}

/** The summary of a run's result block, from its blob: the line that says what the djinn did and what is open. */
function resultText(project: Project, completed: LedgerLine | undefined): string | undefined {
  if (completed === undefined) return undefined;
  const sha = completed.result_sha;
  const blob = isText(sha) ? getBlobText(project, sha) : null;
  const parsed = blob === null ? undefined : parseResult(blob);
  if (parsed !== undefined && "result" in parsed && parsed.result.summary !== "") return parsed.result.summary;
  return isText(completed.handoff) ? completed.handoff : undefined;
}

/** Phase and outcome of each order run, from the run lines that follow its `run.started`. */
function settleRuns(project: Project, ledger: readonly LedgerLine[], byRun: ReadonlyMap<string, OrderRun>): void {
  const completed = new Map<string, LedgerLine>();
  for (const line of ledger) {
    if (!isText(line.run)) continue;
    const run = byRun.get(line.run);
    if (run === undefined) continue;
    if (line.type === "run.held") run.phase = "held";
    if (line.type === "run.resumed") run.phase = "running";
    if (line.type === "run.completed") {
      run.phase = "closed";
      if (isText(line.outcome)) run.outcome = line.outcome;
      completed.set(line.run, line);
    }
  }
  for (const [id, run] of byRun) {
    const result = resultText(project, completed.get(id));
    if (result !== undefined) run.result = result;
  }
}

function stateOf(building: Building): OrderState {
  if (building.closed) return "closed";
  const newest = building.view.runs.at(-1);
  if (newest?.phase === "running") return "running";
  if (newest?.phase === "held") return "held";
  if (newest === undefined || building.lastTurn > building.lastRun) return "queued";
  return newest.outcome === "complete" ? "idle" : "failed";
}

/** Every order of the project, oldest first. */
function buildOrders(project: Project, ledger: readonly LedgerLine[]): Map<string, Building> {
  const orders = new Map<string, Building>();
  const byRun = new Map<string, OrderRun>();
  for (const [index, line] of ledger.entries()) {
    const id = line.order;
    if (!isText(id)) continue;
    if (line.type === ORDER_CREATED) {
      const started = orders.has(id) ? undefined : startOrder(project, line, id, index);
      if (started !== undefined) orders.set(id, started);
      continue;
    }
    const building = orders.get(id);
    if (building === undefined) continue;
    if (line.type === ORDER_SAID) {
      const turn = turnOf(line);
      if (turn === undefined) continue;
      building.view.turns.push(turn);
      building.turnAt.push(index);
      building.lastTurn = index;
    }
    if (line.type === "run.started" && isText(line.run) && !byRun.has(line.run)) {
      const run: OrderRun = { run: line.run, phase: "running", at: line.at };
      building.view.runs.push(run);
      byRun.set(line.run, run);
      building.lastRun = index;
    }
    if (line.type === ORDER_COMMITTED && isText(line.run) && isText(line.sha)) building.view.commits.push({ run: line.run, sha: line.sha });
    if (line.type === ORDER_CLOSED) building.closed = true;
  }
  settleRuns(project, ledger, byRun);
  for (const building of orders.values()) building.view.state = stateOf(building);
  return orders;
}

/** The orders of the project, oldest first; closed ones only with `includeClosed`. */
export function listOrders(project: Project, ledger: readonly LedgerLine[], o?: { includeClosed?: boolean }): OrderView[] {
  const views = [...buildOrders(project, ledger).values()].map((building) => building.view);
  return o?.includeClosed === true ? views : views.filter((view) => view.state !== "closed");
}

/** One order, or undefined when the project has none by that id. */
export function orderView(project: Project, ledger: readonly LedgerLine[], order: string): OrderView | undefined {
  return buildOrders(project, ledger).get(order)?.view;
}

/** The order line with key `key` (an `order.created` or `order.said`), for the replay of a repeated request. */
export function orderByKey(ledger: readonly LedgerLine[], key: string): string | undefined {
  const line = ledger.find((one) => (one.type === ORDER_CREATED || one.type === ORDER_SAID) && one.key === key && isText(one.order));
  return line === undefined || !isText(line.order) ? undefined : line.order;
}

/** How many `order add` plus `order continue` the project took on local day `today` (`YYYY-MM-DD`), read with `dayOf`. */
export function ordersToday(ledger: readonly LedgerLine[], at: { today: string; dayOf: (at: Date) => string }): number {
  return ledger.filter((line) => (line.type === ORDER_CREATED || line.type === ORDER_SAID) && at.dayOf(new Date(line.at)) === at.today).length;
}

/** The ritual item an order run belongs to. */
export function orderItem(ritual: string): string {
  return itemRef("ritual", ritual);
}

/** The texts no run of the order has seen yet: every turn after its newest run started, oldest first. */
export function pendingTurns(project: Project, ledger: readonly LedgerLine[], order: string): OrderTurn[] {
  const building = buildOrders(project, ledger).get(order);
  if (building === undefined) return [];
  return building.view.turns.filter((_turn, index) => (building.turnAt[index] ?? -1) > building.lastRun);
}

/** The order the project's queue starts next: the oldest one in state `queued`. */
export function nextQueued(project: Project, ledger: readonly LedgerLine[]): OrderView | undefined {
  return listOrders(project, ledger).find((view) => view.state === "queued");
}
