/**
 * Asking the agent's socket whether it serves (0.149.0): the wire's `hello`, then the snapshot's pane count,
 * over the socket with a 2 s limit. `darius collie status` asks async; `darius doctor` runs in an exit hook
 * and asks synchronously, by running a few lines of the same runtime. Neither imports the SDK: the wire is
 * plain HTTP with JSON, so a probe works against any build of the agent.
 */

import { spawnSync } from "node:child_process";
import { request } from "node:http";

import { isRecord, parseJson, textOf } from "./json.ts";

/** The limit for the whole probe, in milliseconds. */
export const PROBE_LIMIT_MS = 2_000;
/** The path the wire's routes start with. */
const WIRE = "/session/v1";
/** The wire version darius asks with. */
const WIRE_HEADER = "1";

export type Probe =
  | { served: true; hostName: string; ready: boolean; panes: number | null; asks?: boolean; send?: boolean }
  | { served: false; why: string };

/** What a socket error says in words. */
const ERROR_WORDS = new Map([
  ["ENOENT", "no socket there"],
  ["ECONNREFUSED", "nothing listens on the socket"],
]);

/** One GET over the socket: the body, or why there is none. */
function get(socket: string, path: string, headers: Record<string, string>, limitMs: number): Promise<{ status: number; body: string } | { why: string }> {
  return new Promise((resolve) => {
    const req = request({ socketPath: socket, path, method: "GET", headers, timeout: limitMs }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        if (body.length < 4_000_000) body += chunk;
      });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    req.on("timeout", () => {
      req.destroy();
      resolve({ why: `no answer in ${String(limitMs / 1000)} s` });
    });
    req.on("error", (cause: NodeJS.ErrnoException) => resolve({ why: ERROR_WORDS.get(cause.code ?? "") ?? cause.message }));
    req.end();
  });
}

/** Asks the socket for `hello` and the snapshot. Never throws. */
export async function probeSocket(socket: string, limitMs: number = PROBE_LIMIT_MS): Promise<Probe> {
  const hello = await get(socket, `${WIRE}/hello`, {}, limitMs);
  if ("why" in hello) return { served: false, why: hello.why };
  const body = parseJson(hello.body);
  if (hello.status !== 200 || !isRecord(body) || body.service !== "collie-durable") return { served: false, why: `the socket did not answer as a durable agent (HTTP ${String(hello.status)})` };
  const host = (isRecord(body.host) ? textOf(body.host.name) : undefined) ?? "?";
  const ready = body.ready === true;
  // The caps the agent declared: `asks` is true only when question cards are active (0.152.0).
  const asks = isRecord(body.caps) && body.caps.asks === true;
  // `send` is true only when orders are active (0.155.0).
  const send = isRecord(body.caps) && body.caps.send === true;
  if (!ready) return { served: true, hostName: host, ready, panes: null, asks, send };
  const snapshot = await get(socket, `${WIRE}/snapshot`, { "x-collie-session": WIRE_HEADER }, limitMs);
  const shown = "why" in snapshot ? undefined : parseJson(snapshot.body);
  const panes = isRecord(shown) && Array.isArray(shown.panes) ? shown.panes.length : null;
  return { served: true, hostName: host, ready, panes, asks, send };
}

/** The probe as a few lines of JavaScript that run on node and on bun, for the synchronous callers. */
const PROBE_SCRIPT = String.raw`
const http = require("node:http");
const socket = process.env.DARIUS_PROBE_SOCKET;
const limit = Number(process.env.DARIUS_PROBE_LIMIT_MS);
const out = (value) => { process.stdout.write(JSON.stringify(value)); process.exit(0); };
const req = http.request({ socketPath: socket, path: "/session/v1/hello", method: "GET", timeout: limit }, (res) => {
  let body = "";
  res.setEncoding("utf8");
  res.on("data", (chunk) => { body += chunk; });
  res.on("end", () => {
    let parsed = null;
    try { parsed = JSON.parse(body); } catch {}
    if (res.statusCode !== 200 || !parsed || parsed.service !== "collie-durable") return out({ served: false, why: "the socket did not answer as a durable agent (HTTP " + res.statusCode + ")" });
    out({ served: true, hostName: parsed.host && parsed.host.name ? String(parsed.host.name) : "?", ready: parsed.ready === true, panes: null });
  });
});
req.on("timeout", () => { req.destroy(); out({ served: false, why: "no answer in " + limit / 1000 + " s" }); });
req.on("error", (e) => out({ served: false, why: e.code === "ENOENT" ? "no socket there" : e.code === "ECONNREFUSED" ? "nothing listens on the socket" : e.message }));
req.end();
`;

/** The same hello probe without an event loop, for `darius doctor`. Never throws. */
export function probeSocketSync(socket: string, limitMs: number = PROBE_LIMIT_MS): Probe {
  const ran = spawnSync(process.execPath, ["-e", PROBE_SCRIPT], {
    env: { PATH: process.env.PATH ?? "", DARIUS_PROBE_SOCKET: socket, DARIUS_PROBE_LIMIT_MS: String(limitMs) },
    encoding: "utf8",
    timeout: limitMs + 3_000,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 64 * 1024,
  });
  if (ran.error !== undefined) return { served: false, why: `cannot ask the socket: ${ran.error.message}` };
  const parsed = parseJson(ran.stdout);
  if (!isRecord(parsed)) return { served: false, why: "cannot ask the socket: no answer from the probe" };
  const hostName = textOf(parsed.hostName);
  if (parsed.served === true && hostName !== undefined) return { served: true, hostName, ready: parsed.ready === true, panes: null };
  return { served: false, why: textOf(parsed.why) ?? "the socket does not answer" };
}
