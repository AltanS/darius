import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { isJsonRecord, isString } from "../src/v2/contracts/json.ts";
import { encryptVaultSecret, hashApiToken } from "../src/v2/control-plane/auth.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";
import { WorkerDaemon } from "../src/v2/worker/daemon.ts";
import { createLocalTestSandboxDriver } from "../src/v2/worker/oci-driver.ts";
import type { PiToolDefinition, PiTurnMessage, PiTurnOutput } from "../src/v2/worker/pi-runtime.ts";
import { createControlPlaneProxyProvider } from "../src/v2/worker/proxy-provider.ts";

const TEST_VAULT_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function initRepo(root: string, name: string): string {
  const repo = join(root, name);
  spawnSync("git", ["init", "-b", "main", repo], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "config", "user.name", "Test"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "config", "user.email", "test@example.com"], { stdio: "ignore" });
  writeFileSync(join(repo, "README.md"), "# Demo Repo\n");
  spawnSync("git", ["-C", repo, "add", "README.md"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "commit", "-m", "initial"], { stdio: "ignore" });
  return repo;
}

async function waitFor(predicate: () => boolean, timeoutMs: number = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting for Task Djinn E2E condition");
}

test("Task Djinn handoff dispatches repoSlug + prompt, proxies multi-turn thoughtSignature tool calls, commits on branch, and surfaces summary", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-v2-task-e2e-"));
  const repoPath = initRepo(tmp, "demo-app");
  const mainBefore = spawnSync("git", ["-C", repoPath, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();

  const seenTools: string[][] = [];
  const seenSignatures: string[] = [];
  let stepCount = 0;

  const cp = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: ["127.0.0.1"],
      allowedDevices: ["dev-1"],
      vaultMasterKeyHex: TEST_VAULT_KEY,
    },
    tickIntervalMs: 60_000,
    providerFactory: () => ({
      providerName: "gemini",
      model: "gemini-4-hydrogen",
      async step(messages: readonly PiTurnMessage[], tools?: readonly PiToolDefinition[]): Promise<PiTurnOutput> {
        stepCount += 1;
        seenTools.push((tools ?? []).map((t) => t.name));

        if (stepCount === 1) {
          const userMsg = messages.find((m) => m.role === "user");
          assert.ok(userMsg?.content.includes("Create hello.txt with greeting"));
          return {
            assistantText: "Reading README first.",
            toolCalls: [
              {
                id: "gem_call_0",
                name: "sandbox_read_file",
                input: { path: "README.md" },
                thoughtSignature: "sig_turn_1_abc",
              },
            ],
            done: false,
            costUsd: 0.001,
            inputTokens: 100,
            outputTokens: 30,
          };
        }

        if (stepCount === 2) {
          const prevAssistant = messages.find((m) => m.role === "assistant" && (m.toolCalls?.length ?? 0) > 0);
          const sig = prevAssistant?.toolCalls?.[0]?.thoughtSignature ?? "";
          seenSignatures.push(sig);
          const toolReply = messages.find((m) => m.role === "tool");
          assert.equal(toolReply?.toolName, "sandbox_read_file");
          assert.ok(toolReply?.content.includes("# Demo Repo"));
          return {
            assistantText: "Writing hello.txt now.",
            toolCalls: [
              {
                id: "gem_call_1",
                name: "sandbox_write_file",
                input: { path: "hello.txt", content: "hello from task djinn\n" },
                thoughtSignature: "sig_turn_2_def",
              },
            ],
            done: false,
            costUsd: 0.002,
            inputTokens: 140,
            outputTokens: 40,
          };
        }

        const assistantMsgs = messages.filter((m) => m.role === "assistant" && (m.toolCalls?.length ?? 0) > 0);
        seenSignatures.push(assistantMsgs[1]?.toolCalls?.[0]?.thoughtSignature ?? "");
        return {
          assistantText: "Created hello.txt on darius/smoke-hello after reading README.md.",
          toolCalls: [],
          done: true,
          costUsd: 0.001,
          inputTokens: 120,
          outputTokens: 25,
        };
      },
    }),
  });

  cp.store.upsertWorkspace({
    id: "ws_demo_app",
    slug: "demo-app",
    displayName: "Demo App",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    createdAt: "2026-12-16T00:00:00Z",
  });
  const enc = encryptVaultSecret("test-key", TEST_VAULT_KEY);
  cp.store.upsertWorkspaceKey({
    id: "k_gem",
    workspaceId: null,
    provider: "gemini",
    label: "default",
    ciphertextHex: enc.ciphertextHex,
    nonceHex: enc.nonceHex,
    tagHex: enc.tagHex,
    monthlyBudgetUsd: 50,
    updatedAt: "2026-12-16T00:00:00Z",
  });
  cp.store.addApiToken({
    id: "tok_worker",
    label: "worker-token",
    tokenHash: hashApiToken("worker-e2e-token"),
    scope: "order",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });

  const httpBase = `http://127.0.0.1:${String(cp.port)}`;
  const worker = new WorkerDaemon({
    workerId: "worker-task-e2e",
    controlPlaneWsUrl: `ws://127.0.0.1:${String(cp.port)}/v2/ws/worker`,
    authToken: "worker-e2e-token",
    drivers: ["container"],
    repos: ["demo-app"],
    sandboxDriver: createLocalTestSandboxDriver(),
    provider: {
      providerName: "noop",
      model: "none",
      async step(): Promise<PiTurnOutput> {
        throw new Error("should use Control Plane LLM proxy providerFactory");
      },
    },
    providerFactory: ({ runId, workspaceId, requestedModel }) =>
      createControlPlaneProxyProvider({
        httpBaseUrl: httpBase,
        authToken: "worker-e2e-token",
        runId,
        workspaceId,
        requestedModel: requestedModel ?? undefined,
      }),
    resolveJobPlan: (opts) => {
      assert.equal(opts.repoSlug, "demo-app");
      return {
        prompt: opts.prompt ?? "fallback",
        repoPath,
        repoSlug: opts.repoSlug ?? "demo-app",
      };
    },
    heartbeatIntervalMs: 5_000,
  });

  try {
    await worker.start();
    await waitFor(() => cp.workerHub.onlineCount() === 1);

    const handoffRes = await fetch(`${httpBase}/v2/djinns/demo-app/handoff`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-tailnet-device": "dev-1" },
      body: JSON.stringify({
        title: "Add greeting file",
        branchRef: "darius/smoke-hello",
        note: "Create hello.txt with greeting after inspecting README.md",
      }),
    });
    assert.equal(handoffRes.status, 201);
    const handoffRaw: unknown = await handoffRes.json();
    assert.ok(isJsonRecord(handoffRaw));
    const djinnId = isString(handoffRaw.djinnId) ? handoffRaw.djinnId : "";
    const runId = isString(handoffRaw.runId) ? handoffRaw.runId : "";
    assert.equal(handoffRaw.status, "running");

    await waitFor(() => cp.store.getRun(runId)?.status === "succeeded");

    // 1. Multi-turn sandbox tool defs and Gemini thoughtSignature survived the LLM proxy.
    assert.equal(stepCount, 3);
    assert.deepEqual(seenTools[0], ["sandbox_exec", "sandbox_read_file", "sandbox_write_file"]);
    assert.deepEqual(seenSignatures, ["sig_turn_1_abc", "sig_turn_2_def"]);

    // 2. Worktree commit landed on darius/smoke-hello and left main untouched.
    const committed = spawnSync("git", ["-C", repoPath, "show", "darius/smoke-hello:hello.txt"], { encoding: "utf8" }).stdout;
    assert.equal(committed, "hello from task djinn\n");
    const mainAfter = spawnSync("git", ["-C", repoPath, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();
    assert.equal(mainAfter, mainBefore);

    // 3. Task Djinn thread & Workspace Djinns UI expose branch, short commit SHA, and summary.
    const threadRes = await fetch(`${httpBase}/v2/djinns/${encodeURIComponent(djinnId)}/thread`, {
      headers: { "x-tailnet-device": "dev-1" },
    });
    assert.equal(threadRes.status, 200);
    const threadRaw: unknown = await threadRes.json();
    assert.ok(isJsonRecord(threadRaw) && Array.isArray(threadRaw.messages));
    assert.ok(
      threadRaw.messages.some(
        (m) => isJsonRecord(m) && m.role === "djinn" && isString(m.body) && m.body.includes("Created hello.txt"),
      ),
    );

    const uiRes = await fetch(`${httpBase}/v2/ui/w/demo-app?tab=djinns`, {
      headers: { "x-tailnet-device": "dev-1" },
    });
    assert.equal(uiRes.status, 200);
    const uiHtml = await uiRes.text();
    assert.ok(uiHtml.includes("darius/smoke-hello"));
    assert.ok(uiHtml.includes("Created hello.txt"));
  } finally {
    await worker.stop();
    await cp.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
