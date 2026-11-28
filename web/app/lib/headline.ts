/**
 * The headline sentence and the "and n more" link (0.145.0): the pure part
 * of the `Headline` and `MoreLink` atoms. A headline counts what needs a
 * look, problems first, each count a link to its block; when it is given the
 * total of the badge, its parts must add up to it. Pure: the tests read the
 * words as plain text.
 */

import type { Target } from "./paths.ts";
import { andList } from "./sentence.ts";
import { termPhrase, TERMS, type TermKey } from "./terms.ts";

/** One counted part of a headline: "2 flagged vigils", a link to the block that lists them. */
export interface HeadlinePart {
  count: number;
  term: TermKey;
  /** An adjective of the noun: "flagged", "lit". */
  state?: string;
  /** Put the state after the noun ("runs to answer"). */
  after?: boolean;
  /** Where the number goes: the block of those items. */
  to: Target;
}

/** The parts that count something: a part of zero is not said. */
export function activeParts(parts: readonly HeadlinePart[]): HeadlinePart[] {
  return parts.filter((part) => part.count > 0);
}

/** "2 flagged vigils". */
export function partWords(part: HeadlinePart): string {
  return termPhrase({ key: part.term, count: part.count, state: part.state, after: part.after });
}

/** The sum of the counts of the parts. */
export function partsTotal(parts: readonly HeadlinePart[]): number {
  return parts.reduce((sum, part) => sum + part.count, 0);
}

/** The parts as plain words: "3 lit candles, 2 flagged vigils and 1 run to answer". */
export function headlineWords(parts: readonly HeadlinePart[]): string {
  return andList(activeParts(parts).map(partWords));
}

/** Throws when the parts do not add up to the total they claim: two numbers for one question. */
export function assertPartsTotal(parts: readonly HeadlinePart[], total: number): void {
  const sum = partsTotal(parts);
  if (sum !== total) throw new Error(`Headline: the parts add up to ${String(sum)} (${headlineWords(parts)}), not to the total ${String(total)}`);
}

/** "and 3 more vigils"; null when all are shown (or more than the total). */
export function moreText(shown: number, total: number, noun: TermKey): string | null {
  const rest = total - shown;
  if (rest <= 0) return null;
  const term = TERMS[noun];
  return `and ${String(rest)} more ${rest === 1 ? term.word : term.plural}`;
}
