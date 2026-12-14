import { test } from "node:test";
import assert from "node:assert/strict";

import { enqueueDjinnMessage, ensureWorkspaceMasterDjinn } from "../src/v2/control-plane/djinn-engine.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { WorkerHub, type WorkerSocket } from "../src/v2/control-plane/worker-hub.ts";
import { WS_HEARTBEAT_INTERVAL_MS, WS_PROTOCOL_VERSION } from "../src/v2/contracts/worker-ws.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";

interface FakeSocket {
  readonly socket: WorkerSocket;
  readonly sent: string[];
  readonly closed: boolean[];
}

function fakeSocket(): FakeSocket {
  const sent: string[] = [];
  const closed: boolean[] = [];
  return {
    sent,
    closed,
    socket: {
      send(text: string): void {
        sent.push(text);
      },
      close(): void {
        closed.push(true);
      },
    },
  };
}

test("WorkerHub routes by isolation driver, enforces untrusted worker events, steers active Djinns, and prunes stale workers", () => {
  const store = new MemoryControlPlaneStore();
  const eventsHub = new McpEventsHub();
  const hub = new WorkerHub(store, eventsHub);

  store.upsertWorkspace({
    id: "ws_1",
    slug: "demo",
    displayName: "Demo",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 20,
    createdAt: "2026-12-14T10:00:00Z",
  });
  const master = ensureWorkspaceMasterDjinn(store, "ws_1");

  const cloudSock = fakeSocket();
  const metalSock = fakeSocket();
  const t0 = new Date("2026-12-14T10:00:00Z");

  assert.equal(
    hub.handleMessage(
      cloudSock.socket,
      JSON.stringify({ type: "worker.hello", protocolVersion: WS_PROTOCOL_VERSION, workerId: "cloud-1", drivers: ["container"] }),
      t0,
    ).ok,
    true,
  );
  assert.match(cloudSock.sent[0] ?? "", /"type":"control\.welcome"/);

  // microvm run cannot dispatch to container-only worker.
  const vmRun = store.createRun({
    id: "run_vm",
    workspaceId: "ws_1",
    djinnId: master.id,
    jobId: null,
    workerId: null,
    idempotencyKey: "idem_vm",
    status: "queued",
    isolation: "microvm",
    branchRef: "darius/order-vm",
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: t0.toISOString(),
    finishedAt: null,
  });
  assert.equal(hub.dispatchRun(vmRun), null);

  // Bare-metal worker advertising microvm accepts the run.
  hub.handleMessage(
    metalSock.socket,
    JSON.stringify({ type: "worker.hello", protocolVersion: WS_PROTOCOL_VERSION, workerId: "metal-1", drivers: ["container", "microvm"] }),
    t0,
  );
  const assigned = hub.dispatchRun(vmRun);
  assert.equal(assigned?.workerId, "metal-1");
  assert.match(metalSock.sent[1] ?? "", /"type":"job\.dispatch"/);

  // Worker emitting a spoofed `trusted` event is forced into `untrusted`.
  hub.handleMessage(
    metalSock.socket,
    JSON.stringify({
      type: "run.event",
      runId: "run_vm",
      djinnId: master.id,
      kind: "tool_call",
      zone: "trusted",
      payload: { cmd: "ls" },
    }),
    t0,
  );
  const events = store.listEventsSince(0, "ws_1");
  assert.equal(events[events.length - 1]?.zone, "untrusted");

  // Mid-flight operator steering delivers immediately over the worker socket.
  const steerMsg = enqueueDjinnMessage(store, {
    djinnId: master.id,
    senderKind: "operator",
    senderId: "phone-1",
    zone: "trusted",
    isHumanOperator: true,
    body: "Stop checking docs and fix the test first.",
  });
  assert.equal(hub.deliverMailboxToRunningDjinn(steerMsg), true);
  assert.match(metalSock.sent[metalSock.sent.length - 1] ?? "", /"type":"djinn\.mailbox_deliver"/);

  // Approval requested -> approval resolved round-trip.
  hub.handleMessage(
    metalSock.socket,
    JSON.stringify({
      type: "approval.requested",
      runId: "run_vm",
      djinnId: master.id,
      approvalId: "apr_1",
      capability: "open_pr",
      summary: "Open draft PR",
    }),
    t0,
  );
  assert.equal(store.getApproval("apr_1")?.status, "pending");
  assert.equal(hub.notifyApprovalResolved({ approvalId: "apr_1", decision: "approved", note: "Ship it" }), true);
  assert.match(metalSock.sent[metalSock.sent.length - 1] ?? "", /"type":"approval\.resolved"/);

  // Heartbeat refreshes metal-1 while cloud-1 goes silent past 3 * 25s and is pruned.
  const tLater = new Date(t0.getTime() + 3 * WS_HEARTBEAT_INTERVAL_MS + 1_000);
  hub.handleMessage(
    metalSock.socket,
    JSON.stringify({ type: "worker.heartbeat", workerId: "metal-1", activeRunIds: ["run_vm"], sentAt: tLater.toISOString() }),
    tLater,
  );
  const pruned = hub.pruneStaleWorkers(tLater.getTime());
  assert.deepEqual(pruned, ["cloud-1"]);
  assert.equal(store.getWorker("cloud-1")?.status, "offline");
  assert.equal(store.getWorker("metal-1")?.status, "online");

  // Orphaned 'online' worker hydrated from Postgres without a live socket is pruned offline.
  store.upsertWorker({
    id: "orphan-1",
    name: "orphan-1",
    drivers: ["container"],
    status: "online",
    protocolVersion: 1,
    lastHeartbeatAt: t0.toISOString(),
  });
  const orphanPruned = hub.pruneStaleWorkers(tLater.getTime());
  assert.deepEqual(orphanPruned, ["orphan-1"]);
  assert.equal(store.getWorker("orphan-1")?.status, "offline");
});

test("startControlPlaneServer binds loopback and serves /healthcheck cleanly", async () => {
  const running = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: ["127.0.0.1"],
      allowedDevices: ["dev-1"],
      vaultMasterKeyHex: null,
    },
  });
  try {
    const res = await fetch(`http://127.0.0.1:${String(running.port)}/healthcheck`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /"service":"darius-v2"/);
  } finally {
    await running.close();
  }
});
