import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { isString } from "../src/v2/contracts/json.ts";
import { evaluateProxyRequest, startCapabilityProxy } from "../src/v2/worker/capability-proxy.ts";

function isAddressInfo(addr: string | AddressInfo | null): addr is AddressInfo {
  return addr !== null && typeof addr !== "string";
}

test("evaluateProxyRequest enforces allowlist, untrusted-input write block, and SSRF protection", () => {
  const rules = [{ domain: "api.example.com", methods: ["GET", "POST"] as const, keyLabel: "api-key" }];

  assert.equal(
    evaluateProxyRequest({
      targetUrl: "https://api.example.com/v1/items",
      method: "GET",
      readsUntrustedExternal: false,
      proxyRules: rules,
    }).allowed,
    true,
  );

  // Untrusted external input job cannot POST even if rule allows POST.
  assert.equal(
    evaluateProxyRequest({
      targetUrl: "https://api.example.com/v1/items",
      method: "POST",
      readsUntrustedExternal: true,
      proxyRules: rules,
    }).allowed,
    false,
  );

  // Disallowed host refused.
  assert.equal(
    evaluateProxyRequest({
      targetUrl: "https://evil.example.org/steal",
      method: "GET",
      readsUntrustedExternal: false,
      proxyRules: rules,
    }).allowed,
    false,
  );

  // Cloud metadata and loopback SSRF refused by default.
  assert.equal(
    evaluateProxyRequest({
      targetUrl: "http://169.254.169.254/latest/meta-data/",
      method: "GET",
      readsUntrustedExternal: false,
      proxyRules: [{ domain: "169.254.169.254", methods: ["GET"] }],
    }).allowed,
    false,
  );
  assert.equal(
    evaluateProxyRequest({
      targetUrl: "http://127.0.0.1:4747/v2/keys",
      method: "GET",
      readsUntrustedExternal: false,
      proxyRules: [{ domain: "127.0.0.1", methods: ["GET"] }],
    }).allowed,
    false,
  );
});

test("startCapabilityProxy forwards allowed requests and injects scoped auth headers outside the sandbox", async () => {
  let seenAuth = "";
  const upstream = createServer((req, res) => {
    seenAuth = isString(req.headers.authorization) ? req.headers.authorization : "";
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const addr = upstream.address();
  const upPort = isAddressInfo(addr) ? addr.port : 0;

  const proxy = await startCapabilityProxy({
    listenHost: "127.0.0.1",
    listenPort: 0,
    readsUntrustedExternal: false,
    allowLoopbackForTest: true,
    proxyRules: [{ domain: "127.0.0.1", methods: ["GET"], keyLabel: "demo-svc" }],
    resolveAuthHeaders: (label) =>
      label === "demo-svc" ? [{ name: "authorization", value: "Bearer injected-outside-sandbox" }] : [],
  });

  try {
    const okRes = await fetch(`http://127.0.0.1:${String(proxy.port)}/`, {
      method: "GET",
      headers: { "x-darius-target": `http://127.0.0.1:${String(upPort)}/data` },
    });
    assert.equal(okRes.status, 200);
    assert.equal(seenAuth, "Bearer injected-outside-sandbox");

    const deniedRes = await fetch(`http://127.0.0.1:${String(proxy.port)}/`, {
      method: "POST",
      headers: { "x-darius-target": `http://127.0.0.1:${String(upPort)}/data` },
      body: "blocked",
    });
    assert.equal(deniedRes.status, 403);
    assert.equal(proxy.stats().allowedCount, 1);
    assert.equal(proxy.stats().deniedCount, 1);
  } finally {
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
