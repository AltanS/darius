import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { join } from "node:path";

import type { JsonValue } from "../src/core/model.ts";
import {
  buildCanonicalCollieSchemaFixture,
  verifyCollieSchemaParity,
} from "../scripts/gen_collie_wire_client.ts";
import { CollieV2Bridge } from "../src/v2/collie/bridge.ts";
import {
  exportEd25519PublicKeyBase64,
  signHillAnswerWithPrivateKey,
  verifySignedHillAnswer,
} from "../src/v2/collie/hill-auth.ts";
import {
  COLLIE_WIRE_V2_OPS,
  createCollieWireV2Client,
  sanitizeRunnersList,
  type CollieWireV2RpcCall,
  type CollieWireV2RpcTransport,
} from "../src/v2/collie/schema-client.ts";
import type { CollieFormAskAnswer, CollieWireTransport } from "../src/v2/collie/wire-client.ts";
import type { DjinnEmitItem, DjinnOperatorMessage, DjinnRegisterParams } from "../src/v2/contracts/collie-wire.ts";
import { isJsonRecord, type JsonRecord } from "../src/v2/contracts/json.ts";
import type { AuthConfig } from "../src/v2/control-plane/auth.ts";
import { lightCandle } from "../src/v2/control-plane/candles.ts";
import {
  CollieJobDispatcher,
  dispatchCollieJob,
  type OfflineEmailAlertPayload,
} from "../src/v2/control-plane/collie-dispatcher.ts";
import { applyMigrations, createFakeMigrationDb, loadMigrationFiles } from "../src/v2/control-plane/db.ts";
import { ensureWorkspaceMasterDjinn } from "../src/v2/control-plane/djinn-engine.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { HYDRATE_ALL_SQL, PostgresControlPlaneStore, type SyncSqlDriver } from "../src/v2/control-plane/pg-store.ts";
import { tickDueJobs } from "../src/v2/control-plane/scheduler.ts";
import { MemoryControlPlaneStore, type JobRecord } from "../src/v2/control-plane/store.ts";
import { WorkerHub } from "../src/v2/control-plane/worker-hub.ts";

const ROOT = join(import.meta.dirname, "..");

function seedBoundWorkspace(store: MemoryControlPlaneStore, wsId: string = "ws_klaracase", projectId: string = "proj_klaracase"): void {
  store.upsertWorkspace({
    id: wsId,
    slug: wsId.replace(/^ws_/u, ""),
    displayName: "KlaraCase",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    createdAt: "2026-12-30T00:00:00.000Z",
  });
  store.upsertProjectBinding({
    workspaceId: wsId,
    projectId,
    boundAt: "2026-12-30T00:00:00.000Z",
    verifiedBy: "operator-1",
  });
  ensureWorkspaceMasterDjinn(store, wsId, "2026-12-30T00:00:00.000Z");
}

function makeCollieJob(overrides: Partial<JobRecord> & { readonly id: string; readonly slug: string }): JobRecord {
  return {
    workspaceId: "ws_klaracase",
    djinnId: "dj_master_ws_klaracase",
    title: `Job ${overrides.slug}`,
    triggerKind: "schedule",
    scheduleCron: "0 * * * *",
    checkCommand: null,
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
    nextDueAt: "2026-12-30T10:00:00.000Z",
    executor: "collie",
    onOffline: "skip",
    runnerId: "claude-laptop",
    missedPeriods: 0,
    consecutiveEqualFailures: 0,
    lastFailureHash: null,
    ...overrides,
  };
}

class FakeCollieRpc implements CollieWireV2RpcTransport {
  readonly calls: CollieWireV2RpcCall[] = [];
  runners: JsonValue[] = [];
  reachable = true;
  sessionHandler: (params: JsonRecord) => JsonRecord = () => ({
    ok: true,
    sessionId: "sess_1",
    status: "completed",
    exitCode: 0,
    summary: "ok",
    costUsd: 0,
  });

  async call(req: CollieWireV2RpcCall): Promise<JsonRecord> {
    this.calls.push(req);
    if (!this.reachable && req.op !== "asks.post") {
      throw new Error("ECONNREFUSED: no Collie member reachable");
    }
    if (req.op === "runners.list") {
      return { ok: true, runners: this.runners };
    }
    if (req.op === "session.run") {
      return this.sessionHandler(req.params);
    }
    if (req.op === "asks.post") {
      return {
        ok: true,
        askId: `hill_${String(req.params.externalId ?? "x")}`,
        externalId: String(req.params.externalId ?? ""),
        deduplicated: false,
      };
    }
    if (req.op === "asks.list") {
      return { ok: true, asks: [] };
    }
    if (req.op === "warrant.verify") {
      return { ok: true, valid: true, scopes: ["dispatch"], expiresAt: "2027-01-01T00:00:00.000Z" };
    }
    return { ok: true };
  }
}

test("011_m118_orders_and_collie_dispatch.sql loads idempotently with all Spec 03 tables and constraints", async () => {
  const files = loadMigrationFiles(join(ROOT, "sql/v2"));
  const mig011 = files.find((f) => f.name === "011_m118_orders_and_collie_dispatch.sql");
  assert.ok(mig011 !== undefined);

  for (const snippet of [
    "CREATE TABLE IF NOT EXISTS orders",
    "CHECK (cause IN ('cron_job', 'djinn_wake', 'operator'))",
    "CHECK (status IN ('queued', 'running', 'human_held', 'completed', 'failed', 'cancelled', 'skipped_offline'))",
    "ADD COLUMN IF NOT EXISTS executor TEXT NOT NULL DEFAULT 'worker'",
    "CHECK (executor IN ('worker', 'collie'))",
    "ADD COLUMN IF NOT EXISTS on_offline TEXT NOT NULL DEFAULT 'skip'",
    "ADD COLUMN IF NOT EXISTS runner_id TEXT",
    "ADD COLUMN IF NOT EXISTS check_command TEXT",
    "ADD COLUMN IF NOT EXISTS missed_periods INT NOT NULL DEFAULT 0",
    "ADD COLUMN IF NOT EXISTS consecutive_equal_failures INT NOT NULL DEFAULT 0",
    "ADD COLUMN IF NOT EXISTS last_failure_hash TEXT",
    "CREATE TABLE IF NOT EXISTS paired_devices",
    "public_key_ed25519_b64 TEXT NOT NULL",
    "CREATE TABLE IF NOT EXISTS hill_nonces",
    "CREATE TABLE IF NOT EXISTS bucket_usage_log",
  ]) {
    assert.ok(mig011.sql.includes(snippet), `missing SQL snippet in 011: ${snippet}`);
  }
  assert.equal(mig011.sql.includes("\u2014"), false, "migration 011 must contain zero em dashes");

  const { db } = createFakeMigrationDb();
  const first = await applyMigrations(db, files);
  assert.equal(first.applied[10], "011_m118_orders_and_collie_dispatch.sql");
  const second = await applyMigrations(db, files);
  assert.deepEqual(second.applied, []);
});

test("typed Collie Wire v2 client separates dispatch vs narrow candle_push Warrants and passes schema parity verifier", async () => {
  assert.equal(COLLIE_WIRE_V2_OPS.length, 12);
  const fixture = buildCanonicalCollieSchemaFixture();
  assert.equal(verifyCollieSchemaParity(fixture).ok, true);

  // Drift detection catches missing op and param mismatch.
  const drifted = verifyCollieSchemaParity({
    version: 2,
    ops: [
      ...fixture.ops.filter((o) => o.op !== "tree.publish"),
      { op: "future.unknown_op", requiredParams: [] },
    ],
  });
  assert.equal(drifted.ok, false);
  assert.deepEqual(drifted.missingInClient, ["future.unknown_op"]);
  assert.deepEqual(drifted.extraInClient, ["tree.publish"]);

  // CLI schema-parity self-check exits 0 cleanly.
  const cli = spawnSync("bun", [join(ROOT, "scripts/gen_collie_wire_client.ts"), "--self-check"], {
    encoding: "utf8",
  });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /schema parity OK/u);

  // Client sends dispatchWarrant for runners/session/tree/warrant and narrow candlePushWarrant for asks.post/asks.list.
  const rpc = new FakeCollieRpc();
  rpc.runners = [
    {
      runnerId: "claude-laptop",
      machineId: "thinkpad-1",
      harness: "claude",
      status: "ready",
      online: true,
      sandboxMode: "bwrap_net_proxy",
      bucket: "claude-pro",
      bucketPerHour: 4,
      secretEnvLeak: "should-be-stripped",
    },
  ];
  const client = createCollieWireV2Client({
    dispatchWarrant: "warrant_dispatch_broad",
    candlePushWarrant: "warrant_candle_push_narrow",
    transport: rpc,
  });

  const listed = await client.runnersList({ projectId: "proj_1" });
  assert.equal(listed.runners.length, 1);
  assert.equal("secretEnvLeak" in (listed.runners[0] ?? {}), false);
  await client.runnersDiscover();
  await client.runnersDoctor({ runnerId: "claude-laptop" });
  await client.sessionRun({
    projectId: "proj_1",
    orderId: "ord_1",
    runnerId: "claude-laptop",
    cause: "cron_job",
    originPrincipal: "scheduler:cron_job",
  });
  await client.sessionSend({ sessionId: "sess_1", body: "continue" });
  await client.sessionStop({ sessionId: "sess_1" });
  await client.sessionChat({ sessionId: "sess_1", message: "status?" });
  await client.asksPost({
    externalId: "cnd_1",
    projectId: "proj_1",
    title: "Need approval",
    body: "Body",
    severity: "high",
  });
  await client.asksList({ projectId: "proj_1" });
  await client.runnersPropose({
    candidateId: "cand_codex_acp",
    projectId: "proj_1",
    wakeTrust: "human_verified",
    unattended: "boxed",
    sandbox: "bwrap_egress",
  });
  await client.warrantVerify({ warrant: "warrant_dispatch_broad" });
  await client.treePublish({
    screenId: "tree/jobs",
    title: "Hub Jobs",
    projectId: "proj_1",
    tree: { kind: "card", id: "crd_jobs_test", kids: [{ kind: "para", id: "par_1", text: "ok" }] },
  });

  assert.equal(rpc.calls.length, 12);
  for (const call of rpc.calls) {
    if (call.op === "asks.post" || call.op === "asks.list" || call.op === "tree.publish") {
      assert.equal(call.warrant, "warrant_candle_push_narrow");
      assert.equal(call.warrantScope, "candle_push");
    } else {
      assert.equal(call.warrant, "warrant_dispatch_broad");
      assert.equal(call.warrantScope, "dispatch");
    }
  }

  // Sanitizer drops invalid rows safely.
  assert.equal(sanitizeRunnersList([{ invalid: true }]).length, 0);
});

test("4-step dispatch ladder: Step 1 net-none check ($0), Step 2 pinned exit-75 fallthrough, Step 3 boxed runner, Step 4 3-equal-fail Hill Candle", async () => {
  const store = new MemoryControlPlaneStore();
  seedBoundWorkspace(store);
  const rpc = new FakeCollieRpc();
  rpc.runners = [
    {
      runnerId: "claude-laptop",
      machineId: "thinkpad-1",
      harness: "claude",
      status: "ready",
      online: true,
      sandboxMode: "bwrap_net_proxy",
    },
  ];
  const client = createCollieWireV2Client({
    dispatchWarrant: "w_dispatch",
    candlePushWarrant: "w_candle_narrow",
    transport: rpc,
  });

  // Coexistence: worker executor stays on tickDueJobs; collie executor runs on CollieJobDispatcher only.
  const workerJob = store.upsertJob(
    makeCollieJob({
      id: "job_worker_legacy",
      slug: "legacy-worker-job",
      executor: "worker",
    }),
  );
  const collieJob1 = store.upsertJob(
    makeCollieJob({
      id: "job_step1",
      slug: "step1-check",
      checkCommand: "test -f ok.flag",
    }),
  );

  const workerRuns = tickDueJobs(store, new Date("2026-12-30T10:05:00.000Z"));
  assert.equal(workerRuns.length, 1);
  assert.equal(workerRuns[0]?.jobId, workerJob.id);

  // Step 1: checkCommand exits 0 -> quiet grey job.check_ok event ($0 LLM), zero Step 3 runner call.
  rpc.sessionHandler = (params) => {
    assert.equal(params.runnerId, "bwrap-check");
    assert.equal(params.sandboxMode, "bwrap_net_none");
    assert.equal(params.projectId, "proj_klaracase");
    return { ok: true, sessionId: "sess_chk_1", status: "completed", exitCode: 0, summary: "clean", costUsd: 0 };
  };
  const dispatcher = new CollieJobDispatcher({ store, collieClient: client });
  const tickRes = await dispatcher.tickDueJobs(new Date("2026-12-30T10:05:00.000Z"));
  assert.equal(tickRes.length, 1);
  assert.equal(tickRes[0]?.result.outcome, "check_ok");
  assert.equal(
    store.listEventsSince(0, "ws_klaracase").some((ev) => ev.kind === "job.check_ok"),
    true,
  );
  assert.equal(store.getJob(collieJob1.id)?.nextDueAt, "2026-12-30T11:00:00.000Z");

  // Step 2 -> Step 3 fallthrough: checkCommand exits 1, pinned fast-path exits 75 -> falls through to Step 3 catalog runner!
  const stepSequence: string[] = [];
  rpc.sessionHandler = (params) => {
    const rid = String(params.runnerId);
    stepSequence.push(`${rid}:${String(params.sandboxMode)}`);
    if (rid === "bwrap-check") {
      return { ok: false, sessionId: "s1", status: "completed", exitCode: 1, summary: "dirty", costUsd: 0 };
    }
    if (rid === "bwrap-fast-path") {
      return { ok: false, sessionId: "s2", status: "completed", exitCode: 75, summary: "deopt", costUsd: 0 };
    }
    return { ok: true, sessionId: "s3", status: "completed", exitCode: 0, summary: "fixed via LLM", costUsd: 0.12 };
  };
  const jobStep2 = store.upsertJob(
    makeCollieJob({
      id: "job_step2_fallthrough",
      slug: "fallthrough-job",
      checkCommand: "git diff --quiet",
      fastPathPin: {
        blobSha: "a".repeat(64),
        imageDigest: "sha256:1234",
        command: ["scripts/fast-fix.sh"],
        policyJson: "{}",
        trustedEventId: "ev_pin_1",
      },
    }),
  );
  const fallRes = await dispatchCollieJob({ store, collieClient: client }, jobStep2, new Date("2026-12-30T10:10:00.000Z"));
  assert.equal(fallRes.outcome, "completed");
  assert.deepEqual(stepSequence, [
    "bwrap-check:bwrap_net_none",
    "bwrap-fast-path:bwrap_net_none",
    "claude-laptop:bwrap_net_proxy",
  ]);
  assert.equal(
    store.listEventsSince(0, "ws_klaracase").some((ev) => ev.kind === "jit.deopt"),
    true,
  );

  // Step 4: Three consecutive identical failures block the job and push ONE deduplicated Hill Candle using narrow candle_push Warrant!
  const jobFail = store.upsertJob(
    makeCollieJob({
      id: "job_fail3",
      slug: "flaky-build",
    }),
  );
  rpc.sessionHandler = () => ({
    ok: false,
    sessionId: "sess_fail",
    status: "failed",
    exitCode: 1,
    failureReason: "TypeScript compile error TS2307 in src/app.ts",
    costUsd: 0,
  });

  const f1 = await dispatchCollieJob({ store, collieClient: client }, store.getJob(jobFail.id) ?? jobFail, new Date("2026-12-30T10:20:00.000Z"));
  assert.equal(f1.outcome, "failed");
  if (f1.outcome === "failed") assert.equal(f1.blockedNow, false);
  assert.equal(store.getJob(jobFail.id)?.consecutiveEqualFailures, 1);

  const f2 = await dispatchCollieJob({ store, collieClient: client }, store.getJob(jobFail.id) ?? jobFail, new Date("2026-12-30T10:25:00.000Z"));
  assert.equal(f2.outcome, "failed");
  if (f2.outcome === "failed") assert.equal(f2.blockedNow, false);
  assert.equal(store.getJob(jobFail.id)?.consecutiveEqualFailures, 2);

  const f3 = await dispatchCollieJob({ store, collieClient: client }, store.getJob(jobFail.id) ?? jobFail, new Date("2026-12-30T10:30:00.000Z"));
  assert.equal(f3.outcome, "failed");
  if (f3.outcome === "failed") {
    assert.equal(f3.step, 4);
    assert.equal(f3.blockedNow, true);
    assert.equal(f3.candle?.key, "job-blocked:flaky-build");
  }
  const hillPushes = rpc.calls.filter((c) => c.op === "asks.post");
  assert.equal(hillPushes.length, 1);
  assert.equal(hillPushes[0]?.warrant, "w_candle_narrow");
  assert.equal(hillPushes[0]?.params.externalId, store.getCandleByKey("ws_klaracase", "job-blocked:flaky-build")?.id);

  // Subsequent tick skips cleanly because job is blocked.
  const f4 = await dispatchCollieJob({ store, collieClient: client }, store.getJob(jobFail.id) ?? jobFail, new Date("2026-12-30T10:35:00.000Z"));
  assert.equal(f4.outcome, "skipped_blocked");
});

test("needs_login never retries or increments failures, human_held skips cleanly, and on_offline enforces skip/queue/fallback + spend cap", async () => {
  const store = new MemoryControlPlaneStore();
  seedBoundWorkspace(store);
  const rpc = new FakeCollieRpc();
  const client = createCollieWireV2Client({
    dispatchWarrant: "w_dispatch",
    candlePushWarrant: "w_candle_narrow",
    transport: rpc,
  });

  // 1. needs_login: DO NOT retry, DO NOT increment fail count, emit ONE deduplicated needs-login:<machine>:<runner> Candle with login cmd.
  rpc.runners = [
    {
      runnerId: "claude-laptop",
      machineId: "thinkpad-1",
      harness: "claude",
      status: "needs_login",
      online: true,
      loginCommand: "ssh thinkpad-1 'claude login'",
    },
  ];
  const loginJob = store.upsertJob(makeCollieJob({ id: "job_login", slug: "login-needed" }));
  const login1 = await dispatchCollieJob({ store, collieClient: client }, loginJob, new Date("2026-12-30T11:00:00.000Z"));
  const login2 = await dispatchCollieJob({ store, collieClient: client }, store.getJob(loginJob.id) ?? loginJob, new Date("2026-12-30T11:05:00.000Z"));
  assert.equal(login1.outcome, "needs_login");
  assert.equal(login2.outcome, "needs_login");
  assert.equal(store.getJob(loginJob.id)?.consecutiveEqualFailures, 0);
  assert.equal(rpc.calls.filter((c) => c.op === "session.run").length, 0);
  const loginCandle = store.getCandleByKey("ws_klaracase", "needs-login:thinkpad-1:claude-laptop");
  assert.ok(loginCandle !== null);
  assert.match(loginCandle?.body ?? "", /ssh thinkpad-1 'claude login'/u);
  assert.equal(rpc.calls.filter((c) => c.op === "asks.post").length, 1, "deduplicated Hill push");

  // 2. on_offline policies when laptop runner is offline while Bay headless fallback runner is online.
  rpc.runners = [
    {
      runnerId: "claude-laptop",
      machineId: "thinkpad-1",
      harness: "claude",
      status: "offline",
      online: false,
    },
    {
      runnerId: "bay-api-runner",
      machineId: "bay-eu-1",
      harness: "collie",
      status: "ready",
      online: true,
      sandboxMode: "bwrap_net_proxy",
      isFallbackApi: true,
    },
  ];

  // 2a. `skip` (default): records skipped_offline order, zero session.run calls.
  const skipJob = store.upsertJob(makeCollieJob({ id: "job_skip", slug: "skip-offline", onOffline: "skip" }));
  const skipRes = await dispatchCollieJob({ store, collieClient: client }, skipJob, new Date("2026-12-30T11:10:00.000Z"));
  assert.equal(skipRes.outcome, "skipped_offline");
  if (skipRes.outcome === "skipped_offline") {
    assert.equal(skipRes.order.status, "skipped_offline");
  }
  assert.equal(rpc.calls.filter((c) => c.op === "session.run").length, 0);

  // 2b. `queue`: coalesces at most 1 queued catch-up order across 4 offline ticks (never floods 4 copies!).
  const queueJob = store.upsertJob(makeCollieJob({ id: "job_queue", slug: "queue-offline", onOffline: "queue" }));
  const q1 = await dispatchCollieJob({ store, collieClient: client }, queueJob, new Date("2026-12-30T11:11:00.000Z"));
  const q2 = await dispatchCollieJob({ store, collieClient: client }, store.getJob(queueJob.id) ?? queueJob, new Date("2026-12-30T11:12:00.000Z"));
  const q3 = await dispatchCollieJob({ store, collieClient: client }, store.getJob(queueJob.id) ?? queueJob, new Date("2026-12-30T11:13:00.000Z"));
  assert.equal(q1.outcome, "queued_offline");
  if (q1.outcome === "queued_offline") assert.equal(q1.coalesced, false);
  assert.equal(q2.outcome, "queued_offline");
  if (q2.outcome === "queued_offline") assert.equal(q2.coalesced, true);
  assert.equal(q3.outcome, "queued_offline");
  if (q3.outcome === "queued_offline") assert.equal(q3.coalesced, true);
  assert.equal(store.listOrders("ws_klaracase", { jobId: queueJob.id, status: "queued" }).length, 1);

  // 2c. `fallback:<runner>`: dispatches to bay-api-runner and counts against workspace dailySpendCap ($10).
  rpc.sessionHandler = (params) => {
    assert.equal(params.runnerId, "bay-api-runner");
    return { ok: true, sessionId: "sess_bay_1", status: "completed", exitCode: 0, summary: "fallback ok", costUsd: 10.5 };
  };
  const fbJob = store.upsertJob(
    makeCollieJob({ id: "job_fb", slug: "fallback-bay", onOffline: "fallback:bay-api-runner" }),
  );
  const fb1 = await dispatchCollieJob({ store, collieClient: client }, fbJob, new Date("2026-12-30T11:20:00.000Z"));
  assert.equal(fb1.outcome, "completed");
  if (fb1.outcome === "completed") {
    assert.equal(fb1.order.runnerId, "bay-api-runner");
    assert.equal(fb1.costUsd, 10.5);
  }
  // Next fallback run on the same UTC day is blocked by workspace dailySpendCap ($10.50 >= $10.00).
  const fb2 = await dispatchCollieJob({ store, collieClient: client }, fbJob, new Date("2026-12-30T11:30:00.000Z"));
  assert.equal(fb2.outcome, "spend_cap_exceeded");

  // 3. human_held order skips cleanly on next tick (not a failure!).
  const heldJob = store.upsertJob(
    makeCollieJob({ id: "job_held", slug: "held-job", runnerId: "bay-api-runner" }),
  );
  // Raise spend cap so heldJob can run once and enter human_held.
  store.upsertWorkspace({
    ...(store.getWorkspace("ws_klaracase") ?? {
      id: "ws_klaracase",
      slug: "klaracase",
      displayName: "KlaraCase",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      createdAt: "2026-12-30T00:00:00.000Z",
    }),
    dailySpendCap: 100,
  });
  rpc.sessionHandler = () => ({
    ok: true,
    sessionId: "sess_held_1",
    status: "human_held",
    holdReason: "Waiting for schema sign-off",
    costUsd: 0,
  });
  const h1 = await dispatchCollieJob({ store, collieClient: client }, heldJob, new Date("2026-12-30T11:40:00.000Z"));
  assert.equal(h1.outcome, "human_held");
  const h2 = await dispatchCollieJob({ store, collieClient: client }, heldJob, new Date("2026-12-30T11:45:00.000Z"));
  assert.equal(h2.outcome, "skipped_human_held");
  assert.equal(store.getJob(heldJob.id)?.consecutiveEqualFailures, 0);
});

test("fleet-wide bucket per_hour budget spans all Collie hosts and 2-missed-period offline fires single-shot email alert", async () => {
  const store = new MemoryControlPlaneStore();
  seedBoundWorkspace(store);
  const rpc = new FakeCollieRpc();
  const client = createCollieWireV2Client({
    dispatchWarrant: "w_dispatch",
    candlePushWarrant: "w_candle_narrow",
    transport: rpc,
  });

  // 1. Fleet-wide bucket `claude-pro` (limit 2/hour) across distinct hosts machine-a, machine-b, machine-c.
  rpc.runners = [
    { runnerId: "r-a", machineId: "machine-a", harness: "claude", status: "ready", online: true, bucket: "claude-pro", bucketPerHour: 2 },
    { runnerId: "r-b", machineId: "machine-b", harness: "claude", status: "ready", online: true, bucket: "claude-pro", bucketPerHour: 2 },
    { runnerId: "r-c", machineId: "machine-c", harness: "claude", status: "ready", online: true, bucket: "claude-pro", bucketPerHour: 2 },
  ];
  const jA = store.upsertJob(makeCollieJob({ id: "job_ba", slug: "ba", runnerId: "r-a" }));
  const jB = store.upsertJob(makeCollieJob({ id: "job_bb", slug: "bb", runnerId: "r-b" }));
  const jC = store.upsertJob(makeCollieJob({ id: "job_bc", slug: "bc", runnerId: "r-c" }));

  const r1 = await dispatchCollieJob({ store, collieClient: client }, jA, new Date("2026-12-30T12:00:00.000Z"));
  const r2 = await dispatchCollieJob({ store, collieClient: client }, jB, new Date("2026-12-30T12:15:00.000Z"));
  const r3 = await dispatchCollieJob({ store, collieClient: client }, jC, new Date("2026-12-30T12:30:00.000Z"));
  assert.equal(r1.outcome, "completed");
  assert.equal(r2.outcome, "completed");
  assert.equal(r3.outcome, "bucket_rate_limited");
  if (r3.outcome === "bucket_rate_limited") {
    assert.equal(r3.bucket, "claude-pro");
    assert.equal(r3.usedInLastHour, 2);
    assert.equal(r3.limitPerHour, 2);
  }
  // After 1 hour elapses since r1 (13:01), r1 expires from rolling window so machine-c can run!
  const r4 = await dispatchCollieJob({ store, collieClient: client }, jC, new Date("2026-12-30T13:01:00.000Z"));
  assert.equal(r4.outcome, "completed");

  // 2. Zero reachable Collie members: 2 consecutive missed periods -> member-offline Candle + single-shot fallback email alert!
  rpc.reachable = false;
  rpc.runners = [];
  const emailAlerts: OfflineEmailAlertPayload[] = [];
  const offlineJob = store.upsertJob(makeCollieJob({ id: "job_outage", slug: "outage-watch", onOffline: "skip" }));

  const m1 = await dispatchCollieJob(
    { store, collieClient: client, onOfflineEmailAlert: (a) => { emailAlerts.push(a); } },
    offlineJob,
    new Date("2026-12-30T14:00:00.000Z"),
  );
  assert.equal(m1.outcome, "skipped_offline");
  assert.equal(emailAlerts.length, 0);
  assert.equal(store.getJob(offlineJob.id)?.missedPeriods, 1);

  const m2 = await dispatchCollieJob(
    { store, collieClient: client, onOfflineEmailAlert: (a) => { emailAlerts.push(a); } },
    store.getJob(offlineJob.id) ?? offlineJob,
    new Date("2026-12-30T15:00:00.000Z"),
  );
  assert.equal(m2.outcome, "skipped_offline");
  if (m2.outcome === "skipped_offline") assert.equal(m2.offlineAlertSent, true);
  assert.equal(emailAlerts.length, 1);
  assert.equal(emailAlerts[0]?.missedPeriods, 2);
  assert.ok(store.getCandleByKey("ws_klaracase", "member-offline:ws_klaracase") !== null);

  // 3rd missed period during same outage does NOT send duplicate email alert.
  const m3 = await dispatchCollieJob(
    { store, collieClient: client, onOfflineEmailAlert: (a) => { emailAlerts.push(a); } },
    store.getJob(offlineJob.id) ?? offlineJob,
    new Date("2026-12-30T16:00:00.000Z"),
  );
  assert.equal(m3.outcome, "skipped_offline");
  if (m3.outcome === "skipped_offline") assert.equal(m3.offlineAlertSent, false);
  assert.equal(emailAlerts.length, 1, "single-shot email alert must not spam");
});

test("paired-device Ed25519 Hill answer verification enforces signatures, rejects replays and revoked devices, and wires HTTP + Bridge + Postgres", async () => {
  const store = new MemoryControlPlaneStore();
  seedBoundWorkspace(store);
  const eventsHub = new McpEventsHub();
  const workerHub = new WorkerHub(store, eventsHub);

  // Generate real Ed25519 keypair for operator phone-1 and rogue attacker.
  const phoneKeys = generateKeyPairSync("ed25519");
  const rogueKeys = generateKeyPairSync("ed25519");
  const phonePubB64 = exportEd25519PublicKeyBase64(phoneKeys.publicKey);

  // Also test raw 32-byte Ed25519 public key format (last 32 bytes of 44-byte SPKI DER).
  const raw32PubB64 = Buffer.from(phonePubB64, "base64").subarray(-32).toString("base64");
  store.upsertPairedDevice({
    deviceId: "phone-1",
    publicKeyEd25519B64: phonePubB64,
    label: "Operator iPhone",
    revokedAt: null,
    createdAt: "2026-12-30T09:00:00.000Z",
  });
  store.upsertPairedDevice({
    deviceId: "tablet-raw32",
    publicKeyEd25519B64: raw32PubB64,
    label: "Raw 32B Key Device",
    revokedAt: null,
    createdAt: "2026-12-30T09:00:00.000Z",
  });

  // 1. Direct verification: valid raw-32B key succeeds once, replay fails!
  const rawSig = signHillAnswerWithPrivateKey(
    { askId: "ask_raw_1", answerJson: '{"action":"accept"}', nonce: "nonce_raw_1" },
    phoneKeys.privateKey,
  );
  const okRaw = verifySignedHillAnswer(store, {
    deviceId: "tablet-raw32",
    askId: "ask_raw_1",
    answerJson: '{"action":"accept"}',
    nonce: "nonce_raw_1",
    signatureB64: rawSig,
  });
  assert.equal(okRaw.ok, true);

  const replayRaw = verifySignedHillAnswer(store, {
    deviceId: "tablet-raw32",
    askId: "ask_raw_1",
    answerJson: '{"action":"accept"}',
    nonce: "nonce_raw_1",
    signatureB64: rawSig,
  });
  assert.equal(replayRaw.ok, false);
  if (!replayRaw.ok) assert.equal(replayRaw.reason, "replayed_nonce");

  // 2. HTTP POST /v2/collie/hill-answer rejects forged signature (403), accepts valid signature (200), rejects replay (409).
  const { candle } = lightCandle(store, {
    workspaceId: "ws_klaracase",
    key: "deploy:prod",
    title: "Deploy release?",
    body: "Ready to ship",
    severity: "high",
  });
  const authConfig: AuthConfig = {
    proxyIps: ["127.0.0.1"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["collie-member-1"],
    vaultMasterKeyHex: null,
  };

  const askId = `candle:${candle.id}`;
  const answerJson = JSON.stringify({ action: "answer", note: "Ship to production now." });
  const nonce = "nonce_http_1";
  const rogueSig = signHillAnswerWithPrivateKey({ askId, answerJson, nonce }, rogueKeys.privateKey);

  // Even when authenticated as an allowed Collie member, a forged device signature is refused with 403!
  const forgedRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/collie/hill-answer",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "collie-member-1",
      body: JSON.stringify({
        deviceId: "phone-1",
        askId,
        workspaceId: "ws_klaracase",
        candleKey: "deploy:prod",
        answerJson,
        nonce,
        signatureB64: rogueSig,
      }),
    },
    { store, authConfig, eventsHub },
  );
  assert.equal(forgedRes.status, 403);
  assert.equal(store.getCandleByKey("ws_klaracase", "deploy:prod")?.state, "lit");

  // Valid paired-device Ed25519 signature resolves the Candle as human_verified via collie_hill!
  const validSig = signHillAnswerWithPrivateKey({ askId, answerJson, nonce }, phoneKeys.privateKey);
  const okHttp = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/collie/hill-answer",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "collie-member-1",
      body: JSON.stringify({
        deviceId: "phone-1",
        askId,
        workspaceId: "ws_klaracase",
        candleKey: "deploy:prod",
        answerJson,
        nonce,
        signatureB64: validSig,
      }),
    },
    { store, authConfig, eventsHub },
  );
  assert.equal(okHttp.status, 200);
  assert.ok(isJsonRecord(okHttp.body));
  assert.equal(okHttp.body.resolvedVia, "collie_hill");
  assert.equal(okHttp.body.originTrust, "human_verified");
  assert.equal(store.getCandleByKey("ws_klaracase", "deploy:prod")?.state, "answered");

  // Replaying the exact same signed payload fails closed with 409 replayed_nonce!
  const replayHttp = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/collie/hill-answer",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: null,
      tailnetDevice: "collie-member-1",
      body: JSON.stringify({
        deviceId: "phone-1",
        askId,
        workspaceId: "ws_klaracase",
        candleKey: "deploy:prod",
        answerJson,
        nonce,
        signatureB64: validSig,
      }),
    },
    { store, authConfig, eventsHub },
  );
  assert.equal(replayHttp.status, 409);

  // 3. CollieV2Bridge with requireSignedHillAnswers refuses unsigned Hill answers and accepts validly signed ones.
  const noopTransport: CollieWireTransport = {
    registerDjinn(_params: DjinnRegisterParams): void {},
    emitItem(_cid: string, _item: DjinnEmitItem): void {},
    dismissFormAsk(_askId: string, _reason: string): void {},
    onOperatorMessage(_h: (msg: DjinnOperatorMessage) => void): void {},
    onFormAskAnswer(_h: (a: CollieFormAskAnswer) => void): void {},
  };
  const bridge = new CollieV2Bridge({
    memberId: "darius-hub",
    allowedDevices: ["phone-1"],
    store,
    eventsHub,
    workerHub,
    transport: noopTransport,
    requireSignedHillAnswers: true,
  });
  const { candle: c2 } = lightCandle(store, {
    workspaceId: "ws_klaracase",
    key: "ops:scale",
    title: "Scale workers?",
    body: "2 -> 4",
    severity: "medium",
  });
  const ask2 = bridge.pushCandleToHill(c2);

  const unsignedBridge = bridge.handleHillAnswer({
    askId: ask2.askId,
    canonicalId: "darius-hub/djinn:dj_master_ws_klaracase",
    operatorDevice: "phone-1",
    optionId: "accept",
    note: "ok",
    answeredAt: "2026-12-30T12:00:00.000Z",
  });
  assert.deepEqual(unsignedBridge, { ok: false, reason: "invalid_signature" });

  const bridgeAnswerJson = JSON.stringify({ optionId: "accept", note: "Approved via signed bridge" });
  const bridgeNonce = "nonce_bridge_1";
  const bridgeSig = signHillAnswerWithPrivateKey(
    { askId: ask2.askId, answerJson: bridgeAnswerJson, nonce: bridgeNonce },
    phoneKeys.privateKey,
  );
  const signedBridge = bridge.handleHillAnswer({
    askId: ask2.askId,
    canonicalId: "darius-hub/djinn:dj_master_ws_klaracase",
    operatorDevice: "phone-1",
    optionId: "accept",
    note: "Approved via signed bridge",
    answeredAt: "2026-12-30T12:01:00.000Z",
    answerJson: bridgeAnswerJson,
    nonce: bridgeNonce,
    signatureB64: bridgeSig,
  });
  assert.equal(signedBridge.ok, true);

  // Revoking phone-1 immediately blocks subsequent signed answers.
  store.revokePairedDevice("phone-1", "2026-12-30T12:05:00.000Z");
  const afterRevokeSig = signHillAnswerWithPrivateKey(
    { askId: "ask_revoked", answerJson: '{"action":"out"}', nonce: "nonce_after_revoke" },
    phoneKeys.privateKey,
  );
  const revokedCheck = verifySignedHillAnswer(store, {
    deviceId: "phone-1",
    askId: "ask_revoked",
    answerJson: '{"action":"out"}',
    nonce: "nonce_after_revoke",
    signatureB64: afterRevokeSig,
  });
  assert.equal(revokedCheck.ok, false);
  if (!revokedCheck.ok) assert.equal(revokedCheck.reason, "revoked_device");

  // 4. PostgresControlPlaneStore durable SQL and hydration for orders, paired_devices, hill_nonces, bucket_usage_log.
  const pgSql: string[] = [];
  const usedNonces = new Set<string>();
  const driver: SyncSqlDriver = {
    exec(sql: string): void {
      pgSql.push(sql);
    },
    queryJsonValue(sql: string): JsonValue {
      pgSql.push(sql);
      if (sql === HYDRATE_ALL_SQL) {
        return {
          paired_devices: [
            {
              device_id: "pg-phone",
              public_key_ed25519_b64: phonePubB64,
              label: "PG Phone",
              revoked_at: null,
              created_at: "2026-12-30T09:00:00.000Z",
            },
          ],
          orders: [
            {
              order_id: "ord_pg_1",
              workspace_id: "ws_klaracase",
              project_id: "proj_klaracase",
              cause: "cron_job",
              job_id: "job_1",
              runner_id: "claude-laptop",
              machine_id: "thinkpad-1",
              collie_session_id: "sess_pg_1",
              status: "completed",
              run_epoch: 1,
              chain_depth: 0,
              origin_principal: "scheduler:cron_job",
              hold_reason: null,
              result_summary: "ok",
              created_at: "2026-12-30T09:00:00.000Z",
              updated_at: "2026-12-30T09:01:00.000Z",
            },
          ],
        };
      }
      if (sql.includes("INSERT INTO hill_nonces")) {
        const m = /VALUES \('([^']+)'/u.exec(sql);
        const n = m?.[1] ?? "";
        if (usedNonces.has(n)) return {};
        usedNonces.add(n);
        return { nonce: n };
      }
      if (sql.includes("INSERT INTO bucket_usage_log")) {
        return { id: 1 };
      }
      if (sql.includes("FROM bucket_usage_log")) {
        return { count: 1 };
      }
      return null;
    },
  };
  const pgStore = new PostgresControlPlaneStore(driver);
  assert.equal(pgStore.getPairedDevice("pg-phone")?.label, "PG Phone");
  assert.equal(pgStore.getOrder("ord_pg_1")?.status, "completed");
  assert.equal(pgStore.consumeHillNonceOnce("pg_n1", "ask_1", "2026-12-30T10:00:00.000Z"), true);
  assert.equal(pgStore.consumeHillNonceOnce("pg_n1", "ask_1", "2026-12-30T10:00:01.000Z"), false);
  pgStore.recordBucketUsage({
    bucket: "claude-pro",
    machineId: "machine-a",
    orderId: "ord_pg_1",
    startedAt: "2026-12-30T10:00:00.000Z",
  });
  assert.equal(pgStore.countBucketUsageSince("claude-pro", "2026-12-30T09:30:00.000Z"), 1);
  assert.ok(pgSql.some((s) => s.includes("ON CONFLICT (nonce) DO NOTHING")));
});

test("CollieJobDispatcher.tickDueJobs blocks re-entrancy, catches RPC errors, advances nextDueAt, and blocks on 3rd equal error", async () => {
  const store = new MemoryControlPlaneStore();
  seedBoundWorkspace(store, "ws_klaracase", "prj_fcdcf200fa78d5b9");
  const job = store.upsertJob(
    makeCollieJob({
      id: "job_tick_guard",
      slug: "tick-guard",
      scheduleCron: "0 * * * *",
      nextDueAt: "2026-12-30T10:00:00.000Z",
      runnerId: "agy",
    }),
  );

  const slowWaiters: (() => void)[] = [];
  const enteredWaiters: (() => void)[] = [];
  const enteredFirstRun = new Promise<void>((resolve) => {
    enteredWaiters.push(resolve);
  });
  let sessionRunCount = 0;
  const transport: CollieWireV2RpcTransport = {
    async call(req: CollieWireV2RpcCall): Promise<JsonRecord> {
      if (req.op === "runners.list") {
        return {
          ok: true,
          runners: [
            {
              runnerId: "agy",
              machineId: "minibuch-v2",
              harness: "agy",
              status: "ready",
              online: true,
              sandboxMode: "bwrap_egress",
              bucket: "google",
              bucketPerHour: 10,
              loginCommand: null,
              isFallbackApi: false,
            },
          ],
        };
      }
      if (req.op === "session.run") {
        sessionRunCount += 1;
        if (sessionRunCount === 1) {
          for (const notify of enteredWaiters) notify();
          await new Promise<void>((resolve) => {
            slowWaiters.push(resolve);
          });
        }
        throw new Error("Collie Wire v2 invalid_input: sandbox='bwrap' requires worktree");
      }
      return { ok: true, askId: "ask_1", deduplicated: false };
    },
  };

  const client = createCollieWireV2Client({
    dispatchWarrant: "w_dispatch_1",
    candlePushWarrant: "w_candle_1",
    transport,
  });
  const dispatcher = new CollieJobDispatcher({ store, collieClient: client });

  // Fire two overlapping ticks: the second MUST be ignored while the first is in flight.
  const t1 = new Date("2026-12-30T10:00:05.000Z");
  const firstTick = dispatcher.tickDueJobs(t1);
  await enteredFirstRun;
  const overlappingTick = await dispatcher.tickDueJobs(t1);
  assert.equal(overlappingTick.length, 0);
  for (const w of slowWaiters) w();
  const res1 = await firstTick;
  assert.equal(sessionRunCount, 1);
  assert.equal(res1.length, 1);
  assert.equal(res1[0]?.result.outcome, "failed");

  const after1 = store.getJob(job.id);
  assert.ok(after1 !== null);
  assert.equal(after1.consecutiveEqualFailures, 1);
  assert.equal(after1.nextDueAt, "2026-12-30T11:00:00.000Z");

  // 2nd and 3rd scheduled failures block the job and light a deduplicated Candle.
  const res2 = await dispatcher.tickDueJobs(new Date("2026-12-30T11:00:05.000Z"));
  assert.equal(res2[0]?.result.outcome, "failed");
  const res3 = await dispatcher.tickDueJobs(new Date("2026-12-30T12:00:05.000Z"));
  assert.equal(res3[0]?.result.outcome, "failed");
  if (res3[0]?.result.outcome === "failed") {
    assert.equal(res3[0].result.blockedNow, true);
  }
  const after3 = store.getJob(job.id);
  assert.ok(after3?.blockedReason !== null);
});
