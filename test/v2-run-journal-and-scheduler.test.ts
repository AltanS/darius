import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import type { JsonValue } from "../src/core/model.ts";
import {
  isEventKind,
  isTrustLabel,
  parseImmutableEventJson,
  trustLabelToZone,
} from "../src/v2/contracts/events.ts";
import {
  buildJobDispatchFrame,
  parseControlFrameJson,
  parseWorkerFrameJson,
} from "../src/v2/contracts/worker-ws.ts";
import { applyMigrations, createFakeMigrationDb, loadMigrationFiles } from "../src/v2/control-plane/db.ts";
import {
  HYDRATE_ALL_SQL,
  PostgresControlPlaneStore,
  type SyncSqlDriver,
} from "../src/v2/control-plane/pg-store.ts";
import {
  loadDecryptedRunBlob,
  prepareForkRuns,
  readDecryptedJournal,
  recordEncryptedTurn,
  storeEncryptedRunBlob,
  type JournalExchangePayload,
} from "../src/v2/control-plane/run-journal.ts";
import { computeNextCronDueAt, tickDueJobs } from "../src/v2/control-plane/scheduler.ts";
import { MemoryControlPlaneStore, type RunRecord } from "../src/v2/control-plane/store.ts";

const ROOT = join(import.meta.dirname, "..");
const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function seedWorkspaceAndRun(store: MemoryControlPlaneStore): RunRecord {
  store.upsertWorkspace({
    id: "ws_alpha",
    slug: "alpha",
    displayName: "Alpha",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 25,
    createdAt: "2026-12-17T00:00:00Z",
  });
  store.createDjinn({
    id: "dj_alpha_master",
    workspaceId: "ws_alpha",
    role: "master",
    parentDjinnId: null,
    title: "Master Djinn",
    status: "running",
    harness: "pi",
    model: "gemini-2.5-pro",
    isolation: "container",
    branchRef: null,
    baseCommitSha: null,
    createdAt: "2026-12-17T00:00:00Z",
    updatedAt: "2026-12-17T00:00:00Z",
  });
  return store.createRun({
    id: "run_parent_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_alpha_master",
    jobId: null,
    workerId: "wk_1",
    idempotencyKey: "idem_parent_1",
    status: "running",
    isolation: "container",
    branchRef: "darius/task-1",
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-17T00:00:00Z",
    finishedAt: null,
    attempt: 1,
    runStartSha: "abcdef1234567",
    pinnedImageDigest: "docker.io/oven/bun@sha256:1111111111111111111111111111111111111111111111111111111111111111",
    trustLabel: "untrusted_internal",
    taintSourceEventIds: ["ev_seed_1"],
  });
}

test("005_m4_autonomous_membrane.sql loads in numeric order after 004 and applies idempotently", async () => {
  const files = loadMigrationFiles(join(ROOT, "sql/v2"));
  assert.equal(files.length, 11);
  assert.equal(files[3]?.name, "004_worker_repos.sql");
  assert.equal(files[4]?.name, "005_m4_autonomous_membrane.sql");
  assert.equal(files[5]?.name, "006_job_instructions.sql");
  assert.equal(files[6]?.name, "007_handoffs.sql");
  assert.equal(files[7]?.name, "008_handoff_hardening.sql");
  assert.equal(files[8]?.name, "009_unquote_tracker_yaml_scalars.sql");
  assert.equal(files[9]?.name, "010_m118_memory_and_leases.sql");
  assert.equal(files[10]?.name, "011_m118_orders_and_collie_dispatch.sql");

  const sql005 = files[4]?.sql ?? "";
  for (const snippet of [
    "ALTER TABLE events",
    "ALTER TABLE djinn_messages",
    "ALTER TABLE runs",
    "ALTER TABLE jobs",
    "ALTER TABLE approvals",
    "CREATE TABLE IF NOT EXISTS run_journal",
    "CREATE TABLE IF NOT EXISTS run_blobs",
    "CREATE TABLE IF NOT EXISTS webauthn_credentials",
    "UNIQUE (run_id, attempt, turn_index)",
  ]) {
    assert.ok(sql005.includes(snippet), `missing SQL snippet: ${snippet}`);
  }

  const { db } = createFakeMigrationDb();
  const first = await applyMigrations(db, files);
  assert.equal(first.applied[4], "005_m4_autonomous_membrane.sql");
  const second = await applyMigrations(db, files);
  assert.deepEqual(second.applied, []);
  assert.equal(second.skipped[4], "005_m4_autonomous_membrane.sql");
});

test("events and worker-ws contracts parse TrustLabel, new event kinds, and M4 frames cleanly", () => {
  assert.equal(isTrustLabel("trusted"), true);
  assert.equal(isTrustLabel("untrusted_internal"), true);
  assert.equal(isTrustLabel("untrusted_external"), true);
  assert.equal(isTrustLabel("other"), false);
  assert.equal(trustLabelToZone("trusted"), "trusted");
  assert.equal(trustLabelToZone("untrusted_internal"), "untrusted");
  assert.equal(trustLabelToZone("untrusted_external"), "untrusted");

  assert.equal(isEventKind("jit.deopt"), true);
  assert.equal(isEventKind("run.checkpointed"), true);
  assert.equal(isEventKind("run.forked"), true);

  const parsedEv = parseImmutableEventJson(
    JSON.stringify({
      event_id: "ev_m4_1",
      workspace_id: "ws_alpha",
      djinn_id: "dj_1",
      run_id: "run_1",
      kind: "run.checkpointed",
      zone: "untrusted",
      trust_label: "untrusted_external",
      source_event_ids: ["ev_0"],
      payload: { turnIndex: 2 },
      created_at: "2026-12-17T01:00:00Z",
    }),
  );
  assert.equal(parsedEv.ok, true);
  if (parsedEv.ok) {
    assert.equal(parsedEv.value.trust_label, "untrusted_external");
  }

  const checkpoint = parseWorkerFrameJson(
    JSON.stringify({
      type: "run.checkpointed",
      runId: "run_1",
      attempt: 2,
      turnIndex: 3,
      wipCommitSha: "1234567",
      bundleBlobId: "blob_1",
      cassetteBlobId: "blob_2",
    }),
  );
  assert.equal(checkpoint.ok, true);

  const approvalReq = parseWorkerFrameJson(
    JSON.stringify({
      type: "approval.requested",
      runId: "run_1",
      djinnId: "dj_1",
      approvalId: "apr_1",
      capability: "http.write",
      summary: "Post release note",
      attempt: 1,
      payloadSha256: "a".repeat(64),
      method: "POST",
      targetUrl: "https://api.example.internal/releases",
      credentialLabel: "release-token",
      expiresAt: "2026-12-17T02:00:00Z",
      sourceEventIds: ["ev_1"],
    }),
  );
  assert.equal(approvalReq.ok, true);

  const dispatch = parseControlFrameJson(
    JSON.stringify(
      buildJobDispatchFrame({
        runId: "run_1",
        djinnId: "dj_1",
        workspaceId: "ws_alpha",
        idempotencyKey: "idem_1",
        driver: "container",
        branchRef: "darius/task-1",
        attempt: 1,
        runStartSha: "abcdef1",
        pinnedImageDigest: "docker.io/oven/bun@sha256:1234",
        fastPathPin: {
          blobSha: "b".repeat(64),
          imageDigest: "docker.io/oven/bun@sha256:1234",
          command: ["bun", "run", "/fast/script.ts"],
          policyJson: "{}",
          trustedEventId: "ev_trust_1",
        },
        bundleBlobId: "blob_g1",
        cassetteBlobId: "blob_c1",
        httpFetchMode: "strict_replay",
        trustLabel: "untrusted_internal",
      }),
    ),
  );
  assert.equal(dispatch.ok, true);

  const taintSealed = parseControlFrameJson(
    JSON.stringify({
      type: "taint.sealed",
      runId: "run_1",
      attempt: 1,
      trustLabel: "untrusted_external",
      fixedAllowedUrls: ["https://docs.example.internal/spec"],
      sourceEventIds: ["ev_ext_1"],
    }),
  );
  assert.equal(taintSealed.ok, true);

  const jobThaw = parseControlFrameJson(
    JSON.stringify({
      type: "job.thaw",
      runId: "run_1",
      djinnId: "dj_1",
      workspaceId: "ws_alpha",
      attempt: 2,
      driver: "microvm",
      branchRef: "darius/thaw-run_1-t2",
      runStartSha: "abcdef1",
      pinnedImageDigest: "docker.io/oven/bun@sha256:1234",
      bundleBlobId: "blob_g1",
      cassetteBlobId: "blob_c1",
      resumeFromTurn: 2,
      repoSlug: "alpha",
    }),
  );
  assert.equal(jobThaw.ok, true);
});

test("addRunCost increments atomically across overlapping calls without losing spend", async () => {
  const store = new MemoryControlPlaneStore();
  const run = seedWorkspaceAndRun(store);

  const deltas = [0.00125, 0.0025, 0.00375, 0.01, 0.0025];
  await Promise.all(
    deltas.map(async (delta) => {
      await Promise.resolve();
      store.addRunCost(run.id, delta);
    }),
  );

  assert.equal(store.getRun(run.id)?.costUsd, 0.02);
  assert.equal(store.addRunCost("run_missing", 0.01), null);
  assert.throws(() => store.addRunCost(run.id, -0.01), /non-negative/u);
});

test("consumeApprovalOnce succeeds exactly once and returns null on replay or invalid states", () => {
  const store = new MemoryControlPlaneStore();
  const run = seedWorkspaceAndRun(store);

  store.createApproval({
    id: "apr_single",
    workspaceId: "ws_alpha",
    djinnId: run.djinnId,
    runId: run.id,
    capability: "http.write",
    summary: "Publish status update",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: "2026-12-17T01:00:00Z",
    resolvedAt: null,
    attempt: 1,
    payloadSha256: "c".repeat(64),
    method: "POST",
    targetUrl: "https://api.example.internal/status",
    credentialLabel: "status-key",
    sourceEventIds: ["ev_1"],
    expiresAt: "2026-12-17T02:00:00Z",
    consumedAt: null,
  });

  // Pending approvals cannot be consumed.
  assert.equal(store.consumeApprovalOnce("apr_single", "2026-12-17T01:05:00Z"), null);

  // Approve, then expired timestamp fails.
  store.updateApproval("apr_single", {
    status: "approved",
    resolvedBy: "device:workstation-1",
    resolvedVia: "web",
    resolvedAt: "2026-12-17T01:02:00Z",
  });
  assert.equal(store.consumeApprovalOnce("apr_single", "2026-12-17T02:05:00Z"), null);

  // Valid first consumption succeeds; second replay returns null.
  const first = store.consumeApprovalOnce("apr_single", "2026-12-17T01:10:00Z");
  assert.ok(first !== null);
  assert.equal(first.consumedAt, "2026-12-17T01:10:00Z");

  const second = store.consumeApprovalOnce("apr_single", "2026-12-17T01:11:00Z");
  assert.equal(second, null);
});

test("encrypted run journal and run blobs round-trip with AAD binding and reject tampering or transplants", () => {
  const store = new MemoryControlPlaneStore();
  const run = seedWorkspaceAndRun(store);

  const exchange: JournalExchangePayload = {
    messages: [{ role: "user", content: "Inspect tests and fix failure." }],
    assistantText: "Checking unit test suite now.",
    toolCalls: [{ name: "exec_shell", args: { cmd: "bun run test" } }],
    model: "gemini-2.5-pro",
    provider: "gemini",
    inputTokens: 1200,
    outputTokens: 340,
  };

  // Fail closed when vault key is absent and plaintext is not opted in.
  assert.throws(
    () =>
      recordEncryptedTurn({
        store,
        runId: run.id,
        workspaceId: run.workspaceId,
        attempt: 1,
        turnIndex: 0,
        trustLabel: "untrusted_internal",
        sourceEventIds: ["ev_seed_1"],
        exchange,
        costUsd: 0.004,
        vaultMasterKeyHex: null,
      }),
    /vaultMasterKeyHex is required/u,
  );

  const turn = recordEncryptedTurn({
    store,
    runId: run.id,
    workspaceId: run.workspaceId,
    attempt: 1,
    turnIndex: 0,
    trustLabel: "untrusted_internal",
    sourceEventIds: ["ev_seed_1"],
    wipCommitSha: "deadbeef123",
    bundleBlobId: "blob_bundle_1",
    cassetteBlobId: "blob_cassette_1",
    exchange,
    costUsd: 0.004,
    vaultMasterKeyHex: MASTER_KEY,
  });

  const journal = readDecryptedJournal({
    store,
    runId: run.id,
    attempt: 1,
    vaultMasterKeyHex: MASTER_KEY,
  });
  assert.equal(journal.length, 1);
  assert.deepEqual(journal[0]?.exchange, exchange);
  assert.equal(journal[0]?.record.wipCommitSha, "deadbeef123");

  // Transplanted encrypted journal envelope into another runId must fail GCM AAD authentication.
  store.appendJournalEntry({
    ...turn,
    id: "rj_transplanted",
    runId: "run_other",
  });
  assert.throws(
    () =>
      readDecryptedJournal({
        store,
        runId: "run_other",
        attempt: 1,
        vaultMasterKeyHex: MASTER_KEY,
      }),
    /unable to authenticate|Unsupported state/iu,
  );

  // Run blob round-trip + tamper + transplant checks.
  const payloadBytes = new TextEncoder().encode("git-bundle-binary-payload");
  assert.throws(
    () =>
      storeEncryptedRunBlob({
        store,
        workspaceId: run.workspaceId,
        runId: run.id,
        attempt: 1,
        turnIndex: 0,
        blobKind: "git_bundle",
        data: payloadBytes,
        vaultMasterKeyHex: null,
      }),
    /vaultMasterKeyHex is required/u,
  );

  const blobRecord = storeEncryptedRunBlob({
    store,
    workspaceId: run.workspaceId,
    runId: run.id,
    attempt: 1,
    turnIndex: 0,
    blobKind: "git_bundle",
    data: payloadBytes,
    vaultMasterKeyHex: MASTER_KEY,
    id: "blob_bundle_1",
  });
  const loaded = loadDecryptedRunBlob({
    store,
    blobId: blobRecord.id,
    vaultMasterKeyHex: MASTER_KEY,
  });
  assert.ok(loaded !== null);
  assert.deepEqual(loaded.data, payloadBytes);

  // Tampering with ciphertext fails GCM verification.
  const rawCipher = String(blobRecord.encryptedBlobJson.ciphertextHex ?? "");
  const flipped = `${rawCipher.startsWith("0") ? "f" : "0"}${rawCipher.slice(1)}`;
  store.putRunBlob({
    ...blobRecord,
    id: "blob_tampered",
    encryptedBlobJson: {
      ...blobRecord.encryptedBlobJson,
      ciphertextHex: flipped,
    },
  });
  assert.throws(
    () =>
      loadDecryptedRunBlob({
        store,
        blobId: "blob_tampered",
        vaultMasterKeyHex: MASTER_KEY,
      }),
    /unable to authenticate|Unsupported state/iu,
  );

  // Transplanting encrypted blob to a different turnIndex or blobKind fails AAD check.
  store.putRunBlob({
    ...blobRecord,
    id: "blob_transplanted",
    turnIndex: 9,
  });
  assert.throws(
    () =>
      loadDecryptedRunBlob({
        store,
        blobId: "blob_transplanted",
        vaultMasterKeyHex: MASTER_KEY,
      }),
    /unable to authenticate|Unsupported state/iu,
  );
  assert.throws(
    () =>
      loadDecryptedRunBlob({
        store,
        blobId: blobRecord.id,
        expectedContext: { runId: "run_wrong" },
        vaultMasterKeyHex: MASTER_KEY,
      }),
    /unable to authenticate|Unsupported state/iu,
  );
});

test("prepareForkRuns allocates unique child runs and branches and blocks cross-vendor mid-run forks", () => {
  const store = new MemoryControlPlaneStore();
  const parent = seedWorkspaceAndRun(store);

  recordEncryptedTurn({
    store,
    runId: parent.id,
    workspaceId: parent.workspaceId,
    attempt: 1,
    turnIndex: 0,
    trustLabel: "untrusted_internal",
    sourceEventIds: ["ev_seed_1"],
    exchange: {
      messages: [{ role: "user", content: "Draft implementation" }],
      assistantText: "Working with Gemini reasoning trace.",
      toolCalls: [],
      model: "gemini-2.5-pro",
      provider: "gemini",
      inputTokens: 500,
      outputTokens: 200,
    },
    vaultMasterKeyHex: MASTER_KEY,
  });

  // Mid-run fork from turn 1 rejects switching vendor from Gemini to Anthropic.
  assert.throws(
    () =>
      prepareForkRuns({
        store,
        parentRunId: parent.id,
        forkFromTurn: 1,
        forkCount: 2,
        requestedModels: ["gemini-2.5-pro", "claude-sonnet-4-6"],
        nowIso: "2026-12-17T01:30:00Z",
      }),
    /same vendor 'gemini'/u,
  );

  // Invalid forkCount rejected.
  assert.throws(
    () =>
      prepareForkRuns({
        store,
        parentRunId: parent.id,
        forkFromTurn: 1,
        forkCount: 9,
      }),
    /between 1 and 8/u,
  );

  // Same-vendor mid-run fork succeeds with unique IDs, branches, inherited pins, and run.forked event.
  const midFork = prepareForkRuns({
    store,
    parentRunId: parent.id,
    forkFromTurn: 1,
    forkCount: 3,
    requestedModels: ["gemini-2.5-pro", "gemini-2.5-flash", "google/gemini-2.5-pro"],
    nowIso: "2026-12-17T01:31:00Z",
  });
  assert.equal(midFork.runs.length, 3);
  assert.equal(midFork.event.kind, "run.forked");
  const ids = new Set(midFork.runs.map((r) => r.id));
  assert.equal(ids.size, 3);
  assert.deepEqual(
    midFork.runs.map((r) => r.branchRef),
    ["darius/fork-run_parent_1-1", "darius/fork-run_parent_1-2", "darius/fork-run_parent_1-3"],
  );
  for (const child of midFork.runs) {
    assert.equal(child.parentRunId, parent.id);
    assert.equal(child.forkFromTurn, 1);
    assert.equal(child.attempt, 1);
    assert.equal(child.runStartSha, parent.runStartSha);
    assert.equal(child.pinnedImageDigest, parent.pinnedImageDigest);
  }

  // Cold fork (forkFromTurn === 0) permits cross-vendor models.
  const coldFork = prepareForkRuns({
    store,
    parentRunId: parent.id,
    forkFromTurn: 0,
    forkCount: 2,
    requestedModels: ["gemini-2.5-pro", "claude-sonnet-4-6"],
    nowIso: "2026-12-17T01:32:00Z",
  });
  assert.equal(coldFork.runs.length, 2);
  assert.deepEqual(
    coldFork.runs.map((r) => r.branchRef),
    ["darius/fork-run_parent_1-4", "darius/fork-run_parent_1-5"],
  );
});

test("computeNextCronDueAt evaluates 5-field UTC cron expressions and tickDueJobs re-arms recurring schedules", () => {
  assert.equal(
    computeNextCronDueAt("*/15 * * * *", new Date("2026-12-14T07:05:00Z")),
    "2026-12-14T07:15:00.000Z",
  );
  assert.equal(
    computeNextCronDueAt("*/15 * * * *", new Date("2026-12-14T07:15:00Z")),
    "2026-12-14T07:30:00.000Z",
  );
  assert.equal(
    computeNextCronDueAt("30 7 * * *", new Date("2026-12-14T07:30:00Z")),
    "2026-12-15T07:30:00.000Z",
  );
  // 2026-12-18 is Friday; next weekday 09:00 UTC is Monday 2026-12-21.
  assert.equal(
    computeNextCronDueAt("0 9 * * 1-5", new Date("2026-12-18T09:00:00Z")),
    "2026-12-21T09:00:00.000Z",
  );
  assert.equal(computeNextCronDueAt("0 0 31 2 *", new Date("2026-12-14T00:00:00Z")), null);
  assert.equal(computeNextCronDueAt("invalid cron", new Date("2026-12-14T00:00:00Z")), null);

  const store = new MemoryControlPlaneStore();
  seedWorkspaceAndRun(store);

  store.upsertJob({
    id: "job_recurring",
    workspaceId: "ws_alpha",
    djinnId: "dj_alpha_master",
    slug: "quarter-hour-vigil",
    title: "Quarter hour vigil",
    triggerKind: "schedule",
    scheduleCron: "*/15 * * * *",
    checkCommand: "true",
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
    nextDueAt: "2026-12-14T07:00:00Z",
  });

  store.upsertJob({
    id: "job_oneshot",
    workspaceId: "ws_alpha",
    djinnId: "dj_alpha_master",
    slug: "one-shot",
    title: "One shot",
    triggerKind: "order",
    scheduleCron: null,
    checkCommand: null,
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
    nextDueAt: "2026-12-14T07:00:00Z",
  });

  const tick1 = tickDueJobs(store, new Date("2026-12-14T07:02:00Z"));
  assert.equal(tick1.length, 2);
  assert.equal(store.getJob("job_recurring")?.nextDueAt, "2026-12-14T07:15:00.000Z");
  assert.equal(store.getJob("job_oneshot")?.nextDueAt, null);

  // Same 15-minute window queues zero runs.
  const tick2 = tickDueJobs(store, new Date("2026-12-14T07:10:00Z"));
  assert.equal(tick2.length, 0);

  // Next 15-minute slot queues the recurring job again and re-arms for 07:30.
  const tick3 = tickDueJobs(store, new Date("2026-12-14T07:15:00Z"));
  assert.equal(tick3.length, 1);
  assert.equal(tick3[0]?.jobId, "job_recurring");
  assert.equal(store.getJob("job_recurring")?.nextDueAt, "2026-12-14T07:30:00.000Z");
});

test("PostgresControlPlaneStore persists and hydrates M4 tables, atomic cost, and single-use approvals", () => {
  const statements: string[] = [];
  let approvalConsumedInDb = false;
  let dbCostUsd = 0.05;

  const driver: SyncSqlDriver = {
    exec(sql: string): void {
      statements.push(sql);
    },
    queryJsonValue(sql: string): JsonValue {
      statements.push(sql);
      if (sql === HYDRATE_ALL_SQL) {
        return {
          runs: [
            {
              id: "run_pg_1",
              workspace_id: "ws_alpha",
              djinn_id: "dj_1",
              job_id: null,
              worker_id: null,
              idempotency_key: "idem_pg_1",
              status: "running",
              isolation: "container",
              branch_ref: "darius/pg-1",
              commit_sha: null,
              failure_reason: null,
              cost_usd: dbCostUsd,
              created_at: "2026-12-17T00:00:00Z",
              finished_at: null,
              attempt: 2,
              run_start_sha: "abcdef1",
              pinned_image_digest: "docker.io/oven/bun@sha256:9999",
              parent_run_id: null,
              fork_from_turn: null,
              worker_reported_cost_usd: 0.05,
              trust_label: "untrusted_internal",
              taint_source_event_ids: ["ev_1"],
            },
          ],
          approvals: [
            {
              id: "apr_pg_1",
              workspace_id: "ws_alpha",
              djinn_id: "dj_1",
              run_id: "run_pg_1",
              capability: "http.write",
              summary: "Deploy release",
              status: "approved",
              resolved_by: "device:workstation-1",
              resolved_via: "web",
              resolution_note: "ok",
              trusted_event_id: "ev_t1",
              created_at: "2026-12-17T00:00:00Z",
              resolved_at: "2026-12-17T00:01:00Z",
              attempt: 2,
              payload_sha256: "d".repeat(64),
              method: "POST",
              target_url: "https://api.example.internal/deploy",
              credential_label: "deploy-key",
              source_event_ids: ["ev_1"],
              expires_at: "2026-12-17T01:00:00Z",
              consumed_at: null,
            },
          ],
          run_journal: [
            {
              id: "rj_pg_1",
              run_id: "run_pg_1",
              workspace_id: "ws_alpha",
              attempt: 2,
              turn_index: 0,
              trust_label: "untrusted_internal",
              source_event_ids: ["ev_1"],
              wip_commit_sha: "1112223",
              bundle_blob_id: "blob_pg_1",
              cassette_blob_id: null,
              encrypted_exchange_json: { format: "aes-256-gcm-v1", provider: "gemini" },
              cost_usd: 0.01,
              created_at: "2026-12-17T00:01:00Z",
            },
          ],
          run_blobs: [
            {
              id: "blob_pg_1",
              workspace_id: "ws_alpha",
              run_id: "run_pg_1",
              attempt: 2,
              turn_index: 0,
              blob_kind: "git_bundle",
              sha256: "e".repeat(64),
              byte_length: 128,
              encrypted_blob_json: { format: "aes-256-gcm-v1" },
              created_at: "2026-12-17T00:01:00Z",
            },
          ],
          webauthn_credentials: [
            {
              id: "cred_1",
              label: "workstation-1-passkey",
              rp_id: "darius.example.internal",
              algorithm: "ES256",
              public_key_pem: "-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----",
              sign_count: 4,
              created_at: "2026-12-17T00:00:00Z",
              last_used_at: "2026-12-17T00:01:00Z",
            },
          ],
        };
      }
      if (sql.includes("SET cost_usd = cost_usd +")) {
        dbCostUsd = Math.round((dbCostUsd + 0.025) * 1_000_000) / 1_000_000;
        return { cost_usd: dbCostUsd };
      }
      if (sql.includes("WITH updated AS")) {
        if (approvalConsumedInDb) {
          return { consumed: false, consumed_at: null };
        }
        approvalConsumedInDb = true;
        return { consumed: true, consumed_at: "2026-12-17T00:02:00Z" };
      }
      return null;
    },
  };

  const store = new PostgresControlPlaneStore(driver);
  assert.equal(store.hydrateCounts().runJournal, 1);
  assert.equal(store.hydrateCounts().runBlobs, 1);
  assert.equal(store.hydrateCounts().passkeyCredentials, 1);
  assert.equal(store.getRun("run_pg_1")?.attempt, 2);
  assert.equal(store.getRunBlob("blob_pg_1")?.blobKind, "git_bundle");
  assert.equal(store.getPasskeyCredential("cred_1")?.signCount, 4);

  const updatedRun = store.addRunCost("run_pg_1", 0.025);
  assert.equal(updatedRun?.costUsd, 0.075);

  const consumed = store.consumeApprovalOnce("apr_pg_1", "2026-12-17T00:02:00Z");
  assert.equal(consumed?.consumedAt, "2026-12-17T00:02:00Z");
  assert.equal(store.consumeApprovalOnce("apr_pg_1", "2026-12-17T00:03:00Z"), null);

  store.upsertPasskeyCredential({
    id: "cred_2",
    label: "laptop-1-passkey",
    rpId: "darius.example.internal",
    algorithm: "EdDSA",
    publicKeyPem: "-----BEGIN PUBLIC KEY-----\nTEST2\n-----END PUBLIC KEY-----",
    signCount: 0,
    createdAt: "2026-12-17T00:04:00Z",
    lastUsedAt: null,
  });
  assert.equal(store.listPasskeyCredentials().length, 2);

  const joined = statements.join("\n");
  assert.ok(joined.includes("SET cost_usd = cost_usd +"));
  assert.ok(joined.includes("INSERT INTO webauthn_credentials"));
});
