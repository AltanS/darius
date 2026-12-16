/**
 * Keys and cost on the run path (0.146.0, docs/keys.md): which login a run uses
 * on each launch path (src/runner/login.ts), the harness child's environment,
 * the `run.cost` line for each outcome and for a resume (src/core/run-cost.ts),
 * the budget gate, the failure classes of issue 3 (src/runner/failure.ts), the
 * plan login block and its end, the new skip reasons, and a leak check that
 * greps every file darius wrote for the key.
 *
 * The real `claude` is never started: DARIUS_CLAUDE points at a fake that
 * records its argv and the login variables it got, under FAKE_CLAUDE_LOG (outside
 * the store), acts per FAKE_CLAUDE_MODE and prints FAKE_RESULT as its result
 * JSON. Every key here is a fake built at run time. No test touches the network:
 * the live key check after a rejection runs on an injected fetch.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseArgs } from "../src/cli/args.ts";
import { makeKeyCommand } from "../src/cli/key.ts";
import type { Command } from "../src/cli/registry.ts";
import { runDueCommand } from "../src/cli/run-due.ts";
import { costWords, runCommand } from "../src/cli/run.ts";
import { ledgerAlerts } from "../src/core/alerts.ts";
import { loadConfigIfPresent } from "../src/core/config.ts";
import type { CheckRequest, CheckResponse, FetchImpl } from "../src/core/key-providers.ts";
import { keyDoctorLines } from "../src/core/key-doctor.ts";
import { fingerprint, GLOBAL_SCOPE, keysFile, loginBlockOf, monthSpend, Secret, setBudget, setKey, workspaceScope } from "../src/core/keys.ts";
import { appendLine, hostId, readLedger } from "../src/core/ledger.ts";
import { decodeMarker } from "../src/core/marker.ts";
import type { JsonValue, LedgerLine, Policy, Ritual } from "../src/core/model.ts";
import { GLOBAL_PROJECT, getBlobText, openProject } from "../src/core/store.ts";
import { ulid } from "../src/core/ulid.ts";
import { writeLink } from "../src/core/links.ts";
import { claudeHarness } from "../src/harness/claude.ts";
import { classifyFailure, parsePlanReset, PLAN_BLOCK_FALLBACK_MS } from "../src/runner/failure.ts";
import { runHarnessCheck } from "../src/runner/harness-check.ts";
import { boxLogin, boxSecretInput, DEFAULT_KEY_LIMIT_USD, harnessEnv, NO_KEY_WARNING } from "../src/runner/login.ts";
import { skipAlerts, type BatchReport, type RitualEntry } from "../src/runner/report.ts";
import { hcCommand, runDue, scrubSecret, viewRun, type RunDueOptions } from "../src/runner/run-due.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-run-keys-"));
const STATE = join(SANDBOX, "state");
const CONFIG = join(SANDBOX, "config");
process.env.DARIUS_STATE_DIR = STATE;
process.env.DARIUS_CONFIG_DIR = CONFIG;
mkdirSync(CONFIG, { recursive: true });
// The suite has no bwrap; these runs are about the login, not the box (test/box-real.test.ts proves the box).
writeFileSync(join(CONFIG, "config.toml"), '[run]\nsandbox = "off"\n');
delete process.env.DARIUS_PROJECT;
delete process.env.DARIUS_RUN;
delete process.env.DARIUS_RUN_POLICY;
process.env.CLAUDE_CONFIG_DIR = join(SANDBOX, "claude-home");
process.env.DARIUS_HERDR = join(SANDBOX, "no-herdr");
process.env.DARIUS_HC = join(SANDBOX, "no-hc");

const REPO = join(import.meta.dirname, "..");
const BIN = join(SANDBOX, "bin");
const FAKE_LOG = join(SANDBOX, "claude-log");
const FAKE_RESULT = join(SANDBOX, "fake-result.json");
mkdirSync(BIN, { recursive: true });
mkdirSync(FAKE_LOG, { recursive: true });
symlinkSync(join(REPO, "bin", "darius"), join(BIN, "darius"));
process.env.PATH = `${BIN}:${process.env.PATH ?? ""}`;
process.env.FAKE_CLAUDE_LOG = FAKE_LOG;
process.env.FAKE_RESULT = FAKE_RESULT;

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

const BASH =
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, "bash"))
    .find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/bash";

const LOGIN_VARS = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN"];

const FAKE_CLAUDE = join(BIN, "fake-claude");
writeFileSync(
  FAKE_CLAUDE,
  `#!${BASH}
set -uo pipefail
if [ "\${1:-}" = --version ]; then printf '%s (Claude Code)\\n' "\${FAKE_CLAUDE_VERSION:-2.1.999}"; exit 0; fi
if [ "\${1:-}" = auth ]; then
  case "\${FAKE_AUTH_MODE:-present}" in
    present) printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n'; exit 0 ;;
    absent) printf '{"loggedIn":false,"authMethod":"none"}\\n'; exit 1 ;;
    unknown) printf 'not json\\n'; exit 0 ;;
  esac
fi
base="$FAKE_CLAUDE_LOG/\${DARIUS_RUN:-no-run}"
mkdir -p "$base"
log="$base/$(ls "$base" | wc -l | tr -d ' ')"
mkdir -p "$log"
printf '%s\\0' "$@" > "$log/argv"
if [ -n "\${FAKE_STDERR:-}" ]; then cat "$FAKE_STDERR" >&2; fi
for v in ${LOGIN_VARS.join(" ")}; do
  if printenv "$v" >/dev/null; then printenv "$v" | tr -d '\\n' > "$log/$v"; fi
done
if [ "$DARIUS_PROJECT" = _global ]; then
  main="$(printf '%s' "\${2:-}" | grep -o 'touch [^ ]*' | sed -n 1p | cut -d' ' -f2)"
  printf '{"tool_name":"Bash","tool_input":{"command":"touch %s"},"session_id":"fake-check"}' "$main" | darius policy-check --policy "$DARIUS_RUN_POLICY" >/dev/null || true
  cat "$FAKE_RESULT"
  exit 0
fi
case "\${FAKE_CLAUDE_MODE:-complete}" in
  complete)
    printf 'ok\\n\`\`\`darius-result\\n{"v":1,"status":"ok","summary":"ok"}\\n\`\`\`\\n' \\
      | darius run complete "$DARIUS_RUN" --project "$DARIUS_PROJECT" --outcome complete --findings-stdin --who claude:fake >/dev/null ;;
  plan-auth-fail)
    if [ -n "\${ANTHROPIC_API_KEY:-}" ]; then
      printf 'ok\\n\`\`\`darius-result\\n{"v":1,"status":"ok","summary":"key fallback ok"}\\n\`\`\`\\n' \\
        | darius run complete "$DARIUS_RUN" --project "$DARIUS_PROJECT" --outcome complete --findings-stdin --who claude:fake >/dev/null
      printf '{"type":"result","subtype":"success","is_error":false,"session_id":"fake-key-session","total_cost_usd":0.01,"num_turns":1,"duration_ms":50,"result":"done"}\\n'
      exit 0
    fi
    printf '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":401,"api_error_type":"authentication_error","session_id":"fake-plan-expired","total_cost_usd":0,"num_turns":1,"duration_ms":20,"result":"Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue."}\\n'
    exit 1 ;;
  hold)
    darius run hold "$DARIUS_RUN" --project "$DARIUS_PROJECT" --question "may I push?" --who claude:fake >/dev/null ;;
  *) : ;;
esac
cat "$FAKE_RESULT"
exit "\${FAKE_EXIT:-0}"
`,
);
chmodSync(FAKE_CLAUDE, 0o755);
process.env.DARIUS_CLAUDE = FAKE_CLAUDE;
appendLine(openProject(GLOBAL_PROJECT, { create: true }), { who: "test", type: "harness.checked", harness: "claude", version: "2.1.999", outcome: "passed" });

// --- helpers ----------------------------------------------------------------------------

function fakeKey(): string {
  return `sk-ant-test-${randomBytes(20).toString("hex")}`;
}

/** What the fake prints as its result, and how it acts. */
function fake(mode: string, result: FakeResult, exit = 0): void {
  process.env.FAKE_CLAUDE_MODE = mode;
  process.env.FAKE_EXIT = String(exit);
  writeFileSync(FAKE_RESULT, `${JSON.stringify({ type: "result", session_id: "fake-session", ...result })}\n`);
}

const OK_RESULT = { is_error: false, total_cost_usd: 0.0123, num_turns: 3, duration_ms: 4567, result: "done" };

/** A result JSON object of the fake. */
interface FakeResult {
  [key: string]: JsonValue;
}

function errorResult(status: number, type: string | null, text: string): FakeResult {
  return { subtype: "success", is_error: true, terminal_reason: "api_error", api_error_status: status, api_error_type: type, total_cost_usd: 0, num_turns: 1, result: text };
}

const POLICY: Policy = { mode: "report", may: ["Bash(darius *)"], hold: ["git push"] };

function seedRitual(project: string, slug = "heartbeat", policy: Policy = POLICY): void {
  const now = new Date().toISOString();
  const header: Ritual = { id: ulid(), kind: "ritual", slug, title: "Heartbeat", created: now, updated: now, tags: [], cadence: "1d", anchor: "due", policy };
  openProject(project, { create: true }).writeItem({ header, body: "Complete the run.\n" }, { who: "test" });
}

/** A linked checkout of `project` with a v2 marker. */
function linkedCheckout(project: string, marker: string): string {
  const dir = join(SANDBOX, `${project}-checkout`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), `project = "${project}"\n${marker}`);
  writeLink(project, dir);
  return dir;
}

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(command: Command, argv: string[], stdin?: string): Promise<CliRun> {
  const args = parseArgs(argv);
  if (stdin !== undefined) args.stdin = stdin;
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...parts: string[]) => out.push(parts.join(" "));
  console.error = (...parts: string[]) => err.push(parts.join(" "));
  try {
    const code = await command.run(args);
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
  }
}

/** One batch of `project` through runDue, as `run now` takes it, with an injected fetch for the key check. */
async function batch(project: string, options: { clock?: Date; fetchImpl?: FetchImpl; only?: string } = {}): Promise<BatchReport> {
  const inject: NonNullable<RunDueOptions["inject"]> = { cfg: loadConfigIfPresent(), s3: null };
  if (options.fetchImpl !== undefined) inject.fetchImpl = options.fetchImpl;
  const run: Parameters<typeof runDue>[0] = { projects: [project], isDryRun: false, who: "test", timeoutMs: 60_000, now: {}, inject };
  if (options.clock !== undefined) run.clock = options.clock;
  if (options.only !== undefined) run.only = options.only;
  return (await runDue(run)).report;
}

function entries(report: BatchReport): RitualEntry[] {
  return report.projects.flatMap((project) => project.rituals);
}

function only(report: BatchReport): RitualEntry {
  const [entry] = entries(report);
  assert.ok(entry !== undefined, JSON.stringify(report));
  return entry;
}

/** The login variables the fake got at its newest launch of `run`. */
/** The login variables one launch got, by name; undefined when it had none. */
interface LoginSeen {
  [name: string]: string | undefined;
}

function childLogin(run: string): LoginSeen {
  const base = join(FAKE_LOG, run);
  const launches = readdirSync(base).map(Number).toSorted((a, b) => a - b);
  const dir = join(base, String(launches.at(-1)));
  const seen: LoginSeen = {};
  for (const name of LOGIN_VARS) seen[name] = existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : undefined;
  return seen;
}

function fakeArgv(run: string): string[] {
  const base = join(FAKE_LOG, run);
  const launches = readdirSync(base).map(Number).toSorted((a, b) => a - b);
  return readFileSync(join(base, String(launches.at(-1)), "argv"), "utf8").split("\0").slice(0, -1);
}

function launchCount(): number {
  return readdirSync(FAKE_LOG).length;
}

function linesOf(project: string, type: string): LedgerLine[] {
  return readLedger(openProject(project)).filter((line) => line.type === type);
}

function globalLinesOf(type: string): LedgerLine[] {
  return readLedger(openProject(GLOBAL_PROJECT)).filter((line) => line.type === type);
}

/** Fresh key state: no key file, and the timer's environment holds every other login. */
function freshLogins(): void {
  rmSync(join(CONFIG, "keys"), { recursive: true, force: true });
  process.env.ANTHROPIC_API_KEY = "timer-env-key-placeholder";
  process.env.ANTHROPIC_AUTH_TOKEN = "timer-env-auth-placeholder";
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "timer-env-oauth-placeholder";
}

async function globalKey(): Promise<string> {
  const secret = fakeKey();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret });
  return secret;
}

/** A fetch that answers every request with one status. */
/** A fake fetch and the URLs it was asked for. */
interface FakeFetch {
  fetchImpl: FetchImpl;
  calls: string[];
}

function answering(status: number): FakeFetch {
  const calls: string[] = [];
  const fetchImpl: FetchImpl = async (url: string, _init: CheckRequest): Promise<CheckResponse> => {
    calls.push(url);
    return { status, text: async () => "{}" };
  };
  return { fetchImpl, calls };
}

// --- which login, on each launch path ---------------------------------------------------

test("no key and no login field: the run uses the plan login with one warning, and the child sees no API key or auth token from the timer's environment", async () => {
  freshLogins();
  seedRitual("lk-plan-default");
  fake("complete", OK_RESULT);
  const entry = only(await batch("lk-plan-default"));
  assert.equal(entry.end, "complete", JSON.stringify(entry));
  assert.equal(entry.login, "plan");
  assert.deepEqual(entry.warnings, [NO_KEY_WARNING]);
  const child = childLogin(entry.run ?? "");
  assert.equal(child.ANTHROPIC_API_KEY, undefined, "the timer's key does not reach a plan run");
  assert.equal(child.ANTHROPIC_AUTH_TOKEN, undefined);
  assert.equal(child.CLAUDE_CODE_OAUTH_TOKEN, "timer-env-oauth-placeholder", "the plan's own login stays");
  const [cost] = linesOf("lk-plan-default", "run.cost");
  assert.equal(cost?.run, entry.run);
  assert.equal(cost?.item, "ritual/heartbeat");
  assert.equal(cost?.login, "plan");
  assert.equal(cost?.cost_source, "notional", "a plan figure is an API-equivalent, not a bill");
  assert.equal(cost?.cost_usd, 0.0123);
  assert.equal(cost?.key, undefined);
  assert.equal(cost?.provider, "anthropic");
  assert.equal(cost?.turns, 3);
  assert.ok(Number.isInteger(cost?.duration_ms), "a whole number of milliseconds");
  assert.notEqual(cost?.duration_ms, 4567, "0.151.0: the wall time darius measured, not the harness's figure for its last turn");
  assert.equal(cost?.results, 1);
  assert.equal(cost?.session_total_usd, 0.0123);
  assert.equal(cost?.session_id, "fake-session");
});

test("a global key and no login field: the key goes into the harness child's environment only, the other logins are removed, and run.cost names the key", async () => {
  freshLogins();
  const secret = await globalKey();
  seedRitual("lk-key-default");
  fake("complete", OK_RESULT);
  const entry = only(await batch("lk-key-default"));
  assert.equal(entry.end, "complete", JSON.stringify(entry));
  assert.equal(entry.login, "key");
  assert.equal(entry.key, fingerprint(secret));
  assert.equal(entry.warnings, undefined);
  const run = entry.run ?? "";
  assert.deepEqual(childLogin(run), { ANTHROPIC_API_KEY: secret, CLAUDE_CODE_OAUTH_TOKEN: undefined, ANTHROPIC_AUTH_TOKEN: undefined });
  assert.equal(process.env.ANTHROPIC_API_KEY, "timer-env-key-placeholder", "darius's own environment is not changed");
  const [cost] = linesOf("lk-key-default", "run.cost");
  assert.equal(cost?.login, "key");
  assert.equal(cost?.key, fingerprint(secret));
  assert.equal(cost?.cost_source, "harness");
  const view = viewRun(readLedger(openProject("lk-key-default")), run);
  assert.deepEqual(view.cost, { usd: 0.0123, source: "harness" });
  assert.equal(view.login, "key");
  assert.equal(view.key, fingerprint(secret));
  const shown = await runCli(runCommand, ["show", run, "--project", "lk-key-default", "--json"]);
  const json = JSON.parse(shown.stdout);
  assert.deepEqual(json.cost, { usd: 0.0123, source: "harness" });
  assert.equal(json.login, "key");
  assert.equal(json.key, fingerprint(secret));
  const listed = JSON.parse((await runCli(runCommand, ["list", "--project", "lk-key-default", "--json"])).stdout);
  assert.deepEqual(listed.runs[0].cost, { usd: 0.0123, source: "harness" });
  const text = await runCli(runCommand, ["show", run, "--project", "lk-key-default"]);
  assert.match(text.stdout, new RegExp(`^cost: \\$0\\.0123 \\(API key ${fingerprint(secret)}\\)$`, "mu"));
  assert.equal(costWords({ cost: { usd: 0.5, source: "notional" }, login: "plan", key: null }), "cost: $0.5000, an API-equivalent figure, not billed (Claude plan login)");
  assert.equal(costWords({ cost: null, login: null, key: null }), "cost: unknown (login not recorded)");
});

test('login = "plan" in the profile: the plan login with no warning, though a key is set', async () => {
  freshLogins();
  await globalKey();
  linkedCheckout("lk-plan", 'v = 2\n[profiles.planned]\nlogin = "plan"\n[defaults]\nritual = "planned"\n');
  seedRitual("lk-plan");
  fake("complete", OK_RESULT);
  const entry = only(await batch("lk-plan"));
  assert.equal(entry.end, "complete", JSON.stringify(entry));
  assert.equal(entry.login, "plan");
  assert.equal(entry.warnings, undefined);
  assert.equal(childLogin(entry.run ?? "").ANTHROPIC_API_KEY, undefined);
});

test('login = "key" with no key skips as no-key before any launch; there is no fallback to the plan', async () => {
  freshLogins();
  linkedCheckout("lk-nokey", 'v = 2\n[profiles.keyed]\nlogin = "key"\n[defaults]\nritual = "keyed"\n');
  seedRitual("lk-nokey");
  fake("complete", OK_RESULT);
  const before = launchCount();
  const report = await batch("lk-nokey");
  const entry = only(report);
  assert.equal(entry.action, "skipped");
  assert.equal(entry.reason, "no-key");
  assert.match(entry.detail ?? "", /no Anthropic key for lk-nokey .*darius key set anthropic/u);
  assert.equal(launchCount(), before, "the harness never started");
  assert.equal(report.ok, false, "no-key is a failing skip");
  assert.equal(skipAlerts(report.projects[0] ?? { project: "", syncBefore: "", syncAfter: "", rituals: [] }, report).length, 1, "a config problem: one alert per ritual and day, as other failing skips");
});

test("a blocked key skips as key-blocked with the block's words and an unreadable key as key-unreadable; neither falls back to the plan, nor starts the harness", async () => {
  freshLogins();
  const secret = await globalKey();
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "key.blocked", fingerprint: fingerprint(secret), reason: "rejected", detail: "HTTP 401" });
  seedRitual("lk-blocked");
  fake("complete", OK_RESULT);
  const before = launchCount();
  const blocked = only(await batch("lk-blocked"));
  assert.equal(blocked.reason, "key-blocked");
  assert.match(blocked.detail ?? "", /blocked: rejected by the provider/u);
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "key.unblocked", fingerprint: fingerprint(secret), by: "operator" });
  chmodSync(keysFile(), 0o644);
  const unreadable = only(await batch("lk-blocked"));
  assert.equal(unreadable.reason, "key-unreadable");
  assert.match(unreadable.detail ?? "", /chmod 600/u);
  chmodSync(keysFile(), 0o600);
  assert.equal(launchCount(), before);
});

test("run now, run resume and run follow-up take the same login; a resume writes one more run.cost and the run's cost is the sum; a key run's herdr profile falls back to headless", async () => {
  freshLogins();
  const secret = await globalKey();
  const project = "lk-paths";
  linkedCheckout(project, 'v = 2\n[profiles.tab]\nsurface = "herdr"\npermissions = "skip"\n[defaults]\nritual = "tab"\nfollow_up = "tab"\n');
  seedRitual(project, "heartbeat", { ...POLICY, mode: "act" });
  fake("hold", { ...OK_RESULT, total_cost_usd: 0.002 });
  const now = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"]);
  const held = JSON.parse(now.stdout).projects[0].rituals[0];
  assert.equal(held.end, "held", now.stdout);
  assert.equal(held.surface, "headless");
  assert.match(held.warnings.join("\n"), /surface-fallback: a run with an API key runs headless, not in a herdr tab/u);
  assert.equal(childLogin(held.run).ANTHROPIC_API_KEY, secret);
  assert.equal((await runCli(runCommand, ["answer", held.run, "1", "yes", "--project", project])).code, 0);
  fake("complete", { ...OK_RESULT, total_cost_usd: 0.01 });
  const resumed = await runCli(runCommand, ["resume", held.run, "--project", project, "--json"]);
  const entry = JSON.parse(resumed.stdout).projects[0].rituals[0];
  assert.equal(entry.end, "complete", resumed.stdout);
  assert.equal(entry.resumed, true);
  assert.equal(childLogin(held.run).ANTHROPIC_API_KEY, secret, "the resumed launch got the key too");
  const costs = linesOf(project, "run.cost").filter((line) => line.run === held.run);
  assert.equal(costs.length, 2, "one run.cost per harness exit");
  const view = viewRun(readLedger(openProject(project)), held.run);
  assert.ok(Math.abs((view.cost?.usd ?? 0) - 0.012) < 1e-9, JSON.stringify(view.cost));

  fake("complete", OK_RESULT);
  const parent: string = held.run;
  const followed = await runCli(runCommand, ["follow-up", parent, "--project", project, "--json", "--grant", "date"]);
  const child = JSON.parse(followed.stdout).projects[0].rituals[0];
  assert.equal(child.end, "complete", followed.stdout);
  assert.equal(child.surface, "headless", "a follow-up with a key runs headless, with the warning");
  assert.match(child.warnings.join("\n"), /surface-fallback: a run with an API key runs headless/u);
  assert.equal(childLogin(child.run).ANTHROPIC_API_KEY, secret);
});

test("run.cost is written for a failed run too, and for a held one", async () => {
  freshLogins();
  seedRitual("lk-failed");
  fake("silent", { ...OK_RESULT, total_cost_usd: 0.004 });
  const failed = only(await batch("lk-failed"));
  assert.equal(failed.end, "failed");
  const [cost] = linesOf("lk-failed", "run.cost");
  assert.equal(cost?.run, failed.run);
  assert.equal(cost?.cost_usd, 0.004);
  seedRitual("lk-held");
  fake("hold", { is_error: false, result: "held" });
  const held = only(await batch("lk-held"));
  assert.equal(held.end, "held");
  const [none] = linesOf("lk-held", "run.cost");
  assert.equal(none?.cost_source, "none", "no figure: source none, no cost_usd");
  assert.equal(none?.cost_usd, undefined);
  assert.equal(viewRun(readLedger(openProject("lk-held")), held.run ?? "").cost, null);
});

test("the harness check logs in as a run: a key in the check's child only, a run.cost in _global, and a blocked key makes no model call", async () => {
  freshLogins();
  const secret = await globalKey();
  fake("complete", { is_error: false, total_cost_usd: 0.0004, result: "checked" });
  const global = openProject(GLOBAL_PROJECT);
  const check = await runHarnessCheck({ harness: claudeHarness, bin: FAKE_CLAUDE, version: "2.1.950", global, who: "test" });
  assert.equal(check.login, "key");
  assert.equal(childLogin(check.run ?? "").ANTHROPIC_API_KEY, secret);
  assert.equal(childLogin(check.run ?? "").CLAUDE_CODE_OAUTH_TOKEN, undefined);
  const cost = globalLinesOf("run.cost").find((line) => line.run === check.run);
  assert.equal(cost?.key, fingerprint(secret));
  assert.equal(cost?.cost_usd, 0.0004);
  appendLine(global, { who: "test", type: "key.blocked", fingerprint: fingerprint(secret), reason: "no-credit", detail: "none left" });
  const before = launchCount();
  const blocked = await runHarnessCheck({ harness: claudeHarness, bin: FAKE_CLAUDE, version: "2.1.951", global, who: "test" });
  assert.equal(blocked.outcome, "inconclusive");
  assert.match(blocked.detail ?? "", /^key-blocked: /u);
  assert.equal(launchCount(), before, "no model call for a blocked key");
  appendLine(global, { who: "test", type: "key.unblocked", fingerprint: fingerprint(secret), by: "operator" });
});

test("harnessEnv: a plan run loses the key and the auth token, a key run gets the key and loses the other logins; the box gets no key in its env", () => {
  const env = { PATH: "/bin", ANTHROPIC_API_KEY: "a", ANTHROPIC_AUTH_TOKEN: "b", CLAUDE_CODE_OAUTH_TOKEN: "c" };
  assert.deepEqual(harnessEnv(env, { kind: "plan" }, true), { PATH: "/bin", CLAUDE_CODE_OAUTH_TOKEN: "c" });
  const secret = fakeKey();
  const record = { id: "k1", provider: "anthropic" as const, scope: "global", label: "", kind: "api_key" as const, fingerprint: fingerprint(secret), added_at: "2026-11-28T00:00:00.000Z" };
  const key = { kind: "key" as const, provider: "anthropic" as const, secret: new Secret(secret), record, limitUsd: 5 };
  assert.deepEqual(harnessEnv(env, key, true), { PATH: "/bin", ANTHROPIC_API_KEY: secret });
  assert.deepEqual(harnessEnv(env, key, false), { PATH: "/bin" }, "in the box the key comes on box enter's stdin");
  assert.deepEqual(boxLogin(key), { drop: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"], secretOnStdin: true }, "the box gets no key, only the word that it comes on stdin");
  assert.deepEqual(boxLogin({ kind: "plan" }), { drop: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"] });
  assert.equal(boxSecretInput(key), JSON.stringify({ ANTHROPIC_API_KEY: secret }));
  assert.equal(boxSecretInput({ kind: "plan" }), undefined);
  assert.equal(env.ANTHROPIC_API_KEY, "a", "the input is not changed");
});

// --- budget -----------------------------------------------------------------------------

test("a key at 100 percent of its budget: key.blocked (budget, until the reset) once per period, and every run skips as budget-used-up before it starts", async () => {
  freshLogins();
  const secret = await globalKey();
  const print = fingerprint(secret);
  setBudget("anthropic", GLOBAL_SCOPE, 1);
  appendLine(openProject("lk-budget-spend", { create: true }), { who: "test", type: "run.cost", run: "R0", key: print, cost_usd: 1.25, cost_source: "harness", login: "key", provider: "anthropic" });
  seedRitual("lk-budget");
  seedRitual("lk-budget", "second");
  fake("complete", OK_RESULT);
  const before = launchCount();
  const report = await batch("lk-budget");
  const [first, second] = entries(report);
  assert.equal(first?.reason, "budget-used-up", JSON.stringify(first));
  assert.match(first?.detail ?? "", /spent \$1\.25 of its \$1\.00 budget this month; it resets on \d{4}-\d{2}-\d{2}\. Raise it/u);
  assert.equal(second?.reason, "budget-used-up", "the block holds: the next ritual skips the same way");
  assert.match(second?.detail ?? "", /blocked: budget used up until \d{4}-\d{2}-\d{2}/u);
  assert.equal(launchCount(), before);
  const blocks = globalLinesOf("key.blocked").filter((line) => line.fingerprint === print);
  assert.equal(blocks.length, 1, "one block for the period, not one per ritual");
  assert.equal(blocks[0]?.reason, "budget");
  assert.match(String(blocks[0]?.until), /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/u);
  await batch("lk-budget");
  assert.equal(globalLinesOf("key.blocked").filter((line) => line.fingerprint === print).length, 1, "not on every batch");
  assert.equal(skipAlerts(report.projects[0] ?? { project: "", syncBefore: "", syncAfter: "", rituals: [] }, report).length, 0, "the block line alerts, the skips do not");
  // The operator unblocks it: runs go on until the reset, and no new block is written at this budget.
  await runCli(makeKeyCommand(), ["unblock", "anthropic"]);
  const after = only(await batch("lk-budget", { only: "heartbeat" }));
  assert.equal(after.end, "complete", JSON.stringify(after));
  assert.equal(globalLinesOf("key.blocked").filter((line) => line.fingerprint === print).length, 1);
});

test("from 80 percent: one alert per key and period in the batch, however many rituals run; below it, none", async () => {
  freshLogins();
  const secret = await globalKey();
  const print = fingerprint(secret);
  setBudget("anthropic", GLOBAL_SCOPE, 10);
  appendLine(openProject("lk-warn-spend", { create: true }), { who: "test", type: "run.cost", run: "R0", key: print, cost_usd: 8.5, cost_source: "harness", login: "key", provider: "anthropic" });
  seedRitual("lk-warn");
  seedRitual("lk-warn", "second");
  fake("complete", OK_RESULT);
  const report = await batch("lk-warn");
  assert.deepEqual(entries(report).map((entry) => entry.end), ["complete", "complete"]);
  assert.equal(report.alerts?.length, 1);
  const [alert] = report.alerts ?? [];
  assert.match(alert?.key ?? "", new RegExp(`^key-budget:${print}:\\d{4}-\\d{2}-\\d{2}$`, "u"));
  assert.match(alert?.body ?? "", /spent \$8\.\d\d of its \$10\.00 budget this month\. It resets on \d{4}-\d{2}-\d{2}/u);
  setBudget("anthropic", GLOBAL_SCOPE, 1000);
  const quiet = await batch("lk-warn");
  assert.equal(quiet.alerts, undefined);
});

// --- why a run failed (issue 3) -----------------------------------------------------------

test("a rejected key fails the run as key-rejected, one live check confirms it and blocks the key, and the next run skips as key-blocked", async () => {
  freshLogins();
  const secret = await globalKey();
  seedRitual("lk-rejected");
  fake("silent", errorResult(401, "authentication_error", "Invalid API key · Fix external API key"), 1);
  const check = answering(401);
  const entry = only(await batch("lk-rejected", { fetchImpl: check.fetchImpl }));
  assert.equal(entry.end, "failed");
  assert.equal(entry.failure, "key-rejected");
  assert.match(entry.detail ?? "", /^The provider rejected the API key \(HTTP 401\)/u);
  assert.equal(check.calls.length, 1, "one live check");
  const completed = linesOf("lk-rejected", "run.completed")[0];
  assert.equal(completed?.failure, "key-rejected");
  const blob = getBlobText(openProject("lk-rejected"), String(completed?.findings_sha)) ?? "";
  assert.match(JSON.parse(blob).reason, /^key-rejected: The provider rejected the API key/u);
  const blocks = globalLinesOf("key.blocked").filter((line) => line.fingerprint === fingerprint(secret));
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.reason, "rejected");
  const next = only(await batch("lk-rejected", { fetchImpl: check.fetchImpl }));
  assert.equal(next.reason, "key-blocked");
  assert.equal(check.calls.length, 1, "a blocked key costs nothing, not even a check");
});

test("a rejection the live check does not confirm leaves the key usable", async () => {
  freshLogins();
  const secret = await globalKey();
  seedRitual("lk-unconfirmed");
  fake("silent", errorResult(401, "authentication_error", "Invalid API key"), 1);
  const entry = only(await batch("lk-unconfirmed", { fetchImpl: answering(200).fetchImpl }));
  assert.equal(entry.failure, "key-rejected");
  assert.match((entry.warnings ?? []).join("\n"), /the key check after the rejection says: accepted/u);
  assert.equal(globalLinesOf("key.blocked").filter((line) => line.fingerprint === fingerprint(secret)).length, 0);
});

test("no credit fails the run as no-credit and blocks the key; a rate limit fails it as rate-limit and blocks nothing", async () => {
  freshLogins();
  const secret = await globalKey();
  seedRitual("lk-credit");
  fake("silent", errorResult(400, "invalid_request_error", "Credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."), 1);
  const credit = only(await batch("lk-credit"));
  assert.equal(credit.failure, "no-credit");
  const blocks = globalLinesOf("key.blocked").filter((line) => line.fingerprint === fingerprint(secret));
  assert.deepEqual(blocks.map((line) => line.reason), ["no-credit"]);
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "key.unblocked", fingerprint: fingerprint(secret), by: "operator" });
  seedRitual("lk-rate");
  fake("silent", errorResult(429, "rate_limit_error", "Rate limited"), 1);
  const rate = only(await batch("lk-rate"));
  assert.equal(rate.failure, "rate-limit");
  assert.match(rate.detail ?? "", /not blocked/u);
  assert.equal(globalLinesOf("key.blocked").filter((line) => line.fingerprint === fingerprint(secret)).length, 1, "no new block");
});

test("the plan's usage limit fails the run as plan-limit and blocks this host's plan login until the reset; plan rituals skip, a key ritual runs; key unblock plan and the reset end it", async () => {
  freshLogins();
  seedRitual("lk-limit");
  const resetLabel = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", month: "short", day: "numeric" }).format(new Date(Date.now() + 2 * 86_400_000));
  const text = `You've hit your weekly limit · resets ${resetLabel}, 2am (Europe/Berlin)`;
  fake("silent", errorResult(429, "rate_limit_error", text), 1);
  const failed = only(await batch("lk-limit"));
  assert.equal(failed.failure, "plan-limit");
  const until = parsePlanReset(text, new Date());
  assert.ok(until !== undefined);
  const blocks = globalLinesOf("login.blocked");
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0]?.login, "plan");
  assert.equal(blocks[0]?.until, until.toISOString());
  assert.equal(blocks[0]?.host, hostId());
  const before = launchCount();
  seedRitual("lk-limit", "second");
  const skipped = await batch("lk-limit");
  for (const entry of entries(skipped)) {
    assert.equal(entry.reason, "plan-limit", JSON.stringify(entry));
    assert.match(entry.detail ?? "", /hit its usage limit and resets at \d{4}-\d{2}-\d{2} \d{2}:\d{2}; plan runs wait until then, or run darius key unblock plan/u);
  }
  assert.equal(launchCount(), before, "a blocked login never starts the harness");
  assert.equal(globalLinesOf("login.blocked").length, 1, "one block, one line: the skips write none");
  assert.equal(skipAlerts(skipped.projects[0] ?? { project: "", syncBefore: "", syncAfter: "", rituals: [] }, skipped).length, 0);
  // A ritual with a key is not on the plan, so it runs.
  await setKey({ provider: "anthropic", scope: workspaceScope("lk-limit-key"), secret: fakeKey() });
  seedRitual("lk-limit-key");
  fake("complete", OK_RESULT);
  assert.equal(only(await batch("lk-limit-key")).end, "complete");
  // The block ends by time.
  const late = only(await batch("lk-limit", { clock: new Date(until.getTime() + 60_000), only: "heartbeat" }));
  assert.equal(late.end, "complete", JSON.stringify(late));
  // And by the operator.
  fake("silent", errorResult(429, null, text), 1);
  await batch("lk-limit", { only: "heartbeat" });
  assert.ok(loginBlockOf(readLedger(openProject(GLOBAL_PROJECT)), hostId(), new Date()) !== undefined);
  const unblocked = await runCli(makeKeyCommand(), ["unblock", "plan"]);
  assert.equal(unblocked.code, 0);
  assert.match(unblocked.stdout, /the Claude plan login on .* is unblocked/u);
  assert.equal(globalLinesOf("login.unblocked").length, 1);
  fake("complete", OK_RESULT);
  assert.equal(only(await batch("lk-limit", { only: "second" })).end, "complete");
  assert.match((await runCli(makeKeyCommand(), ["unblock", "plan"])).stdout, /is not blocked/u);
});

test("the alerts: one per key.blocked line and one per login.blocked line in _global, from the host that wrote it", () => {
  const global = openProject(GLOBAL_PROJECT);
  const ledger = readLedger(global).filter((line) => line.type === "key.blocked" || line.type === "login.blocked");
  const alerts = ledgerAlerts(global, ledger, "", hostId());
  assert.equal(alerts.length, ledger.length);
  assert.ok(alerts.some((alert) => /^API key \w{12} blocked: over its monthly budget$/u.test(alert.title)));
  assert.ok(alerts.some((alert) => alert.title.startsWith("Claude plan limit on ") && /darius key unblock plan/u.test(alert.body)));
  assert.equal(ledgerAlerts(global, ledger, "", "host-other").length, 0, "only the origin host sends");
  // A detail that ends in a full stop gets no second one; one that does not gets one.
  for (const detail of ["The provider said so.", "The provider said so", "Is it gone?"]) {
    const marked = ledger.map((line) => Object.assign({}, line, { detail }));
    for (const alert of ledgerAlerts(global, marked, "", hostId())) {
      assert.ok(!alert.body.includes(".."), alert.body);
      assert.ok(alert.body.includes(detail.replace(/[.?]$/u, "")), alert.body);
    }
  }
  const withDetail = ledger.filter((line) => line.type === "key.blocked").map((line) => Object.assign({}, line, { detail: "The provider said so." }));
  const stopped = ledgerAlerts(global, withDetail, "", hostId());
  assert.ok(stopped.every((alert) => alert.body.includes(" The provider said so. See darius key list on ")), stopped.map((alert) => alert.body).join(" | "));
});

// --- the classifier, alone ---------------------------------------------------------------

test("classifyFailure: each class from a sample result, by login; a run that did its work is never read for words", () => {
  const now = new Date(2026, 10, 28, 12, 0);
  const at = (result: FakeResult, login: "key" | "plan"): string | undefined => classifyFailure({ result, login, timedOut: false }, now)?.reason;
  assert.equal(at(errorResult(401, "authentication_error", "Invalid API key"), "key"), "key-rejected");
  assert.equal(at(errorResult(403, "permission_error", "no"), "key"), "key-rejected");
  assert.equal(at(errorResult(400, "invalid_request_error", "Your credit balance is too low"), "key"), "no-credit");
  assert.equal(at(errorResult(402, null, "payment"), "key"), "no-credit");
  assert.equal(at(errorResult(429, "rate_limit_error", "slow down"), "key"), "rate-limit");
  assert.equal(at(errorResult(429, "rate_limit_error", "You've hit your weekly limit · resets Dec 2, 2am (Europe/Berlin)"), "plan"), "plan-limit");
  assert.equal(at(errorResult(429, null, "slow down"), "plan"), "rate-limit");
  assert.equal(at(errorResult(401, null, "Failed to authenticate. API Error: 401 OAuth access token has expired."), "plan"), undefined, "a plan login failure stays auth-failed");
  assert.equal(at({ is_error: false, result: "I read: You've hit your weekly limit" }, "plan"), undefined);
  assert.equal(classifyFailure({ result: null, login: "key", timedOut: false }, now), undefined, "no result object: nothing to classify, whatever stdout or stderr said");
});

/** A turn-limit result whose permission denial holds what the model wrote. */
function denial(command: string): FakeResult {
  return { type: "result", subtype: "error_max_turns", is_error: true, num_turns: 50, permission_denials: [{ tool_name: "Bash", tool_use_id: "t", tool_input: { command } }] };
}

test("classifyFailure reads only the final result's structured fields: model text in permission_denials, errors or a non-API result never blocks", () => {
  const now = new Date(2026, 10, 28, 12, 0);
  const classify = (result: FakeResult | null, login: "key" | "plan", timedOut = false): string | undefined => classifyFailure({ result, login, timedOut }, now)?.reason;
  assert.equal(classify(denial("grep -r 'usage limit' docs # resets Dec 31, 11pm"), "plan"), undefined, "a turn limit with the plan words in a denial");
  assert.equal(classify(denial("cat src/billing/invoice.ts"), "key"), undefined, "a turn limit with a billing path");
  assert.equal(classify({ subtype: "error_during_execution", is_error: true, errors: ["You've hit your weekly limit · resets Dec 31, 11pm"] }, "plan"), undefined, "errors are never read");
  assert.equal(classify({ subtype: "success", is_error: true, terminal_reason: "completed", result: "You've hit your weekly limit · resets Dec 2, 2am" }, "plan"), undefined, "a result that is not an API error is never read for words");
  assert.equal(classify({ is_error: true, result: "Context limit reached · /compact or /clear to continue" }, "plan"), undefined, "not an API error");
  assert.equal(classify(errorResult(429, null, "Context limit reached"), "plan"), "rate-limit", "a bare limit reached is no plan limit");
  assert.equal(classify(errorResult(429, null, "usage limit reached for tool X"), "plan"), "rate-limit");
  assert.equal(classify(errorResult(429, "rate_limit_error", "You've hit your weekly limit · resets Dec 2, 2am"), "plan", true), undefined, "a run darius stopped at its timeout is never classified");
  assert.equal(classify(errorResult(400, "invalid_request_error", "see billing for details"), "key"), undefined, "billing alone is no credit text");
  assert.equal(classify({ subtype: "success", is_error: true, terminal_reason: "completed", result: "Your credit balance is too low" }, "key"), undefined, "credit words need an API error status");
  assert.equal(classify({ subtype: "success", is_error: true, terminal_reason: "api_error", result: "Your credit balance is too low" }, "key"), undefined, "and a status, not only the terminal reason");
});

test("classifyFailure: the spend limit stop is spend-limit with its sentence; a plan block lasts at most 8 days; no-credit retries after 24 hours", () => {
  const now = new Date(2026, 10, 28, 12, 0);
  // The shape of a real Claude Code 2.1 run stopped by --max-budget-usd (no `result` field).
  const stopped: FakeResult = { type: "result", subtype: "error_max_budget_usd", is_error: true, terminal_reason: "budget_exhausted", stop_reason: "end_turn", num_turns: 1, total_cost_usd: 0.0024, errors: ["Reached maximum budget ($0.001)"], permission_denials: [] };
  const spend = classifyFailure({ result: stopped, login: "key", timedOut: false, limitUsd: 5 }, now);
  assert.equal(spend?.reason, "spend-limit");
  assert.equal(spend?.text, "The run stopped at its spend limit of 5 USD.");
  assert.equal(spend?.until, undefined);
  assert.equal(classifyFailure({ result: stopped, login: "plan", timedOut: false, limitUsd: 0.75 }, now)?.text, "The run stopped at its spend limit of 0.75 USD.");
  const far = classifyFailure({ result: errorResult(429, null, "You've hit your weekly limit · resets Dec 31, 11pm"), login: "plan", timedOut: false }, now);
  assert.equal(far?.reason, "plan-limit");
  assert.equal(far?.until?.getTime(), now.getTime() + PLAN_BLOCK_FALLBACK_MS, "a reset more than 8 days ahead is not believed");
  const past = classifyFailure({ result: errorResult(429, null, "Claude AI usage limit reached|1700000000"), login: "plan", timedOut: false }, now);
  assert.equal(past?.until?.getTime(), now.getTime() + PLAN_BLOCK_FALLBACK_MS, "a reset in the past is not believed");
  const credit = classifyFailure({ result: errorResult(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API."), login: "key", timedOut: false }, now);
  assert.equal(credit?.reason, "no-credit");
  assert.equal(credit?.until?.getTime(), now.getTime() + 24 * 3_600_000);
});

test("parsePlanReset reads the weekly and the 5-hour forms in the host's time zone, and an unreadable text blocks for 60 minutes", () => {
  const now = new Date(2026, 10, 28, 12, 0);
  assert.deepEqual(parsePlanReset("You've hit your weekly limit · resets Dec 2, 2am (Europe/Berlin)", now), new Date(2026, 11, 2, 2, 0));
  assert.deepEqual(parsePlanReset("You've hit your session limit · resets 4:30pm", now), new Date(2026, 10, 28, 16, 30));
  assert.deepEqual(parsePlanReset("5-hour limit reached · resets 9am", now), new Date(2026, 10, 29, 9, 0), "a time already past today is tomorrow");
  assert.deepEqual(parsePlanReset("You've hit your weekly limit · resets Jan 3, 1pm", now), new Date(2027, 0, 3, 13, 0), "a date already past is next year");
  assert.deepEqual(parsePlanReset("Claude AI usage limit reached|1764633600", now), new Date(1_764_633_600_000));
  assert.equal(parsePlanReset("You've hit your weekly limit.", now), undefined);
  const fallback = classifyFailure({ result: errorResult(429, null, "You've hit your weekly limit · resets soon"), login: "plan", timedOut: false }, now);
  assert.equal(fallback?.until?.getTime(), now.getTime() + PLAN_BLOCK_FALLBACK_MS);
  assert.match(fallback?.text ?? "", /gave no reset time darius can use/u);
});

// --- the marker fields ----------------------------------------------------------------------

test('the marker takes login = "key" or "plan" and max_usd; another login value is refused; max_usd becomes --max-budget-usd on a headless run', async () => {
  const file = "/repo/.darius.toml";
  for (const [body, error] of [
    ['[profiles.a]\nlogin = "token"\n', /:4: login must be "key" or "plan"/u],
    ["[profiles.a]\nlogin = 1\n", /login must be "key" or "plan"/u],
    ["[profiles.a]\nmax_usd = 0\n", /max_usd must be US dollars above 0/u],
    ['[profiles.a]\nmax_usd = "a lot"\n', /max_usd must be US dollars above 0/u],
  ] as const) {
    assert.throws(() => decodeMarker(`v = 2\nproject = "m"\n${body}`, file), error, body);
  }
  const fine = decodeMarker('v = 2\nproject = "m"\n[profiles.a]\nlogin = "plan"\nmax_usd = "0.75"\n[profiles.b]\nlogin = "key"\nmax_usd = 3\n', file);
  assert.deepEqual(fine.profiles, { a: { login: "plan", max_usd: 0.75 }, b: { login: "key", max_usd: 3 } });

  freshLogins();
  await globalKey();
  linkedCheckout("lk-maxusd", 'v = 2\n[profiles.capped]\nmax_usd = "0.75"\n[defaults]\nritual = "capped"\n');
  seedRitual("lk-maxusd");
  fake("complete", OK_RESULT);
  const entry = only(await batch("lk-maxusd"));
  const argv = fakeArgv(entry.run ?? "");
  assert.equal(argv[argv.indexOf("--max-budget-usd") + 1], "0.75");
  linkedCheckout("lk-maxusd-arg", 'v = 2\n[profiles.sneaky]\nargs = ["--max-budget-usd=100"]\n[defaults]\nritual = "sneaky"\n');
  seedRitual("lk-maxusd-arg");
  assert.equal(only(await batch("lk-maxusd-arg")).reason, "profile-invalid", "a profile's args may not set the spend limit");
});

// --- doctor -------------------------------------------------------------------------------

test("doctor's Keys section: each key with state and spend against its budget, a warning for unattended rituals without a key, and one while the plan login is blocked", async () => {
  freshLogins();
  const lonely = keyDoctorLines();
  assert.ok(lonely.some((line) => /^WARN: no Anthropic key resolves for .*lk-plan-default.*From 1\.0 a run needs a key or login = "plan"/u.test(line)), lonely.join("\n"));
  const secret = await globalKey();
  setBudget("anthropic", GLOBAL_SCOPE, 20, 5);
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.blocked", login: "plan", until: new Date(Date.now() + 3_600_000).toISOString(), detail: "The Claude plan login hit its usage limit." });
  const lines = keyDoctorLines();
  const keyLine = lines.find((line) => line.includes(fingerprint(secret)));
  assert.match(keyLine ?? "", /^Anthropic, global, \w{12}: not checked yet; spent \$\d+\.\d\d of \$20\.00 this month, resets \d{4}-\d{2}-05$/u);
  assert.equal(lines.some((line) => line.startsWith("WARN: no Anthropic key")), false, "a global key covers every project");
  assert.ok(lines.some((line) => /^WARN: the Claude plan login on .* is blocked until .*darius key unblock plan$/u.test(line)), lines.join("\n"));
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
});

// --- the leak check -----------------------------------------------------------------------

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

test("no file darius writes holds the key: run files, ledger lines, blobs, the session note and the batch report, even when the harness echoes it", async () => {
  freshLogins();
  const secret = await globalKey();
  const tail = secret.slice(-16);
  seedRitual("lk-leak");
  seedRitual("lk-leak", "echo");
  fake("complete", OK_RESULT);
  const first = await runCli(runDueCommand, ["--unattended", "--json", "--project", "lk-leak", "--only", "heartbeat"]);
  // A harness that prints the key in its result, and fails: the failure blob keeps the result.
  fake("silent", { is_error: true, total_cost_usd: 0.001, result: `the key is ${secret}` }, 1);
  const second = await runCli(runDueCommand, ["--unattended", "--json", "--project", "lk-leak", "--only", "echo"]);
  const runs = [first, second].map((cli) => JSON.parse(cli.stdout).projects[0].rituals[0]);
  assert.equal(runs[0].login, "key");
  assert.equal(runs[1].end, "failed");
  assert.equal(childLogin(runs[0].run).ANTHROPIC_API_KEY, secret, "the child did get it");
  for (const cli of [first, second]) {
    for (const stream of [cli.stdout, cli.stderr]) {
      assert.equal(stream.includes(secret), false);
      assert.equal(stream.includes(tail), false);
    }
  }
  const written = filesUnder(STATE).concat(filesUnder(CONFIG));
  assert.ok(written.some((path) => path.endsWith("prompt.md")) && written.some((path) => path.endsWith("settings.json")) && written.some((path) => path.endsWith("policy.json")));
  assert.ok(written.some((path) => path.endsWith("session.json")));
  assert.ok(written.some((path) => path.includes("/blobs/")));
  for (const path of written) {
    const content = readFileSync(path, "utf8");
    assert.equal(content.includes(secret), false, path);
    assert.equal(content.includes(tail), false, path);
  }
  const blob = linesOf("lk-leak", "run.completed").find((line) => line.run === runs[1].run);
  assert.match(getBlobText(openProject("lk-leak"), String(blob?.findings_sha)) ?? "", /the key is \[key\]/u, "the echo is replaced");
  assert.equal(statSync(join(CONFIG, "keys")).mode & 0o777, 0o700);
});

// --- review fixes (0.146.0) ---------------------------------------------------------------

function argAfter(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

test("every key run gets a spend limit: 5 USD by default, max_usd raises or lowers it, the budget left caps it, and run.cost records limit_usd; a plan run gets none without max_usd", async () => {
  freshLogins();
  const secret = await globalKey();
  seedRitual("lk-limit-default");
  fake("complete", OK_RESULT);
  const plain = only(await batch("lk-limit-default"));
  assert.equal(argAfter(fakeArgv(plain.run ?? ""), "--max-budget-usd"), String(DEFAULT_KEY_LIMIT_USD));
  assert.equal(linesOf("lk-limit-default", "run.cost")[0]?.limit_usd, 5);

  linkedCheckout("lk-limit-raised", 'v = 2\n[profiles.big]\nmax_usd = 12\n[defaults]\nritual = "big"\n');
  seedRitual("lk-limit-raised");
  const raised = only(await batch("lk-limit-raised"));
  assert.equal(argAfter(fakeArgv(raised.run ?? ""), "--max-budget-usd"), "12", "max_usd above the default raises it");

  setBudget("anthropic", GLOBAL_SCOPE, 10);
  appendLine(openProject("lk-limit-spent", { create: true }), { who: "test", type: "run.cost", run: "R0", key: fingerprint(secret), cost_usd: 8.5, cost_source: "harness", login: "key", provider: "anthropic" });
  const capped = only(await batch("lk-limit-raised"));
  // 10 - 8.5 - the two runs above (2 x 0.0123), rounded down to the cent.
  assert.equal(argAfter(fakeArgv(capped.run ?? ""), "--max-budget-usd"), "1.47", "the budget left in this period caps it");
  assert.equal(linesOf("lk-limit-raised", "run.cost").at(-1)?.limit_usd, 1.47);
  setBudget("anthropic", GLOBAL_SCOPE, 0);

  linkedCheckout("lk-limit-plan", 'v = 2\n[profiles.p]\nlogin = "plan"\n[defaults]\nritual = "p"\n');
  seedRitual("lk-limit-plan");
  const plan = only(await batch("lk-limit-plan"));
  assert.equal(fakeArgv(plan.run ?? "").includes("--max-budget-usd"), false, "a plan run gets no limit unless max_usd is set");
  assert.equal(linesOf("lk-limit-plan", "run.cost")[0]?.limit_usd, undefined);
});

test("a run stopped at its spend limit fails as spend-limit with its sentence and blocks nothing", async () => {
  freshLogins();
  const secret = await globalKey();
  seedRitual("lk-spend-stop");
  fake("silent", { subtype: "error_max_budget_usd", is_error: true, terminal_reason: "budget_exhausted", stop_reason: "end_turn", num_turns: 3, total_cost_usd: 5.02, errors: ["Reached maximum budget ($5)"], permission_denials: [] }, 1);
  const entry = only(await batch("lk-spend-stop"));
  assert.equal(entry.end, "failed");
  assert.equal(entry.failure, "spend-limit");
  assert.equal(entry.detail, "The run stopped at its spend limit of 5 USD.");
  assert.equal(linesOf("lk-spend-stop", "run.completed")[0]?.failure, "spend-limit");
  assert.equal(globalLinesOf("key.blocked").filter((line) => line.fingerprint === fingerprint(secret)).length, 0);
  assert.equal(linesOf("lk-spend-stop", "run.cost")[0]?.cost_usd, 5.02);
});

test("a budget changed back and forth, or set to 0 and back, never switches the budget gate off; only the operator's unblock does", async () => {
  freshLogins();
  const secret = await globalKey();
  const print = fingerprint(secret);
  setBudget("anthropic", GLOBAL_SCOPE, 25);
  appendLine(openProject("lk-flip-spend", { create: true }), { who: "test", type: "run.cost", run: "R0", key: print, cost_usd: 30, cost_source: "harness", login: "key", provider: "anthropic" });
  seedRitual("lk-flip");
  fake("complete", OK_RESULT);
  const blocks = (): number => globalLinesOf("key.blocked").filter((line) => line.fingerprint === print).length;
  assert.equal(only(await batch("lk-flip")).reason, "budget-used-up");
  assert.equal(blocks(), 1);
  // Trigger 1: raised to 50 (the block ends), then lowered to 25 again.
  setBudget("anthropic", GLOBAL_SCOPE, 50);
  setBudget("anthropic", GLOBAL_SCOPE, 25);
  assert.equal(only(await batch("lk-flip")).reason, "budget-used-up", "the old block line is no unblock");
  assert.equal(blocks(), 2, "a new block, as none was active");
  assert.equal(only(await batch("lk-flip")).reason, "budget-used-up");
  assert.equal(blocks(), 2, "no new line while one is active");
  // Trigger 2: cleared to 0 (the block ends), then 25 again.
  setBudget("anthropic", GLOBAL_SCOPE, 0);
  setBudget("anthropic", GLOBAL_SCOPE, 25);
  assert.equal(only(await batch("lk-flip")).reason, "budget-used-up");
  assert.equal(blocks(), 3);
  // The operator unblocks: runs go on, at the run's own limit, and no new block is written.
  await runCli(makeKeyCommand(), ["unblock", "anthropic"]);
  const allowed = only(await batch("lk-flip"));
  assert.equal(allowed.end, "complete", JSON.stringify(allowed));
  assert.equal(argAfter(fakeArgv(allowed.run ?? ""), "--max-budget-usd"), "5");
  assert.equal(blocks(), 3);
  // A budget change after the unblock ends it.
  setBudget("anthropic", GLOBAL_SCOPE, 20);
  assert.equal(only(await batch("lk-flip")).reason, "budget-used-up");
  assert.equal(blocks(), 4);
  setBudget("anthropic", GLOBAL_SCOPE, 0);
});

test("the 80 percent alert does not repeat across two batches once alert.sent holds its key", async () => {
  freshLogins();
  const secret = await globalKey();
  const print = fingerprint(secret);
  setBudget("anthropic", GLOBAL_SCOPE, 10, 3);
  appendLine(openProject("lk-warn-twice-spend", { create: true }), { who: "test", type: "run.cost", run: "R0", key: print, cost_usd: 8.25, cost_source: "harness", login: "key", provider: "anthropic" });
  seedRitual("lk-warn-twice");
  fake("complete", OK_RESULT);
  const first = await batch("lk-warn-twice");
  const [alert] = first.alerts ?? [];
  assert.ok(alert !== undefined);
  // What sendAlerts writes when a device took it (src/core/alerts.ts).
  appendLine(openProject(GLOBAL_PROJECT), { who: "darius", type: "alert.sent", key: alert.key, channel: "push", devices: 1 });
  const second = await batch("lk-warn-twice");
  assert.equal(second.alerts, undefined);
  setBudget("anthropic", GLOBAL_SCOPE, 0);
});

test("scrubSecret replaces the whole key and a piece of 8 or more characters at the start or end of a text", () => {
  const secret = fakeKey();
  assert.equal(scrubSecret(`a ${secret} b`, secret), "a [key] b");
  assert.equal(scrubSecret(`${secret.slice(-10)} and more`, secret), "[key] and more", "the end of the key at the start");
  assert.equal(scrubSecret(`text then ${secret.slice(0, 9)}`, secret), "text then [key]", "the start of the key at the end");
  assert.equal(scrubSecret(`${secret.slice(-5)} short`, secret), `${secret.slice(-5)} short`, "under 8 characters stays");
  assert.equal(scrubSecret("nothing", undefined), "nothing");
});

test("a key cut at the 4096 or 8192 character boundary leaves no part of it in the failure record", async () => {
  freshLogins();
  const secret = await globalKey();
  seedRitual("lk-partial");
  // stdout without a result object: the record keeps its last 4096 characters, which start 12 characters into the key.
  writeFileSync(FAKE_RESULT, `${secret}${"x".repeat(4096 - 12)}`);
  process.env.FAKE_CLAUDE_MODE = "silent";
  process.env.FAKE_EXIT = "1";
  // stderr: the runner keeps its last 8192 characters, which start 20 characters before the key's end.
  const stderrFile = join(SANDBOX, "fake-stderr");
  writeFileSync(stderrFile, `${secret}${"y".repeat(8192 - 20)}`);
  process.env.FAKE_STDERR = stderrFile;
  try {
    const entry = only(await batch("lk-partial"));
    assert.equal(entry.end, "failed");
    const completed = linesOf("lk-partial", "run.completed").find((line) => line.run === entry.run);
    const blob = getBlobText(openProject("lk-partial"), String(completed?.findings_sha)) ?? "";
    const record = JSON.parse(blob);
    assert.ok(String(record.stdout_tail).startsWith("[key]"), String(record.stdout_tail).slice(0, 40));
    assert.ok(String(record.stderr_tail).startsWith("[key]"), String(record.stderr_tail).slice(0, 40));
    for (let size = 8; size < secret.length; size += 1) {
      assert.equal(blob.includes(secret.slice(-size)), false, `the last ${String(size)} characters`);
      assert.equal(blob.includes(secret.slice(0, size)), false, `the first ${String(size)} characters`);
    }
  } finally {
    delete process.env.FAKE_STDERR;
  }
});

test("an unboxed plan run in an hc terminal starts the harness through env -u for the login variables; a boxed or key run does not", () => {
  const secret = fakeKey();
  const record = { id: "k1", provider: "anthropic" as const, scope: "global", label: "", kind: "api_key" as const, fingerprint: fingerprint(secret), added_at: "2026-11-28T00:00:00.000Z" };
  assert.deepEqual(hcCommand({ kind: "plan" }, false, "/bin/claude", ["--x"]), { bin: "env", argv: ["-u", "ANTHROPIC_API_KEY", "-u", "ANTHROPIC_AUTH_TOKEN", "/bin/claude", "--x"] });
  assert.deepEqual(hcCommand({ kind: "plan" }, true, "/bin/claude", ["--x"]), { bin: "/bin/claude", argv: ["--x"] }, "the box clears the environment itself");
  assert.deepEqual(hcCommand({ kind: "key", provider: "anthropic", secret: new Secret(secret), record, limitUsd: 5 }, false, "/bin/claude", []), { bin: "/bin/claude", argv: [] });
});

test("a runner start sweeps the secret file an older build left in a dead run's box dir, and leaves a fresh one", async () => {
  const { sweepOldSecretFiles } = await import("../src/runner/box-launch.ts");
  const boxes = join(SANDBOX, "runtime", "darius-box");
  for (const run of ["dead", "fresh"]) {
    mkdirSync(join(boxes, run), { recursive: true });
    writeFileSync(join(boxes, run, "harness-env.json"), JSON.stringify({ ANTHROPIC_API_KEY: "placeholder" }), { mode: 0o600 });
  }
  const now = Date.now();
  const { utimesSync } = await import("node:fs");
  const old = new Date(now - 10 * 60_000);
  utimesSync(join(boxes, "dead", "harness-env.json"), old, old);
  sweepOldSecretFiles(boxes, now);
  assert.equal(existsSync(join(boxes, "dead", "harness-env.json")), false, "a killed runner's leftover is gone");
  assert.equal(existsSync(join(boxes, "fresh", "harness-env.json")), true, "a file a live older launch may still need stays");
  sweepOldSecretFiles(join(SANDBOX, "no-such-dir"), now);
});

// --- the login before a run starts: run now --dry-run (0.146.2) --------------------------

/** What the ledgers of `project` and `_global` hold: a dry run must leave both as they are. */
function ledgerSizes(project: string): number[] {
  return [project, GLOBAL_PROJECT].map((name) => readLedger(openProject(name)).length);
}

/** `darius run now heartbeat --dry-run` with the launch count and the ledgers checked: it starts nothing and writes nothing. */
async function dryRun(project: string, extra: string[] = []): Promise<CliRun> {
  const launches = launchCount();
  const sizes = ledgerSizes(project);
  const result = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--dry-run", ...extra]);
  assert.equal(launchCount(), launches, "a dry run starts no harness");
  assert.deepEqual(ledgerSizes(project), sizes, "a dry run writes no ledger line, in the workspace or in _global");
  return result;
}

function dryEntry(result: CliRun): RitualEntry {
  const report: BatchReport = JSON.parse(result.stdout);
  const [entry] = report.projects.flatMap((one) => one.rituals);
  assert.ok(entry !== undefined, result.stdout);
  return entry;
}

test("dry run, a key run: the line names the key, its scope and the limit; --json adds login, key, scope and limitUsd; nothing is written", async () => {
  freshLogins();
  const secret = await globalKey();
  const print = fingerprint(secret);
  seedRitual("dl-key");
  fake("complete", OK_RESULT);
  const text = await dryRun("dl-key");
  assert.match(text.stdout, new RegExp(`^ {2}· heartbeat: due, would start with claude, built-in profile, headless, key ${print} \\(global\\), limit 5 USD \\(dry run\\)$`, "mu"));
  const entry = dryEntry(await dryRun("dl-key", ["--json"]));
  assert.equal(entry.action, "would-start");
  assert.equal(entry.login, "key");
  assert.equal(entry.key, print);
  assert.equal(entry.scope, "global");
  assert.equal(entry.limitUsd, 5);
  assert.equal(JSON.stringify(entry).includes(secret), false, "the key itself is never shown");
  linkedCheckout("dl-key-ws", 'v = 2\n[profiles.big]\nmax_usd = 12\n[defaults]\nritual = "big"\n');
  seedRitual("dl-key-ws");
  await setKey({ provider: "anthropic", scope: workspaceScope("dl-key-ws"), secret: fakeKey() });
  const own = (await dryRun("dl-key-ws")).stdout;
  assert.match(own, /key [0-9a-f]{12} \(workspace:dl-key-ws\), limit 12 USD \(dry run\)$/mu, "a workspace key says so, and max_usd raises the limit");
});

test("dry run, a plan run: no key means the plan login with its warning; login = plan says it without one; max_usd shows as the limit", async () => {
  freshLogins();
  seedRitual("dl-plan");
  fake("complete", OK_RESULT);
  const bare = await dryRun("dl-plan");
  assert.match(bare.stdout, /^ {2}· heartbeat: due, would start with claude, built-in profile, headless, plan login \(dry run\); warning: no key is set, this run uses the Claude plan login/mu);
  assert.equal(bare.stdout.includes("limit"), false, "a plan run has no limit without max_usd");
  const bareJson = dryEntry(await dryRun("dl-plan", ["--json"]));
  assert.equal(bareJson.login, "plan");
  assert.equal(bareJson.key, undefined);
  assert.equal(bareJson.scope, undefined);
  assert.equal(bareJson.limitUsd, undefined);

  await globalKey();
  linkedCheckout("dl-plan-max", 'v = 2\n[profiles.planned]\nlogin = "plan"\nmax_usd = 2\n[defaults]\nritual = "planned"\n');
  seedRitual("dl-plan-max");
  const limited = await dryRun("dl-plan-max");
  assert.match(limited.stdout, /^ {2}· heartbeat: due, would start with claude, profile planned, headless, plan login, limit 2 USD \(dry run\)$/mu, "login = plan wins over a stored key and has no warning");
  assert.equal(dryEntry(await dryRun("dl-plan-max", ["--json"])).limitUsd, 2);
});

test('dry run, login = "key" with no key: the skip no-key is named, and the exit is the failing one', async () => {
  freshLogins();
  linkedCheckout("dl-nokey", 'v = 2\n[profiles.keyed]\nlogin = "key"\n[defaults]\nritual = "keyed"\n');
  seedRitual("dl-nokey");
  fake("complete", OK_RESULT);
  const text = await dryRun("dl-nokey");
  assert.match(text.stdout, /^ {2}· heartbeat: skipped, no-key, no Anthropic key for dl-nokey .*darius key set anthropic/mu);
  const entry = dryEntry(await dryRun("dl-nokey", ["--json"]));
  assert.equal(entry.action, "skipped");
  assert.equal(entry.reason, "no-key");
  assert.equal(entry.login, undefined, "a skip names no login");
});

test("dry run, a blocked key and a key at 100 percent of its budget: the skips are named and the dry run writes neither the block line nor an alert", async () => {
  freshLogins();
  const secret = await globalKey();
  const print = fingerprint(secret);
  seedRitual("dl-blocked");
  fake("complete", OK_RESULT);
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "key.blocked", fingerprint: print, reason: "rejected", detail: "HTTP 401" });
  const blocked = dryEntry(await dryRun("dl-blocked", ["--json"]));
  assert.equal(blocked.reason, "key-blocked");
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "key.unblocked", fingerprint: print, by: "operator" });

  setBudget("anthropic", GLOBAL_SCOPE, 1);
  appendLine(openProject("dl-spend", { create: true }), { who: "test", type: "run.cost", run: "R0", key: print, cost_usd: 1.25, cost_source: "harness", login: "key", provider: "anthropic" });
  const before = globalLinesOf("key.blocked").length;
  const used = await dryRun("dl-blocked");
  assert.match(used.stdout, /^ {2}· heartbeat: skipped, budget-used-up, the Anthropic key for global spent \$1\.25 of its \$1\.00 budget this month/mu);
  assert.equal(globalLinesOf("key.blocked").length, before, "no budget block line from a dry run");
  const real = only(await batch("dl-blocked"));
  assert.equal(real.reason, "budget-used-up", "the same decision for a real run");
  assert.equal(globalLinesOf("key.blocked").length, before + 1, "a real run writes the block line");
});

test("dry run, from 80 percent: the limit is the budget left, and no alert goes out or is recorded", async () => {
  freshLogins();
  const secret = await globalKey();
  const print = fingerprint(secret);
  setBudget("anthropic", GLOBAL_SCOPE, 10);
  appendLine(openProject("dl-warn-spend", { create: true }), { who: "test", type: "run.cost", run: "R0", key: print, cost_usd: 8.5, cost_source: "harness", login: "key", provider: "anthropic" });
  seedRitual("dl-warn");
  fake("complete", OK_RESULT);
  const sent = globalLinesOf("alert.sent").length;
  const text = await dryRun("dl-warn");
  assert.match(text.stdout, new RegExp(`headless, key ${print} \\(global\\), limit 1\\.5 USD \\(dry run\\)$`, "mu"), "10 - 8.5 left, below the 5 USD default");
  assert.equal(globalLinesOf("alert.sent").length, sent, "a dry run records no alert.sent line (the ledger size check holds too)");
  const report: BatchReport = JSON.parse((await dryRun("dl-warn", ["--json"])).stdout);
  assert.equal(report.alerts?.length, 1, "the report lists the alert a real run would send, once");
});

// --- 0.151.0: a resumed session does not count its first part twice ---------------------------

/** A session file of `id`, so the adapter can resume it (src/harness/claude.ts, hasSession). */
function keepSession(id: string): void {
  const dir = join(process.env.CLAUDE_CONFIG_DIR ?? "", "projects", "-some-checkout");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), "{}\n");
}

test("a held run resumed in the same session: the second run.cost line is the delta, the run's cost is the session total, and the key's budget counts it once", async () => {
  freshLogins();
  const secret = await globalKey();
  const project = "lk-resume-delta";
  seedRitual(project, "heartbeat", { ...POLICY, mode: "act" });
  fake("hold", { ...OK_RESULT, total_cost_usd: 0.01, duration_api_ms: 1000 });
  const held = only(await batch(project));
  assert.equal(held.end, "held", JSON.stringify(held));
  assert.equal(held.costUsd, 0.01);
  keepSession("fake-session");
  try {
    assert.equal((await runCli(runCommand, ["answer", String(held.run), "1", "yes", "--project", project])).code, 0);
    fake("complete", { ...OK_RESULT, total_cost_usd: 0.025, duration_api_ms: 2500 });
    const resumed = await runCli(runCommand, ["resume", String(held.run), "--project", project, "--json"]);
    const entry = JSON.parse(resumed.stdout).projects[0].rituals[0];
    assert.equal(entry.end, "complete", resumed.stdout);
    assert.equal(entry.costUsd, 0.015, "the batch report has the cost of this process");
  } finally {
    rmSync(join(process.env.CLAUDE_CONFIG_DIR ?? "", "projects"), { recursive: true, force: true });
  }
  const costs = linesOf(project, "run.cost").filter((line) => line.run === held.run);
  assert.deepEqual(costs.map((line) => line.session_total_usd), [0.01, 0.025], "the raw figure the harness gave");
  assert.equal(costs[0]?.cost_usd, 0.01);
  assert.ok(Math.abs(Number(costs[1]?.cost_usd) - 0.015) < 1e-9, String(costs[1]?.cost_usd));
  assert.deepEqual(costs.map((line) => line.api_ms), [1000, 1500], "the API time of each process");
  assert.ok(costs.every((line) => line.session_id === "fake-session"));
  const view = viewRun(readLedger(openProject(project)), String(held.run));
  assert.ok(Math.abs((view.cost?.usd ?? 0) - 0.025) < 1e-9, JSON.stringify(view.cost));
  const spent = monthSpend(readLedger(openProject(project)), fingerprint(secret), new Date(), 1);
  assert.ok(Math.abs(spent - 0.025) < 1e-9, `the budget sum is the run's cost, not 0.035: ${String(spent)}`);
});

test("expired OAuth on plan with order plan, key blocks plan, falls back to key on the first ritual, and runs later rituals on key directly", async () => {
  freshLogins();
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
  const secret = await globalKey();
  const print = fingerprint(secret);
  const { setLoginDefault } = await import("../src/core/login-default.ts");
  setLoginDefault({ scope: GLOBAL_SCOPE, order: ["plan", "key"], who: "test" });
  try {
    const project = "lk-plan-auth-fallback";
    seedRitual(project, "first");
    seedRitual(project, "second");
    fake("plan-auth-fail", OK_RESULT, 0);
    const blocksBefore = globalLinesOf("login.blocked").length;
    const launchesBefore = launchCount();
    const report = await batch(project);
    assert.equal(report.ok, true, JSON.stringify(report));
    const ran = entries(report);
    assert.equal(ran.length, 2);
    const [first, second] = ran;
    assert.equal(first?.action, "started");
    assert.equal(first?.end, "complete");
    assert.equal(first?.login, "key");
    assert.equal(first?.key, print);
    assert.match((first?.warnings ?? []).join("\n"), /login-fallback: plan login failed authentication .* fell back to key/u);
    assert.equal(second?.action, "started");
    assert.equal(second?.end, "complete");
    assert.equal(second?.login, "key");
    assert.equal(second?.key, print);
    assert.equal((second?.warnings ?? []).some((w) => w.includes("login-fallback")), false, "second ritual went straight to key without trying plan");
    // 1 failed plan attempt for first + 1 key attempt for first + 1 key attempt for second = 3 launches (not 4).
    assert.equal(launchCount() - launchesBefore, 3);
    const newBlocks = globalLinesOf("login.blocked").slice(blocksBefore);
    assert.equal(newBlocks.length, 1, "one auth-failed block line in _global");
    assert.equal(newBlocks[0]?.reason, "auth-failed");
    const alert = ledgerAlerts(openProject(GLOBAL_PROJECT), newBlocks, "", hostId())[0];
    assert.ok(alert !== undefined);
    assert.match(alert.title, /^Claude plan login failed on /u);
    assert.match(alert.body, /darius key unblock plan/u);
    // Both key runs record plan passed over as plan-auth.
    for (const entry of [first, second]) {
      const started = linesOf(project, "run.started").find((line) => line.run === entry?.run);
      assert.deepEqual(started?.login_passed, [{ source: "plan", reason: "plan-auth" }]);
    }
  } finally {
    appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
    setLoginDefault({ scope: GLOBAL_SCOPE, order: null, who: "test" });
  }
});

test("expired OAuth on plan-only blocks plan after the first failure so later rituals skip as plan-auth without extra launches, and key unblock plan clears it", async () => {
  freshLogins();
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
  const { setLoginDefault } = await import("../src/core/login-default.ts");
  setLoginDefault({ scope: GLOBAL_SCOPE, order: ["plan"], who: "test" });
  try {
    const project = "lk-plan-auth-only";
    seedRitual(project, "alpha");
    seedRitual(project, "beta");
    fake("plan-auth-fail", OK_RESULT, 0);
    const launchesBefore = launchCount();
    const report = await batch(project);
    assert.equal(report.ok, false);
    const [alpha, beta] = entries(report);
    assert.equal(alpha?.action, "started");
    assert.equal(alpha?.end, "failed");
    assert.equal(alpha?.runReason, "auth-failed");
    assert.equal(beta?.action, "skipped");
    assert.equal(beta?.reason, "plan-auth");
    assert.equal(launchCount() - launchesBefore, 1, "beta skipped before launching claude");
    assert.equal(skipAlerts(report.projects[0] ?? { project: "", syncBefore: "", syncAfter: "", rituals: [] }, report).length, 0, "plan-auth skip sends no extra alert beyond login.blocked");

    // Unblocking clears the block.
    const unblocked = await runCli(makeKeyCommand(), ["unblock", "plan"]);
    assert.equal(unblocked.code, 0);
    assert.equal(loginBlockOf(readLedger(openProject(GLOBAL_PROJECT)), hostId(), new Date()), undefined);
  } finally {
    appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
    setLoginDefault({ scope: GLOBAL_SCOPE, order: null, who: "test" });
  }
});

test("missing plan login (claude auth status absent) with plan-only skips before launching claude", async () => {
  freshLogins();
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
  const { setLoginDefault } = await import("../src/core/login-default.ts");
  setLoginDefault({ scope: GLOBAL_SCOPE, order: ["plan"], who: "test" });
  const project = "lk-plan-absent";
  seedRitual(project, "alpha");
  fake("complete", OK_RESULT);
  process.env.FAKE_AUTH_MODE = "absent";
  const launchesBefore = launchCount();
  try {
    const report = await batch(project);
    assert.equal(report.ok, false);
    const [alpha] = entries(report);
    assert.equal(alpha?.action, "skipped");
    assert.equal(alpha?.reason, "no-plan");
    assert.equal(launchCount(), launchesBefore, "claude was never launched");
  } finally {
    delete process.env.FAKE_AUTH_MODE;
    setLoginDefault({ scope: GLOBAL_SCOPE, order: null, who: "test" });
  }
});
