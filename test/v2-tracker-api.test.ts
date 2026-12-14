import assert from "node:assert/strict";
import { test } from "node:test";

import { isJsonRecord } from "../src/v2/contracts/json.ts";
import { hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore, type MilestoneRecord } from "../src/v2/control-plane/store.ts";
import { buildMilestoneFinder } from "../src/v2/tracker/finder.ts";

function makeFixture() {
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_alpha",
    slug: "alpha",
    displayName: "Alpha",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "A",
    dailySpendCap: 20,
    createdAt: "2026-12-01T00:00:00Z",
  });
  store.upsertWorkspace({
    id: "ws_beta",
    slug: "beta",
    displayName: "Beta",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 20,
    createdAt: "2026-12-01T00:00:00Z",
  });
  store.addApiToken({
    id: "tok_read_alpha",
    label: "alpha-reader",
    tokenHash: hashApiToken("alpha-read-secret"),
    scope: "read",
    isHuman: false,
    workspaceId: "ws_alpha",
    revokedAt: null,
  });
  store.addApiToken({
    id: "tok_order_alpha",
    label: "alpha-agent",
    tokenHash: hashApiToken("alpha-order-secret"),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_alpha",
    revokedAt: null,
  });

  const milestones: MilestoneRecord[] = [
    {
      id: "ms:ws_alpha:M1-backup",
      workspaceId: "ws_alpha",
      number: 1,
      slug: "M1-backup",
      title: "Backup Strategy",
      summary: "Daily encrypted snapshots with non-deleting bucket keys.",
      status: "archived",
      owner: "op@example.internal",
      targetDate: null,
      readmeMd: "## Goal\nDaily encrypted snapshots.",
      lastWorkAt: "2026-12-02T10:00:00Z",
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-02T10:00:00Z",
    },
    {
      id: "ms:ws_alpha:M2-candles",
      workspaceId: "ws_alpha",
      number: 2,
      slug: "M2-candles",
      title: "Candle Decision Loop",
      summary: "Connect operators and Djinns via deduplicated Candles.",
      status: "in_progress",
      owner: "op@example.internal",
      targetDate: "2026-12-20",
      readmeMd: "## Goal\nConnect operators and Djinns.",
      lastWorkAt: "2026-12-14T15:00:00Z",
      createdAt: "2026-12-10T10:00:00Z",
      updatedAt: "2026-12-14T15:00:00Z",
    },
    {
      id: "ms:ws_alpha:M3-memory",
      workspaceId: "ws_alpha",
      number: 3,
      slug: "M3-memory",
      title: "DuckDB Memory Views",
      summary: "Query immutable Parquet logs with two-zone trust provenance.",
      status: "not_started",
      owner: "op@example.internal",
      targetDate: null,
      readmeMd: "## Goal\nQuery immutable Parquet logs.",
      lastWorkAt: "2026-12-11T09:00:00Z",
      createdAt: "2026-12-11T09:00:00Z",
      updatedAt: "2026-12-11T09:00:00Z",
    },
  ];
  for (const ms of milestones) store.upsertMilestone(ms);

  store.upsertSpec({
    id: "sp:ms:ws_alpha:M2-candles:01-bridge",
    milestoneId: "ms:ws_alpha:M2-candles",
    slug: "01-bridge",
    title: "Candle Bridge",
    status: "in_progress",
    dependsOn: [],
    bodyMd: "# Candle Bridge",
    updatedAt: "2026-12-14T15:00:00Z",
  });
  store.upsertSpecCheck({
    id: "chk:1",
    specId: "sp:ms:ws_alpha:M2-candles:01-bridge",
    itemIndex: 0,
    description: "First check",
    command: "true",
    expected: "exit 0",
    status: "verified",
    verifiedAt: "2026-12-14T14:00:00Z",
  });
  store.upsertSpecCheck({
    id: "chk:2",
    specId: "sp:ms:ws_alpha:M2-candles:01-bridge",
    itemIndex: 1,
    description: "Second check",
    command: "true",
    expected: "exit 0",
    status: "pending",
    verifiedAt: null,
  });
  store.upsertWorklogThread({
    id: "wl:alpha:M2",
    workspaceId: "ws_alpha",
    milestoneId: "ms:ws_alpha:M2-candles",
    specId: null,
    title: "M2-candles Worklog",
    stage: "open",
    createdAt: "2026-12-14T12:00:00Z",
    updatedAt: "2026-12-14T15:00:00Z",
  });
  store.appendWorklogEntry({
    id: "wle:1",
    threadId: "wl:alpha:M2",
    kind: "note",
    body: "Completed initial Candle schema.",
    createdAt: "2026-12-14T12:30:00Z",
  });

  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.1"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["laptop-1"],
    vaultMasterKeyHex: null,
  };
  return { store, authConfig, eventsHub: new McpEventsHub() };
}

test("buildMilestoneFinder ranks lastWorkedOn, newest, and exact/prefix/substring queries accurately", () => {
  const { store } = makeFixture();
  const list = store.listMilestones("ws_alpha");

  const defaultFinder = buildMilestoneFinder(list);
  assert.equal(defaultFinder.total, 3);
  assert.equal(defaultFinder.lastWorkedOn[0]?.slug, "M2-candles");
  assert.equal(defaultFinder.newest[0]?.slug, "M3-memory");

  const exactNum = buildMilestoneFinder(list, "M2");
  assert.equal(exactNum.matches[0]?.slug, "M2-candles");

  const summaryHit = buildMilestoneFinder(list, "parquet");
  assert.equal(summaryHit.matches.length, 1);
  assert.equal(summaryHit.matches[0]?.slug, "M3-memory");
});

test("tracker HTTP endpoints enforce auth scopes, serve finder and detail summaries, and return 409 on claim conflicts", async () => {
  const deps = makeFixture();

  // Read token works for alpha milestones + search query.
  const listRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/workspaces/alpha/milestones?q=candle",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer alpha-read-secret",
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(listRes.status, 200);
  assert.ok(isJsonRecord(listRes.body));
  assert.equal(listRes.body.total, 3);
  assert.ok(Array.isArray(listRes.body.matches));
  assert.equal(listRes.body.matches.length, 1);

  // Alpha read token is denied on beta workspace.
  const crossWs = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/workspaces/beta/milestones",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer alpha-read-secret",
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(crossWs.status, 403);

  // Milestone detail includes simple top summary, verified/total progress, and worklogs.
  const detailRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/workspaces/alpha/milestones/M2-candles",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer alpha-read-secret",
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(detailRes.status, 200);
  assert.ok(isJsonRecord(detailRes.body));
  assert.equal(detailRes.body.summary, "Connect operators and Djinns via deduplicated Candles.");
  assert.ok(isJsonRecord(detailRes.body.progress));
  assert.equal(detailRes.body.progress.verified, 1);
  assert.equal(detailRes.body.progress.total, 2);
  assert.ok(Array.isArray(detailRes.body.worklogThreads));
  assert.equal(detailRes.body.worklogThreads.length, 1);

  // Read token cannot create a milestone (requires tracker.write / order scope).
  const deniedCreate = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/alpha/milestones",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer alpha-read-secret",
      tailnetDevice: null,
      body: JSON.stringify({ number: 4, slug: "M4-ui", title: "Dashboard UI" }),
    },
    deps,
  );
  assert.equal(deniedCreate.status, 403);

  // Order token creates a milestone and derives plain summary from README.
  const created = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/alpha/milestones",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer alpha-order-secret",
      tailnetDevice: null,
      body: JSON.stringify({
        number: 4,
        slug: "M4-ui",
        title: "Dashboard UI",
        readmeMd: "# M4\n\n## Goal\n\nServe one **clean** standalone dashboard for all Djinns.",
      }),
    },
    deps,
  );
  assert.equal(created.status, 201);
  assert.ok(isJsonRecord(created.body));
  assert.ok(isJsonRecord(created.body.milestone));
  assert.equal(created.body.milestone.summary, "Serve one clean standalone dashboard for all Djinns.");

  // Spec claim succeeds for first holder and returns 409 for competing holder.
  const claim1 = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/alpha/specs/sp:ms:ws_alpha:M2-candles:01-bridge/claim",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer alpha-order-secret",
      tailnetDevice: null,
      body: JSON.stringify({ holderId: "djinn_1", ttlSeconds: 300, nowIso: "2026-12-14T16:00:00Z" }),
    },
    deps,
  );
  assert.equal(claim1.status, 200);

  const claimConflict = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/alpha/specs/sp:ms:ws_alpha:M2-candles:01-bridge/claim",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer alpha-order-secret",
      tailnetDevice: null,
      body: JSON.stringify({ holderId: "djinn_2", ttlSeconds: 300, nowIso: "2026-12-14T16:01:00Z" }),
    },
    deps,
  );
  assert.equal(claimConflict.status, 409);
});
