/**
 * The daily digest send (0.153.0, docs/concept.md, "Inbox and digest"): OFF by default, sent by one host once a
 * day, by push and, when chosen, by email. One run of this job makes no model call and no paid call: it reads
 * the ledgers, sends one push and one mail at most, and writes a few ledger lines.
 *
 * THE SWITCH is a `digest.daily` line in `_global`, built as `collie.agent` (src/collie/switch.ts):
 * `{ target, value, time, email }`. `target` is a host id or `*` (the default for all hosts), `value` is `"on"`,
 * `"off"` or null for "unset", `time` is the local send time `HH:MM` (default 07:30, at most 23:30, because the
 * 15-minute timer needs a batch after it on the same day), `email` says the mail goes too. (The line's own `at`
 * is the time it was written.) The newest line per target wins, a host's own line beats the `*` line, and with
 * nothing set the digest is off. A line whose target, value, time or email does not read is passed over.
 *
 * THE SEND runs only in the timer batch (`darius run-due`, src/cli/run-due.ts), after `flushAlerts`; `run now`,
 * `run resume` and `run follow-up` never send it. It sends when ALL hold: the switch is on for this host; the
 * local time is at or past the send time; this host is the watcher (below); no `digest.sent` line exists in
 * `_global` for this local day; fewer than DIGEST_MAX_TRIES `digest.try` lines exist for it; and the last
 * `digest.try` of the day is at least DIGEST_SPACING_MS old.
 *
 * THE WATCHER is the host of the stale-backup alert (`watcherHost` in src/core/alerts.ts: the smallest host id
 * among the hosts with a `_global` line under 36 hours old), chosen only among the hosts whose own effective
 * switch value is on. A host that turned it off for itself leaves the choice to the next one.
 *
 * WRITE BEFORE SEND. Before any push or mail it writes `digest.try { day, n }`. When that write fails, it sends
 * NOTHING. The try lines, not the outcome lines, count the tries, so a send whose outcome line cannot be written
 * still uses up a try, and four timer batches send at most three times. Then it builds the digest for the window
 * from the send time of the local day before to the send time of today (both from one local-time function, so a
 * day with a clock change loses and repeats no hour), sends the push (title `darius: daily digest`, the headline
 * as the line, a link to the all-workspaces Overview) and the mail of the full text, and writes
 * `digest.sent { day, channels, failed_channels? }`. A send that no channel took, or a throw while building
 * the digest, writes `digest.failed { day, error }`. When one channel worked and another failed, the day is
 * done: `digest.sent` names the channels that worked and `failed_channels`, and nothing is sent again that day.
 * A host with no channel the switch asks for sends nothing and writes nothing (`darius doctor` says why).
 *
 * WHAT STOPS A REPEAT: the `digest.sent` line of the day, which syncs; the cap of three `digest.try` lines a
 * day, 60 minutes apart; and that only the watcher sends. Two hosts with a stale view of each other can both send
 * on one day (the limit of the alerts too). The sending host is the line's own `host` field, which a payload may
 * not set.
 */

import { existsSync } from "node:fs";

import { globalLines } from "./keys.ts";
import { appendLine, defaultWho, hostId, readLedger, type LedgerLineInput } from "./ledger.ts";
import { projectDir } from "./paths.ts";
import type { JsonValue, LedgerLine } from "./model.ts";
import { activeDevices, broadcast, readPushKeys, type Notice } from "./push.ts";
import { GLOBAL_PROJECT, openProject } from "./store.ts";
import { localToday } from "./sweep.ts";
import { collectDigest, digestHeadline, digestText, type Digest } from "./digest.ts";
import { watcherHost } from "./alerts.ts";
import { readEmailSettings, scrubEmailError, sendEmail } from "./email.ts";
import { inboxLine } from "./inbox.ts";
import { clipText } from "./transcript.ts";
import { errorMessage } from "../runtime.ts";

export const DIGEST_DAILY = "digest.daily";
export const DIGEST_SENT = "digest.sent";
export const DIGEST_FAILED = "digest.failed";
/** The target of the default for all hosts. */
export const ALL_HOSTS = "*";
/** The local time of the send when the switch names none. */
export const DEFAULT_AT = "07:30";
export const DIGEST_TRY = "digest.try";
/** Tries per day, then quiet until the next day. */
export const DIGEST_MAX_TRIES = 3;
/** The next try of one day comes at the earliest this long after the last `digest.try`. */
export const DIGEST_SPACING_MS = 60 * 60_000;
/** The latest send time: the 15-minute timer needs a batch after it on the same day. */
export const LATEST_AT = "23:30";
/** The push title. */
export const DIGEST_TITLE = "darius: daily digest";
/** The web app path of the push: the Overview of all workspaces. */
export const DIGEST_URL = "/all";

export type DailyValue = "on" | "off";

export interface DailySetting {
  target: string;
  value: DailyValue;
  /** Local time `HH:MM`. */
  at: string;
  email: boolean;
  line: string;
  setAt: string;
  host: string;
  who: string;
}

export interface DailyView {
  all: DailySetting | null;
  hosts: DailySetting[];
}

export type DailyFrom = "host" | "all-hosts" | "built-in";

export interface DailyChoice {
  value: DailyValue;
  from: DailyFrom;
  at: string;
  email: boolean;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** True for `HH:MM` on a 24-hour clock. */
export function isClockTime(text: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(text);
}

/** True for a send time: `00:00` to `23:30`. */
export function isSendTime(text: string): boolean {
  return isClockTime(text) && text <= LATEST_AT;
}

/** Why a time is not a send time, in words for a usage error. */
export function sendTimeProblem(text: string): string {
  if (!isClockTime(text)) return `'${text.slice(0, 20)}' is not a time: use HH:MM, for example 07:30`;
  return `--at must be 00:00 to ${LATEST_AT}: the 15-minute timer needs a batch after the send time on the same day`;
}

function targetOfLine(line: LedgerLine): string | undefined {
  const { target } = line;
  if (!isText(target) || target === "" || target.length > 128 || /\s/u.test(target)) return undefined;
  return target;
}

function valueOfLine(line: LedgerLine): DailyValue | null | undefined {
  const { value } = line;
  if (value === null) return null;
  if (value === "on" || value === "off") return value;
  return undefined;
}

/** `at` of a line: the default when absent, the time when it reads, else undefined. */
function atOfLine(line: LedgerLine): string | undefined {
  const { time } = line;
  if (time === undefined || time === null) return DEFAULT_AT;
  return isText(time) && isSendTime(time) ? time : undefined;
}

function emailOfLine(line: LedgerLine): boolean | undefined {
  const { email } = line;
  if (email === undefined || email === null || email === false) return false;
  return email === true ? true : undefined;
}

/**
 * The settings in force, from `_global` lines in ledger order: the newest line per target wins, null unsets.
 * The line's own `at` is the time it was written, so the local send time is stored as `time`.
 */
export function dailyView(lines: readonly LedgerLine[]): DailyView {
  const byTarget = new Map<string, DailySetting | null>();
  for (const line of lines) {
    if (line.type !== DIGEST_DAILY) continue;
    const target = targetOfLine(line);
    const value = valueOfLine(line);
    const time = atOfLine(line);
    const email = emailOfLine(line);
    if (target === undefined || value === undefined || time === undefined || email === undefined) continue;
    byTarget.set(target, value === null ? null : { target, value, at: time, email, line: line.id, setAt: line.at, host: line.host, who: line.who });
  }
  const set = [...byTarget.values()].filter((entry): entry is DailySetting => entry !== null);
  return {
    all: set.find((entry) => entry.target === ALL_HOSTS) ?? null,
    hosts: set.filter((entry) => entry.target !== ALL_HOSTS).toSorted((left, right) => left.target.localeCompare(right.target)),
  };
}

export function readDaily(): DailyView {
  return dailyView(globalLines());
}

/** The answer for `host`: its own line, else the `*` line, else off. */
export function chooseDaily(view: DailyView, host: string): DailyChoice {
  const own = view.hosts.find((entry) => entry.target === host);
  if (own !== undefined) return { value: own.value, from: "host", at: own.at, email: own.email };
  if (view.all !== null) return { value: view.all.value, from: "all-hosts", at: view.all.at, email: view.all.email };
  return { value: "off", from: "built-in", at: DEFAULT_AT, email: false };
}

/** Writes one `digest.daily` line for `target`: on with its time and mail, off, or null to unset. */
export function setDaily(input: { target: string; value: DailyValue | null; at?: string; email?: boolean; who?: string }): void {
  const time = input.at ?? DEFAULT_AT;
  if (!isSendTime(time)) throw new Error(sendTimeProblem(time));
  appendLine(openProject(GLOBAL_PROJECT, { create: true }), { who: input.who ?? defaultWho(), type: DIGEST_DAILY, target: input.target, value: input.value, time, email: input.email ?? false });
}

// --- the day --------------------------------------------------------------------------------

/**
 * The moment of local time `HH:MM` on the local day of `now`, shifted by `days` calendar days (-1: the day before).
 * The one function that makes every edge of a window, so the end of one window is the start of the next also on a
 * day with a clock change.
 */
export function momentOf(now: Date, time: string, days = 0): Date {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hours, minutes, 0, 0);
}

function linesOfDay(lines: readonly LedgerLine[], type: string, day: string): LedgerLine[] {
  return lines.filter((line) => line.type === type && line.day === day);
}

/** What the ledger says about the digest of one local day: the sent line, the tries (`digest.try` lines) and the time of the last. */
export interface DayState {
  sent: LedgerLine | undefined;
  tries: number;
  /** The time of the newest `digest.try` of the day, in ms; undefined with none. */
  lastTry: number | undefined;
}

export function dayState(lines: readonly LedgerLine[], day: string): DayState {
  const tries = linesOfDay(lines, DIGEST_TRY, day);
  const times = tries.map((line) => Date.parse(line.at)).filter((time) => !Number.isNaN(time));
  return { sent: linesOfDay(lines, DIGEST_SENT, day)[0], tries: tries.length, lastTry: times.length === 0 ? undefined : Math.max(...times) };
}

/**
 * The host that sends the daily digest: `watcherHost` (the stale-backup alert's) over the hosts whose own effective
 * switch value is on. A host that turned the digest off for itself is not chosen, so the next host sends.
 */
export function digestWatcher(lines: readonly LedgerLine[], now: number): string | null {
  const view = dailyView(lines);
  const isOn = new Map<string, boolean>();
  for (const line of lines) {
    if (!isOn.has(line.host)) isOn.set(line.host, chooseDaily(view, line.host).value === "on");
  }
  return watcherHost(
    lines.filter((line) => isOn.get(line.host) === true),
    now,
  );
}

// --- channels -------------------------------------------------------------------------------

export interface SendOutcome {
  delivered: number;
  error: string;
}

export interface DigestMail {
  key: string;
  title: string;
  text: string;
}

/** The channels this host can send on; a null channel is closed. Tests hand in their own. */
export interface DigestChannels {
  push: ((notice: Notice) => Promise<SendOutcome>) | null;
  email: ((mail: DigestMail) => Promise<SendOutcome>) | null;
}

/** Why a channel the switch asks for is closed here, or an empty list when all are open. For `darius doctor` and `status`. */
export function channelGaps(input: { wantEmail: boolean; ledger?: readonly LedgerLine[] }): string[] {
  const gaps: string[] = [];
  try {
    const keys = readPushKeys();
    const devices = keys === null || !existsOnDisk() ? [] : activeDevices(input.ledger ?? readLedger(openProject(GLOBAL_PROJECT)));
    if (keys === null) gaps.push("push is not set up on this host (no push keys)");
    else if (devices.length === 0) gaps.push("push has no device subscribed");
  } catch (cause) {
    gaps.push(`push: ${errorMessage(cause)}`);
  }
  if (!input.wantEmail) return gaps;
  try {
    const settings = readEmailSettings();
    if (settings === null) gaps.push("email is not set up on this host (no email.json)");
    else if (settings.to.length === 0) gaps.push("email.json has no to list, so the digest mail has no recipient");
  } catch (cause) {
    gaps.push(`email: ${errorMessage(cause)}`);
  }
  return gaps;
}

function existsOnDisk(): boolean {
  return existsSync(projectDir(GLOBAL_PROJECT));
}

/** The channels of this host, as the alerts open them (src/core/alerts.ts): push with a subscribed device; email with a `to` list. */
export function openDigestChannels(input: { wantEmail: boolean }): DigestChannels {
  const channels: DigestChannels = { push: null, email: null };
  try {
    const keys = readPushKeys();
    if (keys !== null && existsOnDisk()) {
      const global = openProject(GLOBAL_PROJECT);
      if (activeDevices(readLedger(global)).length > 0) {
        channels.push = async (notice) => {
          const result = await broadcast(global, keys, notice);
          return { delivered: result.sent, error: result.errors.join("; ") || "no device took it" };
        };
      }
    }
  } catch {
    // A bad push.json closes push, as in the alerts.
  }
  if (!input.wantEmail) return channels;
  try {
    const settings = readEmailSettings();
    if (settings !== null && settings.to.length > 0) {
      const { to } = settings;
      channels.email = async (mail) => {
        try {
          await sendEmail(settings, { key: mail.key, title: mail.title, body: mail.text, url: DIGEST_URL }, { to });
          return { delivered: to.length, error: "" };
        } catch (cause) {
          return { delivered: 0, error: scrubEmailError(errorMessage(cause), settings, to) };
        }
      };
    }
  } catch {
    // A bad email.json closes email, as in the alerts.
  }
  return channels;
}

// --- the send -------------------------------------------------------------------------------

export type DailyStatus = "off" | "not-watcher" | "before" | "wait" | "done" | "quiet" | "no-channel" | "sent" | "failed";

export interface DailyResult {
  status: DailyStatus;
  day: string;
  /** Messages for stderr: a failed send. */
  failures: string[];
  channels?: string[];
}

export interface DailyInput {
  now?: Date;
  host?: string;
  /** Channels to send on; default: this host's own. */
  channels?: DigestChannels;
  /** The digest builder; default: `collectDigest`. */
  collect?: typeof collectDigest;
  /** Writes one `_global` line; default: `appendLine`. A test hands in one that fails. */
  write?: (line: LedgerLineInput) => void;
}

/** The digest of the window from the send time of the local day before to the send time of today. */
export function dailyDigest(now: Date, at: string, collect: typeof collectDigest = collectDigest): Digest {
  return collect({ since: momentOf(now, at, -1), until: momentOf(now, at), now });
}

function note(day: string, status: DailyStatus, extra: Partial<DailyResult> = {}): DailyResult {
  return { status, day, failures: [], ...extra };
}

function writeGlobal(line: LedgerLineInput): void {
  appendLine(openProject(GLOBAL_PROJECT, { create: true }), line);
}

/**
 * Sends today's digest when every condition of the module header holds. Never throws: a failure is a result.
 * A paid call is never made, and a model is never called. Only the timer batch calls it.
 */
export async function sendDailyDigest(input: DailyInput = {}): Promise<DailyResult> {
  const now = input.now ?? new Date();
  const day = localToday(now);
  try {
    return await attempt({ now, day, host: input.host ?? hostId(), channels: input.channels, collect: input.collect ?? collectDigest, write: input.write ?? writeGlobal });
  } catch (cause) {
    return note(day, "failed", { failures: [`daily digest: ${errorMessage(cause)}`] });
  }
}

interface Attempt {
  now: Date;
  day: string;
  host: string;
  channels: DigestChannels | undefined;
  collect: typeof collectDigest;
  write: (line: LedgerLineInput) => void;
}

/** What one send did: the channels that took it, the channels that did not, and why. */
interface Sent {
  worked: string[];
  failed: string[];
  errors: string[];
}

async function deliver(input: Attempt, choice: { at: string }, channels: DigestChannels, wantEmail: boolean): Promise<Sent> {
  const { now, day } = input;
  const sent: Sent = { worked: [], failed: [], errors: [] };
  const digest = dailyDigest(now, choice.at, input.collect);
  const headline = digestHeadline(digest);
  if (channels.push !== null) {
    const outcome = await settle(() => channels.push?.({ title: DIGEST_TITLE, body: headline, url: DIGEST_URL, tag: `digest:${day}` }) ?? Promise.resolve({ delivered: 0, error: "closed" }));
    if (outcome.delivered > 0) sent.worked.push("push");
    else {
      sent.failed.push("push");
      sent.errors.push(`push: ${outcome.error}`);
    }
  }
  if (wantEmail && channels.email !== null) {
    const mail: DigestMail = { key: `digest:${day}`, title: "Daily digest", text: digestText(digest, now).join("\n") };
    const outcome = await settle(() => channels.email?.(mail) ?? Promise.resolve({ delivered: 0, error: "closed" }));
    if (outcome.delivered > 0) sent.worked.push("email");
    else {
      sent.failed.push("email");
      sent.errors.push(`email: ${outcome.error}`);
    }
  }
  return sent;
}

async function attempt(input: Attempt): Promise<DailyResult> {
  const { now, day, host } = input;
  const lines = globalLines();
  const choice = chooseDaily(dailyView(lines), host);
  if (choice.value !== "on") return note(day, "off");
  if (now.getTime() < momentOf(now, choice.at).getTime()) return note(day, "before");
  if (digestWatcher(lines, now.getTime()) !== host) return note(day, "not-watcher");
  const state = dayState(lines, day);
  if (state.sent !== undefined) return note(day, "done");
  if (state.tries >= DIGEST_MAX_TRIES) return note(day, "quiet");
  if (state.lastTry !== undefined && now.getTime() - state.lastTry < DIGEST_SPACING_MS) return note(day, "wait");
  const channels = input.channels ?? openDigestChannels({ wantEmail: choice.email });
  const wantEmail = choice.email && channels.email !== null;
  if (channels.push === null && !wantEmail) return note(day, "no-channel");

  // Write before send: when the try line cannot be written, nothing is sent, and the try lines cap the day whatever happens next.
  const at = now.toISOString();
  try {
    input.write({ who: "darius:digest", type: DIGEST_TRY, at, day, n: state.tries + 1 });
  } catch (cause) {
    return note(day, "failed", { failures: [`daily digest: the try line could not be written, so nothing was sent: ${errorMessage(cause)}`] });
  }
  let sent: Sent;
  try {
    sent = await deliver(input, choice, channels, wantEmail);
  } catch (cause) {
    // A throw while building the digest: it happens after the try line, so it counts as a try.
    sent = { worked: [], failed: [], errors: [errorMessage(cause)] };
  }
  if (sent.worked.length > 0) {
    const line: LedgerLineInput = { who: "darius:digest", type: DIGEST_SENT, at, day, channels: sent.worked };
    if (sent.failed.length > 0) line.failed_channels = sent.failed;
    const wrote = writeOutcome(input, line);
    return note(day, "sent", { channels: sent.worked, failures: [...sent.errors.map((error) => `daily digest: ${error}`), ...wrote] });
  }
  const error = clipText(inboxLine(sent.errors.join("; ")), 200);
  const wrote = writeOutcome(input, { who: "darius:digest", type: DIGEST_FAILED, at, day, error });
  return note(day, "failed", { failures: [`daily digest: ${error}`, ...wrote] });
}

/** Writes an outcome line; a failed write is a message, and the try lines still cap the day. */
function writeOutcome(input: Attempt, line: LedgerLineInput): string[] {
  try {
    input.write(line);
    return [];
  } catch (cause) {
    return [`daily digest: the ${line.type} line could not be written: ${errorMessage(cause)}`];
  }
}

async function settle(send: () => Promise<SendOutcome>): Promise<SendOutcome> {
  try {
    return await send();
  } catch (cause) {
    return { delivered: 0, error: errorMessage(cause) };
  }
}

// --- status and doctor ----------------------------------------------------------------------

export interface DailyStatusView {
  host: string;
  value: DailyValue;
  from: DailyFrom;
  at: string;
  email: boolean;
  watcher: string | null;
  isWatcher: boolean;
  today: string;
  sentToday: { host: string; at: string; channels: string[]; failedChannels: string[] } | null;
  triesToday: number;
  lastSent: { day: string; host: string; at: string; channels: string[]; failedChannels: string[] } | null;
  /** When the next send may happen, ISO; null when off, or when this host is not the watcher. */
  next: string | null;
  /** One sentence: what happens next. */
  words: string;
}

function namesOf(value: JsonValue | undefined): string[] {
  return Array.isArray(value) ? value.filter((entry) => isText(entry)) : [];
}

export function dailyStatus(input: { now?: Date; host?: string; lines?: readonly LedgerLine[] } = {}): DailyStatusView {
  const now = input.now ?? new Date();
  const host = input.host ?? hostId();
  const lines = input.lines ?? globalLines();
  const choice = chooseDaily(dailyView(lines), host);
  const today = localToday(now);
  const state = dayState(lines, today);
  const watcher = digestWatcher(lines, now.getTime());
  const sentLines = lines.filter((line) => line.type === DIGEST_SENT && isText(line.day));
  const last = sentLines.at(-1);
  const base = {
    host,
    value: choice.value,
    from: choice.from,
    at: choice.at,
    email: choice.email,
    watcher,
    isWatcher: watcher === host,
    today,
    sentToday: state.sent === undefined ? null : { host: state.sent.host, at: state.sent.at, channels: namesOf(state.sent.channels), failedChannels: namesOf(state.sent.failed_channels) },
    triesToday: state.tries,
    lastSent: last === undefined ? null : { day: isText(last.day) ? last.day : "", host: last.host, at: last.at, channels: namesOf(last.channels), failedChannels: namesOf(last.failed_channels) },
  };
  if (choice.value !== "on") return { ...base, next: null, words: "The daily digest is off." };
  if (watcher !== host) return { ...base, next: null, words: `This host does not send it: only the watcher host${watcher === null ? "" : ` (${watcher})`} sends the daily digest.` };
  const tomorrow = new Date(momentOf(now, choice.at).getTime() + 86_400_000);
  const todayAt = momentOf(now, choice.at);
  if (state.sent !== undefined) {
    const partial = namesOf(state.sent.failed_channels);
    const lost = partial.length === 0 ? "" : ` ${partial.join(" and ")} did not take it, and it is not sent again today.`;
    return { ...base, next: tomorrow.toISOString(), words: `Sent today.${lost} The next one goes tomorrow after ${choice.at} local time.` };
  }
  if (state.tries >= DIGEST_MAX_TRIES) return { ...base, next: tomorrow.toISOString(), words: `Today's send was tried ${String(state.tries)} times without success, so it stays quiet until tomorrow after ${choice.at} local time.` };
  if (state.lastTry !== undefined && now.getTime() - state.lastTry < DIGEST_SPACING_MS) {
    const retry = new Date(state.lastTry + DIGEST_SPACING_MS);
    return { ...base, next: retry.toISOString(), words: `Try ${String(state.tries)} of ${String(DIGEST_MAX_TRIES)} did not finish. The next try is at least 60 minutes after it, in a 15-minute run.` };
  }
  if (now.getTime() < todayAt.getTime()) return { ...base, next: todayAt.toISOString(), words: `The next one goes today after ${choice.at} local time, in the next 15-minute run.` };
  return { ...base, next: now.toISOString(), words: "It is due now: the next 15-minute run sends it." };
}

/** The doctor line (0.153.0): the switch is on for this host, this host is the watcher, and a channel the switch asks for is closed. */
export function digestDoctorLines(input: { now?: Date; host?: string; lines?: readonly LedgerLine[]; gaps?: (wantEmail: boolean) => string[] } = {}): string[] {
  const now = input.now ?? new Date();
  const host = input.host ?? hostId();
  const lines = input.lines ?? globalLines();
  const choice = chooseDaily(dailyView(lines), host);
  if (choice.value !== "on" || digestWatcher(lines, now.getTime()) !== host) return [];
  const gaps = (input.gaps ?? ((wantEmail: boolean) => channelGaps({ wantEmail })))(choice.email);
  if (gaps.length === 0) return [];
  return [`WARN: the daily digest is on and this host is the watcher that sends it, but ${gaps.join("; ")}. The digest is not sent until that is fixed. To stop it: darius digest daily off`];
}
