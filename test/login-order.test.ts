/**
 * The login contract (0.147.0, docs/keys.md, "Which login a run uses"): a profile's
 * `login` as one source or an order, the operator's default per workspace and for all
 * (`login.default` in `_global`), where an order comes from, which source a run takes
 * and which it passes over, the budget block of a passed-over key, `darius login`,
 * `GET /api/login.json` and `POST /api/login/*`, the run gate, the dry run, and the
 * reader of `claude auth status` with a fake binary.
 *
 * The real `claude` is never started: DARIUS_CLAUDE points at a fake. Every key here is
 * a fake built at run time, and no test reaches the network.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-login-order-"));
const STATE = join(SANDBOX, "state");
const CONFIG = join(SANDBOX, "config");
process.env.DARIUS_STATE_DIR = STATE;
process.env.DARIUS_CONFIG_DIR = CONFIG;
mkdirSync(CONFIG, { recursive: true });
writeFileSync(join(CONFIG, "config.toml"), 'host = "host-a"\n\n[run]\nsandbox = "off"\n');
delete process.env.DARIUS_PROJECT;
delete process.env.DARIUS_RUN;
delete process.env.DARIUS_RUN_POLICY;
delete process.env.DARIUS_WEB_URL;
delete process.env.ANTHROPIC_API_KEY;
process.env.CLAUDE_CONFIG_DIR = join(SANDBOX, "claude-home");

const { parseArgs } = await import("../src/cli/args.ts");
const { loginCommand, parseOrderArg } = await import("../src/cli/login.ts");
const { passedOverWords, runCommand } = await import("../src/cli/run.ts");
const { loadConfigIfPresent } = await import("../src/core/config.ts");
const { runDue } = await import("../src/runner/run-due.ts");
const { UsageError } = await import("../src/cli/registry.ts");
const { fingerprint, GLOBAL_SCOPE, keysFile, setBudget, setKey, workspaceScope } = await import("../src/core/keys.ts");
const { appendLine, hostId, readLedger } = await import("../src/core/ledger.ts");
const { LOGIN_DEFAULT, loginDefaultView, readLoginDefaults, setLoginDefault } = await import("../src/core/login-default.ts");
const { decodeMarker } = await import("../src/core/marker.ts");
const { GLOBAL_PROJECT, openProject } = await import("../src/core/store.ts");
const { ulid } = await import("../src/core/ulid.ts");
const { writeLink } = await import("../src/core/links.ts");
const { changesLogin, callsWebWrite, readsKeyState } = await import("../src/harness/gate.ts");
const { resolveProfile } = await import("../src/harness/profile.ts");
const { chooseLogin, decideLogin, NO_KEY_WARNING, settleLogin } = await import("../src/runner/login.ts");
const { parseAuthStatus, planDoctorLines, readPlanLogin } = await import("../src/runner/plan-login.ts");
const { formatReport } = await import("../src/runner/report.ts");
const { respond, WebApp } = await import("../src/cli/serve.ts");
const { LOGIN_API_PREFIX, LOOPBACK_LOGIN, loginApi } = await import("../src/web/login-api.ts");
const { loginStatusOf } = await import("../src/web/login.ts");

import type { Command, ParsedArgs } from "../src/cli/registry.ts";
import type { JsonValue, LedgerLine, Policy, Ritual } from "../src/core/model.ts";
import type { BatchReport, RitualEntry } from "../src/runner/report.ts";
import type { CliAnswer, CliRunner } from "../src/web/action-api.ts";

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

const BASH =
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, "bash"))
    .find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/bash";

// The fake harness: a version for the gate check, and `auth status --json` as FAKE_AUTH_MODE says.
const BIN = join(SANDBOX, "bin");
mkdirSync(BIN, { recursive: true });
const FAKE_CLAUDE = join(BIN, "fake-claude");
const FAKE_AUTH = JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", email: "person@example.test", orgId: "org-secret-id", orgName: "Example Org Name", subscriptionType: "max" });
writeFileSync(
  FAKE_CLAUDE,
  `#!${BASH}
if [ "\${1:-}" = --version ]; then printf '2.1.999 (Claude Code)\\n'; exit 0; fi
if [ "\${1:-}" = auth ]; then
  case "\${FAKE_AUTH_MODE:-present}" in
    present) printf '%s\\n' '${FAKE_AUTH}' ;;
    absent) printf '%s\\n' '{"loggedIn":false,"authMethod":"none"}'; exit 1 ;;
    broken) printf 'not json, person@example.test\\n' ;;
    slow) sleep 5; printf '%s\\n' '${FAKE_AUTH}' ;;
  esac
  exit 0
fi
exit 0
`,
);
chmodSync(FAKE_CLAUDE, 0o755);
process.env.DARIUS_CLAUDE = FAKE_CLAUDE;
// The rituals' policy names `Bash(darius *)`: the runner wants darius on its PATH (tool-missing otherwise).
symlinkSync(join(import.meta.dirname, "..", "bin", "darius"), join(BIN, "darius"));
process.env.PATH = `${BIN}:${process.env.PATH ?? ""}`;
appendLine(openProject(GLOBAL_PROJECT, { create: true }), { who: "test", type: "harness.checked", harness: "claude", version: "2.1.999", outcome: "passed" });

// --- helpers ----------------------------------------------------------------------------

function fakeKey(): string {
  return `sk-ant-test-${randomBytes(20).toString("hex")}`;
}

/** No key file, no default anywhere (every workspace default in force is unset too), and no plan block. */
function fresh(projects: readonly string[] = []): void {
  rmSync(join(CONFIG, "keys"), { recursive: true, force: true });
  setLoginDefault({ scope: GLOBAL_SCOPE, order: null, who: "test" });
  const named = readLoginDefaults().workspaces.map((entry) => entry.scope.slice("workspace:".length));
  for (const project of new Set([...projects, ...named])) setLoginDefault({ scope: workspaceScope(project), order: null, who: "test" });
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
}

async function globalKey(): Promise<string> {
  const secret = fakeKey();
  await setKey({ provider: "anthropic", scope: GLOBAL_SCOPE, secret });
  return secret;
}

function blockPlan(): void {
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.blocked", login: "plan", until: new Date(Date.now() + 3_600_000).toISOString(), detail: "the plan hit its weekly limit" });
}

function line(type: string, at: string, fields: { [key: string]: JsonValue }, host = "host-a"): LedgerLine {
  return { v: 1, id: ulid(), at, host, who: "test", project: GLOBAL_PROJECT, type, ...fields };
}

function globalLinesOf(type: string): LedgerLine[] {
  return readLedger(openProject(GLOBAL_PROJECT)).filter((entry) => entry.type === type);
}

const POLICY: Policy = { mode: "report", may: ["Bash(darius *)"], hold: ["git push"] };

function seedRitual(project: string, slug = "heartbeat"): void {
  const now = new Date().toISOString();
  const header: Ritual = { id: ulid(), kind: "ritual", slug, title: "Heartbeat", created: now, updated: now, tags: [], cadence: "1d", anchor: "due", policy: POLICY };
  openProject(project, { create: true }).writeItem({ header, body: "Complete the run.\n" }, { who: "test" });
}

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

/** Runs a command in this process with the dispatcher's mapping of a usage error to exit 2. */
async function cli(command: Command, argv: string[]): Promise<CliRun> {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...parts: string[]) => out.push(parts.join(" "));
  console.error = (...parts: string[]) => err.push(parts.join(" "));
  try {
    const args: ParsedArgs = parseArgs(argv);
    const code = await command.run(args);
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  } catch (cause) {
    if (cause instanceof UsageError) return { code: 2, stdout: out.join("\n"), stderr: cause.message };
    throw cause;
  } finally {
    console.log = log;
    console.error = error;
  }
}

function dryEntry(result: CliRun): RitualEntry {
  const report: BatchReport = JSON.parse(result.stdout);
  const [entry] = report.projects.flatMap((one) => one.rituals);
  assert.ok(entry !== undefined, result.stdout);
  return entry;
}

const NOW = new Date();

/** The month's spend of a key with a budget of 1 USD: twice of it. */
function overBudget(): number {
  return 2;
}

/** A POST to the login API, as the page sends it. */
interface LoginPost {
  method: string;
  path: string;
  headers: Headers;
  body: string;
}

/** A stub CLI and the argv it was given. */
interface CliStub {
  run: CliRunner;
  calls: (readonly string[])[];
}

// --- 1. the marker ------------------------------------------------------------------------

test("the marker takes login as a string or a list; an empty list, a repeated, an unknown or a non-text entry is a marker error", () => {
  const file = "/repo/.darius.toml";
  const fine = decodeMarker('v = 2\nproject = "m"\n[profiles.a]\nlogin = "plan"\n[profiles.b]\nlogin = ["plan", "key"]\n[profiles.c]\nlogin = ["key"]\n', file);
  assert.deepEqual(fine.profiles, { a: { login: "plan" }, b: { login: ["plan", "key"] }, c: { login: ["key"] } });
  for (const [body, error] of [
    ["login = []", /:4: login must be "key" or "plan", or a list such as \["plan", "key"\]: the list is empty/u],
    ['login = ["plan", "plan"]', /login must be .*: "plan" is in the list twice/u],
    ['login = ["plan", "token"]', /login must be .*: "token" is not a login source/u],
    ["login = [1]", /./u],
    ["login = 1", /login must be "key" or "plan", or a list/u],
  ] as const) {
    assert.throws(() => decodeMarker(`v = 2\nproject = "m"\n[profiles.a]\n${body}\n`, file), error, body);
  }
});

test("profile resolution refuses a login the harness does not offer; the claude harness offers plan and key", () => {
  const repo = { profiles: { both: { login: ["key", "plan"] as const } }, file: "/repo/.darius.toml", defaultRitual: "both" };
  const resolved = resolveProfile({ policy: POLICY, repo: { ...repo, profiles: { both: { login: [...repo.profiles.both.login] } } }, global: () => undefined });
  assert.deepEqual(resolved.profile.login, ["key", "plan"]);
  assert.deepEqual(resolved.harness.logins, ["plan", "key"]);
  const keyOnly = { ...resolved.harness, logins: ["key" as const] };
  assert.ok(!keyOnly.logins.includes("plan"), "a later harness may offer only key: the check reads logins, not a fixed list");
});

// --- 2. the ledger line -------------------------------------------------------------------

test("login.default: the newest line per scope wins, null unsets, a broken line is passed over; the line syncs as scope and order", () => {
  const view = loginDefaultView([
    line(LOGIN_DEFAULT, "2026-11-01T00:00:00.000Z", { scope: "global", order: ["key"] }),
    line(LOGIN_DEFAULT, "2026-11-02T00:00:00.000Z", { scope: "global", order: ["plan", "key"] }, "host-b"),
    line(LOGIN_DEFAULT, "2026-11-03T00:00:00.000Z", { scope: "workspace:acme-web", order: ["plan"] }),
    line(LOGIN_DEFAULT, "2026-11-04T00:00:00.000Z", { scope: "workspace:acme-api", order: ["key"] }),
    line(LOGIN_DEFAULT, "2026-11-05T00:00:00.000Z", { scope: "workspace:acme-api", order: null }),
    line(LOGIN_DEFAULT, "2026-11-06T00:00:00.000Z", { scope: "global", order: ["plan", "plan"] }),
    line(LOGIN_DEFAULT, "2026-11-06T00:00:00.000Z", { scope: "everywhere", order: ["plan"] }),
  ]);
  assert.deepEqual(view.global?.order, ["plan", "key"], "the newest valid global line, from any host");
  assert.equal(view.global?.host, "host-b");
  assert.deepEqual(view.workspaces.map((entry) => [entry.scope, entry.order]), [["workspace:acme-web", ["plan"]]], "null unsets acme-api");

  fresh();
  setLoginDefault({ scope: workspaceScope("acme-web"), order: ["key", "plan"], who: "test" });
  const written = globalLinesOf(LOGIN_DEFAULT).at(-1);
  assert.equal(written?.scope, "workspace:acme-web");
  assert.deepEqual(written?.order, ["key", "plan"]);
  assert.deepEqual(readLoginDefaults().workspaces.find((entry) => entry.scope === "workspace:acme-web")?.order, ["key", "plan"]);
  setLoginDefault({ scope: workspaceScope("acme-web"), order: null, who: "test" });
  assert.equal(globalLinesOf(LOGIN_DEFAULT).at(-1)?.order, null);
  assert.equal(readLoginDefaults().workspaces.length, 0);
});

// --- 3. where the order comes from ----------------------------------------------------------

test("the order: the profile over the workspace default over the global default over the built-in path", () => {
  const defaults = loginDefaultView([
    line(LOGIN_DEFAULT, "2026-11-01T00:00:00.000Z", { scope: "global", order: ["key"] }),
    line(LOGIN_DEFAULT, "2026-11-01T00:00:00.000Z", { scope: "workspace:acme-web", order: ["plan", "key"] }),
  ]);
  assert.deepEqual(chooseLogin({ login: "plan", project: "acme-web", defaults }), { order: ["plan"], from: "profile" });
  assert.deepEqual(chooseLogin({ login: ["key", "plan"], project: "acme-web", defaults }), { order: ["key", "plan"], from: "profile" });
  assert.deepEqual(chooseLogin({ project: "acme-web", defaults }), { order: ["plan", "key"], from: "workspace" });
  assert.deepEqual(chooseLogin({ project: "acme-api", defaults }), { order: ["key"], from: "global" });
  assert.deepEqual(chooseLogin({ project: "acme-api", defaults: loginDefaultView([]) }), { order: null, from: "built-in" });
});

// --- 4. the decision ----------------------------------------------------------------------

test("an order passes over a plan login at its limit and takes the key; the plan block's reset time comes along", async () => {
  fresh();
  const secret = await globalKey();
  blockPlan();
  const decided = await decideLogin({ login: ["plan", "key"], project: "lo-a", now: new Date() });
  assert.ok(decided.ok, JSON.stringify(decided));
  assert.equal(decided.login.kind, "key");
  assert.equal(decided.from, "profile");
  assert.deepEqual(decided.passedOver.map(({ source, reason }) => ({ source, reason })), [{ source: "plan", reason: "plan-limit" }]);
  assert.match(decided.passedOver[0]?.until ?? "", /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u);
  assert.equal(JSON.stringify(decided).includes(secret), false, "the key prints as [secret]");
});

test("an order passes over a key with no-key, key-blocked and key-unreadable, and takes the plan with no warning", async () => {
  fresh();
  const none = await decideLogin({ login: ["key", "plan"], project: "lo-b", now: new Date() });
  assert.ok(none.ok);
  assert.deepEqual(none.login, { kind: "plan" }, "no NO_KEY_WARNING: the operator chose this order");
  assert.deepEqual(none.passedOver, [{ source: "key", reason: "no-key" }]);

  const print = fingerprint(await globalKey());
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "key.blocked", fingerprint: print, reason: "rejected", detail: "HTTP 401" });
  const blocked = await decideLogin({ login: ["key", "plan"], project: "lo-b", now: new Date() });
  assert.ok(blocked.ok);
  assert.deepEqual(blocked.passedOver, [{ source: "key", reason: "key-blocked" }]);
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "key.unblocked", fingerprint: print, by: "operator" });

  chmodSync(keysFile(), 0o644);
  const unreadable = await decideLogin({ login: ["key", "plan"], project: "lo-b", now: new Date() });
  chmodSync(keysFile(), 0o600);
  assert.ok(unreadable.ok);
  assert.deepEqual(unreadable.passedOver, [{ source: "key", reason: "key-unreadable" }]);
});

test("a key at 100 percent of its budget is passed over; settleLogin writes its budget block once, and a dry run (no settle) writes none", async () => {
  fresh();
  const print = fingerprint(await globalKey());
  setBudget("anthropic", GLOBAL_SCOPE, 1);
  const decided = await decideLogin({ login: ["key", "plan"], project: "lo-c", now: new Date(), spend: overBudget });
  assert.ok(decided.ok);
  assert.equal(decided.login.kind, "plan");
  assert.deepEqual(decided.passedOver, [{ source: "key", reason: "budget-used-up" }]);
  assert.deepEqual(decided.alerts, [], "a key refused at 100 percent sends its alert through its block line, not from here");
  assert.equal(decided.block?.print, print, "the block a real run must write");
  const before = globalLinesOf("key.blocked").length;
  // The dry run: decideLogin only, and no line.
  await decideLogin({ login: ["key", "plan"], project: "lo-c", now: new Date(), spend: overBudget });
  assert.equal(globalLinesOf("key.blocked").length, before, "a decision writes nothing");
  settleLogin(decided, { now: new Date(), who: "test" });
  assert.equal(globalLinesOf("key.blocked").length, before + 1, "the real run writes the block");
  const again = await decideLogin({ login: ["key", "plan"], project: "lo-c", now: new Date(), spend: overBudget });
  settleLogin(again, { now: new Date(), who: "test" });
  assert.equal(globalLinesOf("key.blocked").length, before + 1, "one block, one line");
  assert.deepEqual(again.ok ? again.passedOver : [], [{ source: "key", reason: "budget-used-up" }], "the blocked key is passed over by its block");
  setBudget("anthropic", GLOBAL_SCOPE, 0);
});

test("no source can start: the skip has the reason of the first source, and the detail names each source", async () => {
  fresh();
  blockPlan();
  const planFirst = await decideLogin({ login: ["plan", "key"], project: "lo-d", now: new Date() });
  assert.equal(planFirst.ok, false);
  assert.ok(!planFirst.ok);
  assert.equal(planFirst.reason, "plan-limit");
  assert.match(planFirst.detail, /^no login of the order plan, key can start\. the plan login cannot start \(plan-limit\): .*\. the key cannot start \(no-key\): no Anthropic key for lo-d/u);
  assert.deepEqual(planFirst.passedOver, [], "nothing was passed over for another source");
  const keyFirst = await decideLogin({ login: ["key", "plan"], project: "lo-d", now: new Date() });
  assert.ok(!keyFirst.ok);
  assert.equal(keyFirst.reason, "no-key");
});

test("a single source behaves as before: key never takes the plan, plan never a key; the built-in path is unchanged", async () => {
  fresh();
  const key = await decideLogin({ login: "key", project: "lo-e", now: new Date() });
  assert.ok(!key.ok);
  assert.equal(key.reason, "no-key");
  assert.match(key.detail, /^no Anthropic key for lo-e on /u, "the detail of one source is its own words");
  assert.deepEqual(key.passedOver, []);
  const builtIn = await decideLogin({ project: "lo-e", now: new Date() });
  assert.ok(builtIn.ok);
  assert.deepEqual(builtIn.login, { kind: "plan", warning: NO_KEY_WARNING });
  assert.equal(builtIn.from, "built-in");
  assert.equal(builtIn.order, null);
  await globalKey();
  const plan = await decideLogin({ login: "plan", project: "lo-e", now: new Date() });
  assert.ok(plan.ok);
  assert.deepEqual(plan.login, { kind: "plan" });
  blockPlan();
  const blockedPlan = await decideLogin({ login: "plan", project: "lo-e", now: new Date() });
  assert.ok(!blockedPlan.ok);
  assert.equal(blockedPlan.reason, "plan-limit");
});

test("an operator default with a source the harness does not offer: passed over as not-offered; with none offered the skip is no-login", async () => {
  fresh(["lo-f"]);
  await globalKey();
  setLoginDefault({ scope: workspaceScope("lo-f"), order: ["plan", "key"], who: "test" });
  const keyOnly = await decideLogin({ project: "lo-f", now: new Date(), offered: ["key"] });
  assert.ok(keyOnly.ok);
  assert.equal(keyOnly.login.kind, "key");
  assert.equal(keyOnly.from, "workspace");
  assert.deepEqual(keyOnly.passedOver, [{ source: "plan", reason: "not-offered" }]);
  setLoginDefault({ scope: workspaceScope("lo-f"), order: ["plan"], who: "test" });
  const none = await decideLogin({ project: "lo-f", now: new Date(), offered: ["key"] });
  assert.ok(!none.ok);
  assert.equal(none.reason, "no-login");
  assert.match(none.detail, /the harness offers the logins key, and the login order plan \(workspace\) names none of them/u);
  setLoginDefault({ scope: workspaceScope("lo-f"), order: null, who: "test" });
});

// --- 5. the dry run and the run lines -------------------------------------------------------

test("dry run: the line names the origin and the passed-over source; --json adds loginOrder, loginFrom and passedOver", async () => {
  fresh(["lo-dry"]);
  seedRitual("lo-dry");
  setLoginDefault({ scope: workspaceScope("lo-dry"), order: ["plan"], who: "test" });
  const plan = await cli(runCommand, ["now", "heartbeat", "--project", "lo-dry", "--dry-run"]);
  assert.match(plan.stdout, /^ {2}· heartbeat: due, would start with claude, built-in profile, headless, plan login \(workspace default\) \(dry run\)$/mu);
  const planJson = dryEntry(await cli(runCommand, ["now", "heartbeat", "--project", "lo-dry", "--dry-run", "--json"]));
  assert.equal(planJson.login, "plan");
  assert.deepEqual(planJson.loginOrder, ["plan"]);
  assert.equal(planJson.loginFrom, "workspace");
  assert.deepEqual(planJson.passedOver, []);

  const print = fingerprint(await globalKey());
  setLoginDefault({ scope: workspaceScope("lo-dry"), order: null, who: "test" });
  setLoginDefault({ scope: GLOBAL_SCOPE, order: ["plan", "key"], who: "test" });
  blockPlan();
  const sizes = readLedger(openProject(GLOBAL_PROJECT)).length;
  const key = await cli(runCommand, ["now", "heartbeat", "--project", "lo-dry", "--dry-run"]);
  assert.match(key.stdout, new RegExp(`headless, key ${print} \\(global, global default\\), limit 5 USD \\(plan login passed over: plan-limit until \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}\\) \\(dry run\\)$`, "mu"));
  const keyJson = dryEntry(await cli(runCommand, ["now", "heartbeat", "--project", "lo-dry", "--dry-run", "--json"]));
  assert.equal(keyJson.login, "key");
  assert.equal(keyJson.key, print);
  assert.equal(keyJson.scope, "global");
  assert.deepEqual(keyJson.loginOrder, ["plan", "key"]);
  assert.equal(keyJson.loginFrom, "global");
  assert.deepEqual(keyJson.passedOver?.map(({ source, reason }) => ({ source, reason })), [{ source: "plan", reason: "plan-limit" }]);
  assert.equal(readLedger(openProject(GLOBAL_PROJECT)).length, sizes, "a dry run writes no line");

  const report: BatchReport = {
    ok: true,
    date: "2026-11-29",
    host: "host-a",
    dryRun: true,
    errors: [],
    projects: [{ project: "lo-dry", syncBefore: "skipped", syncAfter: "skipped", rituals: [{ slug: "x", action: "would-start", harness: "claude", surface: "headless", login: "plan", loginFrom: "profile", passedOver: [{ source: "key", reason: "no-key" }] }] }],
  };
  assert.ok(formatReport(report).some((text) => text.includes("plan login (key passed over: no-key) (dry run)")), "a profile order names no origin, only what it passed over");
});

test("a real run writes login, login_from and login_passed on run.started and run.cost, and run show names the passed-over source", async () => {
  fresh(["lo-real"]);
  const print = fingerprint(await globalKey());
  seedRitual("lo-real");
  setLoginDefault({ scope: workspaceScope("lo-real"), order: ["plan", "key"], who: "test" });
  blockPlan();
  const { report } = await runDue({ projects: ["lo-real"], isDryRun: false, who: "test", timeoutMs: 60_000, now: {}, inject: { cfg: loadConfigIfPresent(), s3: null } });
  const [entry] = report.projects.flatMap((one) => one.rituals);
  assert.equal(entry?.action, "started", JSON.stringify(entry));
  assert.equal(entry?.login, "key");
  assert.equal(entry?.key, print);
  const lines = readLedger(openProject("lo-real")).filter((one) => one.run === entry?.run);
  const started = lines.find((one) => one.type === "run.started");
  const cost = lines.find((one) => one.type === "run.cost");
  for (const written of [started, cost]) {
    assert.equal(written?.login, "key", written?.type);
    assert.equal(written?.login_from, "workspace", written?.type);
    assert.deepEqual(written?.login_passed, [{ source: "plan", reason: "plan-limit" }], written?.type);
  }
  assert.equal(passedOverWords(lines), "login: the run passed over the plan login (plan-limit) and used the key.");
  const shown = await cli(runCommand, ["show", entry?.run ?? "", "--project", "lo-real"]);
  assert.match(shown.stdout, /^login: the run passed over the plan login \(plan-limit\) and used the key\.$/mu);
  fresh(["lo-real"]);
  // With nothing passed over, the lines have login_from and no login_passed, and run show adds no sentence.
  seedRitual("lo-real", "second");
  const second = await runDue({ projects: ["lo-real"], isDryRun: false, who: "test", timeoutMs: 60_000, now: {}, only: "second", inject: { cfg: loadConfigIfPresent(), s3: null } });
  const [plain] = second.report.projects.flatMap((one) => one.rituals);
  const plainStart = readLedger(openProject("lo-real")).find((one) => one.run === plain?.run && one.type === "run.started");
  assert.equal(plainStart?.login_from, "built-in");
  assert.equal(plainStart?.login_passed, undefined);
  assert.equal(passedOverWords(readLedger(openProject("lo-real")).filter((one) => one.run === plain?.run)), null);
});

test("marker check: a list prints as plan, key in --resolved, and the JSON keeps the list", async () => {
  const { markerCommand } = await import("../src/cli/marker.ts");
  const dir = join(SANDBOX, "marker-list");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), 'v = 3\nproject = "lo-marker"\ntz = "UTC"\n[profiles.both]\nlogin = ["plan", "key"]\n[rituals.daily]\ntitle = "Daily"\nskill = "daily"\nprofile = "both"\nmode = "report"\nmay = ["Read"]\n');
  const text = await cli(markerCommand, ["check", dir, "--resolved", "daily"]);
  assert.equal(text.code, 0, `${text.stdout} ${text.stderr}`);
  assert.match(text.stdout, /^login: plan, key$/mu);
  const json = JSON.parse((await cli(markerCommand, ["check", dir, "--resolved", "daily", "--json"])).stdout);
  assert.deepEqual(json.login, ["plan", "key"]);
});

// --- 6. darius login ------------------------------------------------------------------------

test("login set, unset and show: the line, the sentence, --json, the rituals of a project with their order and origin", async () => {
  fresh(["lo-cli"]);
  const set = await cli(loginCommand, ["set", "plan,key"]);
  assert.equal(set.code, 0, set.stdout);
  assert.equal(set.stdout, "✓ Runs in all workspaces now take the login order plan, key, unless a profile sets login.");
  const ws = await cli(loginCommand, ["set", "key", "--workspace", "lo-cli", "--json"]);
  assert.deepEqual(JSON.parse(ws.stdout), { ok: true, scope: "workspace:lo-cli", order: ["key"], message: "Runs in the workspace lo-cli now take the login order key, unless a profile sets login." });
  const dir = linkedCheckout("lo-cli", 'v = 2\n[profiles.planned]\nlogin = "plan"\n');
  seedRitual("lo-cli", "heartbeat");
  const profiled: Ritual = { id: ulid(), kind: "ritual", slug: "weekly", title: "Weekly", created: NOW.toISOString(), updated: NOW.toISOString(), tags: [], cadence: "7d", anchor: "due", policy: { ...POLICY, profile: "planned" } };
  openProject("lo-cli").writeItem({ header: profiled, body: "x\n" }, { who: "test" });
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const shown = await cli(loginCommand, ["show"]);
    assert.equal(shown.code, 0);
    assert.match(shown.stdout, /^global default: plan, key \(set .* on host-a\)$/mu);
    assert.match(shown.stdout, /^workspace lo-cli: key \(set /mu);
    assert.match(shown.stdout, /^plan login on host-a: present \(max\), claude\.ai$/mu);
    assert.match(shown.stdout, /^ {2}heartbeat: key \(the workspace default\)$/mu);
    assert.match(shown.stdout, /^ {2}weekly: plan \(from its profile\)$/mu);
    const json = JSON.parse((await cli(loginCommand, ["show", "--json"])).stdout);
    assert.deepEqual(json.planLogin, { present: true, plan: "max", method: "claude.ai" }, "only three fields of claude auth status");
    assert.deepEqual(json.defaults.global.order, ["plan", "key"]);
    assert.deepEqual(json.rituals.find((one: { slug: string }) => one.slug === "weekly"), { slug: "weekly", order: ["plan"], from: "profile" });
    for (const output of [shown.stdout, JSON.stringify(json)]) {
      assert.equal(output.includes("person@example.test"), false, "never the account email");
      assert.equal(output.includes("Example Org Name") || output.includes("org-secret-id"), false, "never the organization");
    }
  } finally {
    process.chdir(cwd);
  }
  const unset = await cli(loginCommand, ["unset", "--workspace", "lo-cli", "--json"]);
  assert.deepEqual(JSON.parse(unset.stdout).order, null);
  assert.equal((await cli(loginCommand, ["unset"])).stdout, "✓ The login default for all workspaces is unset: its runs take the key when one resolves, else the plan.");
  assert.equal(readLoginDefaults().global, null);
});

test("login: usage errors exit 2, and set and unset refuse inside a run while show still reads", async () => {
  for (const argv of [[], ["nope"], ["set"], ["set", "plan,plan"], ["set", "token"], ["set", "plan", "key"], ["unset", "plan"], ["show", "--workspace", "x"], ["set", "plan", "--workspace"], ["set", "plan", "--workspace", "Not A Name"]]) {
    assert.equal((await cli(loginCommand, argv)).code, 2, argv.join(" "));
  }
  assert.deepEqual(parseOrderArg("key,plan"), ["key", "plan"]);
  process.env.DARIUS_RUN = "01RUN";
  try {
    const before = globalLinesOf(LOGIN_DEFAULT).length;
    const refused = await cli(loginCommand, ["set", "plan", "--json"]);
    assert.equal(refused.code, 1);
    assert.match(JSON.parse(refused.stdout).error, /for a person/u);
    assert.equal((await cli(loginCommand, ["unset"])).code, 1);
    assert.equal(globalLinesOf(LOGIN_DEFAULT).length, before, "a run writes no login.default line");
    assert.equal((await cli(loginCommand, ["show", "--json"])).code, 0);
  } finally {
    delete process.env.DARIUS_RUN;
  }
});

test("login set and unset refuse --project with a usage error that names --workspace, and write nothing", async () => {
  fresh();
  const before = globalLinesOf(LOGIN_DEFAULT).length;
  for (const argv of [["set", "key", "--project", "lo-cli"], ["unset", "--project", "lo-cli"]]) {
    const refused = await cli(loginCommand, argv);
    assert.equal(refused.code, 2, argv.join(" "));
    assert.match(refused.stderr, /does not take --project: use --workspace <project>/u);
  }
  assert.equal(globalLinesOf(LOGIN_DEFAULT).length, before, "no default changed");
  assert.equal(readLoginDefaults().global, null);
});

test("the writing key verbs refuse --project with a usage error that names --workspace; list and check still take it", async () => {
  const { makeKeyCommand } = await import("../src/cli/key.ts");
  const keyCommand = makeKeyCommand({ isTerminal: () => false });
  fresh();
  await globalKey();
  const before = readLedger(openProject(GLOBAL_PROJECT)).length;
  for (const argv of [["set", "anthropic", "--stdin", "--project", "lo-cli"], ["remove", "anthropic", "--project", "lo-cli"], ["budget", "anthropic", "25", "--project", "lo-cli"], ["unblock", "anthropic", "--project", "lo-cli"], ["unblock", "plan", "--project", "lo-cli"]]) {
    const refused = await cli(keyCommand, argv);
    assert.equal(refused.code, 2, argv.join(" "));
    assert.match(refused.stderr, /does not take --project: name the scope with --workspace <project> or --global/u, argv.join(" "));
  }
  assert.equal(readLedger(openProject(GLOBAL_PROJECT)).length, before, "no key line written");
  assert.equal((await cli(keyCommand, ["list", "--project", "lo-cli", "--json"])).code, 0);
});

test("login show --project reads the marker of the project's linked checkout; with no checkout on this host it says so and shows no order", async () => {
  fresh(["lo-proj"]);
  setLoginDefault({ scope: GLOBAL_SCOPE, order: ["plan"], who: "test" });
  linkedCheckout("lo-proj", 'v = 2\n[profiles.k]\nlogin = "key"\n[defaults]\nritual = "k"\n');
  seedRitual("lo-proj");
  const json = JSON.parse((await cli(loginCommand, ["show", "--project", "lo-proj", "--json"])).stdout);
  assert.deepEqual(json.rituals, [{ slug: "heartbeat", order: ["key"], from: "profile" }], "the profile of the checkout's marker, not the global default");
  assert.equal(json.noCheckout, null);
  const text = (await cli(loginCommand, ["show", "--project", "lo-proj"])).stdout;
  assert.match(text, /^ {2}heartbeat: key \(from its profile\)$/mu);

  const gone = join(SANDBOX, "lo-gone-checkout");
  mkdirSync(gone, { recursive: true });
  writeFileSync(join(gone, ".darius.toml"), 'project = "lo-gone"\nv = 2\n[profiles.k]\nlogin = "key"\n[defaults]\nritual = "k"\n');
  writeLink("lo-gone", gone);
  seedRitual("lo-gone");
  rmSync(gone, { recursive: true, force: true });
  const missing = JSON.parse((await cli(loginCommand, ["show", "--project", "lo-gone", "--json"])).stdout);
  assert.deepEqual(missing.rituals, [{ slug: "heartbeat", order: null, from: "unknown" }], "no order a real run would not take");
  assert.match(missing.noCheckout, /is gone: run `darius link`/u);
  const said = (await cli(loginCommand, ["show", "--project", "lo-gone"])).stdout;
  assert.match(said, /^! no checkout of lo-gone on this host, so its runs do not start here and their login order is not known: /mu);
  assert.match(said, /^rituals of lo-gone in the store: heartbeat$/mu);
  assert.doesNotMatch(said, /heartbeat: plan/u, "never the global default for a ritual whose marker is not here");
  fresh();
});

test("login show lists only rituals that can still run: a retired ritual with a missing profile is not shown, in text and in --json", async () => {
  fresh(["lo-retired"]);
  linkedCheckout("lo-retired", 'v = 2\n[profiles.k]\nlogin = "key"\n[defaults]\nritual = "k"\n');
  seedRitual("lo-retired");
  seedRitual("lo-retired", "old-check");
  const project = openProject("lo-retired");
  const old = project.readItem<Ritual>("ritual", "old-check");
  assert.ok(old !== null);
  project.writeItem({ header: { ...old.header, policy: { ...POLICY, profile: "x" } }, body: old.body }, { who: "test" });
  const before = JSON.parse((await cli(loginCommand, ["show", "--project", "lo-retired", "--json"])).stdout);
  assert.match(JSON.stringify(before.rituals), /profile \\"x\\" is not defined/u, "while it is active, its problem shows");
  appendLine(project, { who: "test", type: "ritual.lifecycle", item: "ritual/old-check", state: "retired" });
  const json = JSON.parse((await cli(loginCommand, ["show", "--project", "lo-retired", "--json"])).stdout);
  assert.deepEqual(json.rituals, [{ slug: "heartbeat", order: ["key"], from: "profile" }]);
  const text = (await cli(loginCommand, ["show", "--project", "lo-retired"])).stdout;
  assert.match(text, /^ {2}heartbeat: key \(from its profile\)$/mu);
  assert.doesNotMatch(text, /old-check|is not defined/u);
  fresh();
});

test("the run gate denies darius login set and unset, /api/login/ and /api/login.json, and lets login show and other text pass", () => {
  for (const command of ["darius login set plan", "darius --json login unset --workspace acme-web", "./bin/darius login set key,plan", "bun src/cli.ts login set plan"]) {
    assert.equal(changesLogin(command), true, command);
  }
  for (const command of ["darius login show", "darius login show --json", "gh auth login", "grep -n login src/cli/login.ts", "echo darius && login set"]) {
    assert.equal(changesLogin(command), false, command);
  }
  assert.equal(callsWebWrite("curl -X POST http://host-a:4747/api/login/set -d '{}'"), true);
  assert.equal(callsWebWrite("curl -X POST http://host-a:4747/api/login/unset"), true);
  assert.equal(readsKeyState("curl -s http://host-a:4747/api/login.json"), true);
  assert.equal(readsKeyState("cat docs/keys.md"), false);
});

// --- 7. the reader of claude auth status ------------------------------------------------------

test("claude auth status: present, absent, broken output, a missing binary and a timeout; only three fields are kept", () => {
  assert.deepEqual(parseAuthStatus(FAKE_AUTH), { present: true, plan: "max", method: "claude.ai" });
  assert.deepEqual(parseAuthStatus('{"loggedIn":true,"subscriptionType":"person@example.test"}'), { present: true, plan: null, method: null }, "a field that is not a short word is dropped");
  const read = (mode: string, extra: { bin?: string; timeoutMs?: number } = {}): ReturnType<typeof readPlanLogin> => {
    process.env.FAKE_AUTH_MODE = mode;
    try {
      return readPlanLogin(extra);
    } finally {
      delete process.env.FAKE_AUTH_MODE;
    }
  };
  assert.deepEqual(read("present"), { present: true, plan: "max", method: "claude.ai" });
  assert.deepEqual(read("absent"), { present: false, plan: null, method: "none" });
  assert.deepEqual(read("broken"), { present: null, plan: null, method: null });
  assert.deepEqual(read("present", { bin: join(SANDBOX, "no-such-claude") }), { present: null, plan: null, method: null });
  assert.deepEqual(read("slow", { timeoutMs: 300 }), { present: null, plan: null, method: null });
});

test("login show with no binary says not known and exits 0; doctor warns when a default names plan and the plan login is absent", async () => {
  const saved = process.env.DARIUS_CLAUDE;
  process.env.DARIUS_CLAUDE = join(SANDBOX, "no-such-claude");
  try {
    const shown = await cli(loginCommand, ["show"]);
    assert.equal(shown.code, 0);
    assert.match(shown.stdout, /^plan login on host-a: not known$/mu);
  } finally {
    process.env.DARIUS_CLAUDE = saved;
  }
  fresh();
  let asked = 0;
  const absent = (): ReturnType<typeof readPlanLogin> => {
    asked += 1;
    return { present: false, plan: null, method: null };
  };
  assert.deepEqual(planDoctorLines({ cwd: SANDBOX, read: absent }), [], "nothing names plan: no line, and the harness is not asked");
  assert.equal(asked, 0);
  setLoginDefault({ scope: GLOBAL_SCOPE, order: ["plan", "key"], who: "test" });
  const lines = planDoctorLines({ cwd: SANDBOX, read: absent });
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /^WARN: the global default names the plan login, and this host has no Claude plan login/u);
  assert.equal(asked, 1, "asked once");
  assert.deepEqual(planDoctorLines({ cwd: SANDBOX, read: () => ({ present: null, plan: null, method: null }) }), [], "not known: no warning");
  fresh();
});

// --- 8. the web API ---------------------------------------------------------------------------

function post(verb: string, body: JsonValue, overrides: { method?: string; headers?: Record<string, string> } = {}): LoginPost {
  return {
    method: overrides.method ?? "POST",
    path: `${LOGIN_API_PREFIX}${verb}`,
    headers: new Headers({ origin: "http://127.0.0.1:4747", host: "127.0.0.1:4747", "content-type": "application/json", ...overrides.headers }),
    body: JSON.stringify(body),
  };
}

function stub(stdout: string): CliStub {
  const calls: (readonly string[])[] = [];
  const run: CliRunner = (argv) => {
    calls.push(argv);
    const answer: CliAnswer = { code: 0, error: "", stdout };
    return Promise.resolve(answer);
  };
  return { run, calls };
}

const PERSON = { who: "owner on phone" };

test("POST /api/login/set and unset: the argv, the guards and the bodies", async () => {
  openProject("acme-web", { create: true });
  const ok = stub('{"ok":true,"message":"Runs in the workspace acme-web now take the login order plan, key, unless a profile sets login."}\n');
  const set = await loginApi(post("set", { order: ["plan", "key"], workspace: "acme-web" }), PERSON, ok.run);
  assert.equal(set.status, 200);
  assert.deepEqual(ok.calls[0], ["login", "set", "plan,key", "--workspace=acme-web", "--json"]);
  await loginApi(post("unset", {}), PERSON, ok.run);
  assert.deepEqual(ok.calls[1], ["login", "unset", "--json"]);
  const refusals: [ReturnType<typeof post>, typeof PERSON | { who: string; local: true }, number][] = [
    [post("set", { order: ["plan"] }, { method: "GET" }), PERSON, 405],
    [post("set", { order: ["plan"] }), { who: "loopback", local: true }, 403],
    [post("set", { order: ["plan"] }, { headers: { origin: "http://evil.test" } }), PERSON, 403],
    [post("set", { order: ["plan"] }, { headers: { "content-type": "text/plain" } }), PERSON, 415],
    [post("set", { order: ["plan"], extra: 1 }), PERSON, 400],
    [post("set", { order: [] }), PERSON, 400],
    [post("set", { order: ["plan", "plan"] }), PERSON, 400],
    [post("set", { order: "plan" }), PERSON, 400],
    [post("set", { order: ["plan"], workspace: "no-such-workspace" }), PERSON, 400],
    [post("unset", { order: ["plan"] }), PERSON, 400],
    [post("other", {}), PERSON, 404],
  ];
  const quiet = stub("{}");
  for (const [request, viewer, status] of refusals) {
    const reply = await loginApi(request, viewer, quiet.run);
    assert.equal(reply.status, status, `${request.path} ${request.body}`);
  }
  assert.equal(quiet.calls.length, 0, "a refusal spawns nothing");
  const loopback = await loginApi(post("set", { order: ["plan"] }), { who: "x", local: true }, quiet.run);
  assert.deepEqual(loopback.body, { ok: false, error: LOOPBACK_LOGIN });
});

test("POST /api/login/set runs the real CLI and writes one login.default line", async () => {
  fresh();
  const { runCli } = await import("../src/web/action-api.ts");
  const reply = await loginApi(post("set", { order: ["key", "plan"] }), PERSON, runCli);
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.deepEqual(readLoginDefaults().global?.order, ["key", "plan"]);
  fresh();
});

test("GET /api/login.json: the defaults, this host's plan login and the blocks, behind the same access as a page; no email", async () => {
  fresh();
  setLoginDefault({ scope: GLOBAL_SCOPE, order: ["plan"], who: "test" });
  appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.blocked", login: "plan", until: new Date(Date.now() + 3_600_000).toISOString(), detail: "limit" });
  const reply = await respond("GET", new URL("http://host-a:4747/api/login.json"), new Headers(), "owner on host-b", new WebApp(join(SANDBOX, "no-build")));
  assert.equal(reply.status, 200);
  const text = reply.body instanceof Uint8Array ? new TextDecoder().decode(reply.body) : reply.body;
  const body = JSON.parse(text);
  assert.deepEqual(body.defaults.global.order, ["plan"]);
  assert.equal(body.planBlock.host, hostId());
  assert.deepEqual(Object.keys(body.planLogin).toSorted(), ["method", "plan", "present"]);
  assert.equal(text.includes("person@example.test"), false);
  const pure = loginStatusOf({ lines: [line("login.blocked", "2026-11-01T00:00:00.000Z", { login: "plan", until: "2099-01-01T00:00:00.000Z", detail: "x" }, "host-b")], planLogin: { present: false, plan: null, method: null }, now: NOW, host: "host-a", workspaces: [] });
  assert.equal(pure.planBlock, null);
  assert.deepEqual(pure.otherBlocks.map((block) => block.host), ["host-b"]);
  fresh();
});

// --- 9. missing plan login and expired OAuth fallback -----------------------------------------

function absentPlan(): ReturnType<typeof readPlanLogin> {
  return { present: false, plan: null, method: "none" };
}

function unknownPlan(): ReturnType<typeof readPlanLogin> {
  return { present: null, plan: null, method: null };
}

test("missing plan login (claude auth status false): plan, key falls back to key; plan-only skips as no-plan; unknown stays usable", async () => {
  fresh(["lo-noplan"]);

  // No key and no plan login: skips as no-plan, naming both sources.
  const neither = await decideLogin({ login: ["plan", "key"], project: "lo-noplan", now: new Date(), planLogin: absentPlan });
  assert.equal(neither.ok, false);
  assert.ok(!neither.ok);
  assert.equal(neither.reason, "no-plan");
  assert.match(neither.detail, /the plan login cannot start \(no-plan\).*the key cannot start \(no-key\)/u);

  // Plan-only with absent plan login skips as no-plan.
  const planOnly = await decideLogin({ login: "plan", project: "lo-noplan", now: new Date(), planLogin: absentPlan });
  assert.ok(!planOnly.ok);
  assert.equal(planOnly.reason, "no-plan");

  // Unknown plan login (e.g. claude auth status unavailable) does not skip plan.
  const unsure = await decideLogin({ login: "plan", project: "lo-noplan", now: new Date(), planLogin: unknownPlan });
  assert.ok(unsure.ok);
  assert.equal(unsure.login.kind, "plan");

  // Global key set + plan, key order + absent plan login -> passes over plan as no-plan and takes key.
  const print = fingerprint(await globalKey());
  setLoginDefault({ scope: GLOBAL_SCOPE, order: ["plan", "key"], who: "test" });
  const fellBack = await decideLogin({ project: "lo-noplan", now: new Date(), planLogin: absentPlan });
  assert.ok(fellBack.ok);
  assert.equal(fellBack.login.kind, "key");
  assert.equal(fellBack.login.record.fingerprint, print);
  assert.deepEqual(fellBack.passedOver, [{ source: "plan", reason: "no-plan" }]);

  // End-to-end runDue with FAKE_AUTH_MODE=absent uses key directly without launching plan.
  seedRitual("lo-noplan", "one");
  seedRitual("lo-noplan", "two");
  process.env.FAKE_AUTH_MODE = "absent";
  try {
    const dry = await cli(runCommand, ["now", "one", "--project", "lo-noplan", "--dry-run"]);
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stdout, /plan login passed over: no-plan/u);

    const { report } = await runDue({ projects: ["lo-noplan"], isDryRun: false, who: "test", timeoutMs: 60_000, now: {}, inject: { cfg: loadConfigIfPresent(), s3: null } });
    const rituals = report.projects.flatMap((one) => one.rituals);
    assert.equal(rituals.length, 2);
    for (const entry of rituals) {
      assert.equal(entry.action, "started");
      assert.equal(entry.login, "key");
      assert.equal(entry.key, print);
      const started = readLedger(openProject("lo-noplan")).find((one) => one.run === entry.run && one.type === "run.started");
      assert.deepEqual(started?.login_passed, [{ source: "plan", reason: "no-plan" }]);
    }
  } finally {
    delete process.env.FAKE_AUTH_MODE;
  }
  fresh(["lo-noplan"]);
});
