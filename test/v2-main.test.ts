import assert from "node:assert/strict";
import { test } from "node:test";

import { authenticateRequest, normalizeRemoteIp, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { stripOuterTransaction } from "../src/v2/control-plane/db.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { parseControlPlaneEnv } from "../src/v2/main.ts";

test("normalizeRemoteIp and authenticateRequest accept IPv4-mapped IPv6 proxy peers and case-insensitive devices", () => {
  assert.equal(normalizeRemoteIp("::ffff:100.64.0.5"), "100.64.0.5");
  assert.equal(normalizeRemoteIp("100.64.0.5"), "100.64.0.5");

  const store = new MemoryControlPlaneStore();
  const cfg: AuthConfig = {
    proxyIps: ["100.64.0.5"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["Laptop-1"],
    vaultMasterKeyHex: null,
  };

  const okRes = authenticateRequest(
    {
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "laptop-1",
    },
    cfg,
    store,
  );
  assert.equal(okRes.ok, true);

  const badProxy = authenticateRequest(
    {
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.9.9",
      authorization: null,
      tailnetDevice: "laptop-1",
    },
    cfg,
    store,
  );
  assert.equal(badProxy.ok, false);
});

test("parseControlPlaneEnv fails closed in production and validates port and vault key", () => {
  assert.throws(
    () => parseControlPlaneEnv({ NODE_ENV: "production", PORT: "4747" }),
    /PROXY_IPS is required in production/u,
  );

  assert.throws(
    () =>
      parseControlPlaneEnv({
        NODE_ENV: "production",
        PORT: "4747",
        PROXY_IPS: "100.64.0.5",
        ALLOWED_HOSTS: "darius.example.internal",
        ALLOWED_DEVICES: "phone-1",
        VAULT_MASTER_KEY_HEX: "not-hex",
      }),
    /64 hex characters/u,
  );

  const parsed = parseControlPlaneEnv({
    NODE_ENV: "production",
    PORT: "4747",
    PROXY_IPS: "100.64.0.5, 100.64.0.1",
    ALLOWED_HOSTS: "darius.example.internal",
    ALLOWED_DEVICES: "laptop-1,phone-1",
  });
  assert.equal(parsed.port, 4747);
  assert.deepEqual(parsed.authConfig.proxyIps, ["100.64.0.5", "100.64.0.1"]);
  assert.deepEqual(parsed.authConfig.allowedDevices, ["laptop-1", "phone-1"]);
});

test("stripOuterTransaction removes BEGIN/COMMIT wrapper cleanly and GET / redirects authenticated users to /v2/ui", async () => {
  const cleaned = stripOuterTransaction("-- header\nBEGIN;\nCREATE TABLE foo (id TEXT);\nCOMMIT;\n");
  assert.equal(cleaned, "CREATE TABLE foo (id TEXT);");

  const store = new MemoryControlPlaneStore();
  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.5"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["phone-1"],
    vaultMasterKeyHex: null,
  };
  const res = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    { store, authConfig, eventsHub: new McpEventsHub() },
  );
  assert.equal(res.status, 302);
  assert.ok(res.headers?.some((h) => h.name === "location" && h.value === "/v2/ui"));
});
