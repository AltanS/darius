/**
 * End-to-end paired-device Ed25519 signature verification for Collie Hill answers.
 *
 * Darius Hub verifies the paired operator device's own Ed25519 signature over the
 * canonical payload `collie-hill-answer-v1\0${askId}\0${answerJson}\0${nonce}`
 * against `paired_devices` and consumes `nonce` atomically in `hill_nonces`
 * rather than blindly trusting a Collie member credential to mint `human_verified`.
 */

import { createPublicKey, sign, verify, type KeyObject } from "node:crypto";

import { isNonEmptyString } from "../contracts/json.ts";
import type { ControlPlaneStore, PairedDeviceRecord } from "../control-plane/store.ts";

export const HILL_ANSWER_DOMAIN_PREFIX = "collie-hill-answer-v1";

/** RFC 8410 DER SubjectPublicKeyInfo prefix for a 32-byte raw Ed25519 public key. */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export interface HillAnswerCanonicalInput {
  readonly askId: string;
  readonly answerJson: string;
  readonly nonce: string;
}

export interface SignedHillAnswerInput extends HillAnswerCanonicalInput {
  readonly deviceId: string;
  readonly signatureB64: string;
  readonly nowIso?: string;
}

export type VerifyHillAnswerFailureReason =
  | "invalid_fields"
  | "unknown_device"
  | "revoked_device"
  | "invalid_public_key"
  | "invalid_signature"
  | "replayed_nonce";

export type VerifyHillAnswerResult =
  | {
      readonly ok: true;
      readonly device: PairedDeviceRecord;
      readonly verifiedAt: string;
    }
  | {
      readonly ok: false;
      readonly reason: VerifyHillAnswerFailureReason;
      readonly error: string;
    };

/** Build the canonical UTF-8 byte sequence signed by a paired Ed25519 operator device. */
export function buildHillAnswerSigningBytes(input: HillAnswerCanonicalInput): Buffer {
  return Buffer.from(
    `${HILL_ANSWER_DOMAIN_PREFIX}\0${input.askId}\0${input.answerJson}\0${input.nonce}`,
    "utf8",
  );
}

/** Export an Ed25519 public `KeyObject` as DER SPKI base64 for storage in `paired_devices`. */
export function exportEd25519PublicKeyBase64(publicKey: KeyObject): string {
  const der = publicKey.export({ format: "der", type: "spki" });
  return Buffer.from(der).toString("base64");
}

/** Sign a canonical Collie Hill answer payload with a paired Ed25519 private key (returns base64 signature). */
export function signHillAnswerWithPrivateKey(
  input: HillAnswerCanonicalInput,
  privateKey: KeyObject,
): string {
  const bytes = buildHillAnswerSigningBytes(input);
  return sign(null, bytes, privateKey).toString("base64");
}

/** Decode either a DER SPKI base64 key or a raw 32-byte Ed25519 public key base64 string. */
export function decodeEd25519PublicKey(publicKeyB64: string): KeyObject | null {
  try {
    const raw = Buffer.from(publicKeyB64.trim(), "base64");
    if (raw.length === 0) return null;
    const spkiDer = raw.length === 32 ? Buffer.concat([ED25519_SPKI_PREFIX, raw]) : raw;
    const keyObj = createPublicKey({ key: spkiDer, format: "der", type: "spki" });
    if (keyObj.asymmetricKeyType !== "ed25519") return null;
    return keyObj;
  } catch {
    return null;
  }
}

/**
 * Verify a paired operator device's Ed25519 signature over `(askId, answerJson, nonce)`
 * and atomically consume `nonce` in `hill_nonces` to prevent replays.
 */
export function verifySignedHillAnswer(
  store: ControlPlaneStore,
  input: SignedHillAnswerInput,
): VerifyHillAnswerResult {
  if (
    !isNonEmptyString(input.deviceId) ||
    !isNonEmptyString(input.askId) ||
    !isNonEmptyString(input.answerJson) ||
    !isNonEmptyString(input.nonce) ||
    !isNonEmptyString(input.signatureB64)
  ) {
    return {
      ok: false,
      reason: "invalid_fields",
      error: "deviceId, askId, answerJson, nonce, and signatureB64 are required",
    };
  }

  const device = store.getPairedDevice(input.deviceId);
  if (device === null) {
    return {
      ok: false,
      reason: "unknown_device",
      error: `paired device '${input.deviceId}' is not registered`,
    };
  }
  if (device.revokedAt !== null) {
    return {
      ok: false,
      reason: "revoked_device",
      error: `paired device '${input.deviceId}' was revoked at ${device.revokedAt}`,
    };
  }

  const publicKey = decodeEd25519PublicKey(device.publicKeyEd25519B64);
  if (publicKey === null) {
    return {
      ok: false,
      reason: "invalid_public_key",
      error: `paired device '${input.deviceId}' has an invalid Ed25519 public key`,
    };
  }

  let sigBytes: Buffer;
  try {
    sigBytes = Buffer.from(input.signatureB64.trim(), "base64");
    if (sigBytes.length !== 64) {
      return {
        ok: false,
        reason: "invalid_signature",
        error: "Ed25519 signature must decode to 64 bytes",
      };
    }
  } catch {
    return {
      ok: false,
      reason: "invalid_signature",
      error: "malformed base64 Ed25519 signature",
    };
  }

  const canonicalBytes = buildHillAnswerSigningBytes({
    askId: input.askId,
    answerJson: input.answerJson,
    nonce: input.nonce,
  });
  const valid = verify(null, canonicalBytes, publicKey, sigBytes);
  if (!valid) {
    return {
      ok: false,
      reason: "invalid_signature",
      error: "Ed25519 signature verification failed for Hill answer",
    };
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const consumed = store.consumeHillNonceOnce(input.nonce, input.askId, nowIso);
  if (!consumed) {
    return {
      ok: false,
      reason: "replayed_nonce",
      error: `Hill answer nonce '${input.nonce}' has already been used`,
    };
  }

  return {
    ok: true,
    device,
    verifiedAt: nowIso,
  };
}
