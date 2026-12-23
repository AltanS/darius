import { test } from "node:test";
import assert from "node:assert/strict";

import { decryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeFixture() {
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_a",
    slug: "alpha",
    displayName: "Alpha",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 20,
    createdAt: "2026-12-14T10:00:00Z",
  });
  store.addApiToken({
    id: "tok_order",
    label: "agent-order",
    tokenHash: hashApiToken("order-token-plain"),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_a",
    revokedAt: null,
  });
  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.1"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["phone-1"],
    vaultMasterKeyHex: MASTER_KEY,
  };
  const eventsHub = new McpEventsHub(2);
  return { store, authConfig, eventsHub };
}

test("tailnet auth fails closed on spoofed proxy IP or bad host and passes for verified operator", async () => {
  const deps = makeFixture();

  const health = await handleControlPlaneRequest(
    { method: "GET", path: "/healthcheck", host: "anything", remoteIp: "1.2.3.4", authorization: null, tailnetDevice: null, body: "" },
    deps,
  );
  assert.equal(health.status, 200);

  const spoofedProxy = await handleControlPlaneRequest(
    { method: "GET", path: "/v2/dashboard", host: "darius.example.internal", remoteIp: "100.64.9.9", authorization: null, tailnetDevice: "phone-1", body: "" },
    deps,
  );
  assert.equal(spoofedProxy.status, 403);

  const badHost = await handleControlPlaneRequest(
    { method: "GET", path: "/v2/dashboard", host: "evil.example.com", remoteIp: "100.64.0.1", authorization: null, tailnetDevice: "phone-1", body: "" },
    deps,
  );
  assert.equal(badHost.status, 403);

  const validHuman = await handleControlPlaneRequest(
    { method: "GET", path: "/v2/dashboard", host: "darius.example.internal", remoteIp: "100.64.0.1", authorization: null, tailnetDevice: "phone-1", body: "" },
    deps,
  );
  assert.equal(validHuman.status, 200);
});

test("agent order token lights Candles and steers Djinns, but is refused on approve routes; key vault encrypts at rest", async () => {
  const deps = makeFixture();

  const light = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/candles/light",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ workspaceId: "ws_a", key: "vigil:api", title: "API 500", body: "Check failed.", severity: "high" }),
    },
    deps,
  );
  assert.equal(light.status, 200);

  // Agent cannot answer a Candle.
  const agentAnswer = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/candles/action",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ workspaceId: "ws_a", key: "vigil:api", action: "answer", note: "Try restart" }),
    },
    deps,
  );
  assert.equal(agentAnswer.status, 403);

  // Human answers Candle cleanly via verified tailnet proxy.
  const humanAnswer = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/candles/action",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ workspaceId: "ws_a", key: "vigil:api", action: "answer", note: "Restart worker and recheck." }),
    },
    deps,
  );
  assert.equal(humanAnswer.status, 200);

  // Key vault encrypts API key at rest and never leaks plaintext over GET /v2/keys.
  const saveKey = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/keys",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ workspaceId: "ws_a", provider: "anthropic", label: "main", secret: "placeholder-provider-secret", monthlyBudgetUsd: 100 }),
    },
    deps,
  );
  assert.equal(saveKey.status, 201);
  const stored = deps.store.listWorkspaceKeys("ws_a")[0];
  assert.ok(stored !== undefined);
  assert.equal(decryptVaultSecret(stored, MASTER_KEY), "placeholder-provider-secret");

  const listKeys = await handleControlPlaneRequest(
    { method: "GET", path: "/v2/keys", host: "darius.example.internal", remoteIp: "100.64.0.1", authorization: null, tailnetDevice: "phone-1", body: "" },
    deps,
  );
  assert.equal(listKeys.status, 200);
  assert.doesNotMatch(JSON.stringify(listKeys.body), /placeholder-provider-secret/);
});

test("SEP-3415 poll supports cursors + truncation and cross-workspace routing checks approved edges", async () => {
  const deps = makeFixture();
  deps.eventsHub.publish({ name: "candle.lit", workspaceId: "ws_a", data: { n: 1 } });
  deps.eventsHub.publish({ name: "candle.lit", workspaceId: "ws_a", data: { n: 2 } });
  deps.eventsHub.publish({ name: "candle.lit", workspaceId: "ws_a", data: { n: 3 } });
  deps.eventsHub.publish({ name: "candle.lit", workspaceId: "ws_a", data: { n: 4 } });

  // maxRetained is 2, so cursor cur_1 is behind retained window -> truncated: true.
  const poll = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp/events/poll",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ name: "candle.lit", cursor: "cur_1", limit: 10 }),
    },
    deps,
  );
  assert.equal(poll.status, 200);
  assert.match(JSON.stringify(poll.body), /"truncated":true/);

  // Unapproved cross-workspace route refused (403); approved edge succeeds (200).
  const deniedRoute = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp/events/route",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ fromWorkspaceId: "ws_a", toWorkspaceId: "ws_b", eventName: "schema.proposal", data: { v: 2 } }),
    },
    deps,
  );
  assert.equal(deniedRoute.status, 403);

  deps.store.upsertMcpEdge({
    id: "edge_1",
    fromWorkspaceId: "ws_a",
    toWorkspaceId: "ws_b",
    eventName: "schema.proposal",
    enabled: true,
  });
  const okRoute = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp/events/route",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ fromWorkspaceId: "ws_a", toWorkspaceId: "ws_b", eventName: "schema.proposal", data: { v: 2 } }),
    },
    deps,
  );
  assert.equal(okRoute.status, 200);
});

test("POST /v2/candles/action invokes onDjinnMessage immediately and clears job.blockedReason for job-blocked Candles", async () => {
  const wokeMessages: string[] = [];
  const baseDeps = makeFixture();
  const deps = {
    ...baseDeps,
    onDjinnMessage: (msg: { readonly body: string }) => {
      wokeMessages.push(msg.body);
    },
  };

  deps.store.upsertJob({
    id: "job_feed",
    workspaceId: "ws_a",
    djinnId: null,
    slug: "feed-import",
    title: "Feed import",
    triggerKind: "schedule",
    scheduleCron: "*/30 * * * *",
    checkCommand: null,
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: "3 identical consecutive failures: HTTP 404",
    consecutiveSameFailures: 3,
    lastFailureReason: "HTTP 404",
    nextDueAt: "2026-12-24T00:30:00Z",
  });

  const light = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/candles/light",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        workspaceId: "ws_a",
        key: "job-blocked:feed-import",
        title: "feed-import blocked",
        body: "3 identical failures",
        severity: "high",
      }),
    },
    deps,
  );
  assert.equal(light.status, 200);

  const answer = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/candles/action",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({
        workspaceId: "ws_a",
        key: "job-blocked:feed-import",
        action: "answer",
        note: "Feed URL moved; retry with updated endpoint.",
      }),
    },
    deps,
  );
  assert.equal(answer.status, 200);
  assert.equal(wokeMessages.length, 1);
  assert.match(wokeMessages[0] ?? "", /job-blocked:feed-import answered/u);

  const jobAfter = deps.store.listJobs("ws_a").find((j) => j.slug === "feed-import");
  assert.ok(jobAfter !== undefined);
  assert.equal(jobAfter.blockedReason, null);
  assert.equal(jobAfter.consecutiveSameFailures, 0);
});
