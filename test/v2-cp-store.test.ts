import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";

import { applyMigrations, createFakeMigrationDb, loadMigrationFiles } from "../src/v2/control-plane/db.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";

const ROOT = join(import.meta.dirname, "..");

test("loadMigrationFiles loads numbered Postgres SQL files and applyMigrations is idempotent and tamper-detecting", async () => {
  const files = loadMigrationFiles(join(ROOT, "sql/v2"));
  assert.equal(files.length, 11);
  assert.equal(files[0]?.name, "001_initial.sql");
  assert.equal(files[1]?.name, "002_store_persistence_columns.sql");
  assert.equal(files[2]?.name, "003_model_routing.sql");
  assert.equal(files[3]?.name, "004_worker_repos.sql");
  assert.equal(files[4]?.name, "005_m4_autonomous_membrane.sql");
  assert.equal(files[5]?.name, "006_job_instructions.sql");
  assert.equal(files[6]?.name, "007_handoffs.sql");
  assert.equal(files[7]?.name, "008_handoff_hardening.sql");
  assert.equal(files[8]?.name, "009_unquote_tracker_yaml_scalars.sql");
  assert.equal(files[9]?.name, "010_m118_memory_and_leases.sql");
  assert.equal(files[10]?.name, "011_m118_orders_and_collie_dispatch.sql");

  const { db } = createFakeMigrationDb();
  const first = await applyMigrations(db, files);
  assert.deepEqual(first.applied, [
    "001_initial.sql",
    "002_store_persistence_columns.sql",
    "003_model_routing.sql",
    "004_worker_repos.sql",
    "005_m4_autonomous_membrane.sql",
    "006_job_instructions.sql",
    "007_handoffs.sql",
    "008_handoff_hardening.sql",
    "009_unquote_tracker_yaml_scalars.sql",
    "010_m118_memory_and_leases.sql",
    "011_m118_orders_and_collie_dispatch.sql",
  ]);
  assert.deepEqual(first.skipped, []);

  const second = await applyMigrations(db, files);
  assert.deepEqual(second.applied, []);
  assert.deepEqual(second.skipped, [
    "001_initial.sql",
    "002_store_persistence_columns.sql",
    "003_model_routing.sql",
    "004_worker_repos.sql",
    "005_m4_autonomous_membrane.sql",
    "006_job_instructions.sql",
    "007_handoffs.sql",
    "008_handoff_hardening.sql",
    "009_unquote_tracker_yaml_scalars.sql",
    "010_m118_memory_and_leases.sql",
    "011_m118_orders_and_collie_dispatch.sql",
  ]);

  await assert.rejects(
    applyMigrations(db, [{ name: "001_initial.sql", sql: "-- mutated", sha256: "0".repeat(64) }]),
    /digest mismatch/,
  );
});

test("MemoryControlPlaneStore enforces master Djinn uniqueness, Candle dedupe, human-only trusted events and approve tokens", () => {
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_1",
    slug: "demo",
    displayName: "Demo",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "🪔",
    dailySpendCap: 25,
    createdAt: "2026-12-14T10:00:00Z",
  });

  store.createDjinn({
    id: "dj_m1",
    workspaceId: "ws_1",
    role: "master",
    parentDjinnId: null,
    title: "Master Djinn",
    status: "idle",
    harness: "pi",
    model: null,
    isolation: null,
    branchRef: null,
    baseCommitSha: null,
    createdAt: "2026-12-14T10:00:00Z",
    updatedAt: "2026-12-14T10:00:00Z",
  });

  assert.throws(() =>
    store.createDjinn({
      id: "dj_m2",
      workspaceId: "ws_1",
      role: "master",
      parentDjinnId: null,
      title: "Duplicate Master",
      status: "idle",
      harness: "pi",
      model: null,
      isolation: null,
      branchRef: null,
      baseCommitSha: null,
      createdAt: "2026-12-14T10:00:00Z",
      updatedAt: "2026-12-14T10:00:00Z",
    }),
  );

  // Candle dedupe by (workspace_id, key).
  store.upsertCandle({
    id: "c_1",
    workspaceId: "ws_1",
    key: "vigil:daily",
    title: "First",
    body: "Body 1",
    severity: "high",
    state: "lit",
    owningDjinnId: "dj_m1",
    sourceRunId: null,
    answerText: null,
    trustedEventId: null,
    litAt: "2026-12-14T10:00:00Z",
    updatedAt: "2026-12-14T10:00:00Z",
  });
  store.upsertCandle({
    id: "c_1",
    workspaceId: "ws_1",
    key: "vigil:daily",
    title: "Updated",
    body: "Body 2",
    severity: "high",
    state: "lit",
    owningDjinnId: "dj_m1",
    sourceRunId: null,
    answerText: null,
    trustedEventId: null,
    litAt: "2026-12-14T10:00:00Z",
    updatedAt: "2026-12-14T10:05:00Z",
  });
  assert.equal(store.listCandles("ws_1").length, 1);
  assert.equal(store.getCandleByKey("ws_1", "vigil:daily")?.title, "Updated");

  // Non-human cannot write trusted events or hold approve tokens.
  assert.throws(() =>
    store.appendEvent({
      workspaceId: "ws_1",
      djinnId: "dj_m1",
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { note: "spoofed" },
    }),
  );
  assert.throws(() =>
    store.addApiToken({
      id: "t_bad",
      label: "agent",
      tokenHash: "abc",
      scope: "approve",
      isHuman: false,
      workspaceId: null,
      revokedAt: null,
    }),
  );

  // Idempotent run creation.
  const run1 = store.createRun({
    id: "run_1",
    workspaceId: "ws_1",
    djinnId: "dj_m1",
    jobId: null,
    workerId: null,
    idempotencyKey: "idem_same",
    status: "queued",
    isolation: "container",
    branchRef: null,
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-14T10:00:00Z",
    finishedAt: null,
  });
  const run2 = store.createRun({ ...run1, id: "run_2" });
  assert.equal(run2.id, "run_1");
});
