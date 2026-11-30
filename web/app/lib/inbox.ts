/**
 * What waits for the operator, as the app counts it (0.154.0). The one source is the server inbox
 * (`collectInbox` in src/core/inbox.ts, handed over as `WebContext.inbox`): the Needs you list, the
 * count of a headline, the badge of Places and the "N need you" of a workspace all come from its items.
 * The browser keeps no rule about what waits. This file only filters, counts and words the items.
 * Pure: the tests read the numbers as plain data.
 */

import type { InboxItem, InboxKind } from "../../../src/core/inbox.ts";

/** One kind of thing that needs the operator in a project, and how many (0.143.0): the parts the badge count is the sum of. */
export interface NeedPart {
  kind: "answer" | "failed" | "stuck" | "vigil" | "candle" | "key" | "unreadable";
  count: number;
}

export type NeedKind = NeedPart["kind"];

/** The kinds of a count in a fixed order: the order of a headline. */
export const NEED_KINDS: readonly NeedKind[] = ["answer", "failed", "stuck", "vigil", "candle", "key", "unreadable"];

/** The part of a count an inbox item belongs to: a held run and a run that asks both want an answer. */
const PART_OF = {
  hold: "answer",
  question: "answer",
  "failed-run": "failed",
  "stuck-run": "stuck",
  candle: "candle",
  vigil: "vigil",
  "key-blocked": "key",
  "unreadable-project": "unreadable",
} as const satisfies Record<InboxKind, NeedKind>;

export function needKindOf(kind: InboxKind): NeedKind {
  return PART_OF[kind];
}

/** The project that tests darius itself (`darius selftest`). A project named `darius` is a real project, not a test. */
const SELFTEST_PROJECTS: ReadonlySet<string> = new Set(["darius-selftest"]);

export function isSelftest(project: string): boolean {
  return SELFTEST_PROJECTS.has(project);
}

/** What a list of items covers: one workspace (whatever it is), or all of them without the self-test one unless it is shown. */
export interface InboxScope {
  workspace: string | null;
  includeSelftest: boolean;
}

/**
 * The items of a scope. A workspace has the items of its project, a key for all workspaces
 * (no project) belongs to none. All workspaces have every item, but the self-test project's unless shown.
 */
export function scopeInbox(items: readonly InboxItem[], scope: InboxScope): InboxItem[] {
  if (scope.workspace !== null) return items.filter((item) => item.project === scope.workspace);
  return items.filter((item) => item.project === null || scope.includeSelftest || !isSelftest(item.project));
}

/** The parts of a list of items: the kinds with a count above zero, in the fixed order. The count is their sum, nothing else. */
export function needPartsOf(items: readonly InboxItem[]): NeedPart[] {
  return NEED_KINDS.map((kind) => ({ kind, count: items.filter((item) => needKindOf(item.kind) === kind).length })).filter((part) => part.count > 0);
}

/** The parts of several lists as one list: the same kinds added up, in the fixed order. */
export function sumNeedParts(lists: readonly (readonly NeedPart[])[]): NeedPart[] {
  return NEED_KINDS.map((kind) => ({ kind, count: lists.flat().filter((part) => part.kind === kind).reduce((sum, part) => sum + part.count, 0) })).filter((part) => part.count > 0);
}

export interface NeedCounts {
  /** The things that need the operator over the workspaces the all-workspaces Overview counts, and the keys for all workspaces that block runs: the number in its verdict. */
  total: number;
  /** The same count for each project that has an item, by name, self-test projects included (they add to the total only when the operator shows them). A project with none has no entry. */
  byProject: Record<string, number>;
  /** What each count is made of, by project: the parts sum to `byProject` (0.143.0). */
  partsByProject: Record<string, NeedPart[]>;
}

/** The things that need the operator, per project and in total: what the verdict says and the badges show. */
export function needCounts(items: readonly InboxItem[], includeSelftest = false): NeedCounts {
  const byProject: Record<string, number> = {};
  const partsByProject: Record<string, NeedPart[]> = {};
  for (const name of new Set(items.flatMap((item) => (item.project === null ? [] : [item.project])))) {
    const own = items.filter((item) => item.project === name);
    byProject[name] = own.length;
    partsByProject[name] = needPartsOf(own);
  }
  // A key for all workspaces is no workspace's: it counts in the total only, as the all-workspaces Overview lists it.
  return { total: scopeInbox(items, { workspace: null, includeSelftest }).length, byProject, partsByProject };
}

const DAY = 24 * 3_600_000;

/** An item older than this many days shows its age on its card. */
export const STALE_DAYS = 14;

/**
 * The quiet age label of a card, "60 d", for an item that has waited more than `STALE_DAYS` days; null for a younger one.
 * `now` is the time of the read in milliseconds, so the server and the browser render the same text.
 */
export function ageLabel(since: string, now: number): string | null {
  const size = now - Date.parse(since);
  if (Number.isNaN(size) || size <= STALE_DAYS * DAY) return null;
  return `${String(Math.floor(size / DAY))} d`;
}
