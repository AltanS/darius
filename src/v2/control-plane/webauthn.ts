/**
 * Zero-dependency WebAuthn/FIDO2 passkey verifier and single-use challenge manager
 * built strictly on Node crypto primitives (P-256 ES256 and Ed25519 EdDSA).
 */

import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
  type KeyObject,
} from "node:crypto";

import type { JsonValue } from "../../core/model.ts";
import { isString, parseJsonRecord } from "../contracts/json.ts";

export type PasskeyAlgorithm = "ES256" | "EdDSA";
export type PasskeyChallengePurpose = "register" | "approve";

export interface PasskeyCredentialRecord {
  readonly id: string;
  readonly label: string;
  readonly rpId: string;
  readonly algorithm: PasskeyAlgorithm;
  readonly publicKeyPem: string;
  readonly signCount: number;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

export interface PasskeyChallengeRecord {
  readonly challengeB64Url: string;
  readonly rpId: string;
  readonly bindingHash: string;
  readonly purpose: PasskeyChallengePurpose;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly consumedAt: string | null;
}

export interface PasskeyAssertionInput {
  readonly credentialId: string;
  readonly clientDataJsonB64Url: string;
  readonly authenticatorDataB64Url: string;
  readonly signatureB64Url: string;
}

export type ApprovalBindingValue =
  | JsonValue
  | undefined
  | readonly ApprovalBindingValue[]
  | { readonly [key: string]: ApprovalBindingValue };

export type ApprovalBindingFields = { readonly [key: string]: ApprovalBindingValue };

export interface IssueChallengeInput {
  readonly rpId: string;
  readonly bindingHash: string;
  readonly purpose: PasskeyChallengePurpose;
  readonly ttlMs?: number;
  readonly nowMs?: number;
}

export interface VerifyPasskeyAssertionInput {
  readonly credential: PasskeyCredentialRecord;
  readonly challenge: PasskeyChallengeRecord;
  readonly assertion: PasskeyAssertionInput;
  readonly expectedOrigin: string;
  readonly expectedRpId: string;
  readonly expectedBindingHash?: string;
  readonly expectedPurpose?: PasskeyChallengePurpose;
  readonly nowMs?: number;
}

export type VerifyPasskeyAssertionResult =
  | { readonly ok: true; readonly newSignCount: number }
  | { readonly ok: false; readonly error: string };

export interface CreateTestPasskeyAssertionInput {
  readonly algorithm: PasskeyAlgorithm;
  readonly rpId: string;
  readonly origin: string;
  readonly challengeB64Url: string;
  readonly credentialId?: string;
  readonly label?: string;
  readonly privateKeyPem?: string;
  readonly publicKeyPem?: string;
  readonly signCount?: number;
  readonly storedSignCount?: number;
  readonly flags?: number;
  readonly clientDataType?: string;
  readonly crossOrigin?: boolean;
  readonly createdAt?: string;
}

export interface TestPasskeyAssertionBundle {
  readonly credential: PasskeyCredentialRecord;
  readonly privateKeyPem: string;
  readonly assertion: PasskeyAssertionInput;
}

const DEFAULT_CHALLENGE_TTL_MS = 120_000;
const AUTHENTICATOR_DATA_MIN_BYTES = 37;
const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/u;

export function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function decodeBase64Url(encoded: string): Buffer | null {
  if (encoded.length === 0 || !BASE64URL_RE.test(encoded)) return null;
  const unpadded = encoded.replace(/=+$/u, "");
  if (unpadded.length % 4 === 1) return null;
  return Buffer.from(unpadded, "base64url");
}

function constantTimeEqualBuffers(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  return constantTimeEqualBuffers(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function isBindingArray(value: ApprovalBindingValue): value is readonly ApprovalBindingValue[] {
  return Array.isArray(value);
}

function isBindingRecord(value: ApprovalBindingValue): value is ApprovalBindingFields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalizeBindingValue(value: ApprovalBindingValue): string {
  if (value === undefined || value === null) return "null";
  if (isBindingArray(value)) {
    return `[${value.map((item) => canonicalizeBindingValue(item)).join(",")}]`;
  }
  if (isBindingRecord(value)) {
    const keys = Object.keys(value).toSorted();
    const parts: string[] = [];
    for (const key of keys) {
      const entry = value[key];
      if (entry === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${canonicalizeBindingValue(entry)}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Compute a deterministic canonical JSON SHA-256 hex digest binding approval fields. */
export function computeApprovalBindingHash(fields: ApprovalBindingFields): string {
  const canonicalJson = canonicalizeBindingValue(fields);
  return createHash("sha256").update(canonicalJson, "utf8").digest("hex");
}

/**
 * Gate passkey enrollment:
 * - When zero credentials exist, bootstrap enrollment requires a valid bootstrap secret.
 * - Once at least one credential exists, enrolling another requires a valid assertion from an existing credential.
 */
export function canEnrollCredential(
  existingCount: number,
  hasValidExistingAssertion: boolean,
  bootstrapSecretValid: boolean,
): boolean {
  if (!Number.isInteger(existingCount) || existingCount < 0) return false;
  if (existingCount === 0) return bootstrapSecretValid;
  return hasValidExistingAssertion;
}

function verifyKeyMatchesAlgorithm(publicKey: KeyObject, algorithm: PasskeyAlgorithm): boolean {
  if (algorithm === "ES256") {
    return (
      publicKey.asymmetricKeyType === "ec" &&
      publicKey.asymmetricKeyDetails?.namedCurve === "prime256v1"
    );
  }
  return publicKey.asymmetricKeyType === "ed25519";
}

function verifyCryptographicSignature(
  algorithm: PasskeyAlgorithm,
  publicKeyPem: string,
  signedPayload: Buffer,
  signatureBytes: Buffer,
): VerifyPasskeyAssertionResult | null {
  let publicKey: KeyObject;
  try {
    publicKey = createPublicKey(publicKeyPem);
  } catch {
    return { ok: false, error: "invalid credential publicKeyPem" };
  }
  if (!verifyKeyMatchesAlgorithm(publicKey, algorithm)) {
    return { ok: false, error: `public key does not match algorithm ${algorithm}` };
  }
  try {
    const hashAlgorithm = algorithm === "ES256" ? "sha256" : null;
    const valid = verify(hashAlgorithm, signedPayload, publicKey, signatureBytes);
    if (!valid) {
      return { ok: false, error: "passkey signature verification failed" };
    }
    return null;
  } catch {
    return { ok: false, error: "passkey signature verification failed" };
  }
}

/** Pure WebAuthn assertion verifier for ES256 (P-256) and EdDSA (Ed25519) passkeys. */
export function verifyPasskeyAssertion(input: VerifyPasskeyAssertionInput): VerifyPasskeyAssertionResult {
  const { credential, challenge, assertion, expectedOrigin, expectedRpId } = input;
  const nowMs = input.nowMs ?? Date.now();

  if (challenge.consumedAt !== null) {
    return { ok: false, error: "challenge already consumed" };
  }

  const expiresMs = Date.parse(challenge.expiresAt);
  if (Number.isNaN(expiresMs) || nowMs > expiresMs) {
    return { ok: false, error: "challenge expired" };
  }

  if (challenge.rpId !== expectedRpId) {
    return { ok: false, error: "challenge rpId mismatch" };
  }
  if (credential.rpId !== expectedRpId) {
    return { ok: false, error: "credential rpId mismatch" };
  }
  if (assertion.credentialId !== credential.id) {
    return { ok: false, error: "credential id mismatch" };
  }
  if (input.expectedPurpose !== undefined && challenge.purpose !== input.expectedPurpose) {
    return { ok: false, error: "challenge purpose mismatch" };
  }
  if (
    input.expectedBindingHash !== undefined &&
    !constantTimeEqualStrings(challenge.bindingHash, input.expectedBindingHash)
  ) {
    return { ok: false, error: "approval binding hash mismatch" };
  }

  const clientDataBytes = decodeBase64Url(assertion.clientDataJsonB64Url);
  if (clientDataBytes === null) {
    return { ok: false, error: "invalid clientDataJSON base64url" };
  }
  const parsedClientData = parseJsonRecord(clientDataBytes.toString("utf8"));
  if (!parsedClientData.ok) {
    return { ok: false, error: "invalid clientDataJSON payload" };
  }
  const clientData = parsedClientData.value;
  if (!isString(clientData.type) || clientData.type !== "webauthn.get") {
    return { ok: false, error: "clientDataJSON type must be webauthn.get" };
  }
  if (!isString(clientData.challenge) || !constantTimeEqualStrings(clientData.challenge, challenge.challengeB64Url)) {
    return { ok: false, error: "clientDataJSON challenge mismatch" };
  }
  if (!isString(clientData.origin) || clientData.origin !== expectedOrigin) {
    return { ok: false, error: "clientDataJSON origin mismatch" };
  }
  if (clientData.crossOrigin === true) {
    return { ok: false, error: "cross-origin WebAuthn assertion rejected" };
  }

  const authDataBytes = decodeBase64Url(assertion.authenticatorDataB64Url);
  if (authDataBytes === null || authDataBytes.length < AUTHENTICATOR_DATA_MIN_BYTES) {
    return { ok: false, error: "authenticatorData must be at least 37 bytes" };
  }

  const expectedRpIdHash = createHash("sha256").update(expectedRpId, "utf8").digest();
  const actualRpIdHash = authDataBytes.subarray(0, 32);
  if (!constantTimeEqualBuffers(actualRpIdHash, expectedRpIdHash)) {
    return { ok: false, error: "authenticatorData rpIdHash mismatch" };
  }

  const flags = authDataBytes[32];
  if (flags === undefined) {
    return { ok: false, error: "authenticatorData flags byte missing" };
  }
  if ((flags & FLAG_USER_PRESENT) === 0) {
    return { ok: false, error: "authenticator user presence (UP) bit not set" };
  }
  if ((flags & FLAG_USER_VERIFIED) === 0) {
    return { ok: false, error: "authenticator user verification (UV) bit not set" };
  }

  if (!Number.isInteger(credential.signCount) || credential.signCount < 0) {
    return { ok: false, error: "invalid stored credential signCount" };
  }
  const signCount = authDataBytes.readUInt32BE(33);
  if (credential.signCount > 0 && signCount <= credential.signCount) {
    return { ok: false, error: "authenticator signCount rollback detected" };
  }

  const signatureBytes = decodeBase64Url(assertion.signatureB64Url);
  if (signatureBytes === null || signatureBytes.length === 0) {
    return { ok: false, error: "invalid signature base64url" };
  }

  const clientDataHash = createHash("sha256").update(clientDataBytes).digest();
  const signedPayload = Buffer.concat([authDataBytes, clientDataHash]);
  const sigError = verifyCryptographicSignature(
    credential.algorithm,
    credential.publicKeyPem,
    signedPayload,
    signatureBytes,
  );
  if (sigError !== null) return sigError;

  return { ok: true, newSignCount: signCount };
}

/**
 * Stateful WebAuthn challenge manager and assertion verifier.
 * Enforces single-use challenges with expiry and binding-hash integrity.
 */
export class PasskeyVerifier {
  private readonly challenges = new Map<string, PasskeyChallengeRecord>();
  private readonly consumedKeys = new Set<string>();

  issueChallenge(input: IssueChallengeInput): PasskeyChallengeRecord {
    const rpId = input.rpId.trim();
    const bindingHash = input.bindingHash.trim();
    if (rpId.length === 0) {
      throw new Error("rpId must be a non-empty string");
    }
    if (bindingHash.length === 0) {
      throw new Error("bindingHash must be a non-empty string");
    }
    const ttlMs = input.ttlMs ?? DEFAULT_CHALLENGE_TTL_MS;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new Error("ttlMs must be a positive finite number");
    }
    const nowMs = input.nowMs ?? Date.now();
    this.pruneExpired(nowMs);
    const nonce = randomBytes(32);
    const challengeDigest = createHash("sha256")
      .update(nonce)
      .update("\0", "utf8")
      .update(rpId, "utf8")
      .update("\0", "utf8")
      .update(input.purpose, "utf8")
      .update("\0", "utf8")
      .update(bindingHash, "utf8")
      .digest();
    const challengeB64Url = encodeBase64Url(challengeDigest);
    const record: PasskeyChallengeRecord = {
      challengeB64Url,
      rpId,
      bindingHash,
      purpose: input.purpose,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      consumedAt: null,
    };
    this.challenges.set(challengeB64Url, record);
    return record;
  }

  getChallenge(challengeB64Url: string): PasskeyChallengeRecord | null {
    return this.challenges.get(challengeB64Url) ?? null;
  }

  pruneExpired(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [key, record] of this.challenges.entries()) {
      const expiresMs = Date.parse(record.expiresAt);
      if (Number.isNaN(expiresMs) || nowMs > expiresMs) {
        this.challenges.delete(key);
        this.consumedKeys.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  canEnrollCredential(
    existingCount: number,
    hasValidExistingAssertion: boolean,
    bootstrapSecretValid: boolean,
  ): boolean {
    return canEnrollCredential(existingCount, hasValidExistingAssertion, bootstrapSecretValid);
  }

  verifyAssertion(input: VerifyPasskeyAssertionInput): VerifyPasskeyAssertionResult {
    const key = input.challenge.challengeB64Url;
    const stored = this.challenges.get(key);
    if (stored === undefined) {
      if (this.consumedKeys.has(key)) {
        return { ok: false, error: "challenge already consumed" };
      }
      return { ok: false, error: "unknown or expired challenge" };
    }
    if (stored.consumedAt !== null) {
      return { ok: false, error: "challenge already consumed" };
    }
    if (stored.rpId !== input.challenge.rpId) {
      return { ok: false, error: "challenge rpId does not match issued challenge" };
    }
    if (!constantTimeEqualStrings(stored.bindingHash, input.challenge.bindingHash)) {
      return { ok: false, error: "approval binding hash mismatch" };
    }
    if (stored.purpose !== input.challenge.purpose) {
      return { ok: false, error: "challenge purpose does not match issued challenge" };
    }

    const result = verifyPasskeyAssertion({
      ...input,
      challenge: stored,
    });
    if (!result.ok) return result;

    const nowMs = input.nowMs ?? Date.now();
    const consumedAt = new Date(nowMs).toISOString();
    this.consumedKeys.add(key);
    this.challenges.set(key, { ...stored, consumedAt });
    return result;
  }
}

interface PemKeyPair {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

function generateTestKeyPairPem(algorithm: PasskeyAlgorithm): PemKeyPair {
  if (algorithm === "ES256") {
    const pair = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    return { publicKeyPem: pair.publicKey, privateKeyPem: pair.privateKey };
  }
  const pair = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKeyPem: pair.publicKey, privateKeyPem: pair.privateKey };
}

/**
 * Generate a real WebAuthn P-256 (ES256) or Ed25519 (EdDSA) assertion for unit tests.
 * Reuses caller-supplied PEM keys when provided, or generates a fresh key pair.
 */
export function createTestPasskeyAssertion(
  input: CreateTestPasskeyAssertionInput,
): TestPasskeyAssertionBundle {
  const keys =
    input.privateKeyPem !== undefined && input.publicKeyPem !== undefined
      ? { privateKeyPem: input.privateKeyPem, publicKeyPem: input.publicKeyPem }
      : generateTestKeyPairPem(input.algorithm);

  const credentialId = input.credentialId ?? `cred_${encodeBase64Url(randomBytes(12))}`;
  const createdAt = input.createdAt ?? "2026-12-17T00:00:00.000Z";
  const signCount = input.signCount ?? 1;
  const storedSignCount = input.storedSignCount ?? 0;
  const flags = input.flags ?? (FLAG_USER_PRESENT | FLAG_USER_VERIFIED);

  const clientDataJson = JSON.stringify({
    type: input.clientDataType ?? "webauthn.get",
    challenge: input.challengeB64Url,
    origin: input.origin,
    crossOrigin: input.crossOrigin ?? false,
  });
  const clientDataBytes = Buffer.from(clientDataJson, "utf8");

  const rpIdHash = createHash("sha256").update(input.rpId, "utf8").digest();
  const flagAndCounter = Buffer.alloc(5);
  flagAndCounter[0] = flags & 0xff;
  flagAndCounter.writeUInt32BE(signCount >>> 0, 1);
  const authDataBytes = Buffer.concat([rpIdHash, flagAndCounter]);

  const clientDataHash = createHash("sha256").update(clientDataBytes).digest();
  const signedPayload = Buffer.concat([authDataBytes, clientDataHash]);
  const hashAlgorithm = input.algorithm === "ES256" ? "sha256" : null;
  const signatureBytes = sign(hashAlgorithm, signedPayload, keys.privateKeyPem);

  const credential: PasskeyCredentialRecord = {
    id: credentialId,
    label: input.label ?? `test-${input.algorithm.toLowerCase()}`,
    rpId: input.rpId,
    algorithm: input.algorithm,
    publicKeyPem: keys.publicKeyPem,
    signCount: storedSignCount,
    createdAt,
    lastUsedAt: null,
  };

  return {
    credential,
    privateKeyPem: keys.privateKeyPem,
    assertion: {
      credentialId,
      clientDataJsonB64Url: encodeBase64Url(clientDataBytes),
      authenticatorDataB64Url: encodeBase64Url(authDataBytes),
      signatureB64Url: encodeBase64Url(signatureBytes),
    },
  };
}
