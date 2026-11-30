/**
 * The agent's own note in the runtime dir (0.149.0, `darius-collie-status.json`): the state the web service
 * that runs the agent is in, and why it did not open. It adds DETAIL to `darius collie status` and `darius
 * doctor`; it never decides whether the agent is served: the wire's hello over the socket does.
 *
 * Two web services can run on one host (a second `darius serve` by hand). The note records its writer's pid,
 * a process does not overwrite the note of another live process that is serving, and a reader uses a note only
 * when its writer is alive.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";

import type { JsonValue } from "../core/model.ts";
import { isRecord, parseJson, textOf } from "./json.ts";

export interface StatusNote {
  state: "serving" | "error" | "off";
  /** Why it did not open, when it did not. */
  error?: string;
  socket?: string;
  /** Question cards (0.152.0): whether this service declared them, and why not when it did not. */
  cards?: CardsNote;
  /** Orders (0.155.0): whether this service declared send and starters, and why not when it did not. */
  orders?: CardsNote;
  at: string;
  pid: number;
}

export interface CardsNote {
  active: boolean;
  why?: string;
}

/** True when a process with this pid exists (a process of another user counts: `EPERM`). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return cause instanceof Error && "code" in cause && cause.code === "EPERM";
  }
}

function isNumber(value: JsonValue | undefined): value is number {
  return typeof value === "number";
}

function stateOf(value: string | undefined): StatusNote["state"] | undefined {
  return value === "serving" || value === "error" || value === "off" ? value : undefined;
}

/** `{ active, why? }` of the note, or undefined when it does not read. */
function noteOf(value: JsonValue | undefined): CardsNote | undefined {
  if (!isRecord(value) || (value.active !== true && value.active !== false)) return undefined;
  const why = textOf(value.why);
  return why === undefined ? { active: value.active } : { active: value.active, why };
}

/** The note in `file`, or null when there is none or it does not read. */
export function readNote(file: string | undefined): StatusNote | null {
  if (file === undefined || !existsSync(file)) return null;
  try {
    const parsed = parseJson(readFileSync(file, "utf8"));
    if (!isRecord(parsed)) return null;
    const state = stateOf(textOf(parsed.state));
    const { pid } = parsed;
    if (state === undefined || !isNumber(pid)) return null;
    const note: StatusNote = { state, at: textOf(parsed.at) ?? "", pid };
    const error = textOf(parsed.error);
    if (error !== undefined) note.error = error;
    const socket = textOf(parsed.socket);
    if (socket !== undefined) note.socket = socket;
    const cards = noteOf(parsed.cards);
    if (cards !== undefined) note.cards = cards;
    const orders = noteOf(parsed.orders);
    if (orders !== undefined) note.orders = orders;
    return note;
  } catch {
    return null;
  }
}

/** The note of a live process, for a reader: a dead writer's note is old news. */
export function liveNote(file: string | undefined): StatusNote | null {
  const note = readNote(file);
  return note !== null && isAlive(note.pid) ? note : null;
}

/**
 * Writes `note` unless another live process that is serving wrote the file: a second web service that fails to
 * open the socket must not put its error over the one that serves. Returns true when it wrote.
 */
export function writeNote(file: string, note: StatusNote): boolean {
  const current = readNote(file);
  if (current !== null && current.pid !== note.pid && current.state === "serving" && isAlive(current.pid)) return false;
  try {
    writeFileSync(file, `${JSON.stringify(note)}\n`, { mode: 0o600 });
    return true;
  } catch {
    // The note helps `collie status`; the agent works without it.
    return false;
  }
}
