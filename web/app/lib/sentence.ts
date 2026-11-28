/**
 * A sentence built from variables (0.141.0): plain text, a name that links
 * to its page, and a time that the page shows as "12 min ago" (or an age, "12 min"). The machine
 * page and the workspace page say their status this way. `sentenceText`
 * reads one back as plain text, for the tests and for a title.
 */

import type { Target } from "./paths.ts";
import type { StateKey } from "./state-marks.ts";
import type { TermKey } from "./terms.ts";

/**
 * A link may carry a `title`: the plain definition of a word in it ("a vigil is ..."), never the only place of a needed meaning.
 * A `term` is a noun of the app with its icon (the `Term` atom), a link when it has a `to`; a `state` is a state mark in front of
 * a phrase (the `StateMark` atom, the icon tinted, the words in the text colour). Both carry their words in `text`.
 */
export type Part =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; to: Target; title?: string }
  | { kind: "time"; iso: string; age: boolean }
  | { kind: "term"; term: TermKey; text: string; to?: Target; title?: string }
  | { kind: "state"; state: StateKey; text: string };

export function plain(value: string): Part {
  return { kind: "text", text: value };
}

export function link(value: string, to: Target, title?: string): Part {
  return title === undefined ? { kind: "link", text: value, to } : { kind: "link", text: value, to, title };
}

/** A noun with its icon: "2 workspaces". A link when it has a place to go. */
export function termPart(term: TermKey, text: string, to?: Target, title?: string): Part {
  const base = { kind: "term", term, text } as const;
  if (to === undefined) return title === undefined ? base : { ...base, title };
  return title === undefined ? { ...base, to } : { ...base, to, title };
}

/** A phrase that starts with the mark of a state: "Both machines are online." */
export function statePart(state: StateKey, text: string): Part {
  return { kind: "state", state, text };
}

export function time(iso: string): Part {
  return { kind: "time", iso, age: false };
}

/** An age with no "ago": "25 min", for "is 25 min old". */
export function age(iso: string): Part {
  return { kind: "time", iso, age: true };
}

/** The sentence as plain text; `timeText` turns a time into words. */
export function sentenceText(parts: readonly Part[], timeText: (iso: string) => string): string {
  return parts.map((part) => (part.kind === "time" ? timeText(part.iso) : part.text)).join("");
}

/** "a", "a and b", "a, b and c". */
export function andList(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

/** The parts of a list of names, each a link: "a, b and c". */
export function linkedList(names: readonly string[], to: (name: string) => Target): Part[] {
  return names.flatMap((name, index) => {
    const glue = index === 0 ? [] : [plain(index === names.length - 1 ? " and " : ", ")];
    return [...glue, link(name, to(name))];
  });
}

/** "1 workspace", "2 workspaces". */
export function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}
