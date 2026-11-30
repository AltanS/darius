/**
 * The contract between `darius serve` and the web app in `web/`
 * (docs/concept.md, "Web status page"). The web app is a React Router
 * framework-mode app. Its server build is bundled with everything it needs
 * and committed under `web/build/`, and `darius serve` imports it and calls
 * its handler with a `WebContext`. The loaders read darius ONLY through that
 * context: the data code stays in `src/`, the web bundle holds the pages.
 *
 * This file is type-only on the web side (`import type`), so nothing from
 * `src/` is bundled into the app. Keep it free of runtime imports.
 */

import type { InboxItem } from "../core/inbox.ts";

// --- markdown ------------------------------------------------------------------------------

/**
 * Findings and ritual instructions are written by a model or a person, so
 * they are untrusted text. darius parses them into blocks; the app renders
 * blocks as React elements, never as HTML. No links and no images exist in
 * this model on purpose: a link target is the one value a model could use to
 * put a `javascript:` URL on the page.
 */
export interface MdSpan {
  kind: "text" | "code" | "bold" | "italic";
  text: string;
}

/** One line of inline content. */
export type MdLine = MdSpan[];

export interface MdHeading {
  kind: "heading";
  /** 1 to 6, as written. The app maps it to its own heading sizes. */
  level: number;
  content: MdLine;
}

export interface MdParagraph {
  kind: "paragraph";
  /** Source lines, shown with a line break between them. */
  lines: MdLine[];
}

/**
 * A checklist box, as the tracker writes it: `[x]` done, `[ ]` open, `[~]`
 * in progress, `[!]` blocked, `[-]` skipped.
 */
export type MdCheck = "done" | "open" | "doing" | "blocked" | "skipped";

export interface MdList {
  kind: "list";
  ordered: boolean;
  /** The number of the first item; 1 for a bullet list. */
  start: number;
  items: MdLine[];
  /** Per item, its checklist box, or null for a plain item. Absent when no item has one (0.42.0). */
  checks?: Array<MdCheck | null>;
  /** Per item, true when it is indented under the item before it. Absent when none is (0.42.0). */
  nested?: boolean[];
}

export interface MdTable {
  kind: "table";
  head: MdLine[];
  rows: MdLine[][];
}

export interface MdCode {
  kind: "code";
  text: string;
}

export type MdBlock = MdHeading | MdParagraph | MdList | MdTable | MdCode;

// --- status --------------------------------------------------------------------------------

/** A person saw a failed or abandoned run (`darius run ack`). Display only: the timer still does not retry it today. */
export interface Acknowledgement {
  at: string;
  who: string;
  note: string | null;
}

export interface RitualRow {
  slug: string;
  title: string;
  lifecycle: string;
  mode: string;
  cadence: string | null;
  nextDue: string | null;
  isDue: boolean;
  overdueDays: number;
  skill: string | null;
  profile: string | null;
  /** The one host whose runner starts this ritual; null when any host may. */
  host: string | null;
  lastCompleted: string | null;
  heldRun: string | null;
  openRun: string | null;
  /** The latest run failed or was abandoned today, so the timer does not start the ritual again today. */
  failedToday: { run: string; acknowledged: Acknowledgement | null } | null;
  /**
   * `repo`: defined in `.darius.toml` (marker v3), so git owns the definition.
   * `unmanaged`: a store ritual that a v3 marker on this host does not name.
   * Null: a store ritual (v2 project). Same facts as `darius ritual list --json`.
   */
  source: "repo" | "unmanaged" | null;
  /** The commit, host and instant of the last reconcile; null unless `source` is `repo` (and the commit, when the checkout is not in git). */
  defCommit: string | null;
  defHost: string | null;
  defAt: string | null;
  /** `.darius.toml` had uncommitted changes at the last reconcile. */
  defDirty: boolean;
  /** The mirrored schedule: `HH:MM` and an IANA zone; null for a store ritual. */
  at: string | null;
  zone: string | null;
  /** The skill's input from the marker (`args`); null when none is set. */
  args: string | null;
  /** The per-run budget as written (`30m`); null when none is set. */
  timeout: string | null;
  /** The instant the next occurrence is due (ISO); null for a retired ritual. */
  nextDueAt: string | null;
  /** The warnings of `darius ritual list`: a stale mirror, a retired slug named again. */
  warnings: string[];
  /** Three equal failures stopped the ritual on this host (0.150.0): the reason word of the three runs, and since when (ISO). Null when it is not blocked here. */
  blocked: { reason: string; since: string } | null;
}

// --- run results (0.22.0) ------------------------------------------------------------------

/**
 * A run's result block (src/core/result.ts): what the model handed in with
 * its findings, checked by darius. Every text is untrusted plain text: the
 * app renders it as text, never as markdown, HTML or a link. `status` only
 * goes up: darius makes it `attention` when there is a question, an open
 * high or critical item, or an item not verified.
 */
export type ResultStatus = "ok" | "attention" | "failed";
export type ResultSeverity = "critical" | "high" | "medium" | "low" | "info";
/** `open`, `needs-decision` and `needs-code` wait for someone; `not-verified` could not be settled; `fixed` is done. */
export type ResultItemState = "open" | "fixed" | "needs-decision" | "needs-code" | "not-verified";

export interface ResultMetric {
  label: string;
  value: number | string;
  unit?: string;
  tone?: "ok" | "warn" | "bad";
}

export interface ResultItem {
  /** True when the item lights a candle (0.112.0): the run page marks it and links to the candle. Absent otherwise. */
  candle?: true;
  /** A stable id across runs of the ritual (0.62.0, "Findings"). Plain text. */
  key?: string;
  title: string;
  severity: ResultSeverity;
  state: ResultItemState;
  /** What the items group under, for example a market. */
  group?: string;
  /** What the item is about, for example a post. Text, never a link. */
  target?: string;
  detail?: string;
  /** The change a needs-decision item proposes (0.69.0). Plain text with newlines, shown as text. */
  proposal?: ResultProposal;
}

/** The exact change a needs-decision item proposes (0.69.0); the operator approves it by the item's key. */
export interface ResultProposal {
  current?: string;
  proposed: string;
  why?: string;
  effect?: string;
}

// --- findings (0.62.0) ---------------------------------------------------------------------

/** What a finding is now: `needs-you` and `open` wait, `closed` is the operator's, `fixed` is done (src/core/finding-index.ts). */
export type FindingStatus = "needs-you" | "open" | "fixed" | "closed";

export interface FindingSeen {
  run: string;
  at: string;
}

/**
 * What a history step is (0.96.0). `closed` and `reopened` are the operator's
 * lines, with `who` and a `note` when given. A `reopened` step with a run and
 * no `who` is a report at a higher severity that ended a close. `reset` opens
 * the history of a finding first reported after a reset.
 */
export type FindingStepKind = "report" | "closed" | "reopened" | "reset";

export interface FindingStep {
  /** The run that reported it; "" for an event the operator wrote. */
  run: string;
  at: string;
  state: ResultItemState;
  severity: ResultSeverity;
  kind: FindingStepKind;
  /** Who closed, reopened or reset (an event the operator wrote). Plain text. */
  who?: string;
  note?: string;
}

// --- candles (0.111.0) ----------------------------------------------------------------------

export type CandleRowStatus = "lit" | "answered" | "accepted" | "out";

export type CandleStepKind = "lit" | "report" | "raised" | "answered" | "accepted" | "blown-out" | "relit" | "out";

export interface CandleSeen {
  at: string;
  line: string;
  run?: string;
}

export interface CandleStep {
  at: string;
  kind: CandleStepKind;
  severity: ResultSeverity;
  line: string;
  run?: string;
  who?: string;
  note?: string;
}

/** What the operator needs to decide a candle (0.137.0): the `decision` a run reported. Every text is one line of untrusted plain text. */
export interface CandleDecisionRow {
  what: string;
  impact: string;
  done: string;
  options: { choice: string; effect: string }[];
  recommend: string;
}

/**
 * One candle, as `darius candle list --json` gives it, with the project it
 * belongs to. Every text is untrusted plain text: anyone who lights a candle
 * writes it. The app draws it as text, never as HTML.
 */
export interface CandleRow {
  project: string;
  key: string;
  title: string;
  severity: ResultSeverity;
  target?: string;
  status: CandleRowStatus;
  /** The ritual and the run of the newest report, when a run made it. */
  ritual?: string;
  run?: string;
  /** Plain text: `ritual:<slug>`, `vigil:<slug>`, or what the source said, such as `ci:nightly`. */
  source: string;
  firstSeen: CandleSeen;
  lastSeen: CandleSeen;
  reports: number;
  /** A report came in since the candle was closed, at the same or a lower severity. */
  stillReported: boolean;
  bodySha?: string;
  /** The `detail` of the item a run reported (0.137.0); plain text, lines kept. Absent when the report had none. */
  detail?: string;
  /** The `decision` of the item a run reported (0.137.0). Absent when the report had none. */
  decision?: CandleDecisionRow;
  /** The channels the report named; an empty list means the app only. Absent for a report from a run. */
  deliver?: string[];
  /** Each only while it is in force. */
  answered?: { at: string; who: string; note: string; severity: ResultSeverity; followUpRun?: string };
  accepted?: { at: string; who: string; severity: ResultSeverity; note?: string };
  blownOut?: { at: string; who: string; note?: string };
  history: CandleStep[];
}

/** How one channel took the newest notice of a candle (0.112.0): `sent`, `failed` (it will try again, or has given up), or `waiting` (nothing recorded yet). */
export interface CandleDelivery {
  channel: "push" | "email";
  state: "sent" | "failed" | "waiting";
  /** The host that sent it or failed; absent while waiting. */
  host?: string;
  /** When it was sent, or when it failed last. */
  at?: string;
  /** How many times it failed. */
  tries: number;
  /** Why it failed last: the ledger's own sentence, scrubbed. Absent unless failed. */
  reason?: string;
}

/**
 * One candle with its body text; `body` is null with no body, or a blob not on this host yet.
 * `blocks` is the same body parsed (0.112.0), so the page draws it as the run page draws findings.
 * `delivery` is the state of each channel the newest notice named; empty when the candle is app only.
 */
export interface CandleDetail {
  row: CandleRow;
  body: string | null;
  blocks: MdBlock[] | null;
  delivery: CandleDelivery[];
}

export interface CandleCounts {
  lit: number;
}

/** One finding of a ritual, as `darius finding list --json` gives it, with the project it belongs to. Every text is untrusted plain text. */
export interface FindingRow {
  project: string;
  /** The ritual slug. */
  ritual: string;
  key: string;
  /** True when darius made the key: the run gave none. */
  auto: boolean;
  title: string;
  severity: ResultSeverity;
  state: ResultItemState;
  group?: string;
  target?: string;
  detail?: string;
  firstSeen: FindingSeen;
  lastSeen: FindingSeen;
  /** The results that reported it. */
  runs: number;
  /** Oldest first: the newest 10 reports and every event from the oldest of them on. */
  history: FindingStep[];
  stale: boolean;
  reopened: boolean;
  /** Only while the close is in force. */
  closed?: { at: string; who: string; note?: string; severity: ResultSeverity };
  status: FindingStatus;
}

/** The counts the dashboard shows for a project. */
export interface FindingCounts {
  /** Findings with the status `needs-you`. */
  needsYou: number;
  /** `needs-you` plus `open`. */
  open: number;
}

export interface ResultQuestion {
  text: string;
  recommendation?: string;
  /** The exact command lines a yes would run (0.46.0). Text, shown as written. */
  commands?: string[];
}

export interface ResultAction {
  text: string;
  state: "done" | "failed" | "skipped";
  target?: string;
}

export interface RunResult {
  v: 1;
  status: ResultStatus;
  summary: string;
  metrics: ResultMetric[];
  items: ResultItem[];
  questions: ResultQuestion[];
  actions: ResultAction[];
  /** A note of at most 200 characters for the next run of the ritual (0.26.0); absent when the run left none. */
  handoff?: string;
}

/** Items not yet fixed, per severity. */
export interface ResultCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  info: number;
}

/** What a run row knows about the result without reading its blob: the counts on the ledger line. */
export interface RunResultSummary {
  status: ResultStatus;
  /** Questions for the operator. A complete run with questions waits for `darius run ack` (its note records the decision). */
  questions: number;
  open: ResultCounts;
  fixed: number;
}

export interface RunRow {
  run: string;
  /** `ritual/<slug>` or `vigil/<slug>`. */
  item: string;
  phase: "running" | "held" | "closed";
  outcome: string | null;
  startedAt: string;
  endedAt: string | null;
  who: string;
  questions: string[];
  /** How many of `questions` came before the newest hold (0.80.0): the held card asks `questions.slice(holdFrom)`, numbered from `holdFrom + 1`. Absent counts as 0. */
  holdFrom?: number;
  findingsSha: string | null;
  /** Null for a run without a result block (older runs, by-hand runs, failed runs). */
  result: RunResultSummary | null;
  /** Set once a person acknowledged the failed or abandoned run. */
  acknowledged: Acknowledgement | null;
  /** The run this one follows up (`darius run follow-up`); null for any other run (0.88.0). */
  followUpOf: string | null;
  /** Who started it, from the `who` of its `run.started` line: `web:<name>`, `timer`, or anything else (0.88.0). */
  startedBy: "web" | "timer" | "cli";
  /** What the first acknowledgement is (0.88.0): answers, a follow-up, a dismissal, or a note alone; null until acknowledged. */
  ackKind: "answered" | "dismissed" | "note" | "follow-up" | null;
  /** The host the run ran on: the host of its newest start or resume (0.142.0). */
  host: string;
  /** What the run cost (0.146.0): the sum of its `run.cost` lines; null when no line carries a figure. `source` is `harness` (billed to a key) or `notional` (a plan run, an API equivalent that nobody billed). */
  cost: RunCostView | null;
  /** How the run logged in, from its newest `run.cost` line: `key` or `plan`; null before the first line (0.146.0). */
  login: "key" | "plan" | null;
  /** The fingerprint of the key a key run used (12 hex characters, safe to show); null for any other run (0.146.0). */
  key: string | null;
  /** Why a failed run failed on its login or a limit: `key-rejected`, `no-credit`, `plan-limit` or `rate-limit`; null for any other run (0.146.0). */
  failure: string | null;
  /** Why a failed run failed, in one word (0.150.0, `RunReason` in src/runner/failure.ts): its `reason`, else its `failure`, else `unknown`; null for a run that did not fail. */
  reason: string | null;
}

/** The cost of one run as the pages show it (0.146.0). */
export interface RunCostView {
  usd: number;
  /** `harness`, `notional` or `none`. */
  source: string;
}

/** Why a sweep failed: a wait that is expected, a check that is broken, or neither known (0.82.0). */
export type VigilFailKind = "pending" | "broken" | "unknown";

/** The check that flagged a vigil: the newest failing check of its newest judged sweep (0.85.0). */
export interface VigilFailure {
  /** The check number in the body. */
  index: number;
  /** The label of the check in the current body. */
  text: string;
  exit: number | null;
  /** `fail` or `timeout`. */
  outcome: string;
  /** When the check ran. */
  at: string;
  failKind: VigilFailKind;
}

export interface VigilRow {
  slug: string;
  title: string;
  state: string;
  verdict: string | null;
  flagged: boolean;
  lastOutcome: string | null;
  due: string | null;
  until: string | null;
  /** Set while flagged and the evidence is on this host. */
  lastFailure: VigilFailure | null;
  /** Null unless flagged. */
  failKind: VigilFailKind | null;
  /** Under a pause that has not ended. */
  paused: boolean;
  /** The last day of a snooze; null for a pause without an end date. */
  pausedUntil: string | null;
  /** Set when only the legacy `.tracker` holds the vigil: darius cannot check it (0.87.0). */
  legacy?: true;
  /** When the newest sweep that was no skip ended, an ISO time: the clock of the check cooldown. Absent until a sweep ran. */
  lastCheckedAt?: string;
}

/** The failure block of the vigil page. Every text is untrusted: the page shows it as text. */
export interface VigilFailureDetail extends VigilFailure {
  command: string | null;
  expected: string | null;
  /** `body` when the sweep did not record Command and Expected, so they come from the current body. */
  source: "evidence" | "body";
  host: string;
  /** The last lines of the check output, control characters dropped and obvious secrets masked (0.86.4); null when the blob is not on this host. */
  outputTail: string | null;
}

/** One `vigil.swept` line. */
export interface VigilSweep {
  at: string;
  who: string;
  outcome: string | null;
  failKind: VigilFailKind | null;
  /** Why a sweep skipped the vigil. */
  reason: string | null;
  checks: { index: number; outcome: string; exit: number | null }[];
}

/** One vigil with its failure and its last sweeps; null from `WebContext.vigil` when unknown. */
export interface VigilDetail {
  project: string;
  row: VigilRow;
  /** The reason given at the close; null when none or not closed. */
  closedReason: string | null;
  pausedReason: string | null;
  failure: VigilFailureDetail | null;
  /** The newest first, at most 10. */
  sweeps: VigilSweep[];
  body: MdBlock[];
  /** The sweeps, pauses, resumes and the close of this vigil, newest first, at most 100 (0.95.0). Operator text in them is masked. */
  activity: ActivityEntry[];
  /**
   * The newest check the web asked for that has not ended well and that no later sweep answers (0.95.0):
   * `starting` while it runs, `refused` or `lost` when it did not start. Null when there is none, or the
   * newest one started (its `vigil.swept` line is in `sweeps`). Filled by `WebContext.vigil`.
   */
  pending: PendingStart | null;
}

/**
 * One spec of a milestone. `source` tells where it lives: "legacy" is read from
 * the old tracker's `.tracker/` (read-only), "darius" is for milestones darius
 * will hold itself. The shape is the same for both.
 */
export interface SpecRow {
  source: "legacy" | "darius";
  /** Stable id, keeps the milestone number: `m77-01-name`. */
  slug: string;
  /** What the page shows: `M77/01`. */
  label: string;
  number: number;
  title: string;
  /** Not Started, In Progress, Complete, Blocked, Skipped, or Waiting (a spec it depends on is not Complete). */
  status: string;
  /** Checks done, and all checks. */
  done: number;
  total: number;
  /** Someone checked the spec against its verification. */
  verified: boolean;
  verifiedAt: string | null;
  /** Slugs of the specs this one waits for. */
  dependsOn: string[];
}

export interface MilestoneRow {
  source: "legacy" | "darius";
  /** `M77` */
  id: string;
  label: string;
  slug: string;
  title: string;
  started: string | null;
  target: string | null;
  /** Not Started, In Progress, Complete, Skipped, Deferred or Closed. */
  status: string;
  /** Checks done and all checks, summed over the specs. */
  done: number;
  total: number;
  specs: SpecRow[];
  /** The newest change among its spec files and worklogs, an ISO time (0.125.0); null when it has neither. */
  lastActivity: string | null;
}

/**
 * A workspace's icon (0.70.0), from the root `icon` of its v3 marker. An
 * emoji is its text; the app draws it as text, never as HTML. An image is the
 * app path of `GET /api/workspace-icon/<project>?v=<hash>`, whose file darius
 * has checked; the hash changes with the file, so a cached copy is never stale.
 */
export type WorkspaceIcon = { kind: "emoji"; text: string } | { kind: "image"; src: string };

export interface ProjectStatus {
  name: string;
  /** The workspace icon; null with no checkout, no v3 marker, no `icon` key, or an image file that is missing or not valid. */
  icon: WorkspaceIcon | null;
  /** This host's checkout, from `darius link`; null when the project has none here. */
  checkout: string | null;
  maxMode: string | null;
  lastSync: string | null;
  rituals: RitualRow[];
  /** The newest 20 runs. */
  runs: RunRow[];
  vigils: VigilRow[];
  /** Open milestones, the lowest number first. Read-only, from the linked checkout's `.tracker/`. */
  milestones: MilestoneRow[];
  /** How many milestones are archived. */
  milestonesArchived: number;
  /** The findings its rituals report, counted (0.62.0). */
  findings: FindingCounts;
  /** How many of its candles are lit (0.111.0). */
  candles: CandleCounts;
  /** Set when darius could not read the project; the lists are then empty. */
  error: string | null;
}

export interface ProfileRow {
  name: string;
  harness: string;
  model: string | null;
  effort: string | null;
  permissions: string;
  surface: string;
}

export interface HostStatus {
  host: string;
  version: string;
  generatedAt: string;
  /** The host's local date, YYYY-MM-DD. */
  today: string;
  /**
   * The host's offset from UTC at `generatedAt`, in minutes east (120 for
   * CEST). The app shows clock times ("started 23:42") in the host's zone, the
   * same on the server and in the browser, so the page hydrates cleanly.
   */
  utcOffset: number;
  profiles: ProfileRow[];
  projects: ProjectStatus[];
  /** This host and every host that wrote a snapshot line, with its last backup. */
  hosts: HostBackupEntry[];
  /** The API keys of this machine that need the operator: rejected, no credit, or budget used up (docs/keys.md). One entry per key. */
  keys: KeyNeed[];
}

// --- API keys (docs/keys.md) -------------------------------------------------------------

/** Why a key needs the operator: the provider refused it, it has no credit, or its monthly budget is used up. */
export type KeyNeedReason = "rejected" | "no-credit" | "budget";

/** One key of this machine that blocks runs. Holds no secret and no fingerprint. */
export interface KeyNeed {
  /** The provider id: `anthropic`, `openai`, `openrouter`, `google`. */
  provider: string;
  /** The provider as people say it: "Anthropic". */
  providerLabel: string;
  /** `global`, or the name of the workspace the key serves. */
  workspace: string | null;
  reason: KeyNeedReason;
  /** For a budget block, the day it ends (YYYY-MM-DD); null otherwise. */
  until: string | null;
}

/** The state of a key as the page says it. */
export type KeyStateCode = "accepted" | "rejected" | "no-credit" | "budget" | "unreachable" | "not-checked";

/** The budget of a key and what runs spent against it this month. */
export interface KeyBudgetRow {
  monthlyUsd: number;
  resetDay: number;
  /** What every run that used this key spent since the last reset, on any machine; null for a key of another machine. */
  spendUsd: number | null;
  /** The next reset, an ISO time. */
  nextReset: string;
}

/** One key on one machine. Holds the fingerprint (safe to show), never the secret. */
export interface KeyRow {
  host: string;
  /** The key is on the machine that serves this page. */
  self: boolean;
  provider: string;
  providerLabel: string;
  /** The workspace the key serves; null for a key for all workspaces. */
  workspace: string | null;
  label: string;
  /** The first 12 hex characters of the SHA-256 of the key. */
  fingerprint: string;
  state: KeyStateCode;
  /** The state in words, as `darius key list` says it: "accepted, credit unknown". */
  words: string;
  /** When this machine last checked the key; null when it never did. */
  checkedAt: string | null;
  /** When a budget block ends (YYYY-MM-DD); null otherwise. */
  blockedUntil: string | null;
  budget: KeyBudgetRow | null;
}

export interface KeyProvider {
  id: string;
  label: string;
}

/** The keys of every machine of the synced store, this machine first, for the Keys page and the machine pages. */
export interface KeysStatus {
  host: string;
  providers: KeyProvider[];
  /** The workspaces a key can serve, by name. */
  workspaces: string[];
  keys: KeyRow[];
  /** Why the key store of this machine cannot be read; null when it can. The text holds no secret. */
  unreadable: string | null;
  /** The share of a budget from which a key needs a look (`BUDGET_WARN_SHARE`, src/core/keys.ts); the page marks a row from here. */
  budgetWarn: number;
}

// --- the login order (0.147.0, docs/keys.md, "Which login a run uses") --------------------

/** A login source: the Claude plan login, or an API key darius stores. */
export type LoginSourceWord = "plan" | "key";

/** One operator default: the order runs take when their profile sets no `login`. */
export interface LoginDefaultRow {
  /** The workspace the default is for; null for the default of all workspaces. */
  workspace: string | null;
  /** One or two distinct sources, first choice first. */
  order: LoginSourceWord[];
  /** When and where it was set. */
  at: string;
  host: string;
}

/** The plan login of the machine that answers, from `claude auth status`: `present` is null when darius cannot tell. Never an email or an organization. */
export interface PlanLoginState {
  present: boolean | null;
  /** The plan type, such as `max` or `pro`; null when unknown. */
  plan: string | null;
  /** How Claude Code logs in, as it says it; null when unknown. */
  method: string | null;
}

/** A plan login at its usage limit on one machine: plan runs there wait until `until` (ISO). */
export interface PlanBlockRow {
  host: string;
  until: string;
  detail: string;
}

/**
 * The login state for Settings, Keys and `GET /api/login.json` (0.147.0): the operator
 * defaults (they sync to every machine), the plan login of this machine, and the plan
 * blocks of every machine. Change a default with `POST /api/login/set` or `unset`.
 */
export interface LoginStatus {
  host: string;
  defaults: { global: LoginDefaultRow | null; workspaces: LoginDefaultRow[] };
  planLogin: PlanLoginState;
  /** This machine's plan block; null when its plan login is not blocked. */
  planBlock: PlanBlockRow | null;
  /** The plan blocks of other machines, from the synced ledger. */
  otherBlocks: PlanBlockRow[];
  /** The workspaces a default can be for, by name. */
  workspaces: string[];
  /** The sources the harness offers, in the order a page lists them. */
  sources: LoginSourceWord[];
}

// --- system status (0.44.0) ----------------------------------------------------------------

/**
 * How one host's backups are doing, from the snapshot lines every host writes
 * into the `_global` ledger (src/core/backup-state.ts). `silent` is a host
 * with no line of any kind for 30 days: gone, not late.
 */
export type HostBackupState = "ok" | "stale" | "failed" | "off" | "silent";

export interface HostBackup {
  state: HostBackupState;
  /** When its newest good snapshot was made; null when it never made one. */
  lastOkAt: string | null;
  /** Milliseconds from `lastOkAt` to when this was read; null without one. */
  ageMs: number | null;
  /** The newest good snapshot's name, or null. */
  name: string | null;
  /** Why the newest run failed, when it did; else null. */
  error: string | null;
  /** Why the host is `stale` ("no upload for 40 h"); else null. */
  reason: string | null;
  /** The bucket of its newest good snapshot as short text ("s3.example.com/backups"); null when it has none. */
  bucket: string | null;
}

/** One host and its backup, for `/api/status.json`. `backup` is null for a host that wrote no snapshot line. */
export interface HostBackupEntry {
  host: string;
  /** True for the host that serves this page. */
  self: boolean;
  backup: HostBackup | null;
}

/** One host that wrote ledger chunks into a project this host holds, or this host itself. */
export interface SystemHost {
  host: string;
  /** True for the host that serves this page. */
  self: boolean;
  /** The time of its newest ledger chunk in any project (this host: its newest line); null when it has none. */
  lastSeen: string | null;
  /** Closed ledger chunks of this host, over all projects. */
  chunks: number;
  /** The projects this host wrote into. */
  projects: string[];
  /** Its last backup; null when it wrote no snapshot line. */
  backup: HostBackup | null;
}

/** What one project holds in the local store, and when this host last synced it. */
export interface SystemProject {
  project: string;
  /** The last finished sync of this host; null when it never synced the project. */
  lastSync: string | null;
  rituals: number;
  vigils: number;
  profiles: number;
  /** Runs in the ledger (lines of type `run.started`). */
  runs: number;
  /** Bytes the project directory holds. */
  bytes: number;
}

export interface SystemDisk {
  /** "store" or "backups": what lives on the volume. */
  label: string;
  path: string;
  freeBytes: number;
  totalBytes: number;
}

/** The machine and the store, for the status page. Computed by `src/web/system.ts`, never writes. */
export interface SystemStatus {
  host: string;
  version: string;
  /** "bun 1.x" or "node 22.x". */
  runtime: string;
  /** For example "linux x64". */
  platform: string;
  generatedAt: string;
  uptimeSeconds: number;
  /** The 1, 5 and 15 minute load averages. */
  load: [number, number, number];
  memory: { totalBytes: number; freeBytes: number };
  disks: SystemDisk[];
  store: {
    path: string;
    bytes: number;
    files: number;
    projects: number;
    rituals: number;
    vigils: number;
    profiles: number;
    runs: number;
    /** Open milestones and their specs, read from the linked checkouts. */
    milestones: number;
    specs: number;
  };
  hosts: SystemHost[];
  projects: SystemProject[];
  /** The sync bucket, without any secret; null when this host has no `[remote]`. */
  syncRemote: { endpoint: string; bucket: string } | null;
  /** True when the hosts that back up name more than one snapshot bucket. */
  backupBucketsDiffer: boolean;
}

// --- backups (0.44.0) ------------------------------------------------------------------------

/** Where a setting's value came from. `env` is locked: the page cannot change it. */
export type SettingSource = "env" | "file" | "config" | "default";

export interface BackupField<T> {
  value: T;
  source: SettingSource;
}

/** The snapshot settings (src/core/snapshot-settings.ts). The access key pair is never part of this. */
export interface BackupSettings {
  enabled: BackupField<boolean>;
  /** The local folder, as written (with `~`). */
  dir: BackupField<string>;
  /** Local snapshots to keep. */
  keep: BackupField<number>;
  /** Snapshots to keep in the bucket. Ignored when `remotePrune` is false. */
  keepRemote: BackupField<number>;
  /** False: darius never deletes in the bucket; its lifecycle rule keeps it tidy. */
  remotePrune: BackupField<boolean>;
  endpoint: BackupField<string>;
  bucket: BackupField<string>;
  region: BackupField<string>;
  prefix: BackupField<string>;
  pathStyle: BackupField<boolean>;
  allowHttp: BackupField<boolean>;
  sse: BackupField<boolean>;
  /**
   * The dead-man ping address, masked: the scheme and the host, then `/...`.
   * The address itself is a capability and never reaches the page.
   */
  pingUrl: BackupField<string>;
}

export interface BackupRow {
  /** `darius-<host>-<UTC stamp>.tar.gz` */
  name: string;
  /** When it was made, an ISO time. */
  at: string;
  bytes: number;
  /** Files in the store at that time; null when the manifest is gone or the snapshot is only in the bucket. */
  files: number | null;
  sha256: string | null;
  local: boolean;
  /** The bucket held it at the last contact. */
  remote: boolean;
}

/** The state of the snapshots on this host: settings, the last run, the folder and the bucket. */
export interface BackupsStatus {
  generatedAt: string;
  host: string;
  settings: BackupSettings;
  /** What the operator must fix; a run refuses while any exist. */
  problems: string[];
  /** Where the access key pair would come from. The key itself never leaves the host. */
  credentials: "env" | "file" | "none";
  /** True when the endpoint and the bucket are set and valid. */
  remoteConfigured: boolean;
  /** Set while a run holds the lock. */
  running: { pid: number; startedAt: string } | null;
  last: { at: string; ok: boolean; name: string | null; error: string | null } | null;
  /** The last contact with the bucket (a run's upload or a check); `count` is its listing then. */
  remote: { at: string; ok: boolean; error: string | null; count: number } | null;
  /**
   * The last bucket check: whether the key may delete, whether the bucket keeps
   * versions, and its warnings. `stale` is true when `remote_prune` changed since.
   */
  check: { at: string; delete: "deleted" | "refused"; versioning: "enabled" | "suspended" | "off" | "unknown"; warnings: string[]; stale: boolean } | null;
  /** Local snapshots, plus the ones only the bucket holds, newest first. */
  snapshots: BackupRow[];
  /** Bytes the local snapshots take. */
  localBytes: number;
  /** The store a snapshot is made from, and where `tar -xzf` puts one back. */
  storePath: string;
  /** The file that sets the environment of the timer and the page (`DARIUS_SNAPSHOT_*`). */
  envFile: string;
}

// --- details -------------------------------------------------------------------------------

export interface RitualPolicy {
  mode: string;
  may: string[];
  hold: string[];
  /** What a hold match does (0.66.0): "stop" holds the run, "deny" refuses the call and the run goes on. */
  onHold: "stop" | "deny";
  /** What only a follow-up run may also run (0.69.0); empty when the policy sets none. */
  followUpMay: string[];
  /** How a follow-up runs (0.69.0): "attended" in a herdr tab (or an hc terminal, by its profile), or "headless". */
  followUp: "attended" | "headless";
  notes: string | null;
  model: string | null;
  maxTurns: number | null;
  profile: string | null;
}

/**
 * What the next run of a ritual gets at the top of its prompt (0.26.0): the
 * note of the latest run that handed in a result, its questions, and the
 * operator's note on that run.
 */
export interface RitualHandoff {
  /** The run that left it. */
  run: string;
  /** When that run completed. */
  at: string;
  /** Null when that run left no note. */
  note: string | null;
  questions: ResultQuestion[];
  /** The operator's note from `darius run ack --note`; null until then. */
  operator: { who: string; at: string; note: string } | null;
  /** Set when the run asked questions and someone acknowledged it with no note (0.68.0): the operator chose not to act. */
  dismissed: { who: string; at: string } | null;
  /** The answers and dismissals no completed run has read, oldest first (0.80.0): what the next run is told besides the note. */
  answers: HandoffAnswer[];
  /** Questions of the last few complete runs that nobody answered or dismissed: the next run is told they are still open. */
  openAsks: HandoffOpenAsk[];
  /** Answers older than 30 days that no run read: not delivered any more. */
  lapsed: HandoffLapsed[];
}

/** One question of a run and the operator's answer; null when the ack left it empty. */
export interface HandoffItem {
  n: number;
  question: string;
  answer: string | null;
}

/** An acknowledgement of a run that handed in a result, waiting for the next run to read it. */
export interface HandoffAnswer {
  run: string;
  /** When the answered run completed. */
  runAt: string;
  who: string;
  /** When the ack was written. */
  at: string;
  /** `dismissed`: a bare ack of a run that asked. `answer`: answers, a note, or a follow-up. */
  kind: "answer" | "dismissed";
  /** The free note; null when there is none or it only repeats the answers. */
  note: string | null;
  /** The follow-up run the operator started instead of answering; null otherwise. */
  followUp: string | null;
  items: HandoffItem[];
}

export interface HandoffOpenAsk {
  run: string;
  at: string;
  questions: string[];
}

export interface HandoffLapsed {
  run: string;
  who: string;
  at: string;
}

export interface RitualDetail {
  project: string;
  row: RitualRow;
  anchor: string;
  policy: RitualPolicy;
  /** The ritual's instructions, from the body of its definition. */
  body: MdBlock[];
  /** Every run of this ritual, newest first, at most 100. */
  runs: RunRow[];
  /** Null when no run passed anything on. */
  handoff: RitualHandoff | null;
}

export interface RunDetail {
  project: string;
  row: RunRow;
  /** The ritual or vigil slug from `row.item`. */
  itemKind: string;
  itemSlug: string;
  /** Null when the run has no findings (yet). The result block is cut out of them. */
  findings: MdBlock[] | null;
  /** The whole result block; null when the run handed in none. */
  result: RunResult | null;
  /** The run this one follows up (`darius run follow-up`, 0.47.0); null for any other run. */
  followUpOf: string | null;
  /** The runs that follow this one up, oldest first. */
  followUps: string[];
  /** Where the run came from (0.92.0), read from its `run.started` line and the acks it read. */
  origin: RunOrigin;
  /** The runs that took this run's answers (0.92.0), oldest first, one entry for each run. */
  readBy: RunReader[];
  /** The same follow-ups with what each did (0.69.0), oldest first: the parent page shows them. */
  children: FollowUpChild[];
  /** The sha256 hex of the ritual skill's SKILL.md at launch (0.56.0); null for a run that recorded none. */
  skillHash: string | null;
}

/**
 * Where a run came from (0.92.0). `follow-up`: `darius run follow-up` started it (`run` is the parent).
 * `after-answer`: its start line lists `answers_read`, so it took the answers of an earlier run (`answersRead`).
 * `resume`: the ledger holds a `run.resumed` line for it and no start line, so only the resume is known.
 * `schedule`: the timer started it. `manual`: a person or a script started it.
 */
export interface RunOrigin {
  kind: "follow-up" | "after-answer" | "resume" | "schedule" | "manual";
  /** The parent of a follow-up. */
  run?: string;
  /** The `who` of the line that started the run. */
  who: string;
  /** What a follow-up was told to do. Operator text in it is masked. */
  approved?: RunApproval;
  /** The acks the run read, from its start line and its fresh resumes: whose run, when, who answered. Set for any origin but a follow-up, which never takes an answer. */
  answersRead?: RunAnswerRead[];
}

/** What the operator approved when a follow-up started. */
export interface RunApproval {
  /** The numbers of the approved questions. */
  questions: number[];
  /** The keys of the approved items. */
  items: string[];
  /** The command lines the follow-up was granted. */
  grants: string[];
  /** The operator's note; null when there was none. */
  note: string | null;
}

/** An answer a run read: the run it answers, when it was given and who gave it. */
export interface RunAnswerRead {
  run: string;
  at: string;
  who: string;
}

/** A run that took answers of another run, and when it started reading them. */
export interface RunReader {
  run: string;
  at: string;
}

/** A follow-up of a run as its parent's page shows it (0.69.0): its row, what the operator approved, and its result. */
export interface FollowUpChild {
  row: RunRow;
  /** The question numbers approved on its `run.started` line. */
  approved: number[];
  /** The item keys approved on its `run.started` line. */
  items: string[];
  /** Null until it handed in a result. */
  result: RunResult | null;
}

/** The command lines of one question a follow-up may approve. */
export interface FollowUpQuestion {
  /** The question's number in the result, from 1. */
  n: number;
  /** Its command lines, as written. */
  commands: string[];
}

/** A needs-decision item a follow-up may approve by its key (0.69.0). */
export interface FollowUpItem {
  key: string;
  title: string;
}

/**
 * Whether a follow-up of a run can start from the run page (0.48.0). Ready
 * means the checks of `darius run follow-up` pass now on `host`: the run,
 * the ritual, the checkout, the profile and herdr. Since 0.69.0 `host` may
 * be the ritual's host while the page is on another: then `via` names this
 * host, and the server starts the follow-up there over ssh. `reason` says
 * what is off, in one line. The server checks again on the POST.
 */
export type FollowUpReadiness =
  | {
      ready: true;
      /** Where the follow-up starts. */
      host: string;
      /** This host, when the follow-up starts on `host` over ssh (0.69.0). */
      via?: string;
      profile: string;
      /** How it runs (0.69.0): headless, or attended in a herdr tab or (0.133.0) an hc terminal. */
      surface: "headless" | "herdr" | "hc";
      questions: FollowUpQuestion[];
      /** The needs-decision items with a key the operator may approve (0.69.0). */
      items: FollowUpItem[];
    }
  | {
      ready: false;
      host: string;
      reason: string;
      /** The ritual's host when it is another one (0.50.0): its pin, or where its checkout is linked. */
      rightHost?: string;
      /** The command to type for the follow-up there; since 0.69.0 the page forwards and leaves it out. */
      command?: string;
    };

/**
 * One file of a milestone, or one worklog. Read-only from the linked
 * checkout's `.tracker/`; the text is untrusted, so it comes parsed.
 */
export interface MilestoneFile {
  /** The path below the milestone directory or `worklog/`: `01-cart.md`, `_counsel/notes.md`. */
  path: string;
  /** Bytes. */
  size: number;
  /** Last change, an ISO time. */
  modifiedAt: string;
  /** Lines of text, for the page to fold a long one; 0 when the text is left out. */
  lines: number;
  /** A markdown file as blocks, any other text file as one code block; null when the text is left out. */
  body: MdBlock[] | null;
  /** Why the text is left out: not text, larger than 256 KiB, or unreadable. */
  omitted: "binary" | "too-large" | "unreadable" | null;
}

export interface MilestoneSpecDetail {
  row: SpecRow;
  file: MilestoneFile;
}

export interface MilestoneWorklog extends MilestoneFile {
  /** How the tracker ties it to the milestone: its name (`M7-...md`), or a thread's `spec:` marker. */
  link: "name" | "spec";
  /** When `worklog distill` made it a stub; null otherwise. */
  distilledAt: string | null;
}

/** One milestone with everything its directory holds and its worklogs (0.42.0). */
export interface MilestoneDetail {
  project: string;
  row: MilestoneRow;
  /** The directory below `.tracker/`: `M12-cart`. */
  dir: string;
  /** The `00-README.md`, header cut off; null when there is none. */
  readme: MilestoneFile | null;
  /** The specs in order, each with its full text. */
  specs: MilestoneSpecDetail[];
  /** Every other file of the directory, by path. */
  others: MilestoneFile[];
  /** The worklogs that belong to it, the latest change first. */
  worklogs: MilestoneWorklog[];
  /** One plain paragraph from the README (0.125.0): its Goal, else its first prose paragraph, at most about 280 characters; null when it has none. */
  summary: string | null;
}

// --- activity (0.88.0) ---------------------------------------------------------------------

/** Who acted: a web viewer, the timer, a run, a person at the CLI, or darius itself (an import, a sweep). */
export type ActivityActor = "web" | "timer" | "cli" | "run" | "system";

/** What an activity entry is. A closed list: a new ledger type needs a deliberate entry in `src/web/activity.ts`. */
export type ActivityKind =
  | "run-started"
  | "follow-up-started"
  | "run-held"
  | "run-answered"
  | "run-resumed"
  | "run-completed"
  | "run-failed"
  | "ack-answered"
  | "ack-dismissed"
  | "ack-note"
  | "ack-follow-up"
  | "vigil-swept"
  | "vigil-paused"
  | "vigil-resumed"
  | "vigil-closed"
  | "finding-closed"
  | "finding-reopened"
  | "finding-reset"
  | "candle-lit"
  | "candle-answered"
  | "candle-accepted"
  | "candle-blown-out"
  | "candle-relit"
  | "ritual-lifecycle"
  | "ritual-rescheduled"
  | "ritual-blocked"
  | "ritual-unblocked"
  | "start-requested"
  | "start-refused"
  | "start-lost";

/** The state word of an entry, in the vocabulary of the app's tones. */
export type ActivityTone = "ok" | "wait" | "bad" | "run" | "idle";

/** One event of a project, as every timeline of the app names it. Every text is untrusted: the app shows it as text. */
export interface ActivityEntry {
  /** The ISO time of the ledger line. */
  at: string;
  /** The `who` of the ledger line, as written (`web:robin`, `timer`). */
  who: string;
  actor: ActivityActor;
  kind: ActivityKind;
  /** What the event is about. A run event is about the run; its ritual or vigil is in `links`. */
  item: { type: "ritual" | "vigil" | "finding" | "candle" | "run"; id: string; title: string };
  /** The run the event belongs to, when it has one. */
  run?: string;
  /** One line, with the name of who acted ("by web:robin"). Operator text in it is masked. */
  text: string;
  /** More lines: the answers of an ack, the checks of a sweep, the lines a follow-up was granted. */
  detail?: string[];
  /** Slugs and ids the page turns into links. */
  links: { ritual?: string; run?: string; vigil?: string; finding?: string; candle?: string };
  tone: ActivityTone;
}

/** An activity entry with its project, for the list over every project of this host. */
export interface ProjectActivityEntry extends ActivityEntry {
  project: string;
}

/** What `WebContext.activity` and `activityOf` filter by. Every field narrows the list; none means all. */
export interface ActivityOptions {
  /** A ritual slug: its lines, its runs and its findings. */
  ritual?: string;
  /** A vigil slug. */
  vigil?: string;
  /** A run id: the run's own lines, the follow-ups it started and the acks that name it. */
  run?: string;
  /** A finding key. */
  finding?: string;
  /** An ISO time: only entries at or after it. */
  since?: string;
  /** At most this many entries, the newest. */
  limit?: number;
}

// --- pending starts (0.89.0) ---------------------------------------------------------------

/** What the web asked the CLI to start. */
export type PendingKind = "follow-up" | "run-now" | "resume" | "vigil-check";

/**
 * `starting`: no sign in the ledger yet, and the request is younger than 15 minutes.
 * `started`: the ledger shows the run, the resume or the sweep. `refused`: the CLI ended
 * without starting, or a sweep ran and skipped; `sentence` says why. `lost`: no sign after
 * 15 minutes; `sentence` is the last line of its log.
 */
export type PendingState = "starting" | "started" | "refused" | "lost";

/** A start the web app requested on this host, from `<state dir>/web/pending-starts.jsonl`. The sentence is untrusted text, masked. */
export interface PendingStart {
  id: string;
  /** When the web asked. */
  at: string;
  /** The `who` the CLI was given: `web:<viewer>`. */
  who: string;
  kind: PendingKind;
  project: string;
  ritual?: string;
  vigil?: string;
  /** The run it follows up or resumes; for run now, the run whose ack asked for it. */
  parent?: string;
  /** The host that runs it. */
  host: string;
  state: PendingState;
  /** The run, once started. */
  run?: string;
  sentence?: string;
  /** Where the ask came from, in one plain word, so a page can say "from the web" without reading `who`. `who` stays raw for audit. */
  from?: "web" | "other";
}

/**
 * What every start endpoint says about the entry it recorded, started or pending, so a page can show
 * the pending state from the reply without a reload (POST /api/vigil/check, /api/run/follow-up,
 * /api/run/ack with runNow, /api/run/answer). `id` is the registry entry (`GET /api/pending?ids=`),
 * `host` the host that runs it, `at` when it was asked (ISO).
 */
export interface StartAsked {
  id: string;
  host: string;
  at: string;
}

/** The start was seen within the wait: `started: true` (a check), or `run` (a run verb; `resumed: true` for a resume). */
export interface StartedReply extends StartAsked {
  ok: true;
  started?: true;
  resumed?: true;
  run?: string;
}

/** The normal reply of a slow start: nothing confirmed within the wait. `message` is a plain sentence naming the host. */
export interface PendingReply extends StartAsked {
  ok: true;
  pending: true;
  message: string;
}

/** A repeat check inside the cooldown (HTTP 409). `error` is a plain sentence; both times are ISO. */
export interface CooldownRefusal {
  ok: false;
  error: string;
  retryAt: string;
  lastCheckedAt: string;
}

/** One entry of `GET /api/pending?ids=a,b`. `unknown`: the id is not in the registry (older than 24 h, or never written). */
export type PendingPollEntry =
  | {
      id: string;
      state: PendingState;
      host: string;
      /** The run, once started. */
      run?: string;
      at: string;
      kind: PendingKind;
      project: string;
      /** The ritual or the vigil slug. */
      item: string;
    }
  | { id: string; state: "unknown" };

/** The body of `GET /api/pending?ids=a,b`: the listed entries only, in the order asked. */
export interface PendingPollReply {
  ok: true;
  starts: PendingPollEntry[];
}

// --- hosts, machines and topology (0.139.0) ------------------------------------------------

/** A run that is open on a host: running, or held for an answer. */
export interface HostOpenRun {
  run: string;
  project: string;
  /** `ritual/<slug>` or `vigil/<slug>`. */
  item: string;
  phase: "running" | "held";
  startedAt: string;
}

/** The newest box check of a host (`darius box check`): its outcome, when, and the darius it checked. */
export interface HostBoxCheck {
  outcome: string;
  at: string;
  darius: string;
}

/** A ritual pinned to a host, and when it is due next. */
export interface HostDue {
  project: string;
  slug: string;
  /** ISO; null when the ritual has no schedule. */
  nextDueAt: string | null;
}

/**
 * The live facts of one host: the body of `GET /api/host.json` on its
 * `darius serve`. No path, no environment, no secret: only names, counts and times.
 */
export interface HostLive {
  host: string;
  version: string;
  runtime: "bun" | "node";
  /** The runtime's own version, such as `1.3.0`. */
  runtimeVersion: string;
  /** When this `darius serve` started; null when no serve answers (a CLI read). */
  serveStartedAt: string | null;
  /** The time on that host when it answered. */
  now: string;
  /** Seconds since the machine booted. */
  uptimeSeconds: number;
  load: [number, number, number];
  openRuns: HostOpenRun[];
  boxCheck: HostBoxCheck | null;
  /** The active rituals pinned to this host, soonest first, at most 10. */
  nextDue: HostDue[];
}

/**
 * What the probe knows of a host. `self` is the host that serves the page.
 * `online`: its serve answered. `unreachable`: it did not, but its ledger lines are fresh (it syncs,
 * its serve is down or not reachable). `offline`: it did not answer and its lines are older.
 * The web app shows both as "unreachable": a missing line does not prove a machine stopped syncing.
 */
/** `checking` (0.140.0): no probe answer yet; the first probe runs in the background, so no page waits for it. */
export type PeerState = "self" | "online" | "unreachable" | "offline" | "checking";

export interface PeerHost {
  host: string;
  self: boolean;
  state: PeerState;
  /** What its serve said; null unless `self` or `online`. */
  live: HostLive | null;
  /** Its newest ledger line or chunk in the store here; null when none. */
  lastSeen: string | null;
  /** The darius it runs: live when known, else its newest `host.version` line; null when neither says. */
  version: string | null;
  /** Why the probe failed, in a few words with no address in them; null when it did not fail. */
  reason: string | null;
  /** When the probe ran. */
  checkedAt: string;
}

/** One `host.version` line: a host started to sync with this darius at this time. */
export interface HostVersionStep {
  version: string;
  at: string;
}

/** A host as the synced ledgers know it: the system facts plus versions and box checks. */
export interface FleetHost extends SystemHost {
  /** Its newest `host.version`; null before 0.126.0 or with no line here. */
  version: string | null;
  /** Its `host.version` lines, newest first. */
  versions: HostVersionStep[];
  boxCheck: HostBoxCheck | null;
  /** No line or chunk of it in 30 days: the strip and the topology leave it out. Never this host. */
  retired: boolean;
}

/** Where an item last ran: the newest `run.started` of a ritual, or the newest sweep of a vigil. */
export interface FleetLast {
  project: string;
  /** `ritual/<slug>` or `vigil/<slug>`. */
  item: string;
  host: string;
  at: string;
  /** The run outcome or the sweep outcome; null while the run is open. */
  outcome: string | null;
  /** The run id; absent for a sweep. */
  run?: string;
  /** While the run is open: running, or held for an answer (0.143.0). Absent for a closed run and a sweep. */
  phase?: "running" | "held";
}

/** The hosts of the synced store and where things ran, from the ledgers here. */
export interface FleetView {
  /** The host that serves the page. */
  self: string;
  generatedAt: string;
  /** Every host the ledgers and snapshot lines here know, this host first; `retired` marks the ones silent for 30 days. */
  hosts: FleetHost[];
  /** The newest run of each ritual. */
  lastRuns: FleetLast[];
  /** The newest sweep of each vigil that is no skip. */
  lastSweeps: FleetLast[];
  /** Every open run, on any host. */
  openRuns: (HostOpenRun & { host: string })[];
  /** The newest runs of each host, at most 15 per host, newest first; imported runs left out (0.142.0). */
  recentRuns: FleetRun[];
}

/** A run of the fleet view: the run row and its project. */
export interface FleetRun extends RunRow {
  project: string;
}

// --- the fleet of workspaces (0.140.0) -------------------------------------------------------

/** One word per workspace (src/web/health.ts): the first rule that matches wins. */
export type WorkspaceHealth = "unreadable" | "failing" | "needs-you" | "quiet" | "ok";

/** A host that holds a workspace: `checkout` (a link or an import repo there), or `copy` (only the store). */
export interface WorkspacePlace {
  host: string;
  kind: "checkout" | "copy";
  /** Active rituals pinned to this host. */
  pinned: number;
}

/** A ritual darius runs with a skill, as the workspace header lists it. */
export interface FleetDjinn {
  slug: string;
  title: string;
  state: "running" | "held" | "late" | "due" | "idle";
  nextDueAt: string | null;
  nextDue: string | null;
  /** The host it runs on: its pin, else the checkout host; null when any host may. */
  host: string | null;
  why: "pinned" | "checkout" | null;
  lastOutcome: string | null;
  lastAt: string | null;
  lastRun: string | null;
}

/** The counts of a workspace, each with its alarm part. */
export interface WorkspaceCounts {
  djinns: number;
  djinnsLate: number;
  rituals: number;
  ritualsLate: number;
  vigilsOpen: number;
  vigilsFlagged: number;
  candlesLit: number;
  findingsOpen: number;
  findingsNeedYou: number;
}

export interface FleetWorkspace {
  name: string;
  icon: WorkspaceIcon | null;
  health: WorkspaceHealth;
  /** Short counted phrases, worst first: "2 candles lit", "1 vigil flagged". */
  reasons: string[];
  places: WorkspacePlace[];
  /** What this host holds of it. */
  here: "checkout" | "copy";
  /** This host's last sync of it. */
  lastSync: string | null;
  counts: WorkspaceCounts;
  /** The newest ledger line that is not a version, alert or sync line. */
  lastActivity: string | null;
  djinns: FleetDjinn[];
}

/** A bucket project the mirror could not pull here; skipped for 24 h. */
export interface FleetMirrorFailure {
  project: string;
  error: string;
  at: string;
}

export interface FleetWorkspaces {
  self: string;
  generatedAt: string;
  /** The hosts of the placement matrix: every host seen in 30 days, this host first. */
  hosts: string[];
  workspaces: FleetWorkspace[];
  mirrorFailures: FleetMirrorFailure[];
}

// --- the handler ---------------------------------------------------------------------------

/**
 * What `darius serve` passes to the app with every request, as the React
 * Router load context. All reads are synchronous reads of the local store.
 */
export interface WebContext {
  /** Who is looking: "this host", or "<login> on <device>". */
  viewer: string;
  /** A fresh base64 nonce per request. The CSP allows only scripts that carry it. */
  nonce: string;
  status(): HostStatus;
  /**
   * Everything that waits for the operator, from every project of this store and the keys of this machine
   * (0.154.0, `collectInbox` in src/core/inbox.ts): the one source of the Needs you list and of every Needs you
   * count. It lists the self-test project too; the app leaves it out unless the operator shows it. Critical first,
   * then the oldest first. Reads only.
   */
  inbox(): InboxItem[];
  /** Null when the project or the ritual is unknown. */
  ritual(project: string, slug: string): RitualDetail | null;
  /** Null when the project or the vigil is unknown (0.85.0). Reads only. */
  vigil(project: string, slug: string): VigilDetail | null;
  /** Null when the project or the run is unknown. */
  run(project: string, run: string): RunDetail | null;
  /** A milestone by id (`M12`) or directory name (`M12-cart`); null when the project or the milestone is unknown. */
  milestone(project: string, milestone: string): MilestoneDetail | null;
  /** The machine and the store (0.44.0). */
  system(): SystemStatus;
  /** The snapshots of this host (0.44.0). */
  backups(): BackupsStatus;
  /** The findings of every project of this host (0.62.0), worst first within a project. */
  findings(): Promise<FindingRow[]>;
  /** The candles of every project of this host (0.111.0), worst first within a project, every status. */
  candles(): Promise<CandleRow[]>;
  /** One candle with its body (0.111.0). Null when the project or the key is unknown. */
  candle(project: string, key: string): CandleDetail | null;
  /** Whether the email channel is set up on this host (0.112.0). Says nothing else: no address, no token. */
  emailSetUp(): boolean;
  /** Why the email file cannot be read (0.113.1), or null. A reason such as "email.json is not valid JSON": it never quotes a value. */
  emailProblem(): string | null;
  /** Whether this host can start a follow-up of the run now (0.48.0). Reads only. */
  followUp(project: string, run: string): Promise<FollowUpReadiness>;
  /**
   * The events of one project, or of every project of this host when `project` is null (0.88.0):
   * runs, holds, answers, acks, sweeps, pauses, findings and ritual changes, newest first.
   * An unknown project gives an empty list.
   */
  activity(project: string | null, options?: ActivityOptions): ProjectActivityEntry[];
  /**
   * The starts the web app requested on this host in the last 24 hours (0.89.0), newest first, for one
   * project or all: starting, started, refused or lost. Reads only. An unknown project gives an empty list.
   */
  pending(project: string | null): PendingStart[];
  /**
   * Every host of the synced store with its live state (0.139.0): this host as `self`, the others
   * probed over their own `darius serve`. Cached for 30 s; a probe waits at most 1.5 s.
   */
  peers(): Promise<PeerHost[]>;
  /** The hosts of the store with their versions and box checks, and where each ritual and vigil last ran (0.139.0). Reads only. */
  fleet(): FleetView;
  /** Every workspace of this host with its health and placement (0.140.0). Places, Workspaces and the machine pages read it once per request (0.141.0). */
  workspaces(): FleetWorkspaces;
  /** The API keys of every machine (docs/keys.md): their state, last check and budget. Never a secret. */
  keys(): KeysStatus;
  /** The login defaults, this machine's plan login and the plan blocks (0.147.0, docs/keys.md). Never an email, an organization or a key. */
  login(): LoginStatus;
  /**
   * Whether the viewer may write through the page (0.68.0): false for the
   * loopback viewer, whose POSTs the server refuses. The page hides the
   * Acknowledge button when it is false.
   */
  canWrite: boolean;
}

/**
 * The default export of `web/build/server/index.js`: one request in, one
 * response out. `darius serve` has already checked access and serves the
 * static files under `web/build/client` itself.
 */
export type WebHandler = (request: Request, context: WebContext) => Promise<Response>;
