import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { encryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { WorkerHub, type WorkerSocket } from "../src/v2/control-plane/worker-hub.ts";
import { createControlPlaneProxyProvider, wsUrlToHttpBase } from "../src/v2/worker/proxy-provider.ts";
import { discoverWorkerRepos } from "../src/v2/worker/repos.ts";

const TEST_VAULT_KEY = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

interface FakeSocketPair {
  readonly socket: WorkerSocket;
  readonly sent: string[];
}

function makeSocket(): FakeSocketPair {
  const sent: string[] = [];
  return {
    sent,
    socket: {
      send(text: string): void {
        sent.push(text);
      },
      close(): void {
        // noop
      },
    },
  };
}

describe("v2 Control Plane LLM proxy and repo-affinity worker routing", () => {
  it("proxies LLM steps through POST /v2/worker/llm-step with auth, active-run, and spend cap checks", async () => {
    const store = new MemoryControlPlaneStore();
    const eventsHub = new McpEventsHub();
    const authConfig: AuthConfig = {
      proxyIps: [],
      allowedHosts: ["control.example.test"],
      allowedDevices: [],
      vaultMasterKeyHex: TEST_VAULT_KEY,
    };

    store.upsertWorkspace({
      id: "ws_app",
      slug: "app",
      displayName: "App",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      dailySpendCap: 1.0,
      createdAt: "2026-12-15T10:00:00.000Z",
    });
    const blob = encryptVaultSecret("secret-key", TEST_VAULT_KEY);
    store.upsertWorkspaceKey({
      id: "k1",
      workspaceId: null,
      provider: "gemini",
      label: "default",
      ciphertextHex: blob.ciphertextHex,
      nonceHex: blob.nonceHex,
      tagHex: blob.tagHex,
      monthlyBudgetUsd: 50,
      updatedAt: "2026-12-15T10:00:00.000Z",
    });
    store.addApiToken({
      id: "tok_order",
      label: "worker",
      tokenHash: hashApiToken("worker-secret-token"),
      scope: "order",
      isHuman: false,
      workspaceId: null,
      revokedAt: null,
    });
    store.createRun({
      id: "run_1",
      workspaceId: "ws_app",
      djinnId: "dj_1",
      jobId: null,
      workerId: "w1",
      idempotencyKey: "idem_1",
      status: "running",
      isolation: "container",
      branchRef: "darius/test",
      commitSha: null,
      failureReason: null,
      costUsd: 0,
      createdAt: new Date().toISOString(),
      finishedAt: null,
    });

    assert.equal(wsUrlToHttpBase("wss://control.example.test/v2/ws/worker"), "https://control.example.test");

    const proxy = createControlPlaneProxyProvider({
      httpBaseUrl: "https://control.example.test",
      authToken: "worker-secret-token",
      runId: "run_1",
      workspaceId: "ws_app",
      fetchFn: async (_url, init) => {
        const res = await handleControlPlaneRequest(
          {
            method: "POST",
            path: "/v2/worker/llm-step",
            host: "control.example.test",
            remoteIp: "10.0.0.2",
            authorization: new Headers(init?.headers).get("authorization"),
            tailnetDevice: null,
            body: String(init?.body ?? ""),
          },
          {
            store,
            authConfig,
            eventsHub,
            providerFactory: () => ({
              providerName: "gemini",
              model: "gemini-2.5-pro",
              async step() {
                return {
                  assistantText: "Proxied answer",
                  toolCalls: [],
                  done: true,
                  costUsd: 0.05,
                  inputTokens: 50,
                  outputTokens: 20,
                };
              },
            }),
          },
        );
        return new Response(JSON.stringify(res.body), { status: res.status });
      },
    });

    const out = await proxy.step([{ role: "user", content: "hello" }]);
    assert.equal(out.assistantText, "Proxied answer");
    assert.equal(out.costUsd, 0.05);
    assert.equal(store.getRun("run_1")?.costUsd, 0.05);

    // Tailnet-identity workers omit Authorization when authToken is null.
    let sawAuthHeader: string | null = "unset";
    const tailnetProxy = createControlPlaneProxyProvider({
      httpBaseUrl: "https://control.example.test",
      authToken: null,
      runId: "run_1",
      workspaceId: "ws_app",
      fetchFn: async (_url, init) => {
        sawAuthHeader = new Headers(init?.headers).get("authorization");
        return new Response(
          JSON.stringify({
            ok: true,
            output: { assistantText: "Tailnet ok", toolCalls: [], done: true, costUsd: 0.01, inputTokens: 10, outputTokens: 5 },
          }),
          { status: 200 },
        );
      },
    });
    const tailnetOut = await tailnetProxy.step([{ role: "user", content: "ping" }]);
    assert.equal(tailnetOut.assistantText, "Tailnet ok");
    assert.equal(sawAuthHeader, null);

    // Completed runs are rejected with 409.
    store.updateRun("run_1", { status: "succeeded" });
    await assert.rejects(() => proxy.step([{ role: "user", content: "again" }]), /409/u);
  });

  it("discovers repos from DARIUS_WORKER_REPOS and .darius.toml roots", () => {
    const root = mkdtempSync(join(tmpdir(), "darius-repos-"));
    try {
      const repoA = join(root, "alpha");
      mkdirSync(repoA, { recursive: true });
      writeFileSync(join(repoA, ".darius.toml"), 'project = "alpha-slug"\n', "utf8");

      const discovered = discoverWorkerRepos(
        {
          DARIUS_WORKER_REPOS: `beta=${join(root, "beta")}`,
          DARIUS_WORKER_REPO_ROOTS: root,
        },
        root,
      );
      assert.deepEqual(discovered.slugs, ["alpha-slug", "beta"]);
      assert.equal(discovered.bySlug.get("alpha-slug"), repoA);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("routes runs by repo affinity and refuses to misroute to wrong-repo workers", () => {
    const store = new MemoryControlPlaneStore();
    const eventsHub = new McpEventsHub();
    const hub = new WorkerHub(store, eventsHub);

    store.upsertWorkspace({
      id: "ws_alpha",
      slug: "alpha",
      displayName: "Alpha",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      dailySpendCap: null,
      createdAt: "2026-12-15T10:00:00.000Z",
    });
    store.upsertWorkspace({
      id: "ws_gamma",
      slug: "gamma",
      displayName: "Gamma",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      dailySpendCap: null,
      createdAt: "2026-12-15T10:00:00.000Z",
    });

    const sockA = makeSocket();
    hub.handleMessage(
      sockA.socket,
      JSON.stringify({
        type: "worker.hello",
        protocolVersion: 1,
        workerId: "worker-a",
        drivers: ["container"],
        repos: ["alpha"],
      }),
    );

    const runAlpha = store.createRun({
      id: "run_alpha",
      workspaceId: "ws_alpha",
      djinnId: "dj_a",
      jobId: null,
      workerId: null,
      idempotencyKey: "idem_a",
      status: "queued",
      isolation: "container",
      branchRef: null,
      commitSha: null,
      failureReason: null,
      costUsd: 0,
      createdAt: "2026-12-15T10:00:00.000Z",
      finishedAt: null,
    });
    const runGamma = store.createRun({
      id: "run_gamma",
      workspaceId: "ws_gamma",
      djinnId: "dj_g",
      jobId: null,
      workerId: null,
      idempotencyKey: "idem_g",
      status: "queued",
      isolation: "container",
      branchRef: null,
      commitSha: null,
      failureReason: null,
      costUsd: 0,
      createdAt: "2026-12-15T10:00:00.000Z",
      finishedAt: null,
    });

    // Matching repo dispatches to worker-a.
    assert.equal(hub.dispatchRun(runAlpha)?.workerId, "worker-a");
    // Non-matching repo refuses to misroute when only repo-pinned workers are online.
    assert.equal(hub.dispatchRun(runGamma), null);
    assert.equal(store.getRun("run_gamma")?.status, "queued");
  });
});
