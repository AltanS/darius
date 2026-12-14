import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureWorkspaceMasterDjinn, spawnTaskDjinn } from "../src/v2/control-plane/djinn-engine.ts";
import { tickDueJobs } from "../src/v2/control-plane/scheduler.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";
import { computeReconnectDelayMs, WorkerDaemon } from "../src/v2/worker/daemon.ts";
import { createLocalTestSandboxDriver } from "../src/v2/worker/oci-driver.ts";
import type { PiModelProvider, PiTurnOutput } from "../src/v2/worker/pi-runtime.ts";

function initRepo(root: string): string {
  const repo = join(root, "demo-repo");
  spawnSync("git", ["init", "-b", "main", repo], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "config", "user.name", "Test"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "config", "user.email", "test@example.com"], { stdio: "ignore" });
  writeFileSync(join(repo, "app.txt"), "initial\n");
  spawnSync("git", ["-C", repo, "add", "app.txt"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "commit", "-m", "initial"], { stdio: "ignore" });
  return repo;
}

async function waitFor(predicate: () => boolean, timeoutMs: number = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting for E2E condition");
}

test("Phase 2 E2E: Control Plane + live WorkerDaemon run a zero-cost scheduled job and a steered code order", async () => {
  assert.equal(computeReconnectDelayMs(0, 0), 1_000);
  assert.equal(computeReconnectDelayMs(10, 0), 30_000);

  const tmp = mkdtempSync(join(tmpdir(), "darius-v2-e2e-"));
  const repoPath = initRepo(tmp);
  const mainBefore = spawnSync("git", ["-C", repoPath, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();

  const cp = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: ["127.0.0.1"],
      allowedDevices: ["dev-1"],
      vaultMasterKeyHex: null,
    },
    tickIntervalMs: 60_000,
  });

  let modelTurn = 0;
  let releaseTurn1: (() => void) | null = null;
  const turn1Started = new Promise<void>((resolve) => {
    releaseTurn1 = resolve;
  });
  let continueTurn1: (() => void) | null = null;
  const waitTurn1 = new Promise<void>((resolve) => {
    continueTurn1 = resolve;
  });

  const provider: PiModelProvider = {
    providerName: "fake-pi",
    model: "fake-neon",
    async step(messages): Promise<PiTurnOutput> {
      modelTurn += 1;
      if (modelTurn === 1) {
        releaseTurn1?.();
        await waitTurn1;
        return {
          assistantText: "Writing initial change.",
          toolCalls: [
            { id: "c1", name: "sandbox_write_file", input: { path: "/workspace/demo-repo/app.txt", content: "v1\n" } },
          ],
          done: false,
          costUsd: 0.02,
          inputTokens: 50,
          outputTokens: 20,
        };
      }
      if (modelTurn === 2) {
        const steered = messages.some((m) => m.content.includes("add steered-by-operator"));
        return {
          assistantText: steered ? "Writing steered update to app.txt." : "No steering seen.",
          toolCalls: steered
            ? [{ id: "c2", name: "sandbox_write_file", input: { path: "/workspace/demo-repo/app.txt", content: "v1\nsteered-by-operator\n" } }]
            : [],
          done: !steered,
          costUsd: 0.01,
          inputTokens: 40,
          outputTokens: 20,
        };
      }
      return {
        assistantText: "Applied steering and updated app.txt.",
        toolCalls: [],
        done: true,
        costUsd: 0.01,
        inputTokens: 20,
        outputTokens: 15,
      };
    },
  };

  cp.store.upsertWorkspace({
    id: "ws_e2e",
    slug: "e2e",
    displayName: "E2E",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    createdAt: "2026-12-14T10:00:00Z",
  });
  const master = ensureWorkspaceMasterDjinn(cp.store, "ws_e2e");

  const worker = new WorkerDaemon({
    workerId: "worker-e2e",
    controlPlaneWsUrl: `ws://127.0.0.1:${String(cp.port)}/v2/ws/worker`,
    drivers: ["container"],
    sandboxDriver: createLocalTestSandboxDriver(),
    provider,
    resolveJobPlan: ({ runId }) =>
      runId === scheduledRunId
        ? { prompt: "Scheduled health probe", repoPath, repoSlug: "demo-repo", checkCommand: ["/bin/sh", "-c", "test -f app.txt"] }
        : { prompt: "Update app.txt", repoPath, repoSlug: "demo-repo" },
    heartbeatIntervalMs: 5_000,
  });

  let scheduledRunId = "";
  try {
    await worker.start();
    await waitFor(() => cp.workerHub.onlineCount() === 1);

    // 1. Scheduled deterministic-first job completes at $0.00 LLM cost.
    cp.store.upsertJob({
      id: "job_sched",
      workspaceId: "ws_e2e",
      djinnId: master.id,
      slug: "health-probe",
      title: "Health probe",
      triggerKind: "schedule",
      scheduleCron: "0 * * * *",
      checkCommand: "test -f app.txt",
      isolationOverride: null,
      readsUntrustedExt: false,
      paused: false,
      blockedReason: null,
      consecutiveSameFailures: 0,
      lastFailureReason: null,
      nextDueAt: "2026-12-14T09:00:00Z",
    });
    const queued = tickDueJobs(cp.store, new Date("2026-12-14T10:00:00Z"));
    assert.equal(queued.length, 1);
    scheduledRunId = queued[0]?.id ?? "";
    assert.ok(cp.workerHub.dispatchRun(queued[0]!) !== null);

    await waitFor(() => cp.store.getRun(scheduledRunId)?.status === "succeeded");
    assert.equal(cp.store.getRun(scheduledRunId)?.costUsd, 0);
    assert.equal(modelTurn, 0);

    // 2. Steered code order edits the repo inside the worktree, receives mid-flight operator
    // steering over HTTP -> WorkerHub -> WS, commits on darius/order-e2e, leaves main untouched.
    const taskDjinn = spawnTaskDjinn(cp.store, { workspaceId: "ws_e2e", title: "Update app.txt" });
    const orderRun = cp.store.createRun({
      id: "run_order_e2e",
      workspaceId: "ws_e2e",
      djinnId: taskDjinn.id,
      jobId: null,
      workerId: null,
      idempotencyKey: "order:e2e:1",
      status: "queued",
      isolation: "container",
      branchRef: "darius/order-e2e",
      commitSha: null,
      failureReason: null,
      costUsd: 0,
      createdAt: "2026-12-14T10:01:00Z",
      finishedAt: null,
    });
    assert.ok(cp.workerHub.dispatchRun(orderRun) !== null);

    await turn1Started;
    // Send live operator steering via the Control Plane HTTP API.
    const steerRes = await fetch(`http://127.0.0.1:${String(cp.port)}/v2/djinns/${taskDjinn.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tailnet-device": "dev-1" },
      body: JSON.stringify({ body: "Please add steered-by-operator to app.txt" }),
    });
    assert.equal(steerRes.status, 200);
    // Allow brief delivery over loopback WS, then let turn 1 finish.
    await new Promise((r) => setTimeout(r, 30));
    continueTurn1?.();

    await waitFor(() => cp.store.getRun("run_order_e2e")?.status === "succeeded");
    const doneRun = cp.store.getRun("run_order_e2e");
    assert.equal(doneRun?.branchRef, "darius/order-e2e");
    assert.ok(doneRun?.commitSha !== null);

    // Verify commit landed on darius/order-e2e with steered text, and main is untouched.
    const committedText = spawnSync("git", ["-C", repoPath, "show", "darius/order-e2e:app.txt"], { encoding: "utf8" }).stdout;
    assert.equal(committedText, "v1\nsteered-by-operator\n");
    const mainAfter = spawnSync("git", ["-C", repoPath, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();
    assert.equal(mainAfter, mainBefore);

    // Verify djinn.completed was emitted to SEP-3415 MCP Events.
    const polled = cp.eventsHub.poll({ name: "djinn.completed", cursor: null, limit: 10 });
    assert.equal(polled.events.length, 2);
  } finally {
    await worker.stop();
    await cp.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
