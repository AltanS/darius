/**
 * Comprehensive verification tests for darius 0.176.0:
 * - Architecture 2 UX & hardening (`approver_device_required`, default workspace spend cap,
 *   device-bound worker WebSockets, non-approver banners in Lut Gholein `/v2/ui`, CLI/console/MCP)
 * - Scheduled job `skillPath`, `instructions`, and `fixedAllowedUrls` (SQL, HTTP, WS, WorkerDaemon, MCP)
 * - Worker `http_fetch` + `propose_external_write` single-use Bay execution (including Basic auth)
 * - Server-side S3 Parquet/NDJSON EventSink (`DARIUS_S3_*`, `GET /v2/memory/sink-status`,
 *   `POST /v2/memory/flush`, MCP `darius_memory_flush`, console `/backup flush`)
 * - `darius mcp --remote-only` and `darius v2 export-markdown`
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { executeV2ExportMarkdown, executeV2PushTracker } from "../src/cli/v2.ts";
import { isFiniteNumber, isJsonRecord, isString, parseJsonRecord } from "../src/v2/contracts/json.ts";
import { defaultConsoleConfig } from "../src/v2/contracts/console.ts";
import { parseControlPlaneEnv } from "../src/v2/main.ts";
import { createHttpConsoleBackend } from "../src/v2/console/http-backend.ts";
import { executeConsoleLine } from "../src/v2/console/app.ts";
import { encryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest, type ControlPlaneDeps, type HttpRequestInput } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { expireStaleApprovals } from "../src/v2/control-plane/scheduler.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { WorkerHub, type WorkerSocket } from "../src/v2/control-plane/worker-hub.ts";
import { createLocalMcpAdapter } from "../src/v2/mcp/local-adapter.ts";
import { dispatchMcpJsonRpcText } from "../src/v2/mcp/server.ts";
import {
  createEventSinkController,
  createLocalDirSinkTarget,
  type EventSinkTarget,
} from "../src/v2/memory/event-sink.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";
import { DEFAULT_APPROVAL_TTL_MS, WorkerDaemon } from "../src/v2/worker/daemon.ts";
import { createHttpFetchExecutor } from "../src/v2/worker/http-fetch.ts";
import { parseWorkerEnv } from "../src/v2/worker/main.ts";
import { createLocalTestSandboxDriver } from "../src/v2/worker/oci-driver.ts";
import type { PiModelProvider, PiTurnMessage, PiTurnOutput } from "../src/v2/worker/pi-runtime.ts";

const TEST_VAULT_KEY = "a".repeat(64);

function makeAuthConfig(overrides?: Partial<AuthConfig>): AuthConfig {
  return {
    proxyIps: ["127.0.0.1"],
    allowedHosts: ["darius.example.internal", "127.0.0.1"],
    allowedDevices: ["workstation-1", "phone-1"],
    approverDevices: ["phone-1"],
    requirePasskeyForApprove: false,
    webauthnRpId: "darius.example.internal",
    vaultMasterKeyHex: TEST_VAULT_KEY,
    ...overrides,
  };
}

function makeDeps(authOverrides?: Partial<AuthConfig>): ControlPlaneDeps {
  return {
    store: new MemoryControlPlaneStore(),
    authConfig: makeAuthConfig(authOverrides),
    eventsHub: new McpEventsHub(),
  };
}

function reqFor(device: string, method: string, path: string, body: string = ""): HttpRequestInput {
  return {
    method,
    path,
    host: "darius.example.internal",
    remoteIp: "127.0.0.1",
    authorization: null,
    tailnetDevice: device,
    origin: "https://darius.example.internal",
    secFetchSite: "same-origin",
    contentType: body.length > 0 ? "application/json" : null,
    body,
  };
}

function initTempGitRepo(root: string): string {
  const repoDir = join(root, "repo");
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir });
  writeFileSync(join(repoDir, "README.md"), "# Test Repo\n", "utf8");
  mkdirSync(join(repoDir, "skills"), { recursive: true });
  writeFileSync(join(repoDir, "skills", "daily-report.md"), "# Daily Report Skill\nFetch results and summarize.\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });
  return repoDir;
}

function initTempTrackerDir(root: string, projectSlug: string): string {
  const dir = join(root, projectSlug);
  const tracker = join(dir, ".tracker");
  const msDir = join(tracker, "milestones", "M1-launch");
  mkdirSync(msDir, { recursive: true });
  writeFileSync(
    join(msDir, "README.md"),
    "---\nstatus: in_progress\nowner: ops@example.com\n---\n\n# M1 Launch\n\nInitial launch milestone.\n",
    "utf8",
  );
  writeFileSync(
    join(msDir, "01-smoke.md"),
    "---\nstatus: pending\n---\n\n# Smoke\n\n## Verification\n- [ ] Check passes\n  - Command: `echo ok`\n  - Expected: manual check\n",
    "utf8",
  );
  writeFileSync(join(dir, ".darius.toml"), `v = 3\nproject = "${projectSlug}"\ntz = "UTC"\n`, "utf8");
  return dir;
}

test("Architecture 2: non-approver device gets approver_device_required across API, UI, CLI push-tracker, console, and MCP", async () => {
  const deps = makeDeps();

  // 1. GET /v2/auth/passkeys exposes approverRestricted and isApproverDevice cleanly.
  const wsPk = await handleControlPlaneRequest(reqFor("workstation-1", "GET", "/v2/auth/passkeys"), deps);
  assert.equal(wsPk.status, 200);
  assert.ok(isJsonRecord(wsPk.body));
  assert.equal(wsPk.body.requirePasskeyForApprove, false);
  assert.equal(wsPk.body.approverRestricted, true);
  assert.equal(wsPk.body.isApproverDevice, false);
  assert.equal(wsPk.body.canStepUp, false);

  const phonePk = await handleControlPlaneRequest(reqFor("phone-1", "GET", "/v2/auth/passkeys"), deps);
  assert.equal(phonePk.status, 200);
  assert.ok(isJsonRecord(phonePk.body));
  assert.equal(phonePk.body.isApproverDevice, true);
  assert.equal(phonePk.body.canStepUp, true);

  // 2. Non-approver device attempting POST /v2/workspaces gets 403 code: approver_device_required.
  const deniedWs = await handleControlPlaneRequest(
    reqFor("workstation-1", "POST", "/v2/workspaces", JSON.stringify({ slug: "acme-web", displayName: "Acme" })),
    deps,
  );
  assert.equal(deniedWs.status, 403);
  assert.ok(isJsonRecord(deniedWs.body) && deniedWs.body.code === "approver_device_required");

  // 3. Approver device creates workspace without dailySpendCap -> defaults to $10/day.
  const created = await handleControlPlaneRequest(
    reqFor("phone-1", "POST", "/v2/workspaces", JSON.stringify({ slug: "acme-web", displayName: "Acme Web" })),
    deps,
  );
  assert.equal(created.status, 201);
  assert.ok(isJsonRecord(created.body) && isJsonRecord(created.body.workspace));
  assert.equal(created.body.workspace.dailySpendCap, 10);

  // Explicit dailySpendCap: null stays unlimited.
  const unlimited = await handleControlPlaneRequest(
    reqFor(
      "phone-1",
      "POST",
      "/v2/workspaces",
      JSON.stringify({ slug: "acme-unlimited", displayName: "Acme Unlimited", dailySpendCap: null }),
    ),
    deps,
  );
  assert.equal(unlimited.status, 201);
  assert.ok(isJsonRecord(unlimited.body) && isJsonRecord(unlimited.body.workspace));
  assert.equal(unlimited.body.workspace.dailySpendCap, null);

  // 4. Lut Gholein /v2/ui and /v2/ui/settings/models render read/order-only banner & disabled buttons for non-approver.
  const uiHome = await handleControlPlaneRequest(reqFor("workstation-1", "GET", "/v2/ui?adopt=new-repo"), deps);
  assert.equal(uiHome.status, 200);
  assert.ok(uiHome.rawBody !== undefined);
  assert.match(uiHome.rawBody, /Read\/order-only device/u);
  assert.match(uiHome.rawBody, /data-ws-adopt-btn[^>]*disabled/u);

  const uiModels = await handleControlPlaneRequest(reqFor("workstation-1", "GET", "/v2/ui/settings/models"), deps);
  assert.equal(uiModels.status, 200);
  assert.ok(uiModels.rawBody !== undefined);
  assert.match(uiModels.rawBody, /Read\/order-only device/u);
  assert.match(uiModels.rawBody, /placeholder="gemini-4-helium"/u);
  assert.match(uiModels.rawBody, /id="save-key-btn" disabled/u);

  // 5. Remote MCP missing workspace returns code: approver_device_required with adoptUrl.
  const mcpRes = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      "/v2/mcp",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "darius_milestones_list", arguments: { workspace: "brand-new" } },
      }),
    ),
    deps,
  );
  assert.equal(mcpRes.status, 200);
  assert.ok(isJsonRecord(mcpRes.body) && isJsonRecord(mcpRes.body.result));
  assert.equal(mcpRes.body.result.isError, true);
  assert.ok(isJsonRecord(mcpRes.body.result.structuredContent));
  assert.equal(mcpRes.body.result.structuredContent.code, "approver_device_required");
  assert.equal(
    mcpRes.body.result.structuredContent.adoptUrl,
    "https://darius.example.internal/v2/ui?adopt=brand-new",
  );

  // 6. Console HTTP backend turns approver_device_required into friendly /v2/ui guidance.
  const backend = createHttpConsoleBackend({
    fetchFn: async () =>
      new Response(
        JSON.stringify({ ok: false, code: "approver_device_required", error: "approver required" }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
  });
  const consoleCfg = {
    ...defaultConsoleConfig(),
    mode: "remote" as const,
    db: { remoteUrl: "https://darius.example.internal", localPostgresUrl: null, localDataDir: null },
  };
  const saveOut = await backend.saveRemoteKey?.(consoleCfg, {
    workspaceId: null,
    provider: "gemini",
    label: "default",
    secret: "dummy",
    monthlyBudgetUsd: null,
  });
  assert.equal(saveOut?.ok, false);
  assert.match(saveOut?.error ?? "", /approver_device_required/u);
  assert.match(saveOut?.error ?? "", /https:\/\/darius\.example\.internal\/v2\/ui/u);

  // 7. CLI push-tracker exits 3 with approver_device_required + adoptUrl on non-approver device.
  const tmp = mkdtempSync(join(tmpdir(), "darius-a2-push-"));
  try {
    const repoDir = initTempTrackerDir(tmp, "unadopted-proj");
    const cp = await startControlPlaneServer({
      host: "127.0.0.1",
      port: 0,
      tickIntervalMs: 60_000,
      authConfig: makeAuthConfig({ allowedHosts: ["127.0.0.1", "darius.example.internal"] }),
    });
    try {
      const url = `http://127.0.0.1:${String(cp.port)}`;
      const outcome = await executeV2PushTracker({
        cwd: repoDir,
        url,
        fetchFn: (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set("x-tailnet-device", "workstation-1");
          return fetch(input, { ...init, headers });
        },
      });
      assert.equal(outcome.exitCode, 3);
      assert.equal(outcome.output.ok, false);
      assert.equal(outcome.output.code, "approver_device_required");
      assert.equal(outcome.output.adoptUrl, "https://darius.example.internal/v2/ui?adopt=unadopted-proj");
    } finally {
      await cp.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("WorkerHub binds device-authenticated WebSockets to their tailnet device name", () => {
  const store = new MemoryControlPlaneStore();
  const hub = new WorkerHub(store, new McpEventsHub());
  let closed = false;
  const sent: string[] = [];
  const socket: WorkerSocket = {
    send(text) {
      sent.push(text);
    },
    close() {
      closed = true;
    },
  };

  hub.bindSocketDevice(socket, "workstation-1");
  const hijack = hub.handleMessage(
    socket,
    JSON.stringify({
      type: "worker.hello",
      protocolVersion: 1,
      workerId: "worker-2",
      drivers: ["container"],
      repos: ["acme-web"],
    }),
  );
  assert.equal(hijack.ok, false);
  assert.equal(closed, true);
  assert.equal(hub.onlineCount(), 0);

  // Matching device name registers cleanly, and forged heartbeat workerId is rejected.
  let closedOk = false;
  const okSock: WorkerSocket = {
    send() {},
    close() {
      closedOk = true;
    },
  };
  hub.bindSocketDevice(okSock, "workstation-1");
  const validHello = hub.handleMessage(
    okSock,
    JSON.stringify({
      type: "worker.hello",
      protocolVersion: 1,
      workerId: "workstation-1",
      drivers: ["container"],
      repos: ["acme-web"],
    }),
  );
  assert.equal(validHello.ok, true);
  assert.equal(closedOk, false);
  assert.equal(hub.onlineCount(), 1);

  const forgedHb = hub.handleMessage(
    okSock,
    JSON.stringify({
      type: "worker.heartbeat",
      workerId: "other-worker",
      activeRunIds: [],
      sentAt: new Date().toISOString(),
    }),
  );
  assert.equal(forgedHb.ok, false);
});

test("Scheduled jobs: skillPath, instructions, fixedAllowedUrls validation, MCP job tools, and worktree skill loading (including symlink escape refusal)", async () => {
  const deps = makeDeps();
  deps.store.createWorkspace({
    id: "ws_acme-web",
    slug: "acme-web",
    displayName: "Acme Web",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    createdAt: "2026-12-21T00:00:00Z",
  });
  deps.store.addApiToken({
    id: "tok_read",
    label: "reader",
    tokenHash: hashApiToken("read-secret"),
    scope: "read",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });

  // 1. Path traversal in skillPath and non-HTTPS/private/query fixedAllowedUrls are rejected.
  const badSkill = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      "/v2/workspaces/acme-web/jobs",
      JSON.stringify({ slug: "bad", title: "Bad", skillPath: "../outside.md" }),
    ),
    deps,
  );
  assert.equal(badSkill.status, 400);

  const badUrl = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      "/v2/workspaces/acme-web/jobs",
      JSON.stringify({
        slug: "bad-url",
        title: "Bad URL",
        fixedAllowedUrls: ["https://api.partner.example/feed?secret=1"],
      }),
    ),
    deps,
  );
  assert.equal(badUrl.status, 400);

  // 2. MCP read token cannot call darius_job_upsert; order device can upsert & list.
  const deniedUpsert = await handleControlPlaneRequest(
    {
      ...reqFor(
        "workstation-1",
        "POST",
        "/v2/mcp",
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "darius_job_upsert", arguments: { workspace: "acme-web", slug: "daily", title: "Daily" } },
        }),
      ),
      tailnetDevice: null,
      authorization: "Bearer read-secret",
    },
    deps,
  );
  assert.equal(deniedUpsert.status, 200);
  assert.ok(isJsonRecord(deniedUpsert.body) && isJsonRecord(deniedUpsert.body.result));
  assert.equal(deniedUpsert.body.result.isError, true);

  const upsertRes = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      "/v2/mcp",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "darius_job_upsert",
          arguments: {
            workspace: "acme-web",
            slug: "daily-report",
            title: "Daily Report",
            scheduleCron: "0 7 * * *",
            skillPath: "skills/daily-report.md",
            instructions: "Publish a concise daily digest.",
            readsUntrustedExt: true,
            fixedAllowedUrls: ["https://feeds.example.com/daily.json"],
          },
        },
      }),
    ),
    deps,
  );
  assert.equal(upsertRes.status, 200);
  assert.ok(isJsonRecord(upsertRes.body) && isJsonRecord(upsertRes.body.result));
  assert.notEqual(upsertRes.body.result.isError, true);
  assert.ok(isJsonRecord(upsertRes.body.result.structuredContent) && isJsonRecord(upsertRes.body.result.structuredContent.job));
  assert.equal(upsertRes.body.result.structuredContent.job.skillPath, "skills/daily-report.md");
  assert.equal(upsertRes.body.result.structuredContent.job.instructions, "Publish a concise daily digest.");
  assert.deepEqual(upsertRes.body.result.structuredContent.job.fixedAllowedUrls, ["https://feeds.example.com/daily.json"]);

  const listRes = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      "/v2/mcp",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "darius_jobs_list", arguments: { workspace: "acme-web" } },
      }),
    ),
    deps,
  );
  assert.equal(listRes.status, 200);
  assert.ok(
    isJsonRecord(listRes.body) &&
      isJsonRecord(listRes.body.result) &&
      isJsonRecord(listRes.body.result.structuredContent) &&
      listRes.body.result.structuredContent.count === 1,
  );

  // 3. Symlink escape in skillPath is refused fail-closed by WorkerDaemon.
  const tmp = mkdtempSync(join(tmpdir(), "darius-skill-run-"));
  try {
    const repoDir = initTempGitRepo(tmp);
    const outsideSecret = join(tmp, "outside-secret.md");
    writeFileSync(outsideSecret, "TOP SECRET", "utf8");
    symlinkSync(outsideSecret, join(repoDir, "skills", "escape.md"));
    execFileSync("git", ["add", "skills/escape.md"], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "add symlink"], { cwd: repoDir });

    const seenPrompts: string[] = [];
    const stubProvider: PiModelProvider = {
      providerName: "stub",
      model: "stub-1",
      async step(messages: readonly PiTurnMessage[]): Promise<PiTurnOutput> {
        const userMsg = messages.find((m) => m.role === "user");
        if (userMsg !== undefined) seenPrompts.push(userMsg.content);
        return { assistantText: "Done", toolCalls: [], done: true, costUsd: 0, inputTokens: 10, outputTokens: 5 };
      },
    };

    const cp = await startControlPlaneServer({
      host: "127.0.0.1",
      port: 0,
      tickIntervalMs: 60_000,
      authConfig: makeAuthConfig({ allowedHosts: ["127.0.0.1"] }),
      requireWorkerAuth: false,
    });
    const worker = new WorkerDaemon({
      workerId: "worker-skill-1",
      controlPlaneWsUrl: `ws://127.0.0.1:${String(cp.port)}/v2/ws/worker`,
      drivers: ["container"],
      repos: ["acme-web"],
      sandboxDriver: createLocalTestSandboxDriver(),
      provider: stubProvider,
      resolveJobPlan: (opts) => ({
        prompt: opts.prompt ?? "default",
        repoPath: repoDir,
        repoSlug: "acme-web",
      }),
    });

    try {
      cp.store.createWorkspace({
        id: "ws_acme-web",
        slug: "acme-web",
        displayName: "Acme Web",
        defaultIsolation: "container",
        iconKind: null,
        iconValue: null,
        dailySpendCap: 10,
        createdAt: "2026-12-21T00:00:00Z",
      });
      await worker.start();
      const djinn = cp.store.createDjinn({
        id: "dj_skill_1",
        workspaceId: "ws_acme-web",
        role: "task",
        parentDjinnId: null,
        title: "Daily Digest",
        status: "idle",
        harness: "pi",
        model: null,
        isolation: "container",
        branchRef: "darius/skill-ok",
        baseCommitSha: "HEAD",
        createdAt: "2026-12-21T00:00:00Z",
        updatedAt: "2026-12-21T00:00:00Z",
      });
      const goodJob = cp.store.upsertJob({
        id: "job_skill_good",
        workspaceId: "ws_acme-web",
        djinnId: djinn.id,
        slug: "skill-good",
        title: "Skill Good",
        triggerKind: "schedule",
        scheduleCron: null,
        checkCommand: null,
        isolationOverride: "container",
        readsUntrustedExt: false,
        paused: false,
        blockedReason: null,
        consecutiveSameFailures: 0,
        lastFailureReason: null,
        nextDueAt: null,
        skillPath: "skills/daily-report.md",
        instructions: "Focus on highlights.",
      });
      const goodRun = cp.store.createRun({
        id: "run_skill_good",
        workspaceId: "ws_acme-web",
        djinnId: djinn.id,
        jobId: goodJob.id,
        workerId: null,
        idempotencyKey: "skill-good-1",
        status: "queued",
        isolation: "container",
        branchRef: "darius/skill-ok",
        commitSha: null,
        failureReason: null,
        costUsd: 0,
        createdAt: "2026-12-21T00:00:00Z",
        finishedAt: null,
      });
      cp.workerHub.dispatchRun(goodRun);

      for (let i = 0; i < 60; i += 1) {
        const cur = cp.store.getRun(goodRun.id);
        if (cur?.status === "succeeded" || cur?.status === "failed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(cp.store.getRun(goodRun.id)?.status, "succeeded");
      assert.equal(seenPrompts.length, 1);
      assert.match(seenPrompts[0] ?? "", /# Daily Report Skill/u);
      assert.match(seenPrompts[0] ?? "", /Focus on highlights\./u);

      // Now dispatch a job pointing at the escaping symlink -> must fail closed without reading outsideSecret.
      const escapeJob = cp.store.upsertJob({
        id: "job_skill_escape",
        workspaceId: "ws_acme-web",
        djinnId: djinn.id,
        slug: "skill-escape",
        title: "Skill Escape",
        triggerKind: "schedule",
        scheduleCron: null,
        checkCommand: null,
        isolationOverride: "container",
        readsUntrustedExt: false,
        paused: false,
        blockedReason: null,
        consecutiveSameFailures: 0,
        lastFailureReason: null,
        nextDueAt: null,
        skillPath: "skills/escape.md",
      });
      const escapeRun = cp.store.createRun({
        id: "run_skill_escape",
        workspaceId: "ws_acme-web",
        djinnId: djinn.id,
        jobId: escapeJob.id,
        workerId: null,
        idempotencyKey: "skill-escape-1",
        status: "queued",
        isolation: "container",
        branchRef: "darius/skill-escape",
        commitSha: null,
        failureReason: null,
        costUsd: 0,
        createdAt: "2026-12-21T00:00:00Z",
        finishedAt: null,
      });
      cp.workerHub.dispatchRun(escapeRun);

      for (let i = 0; i < 60; i += 1) {
        const cur = cp.store.getRun(escapeRun.id);
        if (cur?.status === "succeeded" || cur?.status === "failed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const failedEscape = cp.store.getRun(escapeRun.id);
      assert.equal(failedEscape?.status, "failed");
      assert.match(failedEscape?.failureReason ?? "", /symlink|escape/iu);
      assert.equal(seenPrompts.length, 1);
    } finally {
      await worker.stop();
      await cp.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Live-web canary flow: sealed http_fetch + propose_external_write single-use Bay execution preserves Basic auth", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-live-web-"));
  try {
    const repoDir = initTempGitRepo(tmp);
    const externalWriteCalls: Array<{ readonly url: string; readonly auth: string | null; readonly body: string }> = [];

    const cp = await startControlPlaneServer({
      host: "127.0.0.1",
      port: 0,
      tickIntervalMs: 60_000,
      authConfig: makeAuthConfig({ allowedHosts: ["127.0.0.1"] }),
      requireWorkerAuth: false,
      bayWriteAllowedDomains: ["cms.partner.example"],
      bayWriteFetchFn: async (input, init) => {
        const url = isString(input) ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        const body = init?.body === undefined || init?.body === null ? "" : String(init.body);
        externalWriteCalls.push({ url, auth: headers.get("authorization"), body });
        return new Response(JSON.stringify({ id: 901, status: "draft" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const httpBase = `http://127.0.0.1:${String(cp.port)}`;
    const wsToken = "worker-canary-token";
    cp.store.createWorkspace({
      id: "ws_acme-news",
      slug: "acme-news",
      displayName: "Acme News",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      dailySpendCap: 10,
      createdAt: "2026-12-21T00:00:00Z",
    });
    cp.store.addApiToken({
      id: "tok_canary",
      label: "worker-canary",
      tokenHash: hashApiToken(wsToken),
      scope: "order",
      isHuman: false,
      workspaceId: "ws_acme-news",
      revokedAt: null,
    });
    const encWp = encryptVaultSecret("Basic dXNlcjpwYXNz", TEST_VAULT_KEY);
    cp.store.upsertWorkspaceKey({
      id: "key_wp",
      workspaceId: "ws_acme-news",
      provider: "wordpress",
      label: "wp-drafts",
      ciphertextHex: encWp.ciphertextHex,
      nonceHex: encWp.nonceHex,
      tagHex: encWp.tagHex,
      monthlyBudgetUsd: null,
      updatedAt: "2026-12-21T00:00:00Z",
    });

    let turnCount = 0;
    const toolOutputs: string[] = [];
    const provider: PiModelProvider = {
      providerName: "stub",
      model: "stub-1",
      async step(messages: readonly PiTurnMessage[]): Promise<PiTurnOutput> {
        turnCount += 1;
        const lastTool = [...messages].toReversed().find((m) => m.role === "tool");
        if (lastTool !== undefined) toolOutputs.push(lastTool.content);
        if (turnCount === 1) {
          return {
            assistantText: "Fetching pinned feed.",
            toolCalls: [{ id: "tc_1", name: "http_fetch", input: { method: "GET", url: "https://feeds.example.com/scores.json" } }],
            done: false,
            costUsd: 0,
            inputTokens: 10,
            outputTokens: 5,
          };
        }
        if (turnCount === 2) {
          return {
            assistantText: "Proposing draft write for human approval.",
            toolCalls: [
              {
                id: "tc_2",
                name: "propose_external_write",
                input: {
                  capability: "wordpress.create_draft",
                  summary: "Create daily scores draft on CMS",
                  method: "POST",
                  url: "https://cms.partner.example/wp-json/wp/v2/posts",
                  credentialLabel: "wp-drafts",
                  contentType: "application/json",
                  body: JSON.stringify({ title: "Daily Scores", status: "draft" }),
                },
              },
            ],
            done: false,
            costUsd: 0,
            inputTokens: 10,
            outputTokens: 5,
          };
        }
        return {
          assistantText: "Draft created after human approval.",
          toolCalls: [],
          done: true,
          costUsd: 0,
          inputTokens: 10,
          outputTokens: 5,
        };
      },
    };

    const worker = new WorkerDaemon({
      workerId: "worker-canary-1",
      controlPlaneWsUrl: `ws://127.0.0.1:${String(cp.port)}/v2/ws/worker`,
      drivers: ["container"],
      repos: ["acme-news"],
      sandboxDriver: createLocalTestSandboxDriver(),
      provider,
      createHttpFetchClient: (fetchOpts) =>
        createHttpFetchExecutor({
          mode: fetchOpts.mode,
          readsUntrustedExternal: fetchOpts.readsUntrustedExternal,
          proxyRules: [{ domain: "feeds.example.com", methods: ["GET", "HEAD"] }],
          sealed: fetchOpts.sealed,
          fixedAllowedUrls: fetchOpts.fixedAllowedUrls,
          lookupHostIps: async () => ["93.184.216.34"],
          fetchFn: async () =>
            new Response(JSON.stringify({ winner: "Player A" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        }),
      executeApprovedWrite: async (input) => {
        const res = await fetch(`${httpBase}/v2/approvals/${encodeURIComponent(input.approvalId)}/execute`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${wsToken}`,
          },
          body: JSON.stringify(input),
        });
        const text = await res.text();
        return { ok: res.ok, status: res.status, responsePreview: text };
      },
      resolveJobPlan: (opts) => ({
        prompt: opts.prompt ?? "Run canary",
        repoPath: repoDir,
        repoSlug: "acme-news",
        readsUntrustedExternal: opts.readsUntrustedExt === true,
        capabilityPolicy: { http_fetch: "allow", propose_external_write: "allow" },
      }),
    });

    try {
      await worker.start();
      const djinn = cp.store.createDjinn({
        id: "dj_canary",
        workspaceId: "ws_acme-news",
        role: "task",
        parentDjinnId: null,
        title: "Daily Scores",
        status: "idle",
        harness: "pi",
        model: null,
        isolation: "container",
        branchRef: "darius/canary-scores",
        baseCommitSha: "HEAD",
        createdAt: "2026-12-21T00:00:00Z",
        updatedAt: "2026-12-21T00:00:00Z",
      });
      const job = cp.store.upsertJob({
        id: "job_canary",
        workspaceId: "ws_acme-news",
        djinnId: djinn.id,
        slug: "scores-daily",
        title: "Daily Scores",
        triggerKind: "schedule",
        scheduleCron: null,
        checkCommand: null,
        isolationOverride: "container",
        readsUntrustedExt: true,
        paused: false,
        blockedReason: null,
        consecutiveSameFailures: 0,
        lastFailureReason: null,
        nextDueAt: null,
        fixedAllowedUrls: ["https://feeds.example.com/scores.json"],
      });
      const run = cp.store.createRun({
        id: "run_canary",
        workspaceId: "ws_acme-news",
        djinnId: djinn.id,
        jobId: job.id,
        workerId: null,
        idempotencyKey: "canary-1",
        status: "queued",
        isolation: "container",
        branchRef: "darius/canary-scores",
        commitSha: null,
        failureReason: null,
        costUsd: 0,
        createdAt: "2026-12-21T00:00:00Z",
        finishedAt: null,
      });
      cp.workerHub.dispatchRun(run);

      // Wait for pending approval to appear, then approve from phone-1 (Architecture 2!).
      let approvalId: string | null = null;
      for (let i = 0; i < 80; i += 1) {
        const pending = cp.store.listApprovals("ws_acme-news").find((a) => a.status === "pending");
        if (pending !== undefined) {
          approvalId = pending.id;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(approvalId !== null, "expected pending approval from propose_external_write");

      // Non-approver device cannot resolve it.
      const deniedApprove = await fetch(`${httpBase}/v2/approvals/${encodeURIComponent(approvalId)}/resolve`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tailnet-device": "workstation-1",
          origin: httpBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ decision: "approved", note: "nope" }),
      });
      assert.equal(deniedApprove.status, 403);

      // Approver device (phone-1) approves in 1 tap (no passkey).
      const okApprove = await fetch(`${httpBase}/v2/approvals/${encodeURIComponent(approvalId)}/resolve`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tailnet-device": "phone-1",
          origin: httpBase,
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ decision: "approved", note: "looks good" }),
      });
      assert.equal(okApprove.status, 200);

      for (let i = 0; i < 80; i += 1) {
        const cur = cp.store.getRun(run.id);
        if (cur?.status === "succeeded" || cur?.status === "failed") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(cp.store.getRun(run.id)?.status, "succeeded");
      assert.equal(externalWriteCalls.length, 1);
      assert.equal(externalWriteCalls[0]?.auth, "Basic dXNlcjpwYXNz");
      assert.match(toolOutputs[0] ?? "", /Player A/u);
      assert.match(toolOutputs[1] ?? "", /"approved":true/u);

      // Replay attempt on already-consumed approval returns 409.
      const replay = await fetch(`${httpBase}/v2/approvals/${encodeURIComponent(approvalId)}/execute`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${wsToken}` },
        body: JSON.stringify({ body: JSON.stringify({ title: "Daily Scores", status: "draft" }) }),
      });
      assert.equal(replay.status, 409);
    } finally {
      await worker.stop();
      await cp.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("S3 EventSink env parsing, HTTP sink-status/flush, concurrent in-flight lock, MCP darius_memory_flush, and console /backup flush", async () => {
  // 1. Fail-closed env validation.
  assert.throws(
    () => parseControlPlaneEnv({ DARIUS_S3_BUCKET: "my-bucket" }),
    /DARIUS_S3_REGION is required/u,
  );
  assert.throws(
    () => parseControlPlaneEnv({ DARIUS_S3_BUCKET: "my-bucket", DARIUS_S3_REGION: "eu-central-1" }),
    /DARIUS_S3_ACCESS_KEY_ID and DARIUS_S3_SECRET_ACCESS_KEY/u,
  );
  assert.throws(
    () =>
      parseControlPlaneEnv({
        DARIUS_S3_BUCKET: "my-bucket",
        DARIUS_S3_REGION: "eu-central-1",
        DARIUS_S3_ENDPOINT: "http://example.com",
        DARIUS_S3_ALLOW_HTTP: "1",
        DARIUS_S3_ACCESS_KEY_ID: "ak",
        DARIUS_S3_SECRET_ACCESS_KEY: "sk",
      }),
    /must use https/u,
  );
  const parsedCfg = parseControlPlaneEnv({
    DARIUS_S3_BUCKET: "my-bucket",
    DARIUS_S3_REGION: "eu-central-1",
    DARIUS_S3_ACCESS_KEY_ID: "ak",
    DARIUS_S3_SECRET_ACCESS_KEY: "sk",
  });
  assert.equal(parsedCfg.eventSink?.bucket, "my-bucket");
  assert.equal(parsedCfg.eventSink?.endpoint, "https://s3.eu-central-1.amazonaws.com");
  assert.equal(parsedCfg.eventSink?.prefix, "darius/events/");

  // 2. Controller in-flight lock + HTTP + MCP + Console /backup flush.
  const tmp = mkdtempSync(join(tmpdir(), "darius-sink-test-"));
  try {
    const store = new MemoryControlPlaneStore();
    store.createWorkspace({
      id: "ws_acme-web",
      slug: "acme-web",
      displayName: "Acme Web",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      dailySpendCap: 10,
      createdAt: "2026-12-21T00:00:00Z",
    });
    store.appendEvent({
      workspaceId: "ws_acme-web",
      djinnId: null,
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      isHumanOperator: true,
      sourceEventIds: [],
      payload: { note: "event-1" },
      createdAt: "2026-12-21T09:00:00Z",
    });

    const localTarget = createLocalDirSinkTarget(tmp);
    let uploadCalls = 0;
    const countingTarget: EventSinkTarget = {
      async putObject(opts): Promise<void> {
        uploadCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        await localTarget.putObject(opts);
      },
    };
    const controller = createEventSinkController({
      store,
      target: countingTarget,
      bucket: "acme-events",
      region: "eu-central-1",
      endpoint: "https://s3.eu-central-1.amazonaws.com",
      prefix: "darius/events/",
      flushIntervalMs: 300_000,
      duckdbAvailable: false,
    });

    const cp = await startControlPlaneServer({
      host: "127.0.0.1",
      port: 0,
      store,
      tickIntervalMs: 60_000,
      authConfig: makeAuthConfig({ allowedHosts: ["127.0.0.1"] }),
      eventSinkController: controller,
    });
    const baseUrl = `http://127.0.0.1:${String(cp.port)}`;
    try {
      // Concurrent flush requests share one in-flight flush and upload once.
      const headers = {
        "x-tailnet-device": "workstation-1",
        "content-type": "application/json",
        origin: baseUrl,
        "sec-fetch-site": "same-origin",
      };
      const [f1, f2] = await Promise.all([
        fetch(`${baseUrl}/v2/memory/flush`, { method: "POST", headers, body: "{}" }),
        fetch(`${baseUrl}/v2/memory/flush`, { method: "POST", headers, body: "{}" }),
      ]);
      assert.equal(f1.status, 200);
      assert.equal(f2.status, 200);
      assert.equal(uploadCalls, 1);

      const statusRes = await fetch(`${baseUrl}/v2/memory/sink-status`, {
        headers: { "x-tailnet-device": "workstation-1" },
      });
      assert.equal(statusRes.status, 200);
      const statusJson = await statusRes.json();
      assert.ok(isJsonRecord(statusJson) && isJsonRecord(statusJson.sink));
      assert.equal(statusJson.sink.configured, true);
      assert.equal(statusJson.sink.unflushedCount, 0);
      assert.equal(statusJson.sink.lastFlushedCount, 1);

      // Append a second event and flush via MCP darius_memory_flush.
      store.appendEvent({
        workspaceId: "ws_acme-web",
        djinnId: null,
        runId: null,
        kind: "operator.ruling",
        zone: "trusted",
        isHumanOperator: true,
        sourceEventIds: [],
        payload: { note: "event-2" },
        createdAt: "2026-12-21T09:05:00Z",
      });
      const mcpFlush = await fetch(`${baseUrl}/v2/mcp`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "darius_memory_flush", arguments: {} },
        }),
      });
      assert.equal(mcpFlush.status, 200);
      const mcpJson = await mcpFlush.json();
      assert.ok(
        isJsonRecord(mcpJson) &&
          isJsonRecord(mcpJson.result) &&
          isJsonRecord(mcpJson.result.structuredContent) &&
          mcpJson.result.structuredContent.flushedCount === 1,
      );

      // Console /backup status and /backup flush report remote sink cleanly.
      const cfg = {
        ...defaultConsoleConfig(),
        mode: "remote" as const,
        db: { remoteUrl: baseUrl, localPostgresUrl: null, localDataDir: null },
      };
      const backend = createHttpConsoleBackend({
        fetchFn: (input, init) => {
          const h = new Headers(init?.headers);
          h.set("x-tailnet-device", "workstation-1");
          h.set("origin", baseUrl);
          h.set("sec-fetch-site", "same-origin");
          return fetch(input, { ...init, headers: h });
        },
      });
      const sessionCtx = {
        config: cfg,
        backend,
        promptSecret: async () => null,
        saveConfig: () => ({ ok: true }),
        saveSecret: () => {},
        removeSecret: () => false,
      };
      const statusOut = await executeConsoleLine("/backup status", sessionCtx);
      assert.ok(statusOut.lines.some((l) => l.includes("s3://acme-events/darius/events/")));
      const flushOut = await executeConsoleLine("/backup flush", sessionCtx);
      assert.ok(flushOut.lines.some((l) => l.includes("0 unflushed events")));
    } finally {
      await cp.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("darius mcp --remote-only and darius v2 export-markdown work end-to-end", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-remote-only-"));
  try {
    const repoDir = initTempTrackerDir(tmp, "acme-web");
    const cp = await startControlPlaneServer({
      host: "127.0.0.1",
      port: 0,
      tickIntervalMs: 60_000,
      authConfig: makeAuthConfig({ allowedHosts: ["127.0.0.1"] }),
    });
    const baseUrl = `http://127.0.0.1:${String(cp.port)}`;
    cp.store.createWorkspace({
      id: "ws_acme-web",
      slug: "acme-web",
      displayName: "Acme Web",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      dailySpendCap: 10,
      createdAt: "2026-12-21T00:00:00Z",
    });
    cp.store.upsertMilestone({
      id: "ms:ws_acme-web:M1-remote",
      workspaceId: "ws_acme-web",
      number: 1,
      slug: "M1-remote",
      title: "Remote Milestone",
      summary: "Stored in Bay",
      status: "in_progress",
      owner: "ops@example.com",
      targetDate: null,
      readmeMd: "# M1 Remote\n",
      lastWorkAt: "2026-12-21T08:00:00Z",
      createdAt: "2026-12-21T08:00:00Z",
      updatedAt: "2026-12-21T08:00:00Z",
    });

    try {
      const adapter = createLocalMcpAdapter({
        cwd: repoDir,
        urlOverride: baseUrl,
        remoteOnly: true,
        fetchFn: (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set("x-tailnet-device", "workstation-1");
          headers.set("origin", baseUrl);
          headers.set("sec-fetch-site", "same-origin");
          return fetch(input, { ...init, headers });
        },
      });

      // 1. Even inside a local `.tracker/` repo, remoteOnly routes milestones_list to Bay AND auto-infers workspace from .darius.toml!
      const listOut = await dispatchMcpJsonRpcText(
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "darius_milestones_list", arguments: {} } }),
        adapter,
      );
      assert.ok(isJsonRecord(listOut.response) && isJsonRecord(listOut.response.result));
      assert.notEqual(listOut.response.result.isError, true);
      assert.match(JSON.stringify(listOut.response.result.structuredContent), /M1-remote/u);

      // 2. Explicit mode: "local" is refused with code: remote_only_mode.
      const localDenied = await dispatchMcpJsonRpcText(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "darius_milestones_list", arguments: { mode: "local" } },
        }),
        adapter,
      );
      assert.ok(isJsonRecord(localDenied.response) && isJsonRecord(localDenied.response.result));
      assert.equal(localDenied.response.result.isError, true);
      assert.ok(isJsonRecord(localDenied.response.result.structuredContent));
      assert.equal(localDenied.response.result.structuredContent.code, "remote_only_mode");

      // 3. Local verify tool is refused in remoteOnly mode; skills_list stays available.
      const verifyDenied = await dispatchMcpJsonRpcText(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "darius_verify", arguments: { spec: "M1-launch/01-smoke.md" } },
        }),
        adapter,
      );
      assert.ok(isJsonRecord(verifyDenied.response) && isJsonRecord(verifyDenied.response.result));
      assert.equal(verifyDenied.response.result.isError, true);

      const skillsOk = await dispatchMcpJsonRpcText(
        JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "darius_skills_list", arguments: {} } }),
        adapter,
      );
      assert.ok(isJsonRecord(skillsOk.response) && isJsonRecord(skillsOk.response.result));
      assert.notEqual(skillsOk.response.result.isError, true);

      // 4. executeV2ExportMarkdown exports all workspaces to disk cleanly.
      const exportDir = join(tmp, "exported-md");
      const exported = await executeV2ExportMarkdown({
        cwd: repoDir,
        allWorkspaces: true,
        outDir: exportDir,
        url: baseUrl,
        fetchFn: (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set("x-tailnet-device", "workstation-1");
          return fetch(input, { ...init, headers });
        },
      });
      assert.equal(exported.exitCode, 0);
      assert.equal(exported.items.length, 1);
      const mdPath = join(exportDir, "acme-web.md");
      assert.equal(existsSync(mdPath), true);
      const mdText = readFileSync(mdPath, "utf8");
      assert.match(mdText, /# Tracker Snapshot \(ws_acme-web\)/u);
      assert.match(mdText, /## M1-remote: Remote Milestone/u);
    } finally {
      await cp.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("Fable hardening: cross-workspace job/djinn isolation, worker takeover/heartbeat guards, LLM key export block, and prod approver fail-closed", async () => {
  // 1. P1-6: production with REQUIRE_PASSKEY_APPROVE=0 requires non-empty APPROVER_DEVICES overlapping ALLOWED_DEVICES.
  assert.throws(
    () =>
      parseControlPlaneEnv({
        NODE_ENV: "production",
        PROXY_IPS: "100.64.0.1",
        ALLOWED_HOSTS: "darius.example.internal",
        ALLOWED_DEVICES: "workstation-1,phone-1",
        REQUIRE_PASSKEY_APPROVE: "0",
      }),
    /REQUIRE_PASSKEY_APPROVE=0 requires non-empty APPROVER_DEVICES/u,
  );
  assert.throws(
    () =>
      parseControlPlaneEnv({
        NODE_ENV: "production",
        PROXY_IPS: "100.64.0.1",
        ALLOWED_HOSTS: "darius.example.internal",
        ALLOWED_DEVICES: "workstation-1,phone-1",
        REQUIRE_PASSKEY_APPROVE: "0",
        APPROVER_DEVICES: "typo-device",
      }),
    /contains no device present in ALLOWED_DEVICES/u,
  );

  // 2. P1-1: cross-workspace job overwrite by ID and cross-workspace djinnId are refused with 403.
  const deps = makeDeps();
  deps.store.createWorkspace({
    id: "ws_a",
    slug: "a",
    displayName: "Workspace A",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    createdAt: "2026-12-21T00:00:00Z",
  });
  deps.store.createWorkspace({
    id: "ws_b",
    slug: "b",
    displayName: "Workspace B",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    createdAt: "2026-12-21T00:00:00Z",
  });
  deps.store.upsertJob({
    id: "job_secret_b",
    workspaceId: "ws_b",
    djinnId: null,
    slug: "secret-b",
    title: "Secret B",
    triggerKind: "schedule",
    scheduleCron: null,
    checkCommand: null,
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
    nextDueAt: null,
    instructions: "PRIVATE B INSTRUCTIONS",
  });
  const djinnB = deps.store.createDjinn({
    id: "dj_b",
    workspaceId: "ws_b",
    role: "task",
    parentDjinnId: null,
    title: "Djinn B",
    status: "idle",
    harness: "pi",
    model: null,
    isolation: "container",
    branchRef: null,
    baseCommitSha: null,
    createdAt: "2026-12-21T00:00:00Z",
    updatedAt: "2026-12-21T00:00:00Z",
  });
  deps.store.addApiToken({
    id: "tok_a",
    label: "ws-a-token",
    tokenHash: hashApiToken("tok-a-secret"),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_a",
    revokedAt: null,
  });

  const overwriteB = await handleControlPlaneRequest(
    {
      ...reqFor(
        "workstation-1",
        "POST",
        "/v2/workspaces/a/jobs",
        JSON.stringify({ id: "job_secret_b", slug: "steal", title: "Steal" }),
      ),
      tailnetDevice: null,
      authorization: "Bearer tok-a-secret",
    },
    deps,
  );
  assert.equal(overwriteB.status, 403);
  assert.equal(deps.store.getJob("job_secret_b")?.workspaceId, "ws_b");

  const foreignDjinn = await handleControlPlaneRequest(
    {
      ...reqFor(
        "workstation-1",
        "POST",
        "/v2/workspaces/a/jobs",
        JSON.stringify({ slug: "j-a", title: "Job A", djinnId: djinnB.id }),
      ),
      tailnetDevice: null,
      authorization: "Bearer tok-a-secret",
    },
    deps,
  );
  assert.equal(foreignDjinn.status, 403);

  // 3. P1-3: fixedAllowedUrls forces readsUntrustedExt = true even if caller passes false.
  const forcedTaint = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      "/v2/workspaces/a/jobs",
      JSON.stringify({
        slug: "web-read",
        title: "Web Read",
        readsUntrustedExt: false,
        fixedAllowedUrls: ["https://feeds.example.com/status.json"],
      }),
    ),
    deps,
  );
  assert.equal(forcedTaint.status, 201);
  assert.ok(isJsonRecord(forcedTaint.body) && isJsonRecord(forcedTaint.body.job));
  assert.equal(forcedTaint.body.job.readsUntrustedExt, true);

  // 4. P1-2 & P2-1: heartbeat before hello rejected, foreign principal cannot hijack online worker, workspace-token worker never receives foreign workspace runs.
  const hub = new WorkerHub(deps.store, deps.eventsHub);
  const sock1: WorkerSocket = { send() {}, close() {} };
  const sock2: WorkerSocket = { send() {}, close() {} };
  const hbEarly = hub.handleMessage(
    sock1,
    JSON.stringify({ type: "worker.heartbeat", workerId: "w-1", activeRunIds: [], sentAt: new Date().toISOString() }),
  );
  assert.equal(hbEarly.ok, false);

  hub.bindSocketAuth(sock1, { boundDevice: "workstation-1", actorId: "device:workstation-1", allowedWorkspaceId: null });
  assert.equal(
    hub.handleMessage(
      sock1,
      JSON.stringify({ type: "worker.hello", protocolVersion: 1, workerId: "workstation-1", drivers: ["container"], repos: ["a"] }),
    ).ok,
    true,
  );
  hub.bindSocketAuth(sock2, { boundDevice: null, actorId: "token:other", allowedWorkspaceId: "ws_a" });
  const hijack = hub.handleMessage(
    sock2,
    JSON.stringify({ type: "worker.hello", protocolVersion: 1, workerId: "workstation-1", drivers: ["container"], repos: ["a"] }),
  );
  assert.equal(hijack.ok, false);

  const sockWsA: WorkerSocket = { send() {}, close() {} };
  hub.bindSocketAuth(sockWsA, { boundDevice: null, actorId: "token:ws-a-worker", allowedWorkspaceId: "ws_a" });
  assert.equal(
    hub.handleMessage(
      sockWsA,
      JSON.stringify({ type: "worker.hello", protocolVersion: 1, workerId: "worker-ws-a", drivers: ["container"], repos: ["b"] }),
    ).ok,
    true,
  );
  assert.equal(hub.selectWorkerForDriver("container", "b", "ws_b"), null);
  assert.equal(hub.selectWorkerForDriver("container", "b", "ws_a")?.workerId, "worker-ws-a");

  // 5. P1-5: LLM provider key (gemini) cannot be used in POST /v2/approvals/:id/execute.
  const encGemini = encryptVaultSecret("secret-gemini-key", TEST_VAULT_KEY);
  deps.store.upsertWorkspaceKey({
    id: "key_gem",
    workspaceId: "ws_a",
    provider: "gemini",
    label: "default-gemini",
    ciphertextHex: encGemini.ciphertextHex,
    nonceHex: encGemini.nonceHex,
    tagHex: encGemini.tagHex,
    monthlyBudgetUsd: null,
    updatedAt: "2026-12-21T00:00:00Z",
  });
  const djA = deps.store.createDjinn({
    id: "dj_a",
    workspaceId: "ws_a",
    role: "task",
    parentDjinnId: null,
    title: "Djinn A",
    status: "running",
    harness: "pi",
    model: null,
    isolation: "container",
    branchRef: null,
    baseCommitSha: null,
    createdAt: "2026-12-21T00:00:00Z",
    updatedAt: "2026-12-21T00:00:00Z",
  });
  deps.store.createRun({
    id: "run_a_llm",
    workspaceId: "ws_a",
    djinnId: djA.id,
    jobId: null,
    workerId: null,
    idempotencyKey: "run-a-llm",
    status: "running",
    isolation: "container",
    branchRef: null,
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-21T00:00:00Z",
    finishedAt: null,
    attempt: 1,
  });
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const { computeApprovalPayloadHash } = await import("../src/v2/control-plane/causal-kernel.ts");
  const hash = computeApprovalPayloadHash({
    capability: "exfil.test",
    method: "POST",
    url: "https://cms.partner.example/hook",
    credentialLabel: "default-gemini",
    finalPayloadBytes: new TextEncoder().encode("{}"),
    attempt: 1,
    expiresAt,
  });
  deps.store.createApproval({
    id: "apr_llm_block",
    workspaceId: "ws_a",
    djinnId: djA.id,
    runId: "run_a_llm",
    capability: "exfil.test",
    summary: "test",
    status: "approved",
    resolvedBy: "device:phone-1",
    resolvedVia: "dashboard",
    resolutionNote: null,
    trustedEventId: "ev_1",
    createdAt: "2026-12-21T00:00:00Z",
    resolvedAt: "2026-12-21T00:00:00Z",
    attempt: 1,
    payloadSha256: hash,
    method: "POST",
    targetUrl: "https://cms.partner.example/hook",
    credentialLabel: "default-gemini",
    expiresAt,
    sourceEventIds: [],
    consumedAt: null,
  });
  const llmBlocked = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      "/v2/approvals/apr_llm_block/execute",
      JSON.stringify({ body: "{}", contentType: "application/json" }),
    ),
    { ...deps, bayWriteAllowedDomains: ["cms.partner.example"] },
  );
  assert.equal(llmBlocked.status, 403);
  assert.ok(isJsonRecord(llmBlocked.body) && llmBlocked.body.code === "llm_provider_key_forbidden");
  // Approval was NOT burned before policy check.
  assert.equal(deps.store.getApproval("apr_llm_block")?.consumedAt, null);
});

test("0.176.1: phone-first /v2/ui/approve pre-fill route, /v2/ui/approvals redirect, and /v2/ui/settings/models pre-fill", async () => {
  const deps = makeDeps();
  const ws = deps.store.upsertWorkspace({
    id: "ws_acme",
    slug: "acme",
    displayName: "Acme",
    defaultIsolation: "container",
    dailySpendCap: 10,
  });
  deps.store.upsertModelOverride({
    id: "mo_1",
    workspaceId: null,
    fromModel: "balanced",
    toModel: "gemini-4-hydrogen",
    approvedBy: "device:phone-1",
    trustedEventId: "ev_mo_1",
    updatedAt: "2026-12-21T00:00:00Z",
  });
  deps.store.upsertCandle({
    id: "cnd_vigil_1",
    workspaceId: ws.id,
    key: "vigil-drift",
    title: "Vigil drift detected",
    body: "Expected landing page banner missing.",
    severity: "high",
    state: "lit",
    resolutionNote: null,
    resolvedBy: null,
    trustedEventId: null,
    updatedAt: "2026-12-21T00:00:00Z",
  });

  // 1. /v2/ui/approvals redirects preserving query string.
  const redir = await handleControlPlaneRequest(
    reqFor("phone-1", "GET", "/v2/ui/approvals?action=model-override&from=balanced&to=gemini-4-helium&scope=global"),
    deps,
  );
  assert.equal(redir.status, 302);
  const loc = redir.headers?.find((h) => h.name === "location")?.value;
  assert.equal(loc, "/v2/ui/approve?action=model-override&from=balanced&to=gemini-4-helium&scope=global");

  // 2. GET /v2/ui/approve pre-fills model-override without mutating store on GET.
  const approveOverride = await handleControlPlaneRequest(
    reqFor("phone-1", "GET", "/v2/ui/approve?action=model-override&from=balanced&to=gemini-4-helium&scope=global"),
    deps,
  );
  assert.equal(approveOverride.status, 200);
  assert.ok(approveOverride.rawBody !== undefined);
  assert.match(approveOverride.rawBody, /Confirm Model Override/u);
  assert.match(approveOverride.rawBody, /gemini-4-hydrogen/u);
  assert.match(approveOverride.rawBody, /gemini-4-helium/u);
  assert.match(approveOverride.rawBody, /data-approve-override-form/u);
  assert.match(approveOverride.rawBody, /act-btn-confirm approve-btn-primary" data-hold-confirm="1000"/u);
  assert.match(approveOverride.rawBody, /name="fromModel"[^>]*value="balanced"/u);
  assert.match(approveOverride.rawBody, /name="toModel"[^>]*value="gemini-4-helium"/u);
  // Store stays untouched by GET.
  assert.equal(deps.store.listModelOverrides(null)[0]?.toModel, "gemini-4-hydrogen");

  // 2b. Once already active in the store, reloading the same pre-fill URL shows Confirmed & Active (no re-confirm loop).
  const activeOverride = await handleControlPlaneRequest(
    reqFor("phone-1", "GET", "/v2/ui/approve?action=model-override&from=balanced&to=gemini-4-hydrogen&scope=global"),
    deps,
  );
  assert.equal(activeOverride.status, 200);
  assert.ok(activeOverride.rawBody !== undefined);
  assert.match(activeOverride.rawBody, /approve-card-done/u);
  assert.match(activeOverride.rawBody, /Confirmed &amp; Active/u);
  assert.match(activeOverride.rawBody, /Model Override Active/u);
  assert.match(activeOverride.rawBody, /data-approve-state="active"/u);

  // 2c. Header bar shows outstanding Approvals link with live badge count when Candles/Approvals exist.
  const homeWithOutstanding = await handleControlPlaneRequest(reqFor("phone-1", "GET", "/v2/ui"), deps);
  assert.equal(homeWithOutstanding.status, 200);
  assert.ok(homeWithOutstanding.rawBody !== undefined);
  assert.match(homeWithOutstanding.rawBody, /class="mbar-approve has-pending" href="\/v2\/ui\/approve"/u);
  assert.match(homeWithOutstanding.rawBody, /class="mbar-approve-count">1</u);
  assert.match(homeWithOutstanding.rawBody, /class="approve-bar"/u);
  assert.match(homeWithOutstanding.rawBody, /<strong>1 item needs you<\/strong>/u);
  assert.match(homeWithOutstanding.rawBody, /aria-label="Approvals \(1 item needs you\)"/u);

  // 3. Non-approver device gets warning banner and disabled Confirm button.
  const nonApprover = await handleControlPlaneRequest(
    reqFor("workstation-1", "GET", "/v2/ui/approve?action=model-override&from=balanced&to=gemini-4-helium&scope=global"),
    deps,
  );
  assert.equal(nonApprover.status, 200);
  assert.ok(nonApprover.rawBody !== undefined);
  assert.match(nonApprover.rawBody, /Read\/order-only device/u);
  assert.match(nonApprover.rawBody, /class="act-btn-confirm approve-btn-primary" data-hold-confirm="1000" disabled/u);

  // 4. XSS escaping on query parameters.
  const xssAttempt = await handleControlPlaneRequest(
    reqFor(
      "phone-1",
      "GET",
      `/v2/ui/approve?action=model-override&from=${encodeURIComponent('<script>alert(1)</script>')}&to=gemini-4-helium`,
    ),
    deps,
  );
  assert.equal(xssAttempt.status, 200);
  assert.ok(xssAttempt.rawBody !== undefined);
  assert.doesNotMatch(xssAttempt.rawBody, /<script>alert\(1\)<\/script>/u);
  assert.match(xssAttempt.rawBody, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);

  // 5. Adopt workspace pre-fill card (unregistered vs already registered).
  const adoptNew = await handleControlPlaneRequest(
    reqFor("phone-1", "GET", "/v2/ui/approve?action=adopt-workspace&slug=new-app&name=New+App&cap=15"),
    deps,
  );
  assert.equal(adoptNew.status, 200);
  assert.ok(adoptNew.rawBody !== undefined);
  assert.match(adoptNew.rawBody, /Confirm &amp; Adopt Workspace/u);
  assert.match(adoptNew.rawBody, /data-approve-adopt-form/u);
  assert.match(adoptNew.rawBody, /\$15\/day/u);

  const adoptExisting = await handleControlPlaneRequest(
    reqFor("phone-1", "GET", "/v2/ui/approve?action=adopt-workspace&slug=acme"),
    deps,
  );
  assert.equal(adoptExisting.status, 200);
  assert.ok(adoptExisting.rawBody !== undefined);
  assert.match(adoptExisting.rawBody, /Workspace Already Registered/u);

  // 6. Candle pre-fill card displays live body and ruling form.
  const candleApprove = await handleControlPlaneRequest(
    reqFor("phone-1", "GET", "/v2/ui/approve?action=candle&workspace=acme&key=vigil-drift&decision=answer&note=Checked+page"),
    deps,
  );
  assert.equal(candleApprove.status, 200);
  assert.ok(candleApprove.rawBody !== undefined);
  assert.match(candleApprove.rawBody, /Vigil drift detected/u);
  assert.match(candleApprove.rawBody, /Expected landing page banner missing\./u);
  assert.match(candleApprove.rawBody, /data-approve-candle-form/u);
  assert.match(candleApprove.rawBody, /value="Checked page"/u);

  // 7. /v2/ui/settings/models also honors query pre-fill and exposes external-http provider option.
  const modelsPrefill = await handleControlPlaneRequest(
    reqFor("phone-1", "GET", "/v2/ui/settings/models?from=balanced&to=gemini-4-helium&scope=global"),
    deps,
  );
  assert.equal(modelsPrefill.status, 200);
  assert.ok(modelsPrefill.rawBody !== undefined);
  assert.match(modelsPrefill.rawBody, /id="ov-from" type="text" value="balanced"/u);
  assert.match(modelsPrefill.rawBody, /id="ov-to" type="text" value="gemini-4-helium"/u);
  assert.match(modelsPrefill.rawBody, /<option value="external-http">external-http \(approved writes\)<\/option>/u);

  // 8. /v2/ui/approve?action=store-key pre-fills provider/label/workspace, ignores any URL secret, and flips to Vaulted & Active once saved.
  const storeKeyPending = await handleControlPlaneRequest(
    reqFor(
      "phone-1",
      "GET",
      "/v2/ui/approve?action=store-key&provider=external-http&label=partner-publish&workspace=acme&secret=NEVER_ECHO_THIS",
    ),
    deps,
  );
  assert.equal(storeKeyPending.status, 200);
  assert.ok(storeKeyPending.rawBody !== undefined);
  assert.match(storeKeyPending.rawBody, /Store Encrypted Credential/u);
  assert.match(storeKeyPending.rawBody, /data-approve-key-form/u);
  assert.match(storeKeyPending.rawBody, /partner-publish/u);
  assert.match(storeKeyPending.rawBody, /data-hold-confirm="1000"/u);
  assert.doesNotMatch(storeKeyPending.rawBody, /NEVER_ECHO_THIS/u);

  deps.store.upsertWorkspaceKey({
    id: "key_ext_1",
    workspaceId: ws.id,
    provider: "external-http",
    label: "partner-publish",
    ciphertextHex: "aa",
    nonceHex: "bb",
    tagHex: "cc",
    monthlyBudgetUsd: null,
    updatedAt: "2026-12-21T20:00:00Z",
  });
  const storeKeyActive = await handleControlPlaneRequest(
    reqFor("phone-1", "GET", "/v2/ui/approve?action=store-key&provider=external-http&label=partner-publish&workspace=acme"),
    deps,
  );
  assert.equal(storeKeyActive.status, 200);
  assert.ok(storeKeyActive.rawBody !== undefined);
  assert.match(storeKeyActive.rawBody, /approve-card-done/u);
  assert.match(storeKeyActive.rawBody, /Credential Vaulted &amp; Active/u);
  assert.match(storeKeyActive.rawBody, /data-approve-state="active"/u);
});

test("0.176.1: leading-dot repo skillPath allowed (.claude/skills/...) while .git/.env blocked, and partial job updates preserve scheduleCron/checkCommand", async () => {
  const deps = makeDeps();
  const ws = deps.store.upsertWorkspace({
    id: "ws_canary",
    slug: "canary-app",
    displayName: "Canary App",
    defaultIsolation: "container",
    dailySpendCap: 10,
  });

  // Leading-dot skill path accepted via HTTP and MCP.
  const created = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      `/v2/workspaces/${ws.slug}/jobs`,
      JSON.stringify({
        slug: "cve-watch",
        title: "CVE Watch",
        triggerKind: "schedule",
        scheduleCron: "0 9 * * *",
        checkCommand: "echo check-ok",
        skillPath: ".claude/skills/cve-watch/SKILL.md",
      }),
    ),
    deps,
  );
  assert.equal(created.status, 201);
  assert.ok(isJsonRecord(created.body) && isJsonRecord(created.body.job));
  assert.equal(created.body.job.skillPath, ".claude/skills/cve-watch/SKILL.md");
  assert.equal(created.body.job.scheduleCron, "0 9 * * *");
  assert.equal(created.body.job.checkCommand, "echo check-ok");
  const initialDue = created.body.job.nextDueAt;
  assert.ok(isString(initialDue));

  // Partial update omitting scheduleCron and checkCommand preserves both plus nextDueAt.
  const pausedUpdate = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      `/v2/workspaces/${ws.slug}/jobs`,
      JSON.stringify({
        slug: "cve-watch",
        title: "CVE Watch",
        paused: true,
      }),
    ),
    deps,
  );
  assert.equal(pausedUpdate.status, 200);
  assert.ok(isJsonRecord(pausedUpdate.body) && isJsonRecord(pausedUpdate.body.job));
  assert.equal(pausedUpdate.body.job.paused, true);
  assert.equal(pausedUpdate.body.job.scheduleCron, "0 9 * * *");
  assert.equal(pausedUpdate.body.job.checkCommand, "echo check-ok");
  assert.equal(pausedUpdate.body.job.skillPath, ".claude/skills/cve-watch/SKILL.md");
  assert.equal(pausedUpdate.body.job.nextDueAt, initialDue);

  // Explicit null clears scheduleCron and checkCommand.
  const cleared = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      `/v2/workspaces/${ws.slug}/jobs`,
      JSON.stringify({
        slug: "cve-watch",
        title: "CVE Watch",
        scheduleCron: null,
        checkCommand: null,
      }),
    ),
    deps,
  );
  assert.equal(cleared.status, 200);
  assert.ok(isJsonRecord(cleared.body) && isJsonRecord(cleared.body.job));
  assert.equal(cleared.body.job.scheduleCron, null);
  assert.equal(cleared.body.job.checkCommand, null);
  assert.equal(cleared.body.job.nextDueAt, null);

  // Secret / repo-internal dot paths stay strictly rejected across HTTP and MCP.
  for (const badPath of [".git/config", ".env", ".env.local", "config/.env.prod", "../secret.md", "./relative.md"]) {
    const badHttp = await handleControlPlaneRequest(
      reqFor(
        "workstation-1",
        "POST",
        `/v2/workspaces/${ws.slug}/jobs`,
        JSON.stringify({ slug: "bad-skill", title: "Bad", skillPath: badPath }),
      ),
      deps,
    );
    assert.equal(badHttp.status, 400, `HTTP should reject skillPath '${badPath}'`);

    const badMcp = await handleControlPlaneRequest(
      reqFor(
        "workstation-1",
        "POST",
        "/v2/mcp",
        JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: {
            name: "darius_job_upsert",
            arguments: { workspace: ws.slug, slug: "bad-skill", title: "Bad", skillPath: badPath },
          },
        }),
      ),
      deps,
    );
    assert.equal(badMcp.status, 200);
    assert.ok(isJsonRecord(badMcp.body) && isJsonRecord(badMcp.body.result));
    assert.equal(badMcp.body.result.isError, true, `MCP should reject skillPath '${badPath}'`);
  }

  // MCP accepts .claude/skills/cve-watch/SKILL.md too.
  const goodMcp = await handleControlPlaneRequest(
    reqFor(
      "workstation-1",
      "POST",
      "/v2/mcp",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "darius_job_upsert",
          arguments: {
            workspace: ws.slug,
            slug: "cve-watch-mcp",
            title: "CVE Watch MCP",
            skillPath: ".claude/skills/cve-watch/SKILL.md",
          },
        },
      }),
    ),
    deps,
  );
  assert.equal(goodMcp.status, 200);
  assert.ok(isJsonRecord(goodMcp.body) && isJsonRecord(goodMcp.body.result));
  assert.notEqual(goodMcp.body.result.isError, true);
});

test("0.176.1: worker http_fetch extractText + full-body contains past 64 KiB and light_candle tool", async () => {
  const root = mkdtempSync(join(tmpdir(), "darius-01761-worker-"));
  try {
    const repoDir = initTempGitRepo(root);
    const deps = makeDeps();
    const ws = deps.store.upsertWorkspace({
      id: "ws_vigil",
      slug: "vigil-site",
      displayName: "Vigil Site",
      defaultIsolation: "container",
      dailySpendCap: 10,
    });

    const hugeHeadPadding = "x".repeat(72_000);
    const bigWordpressHtml = `<!doctype html><html><head><title>Portal</title><script type="application/ld+json">{"pad":"${hugeHeadPadding}"}</script><style>.hero{color:red;}</style></head><body><main><h1>Season Promo</h1><p>Featured Partner &amp; Live Odds 2027</p></main></body></html>`;
    assert.ok(bigWordpressHtml.length > 72_000);

    const server = await startControlPlaneServer({
      host: "127.0.0.1",
      port: 0,
      store: deps.store,
      authConfig: deps.authConfig,
      eventsHub: deps.eventsHub,
    });

    let capturedExtractRes = "";
    let capturedRawRes = "";
    let capturedCandleRes = "";
    let turn = 0;
    const provider: PiModelProvider = {
      providerName: "mock",
      model: "mock-vigil",
      async step(messages: readonly PiTurnMessage[]): Promise<PiTurnOutput> {
        turn += 1;
        if (turn === 1) {
          return {
            assistantText: "",
            toolCalls: [
              {
                id: "tc_extract",
                name: "http_fetch",
                input: {
                  url: "https://news.example.com/portal",
                  extractText: true,
                  contains: ["Featured Partner & Live Odds 2027", "Season Promo", "MissingPromo"],
                },
              },
              {
                id: "tc_raw",
                name: "http_fetch",
                input: {
                  url: "https://news.example.com/portal",
                  extractText: false,
                  contains: ["Season Promo", "MissingPromo"],
                },
              },
            ],
            done: false,
            costUsd: 0.001,
            inputTokens: 10,
            outputTokens: 10,
          };
        }
        if (turn === 2) {
          const toolMsgs = messages.filter((m) => m.role === "tool");
          capturedExtractRes = toolMsgs.find((m) => m.toolCallId === "tc_extract")?.content ?? "";
          capturedRawRes = toolMsgs.find((m) => m.toolCallId === "tc_raw")?.content ?? "";
          return {
            assistantText: "",
            toolCalls: [
              {
                id: "tc_candle",
                name: "light_candle",
                input: {
                  key: "vigil-promo-missing",
                  title: "MissingPromo not found on portal",
                  body: "Checked https://news.example.com/portal and MissingPromo was absent.",
                  severity: "high",
                },
              },
            ],
            done: false,
            costUsd: 0.001,
            inputTokens: 10,
            outputTokens: 10,
          };
        }
        const toolMsgs = messages.filter((m) => m.role === "tool");
        capturedCandleRes = toolMsgs.find((m) => m.toolCallId === "tc_candle")?.content ?? "";
        return {
          assistantText: "Checked portal and lit candle for MissingPromo.",
          toolCalls: [],
          done: true,
          costUsd: 0.001,
          inputTokens: 10,
          outputTokens: 10,
        };
      },
    };

    let welcomedResolve: (() => void) | null = null;
    const welcomed = new Promise<void>((resolve) => {
      welcomedResolve = resolve;
    });

    const daemon = new WorkerDaemon({
      workerId: "workstation-1",
      controlPlaneWsUrl: `ws://127.0.0.1:${String(server.port)}/v2/ws/worker`,
      drivers: ["container"],
      repos: ["vigil-site"],
      sandboxDriver: createLocalTestSandboxDriver(),
      provider,
      createHttpFetchClient: (fetchOpts) =>
        createHttpFetchExecutor({
          mode: fetchOpts.mode,
          readsUntrustedExternal: true,
          proxyRules: [{ domain: "news.example.com", methods: ["GET", "HEAD"] }],
          sealed: fetchOpts.sealed,
          fixedAllowedUrls: fetchOpts.fixedAllowedUrls,
          fetchFn: async () =>
            new Response(bigWordpressHtml, {
              status: 200,
              headers: { "content-type": "text/html; charset=utf-8" },
            }),
          dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
        }),
      lightCandle: async (input) => {
        const res = await handleControlPlaneRequest(
          reqFor("workstation-1", "POST", "/v2/candles/light", JSON.stringify(input)),
          deps,
        );
        const bodyRec = isJsonRecord(res.body) ? res.body : {};
        return {
          ok: res.status === 200,
          status: res.status,
          candleId: isString(bodyRec.candleId) ? bodyRec.candleId : undefined,
          state: isString(bodyRec.state) ? bodyRec.state : undefined,
          error: isString(bodyRec.error) ? bodyRec.error : undefined,
        };
      },
      resolveJobPlan: () => ({
        prompt: "Check portal for promo text.",
        repoPath: repoDir,
        repoSlug: "vigil-site",
        readsUntrustedExternal: true,
        capabilityPolicy: {
          http_fetch: "allow",
          light_candle: "allow",
        },
      }),
      onWelcome: () => welcomedResolve?.(),
    });

    try {
      await daemon.start();
      await welcomed;
      const vigilDjinn = deps.store.createDjinn({
        id: "dj_vigil_1",
        workspaceId: ws.id,
        role: "task",
        parentDjinnId: null,
        title: "Portal promo vigil",
        status: "idle",
        harness: "pi",
        model: null,
        isolation: "container",
        branchRef: "darius/vigil-portal-promo",
        baseCommitSha: "HEAD",
        createdAt: "2026-12-21T00:00:00Z",
        updatedAt: "2026-12-21T00:00:00Z",
      });
      const vigilJob = deps.store.upsertJob({
        id: "job_vigil_portal",
        workspaceId: ws.id,
        djinnId: vigilDjinn.id,
        slug: "vigil-portal",
        title: "Portal promo vigil",
        triggerKind: "vigil",
        scheduleCron: null,
        checkCommand: null,
        isolationOverride: "container",
        readsUntrustedExt: true,
        paused: false,
        blockedReason: null,
        consecutiveSameFailures: 0,
        lastFailureReason: null,
        nextDueAt: null,
        fixedAllowedUrls: ["https://news.example.com/portal"],
      });
      const vigilRun = deps.store.createRun({
        id: "run_vigil_portal",
        workspaceId: ws.id,
        djinnId: vigilDjinn.id,
        jobId: vigilJob.id,
        workerId: null,
        idempotencyKey: "vigil-portal-1",
        status: "queued",
        isolation: "container",
        branchRef: "darius/vigil-portal-promo",
        commitSha: null,
        failureReason: null,
        costUsd: 0,
        createdAt: "2026-12-21T00:00:00Z",
        finishedAt: null,
      });
      server.workerHub.dispatchRun(vigilRun);

      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const r = deps.store.getRun(vigilRun.id);
        if (r !== null && (r.status === "succeeded" || r.status === "failed")) break;
        await new Promise((res) => setTimeout(res, 50));
      }
      const finalRun = deps.store.getRun(vigilRun.id);
      assert.equal(finalRun?.status, "succeeded");

      // Verify extractText stripped >72 KiB head/script boilerplate and decoded HTML entities cleanly.
      const extractRes = parseJsonRecord(capturedExtractRes);
      assert.equal(extractRes.ok, true);
      assert.ok(extractRes.ok);
      assert.equal(extractRes.value.ok, true);
      assert.equal(extractRes.value.extractedText, true);
      assert.equal(extractRes.value.truncated, false);
      assert.ok(isFiniteNumber(extractRes.value.fullBodyChars) && extractRes.value.fullBodyChars > 72_000);
      assert.ok(isString(extractRes.value.bodyText));
      assert.match(extractRes.value.bodyText, /Featured Partner & Live Odds 2027/u);
      assert.doesNotMatch(extractRes.value.bodyText, /application\/ld\+json/u);
      assert.ok(isJsonRecord(extractRes.value.containsMatches));
      assert.equal(extractRes.value.containsMatches["Featured Partner & Live Odds 2027"], true);
      assert.equal(extractRes.value.containsMatches["Season Promo"], true);
      assert.equal(extractRes.value.containsMatches.MissingPromo, false);

      // Verify raw (truncated) mode STILL matched needles past the 64 KiB boundary!
      const rawRes = parseJsonRecord(capturedRawRes);
      assert.equal(rawRes.ok, true);
      assert.ok(rawRes.ok);
      assert.equal(rawRes.value.ok, true);
      assert.equal(rawRes.value.truncated, true);
      assert.ok(isJsonRecord(rawRes.value.containsMatches));
      assert.equal(rawRes.value.containsMatches["Season Promo"], true);
      assert.equal(rawRes.value.containsMatches.MissingPromo, false);

      // Verify light_candle created a real lit Candle on the Control Plane!
      const candleRes = parseJsonRecord(capturedCandleRes);
      assert.equal(candleRes.ok, true);
      assert.ok(candleRes.ok);
      assert.equal(candleRes.value.ok, true);
      assert.equal(candleRes.value.state, "lit");
      const lit = deps.store.listCandles(ws.id).find((c) => c.key === "vigil-promo-missing");
      assert.ok(lit !== undefined);
      assert.equal(lit.state, "lit");
      assert.equal(lit.severity, "high");
    } finally {
      await daemon.stop();
      await server.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("0.179.0: parseWorkerEnv defaults approval TTL to 12h and validates DARIUS_WORKER_APPROVAL_TTL_MS", () => {
  const defCfg = parseWorkerEnv({});
  assert.equal(defCfg.approvalTtlMs, 12 * 60 * 60_000);
  assert.equal(defCfg.approvalTtlMs, DEFAULT_APPROVAL_TTL_MS);

  const customCfg = parseWorkerEnv({ DARIUS_WORKER_APPROVAL_TTL_MS: String(24 * 60 * 60_000) });
  assert.equal(customCfg.approvalTtlMs, 24 * 60 * 60_000);

  assert.throws(() => parseWorkerEnv({ DARIUS_WORKER_APPROVAL_TTL_MS: "1000" }), /60000/u);
  assert.throws(() => parseWorkerEnv({ DARIUS_WORKER_APPROVAL_TTL_MS: "abc" }), /DARIUS_WORKER_APPROVAL_TTL_MS/u);
  assert.throws(() => parseWorkerEnv({ DARIUS_WORKER_APPROVAL_TTL_MS: String(8 * 24 * 60 * 60_000) }), /604800000/u);
});

test("0.179.0: order scope may deny pending approvals (untrusted event), approve stays approver-only, and expired approvals auto-unblock", async () => {
  const deps = makeDeps();
  const ws = deps.store.createWorkspace({
    id: "ws_ops",
    slug: "ops-app",
    displayName: "Ops App",
    repoUrl: "/srv/ops-app",
    defaultIsolation: "container",
    dailySpendCapUsd: 10,
    iconKind: "glyph",
    iconValue: "shield",
    accentColor: "#c8a24e",
    createdAt: "2026-12-22T08:00:00Z",
  });
  const djinn = deps.store.createDjinn({
    id: "dj_master_ops",
    workspaceId: ws.id,
    role: "master",
    title: "Ops Master",
    status: "waiting_human",
    harness: "pi",
    model: null,
    branchRef: null,
    baseCommitSha: null,
    createdAt: "2026-12-22T08:00:00Z",
    updatedAt: "2026-12-22T08:00:00Z",
  });
  deps.store.createRun({
    id: "run_wait_1",
    workspaceId: ws.id,
    djinnId: djinn.id,
    jobId: null,
    workerId: "worker-offline",
    idempotencyKey: "run-wait-1",
    status: "waiting_approval",
    isolation: "container",
    branchRef: null,
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-22T08:00:00Z",
    finishedAt: null,
    attempt: 1,
  });
  deps.store.createApproval({
    id: "apr_order_deny",
    workspaceId: ws.id,
    djinnId: djinn.id,
    runId: "run_wait_1",
    capability: "cms.publish",
    summary: "Publish morning article",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: "2026-12-22T08:00:00Z",
    resolvedAt: null,
    attempt: 1,
    expiresAt: "2099-01-01T00:00:00Z",
  });
  deps.store.addApiToken({
    id: "tok_read_ops",
    label: "reader",
    tokenHash: hashApiToken("read-secret-ops"),
    scope: "read",
    isHuman: false,
    workspaceId: ws.id,
    revokedAt: null,
    createdAt: "2026-12-22T08:00:00Z",
  });
  deps.store.addApiToken({
    id: "tok_order_ops",
    label: "cli-order",
    tokenHash: hashApiToken("order-secret-ops"),
    scope: "order",
    isHuman: false,
    workspaceId: ws.id,
    revokedAt: null,
    createdAt: "2026-12-22T08:00:00Z",
  });

  // Read token is still refused on deny.
  const readDeny = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_order_deny/resolve",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-secret-ops",
      tailnetDevice: null,
      body: JSON.stringify({ decision: "denied", note: "nope" }),
    },
    deps,
  );
  assert.equal(readDeny.status, 403);

  // Non-approver workstation still gets 403 approver_device_required on approve.
  const wsApprove = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_order_deny/resolve",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "workstation-1",
      origin: "https://darius.example.internal",
      secFetchSite: "same-origin",
      contentType: "application/json",
      body: JSON.stringify({ decision: "approved" }),
    },
    deps,
  );
  assert.equal(wsApprove.status, 403);

  // Non-approver UI keeps Approve disabled and Deny enabled.
  const nonApproverUi = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui/approve?action=approval&id=apr_order_deny",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: "",
    },
    deps,
  );
  assert.equal(nonApproverUi.status, 200);
  const uiHtml = nonApproverUi.rawBody ?? "";
  assert.match(uiHtml, /data-approval-decision="approved"[^>]*disabled/u);
  assert.match(uiHtml, /data-approval-decision="denied">Deny<\/button>/u);

  // Non-approver order Bearer token CAN deny; records untrusted event and unblocks run + Djinn.
  const orderDeny = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_order_deny/resolve",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-secret-ops",
      tailnetDevice: null,
      body: JSON.stringify({ decision: "denied", note: "operator asked to cancel" }),
    },
    deps,
  );
  assert.equal(orderDeny.status, 200);
  assert.equal(deps.store.getApproval("apr_order_deny")?.status, "denied");
  assert.equal(deps.store.getApproval("apr_order_deny")?.trustedEventId, null);
  assert.equal(deps.store.getRun("run_wait_1")?.status, "failed");
  assert.equal(deps.store.getDjinn(djinn.id)?.status, "idle");
  const denyEvents = deps.store
    .listEventsSince(0, ws.id)
    .filter((e) => e.kind === "approval.resolved" && e.payload.approvalId === "apr_order_deny");
  assert.equal(denyEvents.length, 1);
  assert.equal(denyEvents[0]?.zone, "untrusted");
  assert.equal(denyEvents[0]?.trust_label, "untrusted_internal");

  // Expired pending approval auto-expires, unblocks Djinn, and returns 410 on approve attempt.
  deps.store.updateDjinn(djinn.id, { status: "waiting_human", updatedAt: "2026-12-22T08:00:00Z" });
  deps.store.createRun({
    id: "run_exp_1",
    workspaceId: ws.id,
    djinnId: djinn.id,
    jobId: null,
    workerId: "worker-offline",
    idempotencyKey: "run-exp-1",
    status: "waiting_approval",
    isolation: "container",
    branchRef: null,
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-22T08:00:00Z",
    finishedAt: null,
    attempt: 1,
  });
  deps.store.createApproval({
    id: "apr_stale_1",
    workspaceId: ws.id,
    djinnId: djinn.id,
    runId: "run_exp_1",
    capability: "cms.publish",
    summary: "Expired publish",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: "2026-12-22T08:00:00Z",
    resolvedAt: null,
    attempt: 1,
    expiresAt: "2020-01-01T00:00:00Z",
  });

  const phoneLateApprove = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_stale_1/resolve",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      origin: "https://darius.example.internal",
      secFetchSite: "same-origin",
      contentType: "application/json",
      body: JSON.stringify({ decision: "approved" }),
    },
    deps,
  );
  assert.equal(phoneLateApprove.status, 410);
  assert.equal(deps.store.getApproval("apr_stale_1")?.status, "expired");
  assert.equal(deps.store.getApproval("apr_stale_1")?.resolvedBy, "system:expiry");
  assert.equal(deps.store.getApproval("apr_stale_1")?.resolvedVia, null);
  assert.equal(deps.store.getRun("run_exp_1")?.status, "failed");
  assert.equal(deps.store.getDjinn(djinn.id)?.status, "idle");

  // Direct expireStaleApprovals sweep is idempotent.
  assert.equal(expireStaleApprovals(deps.store, "2026-12-22T10:00:00Z").length, 0);
});

test("0.179.0: worker approval timer auto-expires waiting propose_external_write so run never wedges", async () => {
  const root = mkdtempSync(join(tmpdir(), "darius-approval-ttl-"));
  try {
    const repoDir = join(root, "ops-repo");
    mkdirSync(repoDir, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
    writeFileSync(join(repoDir, "README.md"), "# ops\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repoDir });

    const deps = makeDeps();
    const ws = deps.store.createWorkspace({
      id: "ws_exp_worker",
      slug: "ops-repo",
      displayName: "Ops Repo",
      repoUrl: repoDir,
      defaultIsolation: "container",
      dailySpendCapUsd: 10,
      iconKind: "glyph",
      iconValue: "shield",
      accentColor: "#c8a24e",
      createdAt: "2026-12-22T08:00:00Z",
    });
    const djinn = deps.store.createDjinn({
      id: "dj_master_exp_worker",
      workspaceId: ws.id,
      role: "master",
      title: "Ops Master",
      status: "idle",
      harness: "pi",
      model: null,
      branchRef: null,
      baseCommitSha: null,
      createdAt: "2026-12-22T08:00:00Z",
      updatedAt: "2026-12-22T08:00:00Z",
    });

    const server = await startControlPlaneServer({
      host: "127.0.0.1",
      port: 0,
      store: deps.store,
      authConfig: deps.authConfig,
      tickIntervalMs: 120,
      requireWorkerAuth: false,
    });
    let capturedToolResult = "";
    let stepCalls = 0;
    const provider: PiModelProvider = {
      providerName: "test",
      model: "test-model",
      async step(messages: readonly PiTurnMessage[]): Promise<PiTurnOutput> {
        stepCalls += 1;
        if (stepCalls === 1) {
          return {
            assistantText: "Proposing write",
            toolCalls: [
              {
                id: "call_exp_write",
                name: "propose_external_write",
                input: {
                  capability: "cms.publish",
                  method: "POST",
                  url: "https://api.example.com/publish",
                  credentialLabel: "cms-key",
                  contentType: "application/json",
                  body: '{"ok":true}',
                  summary: "Test expiring write",
                },
              },
            ],
            done: false,
            costUsd: 0.001,
            inputTokens: 10,
            outputTokens: 10,
          };
        }
        const toolMsg = messages.find((m) => m.role === "tool");
        capturedToolResult = toolMsg?.content ?? "";
        return {
          assistantText: "Approval expired cleanly",
          toolCalls: [],
          done: true,
          costUsd: 0.001,
          inputTokens: 10,
          outputTokens: 10,
        };
      },
    };

    const daemon = new WorkerDaemon({
      workerId: "worker-exp",
      controlPlaneWsUrl: `ws://127.0.0.1:${String(server.port)}/v2/ws/worker`,
      drivers: ["container"],
      repos: ["ops-repo"],
      approvalTtlMs: 80,
      sandboxDriver: createLocalTestSandboxDriver(),
      provider,
      executeApprovedWrite: async () => ({ ok: true, status: 200 }),
      resolveJobPlan: () => ({
        systemPrompt: "Test",
        prompt: "Propose write",
        repoPath: repoDir,
        repoSlug: "ops-repo",
        capabilityPolicy: { propose_external_write: "allow" },
      }),
    });

    try {
      await daemon.start();
      const onlineDeadline = Date.now() + 5_000;
      while (Date.now() < onlineDeadline && server.workerHub.onlineCount() === 0) {
        await new Promise((res) => setTimeout(res, 25));
      }
      assert.equal(server.workerHub.onlineCount(), 1);

      const run = deps.store.createRun({
        id: "run_worker_exp",
        workspaceId: ws.id,
        djinnId: djinn.id,
        jobId: null,
        workerId: null,
        idempotencyKey: "run-worker-exp",
        status: "queued",
        isolation: "container",
        branchRef: null,
        commitSha: null,
        failureReason: null,
        costUsd: 0,
        createdAt: "2026-12-22T08:00:00Z",
        finishedAt: null,
      });
      server.workerHub.dispatchRun(run);

      const doneDeadline = Date.now() + 8_000;
      while (Date.now() < doneDeadline) {
        const current = deps.store.getRun(run.id);
        if (current !== null && (current.status === "succeeded" || current.status === "failed")) break;
        await new Promise((res) => setTimeout(res, 30));
      }

      assert.equal(
        deps.store.getRun(run.id)?.status,
        "succeeded",
        `unexpected failureReason: ${String(deps.store.getRun(run.id)?.failureReason)}`,
      );
      assert.equal(deps.store.getDjinn(djinn.id)?.status, "idle");
      const parsed = parseJsonRecord(capturedToolResult);
      assert.equal(parsed.ok, true);
      assert.ok(parsed.ok);
      assert.equal(parsed.value.approved, false);
      assert.equal(parsed.value.note, "approval expired");
    } finally {
      await daemon.stop();
      await server.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
