/**
 * Collie v2 Wire v2 binary-framed client for darius v2.
 *
 * Frame wire format:
 *   [uint32be frameLength] [uint8 frameType] [payload bytes]
 * where frameLength = 1 + payload.length, frameType = 0x01 (JSON) or 0x02 (TermFrame).
 *
 * Strictly zero external dependencies; runs on Node 22+ and Bun.
 */

import { createConnection } from "node:net";
import type { Duplex } from "node:stream";

import type { JsonValue } from "../../core/model.ts";
import {
  parseOperatorMessageJson,
  validateAccent,
  validateAvatar,
  validateBadge,
  validateCanonicalDjinnId,
  WIRE_PROTOCOL_VERSION,
  type DjinnEmitItem,
  type DjinnOperatorMessage,
  type DjinnRegisterParams,
} from "../contracts/collie-wire.ts";
import { isNonEmptyString, isString, parseJsonRecord } from "../contracts/json.ts";

export const WIRE_FRAME_JSON = 0x01;
export const WIRE_FRAME_TERM = 0x02;
export const MAX_WIRE_FRAME_BYTES = 1_048_576;

export type WireFrameKind = "json" | "term";

export interface DecodedWireFrame {
  readonly kind: WireFrameKind;
  readonly payload: Buffer;
}

export interface CollieFormAskAnswer {
  readonly askId: string;
  readonly canonicalId: string;
  readonly operatorDevice: string;
  readonly optionId: string | null;
  readonly note: string | null;
  readonly answeredAt: string;
  readonly answerJson?: string;
  readonly nonce?: string;
  readonly signatureB64?: string;
}

export interface CollieWireClientOptions {
  readonly stream: Duplex;
  readonly memberId: string;
  readonly authToken?: string | null;
}

export interface CollieHandshakeResult {
  readonly ok: boolean;
  readonly protocolVersion: number;
  readonly serverInfo: string;
}

export interface CollieWireTransport {
  registerDjinn(params: DjinnRegisterParams): void;
  emitItem(canonicalId: string, item: DjinnEmitItem): void;
  dismissFormAsk(askId: string, reason: string): void;
  onOperatorMessage(handler: (msg: DjinnOperatorMessage) => void): void;
  onFormAskAnswer(handler: (answer: CollieFormAskAnswer) => void): void;
}

/** Encode one Wire v2 binary frame (`[4B BE length][1B type][payload]`). */
export function encodeWireFrame(kind: WireFrameKind, payload: Buffer | string): Buffer {
  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
  const totalLen = 1 + bytes.length;
  if (totalLen > MAX_WIRE_FRAME_BYTES) {
    throw new Error(`Wire v2 frame exceeds ${String(MAX_WIRE_FRAME_BYTES)} bytes`);
  }
  const out = Buffer.allocUnsafe(4 + totalLen);
  out.writeUInt32BE(totalLen, 0);
  out[4] = kind === "json" ? WIRE_FRAME_JSON : WIRE_FRAME_TERM;
  bytes.copy(out, 5);
  return out;
}

/** Stateful Wire v2 binary frame decoder resilient to arbitrary chunk boundaries. */
export class WireFrameDecoder {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): readonly DecodedWireFrame[] {
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk]);
    const frames: DecodedWireFrame[] = [];

    while (this.buffer.length >= 4) {
      const frameLen = this.buffer.readUInt32BE(0);
      if (frameLen < 1 || frameLen > MAX_WIRE_FRAME_BYTES) {
        throw new Error(`invalid Wire v2 frame length: ${String(frameLen)}`);
      }
      if (this.buffer.length < 4 + frameLen) break;

      const typeByte = this.buffer[4];
      const payload = Buffer.from(this.buffer.subarray(5, 4 + frameLen));
      this.buffer = this.buffer.subarray(4 + frameLen);

      if (typeByte === WIRE_FRAME_JSON) {
        frames.push({ kind: "json", payload });
      } else if (typeByte === WIRE_FRAME_TERM) {
        frames.push({ kind: "term", payload });
      } else {
        throw new Error(`unknown Wire v2 frame type: 0x${(typeByte ?? 0).toString(16)}`);
      }
    }
    return frames;
  }
}

interface MutableCollieFormAskAnswer {
  askId: string;
  canonicalId: string;
  operatorDevice: string;
  optionId: string | null;
  note: string | null;
  answeredAt: string;
  answerJson?: string;
  nonce?: string;
  signatureB64?: string;
}

function parseFormAskAnswer(rawText: string): CollieFormAskAnswer | null {
  const parsed = parseJsonRecord(rawText);
  if (!parsed.ok) return null;
  const rec = parsed.value;
  if (!isNonEmptyString(rec.askId) || !isNonEmptyString(rec.operatorDevice) || !isNonEmptyString(rec.answeredAt)) {
    return null;
  }
  if (!isString(rec.canonicalId)) return null;
  const idCheck = validateCanonicalDjinnId(rec.canonicalId);
  if (!idCheck.ok) return null;
  const optionId = rec.optionId === undefined || rec.optionId === null ? null : isString(rec.optionId) ? rec.optionId : undefined;
  const note = rec.note === undefined || rec.note === null ? null : isString(rec.note) ? rec.note : undefined;
  if (optionId === undefined || note === undefined) return null;
  const out: MutableCollieFormAskAnswer = {
    askId: rec.askId,
    canonicalId: idCheck.value,
    operatorDevice: rec.operatorDevice,
    optionId,
    note,
    answeredAt: rec.answeredAt,
  };
  if (isString(rec.answerJson)) out.answerJson = rec.answerJson;
  if (isString(rec.nonce)) out.nonce = rec.nonce;
  if (isString(rec.signatureB64)) out.signatureB64 = rec.signatureB64;
  return out;
}

function serializeRegisterParams(params: DjinnRegisterParams): JsonValue {
  const avatarJson: JsonValue =
    params.avatar === undefined
      ? null
      : params.avatar.kind === "emoji"
        ? { kind: "emoji", value: params.avatar.value }
        : params.avatar.kind === "icon"
          ? { kind: "icon", name: params.avatar.name }
          : {
              kind: "image",
              mime: params.avatar.mime,
              sha256: params.avatar.sha256,
              sizeBytes: params.avatar.sizeBytes,
            };

  return {
    type: "DjinnRegister",
    requestId: params.requestId,
    canonicalId: params.canonicalId,
    workspaceSlug: params.workspaceSlug,
    role: params.role,
    title: params.title,
    status: params.status,
    avatar: avatarJson,
    accent: params.accent ?? null,
    badge: params.badge ?? null,
  };
}

function serializeEmitItem(canonicalId: string, item: DjinnEmitItem): JsonValue {
  switch (item.kind) {
    case "AssistantMarkdown":
      return { type: "DjinnEmit", canonicalId, item: { kind: item.kind, markdown: item.markdown } };
    case "ToolCall":
      return {
        type: "DjinnEmit",
        canonicalId,
        item: { kind: item.kind, toolName: item.toolName, summary: item.summary, status: item.status },
      };
    case "StateUpdate":
      return {
        type: "DjinnEmit",
        canonicalId,
        item: { kind: item.kind, status: item.status, detail: item.detail ?? null },
      };
    case "FormAsk":
      return {
        type: "DjinnEmit",
        canonicalId,
        item: {
          kind: item.kind,
          ask: {
            askId: item.ask.askId,
            kind: item.ask.kind,
            title: item.ask.title,
            body: item.ask.body,
            severity: item.ask.severity,
            djinnId: item.ask.djinnId,
            options: item.ask.options.map((opt) => ({ id: opt.id, label: opt.label })),
            allowFreeText: item.ask.allowFreeText,
          },
        },
      };
  }
}

/** Connect a CollieWireClient over a local Unix domain socket. */
export async function connectCollieUnixSocket(
  socketPath: string,
  memberId: string,
  authToken?: string | null,
): Promise<CollieWireClient> {
  const { promise, resolve, reject } = Promise.withResolvers<CollieWireClient>();
  let settled = false;
  const socket = createConnection(socketPath);

  socket.once("connect", () => {
    if (settled) return;
    settled = true;
    resolve(new CollieWireClient({ stream: socket, memberId, authToken }));
  });
  socket.once("error", (cause) => {
    if (settled) return;
    settled = true;
    reject(cause);
  });

  return promise;
}

/** Collie Wire v2 client handling handshake, Djinn sync, FormAsk items, and inbound steering. */
export class CollieWireClient implements CollieWireTransport {
  private readonly stream: Duplex;
  private readonly memberId: string;
  private readonly authToken: string | null;
  private readonly decoder = new WireFrameDecoder();
  private readonly operatorHandlers: ((msg: DjinnOperatorMessage) => void)[] = [];
  private readonly formAskHandlers: ((answer: CollieFormAskAnswer) => void)[] = [];
  private readonly termHandlers: ((bytes: Buffer) => void)[] = [];
  private pendingHandshake: {
    resolve: (res: CollieHandshakeResult) => void;
    reject: (err: Error) => void;
  } | null = null;

  constructor(opts: CollieWireClientOptions) {
    this.stream = opts.stream;
    this.memberId = opts.memberId;
    this.authToken = opts.authToken ?? null;

    this.stream.on("data", (chunk: Buffer) => {
      this.handleChunk(chunk);
    });
    this.stream.on("close", () => {
      if (this.pendingHandshake !== null) {
        const pending = this.pendingHandshake;
        this.pendingHandshake = null;
        pending.reject(new Error("Collie Wire v2 stream closed during handshake"));
      }
    });
    this.stream.on("error", (cause: Error) => {
      if (this.pendingHandshake !== null) {
        const pending = this.pendingHandshake;
        this.pendingHandshake = null;
        pending.reject(cause);
      }
    });
  }

  private sendJson(payload: JsonValue): void {
    if (this.stream.destroyed) throw new Error("Collie Wire v2 stream is closed");
    this.stream.write(encodeWireFrame("json", JSON.stringify(payload)));
  }

  private handleChunk(chunk: Buffer): void {
    let frames: readonly DecodedWireFrame[];
    try {
      frames = this.decoder.push(chunk);
    } catch {
      return;
    }

    for (const frame of frames) {
      if (frame.kind === "term") {
        for (const handler of this.termHandlers) handler(frame.payload);
        continue;
      }
      const rawText = frame.payload.toString("utf8");
      const parsed = parseJsonRecord(rawText);
      if (!parsed.ok) continue;
      const rec = parsed.value;
      const type = isString(rec.type) ? rec.type : "";

      if (type === "AuthOk" || type === "Welcome") {
        if (this.pendingHandshake !== null) {
          const pending = this.pendingHandshake;
          this.pendingHandshake = null;
          pending.resolve({
            ok: true,
            protocolVersion: WIRE_PROTOCOL_VERSION,
            serverInfo: isString(rec.server) ? rec.server : "collie-v2",
          });
        }
        continue;
      }
      if (type === "AuthError") {
        if (this.pendingHandshake !== null) {
          const pending = this.pendingHandshake;
          this.pendingHandshake = null;
          pending.reject(new Error(isString(rec.error) ? rec.error : "Collie Wire v2 auth failed"));
        }
        continue;
      }
      if (type === "OperatorMessage") {
        const checked = parseOperatorMessageJson(rawText);
        if (checked.ok) {
          for (const handler of this.operatorHandlers) handler(checked.value);
        }
        continue;
      }
      if (type === "FormAskAnswer") {
        const answer = parseFormAskAnswer(rawText);
        if (answer !== null) {
          for (const handler of this.formAskHandlers) handler(answer);
        }
      }
    }
  }

  /** Perform Wire v2 Hello -> Auth handshake and wait for AuthOk/Welcome. */
  async handshake(timeoutMs: number = 5_000): Promise<CollieHandshakeResult> {
    const { promise, resolve, reject } = Promise.withResolvers<CollieHandshakeResult>();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      this.pendingHandshake = null;
      reject(new Error("Collie Wire v2 handshake timed out"));
    }, timeoutMs);
    timer.unref();

    this.pendingHandshake = {
      resolve: (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      },
      reject: (cause) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(cause);
      },
    };

    this.sendJson({
      type: "Hello",
      protocolVersion: WIRE_PROTOCOL_VERSION,
      client: "darius-v2",
      memberId: this.memberId,
    });
    this.sendJson({
      type: "Auth",
      token: this.authToken,
    });

    return promise;
  }

  /** Validate and register a Djinn (plus optional workspace avatar, accent, and badge). */
  registerDjinn(params: DjinnRegisterParams): void {
    const idCheck = validateCanonicalDjinnId(params.canonicalId);
    if (!idCheck.ok) throw new Error(idCheck.error);
    if (params.avatar !== undefined) {
      const avCheck = validateAvatar(params.avatar);
      if (!avCheck.ok) throw new Error(avCheck.error);
    }
    if (params.accent !== undefined) {
      const accCheck = validateAccent(params.accent);
      if (!accCheck.ok) throw new Error(accCheck.error);
    }
    if (params.badge !== undefined) {
      const badgeCheck = validateBadge(params.badge);
      if (!badgeCheck.ok) throw new Error(badgeCheck.error);
    }
    this.sendJson(serializeRegisterParams(params));
  }

  /** Emit one streaming timeline item or Hill FormAsk card for a Djinn. */
  emitItem(canonicalId: string, item: DjinnEmitItem): void {
    const idCheck = validateCanonicalDjinnId(canonicalId);
    if (!idCheck.ok) throw new Error(idCheck.error);
    this.sendJson(serializeEmitItem(canonicalId, item));
  }

  /** Dismiss an active Hill FormAsk card after it was resolved elsewhere (e.g. Web App). */
  dismissFormAsk(askId: string, reason: string): void {
    this.sendJson({ type: "FormAskDismiss", askId, reason });
  }

  onOperatorMessage(handler: (msg: DjinnOperatorMessage) => void): void {
    this.operatorHandlers.push(handler);
  }

  onFormAskAnswer(handler: (answer: CollieFormAskAnswer) => void): void {
    this.formAskHandlers.push(handler);
  }

  onTermFrame(handler: (bytes: Buffer) => void): void {
    this.termHandlers.push(handler);
  }

  close(): void {
    if (!this.stream.destroyed) {
      this.stream.end();
    }
  }
}
