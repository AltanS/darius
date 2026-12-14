import { test } from "node:test";
import assert from "node:assert/strict";

import {
  resolveIsolationDriver,
  validateBranchHandoff,
  validateSandboxSpec,
  type SandboxSpec,
} from "../src/v2/contracts/sandbox.ts";
import {
  parseControlFrameJson,
  parseWorkerFrameJson,
  WS_HEARTBEAT_INTERVAL_MS,
  WS_PROTOCOL_VERSION,
} from "../src/v2/contracts/worker-ws.ts";

function baseSandbox(overrides: Partial<SandboxSpec> = {}): SandboxSpec {
  return {
    runId: "run_01",
    workspaceId: "ws_demo",
    driver: "container",
    networkMode: "none",
    readsUntrustedExternal: false,
    allowMutatingCapabilities: false,
    mounts: [{ repoSlug: "app", worktreePath: "/work/app", readOnly: false }],
    proxyRules: [],
    wallTimeoutMs: 300_000,
    ...overrides,
  };
}

test("resolveIsolationDriver applies job -> workspace -> global -> container precedence", () => {
  assert.equal(resolveIsolationDriver({}), "container");
  assert.equal(resolveIsolationDriver({ globalDefault: "microvm" }), "microvm");
  assert.equal(resolveIsolationDriver({ globalDefault: "microvm", workspaceDefault: "container" }), "container");
  assert.equal(
    resolveIsolationDriver({ globalDefault: "container", workspaceDefault: "container", jobOverride: "microvm" }),
    "microvm",
  );
});

test("validateSandboxSpec enforces untrusted-input isolation", () => {
  assert.equal(validateSandboxSpec(baseSandbox({ readsUntrustedExternal: true, networkMode: "none" })).ok, true);
  assert.equal(
    validateSandboxSpec(
      baseSandbox({
        readsUntrustedExternal: true,
        networkMode: "proxy_ro",
        proxyRules: [{ domain: "api.example.com", methods: ["GET"] }],
      }),
    ).ok,
    true,
  );

  const rwRefused = validateSandboxSpec(
    baseSandbox({ readsUntrustedExternal: true, networkMode: "proxy_rw" }),
  );
  assert.equal(rwRefused.ok, false);

  const mutateRefused = validateSandboxSpec(
    baseSandbox({ readsUntrustedExternal: true, allowMutatingCapabilities: true }),
  );
  assert.equal(mutateRefused.ok, false);

  const postRefused = validateSandboxSpec(
    baseSandbox({
      readsUntrustedExternal: true,
      networkMode: "proxy_ro",
      proxyRules: [{ domain: "api.example.com", methods: ["GET", "POST"] }],
    }),
  );
  assert.equal(postRefused.ok, false);
});

test("validateBranchHandoff allows clean branches and rejects protected or malformed refs", () => {
  assert.equal(
    validateBranchHandoff({
      repoSlug: "darius",
      branchRef: "darius/order-123",
      baseCommitSha: "2fff3a4",
      source: "djinn",
    }).ok,
    true,
  );
  assert.equal(
    validateBranchHandoff({
      repoSlug: "darius",
      branchRef: "feat/manual-spike",
      baseCommitSha: "2fff3a4deadbeef",
      source: "operator_manual",
    }).ok,
    true,
  );
  assert.equal(
    validateBranchHandoff({
      repoSlug: "darius",
      branchRef: "main",
      baseCommitSha: "2fff3a4",
      source: "operator_manual",
    }).ok,
    false,
  );
  assert.equal(
    validateBranchHandoff({
      repoSlug: "darius",
      branchRef: "feat/not-prefixed",
      baseCommitSha: "2fff3a4",
      source: "djinn",
    }).ok,
    false,
  );
  assert.equal(
    validateBranchHandoff({
      repoSlug: "darius",
      branchRef: "darius/bad..ref",
      baseCommitSha: "2fff3a4",
      source: "djinn",
    }).ok,
    false,
  );
});

test("Worker WebSocket frame parsers round-trip valid frames and reject bad frames", () => {
  assert.equal(WS_HEARTBEAT_INTERVAL_MS, 25_000);

  const hello = parseWorkerFrameJson(
    JSON.stringify({
      type: "worker.hello",
      protocolVersion: WS_PROTOCOL_VERSION,
      workerId: "worker-1",
      drivers: ["container", "microvm"],
    }),
  );
  assert.equal(hello.ok, true);

  const hb = parseWorkerFrameJson(
    JSON.stringify({
      type: "worker.heartbeat",
      workerId: "worker-1",
      activeRunIds: ["run_1"],
      sentAt: "2026-12-14T10:00:00Z",
    }),
  );
  assert.equal(hb.ok, true);

  const dispatch = parseControlFrameJson(
    JSON.stringify({
      type: "job.dispatch",
      runId: "run_1",
      djinnId: "dj_1",
      workspaceId: "ws_1",
      idempotencyKey: "idem_1",
      driver: "container",
      branchRef: "darius/order-1",
    }),
  );
  assert.equal(dispatch.ok, true);

  const steer = parseControlFrameJson(
    JSON.stringify({
      type: "djinn.mailbox_deliver",
      djinnId: "dj_1",
      messageId: "msg_1",
      zone: "trusted",
      body: "Focus on the migration test first.",
      branchRef: null,
    }),
  );
  assert.equal(steer.ok, true);

  const badVer = parseWorkerFrameJson(
    JSON.stringify({
      type: "worker.hello",
      protocolVersion: 99,
      workerId: "worker-1",
      drivers: ["container"],
    }),
  );
  assert.equal(badVer.ok, false);

  const badType = parseControlFrameJson(JSON.stringify({ type: "nope" }));
  assert.equal(badType.ok, false);
});
