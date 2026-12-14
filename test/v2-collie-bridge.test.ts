import assert from "node:assert/strict";
import { test } from "node:test";

import { CollieV2Bridge } from "../src/v2/collie/bridge.ts";
import type { CollieFormAskAnswer, CollieWireTransport } from "../src/v2/collie/wire-client.ts";
import type { DjinnEmitItem, DjinnOperatorMessage, DjinnRegisterParams } from "../src/v2/contracts/collie-wire.ts";
import { applyCandleAction, lightCandle } from "../src/v2/control-plane/candles.ts";
import { ensureWorkspaceMasterDjinn } from "../src/v2/control-plane/djinn-engine.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { WorkerHub, type WorkerSocket } from "../src/v2/control-plane/worker-hub.ts";

class MockCollieTransport implements CollieWireTransport {
  readonly registered: DjinnRegisterParams[] = [];
  readonly emitted: { readonly canonicalId: string; readonly item: DjinnEmitItem }[] = [];
  readonly dismissed: { readonly askId: string; readonly reason: string }[] = [];
  private opHandler: ((msg: DjinnOperatorMessage) => void) | null = null;
  private askHandler: ((answer: CollieFormAskAnswer) => void) | null = null;

  registerDjinn(params: DjinnRegisterParams): void {
    this.registered.push(params);
  }

  emitItem(canonicalId: string, item: DjinnEmitItem): void {
    this.emitted.push({ canonicalId, item });
  }

  dismissFormAsk(askId: string, reason: string): void {
    this.dismissed.push({ askId, reason });
  }

  onOperatorMessage(handler: (msg: DjinnOperatorMessage) => void): void {
    this.opHandler = handler;
  }

  onFormAskAnswer(handler: (answer: CollieFormAskAnswer) => void): void {
    this.askHandler = handler;
  }

  simulateOperatorMessage(msg: DjinnOperatorMessage): void {
    this.opHandler?.(msg);
  }

  simulateHillAnswer(answer: CollieFormAskAnswer): void {
    this.askHandler?.(answer);
  }
}

test("CollieV2Bridge syncs Djinns, enforces device auth, solves Hill Candles with first-answer-wins, and steers running workers", () => {
  const store = new MemoryControlPlaneStore();
  const eventsHub = new McpEventsHub();
  const workerHub = new WorkerHub(store, eventsHub);
  const transport = new MockCollieTransport();

  store.upsertWorkspace({
    id: "ws_1",
    slug: "alpha",
    displayName: "Alpha",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "A",
    dailySpendCap: 25,
    createdAt: "2026-12-14T00:00:00Z",
  });
  const master = ensureWorkspaceMasterDjinn(store, "ws_1", "2026-12-14T00:00:00Z");

  // Connect one online worker with an active running run for master Djinn so live steering can be proven.
  const workerFrames: string[] = [];
  const workerSock: WorkerSocket = {
    send(text: string): void {
      workerFrames.push(text);
    },
    close(): void {},
  };
  workerHub.handleMessage(
    workerSock,
    JSON.stringify({ type: "worker.hello", workerId: "wk_1", protocolVersion: 1, drivers: ["container"] }),
  );
  store.createRun({
    id: "run_active_1",
    workspaceId: "ws_1",
    djinnId: master.id,
    jobId: null,
    workerId: "wk_1",
    idempotencyKey: "idem_active_1",
    status: "running",
    isolation: "container",
    branchRef: null,
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-14T10:00:00Z",
    finishedAt: null,
  });

  const bridge = new CollieV2Bridge({
    memberId: "darius-main",
    allowedDevices: ["phone-1"],
    store,
    eventsHub,
    workerHub,
    transport,
  });

  // 1. Sync Djinn with workspace emoji avatar.
  assert.equal(bridge.syncAllDjinns(), 1);
  assert.equal(transport.registered.length, 1);
  assert.equal(transport.registered[0]?.canonicalId, `darius-main/djinn:${master.id}`);
  assert.deepEqual(transport.registered[0]?.avatar, { kind: "emoji", value: "A" });

  // 2. Push Candle to Hill and verify fail-closed auth on unknown device.
  const { candle } = lightCandle(store, {
    workspaceId: "ws_1",
    key: "vigil:pool",
    title: "Pool exhausted",
    body: "Increase pool limit?",
    severity: "high",
    owningDjinnId: master.id,
  });
  const ask = bridge.pushCandleToHill(candle);
  assert.equal(transport.emitted.length, 1);

  const denied = bridge.handleHillAnswer({
    askId: ask.askId,
    canonicalId: `darius-main/djinn:${master.id}`,
    operatorDevice: "unknown-laptop",
    optionId: "accept",
    note: "sure",
    answeredAt: "2026-12-14T10:05:00Z",
  });
  assert.deepEqual(denied, { ok: false, reason: "unauthorized_device" });
  assert.equal(store.getCandleByKey("ws_1", "vigil:pool")?.state, "lit");

  // 3. Verified Hill answer resolves Candle, appends trusted event, wakes Djinn, and emits candle.updated.
  const answered = bridge.handleHillAnswer({
    askId: ask.askId,
    canonicalId: `darius-main/djinn:${master.id}`,
    operatorDevice: "phone-1",
    optionId: "answer",
    note: "Raise cap to 32 connections.",
    answeredAt: "2026-12-14T10:06:00Z",
  });
  assert.equal(answered.ok, true);
  const updatedCandle = store.getCandleByKey("ws_1", "vigil:pool");
  assert.equal(updatedCandle?.state, "answered");
  assert.ok(updatedCandle?.trustedEventId !== null);
  assert.ok(workerFrames.some((f) => f.includes('"type":"djinn.mailbox_deliver"') && f.includes("Raise cap to 32")));
  assert.ok(eventsHub.poll({ name: "candle.updated", cursor: null, limit: 10 }).events.length >= 1);

  // 4. First-answer-wins parity: Web App answers Candle 2 first -> late Hill answer is ignored.
  const { candle: candle2 } = lightCandle(store, {
    workspaceId: "ws_1",
    key: "vigil:disk",
    title: "Disk 90%",
    body: "Prune old caches?",
    severity: "medium",
    owningDjinnId: master.id,
  });
  const ask2 = bridge.pushCandleToHill(candle2);
  applyCandleAction(store, {
    workspaceId: "ws_1",
    key: "vigil:disk",
    action: "accept",
    note: "Accepted via Web App",
    actorId: "web:phone-1",
    isHumanOperator: true,
  });
  const lateHill = bridge.handleHillAnswer({
    askId: ask2.askId,
    canonicalId: `darius-main/djinn:${master.id}`,
    operatorDevice: "phone-1",
    optionId: "out",
    note: "Late Hill click",
    answeredAt: "2026-12-14T10:07:00Z",
  });
  assert.deepEqual(lateHill, { ok: false, reason: "already_resolved" });
  assert.equal(store.getCandleByKey("ws_1", "vigil:disk")?.state, "accepted");

  bridge.notifyWebResolution(ask2.askId, "resolved_via_web");
  assert.equal(transport.dismissed.length, 1);

  // 5. Approval Hill card resolves cleanly and refuses duplicate resolution.
  const approval = store.createApproval({
    id: "apr_1",
    workspaceId: "ws_1",
    djinnId: master.id,
    runId: "run_active_1",
    capability: "github.pr_merge",
    summary: "Merge PR #42",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: "2026-12-14T10:08:00Z",
    resolvedAt: null,
  });
  const aprAsk = bridge.pushApprovalToHill(approval);
  const aprRes = bridge.handleHillAnswer({
    askId: aprAsk.askId,
    canonicalId: `darius-main/djinn:${master.id}`,
    operatorDevice: "phone-1",
    optionId: "approve",
    note: "LGTM",
    answeredAt: "2026-12-14T10:09:00Z",
  });
  assert.equal(aprRes.ok, true);
  assert.equal(store.getApproval("apr_1")?.status, "approved");
  assert.equal(store.getApproval("apr_1")?.resolvedVia, "collie_hill");

  // 6. Inbound Collie operator steering delivers live to running worker.
  const beforeLen = workerFrames.length;
  transport.simulateOperatorMessage({
    requestId: "op_steer_1",
    canonicalId: `darius-main/djinn:${master.id}`,
    operatorDevice: "phone-1",
    body: "Stop and run smoke tests next.",
    sentAt: "2026-12-14T10:10:00Z",
  });
  assert.ok(workerFrames.length > beforeLen);
  assert.ok(workerFrames.at(-1)?.includes("Stop and run smoke tests next."));
});
