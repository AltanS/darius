/**
 * The inbox (0.153.0, docs/concept.md, "Inbox and digest"): one server-side list of everything that waits for
 * the operator, across all workspaces. Pure reads, no model call, no write.
 *
 * It is a DERIVED list. Nothing is stored: each read walks the ledgers and the items, so the same store gives
 * the same list on every host, and there is no second lifecycle to keep in step. A hold is an inbox item and
 * not a candle line: the `run.held` line is its one notice, and the item ends when the run leaves the held phase.
 *
 * THE ONE SOURCE (0.154.0). The web app draws its Needs you list and every Needs you count from this list, through
 * `WebContext.inbox` (web/app/lib/inbox.ts maps the kinds to the cards); the browser keeps no rule of its own. The
 * kinds map to the parts of a count in the web app (`NeedPart`) as shown on the right:
 *
 *   hold              a run in the held phase                                  (part `answer`)
 *   question          the newest open ask of each ritual: a complete run whose result asks questions
 *                     and nobody answered or dismissed it; older open asks of the ritual are `earlier` (`answer`)
 *   failed-run        a djinn's newest run closed with a bad outcome and nobody acknowledged it  (`failed`)
 *   stuck-run         a run still running two hours after it started, unless a flagged vigil shows it (`stuck`)
 *   candle            a lit candle                                             (`candle`)
 *   vigil             a flagged vigil that is not paused                       (`vigil`)
 *   key-blocked       a key of this machine that is rejected, has no credit or has its budget used up (`key`)
 *   unreadable-project a project darius could not read                         (`unreadable`)
 *
 * Vigils that only a legacy checkout holds (`legacyVigilRows` in src/web/status.ts) are never flagged, so they never
 * wait; this module does not read them, and a run of one shows its slug as the title. A flagged vigil that is paused
 * does not wait, and its stuck check shows as a stuck run.
 * Every id ends with a short hash of the raw reference (`inboxId`). A candle key that is not safe to show stays out
 * of `ref` and `act`, and its `href` is the candle list.
 *
 * Findings are not in it. Runs of `import` and `acceptance` are left out. The projects that test darius itself
 * (`darius-selftest`) are left out unless named by `project`, as the web app's total leaves them out (`includeSelftest` lists them too, for the web app, which
 * filters by its own setting). This module reads every run of a project, not the newest 20 of the status, so an old
 * open question or held run shows here; and a project is unreadable here only when the reads this module makes fail.
 *
 * Every text in an item is untrusted: titles and details pass `oneLine`, `maskSecrets` and a clip of 160
 * characters. An `act` command quotes a candle key only when the key is plain; else it falls back to the list.
 */

import { createHash } from "node:crypto";

import { collectCandles } from "./candle-index.ts";
import { ritualState } from "./due.ts";
import { hostId, readLedger } from "./ledger.ts";
import { maskSecrets } from "./mask-secrets.ts";
import type { JsonValue, LedgerLine, Ritual, Vigil } from "./model.ts";
import { parseResult, SEVERITIES, type Severity } from "./result.ts";
import { GLOBAL_PROJECT, getBlobText, listProjects, openProject, type Project } from "./store.ts";
import { vigilStatus } from "./sweep.ts";
import { runPagePath } from "./report-email.ts";
import { clipText } from "./transcript.ts";
import { errorMessage } from "../runtime.ts";
import { oneLine } from "../tui/text.ts";
import type { KeyNeed, RunRow } from "../web/api.ts";
import { blockedKeys } from "../web/keys.ts";
import { runRows } from "../web/status.ts";

export const INBOX_KINDS = ["hold", "question", "failed-run", "stuck-run", "candle", "vigil", "key-blocked", "unreadable-project"] as const;
export type InboxKind = (typeof INBOX_KINDS)[number];

/** The most characters of a title or a detail. */
export const INBOX_TEXT_MAX = 160;

/** The most older open asks a `question` item names in `earlier`. */
export const INBOX_EARLIER_MAX = 10;

/** A run that runs this long is stuck (the web app's `STUCK_AFTER_MS`, web/app/lib/view.ts, for its Running row). */
const STUCK_AFTER_MS = 2 * 60 * 60_000;

/** The projects that test darius itself (the web app's `SELFTEST_PROJECTS`). */
const SELFTEST_PROJECTS: ReadonlySet<string> = new Set(["darius-selftest"]);

/** True for a project that tests darius itself: the inbox and the digest leave it out unless it is named. */
export function isSelftestProject(name: string): boolean {
  return SELFTEST_PROJECTS.has(name);
}

/** The runs home never shows (imported and acceptance runs). */
const NOISE_WHO: ReadonlySet<string> = new Set(["import", "acceptance"]);

/** The outcomes the web app paints as a failure (`BAD_OUTCOMES` in web/app/lib/tone.ts, `outcomeTone` "bad"). */
const BAD_OUTCOMES: ReadonlySet<string> = new Set(["failed", "refused", "error", "box-broken", "gate-broken", "harness-unchecked", "profile-invalid", "subagents-unproven", "tool-missing", "no-key", "key-blocked", "key-unreadable", "budget-used-up", "plan-limit", "no-plan", "plan-auth", "no-login", "ritual-blocked"]);

export interface InboxRef {
  run?: string;
  ritual?: string;
  candle?: string;
  vigil?: string;
  key?: string;
}

export interface InboxItem {
  id: string;
  kind: InboxKind;
  /** The project name; null for a global item (a key for all workspaces). */
  project: string | null;
  /** The host that wrote the deciding line, when the line has one. */
  host?: string;
  title: string;
  detail?: string;
  severity: Severity;
  /** ISO time of the line that made it wait. */
  since: string;
  ref: InboxRef;
  /** The one command a person runs for it. It holds no answer. */
  act: string;
  /** The web app path the card of the item links to. */
  href: string;
  /** For a `question`: the runs of older open asks of the same ritual, newest first, at most `INBOX_EARLIER_MAX`. They fold under the card and add to no count. Absent when there are none. */
  earlier?: string[];
  /** For a `key-blocked` item: the next step in one plain sentence. */
  fix?: string;
}

export interface InboxOptions {
  /** Only this project's items (and no global one). */
  project?: string;
  /** List the projects that test darius itself too (the web app does; `project` names one anyway). */
  includeSelftest?: boolean;
  /** The clock; for tests. */
  now?: Date;
}

// --- text --------------------------------------------------------------------------------

/** One line of untrusted text: no control character, no secret, at most INBOX_TEXT_MAX characters. */
export function inboxLine(text: string): string {
  return clipText(maskSecrets(oneLine(text)), INBOX_TEXT_MAX);
}

/**
 * The id of an item: `<kind>:<project or _global>:<the reference as shown>:<8 hex of the hash of the raw reference>`.
 * The shown part is cleaned and masked, so two raw references may show alike; the hash tells them apart, and it is
 * the same at each read.
 */
export function inboxId(kind: InboxKind, project: string | null, raw: string): string {
  const hash = createHash("sha256").update(raw).digest("hex").slice(0, 8);
  return `${kind}:${project ?? GLOBAL_PROJECT}:${inboxLine(raw)}:${hash}`;
}

const PLAIN_WORD = /^[A-Za-z0-9._:/@%+=,-]+$/u;

/** A shell word: plain as it is, else in single quotes. Null when the text holds a control character. */
function shellWord(text: string): string | null {
  if (oneLine(text) !== text) return null;
  return PLAIN_WORD.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

function enc(text: string): string {
  return encodeURIComponent(text);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

// --- one project -------------------------------------------------------------------------

interface Context {
  now: Date;
}

function runAct(project: string, run: string): string {
  return `darius run show ${shellWord(run) ?? "<run>"} --project ${shellWord(project) ?? "<project>"}`;
}

function itemRef(run: RunRow): InboxRef {
  const [kind = "", slug = ""] = run.item.split("/");
  if (kind === "vigil") return { run: run.run, vigil: slug };
  return { run: run.run, ritual: slug };
}

/** The title of a run's item: the ritual's or the vigil's title, else its slug. */
function labelOf(titles: ReadonlyMap<string, string>, item: string): string {
  return titles.get(item) ?? item.split("/")[1] ?? item;
}

/** The newest line of `type` for `run`, from an index built once. */
function newestByRun(ledger: readonly LedgerLine[], type: string): Map<string, LedgerLine> {
  const found = new Map<string, LedgerLine>();
  for (const line of ledger) {
    if (line.type === type && isText(line.run)) found.set(line.run, line);
  }
  return found;
}

/** The first question of the result of a complete run, or undefined when the blob does not read. */
function firstQuestion(project: Project, completed: LedgerLine | undefined): string | undefined {
  const sha = completed?.result_sha;
  if (!isText(sha)) return undefined;
  const blob = getBlobText(project, sha);
  if (blob === null) return undefined;
  const parsed = parseResult(blob);
  return "result" in parsed ? parsed.result.questions[0]?.text : undefined;
}

function runItems(input: { project: Project; ledger: readonly LedgerLine[]; runs: readonly RunRow[]; djinns: readonly string[]; flaggedItems: ReadonlySet<string>; titles: ReadonlyMap<string, string>; ctx: Context }): InboxItem[] {
  const { project, ledger, runs, titles, ctx } = input;
  const name = project.name;
  const items: InboxItem[] = [];
  const held = newestByRun(ledger, "run.held");
  const completed = newestByRun(ledger, "run.completed");
  const base = (run: RunRow) => ({ project: name, ref: itemRef(run), act: runAct(name, run.run), href: runPagePath(name, run.run) });

  for (const run of runs) {
    if (run.phase !== "held") continue;
    const line = held.get(run.run);
    const question = run.questions[run.holdFrom ?? 0];
    const item: InboxItem = {
      ...base(run),
      id: inboxId("hold", name, run.run),
      kind: "hold",
      title: inboxLine(labelOf(titles, run.item)),
      detail: inboxLine(question ?? "It has no question. Resume or close it from the command line."),
      severity: "high",
      since: line?.at ?? run.startedAt,
    };
    if (line !== undefined) item.host = line.host;
    items.push(item);
  }

  // The newest open ask of each ritual: a complete run, asks open, nobody acknowledged it. The older open asks of
  // the ritual fold under it (`earlier`) and are no item of their own.
  const asks = new Map<string, RunRow[]>();
  for (const run of runs) {
    const isOpenAsk = run.phase === "closed" && run.outcome === "complete" && (run.result?.questions ?? 0) > 0 && run.acknowledged === null;
    if (!isOpenAsk) continue;
    asks.set(run.item, [...(asks.get(run.item) ?? []), run]);
  }
  for (const group of asks.values()) {
    const [run, ...older] = group.toSorted((left, right) => right.startedAt.localeCompare(left.startedAt));
    if (run === undefined) continue;
    const line = completed.get(run.run);
    const question = firstQuestion(project, line);
    const item: InboxItem = {
      ...base(run),
      id: inboxId("question", name, run.run),
      kind: "question",
      title: inboxLine(labelOf(titles, run.item)),
      severity: "high",
      since: run.endedAt ?? run.startedAt,
    };
    if (question !== undefined) item.detail = inboxLine(question);
    if (line !== undefined) item.host = line.host;
    if (older.length > 0) item.earlier = older.slice(0, INBOX_EARLIER_MAX).map((other) => other.run);
    items.push(item);
  }

  // A djinn's newest run, closed with a bad outcome and not acknowledged.
  for (const slug of input.djinns) {
    const item = `ritual/${slug}`;
    const last = runs.find((run) => run.item === item);
    if (last === undefined || last.phase !== "closed" || last.outcome === null || !BAD_OUTCOMES.has(last.outcome) || last.acknowledged !== null) continue;
    const line = completed.get(last.run);
    const failed: InboxItem = {
      ...base(last),
      id: inboxId("failed-run", name, last.run),
      kind: "failed-run",
      title: inboxLine(labelOf(titles, item)),
      detail: inboxLine(last.reason ?? last.outcome),
      severity: "medium",
      since: last.endedAt ?? last.startedAt,
    };
    if (line !== undefined) failed.host = line.host;
    items.push(failed);
  }

  // A run that has run for hours. A flagged vigil shows its own stuck check, so that run shows once.
  for (const run of runs) {
    if (run.phase !== "running" || input.flaggedItems.has(run.item)) continue;
    const size = ctx.now.getTime() - Date.parse(run.startedAt);
    if (Number.isNaN(size) || size < STUCK_AFTER_MS) continue;
    items.push({
      ...base(run),
      id: inboxId("stuck-run", name, run.run),
      kind: "stuck-run",
      host: run.host,
      title: inboxLine(labelOf(titles, run.item)),
      detail: `running for ${String(Math.floor(size / 3_600_000))} h`,
      severity: "medium",
      since: run.startedAt,
    });
  }
  return items;
}

function candleItems(project: Project, ledger: readonly LedgerLine[]): InboxItem[] {
  const name = project.name;
  const byId = new Map(ledger.map((line) => [line.id, line]));
  return collectCandles(project, ledger)
    .filter((candle) => candle.status === "lit")
    .map((candle) => {
      const quoted = shellWord(candle.key);
      const safeKey = oneLine(candle.key) === candle.key && maskSecrets(candle.key) === candle.key;
      // A key that is not safe to show stays out of the ref and the act, and the href points to the list.
      const ref: InboxRef = safeKey ? { candle: candle.key } : {};
      if (candle.ritual !== undefined) ref.ritual = candle.ritual;
      if (candle.run !== undefined) ref.run = candle.run;
      const item: InboxItem = {
        id: inboxId("candle", name, candle.key),
        kind: "candle",
        project: name,
        title: inboxLine(candle.title),
        detail: inboxLine([candle.severity, candle.target].filter((part) => part !== undefined).join(" ")),
        severity: candle.severity,
        since: candle.firstSeen.at,
        ref,
        act: quoted !== null && safeKey ? `darius candle show ${quoted} --project ${shellWord(name) ?? "<project>"}` : `darius candle list --project ${shellWord(name) ?? "<project>"}`,
        href: safeKey ? `/w/${enc(name)}/candles/${enc(candle.key)}` : `/w/${enc(name)}/candles`,
      };
      const host = byId.get(candle.firstSeen.line)?.host;
      if (host !== undefined) item.host = host;
      return item;
    });
}

interface VigilFacts {
  items: InboxItem[];
  /** `vigil/<slug>` of every flagged vigil that is not paused: the card of such a vigil shows its stuck check. */
  flagged: Set<string>;
  titles: Map<string, string>;
}

/** Plain wording for a flagged vigil's failKind, matching docs/glossary.md and vigil-candle.ts. */
function vigilFlagDetail(failKind: string | undefined): string {
  if (failKind === "pending") return "a check is still pending";
  if (failKind === "broken") return "a check could not run (broken)";
  return "a check failed";
}

function vigilItems(project: Project, ledger: readonly LedgerLine[], ctx: Context): VigilFacts {
  const name = project.name;
  const facts: VigilFacts = { items: [], flagged: new Set(), titles: new Map() };
  const slugs = project.listItems("vigil");
  if (slugs.length === 0) return facts;
  const byItem = new Map<string, LedgerLine[]>();
  for (const line of ledger) {
    if (line.item === undefined || !line.item.startsWith("vigil/")) continue;
    const known = byItem.get(line.item);
    if (known === undefined) byItem.set(line.item, [line]);
    else known.push(line);
  }
  for (const slug of slugs) {
    const doc = project.readItem<Vigil>("vigil", slug);
    if (doc === null) continue;
    const item = `vigil/${slug}`;
    facts.titles.set(item, doc.header.title);
    const lines = byItem.get(item) ?? [];
    const status = vigilStatus(slug, lines, undefined, ctx.now);
    if (!status.flagged) continue;
    // A paused vigil is snoozed on purpose: it asks nothing until it resumes, and its stuck check shows as a stuck run.
    if (status.paused) continue;
    facts.flagged.add(item);
    const swept = lines.findLast((line) => line.type === "vigil.swept" && line.outcome === "failed");
    const entry: InboxItem = {
      id: inboxId("vigil", name, slug),
      kind: "vigil",
      project: name,
      title: inboxLine(doc.header.title),
      detail: vigilFlagDetail(status.failKind),
      severity: "medium",
      since: swept?.at ?? lines.at(-1)?.at ?? ctx.now.toISOString(),
      ref: { vigil: slug },
      act: `darius vigil show ${shellWord(slug) ?? "<slug>"} --project ${shellWord(name) ?? "<project>"}`,
      href: `/w/${enc(name)}/vigils/${enc(slug)}`,
    };
    if (swept !== undefined) entry.host = swept.host;
    facts.items.push(entry);
  }
  return facts;
}

/** The slugs of the djinns: rituals darius starts (mode not off, active) that follow a repo skill. */
/** The djinn slugs of a project and the title of each ritual by item name. */
interface Djinns {
  djinns: string[];
  titles: Map<string, string>;
}

function djinnSlugs(project: Project, ledger: readonly LedgerLine[], ctx: Context): Djinns {
  const titles = new Map<string, string>();
  const djinns: string[] = [];
  const byItem = new Map<string, LedgerLine[]>();
  for (const line of ledger) {
    if (line.item === undefined || !line.item.startsWith("ritual/")) continue;
    const known = byItem.get(line.item);
    if (known === undefined) byItem.set(line.item, [line]);
    else known.push(line);
  }
  for (const slug of project.listItems("ritual")) {
    const doc = project.readItem<Ritual>("ritual", slug);
    if (doc === null) continue;
    titles.set(`ritual/${slug}`, doc.header.title);
    const state = ritualState(doc, byItem.get(`ritual/${doc.header.slug}`) ?? [], { now: ctx.now });
    const isUnattended = doc.header.policy.mode !== "off" && state.lifecycle === "active";
    if (isUnattended && (doc.header.skill ?? null) !== null) djinns.push(slug);
  }
  return { djinns, titles };
}

function projectItems(name: string, ctx: Context): InboxItem[] {
  const project = openProject(name);
  const ledger = readLedger(project);
  const runs = runRows(ledger).filter((run) => !NOISE_WHO.has(run.who));
  const { djinns, titles } = djinnSlugs(project, ledger, ctx);
  const vigils = vigilItems(project, ledger, ctx);
  for (const [item, title] of vigils.titles) titles.set(item, title);
  return [...runItems({ project, ledger, runs, djinns, flaggedItems: vigils.flagged, titles, ctx }), ...candleItems(project, ledger), ...vigils.items];
}

function unreadableItem(name: string, error: string, ctx: Context): InboxItem {
  return {
    id: inboxId("unreadable-project", name, name),
    kind: "unreadable-project",
    project: name,
    title: inboxLine(name),
    detail: inboxLine(error),
    severity: "high",
    since: ctx.now.toISOString(),
    ref: {},
    act: `darius doctor --project ${shellWord(name) ?? "<project>"}`,
    href: `/w/${enc(name)}`,
  };
}

// --- keys --------------------------------------------------------------------------------

function keyWords(key: KeyNeed): string {
  if (key.reason === "rejected") return "rejected by the provider";
  if (key.reason === "no-credit") return "no credit left";
  return `monthly budget used up${key.until === null ? "" : ` until ${key.until}`}`;
}

function keyFix(key: KeyNeed): string {
  if (key.reason === "rejected") return "Set a new key.";
  if (key.reason === "no-credit") return "Add credit with the provider, then check it again.";
  return "Raise the budget or unblock the key.";
}

function keyItems(ctx: Context): InboxItem[] {
  return blockedKeys(ctx.now).map((key) => ({
    id: inboxId("key-blocked", key.workspace, key.fingerprint),
    kind: "key-blocked",
    project: key.workspace,
    host: key.host,
    title: inboxLine(`${key.providerLabel} key`),
    detail: inboxLine(keyWords(key)),
    fix: keyFix(key),
    severity: "high",
    since: key.at,
    ref: { key: key.fingerprint },
    act: "darius key list",
    href: "/settings/keys",
  }));
}

// --- the list ----------------------------------------------------------------------------

function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}

/** Critical first, then the oldest `since` first; the id breaks a tie so two reads give one order. */
export function compareInbox(left: InboxItem, right: InboxItem): number {
  return severityRank(left.severity) - severityRank(right.severity) || left.since.localeCompare(right.since) || left.id.localeCompare(right.id);
}

/** Everything that waits for the operator: all projects of this store, or the one named. */
export function collectInbox(options: InboxOptions = {}): InboxItem[] {
  const ctx: Context = { now: options.now ?? new Date() };
  const only = options.project;
  const names = listProjects().filter((name) => (only === undefined ? options.includeSelftest === true || !isSelftestProject(name) : name === only));
  const items: InboxItem[] = [];
  for (const name of names) {
    try {
      items.push(...projectItems(name, ctx));
    } catch (cause) {
      items.push(unreadableItem(name, errorMessage(cause), ctx));
    }
  }
  try {
    items.push(...keyItems(ctx).filter((item) => only === undefined || item.project === only));
  } catch {
    // A key file that cannot be read adds none: the Keys page says why.
  }
  return items.toSorted(compareInbox);
}

/** The count per kind, every kind present. */
export interface InboxCounts {
  hold: number;
  question: number;
  "failed-run": number;
  "stuck-run": number;
  candle: number;
  vigil: number;
  "key-blocked": number;
  "unreadable-project": number;
}

export function inboxCounts(items: readonly InboxItem[]): InboxCounts {
  const counts: InboxCounts = { hold: 0, question: 0, "failed-run": 0, "stuck-run": 0, candle: 0, vigil: 0, "key-blocked": 0, "unreadable-project": 0 };
  for (const item of items) counts[item.kind] += 1;
  return counts;
}

/** The body of `darius inbox --json` and of `GET /api/inbox.json`. */
export interface InboxJson {
  generatedAt: string;
  host: string;
  count: number;
  counts: InboxCounts;
  items: InboxItem[];
}

export function inboxJson(options: InboxOptions = {}): InboxJson {
  const now = options.now ?? new Date();
  const items = collectInbox({ ...options, now });
  return { generatedAt: now.toISOString(), host: hostId(), count: items.length, counts: inboxCounts(items), items };
}

/** The age of a time as a short word: "5 min", "3 h", "2 d". */
export function ageWords(since: string, now: Date): string {
  const size = now.getTime() - Date.parse(since);
  if (Number.isNaN(size) || size < 60_000) return "now";
  if (size < 3_600_000) return `${String(Math.floor(size / 60_000))} min`;
  if (size < 86_400_000) return `${String(Math.floor(size / 3_600_000))} h`;
  return `${String(Math.floor(size / 86_400_000))} d`;
}
