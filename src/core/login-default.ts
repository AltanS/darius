/**
 * The operator's login default (0.147.0, docs/keys.md, "Which login a run uses"):
 * which login order a run takes when its profile sets no `login`. One default for
 * every workspace (scope `global`) and one per workspace (`workspace:<project>`),
 * with the scope words and parser of the keys (src/core/keys.ts).
 *
 * THE LINE. `login.default` in the `_global` ledger, so it syncs to every host as
 * `key.budget` does: `{ scope, order }`, where `order` is a list of one or two
 * distinct sources (`["plan", "key"]`) or null for "unset". The newest line per
 * scope wins, in ledger order. A line whose scope or order does not read is passed
 * over, as keyView passes over a broken `key.*` line.
 *
 * One writer (`setLoginDefault`) and one view (`loginDefaultView`).
 */

import { globalLines, parseScope, scopeString, type KeyScope } from "./keys.ts";
import { appendLines, defaultWho } from "./ledger.ts";
import { isRunLoginKind, loginOrderProblem, type JsonValue, type LedgerLine, type LoginOrder, type RunLoginKind } from "./model.ts";
import { GLOBAL_PROJECT, openProject } from "./store.ts";

/** The ledger line type of the operator's login default. */
export const LOGIN_DEFAULT = "login.default";

/** One default in force: its scope, its order, and the line that set it. */
export interface LoginDefault {
  /** `global` or `workspace:<project>`. */
  scope: string;
  order: LoginOrder;
  at: string;
  host: string;
  who: string;
}

/** Every default in force: the global one, and one per workspace that has one, sorted by scope. */
export interface LoginDefaultView {
  global: LoginDefault | null;
  workspaces: LoginDefault[];
}

/** Where an operator order comes from: the workspace's default, or the global one. */
export interface OperatorOrder {
  order: LoginOrder;
  origin: "workspace" | "global";
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isTextList(value: JsonValue | undefined): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => isText(entry));
}

/** The order of a line: the list, null for "unset", or undefined when the field does not read. */
function orderOfLine(line: LedgerLine): LoginOrder | null | undefined {
  const { order } = line;
  if (order === null) return null;
  if (!isTextList(order) || loginOrderProblem(order) !== undefined) return undefined;
  return order.filter((word): word is RunLoginKind => isRunLoginKind(word));
}

/** The scope of a line in its one text form, or undefined when it does not read. Shared with the watch default. */
export function scopeOfLine(line: LedgerLine): string | undefined {
  const { scope } = line;
  if (!isText(scope)) return undefined;
  try {
    return scopeString(parseScope(scope));
  } catch {
    return undefined;
  }
}

/** The defaults in force, from `_global` lines in ledger order: the newest line per scope wins, and null unsets. */
export function loginDefaultView(lines: readonly LedgerLine[]): LoginDefaultView {
  const byScope = new Map<string, LoginDefault | null>();
  for (const line of lines) {
    if (line.type !== LOGIN_DEFAULT) continue;
    const scope = scopeOfLine(line);
    const order = orderOfLine(line);
    if (scope === undefined || order === undefined) continue;
    byScope.set(scope, order === null ? null : { scope, order, at: line.at, host: line.host, who: line.who });
  }
  const set = [...byScope.values()].filter((entry): entry is LoginDefault => entry !== null);
  return {
    global: set.find((entry) => entry.scope === "global") ?? null,
    workspaces: set.filter((entry) => entry.scope !== "global").toSorted((left, right) => left.scope.localeCompare(right.scope)),
  };
}

/** The defaults in force now, read from the `_global` ledger. */
export function readLoginDefaults(): LoginDefaultView {
  return loginDefaultView(globalLines());
}

/** The operator's order for a run of `project`: the workspace's default, else the global one, else undefined. */
export function operatorOrder(view: LoginDefaultView, project: string): OperatorOrder | undefined {
  const workspace = view.workspaces.find((entry) => entry.scope === `workspace:${project}`);
  if (workspace !== undefined) return { order: workspace.order, origin: "workspace" };
  if (view.global !== null) return { order: view.global.order, origin: "global" };
  return undefined;
}

/** Writes one `login.default` line for `scope`: the order, or null to unset it. */
export function setLoginDefault(input: { scope: KeyScope; order: LoginOrder | null; who?: string }): void {
  const order = input.order === null ? null : [...input.order];
  appendLines(openProject(GLOBAL_PROJECT, { create: true }), [{ who: input.who ?? defaultWho(), type: LOGIN_DEFAULT, scope: scopeString(input.scope), order }]);
}

/** An order as people read it: `plan`, or `plan, key`. */
export function orderWords(order: LoginOrder): string {
  return order.join(", ");
}
