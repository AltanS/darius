/**
 * The digest (0.153.0, docs/concept.md, "Inbox and digest"): the facts of a window of time across all
 * workspaces, from the ledgers. Pure reads, no model call, no write.
 *
 * It does not read `HostStatus`, which holds only the newest 20 runs of a project. It reads each ledger.
 *
 *   A run counts once, in the window of its START (`since` <= start < `until`), in the state it has now:
 *   complete, failed, held, running or abandoned. A closed run with another outcome counts as failed.
 *   Cost counts by the time of each `run.cost` line, so a run that started before the window still adds
 *   the cost lines written inside it, and a resumed run adds one line per part.
 *
 *   billedUsd    lines of a key run: login `key`, sources `harness` and `partial` (a line with no login
 *                and source `harness` is from before 0.146.0 and counts here too)
 *   notionalUsd  lines of a plan login: an API-equivalent figure nobody billed
 *
 * `stopped` counts the lines darius stopped after the run ended, `partial` the lines whose figure may be too
 * low. Runs of `import` and `acceptance` are left out, as in the inbox, and so are their `run.cost` lines. The
 * project that tests darius itself (`darius-selftest`) is left out, as in the inbox. A closed run whose outcome is
 * not complete, failed or abandoned counts under `other`, not under failed. Every money sum is rounded to 6 decimals.
 *
 * A RUN COUNTS IN THE WINDOW OF ITS START, WITH ITS STATE AT SEND TIME: a run that started in the window and
 * finished after it counts as it stands when the digest is built, and a run that started before the window is not
 * counted, whatever it does inside it (only its cost lines are).
 *
 * Every string that comes from a ledger, an item or an error passes `inboxLine` (one line, no control character, no
 * secret, at most 160 characters) before it enters the digest.
 */

import { collectCandles } from "./candle-index.ts";
import { ageWords, collectInbox, inboxCounts, inboxLine, isSelftestProject, type InboxCounts, type InboxItem } from "./inbox.ts";
import { hostId, readLedger } from "./ledger.ts";
import type { JsonValue, LedgerLine } from "./model.ts";
import { blockedRituals } from "./ritual-block.ts";
import { listProjects, openProject } from "./store.ts";
import type { KeyRow } from "../web/api.ts";
import { collectKeys } from "../web/keys.ts";
import { runRows } from "../web/status.ts";
import { errorMessage } from "../runtime.ts";

const RUN_COST = "run.cost";
const NOISE_WHO: ReadonlySet<string> = new Set(["import", "acceptance"]);

export interface RunCounts {
  total: number;
  complete: number;
  failed: number;
  held: number;
  running: number;
  abandoned: number;
  /** Closed with an outcome that is not complete, failed or abandoned. */
  other: number;
}

export interface CostSums {
  billedUsd: number;
  notionalUsd: number;
  /** Lines with `stopped`: darius stopped the session after its run ended. */
  stopped: number;
  /** Lines whose cost source is `partial`. */
  partial: number;
}

export interface DigestWorkspace extends RunCounts, CostSums {
  project: string;
  /** Failed runs by reason word. */
  failures: Record<string, number>;
  /** Rituals blocked now on this host. */
  blocked: number;
  /** Lit candles now. */
  lit: number;
  /** Items of the inbox for this workspace now. */
  waiting: number;
  /** Why the workspace could not be read, when it could not. */
  error?: string;
}

export interface DigestKey {
  provider: string;
  providerLabel: string;
  workspace: string | null;
  label: string;
  state: string;
  spendUsd: number | null;
  monthlyUsd: number | null;
  resetDay: number | null;
}

export interface Digest {
  since: string;
  until: string;
  workspaces: DigestWorkspace[];
  totals: RunCounts & CostSums & { failures: Record<string, number>; blocked: number; lit: number };
  keys: DigestKey[];
  inbox: { total: number; counts: InboxCounts; first: InboxItem[] };
}

/** How many inbox items the digest names. */
export const DIGEST_FIRST = 5;

export interface DigestWindow {
  since: Date;
  until: Date;
  /** The clock of the key spend and the inbox; for tests. Default: `until`. */
  now?: Date;
}

function emptyRuns(): RunCounts {
  return { total: 0, complete: 0, failed: 0, held: 0, running: 0, abandoned: 0, other: 0 };
}

function emptyCost(): CostSums {
  return { billedUsd: 0, notionalUsd: 0, stopped: 0, partial: 0 };
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isAmount(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function inWindow(at: string, window: DigestWindow): boolean {
  const time = Date.parse(at);
  return !Number.isNaN(time) && time >= window.since.getTime() && time < window.until.getTime();
}

function costOf(ledger: readonly LedgerLine[], window: DigestWindow): CostSums {
  const sums = emptyCost();
  // The cost lines of a run the digest leaves out (imported, acceptance) are left out with it.
  const noise = new Set(runRows(ledger).filter((run) => NOISE_WHO.has(run.who)).map((run) => run.run));
  for (const line of ledger) {
    if (line.type !== RUN_COST || !inWindow(line.at, window)) continue;
    if (isText(line.run) && noise.has(line.run)) continue;
    if (line.stopped !== undefined && line.stopped !== null) sums.stopped += 1;
    if (line.cost_source === "partial") sums.partial += 1;
    if (!isAmount(line.cost_usd)) continue;
    const isBilled = line.login === "key" || (line.login === undefined && line.cost_source === "harness");
    if (isBilled) sums.billedUsd += line.cost_usd;
    else sums.notionalUsd += line.cost_usd;
  }
  return sums;
}

interface WindowRuns {
  counts: RunCounts;
  failures: Record<string, number>;
}

function runsOf(ledger: readonly LedgerLine[], window: DigestWindow): WindowRuns {
  const counts = emptyRuns();
  const failures: Record<string, number> = {};
  for (const run of runRows(ledger)) {
    if (NOISE_WHO.has(run.who) || !inWindow(run.startedAt, window)) continue;
    counts.total += 1;
    if (run.phase === "held") counts.held += 1;
    else if (run.phase === "running") counts.running += 1;
    else if (run.outcome === "complete") counts.complete += 1;
    else if (run.outcome === "abandoned") counts.abandoned += 1;
    else if (run.outcome === "failed") {
      counts.failed += 1;
      const reason = inboxLine(run.reason ?? "unknown");
      failures[reason] = (failures[reason] ?? 0) + 1;
    } else counts.other += 1;
  }
  return { counts, failures };
}

function addInto<T extends RunCounts & CostSums>(total: T, part: RunCounts & CostSums): void {
  for (const key of ["total", "complete", "failed", "held", "running", "abandoned", "other", "stopped", "partial", "billedUsd", "notionalUsd"] as const) total[key] += part[key];
}

function keyRow(row: KeyRow): DigestKey {
  return {
    provider: inboxLine(row.provider),
    providerLabel: inboxLine(row.providerLabel),
    workspace: row.workspace === null ? null : inboxLine(row.workspace),
    label: inboxLine(row.label),
    state: inboxLine(row.state),
    spendUsd: row.budget?.spendUsd == null ? null : round6(row.budget.spendUsd),
    monthlyUsd: row.budget?.monthlyUsd ?? null,
    resetDay: row.budget?.resetDay ?? null,
  };
}

function digestKeys(now: Date): DigestKey[] {
  try {
    return collectKeys(now).keys.filter((row) => row.self).map(keyRow);
  } catch {
    return [];
  }
}

/** A money sum rounded to 6 decimals, so a sum of floats reads 1.5 and not 1.4999999999999998. */
function round6(usd: number): number {
  return Math.round(usd * 1e6) / 1e6;
}

/** The facts of the window across all workspaces of this store. */
export function collectDigest(window: DigestWindow): Digest {
  const now = window.now ?? window.until;
  const inbox = collectInbox({ now });
  const waiting = new Map<string, number>();
  for (const item of inbox) if (item.project !== null) waiting.set(item.project, (waiting.get(item.project) ?? 0) + 1);
  const host = hostId();
  const workspaces: DigestWorkspace[] = [];
  const totals: Digest["totals"] = { ...emptyRuns(), ...emptyCost(), failures: {}, blocked: 0, lit: 0 };
  for (const name of listProjects().filter((one) => !isSelftestProject(one))) {
    const entry: DigestWorkspace = { project: name, ...emptyRuns(), ...emptyCost(), failures: {}, blocked: 0, lit: 0, waiting: waiting.get(name) ?? 0 };
    try {
      const project = openProject(name);
      const ledger = readLedger(project);
      const { counts, failures } = runsOf(ledger, window);
      Object.assign(entry, counts, costOf(ledger, window), { failures });
      entry.blocked = blockedRituals(ledger, host).length;
      entry.lit = collectCandles(project, ledger).filter((candle) => candle.status === "lit").length;
    } catch (cause) {
      entry.error = inboxLine(errorMessage(cause));
    }
    addInto(totals, entry);
    for (const [reason, count] of Object.entries(entry.failures)) totals.failures[reason] = (totals.failures[reason] ?? 0) + count;
    totals.blocked += entry.blocked;
    totals.lit += entry.lit;
    workspaces.push(entry);
  }
  for (const part of [...workspaces, totals]) {
    part.billedUsd = round6(part.billedUsd);
    part.notionalUsd = round6(part.notionalUsd);
  }
  return {
    since: window.since.toISOString(),
    until: window.until.toISOString(),
    workspaces,
    totals,
    keys: digestKeys(now),
    inbox: { total: inbox.length, counts: inboxCounts(inbox), first: inbox.slice(0, DIGEST_FIRST) },
  };
}

// --- words ---------------------------------------------------------------------------------

function dollars(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

function plural(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

/** "12 runs, 1 failed, 3 wait for you, $1.20 billed, $4.10 notional". */
export function digestHeadline(digest: Digest): string {
  const { totals, inbox } = digest;
  const waits = inbox.total === 1 ? "1 waits for you" : `${String(inbox.total)} wait for you`;
  return `${plural(totals.total, "run")}, ${String(totals.failed)} failed, ${waits}, ${dollars(totals.billedUsd)} billed, ${dollars(totals.notionalUsd)} notional`;
}

const WIDTH = 100;
const MAX_WORKSPACES = 12;
const MAX_REASONS = 8;
const MAX_KEYS = 6;

function fit(text: string): string {
  return text.length <= WIDTH ? text : `${text.slice(0, WIDTH - 3)}...`;
}

function stamp(iso: string): string {
  return `${iso.slice(0, 16).replace("T", " ")} UTC`;
}

function workspaceLine(entry: DigestWorkspace, pad: number): string {
  if (entry.error !== undefined) return `  ${entry.project.padEnd(pad)}  unreadable: ${entry.error}`;
  const parts = [plural(entry.total, "run"), `${String(entry.failed)} failed`, `${String(entry.held)} held`, `${dollars(entry.billedUsd)} billed`, `${dollars(entry.notionalUsd)} notional`, `${String(entry.waiting)} wait`];
  if (entry.other > 0) parts.push(`${String(entry.other)} other`);
  if (entry.blocked > 0) parts.push(`${String(entry.blocked)} blocked`);
  if (entry.lit > 0) parts.push(`${String(entry.lit)} lit`);
  return `  ${entry.project.padEnd(pad)}  ${parts.join(", ")}`;
}

function keyLine(key: DigestKey): string {
  const scope = key.workspace === null ? "all workspaces" : key.workspace;
  const spend = key.spendUsd === null || key.monthlyUsd === null ? "no budget" : `${key.spendUsd.toFixed(2)} of ${String(key.monthlyUsd)} USD this month`;
  return `  ${key.providerLabel} (${scope}): ${key.state}, ${spend}`;
}

/** The digest as text, at most about 40 lines, no line wider than 100 columns. */
export function digestText(digest: Digest, now: Date = new Date(digest.until)): string[] {
  const lines = [`darius digest, ${stamp(digest.since)} to ${stamp(digest.until)}`, digestHeadline(digest)];
  const active = digest.workspaces.filter((entry) => entry.total > 0 || entry.waiting > 0 || entry.error !== undefined);
  if (active.length > 0) {
    const pad = Math.min(20, Math.max(...active.map((entry) => entry.project.length)));
    lines.push("", "Workspaces");
    for (const entry of active.slice(0, MAX_WORKSPACES)) lines.push(workspaceLine({ ...entry, project: entry.project.slice(0, pad) }, pad));
    if (active.length > MAX_WORKSPACES) lines.push(`  and ${String(active.length - MAX_WORKSPACES)} more`);
  }
  const reasons = Object.entries(digest.totals.failures).toSorted((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  if (reasons.length > 0) {
    lines.push("", "Failures by reason");
    for (const [reason, count] of reasons.slice(0, MAX_REASONS)) lines.push(`  ${reason}: ${String(count)}`);
    if (reasons.length > MAX_REASONS) lines.push(`  and ${String(reasons.length - MAX_REASONS)} more reasons`);
  }
  const { stopped, partial } = digest.totals;
  if (stopped > 0 || partial > 0) lines.push("", `Cost notes: ${plural(stopped, "session")} stopped after the run ended, ${plural(partial, "figure")} may be too low`);
  if (digest.keys.length > 0) {
    lines.push("", "Keys");
    for (const key of digest.keys.slice(0, MAX_KEYS)) lines.push(keyLine(key));
    if (digest.keys.length > MAX_KEYS) lines.push(`  and ${String(digest.keys.length - MAX_KEYS)} more keys`);
  }
  if (digest.inbox.total > 0) {
    lines.push("", `Waiting for you (first ${String(digest.inbox.first.length)} of ${String(digest.inbox.total)}, darius inbox lists all)`);
    for (const item of digest.inbox.first) {
      lines.push(`  ${item.severity.toUpperCase()}  ${item.kind}  ${item.project ?? "all"}  ${item.title}  (${ageWords(item.since, now)})`, `    ${item.act}`);
    }
  }
  return lines.map(fit);
}

// --- the window of a flag ------------------------------------------------------------------

/** The start of the window `--since` names: `24h`, `7d` (hours or days before `now`), or an ISO time. */
export function parseSince(text: string, now: Date): Date {
  const relative = /^(\d{1,4})([hd])$/u.exec(text);
  if (relative !== null) {
    const count = Number(relative[1]);
    if (count === 0) throw new Error("--since must be more than 0");
    return new Date(now.getTime() - count * (relative[2] === "h" ? 3_600_000 : 86_400_000));
  }
  const time = Date.parse(text);
  if (Number.isNaN(time) || !/^\d{4}-\d{2}-\d{2}/u.test(text)) throw new Error(`'${text.slice(0, 40)}' is not a window: use 24h, 7d or an ISO time`);
  if (time >= now.getTime()) throw new Error("--since must be in the past");
  return new Date(time);
}
