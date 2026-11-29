/**
 * The two ledger lines every writer of a candle shares (0.150.0): `candle.lit` and the
 * `candle.blown-out` of a candle its writer owns. `darius candle light`, a failing vigil
 * (src/core/vigil-candle.ts) and a blocked ritual (src/runner/ritual-block.ts) build the same
 * line here, so the fields and the cleaning stay in one place. The candle index
 * (src/core/candle-index.ts) derives the candle from the lines.
 */

import { collectCandles, CANDLE_BLOWN_OUT, CANDLE_LIT } from "./candle-index.ts";
import { appendLine, type LedgerLineInput } from "./ledger.ts";
import { clean, TEXT_LIMITS, type Severity } from "./result.ts";
import { putBlob, type Project } from "./store.ts";

export interface LitInput {
  who: string;
  key: string;
  title: string;
  severity: Severity;
  source: string;
  /** Shown beside the title; left out when blank. */
  target?: string | undefined;
  /** The channels (`push`, `email`), an empty list for the app only; absent keeps the default. */
  deliver?: readonly string[] | undefined;
  /** The body text, kept as a blob; absent for a candle with no body. */
  body?: string | undefined;
}

/** The `candle.lit` line of `input`: control characters out and the fields clipped, the body stored as a blob. */
export function candleLitLine(project: Project, input: LitInput): LedgerLineInput {
  const line: LedgerLineInput = {
    who: input.who,
    type: CANDLE_LIT,
    key: input.key,
    title: clean(input.title, TEXT_LIMITS.title),
    severity: input.severity,
    source: input.source,
  };
  const target = clean(input.target ?? "", TEXT_LIMITS.target);
  if (target !== "") line.target = target;
  if (input.deliver !== undefined) line.deliver = [...input.deliver];
  if (input.body !== undefined) line.body_sha = putBlob(project, input.body);
  return line;
}

/** Appends the `candle.lit` line of `input`. */
export function lightCandle(project: Project, input: LitInput): void {
  appendLine(project, candleLitLine(project, input));
}

export interface BlowOutInput {
  /** The candle key; its writer lit it with `source` equal to the key. */
  key: string;
  who: string;
  note: string;
}

/**
 * Appends `candle.blown-out` for the candle `key`, when it is there, not out, and its writer lit
 * it (its source is the key): a candle of another source is never put out here. Writes nothing
 * otherwise, as the index would skip a blow-out for a candle that does not exist. Returns whether it
 * wrote. Takes the project lock itself.
 */
export function blowOutOwnCandle(project: Project, input: BlowOutInput): boolean {
  const { key } = input;
  return project.withLock((): boolean => {
    const candle = collectCandles(project).find((candidate) => candidate.key === key);
    if (candle === undefined || candle.status === "out" || candle.source !== key) return false;
    appendLine(project, { who: input.who, type: CANDLE_BLOWN_OUT, key, note: input.note });
    return true;
  });
}
