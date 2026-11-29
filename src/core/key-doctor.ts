/**
 * The "Keys" section of `darius doctor` (0.146.0, docs/keys.md): each key of this
 * host with its state words and the month's spend against its budget, a warning
 * when unattended rituals have no key to run with, and a warning while this
 * host's Claude plan login is blocked. Reads only: no check, no decrypt, no line.
 */

import { provider } from "./key-providers.ts";
import { activeBlock, blockWords, checkWords, globalLines, keyView, lastCheckOf, listKeys, loginBlockOf, nextReset, readMonthSpend, type KeyRecord, type KeyView } from "./keys.ts";
import { hostId } from "./ledger.ts";
import type { Ritual } from "./model.ts";
import { listProjects, openProject } from "./store.ts";
import { errorMessage } from "../runtime.ts";

function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** A key's state as the doctor line says it. */
interface KeyStateWords {
  words: string;
  isBad: boolean;
}

function stateWords(view: KeyView, host: string, print: string): KeyStateWords {
  const block = activeBlock(view, print);
  if (block !== undefined) return { words: blockWords(block), isBad: true };
  const check = lastCheckOf(view, host, print);
  if (check === undefined) return { words: "not checked yet", isBad: false };
  return { words: checkWords(check), isBad: check.state === "rejected" || check.state === "no-credit" };
}

function keyLine(record: KeyRecord, view: KeyView, at: { host: string; now: Date }): string {
  const { words, isBad } = stateWords(view, at.host, record.fingerprint);
  const budget = view.budgets[record.fingerprint];
  const spent = readMonthSpend(record.fingerprint, at.now, budget?.reset_day ?? 1);
  const money =
    budget === undefined
      ? `spent ${usd(spent)} this month, no budget`
      : `spent ${usd(spent)} of ${usd(budget.monthly_usd)} this month, resets ${nextReset(at.now, budget.reset_day).toISOString().slice(0, 10)}`;
  const named = record.label === "" ? "" : ` "${record.label}"`;
  return `${isBad ? "WARN: " : ""}${provider(record.provider).label}, ${record.scope}${named}, ${record.fingerprint}: ${words}; ${money}`;
}

/** The projects of this host with a ritual whose mode is not off: the ones the timer runs. */
function unattendedProjects(): string[] {
  return listProjects().filter((name) => {
    try {
      const project = openProject(name);
      return project.listItems("ritual").some((slug) => {
        const policy = project.readItem<Ritual>("ritual", slug)?.header.policy;
        return policy !== undefined && policy.mode !== "off";
      });
    } catch {
      return false;
    }
  });
}

/** The doctor lines. A problem starts with `WARN:`. */
export function keyDoctorLines(now: Date = new Date()): string[] {
  const host = hostId();
  const lines: string[] = [];
  let records: KeyRecord[];
  try {
    records = listKeys();
  } catch (cause) {
    return [`WARN: cannot read the keys: ${errorMessage(cause)}`];
  }
  const ledger = globalLines();
  const view = keyView(ledger, now);
  for (const record of records) lines.push(keyLine(record, view, { host, now }));
  const anthropic = records.filter((record) => record.provider === "anthropic");
  const hasGlobal = anthropic.some((record) => record.scope === "global");
  const keyless = hasGlobal ? [] : unattendedProjects().filter((name) => !anthropic.some((record) => record.scope === `workspace:${name}`));
  if (keyless.length > 0) {
    lines.push(`WARN: no Anthropic key resolves for ${keyless.join(", ")}, which run rituals unattended: those runs use the Claude plan login. From 1.0 a run needs a key or login = "plan". Set one: darius key set anthropic --stdin`);
  }
  const block = loginBlockOf(ledger, host, now);
  if (block !== undefined) lines.push(`WARN: the Claude plan login on ${host} is blocked until ${block.until.slice(0, 16).replace("T", " ")} UTC: ${block.detail} End it early: darius key unblock plan`);
  if (lines.length === 0) lines.push("no API keys on this host and no ritual runs unattended");
  return lines;
}
