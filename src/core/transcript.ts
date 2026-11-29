/**
 * Reading a Claude Code transcript (0.149.0, moved from src/surface/watch-view.ts): the one parser the
 * viewer of a run (src/surface/watch-view.ts, 0.148.0) and the Collie agent (src/collie/items.ts) share.
 *
 * A line of `<session id>.jsonl` is one JSON object. Only two kinds say anything the operator needs:
 * an `assistant` entry (its text blocks and its tool calls) and a `user` entry that carries a tool
 * result. Of a tool result only the `is_error` flag is read, never its content. A thinking block, a
 * line that is not JSON and every other entry type give no event.
 *
 * Event ids come from the transcript's own ids (the entry's `uuid`, the tool call's `id`), so they are the
 * same each time the file is read, also after a restart.
 *
 * `safeText` is the one order every text takes on its way to a screen: control characters first, then
 * secrets masked, then the clip. A cut after the mask cannot split a key the mask would have caught.
 */

import { createHash } from "node:crypto";

import { clean } from "../tui/text.ts";
import { maskSecrets } from "./mask-secrets.ts";
import type { JsonValue } from "./model.ts";

type JsonRecord = { readonly [key: string]: JsonValue };

function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** `text` cut to `max` characters, with `...` when it was cut. */
export function clipText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

/**
 * Text of a transcript, a log, the ledger or the marker made safe to show on a screen: control
 * characters go first (ESC, BEL, the other C0 controls but newline, DEL, the C1 range and bidi
 * controls: a forged OSC 7501 report or an OSC 52 clipboard write cannot reach a terminal), then secrets
 * are masked, and only then is the text clipped, so a cut cannot split a key the mask would match.
 */
export function safeText(text: string, max: number): string {
  return clipText(maskSecrets(clean(text)), max);
}

/**
 * The only fields of a tool call's input that ever leave the host (0.149.0, docs/collie.md): they say WHAT the
 * call touches. Any other field is never read: a Write's `content`, an Edit's `old_string` and `new_string`, a
 * Task's `prompt` and every field of a tool darius does not know stay out of every summary.
 */
export const SUMMARY_FIELDS: readonly string[] = ["command", "file_path", "path", "notebook_path", "pattern", "glob", "url", "query", "skill", "subagent_type", "description"];

/** The longest tool summary the Collie agent sends, in characters. */
export const COLLIE_SUMMARY_CHARS = 300;
/** The longest tool summary the viewer of a run prints, in characters. */
export const VIEWER_SUMMARY_CHARS = 160;

/** The end of a command that was cut at its first line break: a heredoc's file content is on the lines after it. */
const MORE_LINES = " …";

/**
 * A command's first line only, cleaned, masked and clipped to `max` characters, with ` …` after it when more
 * lines followed. `cat > .env <<EOF` and the lines after it are file content inside a command: they never leave.
 */
export function commandSummary(command: string, max: number): string {
  const [first = "", ...rest] = command.split(/\r?\n/u);
  const hasMore = rest.some((line) => line.trim() !== "");
  if (!hasMore) return safeText(first.trim(), max);
  return `${safeText(first.trim(), max - MORE_LINES.length)}${MORE_LINES}`;
}

/**
 * What a tool call touches, in one line, from the allow-listed fields of its input only (SUMMARY_FIELDS). A
 * `command` stands alone, its first line only (`commandSummary`); else each present field is `name: value`, joined by `, `. A tool with none of the
 * fields has an empty summary: its name alone says what it is. The text is cleaned, masked and clipped to `max`
 * characters, in that order (`safeText`). One function for the Collie items and the viewer's screen, which is
 * relayed to the phone as well.
 */
export function toolSummary(input: JsonValue | undefined, max: number): string {
  if (!isRecord(input)) return "";
  const { command } = input;
  if (isText(command)) return commandSummary(command, max);
  const parts: string[] = [];
  for (const field of SUMMARY_FIELDS) {
    const value = input[field];
    if (isText(value) && value.trim() !== "") parts.push(`${field}: ${value.replaceAll(/\s+/gu, " ").trim()}`);
  }
  return safeText(parts.join(", "), max);
}

/** What one line of a transcript says. */
export type TranscriptEvent =
  | { kind: "text"; id: string; text: string; ts?: string }
  | { kind: "tool-call"; id: string; name: string; input: JsonValue | undefined; ts?: string }
  | { kind: "tool-result"; id: string; isError: boolean };

function parseJson(line: string): JsonValue | undefined {
  try {
    const parsed: JsonValue = JSON.parse(line);
    return parsed;
  } catch {
    return undefined;
  }
}

/** A short stable id of a line that carries no uuid of its own. */
function lineId(line: string): string {
  return `l${createHash("sha1").update(line).digest("hex").slice(0, 16)}`;
}

function assistantEvents(entry: JsonRecord, line: string): TranscriptEvent[] {
  const { message } = entry;
  if (!isRecord(message) || !Array.isArray(message.content)) return [];
  const base = isText(entry.uuid) && entry.uuid !== "" ? entry.uuid : lineId(line);
  const ts = isText(entry.timestamp) ? entry.timestamp : undefined;
  const events: TranscriptEvent[] = [];
  message.content.forEach((block, index) => {
    if (!isRecord(block)) return;
    if (block.type === "text" && isText(block.text) && block.text.trim() !== "") {
      events.push(ts === undefined ? { kind: "text", id: `${base}-${String(index)}`, text: block.text.trim() } : { kind: "text", id: `${base}-${String(index)}`, text: block.text.trim(), ts });
    }
    if (block.type === "tool_use" && isText(block.name)) {
      const id = isText(block.id) && block.id !== "" ? block.id : `${base}-${String(index)}`;
      events.push(ts === undefined ? { kind: "tool-call", id, name: block.name, input: block.input } : { kind: "tool-call", id, name: block.name, input: block.input, ts });
    }
  });
  return events;
}

function resultEvents(entry: JsonRecord): TranscriptEvent[] {
  const { message } = entry;
  if (!isRecord(message) || !Array.isArray(message.content)) return [];
  const events: TranscriptEvent[] = [];
  for (const block of message.content) {
    if (isRecord(block) && block.type === "tool_result" && isText(block.tool_use_id)) events.push({ kind: "tool-result", id: block.tool_use_id, isError: block.is_error === true });
  }
  return events;
}

/**
 * The events of one transcript line, in order. A line that holds neither an assistant entry nor a tool
 * result is not parsed at all: a transcript also holds large request blobs.
 */
export function parseTranscriptLine(line: string): TranscriptEvent[] {
  if (!line.includes('"assistant"') && !line.includes('"tool_result"')) return [];
  const entry = parseJson(line);
  if (!isRecord(entry)) return [];
  if (entry.type === "assistant") return assistantEvents(entry, line);
  if (entry.type === "user") return resultEvents(entry);
  return [];
}

/** One decision of the run's gate log (`gate.jsonl`, src/cli/policy-check.ts). */
export interface GateEntry {
  at: string;
  verdict: string;
  tool: string;
  reason?: string;
  command?: string;
}

/** The decision a gate log line holds, or undefined for a line that is not one. */
export function parseGateLine(line: string): GateEntry | undefined {
  const entry = parseJson(line);
  if (!isRecord(entry) || !isText(entry.verdict) || !isText(entry.tool)) return undefined;
  const gate: GateEntry = { at: isText(entry.at) ? entry.at : "", verdict: entry.verdict, tool: entry.tool };
  if (isText(entry.reason)) gate.reason = entry.reason;
  if (isText(entry.command)) gate.command = entry.command;
  return gate;
}
