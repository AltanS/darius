/**
 * The words of the Keys page and the key lines of the machine pages
 * (docs/keys.md, 0.146.0). One status sentence, the list of what needs a
 * look with the fix of each, the spend against a budget, and the one line
 * "Keys" of a machine. Pure: the tests read the sentences as plain text.
 * A secret never reaches this file: a row holds a fingerprint at most.
 */

import type { KeyRow, KeysStatus } from "../../../src/web/api.ts";
import { counted } from "./sentence.ts";
import type { StateKey } from "./state-marks.ts";

/** A key above this share of its budget needs a look before it is used up. */
export const BUDGET_WARN = 0.8;

/** The state mark of a key state. The words are the CLI's (`row.words`), so the page and `darius key list` agree. */
export function keyMark(row: Pick<KeyRow, "state">): StateKey {
  switch (row.state) {
    case "accepted":
      return "ok";
    case "rejected":
    case "no-credit":
      return "failed";
    case "budget":
      return "attention";
    default:
      return "quiet";
  }
}

/** The state words with a capital: "Rejected by the provider". */
export function keyWords(row: Pick<KeyRow, "words">): string {
  return `${row.words.charAt(0).toUpperCase()}${row.words.slice(1)}`;
}

/** The keys of the machine that serves the page. */
export function ownKeys(status: KeysStatus): KeyRow[] {
  return status.keys.filter((row) => row.self);
}

/** The keys other machines report. */
export function otherKeys(status: KeysStatus): KeyRow[] {
  return status.keys.filter((row) => !row.self);
}

/** "all workspaces" or "the workspace demo-shop". */
export function usedFor(row: Pick<KeyRow, "workspace">): string {
  return row.workspace === null ? "all workspaces" : `the workspace ${row.workspace}`;
}

/** "1st", "2nd", "3rd", "4th", "21st". */
export function ordinal(day: number): string {
  const teen = day % 100 >= 11 && day % 100 <= 13;
  const last = day % 10;
  if (!teen && last === 1) return `${String(day)}st`;
  if (!teen && last === 2) return `${String(day)}nd`;
  if (!teen && last === 3) return `${String(day)}rd`;
  return `${String(day)}th`;
}

/** A dollar amount without cents when it is whole: "200", "12.40". */
export function usd(amount: number): string {
  return Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
}

/** The share of the budget spent, 0 to 1 and above; null without a budget or without a spend. */
export function budgetShare(row: Pick<KeyRow, "budget">): number | null {
  const { budget } = row;
  if (budget === null || budget.spendUsd === null || budget.monthlyUsd <= 0) return null;
  return budget.spendUsd / budget.monthlyUsd;
}

/** "12.40 of 200 USD, resets on the 1st", "no budget". A key of another machine shows its budget only: the spend is read where the key is. */
export function budgetWords(row: Pick<KeyRow, "budget">): string {
  const { budget } = row;
  if (budget === null) return "no budget";
  const resets = `resets on the ${ordinal(budget.resetDay)}`;
  if (budget.spendUsd === null) return `budget ${usd(budget.monthlyUsd)} USD, ${resets}`;
  return `${budget.spendUsd.toFixed(2)} of ${usd(budget.monthlyUsd)} USD, ${resets}`;
}

/** The count word of one state group in the status sentence. */
const SENTENCE_WORDS = {
  accepted: "accepted",
  rejected: "rejected by the provider",
  "no-credit": "with no credit left",
  budget: "with the budget used up",
  unreachable: "not reachable at the last check",
  "not-checked": "not checked yet",
} as const satisfies Record<KeyRow["state"], string>;

const SENTENCE_ORDER: readonly KeyRow["state"][] = ["accepted", "rejected", "no-credit", "budget", "unreachable", "not-checked"];

/**
 * The one sentence under the title: "2 keys on this machine: 1 accepted, 1
 * rejected by the provider." With none: "No key is set on this machine. Runs
 * use the Claude plan login."
 */
export function keysSentence(status: KeysStatus): string {
  if (status.unreadable !== null) return "The keys of this machine cannot be read.";
  const own = ownKeys(status);
  if (own.length === 0) return "No key is set on this machine. Runs use the Claude plan login.";
  const parts = SENTENCE_ORDER.flatMap((state) => {
    const count = own.filter((row) => row.state === state).length;
    return count === 0 ? [] : [`${String(count)} ${SENTENCE_WORDS[state]}`];
  });
  return `${counted(own.length, "key", "keys")} on this machine: ${parts.join(", ")}.`;
}

/** What one thing on the Keys page that needs a look is, and the fix the page offers. */
export interface KeyAttentionItem {
  /** The anchor of the item. */
  id: string;
  row: KeyRow | null;
  state: StateKey;
  /** "Rejected", "No credit", "Budget used up", "Budget nearly used", "Cannot be read". */
  lead: string;
  /** The sentence: what is wrong, and what to do. */
  text: string;
  /** `replace`: set a new key; `check`: ask the provider again; `budget`: raise the budget or unblock; `none`: only the sentence. */
  fix: "replace" | "check" | "budget" | "none";
}

function untilWords(row: KeyRow): string {
  return row.blockedUntil === null ? "" : ` until ${row.blockedUntil}`;
}

/** One entry per key that is rejected, has no credit or has no budget left or nearly none, plus a key file that cannot be read. */
export function keyAttention(status: KeysStatus): KeyAttentionItem[] {
  const items: KeyAttentionItem[] = [];
  if (status.unreadable !== null) items.push({ id: "key-unreadable", row: null, state: "unreadable", lead: "Cannot be read", text: `The key file of this machine cannot be read: ${status.unreadable}`, fix: "none" });
  for (const row of ownKeys(status)) {
    const id = `key-${row.fingerprint}`;
    const named = `The ${row.providerLabel} key for ${usedFor(row)}`;
    const share = budgetShare(row);
    if (row.state === "rejected") items.push({ id, row, state: "failed", lead: "Rejected", text: `${named} was rejected by the provider. Runs that need it stop. Set a new key.`, fix: "replace" });
    if (row.state === "no-credit") items.push({ id, row, state: "failed", lead: "No credit", text: `${named} has no credit left. Add credit with the provider, then check it again.`, fix: "check" });
    if (row.state === "budget") items.push({ id, row, state: "attention", lead: "Budget used up", text: `${named} has used up its monthly budget${untilWords(row)}. Raise the budget or unblock it.`, fix: "budget" });
    if (row.state !== "budget" && share !== null && share >= BUDGET_WARN) {
      items.push({ id, row, state: "attention", lead: "Budget nearly used", text: `${named} has used ${String(Math.floor(share * 100))} percent of its monthly budget. Raise the budget before it runs out.`, fix: "budget" });
    }
  }
  return items;
}

/** The keys of one machine as the line "Keys" of its page says them. */
export interface MachineKeys {
  count: number;
  /** The worst state in words ("rejected by the provider"); null with no key. */
  worst: string | null;
  /** The line: "none set", "1 key, accepted", "2 keys, 1 rejected by the provider". */
  text: string;
}

/** The worst state first: a rejected key outranks one with no credit, then a used up budget, a provider that did not answer, an unchecked key, an accepted one. */
const SEVERITY: readonly KeyRow["state"][] = ["rejected", "no-credit", "budget", "unreachable", "not-checked", "accepted"];

/** The count and the worst state of the keys a machine holds, from the synced view. */
export function machineKeys(rows: readonly KeyRow[]): MachineKeys {
  if (rows.length === 0) return { count: 0, worst: null, text: "none set" };
  const worst = SEVERITY.find((state) => rows.some((row) => row.state === state)) ?? "accepted";
  const words = rows.find((row) => row.state === worst)?.words ?? "";
  const same = rows.filter((row) => row.state === worst).length;
  const lead = counted(rows.length, "key", "keys");
  if (same === rows.length) return { count: rows.length, worst: words, text: `${lead}, ${words}` };
  return { count: rows.length, worst: words, text: `${lead}, ${String(same)} ${words}` };
}

/** The keys of a machine that block runs: rejected, no credit or budget used up. */
export function blockedKeys(rows: readonly KeyRow[]): KeyRow[] {
  return rows.filter((row) => row.state === "rejected" || row.state === "no-credit" || row.state === "budget");
}
