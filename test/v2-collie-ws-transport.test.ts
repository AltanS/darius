import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import { test } from "node:test";

import { isJsonRecord, isString, parseJsonRecord, type JsonRecord } from "../src/v2/contracts/json.ts";
import { createCollieWireV2Client } from "../src/v2/collie/schema-client.ts";
import {
  canonicalCollieAuthChallengeBytes,
  COLLIE_AUTH_CHALLENGE_DOMAIN,
  createCollieWsRpcTransport,
  parseCollieDeviceKeyJson,
  parseCollieSchemaDocument,
  resolveCollieEndpoints,
  signCollieAuthChallenge,
} from "../src/v2/collie/ws-transport.ts";
import { parseControlPlaneEnv } from "../src/v2/main.ts";

interface TestDeviceKeyFixture {
  readonly rawJson: string;
  readonly publicKeyPem: string;
  readonly publicB64: string;
}

interface SeenRpcRecord {
  readonly op: string;
  readonly params: JsonRecord;
}

function makeTestDeviceKeyJson(deviceId: string = "dev_darius_hub_test"): TestDeviceKeyFixture {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
  const spki = publicKey.export({ format: "der", type: "spki" });
  const rawSeed = pkcs8.subarray(pkcs8.length - 32);
  const rawPub = spki.subarray(spki.length - 32);
  const publicB64 = rawPub.toString("base64");
  const rawJson = JSON.stringify({
    version: 1,
    algorithm: "ed25519",
    device_id: deviceId,
    secret_b64: rawSeed.toString("base64"),
    public_b64: publicB64,
  });
  return {
    rawJson,
    publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString(),
    publicB64,
  };
}

test("Collie device key bundle parsing, canonical challenge bytes, and Ed25519 verification", () => {
  const { rawJson, publicKeyPem } = makeTestDeviceKeyJson("dev_hub_01");
  const fromRaw = parseCollieDeviceKeyJson(rawJson);
  assert.equal(fromRaw.deviceId, "dev_hub_01");

  const b64Wrapped = Buffer.from(rawJson, "utf8").toString("base64");
  const fromB64 = parseCollieDeviceKeyJson(b64Wrapped);
  assert.deepEqual(fromB64, fromRaw);

  const ts = 1_798_560_000_123;
  const nonce = "nonce-abc-123";
  const challenge = canonicalCollieAuthChallengeBytes(fromRaw.deviceId, ts, nonce);
  assert.equal(
    challenge.subarray(0, COLLIE_AUTH_CHALLENGE_DOMAIN.length).toString("utf8"),
    COLLIE_AUTH_CHALLENGE_DOMAIN,
  );
  const sigB64 = signCollieAuthChallenge(fromRaw, ts, nonce);
  const sigBuf = Buffer.from(sigB64, "base64");
  assert.equal(sigBuf.length, 64);

  const pubObj = createPublicKey(publicKeyPem);
  assert.equal(cryptoVerify(null, challenge, pubObj, sigBuf), true);

  assert.throws(() => parseCollieDeviceKeyJson(""), /empty/iu);
  assert.throws(() => parseCollieDeviceKeyJson('{"version":2,"algorithm":"ed25519"}'), /version=1/iu);
  assert.throws(
    () =>
      resolveCollieEndpoints("https://user:pass@collie-v2.ts.sprqvntrs.com"),
    /credentials/iu,
  );
  assert.deepEqual(resolveCollieEndpoints("https://collie-v2.ts.sprqvntrs.com/"), {
    wsUrl: "wss://collie-v2.ts.sprqvntrs.com/v2/ws",
    httpBaseUrl: "https://collie-v2.ts.sprqvntrs.com",
  });
});

test("Collie WS transport authenticates over live /v2/ws, translates ops, answers pings, and reconnects", async () => {
  const { rawJson, publicKeyPem } = makeTestDeviceKeyJson("dev_darius_ws_e2e");
  const bundle = parseCollieDeviceKeyJson(rawJson);
  const pubObj = createPublicKey(publicKeyPem);

  const seenRpcs: SeenRpcRecord[] = [];
  let pongsReceived = 0;
  let connectionsOpened = 0;
  let dropAfterFirstRun = true;

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === "/v2/schema") {
        return Response.json({
          "$schema": "https://json-schema.org/draft/2020-12/schema",
          "x-protocol-version": 2,
          "$defs": {
            "runners.list": { required: [] },
            "session.run": { required: ["command"] },
            "tree.publish": { required: ["screen_id", "title", "tree"] },
            "warrant.verify": { required: ["warrant_id"] },
          },
        });
      }
      if (url.pathname === "/v2/ws") {
        const ok = srv.upgrade(req);
        if (ok) return undefined;
        return new Response("upgrade failed", { status: 400 });
      }
      return new Response("not found", { status: 404 });
    },
    websocket: {
      open(ws) {
        connectionsOpened += 1;
        ws.send(
          JSON.stringify({
            type: "hello",
            protocol_version: 2,
            client_name: "collie-daemon-test",
            client_version: "2.0.0-alpha.1",
            capabilities: ["rpc.v2"],
          }),
        );
      },
      message(ws, raw) {
        const text = isString(raw) ? raw : Buffer.from(raw).toString("utf8");
        const parsedMsg = parseJsonRecord(text);
        if (!parsedMsg.ok) return;
        const msg = parsedMsg.value;
        if (msg.type === "hello") return;
        if (msg.type === "pong") {
          pongsReceived += 1;
          return;
        }
        if (msg.type === "auth") {
          const deviceId = String(msg.device_id ?? "");
          const tsMs = Number(msg.timestamp_ms ?? 0);
          const nonce = String(msg.nonce ?? "");
          const sigB64 = String(msg.signature_b64 ?? "");
          const challenge = canonicalCollieAuthChallengeBytes(deviceId, tsMs, nonce);
          const verified = cryptoVerify(null, challenge, pubObj, Buffer.from(sigB64, "base64"));
          ws.send(
            JSON.stringify({
              type: "rpc_response",
              id: "auth",
              ok: verified,
              result: verified ? { authenticated: true, principal: `dev:${deviceId}`, scope: "control" } : undefined,
              error: verified ? undefined : { code: "unauthorized", message: "bad sig" },
            }),
          );
          if (verified) {
            ws.send(JSON.stringify({ type: "ping", ts_ms: 42_000 }));
          }
          return;
        }
        if (msg.type === "rpc_request") {
          const id = String(msg.id ?? "");
          const op = String(msg.op ?? "");
          const params: JsonRecord = isJsonRecord(msg.params) ? msg.params : {};
          seenRpcs.push({ op, params });

          if (op === "runners.list") {
            ws.send(
              JSON.stringify({
                type: "rpc_response",
                id,
                ok: true,
                result: {
                  runners: [
                    {
                      id: "claude",
                      roles: ["worker"],
                      transport: "acp",
                      auth_mode: "subscription_sdk",
                      bucket: "claude",
                      sandbox: "bwrap_egress",
                      limits: { per_hour: 12 },
                      health: { state: "ready" },
                      online: true,
                    },
                    {
                      id: "codex",
                      roles: ["worker"],
                      transport: "acp",
                      auth_mode: "subscription_sdk",
                      bucket: "openai",
                      sandbox: "bwrap_net_none",
                      limits: { per_hour: 6 },
                      health: { state: "needs_login", host: "minibuch", login_cmd: "codex login" },
                      online: true,
                    },
                  ],
                },
              }),
            );
            return;
          }

          if (op === "session.run") {
            ws.send(
              JSON.stringify({
                type: "rpc_response",
                id,
                ok: true,
                result: {
                  session: { id: "minibuch-v2/acp:s_live001", state: "running" },
                  sandbox: "bwrap_egress",
                  sandbox_active: true,
                },
              }),
            );
            if (dropAfterFirstRun) {
              dropAfterFirstRun = false;
              setTimeout(() => ws.close(1012, "simulated restart"), 15);
            }
            return;
          }

          if (op === "tree.publish") {
            ws.send(
              JSON.stringify({
                type: "rpc_response",
                id,
                ok: true,
                result: { ok: true, screen_id: params.screen_id, rev: 7 },
              }),
            );
            return;
          }

          if (op === "warrant.verify") {
            ws.send(
              JSON.stringify({
                type: "rpc_response",
                id,
                ok: true,
                result: {
                  valid: true,
                  warrant: {
                    ops: ["dispatch"],
                    expires_at_ms: 1_800_000_000_000,
                  },
                },
              }),
            );
            return;
          }
        }
      },
    },
  });

  const transport = createCollieWsRpcTransport({
    baseUrl: `http://127.0.0.1:${String(server.port)}`,
    deviceKey: bundle,
    machineId: "minibuch-v2",
  });
  const client = createCollieWireV2Client({
    dispatchWarrant: "w_dispatch_default",
    dispatchWarrantsByProject: {
      prj_fcdcf200fa78d5b9: "w_dispatch_klaracase",
    },
    candlePushWarrant: "w_candle_live_1",
    transport,
  });

  try {
    const schema = await client.fetchSchema();
    assert.equal(schema.version, 2);
    assert.ok(schema.ops.some((o) => o.op === "tree.publish"));

    const listed = await client.runnersList();
    assert.equal(listed.ok, true);
    assert.equal(listed.runners.length, 2);
    assert.equal(listed.runners[0]?.runnerId, "claude");
    assert.equal(listed.runners[0]?.sandboxMode, "bwrap_egress");
    assert.equal(listed.runners[0]?.bucketPerHour, 12);
    assert.equal(listed.runners[1]?.status, "needs_login");
    assert.equal(listed.runners[1]?.loginCommand, "codex login");

    const runRes = await client.sessionRun({
      projectId: "prj_fcdcf200fa78d5b9",
      orderId: "ord_123",
      runnerId: "claude",
      cause: "cron_job",
      originPrincipal: "darius-hub",
      sandboxMode: "bwrap_egress",
      prompt: "Check dated values",
    });
    assert.equal(runRes.ok, true);
    assert.equal(runRes.sessionId, "minibuch-v2/acp:s_live001");
    assert.equal(runRes.status, "running");

    // Wait briefly so the simulated restart closes socket #1, then verify automatic reconnect.
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(transport.isConnected(), false);

    const treeRes = await client.treePublish({
      screenId: "tree/jobs",
      title: "Scheduled Jobs",
      projectId: "prj_2f856d4877db42f2",
      tree: { kind: "card", id: "crd_1", kids: [{ kind: "para", id: "p_1", text: "ok" }] },
    });
    assert.equal(treeRes.ok, true);
    assert.equal(treeRes.publishedRef, "tree/jobs");
    assert.equal(treeRes.rev, 7);
    assert.equal(connectionsOpened, 2);
    assert.ok(pongsReceived >= 1);

    const verifyRes = await client.warrantVerify({ warrant: "w_dispatch_live_1" });
    assert.equal(verifyRes.valid, true);
    assert.deepEqual(verifyRes.scopes, ["dispatch"]);

    const runRpc = seenRpcs.find((r) => r.op === "session.run");
    assert.equal(runRpc?.params.warrant_id, "w_dispatch_klaracase");
    const treeRpc = seenRpcs.find((r) => r.op === "tree.publish");
    assert.equal(treeRpc?.params.warrant_id, "w_candle_live_1");
  } finally {
    transport.close();
    server.stop(true);
  }
});

test("parseControlPlaneEnv parses and fail-closes COLLIE_* dispatch env variables", () => {
  const { rawJson } = makeTestDeviceKeyJson("dev_env_test");

  // Unconfigured COLLIE_BASE_URL leaves collieDispatch unset.
  const withoutCollie = parseControlPlaneEnv({ NODE_ENV: "development" });
  assert.equal(withoutCollie.collieDispatch, undefined);

  // Fail closed if dispatch warrant missing.
  assert.throws(
    () =>
      parseControlPlaneEnv({
        NODE_ENV: "development",
        COLLIE_BASE_URL: "https://collie-v2.ts.sprqvntrs.com",
        COLLIE_DEVICE_KEY_JSON: rawJson,
      }),
    /COLLIE_DISPATCH_WARRANT/iu,
  );

  // Fail closed if neither Ed25519 key nor bearer token provided.
  assert.throws(
    () =>
      parseControlPlaneEnv({
        NODE_ENV: "development",
        COLLIE_BASE_URL: "https://collie-v2.ts.sprqvntrs.com",
        COLLIE_DISPATCH_WARRANT: "w_disp_1",
      }),
    /COLLIE_DEVICE_KEY_JSON or COLLIE_AUTH_TOKEN/iu,
  );

  // Valid Ed25519 config with separate narrow candle warrant.
  const valid = parseControlPlaneEnv({
    NODE_ENV: "development",
    COLLIE_BASE_URL: "https://collie-v2.ts.sprqvntrs.com",
    COLLIE_DISPATCH_WARRANT: "w_disp_1",
    COLLIE_CANDLE_WARRANT: "w_candle_1",
    COLLIE_DEVICE_KEY_JSON: Buffer.from(rawJson, "utf8").toString("base64"),
    COLLIE_HUB_PROJECT_ID: "prj_2f856d4877db42f2",
  });
  assert.equal(valid.collieDispatch?.baseUrl, "https://collie-v2.ts.sprqvntrs.com");
  assert.equal(valid.collieDispatch?.deviceKey?.deviceId, "dev_env_test");
  assert.equal(valid.collieDispatch?.candlePushWarrant, "w_candle_1");
  assert.equal(valid.collieDispatch?.hubProjectId, "prj_2f856d4877db42f2");

  // parseCollieSchemaDocument handles legacy { version, ops } as well as live $defs.
  const legacy = parseCollieSchemaDocument({ version: 2, ops: [{ op: "runners.list", requiredParams: [] }] });
  assert.equal(legacy.ops.length, 1);
});
