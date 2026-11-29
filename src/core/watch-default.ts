/**
 * The operator's watch default (0.148.0, docs/concept.md, "Harnesses, profiles and surfaces" >
 * "Surfaces"): whether a headless run gets a viewer in an hc terminal when its profile sets no
 * `watch`. One default for every workspace (scope `global`) and one per workspace
 * (`workspace:<project>`), built as the login default (src/core/login-default.ts) with the same
 * scope words.
 *
 * THE LINE. `watch.default` in the `_global` ledger, so it syncs to every host: `{ scope, value }`,
 * where `value` is `"hc"`, `"off"` or null for "unset". The newest line per scope wins, in ledger
 * order. A line whose scope or value does not read is passed over.
 *
 * PRECEDENCE for a run: the profile's `watch`, then the workspace default, then the global
 * default, then the built-in `off`.
 *
 * One writer (`setWatchDefault`) and one view (`watchDefaultView`).
 */

import { globalLines, scopeString, type KeyScope } from "./keys.ts";
import { appendLines, defaultWho } from "./ledger.ts";
import { scopeOfLine } from "./login-default.ts";
import { isWatchSetting, type JsonValue, type LedgerLine, type SurfaceId, type WatchSetting } from "./model.ts";
import { GLOBAL_PROJECT, openProject } from "./store.ts";

/** The ledger line type of the operator's watch default. */
export const WATCH_DEFAULT = "watch.default";

/** One default in force: its scope, its value, and the line that set it. */
export interface WatchDefault {
  /** `global` or `workspace:<project>`. */
  scope: string;
  value: WatchSetting;
  at: string;
  host: string;
  who: string;
}

/** Every default in force: the global one, and one per workspace that has one, sorted by scope. */
export interface WatchDefaultView {
  global: WatchDefault | null;
  workspaces: WatchDefault[];
}

/** Where a run's watch value comes from: its profile, the workspace default, the global default, or nothing set (off). */
export type WatchFrom = "profile" | "workspace" | "global" | "built-in";

/** The watch value of a run and where it comes from. */
export interface WatchChoice {
  value: WatchSetting;
  from: WatchFrom;
}

/** The watch value of a run once its surface is known: `isOn` only for `hc` on a headless run; the other surfaces ignore it. */
export interface WatchDecision extends WatchChoice {
  isOn: boolean;
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

/** The value of a line: the setting, null for "unset", or undefined when the field does not read. */
function valueOfLine(line: LedgerLine): WatchSetting | null | undefined {
  const { value } = line;
  if (value === null) return null;
  if (!isText(value) || !isWatchSetting(value)) return undefined;
  return value;
}

/** The defaults in force, from `_global` lines in ledger order: the newest line per scope wins, and null unsets. */
export function watchDefaultView(lines: readonly LedgerLine[]): WatchDefaultView {
  const byScope = new Map<string, WatchDefault | null>();
  for (const line of lines) {
    if (line.type !== WATCH_DEFAULT) continue;
    const scope = scopeOfLine(line);
    const value = valueOfLine(line);
    if (scope === undefined || value === undefined) continue;
    byScope.set(scope, value === null ? null : { scope, value, at: line.at, host: line.host, who: line.who });
  }
  const set = [...byScope.values()].filter((entry): entry is WatchDefault => entry !== null);
  return {
    global: set.find((entry) => entry.scope === "global") ?? null,
    workspaces: set.filter((entry) => entry.scope !== "global").toSorted((left, right) => left.scope.localeCompare(right.scope)),
  };
}

/** The defaults in force now, read from the `_global` ledger. */
export function readWatchDefaults(): WatchDefaultView {
  return watchDefaultView(globalLines());
}

/** The watch value of a run of `project`: its profile's, else the workspace default, else the global one, else off. */
export function chooseWatch(input: { watch: WatchSetting | undefined; project: string; defaults: WatchDefaultView }): WatchChoice {
  const { watch, project, defaults } = input;
  if (watch !== undefined) return { value: watch, from: "profile" };
  const workspace = defaults.workspaces.find((entry) => entry.scope === `workspace:${project}`);
  if (workspace !== undefined) return { value: workspace.value, from: "workspace" };
  if (defaults.global !== null) return { value: defaults.global.value, from: "global" };
  return { value: "off", from: "built-in" };
}

/** The decision for a run that took `surface` (after any fallback to headless). */
export function decideWatch(choice: WatchChoice, surface: SurfaceId): WatchDecision {
  return { ...choice, isOn: choice.value === "hc" && surface === "headless" };
}

/** Writes one `watch.default` line for `scope`: the value, or null to unset it. */
export function setWatchDefault(input: { scope: KeyScope; value: WatchSetting | null; who?: string }): void {
  appendLines(openProject(GLOBAL_PROJECT, { create: true }), [{ who: input.who ?? defaultWho(), type: WATCH_DEFAULT, scope: scopeString(input.scope), value: input.value }]);
}
