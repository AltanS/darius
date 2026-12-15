import assert from "node:assert/strict";
import { test } from "node:test";

import type { JsonValue } from "../src/core/model.ts";
import { isJsonRecord } from "../src/v2/contracts/json.ts";
import { decryptVaultSecret, encryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { applyCandleAction, lightCandle } from "../src/v2/control-plane/candles.ts";
import { buildPsqlEnv, sqlByteaHex, sqlJsonb, sqlLiteral, sqlTextArray } from "../src/v2/control-plane/db.ts";
import { enqueueDjinnMessage, ensureWorkspaceMasterDjinn } from "../src/v2/control-plane/djinn-engine.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import {
  HYDRATE_ALL_SQL,
  PostgresControlPlaneStore,
  type SyncSqlDriver,
} from "../src/v2/control-plane/pg-store.ts";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

class RecordingSqlDriver implements SyncSqlDriver {
  readonly statements: string[] = [];
  private snapshot: JsonValue;
  private msgSeq = 0;
  private eventSeq = 0;

  constructor(initialSnapshot: JsonValue = {}) {
    this.snapshot = initialSnapshot;
  }

  setSnapshot(next: JsonValue): void {
    this.snapshot = next;
  }

  exec(sql: string): void {
    this.statements.push(sql);
  }

  queryJsonValue(sql: string): JsonValue {
    this.statements.push(sql);
    if (sql === HYDRATE_ALL_SQL) {
      return this.snapshot;
    }
    if (sql.includes("INSERT INTO djinn_messages")) {
      this.msgSeq += 1;
      return { seq: this.msgSeq };
    }
    if (sql.includes("INSERT INTO events")) {
      this.eventSeq += 1;
      return { seq: this.eventSeq };
    }
    return null;
  }
}

test("buildPsqlEnv extracts credentials into PG* env vars and SQL serializers escape safely", () => {
  const env = buildPsqlEnv("postgresql://darius_v2:p%40ssword@postgres:5432/darius_v2?sslmode=disable", {
    PATH: "/usr/bin",
  });
  assert.equal(env.PGHOST, "postgres");
  assert.equal(env.PGPORT, "5432");
  assert.equal(env.PGDATABASE, "darius_v2");
  assert.equal(env.PGUSER, "darius_v2");
  assert.equal(env.PGPASSWORD, "p@ssword");
  assert.equal(env.PGSSLMODE, "disable");

  assert.equal(sqlLiteral("O'Brien"), "'O''Brien'");
  assert.equal(sqlTextArray(["a", "b'c"]), "ARRAY['a', 'b''c']::TEXT[]");
  assert.equal(sqlJsonb({ note: "it's ok" }), `'{"note":"it''s ok"}'::JSONB`);
  assert.equal(sqlByteaHex("deadbeef"), "decode('deadbeef', 'hex')");
  assert.throws(() => sqlByteaHex("not-hex"), /invalid hex/u);
});

test("PostgresControlPlaneStore persists writes across all entity types and hydrates cleanly across restart", () => {
  const driver = new RecordingSqlDriver({});
  const store = new PostgresControlPlaneStore(driver);
  assert.equal(store.hydrateCounts().workspaces, 0);

  // Write every core operational + tracker entity.
  const ws = store.upsertWorkspace({
    id: "ws_darius",
    slug: "darius",
    displayName: "Darius O'Brien",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "D",
    dailySpendCap: 30,
    createdAt: "2026-12-14T10:00:00Z",
  });
  store.upsertWorkspace({
    id: "ws_other",
    slug: "other",
    displayName: "Other",
    defaultIsolation: "microvm",
    iconKind: null,
    iconValue: null,
    dailySpendCap: null,
    createdAt: "2026-12-14T10:00:00Z",
  });

  const worker = store.upsertWorker({
    id: "wk_1",
    name: "worker-1",
    drivers: ["container", "microvm"],
    status: "online",
    protocolVersion: 1,
    lastHeartbeatAt: "2026-12-14T10:05:00Z",
  });

  const master = ensureWorkspaceMasterDjinn(store, ws.id, "2026-12-14T10:01:00Z");
  store.updateDjinn(master.id, { model: "claude-sonnet", updatedAt: "2026-12-14T10:02:00Z" });

  const msg = enqueueDjinnMessage(store, {
    djinnId: master.id,
    senderKind: "operator",
    senderId: "device:workstation-1",
    zone: "trusted",
    isHumanOperator: true,
    body: "Check status now.",
    nowIso: "2026-12-14T10:03:00Z",
  });
  assert.equal(msg.seq, 1);

  const job = store.upsertJob({
    id: "job_1",
    workspaceId: ws.id,
    djinnId: master.id,
    slug: "nightly-check",
    title: "Nightly Check",
    triggerKind: "vigil",
    scheduleCron: "0 3 * * *",
    checkCommand: "true",
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 1,
    lastFailureReason: "timeout",
    nextDueAt: "2026-12-15T03:00:00Z",
  });

  const run = store.createRun({
    id: "run_1",
    workspaceId: ws.id,
    djinnId: master.id,
    jobId: job.id,
    workerId: worker.id,
    idempotencyKey: "idem_1",
    status: "running",
    isolation: "container",
    branchRef: "darius/check",
    commitSha: null,
    failureReason: null,
    costUsd: 0.12,
    createdAt: "2026-12-14T10:04:00Z",
    finishedAt: null,
  });

  const { candle } = lightCandle(store, {
    workspaceId: ws.id,
    key: "vigil:db",
    title: "DB check",
    body: "Pool near limit",
    severity: "high",
    owningDjinnId: master.id,
    sourceRunId: run.id,
    nowIso: "2026-12-14T10:05:00Z",
  });
  const answered = applyCandleAction(store, {
    workspaceId: ws.id,
    key: candle.key,
    action: "answer",
    note: "Raise cap to 32.",
    actorId: "device:workstation-1",
    isHumanOperator: true,
    nowIso: "2026-12-14T10:06:00Z",
  });

  const enc = encryptVaultSecret("test-secret-value-123", MASTER_KEY);
  const savedKey = store.upsertWorkspaceKey({
    id: "key_1",
    workspaceId: ws.id,
    provider: "anthropic",
    label: "primary",
    ciphertextHex: enc.ciphertextHex,
    nonceHex: enc.nonceHex,
    tagHex: enc.tagHex,
    monthlyBudgetUsd: 50,
    updatedAt: "2026-12-14T10:07:00Z",
  });

  const tok = store.addApiToken({
    id: "tok_1",
    label: "ci-reader",
    tokenHash: hashApiToken("ci-read-token"),
    scope: "read",
    isHuman: false,
    workspaceId: ws.id,
    revokedAt: null,
  });

  const edge = store.upsertMcpEdge({
    id: "edge_1",
    fromWorkspaceId: ws.id,
    toWorkspaceId: "ws_other",
    eventName: "candle.lit",
    enabled: true,
  });

  const ms = store.upsertMilestone({
    id: "ms:ws_darius:M1-live",
    workspaceId: ws.id,
    number: 1,
    slug: "M1-live",
    title: "Live Postgres Store",
    summary: "Persist all v2 Control Plane records in PostgreSQL 17.",
    status: "in_progress",
    owner: "operator",
    targetDate: "2026-12-20",
    readmeMd: "## Goal\nPersist records.",
    lastWorkAt: "2026-12-14T10:08:00Z",
    createdAt: "2026-12-14T10:00:00Z",
    updatedAt: "2026-12-14T10:08:00Z",
  });

  const spec = store.upsertSpec({
    id: "sp:ms:ws_darius:M1-live:01-pg",
    milestoneId: ms.id,
    slug: "01-pg",
    title: "Postgres Store",
    status: "complete",
    dependsOn: ["M0-init/01-base.md"],
    bodyMd: "# Postgres Store",
    updatedAt: "2026-12-14T10:08:00Z",
  });

  const chk = store.upsertSpecCheck({
    id: "chk:1",
    specId: spec.id,
    itemIndex: 0,
    description: "Persists across restart",
    command: "bun run test",
    expected: "exit 0",
    status: "verified",
    verifiedAt: "2026-12-14T10:08:00Z",
  });

  const thread = store.upsertWorklogThread({
    id: "wl:1",
    workspaceId: ws.id,
    milestoneId: ms.id,
    specId: spec.id,
    title: "M1-live Worklog",
    stage: "verified",
    createdAt: "2026-12-14T10:08:00Z",
    updatedAt: "2026-12-14T10:08:00Z",
  });
  const entry = store.appendWorklogEntry({
    id: "wle:1",
    threadId: thread.id,
    kind: "decision",
    body: "Use PG* env vars for psql.",
    createdAt: "2026-12-14T10:08:00Z",
  });
  const claimRes = store.acquireSpecClaim({
    specId: spec.id,
    holderId: master.id,
    ttlSeconds: 600,
    nowIso: "2026-12-14T10:09:00Z",
  });
  assert.equal(claimRes.acquired, true);

  // Verify SQL was emitted for every entity table.
  const allSql = driver.statements.join("\n");
  for (const table of [
    "INSERT INTO workspaces",
    "INSERT INTO workers",
    "INSERT INTO djinns",
    "INSERT INTO djinn_messages",
    "INSERT INTO jobs",
    "INSERT INTO runs",
    "INSERT INTO candles",
    "INSERT INTO workspace_keys",
    "INSERT INTO api_tokens",
    "INSERT INTO mcp_event_edges",
    "INSERT INTO events",
    "INSERT INTO milestones",
    "INSERT INTO specs",
    "INSERT INTO spec_checks",
    "INSERT INTO worklog_threads",
    "INSERT INTO worklog_entries",
    "INSERT INTO spec_claims",
  ]) {
    assert.ok(allSql.includes(table), `missing SQL write for ${table}`);
  }

  // Simulate container restart by hydrating a brand-new PostgresControlPlaneStore from a Postgres JSON snapshot.
  const restartDriver = new RecordingSqlDriver({
    workspaces: [
      {
        id: ws.id,
        slug: ws.slug,
        display_name: ws.displayName,
        default_isolation: ws.defaultIsolation,
        icon_kind: ws.iconKind,
        icon_value: ws.iconValue,
        daily_spend_cap: ws.dailySpendCap,
        created_at: ws.createdAt,
      },
      {
        id: "ws_other",
        slug: "other",
        display_name: "Other",
        default_isolation: "microvm",
        icon_kind: null,
        icon_value: null,
        daily_spend_cap: null,
        created_at: "2026-12-14T10:00:00Z",
      },
    ],
    workers: [
      {
        id: worker.id,
        name: worker.name,
        drivers: [...worker.drivers],
        status: worker.status,
        protocol_version: worker.protocolVersion,
        last_heartbeat_at: worker.lastHeartbeatAt,
      },
    ],
    djinns: [
      {
        id: master.id,
        workspace_id: master.workspaceId,
        role: master.role,
        parent_djinn_id: master.parentDjinnId,
        title: master.title,
        status: master.status,
        harness: master.harness,
        model: "claude-sonnet",
        isolation: master.isolation,
        branch_ref: master.branchRef,
        base_commit_sha: master.baseCommitSha,
        created_at: master.createdAt,
        updated_at: "2026-12-14T10:02:00Z",
      },
    ],
    djinn_messages: [
      {
        id: msg.id,
        djinn_id: msg.djinnId,
        seq: msg.seq,
        sender_kind: msg.senderKind,
        sender_id: msg.senderId,
        zone: msg.zone,
        body: msg.body,
        branch_ref: msg.branchRef,
        consumed_at: null,
        created_at: msg.createdAt,
      },
    ],
    jobs: [
      {
        id: job.id,
        workspace_id: job.workspaceId,
        djinn_id: job.djinnId,
        slug: job.slug,
        title: job.title,
        trigger_kind: job.triggerKind,
        schedule_cron: job.scheduleCron,
        check_command: job.checkCommand,
        isolation_override: job.isolationOverride,
        reads_untrusted_ext: job.readsUntrustedExt,
        paused: job.paused,
        blocked_reason: job.blockedReason,
        consecutive_same_failures: job.consecutiveSameFailures,
        last_failure_reason: job.lastFailureReason,
        next_due_at: job.nextDueAt,
      },
    ],
    runs: [
      {
        id: run.id,
        workspace_id: run.workspaceId,
        djinn_id: run.djinnId,
        job_id: run.jobId,
        worker_id: run.workerId,
        idempotency_key: run.idempotencyKey,
        status: run.status,
        isolation: run.isolation,
        branch_ref: run.branchRef,
        commit_sha: run.commitSha,
        failure_reason: run.failureReason,
        cost_usd: run.costUsd,
        created_at: run.createdAt,
        finished_at: run.finishedAt,
      },
    ],
    candles: [
      {
        id: answered.candle.id,
        workspace_id: answered.candle.workspaceId,
        key: answered.candle.key,
        title: answered.candle.title,
        body: answered.candle.body,
        severity: answered.candle.severity,
        state: answered.candle.state,
        owning_djinn_id: answered.candle.owningDjinnId,
        source_run_id: answered.candle.sourceRunId,
        answer_text: answered.candle.answerText,
        trusted_event_id: answered.candle.trustedEventId,
        lit_at: answered.candle.litAt,
        updated_at: answered.candle.updatedAt,
      },
    ],
    approvals: [],
    api_tokens: [
      {
        id: tok.id,
        label: tok.label,
        token_hash: tok.tokenHash,
        scope: tok.scope,
        is_human: tok.isHuman,
        workspace_id: tok.workspaceId,
        revoked_at: tok.revokedAt,
      },
    ],
    workspace_keys: [
      {
        id: savedKey.id,
        workspace_id: savedKey.workspaceId,
        provider: savedKey.provider,
        label: savedKey.label,
        encrypted_hex: `${savedKey.ciphertextHex}${savedKey.tagHex}`,
        nonce_hex: savedKey.nonceHex,
        monthly_budget_usd: savedKey.monthlyBudgetUsd,
        updated_at: savedKey.updatedAt,
      },
    ],
    mcp_event_edges: [
      {
        id: edge.id,
        from_workspace_id: edge.fromWorkspaceId,
        to_workspace_id: edge.toWorkspaceId,
        event_name: edge.eventName,
        enabled: edge.enabled,
      },
    ],
    events: [
      {
        event_id: answered.event.event_id,
        seq: answered.event.seq,
        workspace_id: answered.event.workspace_id,
        djinn_id: answered.event.djinn_id,
        run_id: answered.event.run_id,
        kind: answered.event.kind,
        zone: answered.event.zone,
        source_event_ids: [...answered.event.source_event_ids],
        payload_json: answered.event.payload,
        created_at: answered.event.created_at,
        flushed_parquet_key: null,
      },
      {
        event_id: "ev_reply_1",
        seq: answered.event.seq + 1,
        workspace_id: ws.id,
        djinn_id: master.id,
        run_id: run.id,
        kind: "djinn.reply",
        zone: "untrusted",
        source_event_ids: [],
        payload_json: { body: "Milestone status verified.", model: "gemini-4-hydrogen", costUsd: 0.004 },
        created_at: "2026-12-14T10:07:30Z",
        flushed_parquet_key: null,
      },
    ],
    milestones: [
      {
        id: ms.id,
        workspace_id: ms.workspaceId,
        number: ms.number,
        slug: ms.slug,
        title: ms.title,
        summary: ms.summary,
        status: ms.status,
        owner: ms.owner,
        target_date: ms.targetDate,
        readme_md: ms.readmeMd,
        last_work_at: ms.lastWorkAt,
        created_at: ms.createdAt,
        updated_at: ms.updatedAt,
      },
    ],
    specs: [
      {
        id: spec.id,
        milestone_id: spec.milestoneId,
        slug: spec.slug,
        title: spec.title,
        status: spec.status,
        depends_on_refs: [...spec.dependsOn],
        body_md: spec.bodyMd,
        updated_at: spec.updatedAt,
      },
    ],
    spec_checks: [
      {
        id: chk.id,
        spec_id: chk.specId,
        item_index: chk.itemIndex,
        description: chk.description,
        command: chk.command,
        expected: chk.expected,
        status: chk.status,
        verified_at: chk.verifiedAt,
      },
    ],
    worklog_threads: [
      {
        id: thread.id,
        workspace_id: thread.workspaceId,
        milestone_id: thread.milestoneId,
        spec_id: thread.specId,
        title: thread.title,
        stage: thread.stage,
        created_at: thread.createdAt,
        updated_at: thread.updatedAt,
      },
    ],
    worklog_entries: [
      {
        id: entry.id,
        thread_id: entry.threadId,
        kind: entry.kind,
        body: entry.body,
        created_at: entry.createdAt,
      },
    ],
    spec_claims: [
      {
        spec_id: spec.id,
        holder_id: master.id,
        expires_at: "2026-12-14T10:19:00Z",
        created_at: "2026-12-14T10:09:00Z",
      },
    ],
  });

  const restored = new PostgresControlPlaneStore(restartDriver);
  assert.equal(restored.hydrateCounts().workspaces, 2);
  assert.equal(restored.getWorkspace("darius")?.displayName, "Darius O'Brien");
  assert.equal(restored.findMasterDjinn(ws.id)?.model, "claude-sonnet");
  assert.equal(restored.listPendingMessages(master.id).length, 1);
  assert.equal(restored.getJob("job_1")?.consecutiveSameFailures, 1);
  assert.equal(restored.getCandleByKey(ws.id, "vigil:db")?.state, "answered");
  assert.equal(restored.listEventsSince(0, ws.id).length, 2);
  assert.equal(restored.listEventsSince(0, ws.id).some((ev) => ev.kind === "djinn.reply"), true);
  assert.equal(restored.getMilestone(ws.id, "M1-live")?.title, "Live Postgres Store");
  assert.deepEqual(restored.getSpec(spec.id)?.dependsOn, ["M0-init/01-base.md"]);
  assert.equal(restored.listSpecChecks(spec.id)[0]?.status, "verified");
  assert.equal(restored.getSpecClaim(spec.id, "2026-12-14T10:10:00Z")?.holderId, master.id);

  // Encrypted workspace key decrypts identically after restart!
  const restoredKey = restored.listWorkspaceKeys(ws.id)[0];
  assert.ok(restoredKey !== undefined);
  assert.equal(
    decryptVaultSecret(
      { ciphertextHex: restoredKey.ciphertextHex, nonceHex: restoredKey.nonceHex, tagHex: restoredKey.tagHex },
      MASTER_KEY,
    ),
    "test-secret-value-123",
  );
});

test("GET and POST /v2/workspaces enforce human approve auth on create and persist via PostgresControlPlaneStore", async () => {
  const driver = new RecordingSqlDriver({});
  const store = new PostgresControlPlaneStore(driver);
  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.5"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["workstation-1"],
    vaultMasterKeyHex: MASTER_KEY,
  };
  const deps = { store, authConfig, eventsHub: new McpEventsHub() };

  const created = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: JSON.stringify({
        slug: "darius",
        displayName: "Darius",
        iconKind: "emoji",
        iconValue: "D",
        dailySpendCap: 25,
      }),
    },
    deps,
  );
  assert.equal(created.status, 201);
  assert.ok(isJsonRecord(created.body));

  const listed = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/workspaces",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: "",
    },
    deps,
  );
  assert.equal(listed.status, 200);
  assert.ok(isJsonRecord(listed.body));
  assert.ok(Array.isArray(listed.body.workspaces));
  assert.equal(listed.body.workspaces.length, 1);
});
