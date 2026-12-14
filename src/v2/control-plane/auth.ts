/**
 * Fail-closed tailnet identity + scoped Bearer token authentication,
 * and AES-256-GCM encryption for vaulted workspace API keys.
 */

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

import type { TokenScope } from "../contracts/events.ts";
import type { ControlPlaneStore } from "./store.ts";

export interface AuthConfig {
  readonly proxyIps: readonly string[];
  readonly allowedHosts: readonly string[];
  readonly allowedDevices: readonly string[];
  /** 64 hex chars (32 bytes) for AES-256-GCM workspace key vault encryption. */
  readonly vaultMasterKeyHex: string | null;
}

export interface AuthPrincipal {
  readonly actorId: string;
  readonly scope: TokenScope;
  readonly isHumanSession: boolean;
  readonly workspaceId: string | null;
}

export type AuthResult =
  | { readonly ok: true; readonly principal: AuthPrincipal }
  | { readonly ok: false; readonly status: 401 | 403; readonly error: string };

export interface IncomingAuthHeaders {
  readonly host: string | null;
  readonly remoteIp: string;
  readonly authorization: string | null;
  readonly tailnetDevice: string | null;
}

export function hashApiToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

function normalizeHost(hostHeader: string): string {
  const lower = hostHeader.trim().toLowerCase();
  const colon = lower.indexOf(":");
  return colon === -1 ? lower : lower.slice(0, colon);
}

/** Normalize peer IPv4/IPv6 addresses (strips IPv4-mapped `::ffff:` prefix and lowercases). */
export function normalizeRemoteIp(ip: string): string {
  const trimmed = ip.trim().toLowerCase();
  return trimmed.startsWith("::ffff:") ? trimmed.slice("::ffff:".length) : trimmed;
}

/**
 * Authenticate an HTTP or MCP request fail-closed:
 * 1. Enforce `ALLOWED_HOSTS` when configured.
 * 2. Bearer tokens authenticate via SHA-256 lookup (`approve` still requires `isHuman`).
 * 3. `X-Tailnet-Device` is trusted ONLY when `remoteIp` is in `PROXY_IPS` AND device is in `ALLOWED_DEVICES`.
 */
export function authenticateRequest(
  req: IncomingAuthHeaders,
  cfg: AuthConfig,
  store: ControlPlaneStore,
): AuthResult {
  if (cfg.allowedHosts.length > 0) {
    if (req.host === null || !cfg.allowedHosts.includes(normalizeHost(req.host))) {
      return { ok: false, status: 403, error: "host not allowed" };
    }
  }

  if (req.authorization !== null && req.authorization.toLowerCase().startsWith("bearer ")) {
    const rawToken = req.authorization.slice("bearer ".length).trim();
    if (rawToken.length === 0) return { ok: false, status: 401, error: "empty bearer token" };
    const record = store.findApiTokenByHash(hashApiToken(rawToken));
    if (record === null || record.revokedAt !== null) {
      return { ok: false, status: 401, error: "invalid or revoked token" };
    }
    if (record.scope === "approve" && !record.isHuman) {
      return { ok: false, status: 403, error: "approve scope is human-only" };
    }
    return {
      ok: true,
      principal: {
        actorId: `token:${record.label}`,
        scope: record.scope,
        isHumanSession: record.isHuman,
        workspaceId: record.workspaceId,
      },
    };
  }

  if (req.tailnetDevice !== null && req.tailnetDevice.trim().length > 0) {
    const normalizedRemote = normalizeRemoteIp(req.remoteIp);
    const allowedProxies = cfg.proxyIps.map(normalizeRemoteIp);
    if (!allowedProxies.includes(normalizedRemote)) {
      return { ok: false, status: 403, error: "untrusted proxy IP for X-Tailnet-Device" };
    }
    const device = req.tailnetDevice.trim().toLowerCase();
    const allowedDevices = cfg.allowedDevices.map((d) => d.trim().toLowerCase());
    if (!allowedDevices.includes(device)) {
      return { ok: false, status: 403, error: "tailnet device not allowed" };
    }
    return {
      ok: true,
      principal: {
        actorId: `device:${device}`,
        scope: "approve",
        isHumanSession: true,
        workspaceId: null,
      },
    };
  }

  return { ok: false, status: 401, error: "authentication required" };
}

export interface EncryptedBlob {
  readonly ciphertextHex: string;
  readonly nonceHex: string;
  readonly tagHex: string;
}

function decodeMasterKey(masterKeyHex: string): Buffer {
  if (!/^[0-9a-f]{64}$/iu.test(masterKeyHex)) {
    throw new Error("vaultMasterKeyHex must be 64 hex characters (32 bytes)");
  }
  return Buffer.from(masterKeyHex, "hex");
}

/** Encrypt a workspace API key with AES-256-GCM. */
export function encryptVaultSecret(plaintext: string, masterKeyHex: string): EncryptedBlob {
  const key = decodeMasterKey(masterKeyHex);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertextHex: ciphertext.toString("hex"),
    nonceHex: nonce.toString("hex"),
    tagHex: tag.toString("hex"),
  };
}

/** Decrypt a workspace API key with AES-256-GCM. */
export function decryptVaultSecret(blob: EncryptedBlob, masterKeyHex: string): string {
  const key = decodeMasterKey(masterKeyHex);
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(blob.nonceHex, "hex"));
  decipher.setAuthTag(Buffer.from(blob.tagHex, "hex"));
  const plain = Buffer.concat([decipher.update(Buffer.from(blob.ciphertextHex, "hex")), decipher.final()]);
  return plain.toString("utf8");
}
