/**
 * What needs a look (0.143.0): the short list at the top of a machine block
 * and a machine page, and the headline of the Machines page that counts it.
 * One item per problem, each one sentence with the cause and the next step:
 * a ritual that waits for your answer, one whose last run failed, one that
 * is late, and what is wrong with the machine itself. Workspace health
 * stays in the workspace table.
 * Pure: the tests read the sentences as plain text.
 */

import type { FleetDjinn, PeerState } from "../../../src/web/api.ts";
import { shortDate } from "./format.ts";
import { shownReasons } from "./fleet.ts";
import { withProblems, type PlacedRitual, type RitualProblem } from "./lists.ts";
import type { Attention, AttentionKey } from "./machines.ts";
import type { Section, Target } from "./paths.ts";
import type { NeedPart } from "./inbox.ts";
import { age, counted, link, plain, statePart, termPart, time, type Part } from "./sentence.ts";
import type { GlyphName } from "./glyphs.ts";
import { STATE_MARKS, type StateKey } from "./state-marks.ts";
import { MACHINE_PAGE_TERMS as TERM_ORDER, termPhrase, TERMS, type TermKey } from "./terms.ts";

export type LookKind = RitualProblem | "machine";

/** One problem, as one item of the list. */
export interface LookItem {
  kind: LookKind;
  /** The machine it is on. */
  machine: string;
  /** For a machine item, what is wrong; null otherwise. */
  cause: AttentionKey | null;
  /** The anchor of the item, unique on the page: the headline links to it. */
  id: string;
  /** "Waits for your answer", "Late", "Failing". */
  lead: string;
  /** The state the lead is the word of: its icon and tone (0.144.0). */
  state: StateKey;
  /** The ritual the item is about, with its workspace; null for a machine item. The page draws it as two entity links. */
  subject: { title: string; ritual: Target; workspace: string; workspaceTarget: Target } | null;
  /** The sentence after the lead and the subject: what and why. */
  parts: Part[];
  /** The command that fixes a machine item, when one does. */
  command: string | null;
  /** The next step: the link that covers the whole item. Null on a machine page for a machine item. */
  action: { text: string; to: Target } | null;
  /** The words the sentence uses that the block explains under the list. */
  glossed: TermKey[];
}

const LEADS = { waits: "Waits for your answer", failed: "Failed", late: "Late" } as const satisfies Record<RitualProblem, string>;

/** The state of each ritual problem: the same word, the same icon as everywhere. */
const PROBLEM_STATES = { waits: "waits", failed: "failed", late: "late" } as const satisfies Record<RitualProblem, StateKey>;

/** The state of each problem of a machine itself. */
const CAUSE_STATES = { unreachable: "offline", retired: "quiet", version: "late", sandbox: "failed", "backup-stale": "late", "backup-failed": "failed", key: "failed" } as const satisfies Record<AttentionKey, StateKey>;

/** "complete" reads "completed", "abandoned" reads "was abandoned". */
function endedPhrase(outcome: string | null): string {
  if (outcome === null || outcome === "running") return "started";
  if (outcome === "held") return "stopped to ask";
  if (outcome === "complete") return "completed";
  if (outcome === "failed") return "failed";
  if (outcome === "abandoned") return "was abandoned";
  return `ended ${outcome}`;
}

function ritualTarget(placed: PlacedRitual): Target {
  return { to: "ritual", ws: placed.workspace, slug: placed.ritual.slug };
}

function runTarget(placed: PlacedRitual): Target | null {
  return placed.ritual.lastRun === null ? null : { to: "run", ws: placed.workspace, run: placed.ritual.lastRun };
}

function anchor(...words: string[]): string {
  return ["look", ...words].filter((word) => word !== "").join("-").replaceAll(/[^A-Za-z0-9_-]+/gu, "_");
}

/** Since when a late ritual is late: its due time, or the start of its due day; null when it is not late. */
function lateSince(ritual: FleetDjinn): string | null {
  if (ritual.state !== "late") return null;
  if (ritual.nextDueAt !== null) return ritual.nextDueAt;
  return ritual.nextDue === null ? null : `${ritual.nextDue}T00:00:00.000Z`;
}

function ritualItem(machine: string, placed: PlacedRitual & { problem: RitualProblem }): LookItem {
  const { ritual, workspace, problem } = placed;
  const subject = { title: ritual.title, ritual: ritualTarget(placed), workspace, workspaceTarget: { to: "overview", ws: workspace } } as const;
  const base = { kind: problem, machine, cause: null, id: anchor(machine, problem, workspace, ritual.slug), lead: LEADS[problem], state: PROBLEM_STATES[problem], subject, command: null, glossed: [] };
  const run = runTarget(placed);
  if (problem === "waits") {
    const asked = placed.ask === null ? [plain("Its run stopped to ask you.")] : [plain(`It asked ${counted(placed.ask.questions, "question", "questions")} `), time(placed.ask.at), plain(".")];
    return { ...base, parts: asked, action: { text: "Answer", to: run ?? ritualTarget(placed) } };
  }
  if (problem === "failed") {
    const failed = ritual.lastAt === null ? [plain("Its last run failed")] : [plain("Its last run failed "), time(ritual.lastAt)];
    const since = lateSince(ritual);
    // A ritual that failed and is late says both, under the worse word.
    const when = since === null ? [...failed, plain(".")] : [...failed, plain(", and it has been late for "), age(since), plain(".")];
    return { ...base, parts: when, action: run === null ? { text: "Open ritual", to: ritualTarget(placed) } : { text: "Open run", to: run } };
  }
  const due = ritual.nextDueAt === null ? (ritual.nextDue === null ? [plain("It is late")] : [plain(`It was due on ${shortDate(ritual.nextDue)}`)]) : [plain("Due "), time(ritual.nextDueAt)];
  const last = ritual.lastAt === null ? [plain("; it has not run yet.")] : [plain(`; its last run ${endedPhrase(ritual.lastOutcome)} `), time(ritual.lastAt), plain(".")];
  return { ...base, parts: [...due, ...last], action: { text: "Open ritual", to: ritualTarget(placed) } };
}

/** Where a reason of a workspace points, and the noun it is about (the icon it is drawn with). */
interface ReasonTarget {
  to: Target | null;
  /** The noun of the reason, for its icon. */
  noun: TermKey | null;
  /** The word the page explains under the list: only a vigil, a candle and a finding are explained. */
  term: TermKey | null;
}

/** Where a reason of a workspace points, and the word it explains: "2 vigils flagged" goes to the vigils. */
function reasonTarget(reason: string, ws: string): ReasonTarget {
  const section = (name: Section, query?: Record<string, string>): Target => (query === undefined ? { to: "section", ws, section: name } : { to: "section", ws, section: name, query });
  if (/\bcandles?\b/u.test(reason)) return { to: section("candles"), noun: "candle", term: "candle" };
  if (/\bvigils?\b/u.test(reason)) return { to: section("vigils"), noun: "vigil", term: "vigil" };
  if (/\bfindings?\b/u.test(reason)) return { to: section("findings"), noun: "finding", term: "finding" };
  if (/\bruns? (held|waits?)\b/u.test(reason)) return { to: section("runs", { state: "held" }), noun: "run", term: null };
  if (/\b(rituals?|runs?)\b/u.test(reason)) return { to: section("rituals"), noun: /\brituals?\b/u.test(reason) ? "ritual" : "run", term: null };
  return { to: null, noun: null, term: null };
}

/** The noun a reason of a workspace is about ("2 vigils flagged" is about vigils), for its icon; null when it names none. */
export function reasonNoun(reason: string): TermKey | null {
  return reasonTarget(reason, "").noun;
}

/** The reasons of a workspace as sentence parts, the words they explain, and how many reasons it left out. */
export interface ReasonParts {
  parts: Part[];
  glossed: TermKey[];
  /** The reasons after the first `max`: the caller says "and n more". */
  more: number;
}

/** At most this many reasons of a workspace in a list (0.143.0): the worst ones, in the order of the health rules. */
export const MAX_REASONS = 3;

/** The reasons of a workspace, each a link when it has a place to go and a noun's icon when it names one; a vigil or a candle reason carries the definition in its title. */
export function reasonParts(reasons: readonly string[], ws: string, capitalFirst = false, max = MAX_REASONS): ReasonParts {
  const glossed: TermKey[] = [];
  const { shown, more } = shownReasons(reasons, max);
  const parts: Part[] = [];
  for (const [index, phrase] of shown.entries()) {
    // With more to come, the list goes on with ", "; "and n more" follows it.
    if (index > 0) parts.push(plain(index === shown.length - 1 && more === 0 ? " and " : ", "));
    // The first reason starts a sentence.
    const reason = index === 0 && capitalFirst ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : phrase;
    const { to, noun, term } = reasonTarget(reason, ws);
    if (term !== null && !glossed.includes(term)) glossed.push(term);
    const title = term === null ? undefined : `${TERMS[term].word}: ${TERMS[term].definition}`;
    if (noun !== null) parts.push(termPart(noun, reason, to ?? undefined, title));
    if (noun === null) parts.push(to === null ? plain(reason) : link(reason, to));
  }
  return { parts, glossed, more };
}

/** A budget that is used up is a wait for you; the other key problems are failures. */
function causeState(item: Attention): StateKey {
  return item.row?.state === "budget" ? "attention" : CAUSE_STATES[item.key];
}

/** The next step of a machine item: from the Machines page, the machine; for a key of this machine, the Keys page where every fix is. */
function machineAction(machine: string, item: Attention, page: "machines" | "machine"): LookItem["action"] {
  if (item.row?.self === true) return { text: "Open the keys", to: { to: "host", page: "settings/keys" } };
  return page === "machine" ? null : { text: "Open machine", to: { to: "machine", host: machine, hash: "look" } };
}

function machineItem(machine: string, item: Attention, page: "machines" | "machine"): LookItem {
  return {
    kind: "machine",
    machine,
    cause: item.key,
    id: anchor(machine, item.key, item.row?.provider ?? "", item.row?.workspace ?? ""),
    lead: item.lead,
    state: causeState(item),
    subject: null,
    parts: [plain(item.text)],
    command: item.command,
    action: machineAction(machine, item, page),
    glossed: item.key === "sandbox" ? ["sandboxCheck"] : [],
  };
}

/** Items that share one card: one state, one lead. */
export interface LookCard {
  state: StateKey;
  lead: string;
  items: LookItem[];
}

/**
 * The items as cards (0.144.0): ritual items of the same state on a machine
 * share one card, so the state is said once and each ritual is a row inside
 * it; a state with one ritual item stays a card of one. A problem of the
 * machine itself keeps its own card, because each has its own lead ("Backup
 * stale", "Other darius version"). Cards keep the order of the first item.
 */
export function lookCards(items: readonly LookItem[]): LookCard[] {
  const cards: LookCard[] = [];
  for (const item of items) {
    const shared = item.subject === null ? undefined : cards.find((card) => card.state === item.state && card.items.every((one) => one.subject !== null));
    if (shared === undefined) cards.push({ state: item.state, lead: item.lead, items: [item] });
    if (shared !== undefined) shared.items.push(item);
  }
  return cards;
}

export interface LookInput {
  machine: string;
  /** The rituals darius starts on the machine. */
  rituals: readonly PlacedRitual[];
  /** What is wrong with the machine itself (`machineAttention`). */
  attention: readonly Attention[];
  /** The page the list is on: a machine item links to the machine page only from the Machines page. */
  page: "machines" | "machine";
}

/**
 * What needs a look on a machine, concrete and one action each, in this
 * order: the rituals that wait for your answer, the ones whose last run
 * failed, the late ones (each the oldest due first), then the machine
 * itself. Workspace health stays in the workspace table (0.143.0).
 */
export function lookItems({ machine, rituals, attention, page }: LookInput): LookItem[] {
  return [...withProblems(rituals).map((placed) => ritualItem(machine, placed)), ...attention.map((item) => machineItem(machine, item, page))];
}

// --- what the need-you count of a workspace is made of ----------------------------------------------

/** One thing of the need-you count: a number of a noun in a state, and where its list is. */
export interface CountItem {
  kind: NeedPart["kind"];
  count: number;
  /** The noun; null for what no noun names (an unreadable store). */
  term: TermKey | null;
  /** The icon of the part: the mark of its state when the state is what the person acts on (a bubble for a run to answer), else the noun's own. Decided here, once. */
  icon: GlyphName | null;
  /** The state word of the noun: "flagged", "lit", "to answer". */
  state: string | null;
  /** The state word goes after the noun ("runs to answer"). */
  after: boolean;
  /** The words: "2 flagged vigils". */
  text: string;
  /** The list it counts; null where there is none. */
  to: Target | null;
}

const NEED_WORDS = {
  answer: { term: "run", icon: STATE_MARKS.waits.icon, state: "to answer", after: true, section: "runs" },
  failed: { term: "ritual", icon: STATE_MARKS.failed.icon, state: "failed", after: false, section: "rituals" },
  stuck: { term: "run", icon: STATE_MARKS.stuck.icon, state: "stuck", after: false, section: "runs" },
  vigil: { term: "vigil", icon: null, state: "flagged", after: false, section: "vigils" },
  candle: { term: "candle", icon: null, state: "lit", after: false, section: "candles" },
  key: { term: "key", icon: STATE_MARKS.failed.icon, state: "to fix", after: true, section: null },
  unreadable: { term: null, icon: null, state: null, after: false, section: null },
} as const satisfies Record<NeedPart["kind"], { term: TermKey | null; icon: GlyphName | null; state: string | null; after: boolean; section: Section | null }>;

/**
 * What the need-you count of a workspace is made of, one item per kind, each
 * with a link to its list. The items sum to the count (`countTotal`): "2
 * runs to answer, 2 flagged vigils, 1 lit candle". Empty with no part.
 */
export function needItems(parts: readonly NeedPart[], ws: string): CountItem[] {
  return parts.map((part) => {
    const words = NEED_WORDS[part.kind];
    // A key has no list of its own among the sections: its fix is on the Keys page.
    const to: Target | null = part.kind === "key" ? { to: "host", page: "settings/keys" } : words.section === null ? null : { to: "section", ws, section: words.section };
    if (words.term === null) return { kind: part.kind, count: part.count, term: null, icon: null, state: null, after: false, text: `${String(part.count)} ${part.count === 1 ? "unreadable store" : "unreadable stores"}`, to };
    return { kind: part.kind, count: part.count, term: words.term, icon: words.icon, state: words.state, after: words.after, text: termPhrase({ key: words.term, count: part.count, state: words.state, after: words.after }), to };
  });
}

/** The sum of the counts of a strip: the number of the badge in Places. */
export function countTotal(items: readonly CountItem[]): number {
  return items.reduce((sum, item) => sum + item.count, 0);
}

/** Throws when the items of a strip do not add up to the total they claim (0.145.0): the same count must not show two numbers. */
export function assertCountTotal(items: readonly CountItem[], total: number): void {
  const sum = countTotal(items);
  if (sum !== total) throw new Error(`CountStrip: the parts add up to ${String(sum)} (${items.map((item) => item.text).join(", ")}), not to the total ${String(total)}`);
}

/** "5 items need you": what a screen reader hears before the strip. */
export function countLead(items: readonly CountItem[]): string {
  return counted(countTotal(items), "item needs", "items need") + " you";
}

/** The words the items of a strip explain, once each: a vigil and a candle. */
export function needGlossed(items: readonly CountItem[]): TermKey[] {
  const terms = new Set<TermKey | null>(items.filter((item) => item.term === "vigil" || item.term === "candle").map((item) => item.term));
  return TERM_ORDER.filter((key) => terms.has(key));
}

/** The words the items of a list explain, once each, in the order of the terms. */
export function glossedTerms(items: readonly LookItem[]): TermKey[] {
  const used = new Set(items.flatMap((item) => item.glossed));
  return TERM_ORDER.filter((key) => used.has(key));
}

// --- the headline of the Machines page ---------------------------------------------------------

function isOnline(state: PeerState | null): boolean {
  return state === "self" || state === "online";
}

function itemLink(text: string, item: LookItem | undefined): Part {
  return item === undefined ? plain(text) : link(text, { to: "host", page: "machines", hash: item.id });
}

/** "host-b runs another darius version." One short sentence per machine problem; a machine name keeps its case. */
const PROBLEM_WORDS = {
  unreachable: (machine) => `${machine} did not answer`,
  retired: (machine) => `${machine} counts as retired`,
  version: (machine) => `${machine} runs another darius version`,
  sandbox: (machine) => `${machine} failed its sandbox check`,
  "backup-stale": (machine) => `The backup of ${machine} is stale`,
  "backup-failed": (machine) => `The last backup of ${machine} failed`,
  key: (machine) => `A key of ${machine} needs a look`,
} as const satisfies Record<AttentionKey, (machine: string) => string>;

/** At most this many machine problems are named one sentence each; more are one sentence that names the machines. */
const NAMED_PROBLEMS = 2;

/** The machines: "Both machines are online." or "1 of 2 machines is online.", then each machine problem: "host-b runs another darius version." */
function machineParts(items: readonly LookItem[], states: readonly (PeerState | null)[]): Part[] {
  const total = states.length;
  const online = states.filter(isOnline).length;
  const problems = items.filter((item) => item.kind === "machine");
  const lead: Part[] = [];
  // The mark of the first sentence: online when all answer, else the mark of the machines that do not.
  const missing: StateKey = states.some((state) => state === "unreachable" || state === "offline") ? "offline" : "checking";
  if (online === total) lead.push(statePart("online", total === 1 ? "The machine is online." : total === 2 ? "Both machines are online." : `All ${String(total)} machines are online.`));
  if (online < total && total === 1) lead.push(statePart(missing, "The machine is not online."));
  if (online < total && total > 1) lead.push(statePart(missing, `${String(online)} of ${counted(total, TERMS.machine.word, TERMS.machine.plural)} ${online === 1 ? "is" : "are"} online.`));
  if (problems.length <= NAMED_PROBLEMS) {
    for (const item of problems) {
      const words = item.cause === null ? `${item.machine} has a problem` : PROBLEM_WORDS[item.cause](item.machine);
      lead.push(plain(" "), itemLink(words, item), plain("."));
    }
    return lead;
  }
  const machines = [...new Set(problems.map((item) => item.machine))];
  const names = machines.flatMap((machine, index) => [plain(index === 0 ? "" : ", "), itemLink(machine, problems.find((item) => item.machine === machine))]);
  return [...lead, plain(` ${String(problems.length)} machine problems need a look: `), ...names, plain(".")];
}

/** The block of a machine on the Machines page. */
function block(machine: string): Target {
  return { to: "host", page: "machines", hash: `machine-${machine}` };
}

/**
 * The rituals, by machine, so each part maps to a block: "6 rituals need a
 * look: 2 on host-a, 4 on host-b." All on one machine: "3 rituals need a
 * look, all on host-b." A page with one machine: "3 rituals need a look."
 * Nothing: "All 19 rituals are on schedule." The kinds are read in the block.
 */
function ritualParts(items: readonly LookItem[], onSchedule: number, machineCount: number): Part[] {
  const rituals = items.filter((item) => item.kind !== "machine");
  if (rituals.length === 0) {
    if (onSchedule === 0) return [plain(` darius starts no ${TERMS.ritual.word}.`)];
    return [plain(" "), statePart("schedule", onSchedule === 1 ? "The 1 ritual is on schedule." : `All ${String(onSchedule)} ${TERMS.ritual.plural} are on schedule.`)];
  }
  const lead = `${counted(rituals.length, TERMS.ritual.word, TERMS.ritual.plural)} ${rituals.length === 1 ? "needs" : "need"} a look`;
  const machines = [...new Set(rituals.map((item) => item.machine))];
  const [only] = machines;
  if (machineCount === 1 && only !== undefined) return [plain(" "), termPart("ritual", lead, block(only)), plain(".")];
  if (machines.length === 1 && only !== undefined) return [plain(" "), termPart("ritual", `${lead},`), plain(" "), link(`all on ${only}`, block(only)), plain(".")];
  const parts = machines.flatMap((machine, index) => [plain(index === 0 ? "" : ", "), link(`${String(rituals.filter((item) => item.machine === machine).length)} on ${machine}`, block(machine))]);
  return [plain(" "), termPart("ritual", `${lead}:`), plain(" "), ...parts, plain(".")];
}

export interface HeadlineInput {
  /** Every item of every machine block, in page order. */
  items: readonly LookItem[];
  /** The state of every machine on the page. */
  states: readonly (PeerState | null)[];
  /** The rituals on schedule over every machine. */
  onSchedule: number;
}

/**
 * The headline of the Machines page: the machines first, each machine
 * problem named, then the rituals by machine, each part a link to its item
 * or its block. "Both machines are online. host-b runs another darius
 * version. 6 rituals need a look: 2 on host-a, 4 on host-b." Nothing wrong:
 * "Both machines are online. All 19 rituals are on schedule." Workspace health is not counted here: the workspace tables
 * and Places carry it, with the one need-you count of each workspace.
 */
export function machinesHeadline({ items, states, onSchedule }: HeadlineInput): Part[] {
  return [...machineParts(items, states), ...ritualParts(items, onSchedule, states.length)];
}
