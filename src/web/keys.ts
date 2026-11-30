/**
 * The API keys as the web app reads them (docs/keys.md): the keys of this
 * machine and the facts the other machines synced, with state, last check and
 * budget, and the short list of keys that block runs (the Needs you count).
 * Reads only, through the exported read functions of src/core/keys.ts. No
 * value here ever holds a secret: the fingerprint is the most a row says.
 */

import type { KeyNeed, KeyRow, KeysStatus, KeyStateCode } from "./api.ts";
import { PROVIDERS, provider } from "../core/key-providers.ts";
import { activeBlock, BUDGET_WARN_SHARE, blockWords, checkWords, lastCheckOf, listKeys, nextReset, readKeyView, readMonthSpend, type KeyBlock, type KeyFact, type KeyRecord, type KeyView, type LastCheck } from "../core/keys.ts";
import { hostId } from "../core/ledger.ts";
import { listProjects } from "../core/store.ts";
import { errorMessage } from "../runtime.ts";

/** The one read address of the key state (docs/keys.md, "The web API"). */
export const KEYS_JSON_PATH = "/api/keys.json";

const WORKSPACE_PREFIX = "workspace:";

/** The workspace a scope names; null for `global`. */
export function workspaceOfScope(scope: string): string | null {
  return scope.startsWith(WORKSPACE_PREFIX) ? scope.slice(WORKSPACE_PREFIX.length) : null;
}

interface Stated {
  state: KeyStateCode;
  words: string;
  checkedAt: string | null;
  blockedUntil: string | null;
}

function stateOf(view: KeyView, host: string, fingerprint: string): Stated {
  const block: KeyBlock | undefined = activeBlock(view, fingerprint);
  const check: LastCheck | undefined = lastCheckOf(view, host, fingerprint);
  const checkedAt = check?.at ?? null;
  if (block !== undefined) return { state: block.reason, words: blockWords(block), checkedAt, blockedUntil: block.until?.slice(0, 10) ?? null };
  if (check === undefined) return { state: "not-checked", words: "not checked yet", checkedAt, blockedUntil: null };
  return { state: check.state, words: checkWords(check), checkedAt, blockedUntil: null };
}

function budgetOf(view: KeyView, fingerprint: string, now: Date, withSpend: boolean): KeyRow["budget"] {
  const budget = view.budgets[fingerprint];
  if (budget === undefined) return null;
  return {
    monthlyUsd: budget.monthly_usd,
    resetDay: budget.reset_day,
    spendUsd: withSpend ? readMonthSpend(fingerprint, now, budget.reset_day) : null,
    nextReset: nextReset(now, budget.reset_day).toISOString(),
  };
}

function rowOf(view: KeyView, now: Date, fact: Pick<KeyFact, "host" | "provider" | "scope" | "fingerprint" | "label">, self: boolean): KeyRow {
  const { label: providerLabel } = provider(fact.provider);
  return {
    host: fact.host,
    self,
    provider: fact.provider,
    providerLabel,
    workspace: workspaceOfScope(fact.scope),
    label: fact.label,
    fingerprint: fact.fingerprint,
    ...stateOf(view, fact.host, fact.fingerprint),
    budget: budgetOf(view, fact.fingerprint, now, self),
  };
}

/** The key records of this machine, or why its key file cannot be read. */
interface OwnRecords {
  records: KeyRecord[];
  unreadable: string | null;
}

function ownRecords(): OwnRecords {
  try {
    return { records: listKeys(), unreadable: null };
  } catch (cause) {
    return { records: [], unreadable: errorMessage(cause) };
  }
}

/** The keys of this machine from its key file, then the keys other machines report, each with its state. */
export function collectKeys(now: Date = new Date()): KeysStatus {
  const host = hostId();
  const view = readKeyView(now);
  const { records, unreadable } = ownRecords();
  const own = records.map((record) => rowOf(view, now, { host, provider: record.provider, scope: record.scope, fingerprint: record.fingerprint, label: record.label }, true));
  const others = view.keys.filter((fact) => fact.host !== host).map((fact) => rowOf(view, now, fact, false));
  return {
    host,
    providers: PROVIDERS.map((entry) => ({ id: entry.id, label: entry.label })),
    workspaces: listProjects(),
    budgetWarn: BUDGET_WARN_SHARE,
    keys: [...own, ...others.toSorted((left, right) => left.host.localeCompare(right.host) || left.providerLabel.localeCompare(right.providerLabel))],
    unreadable,
  };
}

/**
 * The keys of this machine that block runs: rejected, no credit, or budget used up. This is
 * the Needs you count of a key. A key file that cannot be read adds none (the Keys page says
 * why). A key that was never checked, or whose provider did not answer, blocks nothing.
 */
export function keyNeeds(now: Date = new Date()): KeyNeed[] {
  return blockedKeys(now).map(({ fingerprint: _fingerprint, at: _at, host: _host, ...need }) => need);
}

/** A blocked key with the facts the inbox needs (0.153.0): its fingerprint, and the time and host of the block line. */
export interface BlockedKey extends KeyNeed {
  fingerprint: string;
  at: string;
  host: string;
}

/** The keys of this machine that block runs, as `keyNeeds` reads them, each with its fingerprint and block line. */
export function blockedKeys(now: Date = new Date()): BlockedKey[] {
  const { records } = ownRecords();
  if (records.length === 0) return [];
  const view = readKeyView(now);
  return records.flatMap((record): BlockedKey[] => {
    const block = activeBlock(view, record.fingerprint);
    if (block === undefined) return [];
    return [{ provider: record.provider, providerLabel: provider(record.provider).label, workspace: workspaceOfScope(record.scope), reason: block.reason, until: block.until?.slice(0, 10) ?? null, fingerprint: record.fingerprint, at: block.at, host: block.host }];
  });
}

// --- the read address: GET /api/keys.json -------------------------------------------------

/** One key in the body of `GET /api/keys.json`. Every field is named here: a new field of `KeyRow` reaches the API only when it is added on purpose. */
export interface KeyJson {
  host: string;
  /** True for a key stored on the machine that answers. */
  self: boolean;
  provider: string;
  /** `global` or `workspace:<name>`. */
  scope: string;
  label: string;
  /** The first 12 hex characters of the SHA-256 of the key. Never the key. */
  fingerprint: string;
  state: KeyStateCode;
  words: string;
  /** The time of the last check on this machine; null when none. */
  lastCheck: string | null;
  /** What runs spent in this period; null without a budget, and for a key of another machine. */
  spendUsd: number | null;
  budget: { monthlyUsd: number; resetDay: number; nextReset: string } | null;
  /** The block that holds runs back, or null. `until` is a day (YYYY-MM-DD) or null. */
  block: { reason: KeyNeed["reason"]; until: string | null } | null;
}

/** One key that needs the operator. */
export interface KeyNeedJson {
  provider: string;
  scope: string;
  fingerprint: string;
  reason: KeyNeed["reason"] | "budget-near" | "unreadable";
  until: string | null;
}

/** The body of `GET /api/keys.json`: what the Keys page loader shows, with no key, no ciphertext and no path. */
export interface KeysJson {
  host: string;
  /** Why the key file of this machine cannot be read, or null. The text holds no path. */
  unreadable: string | null;
  keys: KeyJson[];
  needs: KeyNeedJson[];
  /** The keys that other machines report: facts only. */
  otherMachines: KeyJson[];
}

function scopeOf(workspace: string | null): string {
  return workspace === null ? "global" : `${WORKSPACE_PREFIX}${workspace}`;
}

function blockReason(state: KeyStateCode): KeyNeed["reason"] | null {
  return state === "rejected" || state === "no-credit" || state === "budget" ? state : null;
}

function jsonRow(row: KeyRow): KeyJson {
  const reason = blockReason(row.state);
  return {
    host: row.host,
    self: row.self,
    provider: row.provider,
    scope: scopeOf(row.workspace),
    label: row.label,
    fingerprint: row.fingerprint,
    state: row.state,
    words: row.words,
    lastCheck: row.checkedAt,
    spendUsd: row.budget?.spendUsd ?? null,
    budget: row.budget === null ? null : { monthlyUsd: row.budget.monthlyUsd, resetDay: row.budget.resetDay, nextReset: row.budget.nextReset },
    block: reason === null ? null : { reason, until: row.blockedUntil },
  };
}

/** The needs of the page: each blocked key of this machine, a key from BUDGET_WARN_SHARE of its budget (80 percent), and an unreadable key file. */
function needsOf(status: KeysStatus): KeyNeedJson[] {
  const needs: KeyNeedJson[] = [];
  if (status.unreadable !== null) needs.push({ provider: "", scope: "", fingerprint: "", reason: "unreadable", until: null });
  for (const row of status.keys.filter((entry) => entry.self)) {
    const reason = blockReason(row.state);
    const need = { provider: row.provider, scope: scopeOf(row.workspace), fingerprint: row.fingerprint };
    if (reason !== null) needs.push({ ...need, reason, until: row.blockedUntil });
    const spent = row.budget?.spendUsd ?? null;
    if (reason !== "budget" && row.budget !== null && spent !== null && row.budget.monthlyUsd > 0 && spent / row.budget.monthlyUsd >= BUDGET_WARN_SHARE) {
      needs.push({ ...need, reason: "budget-near", until: null });
    }
  }
  return needs;
}

/** The body of `GET /api/keys.json`, from the same read as the Keys page (`collectKeys`). */
export function keysJson(now: Date = new Date()): KeysJson {
  const status = collectKeys(now);
  return {
    host: status.host,
    unreadable: status.unreadable === null ? null : "the key file of this machine cannot be read; see darius key list",
    keys: status.keys.filter((row) => row.self).map(jsonRow),
    needs: needsOf(status),
    otherMachines: status.keys.filter((row) => !row.self).map(jsonRow),
  };
}
