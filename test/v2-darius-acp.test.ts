import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, it } from "node:test";

import type { JsonValue } from "../src/core/model.ts";
import {
  ACP_PROTOCOL_VERSION,
  createStoreAcpBayBackend,
  DariusAcpServer,
  type AcpBayBackend,
} from "../src/v2/collie/darius-acp.ts";
import { isFiniteNumber, isJsonRecord, type JsonRecord } from "../src/v2/contracts/json.ts";
import { MemoryControlPlaneStore, type ControlPlaneStore } from "../src/v2/control-plane/store.ts";

const VALID_PROJECT_ID = "prj_fedcba9876543210";
const BIN_DARIUS = resolve(process.cwd(), "bin/darius");

function seedBoundWorkspace(store: ControlPlaneStore, verifiedBy: string | null = "operator:alice"): string {
  const wsId = "ws_acp_demo";
  store.upsertWorkspace({
    id: wsId,
    slug: "acp-demo",
    displayName: "ACP Demo",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 10,
    monthlyBudgetUsd: 50,
    createdAt: "2026-12-30T00:00:00.000Z",
  });
  store.upsertProjectBinding({
    workspaceId: wsId,
    projectId: VALID_PROJECT_ID,
    boundAt: "2026-12-30T00:00:00.000Z",
    verifiedBy,
  });
  return wsId;
}

function parseJsonLines(lines: readonly string[]): readonly JsonRecord[] {
  const parsed: JsonRecord[] = [];
  for (const line of lines) {
    const val: JsonValue = JSON.parse(line);
    if (isJsonRecord(val)) parsed.push(val);
  }
  return parsed;
}

function findRpcById(messages: readonly JsonRecord[], id: number | string): JsonRecord | undefined {
  return messages.find((m) => m.id === id);
}

function collectSessionUpdates(messages: readonly JsonRecord[]): readonly JsonRecord[] {
  return messages.filter((m) => m.method === "session/update");
}

function extractEventSeqs(updates: readonly JsonRecord[]): readonly number[] {
  const seqs: number[] = [];
  for (const u of updates) {
    if (isJsonRecord(u.params) && isFiniteNumber(u.params.event_seq)) {
      seqs.push(u.params.event_seq);
    }
  }
  return seqs;
}

describe("Plug 1: Stateless `darius acp --project <project_id>`", () => {
  it("fails closed on invalid project_id format, missing binding, or unverified project_bindings", async () => {
    const store = new MemoryControlPlaneStore();
    const backend = createStoreAcpBayBackend({ store });

    // Invalid project_id format.
    const badFormat = new DariusAcpServer({
      projectId: "not-a-collie-id",
      backend,
      emitLine: () => undefined,
    });
    const r1 = await badFormat.preflight();
    assert.equal(r1.ok, false);

    // Missing project_bindings row.
    const unbound = new DariusAcpServer({
      projectId: VALID_PROJECT_ID,
      backend,
      emitLine: () => undefined,
    });
    const r2 = await unbound.preflight();
    assert.equal(r2.ok, false);

    // Unverified binding (verified_by IS NULL).
    seedBoundWorkspace(store, null);
    const lines: string[] = [];
    const unverified = new DariusAcpServer({
      projectId: VALID_PROJECT_ID,
      backend,
      emitLine: (l) => lines.push(l),
    });
    const r3 = await unverified.preflight();
    assert.equal(r3.ok, false);

    await unverified.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    const msgs = parseJsonLines(lines);
    const errResp = findRpcById(msgs, 1);
    assert.ok(errResp !== undefined && isJsonRecord(errResp.error));
    assert.equal(errResp.error.code, -32001);
  });

  it("handles initialize, disables ephemeral elicitation/create, streams monotonic event_seq, and replays 3:00 AM background wakes across two machines with zero duplicates", async () => {
    const store = new MemoryControlPlaneStore();
    const wsId = seedBoundWorkspace(store);
    const backend = createStoreAcpBayBackend({
      store,
      onPrompt: async ({ prompt }) => `Djinn reply to: ${prompt}`,
    });

    const linesA: string[] = [];
    const clientA = new DariusAcpServer({
      projectId: VALID_PROJECT_ID,
      backend,
      emitLine: (l) => linesA.push(l),
    });

    // 1. initialize
    await clientA.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    // 2. ephemeral elicitation/create MUST be refused
    await clientA.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "elicitation/create", params: { message: "approve?" } }));
    // 3. session/new rejects mismatched projectId
    await clientA.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "session/new", params: { projectId: "prj_0000000000000000" } }));
    // 4. session/new succeeds
    await clientA.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 4, method: "session/new", params: { projectId: VALID_PROJECT_ID } }));
    // 5. session/prompt streams monotonic event_seq
    await clientA.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 5, method: "session/prompt", params: { prompt: "Status report" } }));

    const msgsA = parseJsonLines(linesA);
    const initResp = findRpcById(msgsA, 1);
    assert.ok(initResp !== undefined && isJsonRecord(initResp.result));
    assert.equal(initResp.result.protocolVersion, ACP_PROTOCOL_VERSION);
    assert.equal(initResp.result.workspaceId, wsId);
    assert.ok(isJsonRecord(initResp.result.capabilities));
    assert.equal(initResp.result.capabilities.elicitation, false);
    assert.equal(initResp.result.capabilities.durableApprovalTransport, "collie_wire_v2_hill");

    const elicitResp = findRpcById(msgsA, 2);
    assert.ok(elicitResp !== undefined && isJsonRecord(elicitResp.error));
    assert.equal(elicitResp.error.code, -32601);

    const mismatchResp = findRpcById(msgsA, 3);
    assert.ok(mismatchResp !== undefined && isJsonRecord(mismatchResp.error));
    assert.equal(mismatchResp.error.code, -32602);

    const promptResp = findRpcById(msgsA, 5);
    assert.ok(promptResp !== undefined && isJsonRecord(promptResp.result));
    assert.equal(promptResp.result.stopReason, "end_turn");
    assert.equal(promptResp.result.reply, "Djinn reply to: Status report");
    const seqAfterPrompt = isFiniteNumber(promptResp.result.lastEventSeq) ? promptResp.result.lastEventSeq : 0;
    assert.ok(seqAfterPrompt >= 2);

    // Simulate a proactive 3:00 AM background wake persisted on Bay while clients are asleep.
    store.appendEvent({
      workspaceId: wsId,
      djinnId: null,
      runId: null,
      kind: "djinn.reply",
      zone: "untrusted",
      trustLabel: "untrusted_internal",
      originTrust: "internal_tool",
      parentEventIds: [],
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { body: "03:00 AM background vigil found 1 broken link." },
      createdAt: "2026-12-31T03:00:00.000Z",
    });
    store.appendEvent({
      workspaceId: wsId,
      djinnId: null,
      runId: null,
      kind: "candle.lit",
      zone: "untrusted",
      trustLabel: "untrusted_internal",
      originTrust: "internal_tool",
      parentEventIds: [],
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { body: "Lit Candle: approve redirect fix." },
      createdAt: "2026-12-31T03:00:05.000Z",
    });

    // Machine A calls session/load(after_seq) TWICE -> replays 2 events once, 0 duplicates on second call!
    await clientA.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 6, method: "session/load", params: { after_seq: seqAfterPrompt } }),
    );
    await clientA.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 7, method: "session/load", params: { after_seq: seqAfterPrompt } }),
    );

    const msgsA2 = parseJsonLines(linesA);
    const load1 = findRpcById(msgsA2, 6);
    const load2 = findRpcById(msgsA2, 7);
    assert.ok(load1 !== undefined && isJsonRecord(load1.result));
    assert.ok(load2 !== undefined && isJsonRecord(load2.result));
    assert.equal(load1.result.replayedCount, 2);
    assert.equal(load2.result.replayedCount, 0);

    const seqsA = extractEventSeqs(collectSessionUpdates(msgsA2));
    assert.equal(seqsA.length, 4);
    for (let i = 1; i < seqsA.length; i += 1) {
      assert.ok((seqsA[i] ?? 0) > (seqsA[i - 1] ?? 0), "event_seq must be strictly monotonic");
    }

    // Machine B attaches fresh with after_seq=0 and sees the exact same 4 deduplicated monotonic events!
    const linesB: string[] = [];
    const clientB = new DariusAcpServer({
      projectId: VALID_PROJECT_ID,
      backend,
      emitLine: (l) => linesB.push(l),
    });
    await clientB.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    await clientB.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "session/load", params: { after_seq: 0 } }));
    const seqsB = extractEventSeqs(collectSessionUpdates(parseJsonLines(linesB)));
    assert.deepEqual(seqsB, seqsA);
  });

  it("finishes open prompts with stopReason=cancelled on session/cancel and Bay disconnect, keeps stdio alive, and reconnects with bounded backoff", async () => {
    const store = new MemoryControlPlaneStore();
    seedBoundWorkspace(store);

    let pingCalls = 0;
    const sleepDelays: number[] = [];
    let releasePrompt: (() => void) | null = null;

    const baseBackend = createStoreAcpBayBackend({
      store,
      onPrompt: ({ prompt, signal }) =>
        new Promise<string>((resolvePrompt, rejectPrompt) => {
          if (prompt === "hang-for-cancel" || prompt === "hang-for-disconnect") {
            signal.addEventListener("abort", () => {
              rejectPrompt(new Error("aborted"));
            });
            releasePrompt = () => resolvePrompt("late");
            return;
          }
          resolvePrompt(`Recovered reply: ${prompt}`);
        }),
    });

    const backend: AcpBayBackend = {
      ...baseBackend,
      async ping(): Promise<boolean> {
        pingCalls += 1;
        return pingCalls >= 3;
      },
    };

    const lines: string[] = [];
    const server = new DariusAcpServer({
      projectId: VALID_PROJECT_ID,
      backend,
      emitLine: (l) => lines.push(l),
      backoff: { initialDelayMs: 50, maxDelayMs: 150, maxAttempts: 5 },
      sleepFn: async (ms: number) => {
        sleepDelays.push(ms);
      },
    });

    await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));

    // 1. Explicit session/cancel during in-flight prompt.
    const cancelPromptP = server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 10, method: "session/prompt", params: { prompt: "hang-for-cancel" } }),
    );
    await new Promise((r) => setTimeout(r, 10));
    await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 11, method: "session/cancel", params: {} }));
    await cancelPromptP;

    const cancelResp = findRpcById(parseJsonLines(lines), 10);
    assert.ok(cancelResp !== undefined && isJsonRecord(cancelResp.result));
    assert.equal(cancelResp.result.stopReason, "cancelled");
    assert.equal(cancelResp.result.reason, "client_cancelled");

    // 2. Bay disconnect mid-prompt -> finishes open prompt with stopReason=cancelled, reconnects via bounded backoff!
    const disconnectPromptP = server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 20, method: "session/prompt", params: { prompt: "hang-for-disconnect" } }),
    );
    await new Promise((r) => setTimeout(r, 10));
    const reconnected = await server.handleBayDisconnect("bay_tcp_reset");
    await disconnectPromptP;

    assert.equal(reconnected, true);
    assert.equal(server.isConnected, true);
    assert.equal(server.reconnectAttemptCount, 3);
    assert.deepEqual(sleepDelays, [50, 100, 150]);

    const discResp = findRpcById(parseJsonLines(lines), 20);
    assert.ok(discResp !== undefined && isJsonRecord(discResp.result));
    assert.equal(discResp.result.stopReason, "cancelled");
    assert.equal(discResp.result.reason, "bay_tcp_reset");

    // 3. Stdio server is still alive and serves subsequent prompts after reconnect.
    await server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", id: 21, method: "session/prompt", params: { prompt: "after-reconnect" } }),
    );
    const afterResp = findRpcById(parseJsonLines(lines), 21);
    assert.ok(afterResp !== undefined && isJsonRecord(afterResp.result));
    assert.equal(afterResp.result.stopReason, "end_turn");
    assert.equal(afterResp.result.reply, "Recovered reply: after-reconnect");
    assert.ok(releasePrompt !== null);
  });

  it("exposes `darius acp --help` cleanly and exits 2 on missing or invalid --project", () => {
    const helpRes = spawnSync(BIN_DARIUS, ["acp", "--help"], { encoding: "utf8" });
    assert.equal(helpRes.status, 0);
    assert.ok(helpRes.stdout.includes("darius acp --project"));

    const missingRes = spawnSync(BIN_DARIUS, ["acp"], { encoding: "utf8" });
    assert.equal(missingRes.status, 2);

    const invalidRes = spawnSync(BIN_DARIUS, ["acp", "--project", "invalid-id"], { encoding: "utf8" });
    assert.equal(invalidRes.status, 2);
  });
});
