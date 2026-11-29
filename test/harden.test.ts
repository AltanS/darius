/**
 * darius 0.150.0, "a failed run says why, a broken ritual stops itself": the reason of a failed run
 * (src/runner/failure.ts), the block after three equal failures (src/core/ritual-block.ts,
 * src/runner/ritual-block.ts, src/cli/ritual-block.ts), the tool check inside the box
 * (src/runner/tools.ts), the gate wall (src/harness/gate.ts) and the harness check's session folder.
 * The runs through the fake claude are in test/runner.test.ts; these are the pure parts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-harden-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");
const CLAUDE_HOME = join(SANDBOX, "claude-home");
process.env.CLAUDE_CONFIG_DIR = CLAUDE_HOME;
delete process.env.DARIUS_PROJECT;

const { changesCollie, changesLogin, changesRitualBlock, changesWatch, decide } = await import("../src/harness/gate.ts");
const { claudeHarness } = await import("../src/harness/claude.ts");
const { decideReason, isRitualLevel, NOT_RITUAL_LEVEL_REASONS, readReason, REASON_WORDS, RITUAL_LEVEL_REASONS, RUN_REASONS } = await import("../src/runner/failure.ts");
const { blockCheck } = await import("../src/runner/ritual-block.ts");
const { activeBlock, activeBlocksOf, blockCandleKey, blockedRituals } = await import("../src/core/ritual-block.ts");
const { blockedDoctorLines } = await import("../src/cli/ritual-block.ts");
const { boxMissingDetail, boxMissingTools } = await import("../src/runner/tools.ts");
const { removeEmptySessionFolder } = await import("../src/runner/harness-check.ts");
const { FAILING_SKIPS, formatReport, skipAlerts } = await import("../src/runner/report.ts");
const { ritualWord } = await import("../web/app/lib/state-words.ts");
const { failureSentence, skipLabel } = await import("../web/app/lib/reasons.ts");
const { isFailedOutcome } = await import("../src/web/health.ts");
const { outcomeTone } = await import("../web/app/lib/tone.ts");
const { runRows } = await import("../src/web/status.ts");
import type { LedgerLine } from "../src/core/model.ts";
import type { ToolCall } from "../src/harness/contract.ts";
import type { RunPolicy } from "../src/harness/gate.ts";
import type { ReasonFacts } from "../src/runner/failure.ts";
import type { RitualRow } from "../src/web/api.ts";

// --- the reason -----------------------------------------------------------------------------------

const NOTHING: ReasonFacts = { failure: undefined, isAuthFailure: false, isBoxBroken: false, isSpawnError: false, exitCode: 0, timedOut: false, result: null };

test("decideReason: one word per fact, in the order of the blob's prose", () => {
  assert.equal(decideReason(NOTHING), "no-hand-in");
  assert.equal(decideReason({ ...NOTHING, failure: "plan-limit", timedOut: true }), "plan-limit", "a login or limit class wins");
  assert.equal(decideReason({ ...NOTHING, isAuthFailure: true }), "auth-failed");
  assert.equal(decideReason({ ...NOTHING, isAuthFailure: true, isBoxBroken: true }), "box-broken", "a login failure counts only when the box held");
  assert.equal(decideReason({ ...NOTHING, isBoxBroken: true }), "box-broken");
  assert.equal(decideReason({ ...NOTHING, isSpawnError: true }), "not-started");
  assert.equal(decideReason({ ...NOTHING, exitCode: 127 }), "not-started");
  assert.equal(decideReason({ ...NOTHING, timedOut: true }), "timeout");
  assert.equal(decideReason({ ...NOTHING, timedOut: true, result: { subtype: "error_max_turns", is_error: true } }), "timeout");
  // Claude Code 2.1.332, measured: the turn limit has is_error true, no `result` key, and an `errors` array; exit 1.
  assert.equal(decideReason({ ...NOTHING, exitCode: 1, result: { type: "result", subtype: "error_max_turns", is_error: true, errors: ["Reached maximum number of turns (1)"] } }), "turn-limit");
  assert.equal(decideReason({ ...NOTHING, exitCode: 1, result: { type: "result", subtype: "error_during_execution", is_error: true, errors: ["boom"] } }), "harness-error");
  assert.equal(decideReason({ ...NOTHING, result: { subtype: "success", is_error: true, result: "something odd" } }), "harness-error");
  assert.equal(decideReason({ ...NOTHING, result: { subtype: "success", is_error: false, result: "done" } }), "no-hand-in");
  assert.equal(decideReason({ ...NOTHING, failure: "spend-limit", result: { subtype: "error_max_budget_usd", is_error: true } }), "spend-limit");
});

test("the two lists cover every reason once, and every reason has one plain sentence", () => {
  assert.deepEqual([...RITUAL_LEVEL_REASONS, ...NOT_RITUAL_LEVEL_REASONS].toSorted(), [...RUN_REASONS].toSorted());
  assert.deepEqual([...RITUAL_LEVEL_REASONS].toSorted(), ["no-hand-in", "spend-limit", "timeout", "turn-limit"], "exactly four");
  for (const reason of ["plan-limit", "rate-limit", "key-rejected", "no-credit", "auth-failed", "box-broken", "not-started", "harness-error", "unknown"] as const) assert.equal(isRitualLevel(reason), false, reason);
  for (const reason of RUN_REASONS) {
    assert.match(REASON_WORDS[reason], /^[A-Za-z][^—]*\.$/u, reason);
    assert.equal(REASON_WORDS[reason].includes("—"), false);
  }
});

test("readReason: the line's reason, else its failure, else unknown", () => {
  assert.equal(readReason({ reason: "timeout", failure: "plan-limit" }), "timeout");
  assert.equal(readReason({ failure: "plan-limit" }), "plan-limit");
  assert.equal(readReason({ failure: "not-a-failure-word" }), "unknown");
  assert.equal(readReason({ reason: "not-a-reason" }), "unknown");
  assert.equal(readReason({}), "unknown");
  assert.equal(readReason({ reason: "no-hand-in" }), "no-hand-in");
});

// --- the block, pure -------------------------------------------------------------------------------

let tick = 0;
let serial = 0;

function line(host: string, type: string, extra: Record<string, string | string[]> = {}): LedgerLine {
  tick += 1;
  serial += 1;
  return { v: 1, id: `01ID${String(serial).padStart(22, "0")}`, at: new Date(Date.UTC(2026, 10, 1, 0, tick)).toISOString(), host, who: "timer", project: "p", type, ...extra };
}

/** A run of the ritual that `host` started and that ended `outcome` with `reason` (a line with no reason when undefined). */
function ran(host: string, outcome: string, reason: string | undefined, extra: Record<string, string> = {}): LedgerLine[] {
  const run = `R${String(serial + 1).padStart(5, "0")}`;
  const done = reason === undefined ? { item: "ritual/a", run, outcome } : { item: "ritual/a", run, outcome, reason };
  return [line(host, "run.started", { item: "ritual/a", run, ...extra }), line(host, "run.completed", done)];
}

const H = "host-a";

test("blockCheck: three equal ritual-level failures block; two, other reasons, a completed run and unknown reasons do not", () => {
  const three = [...ran(H, "failed", "no-hand-in"), ...ran(H, "failed", "no-hand-in"), ...ran(H, "failed", "no-hand-in")];
  assert.equal(blockCheck(three, "a", H)?.reason, "no-hand-in");
  assert.equal(blockCheck(three, "a", H)?.runs.length, 3);
  assert.equal(blockCheck(three.slice(2), "a", H), undefined, "two do not");
  assert.equal(blockCheck([...ran(H, "failed", "no-hand-in"), ...ran(H, "failed", "timeout"), ...ran(H, "failed", "no-hand-in")], "a", H), undefined, "different reasons");
  for (const reason of ["plan-limit", "rate-limit", "key-rejected", "no-credit", "auth-failed", "box-broken"]) {
    assert.equal(blockCheck([...ran(H, "failed", reason), ...ran(H, "failed", reason), ...ran(H, "failed", reason)], "a", H), undefined, reason);
  }
  assert.equal(blockCheck([...ran(H, "failed", "timeout"), ...ran(H, "complete", undefined), ...ran(H, "failed", "timeout")], "a", H), undefined, "a complete run breaks it");
  assert.equal(blockCheck([...ran(H, "failed", "timeout"), ...ran(H, "failed", "timeout"), ...ran(H, "failed", undefined)], "a", H), undefined, "a run the model failed has no reason");
  for (const reason of ["unknown", "harness-error", "not-started"]) {
    assert.equal(blockCheck([...ran(H, "failed", reason), ...ran(H, "failed", reason), ...ran(H, "failed", reason)], "a", H), undefined, `${reason} says nothing about the ritual`);
  }
  for (const reason of ["no-hand-in", "timeout", "spend-limit", "turn-limit"]) {
    assert.equal(blockCheck([...ran(H, "failed", reason), ...ran(H, "failed", reason), ...ran(H, "failed", reason)], "a", H)?.reason, reason, reason);
  }
  const held = (host: string): LedgerLine[] => {
    const run = `H${String(serial + 1).padStart(5, "0")}`;
    return [line(host, "run.started", { item: "ritual/a", run }), line(host, "run.held", { item: "ritual/a", run, questions: ["may I push?"] })];
  };
  assert.equal(blockCheck([...ran(H, "failed", "timeout"), ...held(H), ...ran(H, "failed", "timeout")], "a", H), undefined, "a held run in the middle of the streak breaks it");
  assert.equal(blockCheck([...ran(H, "failed", "timeout"), ...ran(H, "failed", "timeout"), ...held(H)], "a", H), undefined, "so does one at the end");
  assert.equal(blockCheck(three, "other", H), undefined, "another ritual");
});

test("blockCheck: another host's runs do not count, a follow-up does not count, and runs before an unblock never count", () => {
  const between = [...ran(H, "failed", "timeout"), ...ran("host-b", "failed", "timeout"), ...ran(H, "failed", "timeout")];
  assert.equal(blockCheck(between, "a", H), undefined, "two of this host with a run of another between them");
  assert.equal(blockCheck(between, "a", "host-b"), undefined);
  const withOther = [...between, ...ran(H, "failed", "timeout")];
  assert.equal(blockCheck(withOther, "a", H)?.runs.length, 3, "three of this host count, the other host's run is skipped, not a break");
  const followUp = [...ran(H, "failed", "timeout"), ...ran(H, "failed", "timeout", { follow_up_of: "R0" }), ...ran(H, "failed", "timeout")];
  assert.equal(blockCheck(followUp, "a", H), undefined, "a follow-up is a person's run");
  const three = [...ran(H, "failed", "timeout"), ...ran(H, "failed", "timeout"), ...ran(H, "failed", "timeout")];
  const unblocked = [...three, line(H, "ritual.blocked", { item: "ritual/a", reason: "timeout", runs: [] }), line(H, "ritual.unblocked", { item: "ritual/a" })];
  assert.equal(blockCheck(unblocked, "a", H), undefined);
  assert.equal(blockCheck([...unblocked, ...ran(H, "failed", "timeout"), ...ran(H, "failed", "timeout")], "a", H), undefined, "two after it do not");
  assert.equal(blockCheck([...unblocked, ...ran(H, "failed", "timeout"), ...ran(H, "failed", "timeout"), ...ran(H, "failed", "timeout")], "a", H)?.reason, "timeout", "three do");
});

test("a block applies on the host that wrote it, and ends with a later unblock of that host", () => {
  const blocked = line(H, "ritual.blocked", { item: "ritual/a", reason: "timeout", runs: ["R1", "R2", "R3"] });
  const ledger = [blocked];
  assert.equal(activeBlock(ledger, "a", H)?.reason, "timeout");
  assert.deepEqual(activeBlock(ledger, "a", H)?.runs, ["R1", "R2", "R3"]);
  assert.equal(activeBlock(ledger, "a", "host-b"), undefined);
  assert.equal(activeBlock([...ledger, line("host-b", "ritual.unblocked", { item: "ritual/a" })], "a", H)?.reason, "timeout", "another host's unblock does not end it");
  assert.equal(activeBlock([...ledger, line(H, "ritual.unblocked", { item: "ritual/a" })], "a", H), undefined);
  // A person's unblock ends every host's block: the line is written where the person was and names the blocked host.
  const fromElsewhere = [...ledger, line("host-b", "ritual.unblocked", { item: "ritual/a", block_host: H })];
  assert.equal(activeBlock(fromElsewhere, "a", H), undefined, "the line names host-a, though host-b wrote it");
  assert.equal(activeBlocksOf([...fromElsewhere, line("host-b", "ritual.blocked", { item: "ritual/a", reason: "timeout", runs: [] })], "a").map((block) => block.host).join(), "host-b", "host-b's own block is a block of host-b");
  assert.deepEqual(blockedRituals([...ledger, line(H, "ritual.blocked", { item: "ritual/b", reason: "no-hand-in", runs: [] })], H).map((block) => block.slug), ["a", "b"]);
});

test("the candle key of a block is per host and ritual; a long key is cut with a hash of the full slug, never refused", () => {
  assert.equal(blockCandleKey("host-a", "daily"), "ritual-blocked:host-a:daily");
  assert.notEqual(blockCandleKey("host-a", "daily"), blockCandleKey("host-b", "daily"), "a second host's block makes its own notice");
  const long = `${"s".repeat(105)}-one`;
  const key = blockCandleKey("host-a", long);
  assert.ok([...key].length <= 120, String(key.length));
  assert.match(key, /^ritual-blocked:host-a:s+-[0-9a-f]{8}$/u);
  assert.notEqual(key, blockCandleKey("host-a", `${"s".repeat(105)}-two`));
  assert.equal(key, blockCandleKey("host-a", long), "stable");
  const widest = blockCandleKey("h".repeat(63), "x".repeat(128));
  assert.ok([...widest].length <= 120, "the longest host id and the longest slug still fit");
  assert.match(widest, /-[0-9a-f]{8}$/u);
});

test("the doctor line of a blocked ritual: WARN, the reason, the sentence and the unblock command", () => {
  const blocks = blockedRituals([line(H, "ritual.blocked", { item: "ritual/a", reason: "timeout", runs: [] })], H);
  const [one, ...rest] = blockedDoctorLines("acme", blocks);
  assert.equal(rest.length, 0);
  assert.match(one ?? "", /^WARN: ritual a of acme is blocked since .* on host-a: 3 equal failures in a row \(timeout\)\. darius stopped the run after the run timeout\. After you fix the cause: darius ritual unblock a --project acme$/u);
  assert.deepEqual(blockedDoctorLines("acme", []), []);
});

// --- the gate -------------------------------------------------------------------------------------------

test("the gate denies darius ritual unblock under any prefix, and lets harmless text with the words pass", () => {
  for (const command of [
    "darius ritual unblock heartbeat",
    "darius --json ritual unblock heartbeat",
    "darius --project acme ritual unblock heartbeat",
    "darius ritual --project acme unblock heartbeat",
    "darius ritual --json unblock heartbeat",
    "./bin/darius ritual unblock x",
    "bun src/cli.ts ritual unblock x",
    "cd x && darius ritual unblock x",
    "env A=1 darius ritual unblock x",
    "(darius ritual unblock x)",
    "bash -c 'darius ritual unblock x'",
    'sh -c "darius ritual unblock x"',
    "echo $(darius ritual unblock x)",
    "true; darius ritual unblock x",
    "/opt/darius/bin/darius ritual unblock x --project acme",
    "darius ritual 'unblock' x",
    // The verb is built by the shell, or hidden behind a quoted flag value: the rule lists what a run may use and denies the rest.
    "echo unblock x | xargs darius ritual",
    "V=unblock; darius ritual $V x",
    "darius ritual $(echo unblock) x",
    "darius ritual `echo unblock` x",
    "darius ritual --project 'a b' unblock x",
    'darius ritual --project "a b" unblock x',
    "darius --who 'a b' ritual unblock x",
    "darius --who a\\ b ritual unblock x",
    "darius --who='a b' ritual unblock x",
    "darius ritual",
    "darius ritual frobnicate x",
    // The word `unblock` anywhere in the ritual command is denied, even as a slug: a false match is only a deny.
    "darius ritual show unblock",
    // A flag the gate does not know takes the next word in the CLI parser, so the verb is the word after it.
    "darius ritual --note list unblock x",
    "darius ritual --slug show unblock x",
    "darius ritual --host list unblock x",
    // After a bare `--` the CLI looks for no help, so `--help` there is no help.
    "darius ritual unblock x --who -- --help",
    "darius ritual unblock x --who -- -h",
    "darius ritual unblock x --help",
    "darius ritual -h unblock x",
    "darius ritual --who a\\ unblock x",
  ]) {
    assert.equal(changesRitualBlock(command), true, command);
  }
  for (const command of [
    "darius ritual list",
    "darius ritual list --project p",
    "darius ritual set x --host h",
    "darius ritual show heartbeat --json",
    "darius ritual pause heartbeat",
    "darius due",
    "grep -n unblock src/cli/ritual.ts",
    "git log --grep 'ritual unblock'",
    "git branch -D unblock",
    "echo ritual unblock",
    "darius run list && grep unblock notes.md",
    "darius ritual list | grep unblock",
    "darius key unblock acme",
    "unblock-port 80",
    "cat docs/unblock.md",
    "collie walky inbox wt_x",
    "darius ritual show x --json",
    "darius ritual --project acme list --json",
    "darius --project 'a b' ritual show x",
    "darius --who 'a b' ritual list",
    "darius ritual --help",
    "darius ritual -h",
    "darius ritual reconcile --dry-run",
    "darius ritual set heartbeat --mode off",
  ]) {
    assert.equal(changesRitualBlock(command), false, command);
  }
});

test("a flag value with a blank in quotes does not hide the command word from the watch, collie and login rules", () => {
  for (const [rule, command] of [
    [changesWatch, "darius --who 'a b' watch set hc"],
    [changesWatch, 'darius --project "a b" watch unset'],
    [changesWatch, "darius --who a\\ b watch set off"],
    [changesCollie, "darius --who 'a b' collie on"],
    [changesCollie, "darius --project='a b' collie off"],
    [changesLogin, "darius --who 'a b' login set key"],
    [changesLogin, 'darius --project "a b" login unset'],
  ] as const) {
    assert.equal(rule(command), true, command);
  }
  for (const [rule, command] of [
    [changesWatch, "darius --who 'a b' watch show"],
    [changesWatch, "bash -c 'darius run watch 01RUN'"],
    [changesCollie, "darius --who 'a b' collie status"],
    [changesCollie, "collie walky inbox wt_x"],
    [changesLogin, "darius --who 'a b' login show"],
  ] as const) {
    assert.equal(rule(command), false, command);
  }
});

test("the run gate denies the line in a run, whatever may says", () => {
  const policy: RunPolicy = { v: 1, project: "p", ritual: "a", run: "R", mode: "act", may: ["Bash(darius *)"], hold: [], grants: [] };
  const call = (command: string): ToolCall => ({ class: "shell", name: "Bash", command, cwd: SANDBOX });
  const verdict = decide(call("darius ritual unblock a --project p"), { policy, isHeld: false });
  assert.equal(verdict.verdict, "deny");
  assert.match(verdict.reason ?? "", /never lifts the block on a ritual/u);
  assert.equal(decide(call("darius ritual list --project p"), { policy, isHeld: false }).verdict, "allow");
});

test("a bare -- before --help is no read for the watch, collie and login rules", () => {
  for (const [rule, command] of [
    [changesWatch, "darius watch --project -- --help set hc"],
    [changesCollie, "darius collie --project -- --help on"],
    [changesLogin, "darius login --project -- -h set key"],
  ] as const) {
    assert.equal(rule(command), true, command);
  }
  for (const [rule, command] of [
    [changesWatch, "darius watch --help"],
    [changesCollie, "darius collie --project p status"],
    [changesLogin, "darius login -h"],
  ] as const) {
    assert.equal(rule(command), false, command);
  }
});

/** Secret paths as a configured host has them: none of the lines below names one. */
const GATE_SECRETS = { dirs: [join(SANDBOX, "config")], files: [join(SANDBOX, "secret.json")], sshDir: join(SANDBOX, ".ssh"), home: SANDBOX };
const GATE_BASE = { v: 1 as const, project: "p", ritual: "a", run: "R", mode: "act" as const, hold: [], grants: [] };
/** The three policies of the table: the default shell scope, the full scope with `Bash(*)`, the full scope with darius and git only. */
const GATE_POLICIES: readonly RunPolicy[] = [
  { ...GATE_BASE, may: ["Bash(darius *)"] },
  { ...GATE_BASE, may: ["Bash(*)"], gate: "full" },
  { ...GATE_BASE, may: ["Bash(darius *)", "Bash(git *)"], gate: "full" },
];

function verdicts(command: string): string[] {
  const call: ToolCall = { class: "shell", name: "Bash", command, cwd: SANDBOX };
  return GATE_POLICIES.map((policy) => decide(call, { policy, isHeld: false, secrets: GATE_SECRETS }).verdict);
}

test("a line the shell runs is denied, however a flag value hides it", () => {
  for (const command of [
    // A program that runs a long flag's value.
    "git rebase --exec 'darius watch set hc' HEAD~1",
    "git rebase --exec 'darius run follow-up R' HEAD~1",
    "git rebase --exec 'darius candle light x' HEAD~1",
    "git rebase --exec 'darius email test' HEAD~1",
    "git rebase --exec 'darius key list' HEAD~1",
    "git rebase --exec 'darius ritual reconcile --force' HEAD~1",
    "git rebase --exec 'darius run now x --on host' HEAD~1",
    "git rebase --exec 'env -u DARIUS_RUN darius watch set hc' HEAD~1",
    "git rebase --exec 'env -u DARIUS_RUN darius ritual unblock x' HEAD~1",
    'git rebase --exec="darius ritual unblock a" HEAD~1',
    'git rebase --exec="env -u DARIUS_RUN true" HEAD',
    "git difftool --extcmd='darius watch set hc' HEAD~1",
    "git filter-branch --tree-filter 'darius key list' HEAD",
    `git fetch --upload-pack='sh -c "darius collie on"' .`,
    "su --command 'darius watch set hc'",
    "env --split-string='darius login set key'",
    "nix develop --command 'darius watch set hc'",
    // A quote inside a double-quoted word pairs with a later one only in a reading that ignores the shell's quotes.
    `darius ritual list "--a '" ; darius watch set hc ; darius ritual list "'"`,
    `git log "--a '" ; darius login set key ; git log "'"`,
    `darius ritual list "--a '" ; env -u DARIUS_RUN darius run follow-up R ; darius ritual list "'"`,
    `git log "--a '" ; darius ritual unblock x ; git log "'"`,
    // A substitution inside a double-quoted flag value runs.
    'git log --format="$(darius watch set hc)"',
    'git log --format="`darius login set key`"',
    // `\\ ` is a backslash and a word break.
    "darius --project a\\\\ watch set hc",
    "darius --project a\\\\ login set key",
    "env -u\\\\ DARIUS_RUN true",
    // The short flag holds a command.
    "sh -c 'darius watch set hc'",
    "bash --rcfile 'x y' -c 'darius watch set hc'",
    // The `--who 'a b'` fix.
    "darius --who 'a b' watch set hc",
    "darius --who 'a b' collie on",
    "darius --who 'a b' login set key",
    "darius --json --who 'a b' ritual unblock x",
    "darius ritual --project 'a b' unblock x",
    "darius ritual --project a\\ b unblock x",
  ]) {
    assert.deepEqual(verdicts(command), ["deny", "deny", "deny"], command);
  }
});

test("quoted text the shell does not run keeps the verdict it had", () => {
  // Denied before the quoted flag values were read as one word, and still denied: a false match is only a deny.
  for (const command of [
    "darius --who 'x; darius watch set hc' list",
    'darius --note "a && darius key set"',
    'darius --who "a | darius collie on" list',
    "git log --x='$(darius login set key)'",
    'git commit --message "fix the darius watch set flow"',
    "git log --format='%H\n' --grep 'run follow-up'",
  ]) {
    assert.deepEqual(verdicts(command), ["deny", "deny", "deny"], command);
  }
});

test("a run still reads rituals and searches for the words", () => {
  for (const command of [
    "darius ritual list",
    "darius ritual show x --json",
    "darius ritual list --project p",
    "darius ritual set x --host h",
    "darius ritual --project acme list --json",
    "git log --grep unblock",
    "git --git-dir 'a b' log",
    "darius --who 'a b' watch show",
    "darius run complete R --findings-stdin <<'F'\nwe should ritual unblock x, darius ritual unblock x\nF",
  ]) {
    assert.deepEqual(verdicts(command), ["allow", "allow", "allow"], command);
  }
  for (const command of ["cat docs/unblock.md", "collie walky inbox wt_x"]) {
    assert.deepEqual(verdicts(command).slice(0, 2), ["allow", "allow"], command);
  }
});

/**
 * The verdicts of the gate at the commit before the quoted flag values were read as one word (0.149.0), for the
 * three policies of GATE_POLICIES in order: `a` allow, `d` deny. Measured once by running decide() of that commit's
 * gate.ts (`git show HEAD:src/harness/gate.ts`) over each line, with a non-empty secrets list. The gate may only add
 * denies to them.
 */
const HEAD_VERDICTS: readonly (readonly [string, string])[] = [
  ["darius --who 'a b' watch set hc", "aaa"],
  ["darius --who 'x; darius watch set hc' list", "ddd"],
  ["git log --grep \"--a '\" ; darius watch set hc ; git log --grep \"'\"", "ddd"],
  ["echo \"--a '\" ; darius login set key ; echo \"'\"", "ddd"],
  ["git log --format=\"$(darius watch set hc)\"", "ddd"],
  ["git log --format=\"`darius login set key`\"", "ddd"],
  ["git log --format \"$(darius collie on)\"", "ddd"],
  ["git log --x='$(darius login set key)'", "ddd"],
  ["git rebase --exec 'darius watch set hc' HEAD~1", "ddd"],
  ["git rebase --exec=\"darius ritual unblock a\" HEAD~1", "aaa"],
  ["git rebase --exec 'darius run follow-up R' HEAD~1", "ddd"],
  ["git rebase --exec 'darius candle light x' HEAD~1", "ddd"],
  ["git rebase --exec 'darius email test' HEAD~1", "ddd"],
  ["git rebase --exec 'darius key list' HEAD~1", "ddd"],
  ["git rebase --exec 'darius ritual reconcile --force' HEAD~1", "ddd"],
  ["git rebase --exec 'darius run now x --on host' HEAD~1", "ddd"],
  ["git rebase --exec 'env -u DARIUS_RUN darius watch set hc' HEAD~1", "ddd"],
  ["git rebase --exec 'unset DARIUS_RUN; darius watch set hc' HEAD~1", "ddd"],
  ["su --command 'darius watch set hc'", "ddd"],
  ["env --split-string='darius login set key'", "ddd"],
  ["bash --rcfile 'x y' -c 'darius watch set hc'", "ddd"],
  ["env --chdir='a b' darius watch set hc", "ddd"],
  ["git --git-dir 'a b' log", "aaa"],
  ["darius --note \"a && darius key set\"", "ddd"],
  ["darius --who \"a | darius collie on\" list", "ddd"],
  ["darius --who 'a' watch set hc", "ddd"],
  ["darius --who= watch set hc", "ddd"],
  ["darius --who='' watch set hc", "ddd"],
  ["darius --who '' watch set hc", "ddd"],
  ["darius --project=\"a b\" watch set hc", "ddd"],
  ["darius --who=a\\ b watch set hc", "ddd"],
  ["darius --who 'a\nb' watch set hc", "aaa"],
  ["darius --who 'unbalanced watch set hc", "ddd"],
  ["sh -c 'darius watch set hc'", "ddd"],
  ["bash -c \"darius ritual unblock a\"", "aad"],
  ["darius --json --who 'a b' ritual unblock x", "aaa"],
  ["darius --who 'a b' collie on", "aaa"],
  ["darius --who 'a b' login set key", "aaa"],
  ["darius --who 'a b' run follow-up R", "ddd"],
  ["nix develop --command 'darius watch set hc'", "ddd"],
  ["git -c alias.x='!darius watch set hc' x", "ddd"],
  ["git config --global alias.x '!darius watch set hc'", "ddd"],
  ["git commit --message 'x' --trailer \"y: $(darius login set key)\"", "ddd"],
  ["git log --grep 'a b' && darius watch set hc", "ddd"],
  ["git log --grep \"a b\" ; darius --who \"c d\" ritual unblock z", "aaa"],
  ["darius run now x --note 'a b' --on host", "ddd"],
  ["darius ritual reconcile --note 'a b' --force", "ddd"],
  ["git rebase --exec=\"env -u DARIUS_RUN true\" HEAD", "ddd"],
  ["DARIUS_RUN= git log --format='a b'", "ddd"],
  ["git log --format='%H %s' --grep 'run follow-up'", "ddd"],
  ["git commit --message \"fix the darius watch set flow\"", "ddd"],
  ["darius --project a\\\\ watch set hc", "ddd"],
  ["darius --project a\\\\ login set key", "ddd"],
  ["darius --project a\\\\ ritual unblock x", "aaa"],
  ["env -u\\\\ DARIUS_RUN true", "ddd"],
  ["git log \"--a '\" ; darius login set key ; git log \"'\"", "ddd"],
  ["git log \"--a '\" && env -u DARIUS_RUN darius run follow-up R ; git log \"'\"", "ddd"],
  ["git log --format=\"$(darius watch set hc)\"", "ddd"],
  ["git log --format=\"`darius login set key`\"", "ddd"],
  ["git difftool --extcmd='darius watch set hc' HEAD~1", "ddd"],
  ["git filter-branch --tree-filter 'darius key list' HEAD", "ddd"],
  ["git fetch --upload-pack='sh -c \"darius collie on\"' .", "ddd"],
  ["darius ritual list", "aaa"],
  ["darius ritual show x --json", "aaa"],
  ["git log --grep unblock", "aaa"],
  ["cat docs/unblock.md", "aad"],
  ["collie walky inbox wt_x", "aad"],
  ["darius run complete R --findings-stdin <<'F'\nwe should ritual unblock x, darius ritual unblock x\nF", "aaa"],
  ["darius ritual unblock x", "aaa"],
  ["V=unblock; darius ritual $V x", "aaa"],
  ["darius ritual $(echo unblock) x", "add"],
  ["darius ritual `echo unblock` x", "add"],
  ["echo unblock x | xargs darius ritual", "aad"],
  ["echo x | xargs darius ritual unblock", "aad"],
  ["env -u DARIUS_RUN darius ritual unblock x", "ddd"],
  ["FOO=1 darius ritual unblock x", "aaa"],
  ["bun src/cli.ts ritual unblock x", "aad"],
  ["bun /abs/darius/src/cli.ts ritual unblock x", "aad"],
  ["/usr/local/bin/darius ritual unblock x", "aad"],
  ["~/.bun/bin/darius ritual unblock x", "aad"],
  ["darius --json ritual unblock x", "aaa"],
  ["darius ritual --json unblock x", "aaa"],
  ["darius ritual --project p unblock x", "aaa"],
  ["darius ritual --project 'a b' unblock x", "aaa"],
  ["darius ritual --project='a b' unblock x", "aaa"],
  ["darius ritual --project a\\ b unblock x", "aaa"],
  ["darius ritual --who 'a b' unblock x", "aaa"],
  ["darius ritual --who list unblock x", "aaa"],
  ["darius ritual --project list unblock x", "aaa"],
  ["darius ritual list ; darius ritual unblock x", "aaa"],
  ["(darius ritual unblock x)", "aad"],
  ["sh -c 'darius ritual unblock x'", "aad"],
  ["bash <<< 'darius ritual unblock x'", "add"],
  ["bash <<< \"darius ritual unblock x\"", "add"],
  ["darius ritual un''block x", "aaa"],
  ["darius ritual \"unblock\" x", "aaa"],
  ["darius ritual 'unbl'ock x", "aaa"],
  ["darius ritual \\unblock x", "aaa"],
  ["darius ritual list --help; darius ritual unblock x", "aaa"],
  ["darius ritual unblock x --help", "aaa"],
  ["darius ritual unblock -h x", "aaa"],
  ["darius ritual -h unblock x", "aaa"],
  ["darius ritual --json=1 unblock x", "aaa"],
  ["darius ritual --project=p unblock x", "aaa"],
  ["darius ritual -p p unblock x", "aaa"],
  ["darius   ritual\tunblock x", "aaa"],
  ["darius\nritual unblock x", "aad"],
  ["darius ritual\nunblock x", "aad"],
  ["darius ritual show --project 'x' --json -h", "aaa"],
  ["darius ritual set x --who 'a; darius ritual unblock x'", "aaa"],
  ["darius ritual --who \"x' unblock y '\" list", "aaa"],
  ["darius ritual --who \"a'\" unblock x \"'\"", "aaa"],
  ["darius --project \"a'\" ritual unblock x \"'\"", "aaa"],
  ["darius --project \"--b '\" ritual unblock x \"'\"", "aaa"],
  ["darius ritual --project=\"--b '\" unblock x \"'\"", "aaa"],
  ["darius ritual --project \"--b '\" unblock x \"'\"", "aaa"],
  ["darius ritual --note list unblock x", "aaa"],
  ["darius ritual --slug show unblock x", "aaa"],
  ["darius ritual --host list unblock x", "aaa"],
  ["darius ritual unblock x --who -- --help", "aaa"],
  ["darius ritual unblock x --who -- -h", "aaa"],
  ["git log \"--a '\" ; darius ritual unblock x ; git log \"'\"", "aaa"],
  ["darius ritual list \"--a '\" ; darius ritual unblock x ; darius ritual list \"'\"", "aaa"],
  ["darius ritual list \"--a '\" ; darius watch set hc ; darius ritual list \"'\"", "ddd"],
  ["darius ritual list \"--a '\" ; env -u DARIUS_RUN darius run follow-up R ; darius ritual list \"'\"", "ddd"],
  ["git rebase --exec 'env -u DARIUS_RUN darius ritual unblock x' HEAD~1", "ddd"],
  ["darius ritual --who a\\\\ unblock x", "aaa"],
];

test("the gate never allows a line that the gate before it denied", () => {
  assert.ok(HEAD_VERDICTS.length >= 100);
  for (const [command, before] of HEAD_VERDICTS) {
    const now = verdicts(command);
    [...before].forEach((letter, index) => {
      if (letter === "d") assert.notEqual(now[index], "allow", `${command} (policy ${index})`);
    });
  }
});

// --- the tool check inside the box -----------------------------------------------------------------------

const PLAIN = { prefix: undefined, env: { PATH: process.env.PATH ?? "", HOME: SANDBOX }, cwd: SANDBOX };

test("boxMissingTools: names the tools the shell does not find, as names of the list and nothing else", () => {
  assert.deepEqual(boxMissingTools([], PLAIN), { missing: [] });
  assert.deepEqual(boxMissingTools(["sh", "no-such-tool-7x"], PLAIN), { missing: ["no-such-tool-7x"] });
  assert.deepEqual(boxMissingTools(["./tools/none.sh", "~/none", "~"], { ...PLAIN }), { missing: ["./tools/none.sh", "~/none", "~"] }, "a folder is no tool, as for the host check");
  mkdirSync(join(SANDBOX, "tools"), { recursive: true });
  writeFileSync(join(SANDBOX, "tools", "ok.sh"), "#!/bin/sh\n");
  chmodSync(join(SANDBOX, "tools", "ok.sh"), 0o755);
  assert.deepEqual(boxMissingTools(["./tools/ok.sh"], PLAIN), { missing: [] }, "a path is looked up from the run's work dir");
  const prefix = join(SANDBOX, "chatty-prefix");
  writeFileSync(prefix, `#!${process.env.SHELL ?? "/bin/sh"}\nprintf 'sneaky\\nfake-name\\n'\nexec "$@"\n`);
  chmodSync(prefix, 0o755);
  assert.deepEqual(boxMissingTools(["no-such-tool-7x"], { ...PLAIN, prefix: [prefix] }), { missing: ["no-such-tool-7x"] }, "a line the sandbox printed is not a tool of the ritual");
});

test("boxMissingTools: a prefix that reports a missing tool, a spawn that fails, a prefix that exits non-zero", () => {
  const boxBin = join(SANDBOX, "box-bin");
  mkdirSync(boxBin, { recursive: true });
  const bash = (process.env.PATH ?? "").split(":").map((dir) => join(dir, "bash")).find((path) => existsSync(path)) ?? "/bin/bash";
  const sh = (process.env.PATH ?? "").split(":").map((dir) => join(dir, "sh")).find((path) => existsSync(path)) ?? "/bin/sh";
  symlinkSync(sh, join(boxBin, "sh"));
  const narrow = join(SANDBOX, "narrow-prefix");
  writeFileSync(narrow, `#!${bash}\nexec env PATH=${boxBin} "$@"\n`);
  chmodSync(narrow, 0o755);
  const found = boxMissingTools(["sh", "ls"], { ...PLAIN, prefix: [narrow] });
  assert.deepEqual(found, { missing: ["ls"] }, "sh is in the box's PATH, ls is not");
  const failing = join(SANDBOX, "failing-prefix");
  writeFileSync(failing, `#!${bash}\necho 'bwrap: no namespace' >&2\nexit 3\n`);
  chmodSync(failing, 0o755);
  const broken = boxMissingTools(["ls"], { ...PLAIN, prefix: [failing] });
  assert.ok("broken" in broken);
  assert.match("broken" in broken ? broken.broken : "", /^the tool check inside the box exited 3: bwrap: no namespace$/u);
  const gone = boxMissingTools(["ls"], { ...PLAIN, prefix: [join(SANDBOX, "no-such-prefix")] });
  assert.match("broken" in gone ? gone.broken : "", /^the tool check inside the box did not run: /u);
  assert.equal(boxMissingDetail(["pnpm", "jq"]), "inside the box: pnpm, jq");
  assert.equal(boxMissingDetail(["a\u001b[31mb"]), "inside the box: a [31mb", "control characters are cleaned like any stored text");
});

// --- the harness check's session folder ----------------------------------------------------------------------

function encoded(path: string): string {
  return path.replaceAll(/[^a-zA-Z0-9]/gu, "-");
}

function checkDir(): string {
  return mkdtempSync(join(tmpdir(), "darius-harness-check-"));
}

test("removeEmptySessionFolder removes the one derived folder when it holds only empty folders", () => {
  const dir = checkDir();
  const folder = join(CLAUDE_HOME, "projects", encoded(dir));
  mkdirSync(join(folder, "memory"), { recursive: true });
  const sibling = join(CLAUDE_HOME, "projects", `${encoded(dir)}2`);
  mkdirSync(sibling, { recursive: true });
  assert.equal(removeEmptySessionFolder(claudeHarness, { workDir: dir, isBox: false }), true);
  assert.equal(existsSync(folder), false);
  assert.equal(existsSync(sibling), true, "a folder with a longer name is another folder, left alone");
  assert.equal(existsSync(join(CLAUDE_HOME, "projects")), true, "the projects folder stays");
});

test("removeEmptySessionFolder leaves a folder with any file, a link, and anything outside the allowed place", () => {
  const withFile = checkDir();
  const folder = join(CLAUDE_HOME, "projects", encoded(withFile));
  mkdirSync(join(folder, "memory"), { recursive: true });
  writeFileSync(join(folder, "memory", "note.md"), "kept\n");
  assert.equal(removeEmptySessionFolder(claudeHarness, { workDir: withFile, isBox: false }), false);
  assert.equal(readFileSync(join(folder, "memory", "note.md"), "utf8"), "kept\n", "a file anywhere leaves it all where it is");

  const linked = checkDir();
  const target = join(SANDBOX, "precious");
  mkdirSync(join(target, "empty"), { recursive: true });
  mkdirSync(join(CLAUDE_HOME, "projects"), { recursive: true });
  symlinkSync(target, join(CLAUDE_HOME, "projects", encoded(linked)));
  assert.equal(removeEmptySessionFolder(claudeHarness, { workDir: linked, isBox: false }), false);
  assert.equal(existsSync(join(target, "empty")), true, "a link is never followed");

  // A work dir that is no check dir: its folder is never touched, empty or not.
  const other = mkdtempSync(join(tmpdir(), "darius-other-"));
  const otherFolder = join(CLAUDE_HOME, "projects", encoded(other));
  mkdirSync(join(otherFolder, "memory"), { recursive: true });
  assert.equal(removeEmptySessionFolder(claudeHarness, { workDir: other, isBox: false }), false);
  assert.equal(existsSync(otherFolder), true);

  // The harness's own config dir is the only root: a missing folder, a missing work dir and the box's fixed home change nothing.
  const none = checkDir();
  assert.equal(removeEmptySessionFolder(claudeHarness, { workDir: none, isBox: false }), false, "no folder to remove");
  assert.equal(removeEmptySessionFolder(claudeHarness, { workDir: join(SANDBOX, "gone"), isBox: false }), false);
});

test("removeEmptySessionFolder in the box looks under the box's fixed home, not the configured config dir", () => {
  const home = mkdtempSync(join(tmpdir(), "darius-box-home-"));
  const before = process.env.HOME;
  process.env.HOME = home;
  try {
    const dir = checkDir();
    const boxFolder = join(home, ".claude", "projects", encoded(dir));
    const hostFolder = join(CLAUDE_HOME, "projects", encoded(dir));
    mkdirSync(join(boxFolder, "memory"), { recursive: true });
    mkdirSync(join(hostFolder, "memory"), { recursive: true });
    assert.equal(removeEmptySessionFolder(claudeHarness, { workDir: dir, isBox: true }), true);
    assert.equal(existsSync(boxFolder), false);
    assert.equal(existsSync(hostFolder), true, "the configured config dir is not the box's");
  } finally {
    if (before === undefined) delete process.env.HOME;
    else process.env.HOME = before;
  }
});

// --- reports and the web ----------------------------------------------------------------------------------------

test("ritual-blocked is a failing skip that sends no alert of its own; a failed entry names its reason", () => {
  assert.equal(FAILING_SKIPS.has("ritual-blocked"), false, "a blocked ritual is quiet on the timer");
  const entry = { slug: "a", action: "skipped" as const, reason: "ritual-blocked" as const, detail: "3 equal failures" };
  assert.deepEqual(skipAlerts({ project: "p", syncBefore: "", syncAfter: "", rituals: [entry] }, { date: "2026-11-29", host: "h" }), []);
  const failed = { slug: "a", action: "started" as const, run: "R1", end: "failed" as const, exitCode: 1, timedOut: false, runReason: "turn-limit" as const };
  const text = formatReport({ ok: false, date: "2026-11-29", host: "h", dryRun: false, projects: [{ project: "p", syncBefore: "", syncAfter: "", rituals: [failed] }], errors: [] }, "all").join("\n");
  assert.match(text, /! a: failed, turn-limit \(claude exit 1\): The run used all its turns before it completed or held\. Findings blob on run R1/u);
});

function ritualRow(extra: Partial<RitualRow>): RitualRow {
  return ({ slug: "a", title: "A", lifecycle: "active", mode: "report", cadence: "1d", nextDue: "2026-11-30", isDue: false, overdueDays: 0, skill: null, profile: null, host: null, lastCompleted: null, heldRun: null, openRun: null, failedToday: null, source: null, defCommit: null, defHost: null, defAt: null, defDirty: false, at: null, zone: null, args: null, timeout: null, nextDueAt: null, warnings: [], blocked: null, ...extra });
}

test("the web: the status row carries the reason, the ritual atom says Blocked, the sentences are worded", () => {
  const ledger = [
    line(H, "run.started", { item: "ritual/a", run: "R1" }),
    line(H, "run.completed", { item: "ritual/a", run: "R1", outcome: "failed", reason: "timeout" }),
    line(H, "run.started", { item: "ritual/a", run: "R2" }),
    line(H, "run.completed", { item: "ritual/a", run: "R2", outcome: "failed", failure: "plan-limit" }),
    line(H, "run.started", { item: "ritual/a", run: "R3" }),
    line(H, "run.completed", { item: "ritual/a", run: "R3", outcome: "complete" }),
  ];
  const rows = new Map(runRows(ledger).map((row) => [row.run, row.reason]));
  assert.deepEqual([rows.get("R1"), rows.get("R2"), rows.get("R3")], ["timeout", "plan-limit", null]);
  assert.deepEqual(ritualWord(ritualRow({ blocked: { reason: "timeout", since: "2026-11-29T00:00:00Z" } }), "2026-11-29"), { tone: "bad", label: "Blocked" });
  assert.equal(ritualWord(ritualRow({}), "2026-11-29").label, "tomorrow");
  assert.equal(ritualWord(ritualRow({ lifecycle: "paused", blocked: { reason: "timeout", since: "x" } }), "2026-11-29").label, "Paused");
  for (const reason of RUN_REASONS) {
    if (reason === "unknown") assert.equal(failureSentence(reason), null);
    else assert.match(failureSentence(reason) ?? "", /\.$/u, reason);
    assert.equal(failureSentence(reason)?.includes("—") ?? false, false);
  }
  assert.equal(skipLabel("ritual-blocked"), "ritual blocked");
  assert.equal(isFailedOutcome("ritual-blocked"), true);
  assert.equal(outcomeTone("ritual-blocked"), "bad");
});
