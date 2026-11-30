/**
 * An inbox for a status that is not a store (0.154.0): the demo (`demoContext`) and the tests have a
 * `HostStatus` fixture, not ledgers, so there is nothing for `collectInbox` (src/core/inbox.ts) to walk.
 * This reads the fixture the way the app read the status before 0.154.0 and returns the items the server
 * would return for such a store. It is for fixtures only: the real app never calls it, and the real list
 * is built from the ledgers. The items carry the fields the cards need, not the commands (`act`).
 */

import type { InboxItem } from "../../src/core/inbox.ts";
import type { CandleRow, HostStatus, KeyNeed, ProjectStatus, RunRow } from "../../src/web/api.ts";
import { outcomeTone } from "../app/lib/tone.ts";
import { href } from "../app/lib/paths.ts";
import { activity, askStacks, isDjinn, itemLabel, stuckFor } from "../app/lib/view.ts";

function runItem(project: ProjectStatus, run: RunRow): Pick<InboxItem, "project" | "ref" | "href" | "act" | "host"> {
  const [kind = "", slug = ""] = run.item.split("/");
  return { project: project.name, host: run.host, ref: kind === "vigil" ? { run: run.run, vigil: slug } : { run: run.run, ritual: slug }, href: href({ to: "run", ws: project.name, run: run.run }), act: `darius run show ${run.run} --project ${project.name}` };
}

function keyItem(key: KeyNeed, now: string): InboxItem {
  const detail = key.reason === "rejected" ? "rejected by the provider" : key.reason === "no-credit" ? "no credit left" : `monthly budget used up${key.until === null ? "" : ` until ${key.until}`}`;
  const fix = key.reason === "rejected" ? "Set a new key." : key.reason === "no-credit" ? "Add credit with the provider, then check it again." : "Raise the budget or unblock the key.";
  return { id: `key-blocked:${key.workspace ?? "_global"}:${key.provider}`, kind: "key-blocked", project: key.workspace, title: `${key.providerLabel} key`, detail, fix, severity: "high", since: now, ref: { key: key.provider }, act: "darius key list", href: "/settings/keys" };
}

function projectItems(project: ProjectStatus, candles: readonly CandleRow[], status: HostStatus): InboxItem[] {
  const name = project.name;
  if (project.error !== null) return [{ id: `unreadable-project:${name}`, kind: "unreadable-project", project: name, title: name, detail: project.error, severity: "high", since: status.generatedAt, ref: {}, act: `darius doctor --project ${name}`, href: href({ to: "overview", ws: name }) }];
  const runs = activity([project], { withImported: false }).filter((run) => run.who !== "acceptance");
  const items: InboxItem[] = [];
  for (const run of runs.filter((one) => one.phase === "held")) {
    items.push({ ...runItem(project, run), id: `hold:${name}:${run.run}`, kind: "hold", title: run.label, detail: run.questions[run.holdFrom ?? 0] ?? "It has no question. Resume or close it from the command line.", severity: "high", since: run.startedAt });
  }
  for (const stack of askStacks(runs)) {
    const run = stack.main;
    const ask: InboxItem = { ...runItem(project, run), id: `question:${name}:${run.run}`, kind: "question", title: run.label, severity: "high", since: run.endedAt ?? run.startedAt };
    if (stack.earlier.length > 0) ask.earlier = stack.earlier.map((older) => older.run);
    items.push(ask);
  }
  for (const ritual of project.rituals.filter((one) => isDjinn(one))) {
    const last = runs.find((run) => run.item === `ritual/${ritual.slug}`);
    if (last === undefined || last.phase !== "closed" || outcomeTone(last.outcome) !== "bad" || last.acknowledged !== null) continue;
    items.push({ ...runItem(project, last), id: `failed-run:${name}:${last.run}`, kind: "failed-run", title: ritual.title, detail: last.reason ?? last.outcome ?? "failed", severity: "medium", since: last.endedAt ?? last.startedAt });
  }
  const flagged = project.vigils.filter((vigil) => vigil.flagged && !vigil.paused);
  const flaggedItems = new Set(flagged.map((vigil) => `vigil/${vigil.slug}`));
  for (const run of runs) {
    if (stuckFor(run, status.generatedAt) === null || flaggedItems.has(run.item)) continue;
    items.push({ ...runItem(project, run), id: `stuck-run:${name}:${run.run}`, kind: "stuck-run", title: itemLabel(project, run.item), detail: "running for hours", severity: "medium", since: run.startedAt });
  }
  // The status counts the lit candles (`candles.lit`): a project that counts none has none waiting, whatever the list holds.
  const lit = project.candles.lit > 0 ? candles.filter((one) => one.project === name && one.status === "lit") : [];
  for (const row of lit) {
    items.push({ id: `candle:${name}:${row.key}`, kind: "candle", project: name, title: row.title, detail: [row.severity, row.target].filter((part) => part !== undefined).join(" "), severity: row.severity, since: row.firstSeen.at, ref: { candle: row.key }, act: `darius candle show ${row.key} --project ${name}`, href: href({ to: "candle", ws: name, key: row.key }) });
  }
  // A status that counts lit candles but lists none (a fixture of counts) still has them waiting.
  for (let index = lit.length; index < project.candles.lit; index += 1) {
    items.push({ id: `candle:${name}:lit-${String(index)}`, kind: "candle", project: name, title: "A lit candle", severity: "medium", since: status.generatedAt, ref: {}, act: `darius candle list --project ${name}`, href: href({ to: "section", ws: name, section: "candles" }) });
  }
  for (const vigil of flagged) {
    items.push({ id: `vigil:${name}:${vigil.slug}`, kind: "vigil", project: name, title: vigil.title, detail: `its check is flagged (${vigil.failKind ?? "unknown"})`, severity: "medium", since: vigil.lastCheckedAt ?? status.generatedAt, ref: { vigil: vigil.slug }, act: `darius vigil show ${vigil.slug} --project ${name}`, href: href({ to: "vigil", ws: name, slug: vigil.slug }) });
  }
  return items;
}

const RANK = ["critical", "high", "medium", "low", "info"];

/** The inbox of a status fixture: every project (the self-test one too), the keys of the status, critical first, then the oldest first. */
export function inboxOfStatus(status: HostStatus, candles: readonly CandleRow[] = []): InboxItem[] {
  const items = [...status.projects.flatMap((project) => projectItems(project, candles, status)), ...status.keys.map((key) => keyItem(key, status.generatedAt))];
  return items.toSorted((left, right) => RANK.indexOf(left.severity) - RANK.indexOf(right.severity) || left.since.localeCompare(right.since) || left.id.localeCompare(right.id));
}

