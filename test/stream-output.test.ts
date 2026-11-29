/**
 * The headless stream (0.151.0): src/harness/claude.ts reads Claude Code's
 * `--output-format stream-json` one line at a time, src/surface/headless.ts
 * splits stdout into lines and keeps only a tail, and src/core/run-cost.ts
 * subtracts what a resumed session had spent before. The event shapes follow
 * what Claude Code 2.1.332 printed on 2026-11-29.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LedgerLine } from "../src/core/model.ts";
import { addCost, costLine, endKind, runCost, sessionBaseline, sinceBaseline } from "../src/core/run-cost.ts";
import { claudeHarness } from "../src/harness/claude.ts";
import { launchHeadless, STDOUT_TAIL } from "../src/surface/headless.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-stream-"));

/** bash by full path. The Nix build sandbox has no /usr/bin/env for a shebang to use. */
const BASH =
  (process.env.PATH ?? "")
    .split(":")
    .map((dir) => join(dir, "bash"))
    .find((candidate) => candidate.startsWith("/") && existsSync(candidate)) ?? "/bin/bash";

function script(name: string, body: string): string {
  const path = join(SANDBOX, name);
  writeFileSync(path, `#!${BASH}\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function feed(lines: readonly string[], tail = ""): ReturnType<ReturnType<typeof claudeHarness.outputReader>["facts"]> {
  const reader = claudeHarness.outputReader();
  for (const line of lines) reader.line(line);
  return reader.facts(tail);
}

const INIT = JSON.stringify({ type: "system", subtype: "init", session_id: "s-1", tools: [] });
const result = (fields: { [key: string]: string | number | boolean }): string => JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: "s-1", ...fields });

// --- the reader -----------------------------------------------------------------------------

test("the reader: a result ends a turn, other events do not; turns are summed, cost and API time are the last figures", () => {
  const reader = claudeHarness.outputReader();
  assert.equal(reader.line(JSON.stringify({ type: "system", subtype: "hook_started" })), false);
  assert.equal(reader.line(INIT), false);
  assert.equal(reader.line(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "started" }] } })), false);
  assert.equal(reader.line(result({ num_turns: 2, duration_ms: 3364, duration_api_ms: 2520, total_cost_usd: 0.00532834, result: "started" })), true);
  assert.equal(reader.line(JSON.stringify({ type: "system", subtype: "task_notification" })), false);
  assert.equal(reader.line(JSON.stringify({ type: "rate_limit_event" })), false);
  assert.equal(reader.line(JSON.stringify({ type: "something_new", data: 1 })), false, "an unknown event type is ignored");
  assert.equal(reader.line(result({ num_turns: 1, duration_ms: 1328, duration_api_ms: 3433, total_cost_usd: 0.00575974, result: "done" })), true);
  const facts = reader.facts("");
  assert.equal(facts.results, 2);
  assert.equal(facts.turns, 3);
  assert.equal(facts.totalUsd, 0.00575974, "the last total, not the sum of both");
  assert.equal(facts.totalApiMs, 3433);
  assert.equal(facts.sessionId, "s-1");
  assert.equal(facts.result?.result, "done", "failure classification reads the last result");
  assert.equal(facts.isTurnLimit, undefined);
});

test("the reader: a turn limit in any result is kept, also when a later result says success", () => {
  const facts = feed([INIT, result({ subtype: "error_max_turns", is_error: true, num_turns: 6, total_cost_usd: 0.01 }), result({ num_turns: 1, total_cost_usd: 0.012 })]);
  assert.equal(facts.isTurnLimit, true);
  assert.equal(facts.turns, 7);
});

test("the reader: noise, a cut line and a list are no facts; no result gives no figure and the init's session id", () => {
  const facts = feed(["warning: something", '{"type":"result","total_cost_usd":0.5', "[1,2]", "", INIT], "warning: something\n");
  assert.equal(facts.results, 0);
  assert.equal(facts.result, null);
  assert.equal(facts.totalUsd, undefined);
  assert.equal(facts.turns, undefined);
  assert.equal(facts.sessionId, "s-1");
});

test("the reader: output that is one JSON object, as the json format printed it, still gives its facts", () => {
  const object = { type: "result", is_error: false, num_turns: 4, total_cost_usd: 0.02, duration_api_ms: 900, session_id: "s-2", result: "done" };
  const pretty = JSON.stringify(object, null, 2);
  const reader = claudeHarness.outputReader();
  for (const line of pretty.split("\n")) assert.equal(reader.line(line), false);
  const facts = reader.facts(`${pretty}\n`);
  assert.equal(facts.results, 1);
  assert.equal(facts.totalUsd, 0.02);
  assert.equal(facts.turns, 4);
  assert.equal(facts.sessionId, "s-2");
  const plain = feed([JSON.stringify({ is_error: false, total_cost_usd: 0.03, num_turns: 2 })], `${JSON.stringify({ is_error: false, total_cost_usd: 0.03, num_turns: 2 })}\n`);
  assert.equal(plain.results, 1, "an object without a type, as older fakes print it");
  assert.equal(plain.totalUsd, 0.03);
});

test("the adapter asks for the stream: --output-format stream-json and --verbose in the headless argv only", () => {
  const dir = mkdtempSync(join(SANDBOX, "run-"));
  const launch = claudeHarness.prepare({
    ritual: { id: "r", kind: "ritual", slug: "heartbeat", title: "Heartbeat", created: "", updated: "", tags: [], cadence: "1d", anchor: "due", policy: { mode: "report", may: [], hold: [] } },
    run: "RUN1",
    files: { dir, policy: join(dir, "policy.json"), prompt: join(dir, "policy.md") },
    profile: { harness: "claude", permissions: "skip", surface: "headless", args: [] },
    scope: "full",
    gate: ["darius", "policy-check"],
  });
  const at = launch.headless.indexOf("--output-format");
  assert.deepEqual(launch.headless.slice(at, at + 3), ["--output-format", "stream-json", "--verbose"]);
  assert.equal(launch.interactive.includes("--output-format"), false);
  assert.equal(launch.interactive.includes("--verbose"), false);
});

// --- the headless surface ---------------------------------------------------------------------

test("a 20 MB line and noise: no crash, the kept tail stays small, the facts are right", async () => {
  const bin = script(
    "big",
    [
      `printf '%s\\n' '${INIT}'`,
      "printf 'not json at all\\n'",
      `printf '{"type":"assistant","message":"'; head -c 20000000 /dev/zero | tr '\\0' 'a'; printf '"}\\n'`,
      `printf '%s\\n' '${result({ num_turns: 3, total_cost_usd: 0.07, duration_api_ms: 1234 })}'`,
      "printf 'trailing noise without newline'",
    ].join("\n"),
  );
  const reader = claudeHarness.outputReader();
  const launched = await launchHeadless({ bin, argv: [], cwd: SANDBOX, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 60_000, reader });
  assert.equal(launched.exitCode, 0, launched.stderrTail);
  assert.ok(launched.stdout.length <= STDOUT_TAIL, `the tail is ${String(launched.stdout.length)} characters`);
  assert.match(launched.stdout, /\[\d+ characters cut\]a+"\}\n/u, "the long line's end is in the tail, marked as cut");
  assert.match(launched.stdout, /trailing noise without newline\n$/u);
  const facts = reader.facts(launched.stdout);
  assert.equal(facts.results, 1);
  assert.equal(facts.totalUsd, 0.07);
  assert.equal(facts.turns, 3);
  assert.equal(facts.sessionId, "s-1");
});

test("the session end: a turn that ends after the run ended starts the grace, then the group is stopped with SIGTERM", async () => {
  const bin = script("linger", [`trap 'exit 143' TERM`, `printf '%s\\n' '${result({ num_turns: 1, total_cost_usd: 0.01 })}'`, "sleep 30 & wait $!", "exit 0"].join("\n"));
  const reader = claudeHarness.outputReader();
  const started = Date.now();
  const launched = await launchHeadless({
    bin,
    argv: [],
    cwd: SANDBOX,
    env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000,
    reader,
    sessionEnd: { phase: () => "closed", graceMs: 200, waitMs: 60_000, checkMs: 50 },
  });
  assert.ok(Date.now() - started < 10_000);
  assert.equal(launched.stopped, "after-run-end");
  assert.equal(launched.isPartial, undefined);
  assert.equal(launched.timedOut, false);
  assert.equal(launched.exitCode, 143);
  assert.equal(reader.facts(launched.stdout).totalUsd, 0.01);
});

test("the session end: no turn end after the run ended stops the group after the wait, as partial; an open run is never stopped this way", async () => {
  const bin = script("busy", [`trap 'exit 143' TERM`, `printf '%s\\n' '${result({ num_turns: 1, total_cost_usd: 0.01 })}'`, "sleep 30 & wait $!", "exit 0"].join("\n"));
  let phase: "running" | "closed" = "running";
  const plan = {
    bin,
    argv: [],
    cwd: SANDBOX,
    env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000,
    reader: claudeHarness.outputReader(),
    sessionEnd: { phase: () => phase, graceMs: 100, waitMs: 300, checkMs: 50 },
  };
  setTimeout(() => {
    phase = "closed";
  }, 400).unref();
  const late = await launchHeadless(plan);
  assert.equal(late.stopped, "after-run-end");
  assert.equal(late.isPartial, true, "the result came before the run ended, so a turn may have been in flight");

  phase = "running";
  const open = await launchHeadless({ ...plan, timeoutMs: 800, sessionEnd: { ...plan.sessionEnd, phase: () => "running" } });
  assert.equal(open.stopped, undefined);
  assert.equal(open.timedOut, true, "the run timeout stops it, as before");
});

// --- the cost rules ------------------------------------------------------------------------

function costLineOf(fields: { [key: string]: string | number }): LedgerLine {
  return { id: "x", at: new Date().toISOString(), host: "h", who: "w", type: "run.cost", run: "R", ...fields };
}

test("the baseline of a resumed session: the latest clean line of that session, not the largest", () => {
  const lines = [
    costLineOf({ cost_usd: 0.01, session_total_usd: 0.01, session_api_ms: 1000, session_id: "s-1", ended: "clean" }),
    costLineOf({ cost_usd: 0.015, session_total_usd: 0.025, session_api_ms: 2500, session_id: "s-1", ended: "killed" }),
    costLineOf({ cost_usd: 0.5, session_total_usd: 0.5, session_id: "s-other", ended: "clean" }),
    { ...costLineOf({ cost_usd: 9, session_total_usd: 9, session_id: "s-1" }), run: "OTHER" },
  ];
  const baseline = sessionBaseline(lines, { run: "R", sessionId: "s-1", isResumed: true });
  assert.deepEqual(baseline, { usd: 0.01, apiMs: 1000 }, "the killed process saved nothing (measured, 2.1.332)");
  assert.equal(sinceBaseline(0.018, baseline.usd), 0.008, "clean 0.010, killed 0.025, then a resume at 0.018 cost 0.008");
  assert.deepEqual(sessionBaseline(lines, { run: "R", sessionId: "s-1", isResumed: false }), { usd: 0, apiMs: 0 }, "a fresh session starts at 0");
  assert.deepEqual(sessionBaseline(lines, { run: "R", sessionId: "s-new", isResumed: true }), { usd: 0, apiMs: 0 }, "another session id starts at 0");
});

test("the baseline: a killed line alone gives 0, a total below the baseline is recorded as it is", () => {
  const killed = [costLineOf({ cost_usd: 0.005, session_total_usd: 0.005, session_id: "s-1", ended: "killed" })];
  const baseline = sessionBaseline(killed, { run: "R", sessionId: "s-1", isResumed: true });
  assert.deepEqual(baseline, { usd: 0, apiMs: 0 });
  assert.equal(sinceBaseline(0.0005, baseline.usd), 0.0005);
  assert.equal(sinceBaseline(0.004, 0.01), 0.004, "the counter started again: the total itself, never 0");
});

test("the baseline: an older line without ended counts as clean; without the raw figure its cost_usd counts, and the API time is unknown", () => {
  const older = [costLineOf({ cost_usd: 0.01, cost_source: "notional", login: "plan" })];
  const baseline = sessionBaseline(older, { run: "R", sessionId: "s-1", isResumed: true });
  assert.deepEqual(baseline, { usd: 0.01, apiMs: undefined });
  assert.equal(sinceBaseline(0.025, baseline.usd), 0.015);
  assert.deepEqual(sessionBaseline(older, { run: "R", sessionId: "s-1", isResumed: false }), { usd: 0, apiMs: 0 });
  const changed = [...older, { ...costLineOf({}), type: "run.resumed", fresh: true }];
  assert.deepEqual(sessionBaseline(changed, { run: "R", sessionId: "s-1", isResumed: true }), { usd: 0, apiMs: 0 }, "a fresh session after the older line: that line is of another session");
  const same = [...older, { ...costLineOf({}), type: "run.resumed", session_id: "s-1" }];
  assert.equal(sessionBaseline(same, { run: "R", sessionId: "s-1", isResumed: true }).usd, 0.01, "a resume of the same session keeps it");
});

test("how a process ended: a clean exit saves the session's total, a signal, 137 or a spawn error does not", () => {
  assert.equal(endKind({ exitCode: 0, signal: null }), "clean");
  assert.equal(endKind({ exitCode: 143, signal: null }), "clean");
  assert.equal(endKind({ exitCode: 1, signal: null }), "clean");
  assert.equal(endKind({ exitCode: 137, signal: null }), "killed");
  assert.equal(endKind({ exitCode: null, signal: "SIGTERM" }), "killed");
  assert.equal(endKind({ exitCode: null, signal: null, spawnError: "ENOENT" }), "killed");
});

test("a partial figure: the line says partial, the run's cost still counts it and keeps billed or notional by the login", () => {
  const line = costLine("R", "ritual/x", { login: "key", provider: "anthropic", key: "abc", costUsd: 0.002, isPartial: true, stopped: "after-run-end" });
  assert.equal(line.cost_source, "partial");
  assert.equal(line.stopped, "after-run-end");
  const none = costLine("R", undefined, { login: "plan", provider: "anthropic", isPartial: true });
  assert.equal(none.cost_source, "none", "no figure at all stays none");
  const cost = runCost([costLineOf({ cost_usd: 0.01, cost_source: "harness", login: "key" }), costLineOf({ cost_usd: 0.002, cost_source: "partial", login: "key" })]);
  assert.ok(Math.abs((cost.cost?.usd ?? 0) - 0.012) < 1e-9);
  assert.equal(cost.cost?.source, "harness");
  assert.equal(cost.isPartial, true);
  assert.equal(addCost({ cost: null, login: null, key: null }, costLineOf({ cost_usd: 0.01, cost_source: "notional", login: "plan" })).isPartial, undefined);
});

// --- the stop, behind a sandbox prefix (0.151.0) -----------------------------------------------

/**
 * A fake sandbox: it runs the harness as its child and passes its exit code on. Without a trap,
 * a SIGTERM to it ends it at once, as a group SIGTERM ends bwrap.
 */
const FAKE_WRAP = script("fake-bwrap", ['"$@" &', "wait $!", "exit $?"].join("\n"));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A harness that answers SIGTERM by noting it in `mark`, prints a result, then works on. */
function cleanHarness(name: string, mark: string): string {
  return script(name, [`trap 'printf term > ${mark}; exit 143' TERM`, `printf '%s\\n' '${result({ num_turns: 1, total_cost_usd: 0.01 })}'`, "sleep 30 & wait $!", "exit 0"].join("\n"));
}

test("the stop behind a sandbox prefix: the harness gets SIGTERM first, cleans up, and the launch ends with code 143 and no signal", async () => {
  const mark = join(SANDBOX, "wrapped-term");
  const bin = cleanHarness("wrapped", mark);
  const launched = await launchHeadless({
    bin,
    argv: [],
    cwd: SANDBOX,
    env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000,
    sandbox: [FAKE_WRAP],
    reader: claudeHarness.outputReader(),
    sessionEnd: { phase: () => "closed", graceMs: 100, waitMs: 60_000, checkMs: 50 },
  });
  assert.equal(launched.stopped, "after-run-end");
  assert.equal(launched.exitCode, 143, JSON.stringify(launched));
  assert.equal(launched.signal, null, "the wrapper did not die of a group signal first");
  assert.equal(existsSync(mark), true, "the harness had its SIGTERM and its cleanup");
});

test("the timeout stop behind a sandbox prefix works the same way", async () => {
  const mark = join(SANDBOX, "timeout-term");
  const bin = cleanHarness("timed", mark);
  const launched = await launchHeadless({ bin, argv: [], cwd: SANDBOX, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 800, sandbox: [FAKE_WRAP], reader: claudeHarness.outputReader() });
  assert.equal(launched.timedOut, true);
  assert.equal(launched.exitCode, 143, JSON.stringify(launched));
  assert.equal(launched.signal, null);
  assert.equal(existsSync(mark), true);
});

test("a background command in its own session that the harness leaves behind is killed at the end of the stop", async () => {
  const pidFile = join(SANDBOX, "setsid.pid");
  const bin = script(
    "leaver",
    [`setsid sleep 300 & printf '%s' "$!" > ${pidFile}`, `trap 'exit 143' TERM`, `printf '%s\\n' '${result({ num_turns: 1, total_cost_usd: 0.01 })}'`, "sleep 30 & wait $!", "exit 0"].join("\n"),
  );
  const launched = await launchHeadless({
    bin,
    argv: [],
    cwd: SANDBOX,
    env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000,
    reader: claudeHarness.outputReader(),
    sessionEnd: { phase: () => "closed", graceMs: 100, waitMs: 60_000, checkMs: 50 },
  });
  assert.equal(launched.stopped, "after-run-end");
  const pid = Number(readFileSync(pidFile, "utf8"));
  assert.ok(pid > 0);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(alive(pid), false, `setsid sleep 300 (pid ${String(pid)}) is gone`);
});

test("stdout that ends without a newline on a result line: the launch returns, and no signal is sent after it", async () => {
  const bin = script("nonl", [`printf '%s' '${result({ num_turns: 1, total_cost_usd: 0.01 })}'`, "exit 0"].join("\n"));
  const reader = claudeHarness.outputReader();
  const launched = await launchHeadless({
    bin,
    argv: [],
    cwd: SANDBOX,
    env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000,
    reader,
    sessionEnd: { phase: () => "closed", graceMs: 150, waitMs: 60_000, checkMs: 50 },
  });
  assert.equal(launched.exitCode, 0);
  assert.equal(launched.stopped, undefined);
  assert.equal(reader.facts(launched.stdout).results, 1, "the last line was read");
  const sent: string[] = [];
  const kill = process.kill.bind(process);
  process.kill = (pid: number, signal?: string | number): true => {
    sent.push(`${String(pid)} ${String(signal)}`);
    return kill(pid, signal);
  };
  try {
    await new Promise((resolve) => setTimeout(resolve, 500));
  } finally {
    process.kill = kill;
  }
  assert.deepEqual(sent, [], "no timer of the launch fired after it returned");
});

// --- a result line over the cap (0.151.0) -------------------------------------------------------

/** A result line as Claude Code 2.1.332 writes it: `duration_api_ms` first, `type` after the result text. */
function bigResult(chars: number, cost: number): string {
  return `printf '{"duration_api_ms":1500,"num_turns":2,"result":"'; head -c ${String(chars)} /dev/zero | tr '\\0' 'r'; printf '","session_id":"s-1","total_cost_usd":${String(cost)},"type":"result","subtype":"success","is_error":false}\\n'`;
}

test("a result line of 1.1 MB after a small one is read: the facts are those of the big one", async () => {
  const bin = script("bigres", [`printf '%s\\n' '${result({ num_turns: 1, total_cost_usd: 0.01 })}'`, bigResult(1_150_000, 0.09)].join("\n"));
  const reader = claudeHarness.outputReader();
  const launched = await launchHeadless({ bin, argv: [], cwd: SANDBOX, env: { PATH: process.env.PATH ?? "" }, timeoutMs: 60_000, reader });
  assert.equal(launched.exitCode, 0);
  const facts = reader.facts(launched.stdout);
  assert.equal(facts.results, 2);
  assert.equal(facts.totalUsd, 0.09);
  assert.equal(facts.turns, 3);
  assert.equal(facts.isMissed, undefined);
});

test("a result line of 33 MB is a turn end that darius could not read: the cost is partial, and memory stays bounded", async () => {
  const bin = script("hugeres", [`trap 'exit 143' TERM`, bigResult(33 * 1_048_576, 0.5), "sleep 30 & wait $!", "exit 0"].join("\n"));
  const reader = claudeHarness.outputReader();
  const launched = await launchHeadless({
    bin,
    argv: [],
    cwd: SANDBOX,
    env: { PATH: process.env.PATH ?? "" },
    timeoutMs: 60_000,
    reader,
    sessionEnd: { phase: () => "closed", graceMs: 100, waitMs: 60_000, checkMs: 50 },
  });
  assert.equal(launched.stopped, "after-run-end");
  assert.equal(launched.isPartial, undefined, "the turn end counted, so the grace rule stopped it, not the wait rule");
  assert.ok(launched.stdout.length <= STDOUT_TAIL);
  const facts = reader.facts(launched.stdout);
  assert.equal(facts.isMissed, true);
  assert.equal(facts.results, 0);
  assert.equal(facts.totalUsd, undefined);
});
