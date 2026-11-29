/**
 * The login state as `darius login show`, `GET /api/login.json` and Settings, Keys
 * read it (0.147.0, docs/keys.md): the operator's login defaults, this machine's plan
 * login and the plan blocks of every machine. Reads only. The plan login comes from
 * `claude auth status` (src/runner/plan-login.ts), which keeps three fields and drops
 * the rest; the web reads it through a cache of a minute, so a page never waits for
 * the harness more than once a minute.
 */

import type { LoginDefaultRow, LoginStatus, PlanBlockRow, PlanLoginState } from "./api.ts";
import { globalLines, loginBlockOf } from "../core/keys.ts";
import { hostId } from "../core/ledger.ts";
import { loginDefaultView, type LoginDefault } from "../core/login-default.ts";
import type { LedgerLine } from "../core/model.ts";
import { listProjects } from "../core/store.ts";
import { claudeHarness } from "../harness/claude.ts";
import { readPlanLogin, type PlanLogin } from "../runner/plan-login.ts";

/** The one read address of the login state. */
export const LOGIN_JSON_PATH = "/api/login.json";

/** How long the web keeps the plan login it read. */
export const PLAN_LOGIN_CACHE_MS = 60_000;

const WORKSPACE_PREFIX = "workspace:";

function defaultRow(entry: LoginDefault): LoginDefaultRow {
  const workspace = entry.scope.startsWith(WORKSPACE_PREFIX) ? entry.scope.slice(WORKSPACE_PREFIX.length) : null;
  return { workspace, order: [...entry.order], at: entry.at, host: entry.host };
}

/** The hosts that ever blocked their plan login, in ledger order, without repeats. */
function blockHosts(lines: readonly LedgerLine[]): string[] {
  return [...new Set(lines.filter((line) => line.type === "login.blocked").map((line) => line.host))];
}

/** The plan block in force of every host, this host's first, from the `_global` lines. */
function planBlocks(lines: readonly LedgerLine[], now: Date): PlanBlockRow[] {
  return blockHosts(lines).flatMap((host) => {
    const block = loginBlockOf(lines, host, now);
    return block === undefined ? [] : [{ host, until: block.until, detail: block.detail }];
  });
}

/** Only the three fields a page and `--json` may hold. */
function planState(login: PlanLogin): PlanLoginState {
  return { present: login.present, plan: login.plan, method: login.method };
}

/** The login state from these lines and this plan login. Pure: tests give both. */
export function loginStatusOf(input: { lines: readonly LedgerLine[]; planLogin: PlanLogin; now: Date; host: string; workspaces: string[] }): LoginStatus {
  const view = loginDefaultView(input.lines);
  const blocks = planBlocks(input.lines, input.now);
  return {
    host: input.host,
    defaults: { global: view.global === null ? null : defaultRow(view.global), workspaces: view.workspaces.map(defaultRow) },
    planLogin: planState(input.planLogin),
    planBlock: blocks.find((block) => block.host === input.host) ?? null,
    otherBlocks: blocks.filter((block) => block.host !== input.host),
    workspaces: input.workspaces,
    sources: [...claudeHarness.logins],
  };
}

/** The login state now, with a fresh read of the plan login. */
export function collectLogin(now: Date = new Date(), planLogin: PlanLogin = readPlanLogin()): LoginStatus {
  return loginStatusOf({ lines: globalLines(), planLogin, now, host: hostId(), workspaces: listProjects() });
}

let cached: { at: number; login: PlanLogin } | null = null;

/** The plan login, read at most once per PLAN_LOGIN_CACHE_MS for the web. */
function cachedPlanLogin(now: number): PlanLogin {
  if (cached !== null && now - cached.at < PLAN_LOGIN_CACHE_MS) return cached.login;
  cached = { at: now, login: readPlanLogin() };
  return cached.login;
}

/** The login state for the web: the defaults and blocks fresh, the plan login from the cache. */
export function webLogin(now: Date = new Date()): LoginStatus {
  return collectLogin(now, cachedPlanLogin(now.getTime()));
}
