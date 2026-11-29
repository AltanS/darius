/**
 * The switch of darius's Collie agent (0.149.0, docs/collie.md): off by default, on per host or for all
 * hosts. A `collie.agent` line in the `_global` ledger, so it syncs: `{ target, value }`, where `target`
 * is a host id or `*` (the default for all hosts) and `value` is `"on"`, `"off"` or null for "unset".
 * (The line's own `host` key is the writer's and is reserved, so the target has its own key.) The newest
 * line per target wins, in ledger order. A line whose target or value does not read is passed over. A line
 * for the host beats the `*` line, and both beat the built-in `off`.
 *
 * One writer (`setCollieAgent`) and one view (`collieAgentView`). A run reads the switch to know whether
 * its transcript must be known (`isCollieOn`); the web service reads it at start and every 60 s.
 */

import { globalLines } from "../core/keys.ts";
import { appendLines, defaultWho, hostId } from "../core/ledger.ts";
import type { JsonValue, LedgerLine } from "../core/model.ts";
import { GLOBAL_PROJECT, openProject } from "../core/store.ts";

/** The ledger line type of the switch. */
export const COLLIE_AGENT = "collie.agent";
/** The target of the default for all hosts. */
export const ALL_HOSTS = "*";

export type CollieValue = "on" | "off";

/** One setting in force: its target, its value, and the line that set it. */
export interface CollieSetting {
  target: string;
  value: CollieValue;
  at: string;
  host: string;
  who: string;
}

/** Every setting in force: the default for all hosts, and one per host, sorted by host. */
export interface CollieAgentView {
  all: CollieSetting | null;
  hosts: CollieSetting[];
}

/** Where the answer for a host comes from. */
export type CollieFrom = "host" | "all-hosts" | "built-in";

export interface CollieChoice {
  value: CollieValue;
  from: CollieFrom;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** The target of a line: `*` or a host id (no whitespace, 1 to 128 characters); undefined when it does not read. */
function targetOfLine(line: LedgerLine): string | undefined {
  const { target } = line;
  if (!isText(target) || target === "" || target.length > 128 || /\s/u.test(target)) return undefined;
  return target;
}

/** The value of a line: the setting, null for "unset", or undefined when the field does not read. */
function valueOfLine(line: LedgerLine): CollieValue | null | undefined {
  const { value } = line;
  if (value === null) return null;
  if (value === "on" || value === "off") return value;
  return undefined;
}

/** The settings in force, from `_global` lines in ledger order: the newest line per target wins, and null unsets. */
export function collieAgentView(lines: readonly LedgerLine[]): CollieAgentView {
  const byTarget = new Map<string, CollieSetting | null>();
  for (const line of lines) {
    if (line.type !== COLLIE_AGENT) continue;
    const target = targetOfLine(line);
    const value = valueOfLine(line);
    if (target === undefined || value === undefined) continue;
    byTarget.set(target, value === null ? null : { target, value, at: line.at, host: line.host, who: line.who });
  }
  const set = [...byTarget.values()].filter((entry): entry is CollieSetting => entry !== null);
  return {
    all: set.find((entry) => entry.target === ALL_HOSTS) ?? null,
    hosts: set.filter((entry) => entry.target !== ALL_HOSTS).toSorted((left, right) => left.target.localeCompare(right.target)),
  };
}

/** The settings in force now, read from the `_global` ledger. */
export function readCollieAgent(): CollieAgentView {
  return collieAgentView(globalLines());
}

/** The answer for `host`: its own line, else the `*` line, else off. */
export function chooseCollie(view: CollieAgentView, host: string): CollieChoice {
  const own = view.hosts.find((entry) => entry.target === host);
  if (own !== undefined) return { value: own.value, from: "host" };
  if (view.all !== null) return { value: view.all.value, from: "all-hosts" };
  return { value: "off", from: "built-in" };
}

/** True when the agent is on for this host now. A ledger that cannot be read counts as off. */
export function isCollieOn(host: string = hostId()): boolean {
  try {
    return chooseCollie(readCollieAgent(), host).value === "on";
  } catch {
    return false;
  }
}

/** Writes one `collie.agent` line for `target` (a host id or `*`): the value, or null to unset it. */
export function setCollieAgent(input: { target: string; value: CollieValue | null; who?: string }): void {
  appendLines(openProject(GLOBAL_PROJECT, { create: true }), [{ who: input.who ?? defaultWho(), type: COLLIE_AGENT, target: input.target, value: input.value }]);
}
