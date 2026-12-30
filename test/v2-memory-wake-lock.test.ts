import assert from "node:assert/strict";
import { test } from "node:test";

import type { JsonValue } from "../src/core/model.ts";
import { HYDRATE_ALL_SQL, PostgresControlPlaneStore, type SyncSqlDriver } from "../src/v2/control-plane/pg-store.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import {
  acquireWakeLease,
  heartbeatWakeLease,
  markWakePending,
  releaseWakeLease,
  runWithWorkspaceWakeLease,
} from "../src/v2/memory/wake-lease.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("wake lease enforces single-holder exclusion, heartbeat renewal, wake_pending coalescing, and crashed-holder expiry recovery", () => {
  const store = new MemoryControlPlaneStore();

  // 1. Holder A acquires lease.
  const first = acquireWakeLease(store, {
    workspaceId: "ws_alpha",
    holderId: "runner-A",
    ttlMs: 30_000,
    nowIso: "2026-12-30T10:00:00.000Z",
  });
  assert.equal(first.acquired, true);
  if (!first.acquired) return;
  assert.equal(first.lease.holderId, "runner-A");
  assert.equal(first.lease.expiresAt, "2026-12-30T10:00:30.000Z");
  assert.equal(first.lease.wakePending, false);

  // 2. Contending Holder B fails to acquire and marks wake_pending = true.
  const blocked = acquireWakeLease(store, {
    workspaceId: "ws_alpha",
    holderId: "runner-B",
    ttlMs: 30_000,
    nowIso: "2026-12-30T10:00:10.000Z",
  });
  assert.equal(blocked.acquired, false);
  if (!blocked.acquired) {
    assert.equal(blocked.existing.holderId, "runner-A");
  }
  const pending = markWakePending(store, "ws_alpha");
  assert.equal(pending?.wakePending, true);

  // 3. Only current holder can heartbeat or release.
  assert.equal(
    heartbeatWakeLease(store, {
      workspaceId: "ws_alpha",
      holderId: "runner-B",
      ttlMs: 30_000,
      nowIso: "2026-12-30T10:00:15.000Z",
    }),
    null,
  );
  const renewed = heartbeatWakeLease(store, {
    workspaceId: "ws_alpha",
    holderId: "runner-A",
    ttlMs: 30_000,
    nowIso: "2026-12-30T10:00:15.000Z",
  });
  assert.equal(renewed?.expiresAt, "2026-12-30T10:00:45.000Z");
  assert.equal(renewed?.wakePending, true);

  assert.deepEqual(releaseWakeLease(store, { workspaceId: "ws_alpha", holderId: "runner-B" }), {
    released: false,
    wakePending: false,
  });
  assert.deepEqual(releaseWakeLease(store, { workspaceId: "ws_alpha", holderId: "runner-A" }), {
    released: true,
    wakePending: true,
  });
  assert.equal(store.getWakeLease("ws_alpha"), null);

  // 4. Crashed holder leaves lease unreleased; Holder C automatically recovers after expiry!
  const crashed = acquireWakeLease(store, {
    workspaceId: "ws_alpha",
    holderId: "runner-crashed",
    ttlMs: 5_000,
    nowIso: "2026-12-30T10:01:00.000Z",
  });
  assert.equal(crashed.acquired, true);

  const beforeExpiry = acquireWakeLease(store, {
    workspaceId: "ws_alpha",
    holderId: "runner-C",
    ttlMs: 30_000,
    nowIso: "2026-12-30T10:01:04.999Z",
  });
  assert.equal(beforeExpiry.acquired, false);

  const afterExpiry = acquireWakeLease(store, {
    workspaceId: "ws_alpha",
    holderId: "runner-C",
    ttlMs: 30_000,
    nowIso: "2026-12-30T10:01:05.000Z",
  });
  assert.equal(afterExpiry.acquired, true);
  if (afterExpiry.acquired) {
    assert.equal(afterExpiry.lease.holderId, "runner-C");
    assert.equal(afterExpiry.lease.wakePending, false);
  }
});

test("runWithWorkspaceWakeLease serializes same-workspace wakes with coalescing and executes distinct workspaces in parallel", async () => {
  const store = new MemoryControlPlaneStore();

  // 1. Five concurrent wakes on ws_same serialize cleanly: 1 active runner + 4 coalesced -> 2 total passes, maxConcurrent === 1.
  let activeSame = 0;
  let maxActiveSame = 0;
  let totalPassesSame = 0;

  const samePromises = Array.from({ length: 5 }, (_, idx) =>
    runWithWorkspaceWakeLease({
      store,
      workspaceId: "ws_same",
      holderId: `holder_${String(idx)}`,
      ttlMs: 10_000,
      async run(passIndex): Promise<number> {
        activeSame += 1;
        if (activeSame > maxActiveSame) maxActiveSame = activeSame;
        totalPassesSame += 1;
        await delay(25);
        activeSame -= 1;
        return passIndex;
      },
    }),
  );

  const sameResults = await Promise.all(samePromises);
  assert.equal(maxActiveSame, 1, "same workspace must never overlap concurrently");
  const executed = sameResults.filter((r) => r.status === "executed");
  const coalesced = sameResults.filter((r) => r.status === "coalesced");
  assert.equal(executed.length, 1);
  assert.equal(coalesced.length, 4);
  assert.equal(executed[0]?.passes, 2, "4 contending wakes coalesce into 1 follow-up pass");
  assert.equal(totalPassesSame, 2);
  assert.equal(store.getWakeLease("ws_same"), null);

  // 2. Distinct workspaces execute concurrently in parallel (maxActiveCross === 2).
  let activeCross = 0;
  let maxActiveCross = 0;

  const crossResults = await Promise.all([
    runWithWorkspaceWakeLease({
      store,
      workspaceId: "ws_one",
      holderId: "holder_one",
      ttlMs: 10_000,
      async run(): Promise<string> {
        activeCross += 1;
        if (activeCross > maxActiveCross) maxActiveCross = activeCross;
        await delay(30);
        activeCross -= 1;
        return "one";
      },
    }),
    runWithWorkspaceWakeLease({
      store,
      workspaceId: "ws_two",
      holderId: "holder_two",
      ttlMs: 10_000,
      async run(): Promise<string> {
        activeCross += 1;
        if (activeCross > maxActiveCross) maxActiveCross = activeCross;
        await delay(30);
        activeCross -= 1;
        return "two";
      },
    }),
  ]);

  assert.equal(maxActiveCross, 2, "distinct workspaces must execute in parallel");
  assert.equal(crossResults[0]?.status, "executed");
  assert.equal(crossResults[1]?.status, "executed");
});

test("PostgresControlPlaneStore persists durable project_wake_leases with atomic SQL and hydrates cleanly", () => {
  const statements: string[] = [];
  const driver: SyncSqlDriver = {
    exec(sql: string): void {
      statements.push(sql);
    },
    queryJsonValue(sql: string): JsonValue {
      statements.push(sql);
      if (sql === HYDRATE_ALL_SQL) {
        return {
          project_wake_leases: [
            {
              workspace_id: "ws_hyd",
              holder_id: "holder_boot",
              acquired_at: "2026-12-30T10:00:00.000Z",
              expires_at: "2026-12-30T10:01:00.000Z",
              wake_pending: true,
            },
          ],
        };
      }
      if (sql.includes("INSERT INTO project_wake_leases")) {
        return {
          acquired: true,
          lease: {
            workspace_id: "ws_pg",
            holder_id: "pg_holder_1",
            acquired_at: "2026-12-30T10:02:00.000Z",
            expires_at: "2026-12-30T10:03:00.000Z",
            wake_pending: false,
          },
          existing: null,
        };
      }
      if (sql.includes("SET wake_pending = true")) {
        return {
          workspace_id: "ws_pg",
          holder_id: "pg_holder_1",
          acquired_at: "2026-12-30T10:02:00.000Z",
          expires_at: "2026-12-30T10:03:00.000Z",
          wake_pending: true,
        };
      }
      if (sql.includes("DELETE FROM project_wake_leases")) {
        return { released: true, wake_pending: true };
      }
      return null;
    },
  };

  const pgStore = new PostgresControlPlaneStore(driver);
  assert.equal(pgStore.getWakeLease("ws_hyd")?.holderId, "holder_boot");
  assert.equal(pgStore.getWakeLease("ws_hyd")?.wakePending, true);

  const acq = acquireWakeLease(pgStore, {
    workspaceId: "ws_pg",
    holderId: "pg_holder_1",
    ttlMs: 60_000,
    nowIso: "2026-12-30T10:02:00.000Z",
  });
  assert.equal(acq.acquired, true);
  assert.ok(statements.some((s) => s.includes("ON CONFLICT (workspace_id) DO UPDATE")));
  assert.ok(statements.some((s) => s.includes("project_wake_leases.expires_at <=")));

  const pend = markWakePending(pgStore, "ws_pg");
  assert.equal(pend?.wakePending, true);

  const rel = releaseWakeLease(pgStore, { workspaceId: "ws_pg", holderId: "pg_holder_1" });
  assert.deepEqual(rel, { released: true, wakePending: true });
  assert.equal(pgStore.getWakeLease("ws_pg"), null);
});
