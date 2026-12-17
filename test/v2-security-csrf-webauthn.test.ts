import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { connect } from "node:net";
import { test } from "node:test";

import { canAuthorizeOperation, validateReadOnlyMemorySql } from "../src/v2/contracts/api.ts";
import {
  authenticateRequest,
  decryptContextBlob,
  decryptVaultSecret,
  encryptContextBlob,
  encryptVaultSecret,
  hashApiToken,
  type AuthConfig,
  type BlobEncryptionContext,
} from "../src/v2/control-plane/auth.ts";
import { executeApprovedWriteOnBay } from "../src/v2/control-plane/bay-executor.ts";
import { computeApprovalPayloadHash } from "../src/v2/control-plane/causal-kernel.ts";
import { checkCrossSiteRequest } from "../src/v2/control-plane/csrf.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import {
  HYDRATE_ALL_SQL,
  PostgresControlPlaneStore,
  type SyncSqlDriver,
} from "../src/v2/control-plane/pg-store.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import {
  canEnrollCredential,
  computeApprovalBindingHash,
  createTestPasskeyAssertion,
  decodeBase64Url,
  encodeBase64Url,
  PasskeyVerifier,
  verifyPasskeyAssertion,
} from "../src/v2/control-plane/webauthn.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("CSRF guard permits safe methods even with cross-site headers", () => {
  for (const method of ["GET", "HEAD", "OPTIONS"]) {
    const res = checkCrossSiteRequest({
      method,
      host: "darius.example.internal",
      origin: "https://evil.example.com",
      referer: "https://evil.example.com/attack",
      secFetchSite: "cross-site",
      contentType: "text/plain",
      authKind: "tailnet_device",
    });
    assert.deepEqual(res, { ok: true });
  }
});

test("CSRF guard rejects Sec-Fetch-Site cross-site unconditionally including Bearer tokens", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const authKind of ["bearer", "tailnet_device", "cookie", "none"] as const) {
      const res = checkCrossSiteRequest({
        method,
        host: "darius.example.internal",
        origin: "https://darius.example.internal",
        referer: null,
        secFetchSite: "cross-site",
        contentType: "application/json",
        authKind,
      });
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.status, 403);
      }
    }
  }
});

test("CSRF guard validates Origin and Referer host matching and rejects null Origin", () => {
  const nullOrigin = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: "null",
    referer: null,
    secFetchSite: "same-origin",
    contentType: "application/json",
    authKind: "bearer",
  });
  assert.equal(nullOrigin.ok, false);

  const mismatchedOrigin = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: "https://evil.example.com",
    referer: null,
    secFetchSite: "same-origin",
    contentType: "application/json",
    authKind: "tailnet_device",
  });
  assert.equal(mismatchedOrigin.ok, false);

  const mismatchedPort = checkCrossSiteRequest({
    method: "POST",
    host: "127.0.0.1:8787",
    origin: "http://127.0.0.1:9999",
    referer: null,
    secFetchSite: "same-origin",
    contentType: "application/json",
    authKind: "tailnet_device",
  });
  assert.equal(mismatchedPort.ok, false);

  const matchedDefaultPort = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal:443",
    origin: "https://darius.example.internal",
    referer: null,
    secFetchSite: "same-origin",
    contentType: "application/json; charset=utf-8",
    authKind: "tailnet_device",
  });
  assert.deepEqual(matchedDefaultPort, { ok: true });

  const matchedReferer = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: null,
    referer: "https://darius.example.internal/v2/ui/w/alpha",
    secFetchSite: null,
    contentType: "application/json",
    authKind: "cookie",
  });
  assert.deepEqual(matchedReferer, { ok: true });

  const mismatchedReferer = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: null,
    referer: "https://evil.example.com/form",
    secFetchSite: null,
    contentType: "application/json",
    authKind: "cookie",
  });
  assert.equal(mismatchedReferer.ok, false);

  const invalidReferer = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: null,
    referer: "not-a-valid-url",
    secFetchSite: null,
    contentType: "application/json",
    authKind: "bearer",
  });
  assert.equal(invalidReferer.ok, false);
});

test("CSRF guard enforces strict Content-Type for ambient auth while permitting empty CLI POSTs", () => {
  // Forbidden browser-simple Content-Types always fail closed on ambient auth.
  for (const contentType of [
    "text/plain",
    "text/plain; charset=utf-8",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=abc123",
  ]) {
    const browserSimple = checkCrossSiteRequest({
      method: "POST",
      host: "darius.example.internal",
      origin: "https://darius.example.internal",
      referer: null,
      secFetchSite: "same-origin",
      contentType,
      authKind: "tailnet_device",
      bodyLength: 10,
    });
    assert.equal(browserSimple.ok, false);

    const cliSimple = checkCrossSiteRequest({
      method: "POST",
      host: "darius.example.internal",
      origin: null,
      referer: null,
      secFetchSite: null,
      contentType,
      authKind: "tailnet_device",
      bodyLength: 0,
    });
    assert.equal(cliSimple.ok, false);
  }

  // Browser request with missing Content-Type fails closed even when body is empty.
  const browserNoContentType = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: "https://darius.example.internal",
    referer: null,
    secFetchSite: "same-origin",
    contentType: null,
    authKind: "tailnet_device",
    bodyLength: 0,
  });
  assert.equal(browserNoContentType.ok, false);

  // Browser same-site (sibling subdomain) request is rejected on ambient auth.
  const browserSameSite = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: null,
    referer: null,
    secFetchSite: "same-site",
    contentType: "application/json",
    authKind: "cookie",
  });
  assert.equal(browserSameSite.ok, false);

  // Same-origin octet-stream passes for ambient auth.
  const browserOctet = checkCrossSiteRequest({
    method: "PUT",
    host: "darius.example.internal",
    origin: "https://darius.example.internal",
    referer: null,
    secFetchSite: "same-origin",
    contentType: "application/octet-stream",
    authKind: "cookie",
    bodyLength: 128,
  });
  assert.deepEqual(browserOctet, { ok: true });

  // Non-browser curl/CLI empty POST passes when origin, referer, and secFetchSite are absent.
  const cliEmptyPost = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: null,
    referer: null,
    secFetchSite: null,
    contentType: null,
    authKind: "tailnet_device",
    bodyLength: 0,
  });
  assert.deepEqual(cliEmptyPost, { ok: true });

  // Non-browser POST with a non-empty body and missing Content-Type fails closed.
  const cliNonEmptyMissingType = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: null,
    referer: null,
    secFetchSite: null,
    contentType: null,
    authKind: "tailnet_device",
    bodyLength: 24,
  });
  assert.equal(cliNonEmptyMissingType.ok, false);

  // Non-cross-site Bearer request is not blocked by ambient Content-Type restrictions.
  const bearerRequest = checkCrossSiteRequest({
    method: "POST",
    host: "darius.example.internal",
    origin: null,
    referer: null,
    secFetchSite: null,
    contentType: "text/plain",
    authKind: "bearer",
    bodyLength: 12,
  });
  assert.deepEqual(bearerRequest, { ok: true });
});

test("computeApprovalBindingHash produces deterministic canonical SHA-256 hashes", () => {
  const hashA = computeApprovalBindingHash({
    workspaceId: "ws_alpha",
    action: "accept",
    candleKey: "deploy:prod",
    nested: { z: true, a: [1, 2, 3] },
    ignored: undefined,
  });
  const hashB = computeApprovalBindingHash({
    nested: { a: [1, 2, 3], z: true },
    candleKey: "deploy:prod",
    action: "accept",
    workspaceId: "ws_alpha",
  });
  const hashDifferent = computeApprovalBindingHash({
    workspaceId: "ws_alpha",
    action: "answer",
    candleKey: "deploy:prod",
    nested: { a: [1, 2, 3], z: true },
  });

  assert.match(hashA, /^[0-9a-f]{64}$/u);
  assert.equal(hashA, hashB);
  assert.notEqual(hashA, hashDifferent);
});

test("WebAuthn PasskeyVerifier verifies ES256 and EdDSA assertions and blocks replay", () => {
  const verifier = new PasskeyVerifier();
  const rpId = "darius.example.internal";
  const origin = "https://darius.example.internal";
  const nowMs = Date.parse("2026-12-17T12:00:00.000Z");

  for (const algorithm of ["ES256", "EdDSA"] as const) {
    const bindingHash = computeApprovalBindingHash({
      workspaceId: "ws_alpha",
      candleKey: `candle:${algorithm}`,
      action: "accept",
    });
    const challenge = verifier.issueChallenge({
      rpId,
      bindingHash,
      purpose: "approve",
      ttlMs: 120_000,
      nowMs,
    });
    const bundle = createTestPasskeyAssertion({
      algorithm,
      rpId,
      origin,
      challengeB64Url: challenge.challengeB64Url,
      storedSignCount: 4,
      signCount: 5,
    });

    const verified = verifier.verifyAssertion({
      credential: bundle.credential,
      challenge,
      assertion: bundle.assertion,
      expectedOrigin: origin,
      expectedRpId: rpId,
      expectedBindingHash: bindingHash,
      expectedPurpose: "approve",
      nowMs: nowMs + 10_000,
    });
    assert.deepEqual(verified, { ok: true, newSignCount: 5 });

    // Stored challenge is now marked consumed and replay fails closed.
    const stored = verifier.getChallenge(challenge.challengeB64Url);
    assert.ok(stored !== null && stored.consumedAt !== null);
    const replay = verifier.verifyAssertion({
      credential: { ...bundle.credential, signCount: 5 },
      challenge,
      assertion: bundle.assertion,
      expectedOrigin: origin,
      expectedRpId: rpId,
      expectedBindingHash: bindingHash,
      nowMs: nowMs + 15_000,
    });
    assert.equal(replay.ok, false);
    if (!replay.ok) {
      assert.match(replay.error, /consumed/u);
    }
  }
});

test("WebAuthn verification rejects wrong challenge, wrong binding hash, expired challenge, rollback, missing UV, and bad keys", () => {
  const verifier = new PasskeyVerifier();
  const rpId = "darius.example.internal";
  const origin = "https://darius.example.internal";
  const nowMs = Date.parse("2026-12-17T12:00:00.000Z");
  const bindingHash = computeApprovalBindingHash({ workspaceId: "ws_alpha", action: "accept" });
  const otherBindingHash = computeApprovalBindingHash({ workspaceId: "ws_alpha", action: "out" });

  // 1. Wrong challenge signed inside clientDataJSON.
  const ch1 = verifier.issueChallenge({ rpId, bindingHash, purpose: "approve", nowMs });
  const wrongChallengeBundle = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId,
    origin,
    challengeB64Url: encodeBase64Url(Buffer.from("different-challenge-bytes-0123456789")),
  });
  const wrongChallengeRes = verifier.verifyAssertion({
    credential: wrongChallengeBundle.credential,
    challenge: ch1,
    assertion: wrongChallengeBundle.assertion,
    expectedOrigin: origin,
    expectedRpId: rpId,
    nowMs,
  });
  assert.equal(wrongChallengeRes.ok, false);

  // 2. Wrong binding hash (via expectedBindingHash and via tampered challenge record).
  const validBundle = createTestPasskeyAssertion({
    algorithm: "EdDSA",
    rpId,
    origin,
    challengeB64Url: ch1.challengeB64Url,
    storedSignCount: 0,
    signCount: 0,
  });
  const wrongExpectedBinding = verifier.verifyAssertion({
    credential: validBundle.credential,
    challenge: ch1,
    assertion: validBundle.assertion,
    expectedOrigin: origin,
    expectedRpId: rpId,
    expectedBindingHash: otherBindingHash,
    nowMs,
  });
  assert.equal(wrongExpectedBinding.ok, false);

  const tamperedBinding = verifier.verifyAssertion({
    credential: validBundle.credential,
    challenge: { ...ch1, bindingHash: otherBindingHash },
    assertion: validBundle.assertion,
    expectedOrigin: origin,
    expectedRpId: rpId,
    nowMs,
  });
  assert.equal(tamperedBinding.ok, false);

  // 3. Expired challenge fails closed.
  const expiredRes = verifier.verifyAssertion({
    credential: validBundle.credential,
    challenge: ch1,
    assertion: validBundle.assertion,
    expectedOrigin: origin,
    expectedRpId: rpId,
    nowMs: nowMs + 120_001,
  });
  assert.equal(expiredRes.ok, false);

  // 4. SignCount rollback (equal, lower, and drop-to-zero) fails closed; zero-to-zero passes.
  const ch2 = verifier.issueChallenge({ rpId, bindingHash, purpose: "approve", nowMs });
  const zeroCounter = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId,
    origin,
    challengeB64Url: ch2.challengeB64Url,
    storedSignCount: 0,
    signCount: 0,
  });
  assert.deepEqual(
    verifyPasskeyAssertion({
      credential: zeroCounter.credential,
      challenge: ch2,
      assertion: zeroCounter.assertion,
      expectedOrigin: origin,
      expectedRpId: rpId,
      nowMs,
    }),
    { ok: true, newSignCount: 0 },
  );

  for (const rollbackCount of [5, 3, 0]) {
    const rollbackBundle = createTestPasskeyAssertion({
      algorithm: "ES256",
      rpId,
      origin,
      challengeB64Url: ch2.challengeB64Url,
      storedSignCount: 5,
      signCount: rollbackCount,
    });
    const rollbackRes = verifyPasskeyAssertion({
      credential: rollbackBundle.credential,
      challenge: ch2,
      assertion: rollbackBundle.assertion,
      expectedOrigin: origin,
      expectedRpId: rpId,
      nowMs,
    });
    assert.equal(rollbackRes.ok, false);
    if (!rollbackRes.ok) {
      assert.match(rollbackRes.error, /signCount rollback/u);
    }
  }

  // 5. Missing UV bit (UP only: 0x01) and missing UP bit (UV only: 0x04) fail closed.
  const missingUv = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId,
    origin,
    challengeB64Url: ch2.challengeB64Url,
    flags: 0x01,
  });
  const missingUvRes = verifyPasskeyAssertion({
    credential: missingUv.credential,
    challenge: ch2,
    assertion: missingUv.assertion,
    expectedOrigin: origin,
    expectedRpId: rpId,
    nowMs,
  });
  assert.equal(missingUvRes.ok, false);
  if (!missingUvRes.ok) {
    assert.match(missingUvRes.error, /UV/u);
  }

  const missingUp = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId,
    origin,
    challengeB64Url: ch2.challengeB64Url,
    flags: 0x04,
  });
  const missingUpRes = verifyPasskeyAssertion({
    credential: missingUp.credential,
    challenge: ch2,
    assertion: missingUp.assertion,
    expectedOrigin: origin,
    expectedRpId: rpId,
    nowMs,
  });
  assert.equal(missingUpRes.ok, false);

  // 6. Wrong origin, crossOrigin flag, wrong clientData type, and tampered signature fail closed.
  const wrongOrigin = createTestPasskeyAssertion({
    algorithm: "EdDSA",
    rpId,
    origin: "https://evil.example.com",
    challengeB64Url: ch2.challengeB64Url,
  });
  assert.equal(
    verifyPasskeyAssertion({
      credential: wrongOrigin.credential,
      challenge: ch2,
      assertion: wrongOrigin.assertion,
      expectedOrigin: origin,
      expectedRpId: rpId,
      nowMs,
    }).ok,
    false,
  );

  const crossOrigin = createTestPasskeyAssertion({
    algorithm: "EdDSA",
    rpId,
    origin,
    challengeB64Url: ch2.challengeB64Url,
    crossOrigin: true,
  });
  assert.equal(
    verifyPasskeyAssertion({
      credential: crossOrigin.credential,
      challenge: ch2,
      assertion: crossOrigin.assertion,
      expectedOrigin: origin,
      expectedRpId: rpId,
      nowMs,
    }).ok,
    false,
  );

  const sigBytes = decodeBase64Url(zeroCounter.assertion.signatureB64Url);
  assert.ok(sigBytes !== null);
  const tamperedSig = Buffer.from(sigBytes);
  const lastIndex = tamperedSig.length - 1;
  const lastByte = tamperedSig[lastIndex];
  assert.ok(lastByte !== undefined);
  tamperedSig[lastIndex] = lastByte ^ 0xff;
  assert.equal(
    verifyPasskeyAssertion({
      credential: zeroCounter.credential,
      challenge: ch2,
      assertion: {
        ...zeroCounter.assertion,
        signatureB64Url: encodeBase64Url(tamperedSig),
      },
      expectedOrigin: origin,
      expectedRpId: rpId,
      nowMs,
    }).ok,
    false,
  );

  // 7. Key algorithm mismatch fails closed (Ed25519 key supplied for ES256 credential).
  const edPair = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  assert.equal(
    verifyPasskeyAssertion({
      credential: { ...zeroCounter.credential, publicKeyPem: edPair.publicKey },
      challenge: ch2,
      assertion: zeroCounter.assertion,
      expectedOrigin: origin,
      expectedRpId: rpId,
      nowMs,
    }).ok,
    false,
  );
});

test("canEnrollCredential enforces bootstrap secret for first key and existing assertion thereafter", () => {
  const verifier = new PasskeyVerifier();

  // First enrollment (existingCount === 0) requires valid bootstrap secret.
  assert.equal(canEnrollCredential(0, false, true), true);
  assert.equal(canEnrollCredential(0, false, false), false);
  assert.equal(canEnrollCredential(0, true, false), false);

  // Subsequent enrollments (existingCount >= 1) require valid assertion from an existing passkey.
  assert.equal(verifier.canEnrollCredential(1, false, true), false);
  assert.equal(verifier.canEnrollCredential(1, true, false), true);
  assert.equal(verifier.canEnrollCredential(2, true, true), true);

  // Invalid counts fail closed.
  assert.equal(canEnrollCredential(-1, true, true), false);
});

test("authenticateRequest enforces approverDevices and requirePasskeyForApprove scoping", () => {
  const store = new MemoryControlPlaneStore();
  const baseReq = {
    host: "darius.example.internal",
    remoteIp: "100.64.0.1",
    authorization: null,
  };

  // 1. Default config (neither approverDevices nor requirePasskeyForApprove) preserves existing approve scope.
  const defaultCfg: AuthConfig = {
    proxyIps: ["100.64.0.1"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["phone-1", "workstation-1"],
    vaultMasterKeyHex: MASTER_KEY,
  };
  const defaultRes = authenticateRequest({ ...baseReq, tailnetDevice: "workstation-1" }, defaultCfg, store);
  assert.equal(defaultRes.ok, true);
  if (defaultRes.ok) {
    assert.equal(defaultRes.principal.scope, "approve");
    assert.equal(defaultRes.principal.isHumanSession, true);
  }

  // 2. approverDevices limits approve/human session strictly to listed devices; workstations get order scope.
  const splitCfg: AuthConfig = {
    ...defaultCfg,
    approverDevices: ["phone-1"],
  };
  const phoneRes = authenticateRequest({ ...baseReq, tailnetDevice: "Phone-1" }, splitCfg, store);
  assert.equal(phoneRes.ok, true);
  if (phoneRes.ok) {
    assert.equal(phoneRes.principal.actorId, "device:phone-1");
    assert.equal(phoneRes.principal.scope, "approve");
    assert.equal(phoneRes.principal.isHumanSession, true);
  }
  const workstationRes = authenticateRequest({ ...baseReq, tailnetDevice: "workstation-1" }, splitCfg, store);
  assert.equal(workstationRes.ok, true);
  if (workstationRes.ok) {
    assert.equal(workstationRes.principal.actorId, "device:workstation-1");
    assert.equal(workstationRes.principal.scope, "order");
    assert.equal(workstationRes.principal.isHumanSession, false);
  }

  // 3. requirePasskeyForApprove downgrades ambient tailnet headers to order scope and marks step-up eligibility.
  const passkeyCfg: AuthConfig = {
    ...defaultCfg,
    approverDevices: ["phone-1"],
    requirePasskeyForApprove: true,
    webauthnRpId: "darius.example.internal",
  };
  const phoneStepUp = authenticateRequest({ ...baseReq, tailnetDevice: "phone-1" }, passkeyCfg, store);
  assert.equal(phoneStepUp.ok, true);
  if (phoneStepUp.ok) {
    assert.equal(phoneStepUp.principal.scope, "order");
    assert.equal(phoneStepUp.principal.isHumanSession, false);
    assert.equal(phoneStepUp.principal.canStepUpWithPasskey, true);
  }
  const workstationNoStepUp = authenticateRequest({ ...baseReq, tailnetDevice: "workstation-1" }, passkeyCfg, store);
  assert.equal(workstationNoStepUp.ok, true);
  if (workstationNoStepUp.ok) {
    assert.equal(workstationNoStepUp.principal.scope, "order");
    assert.equal(workstationNoStepUp.principal.isHumanSession, false);
    assert.equal(workstationNoStepUp.principal.canStepUpWithPasskey, false);
  }

  // 4. requirePasskeyForApprove without approverDevices allows step-up for any allowed device.
  const passkeyAnyDeviceCfg: AuthConfig = {
    ...defaultCfg,
    requirePasskeyForApprove: true,
  };
  const laptopStepUp = authenticateRequest({ ...baseReq, tailnetDevice: "workstation-1" }, passkeyAnyDeviceCfg, store);
  assert.equal(laptopStepUp.ok, true);
  if (laptopStepUp.ok) {
    assert.equal(laptopStepUp.principal.scope, "order");
    assert.equal(laptopStepUp.principal.isHumanSession, false);
    assert.equal(laptopStepUp.principal.canStepUpWithPasskey, true);
  }
});

test("encryptContextBlob and decryptContextBlob bind ciphertext via AAD and reject transplants", () => {
  const ctx: BlobEncryptionContext = {
    workspaceId: "ws_alpha",
    runId: "run_100",
    turnIndex: 2,
    attempt: 1,
    blobKind: "tool_output",
  };
  const plaintext = new TextEncoder().encode("sensitive turn stdout payload");
  const blob = encryptContextBlob(plaintext, MASTER_KEY, ctx);

  // Matching context decrypts cleanly.
  const decrypted = decryptContextBlob(blob, MASTER_KEY, ctx);
  assert.deepEqual(decrypted, plaintext);

  // Empty payload also round-trips cleanly.
  const emptyPlain = new Uint8Array(0);
  const emptyBlob = encryptContextBlob(emptyPlain, MASTER_KEY, ctx);
  assert.deepEqual(decryptContextBlob(emptyBlob, MASTER_KEY, ctx), emptyPlain);

  // Transplanting to another workspace, run, turnIndex, attempt, or blobKind fails GCM authentication.
  const transplantedContexts: readonly BlobEncryptionContext[] = [
    { ...ctx, workspaceId: "ws_beta" },
    { ...ctx, runId: "run_101" },
    { ...ctx, turnIndex: 3 },
    { ...ctx, attempt: 2 },
    { ...ctx, blobKind: "prompt_transcript" },
  ];
  for (const wrongCtx of transplantedContexts) {
    assert.throws(() => decryptContextBlob(blob, MASTER_KEY, wrongCtx));
  }

  // Delimiter-collision contexts remain distinct under canonical JSON AAD.
  const delimA: BlobEncryptionContext = {
    workspaceId: "ws:1",
    runId: "r",
    turnIndex: 0,
    attempt: 0,
    blobKind: "k",
  };
  const delimB: BlobEncryptionContext = {
    workspaceId: "ws",
    runId: "1:r",
    turnIndex: 0,
    attempt: 0,
    blobKind: "k",
  };
  const delimBlob = encryptContextBlob(plaintext, MASTER_KEY, delimA);
  assert.throws(() => decryptContextBlob(delimBlob, MASTER_KEY, delimB));

  // Context-bound ciphertext cannot be decrypted without AAD via decryptVaultSecret, and vice versa.
  assert.throws(() => decryptVaultSecret(blob, MASTER_KEY));
  const plainVaultBlob = encryptVaultSecret("provider-key", MASTER_KEY);
  assert.throws(() => decryptContextBlob(plainVaultBlob, MASTER_KEY, ctx));
});

async function sendRawUpgradeRequest(port: number, extraHeaders: readonly string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let response = "";
    socket.on("connect", () => {
      const lines = [
        "GET /v2/ws/worker HTTP/1.1",
        `Host: 127.0.0.1:${String(port)}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version: 13",
        ...extraHeaders,
        "",
        "",
      ];
      socket.write(lines.join("\r\n"));
    });
    socket.on("data", (chunk: Buffer) => {
      response += chunk.toString("utf8");
      if (response.includes("\r\n\r\n")) {
        socket.destroy();
      }
    });
    socket.on("close", () => resolve(response));
    socket.on("error", (err) => {
      if (response.length > 0) {
        resolve(response);
        return;
      }
      reject(err);
    });
  });
}

test("CSWSH guard rejects /v2/ws/worker WebSocket upgrades with browser Origin or cross-site Sec-Fetch-Site", async () => {
  const cp = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    tickIntervalMs: 60_000,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: ["127.0.0.1"],
      allowedDevices: ["workstation-1"],
      vaultMasterKeyHex: MASTER_KEY,
    },
  });

  try {
    const evilOriginRes = await sendRawUpgradeRequest(cp.port, ["Origin: https://evil.example"]);
    assert.match(evilOriginRes, /^HTTP\/1\.1 403 Forbidden/u);

    const sameOriginBrowserRes = await sendRawUpgradeRequest(cp.port, [
      `Origin: http://127.0.0.1:${String(cp.port)}`,
    ]);
    assert.match(sameOriginBrowserRes, /^HTTP\/1\.1 403 Forbidden/u);

    const crossSiteRes = await sendRawUpgradeRequest(cp.port, ["Sec-Fetch-Site: cross-site"]);
    assert.match(crossSiteRes, /^HTTP\/1\.1 403 Forbidden/u);

    const machineWorkerRes = await sendRawUpgradeRequest(cp.port, []);
    assert.match(machineWorkerRes, /^HTTP\/1\.1 101 Switching Protocols/u);
  } finally {
    await cp.close();
  }
});

test("Bay executor strips credentials on 302 cross-origin redirect and fails closed on consumed approvals", async () => {
  const nowMs = Date.parse("2026-12-17T12:00:00.000Z");
  const expiresAt = "2026-12-17T13:00:00.000Z";
  const body = JSON.stringify({ status: "ship" });
  const initialUrl = "https://api-a.example/v1/write";
  const payloadHash = computeApprovalPayloadHash({
    capability: "http.write",
    method: "POST",
    url: initialUrl,
    credentialLabel: "partner-secret",
    finalPayloadBytes: body,
    attempt: 1,
    expiresAt,
  });

  const observedHops: { readonly host: string; readonly auth: string | null }[] = [];
  const redirectRes = await executeApprovedWriteOnBay({
    request: {
      approvalId: "apr_redirect_strip",
      workspaceId: "ws_alpha",
      runId: "run_1",
      attempt: 1,
      capability: "http.write",
      method: "POST",
      url: initialUrl,
      credentialLabel: "partner-secret",
      contentType: "application/json",
      finalPayloadBytes: body,
      sourceEventIds: ["ev_1"],
      expiresAt,
    },
    approvalRecord: {
      id: "apr_redirect_strip",
      workspaceId: "ws_alpha",
      djinnId: "dj_1",
      runId: "run_1",
      capability: "http.write",
      summary: "Write",
      status: "approved",
      resolvedBy: "passkey:cred_1",
      resolvedVia: "web",
      resolutionNote: null,
      trustedEventId: "ev_t1",
      createdAt: "2026-12-17T11:00:00.000Z",
      resolvedAt: "2026-12-17T11:01:00.000Z",
      consumedAt: null,
    },
    currentRunAttempt: 1,
    expectedPayloadSha256: payloadHash,
    resolveCredentialHeaders: () => [{ name: "authorization", value: "Bearer host-a-secret" }],
    fetchFn: async (input, init) => {
      const target = input instanceof URL ? input : new URL(input);
      const headers = new Headers(init?.headers);
      observedHops.push({ host: target.hostname, auth: headers.get("authorization") });
      if (target.hostname === "api-a.example") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://api-b.example/v1/target" },
        });
      }
      return new Response("ok", { status: 200 });
    },
    allowedDomains: ["api-a.example", "api-b.example"],
    nowMs,
    consumedApprovals: new Set<string>(),
  });

  assert.equal(redirectRes.ok, true);
  assert.deepEqual(observedHops, [
    { host: "api-a.example", auth: "Bearer host-a-secret" },
    { host: "api-b.example", auth: null },
  ]);

  // Entry guard rejects an ApprovalRecord with consumedAt already populated.
  const preConsumedRes = await executeApprovedWriteOnBay({
    request: {
      approvalId: "apr_already_used",
      workspaceId: "ws_alpha",
      runId: "run_1",
      attempt: 1,
      capability: "http.write",
      method: "POST",
      url: initialUrl,
      credentialLabel: "partner-secret",
      contentType: "application/json",
      finalPayloadBytes: body,
      sourceEventIds: [],
      expiresAt,
    },
    approvalRecord: {
      id: "apr_already_used",
      workspaceId: "ws_alpha",
      djinnId: "dj_1",
      runId: "run_1",
      capability: "http.write",
      summary: "Write",
      status: "approved",
      resolvedBy: "passkey:cred_1",
      resolvedVia: "web",
      resolutionNote: null,
      trustedEventId: "ev_t1",
      createdAt: "2026-12-17T11:00:00.000Z",
      resolvedAt: "2026-12-17T11:01:00.000Z",
      consumedAt: "2026-12-17T11:05:00.000Z",
    },
    currentRunAttempt: 1,
    expectedPayloadSha256: payloadHash,
    resolveCredentialHeaders: () => [],
    fetchFn: async () => new Response("ok", { status: 200 }),
    allowedDomains: ["api-a.example"],
    nowMs,
    consumedApprovals: new Set<string>(),
  });
  assert.equal(preConsumedRes.ok, false);
  assert.equal(preConsumedRes.status, 409);
});

test("PasskeyVerifier fails closed on unissued challenges, prunes expired challenges, and Bearer auth sets canStepUpWithPasskey", () => {
  const verifier = new PasskeyVerifier();
  const rpId = "darius.example.internal";
  const origin = "https://darius.example.internal";
  const nowMs = Date.parse("2026-12-17T12:00:00.000Z");

  const forgedChallenge = {
    challengeB64Url: encodeBase64Url(Buffer.from("attacker-chosen-challenge-012345")),
    rpId,
    bindingHash: computeApprovalBindingHash({ action: "approve" }),
    purpose: "approve" as const,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + 60_000).toISOString(),
    consumedAt: null,
  };
  const forgedBundle = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId,
    origin,
    challengeB64Url: forgedChallenge.challengeB64Url,
  });

  const forgedRes = verifier.verifyAssertion({
    credential: forgedBundle.credential,
    challenge: forgedChallenge,
    assertion: forgedBundle.assertion,
    expectedOrigin: origin,
    expectedRpId: rpId,
    nowMs,
  });
  assert.equal(forgedRes.ok, false);
  if (!forgedRes.ok) {
    assert.match(forgedRes.error, /unknown or expired challenge/u);
  }

  // issueChallenge prunes expired challenges automatically.
  const expiring = verifier.issueChallenge({
    rpId,
    bindingHash: computeApprovalBindingHash({ step: 1 }),
    purpose: "approve",
    ttlMs: 1_000,
    nowMs,
  });
  assert.notEqual(verifier.getChallenge(expiring.challengeB64Url), null);
  verifier.issueChallenge({
    rpId,
    bindingHash: computeApprovalBindingHash({ step: 2 }),
    purpose: "approve",
    ttlMs: 10_000,
    nowMs: nowMs + 5_000,
  });
  assert.equal(verifier.getChallenge(expiring.challengeB64Url), null);

  // Non-human Bearer tokens receive canStepUpWithPasskey: false; human Bearer tokens receive true.
  const store = new MemoryControlPlaneStore();
  store.addApiToken({
    id: "tok_bot",
    label: "worker-bot",
    tokenHash: hashApiToken("bot-secret"),
    scope: "order",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });
  store.addApiToken({
    id: "tok_human",
    label: "human-cli",
    tokenHash: hashApiToken("human-secret"),
    scope: "approve",
    isHuman: true,
    workspaceId: null,
    revokedAt: null,
  });
  const cfg: AuthConfig = {
    proxyIps: ["100.64.0.1"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["phone-1"],
    vaultMasterKeyHex: MASTER_KEY,
  };
  const botAuth = authenticateRequest(
    { host: "darius.example.internal", remoteIp: "127.0.0.1", authorization: "Bearer bot-secret", tailnetDevice: null },
    cfg,
    store,
  );
  assert.equal(botAuth.ok, true);
  if (botAuth.ok) {
    assert.equal(botAuth.principal.canStepUpWithPasskey, false);
  }
  const humanAuth = authenticateRequest(
    { host: "darius.example.internal", remoteIp: "127.0.0.1", authorization: "Bearer human-secret", tailnetDevice: null },
    cfg,
    store,
  );
  assert.equal(humanAuth.ok, true);
  if (humanAuth.ok) {
    assert.equal(humanAuth.principal.canStepUpWithPasskey, true);
  }
});

test("canAuthorizeOperation blocks workspace-to-global escalation and validateReadOnlyMemorySql rejects comments and unbalanced parens", () => {
  // Workspace-scoped token cannot authorize global (targetWorkspaceId: null) operations.
  assert.equal(
    canAuthorizeOperation({
      heldScope: "approve",
      isHumanSession: true,
      operation: "policy.write",
      tokenWorkspaceId: "ws_a",
      targetWorkspaceId: null,
    }),
    false,
  );
  assert.equal(
    canAuthorizeOperation({
      heldScope: "read",
      isHumanSession: false,
      operation: "fleet.read",
      tokenWorkspaceId: "ws_a",
      targetWorkspaceId: null,
    }),
    false,
  );

  // SQL guard rejects line comments, block comments, and unbalanced parentheses.
  assert.equal(validateReadOnlyMemorySql("SELECT * FROM v_trusted_rulings -- bypass").ok, false);
  assert.equal(validateReadOnlyMemorySql("SELECT * FROM v_trusted_rulings /* comment */").ok, false);
  assert.equal(validateReadOnlyMemorySql("SELECT * FROM v_trusted_rulings */").ok, false);
  assert.equal(validateReadOnlyMemorySql("SELECT * FROM v_trusted_rulings) AS q").ok, false);
  assert.equal(validateReadOnlyMemorySql("SELECT * FROM (SELECT 1 FROM v_trusted_rulings").ok, false);
  assert.equal(
    validateReadOnlyMemorySql("SELECT * FROM v_trusted_rulings) UNION ALL (SELECT * FROM v_trusted_rulings").ok,
    false,
  );

  // Parentheses inside single-quoted SQL string literals remain valid.
  assert.equal(
    validateReadOnlyMemorySql("SELECT * FROM v_trusted_rulings WHERE ruling_note = 'ok ) value'").ok,
    true,
  );
  assert.equal(
    validateReadOnlyMemorySql("SELECT * FROM v_trusted_rulings WHERE ruling_note = 'it''s (balanced'").ok,
    true,
  );
});

test("PostgresControlPlaneStore fails closed on null consumeApprovalOnce result and avoids ghost journal entries on DB error", () => {
  let failJournalInsert = false;
  const driver: SyncSqlDriver = {
    exec(sql: string): void {
      if (failJournalInsert && sql.includes("INSERT INTO run_journal")) {
        throw new Error("simulated postgres write failure");
      }
    },
    queryJsonValue(sql: string) {
      if (sql === HYDRATE_ALL_SQL) {
        return {
          approvals: [
            {
              id: "apr_pg_null",
              workspace_id: "ws_alpha",
              djinn_id: "dj_1",
              run_id: "run_1",
              capability: "http.write",
              summary: "Test",
              status: "approved",
              resolved_by: "passkey:cred_1",
              resolved_via: "web",
              resolution_note: null,
              trusted_event_id: "ev_1",
              created_at: "2026-12-17T00:00:00Z",
              resolved_at: "2026-12-17T00:01:00Z",
              consumed_at: null,
            },
          ],
        };
      }
      // Return null for consumeApprovalOnce query to simulate DB failure/empty response.
      return null;
    },
  };

  const pgStore = new PostgresControlPlaneStore(driver);
  const consumed = pgStore.consumeApprovalOnce("apr_pg_null", "2026-12-17T00:02:00Z");
  assert.equal(consumed, null);
  assert.equal(pgStore.getApproval("apr_pg_null")?.consumedAt, null);

  failJournalInsert = true;
  assert.throws(
    () =>
      pgStore.appendJournalEntry({
        id: "rj_fail_1",
        runId: "run_1",
        workspaceId: "ws_alpha",
        attempt: 1,
        turnIndex: 1,
        trustLabel: "untrusted_internal",
        sourceEventIds: [],
        wipCommitSha: null,
        bundleBlobId: null,
        cassetteBlobId: null,
        encryptedExchangeJson: { format: "aes-256-gcm-v1" },
        costUsd: 0.01,
        createdAt: "2026-12-17T00:02:00Z",
      }),
    /simulated postgres write failure/u,
  );
  assert.equal(pgStore.listJournalEntries("run_1", 1).length, 0);
});

test("GET /v2/auth/passkeys exposes policy metadata and DELETE /v2/auth/passkeys/:id enforces passkey step-up and anti-lockout", async () => {
  const store = new MemoryControlPlaneStore();
  const verifier = new PasskeyVerifier();
  const rpId = "darius.example.internal";
  const origin = "https://darius.example.internal";
  const bootstrapSecret = "bootstrap-secret-value-xyz";
  const deps = {
    store,
    authConfig: {
      proxyIps: ["100.64.0.1"],
      allowedHosts: [rpId],
      allowedDevices: ["phone-1"],
      requirePasskeyForApprove: true,
      webauthnRpId: rpId,
      vaultMasterKeyHex: MASTER_KEY,
    },
    eventsHub: new McpEventsHub(),
    passkeyVerifier: verifier,
    passkeyBootstrapSecret: bootstrapSecret,
  };
  const baseReq = {
    host: rpId,
    remoteIp: "100.64.0.1",
    origin,
    secFetchSite: "same-origin",
    contentType: "application/json",
    authorization: null,
    tailnetDevice: "phone-1",
  };

  // GET /v2/auth/passkeys returns policy metadata without leaking bootstrapSecret.
  const listBefore = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/auth/passkeys", body: "" }, deps);
  assert.equal(listBefore.status, 200);
  assert.equal(listBefore.body.requirePasskeyForApprove, true);
  assert.equal(listBefore.body.rpId, rpId);
  assert.equal(listBefore.body.bootstrapConfigured, true);
  assert.equal(listBefore.body.canStepUp, true);
  assert.ok(!JSON.stringify(listBefore.body).includes(bootstrapSecret));

  // Enroll first passkey with bootstrapSecret.
  const key1 = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const reg1 = await handleControlPlaneRequest(
    {
      ...baseReq,
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      body: JSON.stringify({
        id: "cred_first_1",
        label: "Phone 1",
        algorithm: "ES256",
        publicKeyPem: key1.publicKey,
        bootstrapSecret,
      }),
    },
    deps,
  );
  assert.equal(reg1.status, 201);

  // DELETE without assertion is rejected (403).
  const delNoAssertion = await handleControlPlaneRequest(
    { ...baseReq, method: "DELETE", path: "/v2/auth/passkeys/cred_first_1", body: JSON.stringify({}) },
    deps,
  );
  assert.equal(delNoAssertion.status, 403);

  // DELETE last remaining passkey with valid assertion is blocked with 409 anti-lockout.
  const chLast = await handleControlPlaneRequest(
    {
      ...baseReq,
      method: "POST",
      path: "/v2/auth/passkeys/challenge",
      body: JSON.stringify({
        purpose: "approve",
        bindingFields: { operation: "passkey.revoke", credentialId: "cred_first_1" },
      }),
    },
    deps,
  );
  assert.equal(chLast.status, 200);
  const lastAssertion = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId,
    origin,
    challengeB64Url: String(chLast.body.challengeB64Url),
    credentialId: "cred_first_1",
    publicKeyPem: key1.publicKey,
    privateKeyPem: key1.privateKey,
    signCount: 1,
  });
  const delLast = await handleControlPlaneRequest(
    {
      ...baseReq,
      method: "DELETE",
      path: "/v2/auth/passkeys/cred_first_1",
      body: JSON.stringify({
        challengeB64Url: chLast.body.challengeB64Url,
        expectedOrigin: origin,
        passkeyAssertion: lastAssertion.assertion,
      }),
    },
    deps,
  );
  assert.equal(delLast.status, 409);
  assert.ok(store.getPasskeyCredential("cred_first_1") !== null);

  // Enroll second passkey authorized by first passkey, then revoke second passkey cleanly.
  const key2 = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const chReg2 = await handleControlPlaneRequest(
    {
      ...baseReq,
      method: "POST",
      path: "/v2/auth/passkeys/challenge",
      body: JSON.stringify({
        purpose: "register",
        bindingFields: {
          operation: "passkey.register",
          id: "cred_second_2",
          algorithm: "EdDSA",
          publicKeyPem: key2.publicKey,
          label: "Laptop 2",
        },
      }),
    },
    deps,
  );
  assert.equal(chReg2.status, 200);
  const reg2Assertion = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId,
    origin,
    challengeB64Url: String(chReg2.body.challengeB64Url),
    credentialId: "cred_first_1",
    publicKeyPem: key1.publicKey,
    privateKeyPem: key1.privateKey,
    signCount: 2,
  });
  const reg2 = await handleControlPlaneRequest(
    {
      ...baseReq,
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      body: JSON.stringify({
        id: "cred_second_2",
        label: "Laptop 2",
        algorithm: "EdDSA",
        publicKeyPem: key2.publicKey,
        challengeB64Url: chReg2.body.challengeB64Url,
        expectedOrigin: origin,
        existingPasskeyAssertion: reg2Assertion.assertion,
      }),
    },
    deps,
  );
  assert.equal(reg2.status, 201);
  assert.equal(store.listPasskeyCredentials().length, 2);

  const chDel2 = await handleControlPlaneRequest(
    {
      ...baseReq,
      method: "POST",
      path: "/v2/auth/passkeys/challenge",
      body: JSON.stringify({
        purpose: "approve",
        bindingFields: { operation: "passkey.revoke", credentialId: "cred_second_2" },
      }),
    },
    deps,
  );
  const del2Assertion = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId,
    origin,
    challengeB64Url: String(chDel2.body.challengeB64Url),
    credentialId: "cred_first_1",
    publicKeyPem: key1.publicKey,
    privateKeyPem: key1.privateKey,
    signCount: 3,
  });
  const del2 = await handleControlPlaneRequest(
    {
      ...baseReq,
      method: "DELETE",
      path: "/v2/auth/passkeys/cred_second_2",
      body: JSON.stringify({
        challengeB64Url: chDel2.body.challengeB64Url,
        expectedOrigin: origin,
        passkeyAssertion: del2Assertion.assertion,
      }),
    },
    deps,
  );
  assert.equal(del2.status, 200);
  assert.equal(del2.body.deleted, true);
  assert.equal(store.getPasskeyCredential("cred_second_2"), null);
  assert.equal(store.listPasskeyCredentials().length, 1);

  // Verify PostgresControlPlaneStore emits DELETE SQL for deletePasskeyCredential.
  const executedSql: string[] = [];
  const pgDriver: SyncSqlDriver = {
    exec(sql: string) {
      executedSql.push(sql);
    },
    queryJsonValue(sql: string) {
      if (sql === HYDRATE_ALL_SQL) {
        return {
          webauthn_credentials: [
            {
              id: "cred_pg_1",
              label: "PG Key",
              rp_id: rpId,
              algorithm: "ES256",
              public_key_pem: key1.publicKey,
              sign_count: 0,
              created_at: "2026-12-17T00:00:00Z",
              last_used_at: null,
            },
          ],
        };
      }
      return null;
    },
  };
  const pgStore = new PostgresControlPlaneStore(pgDriver);
  assert.equal(pgStore.deletePasskeyCredential("cred_pg_1"), true);
  assert.equal(pgStore.getPasskeyCredential("cred_pg_1"), null);
  assert.ok(executedSql.some((s) => s.includes("DELETE FROM webauthn_credentials WHERE id = 'cred_pg_1'")));
});
