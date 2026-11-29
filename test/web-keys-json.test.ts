/**
 * `GET /api/keys.json` over a real listen (0.146.0): it passes the same Host check and identity
 * check as a page, so a caller a page refuses gets nothing here either. The proxy rule is the
 * lever: with a proxy on 127.0.0.1, a request without a device header, or with a device that is
 * not listed, is refused for the page and for the keys JSON alike. The body checks (no key
 * material) are in test/web-keys.test.ts. Every key here is a placeholder.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { freePort } from "./helpers/free-port.ts";
import { untilListening } from "./helpers/listening.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-web-keys-json-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");
process.env.DARIUS_TAILSCALE = join(SANDBOX, "no-tailscale");
process.env.DARIUS_WEB_PROXY = "127.0.0.1";
process.env.DARIUS_WEB_PROXY_DEVICES = "phone";
delete process.env.DARIUS_WEB_BIND;
delete process.env.DARIUS_WEB_ALLOW;
delete process.env.DARIUS_WEB_URL;
delete process.env.DARIUS_RUN;
test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

const { parseArgs } = await import("../src/cli/args.ts");
const { serveCommand } = await import("../src/cli/serve.ts");

const PORT = await freePort();

interface Answer {
  status: number;
  type: string;
  body: string;
}

function call(method: string, path: string, headers: Record<string, string>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: PORT, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("serve: /api/keys.json has the access rule of a page: the Host check and the identity check come first, and only a read is answered", async () => {
  const log = console.log;
  const error = console.error;
  console.log = () => undefined;
  console.error = () => undefined;
  try {
    const serving = serveCommand.run(parseArgs(["--port", String(PORT), "--bind", "127.0.0.1"]));
    await untilListening(PORT);
    const device = { host: "127.0.0.1", "x-tailnet-device": "phone" };
    for (const path of ["/api/keys.json", "/all"]) {
      const none = await call("GET", path, { host: "127.0.0.1" });
      assert.equal(none.status, 403, `${path}: a proxy request with no device is refused`);
      const unlisted = await call("GET", path, { host: "127.0.0.1", "x-tailnet-device": "laptop" });
      assert.equal(unlisted.status, 403, `${path}: a device that is not listed is refused`);
      const rebound = await call("GET", path, { ...device, host: "evil.example" });
      assert.equal(rebound.status, 421, `${path}: another Host name is refused`);
    }
    const allowed = await call("GET", "/api/keys.json", device);
    assert.equal(allowed.status, 200);
    assert.match(allowed.type, /^application\/json/u);
    assert.deepEqual(Object.keys(JSON.parse(allowed.body)).toSorted(), ["host", "keys", "needs", "otherMachines", "unreadable"]);
    assert.equal((await call("GET", "/all", device)).status, 200, "the same device reads a page");
    assert.equal((await call("POST", "/api/keys.json", device)).status, 405, "a write to the read address is refused");
    process.emit("SIGTERM");
    assert.equal(await serving, 0);
  } finally {
    process.emit("SIGTERM");
    console.log = log;
    console.error = error;
  }
});
