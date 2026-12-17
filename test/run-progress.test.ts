import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { NOW_STARTED_PREFIX } from "../src/cli/run-due.ts";
import { formatElapsed, formatStartedLine, startRunProgress } from "../src/cli/run-progress.ts";
import { WATCH_INFO_FILE } from "../src/surface/watch.ts";
import { NOW_STARTED_LINE } from "../src/web/action-api.ts";

test("formatElapsed formats seconds, minutes, and hours cleanly", () => {
  assert.equal(formatElapsed(0), "0:00");
  assert.equal(formatElapsed(9_500), "0:09");
  assert.equal(formatElapsed(75_000), "1:15");
  assert.equal(formatElapsed(3_725_000), "1:02:05");
});

test("formatStartedLine preserves machine-readable non-TTY line and renders positive non-red TTY line", () => {
  const runId = "01MA28D31MDS3CR4ES626T82K3";
  const nonTty = formatStartedLine({
    prefix: NOW_STARTED_PREFIX,
    run: runId,
    host: "host-a",
    label: "nightly-check",
    isTty: false,
    isJson: false,
    noColor: false,
  });
  assert.equal(nonTty, `darius run now: started run ${runId} on host-a`);
  assert.ok(NOW_STARTED_LINE.exec(nonTty) !== null, "web action-api parser must still match non-TTY output");
  assert.ok(!nonTty.includes("\u001b["), "non-TTY output has zero ANSI escapes");

  const jsonTty = formatStartedLine({
    prefix: NOW_STARTED_PREFIX,
    run: runId,
    host: "host-a",
    label: "nightly-check",
    isTty: true,
    isJson: true,
    noColor: false,
  });
  assert.equal(jsonTty, `darius run now: started run ${runId} on host-a`);

  const ttyColor = formatStartedLine({
    prefix: NOW_STARTED_PREFIX,
    run: runId,
    host: "host-a",
    label: "nightly-check",
    isTty: true,
    isJson: false,
    noColor: false,
  });
  assert.ok(ttyColor.includes("\u001b[32m✓\u001b[0m"), "interactive TTY uses positive green check");
  assert.ok(!ttyColor.includes("\u001b[31m"), "started run notice is never red");
  assert.ok(ttyColor.includes(`started run ${runId} (nightly-check) on host-a`));

  const ttyNoColor = formatStartedLine({
    prefix: NOW_STARTED_PREFIX,
    run: runId,
    host: "host-a",
    label: "nightly-check",
    isTty: true,
    isJson: false,
    noColor: true,
  });
  assert.equal(ttyNoColor, `✓ started run ${runId} (nightly-check) on host-a`);
});

test("startRunProgress streams masked live activity lines above a spinner in a TTY and clears on stop", () => {
  const root = mkdtempSync(join(tmpdir(), "darius-progress-"));
  try {
    const runDir = join(root, "run");
    const transcriptFile = join(root, "session.jsonl");
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, WATCH_INFO_FILE),
      JSON.stringify({
        timeoutMs: 60_000,
        login: { kind: "plan" },
        transcript: { file: transcriptFile, offset: 0 },
      }),
    );

    const writes: string[] = [];
    let clock = 1_000_000;
    const handle = startRunProgress({
      prefix: NOW_STARTED_PREFIX,
      run: "01MA28D31MDS3CR4ES626T82K3",
      host: "host-a",
      label: "demo-ritual",
      runDir,
      isJson: false,
      io: {
        write: (text) => writes.push(text),
        isTty: true,
        noColor: true,
        columns: 120,
      },
      now: () => clock,
      spinnerMs: 60_000,
      pollMs: 60_000,
    });

    clock += 5_000;
    writeFileSync(
      transcriptFile,
      `${JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", name: "Bash", input: { command: "bun run test" } },
            { type: "text", text: "Checking build health with token sk-ant-api03-secretvalue1234567890" },
          ],
        },
      })}\n`,
    );
    appendFileSync(
      join(runDir, "gate.jsonl"),
      `${JSON.stringify({ verdict: "deny", tool: "Bash", reason: "git push is held" })}\n`,
    );
    appendFileSync(join(runDir, "run.log"), "worktree ready\n");

    handle.poll();
    handle.stop();

    const joined = writes.join("");
    assert.ok(joined.includes("✓ started run 01MA28D31MDS3CR4ES626T82K3 (demo-ritual) on host-a\n"));
    assert.ok(joined.includes("0:05  tool Bash: bun run test\n"));
    assert.ok(joined.includes("0:05  gate deny Bash: git push is held\n"));
    assert.ok(joined.includes("0:05  worktree ready\n"));
    assert.ok(!joined.includes("sk-ant-api03-secretvalue1234567890"), "secrets must be masked in progress lines");
    assert.ok(!joined.includes("\u001b[31m"), "live progress must never emit red ANSI escapes");
    assert.equal(writes.at(-1), "\r\u001b[2K", "stop clears the spinner line cleanly");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
