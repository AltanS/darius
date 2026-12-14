import { test } from "node:test";
import assert from "node:assert/strict";

import {
  canAuthorizeOperation,
  parseCandleActionJson,
  validateReadOnlyMemorySql,
} from "../src/v2/contracts/api.ts";
import {
  canRouteWorkspaceEvent,
  DARIUS_MCP_EVENT_CATALOG,
  parseMcpEventEnvelopeJson,
  validateMcpSubscribeRequest,
} from "../src/v2/contracts/mcp-events.ts";

test("canAuthorizeOperation enforces three scopes and human-only approve", () => {
  assert.equal(
    canAuthorizeOperation({
      heldScope: "read",
      isHumanSession: false,
      operation: "dashboard.read",
      tokenWorkspaceId: "ws_a",
      targetWorkspaceId: "ws_a",
    }),
    true,
  );
  assert.equal(
    canAuthorizeOperation({
      heldScope: "order",
      isHumanSession: false,
      operation: "djinn.steer",
      tokenWorkspaceId: "ws_a",
      targetWorkspaceId: "ws_a",
    }),
    true,
  );
  // Cross-workspace token refused.
  assert.equal(
    canAuthorizeOperation({
      heldScope: "order",
      isHumanSession: false,
      operation: "djinn.steer",
      tokenWorkspaceId: "ws_a",
      targetWorkspaceId: "ws_b",
    }),
    false,
  );
  // Agent token can never execute approve, even if scope claims approve.
  assert.equal(
    canAuthorizeOperation({
      heldScope: "approve",
      isHumanSession: false,
      operation: "candle.answer",
      tokenWorkspaceId: null,
      targetWorkspaceId: "ws_a",
    }),
    false,
  );
  // Verified human session can approve.
  assert.equal(
    canAuthorizeOperation({
      heldScope: "approve",
      isHumanSession: true,
      operation: "candle.answer",
      tokenWorkspaceId: null,
      targetWorkspaceId: "ws_a",
    }),
    true,
  );
});

test("validateReadOnlyMemorySql permits SELECT/WITH and blocks mutating statements", () => {
  assert.equal(validateReadOnlyMemorySql("SELECT * FROM v_trusted_rulings LIMIT 10;").ok, true);
  assert.equal(validateReadOnlyMemorySql("WITH x AS (SELECT 1) SELECT * FROM x").ok, true);
  assert.equal(validateReadOnlyMemorySql("DELETE FROM raw_events").ok, false);
  assert.equal(validateReadOnlyMemorySql("SELECT 1; DROP TABLE raw_events").ok, false);
  assert.equal(validateReadOnlyMemorySql("COPY (SELECT 1) TO '/tmp/leak.csv'").ok, false);
  assert.equal(validateReadOnlyMemorySql("ATTACH '/etc/passwd' AS p").ok, false);
});

test("parseCandleActionJson requires note for answer and accepts accept/out", () => {
  assert.equal(
    parseCandleActionJson(JSON.stringify({ workspaceId: "ws_1", key: "k1", action: "answer", note: "Keep old title." })).ok,
    true,
  );
  assert.equal(
    parseCandleActionJson(JSON.stringify({ workspaceId: "ws_1", key: "k1", action: "answer", note: "" })).ok,
    false,
  );
  assert.equal(
    parseCandleActionJson(JSON.stringify({ workspaceId: "ws_1", key: "k1", action: "accept", note: null })).ok,
    true,
  );
});

test("MCP Events catalog, envelope parser, subscribe validator, and workspace edges", () => {
  const names = new Set(DARIUS_MCP_EVENT_CATALOG.map((item) => item.name));
  assert.equal(names.has("candle.lit"), true);
  assert.equal(names.has("vigil.flagged"), true);
  assert.equal(names.has("djinn.completed"), true);
  assert.equal(names.has("approval.requested"), true);

  const env = parseMcpEventEnvelopeJson(
    JSON.stringify({
      eventId: "ev_10",
      name: "candle.lit",
      timestamp: "2026-12-14T10:15:00Z",
      cursor: "cur_10",
      data: { workspace: "ws_1", key: "vigil:daily" },
    }),
  );
  assert.equal(env.ok, true);
  if (env.ok) assert.equal(env.value.untrustedData, true);

  const tamperedTrust = parseMcpEventEnvelopeJson(
    JSON.stringify({
      eventId: "ev_11",
      name: "candle.lit",
      timestamp: "2026-12-14T10:15:00Z",
      cursor: "cur_11",
      untrustedData: false,
      data: {},
    }),
  );
  assert.equal(tamperedTrust.ok, false);

  assert.equal(
    validateMcpSubscribeRequest({ name: "candle.lit", deliveryMode: "webhook", webhookUrl: "http://insecure.example" }).ok,
    false,
  );
  assert.equal(
    validateMcpSubscribeRequest({ name: "candle.lit", deliveryMode: "webhook", webhookUrl: "https://hook.example.com/cb", ttlSeconds: 3600 }).ok,
    true,
  );

  const edges = [
    { id: "e1", fromWorkspaceId: "ws_a", toWorkspaceId: "ws_b", eventName: "workspace.contract_event", enabled: true },
    { id: "e2", fromWorkspaceId: "ws_b", toWorkspaceId: "ws_c", eventName: "workspace.contract_event", enabled: false },
  ];
  assert.equal(
    canRouteWorkspaceEvent({ edges, fromWorkspaceId: "ws_a", toWorkspaceId: "ws_b", eventName: "workspace.contract_event" }),
    true,
  );
  assert.equal(
    canRouteWorkspaceEvent({ edges, fromWorkspaceId: "ws_b", toWorkspaceId: "ws_a", eventName: "workspace.contract_event" }),
    false,
  );
  assert.equal(
    canRouteWorkspaceEvent({ edges, fromWorkspaceId: "ws_b", toWorkspaceId: "ws_c", eventName: "workspace.contract_event" }),
    false,
  );
});
