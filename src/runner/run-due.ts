/**
 * `darius run-due`: start every due ritual whose policy lets the timer run
 * it, one headless harness session each (Claude Code today), in sequence (docs/concept.md, "App
 * design" > "Unattended runner").
 *
 * Per project:
 *
 *   1. Sync when `[remote]` is configured. Offline or a held project lease is
 *      not an error: the pull half already ran or the local state is used.
 *      A sync the bucket's compat floor refuses (`darius-outdated`, 0.126.0;
 *      src/core/sync.ts) skips each due ritual of the project that would
 *      run on this host as `darius-outdated`, right after the `no-workdir`
 *      check below; a run by hand goes on, with a warning.
 *      Then reconcile the checkout's v3 marker into the store
 *      (src/core/reconcile.ts; a dry run classifies and writes nothing).
 *      The reconcile guard (0.129.0, src/core/reconcile-guard.ts) writes
 *      nothing when this checkout is older than the commit of the newest
 *      reconcile from any host, or off its history; then each repo ritual
 *      of the project skips as `checkout-stale`, by hand too, and the
 *      project entry gets `stale` and the report one line. When the sync
 *      before the batch pulled nothing (`offline`, `darius-outdated`), the
 *      reconcile only classifies and writes nothing (`reconcile: "held"`, one
 *      warning): the rituals run from the store as after a no-op reconcile,
 *      and a repo ritual this checkout's marker lacks skips as
 *      `not-in-marker` until a pass with a working sync. `lease-held` and
 *      `no-remote` reconcile as before.
 *   2. For each ritual that is active and due, skip it when its policy mode
 *      is `off`, it is pinned to another host (`other-host`: its `host`
 *      field names a host other than `hostId()`), its latest run is held,
 *      it has an open run, or its latest
 *      run ended `failed` or `abandoned` TODAY. A ritual that three equal
 *      ritual-level failures stopped on this host (0.150.0, `ritual.blocked`,
 *      src/runner/ritual-block.ts) skips as `ritual-blocked`, by hand too,
 *      until `darius ritual unblock`. The failed-today rule is the retry
 *      cap: a failed run keeps a ritual due (src/core/due.ts), and the 15-minute
 *      timer must not relaunch it until the next due date or an operator.
 *      An acknowledgement (`darius run ack`) changes only what the report
 *      says: the timer does not retry an acknowledged failure either.
 *      Then find the project's working dir on this host (src/core/workdir.ts):
 *      none here skips it as `no-workdir`, and a mode above the checkout's
 *      `.darius.toml` `max_mode` skips it as `policy-capped`. Both are decided
 *      before a run starts, so neither leaves an open run behind. A v3 project
 *      adds more skips (docs/architecture/marker-v3.md, 4.6):
 *      `marker-invalid` (the marker does not parse), `marker-dirty` (unattended
 *      only: `.darius.toml` has uncommitted changes; by hand it is a warning),
 *      `not-in-marker` (a store ritual the marker does not name),
 *      `skill-missing` (the ritual's skill file is not in the checkout) and
 *      `skill-dirty` (unattended only: `git status --porcelain` lists a
 *      modified or untracked file in `.claude/skills/<skill>/`; by hand it is
 *      a warning). The two skill checks apply to any ritual with a skill
 *      that runs in a checkout, v2 included.
 *      Last before the lease, for a scheduled run in a checkout (not by hand,
 *      not a dry run), the behind check (src/core/checkout-behind.ts,
 *      0.126.0): once per checkout per batch, a bounded `git fetch` of the
 *      branch's upstream and a count of the commits HEAD lacks. Behind with
 *      `[run] behind = "refuse"` skips as `checkout-behind`; with "warn"
 *      (the default) the run goes ahead. Either way the project entry gets `behind` and the
 *      report one line, and `<store>/<project>/behind.json` keeps the result
 *      for `darius doctor`. A check that cannot run never blocks.
 *   3. Take the ritual lease (src/core/lease.ts): S3
 *      `<project>/leases/ritual-<slug>.json` when a remote is configured, else
 *      an O_EXCL file `<store>/<project>/leases/ritual-<slug>.lock`. A lease
 *      expires after the run timeout (the ritual's git `timeout`, else the
 *      unit's `--timeout`) plus 5 minutes; a lease held by a dead
 *      process on this host is stale at once. When the lease cannot be taken
 *      the ritual is skipped (`lease-held`, quiet, exit 0) and the report says so.
 *   4. Write the run files, let the harness adapter (src/harness/) wire the
 *      gate, and open the run's sandbox (src/runner/box-launch.ts): on a box
 *      host (`[run] sandbox = "box"`, or no key since 0.132.0), a box that
 *      cannot be built skips the ritual
 *      as `box-broken` before any run exists. In that sandbox, run the gate
 *      preflight: a gate that does not deny a synthetic call skips the ritual
 *      as `gate-broken` before any run exists. Then look up the programs the
 *      `may` rules name inside that sandbox (0.150.0, src/runner/tools.ts): a
 *      miss skips the ritual as `tool-missing` ("inside the box: ..."), a check
 *      that cannot run as `box-broken`, both before any run exists. Then append `run.started`
 *      under the project lock (the same check as `darius run start`) and
 *      launch the harness headless (src/surface/headless.ts) or in a herdr
 *      tab, in the same sandbox, which closes after the launch.
 *   5. After the harness exits, read the run back. Completed or held by the model
 *      or by the hook: leave it. Still running: append
 *      `run.completed{outcome:"failed"}` with the result as a blob and the
 *      one-word `reason` (0.150.0); a third equal ritual-level reason in a row
 *      blocks the ritual and lights its candle.
 *   6. Release the lease, sync again.
 *
 * A run of an order (0.155.0, option `order`, src/runner/orders.ts) takes the
 * same path in the order's git worktree: the worktree is the work dir, the
 * prompt has an `## Order` section, policy.json names the worktree as
 * `write_root`, and the run goes on with the order's last session when this
 * host still has it. After the run, outside the box and after the plants
 * check, darius commits what changed on the order's branch. A resume of an
 * order run works in the same worktree. The order ritual never runs outside
 * an order (`order-only`): it would edit the main checkout.
 *
 * A run's id is minted here the same way src/cli/run.ts mints it: a ulid
 * carried as the `run` payload field (see that file's header). `run now`
 * and `run resume` take the same path (options `now` and `resume`); a
 * resume keeps the held run's id and appends `run.resumed` in step 4
 * (src/runner/resume.ts).
 */

import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { behindLine, checkBehind, writeBehindRecord, type BehindCheck } from "../core/checkout-behind.ts";
import { loadConfigIfPresent, type Config } from "../core/config.ts";
import { loadCredentials } from "../core/credentials.ts";
import { followUpRuns, ritualState } from "../core/due.ts";
import { activeBlock, BLOCK_AFTER, unblockCommand } from "../core/ritual-block.ts";
import { collectFindings, findingPromptLines } from "../core/finding-index.ts";
import { collectCandles, candlePromptLines } from "../core/candle-index.ts";
import { latestHandoff } from "../core/handoff.ts";
import type { FetchImpl } from "../core/key-providers.ts";
import { appendLine, hostId, ledgerStamp, readLedger, type LedgerLineInput } from "../core/ledger.ts";
import { takeLease, type LeaseOutcome } from "../core/lease.ts";
import { isAboveCap, MARKER_FILE, type Marker, type RepoRitual } from "../core/marker.ts";
import { ORDER_COMMITTED, orderView, pendingTurns, type OrderView } from "../core/orders.ts";
import type { Document, JsonValue, LedgerLine, Profile, ProfileFields, Ritual, SurfaceId } from "../core/model.ts";
import { projectDir } from "../core/paths.ts";
import { reconcileProject, skillDirty, skillFolder } from "../core/reconcile.ts";
import type { RitualBoxKeys } from "../core/box.ts";
import { RUN_BOX_BLOCKED, type PlantCheck } from "../core/box-work.ts";
import { appendRunLog, isBoxChosen } from "../core/sandbox.ts";
import type { Alert } from "../core/alerts.ts";
import { createS3, type S3 } from "../core/s3.ts";
import { GLOBAL_PROJECT, itemRef, listProjects, openProject, putBlob, sha256Hex, type Project } from "../core/store.ts";
import { readSummary, type ResultSummary } from "../core/result.ts";
import { isCollieOn } from "../collie/switch.ts";
import { chooseWatch, decideWatch, readWatchDefaults, type WatchDecision } from "../core/watch-default.ts";
import { addCost, costLine, endKind, RUN_COST, sessionBaseline, sinceBaseline, type CostFacts, type RunCost } from "../core/run-cost.ts";
import { isPartialMirror } from "../core/mirror.ts";
import { localToday } from "../core/sweep.ts";
import { outdatedLine, syncProject } from "../core/sync.ts";
import { ulid } from "../core/ulid.ts";
import { checkoutDir, projectWorkdir } from "../core/workdir.ts";
import type { HarnessAdapter, HarnessLaunch, OutputReader, PlanInput, ResolvedProfile, ResultFacts, RunFiles } from "../harness/contract.ts";
import { allowsSubagents } from "../harness/gate.ts";
import { resolveProfile, type RepoProfiles, type Resolution } from "../harness/profile.ts";
import { errorMessage } from "../runtime.ts";
import { launchHeadless, type ChildEnv, type LaunchResult, type SessionEnd } from "../surface/headless.ts";
import { closeFinishedTerminals, HC_TERM, hcTarget, hcUnavailable, launchHc } from "../surface/hc.ts";
import { closeFinishedWatchTerminals, watchLimit, WATCH_LIMIT_MS } from "../surface/watch.ts";
import { closeFinishedTabs, DEFAULT_CONFIRM_MS, DEFAULT_IDLE_RESEND_MS, DEFAULT_POLL_MS, DEFAULT_WAIT_GRACE_MS, herdrTarget, herdrUnavailable, launchHerdr, RUNS_WORKSPACE, type TabRun } from "../surface/herdr.ts";
import { followUpSection, parentResult, type FollowUp } from "./follow-up.ts";
import { boxReadiness, type BoxReadiness } from "./box-check.ts";
import { harnessReadiness, type Readiness } from "./harness-check.ts";
import { acknowledgeRun, recordHold } from "./hold.ts";
import { authFailure, classifyFailure, decideReason, isRitualLevel, type FailureClass, type RunReason } from "./failure.ts";
import { boxLogin, boxSecretInput, decideLogin, harnessEnv, HARNESS_PROVIDER, loginDrops, loginKey, recordLoginFailure, recordPlanAuthFailure, runLimitUsd, settleLogin, type LoginDecision, type LoginFrom, type PassedOver, type RunLogin } from "./login.ts";
import { PLAN_LOGIN_UNKNOWN, readPlanLogin, type PlanLogin } from "./plan-login.ts";
import { withRunSandbox, type RunSandbox, type SandboxRequest } from "./box-launch.ts";
import { buildEnv, fenced, followUpRitual, gateCommand, preflightGate, writeRunFiles, type OrderPrompt, type PromptInput } from "./launch.ts";
import { readSessionNote, resumeMessage, writeSessionNote } from "./resume.ts";
import { commitOrderRun } from "./order-git.ts";
import { boxMissingDetail, boxMissingTools, missingTools, namedTools } from "./tools.ts";
import { blockAfterFailure, sendBlockNotice } from "./ritual-block.ts";
import { beginWatch, endWatch, noteSession, recordRunInfo, type WatchLaunch } from "./watch.ts";
import { FAILING_SKIPS, type BatchReport, type ProjectEntry, type RitualEntry, type RunEnd, type SkipReason } from "./report.ts";

export const DEFAULT_RUN_TIMEOUT_MS = 20 * 60_000;
const LEASE_MARGIN_MS = 5 * 60_000;

export interface RunDueOptions {
  /** Project names; empty means every project in the local store. */
  projects: string[];
  only?: string;
  isDryRun: boolean;
  who: string;
  timeoutMs: number;
  /** The batch start; tests fix it. Absent means the real time. */
  clock?: Date;
  /**
   * `darius run now`: start `only` whether it is due or not, and whatever
   * failed today. A held or open run still blocks it, and `max_mode` still
   * caps it. `profile` overrides the ritual's own for this run.
   */
  now?: { profile?: string };
  /**
   * `darius run resume`: go on with the held and answered run `run` of
   * ritual `only`, with the same run id (src/runner/resume.ts). The checks
   * of `now` apply; no new run starts.
   */
  resume?: { run: string };
  /**
   * `darius run follow-up`: a new run of ritual `only` that follows up the
   * complete run `parent` and may run the granted lines (src/runner/follow-up.ts).
   * The checks of `now` apply, plus: mode act, a linked checkout, a profile
   * with permissions skip, and a herdr tab unless `headless` or the
   * ritual's `follow_up = "headless"` (0.69.0).
   */
  followUp?: FollowUp;
  /**
   * `darius order work` (0.155.0): a new run of ritual `only` (the
   * `[orders]` ritual) for order `id`, in its worktree `cwd`. `text` is what
   * the operator said since the last run; `sessionId` the session of the
   * order's last run, which the run goes on with when the harness still has
   * it. Pass `now: {}` with it: the checks of `now` apply.
   */
  order?: OrderRunOption;
  /**
   * Called with the run id right after `run.started` is written (0.69.0), or
   * `run.resumed` (0.80.0). `darius run follow-up`, `run now` and `run resume`
   * print it, so the web page that started it, here or over ssh, learns the
   * run id without waiting for the run to end.
   */
  onStarted?: (run: string) => void;
  /**
   * The config and the bucket this batch uses; tests inject them. Absent means config.toml
   * and its `[remote]`. `fetchImpl` answers the live key check after a rejected key (0.146.0).
   */
  inject?: { cfg: Config | null; s3: S3 | null; fetchImpl?: FetchImpl };
}

/** What `darius order work` hands run-due for one run of an order (0.155.0). */
export interface OrderRunOption {
  id: string;
  cwd: string;
  text: string;
  sessionId?: string;
}

// --- run view: what the ledger says about one run -----------------------------

export type RunPhase = "running" | "held" | "closed";

/** A person saw a failed or abandoned run (`darius run ack`). Display only. */
export interface Acknowledgement {
  who: string;
  at: string;
  note?: string;
}

export interface RunView {
  item?: string;
  phase?: RunPhase;
  outcome?: string;
  /** Every question of every hold, in order. `run answer <run> <n>` numbers them from 1. */
  questions: string[];
  /** How many questions came before the newest `run.held` line (0.80.0). The current hold is `questions.slice(holdFrom)`, numbered from `holdFrom + 1`. */
  holdFrom: number;
  /** The latest answer per question number. */
  answers: Map<number, string>;
  /** Held since the latest start or resume. */
  hasHeld: boolean;
  /** An answer came after the latest hold: the run may be resumed. */
  isAnswered: boolean;
  completedAt?: string;
  /** The first `run.acknowledged` line of the run. */
  acknowledged?: Acknowledgement;
  /** The counts of the run's result, from its `run.completed` line (0.22.0). */
  result?: ResultSummary;
  /** What the run cost (0.146.0): the sum of its `run.cost` lines; null when none carries a figure (src/core/run-cost.ts). */
  cost: RunCost["cost"];
  /** How the run logged in, from its newest `run.cost` line: `key` or `plan`; null before the harness exited. */
  login: string | null;
  /** The key fingerprint of a key run; null otherwise. */
  key: string | null;
}

function isJsonText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function isJsonTextList(value: JsonValue | undefined): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => isJsonText(entry));
}

function isJsonCount(value: JsonValue | undefined): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

/** Phase, outcome, questions and answers of run `runId`, from every ledger line carrying it. */
export function viewRun(ledger: readonly LedgerLine[], runId: string): RunView {
  const view: RunView = { questions: [], holdFrom: 0, answers: new Map(), hasHeld: false, isAnswered: false, cost: null, login: null, key: null };
  for (const line of ledger) {
    if (line.run !== runId) continue;
    view.item ??= line.item;
    if (line.type === RUN_COST) Object.assign(view, addCost({ cost: view.cost, login: view.login, key: view.key }, line));
    if (line.type === "run.started" || line.type === "run.resumed") {
      view.phase = "running";
      view.hasHeld = false;
    }
    if (line.type === "run.held") {
      view.phase = "held";
      view.hasHeld = true;
      view.isAnswered = false;
      view.holdFrom = view.questions.length;
      if (isJsonTextList(line.questions)) view.questions.push(...line.questions);
    }
    if (line.type === "run.answered" && isJsonCount(line.n) && isJsonText(line.text)) {
      view.answers.set(line.n, line.text);
      view.isAnswered = true;
    }
    if (line.type === "run.completed") {
      view.phase = "closed";
      if (isJsonText(line.outcome)) view.outcome = line.outcome;
      view.completedAt = line.at;
      const result = readSummary(line.result);
      if (result !== null) view.result = result;
    }
    if (line.type === "run.acknowledged" && view.acknowledged === undefined) {
      view.acknowledged = isJsonText(line.note) ? { who: line.who, at: line.at, note: line.note } : { who: line.who, at: line.at };
    }
  }
  return view;
}

/**
 * The run id of the ritual's latest run when it ended failed or abandoned
 * today. A follow-up does not count (0.47.1): a person started it by hand,
 * and its failure must not stop the timer's run of the ritual.
 */
export function failedToday(ledger: readonly LedgerLine[], ritual: { slug: string; today: string }): string | undefined {
  const ref = itemRef("ritual", ritual.slug);
  const latest = ledger.findLast((line) => line.item === ref && line.type === "run.started" && !isJsonText(line.follow_up_of));
  if (latest === undefined || !isJsonText(latest.run)) return undefined;
  const view = viewRun(ledger, latest.run);
  if (view.phase !== "closed" || view.outcome === "complete" || view.completedAt === undefined) return undefined;
  return localToday(new Date(view.completedAt)) === ritual.today ? latest.run : undefined;
}

// --- config and remote ------------------------------------------------------------

function remoteClient(cfg: Config | null): S3 | null {
  if (cfg?.remote === undefined) return null;
  return createS3(cfg.remote, loadCredentials(cfg.remote.credentials));
}

/**
 * One sync, as a report word, and the refusal's line when the compat floor refused it. Offline and a held project lease are not errors.
 * A partial mirrored copy (src/core/mirror.ts) is not synced here: the mirror loop of `darius sync` owns its pull, so two
 * processes never pull it at once, and it has no items to run before that pull is done.
 */
async function syncStep(project: Project, remote: { s3: S3 | null; cfg: Config | null }): Promise<{ word: string; outdated?: string }> {
  if (remote.s3 === null || remote.cfg === null) return { word: "no-remote" };
  if (isPartialMirror(project)) return { word: "mirror-partial" };
  const report = await syncProject(project, remote.s3, remote.cfg);
  if (report.outdated !== undefined) return { word: "darius-outdated", outdated: outdatedLine(project.name, report.outdated) };
  return { word: report.skipped ?? "ok" };
}

// --- ritual lease -----------------------------------------------------------------

export interface LeaseRequest {
  project: Project;
  slug: string;
  run: string;
  s3: S3 | null;
  ttlMs: number;
}

/** `<project>/leases/ritual-<slug>.json` in the bucket, or `<store>/leases/ritual-<slug>.lock` without one. */
export function takeRitualLease(request: LeaseRequest, host: string): Promise<LeaseOutcome> {
  const { project, slug, run, s3, ttlMs } = request;
  return takeLease({
    key: `${project.name}/leases/ritual-${slug}.json`,
    file: join(project.root, "leases", `ritual-${slug}.lock`),
    s3,
    host,
    ttlMs,
    run,
  });
}

// --- one ritual ---------------------------------------------------------------------

interface ProjectContext {
  project: Project;
  s3: S3 | null;
  cfg: Config | null;
  /** The store-wide profiles (`_global`), or null when this host has none. */
  global: Project | null;
  host: string;
  /** The batch start: every ritual of the batch is judged by it. */
  now: Date;
  today: string;
  options: RunDueOptions;
  /** What the checkout's marker said at the start of this project's batch. Absent without a checkout here. */
  repo?: RepoState;
  /** Shared by every project of the batch: one version check per harness, one plan login probe, one box gate, one behind check per checkout, and the report that lists the checks. */
  batch: { readiness: Map<string, Readiness>; planLogin?: PlanLogin; box?: BoxReadiness; behind: Map<string, BehindCheck>; report: BatchReport };
  /** The refusal line when the sync before the batch was refused for the compat floor (0.126.0). */
  outdated?: string;
  /** How the sync before the batch ended: "ok", "offline", "lease-held", "no-remote", "darius-outdated"; absent in a dry run. */
  syncBefore?: string;
  /** The behind check of this project's checkout, once a scheduled ritual asked for it (0.126.0). */
  behind?: { checkout: string; check: BehindCheck };
  /** A run wrote a block and its candle (0.150.0): the notice goes out when the run's sandbox has closed. */
  isNoticePending?: boolean;
}

/** The checkout's marker as this batch sees it. */
interface RepoState {
  checkout: string;
  /** The marker's version; undefined when it does not parse. */
  version?: number;
  /** The parse error with `file:line`, when it does not parse. */
  error?: string;
  /** `.darius.toml` has uncommitted changes. */
  dirty: boolean;
  /** The marker's own ritual names, when it is v3. */
  named: ReadonlySet<string>;
  /** The checkout is older than the marker the store holds (0.129.0): the report's line. Reconcile wrote nothing. */
  stale?: string;
  /** The sync before the batch pulled nothing (offline, or refused for the compat floor), so reconcile wrote nothing (0.129.0). */
  isHeld?: boolean;
  /** `.darius.toml` differs from HEAD, so reconcile did not mirror it (0.135.0): the store keeps the committed definitions. */
  isDirtyHeld?: boolean;
  /** Repo rituals this marker does not name, kept because their mirror is from this checkout's commit (0.135.0). */
  kept?: ReadonlySet<string>;
}

function skipped(slug: string, reason: SkipReason, detail?: string | undefined): RitualEntry {
  const entry: RitualEntry = { slug, action: "skipped", reason };
  if (detail !== undefined) entry.detail = detail;
  return entry;
}

/**
 * Why a due ritual must not start now, or undefined when it may. `host` is
 * this host's id; `resuming` is the held run a resume goes on with.
 */
function blocker(
  doc: Document<Ritual>,
  ledger: LedgerLine[],
  at: { now: Date; today: string; host: string; isNow: boolean; resuming?: string | undefined },
): RitualEntry | undefined {
  const { slug, policy } = doc.header;
  const { now, today, isNow, resuming } = at;
  const state = ritualState(doc, ledger, { now });
  if (isNow && state.lifecycle !== "active") return skipped(slug, "not-active", `the ritual is ${state.lifecycle}`);
  if (policy.mode === "off") {
    return skipped(slug, "policy-off", isNow ? "an unattended run needs mode report or act: darius ritual set --mode report" : undefined);
  }
  // A pinned ritual runs on its host only: two runner hosts would race for it, and the lease only serializes them.
  const pin = doc.header.host;
  if (pin !== undefined && pin !== at.host) return skipped(slug, "other-host", `pinned to ${pin}`);
  if (state.heldRun !== undefined && state.heldRun !== resuming) return skipped(slug, "held", `run ${state.heldRun}`);
  if (state.openRun !== undefined) return skipped(slug, "open-run", `run ${state.openRun}`);
  // 0.150.0: three equal failures on this host stopped the ritual here; a person ends it (`darius ritual unblock`), by hand runs too.
  const block = activeBlock(ledger, slug, at.host);
  if (block !== undefined) return skipped(slug, "ritual-blocked", `${String(BLOCK_AFTER)} equal failures in a row (${block.reason}) on ${block.host}; fix the cause, then ${unblockCommand(slug)}`);
  if (resuming !== undefined) return resumeBlocker(slug, viewRun(ledger, resuming), resuming);
  if (isNow) return undefined;
  const failed = failedToday(ledger, { slug, today });
  if (failed !== undefined) return skipped(slug, "failed-today", failedTodayDetail(ledger, failed, slug));
  return undefined;
}

/** Who saw the failed run, or the two commands a person has: mark it seen, or start the ritual now. */
function failedTodayDetail(ledger: readonly LedgerLine[], run: string, slug: string): string {
  const seen = viewRun(ledger, run).acknowledged;
  if (seen !== undefined) return `run ${run}; acknowledged by ${seen.who}`;
  return `run ${run}; darius run ack ${run} or darius run now ${slug}`;
}

/** Why held run `run` cannot go on: it is not held, or nobody answered since the hold. */
function resumeBlocker(slug: string, view: RunView, run: string): RitualEntry | undefined {
  if (view.phase !== "held") return skipped(slug, "not-resumable", `run ${run} is not held (phase: ${view.phase ?? "unknown"})`);
  if (!view.isAnswered) return skipped(slug, "not-resumable", `run ${run} has no answer since it was held`);
  return undefined;
}

/**
 * The v3 skips (section 4.6), decided before the working dir is read, so a
 * broken marker never reaches `projectWorkdir`. By hand a dirty marker is no
 * skip: the caller adds the warning.
 */
function repoBlocker(ctx: ProjectContext, doc: Document<Ritual>, isByHand: boolean): RitualEntry | undefined {
  const { repo } = ctx;
  if (repo === undefined) return undefined;
  const { slug } = doc.header;
  if (repo.error !== undefined) return skipped(slug, "marker-invalid", repo.error);
  if (repo.version === undefined || repo.version < 3) return undefined;
  // 0.129.0: the store holds a newer marker than this checkout. A run would mix the store's definition with this checkout's skill, box keys and profiles, so no run starts, by hand neither.
  if (repo.stale !== undefined && doc.header.source === "repo") return skipped(slug, "checkout-stale", repo.stale);
  // 0.129.0: reconcile was held for a sync that pulled nothing. A store ritual this checkout's marker lacks waits for a pass with a working sync; it is not retired.
  if (repo.isHeld === true && doc.header.source === "repo" && !repo.named.has(slug)) {
    return skipped(slug, "not-in-marker", `not in ${MARKER_FILE} of this checkout; reconcile waits for a sync that reaches the bucket`);
  }
  // 0.135.0: the mirror is from this checkout's commit, but this marker does not name it; it is not retired, and it does not run here.
  if (repo.kept?.has(slug) === true) {
    return skipped(slug, "not-in-marker", `not in ${MARKER_FILE} of this checkout, which is at the commit its mirror is from; kept, not retired`);
  }
  if (doc.header.source !== "repo" && !repo.named.has(slug)) {
    return isByHand ? undefined : skipped(slug, "not-in-marker", `not in ${MARKER_FILE}; it never runs unattended`);
  }
  if (repo.dirty && !isByHand) return skipped(slug, "marker-dirty", `${MARKER_FILE} has uncommitted changes: commit or revert them`);
  return undefined;
}

/**
 * The warning a by-hand run of a v3 ritual carries when its marker is dirty.
 * Since 0.135.0 reconcile does not mirror a dirty marker, so the run's
 * definition is the store's, from the last committed marker; the checkout's
 * file still gives the timeout, the box keys and the profiles, as for any
 * checkout that differs from the mirror.
 */
function dirtyWarnings(ctx: ProjectContext, isByHand: boolean): string[] {
  const repo = ctx.repo;
  const dirty = isByHand && repo?.dirty === true && (repo.version ?? 0) >= 3;
  if (!dirty) return [];
  if (repo.isDirtyHeld !== true) return [`${MARKER_FILE} has uncommitted changes; this run uses them`];
  return [`${MARKER_FILE} has uncommitted changes, which are not reconciled: this run uses the store's definition, with the timeout, box keys and profiles of this checkout's file`];
}

/** The skill file of a ritual, relative to the checkout. */
function skillFile(skill: string): string {
  return join(".claude", "skills", skill, "SKILL.md");
}

function hasSkillFile(dir: string, skill: string): boolean {
  try {
    return statSync(join(dir, skillFile(skill))).isFile();
  } catch {
    return false;
  }
}

/**
 * sha256 of the ritual skill's SKILL.md in the checkout `dir`, or undefined
 * when it cannot be read. A read failure never fails the run.
 */
function skillHash(dir: string, skill: string | undefined): string | undefined {
  if (skill === undefined) return undefined;
  try {
    return sha256Hex(readFileSync(join(dir, skillFile(skill))));
  } catch {
    return undefined;
  }
}

/**
 * The skill preflight in the checkout `dir`: `skill-missing` when the skill
 * file is not there, then `skill-dirty` when its folder has uncommitted or
 * untracked files. Only committed config runs unattended; by hand a dirty
 * skill is a warning and the run goes on, as for a dirty marker.
 */
function skillPreflight(slug: string, skill: string, at: { dir: string; isByHand: boolean }): { skip: RitualEntry } | { warnings: string[] } {
  if (!hasSkillFile(at.dir, skill)) return { skip: skipped(slug, "skill-missing", `${skillFile(skill)} is not in ${at.dir}`) };
  if (!skillDirty(at.dir, skill)) return { warnings: [] };
  const folder = skillFolder(skill);
  if (!at.isByHand) return { skip: skipped(slug, "skill-dirty", `${folder} has uncommitted changes: commit or revert them`) };
  return { warnings: [`${folder} has uncommitted changes; this run uses them`] };
}

/** True when the ritual is active and due today, whatever its policy says. */
function isCandidate(doc: Document<Ritual>, ledger: LedgerLine[], now: Date): boolean {
  const state = ritualState(doc, ledger, { now });
  if (state.lifecycle !== "active") return false;
  return state.isDue || state.heldRun !== undefined || state.openRun !== undefined;
}

/** The longest operator note the ledger keeps on a `run.started` line (the web form's own limit). */
const LEDGER_NOTE_MAX = 500;

/** `note` for the ledger: at most LEDGER_NOTE_MAX characters, cut at a character and marked with an ellipsis. */
function clipNote(note: string): string {
  const chars = [...note.trim()];
  return chars.length <= LEDGER_NOTE_MAX ? chars.join("") : `${chars.slice(0, LEDGER_NOTE_MAX - 1).join("")}…`;
}

/** The login fields of a run's `run.started` and `run.cost` lines (0.147.0). New fields only: `login` keeps its meaning. */
interface LoginLineFields {
  login: "key" | "plan";
  login_from: LoginFrom;
  login_passed?: { source: "key" | "plan"; reason: string }[];
}

/** The login fields for the lines of a run that took `login` from its order. */
function loginLineFields(target: Pick<RunTarget, "login" | "loginFrom" | "passedOver">): LoginLineFields {
  const fields: LoginLineFields = { login: target.login.kind, login_from: target.loginFrom };
  if (target.passedOver.length > 0) fields.login_passed = target.passedOver.map(({ source, reason }) => ({ source, reason }));
  return fields;
}

/** Appends run.started under the project lock, or returns the open run that blocks it. */
function startRun(
  ctx: ProjectContext,
  target: { doc: Document<Ritual>; run: string; policySha: string; skillHash?: string | undefined; answersRead: readonly string[]; isRitualOff: boolean; login: LoginLineFields; order?: string | undefined },
): { run: string } | { blockedBy: string } {
  const { doc, run, policySha } = target;
  return ctx.project.withLock(() => {
    const state = ritualState(doc, readLedger(ctx.project), { now: ctx.now });
    const open = state.heldRun ?? state.openRun;
    if (open !== undefined) return { blockedBy: open };
    const line: LedgerLineInput = { who: ctx.options.who, type: "run.started", item: itemRef("ritual", doc.header.slug), run, policy_sha: policySha };
    // `skill_hash` does not end in `_sha`: sync would take such a key for a blob reference.
    if (target.skillHash !== undefined) line.skill_hash = target.skillHash;
    // 0.80.0: the ack ids the prompt showed. Left out when none, so a line reads as before.
    if (target.answersRead.length > 0) line.answers_read = [...target.answersRead];
    // 0.124.0: the marker's `sandbox = "off"` took the run out of this host's box. Left out otherwise.
    if (target.isRitualOff) line.sandbox = "off";
    // 0.147.0: the login, where its order came from, and the sources passed over (left out when none).
    Object.assign(line, target.login);
    // 0.155.0: the order this run works on. Left out otherwise, so a line reads as before.
    if (target.order !== undefined) line.order = target.order;
    const { followUp } = ctx.options;
    if (followUp !== undefined) {
      line.follow_up_of = followUp.parent;
      line.approved = [...followUp.approved];
      line.grants = [...followUp.grants];
      // 0.69.0: the keys of the approved items; left out when none, so a line reads as before.
      if ((followUp.items ?? []).length > 0) line.items = [...(followUp.items ?? [])];
      // 0.88.0: the operator's note, clipped; the ledger is append only and syncs. The prompt keeps the whole note.
      if (followUp.note !== undefined && followUp.note.trim() !== "") line.note = clipNote(followUp.note);
    }
    appendLine(ctx.project, line);
    return { run };
  });
}

/**
 * A parent whose questions wait for the operator is acknowledged once its
 * follow-up started: starting it is the operator's decision. Any other
 * parent is left as it is.
 */
function ackParent(ctx: ProjectContext, followUp: FollowUp, run: string): void {
  const view = viewRun(readLedger(ctx.project), followUp.parent);
  const isWaiting = view.outcome === "complete" && (view.result?.questions ?? 0) > 0 && view.acknowledged === undefined;
  if (!isWaiting) return;
  const items = followUp.items ?? [];
  const parts = [...(followUp.approved.length > 0 ? [`approved ${followUp.approved.join(", ")}`] : []), ...(items.length > 0 ? [`items ${items.join(", ")}`] : [])];
  const granted = followUp.grants.length > 0 ? `granted ${String(followUp.grants.length)} line(s)` : "decision by note";
  const what = parts.length > 0 ? parts.join(", ") : granted;
  acknowledgeRun(ctx.project, { run: followUp.parent, who: ctx.options.who, note: `follow-up ${run}, ${what}`, followUp: run });
}

/** The findings `run complete` refused (src/cli/run.ts), clipped, when the run dir has them. The key is replaced before and after the cut. */
function rejectedFindings(runDir: string, secret: string | undefined): string | null {
  const file = join(runDir, "findings-rejected.md");
  if (!existsSync(file)) return null;
  const text = scrubSecret(readFileSync(file, "utf8"), secret);
  return text.length > 20_000 ? `${scrubSecret(text.slice(0, 20_000), secret)}\n[clipped]` : text;
}

/** What an attended surface did with a launch whose box it could not prove. */
function brokenAction(surface: SurfaceId): string {
  return surface === "hc" ? "the hc terminal was killed" : "the herdr tab was closed";
}

export { authFailure };

/** What finalizeRun knows about the launch that ended. */
interface EndedLaunch {
  launch: LaunchResult;
  facts: ResultFacts;
  harness: string;
  surface: SurfaceId;
  /** Why the run failed on its login or a limit, when darius could tell (src/runner/failure.ts). */
  failure?: FailureClass | undefined;
  /** A key run's key: every text darius writes from the harness's output has it replaced. */
  secret?: string | undefined;
}

/** The shortest piece of a key that scrubSecret replaces at the start or end of a text. */
const KEY_FRAGMENT_MIN = 8;

/**
 * `text` with every copy of `secret` replaced, so a harness that echoed the key does not
 * put it in the store. Also a piece of the key of KEY_FRAGMENT_MIN or more characters at
 * the very start or end of the text: a tail cut at a boundary can begin with the end of
 * the key or end with its start. Callers scrub before they cut, and scrub each cut text.
 */
export function scrubSecret(text: string, secret: string | undefined): string {
  if (secret === undefined || secret === "") return text;
  let out = text.split(secret).join("[key]");
  for (let size = Math.min(secret.length - 1, out.length); size >= KEY_FRAGMENT_MIN; size -= 1) {
    if (out.endsWith(secret.slice(0, size))) {
      out = `${out.slice(0, out.length - size)}[key]`;
      break;
    }
  }
  for (let size = Math.min(secret.length - 1, out.length); size >= KEY_FRAGMENT_MIN; size -= 1) {
    if (out.startsWith(secret.slice(secret.length - size))) {
      out = `[key]${out.slice(size)}`;
      break;
    }
  }
  return out;
}

/** The last `size` characters of `text` with the key replaced first, then in the cut text. */
function scrubbedTail(text: string, size: number, secret: string | undefined): string {
  return scrubSecret(scrubSecret(text, secret).slice(-size), secret);
}

/** A failed run's blob text and its reason word. */
interface FailureBlob {
  blob: string;
  reason: RunReason;
}

/** The turn-limit and error sentences name the harness's `subtype` only when it is a short plain word. */
function subtypeWords(facts: ResultFacts): string {
  const subtype = facts.result?.subtype;
  return isJsonText(subtype) && /^[\w-]{1,40}$/u.test(subtype) ? ` (${subtype})` : "";
}

/**
 * The failed run's blob and its one-word reason. The word comes from `decideReason`
 * (src/runner/failure.ts) and the prose follows the word, from the same facts, so the two cannot disagree.
 */
function failureBlob(launch: LaunchResult, facts: ResultFacts, ran: EndedLaunch, runDir: string): FailureBlob {
  const { harness } = ran;
  const isClean = launch.boxBroken === undefined && launch.spawnError === undefined;
  const auth = isClean ? authFailure(launch, facts) : undefined;
  const reason = decideReason({
    failure: ran.failure?.reason,
    isAuthFailure: auth !== undefined,
    isBoxBroken: launch.boxBroken !== undefined,
    isSpawnError: launch.spawnError !== undefined,
    exitCode: launch.exitCode,
    timedOut: launch.timedOut,
    result: facts.result,
    isTurnLimit: facts.isTurnLimit,
  });
  let prose = `${harness} exited without completing or holding the run`;
  if (ran.failure !== undefined) prose = `${ran.failure.reason}: ${ran.failure.text}${ran.failure.said === "" ? "" : ` ${harness} said: ${ran.failure.said}`}`;
  else if (reason === "auth-failed" && auth !== undefined) prose = `auth-failed: ${harness} could not log in, so the ritual did not run. Log in to ${harness} on this host, then start it with darius run now. ${harness} said: ${scrubSecret(scrubSecret(auth, ran.secret).slice(0, 300), ran.secret)}`;
  else if (reason === "box-broken") prose = `box-broken: ${launch.boxBroken ?? ""}; ${brokenAction(ran.surface)}`;
  else if (reason === "not-started") {
    if (launch.spawnError === undefined) prose = `${harness} is not on PATH: install it or set the profile's command`;
    else prose = launch.spawnError.includes("is not on PATH") ? launch.spawnError : `${harness} did not start: ${launch.spawnError}`;
  } else if (reason === "timeout") prose = `${harness} was stopped after the run timeout (${String(launch.durationMs)} ms)`;
  else if (reason === "turn-limit") prose = `${harness} used all its turns${subtypeWords(facts)} before it completed or held the run`;
  else if (reason === "harness-error") prose = `${harness} ended with an error result${subtypeWords(facts)}`;
  const blob: JsonValue = {
    reason: prose,
    reason_code: reason,
    exit_code: launch.exitCode,
    signal: launch.signal,
    timed_out: launch.timedOut,
    duration_ms: launch.durationMs,
    result: facts.result,
    stdout_tail: facts.result === null ? scrubbedTail(launch.stdout, 4096, ran.secret) : null,
    // The tail is cut already (STDERR_TAIL), so it may start with the end of the key.
    stderr_tail: scrubSecret(launch.stderrTail, ran.secret),
    // The model's last findings, when darius refused their result block; else lost with the run.
    rejected_findings: rejectedFindings(runDir, ran.secret),
  };
  return { blob: scrubSecret(`${JSON.stringify(blob, null, 2)}\n`, ran.secret), reason };
}

/** How a run ended, read back from the ledger. */
interface RunClose {
  end: RunEnd;
  questions: string[];
  result?: ResultSummary;
  /** The login or limit reason of a run that finalizeRun failed itself. */
  failure?: FailureClass;
  /** The reason of a run that finalizeRun failed itself (0.150.0). */
  reason?: RunReason;
}

/** Reads the run back after the harness exited; appends run.completed failed when it is still running. */
function finalizeRun(ctx: ProjectContext, run: string, ended: EndedLaunch): RunClose {
  const { launch, facts } = ended;
  return ctx.project.withLock(() => {
    const view = viewRun(readLedger(ctx.project), run);
    if (view.phase === "held") return { end: "held", questions: view.questions };
    if (view.phase === "closed") {
      const closed: RunClose = { end: toRunEnd(view.outcome), questions: view.questions };
      if (view.result !== undefined) closed.result = view.result;
      return closed;
    }
    const { blob, reason } = failureBlob(launch, facts, ended, join(ctx.project.root, "runs", run));
    const line: LedgerLineInput = {
      who: ctx.options.who,
      type: "run.completed",
      item: view.item,
      run,
      outcome: "failed",
      findings_sha: putBlob(ctx.project, blob),
      // 0.150.0: the one word for why the runner failed it. A run the model fails itself has none.
      reason,
    };
    if (facts.sessionId !== undefined) line.session_id = facts.sessionId;
    // 0.146.0: the login or limit reason, when darius could tell; the blob's reason says it in words.
    if (ended.failure !== undefined) line.failure = ended.failure.reason;
    appendLine(ctx.project, line);
    const failed: RunClose = { end: "failed", questions: view.questions, reason };
    if (ended.failure !== undefined) failed.failure = ended.failure;
    return failed;
  });
}

/** Appends run.resumed under the project lock while the run is still held and answered, or returns the run that blocks it. */
function resumeRun(
  ctx: ProjectContext,
  target: { run: string; sessionId?: string | undefined; policySha: string; answersRead: readonly string[]; isRitualOff: boolean },
): { run: string } | { blockedBy: string } {
  const { run, sessionId, policySha } = target;
  return ctx.project.withLock(() => {
    const view = viewRun(readLedger(ctx.project), run);
    if (view.phase !== "held" || !view.isAnswered) return { blockedBy: run };
    const line: LedgerLineInput = { who: ctx.options.who, type: "run.resumed", item: view.item, run, policy_sha: policySha };
    if (sessionId === undefined) line.fresh = true;
    else line.session_id = sessionId;
    // 0.80.0: a fresh session got a rebuilt prompt with the pending answers; a live one did not.
    if (target.answersRead.length > 0) line.answers_read = [...target.answersRead];
    if (target.isRitualOff) line.sandbox = "off";
    appendLine(ctx.project, line);
    return { run };
  });
}

function toRunEnd(outcome: string | undefined): RunEnd {
  if (outcome === "complete" || outcome === "abandoned") return outcome;
  return "failed";
}

/** The surface a run uses. A profile's `herdr` or `hc` falls back to headless, with a warning, where that surface is not available. */
interface SurfaceChoice {
  surface: SurfaceId;
  warning?: string;
}

/** null when the attended surface answers here, else why not. */
function attendedUnavailable(surface: "herdr" | "hc"): Promise<string | null> {
  return surface === "hc" ? hcUnavailable() : herdrUnavailable();
}

/**
 * A run with an API key is always headless (0.146.0): the key goes into the harness
 * child's environment, and a herdr tab or an hc terminal starts the harness from its own
 * shell, outside that environment. The surface falls back with the usual warning.
 */
function keyFallback(profile: ResolvedProfile, login: RunLogin): SurfaceChoice | undefined {
  if (login.kind !== "key" || profile.surface === "headless") return undefined;
  return { surface: "headless", warning: `surface-fallback: a run with an API key runs headless, not in ${profile.surface === "hc" ? "an hc terminal" : "a herdr tab"}; ran headless` };
}

async function chooseSurface(profile: ResolvedProfile, login: RunLogin): Promise<SurfaceChoice> {
  if (profile.surface === "headless") return { surface: "headless" };
  const keyed = keyFallback(profile, login);
  if (keyed !== undefined) return keyed;
  const unavailable = await attendedUnavailable(profile.surface);
  if (unavailable === null) return { surface: profile.surface };
  return { surface: "headless", warning: `surface-fallback: ${unavailable}; ran headless` };
}

/**
 * A follow-up is attended: a herdr tab, or an hc terminal when its profile
 * says `surface = "hc"` (0.133.0), never a silent fallback. Headless
 * only when asked (`--headless`) or when the ritual says `follow_up =
 * "headless"` in the marker (0.69.0). The web readiness dry run takes this
 * path too, so the page and the CLI agree.
 */
export function followUpIsHeadless(followUp: FollowUp, ritual: Ritual): boolean {
  return followUp.headless === true || ritual.follow_up === "headless";
}

async function followUpSurface(followUp: FollowUp, ritual: Ritual, profile: ResolvedProfile, login: RunLogin): Promise<SurfaceChoice | { refused: string }> {
  if (followUpIsHeadless(followUp, ritual)) return { surface: "headless" };
  if (login.kind === "key") return { surface: "headless", warning: "surface-fallback: a run with an API key runs headless, not in a herdr tab or an hc terminal; ran headless" };
  if (profile.surface === "hc") {
    const unavailable = await hcUnavailable();
    if (unavailable === null) return { surface: "hc" };
    return { refused: `a follow-up opens an hc terminal, and ${unavailable}; install hc, or pass --headless` };
  }
  const unavailable = await herdrUnavailable();
  if (unavailable === null) return { surface: "herdr" };
  return { refused: `a follow-up opens a herdr tab, and ${unavailable}; start herdr, or pass --headless` };
}

/**
 * Why ritual `doc` cannot have a follow-up here, before its profile is
 * known: the ritual must be in mode act. A report ritual never runs a
 * write, granted or not.
 */
function followUpBlocker(doc: Document<Ritual>): RitualEntry | undefined {
  const { slug, policy } = doc.header;
  if (policy.mode === "act") return undefined;
  return skipped(slug, "not-followable", `ritual ${slug} is in mode ${policy.mode}; set --mode act, or run the lines by hand`);
}

/** One ritual about to run: its item, run id, working dir, resolved profile and surface. */
interface RunTarget {
  doc: Document<Ritual>;
  run: string;
  cwd: string;
  resolution: Resolution;
  surface: SurfaceChoice;
  /** What the report should say about this run that did not stop it. */
  warnings: string[];
  /** The run budget: the ritual's git `timeout`, else the unit's. The lease follows it. */
  timeoutMs: number;
  /** The ritual's box keys from the marker (`net`, `reach`, `writable`, `ssh_agent`, `tools`, `sandbox`); empty without one. */
  box: RitualBoxKeys;
  /** How the harness logs in (0.146.0, src/runner/login.ts). */
  login: RunLogin;
  /** Where its login order came from, and the sources it passed over (0.147.0): `login_from` and `login_passed` on the run's lines. */
  loginFrom: LoginFrom;
  passedOver: PassedOver[];
  /** Whether a viewer runs next to the run, and where that comes from (0.148.0, src/core/watch-default.ts). */
  watch: WatchDecision;
  /** The Collie agent is on for this host (0.149.0, src/collie/switch.ts): a headless run's transcript must be known. */
  collie: boolean;
  /** The order this run works on (0.155.0); absent for every other run. */
  order?: OrderTarget;
}

/** A run of an order (0.155.0): the order as the ledger has it, and its worktree. */
interface OrderTarget {
  view: OrderView;
  /** The worktree as a real path: the run's work dir and the gate's `write_root`. */
  root: string;
  /** What the operator said since the order's last run; empty for a resume of a held order run. */
  text: string;
  /** The session to go on with, when `darius order work` names one. */
  sessionId?: string;
}

/** True when the run's transcript must be known (0.149.0): a viewer is on, or the Collie agent is on and the run is headless. */
function wantsTranscript(target: Pick<RunTarget, "watch" | "collie" | "surface">): boolean {
  return target.watch.isOn || (target.collie && target.surface.surface === "headless");
}

/** A run ready to launch on either surface, once its sandbox is open. */
interface PreparedRun {
  files: RunFiles;
  launch: HarnessLaunch;
  bin: string;
  env: ChildEnv;
  /** The gate command line the preflight runs, inside the run's sandbox. */
  gate: string[];
  /** The harness session a resume goes on with; undefined for a new session. */
  sessionId?: string;
  /** The id a new session of a watched run is given (0.148.0), so the viewer knows its transcript; absent for a resume and an unwatched run. */
  newSessionId?: string;
  /** sha256 of policy.json as written, for the run.started or run.resumed line. */
  policySha: string;
  /**
   * The ack ids the prompt shows, for `answers_read` (0.80.0). Empty for a
   * follow-up (the answers stay pending for the next scheduled run) and for
   * the resume of a live session (its prompt is not rebuilt).
   */
  answersRead: string[];
}

/** A resume's first message, and the session to go on with when this host still has it. */
function resumePlan(ctx: ProjectContext, target: RunTarget, harness: Resolution["harness"]): { message: string; sessionId?: string } {
  const { run, doc } = target;
  const note = readSessionNote(join(ctx.project.root, "runs", run));
  const sessionId = note !== null && note.harness === harness.id && harness.canResume(note.session_id) ? note.session_id : undefined;
  const view = viewRun(readLedger(ctx.project), run);
  const message = resumeMessage({ run, slug: doc.header.slug, view, isFresh: sessionId === undefined });
  return sessionId === undefined ? { message } : { message, sessionId };
}

/** The first message of a run, and the harness session it goes on with, if any. */
interface FirstTurn {
  message: string;
  sessionId?: string;
}

/**
 * The first message of a new run of an order (0.155.0), and the session it
 * goes on with: the session of the order's newest run, when its note is on
 * this host and the harness still has it. With it, the message is the
 * operator's new text; without it, a new session starts with the whole
 * order in its system prompt.
 */
function orderPlan(ctx: ProjectContext, target: RunTarget, order: OrderTarget, harness: Resolution["harness"]): FirstTurn {
  const { run } = target;
  const id = order.view.order;
  const candidate = order.sessionId ?? lastOrderSession(ctx, order.view, harness.id);
  const sessionId = candidate !== undefined && harness.canResume(candidate) ? candidate : undefined;
  if (sessionId === undefined) return { message: `Work on order ${id} now. Run id ${run}. Follow the protocol and the Order section in your system prompt.` };
  const message = [
    `The operator wrote again on order ${id}. This is a new run: run id ${run}. Use this run id for darius run hold and darius run complete, not the id of an earlier run.`,
    "",
    "The operator's new text:",
    "",
    ...fenced(order.text),
    "",
    "Do what it asks in the same worktree. Follow the protocol and the Order section in your system prompt, and finish with darius run complete. After it succeeds, your last message is the sign-off block it printed, copied exactly inside a code block, and nothing else.",
  ].join("\n");
  return { message, sessionId };
}

/** The session of the order's newest run, from its session note on this host, when the same harness wrote it. */
function lastOrderSession(ctx: ProjectContext, view: OrderView, harness: string): string | undefined {
  const newest = view.runs.at(-1);
  if (newest === undefined) return undefined;
  const note = readSessionNote(join(ctx.project.root, "runs", newest.run));
  return note !== null && note.harness === harness ? note.session_id : undefined;
}

/** The `## Order` section's facts: the operator's texts, and the result lines of the order's ended runs but `run`. */
function orderPrompt(view: OrderView, run: string): OrderPrompt {
  const results = view.runs
    .filter((one) => one.phase === "closed" && one.run !== run)
    .map((one) => {
      const line: OrderPrompt["results"][number] = { run: one.run };
      if (one.outcome !== undefined) line.outcome = one.outcome;
      if (one.result !== undefined) line.result = one.result;
      return line;
    });
  return { order: view.order, branch: view.branch, turns: view.turns.map(({ text, who, at }) => ({ text, who, at })), results };
}

/** The harness executable on this host: `[runner] claude` for Claude Code, else the adapter's default. */
function harnessBin(ctx: ProjectContext, harness: HarnessAdapter): string {
  return harness.resolveBin(harness.id === "claude" ? ctx.cfg?.runner.claude : undefined);
}

/**
 * Whether the harness may start runs here: the latest gate check of its
 * installed version on this host passed (src/runner/harness-check.ts). Asked
 * once per harness per batch; a missing check runs here, outside dry runs.
 */
async function readiness(ctx: ProjectContext, harness: HarnessAdapter, login: RunLogin): Promise<Readiness> {
  const known = ctx.batch.readiness.get(harness.id);
  if (known !== undefined) return known;
  const { report } = ctx.batch;
  const result = await harnessReadiness({
    harness,
    // The check is a model call too: it logs in as the ritual that asked for it.
    login,
    bin: harnessBin(ctx, harness),
    today: ctx.today,
    isDryRun: ctx.options.isDryRun,
    who: ctx.options.who,
    openGlobal: () => ctx.global ?? (ctx.options.isDryRun ? null : openProject(GLOBAL_PROJECT, { create: true })),
    onCheck: (check) => {
      report.harnessChecks = [...(report.harnessChecks ?? []), check];
    },
  });
  ctx.batch.readiness.set(harness.id, result);
  return result;
}

/**
 * The box gate (src/runner/box-check.ts), asked once per batch, before the
 * gate check of a harness, which runs in the box too. On a box host (`[run]
 * sandbox = "box"`, or no key since 0.132.0) a boxed run needs a passing `box.checked` of this host and darius
 * version; without one the box check runs here, outside dry runs. run-due,
 * `run now`, `run resume` and `run follow-up` all come through here.
 */
async function boxGate(ctx: ProjectContext): Promise<BoxReadiness> {
  const known = ctx.batch.box;
  if (known !== undefined) return known;
  const { report } = ctx.batch;
  const result = await boxReadiness({
    today: ctx.today,
    isDryRun: ctx.options.isDryRun,
    who: ctx.options.who,
    isBox: isBoxChosen(ctx.cfg),
    openGlobal: () => ctx.global ?? (ctx.options.isDryRun ? null : openProject(GLOBAL_PROJECT, { create: true })),
    onCheck: (check) => {
      report.boxChecks = [...(report.boxChecks ?? []), check];
    },
  });
  ctx.batch.box = result;
  return result;
}

/**
 * Writes the run files and lets the adapter wire the gate. The run id
 * exists, the run does not yet. The preflight comes next, in the run's
 * sandbox (runRitual).
 */
function prepareRun(ctx: ProjectContext, target: RunTarget): PreparedRun {
  const { doc, run } = target;
  const { profile, harness } = target.resolution;
  const project = ctx.project.name;
  const ledger = readLedger(ctx.project);
  const { order } = target;
  // 0.155.0: a run of an order works on its order only: no handoff, findings or candles of the ritual's other runs.
  const handoff = order === undefined ? latestHandoff(ctx.project, ledger, doc.header.slug, ctx.now) : null;
  const { followUp } = ctx.options;
  const candles = order === undefined ? candlePromptLines(collectCandles(ctx.project, ledger), doc.header.slug) : [];
  const prompt: PromptInput = { project, run, ritual: doc.header, body: doc.body, handoff, candles };
  if (followUp !== undefined) prompt.followUp = followUpSection(followUp, parentResult(ctx.project, ledger, followUp.parent));
  else if (order === undefined) prompt.findings = findingPromptLines(collectFindings(ctx.project, ledger).filter((finding) => finding.ritual === doc.header.slug));
  else prompt.order = orderPrompt(order.view, run);
  // A skill can grant tools of its own (`allowed-tools`), so a ritual that
  // names one gets the full gate, which enforces `may` itself. So does one
  // that may start subagents: the gate must see each of their calls.
  const needsFull = doc.header.skill !== undefined || allowsSubagents(doc.header.policy.may);
  const scope = needsFull ? "full" : harness.gateScope(profile);
  prompt.scope = scope;
  const resumed = ctx.options.resume === undefined ? undefined : resumePlan(ctx, target, harness);
  const resume = resumed ?? (order === undefined ? undefined : orderPlan(ctx, target, order, harness));
  const granted = followUp === undefined ? undefined : { grants: followUp.grants, followUpOf: followUp.parent, cwd: target.cwd };
  const files = writeRunFiles(ctx.project.root, prompt, scope, granted, order?.root);
  // run.started (or run.resumed) records it; the gate trusts grants only in this file (0.47.1).
  // A `_sha` key names a blob that sync pushes, so the policy goes into the store too.
  const policySha = putBlob(ctx.project, readFileSync(files.policy, "utf8"));
  const gate = gateCommand(files, harness);
  const message =
    followUp === undefined
      ? {}
      : { message: `Follow up run ${followUp.parent} of ritual ${doc.header.slug} now. Run id ${run}. Follow the protocol and the Follow-up section in your system prompt.` };
  // 0.146.0: every key run gets a spend limit (src/runner/login.ts); a plan run only its profile's max_usd.
  const limitUsd = runLimitUsd(target.login, profile.maxUsd);
  const limited = limitUsd === undefined ? profile : { ...profile, maxUsd: limitUsd };
  // 0.148.0: a watched run (0.149.0: and a run the Collie agent follows) starts a new session with an id darius picked; a resume goes on with the one it has.
  const newSessionId = wantsTranscript(target) && resume?.sessionId === undefined ? randomUUID() : undefined;
  const plan: PlanInput = { ritual: doc.header, run, files, profile: limited, scope, gate, ...message, ...resume };
  if (newSessionId !== undefined) plan.newSessionId = newSessionId;
  const launch = harness.prepare(plan);
  const env = buildEnv({ project, run, files, harness });
  const bin = harnessBin(ctx, harness);
  // A follow-up reads nothing for good, whether it starts or resumes after a hold.
  const isFollowUpRun = followUp !== undefined || followUpRuns(ledger).has(run);
  const isReading = !isFollowUpRun && resume?.sessionId === undefined;
  const prepared: PreparedRun = { files, launch, bin, env, gate, policySha, answersRead: isReading && handoff !== null ? [...handoff.answerIds] : [] };
  if (resume?.sessionId !== undefined) prepared.sessionId = resume.sessionId;
  if (newSessionId !== undefined) prepared.newSessionId = newSessionId;
  return prepared;
}

/**
 * The variables a herdr tab or an hc terminal gets: the run's, and the store
 * dirs when set. Not PATH: the tab's login shell (hc: the core's env) owns it,
 * and the timer's PATH is narrowed for the unit (src/core/unit-path.ts). None
 * of them is a secret.
 */
const TAB_ENV_KEYS: readonly string[] = [
  "DARIUS_RUN", "DARIUS_RUN_POLICY", "DARIUS_PROJECT", "DARIUS_WHO", "DARIUS_STATE_DIR", "DARIUS_CONFIG_DIR",
];

function tabEnv(env: ChildEnv): ChildEnv {
  const picked: ChildEnv = {};
  for (const key of TAB_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) picked[key] = value;
  }
  return picked;
}

/**
 * The hc terminal of an unboxed plan run starts the harness through `env -u` for the login's
 * variables (src/runner/login.ts, loginDrops): the terminal gets the hc core's environment,
 * which may hold ANTHROPIC_API_KEY, and a plan run must never see it. In the box, bwrap
 * clears the environment and the box drops them itself. A key run is always headless.
 */
interface HcCommand {
  bin: string;
  argv: string[];
}

export function hcCommand(login: RunLogin, isBox: boolean, bin: string, argv: readonly string[]): HcCommand {
  if (login.kind !== "plan" || isBox) return { bin, argv: [...argv] };
  return { bin: "env", argv: [...loginDrops(login).flatMap((name) => ["-u", name]), bin, ...argv] };
}

/**
 * The warning of an unboxed plan run in a herdr tab: herdr starts the harness from the tab's
 * shell by its kind, so darius cannot remove a variable there, and ANTHROPIC_API_KEY of
 * the herdr server's environment would reach it. The surface goes in 1.0.
 */
export const HERDR_PLAN_ENV_WARNING =
  "herdr-env: an unboxed plan run in a herdr tab gets the herdr server's environment, and darius cannot remove ANTHROPIC_API_KEY there; run it in the box or headless if that environment holds a key";

function envNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || !/^\d+$/u.test(raw)) return fallback;
  return Number(raw);
}

/** How long a session gets to exit by itself once a turn ended after its run ended (0.151.0, src/surface/headless.ts). */
export const SESSION_END_GRACE_MS = 5_000;
/** How long darius waits for a turn to end once the run ended, before it stops the session anyway. */
export const SESSION_END_WAIT_MS = 120_000;
/** How often the headless surface reads the run's phase. */
export const SESSION_END_CHECK_MS = 2_000;

/**
 * The run's phase for a surface that asks often (0.151.0): the ledger is parsed again only when
 * its files changed (`ledgerStamp`), so a look every 2 s costs a few stats.
 */
export function phaseReader(project: Project, run: string): () => "running" | "held" | "closed" {
  let stamp: string | null = null;
  let phase: "running" | "held" | "closed" = "running";
  return () => {
    const now = ledgerStamp(project);
    if (now !== null && now === stamp) return phase;
    phase = viewRun(readLedger(project), run).phase ?? "running";
    stamp = now;
    return phase;
  };
}

/** The session-end rule of a headless run (src/surface/headless.ts); the env variables shorten it for tests. */
function sessionEnd(project: Project, run: string): SessionEnd {
  return {
    phase: phaseReader(project, run),
    graceMs: envNumber("DARIUS_SESSION_END_GRACE_MS", SESSION_END_GRACE_MS),
    waitMs: envNumber("DARIUS_SESSION_END_WAIT_MS", SESSION_END_WAIT_MS),
    checkMs: envNumber("DARIUS_SESSION_END_CHECK_MS", SESSION_END_CHECK_MS),
  };
}

function launchOnSurface(ctx: ProjectContext, target: RunTarget, prepared: PreparedRun, sandbox: RunSandbox, reader: OutputReader): Promise<LaunchResult> {
  const { run, cwd, doc, timeoutMs } = target;
  if (target.surface.surface === "headless") {
    // The login's variables, and a key run's key, in the harness child's environment only; in the box the key comes from its secret file.
    const isBox = sandbox.state === "box";
    const env = harnessEnv(prepared.env, target.login, !isBox);
    // In the box the key goes on box enter's stdin, never on disk (src/core/box-inside.ts).
    return launchHeadless({
      bin: prepared.bin,
      argv: prepared.launch.headless,
      cwd,
      env,
      timeoutMs,
      sandbox: sandbox.prefix,
      stdin: isBox ? boxSecretInput(target.login) : undefined,
      reader,
      sessionEnd: sessionEnd(ctx.project, run),
    });
  }
  const project = ctx.project;
  if (target.surface.surface === "hc") {
    const command = hcCommand(target.login, sandbox.isBox, prepared.bin, prepared.launch.prompted);
    return launchHc({
      target: hcTarget(),
      bin: command.bin,
      argv: command.argv,
      message: prepared.launch.message,
      cwd,
      env: tabEnv(prepared.env),
      labels: { darius_project: project.name, darius_ritual: doc.header.slug },
      run,
      runDir: prepared.files.dir,
      timeoutMs,
      pollMs: envNumber("DARIUS_HC_POLL_MS", DEFAULT_POLL_MS),
      graceMs: envNumber("DARIUS_HC_WAIT_GRACE_MS", DEFAULT_WAIT_GRACE_MS),
      confirmMs: envNumber("DARIUS_HC_CONFIRM_MS", DEFAULT_CONFIRM_MS),
      idleMs: envNumber("DARIUS_HC_IDLE_RESEND_MS", DEFAULT_IDLE_RESEND_MS),
      sandbox: sandbox.prefix,
      isBox: sandbox.isBox,
      phase: () => viewRun(readLedger(project), run).phase ?? "running",
      hold: (question) => {
        recordHold({ project: project.name, run }, { question, who: `hc:${run}` });
      },
    });
  }
  return launchHerdr({
    target: herdrTarget(),
    kind: target.resolution.harness.id,
    argv: prepared.launch.interactive,
    message: prepared.launch.message,
    cwd,
    env: tabEnv(prepared.env),
    label: `${doc.header.slug} ${run.slice(-6).toLowerCase()}`,
    run,
    runDir: prepared.files.dir,
    timeoutMs,
    pollMs: envNumber("DARIUS_HERDR_POLL_MS", DEFAULT_POLL_MS),
    graceMs: envNumber("DARIUS_HERDR_WAIT_GRACE_MS", DEFAULT_WAIT_GRACE_MS),
    confirmMs: envNumber("DARIUS_HERDR_CONFIRM_MS", DEFAULT_CONFIRM_MS),
    idleMs: envNumber("DARIUS_HERDR_IDLE_RESEND_MS", DEFAULT_IDLE_RESEND_MS),
    sandbox: sandbox.prefix,
    isBox: sandbox.isBox,
    phase: () => viewRun(readLedger(project), run).phase ?? "running",
    hold: (question) => {
      recordHold({ project: project.name, run }, { question, who: `herdr:${run}` });
    },
  });
}

/** The batch's clock: the injected one in tests, else the time now (a run can take an hour). */
function clockNow(ctx: ProjectContext): Date {
  return ctx.options.clock ?? new Date();
}

/** What recordCost wrote: the cost of this harness process, or why it could not write the line. */
interface RecordedCost {
  costUsd?: number;
  warning?: string;
}

/**
 * The cost facts of one harness exit (0.151.0): the session's figure minus what the session had spent
 * before this process resumed it (src/core/run-cost.ts, sessionBaseline), the turns summed over the
 * results, and the process's wall time as darius measured it.
 */
function costFacts(ctx: ProjectContext, target: RunTarget, ended: { facts: ResultFacts; launch: LaunchResult; resumed: string | undefined }): CostFacts {
  const { facts, launch, resumed } = ended;
  const spent: CostFacts = { login: target.login.kind, provider: HARNESS_PROVIDER, durationMs: launch.durationMs, results: facts.results };
  const print = loginKey(target.login);
  if (print !== undefined) spent.key = print;
  if (target.resolution.profile.model !== undefined) spent.model = target.resolution.profile.model;
  const sessionId = facts.sessionId ?? resumed;
  if (sessionId !== undefined) spent.sessionId = sessionId;
  const earlier = target.order === undefined ? undefined : new Set(target.order.view.runs.map((one) => one.run));
  const baseline = sessionBaseline(readLedger(ctx.project), { run: target.run, sessionId, isResumed: resumed !== undefined && sessionId === resumed, earlier });
  if (facts.totalUsd !== undefined) {
    spent.sessionTotalUsd = facts.totalUsd;
    spent.costUsd = sinceBaseline(facts.totalUsd, baseline.usd);
  }
  if (facts.totalApiMs !== undefined) {
    spent.sessionApiMs = facts.totalApiMs;
    if (baseline.apiMs !== undefined) spent.apiMs = sinceBaseline(facts.totalApiMs, baseline.apiMs);
  }
  if (facts.turns !== undefined) spent.turns = facts.turns;
  const limitUsd = runLimitUsd(target.login, target.resolution.profile.maxUsd);
  if (limitUsd !== undefined) spent.limitUsd = limitUsd;
  if (launch.stopped !== undefined) spent.stopped = launch.stopped;
  if (launch.isPartial === true || facts.isMissed === true) spent.isPartial = true;
  // 0.151.0: only a clean end saves the session's total, so the next resume's baseline reads this.
  spent.ended = endKind(launch);
  return spent;
}

/**
 * Appends the run's `run.cost` line for this harness exit (0.146.0, src/core/run-cost.ts),
 * for every outcome. A write failure is a warning: the run's own lines are written.
 */
function recordCost(ctx: ProjectContext, target: RunTarget, ended: { facts: ResultFacts; launch: LaunchResult; resumed: string | undefined }): RecordedCost {
  try {
    const item = viewRun(readLedger(ctx.project), target.run).item ?? itemRef("ritual", target.doc.header.slug);
    const spent = costFacts(ctx, target, ended);
    const { login_from: loginFrom, login_passed: loginPassed } = loginLineFields(target);
    const line: LedgerLineInput = { who: ctx.options.who, type: RUN_COST, ...costLine(target.run, item, spent), login_from: loginFrom };
    if (loginPassed !== undefined) line.login_passed = loginPassed;
    appendLine(ctx.project, line);
    return spent.costUsd === undefined ? {} : { costUsd: spent.costUsd };
  } catch (cause) {
    return { warning: `cannot record the run's cost: ${errorMessage(cause)}` };
  }
}

/** What a login or limit failure leaves behind (src/runner/login.ts, recordLoginFailure). */
function recordFailure(ctx: ProjectContext, login: RunLogin, failure: FailureClass): Promise<string | undefined> {
  return recordLoginFailure(login, failure, { now: clockNow(ctx), who: ctx.options.who, fetchImpl: ctx.options.inject?.fetchImpl });
}

/**
 * After a failed run with a ritual-level reason: block the ritual when its last three runs here failed for
 * that reason (src/runner/ritual-block.ts). Returns the line the report shows, or undefined when nothing was blocked.
 * A block that cannot be written is a warning: the run's own lines are written.
 */
function blockNoteOf(ctx: ProjectContext, doc: Document<Ritual>, reason: RunReason): string | undefined {
  const { slug, title } = doc.header;
  try {
    const outcome = blockAfterFailure(ctx.project, { slug, title, host: ctx.host, who: ctx.options.who });
    if (outcome.blocked === undefined) return undefined;
    // The notice goes out after the sandbox has closed (runRitual).
    ctx.isNoticePending = true;
    return `ritual-blocked: ${String(BLOCK_AFTER)} equal failures in a row (${reason}); no run starts until ${unblockCommand(slug, ctx.project.name)}`;
  } catch (cause) {
    return `cannot check the block of ritual ${slug}: ${errorMessage(cause)}`;
  }
}

async function launchRun(ctx: ProjectContext, target: RunTarget, prepared: PreparedRun, sandbox: RunSandbox): Promise<RitualEntry> {
  const { doc, run, resolution, login } = target;
  // 0.148.0: the viewer starts next to the run and the spawn does not wait for it; the answer is read after the run.
  const sessionId = prepared.newSessionId ?? prepared.sessionId;
  const launchOf = (): WatchLaunch => ({
    harness: resolution.harness,
    project: ctx.project.name,
    slug: doc.header.slug,
    run,
    cwd: target.cwd,
    runDir: prepared.files.dir,
    env: prepared.env,
    timeoutMs: target.timeoutMs,
    login: login.kind === "key" ? { kind: "key", fingerprint: login.record.fingerprint } : { kind: "plan" },
    model: resolution.profile.model,
    sessionId,
    isBox: sandbox.isBox,
    isResume: ctx.options.resume !== undefined || prepared.sessionId !== undefined,
    limitMs: watchLimit(envNumber("DARIUS_WATCH_LIMIT_MS", WATCH_LIMIT_MS)),
  });
  const watching = target.watch.isOn ? beginWatch(launchOf()) : undefined;
  // 0.149.0: a run only the Collie agent follows has no terminal, but the same file for the agent to find its transcript.
  const infoNote = watching === undefined && wantsTranscript(target) ? recordInfoOnly(launchOf()) : undefined;
  const reader = resolution.harness.outputReader();
  const launch = await launchOnSurface(ctx, target, prepared, sandbox, reader);
  // 0.151.0: the facts of every result the stream gave; an attended surface feeds no line, so its facts are empty.
  const facts = reader.facts(launch.stdout);
  const watchNote = watching === undefined ? infoNote : await endWatch(watching, { runDir: prepared.files.dir, passed: prepared.newSessionId, reported: facts.sessionId });
  if (watching === undefined) noteSession({ runDir: prepared.files.dir, passed: prepared.newSessionId, reported: facts.sessionId });
  if (facts.sessionId !== undefined) writeSessionNote(prepared.files.dir, { harness: resolution.harness.id, session_id: facts.sessionId });
  const { surface } = target.surface;
  const isClean = launch.boxBroken === undefined && launch.spawnError === undefined;
  // Only the last result object is read, never stdout or stderr, and a run stopped at its timeout is never classified.
  const secret = login.kind === "key" ? login.secret.reveal() : undefined;
  const redact = (text: string): string => scrubSecret(text, secret);
  const failure = isClean ? classifyFailure({ result: facts.result, login: login.kind, timedOut: launch.timedOut, limitUsd: runLimitUsd(login, resolution.profile.maxUsd), redact }, clockNow(ctx)) : undefined;
  const { end, questions, result, failure: failed, reason } = finalizeRun(ctx, run, { launch, facts, harness: resolution.harness.id, surface, failure, secret });
  // 0.150.0: three equal ritual-level failures in a row block the ritual, under the project lock, with one candle.
  const blockNote = reason === undefined || !isRitualLevel(reason) ? undefined : blockNoteOf(ctx, doc, reason);
  const herdrEnv = surface === "herdr" && login.kind === "plan" && !sandbox.isBox ? HERDR_PLAN_ENV_WARNING : undefined;
  const cost = recordCost(ctx, target, { facts, launch, resumed: prepared.sessionId });
  const planAuthNote =
    failed === undefined && reason === "auth-failed" && login.kind === "plan"
      ? recordPlanAuthFailure(login, "The Claude plan login failed authentication on this host.", { now: clockNow(ctx), who: ctx.options.who })
      : undefined;
  const notes = [herdrEnv, watchNote, cost.warning, failed === undefined ? undefined : await recordFailure(ctx, login, failed), planAuthNote, blockNote].filter((note) => note !== undefined);
  if (launch.boxBroken !== undefined) {
    // The tab is closed (the terminal killed) and the run is failed (finalizeRun): a box the surface cannot prove never runs on.
    appendRunLog(prepared.files.dir, `box: ${brokenAction(surface)}, ${launch.boxBroken}`);
    const entry = skipped(doc.header.slug, "box-broken", launch.boxBroken);
    entry.run = run;
    entry.end = end;
    if (reason !== undefined) entry.runReason = reason;
    return entry;
  }
  const entry: RitualEntry = {
    ...launchFacts(resolution, target.surface, [...target.warnings, ...notes]),
    slug: doc.header.slug,
    action: "started",
    run,
    end,
    exitCode: launch.exitCode,
    timedOut: launch.timedOut,
    durationMs: launch.durationMs,
  };
  if (ctx.options.resume !== undefined) entry.resumed = true;
  if (ctx.options.followUp !== undefined) entry.followUpOf = ctx.options.followUp.parent;
  if (questions.length > 0) entry.questions = questions;
  if (result !== undefined) entry.result = result;
  if (facts.sessionId !== undefined) entry.sessionId = facts.sessionId;
  if (cost.costUsd !== undefined) entry.costUsd = cost.costUsd;
  // 0.151.0: a note, not a warning: the run had ended, and darius stopped what was left of the session.
  if (launch.stopped !== undefined) entry.stopped = launch.stopped;
  entry.login = login.kind;
  const print = loginKey(login);
  if (print !== undefined) entry.key = print;
  if (reason !== undefined) entry.runReason = reason;
  if (failed !== undefined) {
    entry.failure = failed.reason;
    entry.detail = failed.text;
  }
  return entry;
}

/** The profile, harness and surface a run uses, and its warnings, for the report. */
function launchFacts(
  resolution: Resolution,
  choice: SurfaceChoice,
  extra: readonly string[] = [],
): Pick<RitualEntry, "profile" | "harness" | "surface" | "warnings"> {
  const { profile } = resolution;
  const facts: Pick<RitualEntry, "profile" | "harness" | "surface" | "warnings"> = { harness: profile.harness, surface: choice.surface };
  if (profile.name !== undefined) facts.profile = profile.name;
  const warnings = [...(choice.warning === undefined ? [] : [choice.warning]), ...extra];
  if (warnings.length > 0) facts.warnings = warnings;
  return facts;
}

type LoginFacts = Pick<RitualEntry, "login" | "key" | "scope" | "limitUsd" | "loginOrder" | "loginFrom" | "passedOver">;

/**
 * The login a dry run shows: `login`, for a key run its `key` and `scope`, the spend `limitUsd`
 * when there is one, and since 0.147.0 the order, where it came from and what it passed over.
 */
function loginFacts(decided: Extract<LoginDecision, { ok: true }>, maxUsd: number | undefined): LoginFacts {
  const { login } = decided;
  const facts: LoginFacts = {
    login: login.kind,
    loginOrder: decided.order === null ? null : [...decided.order],
    loginFrom: decided.from,
    passedOver: decided.passedOver.map((one) => (one.until === undefined ? { source: one.source, reason: one.reason } : { source: one.source, reason: one.reason, until: one.until })),
  };
  if (login.kind === "key") {
    facts.key = login.record.fingerprint;
    facts.scope = login.record.scope;
  }
  const limit = runLimitUsd(login, maxUsd);
  if (limit !== undefined) facts.limitUsd = limit;
  return facts;
}

/** A ritual as one run sees it, and what the report says about the change. */
interface ProvenRitual {
  doc: Document<Ritual>;
  warnings: string[];
}

/**
 * The ritual as this run sees it. A ritual whose `may` names Agent keeps it
 * only when the harness version's gate check saw the gate judge a subagent
 * on this host; otherwise a report ritual runs without subagents, and the
 * report says why. An act ritual does not run at all (null): its subagents
 * verify before it writes, so without them it would write unverified.
 */
function withSubagentProof(doc: Document<Ritual>, ready: { subagents: boolean; version: string }, harness: HarnessAdapter): ProvenRitual | null {
  const { policy } = doc.header;
  if (!allowsSubagents(policy.may) || ready.subagents) return { doc, warnings: [] };
  if (policy.mode === "act") return null;
  const may = policy.may.filter((rule) => rule !== "Agent");
  const warning = `subagents off: the gate check of ${harness.id} ${ready.version} on this host did not prove them; run darius harness check ${harness.id}`;
  return { doc: { ...doc, header: { ...doc.header, policy: { ...policy, may } } }, warnings: [warning] };
}

/** Writes the run info for the Collie agent only. A failure is one warning for the report, never a failed run. */
function recordInfoOnly(launch: WatchLaunch): string | undefined {
  try {
    recordRunInfo(launch);
    return undefined;
  } catch (cause) {
    appendRunLog(launch.runDir, `collie: cannot write watch-run.json: ${errorMessage(cause)}`);
    return `collie-agent: cannot write the run info: ${errorMessage(cause)}; the agent may not find this run's transcript`;
  }
}

/** Leases, starts (or resumes) and runs one ritual. */
async function runRitual(ctx: ProjectContext, target: Omit<RunTarget, "run">): Promise<RitualEntry> {
  const { doc } = target;
  const { slug } = doc.header;
  const { resume } = ctx.options;
  // The run id is minted before the lease so the lease names the run it guards.
  const run = resume?.run ?? ulid();
  // A resume keeps its run dir: the session note and the earlier files live there.
  const discard = (files: RunFiles): void => {
    if (resume === undefined) rmSync(files.dir, { recursive: true, force: true });
  };
  const lease = await takeRitualLease(
    { project: ctx.project, slug, run, s3: ctx.s3, ttlMs: target.timeoutMs + LEASE_MARGIN_MS },
    ctx.host,
  );
  if ("blocked" in lease) return skipped(slug, lease.blocked === "lease-offline" ? "lease-offline" : "lease-held", lease.detail);
  try {
    const prepared = prepareRun(ctx, { ...target, run });
    const { harness } = target.resolution;
    // The one way to a launch: the preflight and the harness run in the same sandbox (src/runner/box-launch.ts).
    const sandboxed = await withRunSandbox(sandboxRequest(ctx, { ...target, run }, prepared), async (sandbox): Promise<{ entry: RitualEntry; isDiscarded?: true }> => {
      const broken = preflightGate(prepared.gate, harness, prepared.env, sandbox.gatePrefix);
      if (broken !== undefined) return { entry: skipped(slug, "gate-broken", broken), isDiscarded: true };
      // 0.150.0: the tools the ritual needs, looked up again inside this sandbox, before any run exists or any model call.
      const tools = boxMissingTools(namedTools(doc.header.policy.may), { prefix: sandbox.freshGatePrefix?.() ?? sandbox.gatePrefix, env: prepared.env, cwd: target.cwd });
      if ("broken" in tools) return { entry: skipped(slug, "box-broken", tools.broken), isDiscarded: true };
      if (tools.missing.length > 0) return { entry: skipped(slug, "tool-missing", boxMissingDetail(tools.missing)), isDiscarded: true };
      const started =
        resume === undefined
          ? startRun(ctx, { doc, run, policySha: prepared.policySha, skillHash: skillHash(target.cwd, doc.header.skill), answersRead: prepared.answersRead, isRitualOff: sandbox.isRitualOff, login: loginLineFields(target), order: target.order?.view.order })
          : resumeRun(ctx, { run, sessionId: prepared.sessionId, policySha: prepared.policySha, answersRead: prepared.answersRead, isRitualOff: sandbox.isRitualOff });
      if ("blockedBy" in started) return { entry: skipped(slug, resume === undefined ? "open-run" : "not-resumable", `run ${started.blockedBy}`), isDiscarded: true };
      if (ctx.options.followUp !== undefined) ackParent(ctx, ctx.options.followUp, started.run);
      ctx.options.onStarted?.(started.run);
      return { entry: await launchRun(ctx, { ...target, run: started.run }, prepared, sandbox) };
    });
    if ("boxBroken" in sandboxed) {
      // No run started. The run dir keeps only run.log, which says why.
      if (resume === undefined) discardButLog(prepared.files.dir);
      return skipped(slug, "box-broken", sandboxed.boxBroken);
    }
    if ("busy" in sandboxed) {
      // Another launch holds the work dir's box lock: a held lease, quiet, and the next sweep tries again.
      discard(prepared.files);
      return skipped(slug, "lease-held", sandboxed.busy);
    }
    if (sandboxed.ran.isDiscarded === true) discard(prepared.files);
    // 0.155.0: outside the box, after its plants check, darius commits what the order run changed.
    else if (target.order !== undefined) commitAfterRun(ctx, target.order, sandboxed.ran.entry);
    // 0.150.0: a block's notice, now that the box lock is released.
    if (ctx.isNoticePending === true) {
      ctx.isNoticePending = false;
      const warning = await sendBlockNotice(ctx.project);
      if (warning !== undefined) sandboxed.ran.entry.warnings = [...(sandboxed.ran.entry.warnings ?? []), warning];
    }
    return sandboxed.ran.entry;
  } finally {
    await lease.handle.release();
  }
}

/**
 * Commits what a run of an order changed on the order's branch (0.155.0,
 * src/runner/order-git.ts) and records `order.committed`. No commit when the
 * run changed nothing, or when the box's check after the run could not settle
 * what the run made in the worktree (the work dir is tainted then). A commit
 * that fails is a warning: the run's own lines are written.
 */
function commitAfterRun(ctx: ProjectContext, order: OrderTarget, entry: RitualEntry): void {
  const { run } = entry;
  if (run === undefined) return;
  const id = order.view.order;
  entry.order = id;
  const warn = (text: string): void => {
    entry.warnings = [...(entry.warnings ?? []), text];
  };
  const unsettled = readLedger(ctx.project).some((line) => line.type === RUN_BOX_BLOCKED && line.run === run && line.unresolved === true);
  if (unsettled) {
    warn(`order ${id}: no commit: the box check after the run could not settle what the run made in ${order.root}; look at the worktree before you commit by hand`);
    return;
  }
  try {
    const commit = commitOrderRun({ cwd: order.root, order: id, run, title: order.view.title });
    if (commit === undefined) return;
    appendLine(ctx.project, { who: ctx.options.who, type: ORDER_COMMITTED, order: id, run, sha: commit.sha, files: commit.files });
    entry.commit = commit.sha;
  } catch (cause) {
    warn(`order ${id}: cannot commit the run's changes: ${errorMessage(cause)}`);
  }
}

/** What the run's sandbox needs: the run, its work dir and mode, the surface, the marker's box keys, the harness and env_pass. */
function sandboxRequest(ctx: ProjectContext, target: RunTarget, prepared: PreparedRun): SandboxRequest {
  const { harness, profile } = target.resolution;
  const request: SandboxRequest = {
    run: { id: target.run, dir: prepared.files.dir, policy: prepared.files.policy, project: ctx.project.name, who: `${harness.id}:${target.run}` },
    workDir: target.cwd,
    isReport: target.doc.header.policy.mode === "report",
    hasTty: target.surface.surface !== "headless",
    ritual: target.box,
    harness,
    envPass: profile.envPass ?? [],
    login: boxLogin(target.login),
    // A dead runner's check in another project's work dir is in that run's run.log and the taint; only this project's ledger is open here.
    onPlants: (check, owner) => {
      if (owner.project === ctx.project.name) recordPlants(ctx, owner.run, check);
    },
  };
  // hc runs the argv with no shell to fill in the tab's TERM.
  if (target.surface.surface === "hc") request.term = HC_TERM;
  return request;
}


/**
 * Records the post-run check on the run (`run show` prints it). A run that
 * never started (no line carries its id) gets none: its run.log says it.
 */
function recordPlants(ctx: ProjectContext, run: string, check: PlantCheck): void {
  ctx.project.withLock(() => {
    const { item } = viewRun(readLedger(ctx.project), run);
    if (item === undefined) return;
    const line: LedgerLineInput = { who: ctx.options.who, type: RUN_BOX_BLOCKED, item, run, blocked: check.blocked };
    if (check.isUnfinished) line.unfinished = true;
    // The work dir is tainted on this host now (src/core/box-taint.ts); the alert says so.
    if (check.unresolved.length > 0) {
      line.unresolved = true;
      line.reasons = check.unresolved;
    }
    appendLine(ctx.project, line);
  });
}

/** The box keys of the marker's ritual, only those; none without a marker. */
function boxKeys(ritual: RepoRitual | undefined): RitualBoxKeys {
  const keys: RitualBoxKeys = {};
  if (ritual === undefined) return keys;
  if (ritual.net !== undefined) keys.net = ritual.net;
  if (ritual.reach !== undefined) keys.reach = ritual.reach;
  if (ritual.writable !== undefined) keys.writable = ritual.writable;
  if (ritual.sshAgent !== undefined) keys.sshAgent = ritual.sshAgent;
  if (ritual.tools !== undefined) keys.tools = ritual.tools;
  if (ritual.sandbox !== undefined) keys.sandbox = ritual.sandbox;
  return keys;
}

/** Adds the batch's `_global` alerts, each key once: every ritual of a key at 80 percent asks for the same one. */
function queueAlerts(ctx: ProjectContext, alerts: readonly Alert[]): void {
  const { report } = ctx.batch;
  for (const alert of alerts) {
    if ((report.alerts ?? []).some((queued) => queued.key === alert.key)) continue;
    report.alerts = [...(report.alerts ?? []), alert];
  }
}

/** Removes a run dir's files but run.log: a run that never started keeps only the line that says why. */
function discardButLog(dir: string): void {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (name !== "run.log") rmSync(join(dir, name), { recursive: true, force: true });
  }
}

/**
 * The behind check of checkout `dir` (src/core/checkout-behind.ts), run at
 * most once per checkout per batch: the first due ritual there asks, the
 * others reuse it. It never throws and never blocks.
 */
async function behindOf(ctx: ProjectContext, dir: string): Promise<BehindCheck> {
  const known = ctx.batch.behind.get(dir);
  const check = known ?? (await checkBehind(dir));
  ctx.batch.behind.set(dir, check);
  ctx.behind = { checkout: dir, check };
  return check;
}

/**
 * The order a run works on (0.155.0): the one `darius order work` names, or
 * the order of the held run a resume goes on with. Without one, the
 * `[orders]` ritual does not run (`order-only`): it is in mode act, and out of
 * a worktree it would edit the checkout. A missing order, a closed one, or a
 * worktree that is gone is a skip too.
 */
function orderTargetOf(
  ctx: ProjectContext,
  ledger: readonly LedgerLine[],
  at: { slug: string; marker: Marker | null | undefined; from: string },
): { order?: OrderTarget } | { skip: RitualEntry } {
  const { slug } = at;
  const option = ctx.options.order;
  const resumed = ctx.options.resume === undefined ? undefined : ledger.find((line) => line.type === "run.started" && line.run === ctx.options.resume?.run);
  const id = option?.id ?? (isJsonText(resumed?.order) ? resumed.order : undefined);
  if (id === undefined) {
    if (at.marker?.orders?.ritual !== slug) return {};
    return { skip: skipped(slug, "order-only", `ritual ${slug} is the [orders] ritual of ${ctx.project.name}; it runs only for an order, in the order's worktree: darius order add --project ${ctx.project.name} "<task>"`) };
  }
  const view = orderView(ctx.project, ledger, id);
  if (view === undefined) return { skip: skipped(slug, "error", `no order ${id} in ${ctx.project.name}`) };
  if (view.ritual !== slug) return { skip: skipped(slug, "error", `order ${id} runs ritual ${view.ritual}, not ${slug}`) };
  if (view.state === "closed") return { skip: skipped(slug, "not-active", `order ${id} is closed`) };
  if (at.from === "store") return { skip: skipped(slug, "no-workdir", `an order runs in a worktree of a checkout of ${ctx.project.name}, and none is linked on this host`) };
  const cwd = option?.cwd ?? view.worktree;
  if (cwd === "" || !existsSync(cwd)) return { skip: skipped(slug, "no-workdir", `the worktree of order ${id} is not on this host (${cwd === "" ? "no path" : cwd})`) };
  const text = option?.text ?? pendingTurns(ctx.project, ledger, id).map((turn) => turn.text).join("\n\n");
  const order: OrderTarget = { view, root: realpathSync(cwd), text };
  if (option?.sessionId !== undefined) order.sessionId = option.sessionId;
  return { order };
}

/** Reads this host's Claude plan login once per batch. Non-claude harnesses return unknown. */
function batchPlanLogin(ctx: ProjectContext, harness: HarnessAdapter): PlanLogin {
  if (harness.id !== "claude") return PLAN_LOGIN_UNKNOWN;
  ctx.batch.planLogin ??= readPlanLogin({ bin: harnessBin(ctx, harness) });
  return ctx.batch.planLogin;
}

/** What `launchDecidedRitual` needs after `decideLogin` succeeds. */
interface ResolvedLaunch {
  slug: string;
  doc: Document<Ritual>;
  runDir: string;
  where: { dir: string; from: string };
  order?: OrderTarget | undefined;
  repoRitual?: RepoRitual | undefined;
  timeoutMs: number;
  isByHand: boolean;
  resolution: Resolution;
  decided: Extract<LoginDecision, { ok: true }>;
  warnings: string[];
}

/** Resolves surface, watch, gates and starts one ritual with the decided login. */
async function launchDecidedRitual(ctx: ProjectContext, input: ResolvedLaunch): Promise<RitualEntry> {
  const { slug, doc, runDir, where, order, repoRitual, timeoutMs, isByHand, resolution, decided } = input;
  const { followUp } = ctx.options;
  const { login } = decided;
  const warnings = [...input.warnings];
  if (login.kind === "plan" && login.warning !== undefined) warnings.push(login.warning);
  const chosen = followUp === undefined ? await chooseSurface(resolution.profile, login) : await followUpSurface(followUp, doc.header, resolution.profile, login);
  if ("refused" in chosen) return skipped(slug, "not-followable", chosen.refused);
  const surface = chosen;
  // 0.148.0: a viewer in hc, for a run that is headless once the surface is settled; the other surfaces ignore it.
  const watchChoice = chooseWatch({ watch: resolution.profile.watch, project: ctx.project.name, defaults: readWatchDefaults() });
  const watch = decideWatch(watchChoice, surface.surface);
  // `sandbox = "off"` in the marker: this ritual runs unboxed, so the box check does not gate it.
  const boxed: BoxReadiness = repoRitual?.sandbox === "off" ? { ready: true } : await boxGate(ctx);
  if (!boxed.ready) return skipped(slug, "box-broken", boxed.detail);
  const ready = await readiness(ctx, resolution.harness, login);
  if (!ready.ready) return skipped(slug, ready.isBoxBroken === true ? "box-broken" : "harness-unchecked", ready.detail);
  if (ctx.options.isDryRun) {
    const pending = [boxed.pending, ready.pending].filter((note) => note !== undefined);
    const dryWarnings = [...warnings, ...pending];
    const entry: RitualEntry = { ...launchFacts(resolution, surface, dryWarnings), ...loginFacts(decided, resolution.profile.maxUsd), watch: watch.value, watchFrom: watch.from, slug, action: "would-start" };
    if (followUp !== undefined) {
      entry.followUpOf = followUp.parent;
      entry.detail = followUpDetail(surface.surface, where.dir);
    }
    return entry;
  }
  // Last, so the fetch runs only for a run that would start now (0.126.0).
  if (!isByHand && where.from !== "store") {
    const line = behindLine(ctx.project.name, await behindOf(ctx, where.dir));
    if (line !== null && ctx.cfg?.run.behind === "refuse") return skipped(slug, "checkout-behind", `${line}: pull it, or set [run] behind = "warn"`);
  }
  const proven = withSubagentProof(doc, ready, resolution.harness);
  if (proven === null) {
    const retry = `darius harness check ${resolution.harness.id}`;
    return skipped(slug, "subagents-unproven", `an act ritual with subagents needs the gate check of ${resolution.harness.id} ${ready.version} to prove them on this host; run ${retry}`);
  }
  const target: Omit<RunTarget, "run"> = { doc: proven.doc, cwd: runDir, resolution, surface, warnings: [...warnings, ...proven.warnings], timeoutMs, box: boxKeys(repoRitual), login, loginFrom: decided.from, passedOver: decided.passedOver, watch, collie: isCollieOn(ctx.host) };
  if (order !== undefined) target.order = order;
  return await runRitual(ctx, target);
}

async function handleRitual(ctx: ProjectContext, slug: string): Promise<RitualEntry | null> {
  const stored = ctx.project.readItem<Ritual>("ritual", slug);
  if (stored === null) return null;
  const ledger = readLedger(ctx.project);
  const { now, resume, followUp } = ctx.options;
  // A follow-up may also use the policy's follow_up_may (0.69.0): its tools check, prompt and policy.json see it.
  const doc = followUp === undefined ? stored : followUpRitual(stored);
  const isByHand = now !== undefined || resume !== undefined || followUp !== undefined;
  if (!isByHand && !isCandidate(doc, ledger, ctx.now)) return null;
  const blocked = blocker(doc, ledger, { now: ctx.now, today: ctx.today, host: ctx.host, isNow: isByHand, resuming: resume?.run }) ?? (followUp === undefined ? undefined : followUpBlocker(doc));
  if (blocked !== undefined) return blocked;
  const repoSkip = repoBlocker(ctx, doc, isByHand);
  if (repoSkip !== undefined) return repoSkip;
  try {
    const where = projectWorkdir(ctx.project, ledger);
    if ("missing" in where) return skipped(slug, "no-workdir", where.detail);
    const ordered = orderTargetOf(ctx, ledger, { slug, marker: where.marker, from: where.from });
    if ("skip" in ordered) return ordered.skip;
    const { order } = ordered;
    // 0.155.0: a run of an order works in the order's worktree, never in the checkout.
    const runDir = order?.root ?? where.dir;
    // 0.126.0: an outdated host's lines cannot sync, so the timer does not run there. A person may.
    if (ctx.outdated !== undefined && !isByHand) return skipped(slug, "darius-outdated", ctx.outdated);
    const { skill } = doc.header;
    const skillCheck = skill === undefined || where.from === "store" ? { warnings: [] } : skillPreflight(slug, skill, { dir: runDir, isByHand });
    if ("skip" in skillCheck) return skillCheck.skip;
    const repoRitual = where.marker?.rituals.find((ritual) => ritual.slug === slug);
    const timeoutMs = repoRitual?.timeoutMs ?? ctx.options.timeoutMs;
    const outdatedWarnings = ctx.outdated === undefined ? [] : [`${ctx.outdated}; this run's lines stay on this host until it syncs again`];
    const markerWarnings = [...dirtyWarnings(ctx, isByHand), ...skillCheck.warnings, ...outdatedWarnings];
    if (followUp !== undefined && where.from === "store") {
      return skipped(slug, "no-workdir", `a follow-up runs in a checkout of ${ctx.project.name}, and none is linked on this host: run darius link inside one`);
    }
    const { mode, may } = doc.header.policy;
    const missing = missingTools(may, process.env.PATH ?? "", runDir);
    if (missing.length > 0) {
      return skipped(slug, "tool-missing", `${missing.join(", ")} not on the runner PATH; add the dir, then darius setup --systemd`);
    }
    if (isAboveCap(mode, where.marker)) {
      const cap = `max_mode = "${where.marker?.maxMode ?? "?"}" in ${where.marker?.file ?? "?"}`;
      return skipped(slug, "policy-capped", `mode ${mode} is above ${cap}`);
    }
    let resolution: Resolution;
    try {
      // A follow-up uses `[defaults] follow_up` of the checkout when set, else the ritual's profile.
      const named = followUp === undefined ? now?.profile : where.marker?.defaultFollowUp;
      const policy = named === undefined ? doc.header.policy : { ...doc.header.policy, profile: named };
      resolution = resolveProfile({ policy, repo: repoProfiles(where.marker), global: globalProfile(ctx) });
    } catch (cause) {
      return skipped(slug, "profile-invalid", errorMessage(cause));
    }
    if (followUp !== undefined && resolution.profile.permissions !== "skip") {
      const name = resolution.profile.name ?? "built-in";
      return skipped(slug, "not-followable", `profile ${name} has permissions gated, and its allowlist would refuse the granted lines; name a profile with permissions = "skip" in [defaults] follow_up of .darius.toml`);
    }
    // 0.146.0: the login is decided before anything that can cost a model call, the gate check included.
    const planLogin = (): PlanLogin => batchPlanLogin(ctx, resolution.harness);
    const decided = await decideLogin({ login: resolution.profile.login, maxUsd: resolution.profile.maxUsd, project: ctx.project.name, now: ctx.now, offered: resolution.harness.logins, planLogin });
    // 0.146.2: the decision only reads. A dry run shows it and never settles it, so it writes no line.
    if (!ctx.options.isDryRun) settleLogin(decided, { now: ctx.now, who: ctx.options.who });
    queueAlerts(ctx, decided.alerts);
    if (!decided.ok) return skipped(slug, decided.reason, decided.detail);
    const baseLaunch = { slug, doc, runDir, where, order, repoRitual, timeoutMs, isByHand, resolution };
    const first = await launchDecidedRitual(ctx, { ...baseLaunch, decided, warnings: markerWarnings });
    // When a plan login fails authentication at runtime (expired OAuth session) and the login order names another
    // source (such as key), the failure blocked plan on this host; retry once with the next login in the order.
    const canFallback =
      !ctx.options.isDryRun &&
      resume === undefined &&
      first.action === "started" &&
      first.end === "failed" &&
      first.runReason === "auth-failed" &&
      decided.login.kind === "plan" &&
      decided.order !== null &&
      decided.order.some((source) => source !== "plan");
    if (!canFallback) return first;
    const nowAt = clockNow(ctx);
    const fallback = await decideLogin({ login: resolution.profile.login, maxUsd: resolution.profile.maxUsd, project: ctx.project.name, now: nowAt, offered: resolution.harness.logins, planLogin });
    settleLogin(fallback, { now: nowAt, who: ctx.options.who });
    queueAlerts(ctx, fallback.alerts);
    if (!fallback.ok || fallback.login.kind === decided.login.kind) return first;
    const note = `login-fallback: plan login failed authentication (run ${first.run ?? "?"}); fell back to ${fallback.login.kind}`;
    return await launchDecidedRitual(ctx, { ...baseLaunch, decided: fallback, warnings: [...markerWarnings, note] });
  } catch (cause) {
    return skipped(slug, "error", errorMessage(cause));
  }
}

// --- projects -------------------------------------------------------------------------

/**
 * The sync words after which reconcile writes nothing (0.129.0): the pull did
 * not run, so another host's newest `ritual.defined` lines may be missing.
 * "lease-held" is not one: the chunks are pulled before the lease is tried
 * (src/core/sync.ts, runFull). "no-remote" has no other host to miss.
 */
const HELD_SYNCS: ReadonlyMap<string, string> = new Map([
  ["offline", "the bucket is unreachable"],
  ["darius-outdated", "this darius is too old to sync with the bucket"],
  ["mirror-partial", "the mirrored copy here has not finished its first pull"],
]);

/**
 * Reads the checkout's marker for this batch and mirrors a v3 marker into
 * the store before any ritual is judged (section 4.1). A dry run classifies
 * the same way and writes nothing. A store error is the project's error line.
 */
function reconcileStep(ctx: ProjectContext, entry: ProjectEntry): void {
  const checkout = checkoutDir(ctx.project, readLedger(ctx.project));
  if (checkout === undefined) return;
  const repo: RepoState = { checkout, dirty: false, named: new Set() };
  const held = HELD_SYNCS.get(ctx.syncBefore ?? "");
  // A held reconcile classifies as a dry run: the store keeps what it has, and nothing is retired.
  const result = reconcileProject(ctx.project, checkout, ctx.host, ctx.now, { dryRun: ctx.options.isDryRun || held !== undefined });
  if (held !== undefined) {
    repo.isHeld = true;
    entry.reconcile = "held";
    entry.warnings = [`reconcile skipped: ${held}, so another host's newer marker cannot be ruled out`];
  }
  repo.dirty = result.dirty;
  if (!result.ok) repo.error = result.error ?? `${checkout}: ${MARKER_FILE} does not parse`;
  else {
    repo.version = result.marker === "v3" ? 3 : 2;
    // A held dirty marker: the rituals it would update are still in the store, at the committed definition.
    repo.named = new Set([...result.adopted, ...result.updated, ...result.unchanged, ...(result.held?.updated ?? [])]);
  }
  if (result.kept !== undefined) repo.kept = new Set(result.kept);
  if (result.held !== undefined) {
    repo.isDirtyHeld = true;
    const { line, adopted, updated, retired } = result.held;
    entry.markerHeld = { checkout, line, adopted, updated, retired };
  }
  if (result.stale !== undefined) {
    const { relation, host, commit, line } = result.stale;
    repo.stale = line;
    entry.stale = { checkout, relation, host, commit, line };
  }
  if (result.warnings.length > 0) entry.warnings = [...(entry.warnings ?? []), ...result.warnings];
  ctx.repo = repo;
}

async function runProject(ctx: ProjectContext, cfg: Config | null): Promise<ProjectEntry> {
  const remote = { s3: ctx.s3, cfg };
  const entry: ProjectEntry = { project: ctx.project.name, syncBefore: "skipped", syncAfter: "skipped", rituals: [] };
  if (!ctx.options.isDryRun) {
    const synced = await syncStep(ctx.project, remote);
    entry.syncBefore = synced.word;
    ctx.syncBefore = synced.word;
    if (synced.outdated !== undefined) ctx.outdated = synced.outdated;
    await closeFinishedAttended(ctx.project);
  }
  reconcileStep(ctx, entry);
  const slugs = ctx.project.listItems("ritual").filter((slug) => ctx.options.only === undefined || slug === ctx.options.only);
  for (const slug of slugs) {
    const ritual = await handleRitual(ctx, slug);
    if (ritual !== null) entry.rituals.push(ritual);
  }
  // A ritual that ran just now has a newer run: its older tab can go (0.52.0).
  if (!ctx.options.isDryRun) await closeFinishedAttended(ctx.project);
  recordBehind(ctx, entry);
  const didStart = entry.rituals.some((ritual) => ritual.action === "started");
  if (didStart) entry.syncAfter = (await syncStep(ctx.project, remote)).word;
  return entry;
}

/** Puts this batch's behind check on the project entry and in `behind.json` for `darius doctor`. A write failure is a warning. */
function recordBehind(ctx: ProjectContext, entry: ProjectEntry): void {
  if (ctx.behind === undefined) return;
  const { checkout, check } = ctx.behind;
  entry.behind = check.state === "checked" ? { checkout, upstream: check.upstream, commits: check.behind, ahead: check.ahead } : { checkout, unchecked: check.reason };
  try {
    writeBehindRecord(ctx.project, { at: ctx.now.toISOString(), checkout, check });
  } catch (cause) {
    entry.warnings = [...(entry.warnings ?? []), `cannot record the behind check: ${errorMessage(cause)}`];
  }
}

/** Runs every due ritual in the selected projects and returns the batch report (not yet delivered). */
export async function runDue(options: RunDueOptions): Promise<{ report: BatchReport; cfg: Config | null }> {
  const cfg = options.inject === undefined ? loadConfigIfPresent() : options.inject.cfg;
  const s3 = options.inject === undefined ? remoteClient(cfg) : options.inject.s3;
  const host = hostId();
  const now = options.clock ?? new Date();
  const today = localToday(now);
  const report: BatchReport = { ok: true, date: today, host, dryRun: options.isDryRun, projects: [], errors: [] };
  const global = await openGlobal({ s3, cfg }, options.isDryRun, report);
  const names = options.projects.length > 0 ? options.projects : listProjects();
  const batch = { readiness: new Map<string, Readiness>(), behind: new Map<string, BehindCheck>(), report };
  for (const name of names) {
    try {
      const project = openProject(name);
      const ctx: ProjectContext = { project, s3, cfg, global, host, now, today, options, batch };
      report.projects.push(await runProject(ctx, cfg));
    } catch (cause) {
      report.errors.push({ project: name, error: errorMessage(cause) });
    }
  }
  report.ok = report.errors.length === 0 && !hasFailure(report);
  return { report, cfg };
}

function listRuns(project: Project): string[] {
  const dir = join(project.root, "runs");
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** Closes the herdr tabs and removes the hc terminals of the project's finished runs that are due. */
async function closeFinishedAttended(project: Project): Promise<void> {
  const runsDir = join(project.root, "runs");
  const runs = tabRuns(project);
  await closeFinishedTabs(runsDir, runs);
  await closeFinishedTerminals(runsDir, runs);
  await closeFinishedWatchTerminals(runsDir, runs);
}

/** Where a follow-up's dry run says it would start. */
function followUpDetail(surface: SurfaceId, dir: string): string {
  if (surface === "herdr") return `a herdr tab in workspace ${RUNS_WORKSPACE}, cwd ${dir}`;
  if (surface === "hc") return `an hc terminal, cwd ${dir}`;
  return `headless, cwd ${dir}`;
}

/** Every run of the ledger and every run dir here, with what closeFinishedTabs needs. A run the ledger does not know counts as closed and old. */
function tabRuns(project: Project): TabRun[] {
  const ledger = readLedger(project);
  const ids = new Set([...listRuns(project), ...ledger.flatMap((line) => (line.type === "run.started" && isJsonText(line.run) ? [line.run] : []))]);
  return [...ids].map((run): TabRun => {
    const view = viewRun(ledger, run);
    const started = ledger.find((line) => line.run === run && line.type === "run.started");
    const tab: TabRun = { run, item: view.item ?? "", phase: view.phase ?? "closed", startedAt: started?.at ?? "" };
    if (view.completedAt !== undefined) tab.endedAt = view.completedAt;
    return tab;
  });
}


/**
 * The store-wide profiles. With a remote, `_global` is created when missing
 * and synced first, so a new profile reaches this host before its rituals
 * run. Without one it is used when it exists.
 */
async function openGlobal(
  remote: { s3: S3 | null; cfg: Config | null },
  isDryRun: boolean,
  report: BatchReport,
): Promise<Project | null> {
  try {
    if (remote.s3 !== null && !isDryRun) {
      const global = openProject(GLOBAL_PROJECT, { create: true });
      report.globalSync = (await syncStep(global, remote)).word;
      return global;
    }
    return existsSync(projectDir(GLOBAL_PROJECT)) ? openProject(GLOBAL_PROJECT) : null;
  } catch (cause) {
    report.errors.push({ project: GLOBAL_PROJECT, error: errorMessage(cause) });
    return null;
  }
}

/** A store-wide profile by name, read from `_global`. */
function globalProfile(ctx: ProjectContext): (name: string) => ProfileFields | undefined {
  return (name) => ctx.global?.readItem<Profile>("profile", name)?.header;
}

/** A marker's profile tables, in the shape resolution reads. */
function repoProfiles(marker: Marker | null): RepoProfiles | null {
  if (marker === null) return null;
  const repo: RepoProfiles = { profiles: marker.profiles, file: marker.file };
  if (marker.defaultRitual !== undefined) repo.defaultRitual = marker.defaultRitual;
  return repo;
}

function hasFailure(report: BatchReport): boolean {
  return report.projects.some((project) =>
    project.rituals.some((ritual) => ritual.end === "failed" || FAILING_SKIPS.has(ritual.reason ?? "")),
  );
}
