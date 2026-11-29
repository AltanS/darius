/**
 * The words of the detail pages (0.145.0): the state mark of a state word
 * that the pages still get as a `Badge`, and the one sentence under the title
 * of a run, a ritual, a vigil and a candle that says what needs a look, the
 * problem first. Pure: the tests read the sentences as plain text.
 */

import type { CandleRow, RitualRow, RunRow, VigilRow } from "../../../src/web/api.ts";
import { candleState, STATE_MARKS, type BadgeMark, type StateKey } from "./state-marks.ts";
import { STATE_WORDS } from "./terms.ts";
import type { Badge } from "./tone.ts";

/** The label of a badge that has its own state key: the key keeps its shape, the label its words. */
const LABEL_STATES: ReadonlyArray<readonly [RegExp, StateKey]> = [
  [new RegExp(`^${STATE_WORDS.waits}$`, "iu"), "waits"],
  [/^(running|starting)$/iu, "running"],
  [/^flagged$/iu, "flagged"],
  [/^(failed|check broken)$/iu, "failed"],
  [/^in progress$/iu, "in-progress"],
  [/^complete$/iu, "ok"],
  [/^due today$/iu, "due-today"],
  [/^\d+ days? late$/iu, "late"],
  [/^checking$/iu, "checking"],
  [/^pending$/iu, "waits"],
  [/^paused/iu, "off"],
];

/** The mark of a badge: the state whose words it says, else the shape of its tone. The words and the tone stay the badge's own. */
export function markOf(badge: Badge): BadgeMark {
  // "Not started" is a refused start (bad) of a run and a milestone no work began (quiet).
  if (/^not started$/iu.test(badge.label)) return { state: badge.tone === "bad" ? "failed" : "not-started", label: badge.label, tone: badge.tone };
  const found = LABEL_STATES.find(([pattern]) => pattern.test(badge.label));
  if (found !== undefined) return { state: found[1], label: badge.label, tone: badge.tone };
  const fallback: StateKey = badge.tone === "ok" ? "ok" : badge.tone === "wait" ? "waits" : badge.tone === "bad" ? "failed" : badge.tone === "run" ? "running" : badge.tone === "late" ? "late" : badge.tone === "gold" ? "schedule" : "quiet";
  return { state: fallback, label: badge.label, tone: badge.tone };
}

function questionsText(count: number): string {
  return count === 1 ? "1 question" : `${String(count)} questions`;
}

/** What a run page says first. `asks` is how many questions wait for an answer (a held run, or a result nobody answered). */
export function runHeadline(run: Pick<RunRow, "phase" | "outcome" | "acknowledged">, asks: number, stuck: boolean): string {
  if (asks > 0) return `This run waits for your answer to ${questionsText(asks)}.`;
  if (run.phase === "held") return "This run waits for your answer, but it has no question.";
  if (run.phase === "running") return stuck ? "This run is still running and may be stuck." : "This run is running now. Nothing needs you.";
  if (run.outcome === "failed" || run.outcome === "abandoned") {
    const word = run.outcome === "failed" ? "failed" : "was abandoned";
    return run.acknowledged === null ? `This run ${word}. darius does not retry it, and nobody has seen it yet.` : `This run ${word}. Someone has seen it.`;
  }
  return run.outcome === "complete" ? "This run is complete. Nothing needs you." : "This run is closed. Nothing needs you.";
}

/** What a ritual page says first: the run that waits, the failure, then the schedule. */
export function ritualHeadline(row: Pick<RitualRow, "heldRun" | "openRun" | "failedToday" | "overdueDays" | "lifecycle"> & { blocked?: RitualRow["blocked"] }, asks: number, manual: boolean): string {
  const problems: string[] = [];
  if (row.blocked !== undefined && row.blocked !== null) problems.push("three equal failures blocked it");
  if (row.heldRun !== null) problems.push("a run waits for your answer");
  else if (asks > 0) problems.push(`the last report asks ${questionsText(asks)}`);
  if (row.failedToday !== null && row.failedToday.acknowledged === null) problems.push("a run failed today");
  if (row.overdueDays > 0) problems.push(row.overdueDays === 1 ? "it is 1 day late" : `it is ${String(row.overdueDays)} days late`);
  if (problems.length > 0) {
    const text = problems.join(", ");
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  }
  if (manual) return "You run this ritual by hand. Nothing needs you.";
  if (row.openRun !== null) return "A run is going now. Nothing needs you.";
  return row.lifecycle === "active" ? "Nothing needs you. The timer starts it when it is due." : `This ritual is ${row.lifecycle}. Nothing needs you.`;
}

/** What a vigil page says first: the failed step, or why it is quiet. */
export function vigilHeadline(row: Pick<VigilRow, "state" | "flagged" | "paused" | "failKind" | "verdict">, failure: { index: number; exit: number | null } | null): string {
  if (row.state === "closed") return `This vigil is closed${row.verdict === null ? "" : `: ${row.verdict}`}. Nothing needs you.`;
  if (row.flagged && failure !== null) {
    const exit = failure.exit === null || failure.exit === 0 ? "" : `, exit ${String(failure.exit)}`;
    if (row.failKind === "pending") return `Step ${String(failure.index)} fails as expected while the event is still ahead${exit}.`;
    return `Step ${String(failure.index)} failed${exit}. Check it now.`;
  }
  if (row.flagged) return "This vigil is flagged. Check it now.";
  if (row.paused) return "This vigil is paused. Nothing needs you.";
  return "This vigil is open and nothing is wrong.";
}

/** What a candle page says first: its state, then what is asked of you. */
export function candleHeadline(row: Pick<CandleRow, "status">, canDecide: boolean): string {
  const state = candleState(row.status);
  if (row.status === "lit") return canDecide ? "This candle burns and waits for your decision." : "This candle burns, and no decision is open here.";
  return `This candle is ${STATE_MARKS[state].word}. Nothing needs you.`;
}

/** A phrase of a detail headline that links to a block of the same page: the block is the `hash` (the id of its section). */
export interface HeadlineLink {
  phrase: string;
  hash: string;
}

/** The links of a run headline: the answer to the block that asks it, the failure to "What happens next" when the page has that block. */
export function runHeadlineLinks(run: Pick<RunRow, "phase" | "outcome">, asks: number, blocks: { next: boolean }): HeadlineLink[] {
  if (asks > 0 || run.phase === "held") return [{ phrase: "your answer", hash: run.phase === "held" ? "needs" : "questions" }];
  if (!blocks.next) return [];
  if (run.outcome === "failed") return [{ phrase: "failed", hash: "next" }];
  return run.outcome === "abandoned" ? [{ phrase: "was abandoned", hash: "next" }] : [];
}

/** The links of a ritual headline: what waits for an answer to the Needs you block, the failure to "What happens next" when the page has it. */
export function ritualHeadlineLinks(row: Pick<RitualRow, "heldRun" | "failedToday">, asks: number, blocks: { next: boolean }): HeadlineLink[] {
  const links: HeadlineLink[] = [];
  if (row.heldRun !== null) links.push({ phrase: "a run waits for your answer", hash: "needs" });
  else if (asks > 0) links.push({ phrase: `the last report asks ${questionsText(asks)}`, hash: "needs" });
  if (blocks.next && row.failedToday !== null && row.failedToday.acknowledged === null) links.push({ phrase: "a run failed today", hash: "next" });
  return links;
}

/** The link of a vigil headline: the failed step to the Why flagged block. */
export function vigilHeadlineLinks(row: Pick<VigilRow, "state" | "flagged">, failure: { index: number } | null): HeadlineLink[] {
  if (row.state === "closed" || !row.flagged) return [];
  return [{ phrase: failure === null ? "flagged" : `Step ${String(failure.index)}`, hash: "why-flagged" }];
}

/** The link of a candle headline: the burning candle to the Decide block. */
export function candleHeadlineLinks(row: Pick<CandleRow, "status">, canDecide: boolean): HeadlineLink[] {
  return row.status === "lit" && canDecide ? [{ phrase: "waits for your decision", hash: "decide" }] : [];
}
