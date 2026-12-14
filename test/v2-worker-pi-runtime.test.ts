import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createLocalTestSandboxDriver } from "../src/v2/worker/oci-driver.ts";
import { runPiJob, type PiModelProvider, type PiTurnOutput } from "../src/v2/worker/pi-runtime.ts";

test("deterministic check passing finishes at zero model cost with zero provider calls", async () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-pi-det-"));
  try {
    const driver = createLocalTestSandboxDriver();
    const sandbox = await driver.create({
      runId: "r1",
      workspaceId: "ws_1",
      driver: "container",
      networkMode: "none",
      readsUntrustedExternal: false,
      allowMutatingCapabilities: false,
      mounts: [{ repoSlug: "app", worktreePath: dir, readOnly: false }],
      proxyRules: [],
      wallTimeoutMs: 10_000,
    });

    let calls = 0;
    const provider: PiModelProvider = {
      providerName: "fake",
      model: "fake-1",
      async step(): Promise<PiTurnOutput> {
        calls += 1;
        return { assistantText: "should not run", toolCalls: [], done: true, costUsd: 0.5, inputTokens: 10, outputTokens: 10 };
      },
    };

    const res = await runPiJob({
      runId: "r1",
      djinnId: "dj_1",
      prompt: "Check health",
      sandbox,
      provider,
      checkCommand: ["/bin/sh", "-c", "exit 0"],
      capabilityPolicy: {},
      maxTurns: 5,
      maxSpendUsd: 1,
    });
    assert.equal(res.outcome, "succeeded");
    assert.equal(res.deterministicPass, true);
    assert.equal(res.costUsd, 0);
    assert.equal(calls, 0);
    await sandbox.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Pi runtime enforces capability policy, drains live steering between turns, and caps spend", async () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-pi-loop-"));
  try {
    const driver = createLocalTestSandboxDriver();
    const sandbox = await driver.create({
      runId: "r2",
      workspaceId: "ws_1",
      driver: "container",
      networkMode: "none",
      readsUntrustedExternal: false,
      allowMutatingCapabilities: true,
      mounts: [{ repoSlug: "app", worktreePath: dir, readOnly: false }],
      proxyRules: [],
      wallTimeoutMs: 10_000,
    });

    const steeringQueue: string[] = [];
    const approvedCalls: string[] = [];
    let turnNum = 0;

    const provider: PiModelProvider = {
      providerName: "fake",
      model: "fake-1",
      async step(messages): Promise<PiTurnOutput> {
        turnNum += 1;
        if (turnNum === 1) {
          steeringQueue.push("Also note the timeout in notes.txt");
          return {
            assistantText: "Writing code and calling capabilities.",
            toolCalls: [
              { id: "t1", name: "sandbox_write_file", input: { path: "/workspace/app/notes.txt", content: "v1" } },
              { id: "t2", name: "forbidden_tool", input: {} },
              { id: "t3", name: "open_pr", input: { title: "Draft PR" } },
            ],
            done: false,
            costUsd: 0.05,
            inputTokens: 100,
            outputTokens: 50,
          };
        }
        const sawSteering = messages.some((m) => m.content.includes("Also note the timeout"));
        assert.equal(sawSteering, true);
        return {
          assistantText: "Applied operator steering and finished.",
          toolCalls: [],
          done: true,
          costUsd: 0.03,
          inputTokens: 80,
          outputTokens: 40,
        };
      },
    };

    const res = await runPiJob({
      runId: "r2",
      djinnId: "dj_1",
      prompt: "Update notes",
      sandbox,
      provider,
      capabilityPolicy: {
        forbidden_tool: "deny",
        open_pr: "require_approval",
      },
      maxTurns: 5,
      maxSpendUsd: 1,
      drainSteeringMessages: () => steeringQueue.splice(0, steeringQueue.length),
      onApprovalRequired: async (call) => {
        approvedCalls.push(call.name);
        return { approved: true, note: "ok" };
      },
      onExternalTool: async (call) => `executed:${call.name}`,
    });

    assert.equal(res.outcome, "succeeded");
    assert.equal(res.turnsUsed, 2);
    assert.deepEqual(approvedCalls, ["open_pr"]);
    assert.deepEqual(res.steeringSeen, ["Also note the timeout in notes.txt"]);
    assert.equal(readFileSync(join(dir, "notes.txt"), "utf8"), "v1");

    // Hard spend cap stops execution cleanly.
    const capRes = await runPiJob({
      runId: "r3",
      djinnId: "dj_1",
      prompt: "Expensive loop",
      sandbox,
      provider: {
        providerName: "fake",
        model: "fake-1",
        async step(): Promise<PiTurnOutput> {
          return { assistantText: "still going", toolCalls: [{ id: "x", name: "sandbox_read_file", input: { path: "/workspace/app/notes.txt" } }], done: false, costUsd: 0.6, inputTokens: 10, outputTokens: 10 };
        },
      },
      capabilityPolicy: {},
      maxTurns: 5,
      maxSpendUsd: 0.5,
    });
    assert.equal(capRes.outcome, "stopped_cap");
    await sandbox.destroy();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
