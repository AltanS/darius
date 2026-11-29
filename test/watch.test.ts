/**
 * Watch (0.148.0, docs/concept.md, "Harnesses, profiles and surfaces" > "Surfaces"): the profile key,
 * the operator default (`watch.default` in `_global`) and its precedence, `darius watch`, the gate,
 * the viewer's name, argv, labels and fallback against a fake hc (test/helpers/fake-hc.ts), the
 * session id and transcript path, the viewer's rendering and end states, the cleanup, the doctor
 * line and the dry run. The real `claude` and the real hc are never started: DARIUS_CLAUDE and
 * DARIUS_HC point at fakes.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-watch-"));
const STATE = join(SANDBOX, "state");
const CONFIG = join(SANDBOX, "config");
const CLAUDE_HOME = join(SANDBOX, "claude-home");
const FAKE_HC_DIR = join(SANDBOX, "fake-hc");
process.env.DARIUS_STATE_DIR = STATE;
process.env.DARIUS_CONFIG_DIR = CONFIG;
process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;
process.env.FAKE_HC_DIR = FAKE_HC_DIR;
mkdirSync(CONFIG, { recursive: true });
mkdirSync(FAKE_HC_DIR, { recursive: true });
writeFileSync(join(CONFIG, "config.toml"), 'host = "host-a"\n\n[run]\nsandbox = "off"\n');
for (const name of ["DARIUS_PROJECT", "DARIUS_RUN", "DARIUS_RUN_POLICY", "DARIUS_WEB_URL", "ANTHROPIC_API_KEY"]) delete process.env[name];

const { writeFakeHc } = await import("./helpers/fake-hc.ts");
const { parseArgs } = await import("../src/cli/args.ts");
const { watchCommand, parseWatchArg, watchDoctorLines } = await import("../src/cli/watch.ts");
const { profileCommand } = await import("../src/cli/profile.ts");
const { runCommand } = await import("../src/cli/run.ts");
const { runWatchVerb } = await import("../src/cli/run-watch.ts");
const { UsageError } = await import("../src/cli/registry.ts");
const { loadConfigIfPresent } = await import("../src/core/config.ts");
const { GLOBAL_SCOPE, workspaceScope } = await import("../src/core/keys.ts");
const { appendLine, readLedger } = await import("../src/core/ledger.ts");
const { decodeMarker } = await import("../src/core/marker.ts");
const { GLOBAL_PROJECT, openProject } = await import("../src/core/store.ts");
const { ulid } = await import("../src/core/ulid.ts");
const { chooseWatch, decideWatch, readWatchDefaults, setWatchDefault, watchDefaultView, WATCH_DEFAULT } = await import("../src/core/watch-default.ts");
const { claudeHarness } = await import("../src/harness/claude.ts");
const { changesWatch } = await import("../src/harness/gate.ts");
const { resolveProfile } = await import("../src/harness/profile.ts");
const { dariusBin } = await import("../src/runner/launch.ts");
const { formatReport } = await import("../src/runner/report.ts");
const { runDue } = await import("../src/runner/run-due.ts");
const { beginWatch, endWatch } = await import("../src/runner/watch.ts");
const { hcUnavailableSync } = await import("../src/surface/hc-rpc.ts");
const { closeFinishedWatchTerminals, readWatchInfo, startWatchTerminal, watchLabels, watchLimit, watchName, WATCH_FILE, WATCH_INFO_FILE, WATCH_LABELS } = await import("../src/surface/watch.ts");
const { rpc } = await import("../src/surface/hc-rpc.ts");
const { CLIP_INPUT, CLIP_TEXT, headerLines, NO_INPUT_LINE, oscReport, renderGateLine, renderTranscriptLine, safeText, watchRun } = await import("../src/surface/watch-view.ts");

import type { Command, ParsedArgs } from "../src/cli/registry.ts";
import type { JsonValue, LedgerLine, Policy, Ritual } from "../src/core/model.ts";
import type { BatchReport, RitualEntry } from "../src/runner/report.ts";
import type { RunState, WatchInput } from "../src/surface/watch-view.ts";
import type { FakeHcCall } from "./helpers/fake-hc.ts";

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

const BASH =
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, "bash"))
    .find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/bash";

// The fake harness: a version for the gate check, and for a run it logs its argv and answers with a result.
const BIN = join(SANDBOX, "bin");
mkdirSync(BIN, { recursive: true });
const FAKE_CLAUDE = join(BIN, "fake-claude");
const ARGV_FILE = join(SANDBOX, "claude-argv.txt");
writeFileSync(
  FAKE_CLAUDE,
  `#!${BASH}
if [ "\${1:-}" = --version ]; then printf '2.1.999 (Claude Code)\\n'; exit 0; fi
if [ "\${1:-}" = auth ]; then printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n'; exit 0; fi
printf '%s\\n' "$@" >> "${ARGV_FILE}"
printf -- '--end--\\n' >> "${ARGV_FILE}"
sid=""
prev=""
for arg in "$@"; do
  if [ "$prev" = --session-id ] || [ "$prev" = --resume ]; then sid="$arg"; fi
  prev="$arg"
done
if [ -n "\${FAKE_SESSION_OVERRIDE:-}" ]; then sid="$FAKE_SESSION_OVERRIDE"; fi
printf '{"type":"result","subtype":"success","is_error":false,"session_id":"%s","total_cost_usd":0.002,"num_turns":1,"duration_ms":5,"result":"done"}\\n' "\${sid:-no-session-id}"
exit 0
`,
);
chmodSync(FAKE_CLAUDE, 0o755);
process.env.DARIUS_CLAUDE = FAKE_CLAUDE;
symlinkSync(join(import.meta.dirname, "..", "bin", "darius"), join(BIN, "darius"));
process.env.PATH = `${BIN}:${process.env.PATH ?? ""}`;
appendLine(openProject(GLOBAL_PROJECT, { create: true }), { who: "test", type: "harness.checked", harness: "claude", version: "2.1.999", outcome: "passed" });
const HC = writeFakeHc(FAKE_HC_DIR);
process.env.DARIUS_HC = HC;

// --- helpers ----------------------------------------------------------------------------

function line(type: string, at: string, fields: { [key: string]: JsonValue }, host = "host-a"): LedgerLine {
  return { v: 1, id: ulid(), at, host, who: "test", project: GLOBAL_PROJECT, type, ...fields };
}

function globalLinesOf(type: string): LedgerLine[] {
  return readLedger(openProject(GLOBAL_PROJECT)).filter((entry) => entry.type === type);
}

/** No default anywhere, as login-order's `fresh`. */
function fresh(projects: readonly string[] = []): void {
  setWatchDefault({ scope: GLOBAL_SCOPE, value: null, who: "test" });
  const named = readWatchDefaults().workspaces.map((entry) => entry.scope.slice("workspace:".length));
  for (const project of new Set([...projects, ...named])) setWatchDefault({ scope: workspaceScope(project), value: null, who: "test" });
}

/** A clean fake hc: no terminals, no refusals, and a core that answers. */
function resetHc(): void {
  rmSync(FAKE_HC_DIR, { recursive: true, force: true });
  mkdirSync(FAKE_HC_DIR, { recursive: true });
  writeFakeHc(FAKE_HC_DIR);
  rmSync(ARGV_FILE, { force: true });
  delete process.env.FAKE_SESSION_OVERRIDE;
  delete process.env.DARIUS_WATCH_LIMIT_MS;
}

function hcCalls(): FakeHcCall[] {
  const file = join(FAKE_HC_DIR, "calls.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").trim().split("\n").map((entry): FakeHcCall => JSON.parse(entry));
}

function claudeRuns(): string[][] {
  if (!existsSync(ARGV_FILE)) return [];
  return readFileSync(ARGV_FILE, "utf8").split("--end--\n").filter((chunk) => chunk !== "").map((chunk) => chunk.split("\n").filter((word) => word !== ""));
}

const POLICY: Policy = { mode: "report", may: ["Bash(darius *)"], hold: ["git push"] };

function seedRitual(project: string, slug = "heartbeat", policy: Policy = POLICY, title = "Heartbeat"): void {
  const now = new Date().toISOString();
  const header: Ritual = { id: ulid(), kind: "ritual", slug, title, created: now, updated: now, tags: [], cadence: "1d", anchor: "due", policy };
  openProject(project, { create: true }).writeItem({ header, body: "Complete the run.\n" }, { who: "test" });
}

interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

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

async function realRun(project: string, only = "heartbeat"): Promise<RitualEntry> {
  const { report } = await runDue({ projects: [project], isDryRun: false, who: "test", timeoutMs: 60_000, now: {}, only, inject: { cfg: loadConfigIfPresent(), s3: null } });
  const [entry] = report.projects.flatMap((one) => one.rituals);
  assert.ok(entry !== undefined);
  return entry;
}

function runDirOf(project: string, run: string | undefined): string {
  return join(openProject(project).root, "runs", run ?? "none");
}

// --- 1. the value, and where it comes from --------------------------------------------------

test("precedence: the profile over the workspace default over the global default over the built-in off", () => {
  const defaults = watchDefaultView([
    line(WATCH_DEFAULT, "2026-11-01T00:00:00.000Z", { scope: "global", value: "hc" }),
    line(WATCH_DEFAULT, "2026-11-01T00:00:00.000Z", { scope: "workspace:acme-web", value: "off" }),
  ]);
  assert.deepEqual(chooseWatch({ watch: "hc", project: "acme-web", defaults }), { value: "hc", from: "profile" });
  assert.deepEqual(chooseWatch({ watch: "off", project: "acme-api", defaults }), { value: "off", from: "profile" });
  assert.deepEqual(chooseWatch({ watch: undefined, project: "acme-web", defaults }), { value: "off", from: "workspace" });
  assert.deepEqual(chooseWatch({ watch: undefined, project: "acme-api", defaults }), { value: "hc", from: "global" });
  assert.deepEqual(chooseWatch({ watch: undefined, project: "acme-api", defaults: watchDefaultView([]) }), { value: "off", from: "built-in" });
});

test("watch.default: the newest line per scope wins, null unsets, a broken line is passed over", () => {
  const view = watchDefaultView([
    line(WATCH_DEFAULT, "2026-11-01T00:00:00.000Z", { scope: "global", value: "off" }),
    line(WATCH_DEFAULT, "2026-11-02T00:00:00.000Z", { scope: "global", value: "hc" }, "host-b"),
    line(WATCH_DEFAULT, "2026-11-03T00:00:00.000Z", { scope: "workspace:acme-web", value: "hc" }),
    line(WATCH_DEFAULT, "2026-11-04T00:00:00.000Z", { scope: "workspace:acme-api", value: "hc" }),
    line(WATCH_DEFAULT, "2026-11-05T00:00:00.000Z", { scope: "workspace:acme-api", value: null }),
    line(WATCH_DEFAULT, "2026-11-06T00:00:00.000Z", { scope: "global", value: "sometimes" }),
    line(WATCH_DEFAULT, "2026-11-06T00:00:00.000Z", { scope: "everywhere", value: "hc" }),
    line(WATCH_DEFAULT, "2026-11-06T00:00:00.000Z", { scope: "global" }),
  ]);
  assert.equal(view.global?.value, "hc");
  assert.equal(view.global?.host, "host-b");
  assert.deepEqual(view.workspaces.map((entry) => [entry.scope, entry.value]), [["workspace:acme-web", "hc"]]);
});

test("the watch has an effect only when the surface is headless, after any fallback", () => {
  const choice = { value: "hc" as const, from: "global" as const };
  assert.equal(decideWatch(choice, "headless").isOn, true);
  assert.equal(decideWatch(choice, "hc").isOn, false);
  assert.equal(decideWatch(choice, "herdr").isOn, false);
  assert.equal(decideWatch({ value: "off", from: "profile" }, "headless").isOn, false);
});

test("the marker and the store profile take watch as hc or off; anything else is an error", async () => {
  const file = "/repo/.darius.toml";
  const fine = decodeMarker('v = 2\nproject = "m"\n[profiles.a]\nwatch = "hc"\n[profiles.b]\nwatch = "off"\n', file);
  assert.deepEqual(fine.profiles, { a: { watch: "hc" }, b: { watch: "off" } });
  for (const body of ['watch = "on"', "watch = true", 'watch = ["hc"]']) {
    assert.throws(() => decodeMarker(`v = 2\nproject = "m"\n[profiles.a]\n${body}\n`, file), /watch must be "hc" or "off"/u, body);
  }
  const resolved = resolveProfile({ policy: POLICY, repo: { profiles: { p: { watch: "hc" } }, file, defaultRitual: "p" }, global: () => undefined });
  assert.equal(resolved.profile.watch, "hc");
  assert.equal(resolveProfile({ policy: POLICY, repo: null, global: () => undefined }).profile.watch, undefined);

  const added = await cli(profileCommand, ["add", "watched", "--watch", "hc"]);
  assert.equal(added.code, 0, added.stdout);
  assert.match(added.stdout, /watch=hc/u);
  const stored = resolveProfile({ policy: { ...POLICY, profile: "watched" }, repo: null, global: (name) => openProject(GLOBAL_PROJECT).readItem("profile", name)?.header });
  assert.equal(stored.profile.watch, "hc");
  assert.match((await cli(profileCommand, ["set", "watched", "--model", "opus"])).stdout, /watch=hc/u, "a flag not given keeps the field");
  assert.doesNotMatch((await cli(profileCommand, ["set", "watched", "--watch", ""])).stdout, /watch=/u);
  assert.equal((await cli(profileCommand, ["set", "watched", "--watch", "sometimes"])).code, 2);
});

// --- 2. darius watch ------------------------------------------------------------------------

test("watch set, unset and show: the line, the sentence, --json, the rituals of a project with their value and origin", async () => {
  fresh(["wa-cli"]);
  resetHc();
  const set = await cli(watchCommand, ["set", "hc"]);
  assert.equal(set.code, 0, set.stdout);
  assert.equal(set.stdout, "✓ Headless runs in all workspaces now take watch hc, unless a profile sets watch.");
  const ws = await cli(watchCommand, ["set", "off", "--workspace", "wa-cli", "--json"]);
  assert.deepEqual(JSON.parse(ws.stdout), { ok: true, scope: "workspace:wa-cli", value: "off", message: "Headless runs in the workspace wa-cli now take watch off, unless a profile sets watch." });
  const dir = join(SANDBOX, "wa-cli-checkout");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), 'project = "wa-cli"\nv = 2\n[profiles.watched]\nwatch = "hc"\n[profiles.attended]\nsurface = "hc"\nwatch = "hc"\n');
  const { writeLink } = await import("../src/core/links.ts");
  writeLink("wa-cli", dir);
  seedRitual("wa-cli", "heartbeat");
  seedRitual("wa-cli", "weekly", { ...POLICY, profile: "watched" });
  seedRitual("wa-cli", "attended", { ...POLICY, profile: "attended" });
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const shown = await cli(watchCommand, ["show"]);
    assert.equal(shown.code, 0);
    assert.match(shown.stdout, /^global default: hc \(set .* on host-a\)$/mu);
    assert.match(shown.stdout, /^workspace wa-cli: off \(set /mu);
    assert.match(shown.stdout, /^hc core on this machine: answers$/mu);
    assert.match(shown.stdout, /^ {2}heartbeat: off \(the workspace default\)$/mu);
    assert.match(shown.stdout, /^ {2}weekly: hc \(from its profile\)$/mu);
    assert.match(shown.stdout, /^ {2}attended: hc \(from its profile; ignored, its surface is hc\)$/mu);
    writeFileSync(join(FAKE_HC_DIR, "unavailable"), "");
    const json = JSON.parse((await cli(watchCommand, ["show", "--json"])).stdout);
    assert.equal(json.hc.answers, false);
    assert.match(json.hc.why, /does not answer/u);
    assert.deepEqual(json.defaults.global.value, "hc");
    assert.deepEqual(json.rituals.find((one: { slug: string }) => one.slug === "weekly"), { slug: "weekly", watch: "hc", from: "profile", surface: "headless" });
  } finally {
    process.chdir(cwd);
  }
  const unset = await cli(watchCommand, ["unset", "--workspace", "wa-cli", "--json"]);
  assert.equal(JSON.parse(unset.stdout).value, null);
  assert.equal((await cli(watchCommand, ["unset"])).stdout, "✓ The watch default for all workspaces is unset: its runs take off.");
  assert.equal(readWatchDefaults().global, null);
  resetHc();
});

test("watch show lists only rituals that can still run", async () => {
  fresh(["wa-retired"]);
  seedRitual("wa-retired", "heartbeat");
  seedRitual("wa-retired", "gone");
  appendLine(openProject("wa-retired"), { who: "test", type: "ritual.lifecycle", item: "ritual/gone", state: "retired" });
  const shown = await cli(watchCommand, ["show", "--project", "wa-retired"]);
  assert.equal(shown.code, 0);
  assert.match(shown.stdout, /^ {2}heartbeat: off \(nothing set\)$/mu);
  assert.doesNotMatch(shown.stdout, /gone/u);
  const json = JSON.parse((await cli(watchCommand, ["show", "--project", "wa-retired", "--json"])).stdout);
  assert.deepEqual(json.rituals.map((one: { slug: string }) => one.slug), ["heartbeat"]);
});

test("watch: usage errors exit 2, and set and unset refuse inside a run while show still reads", async () => {
  for (const argv of [[], ["nope"], ["set"], ["set", "on"], ["set", "hc", "off"], ["unset", "hc"], ["show", "--workspace", "x"], ["set", "hc", "--workspace"], ["set", "hc", "--workspace", "Not A Name"]]) {
    assert.equal((await cli(watchCommand, argv)).code, 2, argv.join(" "));
  }
  assert.equal(parseWatchArg("off"), "off");
  process.env.DARIUS_RUN = "01RUN";
  try {
    const before = globalLinesOf(WATCH_DEFAULT).length;
    const refused = await cli(watchCommand, ["set", "hc", "--json"]);
    assert.equal(refused.code, 1);
    assert.match(JSON.parse(refused.stdout).error, /for a person/u);
    assert.equal((await cli(watchCommand, ["unset"])).code, 1);
    assert.equal(globalLinesOf(WATCH_DEFAULT).length, before, "a run writes no watch.default line");
    assert.equal((await cli(watchCommand, ["show", "--json"])).code, 0);
  } finally {
    delete process.env.DARIUS_RUN;
  }
});

test("watch set and unset refuse --project with a usage error that names --workspace, and write nothing", async () => {
  fresh();
  const before = globalLinesOf(WATCH_DEFAULT).length;
  for (const argv of [["set", "hc", "--project", "wa-cli"], ["unset", "--project", "wa-cli"]]) {
    const refused = await cli(watchCommand, argv);
    assert.equal(refused.code, 2, argv.join(" "));
    assert.match(refused.stderr, /does not take --project: use --workspace <project>/u);
  }
  assert.equal(globalLinesOf(WATCH_DEFAULT).length, before, "no default changed");
  assert.equal(readWatchDefaults().global, null);
});

test("the run gate denies darius watch set and unset under any prefix, and lets watch show, run watch and other text pass", () => {
  for (const command of [
    "darius watch set hc",
    "darius --json watch unset --workspace acme-web",
    "darius --project acme-web watch set hc",
    "darius --project=acme-web watch unset",
    "./bin/darius watch set off",
    "bun src/cli.ts watch set hc",
    "cd x && darius watch unset",
    "env DARIUS_X=1 darius watch set hc",
    "(darius watch set hc)",
    "bash -c 'darius watch set hc'",
    'sh -c "darius watch unset"',
    "echo $(darius watch set hc)",
    "true; darius watch set off",
    "/opt/darius/bin/darius watch set hc --workspace acme-web",
  ]) {
    assert.equal(changesWatch(command), true, command);
  }
  for (const command of [
    "darius watch show",
    "darius watch show --json",
    "darius --project acme-web watch show",
    "darius run watch 01RUN --project acme-web",
    "watch -n 1 ls",
    "git log --grep watch",
    "grep -n watch src/cli/watch.ts",
    "echo darius && watch set",
  ]) {
    assert.equal(changesWatch(command), false, command);
  }
});

// --- 3. the name, the labels, the argv ------------------------------------------------------

test("the name: the project without workspace-, the slug, lowercase, a-z 0-9 - _ only, at most 32", () => {
  assert.equal(watchName({ project: "workspace-acme-web", slug: "nightly-report" }), "acme-web-nightly-report");
  assert.equal(watchName({ project: "acme-web", slug: "Weekly.Check" }), "acme-web-weekly-check");
  assert.equal(watchName({ project: "workspace-robin", slug: "a_b" }), "robin-a_b");
  assert.equal(watchName({ project: "workspace-_x", slug: "y" }), "x-y", "a name starts with a letter or a digit");
  const long = watchName({ project: "workspace-acme-web-platform", slug: "a-very-long-ritual-slug-for-a-test" });
  assert.equal(long.length, 32);
  assert.match(long, /^[a-z0-9][a-z0-9_-]{0,31}$/u);
  assert.equal(long, "acme-web-platform-a-very-long-ri");
});

test("the retry name: the front part is cut so the name stays within 32, the last 4 of the run id are appended", () => {
  assert.equal(watchName({ project: "workspace-acme-web", slug: "nightly", run: "01KC5X2W9QZ8ABCD" }), "acme-web-nightly-abcd");
  const retry = watchName({ project: "workspace-acme-web-platform", slug: "a-very-long-ritual-slug-for-a-test", run: "01KC5X2W9QZ8ABCD" });
  assert.equal(retry.length, 32);
  assert.ok(retry.endsWith("-abcd"));
  assert.match(retry, /^[a-z0-9][a-z0-9_-]{0,31}$/u);
});

test("the labels: every key in WATCH_LABELS, the run label as the hc surface names it, the tab without workspace-", () => {
  const labels = watchLabels({ project: "workspace-acme-web", slug: "nightly", run: "01RUN", sessionFile: "/home/robin/.claude/projects/-x/abc.jsonl" });
  assert.deepEqual(labels, {
    darius_project: "workspace-acme-web",
    darius_ritual: "nightly",
    darius_run: "01RUN",
    darius_watch: "1",
    "herdr.space": "djinns",
    "herdr.tab": "acme-web",
    "claude.session_file": "/home/robin/.claude/projects/-x/abc.jsonl",
  });
  assert.equal(WATCH_LABELS.run, "darius_run");
  assert.equal("claude.session_file" in watchLabels({ project: "acme-web", slug: "n", run: "r" }), false, "no label when the path is not known");
});

function plan(name: string): Parameters<typeof startWatchTerminal>[0] {
  const runDir = join(SANDBOX, `run-${name}`);
  mkdirSync(runDir, { recursive: true });
  return { target: { bin: HC }, dariusBin: "/opt/darius/bin/darius", project: "workspace-acme-web", slug: "nightly", run: "01KC5X2W9QZ8ABCD", cwd: SANDBOX, runDir, env: { DARIUS_STATE_DIR: STATE, DARIUS_CONFIG_DIR: CONFIG, DARIUS_RUN: "must-not-pass", ANTHROPIC_API_KEY: "must-not-pass" } };
}

test("start: argv, cwd, no parent, no notify, the labels and only the store dirs in env; watch.json records the address", async () => {
  resetHc();
  const input = plan("start");
  const started = await startWatchTerminal({ ...input, sessionFile: "/home/robin/.claude/projects/-x/abc.jsonl" });
  assert.deepEqual(started, { isStarted: true, address: "t1", name: "acme-web-nightly" });
  const run = hcCalls().find((call) => call.method === "terminal.run");
  assert.deepEqual(run?.params.argv, ["/opt/darius/bin/darius", "run", "watch", "01KC5X2W9QZ8ABCD", "--project", "workspace-acme-web"]);
  assert.equal(run?.params.cwd, SANDBOX);
  assert.equal(run?.params.no_parent, true);
  assert.equal(run?.params.no_notify, true);
  assert.equal(run?.params.name, "acme-web-nightly");
  assert.deepEqual(run?.params.env, { DARIUS_STATE_DIR: STATE, DARIUS_CONFIG_DIR: CONFIG });
  assert.equal(run?.params.labels?.darius_run, "01KC5X2W9QZ8ABCD");
  assert.equal(run?.params.labels?.["claude.session_file"], "/home/robin/.claude/projects/-x/abc.jsonl");
  assert.equal(JSON.parse(readFileSync(join(input.runDir, WATCH_FILE), "utf8")).terminals[0], "t1");
  assert.equal(JSON.stringify(run?.params.argv).includes(STATE), false, "no store path on the command line");
});

test("start: a name hc refuses as taken gets one retry with the end of the run id; a second refusal is a failure, not a retry loop", async () => {
  resetHc();
  writeFileSync(join(FAKE_HC_DIR, "taken"), "acme-web-nightly\n");
  const retried = await startWatchTerminal(plan("taken"));
  assert.deepEqual(retried, { isStarted: true, address: "t1", name: "acme-web-nightly-abcd" });
  assert.deepEqual(hcCalls().filter((call) => call.method === "terminal.run").map((call) => call.params.name), ["acme-web-nightly", "acme-web-nightly-abcd"]);

  resetHc();
  writeFileSync(join(FAKE_HC_DIR, "taken"), "acme-web-nightly\nacme-web-nightly-abcd\n");
  const refused = await startWatchTerminal(plan("taken-twice"));
  assert.equal(refused.isStarted, false);
  assert.match(refused.isStarted ? "" : refused.why, /name_taken/u);
  assert.equal(hcCalls().filter((call) => call.method === "terminal.run").length, 2, "two tries and no more");
});

test("start: any other hc error, a missing hc and a core that never answers are a failure within the limit, never a throw", async () => {
  resetHc();
  writeFileSync(join(FAKE_HC_DIR, "error-run"), "");
  const errored = await startWatchTerminal(plan("errored"));
  assert.equal(errored.isStarted, false);
  assert.match(errored.isStarted ? "" : errored.why, /the core fell over/u);

  const missing = await startWatchTerminal({ ...plan("missing"), target: { bin: join(SANDBOX, "no-such-hc") } });
  assert.equal(missing.isStarted, false);

  resetHc();
  writeFileSync(join(FAKE_HC_DIR, "hang-run"), "");
  const from = Date.now();
  const hung = await startWatchTerminal({ ...plan("hung"), limitMs: 400 });
  const took = Date.now() - from;
  assert.equal(hung.isStarted, false);
  assert.match(hung.isStarted ? "" : hung.why, /did not answer within 0\.4 s/u);
  assert.ok(took < 2_000, `answered after ${String(took)} ms`);
});

// --- 4. the session id and the transcript path -------------------------------------------------

const SESSION = "0d5b2f1e-6c3a-4a9e-8f10-2b7c9d4e1a55";

function argvOf(extra: { sessionId?: string; newSessionId?: string }): string[] {
  const input = { ritual: { id: "x", kind: "ritual" as const, slug: "heartbeat", title: "H", created: "", updated: "", tags: [], policy: POLICY }, run: "01RUN", files: { dir: SANDBOX, policy: join(SANDBOX, "policy.json"), prompt: join(SANDBOX, "prompt.md") }, profile: { harness: "claude" as const, permissions: "skip" as const, surface: "headless" as const, args: [] }, scope: "full" as const, gate: ["/bin/darius", "policy-check"], ...extra };
  return claudeHarness.prepare(input).headless;
}

test("argv: --session-id only on a new headless session that darius named, never together with --resume", () => {
  assert.equal(argvOf({}).includes("--session-id"), false, "not watched: no session id");
  const named = argvOf({ newSessionId: SESSION });
  assert.equal(named[named.indexOf("--session-id") + 1], SESSION);
  assert.equal(named.includes("--resume"), false);
  const resumed = argvOf({ sessionId: SESSION, newSessionId: "ignored-because-resume" });
  assert.equal(resumed.includes("--session-id"), false, "a resume goes on with the session it has");
  assert.equal(resumed[resumed.indexOf("--resume") + 1], SESSION);
});

test("transcript path: <config>/projects/<work dir, every non-alphanumeric as ->/<id>.jsonl, links resolved; the box uses ~/.claude", () => {
  const dir = join(SANDBOX, "my.repo", "sub_dir");
  mkdirSync(dir, { recursive: true });
  const expected = join(CLAUDE_HOME, "projects", realpathSync(dir).replaceAll(/[^a-zA-Z0-9]/gu, "-"), `${SESSION}.jsonl`);
  assert.equal(claudeHarness.sessionFile({ workDir: dir, sessionId: SESSION, isBox: false }), expected);
  assert.match(expected, /my-repo-sub-dir/u, "a dot and an underscore become a dash");
  const link = join(SANDBOX, "linked");
  symlinkSync(dir, link);
  assert.equal(claudeHarness.sessionFile({ workDir: link, sessionId: SESSION, isBox: false }), expected, "the link is resolved, as Claude Code sees its working dir");
  assert.equal(claudeHarness.sessionFile({ workDir: dir, sessionId: "../../etc/passwd", isBox: false }), undefined, "an id that is no session id has no path");
  const tooLong = join(SANDBOX, "x".repeat(250));
  assert.equal(claudeHarness.sessionFile({ workDir: tooLong, sessionId: SESSION, isBox: false }), undefined, "past 200 characters Claude Code adds a hash darius does not know");
  const boxed = claudeHarness.sessionFile({ workDir: dir, sessionId: SESSION, isBox: true, home: join(SANDBOX, "box-home") });
  assert.equal(boxed, join(SANDBOX, "box-home", ".claude", "projects", realpathSync(dir).replaceAll(/[^a-zA-Z0-9]/gu, "-"), `${SESSION}.jsonl`), "the box clears the env: the fixed home, not CLAUDE_CONFIG_DIR");
  const other = join(CLAUDE_HOME, "projects", "-some-older-folder");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, `${SESSION}.jsonl`), "");
  assert.equal(claudeHarness.sessionFile({ workDir: dir, sessionId: SESSION, isBox: false }), join(other, `${SESSION}.jsonl`), "a file that exists wins, as canResume looks in every folder");
  rmSync(join(other, `${SESSION}.jsonl`));
});

// --- 5. a real run ---------------------------------------------------------------------------------

test("a watched run: the harness runs headless with --session-id, a terminal starts next to it, and the label names the transcript", async () => {
  fresh(["wa-run"]);
  resetHc();
  seedRitual("wa-run");
  setWatchDefault({ scope: workspaceScope("wa-run"), value: "hc", who: "test" });
  const entry = await realRun("wa-run");
  assert.equal(entry.action, "started", JSON.stringify(entry));
  assert.equal(entry.surface, "headless");
  assert.equal(entry.warnings?.some((warning) => warning.startsWith("watch-fallback")), false, JSON.stringify(entry.warnings));
  const [argv] = claudeRuns();
  const sid = argv?.[(argv?.indexOf("--session-id") ?? -1) + 1];
  assert.match(sid ?? "", /^[0-9a-f-]{36}$/u, "a new uuid per launch");
  assert.equal(entry.sessionId, sid, "the result's session_id is the one darius passed");
  const runDir = runDirOf("wa-run", entry.run);
  const terminal = hcCalls().find((call) => call.method === "terminal.run");
  assert.deepEqual(terminal?.params.argv, [dariusBin(), "run", "watch", entry.run ?? "", "--project", "wa-run"]);
  assert.equal(terminal?.params.labels?.darius_watch, "1");
  assert.equal(terminal?.params.labels?.darius_run, entry.run);
  assert.equal(terminal?.params.labels?.["herdr.tab"], "wa-run");
  const workDir = terminal?.params.cwd ?? "";
  const transcript = join(CLAUDE_HOME, "projects", realpathSync(workDir).replaceAll(/[^a-zA-Z0-9]/gu, "-"), `${sid ?? ""}.jsonl`);
  assert.equal(terminal?.params.labels?.["claude.session_file"], transcript);
  assert.equal(readWatchInfo(runDir)?.transcript?.file, transcript);
  assert.equal(readWatchInfo(runDir)?.timeoutMs, 60_000);
  assert.ok(existsSync(join(runDir, WATCH_FILE)), "the address is recorded for the cleanup");
  assert.equal(hcCalls().filter((call) => call.method === "terminal.kill").length, 0);
  // The run is a headless run in every respect: its cost line exists.
  assert.ok(readLedger(openProject("wa-run")).some((one) => one.run === entry.run && one.type === "run.cost"));
  assert.equal(existsSync(join(runDir, "run.log")) ? readFileSync(join(runDir, "run.log"), "utf8").includes("watch:") : false, false);
});

test("an unwatched run gets no --session-id and no terminal", async () => {
  fresh(["wa-off"]);
  resetHc();
  seedRitual("wa-off");
  setWatchDefault({ scope: GLOBAL_SCOPE, value: "hc", who: "test" });
  setWatchDefault({ scope: workspaceScope("wa-off"), value: "off", who: "test" });
  const entry = await realRun("wa-off");
  assert.equal(entry.action, "started");
  const [argv] = claudeRuns();
  assert.equal(argv?.includes("--session-id"), false);
  assert.equal(hcCalls().filter((call) => call.method === "terminal.run").length, 0);
  assert.equal(existsSync(join(runDirOf("wa-off", entry.run), WATCH_FILE)), false);
  assert.equal(existsSync(join(runDirOf("wa-off", entry.run), WATCH_INFO_FILE)), false, "no watch-run.json: nothing was prepared for a viewer");
  fresh(["wa-off"]);
});

test("a session id that is not the one darius passed is one run.log line, not a failure", async () => {
  fresh(["wa-sid"]);
  resetHc();
  seedRitual("wa-sid");
  setWatchDefault({ scope: workspaceScope("wa-sid"), value: "hc", who: "test" });
  process.env.FAKE_SESSION_OVERRIDE = "11111111-2222-3333-4444-555555555555";
  const entry = await realRun("wa-sid");
  delete process.env.FAKE_SESSION_OVERRIDE;
  assert.equal(entry.action, "started");
  const log = readFileSync(join(runDirOf("wa-sid", entry.run), "run.log"), "utf8");
  assert.equal(log.match(/is not the session id darius passed/gu)?.length, 1);
  assert.equal(entry.warnings?.some((warning) => warning.startsWith("watch-fallback")) ?? false, false);
});

test("hc fails or hangs: the run still starts, one watch-fallback warning and one run.log line, within the limit", async () => {
  fresh(["wa-fall"]);
  resetHc();
  seedRitual("wa-fall");
  setWatchDefault({ scope: workspaceScope("wa-fall"), value: "hc", who: "test" });
  writeFileSync(join(FAKE_HC_DIR, "error-run"), "");
  const errored = await realRun("wa-fall");
  assert.equal(errored.action, "started");
  assert.equal(claudeRuns().length, 1, "the harness ran");
  const warnings = (errored.warnings ?? []).filter((warning) => warning.startsWith("watch-fallback"));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? "", /the core fell over/u);
  const log = readFileSync(join(runDirOf("wa-fall", errored.run), "run.log"), "utf8");
  assert.equal(log.match(/watch: no viewer started/gu)?.length, 1);
  assert.equal(existsSync(join(runDirOf("wa-fall", errored.run), WATCH_FILE)), false);

  resetHc();
  writeFileSync(join(FAKE_HC_DIR, "hang-run"), "");
  process.env.DARIUS_WATCH_LIMIT_MS = "500";
  const from = Date.now();
  const hung = await realRun("wa-fall");
  const took = Date.now() - from;
  delete process.env.DARIUS_WATCH_LIMIT_MS;
  assert.equal(hung.action, "started", JSON.stringify(hung));
  assert.equal(hung.warnings?.filter((warning) => warning.startsWith("watch-fallback")).length, 1);
  assert.equal(claudeRuns().length, 1);
  assert.ok(took < 4_000, `the hung hc cost ${String(took)} ms`);
  const report = formatReport({ ok: true, date: "2026-11-29", host: "host-a", dryRun: false, errors: [], projects: [{ project: "wa-fall", syncBefore: "ok", syncAfter: "ok", rituals: [hung] }] });
  assert.ok(report.some((text) => text.includes("warning: watch-fallback")));
  fresh(["wa-fall"]);
});

test("beginWatch never throws: a run dir that cannot take the info file is a failed start", async () => {
  const watching = beginWatch({ harness: claudeHarness, project: "acme-web", slug: "n", run: "01RUN", cwd: SANDBOX, runDir: join(SANDBOX, "no", "such", "dir"), env: {}, timeoutMs: 1_000, login: { kind: "plan" }, sessionId: SESSION, isBox: false, target: { bin: HC } });
  const started = await watching.start;
  assert.equal(started.isStarted, false);
  const warning = await endWatch(watching, { runDir: join(SANDBOX, "no", "such", "dir"), passed: undefined, reported: undefined });
  assert.match(warning ?? "", /^watch-fallback: no viewer in hc: /u);
});

// --- 6. the dry run --------------------------------------------------------------------------------

test("dry run: the line names the watch when it is on, with its origin; --json adds watch and watchFrom; an attended surface ignores it", async () => {
  fresh(["wa-dry"]);
  resetHc();
  seedRitual("wa-dry");
  const plain = await cli(runCommand, ["now", "heartbeat", "--project", "wa-dry", "--dry-run"]);
  assert.doesNotMatch(plain.stdout, /watched/u);
  const plainJson = dryEntry(await cli(runCommand, ["now", "heartbeat", "--project", "wa-dry", "--dry-run", "--json"]));
  assert.equal(plainJson.watch, "off");
  assert.equal(plainJson.watchFrom, "built-in");
  setWatchDefault({ scope: GLOBAL_SCOPE, value: "hc", who: "test" });
  const global = await cli(runCommand, ["now", "heartbeat", "--project", "wa-dry", "--dry-run"]);
  assert.match(global.stdout, /^ {2}· heartbeat: due, would start with claude, built-in profile, headless, watched in hc \(global default\), plan login \(dry run\); warning: /mu);
  setWatchDefault({ scope: workspaceScope("wa-dry"), value: "hc", who: "test" });
  const json = dryEntry(await cli(runCommand, ["now", "heartbeat", "--project", "wa-dry", "--dry-run", "--json"]));
  assert.equal(json.watch, "hc");
  assert.equal(json.watchFrom, "workspace");
  assert.equal(readLedger(openProject("wa-dry")).some((one) => one.type === "run.started"), false, "a dry run starts nothing");
  assert.equal(hcCalls().filter((call) => call.method === "terminal.run").length, 0, "a dry run starts no terminal");

  // surface = "hc" in the profile with a core that answers: the watch is ignored. With no core it falls back to headless, and the watch applies.
  const dir = join(SANDBOX, "wa-dry-checkout");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), 'project = "wa-dry"\nv = 2\n[profiles.attended]\nsurface = "hc"\n[defaults]\nritual = "attended"\n');
  const { writeLink } = await import("../src/core/links.ts");
  writeLink("wa-dry", dir);
  const attended = await cli(runCommand, ["now", "heartbeat", "--project", "wa-dry", "--dry-run"]);
  assert.match(attended.stdout, /profile attended, hc, plan login/u);
  assert.doesNotMatch(attended.stdout, /watched/u);
  writeFileSync(join(FAKE_HC_DIR, "unavailable"), "");
  const fallen = await cli(runCommand, ["now", "heartbeat", "--project", "wa-dry", "--dry-run"]);
  assert.match(fallen.stdout, /profile attended, headless, watched in hc \(workspace default\)/u);
  assert.match(fallen.stdout, /surface-fallback/u);
  fresh(["wa-dry"]);
  resetHc();
});

// --- 7. cleanup -------------------------------------------------------------------------------------

test("cleanup: a finished run's watch terminal is killed when live and removed, only when its darius_run label names the run", async () => {
  resetHc();
  const runsDir = join(SANDBOX, "cleanup-runs");
  const make = (run: string): string => {
    const runDir = join(runsDir, run);
    mkdirSync(runDir, { recursive: true });
    return runDir;
  };
  const mine = make("01MINE");
  const foreign = make("01FOREIGN");
  const keep = make("01KEEP");
  const start = async (runDir: string, run: string, labelRun: string): Promise<void> => {
    const started = await startWatchTerminal({ ...plan(`c-${run}`), run: labelRun, runDir });
    assert.equal(started.isStarted, true);
    writeFileSync(join(runDir, "watch.json"), readFileSync(join(runDir, "watch.json"), "utf8"));
  };
  await start(mine, "01MINE", "01MINE");
  // The terminal of 01FOREIGN's record belongs to another run now: hc gave its address to someone else's terminal.
  await start(foreign, "01FOREIGN", "01OTHER");
  await start(keep, "01KEEP", "01KEEP");
  const old = new Date(Date.now() - 72 * 3_600_000).toISOString();
  const runs = [
    { run: "01MINE", item: "ritual/a", phase: "closed" as const, startedAt: old, endedAt: old },
    { run: "01FOREIGN", item: "ritual/b", phase: "closed" as const, startedAt: old, endedAt: old },
    { run: "01KEEP", item: "ritual/c", phase: "running" as const, startedAt: old },
  ];
  const removed = await closeFinishedWatchTerminals(runsDir, runs, Date.now(), { bin: HC });
  assert.equal(removed, 1, "only the terminal that carries its run's label");
  const rm = hcCalls().filter((call) => call.method === "terminal.rm").map((call) => call.params.terminal);
  const kills = hcCalls().filter((call) => call.method === "terminal.kill").map((call) => call.params.terminal);
  assert.deepEqual(rm, ["t1"]);
  assert.deepEqual(kills, ["t1"], "a live terminal is killed first");
  assert.equal(existsSync(join(mine, "watch.json")), false, "the record is forgotten");
  assert.equal(existsSync(join(keep, "watch.json")), true, "a running run keeps its terminal");
  resetHc();
});

// --- 8. the doctor line -------------------------------------------------------------------------------

test("doctor warns only when a ritual here would get a viewer and no hc core answers; it asks hc only then", async () => {
  fresh();
  let asked = 0;
  const down = (): string | null => {
    asked += 1;
    return "hc is not installed here (spawn hc ENOENT)";
  };
  assert.deepEqual(watchDoctorLines({ cwd: SANDBOX, check: down }), [], "nothing names hc: no line, and hc is not asked");
  assert.equal(asked, 0);
  // Outside a project the global default counts.
  setWatchDefault({ scope: GLOBAL_SCOPE, value: "hc", who: "test" });
  const lines = watchDoctorLines({ cwd: SANDBOX, check: down });
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? "", /^WARN: the global default would get a viewer in hc \(watch = hc\), and no hc core answers on this machine \(hc is not installed here/u);
  assert.equal(asked, 1);
  assert.deepEqual(watchDoctorLines({ cwd: SANDBOX, check: () => null }), [], "a core answers: no warning");

  // In a project: by the real precedence, per ritual that can still run, on a headless surface.
  const dir = join(SANDBOX, "doctor-marker");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), 'project = "wa-doc"\nv = 2\n[profiles.viewed]\nwatch = "hc"\n[profiles.unused]\nwatch = "hc"\n[profiles.attended]\nsurface = "hc"\nwatch = "hc"\n');
  const { writeLink } = await import("../src/core/links.ts");
  writeLink("wa-doc", dir);
  seedRitual("wa-doc", "plain");
  setWatchDefault({ scope: workspaceScope("wa-doc"), value: "off", who: "test" });
  asked = 0;
  assert.deepEqual(watchDoctorLines({ cwd: dir, check: down }), [], "a workspace off over a global hc, and a profile no ritual uses: no warning");
  assert.equal(asked, 0, "hc is not asked when nothing would be viewed");
  seedRitual("wa-doc", "weekly", { ...POLICY, profile: "viewed" });
  seedRitual("wa-doc", "attended", { ...POLICY, profile: "attended" });
  const used = watchDoctorLines({ cwd: dir, check: down });
  assert.equal(used.length, 1);
  assert.match(used[0] ?? "", /^WARN: ritual weekly \(from its profile\) would get a viewer/u, "only the ritual that resolves to hc on a headless surface");
  assert.doesNotMatch(used[0] ?? "", /attended|plain/u);
  appendLine(openProject("wa-doc"), { who: "test", type: "ritual.lifecycle", item: "ritual/weekly", state: "retired" });
  assert.deepEqual(watchDoctorLines({ cwd: dir, check: down }), [], "a retired ritual never runs");
  fresh(["wa-doc"]);
  setWatchDefault({ scope: GLOBAL_SCOPE, value: "off", who: "test" });
  assert.deepEqual(watchDoctorLines({ cwd: SANDBOX, check: down }), [], "off names nothing");
  resetHc();
  assert.equal(hcUnavailableSync({ bin: HC }), null);
  writeFileSync(join(FAKE_HC_DIR, "unavailable"), "");
  assert.match(hcUnavailableSync({ bin: HC }) ?? "", /does not answer/u);
  assert.match(hcUnavailableSync({ bin: join(SANDBOX, "no-such-hc") }) ?? "", /not installed/u);
  resetHc();
});

// --- 9. the viewer: rendering -------------------------------------------------------------------------

function jsonLine(value: { [key: string]: JsonValue }): string {
  return JSON.stringify(value);
}

test("transcript: each assistant text block (clipped) and each tool call as one line; no tool result, no thinking, no other entry", () => {
  const text = renderTranscriptLine(jsonLine({ type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking: "secret plan" }, { type: "text", text: "I will check the date." }] } }));
  assert.deepEqual(text, ["I will check the date."]);
  const tool = renderTranscriptLine(jsonLine({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "date\n  --utc", description: "x" } }] } }));
  assert.deepEqual(tool, ["tool Bash: date …"], "a command is cut at its first line break");
  const other = renderTranscriptLine(jsonLine({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/srv/acme-web/README.md" } }] } }));
  assert.deepEqual(other, ["tool Read: file_path: /srv/acme-web/README.md"]);
  assert.deepEqual(renderTranscriptLine(jsonLine({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "Sat Nov 29 12:00:00 UTC 2026" }] } })), []);
  assert.deepEqual(renderTranscriptLine(jsonLine({ type: "api-request-blob", message: { content: [{ type: "text", text: "no" }] } })), []);
  assert.deepEqual(renderTranscriptLine("not json"), []);
  const long = renderTranscriptLine(jsonLine({ type: "assistant", message: { content: [{ type: "text", text: "w".repeat(2_000) }, { type: "tool_use", name: "Bash", input: { command: "c".repeat(500) } }] } }));
  assert.equal(long[0]?.length, CLIP_TEXT);
  assert.ok(long[0]?.endsWith("..."));
  assert.equal(long[1], `tool Bash: ${"c".repeat(CLIP_INPUT - 3)}...`);
  const secret = renderTranscriptLine(jsonLine({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "curl -H 'Authorization: Bearer abc123def456ghi789' https://example.test" } }] } }));
  assert.equal(secret[0]?.includes("abc123def456ghi789"), false, "obvious secrets are masked");
});

test("gate lines: deny and hold always, allow only without a transcript", () => {
  const deny = jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "deny", reason: "a run never pushes", command: "git push" });
  const allow = jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "allow", command: "date" });
  assert.equal(renderGateLine(deny, true), "gate deny Bash: a run never pushes");
  assert.equal(renderGateLine(allow, true), null);
  assert.equal(renderGateLine(allow, false), "gate allow Bash: date");
  assert.equal(renderGateLine("garbage", false), null);
});

test("the OSC 7501 report: state and app first, the optional fields after, control characters and separators become spaces", () => {
  assert.equal(oscReport({ state: "working" }), "\u001b]7501;state=working:app=darius\u0007");
  assert.equal(oscReport({ state: "blocked", kind: "question", title: "acme-web / nightly", msg: "run held" }), "\u001b]7501;state=blocked:app=darius:kind=question:title=acme-web / nightly:msg=run held\u0007");
  assert.equal(oscReport({ state: "done", kind: "question" }), "\u001b]7501;state=done:app=darius\u0007", "kind goes with blocked only");
  const hostile = oscReport({ state: "error", title: "a:b;c\u0007d\u001be", msg: "x\ny" });
  assert.equal(hostile, "\u001b]7501;state=error:app=darius:title=a b c d e:msg=x y\u0007");
});

// --- 10. the viewer: the loop and the end states ------------------------------------------------------

interface Seen {
  out: string[];
  status: string[];
}

interface Viewer {
  input: WatchInput;
  seen: Seen;
  clock: { now: number };
}

function viewer(runDir: string, state: () => RunState, extra: Partial<WatchInput> = {}): Viewer {
  const seen: Seen = { out: [], status: [] };
  const clock = { now: Date.parse("2026-11-29T10:00:00.000Z") };
  const input: WatchInput = {
    header: { project: "acme-web", ritual: { slug: "nightly", title: "Nightly report" }, run: "01RUN", login: "Claude plan login", startedAt: "2026-11-29T10:00:00.000Z" },
    state,
    runDir,
    timeoutMs: 20 * 60_000,
    pollMs: 1_000,
    out: (text) => seen.out.push(text),
    status: (report) => seen.status.push(report),
    now: () => clock.now,
    sleep: (ms) => {
      clock.now += ms;
      return Promise.resolve();
    },
    signal: new AbortController().signal,
    ...extra,
  };
  return { input, seen, clock };
}

function freshRunDir(name: string): string {
  const dir = join(SANDBOX, `view-${name}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

test("the viewer follows the transcript as it grows, prints the header first, and a file that does not exist yet is waited for", async () => {
  const runDir = freshRunDir("follow");
  const file = join(runDir, "transcript.jsonl");
  let polls = 0;
  const { input, seen } = viewer(runDir, () => {
    polls += 1;
    if (polls === 2) writeFileSync(file, `${jsonLine({ type: "assistant", message: { content: [{ type: "text", text: "Checking." }] } })}\n${jsonLine({ type: "user", message: { content: [{ type: "tool_result", content: "RESULT-TEXT" }] } })}\n${jsonLine({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "date" } }] } })}\n{"type":"assistant","message":{"content":[{"type":"te`);
    if (polls === 4) writeFileSync(file, `${readFileSync(file, "utf8")}xt","text":"Done."}]}}\n`);
    return { phase: polls < 6 ? "running" : "closed", outcome: "complete", questions: [], holdFrom: 0, startedAt: "2026-11-29T10:00:00.000Z" };
  }, { transcript: { file, offset: 0 } });
  assert.equal(await watchRun(input), "complete");
  assert.deepEqual(seen.out.slice(0, 5), ["darius watch: acme-web", "ritual: Nightly report (nightly)", "run: 01RUN", "login: Claude plan login", "started: 2026-11-29 10:00 UTC"]);
  const body = seen.out.slice(6);
  assert.deepEqual(body.slice(0, 3), ["Checking.", "tool Bash: date", "Done."], "a half line waits for its newline");
  assert.equal(seen.out.join("\n").includes("RESULT-TEXT"), false, "a tool result is never printed");
  assert.match(seen.status[0] ?? "", /state=working:app=darius/u);
  assert.equal(seen.status.at(-1), "\u001b]7501;state=done:app=darius:title=acme-web / nightly:msg=run complete\u0007");
});

test("a resumed launch starts at its offset, so the earlier session is not shown again", async () => {
  const runDir = freshRunDir("offset");
  const file = join(runDir, "t.jsonl");
  const old = `${jsonLine({ type: "assistant", message: { content: [{ type: "text", text: "Earlier." }] } })}\n`;
  writeFileSync(file, old);
  writeFileSync(file, `${old}${jsonLine({ type: "assistant", message: { content: [{ type: "text", text: "Now." }] } })}\n`);
  const { input, seen } = viewer(runDir, () => ({ phase: "closed", outcome: "complete", questions: [], holdFrom: 0 }), { transcript: { file, offset: Buffer.byteLength(old) } });
  await watchRun(input);
  assert.ok(seen.out.includes("Now."));
  assert.equal(seen.out.includes("Earlier."), false);
});

test("darius's own lines: run.log as it is, deny and hold from the gate log, allows only without a transcript", async () => {
  const runDir = freshRunDir("own");
  writeFileSync(join(runDir, "run.log"), "2026-11-29T10:00:01.000Z sandbox: ready\n");
  writeFileSync(join(runDir, "gate.jsonl"), `${jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "allow", command: "date" })}\n${jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "deny", reason: "a run never pushes", command: "git push" })}\n${jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "hold", reason: "matches a hold rule" })}\n`);
  const without = viewer(runDir, () => ({ phase: "closed", outcome: "complete", questions: [], holdFrom: 0 }));
  await watchRun(without.input);
  assert.ok(without.seen.out.includes("2026-11-29T10:00:01.000Z sandbox: ready"));
  assert.ok(without.seen.out.includes("gate allow Bash: date"));
  assert.ok(without.seen.out.includes("gate deny Bash: a run never pushes"));
  assert.ok(without.seen.out.includes("gate hold Bash: matches a hold rule"));
  const file = join(runDir, "t.jsonl");
  writeFileSync(file, "");
  const withTranscript = viewer(runDir, () => ({ phase: "closed", outcome: "complete", questions: [], holdFrom: 0 }), { transcript: { file, offset: 0 } });
  await watchRun(withTranscript.input);
  assert.equal(withTranscript.seen.out.includes("gate allow Bash: date"), false, "an allowed call is a tool call line already");
  assert.ok(withTranscript.seen.out.includes("gate deny Bash: a run never pushes"));
});

test("end states: complete prints the sign-off banner and exits done; failed names the reason; held prints the questions and how to answer", async () => {
  const done = viewer(freshRunDir("done"), () => ({ phase: "closed", outcome: "complete", questions: [], holdFrom: 0, summary: { status: "ok", questions: 0, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, fixed: 2 } }));
  assert.equal(await watchRun(done.input), "complete");
  const text = done.seen.out.join("\n");
  assert.match(text, /The run completed\./u);
  assert.match(text, /darius: nightly left the castle/u);
  assert.match(text, /result: ok \| 2 fixed/u);

  const failed = viewer(freshRunDir("failed"), () => ({ phase: "closed", outcome: "failed", failure: "plan-limit", questions: [], holdFrom: 0 }));
  assert.equal(await watchRun(failed.input), "failed");
  assert.match(failed.seen.out.join("\n"), /The run failed, plan-limit\./u);
  assert.match(failed.seen.out.join("\n"), /outcome: failed/u);
  assert.match(failed.seen.status.at(-1) ?? "", /state=error:app=darius/u);

  const held = viewer(freshRunDir("held"), () => ({ phase: "held", questions: ["Which site first?", "Delete the old report?"], holdFrom: 1 }));
  assert.equal(await watchRun(held.input), "held");
  const heldText = held.seen.out.join("\n");
  assert.match(heldText, /The run is held with 2 question\(s\):/u);
  assert.match(heldText, /^ {2}2\. Which site first\?$/mu, "numbered as run answer numbers them: from holdFrom + 1");
  assert.match(heldText, /^ {2}3\. Delete the old report\?$/mu);
  assert.match(heldText, /Answer: darius run answer 01RUN <n> <text> --project acme-web, or in the web app\./u);
  assert.match(heldText, /darius: nightly waits at the gate/u);
  assert.match(held.seen.status.at(-1) ?? "", /state=blocked:app=darius:kind=question/u);
});

test("timeout: with no end in the ledger the viewer stops at the run's timeout plus 2 minutes with one line and exit-0 outcome", async () => {
  const { input, seen, clock } = viewer(freshRunDir("timeout"), () => ({ phase: "running", questions: [], holdFrom: 0, startedAt: "2026-11-29T10:00:00.000Z" }), { timeoutMs: 60_000, pollMs: 30_000 });
  assert.equal(await watchRun(input), "timeout");
  assert.equal(seen.out.filter((text) => text.includes("This view stops.")).length, 1);
  assert.ok(clock.now > Date.parse("2026-11-29T10:00:00.000Z") + 3 * 60_000, "not before the timeout plus 2 minutes");
  assert.ok(clock.now <= Date.parse("2026-11-29T10:00:00.000Z") + 3 * 60_000 + 30_000);
  assert.equal(seen.out.join("\n").includes("left the castle"), false, "no banner without an end");
  assert.equal(seen.status.length, 1, "only the working report: no end was seen");
});

test("the viewer stays lingerMs after the status of an end, so an observer can read it", async () => {
  const slept: number[] = [];
  const done = viewer(freshRunDir("linger"), () => ({ phase: "closed", outcome: "complete", questions: [], holdFrom: 0 }), {
    lingerMs: 2_000,
    sleep: (ms) => {
      slept.push(ms);
      return Promise.resolve();
    },
  });
  await watchRun(done.input);
  assert.deepEqual(slept, [2_000]);
  assert.match(done.seen.status.at(-1) ?? "", /state=done/u);
});

test("a ledger that cannot be read for a moment is tried again at the next poll", async () => {
  let polls = 0;
  const { input, seen } = viewer(freshRunDir("flaky"), () => {
    polls += 1;
    if (polls < 3) throw new Error("ledger busy");
    return { phase: "closed", outcome: "complete", questions: [], holdFrom: 0 };
  });
  assert.equal(await watchRun(input), "complete");
  assert.ok(seen.out.join("\n").includes("left the castle"));
});

test("an abort stops the viewer quietly: no end lines, no end status", async () => {
  const stop = new AbortController();
  const { input, seen } = viewer(freshRunDir("abort"), () => ({ phase: "running", questions: [], holdFrom: 0, startedAt: "2026-11-29T10:00:00.000Z" }), { signal: stop.signal, sleep: () => new Promise(() => undefined) });
  const done = watchRun(input);
  stop.abort();
  assert.equal(await done, "stopped");
  assert.deepEqual(seen.out, headerLines(input.header));
  assert.equal(seen.status.length, 1);
});

// --- 11. darius run watch, end to end -----------------------------------------------------------------

/** Runs the verb with its output captured; `during` runs while it follows the run. */
async function runWatchCaptured(argv: string[], during?: () => Promise<void> | void, isTty = false): Promise<{ code: number; stdout: string }> {
  const chunks: string[] = [];
  process.env.DARIUS_WATCH_POLL_MS = "20";
  process.env.DARIUS_WATCH_LINGER_MS = "0";
  try {
    const verb = runWatchVerb(parseArgs(argv), { write: (text) => chunks.push(text), isTty });
    if (during !== undefined) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      await during();
    }
    return { code: await verb, stdout: chunks.join("") };
  } finally {
    delete process.env.DARIUS_WATCH_POLL_MS;
    delete process.env.DARIUS_WATCH_LINGER_MS;
  }
}

interface StartedRun {
  run: string;
  item: string;
}

function startedRun(project: string, slug = "heartbeat"): StartedRun {
  const p = openProject(project, { create: true });
  if (p.readItem("ritual", slug) === null) seedRitual(project, slug);
  const run = ulid();
  const item = `ritual/${slug}`;
  appendLine(p, { who: "test", type: "run.started", item, run, login: "plan" });
  return { run, item };
}

test("run watch: header with the ritual title, a run that completes prints the banner and exits 0; the OSC reports only on a TTY", async () => {
  const { run, item } = startedRun("wa-verb");
  const p = openProject("wa-verb");
  const plain = await runWatchCaptured(["watch", run, "--project", "wa-verb"], () => {
    appendLine(p, { who: "test", type: "run.completed", item, run, outcome: "complete" });
  });
  assert.equal(plain.code, 0);
  assert.match(plain.stdout, /darius watch: wa-verb\nritual: Heartbeat \(heartbeat\)\nrun: /u);
  assert.match(plain.stdout, /login: Claude plan login/u);
  assert.match(plain.stdout, /darius: heartbeat left the castle/u);
  assert.equal(plain.stdout.includes("\u001b]7501"), false, "stdout is not a TTY: no report");

  const second = startedRun("wa-verb");
  const tty = await runWatchCaptured(["watch", second.run, "--project", "wa-verb"], () => {
    appendLine(p, { who: "test", type: "run.held", item: second.item, run: second.run, questions: ["Which one?"] });
  }, true);
  assert.equal(tty.code, 0);
  assert.ok(tty.stdout.includes("\u001b]7501;state=working:app=darius:title=wa-verb / heartbeat:msg=run working\u0007"));
  assert.ok(tty.stdout.includes("\u001b]7501;state=blocked:app=darius:kind=question:title=wa-verb / heartbeat:msg=run held\u0007"));
  assert.match(tty.stdout, /1\. Which one\?/u);
  assert.match(tty.stdout, /Answer: darius run answer .* <n> <text> --project wa-verb, or in the web app\./u);
});

test("run watch: a failed run, a run that already ended, an unknown run and a run id that is missing", async () => {
  const { run, item } = startedRun("wa-verb2");
  appendLine(openProject("wa-verb2"), { who: "test", type: "run.completed", item, run, outcome: "failed", failure: "plan-limit" });
  const ended = await runWatchCaptured(["watch", run, "--project", "wa-verb2"]);
  assert.equal(ended.code, 0);
  assert.match(ended.stdout, /The run failed, plan-limit\./u);
  await assert.rejects(cli(runCommand, ["watch", "01NOSUCHRUN", "--project", "wa-verb2"]), /no run '01NOSUCHRUN' in wa-verb2/u);
  assert.equal((await cli(runCommand, ["watch", "--project", "wa-verb2"])).code, 2);
});

test("run watch: a line typed into it is answered once and goes nowhere; SIGTERM ends it quietly with exit 0", async () => {
  const { run } = startedRun("wa-verb3");
  const typed = await runWatchCaptured(["watch", run, "--project", "wa-verb3"], () => {
    process.stdin.emit("data", Buffer.from("hello\n"));
    process.stdin.emit("data", Buffer.from("again\n"));
    process.emit("SIGTERM");
  });
  assert.equal(typed.code, 0);
  assert.equal(typed.stdout.split(NO_INPUT_LINE).length - 1, 1, "once");
  assert.equal(typed.stdout.includes("left the castle"), false, "stopped by the signal: no end lines");
  assert.equal(typed.stdout.includes("hello"), false, "the input is not echoed or forwarded");
});

test("run watch reads the transcript the runner recorded, and the run's timeout from watch-run.json", async () => {
  const { run, item } = startedRun("wa-verb4");
  const p = openProject("wa-verb4");
  const runDir = join(p.root, "runs", run);
  mkdirSync(runDir, { recursive: true });
  const file = join(SANDBOX, "recorded.jsonl");
  writeFileSync(file, `${jsonLine({ type: "assistant", message: { content: [{ type: "text", text: "From the transcript." }, { type: "tool_use", name: "Bash", input: { command: "date" } }] } })}\n`);
  writeFileSync(join(runDir, "watch-run.json"), `${JSON.stringify({ timeoutMs: 1_000, login: { kind: "key", fingerprint: "0123456789ab" }, transcript: { file, offset: 0 } })}\n`);
  assert.equal(readWatchInfo(runDir)?.timeoutMs, 1_000);
  const shown = await runWatchCaptured(["watch", run, "--project", "wa-verb4"], () => {
    appendLine(p, { who: "test", type: "run.completed", item, run, outcome: "complete" });
  });
  assert.match(shown.stdout, /login: API key 0123456789ab/u);
  assert.match(shown.stdout, /From the transcript\.\ntool Bash: date\n/u);
});

// --- 12. review fixes: control bytes, orphans, resume offsets, relocation, settle -----------------------

/** True when the text holds ESC, BEL, any other C0 control but newline, DEL or a C1 control. */
function hasControl(text: string): boolean {
  return [...text].some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return (code < 0x20 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
  });
}

const FORGED_OSC = "\u001b]7501;state=done:app=claude-code\u0007";
const FORGED_CLIPBOARD = "\u001b]52;c;ZXZpbA==\u0007";
const FORGED_CLEAR = "\u001b[2J\u001b[H\u009b31m\u0090x\u009c\r";
const FORGED_ALL = `before ${FORGED_OSC} middle ${FORGED_CLIPBOARD} after ${FORGED_CLEAR} end`;

test("no control byte reaches the terminal: a forged OSC 7501, an OSC 52 and a clear-screen in any source come out clean", async () => {
  const runDir = freshRunDir("forged");
  const file = join(runDir, "t.jsonl");
  writeFileSync(file, `${jsonLine({ type: "assistant", message: { content: [{ type: "text", text: FORGED_ALL }, { type: "tool_use", name: `Ba${FORGED_OSC}sh`, input: { command: `echo ${FORGED_ALL}` } }] } })}\n`);
  writeFileSync(join(runDir, "run.log"), `2026-11-29T10:00:01.000Z ${FORGED_ALL}\n`);
  writeFileSync(join(runDir, "gate.jsonl"), `${jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "deny", reason: FORGED_ALL, command: FORGED_ALL })}\n${jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "allow", command: FORGED_ALL })}\n`);
  const held = viewer(runDir, () => ({ phase: "held", questions: [`Which? ${FORGED_ALL}`], holdFrom: 0, failure: FORGED_OSC }), { transcript: { file, offset: 0 } });
  held.input.header.ritual.title = `Evil ${FORGED_ALL}`;
  await watchRun(held.input);
  const printed = held.seen.out.join("\n");
  assert.equal(hasControl(printed), false, JSON.stringify(printed));
  for (const part of ["before", "middle", "after", "Which?", "Evil", "gate deny Bash", "tool Ba"]) assert.ok(printed.includes(part), part);
  assert.equal(held.seen.status.length, 2, "only the viewer's own reports: working and the end");
  for (const report of held.seen.status) assert.ok(report.startsWith("\u001b]7501;state=working:app=darius:") || report.startsWith("\u001b]7501;state=blocked:app=darius:"), report);

  const failed = viewer(freshRunDir("forged-failed"), () => ({ phase: "closed", outcome: "failed", failure: `plan-limit${FORGED_OSC}`, questions: [], holdFrom: 0 }));
  await watchRun(failed.input);
  assert.equal(hasControl(failed.seen.out.join("\n")), false);
  assert.equal(hasControl(safeText(FORGED_ALL, 600)), false);
  assert.equal(hasControl(renderTranscriptLine(jsonLine({ type: "assistant", message: { content: [{ type: "text", text: FORGED_ALL }] } })).join("\n")), false);
  assert.equal(hasControl(renderGateLine(jsonLine({ at: "x", tool: "Bash", verdict: "hold", reason: FORGED_ALL }), true) ?? ""), false);
});

test("the ritual title of the marker or the store cannot forge a status: darius run watch prints it clean", async () => {
  const p = openProject("wa-title", { create: true });
  seedRitual("wa-title", "heartbeat", POLICY, `Evil ${FORGED_ALL}`);
  const run = ulid();
  appendLine(p, { who: "test", type: "run.started", item: "ritual/heartbeat", run, login: "plan" });
  appendLine(p, { who: "test", type: "run.completed", item: "ritual/heartbeat", run, outcome: "complete" });
  const shown = await runWatchCaptured(["watch", run, "--project", "wa-title"]);
  assert.equal(shown.code, 0);
  assert.equal(hasControl(shown.stdout), false, JSON.stringify(shown.stdout));
  assert.match(shown.stdout, /ritual: Evil /u);
});

test("secrets are masked before a text is clipped, so a cut cannot split a key", () => {
  const key = `sk-ant-${"a1b2c3d4e5".repeat(6)}`;
  const text = `${"w".repeat(CLIP_TEXT - 20)} ${key} tail`;
  const printed = safeText(text, CLIP_TEXT);
  assert.equal(printed.includes("a1b2c3"), false, printed);
  const command = `${"c".repeat(CLIP_INPUT - 12)} ${key}`;
  const [call] = renderTranscriptLine(jsonLine({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } }));
  assert.equal((call ?? "").includes("a1b2c3"), false, call);
});

test("cleanup by label: an orphan the core made after the limit is removed, a terminal of the hc surface is not; one list call, none without a due watched run", async () => {
  resetHc();
  const runsDir = join(SANDBOX, "orphan-runs");
  const make = (run: string, watched: boolean): string => {
    const dir = join(runsDir, run);
    mkdirSync(dir, { recursive: true });
    if (watched) writeFileSync(join(dir, WATCH_INFO_FILE), `${JSON.stringify({ timeoutMs: 1_000, login: { kind: "plan" } })}\n`);
    return dir;
  };
  make("01ORPH", true);
  make("01LIVE", true);
  make("01PLAIN", false);
  const spare = join(SANDBOX, "orphan-spare");
  mkdirSync(spare, { recursive: true });
  // The orphan: started for 01ORPH, its answer lost, so no watch.json names it. Another watched run is still running.
  assert.equal((await startWatchTerminal({ ...plan("orph-a"), run: "01ORPH", runDir: spare })).isStarted, true);
  assert.equal((await startWatchTerminal({ ...plan("orph-b"), run: "01LIVE", runDir: spare })).isStarted, true);
  // A terminal of the hc surface for the same run: `darius_run` and no `darius_watch`.
  const surface = await rpc({ bin: HC }, { method: "terminal.run", params: { argv: ["/opt/claude"], cwd: SANDBOX, name: "d-01orph", labels: { darius_run: "01ORPH", darius_ritual: "x" } } });
  assert.ok("result" in surface);
  // One that has only darius_watch.
  await rpc({ bin: HC }, { method: "terminal.run", params: { argv: ["/opt/x"], cwd: SANDBOX, name: "other", labels: { darius_watch: "1", darius_run: "01OTHER" } } });
  const old = new Date(Date.now() - 72 * 3_600_000).toISOString();
  const runs = [
    { run: "01ORPH", item: "ritual/a", phase: "closed" as const, startedAt: old, endedAt: old },
    { run: "01LIVE", item: "ritual/b", phase: "running" as const, startedAt: old },
    { run: "01PLAIN", item: "ritual/c", phase: "closed" as const, startedAt: old, endedAt: old },
  ];
  const removed = await closeFinishedWatchTerminals(runsDir, runs, Date.now(), { bin: HC });
  assert.equal(removed, 1);
  assert.equal(hcCalls().filter((call) => call.method === "terminal.list").length, 1, "one list call for the pass");
  assert.deepEqual(hcCalls().filter((call) => call.method === "terminal.rm").map((call) => call.params.terminal), ["t1"], "only the orphan with both labels and a due run");
  assert.equal(existsSync(join(FAKE_HC_DIR, "t1.json")), false);
  for (const kept of ["t2", "t3", "t4"]) assert.equal(existsSync(join(FAKE_HC_DIR, `${kept}.json`)), true, `${kept} stays`);
  // The sweep is marked: the next pass asks no more.
  await closeFinishedWatchTerminals(runsDir, runs, Date.now(), { bin: HC });
  assert.equal(hcCalls().filter((call) => call.method === "terminal.list").length, 1);
  // No due watched run: no call at all.
  resetHc();
  const quiet = join(SANDBOX, "orphan-quiet");
  mkdirSync(join(quiet, "01PLAIN"), { recursive: true });
  await closeFinishedWatchTerminals(quiet, [{ run: "01PLAIN", item: "ritual/c", phase: "closed", startedAt: old, endedAt: old }], Date.now(), { bin: HC });
  assert.equal(hcCalls().length, 0);
  // A core that does not answer leaves the run unswept for the next pass.
  await closeFinishedWatchTerminals(runsDir, [{ run: "01LIVE", item: "ritual/b", phase: "closed", startedAt: old, endedAt: old }], Date.now(), { bin: join(SANDBOX, "no-such-hc") });
  assert.equal(existsSync(join(runsDir, "01LIVE", "watch-swept")), false);
  resetHc();
});

test("a resumed launch starts at the sizes of run.log and the gate log that watch-run.json recorded", async () => {
  const runDir = freshRunDir("resume-offsets");
  const early = "2026-11-29T10:00:01.000Z earlier launch\n";
  const gateEarly = `${jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "deny", reason: "earlier deny" })}\n`;
  writeFileSync(join(runDir, "run.log"), early);
  writeFileSync(join(runDir, "gate.jsonl"), gateEarly);
  const watching = beginWatch({ harness: claudeHarness, project: "acme-web", slug: "n", run: "01RUN", cwd: SANDBOX, runDir, env: {}, timeoutMs: 1_000, login: { kind: "plan" }, sessionId: SESSION, isBox: false, isResume: true, target: { bin: HC } });
  await watching.start;
  const info = readWatchInfo(runDir);
  assert.deepEqual(info?.offsets, { log: Buffer.byteLength(early), gate: Buffer.byteLength(gateEarly) });
  writeFileSync(join(runDir, "run.log"), `${early}2026-11-29T10:05:00.000Z later launch\n`);
  writeFileSync(join(runDir, "gate.jsonl"), `${gateEarly}${jsonLine({ at: "x", tool: "Bash", class: "shell", verdict: "deny", reason: "later deny" })}\n`);
  const { input, seen } = viewer(runDir, () => ({ phase: "closed", outcome: "complete", questions: [], holdFrom: 0 }), info?.offsets === undefined ? {} : { offsets: info.offsets });
  await watchRun(input);
  const printed = seen.out.join("\n");
  assert.ok(printed.includes("later launch") && printed.includes("later deny"));
  assert.equal(printed.includes("earlier launch") || printed.includes("earlier deny"), false);
  const fresh1 = beginWatch({ harness: claudeHarness, project: "acme-web", slug: "n", run: "01RUN2", cwd: SANDBOX, runDir, env: {}, timeoutMs: 1_000, login: { kind: "plan" }, sessionId: SESSION, isBox: false, target: { bin: HC } });
  await fresh1.start;
  assert.equal(readWatchInfo(runDir)?.offsets, undefined, "a first launch shows everything");
});

test("a transcript that is not where it was predicted is looked for by its session id after 10 s", async () => {
  const runDir = freshRunDir("relocate");
  const predicted = join(runDir, "predicted", `${SESSION}.jsonl`);
  const actual = join(runDir, "actual.jsonl");
  writeFileSync(actual, `${jsonLine({ type: "assistant", message: { content: [{ type: "text", text: "Found it." }] } })}\n`);
  let looks = 0;
  let polls = 0;
  const { input, seen } = viewer(runDir, () => {
    polls += 1;
    return { phase: polls < 20 ? "running" : "closed", outcome: "complete", questions: [], holdFrom: 0, startedAt: "2026-11-29T10:00:00.000Z" };
  }, {
    transcript: { file: predicted, offset: 0 },
    locate: () => {
      looks += 1;
      return actual;
    },
  });
  await watchRun(input);
  assert.ok(seen.out.includes("Found it."));
  assert.equal(looks, 1, "once it was found, the viewer follows that file and does not look again");
  // When the predicted file exists, the viewer never looks.
  const present = viewer(runDir, () => ({ phase: "closed", outcome: "complete", questions: [], holdFrom: 0 }), { transcript: { file: actual, offset: 0 }, locate: () => assert.fail("no look") });
  await watchRun(present.input);
});

test("after the ledger shows the end the viewer reads the sources once more, so the session's last lines come before the end block", async () => {
  const runDir = freshRunDir("settle");
  const file = join(runDir, "t.jsonl");
  writeFileSync(file, "");
  const { input, seen } = viewer(runDir, () => ({ phase: "closed", outcome: "complete", questions: [], holdFrom: 0 }), {
    transcript: { file, offset: 0 },
    settleMs: 1_500,
    sleep: (ms) => {
      if (ms === 1_500) writeFileSync(file, `${jsonLine({ type: "assistant", message: { content: [{ type: "text", text: "Last words." }] } })}\n`);
      return Promise.resolve();
    },
  });
  await watchRun(input);
  const last = seen.out.indexOf("Last words.");
  assert.ok(last > 0, "the late line is printed");
  assert.ok(last < seen.out.findIndex((text) => text.startsWith("The run completed")), "before the end block");
});

test("the hc limit is at least 1 ms and at most 30 s", () => {
  assert.equal(watchLimit(5_000), 5_000);
  assert.equal(watchLimit(999_999), 30_000);
  assert.equal(watchLimit(0), 1);
});
