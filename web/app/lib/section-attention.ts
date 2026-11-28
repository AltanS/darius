/**
 * What needs a look on the Rituals and Vigils sections (0.145.0): the rows of
 * the agenda that are problems, pulled out of the day list into the block that
 * comes first. A ritual is late, waits for an answer or failed today; a
 * vigil is flagged (its check failed, and it is not paused) or late. The
 * calm agenda keeps the rest. Pure: it reads an `Agenda` and returns plain data.
 */

import type { Agenda, AgendaGroup, AgendaRow, WaitingRow } from "./agenda.ts";
import type { HeadlinePart } from "./headline.ts";
import type { Target } from "./paths.ts";
import type { StateKey } from "./state-marks.ts";

/** The anchor of the block of problems at the top of a section: the headline links to it. */
export const ATTENTION_ANCHOR = "attention";

/** One item of the block: who, the sentence, and what it is a problem of. */
export interface Problem {
  /** The row key of the agenda: the calm list leaves it out. */
  key: string;
  kind: "ritual" | "vigil";
  project: string;
  slug: string;
  title: string;
  href: string;
  /** The words of the one sentence, without the final stop. */
  sentence: string;
  /** A vigil row that is flagged: it carries "Check now". */
  flagged: boolean;
  paused: boolean;
}

/** The group a problem leads: its state, its lead word and its items. */
export interface ProblemGroup {
  key: "waits" | "failed" | "late" | "flagged";
  state: StateKey;
  lead: string;
  problems: Problem[];
}

function capital(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

function ritualProblem(row: AgendaRow, sentence: string): Problem {
  return { key: row.key, kind: "ritual", project: row.project, slug: row.slug, title: row.title, href: row.href, sentence, flagged: false, paused: false };
}

/** The facts of a ritual row after the sentence: ", every 7 days, last done 14 Sep". */
function factsTail(row: AgendaRow): string {
  return row.facts === "" ? "" : `, ${row.facts}`;
}

/** The rituals that need a look, by kind: waits for an answer, failed today, late (the oldest first, as the agenda orders them). */
export function ritualProblems(agenda: Agenda): ProblemGroup[] {
  const rows = agenda.groups.flatMap((group) => group.rows).filter((row) => row.kind === "ritual");
  const waits = rows.filter((row) => row.state?.tone === "wait").map((row) => ritualProblem(row, `Its run waits for your answer${factsTail(row)}`));
  const failed = rows.filter((row) => row.state?.label === "Failed").map((row) => ritualProblem(row, `Its last run failed today${factsTail(row)}`));
  const late = rows.filter((row) => row.overdueDays > 0 && !row.off).map((row) => ritualProblem(row, `${capital(row.state?.label ?? "Late")}${factsTail(row)}`));
  return [
    { key: "waits" as const, state: "waits" as const, lead: "Waits for your answer", problems: waits },
    { key: "failed" as const, state: "failed" as const, lead: "Failed", problems: failed },
    { key: "late" as const, state: "late" as const, lead: "Late", problems: late },
  ].filter((group) => group.problems.length > 0);
}

function vigilProblem(row: AgendaRow, sentence: string): Problem {
  return { key: row.key, kind: "vigil", project: row.project, slug: row.slug, title: row.title, href: row.href, sentence, flagged: row.flagged, paused: row.paused };
}

function waitingProblem(row: WaitingRow): Problem {
  const word = row.state?.label ?? "Flagged";
  const until = row.until === null ? "" : `, waits for ${row.until}`;
  return { key: row.key, kind: "vigil", project: row.project, slug: row.slug, title: row.title, href: row.href, sentence: `${word}: ${row.note ?? "its check failed"}${until}`, flagged: true, paused: false };
}

/** The vigils that need a look: flagged ones (a paused one is snoozed on purpose and stays in the calm list), then the late ones with no flag. */
export function vigilProblems(agenda: Agenda): ProblemGroup[] {
  const dated = agenda.groups.flatMap((group) => group.rows).filter((row) => row.kind === "vigil");
  const flagged = [
    ...dated.filter((row) => row.flagged && !row.paused).map((row) => vigilProblem(row, `${row.state?.label ?? "Flagged"}: ${row.note ?? "its check failed"}${row.until === null ? "" : `, waits for ${row.until}`}`)),
    ...agenda.waiting.filter((row) => row.flagged && !row.paused).map(waitingProblem),
  ];
  const late = dated.filter((row) => !row.flagged && !row.paused && row.overdueDays > 0).map((row) => vigilProblem(row, `${capital(row.state?.label ?? "Late")}${row.until === null ? "" : `, waits for ${row.until}`}`));
  return [
    { key: "flagged" as const, state: "flagged" as const, lead: "Flagged", problems: flagged },
    { key: "late" as const, state: "late" as const, lead: "Late", problems: late },
  ].filter((group) => group.problems.length > 0);
}

/** The agenda without the rows that are problems: the calm list that follows the block. */
export function withoutProblems(agenda: Agenda, groups: readonly ProblemGroup[]): Agenda {
  const gone = new Set(groups.flatMap((group) => group.problems.map((problem) => problem.key)));
  const kept = agenda.groups.map((group): AgendaGroup => ({ ...group, rows: group.rows.filter((row) => !gone.has(row.key)) })).filter((group) => group.rows.length > 0);
  return { ...agenda, groups: kept, waiting: agenda.waiting.filter((row) => !gone.has(row.key)) };
}

/** How many items the groups hold. */
export function problemTotal(groups: readonly ProblemGroup[]): number {
  return groups.reduce((sum, group) => sum + group.problems.length, 0);
}

const HEAD_STATES = {
  waits: { term: "ritual", state: "waiting for you", after: true },
  failed: { term: "ritual", state: "failed", after: true },
  late: { term: "ritual", state: "late", after: true },
} as const;

/** The counted parts of the headline of the Rituals section: "1 ritual waiting for you, 2 rituals late". Each part links to the block of problems. */
export function ritualHeadParts(groups: readonly ProblemGroup[], ws: string | null): HeadlinePart[] {
  const to: Target = { to: "section", ws, section: "rituals", hash: ATTENTION_ANCHOR };
  return groups.flatMap((group) => (group.key === "flagged" ? [] : [{ count: group.problems.length, ...HEAD_STATES[group.key], to }]));
}

/** The counted parts of the headline of the Vigils section: "2 flagged vigils, 1 late vigil". */
export function vigilHeadParts(groups: readonly ProblemGroup[], ws: string | null): HeadlinePart[] {
  const to: Target = { to: "section", ws, section: "vigils", hash: ATTENTION_ANCHOR };
  return groups.map((group) => ({ count: group.problems.length, term: "vigil" as const, state: group.key === "flagged" ? "flagged" : "late", after: group.key === "late", to }));
}

/** "need a look" with the verb that agrees with the count. */
export function lookVerb(total: number): string {
  return total === 1 ? "needs a look" : "need a look";
}

/** Rows a list page shows before its "and n more" link (0.145.0). */
export const LIST_CAP = 50;

/** Whether the address asks for the whole list (`?all=1`): the target of "and n more". */
export function readAll(params: { get(name: string): string | null }): boolean {
  return params.get("all") === "1";
}

/** The address of a list page with the whole list: the same filters and `all=1`. */
export function withAll(address: string): string {
  return `${address}${address.includes("?") ? "&" : "?"}all=1`;
}
