/**
 * Collie's history of darius (0.149.0, docs/collie.md, `collie.history(provider)`): the runs THIS host started
 * in the last 14 days, newest first, and the items of any of them. Read only.
 *
 * `list` pages by darius's own cursor, `<startedAt>~<run id>` (printable ASCII, no space, well under 512
 * bytes): the rows older than that run. A page holds at most PAGE_ROWS rows, so the item counts it needs stay
 * cheap. `items` rebuilds a run's items from its transcript when the file still exists (the same `ItemStream`
 * as a live pane, so the ids and the content are the same), with the run's end; else from the ledger alone: the
 * result as one markdown item, a failed run's reason as one notice, a held run's questions as one notice. Its
 * cursor is the index of the next item.
 */

import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { JsonValue } from "../core/model.ts";
import { isAtEnd, readNewLines, type Tail } from "../core/tail.ts";
import { safeText } from "../core/transcript.ts";
import { COLLIE_NOTE, endItem, endLine, failureReason, questionsText, tabIdOf, transcriptFileOf } from "./agent.ts";
import { isRecord, parseJson } from "./json.ts";
import { ItemStream, REPLY_CHARS } from "./items.ts";
import { allRuns, findRun, HISTORY_DAYS_MS, infoOf, ritualTitle, runDirOf, type AgentRun } from "./runs.ts";
import { safeId, WORKSPACE_ID, type ChatItem, type ConversationRow, type HistoryProvider } from "./sdk.ts";

/** The most rows one `list` page returns. */
export const PAGE_ROWS = 25;
/** The most bytes of a transcript one history call reads. */
const READ_LIMIT = 32 * 1024 * 1024;
/** No synchronous read of a transcript is larger than this. */
const READ_CHUNK = 2 * 1024 * 1024;
/** How many rebuilt item lists are kept. */
const CACHE_SIZE = 30;

/** One page of rows or items; `next` is absent on the last. */
interface Page<T> {
  items: T[];
  next?: string;
}

/** How lines are read from a file: `readNewLines`, or a counting stand-in in a test. */
export type Reader = (tail: Tail, cap: number) => string[];

export interface HistoryOptions {
  host: string;
  now: () => number;
  /** Reads transcript chunks; default `readNewLines`. A test counts the calls to prove `list` opens no transcript. */
  read?: Reader;
}

/** The cursor that names `run`: rows older than it follow. */
export function cursorOf(run: Pick<AgentRun, "startedAt" | "run">): string {
  return `${run.startedAt}~${run.run}`;
}

function isOlder(run: AgentRun, cursor: string): boolean {
  return cursorOf(run) < cursor;
}

function fileSignature(file: string | undefined): string {
  if (file === undefined) return "none";
  try {
    const stat = statSync(file);
    return `${String(stat.size)}:${String(stat.mtimeMs)}`;
  } catch {
    return "none";
  }
}

function itemsFromLedger(run: AgentRun): ChatItem[] {
  if (run.phase === "held") return [{ id: safeId(`held-${String(run.holdFrom)}`), kind: "notice", text: safeText(questionsText(run), REPLY_CHARS) }];
  if (run.phase === "running") return [];
  if (run.outcome === "failed") return [{ id: "failed", kind: "notice", text: safeText(failureReason(run), REPLY_CHARS) }];
  return [endItem(run)];
}

/** Lets the event loop run: a long history call must not hold the web service. */
function yieldToLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** Reads a whole transcript into the stream, one chunk at a time with the event loop let through between chunks, at most READ_LIMIT bytes. */
async function readAll(stream: ItemStream, tail: Tail, read: Reader): Promise<void> {
  for (let total = 0; total < READ_LIMIT; total += READ_CHUNK) {
    const before = tail.offset;
    for (const line of read(tail, READ_CHUNK)) stream.feedTranscript(line);
    if (isAtEnd(tail) || tail.offset === before) return;
    await yieldToLoop();
  }
}

/** The items of a run: its transcript and gate log through an ItemStream, then its end; from the ledger alone when the transcript is gone. */
export async function itemsOfRun(run: AgentRun, now: () => number, read: Reader = readNewLines): Promise<ChatItem[]> {
  const file = transcriptFileOf(run, infoOf(run));
  if (file === undefined || fileSignature(file) === "none") return itemsFromLedger(run);
  const stream = new ItemStream(now);
  await readAll(stream, { file, offset: 0 }, read);
  for (const line of readNewLines({ file: join(runDirOf(run), "gate.jsonl"), offset: 0 }, READ_CHUNK)) stream.feedGate(line);
  // An ended run has no tool still running: its result line may have been too long to read.
  if (run.phase === "closed") stream.flush();
  return [...stream.items(), ...itemsFromLedger(run)];
}

/**
 * How many items a run's row says, WITHOUT opening a transcript: the count the agent wrote into the run dir
 * when it finalized the pane (`collie.json`), else 1 for a run with a result and 0 for one without.
 */
export function itemCountOf(run: AgentRun): number {
  try {
    const parsed = parseJson(readFileSync(join(runDirOf(run), COLLIE_NOTE), "utf8"));
    const items = isRecord(parsed) ? parsed.items : undefined;
    if (isNumberValue(items) && Number.isInteger(items) && items >= 0) return items;
  } catch {
    // No note: the run was not finalized by this agent.
  }
  return run.summary === undefined ? 0 : 1;
}

function isNumberValue(value: JsonValue | undefined): value is number {
  return typeof value === "number";
}

export function historyProvider(options: HistoryOptions): HistoryProvider {
  const read = options.read ?? readNewLines;
  const cache = new Map<string, Promise<ChatItem[]>>();

  const itemsFor = (run: AgentRun): Promise<ChatItem[]> => {
    const info = infoOf(run);
    const key = `${run.run}|${run.phase}|${run.holdFrom}|${run.completedAt ?? ""}|${fileSignature(transcriptFileOf(run, info))}|${fileSignature(join(runDirOf(run), "gate.jsonl"))}`;
    const known = cache.get(key);
    if (known !== undefined) return known;
    const items = itemsOfRun(run, options.now, read);
    cache.set(key, items);
    for (const old of [...cache.keys()].slice(0, Math.max(0, cache.size - CACHE_SIZE))) cache.delete(old);
    return items;
  };

  const rowOf = (run: AgentRun): ConversationRow => {
    const row: ConversationRow = {
      id: safeId(run.run),
      title: ritualTitle(run),
      workspaceId: WORKSPACE_ID,
      tabId: `${WORKSPACE_ID}:${tabIdOf(run.project)}`,
      startedAt: run.startedAt,
      state: run.phase === "closed" ? "closed" : "open",
      items: itemCountOf(run),
    };
    if (run.phase === "closed") row.subtitle = safeText(endLine(run), 120);
    if (run.phase === "held") row.subtitle = "held";
    if (run.completedAt !== undefined) row.endedAt = run.completedAt;
    return row;
  };

  return {
    list(after, limit) {
      const since = new Date(options.now() - HISTORY_DAYS_MS).toISOString();
      const runs = allRuns(options.host)
        .filter((run) => run.startedAt >= since)
        .toSorted((left, right) => (cursorOf(left) < cursorOf(right) ? 1 : -1))
        .filter((run) => after === undefined || isOlder(run, after));
      const page = runs.slice(0, Math.min(limit, PAGE_ROWS));
      const last = page.at(-1);
      const result: Page<ConversationRow> = { items: page.map(rowOf) };
      if (last !== undefined && runs.length > page.length) result.next = cursorOf(last);
      return Promise.resolve(result);
    },
    async items(id, after, limit) {
      const run = findRun(id, options.host);
      // A run older than the history's 14 days is not served, as it is not listed.
      if (run === undefined || run.startedAt < new Date(options.now() - HISTORY_DAYS_MS).toISOString()) return undefined;
      const all = await itemsFor(run);
      const start = after === undefined ? 0 : Number.parseInt(after, 10);
      const from = Number.isInteger(start) && start >= 0 ? start : 0;
      const end = Math.min(all.length, from + limit);
      const result: Page<ChatItem> = { items: all.slice(from, end) };
      if (end < all.length) result.next = String(end);
      return result;
    },
  };
}
