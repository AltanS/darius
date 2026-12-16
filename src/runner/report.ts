/**
 * The batch report `darius run-due` prints and posts: one entry per due
 * ritual it looked at, what it did about it, and how the run ended
 * (docs/concept.md, "App design" > "Unattended runner", step 5).
 *
 * `--json` prints the whole `BatchReport` as one object on stdout. The text
 * form is what goes to `[notify] webhook` (posted as `text/plain`) or to
 * stdout, which under the systemd timer is the journal. The timer's text form
 * leaves out rituals skipped for `policy.mode: off`, rituals whose working
 * dir is on another host, and rituals pinned to another host: all three are
 * skipped by design and would repeat every 15 minutes. A person's `run now` names
 * every skip, these included.
 */

import { errorMessage } from "../runtime.ts";
import type { Alert } from "../core/alerts.ts";
import { behindLine } from "../core/checkout-behind.ts";
import type { ResultSummary } from "../core/result.ts";
import type { BoxCheck } from "./box-check.ts";
import { REASON_WORDS, type RunReason } from "./failure.ts";
import type { HarnessCheck } from "./harness-check.ts";

/** What run-due did with one due ritual. */
export type RitualAction = "started" | "would-start" | "skipped";

/** Why a due ritual was not started. */
export type SkipReason =
  | "policy-off"
  | "other-host"
  | "held"
  | "open-run"
  | "failed-today"
  | "lease-held"
  | "lease-offline"
  | "no-workdir"
  | "policy-capped"
  | "gate-broken"
  | "box-broken"
  | "harness-unchecked"
  | "subagents-unproven"
  | "tool-missing"
  | "profile-invalid"
  | "marker-invalid"
  | "marker-dirty"
  | "not-in-marker"
  | "skill-missing"
  | "skill-dirty"
  | "not-active"
  | "not-resumable"
  | "not-followable"
  | "darius-outdated"
  | "checkout-behind"
  | "checkout-stale"
  | "no-key"
  | "key-blocked"
  | "key-unreadable"
  | "budget-used-up"
  | "plan-limit"
  | "no-plan"
  | "plan-auth"
  | "no-login"
  /** Three equal failures stopped the ritual on this host (0.150.0). Not a failing skip: the candle is the notice, the timer stays quiet, the daily digest lists it, a person who asks gets exit 1. */
  | "ritual-blocked"
  /** The `[orders]` ritual runs only for an order, in the order's worktree (0.155.0): a run of it by hand would edit the main checkout. */
  | "order-only"
  | "error";

/** How a started run ended, read back from the ledger after `claude` exited. */
export type RunEnd = "complete" | "failed" | "abandoned" | "held";

export interface RitualEntry {
  slug: string;
  action: RitualAction;
  reason?: SkipReason;
  detail?: string;
  run?: string;
  /** The run was held and went on (`darius run resume`), with the same run id. */
  resumed?: boolean;
  /** The run follows up this complete run (`darius run follow-up`, 0.47.0). */
  followUpOf?: string;
  end?: RunEnd;
  questions?: string[];
  sessionId?: string;
  costUsd?: number;
  exitCode?: number | null;
  timedOut?: boolean;
  durationMs?: number;
  /** The resolved profile's name; absent for the built-in default. */
  profile?: string;
  harness?: string;
  surface?: string;
  /** Things the operator should know that did not stop the run, such as a surface fallback. */
  warnings?: string[];
  /** darius stopped the session because its run had ended (0.151.0): a note, not a warning. The run keeps the outcome it handed in. */
  stopped?: "after-run-end";
  /** The counts of the run's result block (0.22.0). */
  result?: ResultSummary;
  /** How the run logged in (0.146.0, src/runner/login.ts): `key` or `plan`. */
  login?: "key" | "plan";
  /** The key's fingerprint, for a key run. */
  key?: string;
  /** The scope of the key (`global` or `workspace:<name>`); in a dry run only, for a key run (0.146.2). */
  scope?: string;
  /** The spend limit of the run in USD (`--max-budget-usd`); in a dry run only, when the run gets one (0.146.2). */
  limitUsd?: number;
  /** The login order the run took (0.147.0); null for the built-in path, where nothing sets one. In a dry run only. */
  loginOrder?: ("key" | "plan")[] | null;
  /** Where the order comes from (0.147.0): `profile`, `workspace`, `global` or `built-in`. In a dry run only. */
  loginFrom?: "profile" | "workspace" | "global" | "built-in";
  /** The sources of the order the run passed over, and why (0.147.0); `until` is the local reset time of a plan login at its limit. In a dry run only. */
  passedOver?: { source: "key" | "plan"; reason: string; until?: string }[];
  /** The watch value the run resolved to (0.148.0): `hc` or `off`. In a dry run only. */
  watch?: "hc" | "off";
  /** Where the watch value comes from (0.148.0): `profile`, `workspace`, `global` or `built-in`. In a dry run only. */
  watchFrom?: "profile" | "workspace" | "global" | "built-in";
  /** Why a failed run failed, when darius could tell (src/runner/failure.ts): key-rejected, no-credit, plan-limit, rate-limit. `detail` says it in one sentence. */
  failure?: string;
  /** The one word for why the runner failed this run (0.150.0, `RunReason` in src/runner/failure.ts); on every entry whose run the runner failed. */
  runReason?: RunReason;
  /** The order the run worked on (0.155.0, src/core/orders.ts). */
  order?: string;
  /** The commit darius made on the order's branch after the run; absent when the run changed nothing. */
  commit?: string;
}

export interface ProjectEntry {
  project: string;
  /** "ok", "offline", "lease-held", "no-remote", "mirror-partial" (src/core/mirror.ts), "skipped" (dry run) or "error: ...". */
  syncBefore: string;
  syncAfter: string;
  rituals: RitualEntry[];
  /** What reconcile says about the marker: a retired repo ritual named again (0.54.0). */
  warnings?: string[];
  /**
   * The behind check of the project's checkout (0.126.0), when a scheduled
   * ritual asked for it: how many commits HEAD lacks from `upstream`, or why
   * the check could not run.
   */
  behind?: { checkout: string; upstream: string; commits: number; ahead: number } | { checkout: string; unchecked: string };
  /**
   * The checkout is older than the marker the store holds, or off its
   * history (0.129.0): reconcile wrote nothing, and the repo rituals skip as
   * `checkout-stale`. `host` and `commit` name the newest reconcile.
   */
  stale?: { checkout: string; relation: "behind" | "unknown" | "diverged"; host: string; commit: string; line: string };
  /** "held" (0.129.0): the sync before the batch pulled nothing, so reconcile wrote nothing; `warnings` says why. */
  reconcile?: "held";
  /**
   * `.darius.toml` of the checkout differs from HEAD (0.135.0): reconcile
   * wrote nothing and the store keeps its definitions. The lists are what a
   * reconcile from this marker would have changed.
   */
  markerHeld?: { checkout: string; line: string; adopted: string[]; updated: string[]; retired: string[] };
}

export interface BatchReport {
  ok: boolean;
  date: string;
  host: string;
  dryRun: boolean;
  projects: ProjectEntry[];
  errors: { project: string; error: string }[];
  /** "stdout", "webhook", "none" (nothing to say), or "failed: ...". */
  notify?: string;
  /** How the store-wide profiles (`_global`) synced first; absent without a remote. */
  globalSync?: string;
  /** The gate checks this batch ran, one per new harness version (src/runner/harness-check.ts). */
  harnessChecks?: HarnessCheck[];
  /** The box checks this batch ran, at most one (src/runner/box-check.ts). */
  boxChecks?: BoxCheck[];
  /** Alerts the batch raised for the `_global` ledger (0.146.0): a key at 80 percent of its budget, one per key and period. */
  alerts?: Alert[];
}

/**
 * What a report says (docs/concept.md, "The unattended runner" > "Report").
 * `digest`: the first unattended batch of a local day lists every notable
 * entry, held runs and `failed-today` included, and says "all quiet" when
 * there is none, so a dead timer shows as a missing digest. `news`: every
 * later batch of that day lists only started runs and failures, so the
 * 15-minute timer does not repeat the same held run all day. `all`: every
 * entry, skips by design included, never "all quiet" (`run now`,
 * `run resume`, `--dry-run`): a person asked, so a skip is the answer.
 */
export type ReportScope = "digest" | "news" | "all";

/** Skip reasons that mean something is broken, not just "not now". They fail the batch and are always news. */
export const FAILING_SKIPS: ReadonlySet<string> = new Set([
  "error",
  "gate-broken",
  "box-broken",
  "harness-unchecked",
  "profile-invalid",
  "subagents-unproven",
  "tool-missing",
  "marker-invalid",
  "marker-dirty",
  "skill-missing",
  "skill-dirty",
  "darius-outdated",
  "checkout-behind",
  "checkout-stale",
  "no-key",
  "key-blocked",
  "key-unreadable",
  "budget-used-up",
  "plan-limit",
  "no-plan",
  "plan-auth",
  "no-login",
]);

/**
 * Failing skips whose cause is a block with its own alert (0.146.0): the `key.blocked` or
 * `login.blocked` line sends one notice, so the skips it causes send none, however many
 * rituals wait on it.
 */
const BLOCK_SKIPS: ReadonlySet<string> = new Set(["key-blocked", "budget-used-up", "plan-limit", "plan-auth"]);

/**
 * Skip details darius writes itself. The others (gate-broken, box-broken, error) can hold
 * a stderr tail or an exception text, and an alert never carries those: they
 * can hold environment text.
 */
const OWN_DETAILS: ReadonlySet<string> = new Set([
  "harness-unchecked",
  "profile-invalid",
  "subagents-unproven",
  "tool-missing",
  "marker-invalid",
  "marker-dirty",
  "skill-missing",
  "skill-dirty",
  "darius-outdated",
  "checkout-behind",
  "checkout-stale",
  "no-key",
  "no-plan",
  "no-login",
]);

/**
 * The failing skips of one project in a batch, as alerts (src/core/alerts.ts,
 * 0.29.0). One per host, ritual, reason and day: every host's timer fires
 * every 15 minutes, and the key keeps each from repeating it. Skips that only mean
 * "not now" are no alerts.
 */
export function skipAlerts(entry: ProjectEntry, batch: { date: string; host: string }): Alert[] {
  return entry.rituals.flatMap((ritual) => {
    const reason = ritual.reason ?? "";
    if (ritual.action !== "skipped" || !FAILING_SKIPS.has(reason) || BLOCK_SKIPS.has(reason)) return [];
    const detail =
      ritual.detail !== undefined && OWN_DETAILS.has(reason)
        ? ritual.detail
        : `Details: darius run now ${ritual.slug} --dry-run --project ${entry.project}, on ${batch.host}.`;
    const key = `skip:${batch.host}:${ritual.slug}:${batch.date}:${reason}`;
    return [{ key, tag: key, title: `${ritual.slug} did not start: ${reason}`, body: `${entry.project} on ${batch.host}. ${detail}`, url: "/" }];
  });
}

/** Skips by design: the timer meets them on every batch, so its report leaves them out. */
const QUIET_SKIPS: ReadonlySet<string> = new Set(["policy-off", "no-workdir", "other-host", "not-in-marker", "lease-held"]);

/** True when the entry is worth a line in the text report. In scope `all` every entry is. */
function isNotable(entry: RitualEntry, scope: ReportScope): boolean {
  return scope === "all" || !QUIET_SKIPS.has(entry.reason ?? "");
}

/** True when the entry is new since the last batch: a run started, or something broke. */
function isNews(entry: RitualEntry): boolean {
  return entry.action !== "skipped" || FAILING_SKIPS.has(entry.reason ?? "") || entry.reason === "lease-offline";
}

function describeEnd(entry: RitualEntry, project: string): string {
  const run = entry.run ?? "?";
  if (entry.end === "held") {
    const count = entry.questions?.length ?? 0;
    return `held with ${count} question(s): answer with darius run answer ${run} <n> <text> --project ${project}`;
  }
  if (entry.end === "failed") {
    if (entry.failure !== undefined && entry.detail !== undefined) return `failed, ${entry.failure}: ${entry.detail} (run ${run})`;
    const why = entry.timedOut === true ? "timed out" : entry.stopped !== undefined ? "darius stopped the session after the run ended" : `claude exit ${String(entry.exitCode ?? "none")}`;
    if (entry.runReason !== undefined) return `failed, ${entry.runReason} (${why}): ${REASON_WORDS[entry.runReason]} Findings blob on run ${run}`;
    return `failed (${why}); findings blob on run ${run}`;
  }
  const asks = entry.result?.questions ?? 0;
  if (entry.end === "complete" && asks > 0) {
    return `complete, asks ${plural(asks, "question")}: read them on the run page, then darius run ack ${run} --note "your decision" --project ${project}`;
  }
  return `${entry.end ?? "unknown"} (run ${run})`;
}

function plural(n: number, noun: string): string {
  return `${String(n)} ${noun}${n === 1 ? "" : "s"}`;
}

/** Where the order comes from, in words; empty for the built-in path and the profile, which the words already name. */
function originWords(entry: RitualEntry): string {
  if (entry.loginFrom === "workspace") return "workspace default";
  if (entry.loginFrom === "global") return "global default";
  return "";
}

/** `(plan login passed over: plan-limit until 2026-12-02 02:00)`, or empty when nothing was passed over. */
function passedWords(entry: RitualEntry): string {
  const passed = entry.passedOver ?? [];
  if (passed.length === 0) return "";
  const words = passed.map((one) => {
    const until = one.until === undefined ? "" : ` until ${one.until}`;
    return `${one.source === "plan" ? "plan login" : "key"} passed over: ${one.reason}${until}`;
  });
  return ` (${words.join("; ")})`;
}

/**
 * `key 0123456789ab (global), limit 5 USD`, `plan login (workspace default)` or `plan login, limit 2 USD`,
 * then the sources passed over: how a dry run says it logs in. Empty when the entry has no login.
 */
function describeLogin(entry: RitualEntry): string {
  if (entry.login === undefined) return "";
  const limit = entry.limitUsd === undefined ? "" : `, limit ${String(entry.limitUsd)} USD`;
  const origin = originWords(entry);
  if (entry.login === "plan") return `, plan login${origin === "" ? "" : ` (${origin})`}${limit}${passedWords(entry)}`;
  const scope = origin === "" ? (entry.scope ?? "?") : `${entry.scope ?? "?"}, ${origin}`;
  return `, key ${entry.key ?? "?"} (${scope})${limit}${passedWords(entry)}`;
}

const WATCH_ORIGIN = {
  profile: "profile",
  workspace: "workspace default",
  global: "global default",
  "built-in": "built-in",
} satisfies Record<NonNullable<RitualEntry["watchFrom"]>, string>;

/** `, watched in hc (global default)`, or empty: a dry run names the watch only when it is on (a headless run with watch hc). */
function describeWatch(entry: RitualEntry): string {
  if (entry.watch !== "hc" || (entry.surface ?? "headless") !== "headless") return "";
  return `, watched in hc (${WATCH_ORIGIN[entry.watchFrom ?? "profile"]})`;
}

/** `claude, profile opus-skip, headless, watched in hc (global default), key 0123456789ab (global), limit 5 USD`: what a run starts with. */
function describeLaunch(entry: RitualEntry): string {
  const profile = entry.profile === undefined ? "built-in profile" : `profile ${entry.profile}`;
  return `${entry.harness ?? "claude"}, ${profile}, ${entry.surface ?? "headless"}${describeWatch(entry)}${describeLogin(entry)}`;
}

function describeEntry(entry: RitualEntry, project: string): string {
  const warnings = (entry.warnings ?? []).map((warning) => `; warning: ${warning}`).join("");
  if (entry.action === "would-start") {
    const why = entry.followUpOf === undefined ? "due" : `follow-up of ${entry.followUpOf}`;
    const where = entry.detail === undefined ? "" : `, ${entry.detail}`;
    return `· ${entry.slug}: ${why}, would start with ${describeLaunch(entry)}${where} (dry run)${warnings}`;
  }
  if (entry.action === "skipped") {
    const detail = entry.detail === undefined ? "" : `, ${entry.detail}`;
    return `· ${entry.slug}: skipped, ${entry.reason ?? "unknown"}${detail}`;
  }
  const mark = entry.end === "complete" ? "✓" : "!";
  const resumed = entry.resumed === true ? "resumed, " : entry.followUpOf === undefined ? "" : `follow-up of ${entry.followUpOf}, `;
  const stopped = entry.stopped === undefined ? "" : "; note: the session stayed alive after the run ended, so darius stopped it";
  return `${mark} ${entry.slug}: ${resumed}${describeEnd(entry, project)}${stopped}${warnings}`;
}

/** `✓ claude 2.1.286: gate check passed on host-a ($0.0040)`. A check that ran is always news. */
function describeCheck(check: HarnessCheck, host: string): string {
  const mark = check.outcome === "passed" ? "✓" : "!";
  const cost = check.costUsd === undefined ? "" : ` ($${check.costUsd.toFixed(4)})`;
  const detail = check.detail === undefined ? "" : `: ${check.detail}`;
  const subagents = check.outcome === "passed" ? `, subagents ${check.subagents === "passed" ? "passed" : "not proven"}` : "";
  return `${mark} ${check.harness} ${check.version}: gate check ${check.outcome}${subagents} on ${host}${cost}${detail}`;
}

/** `✓ box check pass on host-a: darius 0.121.0, ...`. A check that ran is always news. */
function describeBoxCheck(check: BoxCheck): string {
  const mark = check.outcome === "pass" ? "✓" : "!";
  const failed = check.failed.length === 0 ? "" : `, failed: ${check.failed.join(", ")}`;
  const skipped = check.skipped.length === 0 ? "" : `, skipped: ${check.skipped.join(", ")}`;
  return `${mark} box check ${check.outcome} on ${check.host}: darius ${check.darius}, bwrap ${check.bwrap}, kernel ${check.kernel}${failed}${skipped}`;
}

/**
 * `checkout of acme is 3 commits behind origin/main`, or null when it is not
 * behind, was not checked, or a `checkout-behind` skip already says it.
 */
function describeBehind(project: ProjectEntry): string | null {
  const behind = project.behind;
  if (behind === undefined || !("commits" in behind)) return null;
  if (project.rituals.some((entry) => entry.reason === "checkout-behind")) return null;
  return behindLine(project.project, { state: "checked", upstream: behind.upstream, behind: behind.commits, ahead: behind.ahead });
}

/** The stale checkout line (0.129.0), or null when the checkout is not stale or a `checkout-stale` skip already says it. */
function describeStale(project: ProjectEntry): string | null {
  if (project.stale === undefined) return null;
  if (project.rituals.some((entry) => entry.reason === "checkout-stale")) return null;
  return project.stale.line;
}

/** Plain-text lines for the webhook or the journal. Empty when nothing is worth saying (never for a digest). */
export function formatReport(report: BatchReport, scope: ReportScope = "all"): string[] {
  const lines: string[] = [];
  for (const project of report.projects) {
    const notable = project.rituals.filter((entry) => isNotable(entry, scope) && (scope !== "news" || isNews(entry)));
    if (notable.length === 0) continue;
    lines.push(`darius run-due on ${report.host}, ${report.date}, project ${project.project}:`);
    for (const entry of notable) lines.push(`  ${describeEntry(entry, project.project)}`);
  }
  // The same warning would come every 15 minutes, so the news scope leaves it out.
  for (const project of scope === "news" ? [] : report.projects) {
    for (const warning of project.warnings ?? []) lines.push(`! ${project.project}: ${warning}`);
    const stale = describeStale(project);
    if (stale !== null) lines.push(`! ${stale}`);
    if (project.markerHeld !== undefined) lines.push(`! ${project.markerHeld.line}`);
  }
  // Only a ritual that is about to run asks for the check, so this line comes with news of its own.
  for (const project of report.projects) {
    const line = describeBehind(project);
    if (line !== null) lines.push(`! ${line}`);
  }
  for (const check of report.boxChecks ?? []) lines.push(describeBoxCheck(check));
  for (const check of report.harnessChecks ?? []) lines.push(describeCheck(check, report.host));
  for (const failure of report.errors) lines.push(`! ${failure.project}: ${failure.error}`);
  if (scope === "digest" && lines.length === 0) {
    lines.push(`darius run-due on ${report.host}, ${report.date}: all quiet, ${String(report.projects.length)} project(s), nothing due, held or failed`);
  }
  return lines;
}

/** POSTs the text report to the webhook. Throws on a network error or a non-2xx answer. */
async function postWebhook(webhook: string, text: string): Promise<void> {
  const response = await fetch(webhook, {
    method: "POST",
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: text,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`webhook answered ${String(response.status)}`);
}

/**
 * Sends the report: POST to `webhook` when it is set and the report has
 * something to say, else print the text to stdout (only without `--json`;
 * with `--json` stdout carries exactly one JSON object). Sets `report.notify`
 * and prints the JSON object last, so the JSON records where the text went.
 */
export async function deliverReport(report: BatchReport, target: { webhook: string; isJson: boolean; scope: ReportScope; print?: (line: string) => void }): Promise<void> {
  const print = target.print ?? ((line: string): void => {
    console.log(line);
  });
  const lines = formatReport(report, target.scope);
  if (lines.length === 0) report.notify = "none";
  else if (target.webhook !== "" && !report.dryRun) {
    try {
      await postWebhook(target.webhook, lines.join("\n"));
      report.notify = "webhook";
    } catch (cause) {
      report.notify = `failed: ${errorMessage(cause)}`;
      report.ok = false;
      console.error(`darius run-due: webhook post failed: ${errorMessage(cause)}`);
    }
  } else report.notify = "stdout";

  if (target.isJson) {
    print(JSON.stringify(report));
    return;
  }
  if (report.notify === "stdout") for (const line of lines) print(line);
  if (report.notify === "none") print("· run-due: nothing due");
}
