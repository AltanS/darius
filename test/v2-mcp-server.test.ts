/**
 * Protocol, Remote Streamable HTTP (`POST /v2/mcp`), Security Invariant, and
 * Skills/Prompts/Resources tests for the Darius v2 MCP server.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PROCEDURE_SKILLS, skillSourceDir } from "../src/cli/skill.ts";
import type { JsonValue } from "../src/core/model.ts";
import { isJsonRecord, isString, parseJsonRecord, type JsonRecord } from "../src/v2/contracts/json.ts";
import { hashApiToken } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { DARIUS_MCP_TOOLS } from "../src/v2/mcp/catalog.ts";
import { parseJsonValue } from "../src/v2/mcp/protocol.ts";
import { createMcpSkillsCatalog } from "../src/v2/mcp/skills.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";

const EM_DASH = String.fromCodePoint(0x2014);
const READ_TOKEN = "tok_mcp_read_001";
const ORDER_TOKEN = "tok_mcp_order_001";
const WS_A_ORDER_TOKEN = "tok_mcp_ws_a_order_001";
const APPROVE_HUMAN_TOKEN = "tok_mcp_human_approve_001";

function seedStore(store: MemoryControlPlaneStore): void {
  const now = "2026-12-20T09:00:00.000Z";
  store.createWorkspace({
    id: "ws_acme-web",
    slug: "acme-web",
    displayName: "Acme Web",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 25,
    createdAt: now,
  });
  store.createWorkspace({
    id: "ws_beta-api",
    slug: "beta-api",
    displayName: "Beta API",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: null,
    createdAt: now,
  });
  store.upsertWorker({
    id: "wrk_1",
    name: "workstation-1",
    drivers: ["container"],
    repos: ["acme-web", "unregistered-service"],
    status: "online",
    protocolVersion: 1,
    lastHeartbeatAt: now,
  });
  store.upsertJob({
    id: "job_vigil_1",
    workspaceId: "ws_acme-web",
    djinnId: null,
    slug: "ssl-check",
    title: "TLS Expiry Vigil",
    triggerKind: "vigil",
    scheduleCron: "0 8 * * *",
    checkCommand: "true",
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
    nextDueAt: "2026-12-21T08:00:00.000Z",
  });
  store.addApiToken({
    id: "at_read",
    label: "reader-agent",
    tokenHash: hashApiToken(READ_TOKEN),
    scope: "read",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });
  store.addApiToken({
    id: "at_order",
    label: "order-agent",
    tokenHash: hashApiToken(ORDER_TOKEN),
    scope: "order",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });
  store.addApiToken({
    id: "at_ws_a",
    label: "ws-a-agent",
    tokenHash: hashApiToken(WS_A_ORDER_TOKEN),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_acme-web",
    revokedAt: null,
  });
  store.addApiToken({
    id: "at_human",
    label: "human-operator",
    tokenHash: hashApiToken(APPROVE_HUMAN_TOKEN),
    scope: "approve",
    isHuman: true,
    workspaceId: null,
    revokedAt: null,
  });
  store.appendEvent({
    workspaceId: "ws_acme-web",
    djinnId: null,
    runId: null,
    kind: "operator.ruling",
    zone: "trusted",
    trustLabel: "trusted",
    isHumanOperator: true,
    sourceEventIds: [],
    payload: { note: "Trusted operator decision" },
    createdAt: now,
  });
  store.appendEvent({
    workspaceId: "ws_acme-web",
    djinnId: null,
    runId: null,
    kind: "djinn.reply",
    zone: "untrusted",
    trustLabel: "untrusted_external",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: { note: "External untrusted observation" },
    createdAt: now,
  });
}

async function postMcp(
  baseUrl: string,
  token: string,
  body: JsonValue,
  extraHeaders?: Readonly<Record<string, string>>,
): Promise<{ readonly status: number; readonly raw: string; readonly json: JsonRecord | null }> {
  const headers = new Headers();
  headers.set("content-type", "application/json");
  headers.set("authorization", `Bearer ${token}`);
  if (extraHeaders !== undefined) {
    for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
  }
  const res = await fetch(`${baseUrl}/v2/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const raw = await res.text();
  const parsed = parseJsonRecord(raw);
  return { status: res.status, raw, json: parsed.ok ? parsed.value : null };
}

function getStructured(rpcResponse: JsonRecord | null): JsonRecord {
  assert.ok(rpcResponse !== null, "expected JSON-RPC response object");
  assert.ok(isJsonRecord(rpcResponse.result), `expected result object, got ${JSON.stringify(rpcResponse)}`);
  assert.ok(isJsonRecord(rpcResponse.result.structuredContent), `expected structuredContent, got ${JSON.stringify(rpcResponse.result)}`);
  return rpcResponse.result.structuredContent;
}

test("POST /v2/mcp supports full MCP lifecycle, batch requests, schema validation, and spec error codes", async () => {
  const store = new MemoryControlPlaneStore();
  seedStore(store);
  const running = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    store,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: [],
      allowedDevices: ["workstation-1"],
      requirePasskeyForApprove: true,
      webauthnRpId: "darius.example.internal",
      vaultMasterKeyHex: null,
    },
    passkeyBootstrapSecret: "bootstrap-secret-for-test",
  });
  const baseUrl = `http://127.0.0.1:${String(running.port)}`;

  try {
    // initialize
    const initRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", clientInfo: { name: "test-client", version: "1.0" } },
    });
    assert.equal(initRes.status, 200);
    assert.ok(initRes.json !== null && isJsonRecord(initRes.json.result));
    assert.equal(initRes.json.result.protocolVersion, "2025-03-26");
    assert.ok(isJsonRecord(initRes.json.result.capabilities));
    assert.ok(isJsonRecord(initRes.json.result.serverInfo));
    assert.equal(initRes.json.result.serverInfo.name, "darius");

    // notifications/initialized -> 202 Accepted, empty body
    const notifRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    assert.equal(notifRes.status, 202);
    assert.equal(notifRes.raw, "");

    // ping
    const pingRes = await postMcp(baseUrl, READ_TOKEN, { jsonrpc: "2.0", id: "p-1", method: "ping" });
    assert.equal(pingRes.status, 200);
    assert.deepEqual(pingRes.json, { jsonrpc: "2.0", id: "p-1", result: {} });

    // Normal JSON-RPC batch request
    const batchRes = await fetch(`${baseUrl}/v2/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${READ_TOKEN}` },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: "b1", method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: "b2", method: "resources/templates/list" },
      ]),
    });
    assert.equal(batchRes.status, 200);
    const batchParsed = parseJsonValue(await batchRes.text());
    assert.ok(batchParsed.ok && Array.isArray(batchParsed.value));
    assert.equal(batchParsed.value.length, 2);
    assert.deepEqual(batchParsed.value[0], { jsonrpc: "2.0", id: "b1", result: {} });
    assert.deepEqual(batchParsed.value[1], { jsonrpc: "2.0", id: "b2", result: { resourceTemplates: [] } });

    // MCP forbids id: null on requests -> -32600
    const nullId = await postMcp(baseUrl, READ_TOKEN, { jsonrpc: "2.0", id: null, method: "ping" });
    assert.equal(nullId.status, 400);
    assert.ok(nullId.json !== null && isJsonRecord(nullId.json.error));
    assert.equal(nullId.json.error.code, -32600);

    // tools/list contains all 38 tools and ZERO human-only approve tools
    const listToolsRes = await postMcp(baseUrl, READ_TOKEN, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(listToolsRes.status, 200);
    assert.ok(listToolsRes.json !== null && isJsonRecord(listToolsRes.json.result));
    assert.ok(Array.isArray(listToolsRes.json.result.tools));
    assert.equal(listToolsRes.json.result.tools.length, DARIUS_MCP_TOOLS.length);
    const toolNames = new Set(
      listToolsRes.json.result.tools
        .filter((t): t is JsonRecord => isJsonRecord(t))
        .map((t) => String(t.name)),
    );
    assert.ok(toolNames.has("darius_status"));
    assert.ok(toolNames.has("darius_v2_push_tracker"));
    assert.ok(!toolNames.has("darius_candle_answer"));
    assert.ok(!toolNames.has("darius_approval_resolve"));
    assert.ok(!toolNames.has("darius_workspace_create"));
    assert.ok(!toolNames.has("darius_key_set"));

    // Strict JSON Schema validation: wrong types, unknown keys, invalid enum, and removed `url` all return -32602
    for (const badCall of [
      { name: "darius_v2_push_tracker", arguments: { dryRun: "true" } },
      { name: "darius_v2_push_tracker", arguments: { dry_run: true } },
      { name: "darius_v2_push_tracker", arguments: { url: "https://attacker.example" } },
      { name: "darius_spec_mark", arguments: { workspace: "acme-web", spec: "s1", itemIndex: 0, status: "Verified" } },
      { name: "darius_milestone_add", arguments: { workspace: "acme-web", slug: "M1", title: "X", number: -1 } },
    ]) {
      const res = await postMcp(baseUrl, ORDER_TOKEN, {
        jsonrpc: "2.0",
        id: `bad-${badCall.name}`,
        method: "tools/call",
        params: badCall,
      });
      assert.equal(res.status, 200);
      assert.ok(res.json !== null && isJsonRecord(res.json.error), `expected schema error for ${JSON.stringify(badCall)}`);
      assert.equal(res.json.error.code, -32602);
    }

    // unknown method -> -32601
    const unknownMethod = await postMcp(baseUrl, READ_TOKEN, { jsonrpc: "2.0", id: 3, method: "nope/unknown" });
    assert.equal(unknownMethod.status, 200);
    assert.ok(unknownMethod.json !== null && isJsonRecord(unknownMethod.json.error));
    assert.equal(unknownMethod.json.error.code, -32601);

    // unknown tool -> -32602
    const unknownTool = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "darius_does_not_exist", arguments: {} },
    });
    assert.equal(unknownTool.status, 200);
    assert.ok(unknownTool.json !== null && isJsonRecord(unknownTool.json.error));
    assert.equal(unknownTool.json.error.code, -32602);

    // malformed JSON -> HTTP 400 + -32700
    const badJson = await fetch(`${baseUrl}/v2/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${READ_TOKEN}` },
      body: "{bad json",
    });
    assert.equal(badJson.status, 400);
    const badJsonParsed = parseJsonRecord(await badJson.text());
    assert.ok(badJsonParsed.ok && isJsonRecord(badJsonParsed.value.error));
    assert.equal(badJsonParsed.value.error.code, -32700);

    // GET /v2/mcp -> 405 Method Not Allowed with Allow: POST
    const getRes = await fetch(`${baseUrl}/v2/mcp`, {
      method: "GET",
      headers: { authorization: `Bearer ${READ_TOKEN}` },
    });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get("allow"), "POST");

    // Wrong Content-Type -> 415; missing Content-Type -> 415
    const wrongCt = await fetch(`${baseUrl}/v2/mcp`, {
      method: "POST",
      headers: { "content-type": "text/plain", authorization: `Bearer ${READ_TOKEN}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "ping" }),
    });
    assert.equal(wrongCt.status, 415);

    const missingCt = await handleControlPlaneRequest(
      {
        method: "POST",
        path: "/v2/mcp",
        host: "127.0.0.1",
        remoteIp: "127.0.0.1",
        authorization: `Bearer ${READ_TOKEN}`,
        tailnetDevice: null,
        contentType: null,
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }),
      },
      {
        store,
        eventsHub: new McpEventsHub(),
        authConfig: {
          proxyIps: ["127.0.0.1"],
          allowedHosts: [],
          allowedDevices: ["workstation-1"],
          vaultMasterKeyHex: null,
        },
      },
    );
    assert.equal(missingCt.status, 415);
  } finally {
    await running.close();
  }
});

test("POST /v2/mcp covers remote tools, risk checks, overwrite protection, provenance, memory, and events", async () => {
  const store = new MemoryControlPlaneStore();
  seedStore(store);
  const running = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    store,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: [],
      allowedDevices: ["workstation-1"],
      requirePasskeyForApprove: true,
      webauthnRpId: "darius.example.internal",
      vaultMasterKeyHex: null,
    },
    passkeyBootstrapSecret: "bootstrap-secret-for-test",
  });
  const baseUrl = `http://127.0.0.1:${String(running.port)}`;

  try {
    // Fleet discovery tools: status (detailed), workers, workspaces, workspace_get, vigils, due, mcp_events_list
    const statusRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "st",
      method: "tools/call",
      params: { name: "darius_status", arguments: { detailed: true } },
    });
    const statusData = getStructured(statusRes.json);
    assert.equal(statusData.workspaces, 2);
    assert.ok(Array.isArray(statusData.workspaceSlugs) && statusData.workspaceSlugs.length === 2);

    const workersRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "wk",
      method: "tools/call",
      params: { name: "darius_workers_list", arguments: {} },
    });
    assert.ok(Array.isArray(getStructured(workersRes.json).workers));

    const vigilsRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "vg",
      method: "tools/call",
      params: { name: "darius_vigils_list", arguments: { workspace: "acme-web" } },
    });
    assert.equal(getStructured(vigilsRes.json).count, 1);

    const dueRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "du",
      method: "tools/call",
      params: { name: "darius_due", arguments: { workspace: "acme-web" } },
    });
    assert.equal(getStructured(dueRes.json).totalJobs, 1);

    const evListRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "el",
      method: "tools/call",
      params: { name: "darius_mcp_events_list", arguments: {} },
    });
    assert.ok(Array.isArray(getStructured(evListRes.json).events));

    // Workspaces list includes unregistered worker-discovered repo with adoptUrl
    const wsList = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "darius_workspaces_list", arguments: {} },
    });
    const wsData = getStructured(wsList.json);
    assert.ok(Array.isArray(wsData.workspaces) && wsData.workspaces.length === 2);
    assert.ok(Array.isArray(wsData.unregisteredWorkerRepos) && wsData.unregisteredWorkerRepos.length === 1);
    const unreg = wsData.unregisteredWorkerRepos[0];
    assert.ok(isJsonRecord(unreg));
    assert.equal(unreg.slug, "unregistered-service");
    assert.equal(unreg.adoptUrl, "https://darius.example.internal/v2/ui?adopt=unregistered-service");

    const wsGetUnreg = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "darius_workspace_get", arguments: { workspace: "unregistered-service" } },
    });
    const unregData = getStructured(wsGetUnreg.json);
    assert.equal(unregData.registered, false);
    assert.equal(unregData.discoveredOnWorkers, true);
    assert.equal(unregData.code, "passkey_required");

    // Milestone add + status preservation on update + bad targetDate rejection
    const addMs = await postMcp(baseUrl, ORDER_TOKEN, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "darius_milestone_add",
        arguments: { workspace: "acme-web", slug: "M1-mcp-upgrade", title: "MCP Upgrade", number: 1, status: "in_progress" },
      },
    });
    assert.equal(getStructured(addMs.json).ok, true);

    const updateMs = await postMcp(baseUrl, ORDER_TOKEN, {
      jsonrpc: "2.0",
      id: "ms-upd",
      method: "tools/call",
      params: {
        name: "darius_milestone_add",
        arguments: { workspace: "acme-web", slug: "M1-mcp-upgrade", title: "MCP Upgrade v2" },
      },
    });
    const updatedMs = getStructured(updateMs.json).milestone;
    assert.ok(isJsonRecord(updatedMs));
    assert.equal(updatedMs.status, "in_progress", "updating milestone title must preserve existing status");

    const badDate = await postMcp(baseUrl, ORDER_TOKEN, {
      jsonrpc: "2.0",
      id: "ms-date",
      method: "tools/call",
      params: {
        name: "darius_milestone_add",
        arguments: { workspace: "acme-web", slug: "M2-bad", title: "Bad Date", targetDate: "2026-02-30" },
      },
    });
    assert.equal(getStructured(badDate.json).code, "invalid_params");

    const msGet = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "ms-get",
      method: "tools/call",
      params: { name: "darius_milestone_get", arguments: { workspace: "acme-web", milestone: "M1-mcp-upgrade" } },
    });
    assert.equal(getStructured(msGet.json).ok, true);

    // Spec add strips .md suffix and refuses duplicate overwrite; risk check catches command risk & bare `:`
    const addRisky = await postMcp(baseUrl, ORDER_TOKEN, {
      jsonrpc: "2.0",
      id: "sp-risk",
      method: "tools/call",
      params: {
        name: "darius_spec_add",
        arguments: {
          workspace: "acme-web",
          milestone: "M1-mcp-upgrade",
          slug: "00-risky.md",
          title: "Risky Migration",
          checks: [
            { description: "Run migration", command: "bun run migrate", expected: "exit 0" },
            { description: "No-op colon", command: ":", expected: "exit 0" },
          ],
        },
      },
    });
    const riskySpec = getStructured(addRisky.json).spec;
    assert.ok(isJsonRecord(riskySpec));
    assert.equal(riskySpec.slug, "00-risky", "spec slug must strip trailing .md to match imported specs");

    const dupSpec = await postMcp(baseUrl, ORDER_TOKEN, {
      jsonrpc: "2.0",
      id: "sp-dup",
      method: "tools/call",
      params: {
        name: "darius_spec_add",
        arguments: { workspace: "acme-web", milestone: "M1-mcp-upgrade", slug: "00-risky", title: "Overwrite" },
      },
    });
    assert.equal(getStructured(dupSpec.json).code, "already_exists");

    const riskyCheck = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "chk-risk",
      method: "tools/call",
      params: { name: "darius_spec_check", arguments: { workspace: "acme-web", spec: "M1-mcp-upgrade/00-risky" } },
    });
    const riskyData = getStructured(riskyCheck.json);
    assert.equal(riskyData.risk, "high");
    assert.equal(riskyData.ok, false);
    assert.ok(Array.isArray(riskyData.problems) && riskyData.problems.some((p) => String(p).includes("Rollback")));
    assert.ok(Array.isArray(riskyData.problems) && riskyData.problems.some((p) => String(p).includes("no-op Command ':'")));

    // work_plan refuses to claim a spec that fails deterministic spec check
    const failedPlan = await postMcp(baseUrl, ORDER_TOKEN, {
      jsonrpc: "2.0",
      id: "plan-fail",
      method: "tools/call",
      params: { name: "darius_work_plan", arguments: { workspace: "acme-web", session: "sess-1" } },
    });
    assert.equal(getStructured(failedPlan.json).code, "spec_check_failed");
    assert.equal(store.getSpecClaim("sp:ms:ws_acme-web:M1-mcp-upgrade:00-risky"), null);

    // Mark 00-risky complete so clean spec 01-server becomes next
    const existingRisky = store.getSpec("sp:ms:ws_acme-web:M1-mcp-upgrade:00-risky");
    assert.ok(existingRisky !== null);
    store.upsertSpec({ ...existingRisky, status: "complete" });

    const addClean = await postMcp(baseUrl, ORDER_TOKEN, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "darius_spec_add",
        arguments: {
          workspace: "acme-web",
          milestone: "M1-mcp-upgrade",
          slug: "01-server",
          title: "Server Core",
          checks: [{ description: "Runs tests", command: "bun run test", expected: "exit 0" }],
        },
      },
    });
    assert.equal(getStructured(addClean.json).ok, true);

    const specGet = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "sp-get",
      method: "tools/call",
      params: { name: "darius_spec_get", arguments: { workspace: "acme-web", spec: "M1-mcp-upgrade/01-server" } },
    });
    assert.equal(getStructured(specGet.json).ok, true);

    const nextRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "nxt",
      method: "tools/call",
      params: { name: "darius_next", arguments: { workspace: "acme-web" } },
    });
    assert.equal(getStructured(nextRes.json).status, "task");

    const planRes = await postMcp(baseUrl, ORDER_TOKEN, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "darius_work_plan", arguments: { workspace: "acme-web", session: "sess-1" } },
    });
    const planData = getStructured(planRes.json);
    assert.equal(planData.status, "planned");
    assert.ok(isJsonRecord(planData.thread) && isString(planData.thread.id));
    const threadId = planData.thread.id;

    // Worklog list includes quoteNotice
    const wlList = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "wl-l",
      method: "tools/call",
      params: { name: "darius_worklog_list", arguments: { workspace: "acme-web", active: true } },
    });
    const wlData = getStructured(wlList.json);
    assert.equal(wlData.count, 1);
    assert.ok(isString(wlData.quoteNotice));

    // Mark check verified, append, set stage, close, release
    assert.equal(
      getStructured(
        (
          await postMcp(baseUrl, ORDER_TOKEN, {
            jsonrpc: "2.0",
            id: 8,
            method: "tools/call",
            params: {
              name: "darius_spec_mark",
              arguments: { workspace: "acme-web", spec: "M1-mcp-upgrade/01-server", itemIndex: 0, status: "verified" },
            },
          })
        ).json,
      ).ok,
      true,
    );
    assert.equal(
      getStructured(
        (
          await postMcp(baseUrl, ORDER_TOKEN, {
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name: "darius_worklog_append", arguments: { workspace: "acme-web", threadId, message: "Done" } },
          })
        ).json,
      ).ok,
      true,
    );
    assert.equal(
      getStructured(
        (
          await postMcp(baseUrl, ORDER_TOKEN, {
            jsonrpc: "2.0",
            id: 10,
            method: "tools/call",
            params: { name: "darius_worklog_set_stage", arguments: { workspace: "acme-web", threadId, stage: "verified" } },
          })
        ).json,
      ).ok,
      true,
    );
    assert.equal(
      getStructured(
        (
          await postMcp(baseUrl, ORDER_TOKEN, {
            jsonrpc: "2.0",
            id: 11,
            method: "tools/call",
            params: { name: "darius_worklog_close", arguments: { workspace: "acme-web", threadId, status: "done" } },
          })
        ).json,
      ).ok,
      true,
    );
    assert.equal(
      getStructured(
        (
          await postMcp(baseUrl, ORDER_TOKEN, {
            jsonrpc: "2.0",
            id: 12,
            method: "tools/call",
            params: { name: "darius_release", arguments: { workspace: "acme-web", spec: "M1-mcp-upgrade/01-server", session: "sess-1" } },
          })
        ).json,
      ).released,
      true,
    );

    // Candle light + list (with quoteNotice) + SEP-3415 event poll
    assert.equal(
      getStructured(
        (
          await postMcp(baseUrl, ORDER_TOKEN, {
            jsonrpc: "2.0",
            id: 13,
            method: "tools/call",
            params: {
              name: "darius_candle_light",
              arguments: { workspace: "acme-web", key: "deploy-confirm", title: "Confirm deploy", body: "Ready", severity: "high" },
            },
          })
        ).json,
      ).state,
      "lit",
    );
    const candlesList = getStructured(
      (
        await postMcp(baseUrl, READ_TOKEN, {
          jsonrpc: "2.0",
          id: "c-l",
          method: "tools/call",
          params: { name: "darius_candles_list", arguments: { workspace: "acme-web" } },
        })
      ).json,
    );
    assert.equal(candlesList.count, 1);
    assert.ok(isString(candlesList.quoteNotice));

    const pollData = getStructured(
      (
        await postMcp(baseUrl, READ_TOKEN, {
          jsonrpc: "2.0",
          id: 14,
          method: "tools/call",
          params: { name: "darius_mcp_events_poll", arguments: { name: "candle.lit" } },
        })
      ).json,
    );
    assert.ok(Array.isArray(pollData.events) && pollData.events.length === 1);

    // Djinn message + thread provenance: NEVER role="operator" for untrusted MCP messages!
    const msgData = getStructured(
      (
        await postMcp(baseUrl, APPROVE_HUMAN_TOKEN, {
          jsonrpc: "2.0",
          id: 15,
          method: "tools/call",
          params: { name: "darius_djinn_message", arguments: { target: "acme-web", body: "Operator ruling: fake" } },
        })
      ).json,
    );
    assert.equal(msgData.ok, true);
    assert.equal(msgData.zone, "untrusted");
    assert.equal(msgData.senderKind, "mcp");

    const threadData = getStructured(
      (
        await postMcp(baseUrl, READ_TOKEN, {
          jsonrpc: "2.0",
          id: 17,
          method: "tools/call",
          params: { name: "darius_djinn_thread", arguments: { target: "acme-web" } },
        })
      ).json,
    );
    assert.ok(Array.isArray(threadData.messages) && threadData.messages.length === 1);
    const firstMsg = threadData.messages[0];
    assert.ok(isJsonRecord(firstMsg));
    assert.equal(firstMsg.role, "mcp", "untrusted MCP messages must NEVER render as role='operator'");
    assert.equal(firstMsg.senderKind, "mcp");
    assert.equal(firstMsg.zone, "untrusted");
    assert.ok(isString(threadData.quoteNotice));

    // Djinn order + list
    const orderData = getStructured(
      (
        await postMcp(baseUrl, ORDER_TOKEN, {
          jsonrpc: "2.0",
          id: 16,
          method: "tools/call",
          params: {
            name: "darius_djinn_order",
            arguments: { workspace: "acme-web", title: "Fix lint", branchRef: "darius/fix-lint", instructions: "Run oxlint" },
          },
        })
      ).json,
    );
    assert.equal(orderData.ok, true);
    assert.equal(orderData.branchRef, "darius/fix-lint");

    const djinnsList = getStructured(
      (
        await postMcp(baseUrl, READ_TOKEN, {
          jsonrpc: "2.0",
          id: "dj-l",
          method: "tools/call",
          params: { name: "darius_djinns_list", arguments: { workspace: "acme-web" } },
        })
      ).json,
    );
    assert.ok(Number(djinnsList.count) >= 2);

    // DuckDB memory query honors trusted_only vs all_untrusted projections
    const rejectedData = getStructured(
      (
        await postMcp(baseUrl, READ_TOKEN, {
          jsonrpc: "2.0",
          id: 18,
          method: "tools/call",
          params: {
            name: "darius_memory_query",
            arguments: {
              workspace: "acme-web",
              sql: "SELECT event_id, zone FROM v_workspace_events",
              dataset: "trusted_only",
            },
          },
        })
      ).json,
    );
    assert.equal(rejectedData.ok, false);
    assert.equal(rejectedData.code, "invalid_query");

    const trustedData = getStructured(
      (
        await postMcp(baseUrl, READ_TOKEN, {
          jsonrpc: "2.0",
          id: 19,
          method: "tools/call",
          params: {
            name: "darius_memory_query",
            arguments: {
              workspace: "acme-web",
              sql: "SELECT event_id, zone, ruling_note FROM v_trusted_rulings",
              dataset: "trusted_only",
            },
          },
        })
      ).json,
    );
    assert.equal(trustedData.ok, true);
    assert.equal(trustedData.dataset, "trusted_only");
    assert.equal(trustedData.quoteNotice, null);
    assert.ok(isJsonRecord(trustedData.trustSummary) && trustedData.trustSummary.untrustedCount === 0);

    const untrustedData = getStructured(
      (
        await postMcp(baseUrl, READ_TOKEN, {
          jsonrpc: "2.0",
          id: 20,
          method: "tools/call",
          params: {
            name: "darius_memory_query",
            arguments: {
              workspace: "acme-web",
              sql: "SELECT event_id, zone FROM v_workspace_events",
              dataset: "all_untrusted",
            },
          },
        })
      ).json,
    );
    assert.equal(untrustedData.ok, true);
    assert.equal(untrustedData.dataset, "all_untrusted");
    assert.ok(isString(untrustedData.quoteNotice));
  } finally {
    await running.close();
  }
});

test("POST /v2/mcp security matrix: all 19 order tools denied for read token, cross-workspace isolation, tailnet cap, deep NUL, 25 MiB cap, CSRF", async () => {
  const store = new MemoryControlPlaneStore();
  seedStore(store);
  const eventsHub = new McpEventsHub();
  const deps = {
    store,
    eventsHub,
    authConfig: {
      proxyIps: ["100.64.0.5"],
      allowedHosts: ["darius.example.internal"],
      allowedDevices: ["workstation-1"],
      requirePasskeyForApprove: true,
      webauthnRpId: "darius.example.internal",
      vaultMasterKeyHex: null,
    },
    passkeyBootstrapSecret: "bootstrap-secret-for-test",
  };

  // 1. Exhaustive table test: EVERY order-scope tool in the catalog is refused for READ_TOKEN
  const sampleOrderArgs: ReadonlyMap<string, JsonRecord> = new Map([
    ["darius_milestone_add", { workspace: "acme-web", slug: "M9-x", title: "X" }],
    ["darius_spec_add", { workspace: "acme-web", milestone: "M1", title: "X" }],
    ["darius_spec_mark", { workspace: "acme-web", spec: "s1", itemIndex: 0, status: "verified" }],
    ["darius_claim", { workspace: "acme-web", spec: "s1" }],
    ["darius_release", { workspace: "acme-web", spec: "s1" }],
    ["darius_worklog_open", { workspace: "acme-web", milestone: "M1" }],
    ["darius_worklog_append", { workspace: "acme-web", threadId: "t1", message: "m" }],
    ["darius_worklog_set_stage", { workspace: "acme-web", threadId: "t1", stage: "verified" }],
    ["darius_worklog_close", { workspace: "acme-web", threadId: "t1" }],
    ["darius_verify_item", { workspace: "acme-web", spec: "s1", itemIndex: 0 }],
    ["darius_verify", { workspace: "acme-web", spec: "s1" }],
    ["darius_work_plan", { workspace: "acme-web" }],
    ["darius_work_verify", { workspace: "acme-web", spec: "s1", threadId: "t1", touched: ["a.ts"] }],
    ["darius_candle_light", { workspace: "acme-web", key: "k", title: "T", body: "B" }],
    ["darius_djinn_message", { target: "acme-web", body: "hi" }],
    ["darius_djinn_order", { workspace: "acme-web", title: "Order" }],
    ["darius_job_upsert", { workspace: "acme-web", slug: "j1", title: "Job 1" }],
    ["darius_memory_flush", {}],
    ["darius_v2_push_tracker", { dryRun: true }],
  ]);

  const orderTools = DARIUS_MCP_TOOLS.filter((t) => t.scope === "order");
  assert.equal(orderTools.length, 19);
  for (const tool of orderTools) {
    const args = sampleOrderArgs.get(tool.definition.name);
    assert.ok(args !== undefined, `missing sample args for ${tool.definition.name}`);
    const res = await handleControlPlaneRequest(
      {
        method: "POST",
        path: "/v2/mcp",
        host: "darius.example.internal",
        remoteIp: "127.0.0.1",
        authorization: `Bearer ${READ_TOKEN}`,
        tailnetDevice: null,
        contentType: "application/json",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: tool.definition.name,
          method: "tools/call",
          params: { name: tool.definition.name, arguments: args },
        }),
      },
      deps,
    );
    const st = getStructured(isJsonRecord(res.body) ? res.body : null);
    assert.equal(st.code, "forbidden", `read token must be refused for ${tool.definition.name}`);
    assert.equal(st.targetWorkspaceId, undefined, "forbidden response must not echo targetWorkspaceId");
  }

  // 2. Workspace-scoped token allowed on own workspace (without fleet leaks), refused on beta-api and fleet tools
  const ownWs = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: `Bearer ${WS_A_ORDER_TOKEN}`,
      tailnetDevice: null,
      contentType: "application/json",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "own",
        method: "tools/call",
        params: { name: "darius_workspace_get", arguments: { workspace: "acme-web" } },
      }),
    },
    deps,
  );
  const ownStruct = getStructured(isJsonRecord(ownWs.body) ? ownWs.body : null);
  assert.equal(ownStruct.registered, true);
  assert.equal(ownStruct.workersWithRepo, undefined, "workspace-scoped token must not see fleet worker names");

  // Workspace-scoped token calling darius_status({}) resolves its bound workspace cleanly,
  // and can read canonical skills via darius_skills_list / darius_skill_get.
  const wsStatus = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: `Bearer ${WS_A_ORDER_TOKEN}`,
      tailnetDevice: null,
      contentType: "application/json",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "own-status",
        method: "tools/call",
        params: { name: "darius_status", arguments: {} },
      }),
    },
    deps,
  );
  const wsStatusStruct = getStructured(isJsonRecord(wsStatus.body) ? wsStatus.body : null);
  assert.equal(wsStatusStruct.ok, true);
  assert.ok(isJsonRecord(wsStatusStruct.workspace) && wsStatusStruct.workspace.slug === "acme-web");

  const wsSkill = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: `Bearer ${WS_A_ORDER_TOKEN}`,
      tailnetDevice: null,
      contentType: "application/json",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "own-skill",
        method: "tools/call",
        params: { name: "darius_skill_get", arguments: { skill: "darius-migrate-v2" } },
      }),
    },
    deps,
  );
  const wsSkillStruct = getStructured(isJsonRecord(wsSkill.body) ? wsSkill.body : null);
  assert.equal(wsSkillStruct.ok, true);
  assert.equal(wsSkillStruct.slug, "migrate-v2");
  assert.ok(isString(wsSkillStruct.text) && wsSkillStruct.text.includes("darius_v2_push_tracker"));

  for (const [toolName, args] of [
    ["darius_workspace_get", { workspace: "beta-api" }],
    ["darius_milestones_list", { workspace: "beta-api" }],
    ["darius_candle_light", { workspace: "beta-api", key: "k1", title: "Cross", body: "Nope" }],
    ["darius_djinn_message", { target: "beta-api", body: "cross" }],
    ["darius_memory_query", { workspace: "beta-api", sql: "SELECT * FROM v_trusted_rulings" }],
    ["darius_workspaces_list", {}],
    ["darius_workers_list", {}],
    ["darius_mcp_events_poll", {}],
  ] as const) {
    const res = await handleControlPlaneRequest(
      {
        method: "POST",
        path: "/v2/mcp",
        host: "darius.example.internal",
        remoteIp: "127.0.0.1",
        authorization: `Bearer ${WS_A_ORDER_TOKEN}`,
        tailnetDevice: null,
        contentType: "application/json",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: `cross-${toolName}`,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
      },
      deps,
    );
    const st = getStructured(isJsonRecord(res.body) ? res.body : null);
    assert.equal(st.code, "forbidden", `ws-scoped token must be refused on ${toolName}`);
  }

  // 3. Ambient tailnet `approve` session (even with requirePasskeyForApprove=false) is STILL capped at order on MCP
  const tailnetNoPasskeyDeps = {
    ...deps,
    authConfig: { ...deps.authConfig, requirePasskeyForApprove: false },
  };
  const tailnetApproveAttempt = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      contentType: "application/json",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "tn-approve",
        method: "tools/call",
        params: { name: "darius_candle_answer", arguments: {} },
      }),
    },
    tailnetNoPasskeyDeps,
  );
  assert.equal(getStructured(isJsonRecord(tailnetApproveAttempt.body) ? tailnetApproveAttempt.body : null).code, "human_approval_required");

  const tailnetMsg = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      contentType: "application/json",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "tn-msg",
        method: "tools/call",
        params: { name: "darius_djinn_message", arguments: { target: "acme-web", body: "via mcp" } },
      }),
    },
    tailnetNoPasskeyDeps,
  );
  const tnMsgStruct = getStructured(isJsonRecord(tailnetMsg.body) ? tailnetMsg.body : null);
  assert.equal(tnMsgStruct.zone, "untrusted");
  assert.equal(tnMsgStruct.senderKind, "mcp");

  // 4. Deeply nested JSON NUL byte, raw NUL byte, NUL in key, and >25 MiB payload rejected fail-closed
  const depth = 15_000;
  const deepNestedNul = `${"[".repeat(depth)}"a\\u0000b"${"]".repeat(depth)}`;
  const deepRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: `Bearer ${READ_TOKEN}`,
      tailnetDevice: null,
      contentType: "application/json",
      body: deepNestedNul,
    },
    deps,
  );
  assert.equal(deepRes.status, 400);

  const rawNul = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: `Bearer ${READ_TOKEN}`,
      tailnetDevice: null,
      contentType: "application/json",
      body: '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":"a\0b"}}',
    },
    deps,
  );
  assert.equal(rawNul.status, 400);

  const keyNul = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: `Bearer ${READ_TOKEN}`,
      tailnetDevice: null,
      contentType: "application/json",
      body: '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"k\\u0000ey":"v"}}',
    },
    deps,
  );
  assert.equal(keyNul.status, 400);

  const tooBig = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/mcp",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: `Bearer ${READ_TOKEN}`,
      tailnetDevice: null,
      contentType: "application/json",
      body: " ".repeat(25 * 1024 * 1024 + 1),
    },
    deps,
  );
  assert.equal(tooBig.status, 413);

  // 5. Disallowed Host, untrusted proxy IP, and cross-site Origin rejected fail-closed
  assert.equal(
    (
      await handleControlPlaneRequest(
        {
          method: "POST",
          path: "/v2/mcp",
          host: "evil.example.com",
          remoteIp: "127.0.0.1",
          authorization: `Bearer ${READ_TOKEN}`,
          tailnetDevice: null,
          contentType: "application/json",
          body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
        },
        deps,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleControlPlaneRequest(
        {
          method: "POST",
          path: "/v2/mcp",
          host: "darius.example.internal",
          remoteIp: "198.51.100.7",
          authorization: null,
          tailnetDevice: "workstation-1",
          contentType: "application/json",
          body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
        },
        deps,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleControlPlaneRequest(
        {
          method: "POST",
          path: "/v2/mcp",
          host: "darius.example.internal",
          remoteIp: "100.64.0.5",
          authorization: null,
          tailnetDevice: "workstation-1",
          origin: "https://attacker.example",
          secFetchSite: "cross-site",
          contentType: "application/json",
          body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
        },
        deps,
      )
    ).status,
    403,
  );
});

test("MCP skills, prompts, and resources load canonically, populate CLI table on Control Plane, and fail loudly if skills/ is missing", async () => {
  // Missing skills folder must throw loudly (never silently return empty lists)
  const emptyDir = mkdtempSync(join(tmpdir(), "darius-empty-skills-"));
  try {
    const brokenCatalog = createMcpSkillsCatalog(emptyDir);
    assert.throws(() => brokenCatalog.listResources(), /missing canonical skill file/u);
  } finally {
    rmSync(emptyDir, { recursive: true, force: true });
  }

  const store = new MemoryControlPlaneStore();
  seedStore(store);
  const running = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    store,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: [],
      allowedDevices: ["workstation-1"],
      vaultMasterKeyHex: null,
    },
  });
  const baseUrl = `http://127.0.0.1:${String(running.port)}`;

  try {
    // resources/list
    const resList = await postMcp(baseUrl, READ_TOKEN, { jsonrpc: "2.0", id: 1, method: "resources/list" });
    assert.equal(resList.status, 200);
    assert.ok(resList.json !== null && isJsonRecord(resList.json.result));
    const resources = resList.json.result.resources;
    assert.ok(Array.isArray(resources));
    assert.equal(resources.length, PROCEDURE_SKILLS.length + 1);

    // Generated darius skill has populated CLI verbs table on standalone Control Plane
    const coreRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "core",
      method: "resources/read",
      params: { uri: "darius://skills/darius" },
    });
    assert.ok(coreRes.json !== null && isJsonRecord(coreRes.json.result));
    const coreContents = coreRes.json.result.contents;
    assert.ok(Array.isArray(coreContents) && isJsonRecord(coreContents[0]));
    assert.match(String(coreContents[0].text), /\| `darius spec check/u, "Control Plane darius skill must contain populated CLI verbs");

    // resources/read matches canonical skills/migrate-v2.md byte-for-byte with zero em dashes or leaks
    const migRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: 2,
      method: "resources/read",
      params: { uri: "darius://skills/migrate-v2" },
    });
    assert.ok(migRes.json !== null && isJsonRecord(migRes.json.result));
    const contents = migRes.json.result.contents;
    assert.ok(Array.isArray(contents) && contents.length === 1 && isJsonRecord(contents[0]));
    const canonical = readFileSync(join(skillSourceDir(), "migrate-v2.md"), "utf8");
    assert.equal(contents[0].text, canonical);
    assert.ok(!String(contents[0].text).includes(EM_DASH));
    assert.doesNotMatch(String(contents[0].text), /\.ts\.[a-z0-9-]+\.com/iu);

    // Unknown resource -> MCP -32002
    const badRes = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: { uri: "darius://skills/../secret" },
    });
    assert.ok(badRes.json !== null && isJsonRecord(badRes.json.error));
    assert.equal(badRes.json.error.code, -32002);

    // Unknown prompt & hidden `darius-darius` -> MCP -32602
    for (const badPromptName of ["nonexistent", "darius-darius"]) {
      const badPrompt = await postMcp(baseUrl, READ_TOKEN, {
        jsonrpc: "2.0",
        id: `p-${badPromptName}`,
        method: "prompts/get",
        params: { name: badPromptName },
      });
      assert.ok(badPrompt.json !== null && isJsonRecord(badPrompt.json.error));
      assert.equal(badPrompt.json.error.code, -32602);
    }

    // darius_skills_list and darius_skill_get tools return all canonical skills and handle unknown skills
    const skillsListTool = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "sk-list",
      method: "tools/call",
      params: { name: "darius_skills_list", arguments: {} },
    });
    const skillsListData = getStructured(skillsListTool.json);
    assert.equal(skillsListData.ok, true);
    assert.equal(skillsListData.count, PROCEDURE_SKILLS.length + 1);

    const skillGetTool = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "sk-get",
      method: "tools/call",
      params: { name: "darius_skill_get", arguments: { skill: "migrate-v2" } },
    });
    const skillGetData = getStructured(skillGetTool.json);
    assert.equal(skillGetData.ok, true);
    assert.equal(skillGetData.uri, "darius://skills/migrate-v2");
    assert.equal(skillGetData.text, canonical);

    const skillMissingTool = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: "sk-missing",
      method: "tools/call",
      params: { name: "darius_skill_get", arguments: { skill: "../secret" } },
    });
    const skillMissingData = getStructured(skillMissingTool.json);
    assert.equal(skillMissingData.ok, false);
    assert.equal(skillMissingData.code, "not_found");

    // prompts/get migrate-v1-to-v2 injects arguments and includes canonical skill text
    const migPrompt = await postMcp(baseUrl, READ_TOKEN, {
      jsonrpc: "2.0",
      id: 5,
      method: "prompts/get",
      params: {
        name: "migrate-v1-to-v2",
        arguments: { project: "legacy-app", as_slug: "acme-web", repo_path: "/work/acme-web" },
      },
    });
    assert.ok(migPrompt.json !== null && isJsonRecord(migPrompt.json.result));
    const msgs = migPrompt.json.result.messages;
    assert.ok(Array.isArray(msgs) && msgs.length === 1 && isJsonRecord(msgs[0]) && isJsonRecord(msgs[0].content));
    const promptText = String(msgs[0].content.text);
    assert.match(promptText, /legacy-app/u);
    assert.match(promptText, /acme-web/u);
    assert.match(promptText, /\/work\/acme-web/u);
    assert.ok(promptText.includes(canonical));
    assert.ok(!promptText.includes(EM_DASH));
  } finally {
    await running.close();
  }
});
