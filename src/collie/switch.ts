/**
 * The switch of darius's Collie agent (0.149.0, docs/collie.md): off by default, on per host or for all
 * hosts. A `collie.agent` line in the `_global` ledger, so it syncs: `{ target, value }`, where `target`
 * is a host id or `*` (the default for all hosts) and `value` is `"on"`, `"off"` or null for "unset".
 * (The line's own `host` key is the writer's and is reserved, so the target has its own key.) The newest
 * line per target wins, in ledger order. A line whose target or value does not read is passed over. A line
 * for the host beats the `*` line, and both beat the built-in `off`.
 *
 * One writer (`setCollieAgent`) and one view (`collieAgentView`). A run reads the switch to know whether
 * its transcript must be known (`isCollieOn`); the web service reads it at start and every 60 s.
 */

import { globalLines } from "../core/keys.ts";
import { appendLines, defaultWho, hostId } from "../core/ledger.ts";
import type { JsonValue, LedgerLine } from "../core/model.ts";
import { GLOBAL_PROJECT, openProject } from "../core/store.ts";

/** The ledger line type of the switch. */
export const COLLIE_AGENT = "collie.agent";
/** The target of the default for all hosts. */
export const ALL_HOSTS = "*";

export type CollieValue = "on" | "off";

/** One setting in force: its target, its value, and the line that set it. */
export interface CollieSetting {
  target: string;
  value: CollieValue;
  at: string;
  host: string;
  who: string;
}

/** Every setting in force: the default for all hosts, and one per host, sorted by host. */
export interface CollieAgentView {
  all: CollieSetting | null;
  hosts: CollieSetting[];
}

/** Where the answer for a host comes from. */
export type CollieFrom = "host" | "all-hosts" | "built-in";

export interface CollieChoice {
  value: CollieValue;
  from: CollieFrom;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** The target of a line: `*` or a host id (no whitespace, 1 to 128 characters); undefined when it does not read. */
function targetOfLine(line: LedgerLine): string | undefined {
  const { target } = line;
  if (!isText(target) || target === "" || target.length > 128 || /\s/u.test(target)) return undefined;
  return target;
}

/** The value of a line: the setting, null for "unset", or undefined when the field does not read. */
function valueOfLine(line: LedgerLine): CollieValue | null | undefined {
  const { value } = line;
  if (value === null) return null;
  if (value === "on" || value === "off") return value;
  return undefined;
}

/** The settings in force, from `_global` lines in ledger order: the newest line per target wins, and null unsets. */
export function collieAgentView(lines: readonly LedgerLine[]): CollieAgentView {
  return onOffView(lines, COLLIE_AGENT);
}

/** The settings in force of one on/off switch (`collie.agent`, `collie.orders`), by its line type. */
function onOffView(lines: readonly LedgerLine[], type: string): CollieAgentView {
  const byTarget = new Map<string, CollieSetting | null>();
  for (const line of lines) {
    if (line.type !== type) continue;
    const target = targetOfLine(line);
    const value = valueOfLine(line);
    if (target === undefined || value === undefined) continue;
    byTarget.set(target, value === null ? null : { target, value, at: line.at, host: line.host, who: line.who });
  }
  const set = [...byTarget.values()].filter((entry): entry is CollieSetting => entry !== null);
  return {
    all: set.find((entry) => entry.target === ALL_HOSTS) ?? null,
    hosts: set.filter((entry) => entry.target !== ALL_HOSTS).toSorted((left, right) => left.target.localeCompare(right.target)),
  };
}

/** The settings in force now, read from the `_global` ledger. */
export function readCollieAgent(): CollieAgentView {
  return collieAgentView(globalLines());
}

/** The answer for `host`: its own line, else the `*` line, else off. */
export function chooseCollie(view: CollieAgentView, host: string): CollieChoice {
  const own = view.hosts.find((entry) => entry.target === host);
  if (own !== undefined) return { value: own.value, from: "host" };
  if (view.all !== null) return { value: view.all.value, from: "all-hosts" };
  return { value: "off", from: "built-in" };
}

/** True when the agent is on for this host now. A ledger that cannot be read counts as off. */
export function isCollieOn(host: string = hostId()): boolean {
  try {
    return chooseCollie(readCollieAgent(), host).value === "on";
  } catch {
    return false;
  }
}

/** Writes one `collie.agent` line for `target` (a host id or `*`): the value, or null to unset it. */
export function setCollieAgent(input: { target: string; value: CollieValue | null; who?: string }): void {
  appendLines(openProject(GLOBAL_PROJECT, { create: true }), [{ who: input.who ?? defaultWho(), type: COLLIE_AGENT, target: input.target, value: input.value }]);
}

// --- the cards switch (0.152.0) ----------------------------------------------------------------

/**
 * The second switch: question cards (0.152.0, docs/collie.md). Off by default, on per host or for all hosts, in
 * the style of `collie.agent`: a `collie.cards` line in `_global`, `{ target, value, units, own_push }`. `units`
 * lists the systemd units whose processes may answer a card (the Collie service), `own_push` says whether darius
 * still sends its own push for a held run (default true). The newest line per target wins, a host's own line beats
 * the `*` line, and with nothing set the cards are off. A line whose target, value, units or own_push does not
 * read is passed over. Cards are active only when the agent switch is on too, the cards line has a unit, and the
 * SDK took the caller rule at start (src/collie/service.ts).
 */
export const COLLIE_CARDS = "collie.cards";
/** The most units one line may list. */
export const MAX_UNITS = 8;
/** A systemd unit name as the caller rule compares it: a service or a scope, no slash, no blank. */
export const UNIT_NAME = /^[A-Za-z0-9@_.:\\-]{1,200}\.(?:service|scope)$/u;

/** One cards setting in force. */
export interface CardsSetting extends CollieSetting {
  units: string[];
  ownPush: boolean;
}

export interface CollieCardsView {
  all: CardsSetting | null;
  hosts: CardsSetting[];
}

export interface CardsChoice {
  value: CollieValue;
  from: CollieFrom;
  units: string[];
  ownPush: boolean;
}

/** The units of a line: a list of 0 to MAX_UNITS unit names (absent reads as none), or undefined when it does not read. */
function unitsOfLine(line: LedgerLine): string[] | undefined {
  const { units } = line;
  if (units === undefined || units === null) return [];
  if (!Array.isArray(units) || units.length > MAX_UNITS) return undefined;
  const names: string[] = [];
  for (const unit of units) {
    if (!isText(unit) || !UNIT_NAME.test(unit)) return undefined;
    if (!names.includes(unit)) names.push(unit);
  }
  return names;
}

/** `own_push` of a line: true when absent, else the boolean, else undefined. */
function ownPushOfLine(line: LedgerLine): boolean | undefined {
  const value = line.own_push;
  if (value === undefined || value === null || value === true) return true;
  return value === false ? false : undefined;
}

/** The cards settings in force, from `_global` lines in ledger order. */
export function collieCardsView(lines: readonly LedgerLine[]): CollieCardsView {
  const byTarget = new Map<string, CardsSetting | null>();
  for (const line of lines) {
    if (line.type !== COLLIE_CARDS) continue;
    const target = targetOfLine(line);
    const value = valueOfLine(line);
    const units = unitsOfLine(line);
    const ownPush = ownPushOfLine(line);
    if (target === undefined || value === undefined || units === undefined || ownPush === undefined) continue;
    byTarget.set(target, value === null ? null : { target, value, units, ownPush, at: line.at, host: line.host, who: line.who });
  }
  const set = [...byTarget.values()].filter((entry): entry is CardsSetting => entry !== null);
  return {
    all: set.find((entry) => entry.target === ALL_HOSTS) ?? null,
    hosts: set.filter((entry) => entry.target !== ALL_HOSTS).toSorted((left, right) => left.target.localeCompare(right.target)),
  };
}

/** The cards settings in force now, read from the `_global` ledger. */
export function readCollieCards(): CollieCardsView {
  return collieCardsView(globalLines());
}

/** The cards setting for `host`: its own line, else the `*` line, else off with no unit and darius's own push. */
export function chooseCards(view: CollieCardsView, host: string): CardsChoice {
  const own = view.hosts.find((entry) => entry.target === host);
  if (own !== undefined) return { value: own.value, from: "host", units: own.units, ownPush: own.ownPush };
  if (view.all !== null) return { value: view.all.value, from: "all-hosts", units: view.all.units, ownPush: view.all.ownPush };
  return { value: "off", from: "built-in", units: [], ownPush: true };
}

/** What the two switches want for a host: cards only when both are on and a unit is named; else why not. */
export type CardsWanted = { cards: true; units: string[]; ownPush: boolean } | { cards: false; why: string };

/** The cards the switches ask for on `host`, before the SDK has its say. */
export function wantedCards(input: { agent: CollieAgentView; cards: CollieCardsView; host: string }): CardsWanted {
  if (chooseCollie(input.agent, input.host).value !== "on") return { cards: false, why: "the Collie agent is off for this host" };
  const choice = chooseCards(input.cards, input.host);
  if (choice.value !== "on") return { cards: false, why: choice.from === "built-in" ? "the cards switch is not set (off by default)" : "the cards switch is off for this host" };
  if (choice.units.length === 0) return { cards: false, why: "the cards switch names no unit that may answer" };
  return { cards: true, units: choice.units, ownPush: choice.ownPush };
}

/**
 * True when darius leaves out its own push for a held run on this host (`own_push` false): the agent and the cards
 * are on for the host with a unit. A ledger that cannot be read keeps the push.
 */
export function cardsReplacePush(host: string, lines?: readonly LedgerLine[]): boolean {
  try {
    const all = lines ?? globalLines();
    const wanted = wantedCards({ agent: collieAgentView(all), cards: collieCardsView(all), host });
    return wanted.cards && !wanted.ownPush;
  } catch {
    return false;
  }
}

/** Writes one `collie.cards` line for `target`: on with its units and `own_push`, off, or null to unset. */
export function setCollieCards(input: { target: string; value: CollieValue | null; units?: readonly string[]; ownPush?: boolean; who?: string }): void {
  const units = [...new Set(input.units ?? [])];
  if (units.length > MAX_UNITS) throw new Error(`at most ${String(MAX_UNITS)} units`);
  const bad = units.find((unit) => !UNIT_NAME.test(unit));
  if (bad !== undefined) throw new Error(`'${bad.slice(0, 80)}' is not a systemd unit name such as collie.service`);
  const line = { who: input.who ?? defaultWho(), type: COLLIE_CARDS, target: input.target, value: input.value, units, own_push: input.ownPush ?? true };
  appendLines(openProject(GLOBAL_PROJECT, { create: true }), [line]);
}

// --- the orders switch (0.155.0) ---------------------------------------------------------------

/**
 * The third switch: orders from the phone (0.155.0, docs/collie.md, "Orders"). Off by default, on per host or for all
 * hosts: a `collie.orders` line in `_global`, `{ target, value }`, read as `collie.agent` is (the newest line per
 * target wins, a host's own line beats the `*` line). Orders ride on the cards' caller rule, so they are wanted only
 * when the cards are wanted too (agent on, cards on, a unit named).
 */
export const COLLIE_ORDERS = "collie.orders";

/** The orders settings in force, from `_global` lines in ledger order. Same shape and rules as the agent switch. */
export function collieOrdersView(lines: readonly LedgerLine[]): CollieAgentView {
  return onOffView(lines, COLLIE_ORDERS);
}

/** The orders settings in force now, read from the `_global` ledger. */
export function readCollieOrders(): CollieAgentView {
  return collieOrdersView(globalLines());
}

/** What the switches want for orders on a host: on only with the cards wanted; else why not. */
export type OrdersWanted = { orders: true } | { orders: false; why: string };

/** The orders the switches ask for on `host`, before the service has its say (the rule taken, an order core). */
export function wantedOrders(input: { agent: CollieAgentView; cards: CollieCardsView; orders: CollieAgentView; host: string }): OrdersWanted {
  const choice = chooseCollie(input.orders, input.host);
  if (choice.value !== "on") return { orders: false, why: choice.from === "built-in" ? "the orders switch is not set (off by default)" : "the orders switch is off for this host" };
  const cards = wantedCards(input);
  if (!cards.cards) return { orders: false, why: `orders need question cards, and ${cards.why}` };
  return { orders: true };
}

/**
 * Why `collie orders on` for `target` must be refused: orders need the cards' caller rule, so the cards must be on for
 * that target with at least one unit. Undefined when it may be written.
 */
export function ordersOnRefusal(cards: CollieCardsView, target: string): string | undefined {
  const choice = chooseCards(cards, target);
  const where = target === ALL_HOSTS ? "all hosts" : `host ${target}`;
  if (choice.value !== "on") return `orders need question cards, and they are off for ${where}: darius collie cards on --unit <name> first`;
  if (choice.units.length === 0) return `orders need question cards with a unit, and the cards setting for ${where} names none: darius collie cards on --unit <name> first`;
  return undefined;
}

/** Writes one `collie.orders` line for `target` (a host id or `*`): the value, or null to unset it. */
export function setCollieOrders(input: { target: string; value: CollieValue | null; who?: string }): void {
  appendLines(openProject(GLOBAL_PROJECT, { create: true }), [{ who: input.who ?? defaultWho(), type: COLLIE_ORDERS, target: input.target, value: input.value }]);
}
