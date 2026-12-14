import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { hashApiToken } from "../src/v2/control-plane/auth.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";
import { pushTrackerTreeToControlPlane } from "../src/v2/tracker/push-to-remote.ts";
import { WorkerDaemon } from "../src/v2/worker/daemon.ts";
import { parseWorkerEnv } from "../src/v2/worker/main.ts";
import { createLocalTestSandboxDriver } from "../src/v2/worker/oci-driver.ts";
import type { PiModelProvider, PiTurnOutput } from "../src/v2/worker/pi-runtime.ts";

const NOOP_PROVIDER: PiModelProvider = {
  providerName: "noop",
  model: "none",
  async step(): Promise<PiTurnOutput> {
    return { assistantText: "ok", toolCalls: [], done: true, costUsd: 0, inputTokens: 0, outputTokens: 0 };
  },
};

test("requireWorkerAuth enforces fail-closed WebSocket upgrade auth and accepts order Bearer tokens", async () => {
  const cp = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    requireWorkerAuth: true,
    authConfig: {
      proxyIps: ["100.64.0.5"],
      allowedHosts: ["127.0.0.1"],
      allowedDevices: ["workstation-1"],
      vaultMasterKeyHex: null,
    },
    tickIntervalMs: 60_000,
  });

  cp.store.addApiToken({
    id: "tok_read",
    label: "reader",
    tokenHash: hashApiToken("read-only-secret"),
    scope: "read",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });
  cp.store.addApiToken({
    id: "tok_worker",
    label: "worker-1",
    tokenHash: hashApiToken("worker-order-secret"),
    scope: "order",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });

  const wsUrl = `ws://127.0.0.1:${String(cp.port)}/v2/ws/worker`;

  try {
    // 1. Unauthenticated worker upgrade fails closed.
    const unauth = new WorkerDaemon({
      workerId: "wk_unauth",
      controlPlaneWsUrl: wsUrl,
      drivers: ["container"],
      sandboxDriver: createLocalTestSandboxDriver(),
      provider: NOOP_PROVIDER,
      resolveJobPlan: () => ({ prompt: "x", repoPath: ".", repoSlug: "x" }),
    });
    await assert.rejects(() => unauth.start(), /WebSocket upgrade failed: HTTP\/1\.1 401/u);

    // 2. Read-only token is rejected with 403.
    const readOnly = new WorkerDaemon({
      workerId: "wk_ro",
      controlPlaneWsUrl: wsUrl,
      authToken: "read-only-secret",
      drivers: ["container"],
      sandboxDriver: createLocalTestSandboxDriver(),
      provider: NOOP_PROVIDER,
      resolveJobPlan: () => ({ prompt: "x", repoPath: ".", repoSlug: "x" }),
    });
    await assert.rejects(() => readOnly.start(), /WebSocket upgrade failed: HTTP\/1\.1 403/u);

    // 3. Valid order Bearer token upgrades and receives control.welcome.
    const welcomed = Promise.withResolvers<void>();
    const okWorker = new WorkerDaemon({
      workerId: "wk_auth",
      controlPlaneWsUrl: wsUrl,
      authToken: "worker-order-secret",
      drivers: ["container"],
      sandboxDriver: createLocalTestSandboxDriver(),
      provider: NOOP_PROVIDER,
      resolveJobPlan: () => ({ prompt: "x", repoPath: ".", repoSlug: "x" }),
      onWelcome: () => welcomed.resolve(),
    });
    await okWorker.start();
    await welcomed.promise;
    assert.equal(cp.workerHub.onlineCount(), 1);
    await okWorker.stop();
  } finally {
    await cp.close();
  }
});

test("parseWorkerEnv validates ws/wss URLs and defaults cleanly", () => {
  const cfg = parseWorkerEnv({ DARIUS_WORKER_ID: "wk-eu", DARIUS_CONTROL_PLANE_WS_URL: "wss://darius.example.internal/v2/ws/worker" });
  assert.equal(cfg.workerId, "wk-eu");
  assert.equal(cfg.controlPlaneWsUrl, "wss://darius.example.internal/v2/ws/worker");
  assert.throws(
    () => parseWorkerEnv({ DARIUS_CONTROL_PLANE_WS_URL: "https://darius.example.internal/v2/ws/worker" }),
    /must use ws:\/\/ or wss:\/\//u,
  );
});

test("pushTrackerTreeToControlPlane imports a markdown tracker tree atomically over HTTP with parity check", async () => {
  const treeDir = mkdtempSync(join(tmpdir(), "darius-v2-push-tracker-"));
  const cp = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: ["127.0.0.1"],
      allowedDevices: ["workstation-1"],
      vaultMasterKeyHex: null,
    },
    tickIntervalMs: 60_000,
  });

  cp.store.addApiToken({
    id: "tok_human",
    label: "operator-cli",
    tokenHash: hashApiToken("human-approve-secret"),
    scope: "approve",
    isHuman: true,
    workspaceId: null,
    revokedAt: null,
  });

  try {
    const m1Dir = join(treeDir, "M1-core");
    mkdirSync(m1Dir, { recursive: true });
    writeFileSync(join(m1Dir, "00-README.md"), "# Core\n\n## Goal\n\nShip the v2 platform cleanly.\n");
    writeFileSync(
      join(m1Dir, "01-init.md"),
      "# Init\n\n## Verification Checklist\n\n- [x] Init passes\n  - Command: `true`\n  - Expected: `exit 0`\n",
    );

    const res = await pushTrackerTreeToControlPlane({
      controlPlaneUrl: `http://127.0.0.1:${String(cp.port)}`,
      slug: "demo-proj",
      displayName: "Demo Project",
      iconKind: "emoji",
      iconValue: "D",
      treeDir,
      bearerToken: "human-approve-secret",
    });

    assert.equal(res.parityOk, true);
    assert.equal(res.imported.milestones, 1);
    assert.equal(res.imported.specs, 1);
    assert.equal(res.imported.specChecks, 1);
    assert.equal(res.remoteMilestoneTotal, 1);

    const uiRes = await fetch(`http://127.0.0.1:${String(cp.port)}/v2/ui/w/demo-proj`, {
      headers: { authorization: "Bearer human-approve-secret" },
    });
    assert.equal(uiRes.status, 200);
    const html = await uiRes.text();
    assert.ok(html.includes("Ship the v2 platform cleanly."));
  } finally {
    await cp.close();
    rmSync(treeDir, { recursive: true, force: true });
  }
});
