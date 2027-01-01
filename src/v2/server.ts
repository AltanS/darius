/**
 * Standalone darius v2 Control Plane server combining:
 * - Scoped HTTP, Dashboard, Key Vault, and SEP-3415 MCP Events (`http.ts`)
 * - Outbound Worker WebSocket hub on `/v2/ws/worker` (`worker-hub.ts`, RFC 6455)
 * - Periodic due-job scheduler ticks and stale-worker pruning.
 *
 * Zero runtime dependencies; runs identically on Node 22+ and Bun.
 */

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

import { registerCommands } from "../cli/commands.ts";
import { listCommands } from "../cli/registry.ts";
import { isString } from "./contracts/json.ts";
import { authenticateRequest, type AuthConfig } from "./control-plane/auth.ts";
import type { CollieJobDispatcher } from "./control-plane/collie-dispatcher.ts";
import { MasterDjinnRunner, type DjinnProviderFactoryInput } from "./control-plane/djinn-runner.ts";
import { createControlPlaneNodeHandler } from "./control-plane/http.ts";
import type { PiModelProvider } from "./worker/pi-runtime.ts";
import { McpEventsHub } from "./control-plane/mcp-events-hub.ts";
import { ProviderModelCatalogCache } from "./control-plane/model-catalog.ts";
import { expireStaleApprovals, tickDueJobs } from "./control-plane/scheduler.ts";
import { MemoryControlPlaneStore, type ControlPlaneStore } from "./control-plane/store.ts";
import type { PasskeyVerifier } from "./control-plane/webauthn.ts";
import { WorkerHub, type WorkerSocket, type WorkerSocketAuth } from "./control-plane/worker-hub.ts";
import {
  createEventSinkController,
  createS3EventSinkTarget,
  type EventSinkController,
  type S3EventSinkConfig,
} from "./memory/event-sink.ts";
import type { DuckDbSqlBackend } from "./memory/duckdb-memory.ts";
import { createHybridMemoryBackend } from "./memory/hybrid-backend.ts";

const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_BUFFER_BYTES = 32 * 1024 * 1024;

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  if (len < 126) {
    const out = Buffer.allocUnsafe(2 + len);
    out[0] = 0x81;
    out[1] = len;
    payload.copy(out, 2);
    return out;
  }
  if (len < 65_536) {
    const out = Buffer.allocUnsafe(4 + len);
    out[0] = 0x81;
    out[1] = 126;
    out.writeUInt16BE(len, 2);
    payload.copy(out, 4);
    return out;
  }
  const out = Buffer.allocUnsafe(10 + len);
  out[0] = 0x81;
  out[1] = 127;
  out.writeBigUInt64BE(BigInt(len), 2);
  payload.copy(out, 10);
  return out;
}

function attachRfc6455Socket(rawSocket: Duplex, hub: WorkerHub, socketAuth?: WorkerSocketAuth | null): void {
  const workerSocket: WorkerSocket = {
    send(text: string): void {
      if (!rawSocket.destroyed) rawSocket.write(encodeWsTextFrame(text));
    },
    close(): void {
      if (!rawSocket.destroyed) rawSocket.end();
    },
  };
  if (socketAuth !== undefined && socketAuth !== null) {
    hub.bindSocketAuth(workerSocket, socketAuth);
  }

  let buffer = Buffer.alloc(0);
  rawSocket.on("data", (chunk: Buffer) => {
    if (buffer.length + chunk.length > MAX_WS_BUFFER_BYTES) {
      hub.handleDisconnect(workerSocket);
      rawSocket.destroy();
      return;
    }
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const b0 = buffer[0] ?? 0;
      const b1 = buffer[1] ?? 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        payloadLen = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;
      const maskKey = masked ? buffer.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(buffer.subarray(offset + maskLen, offset + maskLen + payloadLen));
      buffer = buffer.subarray(offset + maskLen + payloadLen);

      if (maskKey !== null) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] = (payload[i] ?? 0) ^ (maskKey[i % 4] ?? 0);
        }
      }

      if (opcode === 0x8) {
        hub.handleDisconnect(workerSocket);
        rawSocket.end();
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        rawSocket.write(Buffer.from([0x8a, 0x00]));
        continue;
      }
      if (opcode === 0x1) {
        hub.handleMessage(workerSocket, payload.toString("utf8"));
      }
    }
  });

  rawSocket.on("close", () => hub.handleDisconnect(workerSocket));
  rawSocket.on("error", () => hub.handleDisconnect(workerSocket));
}

export interface StartControlPlaneOptions {
  readonly host: string;
  readonly port: number;
  readonly store?: ControlPlaneStore;
  readonly authConfig: AuthConfig;
  readonly requireWorkerAuth?: boolean;
  readonly tickIntervalMs?: number;
  readonly providerFactory?: (input: DjinnProviderFactoryInput) => PiModelProvider;
  readonly passkeyVerifier?: PasskeyVerifier;
  readonly passkeyBootstrapSecret?: string | null;
  readonly bayWriteFetchFn?: typeof fetch;
  readonly bayWriteAllowedDomains?: readonly string[];
  readonly eventSinkConfig?: S3EventSinkConfig | null;
  readonly eventSinkController?: EventSinkController | null;
  readonly coldArchiveDir?: string | null;
  readonly memoryBackend?: DuckDbSqlBackend;
  readonly collieDispatcher?: CollieJobDispatcher | null;
}

export interface RunningControlPlane {
  readonly server: Server;
  readonly port: number;
  readonly store: ControlPlaneStore;
  readonly eventsHub: McpEventsHub;
  readonly workerHub: WorkerHub;
  readonly djinnRunner: MasterDjinnRunner;
  readonly eventSink: EventSinkController | null;
  close(): Promise<void>;
}

function isAddressInfo(addr: string | AddressInfo | null): addr is AddressInfo {
  return addr !== null && typeof addr !== "string";
}

/** Start the darius v2 Control Plane HTTP + Worker WebSocket server. */
export async function startControlPlaneServer(opts: StartControlPlaneOptions): Promise<RunningControlPlane> {
  if (listCommands().length === 0) registerCommands();
  const store = opts.store ?? new MemoryControlPlaneStore();
  const eventsHub = new McpEventsHub();
  const workerHub = new WorkerHub(store, eventsHub);
  const modelCatalog = new ProviderModelCatalogCache();
  workerHub.pruneStaleWorkers(Date.now(), 0);
  expireStaleApprovals(store, new Date().toISOString(), (resolved) => {
    workerHub.notifyApprovalResolved(resolved);
  });

  let eventSink: EventSinkController | null = opts.eventSinkController ?? null;
  if (eventSink === null && opts.eventSinkConfig !== undefined && opts.eventSinkConfig !== null) {
    const s3Cfg = opts.eventSinkConfig;
    eventSink = createEventSinkController({
      store,
      target: createS3EventSinkTarget(s3Cfg),
      bucket: s3Cfg.bucket,
      region: s3Cfg.region,
      endpoint: s3Cfg.endpoint,
      prefix: s3Cfg.prefix,
      flushIntervalMs: s3Cfg.flushIntervalMs,
    });
  }

  const memoryBackend =
    opts.memoryBackend ??
    createHybridMemoryBackend({
      store,
      coldArchiveDir: opts.coldArchiveDir ?? null,
      s3Config:
        opts.coldArchiveDir !== undefined && opts.coldArchiveDir !== null
          ? (opts.eventSinkConfig ?? null)
          : null,
    });

  const djinnRunner = new MasterDjinnRunner({
    store,
    authConfig: opts.authConfig,
    eventsHub,
    memoryBackend,
    providerFactory: opts.providerFactory,
    onTaskDjinnSpawned: (_task, run) => {
      workerHub.dispatchRun(run);
    },
  });

  const handler = createControlPlaneNodeHandler({
    store,
    authConfig: opts.authConfig,
    eventsHub,
    memoryBackend,
    modelCatalog,
    enableModelPrefetch: true,
    providerFactory: opts.providerFactory,
    onDjinnMessage: (msg) => {
      const forwarded = workerHub.deliverMailboxToRunningDjinn(msg);
      if (!forwarded && djinnRunner.canRun()) {
        const djinn = store.getDjinn(msg.djinnId);
        if (djinn !== null && djinn.role === "master") {
          void djinnRunner.wakeMasterDjinn(djinn.id);
        }
      }
    },
    onTaskDjinnSpawned: (_task, run) => {
      workerHub.dispatchRun(run);
    },
    onApprovalResolved: (resolved) => {
      workerHub.notifyApprovalResolved(resolved);
    },
    onRunTaintSealed: (sealed) => {
      workerHub.sendTaintSealed(sealed);
    },
    onThawRun: (thaw) => {
      workerHub.thawRun(thaw);
    },
    passkeyVerifier: opts.passkeyVerifier,
    passkeyBootstrapSecret: opts.passkeyBootstrapSecret,
    bayWriteFetchFn: opts.bayWriteFetchFn,
    bayWriteAllowedDomains: opts.bayWriteAllowedDomains,
    eventSink,
  });

  const server = createServer(handler);
  const upgradedSockets = new Set<Duplex>();

  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    const path = (req.url ?? "/").split("?")[0];
    const wsKey = isString(req.headers["sec-websocket-key"]) ? req.headers["sec-websocket-key"] : null;
    if (path !== "/v2/ws/worker" || wsKey === null) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const rawSecFetchSite = req.headers["sec-fetch-site"];
    const isCrossSiteFetch =
      (isString(rawSecFetchSite) && rawSecFetchSite.trim().toLowerCase() === "cross-site") ||
      (Array.isArray(rawSecFetchSite) &&
        rawSecFetchSite.some((value) => value.trim().toLowerCase() === "cross-site"));
    if (req.headers.origin !== undefined || isCrossSiteFetch) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    let socketAuth: WorkerSocketAuth | null = null;
    if (opts.requireWorkerAuth === true) {
      const remoteIp = req.socket.remoteAddress ?? "";
      const host = isString(req.headers.host) ? req.headers.host : null;
      const authorization = isString(req.headers.authorization) ? req.headers.authorization : null;
      const rawDev = req.headers["x-tailnet-device"];
      const tailnetDevice = isString(rawDev) ? rawDev : null;
      const auth = authenticateRequest({ host, remoteIp, authorization, tailnetDevice }, opts.authConfig, store);
      if (!auth.ok || (auth.principal.scope !== "order" && auth.principal.scope !== "approve")) {
        const statusLine = !auth.ok && auth.status === 401 ? "401 Unauthorized" : "403 Forbidden";
        socket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }
      const boundDevice = auth.principal.actorId.startsWith("device:")
        ? auth.principal.actorId.slice("device:".length)
        : null;
      socketAuth = {
        boundDevice,
        actorId: auth.principal.actorId,
        allowedWorkspaceId: auth.principal.workspaceId,
      };
    }
    const accept = createHash("sha1").update(`${wsKey}${WS_MAGIC_GUID}`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    upgradedSockets.add(socket);
    socket.on("close", () => upgradedSockets.delete(socket));
    attachRfc6455Socket(socket, workerHub, socketAuth);
  });

  const collieDispatcher = opts.collieDispatcher ?? null;
  const tickTimer = setInterval(() => {
    expireStaleApprovals(store, new Date().toISOString(), (resolved) => {
      workerHub.notifyApprovalResolved(resolved);
    });
    tickDueJobs(store);
    if (collieDispatcher !== null) {
      void collieDispatcher.tickDueJobs().catch((cause) => {
        console.error(
          JSON.stringify({
            event: "darius.v2.collie_tick_error",
            error: cause instanceof Error ? cause.message : String(cause),
          }),
        );
      });
    }
    workerHub.dispatchQueuedRuns();
    workerHub.pruneStaleWorkers();
  }, opts.tickIntervalMs ?? 15_000);
  tickTimer.unref();

  let flushTimer: ReturnType<typeof setInterval> | null = null;
  if (eventSink !== null) {
    const activeSink = eventSink;
    const intervalMs = opts.eventSinkConfig?.flushIntervalMs ?? activeSink.status().flushIntervalMs ?? 300_000;
    if (intervalMs > 0) {
      flushTimer = setInterval(() => {
        void activeSink.flush().catch((cause) => {
          console.error(
            JSON.stringify({
              event: "darius.v2.event_sink_flush_error",
              error: cause instanceof Error ? cause.message : String(cause),
            }),
          );
        });
      }, intervalMs);
      flushTimer.unref();
    }
  }

  await new Promise<void>((resolve) => {
    server.listen(opts.port, opts.host, resolve);
  });

  const addr = server.address();
  const boundPort = isAddressInfo(addr) ? addr.port : opts.port;

  return {
    server,
    port: boundPort,
    store,
    eventsHub,
    workerHub,
    djinnRunner,
    eventSink,
    async close(): Promise<void> {
      clearInterval(tickTimer);
      if (flushTimer !== null) clearInterval(flushTimer);
      const closing = new Promise<void>((resolve, reject) => {
        server.close((error) => (error === undefined ? resolve() : reject(error)));
      });
      for (const sock of upgradedSockets) sock.destroy();
      upgradedSockets.clear();
      server.closeAllConnections();
      await closing;
    },
  };
}
