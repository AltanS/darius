/**
 * Which login a run uses (0.146.0, docs/keys.md). The one decision every launch
 * path shares: run-due, `run now`, `run resume` and `run follow-up` (all through
 * handleRitual in src/runner/run-due.ts) and the gate check per harness version
 * (src/runner/harness-check.ts). The harness is Claude Code, so the provider is
 * `anthropic`.
 *
 *   login = "plan"  the harness's own login (the Claude plan). The run never sees
 *                   ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN, even when the
 *                   timer's environment has them.
 *   login = "key"   the key darius stores for the project (resolveKey). The run
 *                   gets it in ANTHROPIC_API_KEY, in the harness child's
 *                   environment only, and loses CLAUDE_CODE_OAUTH_TOKEN and
 *                   ANTHROPIC_AUTH_TOKEN. No key: the ritual skips; it never
 *                   falls back to the plan.
 *   ["plan", "key"] an order (0.147.0): the first source that can start now. A
 *                   source that cannot (plan-limit; no-key, key-blocked,
 *                   key-unreadable, budget-used-up) is passed over. When none
 *                   can, the run skips with the reason of the first source.
 *                   There is no change of login inside a running run.
 *   not set         the operator's default for the workspace, else the global
 *                   one (`login.default`, src/core/login-default.ts), else the
 *                   built-in path: the key when one resolves. With no key at all
 *                   the run uses the plan, with one warning. A blocked or
 *                   unreadable key skips: no fallback.
 *
 * A source the harness does not offer (`HarnessAdapter.logins`) is passed over as
 * `not-offered`; with no source offered the run skips as `no-login`.
 *
 * Before a key run starts, the key's budget is checked: at 100 percent the run
 * skips as `budget-used-up` and the key gets one `key.blocked` (reason budget,
 * until the reset) while none is active; from 80 percent one alert per key and
 * period goes out. At 100 percent a run goes on only when the operator unblocked
 * the key after both the newest budget block of this period and the newest budget
 * change (`operatorAllowsOverBudget`).
 *
 * ONE DECISION, NO WRITES (0.146.2). `decideLogin` only reads: the key store and the
 * `_global` ledger. What it wants written comes back as data: `alerts` (the caller
 * queues them) and, on a budget skip, `block` (`settleLogin` writes it). A dry run
 * (`darius run now --dry-run`) calls the same `decideLogin` and never calls
 * `settleLogin`, so it shows the login a real run would get and writes no line.
 *
 * SPEND LIMIT. Every key run gets one (`limitUsd`, passed as `--max-budget-usd`):
 * the profile's `max_usd`, else DEFAULT_KEY_LIMIT_USD, and never more than the
 * budget left in this period (at least MIN_LIMIT_USD) when the key has a budget.
 * Runs that start at the same moment each get the whole budget left, so the
 * overshoot is bounded by the number of parallel runs times the limit. After an
 * operator unblock at 100 percent the budget left is not applied: the operator
 * chose to let runs go on. A plan run gets a limit only from `max_usd`. Before a plan run starts, a `login.blocked` of this host's plan
 * login (src/runner/failure.ts, plan-limit) skips it as `plan-limit`. Every
 * skip comes before the harness starts, so a blocked key or login never costs
 * a model call.
 *
 * The secret stays in a `Secret` until the launch reveals it into the child's
 * environment (`harnessEnv`) or, in the box, into the pipe on `box enter`'s stdin
 * (`boxSecretInput`, src/core/box-inside.ts). No file, line or text darius writes
 * holds it.
 */

import type { Alert } from "../core/alerts.ts";
import { provider, type FetchImpl, type ProviderId } from "../core/key-providers.ts";
import {
  BUDGET_WARN_SHARE,
  activeBlock,
  blockPlanLogin,
  budgetState,
  checkKey,
  checkWords,
  globalLines,
  operatorAllowsOverBudget,
  keyView,
  loginBlockOf,
  parseScope,
  readMonthSpend,
  recordKeyBlock,
  resolveKey,
  scopeFlags,
  type CheckOptions,
  type KeyRecord,
  type Secret,
} from "../core/keys.ts";
import { errorMessage } from "../runtime.ts";
import { hostId } from "../core/ledger.ts";
import { loginDefaultView, operatorOrder, type LoginDefaultView } from "../core/login-default.ts";
import { loginOrderOf, type LedgerLine, type LoginOrder, type LoginSetting, type RunLoginKind } from "../core/model.ts";
import type { ChildEnv } from "../surface/headless.ts";
import type { BoxLogin } from "./box-launch.ts";
import { localWhen, type FailureClass } from "./failure.ts";
import { readPlanLogin, type PlanLogin } from "./plan-login.ts";

/** The provider of the one harness darius has: Claude Code. */
export const HARNESS_PROVIDER: ProviderId = "anthropic";

/** The warning a run without `login` gets when no key resolves (until 1.0). */
export const NO_KEY_WARNING = 'no key is set, this run uses the Claude plan login; from 1.0 a run needs a key or login = "plan"';

/** The spend limit of a key run whose profile sets no `max_usd`, in USD. */
export const DEFAULT_KEY_LIMIT_USD = 5;
/** The smallest spend limit a key run gets from its budget left. */
export const MIN_LIMIT_USD = 0.01;
/** How long a plan auth-failed block holds before darius tries the plan login again. */
export const PLAN_AUTH_RETRY_MS = 24 * 3_600_000;

/** How a run logs in, once decided. */
export type RunLogin =
  | { kind: "key"; provider: ProviderId; secret: Secret; record: KeyRecord; limitUsd: number }
  | { kind: "plan"; warning?: string };

/** The skip reasons this decision gives. `no-login` (0.147.0): no source of the order is offered by the harness. */
export type LoginSkip = "no-key" | "key-blocked" | "key-unreadable" | "budget-used-up" | "plan-limit" | "no-plan" | "plan-auth" | "no-login";

/** Where the login order of a run comes from (0.147.0): the profile, the operator's default for the workspace or for all, or nothing set. */
export type LoginFrom = "profile" | "workspace" | "global" | "built-in";

/** Why a source of the order was passed over: it cannot start now, or the harness does not offer it. */
export type PassReason = Exclude<LoginSkip, "no-login"> | "not-offered";

/** One source of the order that the run passed over, and why. `until` is the local reset time of a plan login at its limit. */
export interface PassedOver {
  source: RunLoginKind;
  reason: PassReason;
  until?: string;
}

/** The order a run takes and where it comes from. `order` is null for the built-in path (nothing set anywhere). */
export interface LoginChoice {
  order: LoginOrder | null;
  from: LoginFrom;
}

/** The one ledger line a skip asks for: a `key.blocked` with reason budget, until the reset. */
export interface BudgetBlock {
  print: string;
  detail: string;
  until: Date;
  monthlyUsd: number;
}

/** What every decision says about the order: where it came from, the order, and what it passed over. */
interface OrderFacts {
  from: LoginFrom;
  order: LoginOrder | null;
  passedOver: PassedOver[];
  /** The budget block of a key at 100 percent, passed over or the reason of the skip: `settleLogin` writes it on a real run. */
  block?: BudgetBlock;
}

export type LoginDecision =
  | ({ ok: true; login: RunLogin; alerts: Alert[] } & OrderFacts)
  | ({ ok: false; reason: LoginSkip; detail: string; alerts: Alert[] } & OrderFacts);

/** The decision for one source, before the order facts are added. */
type SourceDecision =
  | { ok: true; login: RunLogin; alerts: Alert[] }
  | { ok: false; reason: LoginSkip; detail: string; alerts: Alert[]; block?: BudgetBlock; until?: string };

export interface LoginInput {
  /** The profile's `login` (a source or an order); undefined when it names none. */
  login?: LoginSetting | undefined;
  project: string;
  now: Date;
  /** The profile's `max_usd`: the spend limit of one run, in USD. */
  maxUsd?: number | undefined;
  /** The month's spend of a key; tests inject it. */
  spend?: (print: string, now: Date, resetDay: number) => number;
  /** The login sources the run's harness offers (`HarnessAdapter.logins`); absent: both. */
  offered?: readonly RunLoginKind[] | undefined;
  /** Checks whether this host has a Claude plan login; cached per batch in run-due. Default: readPlanLogin. */
  planLogin?: (() => PlanLogin) | undefined;
}

/** Variables a plan run never sees. */
const PLAN_DROPS: readonly string[] = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];
/** Variables a key run never sees: another login that could win over the key. */
const KEY_DROPS: readonly string[] = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"];

function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function day(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** The budget left in this period, rounded down to the cent, and at least MIN_LIMIT_USD. */
function budgetLeft(monthlyUsd: number, spent: number): number {
  return Math.max(MIN_LIMIT_USD, Math.floor((monthlyUsd - spent) * 100) / 100);
}

/** The plan login: skipped while this host's plan login is blocked or absent. */
function planDecision(input: LoginInput, lines: readonly LedgerLine[], warning: string | undefined): SourceDecision {
  const block = loginBlockOf(lines, hostId(), input.now);
  if (block !== undefined) {
    const until = localWhen(new Date(block.until));
    if (block.reason === "auth-failed") {
      return {
        ok: false,
        reason: "plan-auth",
        detail: `the Claude plan login on ${hostId()} failed authentication and waits until ${until}; log in with claude and run darius key unblock plan`,
        alerts: [],
        until,
      };
    }
    return { ok: false, reason: "plan-limit", detail: `the Claude plan login on ${hostId()} hit its usage limit and resets at ${until}; plan runs wait until then, or run darius key unblock plan`, alerts: [], until };
  }
  const status = (input.planLogin ?? readPlanLogin)();
  if (status.present === false) {
    return {
      ok: false,
      reason: "no-plan",
      detail: `this host (${hostId()}) has no Claude plan login. Log in with claude, or run darius login set key`,
      alerts: [],
    };
  }
  return { ok: true, login: warning === undefined ? { kind: "plan" } : { kind: "plan", warning }, alerts: [] };
}

/** The words of a refused key, by the reason resolveKey gave. */
function refusedKey(input: LoginInput, refused: { reason: "blocked" | "unreadable"; detail: string }, record: KeyRecord | undefined): SourceDecision {
  if (refused.reason === "unreadable") return { ok: false, reason: "key-unreadable", detail: refused.detail, alerts: [] };
  const block = record === undefined ? undefined : activeBlock(keyView(globalLines(), input.now), record.fingerprint);
  if (block?.reason === "budget") return { ok: false, reason: "budget-used-up", detail: refused.detail, alerts: [] };
  return { ok: false, reason: "key-blocked", detail: refused.detail, alerts: [] };
}

/** A key run, after the budget gate: skipped at 100 percent, one alert from 80 percent, and its spend limit set. */
function budgetDecision(input: LoginInput, base: Omit<Extract<RunLogin, { kind: "key" }>, "limitUsd">): SourceDecision {
  const { record } = base;
  const runLimit = input.maxUsd ?? DEFAULT_KEY_LIMIT_USD;
  const lines = globalLines();
  const state = budgetState(keyView(lines, input.now), record.fingerprint, input.now, input.spend ?? readMonthSpend);
  if (state === undefined) return { ok: true, login: { ...base, limitUsd: runLimit }, alerts: [] };
  const login: Extract<RunLogin, { kind: "key" }> = { ...base, limitUsd: Math.min(runLimit, budgetLeft(state.budget.monthly_usd, state.spent)) };
  const { label } = provider(login.provider);
  const reset = day(state.resetAt);
  const spent = `${usd(state.spent)} of its ${usd(state.budget.monthly_usd)} budget`;
  if (state.share >= 1) {
    const fix = `Raise it (darius key budget ${login.provider} ${scopeFlags(record.scope)} <usd>) or run darius key unblock ${login.provider} ${scopeFlags(record.scope)}`;
    // The operator unblocked this period's block after the newest budget change: runs go on until the reset, at the run's own limit.
    if (operatorAllowsOverBudget(lines, record.fingerprint, state.periodStart)) return { ok: true, login: { ...base, limitUsd: runLimit }, alerts: [] };
    const detail = `the ${label} key for ${record.scope} spent ${spent} this month; it resets on ${reset}. ${fix}`;
    const block: BudgetBlock = { print: record.fingerprint, detail: `spent ${spent} this month`, until: state.resetAt, monthlyUsd: state.budget.monthly_usd };
    return { ok: false, reason: "budget-used-up", detail, alerts: [], block };
  }
  if (state.share < BUDGET_WARN_SHARE) return { ok: true, login, alerts: [] };
  const key = `key-budget:${record.fingerprint}:${day(state.periodStart)}`;
  // Sent once per key and period: `alert.sent` in `_global` (src/core/alerts.ts) ends it for every later batch.
  if (lines.some((line) => line.type === "alert.sent" && line.key === key)) return { ok: true, login, alerts: [] };
  const percent = String(Math.floor(state.share * 100));
  const alert: Alert = {
    key,
    tag: key,
    title: `${label} key at ${percent}% of its budget`,
    body: `The ${label} key for ${record.scope} on ${hostId()} spent ${spent} this month. It resets on ${reset}. At 100% its runs stop until then.`,
    url: "/",
  };
  return { ok: true, login, alerts: [alert] };
}

/** The key login for a run of the project: the key that resolves, after the budget gate, or why there is none. */
async function keyDecision(input: LoginInput): Promise<SourceDecision | { ok: false; reason: "no-key"; detail: string; alerts: Alert[]; isNoKey: true }> {
  const resolved = await resolveKey(HARNESS_PROVIDER, input.project, { now: input.now });
  if (resolved.ok) return budgetDecision(input, { kind: "key", provider: HARNESS_PROVIDER, secret: resolved.secret, record: resolved.record });
  if (resolved.reason !== "no-key") return refusedKey(input, { reason: resolved.reason, detail: resolved.detail }, resolved.record);
  return { ok: false, reason: "no-key", detail: resolved.detail, alerts: [], isNoKey: true };
}

/** One source as if it were the whole order: `plan` never a key, `key` never the plan. */
async function sourceDecision(input: LoginInput, lines: readonly LedgerLine[], source: RunLoginKind): Promise<SourceDecision> {
  if (source === "plan") return planDecision(input, lines, undefined);
  const decided = await keyDecision(input);
  if ("isNoKey" in decided) return { ok: false, reason: "no-key", detail: decided.detail, alerts: [] };
  return decided;
}

/**
 * The order of a run and where it comes from, most specific first: the profile's `login`, the
 * operator's default for the workspace, the global default, else the built-in path (order null).
 */
export function chooseLogin(input: { login?: LoginSetting | undefined; project: string; defaults: LoginDefaultView }): LoginChoice {
  if (input.login !== undefined) return { order: loginOrderOf(input.login), from: "profile" };
  const operator = operatorOrder(input.defaults, input.project);
  if (operator !== undefined) return { order: operator.order, from: operator.origin };
  return { order: null, from: "built-in" };
}

/** The words of a source in a sentence. */
function sourceName(source: RunLoginKind): string {
  return source === "plan" ? "the plan login" : "the key";
}

/** A skip of the whole order: its reason and its words. */
interface OrderSkip {
  reason: LoginSkip;
  detail: string;
}

/** One source the order tried, and why it cannot start. */
interface TriedSource {
  source: RunLoginKind;
  decided: Extract<SourceDecision, { ok: false }>;
}

/** The skip when no source of the order can start: the reason of the first source, and one sentence per source. */
function noSourceCanStart(order: LoginOrder, tried: readonly TriedSource[]): OrderSkip {
  const [first] = tried;
  if (first === undefined) return { reason: "no-login", detail: "no login can start" };
  if (tried.length === 1) return { reason: first.decided.reason, detail: first.decided.detail };
  const sentences = tried.map(({ source, decided }) => `${sourceName(source)} cannot start (${decided.reason}): ${decided.detail.replace(/\.?$/u, ".")}`);
  return { reason: first.decided.reason, detail: `no login of the order ${order.join(", ")} can start. ${sentences.join(" ")}` };
}

/** The decision for an explicit order: the first source that can start now; each one before it is passed over. */
async function orderDecision(input: LoginInput, lines: readonly LedgerLine[], choice: { order: LoginOrder; from: LoginFrom }): Promise<LoginDecision> {
  const { order, from } = choice;
  const offered = input.offered ?? ["plan", "key"];
  const passedOver: PassedOver[] = order.filter((source) => !offered.includes(source)).map((source) => ({ source, reason: "not-offered" }));
  const sources = order.filter((source) => offered.includes(source));
  const facts = { from, order, passedOver };
  if (sources.length === 0) {
    const detail = `the harness offers the logins ${offered.join(", ")}, and the login order ${order.join(", ")} (${from}) names none of them. Set another: darius login set ${offered.join(",")}`;
    return { ok: false, reason: "no-login", detail, alerts: [], ...facts };
  }
  const tried: TriedSource[] = [];
  let block: BudgetBlock | undefined;
  for (const source of sources) {
    const decided = await sourceDecision(input, lines, source);
    if (decided.ok) return block === undefined ? { ...decided, ...facts } : { ...decided, ...facts, block };
    block ??= decided.block;
    tried.push({ source, decided });
    passedOver.push(decided.until === undefined ? { source, reason: passReason(decided.reason) } : { source, reason: passReason(decided.reason), until: decided.until });
  }
  const skip = noSourceCanStart(order, tried);
  // Nothing was passed over for another source: the detail names each source, and only an unoffered one stays in the list.
  const skipped: LoginDecision = { ok: false, reason: skip.reason, detail: skip.detail, alerts: [], from, order, passedOver: passedOver.filter((entry) => entry.reason === "not-offered") };
  return block === undefined ? skipped : { ...skipped, block };
}

/** A skip reason of one source as the reason it was passed over. `no-login` never comes from one source. */
function passReason(reason: LoginSkip): PassReason {
  return reason === "no-login" ? "not-offered" : reason;
}

/** The built-in path (nothing set anywhere), unchanged since 0.146.0: the key when one resolves, else the plan with a warning. */
async function builtInDecision(input: LoginInput, lines: readonly LedgerLine[]): Promise<SourceDecision> {
  const decided = await keyDecision(input);
  if (!("isNoKey" in decided)) return decided;
  return planDecision(input, lines, NO_KEY_WARNING);
}

/**
 * The login of one run, or why it must not start. Reads the key store and the `_global`
 * ledger and writes nothing: a budget skip, or a key passed over at 100 percent of its
 * budget, carries its `block`, and the caller settles it. `lines` are the `_global` lines
 * when the caller read them already.
 */
export async function decideLogin(input: LoginInput, lines: readonly LedgerLine[] = globalLines()): Promise<LoginDecision> {
  const choice = chooseLogin({ login: input.login, project: input.project, defaults: loginDefaultView(lines) });
  if (choice.order !== null) return orderDecision(input, lines, { order: choice.order, from: choice.from });
  const decided = await builtInDecision(input, lines);
  return { ...decided, from: "built-in", order: null, passedOver: [] };
}

/**
 * Writes what a decision asked for: the budget block of a key at 100 percent, whether the run
 * skips on it or passed it over (`recordKeyBlock` writes none while a budget block is active).
 * A dry run never calls this.
 */
export function settleLogin(decision: LoginDecision, at: { now: Date; who: string }): void {
  if (decision.block === undefined) return;
  const { block } = decision;
  recordKeyBlock({ print: block.print, reason: "budget", detail: block.detail, now: at.now, who: at.who, until: block.until, monthlyUsd: block.monthlyUsd });
}

/** The variables the launch removes from the harness child's environment for this login. */
export function loginDrops(login: RunLogin): string[] {
  if (login.kind === "plan") return [...PLAN_DROPS];
  return [...KEY_DROPS, provider(login.provider).envVar];
}

/**
 * The harness child's environment for this login, from the run's own: the login's
 * variables removed, and for a key run the key in the provider's variable. `withSecret`
 * false leaves the key out: the box gets it through its secret file instead.
 */
export function harnessEnv(env: ChildEnv, login: RunLogin, withSecret: boolean): ChildEnv {
  const out: ChildEnv = { ...env };
  for (const name of loginDrops(login)) delete out[name];
  if (login.kind === "key" && withSecret) out[provider(login.provider).envVar] = login.secret.reveal();
  return out;
}

/** What the box needs for this login: the variables it never passes in, and whether the key comes on stdin. */
export function boxLogin(login: RunLogin): BoxLogin {
  if (login.kind === "plan") return { drop: [...PLAN_DROPS] };
  return { drop: loginDrops(login), secretOnStdin: true };
}

/**
 * What a boxed key run writes on `box enter`'s stdin: `{ "<VAR>": "<key>" }`. Undefined for
 * a plan run. The launch writes it into a pipe and closes it; nothing is written to disk.
 */
export function boxSecretInput(login: RunLogin): string | undefined {
  if (login.kind === "plan") return undefined;
  return JSON.stringify({ [provider(login.provider).envVar]: login.secret.reveal() });
}

/**
 * The spend limit a launch gets (`--max-budget-usd`): a key run's `limitUsd`, else the
 * profile's `max_usd` for a plan run, else none.
 */
export function runLimitUsd(login: RunLogin, maxUsd: number | undefined): number | undefined {
  return login.kind === "key" ? login.limitUsd : maxUsd;
}

/** The key's fingerprint for a key run, else undefined. */
export function loginKey(login: RunLogin): string | undefined {
  return login.kind === "key" ? login.record.fingerprint : undefined;
}

/**
 * What a login or limit failure leaves behind (src/runner/failure.ts): a rejected key is
 * checked live once, and a confirmed rejection blocks it (checkKey); no credit blocks the
 * key; the plan's limit blocks this host's plan login until its reset; a rate limit blocks
 * nothing. Each block is one ledger line and one alert. Returns a note for the report.
 */
export async function recordLoginFailure(login: RunLogin, failure: FailureClass, at: { now: Date; who: string; fetchImpl?: FetchImpl | undefined }): Promise<string | undefined> {
  const { now, who } = at;
  try {
    if (failure.reason === "plan-limit" && failure.until !== undefined) {
      blockPlanLogin({ until: failure.until, detail: failure.text, now, who });
      return undefined;
    }
    if (login.kind !== "key") return undefined;
    if (failure.reason === "no-credit") {
      // A no-credit block ends after a day, so darius tries the key again once a day: a start with no credit costs nothing.
      const block = { print: login.record.fingerprint, reason: "no-credit" as const, detail: failure.text, now, who };
      recordKeyBlock(failure.until === undefined ? block : { ...block, until: failure.until });
      return undefined;
    }
    if (failure.reason !== "key-rejected") return undefined;
    const options: CheckOptions = { live: true, now: () => now };
    if (at.fetchImpl !== undefined) options.fetchImpl = at.fetchImpl;
    const checked = await checkKey(login.provider, parseScope(login.record.scope), options);
    return checked.ok ? `the key check after the rejection says: ${checkWords(checked.check)}` : `the key check after the rejection could not run: ${checked.detail}`;
  } catch (cause) {
    return `cannot record the ${failure.reason} block: ${errorMessage(cause)}`;
  }
}

/**
 * Records that this host's Claude plan login failed authentication (expired OAuth token or
 * logged out) by blocking the plan login for 24 hours. Later runs then skip or take the next
 * login of their order until the operator logs in and unblocks it, or the wait ends.
 */
export function recordPlanAuthFailure(login: RunLogin, detail: string, at: { now: Date; who: string }): string | undefined {
  if (login.kind !== "plan") return undefined;
  try {
    const until = new Date(at.now.getTime() + PLAN_AUTH_RETRY_MS);
    blockPlanLogin({ until, detail, now: at.now, who: at.who, reason: "auth-failed" });
    return undefined;
  } catch (cause) {
    return `cannot record the plan auth-failed block: ${errorMessage(cause)}`;
  }
}
