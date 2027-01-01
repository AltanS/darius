import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import { executeAdminCommand } from "../src/cli/admin.ts";
import { parseArgs } from "../src/cli/args.ts";
import {
  createCollieWireV2Client,
  type CollieWireV2RpcCall,
  type CollieWireV2RpcTransport,
} from "../src/v2/collie/schema-client.ts";
import {
  buildHubTreeScreens,
  publishHubTreeScreens,
  toCollieTrickTree,
} from "../src/v2/collie/tree-screens.ts";
import { isJsonRecord, isString, type JsonRecord } from "../src/v2/contracts/json.ts";
import { decryptVaultSecret } from "../src/v2/control-plane/auth.ts";
import { lightCandle } from "../src/v2/control-plane/candles.ts";
import { checkWorkspaceSpendCaps } from "../src/v2/control-plane/djinn-harness.ts";
import { MemoryControlPlaneStore, type ControlPlaneStore } from "../src/v2/control-plane/store.ts";

const BIN_DARIUS = resolve(process.cwd(), "bin/darius");
const TEST_MASTER_KEY_HEX = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

interface SeededAdminStore {
  readonly wsId: string;
  readonly jobId: string;
}

function seedAdminStore(store: ControlPlaneStore): SeededAdminStore {
  const wsId = "ws_ops_demo";
  store.upsertWorkspace({
    id: wsId,
    slug: "ops-demo",
    displayName: "Ops Demo",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    monthlyBudgetUsd: 50,
    createdAt: "2026-12-30T00:00:00.000Z",
  });
  const job = store.upsertJob({
    id: "job_ops_1",
    workspaceId: wsId,
    djinnId: null,
    slug: "nightly-check",
    title: "Nightly Check",
    triggerKind: "schedule",
    scheduleCron: "0 3 * * *",
    checkCommand: "echo ok",
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
    nextDueAt: "2026-12-31T03:00:00.000Z",
    executor: "collie",
    onOffline: "queue",
    runnerId: "claude-sonnet-box",
    missedPeriods: 0,
    consecutiveEqualFailures: 0,
    lastFailureHash: null,
  });
  return { wsId, jobId: job.id };
}

describe("Spec 06 Foundations: `darius admin` SSH CLI, Hub Tree Screens, and Cutover Parity", () => {
  it("supports answer-candle, set-key (strictly via stdin with AES-256-GCM), pause/resume jobs, set-spend-cap, and reissue-warrant", () => {
    const store = new MemoryControlPlaneStore();
    const { wsId } = seedAdminStore(store);
    const nowIso = "2026-12-30T12:00:00.000Z";

    // 1. answer-candle
    lightCandle(store, {
      workspaceId: wsId,
      key: "deploy-approval",
      title: "Approve release",
      body: "Ready to ship v1.0",
      severity: "high",
      nowIso,
    });
    const ansRes = executeAdminCommand(
      parseArgs([
        "answer-candle",
        "--workspace",
        "ops-demo",
        "--key",
        "deploy-approval",
        "--action",
        "answer",
        "--note",
        "Approved via SSH break-glass",
        "--actor",
        "ssh:alice",
      ]),
      { store, nowIso },
    );
    assert.equal(ansRes.exitCode, 0);
    const resolvedCandle = store.listCandles(wsId).find((c) => c.key === "deploy-approval");
    assert.equal(resolvedCandle?.state, "answered");
    const ansEvent = store.listEventsSince(0, wsId).find((e) => e.kind === "candle.answered");
    assert.ok(ansEvent !== undefined);
    assert.equal(ansEvent.originTrust, "human_verified");
    assert.equal(ansEvent.payload.resolvedVia, "cli");

    // 2. set-key reads strictly from stdin and encrypts via AES-256-GCM
    const secretFixture = "sk-test-fixture-not-real-000000";
    const keyRes = executeAdminCommand(
      parseArgs([
        "set-key",
        "--provider",
        "anthropic",
        "--label",
        "bay-primary",
        "--workspace",
        wsId,
        "--monthly-budget",
        "45",
      ]),
      {
        store,
        vaultMasterKeyHex: TEST_MASTER_KEY_HEX,
        readSecretStdin: () => `${secretFixture}\n`,
        nowIso,
      },
    );
    assert.equal(keyRes.exitCode, 0);
    const storedKey = store.listWorkspaceKeys(wsId).find((k) => k.label === "bay-primary");
    assert.ok(storedKey !== undefined);
    assert.equal(storedKey.monthlyBudgetUsd, 45);
    assert.equal(
      decryptVaultSecret(
        {
          ciphertextHex: storedKey.ciphertextHex,
          nonceHex: storedKey.nonceHex,
          tagHex: storedKey.tagHex,
        },
        TEST_MASTER_KEY_HEX,
      ),
      secretFixture,
    );

    // Empty stdin MUST throw UsageError.
    assert.throws(
      () =>
        executeAdminCommand(
          parseArgs(["set-key", "--provider", "openai", "--label", "empty-test"]),
          { store, vaultMasterKeyHex: TEST_MASTER_KEY_HEX, readSecretStdin: () => "   \n", nowIso },
        ),
      /stdin/u,
    );

    // 3. pause-all-jobs & resume-all-jobs
    const pauseRes = executeAdminCommand(parseArgs(["pause-all-jobs", "--workspace", wsId]), { store, nowIso });
    assert.equal(pauseRes.exitCode, 0);
    assert.equal(store.listJobs(wsId)[0]?.paused, true);

    const resumeRes = executeAdminCommand(parseArgs(["resume-all-jobs"]), { store, nowIso });
    assert.equal(resumeRes.exitCode, 0);
    assert.equal(store.listJobs(wsId)[0]?.paused, false);

    // 4. set-spend-cap (--daily-usd and --monthly-usd) + immediate enforcement
    const capRes = executeAdminCommand(
      parseArgs(["set-spend-cap", "--workspace", wsId, "--daily-usd", "3.5", "--monthly-usd", "12"]),
      { store, nowIso },
    );
    assert.equal(capRes.exitCode, 0);
    const ws = store.getWorkspace(wsId);
    assert.equal(ws?.dailySpendCap, 3.5);
    assert.equal(ws?.monthlyBudgetUsd, 12);

    store.createRun({
      id: "run_spend_1",
      workspaceId: wsId,
      djinnId: "dj_1",
      jobId: null,
      workerId: null,
      idempotencyKey: "k_spend_1",
      status: "succeeded",
      isolation: "container",
      branchRef: null,
      commitSha: null,
      failureReason: null,
      costUsd: 12.5,
      createdAt: "2026-12-05T00:00:00.000Z",
      finishedAt: "2026-12-05T00:01:00.000Z",
    });
    const capCheck = checkWorkspaceSpendCaps(store, { workspaceId: wsId, nowIso });
    assert.equal(capCheck.allowed, false);

    // 5. reissue-warrant for dispatch and candle_push
    const warrantRes = executeAdminCommand(
      parseArgs(["reissue-warrant", "--scope", "candle_push", "--subject", "bay-hub", "--ttl-hours", "12"]),
      { store, vaultMasterKeyHex: TEST_MASTER_KEY_HEX, nowIso },
    );
    assert.equal(warrantRes.exitCode, 0);
    assert.ok(isJsonRecord(warrantRes.output));
    assert.ok(isString(warrantRes.output.token) && warrantRes.output.token.startsWith("cw2."));
    assert.equal(warrantRes.output.scope, "candle_push");
    assert.ok(store.listGlobalAudits().some((a) => a.ruling === "admin.reissue_warrant"));
  });

  it("builds and publishes Hub Tree API screens (jobs, tracker, spend) over Collie Wire v2", async () => {
    const store = new MemoryControlPlaneStore();
    const { wsId, jobId } = seedAdminStore(store);
    const nowIso = "2026-12-30T12:00:00.000Z";

    // Add a human_held order, a milestone with verified/pending checks, spend, and bucket usage.
    store.createOrder({
      orderId: "ord_tree_1",
      workspaceId: wsId,
      projectId: "prj_0123456789abcdef",
      cause: "cron_job",
      jobId,
      runnerId: "claude-sonnet-box",
      machineId: "mac-studio",
      collieSessionId: "cs_1",
      status: "human_held",
      runEpoch: 1,
      chainDepth: 0,
      originPrincipal: "scheduler",
      holdReason: "operator review",
      resultSummary: null,
      createdAt: "2026-12-30T11:30:00.000Z",
      updatedAt: "2026-12-30T11:30:00.000Z",
    });

    const ms = store.upsertMilestone({
      id: "ms_118",
      workspaceId: wsId,
      number: 118,
      slug: "m118-hub",
      title: "M118 Hub Cutover",
      summary: "Ship Collie Hub integration",
      status: "in_progress",
      owner: "operator:alice",
      targetDate: null,
      readmeMd: "# M118",
      lastWorkAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const sp = store.upsertSpec({
      id: "sp_06",
      milestoneId: ms.id,
      slug: "spec-06",
      title: "Hub Tree & Admin",
      status: "in_progress",
      dependsOn: [],
      bodyMd: "# Spec 06",
      updatedAt: nowIso,
    });
    store.upsertSpecCheck({
      id: "chk_1",
      specId: sp.id,
      itemIndex: 1,
      description: "Tree screens green",
      command: "bun test",
      expected: "0 exit",
      status: "verified",
      verifiedAt: nowIso,
    });
    store.upsertSpecCheck({
      id: "chk_2",
      specId: sp.id,
      itemIndex: 2,
      description: "Live cutover",
      command: "darius status",
      expected: "green",
      status: "pending",
      verifiedAt: null,
    });

    store.recordBucketUsage({
      bucket: "claude-max",
      machineId: "mac-studio",
      orderId: "ord_tree_1",
      startedAt: "2026-12-30T11:45:00.000Z",
    });

    const bundle = buildHubTreeScreens(store, { nowIso });
    assert.equal(bundle.jobs.ref, "tree/jobs");
    assert.equal(bundle.jobs.nodes[0]?.children?.[0]?.status, "human_held");
    assert.ok(bundle.jobs.nodes[0]?.children?.[0]?.meta.includes("executor=collie"));

    assert.equal(bundle.tracker.ref, "tree/tracker");
    assert.ok(bundle.tracker.summary.includes("1/2 checks verified"));

    assert.equal(bundle.spend.ref, "tree/spend");
    assert.ok(bundle.spend.nodes.some((n) => n.id === "bucket:claude-max" && n.meta.includes("1 run(s)")));

    const calls: CollieWireV2RpcCall[] = [];
    const transport: CollieWireV2RpcTransport = {
      async call(req: CollieWireV2RpcCall): Promise<JsonRecord> {
        calls.push(req);
        return { ok: true, screen_id: String(req.params.screen_id ?? ""), rev: 1 };
      },
    };
    const client = createCollieWireV2Client({
      transport,
      dispatchWarrant: "warrant-dispatch-demo",
      candlePushWarrant: "warrant-candle-demo",
    });
    const pub = await publishHubTreeScreens(store, client, {
      projectId: "prj_0123456789abcdef",
      nowIso,
    });
    assert.deepEqual(pub.publishedRefs, ["tree/jobs", "tree/tracker", "tree/spend"]);
    assert.equal(calls.length, 3);
    assert.ok(calls.every((c) => c.op === "tree.publish" && c.warrantScope === "candle_push"));
    assert.ok(
      calls.every(
        (c) =>
          isString(c.params.screen_id) &&
          isString(c.params.title) &&
          isJsonRecord(c.params.tree) &&
          c.params.tree.kind === "card",
      ),
    );
  });

  it("exposes `darius admin --help`, rejects unknown subcommands with exit 2, and keeps parity docs and legacy dirs intact", () => {
    const helpRes = spawnSync(BIN_DARIUS, ["admin", "--help"], { encoding: "utf8" });
    assert.equal(helpRes.status, 0);
    assert.ok(helpRes.stdout.includes("darius admin answer-candle"));
    assert.ok(helpRes.stdout.includes("darius admin set-key"));

    const unknownRes = spawnSync(BIN_DARIUS, ["admin", "bogus-sub", "--database-url", "postgres://unused"], {
      encoding: "utf8",
    });
    assert.equal(unknownRes.status, 2);

    // Parity doc checks: zero em dashes, all 3 ladder rungs with proof + offline step-down commands.
    const parityPath = resolve(process.cwd(), "docs/v2/m118-cutover-parity.md");
    const doc = readFileSync(parityPath, "utf8");
    assert.ok(!doc.includes("\u2014"), "docs/v2/m118-cutover-parity.md must contain zero em dashes");
    assert.ok(doc.includes("## Human-Only Action Parity Matrix"));
    assert.ok(doc.includes("### Rung 1:"));
    assert.ok(doc.includes("### Rung 2:"));
    assert.ok(doc.includes("### Rung 3:"));
    assert.equal((doc.match(/\*\*Proof command:\*\*/gu) ?? []).length, 3);
    assert.equal((doc.match(/\*\*Offline break-glass step-down:\*\*/gu) ?? []).length, 3);

    // Safety sequencing rule: legacy dirs remain intact before explicit final cutover gate.
    assert.equal(existsSync(resolve(process.cwd(), "src/v2/worker")), true);
    assert.equal(existsSync(resolve(process.cwd(), "src/v2/web")), true);
    assert.equal(existsSync(resolve(process.cwd(), "src/v2/console")), true);
  });

  it("emits strictly lowercase Collie Tree IDs, strips dangerous chars, and stays under 256 KiB with 1,200 milestones", () => {
    const store = new MemoryControlPlaneStore();
    const { wsId } = seedAdminStore(store);
    const nowIso = "2026-12-30T12:00:00.000Z";

    for (let i = 1; i <= 1200; i += 1) {
      const status = i <= 650 ? "archived" : i <= 850 ? "complete" : i <= 1050 ? "in_progress" : "not_started";
      store.upsertMilestone({
        id: `ms:WS_UPPER:M${String(i)}-MixedCase-Slug`,
        workspaceId: wsId,
        number: i,
        slug: `m${String(i)}-slug`,
        title: `Milestone\u202E #${String(i)}\u0007 Title`,
        summary: "Summary",
        status,
        owner: null,
        targetDate: null,
        readmeMd: "# M",
        lastWorkAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const bundle = buildHubTreeScreens(store, { nowIso });
    const validIdRe = /^[a-z][a-z0-9:_-]{0,63}$/u;
    for (const screen of [bundle.jobs, bundle.tracker, bundle.spend]) {
      const tree = toCollieTrickTree(screen);
      const serialized = JSON.stringify(tree);
      assert.ok(Buffer.byteLength(serialized, "utf8") < 256 * 1024, `${screen.ref} exceeded 256 KiB`);
      assert.ok(validIdRe.test(tree.id), `invalid root id: ${tree.id}`);
      const seen = new Set<string>([tree.id]);
      for (const kid of tree.kids ?? []) {
        assert.ok(validIdRe.test(kid.id), `invalid child id: ${kid.id}`);
        assert.equal(seen.has(kid.id), false, `duplicate child id: ${kid.id}`);
        seen.add(kid.id);
        assert.equal(kid.text?.includes("\u202E") ?? false, false);
        assert.equal(kid.text?.includes("\u0007") ?? false, false);
      }
    }
    assert.ok(bundle.tracker.summary.includes("1200 milestones"));
    assert.ok((bundle.tracker.nodes[0]?.children?.length ?? 0) <= 16);
  });
});
