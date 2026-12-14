/**
 * Zero-dependency RFC 6455 WebSocket client for thin darius v2 Machine Workers.
 * Works identically under Node 22+ and Bun over ws:// (local/tailnet) and wss://.
 */

import { randomBytes } from "node:crypto";
import { connect as connectTcp, type Socket } from "node:net";
import { connect as connectTls } from "node:tls";

export interface WorkerWsClient {
  send(text: string): void;
  close(): void;
}

export interface WorkerWsHandlers {
  readonly authToken?: string | null;
  readonly onOpen?: () => void;
  readonly onMessage: (text: string) => void;
  readonly onClose?: () => void;
  readonly onError?: (error: Error) => void;
}

function encodeClientMaskedTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const mask = randomBytes(4);
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(6);
    header[0] = 0x81;
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len < 65_536) {
    header = Buffer.allocUnsafe(8);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.allocUnsafe(14);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    mask.copy(header, 10);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
  }
  return Buffer.concat([header, masked]);
}

/** Open an outbound RFC 6455 WebSocket connection to the Control Plane `/v2/ws/worker`. */
export function connectWorkerWebSocket(urlString: string, handlers: WorkerWsHandlers): Promise<WorkerWsClient> {
  const parsed = new URL(urlString);
  const isSecure = parsed.protocol === "wss:";
  const port = parsed.port.length > 0 ? Number(parsed.port) : isSecure ? 443 : 80;
  const host = parsed.hostname;
  const path = `${parsed.pathname}${parsed.search}`;

  return new Promise<WorkerWsClient>((resolve, reject) => {
    const socket: Socket = isSecure
      ? connectTls({ host, port, servername: host })
      : connectTcp({ host, port });

    const key = randomBytes(16).toString("base64");
    let upgraded = false;
    let settled = false;
    let buf = Buffer.alloc(0);

    const client: WorkerWsClient = {
      send(text: string): void {
        if (!socket.destroyed) socket.write(encodeClientMaskedTextFrame(text));
      },
      close(): void {
        if (!socket.destroyed) {
          // Send masked RFC 6455 Close frame so proxies propagate disconnect immediately.
          socket.write(Buffer.from([0x88, 0x80, 0x00, 0x00, 0x00, 0x00]));
          socket.end();
        }
      },
    };

    const drainFrames = (): void => {
      while (buf.length >= 2) {
        const b0 = buf[0] ?? 0;
        const b1 = buf[1] ?? 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (buf.length < 4) return;
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buf.length < 10) return;
          payloadLen = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }

        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + payloadLen) return;
        const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
        const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + payloadLen));
        buf = buf.subarray(offset + maskLen + payloadLen);

        if (maskKey !== null) {
          for (let i = 0; i < payload.length; i += 1) {
            payload[i] = (payload[i] ?? 0) ^ (maskKey[i % 4] ?? 0);
          }
        }

        if (opcode === 0x8) {
          socket.end();
          return;
        }
        if (opcode === 0x9) {
          // Ping -> masked Pong (RFC 6455 client frame)
          socket.write(Buffer.from([0x8a, 0x80, 0x00, 0x00, 0x00, 0x00]));
          continue;
        }
        if (opcode === 0x1) {
          handlers.onMessage(payload.toString("utf8"));
        }
      }
    };

    const onConnect = (): void => {
      const defaultPort = isSecure ? 443 : 80;
      const hostHeader = port === defaultPort ? host : `${host}:${String(port)}`;
      const lines = [
        `GET ${path} HTTP/1.1`,
        `Host: ${hostHeader}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${key}`,
        "Sec-WebSocket-Version: 13",
      ];
      if (handlers.authToken !== undefined && handlers.authToken !== null && handlers.authToken.length > 0) {
        lines.push(`Authorization: Bearer ${handlers.authToken}`);
      }
      lines.push("", "");
      socket.write(lines.join("\r\n"));
    };

    socket.on(isSecure ? "secureConnect" : "connect", onConnect);

    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const headerEnd = buf.indexOf("\r\n\r\n");
        if (headerEnd === -1) return;
        const headerText = buf.subarray(0, headerEnd).toString("utf8");
        buf = buf.subarray(headerEnd + 4);
        if (!headerText.startsWith("HTTP/1.1 101")) {
          if (!settled) {
            settled = true;
            reject(new Error(`WebSocket upgrade failed: ${headerText.split("\r\n")[0] ?? "unknown"}`));
          }
          socket.destroy();
          return;
        }
        upgraded = true;
        if (!settled) {
          settled = true;
          resolve(client);
          handlers.onOpen?.();
        }
      }
      drainFrames();
    });

    socket.on("error", (cause) => {
      if (!settled) {
        settled = true;
        reject(cause);
      } else {
        handlers.onError?.(cause);
      }
    });

    socket.on("close", () => {
      handlers.onClose?.();
    });
  });
}
