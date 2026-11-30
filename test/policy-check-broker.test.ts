/**
 * A gate hold inside the box (0.154.1): the store is read-only there, so
 * `darius policy-check` sends the hold to the box broker as
 * `run hold <run> --question=<reason>` instead of writing the ledger itself.
 * A fake broker listens on a socket the client finds through
 * DARIUS_BOX_BROKER; the hook runs in process. Everything is a throwaway
 * store. The real box is proved in test/box-real.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseArgs } from "../src/cli/args.ts";
import { policyCheckCommand } from "../src/cli/policy-check.ts";
import { checkBrokerArgv, type BrokerReply, type BrokerRequest } from "../src/core/box-broker.ts";
import { appendLine, readLedger } from "../src/core/ledger.ts";
import { openProject } from "../src/core/store.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-pc-broker-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");

const HELD_TEXT = /The run is now held for an operator/u;
const PUSH = JSON.stringify({ session_id: "sess-1", hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push origin main" } });

let runs = 0;

interface RunningRun {
  run: string;
  policyFile: string;
}

/** A running run with a policy that holds `git push`. */
function runningRun(project: string): RunningRun {
  runs += 1;
  const run = `01PCBROKER${String(runs)}`;
  appendLine(openProject(project, { create: true }), { who: "timer", type: "run.started", item: "ritual/daily", run });
  const policyFile = join(SANDBOX, `${run}-policy.json`);
  writeFileSync(policyFile, JSON.stringify({ v: 1, project, ritual: "daily", run, mode: "act", may: [], hold: ["\\bgit\\s+push\\b"] }));
  return { run, policyFile };
}

function heldLines(project: string, run: string): number {
  return readLedger(openProject(project)).filter((line) => line.run === run && line.type === "run.held").length;
}

/** A fake broker: `answer` sees each request and gives the reply, or null to close the socket with no reply. */
async function fakeBroker(answer: (request: BrokerRequest) => BrokerReply | null): Promise<{ socket: string; requests: BrokerRequest[]; server: Server }> {
  runs += 1;
  const socket = join(SANDBOX, `fake${String(runs)}.sock`);
  const requests: BrokerRequest[] = [];
  const server = createServer((conn: Socket) => {
    let text = "";
    conn.setEncoding("utf8");
    conn.on("data", (chunk: string) => {
      text += chunk;
      if (!text.includes("\n")) return;
      const request: BrokerRequest = JSON.parse(text.slice(0, text.indexOf("\n")));
      requests.push(request);
      const reply = answer(request);
      conn.end(reply === null ? "" : `${JSON.stringify(reply)}\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  return { socket, requests, server };
}

async function hook(policyFile: string, socket: string | undefined, stdin = PUSH): Promise<{ code: number; stdout: string; stderr: string }> {
  const before = process.env.DARIUS_BOX_BROKER;
  if (socket === undefined) delete process.env.DARIUS_BOX_BROKER;
  else process.env.DARIUS_BOX_BROKER = socket;
  const args = parseArgs(["--policy", policyFile]);
  args.stdin = stdin;
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...parts: string[]) => out.push(parts.join(" "));
  console.error = (...parts: string[]) => err.push(parts.join(" "));
  try {
    const code = await policyCheckCommand.run(args);
    return { code, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    console.log = log;
    console.error = error;
    if (before === undefined) delete process.env.DARIUS_BOX_BROKER;
    else process.env.DARIUS_BOX_BROKER = before;
  }
}

function reasonOf(stdout: string): string {
  return JSON.parse(stdout).hookSpecificOutput.permissionDecisionReason;
}

test("in the box a hold goes through the broker as the run's own run hold, and the hook writes nothing itself", async () => {
  const project = "pcb-hold";
  const { run, policyFile } = runningRun(project);
  // The fake answers as the real broker does, but writes nothing: a run.held line could only come from the hook.
  const fake = await fakeBroker(() => ({ exit: 0, stdout: `✓ held run ${run} with 1 question(s)\n`, stderr: "" }));
  try {
    const result = await hook(policyFile, fake.socket);
    assert.equal(result.code, 2);
    assert.match(reasonOf(result.stdout), /hold pattern \/\\bgit\\s\+push\\b\/: git push origin main\. The run is now held for an operator/u);
    assert.equal(fake.requests.length, 1);
    const argv = fake.requests[0]?.argv ?? [];
    assert.deepEqual(argv.slice(0, 3), ["run", "hold", run]);
    assert.match(argv[3] ?? "", /^--question=the command matches the hold pattern/u);
    assert.equal(argv.length, 4);
    assert.equal(fake.requests[0]?.stdin, undefined);
    // The real broker passes this argv for this run and project.
    assert.ok(!("refused" in checkBrokerArgv(argv, run, project)), "the broker's own check passes the request");
    assert.equal(heldLines(project, run), 0, "the hook did not write the ledger itself");
  } finally {
    fake.server.close();
  }
});

test("a reason that starts with - or holds newlines and quotes passes the broker's check as one question", () => {
  const run = "01RUN";
  const reason = '--who x\n"quoted" \'too\'';
  const checked = checkBrokerArgv(["run", "hold", run, `--question=${reason}`], run, "acme");
  assert.deepEqual(checked, { argv: ["run", "hold", run, `--question=${reason}`], stdin: false });
});

test("in the box: the broker refuses and the run is held by now, so the deny says held", async () => {
  const project = "pcb-busy";
  const { run, policyFile } = runningRun(project);
  // A parallel call won: its hold is in the ledger, and the broker refuses this one as busy.
  const fake = await fakeBroker(() => {
    appendLine(openProject(project), { who: `claude:${run}`, type: "run.held", item: "ritual/daily", run, questions: ["first"] });
    return { exit: 1, stdout: "", stderr: "darius: box broker: another request is running; try again when it is done\n" };
  });
  try {
    const result = await hook(policyFile, fake.socket);
    assert.equal(result.code, 2);
    assert.match(reasonOf(result.stdout), HELD_TEXT);
    assert.equal(heldLines(project, run), 1);
  } finally {
    fake.server.close();
  }
});

test("in the box: a run already held is not sent to the broker again, and the deny says held", async () => {
  const project = "pcb-held";
  const { run, policyFile } = runningRun(project);
  appendLine(openProject(project), { who: `claude:${run}`, type: "run.held", item: "ritual/daily", run, questions: ["first"] });
  const fake = await fakeBroker(() => ({ exit: 2, stdout: "", stderr: "x\n" }));
  try {
    const result = await hook(policyFile, fake.socket, JSON.stringify({ session_id: "sess-1", tool_name: "Bash", tool_input: { command: "date" } }));
    assert.equal(result.code, 2);
    assert.match(reasonOf(result.stdout), /is held; stop now/u);
    assert.match(reasonOf(result.stdout), HELD_TEXT);
    assert.equal(fake.requests.length, 0);
  } finally {
    fake.server.close();
  }
});

test("in the box: a broker that fails or refuses while the run is not held gives a deny that does not say held", async () => {
  const replies: (BrokerReply | null)[] = [null, { exit: 2, stdout: "", stderr: "darius: box broker: run hold: --who is not allowed through the box broker\n" }, { exit: 1, stdout: "", stderr: "" }];
  for (const [index, reply] of replies.entries()) {
    const project = `pcb-fail-${String(index)}`;
    const { run, policyFile } = runningRun(project);
    const fake = await fakeBroker(() => reply);
    try {
      const result = await hook(policyFile, fake.socket);
      assert.equal(result.code, 2);
      const text = reasonOf(result.stdout);
      assert.doesNotMatch(text, HELD_TEXT, `reply ${String(index)}`);
      assert.match(text, /hold pattern .*darius could not record the hold for an operator \(.+\), so the call is denied\. Do not retry it/u);
      assert.match(result.stderr, /the hold could not be recorded/u);
      assert.equal(heldLines(project, run), 0);
    } finally {
      fake.server.close();
    }
  }
});

test("outside the box nothing changes: the hook writes run.held itself", async () => {
  const project = "pcb-host";
  const { run, policyFile } = runningRun(project);
  const result = await hook(policyFile, join(SANDBOX, "no-such.sock"));
  assert.equal(result.code, 2);
  assert.match(reasonOf(result.stdout), HELD_TEXT);
  const held = readLedger(openProject(project)).filter((line) => line.run === run && line.type === "run.held");
  assert.equal(held.length, 1);
  assert.equal(held[0]?.who, "claude:sess-1");
});

test("an error in the hook denies and never says the run is held", async () => {
  const result = await hook(join(SANDBOX, "missing-policy.json"), undefined);
  assert.equal(result.code, 2);
  const text = reasonOf(result.stdout);
  assert.match(text, /policy check failed \(run policy .* does not exist\), denied to be safe/u);
  assert.doesNotMatch(text, HELD_TEXT);
});
