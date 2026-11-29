/**
 * The chat items of one run (0.149.0, docs/collie.md): what a Collie pane shows, built from the run's
 * Claude transcript, its gate log and, at the end, its result. One class, `ItemStream`, with no clock of its
 * own and no file: the agent feeds it lines, a history call feeds it a whole file, and both get the same items.
 *
 *   assistant text block   one `reply` item
 *   tool call              ONE `tool` item (`kind: "other"`, name, summary from the allow-listed input
 *                          fields only, `toolSummary`), status `running`, then `done` or `failed` when its
 *                          result arrives (only the `is_error` flag of the result is read; no tool output is
 *                          ever sent), and `denied` when the gate denied the call
 *   gate denial            matched to the tool call by tool name and command (the gate log has no call id):
 *                          of the calls with the same tool and command that have no result yet (else those
 *                          whose result was an error) exactly one is marked. With two or more, one `notice`
 *                          item says so and no call is marked. A denial that finds no call within
 *                          DENIAL_WAIT_MS is one `notice` item too
 *
 * Item ids come from the transcript's own ids (the entry uuid with the block index, the tool call id), so a
 * rebuilt pane replaces its items in place after a restart. Every text goes through `safeText` (clean, then the
 * secret mask, then the clip, src/core/transcript.ts) before it reaches the SDK.
 */

import { createHash } from "node:crypto";

import type { JsonValue } from "../core/model.ts";
import { COLLIE_SUMMARY_CHARS, parseGateLine, parseTranscriptLine, safeText, toolSummary, type GateEntry } from "../core/transcript.ts";
import { safeId, type ChatItem } from "./sdk.ts";

/** The longest reply or notice text sent, in characters (the wire allows 64 KiB). */
export const REPLY_CHARS = 16_000;
/** The longest markdown item, in characters (the wire allows 32 KiB). */
export const MARKDOWN_CHARS = 30_000;
/** How long a denial may wait for its tool call before it becomes a notice of its own. */
export const DENIAL_WAIT_MS = 10_000;
/** The gate log keeps a command to this many characters, so the match compares this many. */
const GATE_COMMAND_CHARS = 300;

interface ToolRecord {
  itemId: string;
  name: string;
  /** The call's command, cut as the gate log cuts it; undefined for a tool with no command. */
  command: string | undefined;
  isDenied: boolean;
  /** The tool's result said `is_error`; kept so a late denial still wins. */
  isError: boolean | undefined;
}

interface PendingDenial {
  gate: GateEntry;
  seenAt: number;
}

function isRecord(value: JsonValue | undefined): value is { readonly [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function commandOf(input: JsonValue | undefined): string | undefined {
  if (!isRecord(input)) return undefined;
  const { command } = input;
  return isText(command) ? command.slice(0, GATE_COMMAND_CHARS) : undefined;
}

function shortHash(text: string): string {
  return createHash("sha1").update(text).digest("hex").slice(0, 12);
}

export class ItemStream {
  private readonly order: string[] = [];
  private readonly byId = new Map<string, ChatItem>();
  private readonly tools = new Map<string, ToolRecord>();
  private pending: PendingDenial[] = [];
  private readonly clock: () => number;

  constructor(clock: () => number) {
    this.clock = clock;
  }

  /** Every item, oldest first, each in its latest version. */
  items(): ChatItem[] {
    return this.order.flatMap((id) => {
      const item = this.byId.get(id);
      return item === undefined ? [] : [item];
    });
  }

  private put(item: ChatItem): ChatItem {
    if (!this.byId.has(item.id)) this.order.push(item.id);
    this.byId.set(item.id, item);
    return item;
  }

  /** Feeds one line of the transcript; returns the items it created or changed. */
  feedTranscript(line: string): ChatItem[] {
    const changed: ChatItem[] = [];
    for (const event of parseTranscriptLine(line)) {
      if (event.kind === "text") {
        const base = { id: safeId(`r-${event.id}`), kind: "reply" as const, text: safeText(event.text, REPLY_CHARS) };
        changed.push(this.put(event.ts === undefined ? base : { ...base, ts: event.ts }));
      }
      if (event.kind === "tool-call") changed.push(...this.addTool(event));
      if (event.kind === "tool-result") changed.push(...this.settleTool(event.id, event.isError));
    }
    return changed;
  }

  private addTool(event: { id: string; name: string; input: JsonValue | undefined; ts?: string }): ChatItem[] {
    const id = safeId(event.id);
    const record: ToolRecord = { itemId: id, name: event.name, command: commandOf(event.input), isDenied: false, isError: undefined };
    this.tools.set(event.id, record);
    const summary = toolSummary(event.input, COLLIE_SUMMARY_CHARS);
    const base = { id, kind: "tool" as const, tool: { kind: "other" as const, name: safeText(event.name, 128), summary }, status: "running" as const };
    const changed = [this.put(event.ts === undefined ? base : { ...base, ts: event.ts })];
    // A denial may have come first: its transcript line was not flushed yet.
    changed.push(...this.matchPending());
    return changed;
  }

  private settleTool(toolUseId: string, isError: boolean): ChatItem[] {
    const record = this.tools.get(toolUseId);
    const item = record === undefined ? undefined : this.byId.get(record.itemId);
    if (record === undefined || item === undefined || item.kind !== "tool") return [];
    record.isError = isError;
    if (record.isDenied) return [];
    return [this.put({ ...item, status: isError ? "failed" : "done" })];
  }

  /** Feeds one line of the gate log; returns the items it changed. Only a deny or a hold counts: the call did not run. */
  feedGate(line: string): ChatItem[] {
    const gate = parseGateLine(line);
    if (gate === undefined || (gate.verdict !== "deny" && gate.verdict !== "hold")) return [];
    this.pending.push({ gate, seenAt: this.clock() });
    return this.matchPending();
  }

  /** The calls a denial may belong to: same tool, a command that agrees, not claimed, and either no result yet or an error result. */
  private candidates(gate: GateEntry): ToolRecord[] {
    const command = gate.command?.slice(0, GATE_COMMAND_CHARS);
    const found = [...this.tools.values()].filter((record) => {
      if (record.isDenied || record.name !== gate.tool) return false;
      if (command !== undefined && record.command !== undefined && record.command !== command) return false;
      return record.isError === undefined || record.isError;
    });
    // A denied call has an error result; a call with no result yet is the better guess.
    const open = found.filter((record) => record.isError === undefined);
    return open.length > 0 ? open : found;
  }

  private matchPending(): ChatItem[] {
    const changed: ChatItem[] = [];
    const left: PendingDenial[] = [];
    for (const denial of this.pending) {
      const found = this.candidates(denial.gate);
      if (found.length === 0) {
        left.push(denial);
        continue;
      }
      const [record] = found;
      const item = record === undefined ? undefined : this.byId.get(record.itemId);
      if (found.length > 1 || record === undefined || item === undefined || item.kind !== "tool") {
        // Two calls fit: marking one would mark the wrong one half the time, so none is marked.
        changed.push(this.noticeOf(denial));
        continue;
      }
      record.isDenied = true;
      changed.push(this.put({ ...item, status: "denied" }));
    }
    this.pending = left;
    return changed;
  }

  private noticeOf(denial: PendingDenial): ChatItem {
    const { gate } = denial;
    const reason = gate.reason === undefined ? "" : `: ${gate.reason}`;
    const text = safeText(`Denied ${gate.tool}${reason}`, REPLY_CHARS);
    return this.put({ id: safeId(`denied-${shortHash(`${gate.at}|${gate.tool}|${gate.reason ?? ""}|${gate.command ?? ""}`)}`), kind: "notice", text });
  }

  /** Turns the denials that found no call within DENIAL_WAIT_MS into notices; returns them. */
  sweep(): ChatItem[] {
    const now = this.clock();
    const due = this.pending.filter((denial) => now - denial.seenAt >= DENIAL_WAIT_MS);
    this.pending = this.pending.filter((denial) => now - denial.seenAt < DENIAL_WAIT_MS);
    return due.map((denial) => this.noticeOf(denial));
  }

  /** At the end of a run: every tool item still `running` is `done` (its result line was skipped), and every denial still unmatched becomes a notice; returns the changed items. */
  flush(): ChatItem[] {
    const all = this.pending;
    this.pending = [];
    const notices = all.map((denial) => this.noticeOf(denial));
    const settled: ChatItem[] = [];
    for (const record of this.tools.values()) {
      const item = this.byId.get(record.itemId);
      if (item?.kind === "tool" && item.status === "running") settled.push(this.put({ ...item, status: "done" }));
    }
    return [...notices, ...settled];
  }
}
