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
import { isJsonRecord, isString } from "../src/v2/contracts/json.ts";
import { defaultConsoleConfig } from "../src/v2/contracts/console.ts";
import { parseControlPlaneEnv } from "../src/v2/main.ts";
import { createHttpConsoleBackend } from "../src/v2/console/http-backend.ts";
import { executeConsoleLine } from "../src/v2/console/app.ts";
import { encryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest, type ControlPlaneDeps, type HttpRequestInput } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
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
import { WorkerDaemon } from "../src/v2/worker/daemon.ts";
import { createHttpFetchExecutor } from "../src/v2/worker/http-fetch.ts";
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
