import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  connectCollieUnixSocket,
  encodeWireFrame,
  MAX_WIRE_FRAME_BYTES,
  WireFrameDecoder,
  type CollieFormAskAnswer,
} from "../src/v2/collie/wire-client.ts";
import { candleToFormAsk, type DjinnOperatorMessage } from "../src/v2/contracts/collie-wire.ts";
import { isString, parseJsonRecord } from "../src/v2/contracts/json.ts";

test("WireFrameDecoder handles 1-byte chunks, coalesced JSON + TermFrames, and rejects oversized lengths", () => {
  const f1 = encodeWireFrame("json", JSON.stringify({ type: "Hello", v: 2 }));
  const f2 = encodeWireFrame("term", Buffer.from("hello-term", "utf8"));
  const combined = Buffer.concat([f1, f2]);

  // Feed 1 byte at a time to verify partial-read safety.
  const decoder = new WireFrameDecoder();
  const decoded: { kind: string; text: string }[] = [];
  for (let i = 0; i < combined.length; i += 1) {
    const out = decoder.push(combined.subarray(i, i + 1));
    for (const frame of out) {
      decoded.push({ kind: frame.kind, text: frame.payload.toString("utf8") });
    }
  }
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0]?.kind, "json");
  assert.equal(decoded[0]?.text, JSON.stringify({ type: "Hello", v: 2 }));
  assert.equal(decoded[1]?.kind, "term");
  assert.equal(decoded[1]?.text, "hello-term");

  // Oversized frame header must throw.
  const badHeader = Buffer.alloc(5);
  badHeader.writeUInt32BE(MAX_WIRE_FRAME_BYTES + 1, 0);
  badHeader[4] = 0x01;
  assert.throws(() => new WireFrameDecoder().push(badHeader), /invalid Wire v2 frame length/u);
});

test("CollieWireClient completes Unix socket Hello/Auth handshake, registers Djinn, emits FormAsk, and receives steering + Hill answers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-v2-collie-sock-"));
  const sockPath = join(dir, "collie.sock");
  const serverReceived: string[] = [];
  let serverSocket: Socket | null = null;

    const registerReceived = Promise.withResolvers<void>();
    const formAskReceived = Promise.withResolvers<void>();

    const server = createServer((socket) => {
      serverSocket = socket;
      const decoder = new WireFrameDecoder();
      socket.on("data", (chunk: Buffer) => {
        for (const frame of decoder.push(chunk)) {
          if (frame.kind !== "json") continue;
          const text = frame.payload.toString("utf8");
          serverReceived.push(text);
          if (text.includes('"type":"DjinnRegister"')) registerReceived.resolve();
          if (text.includes('"kind":"FormAsk"')) formAskReceived.resolve();
          const parsed = parseJsonRecord(text);
          if (parsed.ok && isString(parsed.value.type) && parsed.value.type === "Auth") {
            socket.write(encodeWireFrame("json", JSON.stringify({ type: "AuthOk", server: "mock-collie-v2" })));
          }
        }
      });
    });

  try {
    await new Promise<void>((resolve) => {
      server.listen(sockPath, resolve);
    });

    const client = await connectCollieUnixSocket(sockPath, "darius-main", "session-tok");
    const hello = await client.handshake();
    assert.equal(hello.ok, true);
    assert.equal(hello.protocolVersion, 2);
    assert.equal(hello.serverInfo, "mock-collie-v2");

    // Register Djinn with emoji avatar and emit a Candle FormAsk card.
    client.registerDjinn({
      requestId: "req_1",
      canonicalId: "darius-main/djinn:dj_master",
      workspaceSlug: "alpha",
      role: "master",
      title: "Alpha Master",
      status: "idle",
      avatar: { kind: "emoji", value: "A" },
      accent: "violet",
      badge: "master",
    });

    const ask = candleToFormAsk({
      candleId: "cnd_1",
      workspaceSlug: "alpha",
      key: "vigil:api",
      title: "API latency high",
      body: "p99 exceeded 800ms",
      severity: "high",
      owningDjinnId: "dj_master",
      options: [],
    });
    client.emitItem("darius-main/djinn:dj_master", { kind: "FormAsk", ask });

    // Listen for inbound steering + Hill FormAsk answer from Collie server.
    const steerWait = Promise.withResolvers<DjinnOperatorMessage>();
    const answerWait = Promise.withResolvers<CollieFormAskAnswer>();
    client.onOperatorMessage((msg) => steerWait.resolve(msg));
    client.onFormAskAnswer((ans) => answerWait.resolve(ans));

    // Wait briefly for server socket to be captured and write inbound frames.
    assert.ok(serverSocket !== null);
    const activeSock: Socket = serverSocket;
    activeSock.write(
      encodeWireFrame(
        "json",
        JSON.stringify({
          type: "OperatorMessage",
          requestId: "op_1",
          canonicalId: "darius-main/djinn:dj_master",
          operatorDevice: "phone-1",
          body: "Check database pool first.",
          sentAt: "2026-12-14T18:00:00Z",
        }),
      ),
    );
    activeSock.write(
      encodeWireFrame(
        "json",
        JSON.stringify({
          type: "FormAskAnswer",
          askId: "candle:cnd_1",
          canonicalId: "darius-main/djinn:dj_master",
          operatorDevice: "phone-1",
          optionId: "answer",
          note: "Bump pool size to 32.",
          answeredAt: "2026-12-14T18:01:00Z",
        }),
      ),
    );

    const steer = await steerWait.promise;
    assert.equal(steer.body, "Check database pool first.");
    assert.equal(steer.operatorDevice, "phone-1");

    const answer = await answerWait.promise;
    assert.equal(answer.askId, "candle:cnd_1");
    assert.equal(answer.note, "Bump pool size to 32.");

    await registerReceived.promise;
    await formAskReceived.promise;
    assert.ok(serverReceived.some((msg) => msg.includes('"type":"DjinnRegister"')));
    assert.ok(serverReceived.some((msg) => msg.includes('"kind":"FormAsk"')));

    client.close();
  } finally {
    const sockToClose: Socket | null = serverSocket;
    if (sockToClose !== null && !sockToClose.destroyed) sockToClose.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
