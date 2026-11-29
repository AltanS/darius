/**
 * The login default of runs (0.147.0, docs/keys.md, "Which login a run uses"): the two
 * writes of Settings, Keys and the words the page shows. A run takes the first login of
 * its order that can start now. A profile's `login` in `.darius.toml` wins over the
 * defaults. Pure, except `setLoginDefault` and `unsetLoginDefault`, which POST through
 * `postJson` to `darius serve` (src/web/login-api.ts).
 */

import type { LoginDefaultRow, LoginSourceWord, LoginStatus, PlanLoginState } from "../../../src/web/api.ts";
import { postJson, type PostResult } from "./post.ts";

export const LOGIN_SET_PATH = "/api/login/set";
export const LOGIN_UNSET_PATH = "/api/login/unset";

/** The orders the page offers, in this order. */
export const LOGIN_ORDERS: readonly (readonly LoginSourceWord[])[] = [["plan"], ["key"], ["plan", "key"], ["key", "plan"]];

/** Sets the default for one workspace, or for all when `workspace` is null. The answer's `message` is one sentence. */
export function setLoginDefault(order: readonly LoginSourceWord[], workspace: string | null): Promise<PostResult> {
  return postJson(LOGIN_SET_PATH, workspace === null ? { order: [...order] } : { order: [...order], workspace });
}

/** Unsets the default for one workspace, or for all when `workspace` is null. */
export function unsetLoginDefault(workspace: string | null): Promise<PostResult> {
  return postJson(LOGIN_UNSET_PATH, workspace === null ? {} : { workspace });
}

/** `Plan login`, `Key`, or `Plan login, then key`. */
export function orderLabel(order: readonly LoginSourceWord[]): string {
  const words = order.map((source) => (source === "plan" ? "plan login" : "key"));
  const text = words.join(", then ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The default of one workspace, or null when it has none of its own (the global one then applies). */
export function workspaceDefault(status: Pick<LoginStatus, "defaults">, workspace: string): LoginDefaultRow | null {
  return status.defaults.workspaces.find((row) => row.workspace === workspace) ?? null;
}

/** The plan login of this machine in words: "Present (max)", "Not present" or "Not known". */
export function planLoginLabel(plan: PlanLoginState): string {
  if (plan.present === null) return "Not known";
  if (!plan.present) return "Not present";
  return plan.plan === null ? "Present" : `Present (${plan.plan})`;
}

// --- the Login section of the Keys page (0.147.0) ------------------------------------------

/** The value of the "not set" choice of a select. */
export const UNSET_VALUE = "";

/** The text of the built-in path, for the sentence that has no default anywhere. */
const BUILT_IN_WORDS = "the key when one is set, else the plan login";

/** The orders the harness offers, from `LOGIN_ORDERS`: an order with a source the harness does not offer is left out. */
export function offeredOrders(status: Pick<LoginStatus, "sources">): readonly (readonly LoginSourceWord[])[] {
  return LOGIN_ORDERS.filter((order) => order.every((source) => status.sources.includes(source)));
}

/** An order as the value of an `<option>`: `plan`, `plan,key`; the empty string for no default. */
export function orderValue(order: readonly LoginSourceWord[] | null): string {
  return order === null ? UNSET_VALUE : order.join(",");
}

/** The order that one value of an `<option>` stands for; null for the "not set" value or a value no order has. */
export function orderOfValue(value: string): readonly LoginSourceWord[] | null {
  return LOGIN_ORDERS.find((order) => orderValue(order) === value) ?? null;
}

/** An order in lower case, for a sentence: "plan login, then key". */
export function orderWords(order: readonly LoginSourceWord[]): string {
  return orderLabel(order).toLowerCase();
}

/** The workspaces the section lists: the ones the keys section knows, the ones the login data knows, then any workspace that has a default and is in neither list. */
export function loginWorkspaces(keysWorkspaces: readonly string[], status: Pick<LoginStatus, "workspaces" | "defaults">): string[] {
  return [...new Set([...keysWorkspaces, ...status.workspaces, ...status.defaults.workspaces.map((row) => row.workspace).filter((name) => name !== null)])];
}

/** What one row says about the default it has now, in words. */
export function defaultWords(status: Pick<LoginStatus, "defaults">, workspace: string | null): string {
  const own = workspace === null ? status.defaults.global : workspaceDefault(status, workspace);
  if (own !== null) return workspace === null ? `Set for all workspaces: ${orderWords(own.order)}.` : `Uses its own default: ${orderWords(own.order)}.`;
  if (workspace === null) return `Not set. Runs use the built-in path: ${BUILT_IN_WORDS}.`;
  const global = status.defaults.global;
  if (global !== null) return `Uses the global default: ${orderWords(global.order)}.`;
  return `Uses the built-in path: ${BUILT_IN_WORDS}.`;
}

/** The one sentence of consequence for an order, where it matters; null for the orders that need none. */
export function consequenceWords(order: readonly LoginSourceWord[] | null): string | null {
  if (order === null) return null;
  const text = orderValue(order);
  if (text === "plan") return "With the plan login alone, runs wait while the plan is at its limit.";
  if (text === "plan,key") return "While the plan is at its limit, runs go to the key and cost money, within the budget of the key.";
  return null;
}
