import { test } from "node:test";
import assert from "node:assert/strict";

import { applyCandleAction, lightCandle } from "../src/v2/control-plane/candles.ts";
import {
  drainDjinnMailbox,
  enqueueDjinnMessage,
  ensureWorkspaceMasterDjinn,
  spawnTaskDjinn,
  transitionDjinnStatus,
} from "../src/v2/control-plane/djinn-engine.ts";
import { recordRunFailureAndCheckBlock, recordRunSuccess, tickDueJobs } from "../src/v2/control-plane/scheduler.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";

function seedStore(): MemoryControlPlaneStore {
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_1",
    slug: "demo",
    displayName: "Demo",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "🪔",
    dailySpendCap: 20,
    createdAt: "2026-12-14T10:00:00Z",
  });
  return store;
}

test("Master Djinn ensure, Task Djinn branch handoff, and ordered mailbox drain", () => {
  const store = seedStore();
  const m1 = ensureWorkspaceMasterDjinn(store, "ws_1", "2026-12-14T10:00:00Z");
  const m2 = ensureWorkspaceMasterDjinn(store, "ws_1", "2026-12-14T10:01:00Z");
  assert.equal(m1.id, m2.id);

  const task = spawnTaskDjinn(store, {
    workspaceId: "ws_1",
    title: "Refactor auth",
    handoff: {
      repoSlug: "demo-repo",
      branchRef: "feat/auth-draft",
      baseCommitSha: "abcdef1",
      source: "operator_manual",
    },
  });
  assert.equal(task.parentDjinnId, m1.id);
  assert.equal(task.branchRef, "feat/auth-draft");

  enqueueDjinnMessage(store, {
    djinnId: task.id,
    senderKind: "operator",
    senderId: "phone-1",
    zone: "trusted",
    isHumanOperator: true,
    body: "Keep migrations additive.",
  });
  enqueueDjinnMessage(store, {
    djinnId: task.id,
    senderKind: "system",
    senderId: "scheduler",
    zone: "untrusted",
    isHumanOperator: false,
    body: "CI finished.",
  });

  const drained = drainDjinnMailbox(store, task.id);
  assert.equal(drained.length, 2);
  assert.equal(drained[0]?.body, "Keep migrations additive.");
  assert.equal(drainDjinnMailbox(store, task.id).length, 0);

  const running = transitionDjinnStatus(store, task.id, "running");
  assert.equal(running.status, "running");
});

test("scheduler tick is idempotent and 3 equal failures block the job and light one Candle", () => {
  const store = seedStore();
  store.upsertJob({
    id: "job_1",
    workspaceId: "ws_1",
    djinnId: null,
    slug: "daily-check",
    title: "Daily check",
    triggerKind: "schedule",
    scheduleCron: "0 7 * * *",
    checkCommand: "echo ok",
    isolationOverride: "microvm",
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
    nextDueAt: "2026-12-14T07:00:00Z",
  });

  const firstTick = tickDueJobs(store, new Date("2026-12-14T07:05:00Z"));
  assert.equal(firstTick.length, 1);
  assert.equal(firstTick[0]?.isolation, "microvm");

  // Second tick for same window queues nothing.
  const secondTick = tickDueJobs(store, new Date("2026-12-14T07:06:00Z"));
  assert.equal(secondTick.length, 0);

  // 1st and 2nd failure do not block; success resets; then 3 equal failures block and light 1 Candle.
  assert.equal(recordRunFailureAndCheckBlock(store, { jobId: "job_1", reason: "timeout" }).blockedNow, false);
  assert.equal(recordRunFailureAndCheckBlock(store, { jobId: "job_1", reason: "timeout" }).blockedNow, false);
  recordRunSuccess(store, "job_1");
  assert.equal(store.getJob("job_1")?.consecutiveSameFailures, 0);

  assert.equal(recordRunFailureAndCheckBlock(store, { jobId: "job_1", reason: "timeout" }).blockedNow, false);
  assert.equal(recordRunFailureAndCheckBlock(store, { jobId: "job_1", reason: "timeout" }).blockedNow, false);
  const third = recordRunFailureAndCheckBlock(store, { jobId: "job_1", reason: "timeout" });
  assert.equal(third.blockedNow, true);
  assert.equal(third.job.blockedReason, "timeout");
  assert.equal(store.getCandleByKey("ws_1", "job-blocked:daily-check")?.state, "lit");
});

test("Candle closed loop requires human operator for answer/accept, writes trusted event, and wakes Djinn", () => {
  const store = seedStore();
  const { candle } = lightCandle(store, {
    workspaceId: "ws_1",
    key: "vigil:homepage",
    title: "Homepage rank dropped",
    body: "Dropped 8 places.",
    severity: "high",
  });
  assert.equal(candle.state, "lit");
  assert.ok(candle.owningDjinnId !== null);

  // Agent cannot answer a Candle.
  assert.throws(() =>
    applyCandleAction(store, {
      workspaceId: "ws_1",
      key: "vigil:homepage",
      action: "answer",
      note: "Auto-approve",
      actorId: "agent-1",
      isHumanOperator: false,
    }),
  );

  // Human answer records a trusted event and wakes the owning Djinn's mailbox.
  const answered = applyCandleAction(store, {
    workspaceId: "ws_1",
    key: "vigil:homepage",
    action: "answer",
    note: "Restore previous H1 and recheck in 7 days.",
    actorId: "phone-1",
    isHumanOperator: true,
  });
  assert.equal(answered.candle.state, "answered");
  assert.equal(answered.event.zone, "trusted");
  assert.equal(answered.candle.trustedEventId, answered.event.event_id);

  const pending = store.listPendingMessages(candle.owningDjinnId ?? "");
  assert.equal(pending.length, 1);
  assert.equal(pending[0]?.zone, "trusted");
  assert.match(pending[0]?.body ?? "", /Restore previous H1/);

  const blownOut = applyCandleAction(store, {
    workspaceId: "ws_1",
    key: "vigil:homepage",
    action: "out",
    note: "Verified restored.",
    actorId: "dj_master_ws_1",
    isHumanOperator: false,
  });
  assert.equal(blownOut.candle.state, "out");
});
