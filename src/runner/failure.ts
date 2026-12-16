/**
 * Why a run failed on its login or on a limit (0.146.0, GitHub issue 3). After a
 * run that the harness ended without completing or holding, darius reads the
 * harness's final result object (Claude Code's last `result` event) and names
 * one of five reasons:
 *
 *   key-rejected  the provider refused the API key (401 or 403 on a key run).
 *                 The runner checks the key live once; a confirmed rejection
 *                 blocks it (src/core/keys.ts, checkKey).
 *   no-credit     an API error with a credit status (402, billing_error) or an
 *                 API error status with the credit words, on a key run. The key
 *                 is blocked for 24 hours, so darius tries again once a day.
 *   plan-limit    the Claude plan login hit its usage limit ("You've hit your
 *                 weekly limit · resets Dec 2, 2am"). The plan login of this
 *                 host is blocked until the reset, at most 8 days.
 *   rate-limit    a 429 that is not the plan's limit: too many requests for now.
 *                 No block.
 *   spend-limit   the harness stopped the run at its spend limit
 *                 (`--max-budget-usd`: subtype `error_max_budget_usd`,
 *                 terminal_reason `budget_exhausted`). No block.
 *
 * WHAT IT READS. Only the structured fields of the final result object:
 * `is_error`, `subtype`, `terminal_reason`, `api_error_status` and
 * `api_error_type`. Words (the plan limit, the credit text, the auth text) are
 * read only from its `result` field, and only when `is_error` is true and the
 * result is an API error. `permission_denials`, `errors`, raw stdout and stderr
 * are never read: they can hold what the model wrote, and a model must not be
 * able to block a key or a login with its own text. A run that darius stopped
 * at its timeout is never classified.
 *
 * THE REASON OF EVERY FAILED RUN (0.150.0). `RunReason` is a superset of the five
 * words above, and `decideReason` names one for any failed run that the runner
 * ends itself, from the same facts the failure blob's prose uses
 * (`failureBlob` in src/runner/run-due.ts reads it, so word and prose cannot
 * disagree). The run.completed line carries it as `reason`; `failure` stays the
 * trigger for key and login blocks. Three equal ritual-level reasons in a row block
 * the ritual (src/runner/ritual-block.ts); `RITUAL_LEVEL_REASONS` and
 * `NOT_RITUAL_LEVEL_REASONS` below are the two lists.
 *
 * The reset time is read in the host's time zone, as the harness writes it for
 * the host. A text with no time it can read, or a time in the past or more than
 * 8 days ahead, blocks for 60 minutes. `text` is one plain sentence for the
 * failed run's reason; it never holds a key, and the harness's own words are
 * clipped.
 */

import type { JsonValue } from "../core/model.ts";
import type { RunLoginKind } from "../core/model.ts";

/** The reasons this module names. */
export type FailureReason = "key-rejected" | "no-credit" | "plan-limit" | "rate-limit" | "spend-limit";

export interface FailureClass {
  reason: FailureReason;
  /** One plain sentence: what happened and until when. */
  text: string;
  /** What the harness said in its `result` field, clipped; empty when it said nothing there. */
  said: string;
  /** plan-limit: when the plan login works again. no-credit: when darius tries the key again. */
  until?: Date;
}

/** What the classifier reads of a finished launch: the final result object and nothing else of its output. */
export interface FailureInput {
  result: { readonly [key: string]: JsonValue } | null;
  login: RunLoginKind;
  /** darius stopped the harness at the run timeout: never a key or limit failure. */
  timedOut: boolean;
  /** The spend limit the run got (`--max-budget-usd`), for the spend-limit sentence. */
  limitUsd?: number | undefined;
  /** Replaces the key in the harness's words before they are clipped (src/runner/run-due.ts, scrubSecret). */
  redact?: ((text: string) => string) | undefined;
}

/** How long a plan block holds when the text names no reset time darius can use. */
export const PLAN_BLOCK_FALLBACK_MS = 60 * 60_000;
/** The longest plan block darius believes: a later reset time is read as no reset time. */
export const PLAN_BLOCK_MAX_MS = 8 * 24 * 3_600_000;
/** How long a no-credit block holds before darius tries the key again (a start with no credit costs nothing). */
export const NO_CREDIT_RETRY_MS = 24 * 3_600_000;
const SAID_MAX = 300;

/** The plan limit family: "You've hit your weekly limit", "You're out of extra usage", "5-hour limit reached". It also needs the reset words. */
const PLAN_LIMIT_TEXT = /\bhit your (?:[\w-]+ )*limit\b|\bout of (?:extra )?usage\b|\b(?:5|five)-hour limit reached\b/iu;
const RESET_WORD = /\bresets?\b/iu;
const CREDIT_TEXT = /credit balance is too low|insufficient (?:credit|funds|balance)|purchase (?:more )?credits/iu;
const AUTH_WORDS = /invalid (?:x-)?api[ -]?key|failed to authenticate|invalid bearer token/iu;
/** The harness's own words for a bad login, for a result without `api_error_status`. */
const AUTH_TEXT = /\b401\b[^\n]{0,80}\b(?:OAuth|token|authenticat)|Failed to authenticate|Invalid API key|Please run \/login/iu;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const RESET_AT = /resets?\s+(?:at\s+|on\s+)?(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)\b/iu;
/** The older Claude Code form: `Claude AI usage limit reached|1764633600`. */
const RESET_EPOCH = /usage limit reached\|(\d{10})\b/iu;

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** One line of at most SAID_MAX characters; `redact` runs before and after the cut, so a key cut in half is replaced too. */
function clip(text: string, redact: (text: string) => string): string {
  const one = redact(text.replaceAll(/\s+/gu, " ").trim());
  return one.length > SAID_MAX ? `${redact(one.slice(0, SAID_MAX - 1))}…` : one;
}

/**
 * The reset time a plan limit text names, in the host's time zone: `resets Dec 2, 2am`,
 * `resets 4:30pm`, or the epoch form. A date without a year is the next one after `now`
 * less a day; a time without a date is the next such time after `now`. Undefined when the
 * text names none.
 */
export function parsePlanReset(text: string, now: Date): Date | undefined {
  const epoch = RESET_EPOCH.exec(text);
  if (epoch?.[1] !== undefined) return new Date(Number(epoch[1]) * 1000);
  const match = RESET_AT.exec(text);
  if (match === null) return undefined;
  const [, monthWord, dayText, hourText = "", minuteText, half = ""] = match;
  const hour12 = Number(hourText);
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  if (hour12 < 1 || hour12 > 12 || minute > 59) return undefined;
  const hour = (hour12 % 12) + (half.toLowerCase() === "pm" ? 12 : 0);
  if (monthWord === undefined || dayText === undefined) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
    return today.getTime() > now.getTime() ? today : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, minute);
  }
  const month = MONTHS.indexOf(monthWord.toLowerCase());
  const day = Number(dayText);
  if (month === -1 || day < 1 || day > 31) return undefined;
  const thisYear = new Date(now.getFullYear(), month, day, hour, minute);
  const dayAgo = now.getTime() - 24 * 3_600_000;
  return thisYear.getTime() >= dayAgo ? thisYear : new Date(now.getFullYear() + 1, month, day, hour, minute);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** A reset time as people read it on this host: `2026-12-02 02:00`. */
export function localWhen(at: Date): string {
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The words of a plan limit: the family and its reset words, or the older epoch form. */
export function isPlanLimitText(text: string): boolean {
  return (PLAN_LIMIT_TEXT.test(text) && RESET_WORD.test(text)) || RESET_EPOCH.test(text);
}

/** A spend limit as one short number: `5`, `0.75`. */
function usdWords(limit: number): string {
  return limit >= 0.01 ? String(Number(limit.toFixed(2))) : String(limit);
}

/** The structured fields of the final result object that classification reads. */
interface ResultFields {
  status: number | undefined;
  type: string;
  /** The `result` text; empty unless the result is an API error. */
  words: string;
  said: string;
}

/**
 * The reason a failed run gives, or undefined when it failed for another reason (then the
 * runner's own reasons apply: auth-failed, a timeout, an exit code). Reads only the final
 * result object (the module header says which fields). A result whose `is_error` is not
 * true, a missing result and a run darius stopped at its timeout are never classified.
 */
export function classifyFailure(input: FailureInput, now: Date): FailureClass | undefined {
  const { result } = input;
  if (input.timedOut || result === null || result.is_error !== true) return undefined;
  if (result.subtype === "error_max_budget_usd" || result.terminal_reason === "budget_exhausted") {
    const limit = input.limitUsd === undefined ? "" : ` of ${usdWords(input.limitUsd)} USD`;
    return { reason: "spend-limit", said: "", text: `The run stopped at its spend limit${limit}.` };
  }
  const status = isNumber(result.api_error_status) ? result.api_error_status : undefined;
  const type = isText(result.api_error_type) ? result.api_error_type : "";
  // A normal turn limit, a permission denial or any other end that is not an API error is never read for words.
  const isApiError = result.terminal_reason === "api_error" || status !== undefined || type !== "";
  if (!isApiError) return undefined;
  const words = isText(result.result) ? result.result : "";
  const redact = input.redact ?? ((text: string): string => text);
  const fields: ResultFields = { status, type, words, said: clip(words, redact) };
  if (input.login === "key") return keyFailure(fields, now);
  return planFailure(fields, now);
}

function keyFailure(at: ResultFields, now: Date): FailureClass | undefined {
  const { status, type, words, said } = at;
  const rejected = { reason: "key-rejected", said, text: `The provider rejected the API key (${status === undefined ? "authentication error" : `HTTP ${String(status)}`}); darius checks it once more and blocks it when the check confirms.` } as const;
  if (status === 401 || status === 403 || type === "authentication_error" || type === "permission_error") return rejected;
  if (status === 402 || type === "billing_error" || (status !== undefined && CREDIT_TEXT.test(words))) {
    const until = new Date(now.getTime() + NO_CREDIT_RETRY_MS);
    return { reason: "no-credit", said, until, text: `The provider says the API key has no credit left, so darius blocked the key until ${localWhen(until)}; it tries again then, and a check that sees credit or darius key unblock ends the block sooner.` };
  }
  if (status === 429 || type === "rate_limit_error") {
    return { reason: "rate-limit", said, text: "The provider limited the rate of requests for the API key (HTTP 429); the key is not blocked, and the next due run tries again." };
  }
  if (status === undefined && AUTH_WORDS.test(words)) return rejected;
  return undefined;
}

/** The reset time darius uses: the parsed one when it is ahead and at most 8 days away, else undefined. */
function usableReset(words: string, now: Date): Date | undefined {
  const reset = parsePlanReset(words, now);
  if (reset === undefined) return undefined;
  const ahead = reset.getTime() - now.getTime();
  return ahead > 0 && ahead <= PLAN_BLOCK_MAX_MS ? reset : undefined;
}

function planFailure(at: ResultFields, now: Date): FailureClass | undefined {
  const { status, words, said } = at;
  const isLimit = isPlanLimitText(words);
  if (!isLimit && status !== 429) return undefined;
  if (!isLimit) {
    return { reason: "rate-limit", said, text: "The provider limited the rate of requests for the plan login (HTTP 429); nothing is blocked, and the next due run tries again." };
  }
  const reset = usableReset(words, now);
  const until = reset ?? new Date(now.getTime() + PLAN_BLOCK_FALLBACK_MS);
  const when = localWhen(until);
  const text =
    reset === undefined
      ? `The Claude plan login hit its usage limit and gave no reset time darius can use, so plan runs on this host wait until ${when}.`
      : `The Claude plan login hit its usage limit, so plan runs on this host wait until it resets at ${when}.`;
  return { reason: "plan-limit", said, text, until };
}

// --- the reason of every failed run (0.150.0) --------------------------------------------

/**
 * Why a run failed, in one word: the five of `FailureReason`, and what the runner knows
 * beyond them. `no-hand-in`: the harness ended and the run neither completed nor held.
 * `timeout`: darius stopped it at the run timeout. `auth-failed`: the harness could not
 * log in. `box-broken`: the box could not run it. `not-started`: a spawn error or exit 127.
 * `turn-limit`: the result's subtype is `error_max_turns` (Claude Code 2.1.332, measured: `is_error` true, no `result`
 * key, an `errors` array, exit 1). `harness-error`: the subtype is `error_during_execution`, or the result says
 * `is_error` and no other class matched. `unknown`: no word fits; only a
 * reader of a line with no reason writes it down (the runner always has a better word).
 */
export type RunReason = FailureReason | "no-hand-in" | "timeout" | "auth-failed" | "box-broken" | "not-started" | "turn-limit" | "harness-error" | "unknown";

/** Every word, in the order the docs list them. */
export const RUN_REASONS: readonly RunReason[] = [
  "key-rejected", "no-credit", "plan-limit", "rate-limit", "spend-limit",
  "no-hand-in", "timeout", "auth-failed", "box-broken", "not-started", "turn-limit", "harness-error", "unknown",
];

/**
 * The two lists that decide whether three equal failures block a ritual. A RITUAL-LEVEL reason says the ritual
 * itself is the likely cause (it never hands in, runs too long, spends too much, needs too many turns), so the same run
 * on the next day fails the same way and costs a model session each time: three in a row stop it. The others are faults
 * of a login, a key, the provider or the host, and none of them says anything about the ritual: a limit that resets,
 * a key that was rejected, a box that did not build (`box-broken`), a harness that is not installed (`not-started`), an error result
 * that also covers a provider outage or a network fault (`harness-error`), and a word that says nothing (`unknown`). Some have their own
 * blocks or alerts (src/runner/login.ts, the `box-broken` skip). Blocking the ritual on top of them would hide the real cause
 * and leave the ritual stopped after the one fix outside it.
 */
export const RITUAL_LEVEL_REASONS: ReadonlySet<RunReason> = new Set<RunReason>(["no-hand-in", "timeout", "spend-limit", "turn-limit"]);
export const NOT_RITUAL_LEVEL_REASONS: ReadonlySet<RunReason> = new Set<RunReason>(["plan-limit", "rate-limit", "key-rejected", "no-credit", "auth-failed", "box-broken", "not-started", "harness-error", "unknown"]);

/** One plain sentence per reason, for the blob, the candle and `darius doctor`. */
export const REASON_WORDS = {
  "key-rejected": "The provider rejected the API key.",
  "no-credit": "The API key has no credit left.",
  "plan-limit": "The Claude plan login hit its usage limit.",
  "rate-limit": "The provider limited the rate of requests.",
  "spend-limit": "The run stopped at its spend limit.",
  "no-hand-in": "The harness ended, and the run neither completed nor held.",
  timeout: "darius stopped the run after the run timeout.",
  "auth-failed": "The harness could not log in on this host.",
  "box-broken": "The box could not run the harness.",
  "not-started": "The harness did not start.",
  "turn-limit": "The run used all its turns before it completed or held.",
  "harness-error": "The harness ended with an error result.",
  unknown: "darius could not tell why the run failed.",
} satisfies Record<RunReason, string>;

export function isRunReason(value: JsonValue | undefined): value is RunReason {
  return typeof value === "string" && RUN_REASONS.some((reason) => reason === value);
}

const FAILURE_REASONS: ReadonlySet<RunReason> = new Set<RunReason>(["key-rejected", "no-credit", "plan-limit", "rate-limit", "spend-limit"]);

function isFailureReason(value: JsonValue | undefined): value is FailureReason {
  return isRunReason(value) && FAILURE_REASONS.has(value);
}

/** True when three equal failures of this reason block the ritual. */
export function isRitualLevel(reason: RunReason): boolean {
  return RITUAL_LEVEL_REASONS.has(reason);
}

/** What `decideReason` reads of a finished launch: the facts the failure blob's prose uses. */
export interface ReasonFacts {
  /** `classifyFailure`'s reason, when it named one. */
  failure: FailureReason | undefined;
  /** The harness's own words for a bad login were found (`authFailure` in src/runner/run-due.ts). */
  isAuthFailure: boolean;
  /** The surface could not prove the box (`LaunchResult.boxBroken`). */
  isBoxBroken: boolean;
  /** The harness did not start (`LaunchResult.spawnError`). */
  isSpawnError: boolean;
  exitCode: number | null;
  timedOut: boolean;
  /** The harness's final result object; only `subtype` and `is_error` are read. */
  result: { readonly [key: string]: JsonValue } | null;
  /** Some result of the process, not only the last, said the turns ran out (0.151.0, ResultFacts.isTurnLimit). */
  isTurnLimit?: boolean | undefined;
}

/**
 * The one word for a run the runner ends as failed. The order is the order of the blob's
 * prose: a login or limit class, a login failure, a broken box, a spawn error or exit 127,
 * a timeout, then what the result says (the turn limit, or any other error), else the
 * plain case, no hand-in. A login failure counts only when the harness started in a box
 * that held.
 */
export function decideReason(facts: ReasonFacts): RunReason {
  if (facts.failure !== undefined) return facts.failure;
  if (facts.isAuthFailure && !facts.isBoxBroken && !facts.isSpawnError) return "auth-failed";
  if (facts.isBoxBroken) return "box-broken";
  if (facts.isSpawnError || facts.exitCode === 127) return "not-started";
  if (facts.timedOut) return "timeout";
  if (facts.isTurnLimit === true || facts.result?.subtype === "error_max_turns") return "turn-limit";
  if (facts.result?.subtype === "error_during_execution" || facts.result?.is_error === true) return "harness-error";
  return "no-hand-in";
}

/**
 * The harness's error text when the run failed on its login (0.136.0), else
 * undefined. Claude Code's result JSON carries `api_error_status`; stdout
 * and stderr are read too, for a harness or version that has no such field.
 */
export function authFailure(
  launch: { stdout: string; stderrTail?: string | undefined },
  facts: { result: { readonly [key: string]: JsonValue } | null },
): string | undefined {
  const result = facts.result;
  const status = result?.api_error_status;
  const text = isText(result?.result) ? result.result : "";
  if (status === 401 || status === 403) return text !== "" ? text : `API error ${String(status)}`;
  // A session that did its work may quote such words; only a run that ended on an error is read for them.
  if (result !== null && result.is_error !== true) return undefined;
  for (const source of [text, launch.stdout.slice(-8192), launch.stderrTail ?? ""]) {
    const match = AUTH_TEXT.exec(source);
    if (match !== null) return source.slice(Math.max(0, match.index - 40), match.index + 160).trim();
  }
  return undefined;
}

/**
 * The reason a reader shows for a failed run: its own `reason` field, else `failure` (a line
 * from before 0.150.0 that a login or limit failed), else `unknown`.
 */
export function readReason(line: { readonly [key: string]: JsonValue | undefined }): RunReason {
  if (isRunReason(line.reason)) return line.reason;
  if (isFailureReason(line.failure)) return line.failure;
  return "unknown";
}
