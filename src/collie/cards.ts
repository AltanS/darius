/**
 * Question cards (0.152.0, docs/collie.md): what one card for one hold looks like, and how its answer is read.
 * Pure: no SDK call, no ledger read, and no value import of the SDK, so src/core/alerts.ts may ask `cardFor` whether
 * a hold gets a card without loading the SDK. src/collie/agent.ts raises the card and hands the answer to the shared answer
 * path (src/runner/answer-held.ts).
 *
 * One card per hold, for the K questions of the current hold (numbered from `holdFrom + 1`, as `run answer` numbers
 * them): K = 1 is a `text` card, K = 2 to 6 a `form` with one required text field per question, labelled
 * `Question N`. More than 6 questions, an empty question, or a text that does not fit the SDK's limits after it was
 * clipped give no card: the held notice of 0.149.0 stays the only way to see them. The full questions go into the
 * card's `reason`, each cleaned, masked and clipped so all fit 2 KiB, and they stay in the notice item.
 */

import { existsSync, readFileSync } from "node:fs";

import { answerProblem, type QuestionAnswer } from "../core/answers.ts";
import { safeText } from "../core/transcript.ts";
import { isRecord, parseJson } from "./json.ts";
import type { CardAnswer, CardInput } from "./sdk.ts";

/** The longest answer, in characters: the CLI's limit (src/core/answers.ts, ANSWER_MAX). */
export const CARD_ANSWER_MAX = 500;
/** The most questions one card holds: the SDK's limit of a form. */
export const CARD_MAX_QUESTIONS = 6;
/** The SDK's limits, in bytes or characters as the wire counts them (WIRE.md 7.14). */
export const REASON_BYTES = 2048;
export const TITLE_BYTES = 256;
export const LABEL_BYTES = 128;
export const PUSH_TITLE_CHARS = 60;
export const PUSH_LINE_CHARS = 120;
/** The `who` of an answer from the phone, on the `run.answered` lines and the resume. */
export const PHONE_WHO = "collie:phone";

/** The notices of the answer path. */
export const NOT_USABLE = "The answer was not usable. Answer again.";
export const SAVED_CONTINUES = "Answer saved. The run continues.";
export const SAVED_SOON = "Answer saved. The run starts again soon.";
export const ANSWERED_ELSEWHERE = "The run was already answered elsewhere.";

/** The questions of one hold, as the agent knows them. */
export interface HoldQuestions {
  /** The run id: the pane id. */
  run: string;
  holdFrom: number;
  questions: readonly string[];
}

/** One card ready for `pane.ask`, and the question numbers its answer fills, in order. */
export interface Card {
  input: CardInput;
  numbers: number[];
}

const encoder = new TextEncoder();

function bytesOf(text: string): number {
  return encoder.encode(text).length;
}

/** `text` cut to at most `max` bytes, with `…` when cut. */
export function clipBytes(text: string, max: number): string {
  if (bytesOf(text) <= max) return text;
  let out = "";
  for (const char of text) {
    if (bytesOf(out + char) > max - 3) break;
    out += char;
  }
  return `${out}…`;
}

/** `text` cut to at most `max` characters (code points), with `…` when cut. */
function clipChars(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/** One question as the card shows it: one line, cleaned and masked. */
function cleanQuestion(text: string): string {
  return safeText(text, 4000).replaceAll(/\s+/gu, " ").trim();
}

/** The toolCallId of a hold's card, and of its k-th raise after an answer that was not usable. */
export function cardCallId(holdFrom: number, retry = 0): string {
  return retry === 0 ? `hold-${String(holdFrom)}` : `hold-${String(holdFrom)}-r${String(retry)}`;
}

/** The field id of question `n` in a form. */
export function fieldId(n: number): string {
  return `q${String(n)}`;
}

/** Every question numbered, clipped so the whole text fits REASON_BYTES; undefined when it cannot fit. */
function reasonOf(numbers: readonly number[], texts: readonly string[]): string | undefined {
  const prefixes = numbers.map((n) => `${String(n)}. `);
  const fixed = prefixes.reduce((sum, prefix) => sum + bytesOf(prefix), 0) + (numbers.length - 1);
  const each = Math.floor((REASON_BYTES - fixed) / numbers.length);
  if (each < 8) return undefined;
  const reason = texts.map((text, index) => `${prefixes[index] ?? ""}${clipBytes(text, each)}`).join("\n");
  return bytesOf(reason) <= REASON_BYTES ? reason : undefined;
}

/**
 * The card for one hold, or undefined when the hold gets none (no question, more than CARD_MAX_QUESTIONS, an empty
 * question, a text that does not fit). `title` is the ritual's title, already cleaned; `itemId` the held notice's id,
 * already safe (src/collie/agent.ts, heldItemId).
 */
export function cardFor(hold: HoldQuestions, title: string, itemId: string, retry = 0): Card | undefined {
  const count = hold.questions.length;
  if (count === 0 || count > CARD_MAX_QUESTIONS) return undefined;
  const texts = hold.questions.map(cleanQuestion);
  if (texts.some((text) => text === "")) return undefined;
  const numbers = texts.map((_, index) => hold.holdFrom + index + 1);
  const reason = reasonOf(numbers, texts);
  if (reason === undefined) return undefined;
  const ritual = title.replaceAll(/\s+/gu, " ").trim() || "A ritual";
  const what = count === 1 ? "1 question" : `${String(count)} questions`;
  const cardTitle = `${clipBytes(ritual, TITLE_BYTES - bytesOf(`: ${what}`))}: ${what}`;
  const waits = " waits for you";
  const push = { title: `${clipChars(ritual, PUSH_TITLE_CHARS - waits.length)}${waits}`, line: clipChars(texts[0] ?? "", PUSH_LINE_CHARS) };
  const base = { toolCallId: cardCallId(hold.holdFrom, retry), title: cardTitle, itemId, reason, push };
  const fits = bytesOf(cardTitle) <= TITLE_BYTES && [...push.title].length <= PUSH_TITLE_CHARS && [...push.line].length <= PUSH_LINE_CHARS;
  if (!fits) return undefined;
  if (count === 1) return { input: { ...base, kind: "text", maxLength: CARD_ANSWER_MAX }, numbers };
  const fields = numbers.map((n) => ({ id: fieldId(n), label: `Question ${String(n)}`, kind: "text" as const, required: true, maxLength: CARD_ANSWER_MAX }));
  if (fields.some((field) => bytesOf(field.label) > LABEL_BYTES)) return undefined;
  return { input: { ...base, kind: "form", fields }, numbers };
}

/** An answer text made plain: every run of whitespace one blank, no control character, trimmed. */
export function normaliseAnswer(text: string): string {
  return text
    .replaceAll(/[^\P{Cc}\s]/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/**
 * The answers a card's reply gives, one per question number, normalised; undefined when one is not usable (empty,
 * over CARD_ANSWER_MAX, not a text, missing).
 */
export function answersOf(card: Pick<Card, "numbers">, reply: CardAnswer): QuestionAnswer[] | undefined {
  const raw: (string | undefined)[] = [];
  if ("text" in reply) raw.push(reply.text);
  if ("values" in reply) {
    for (const n of card.numbers) {
      const value = reply.values[fieldId(n)];
      // A text field answers with one string; a list (choice) or a boolean (toggle) is no answer here.
      raw.push(value === undefined || Array.isArray(value) || value === true || value === false ? undefined : value);
    }
  }
  if (raw.length !== card.numbers.length) return undefined;
  const answers: QuestionAnswer[] = [];
  for (const [index, value] of raw.entries()) {
    const n = card.numbers[index];
    if (value === undefined || n === undefined) return undefined;
    const text = normaliseAnswer(value);
    if (text.length > CARD_ANSWER_MAX || answerProblem(text) !== null) return undefined;
    answers.push({ n, text });
  }
  return answers;
}

/**
 * The ledger's answers of a hold in the card's shape, for `decideAsk`: the text of a text card, the values of a form.
 * Undefined when they do not fit it (a question without an answer, an answer over CARD_ANSWER_MAX).
 */
export function replyOfLedger(card: Pick<Card, "numbers">, answers: ReadonlyMap<number, string>): CardAnswer | undefined {
  const texts = card.numbers.map((n) => answers.get(n));
  if (texts.some((text) => text === undefined || text === "" || [...text].length > CARD_ANSWER_MAX)) return undefined;
  if (card.numbers.length === 1) return { text: texts[0] ?? "" };
  return { values: Object.fromEntries(card.numbers.map((n, index) => [fieldId(n), texts[index] ?? ""])) };
}

/** The notice after a refused resume. */
export function resumeRefused(reason: string): string {
  return `Answer saved. The resume was refused: ${reason.replace(/[.\s]+$/u, "")}.`;
}

/** The run dir's note of the holds whose cards reached the raise cap: darius sends its own push for them. */
export const CARD_NOTE = "collie-cards.json";

/** The holds (by `holdFrom`) in a run dir's CARD_NOTE whose cards reached the raise cap; none when it does not read. */
export function cappedHolds(file: string): number[] {
  if (!existsSync(file)) return [];
  try {
    const parsed = parseJson(readFileSync(file, "utf8"));
    const capped = isRecord(parsed) ? parsed.capped : undefined;
    return Array.isArray(capped) ? capped.filter((entry): entry is number => Number.isInteger(entry)) : [];
  } catch {
    return [];
  }
}
