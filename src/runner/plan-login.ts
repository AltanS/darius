/**
 * Whether this host has a Claude plan login (0.147.0, docs/keys.md, "darius login"):
 * `claude auth status --json`, run through the harness's binary resolution with a short
 * timeout. Only three fields of its answer are kept: `loggedIn`, `authMethod` and
 * `subscriptionType`. Every other field (the account email, the organization) is
 * dropped here and never reaches an output.
 *
 * The child runs without ANTHROPIC_API_KEY and ANTHROPIC_AUTH_TOKEN, as a plan run
 * does (src/runner/login.ts), so the answer is about the plan login itself. A missing
 * binary, a timeout, a crash or an answer that is not the JSON object is "not known",
 * never an error.
 */

import { spawnSync } from "node:child_process";

import { loadConfigIfPresent } from "../core/config.ts";
import { readLoginDefaults } from "../core/login-default.ts";
import { findMarker } from "../core/marker.ts";
import { withoutMultiplexerMarkers } from "../core/multiplexer-env.ts";
import { loginOrderOf, type JsonValue } from "../core/model.ts";
import { harnessById } from "../harness/registry.ts";

/** How long `claude auth status` may take before the answer is "not known". */
export const PLAN_LOGIN_TIMEOUT_MS = 5_000;

/** The plan login of this host: `present` is null when darius could not tell. */
export interface PlanLogin {
  present: boolean | null;
  /** `subscriptionType`, such as `max` or `pro`; null when the answer has none. */
  plan: string | null;
  /** `authMethod`; null when the answer has none. */
  method: string | null;
}

/** The answer when darius cannot tell. */
export const PLAN_LOGIN_UNKNOWN: PlanLogin = { present: null, plan: null, method: null };

/** A short word of the answer kept as it is: letters, digits, dot, dash and underscore, at most 40. Anything else is dropped. */
const SAFE_WORD = /^[A-Za-z0-9._-]{1,40}$/u;

function isObject(value: JsonValue): value is { readonly [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: JsonValue | undefined): value is string {
  return typeof value === "string";
}

function safeWord(value: JsonValue | undefined): string | null {
  return isText(value) && SAFE_WORD.test(value) ? value : null;
}

/** The plan login from the stdout of `claude auth status --json`; unknown when it is not the JSON object with `loggedIn`. */
export function parseAuthStatus(stdout: string): PlanLogin {
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return PLAN_LOGIN_UNKNOWN;
  }
  if (!isObject(parsed) || (parsed.loggedIn !== true && parsed.loggedIn !== false)) return PLAN_LOGIN_UNKNOWN;
  return { present: parsed.loggedIn, plan: safeWord(parsed.subscriptionType), method: safeWord(parsed.authMethod) };
}

/** The Claude Code binary on this host: `[runner] claude`, else `$DARIUS_CLAUDE`, else `claude` on PATH. */
export function planLoginBin(): string {
  const harness = harnessById("claude");
  if (harness === undefined) throw new Error("darius has no claude harness adapter");
  return harness.resolveBin(loadConfigIfPresent()?.runner.claude);
}

/** Runs `<bin> auth status --json` and reads its answer; unknown on any failure. */
export function readPlanLogin(input: { bin?: string; timeoutMs?: number } = {}): PlanLogin {
  let bin: string;
  try {
    bin = input.bin ?? planLoginBin();
  } catch {
    return PLAN_LOGIN_UNKNOWN;
  }
  const env = withoutMultiplexerMarkers(process.env);
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  const ran = spawnSync(bin, ["auth", "status", "--json"], { encoding: "utf8", timeout: input.timeoutMs ?? PLAN_LOGIN_TIMEOUT_MS, env, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 });
  if (ran.error !== undefined || ran.signal !== null) return PLAN_LOGIN_UNKNOWN;
  return parseAuthStatus(ran.stdout);
}

/** The plan login in words: `present (max)`, `not present` or `not known`. */
export function planLoginWords(login: PlanLogin): string {
  if (login.present === null) return "not known";
  if (!login.present) return "not present";
  return login.plan === null ? "present" : `present (${login.plan})`;
}

/** What names the plan login: the operator defaults, and the profiles of the marker at `cwd`. */
function planNamers(cwd: string): string[] {
  const defaults = readLoginDefaults();
  const named = [defaults.global, ...defaults.workspaces].flatMap((entry) => (entry !== null && entry.order.includes("plan") ? [`the ${entry.scope === "global" ? "global" : entry.scope.replace("workspace:", "workspace ")} default`] : []));
  let profiles: string[] = [];
  try {
    const marker = findMarker(cwd);
    profiles = Object.entries(marker?.profiles ?? {}).flatMap(([name, fields]) => (fields.login !== undefined && loginOrderOf(fields.login).includes("plan") ? [`profile ${name}`] : []));
  } catch {
    // A marker that does not parse has its own doctor line.
  }
  return [...named, ...profiles];
}

/**
 * The doctor line of the plan login (0.147.0): one warning when an operator default or a
 * profile of the marker here names `plan` and this host has no plan login. The harness is
 * asked only then, once per doctor call. Nothing when darius cannot tell.
 */
export function planDoctorLines(input: { cwd: string; read?: () => PlanLogin }): string[] {
  const namers = planNamers(input.cwd);
  if (namers.length === 0) return [];
  const login = (input.read ?? readPlanLogin)();
  if (login.present !== false) return [];
  return [`WARN: ${namers.join(", ")} name${namers.length === 1 ? "s" : ""} the plan login, and this host has no Claude plan login: those runs skip or take the next login of their order. Log in with claude, or run darius login set key`];
}
