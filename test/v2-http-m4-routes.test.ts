import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { isJsonRecord, isString } from "../src/v2/contracts/json.ts";
import { encryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { computeApprovalPayloadHash } from "../src/v2/control-plane/causal-kernel.ts";
import {
  createControlPlaneNodeHandler,
  handleControlPlaneRequest,
  type ControlPlaneDeps,
} from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore, type RunRecord } from "../src/v2/control-plane/store.ts";
import {
  computeApprovalBindingHash,
  createTestPasskeyAssertion,
  PasskeyVerifier,
  type ApprovalBindingFields,
} from "../src/v2/control-plane/webauthn.ts";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const BOOTSTRAP_SECRET = "bootstrap-passkey-enrollment-secret-v2";

interface TestKeyPair {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

interface TestFixtureOptions {
  readonly requirePasskeyForApprove?: boolean;
  readonly approverDevices?: readonly string[];
  readonly allowedHosts?: readonly string[];
  readonly proxyIps?: readonly string[];
  readonly webauthnRpId?: string | null;
  readonly passkeyBootstrapSecret?: string | null;
  readonly bayWriteFetchFn?: typeof fetch;
  readonly bayWriteAllowedDomains?: readonly string[];
}

interface TestFixture {
  readonly store: MemoryControlPlaneStore;
  readonly eventsHub: McpEventsHub;
  readonly authConfig: AuthConfig;
  readonly passkeyVerifier: PasskeyVerifier;
  readonly deps: ControlPlaneDeps;
}

interface LiveTestServer {
  readonly server: Server;
  readonly baseUrl: string;
  readonly hostHeader: string;
  close(): Promise<void>;
}

interface ApproveStepUpProof {
  readonly challengeB64Url: string;
  readonly passkeyAssertion: ReturnType<typeof createTestPasskeyAssertion>["assertion"];
}

function generateKeyPair(algorithm: "ES256" | "EdDSA"): TestKeyPair {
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

function makeFixture(overrides?: TestFixtureOptions): TestFixture {
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_alpha",
    slug: "alpha",
    displayName: "Alpha Workspace",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 25,
    createdAt: "2026-12-17T00:00:00.000Z",
  });
  store.upsertWorkspace({
    id: "ws_beta",
    slug: "beta",
    displayName: "Beta Workspace",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 25,
    createdAt: "2026-12-17T00:00:00.000Z",
  });
  store.addApiToken({
    id: "tok_read",
    label: "reader",
    tokenHash: hashApiToken("read-token-plain"),
    scope: "read",
    isHuman: false,
    workspaceId: "ws_alpha",
    revokedAt: null,
  });
  store.addApiToken({
    id: "tok_order",
    label: "worker-order",
    tokenHash: hashApiToken("order-token-plain"),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_alpha",
    revokedAt: null,
  });

  const encryptedGemini = encryptVaultSecret("fake-gemini-key", MASTER_KEY);
  store.upsertWorkspaceKey({
    id: "key_gemini",
    workspaceId: "ws_alpha",
    provider: "gemini",
    label: "default-gemini",
    ciphertextHex: encryptedGemini.ciphertextHex,
    nonceHex: encryptedGemini.nonceHex,
    tagHex: encryptedGemini.tagHex,
    monthlyBudgetUsd: 100,
    updatedAt: "2026-12-17T00:00:00.000Z",
  });

  const authConfig: AuthConfig = {
    proxyIps: overrides?.proxyIps ?? ["100.64.0.1", "127.0.0.1"],
    allowedHosts: overrides?.allowedHosts ?? ["darius.example.internal"],
    allowedDevices: ["phone-1", "laptop-1"],
    approverDevices: overrides?.approverDevices,
    requirePasskeyForApprove: overrides?.requirePasskeyForApprove ?? false,
    webauthnRpId: overrides?.webauthnRpId ?? "darius.example.internal",
    vaultMasterKeyHex: MASTER_KEY,
  };
  const eventsHub = new McpEventsHub(16);
  const passkeyVerifier = new PasskeyVerifier();
  const deps: ControlPlaneDeps = {
    store,
    authConfig,
    eventsHub,
    passkeyVerifier,
    passkeyBootstrapSecret: overrides?.passkeyBootstrapSecret ?? BOOTSTRAP_SECRET,
    bayWriteFetchFn: overrides?.bayWriteFetchFn,
    bayWriteAllowedDomains: overrides?.bayWriteAllowedDomains,
  };
  return { store, eventsHub, authConfig, passkeyVerifier, deps };
}

function isAddressInfo(addr: string | AddressInfo | null): addr is AddressInfo {
  return addr !== null && typeof addr !== "string";
}

async function startNodeHandlerServer(deps: ControlPlaneDeps): Promise<LiveTestServer> {
  const server = createServer(createControlPlaneNodeHandler(deps));
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  assert.ok(isAddressInfo(addr));
  const hostHeader = `127.0.0.1:${String(addr.port)}`;
  return {
    server,
    baseUrl: `http://${hostHeader}`,
    hostHeader,
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err === undefined ? resolve() : reject(err)));
      });
    },
  };
}

test("CSRF guard rejects cross-site, mismatched Origin, and plain/untyped ambient POSTs over live HTTP server", async () => {
  const fixture = makeFixture({
    allowedHosts: ["127.0.0.1"],
    proxyIps: ["127.0.0.1"],
  });
  const live = await startNodeHandlerServer(fixture.deps);

  try {
    const payload = JSON.stringify({
      workspaceId: "ws_alpha",
      key: "csrf:check",
      title: "CSRF Test",
      body: "Checking guard",
      severity: "low",
    });

    // 1. Plain-text Content-Type on ambient tailnet auth is rejected with 403.
    const plainRes = await fetch(`${live.baseUrl}/v2/candles/light`, {
      method: "POST",
      headers: {
        "x-tailnet-device": "phone-1",
        "content-type": "text/plain",
      },
      body: payload,
    });
    assert.equal(plainRes.status, 403);

    // 2. Missing Content-Type with non-empty body on ambient auth is rejected with 403.
    const noCtRes = await fetch(`${live.baseUrl}/v2/candles/light`, {
      method: "POST",
      headers: {
        "x-tailnet-device": "phone-1",
      },
      body: Buffer.from(payload, "utf8"),
    });
    assert.equal(noCtRes.status, 403);

    // 3. Cross-site Sec-Fetch-Site is rejected with 403 even with application/json.
    const crossSiteRes = await fetch(`${live.baseUrl}/v2/candles/light`, {
      method: "POST",
      headers: {
        "x-tailnet-device": "phone-1",
        "content-type": "application/json",
        "sec-fetch-site": "cross-site",
      },
      body: payload,
    });
    assert.equal(crossSiteRes.status, 403);

    // 4. Mismatched Origin header is rejected with 403.
    const badOriginRes = await fetch(`${live.baseUrl}/v2/candles/light`, {
      method: "POST",
      headers: {
        "x-tailnet-device": "phone-1",
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: payload,
    });
    assert.equal(badOriginRes.status, 403);

    // 5. Same-origin JSON POST succeeds with 200.
    const okPost = await fetch(`${live.baseUrl}/v2/candles/light`, {
      method: "POST",
      headers: {
        "x-tailnet-device": "phone-1",
        "content-type": "application/json",
        origin: live.baseUrl,
        "sec-fetch-site": "same-origin",
      },
      body: payload,
    });
    assert.equal(okPost.status, 200);

    // 6. Safe GET succeeds without Content-Type.
    const okGet = await fetch(`${live.baseUrl}/v2/dashboard`, {
      method: "GET",
      headers: { "x-tailnet-device": "phone-1" },
    });
    assert.equal(okGet.status, 200);
  } finally {
    await live.close();
  }
});

test("WebAuthn passkey enrollment and requirePasskeyForApprove step-up protect all five approval routes", async () => {
  const fixture = makeFixture({
    requirePasskeyForApprove: true,
    approverDevices: ["phone-1"],
  });
  const { store, deps } = fixture;

  const basePhoneReq = {
    host: "darius.example.internal",
    remoteIp: "100.64.0.1",
    authorization: null,
    tailnetDevice: "phone-1",
    origin: "https://darius.example.internal",
    secFetchSite: "same-origin",
    contentType: "application/json",
  };

  // Seed Candle, Approval, and Job for step-up checks.
  store.upsertCandle({
    id: "cnd_passkey",
    workspaceId: "ws_alpha",
    key: "deploy:prod",
    title: "Prod deploy?",
    body: "Need operator ruling",
    severity: "high",
    state: "lit",
    owningDjinnId: null,
    sourceRunId: null,
    answerText: null,
    trustedEventId: null,
    litAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
  });
  store.createApproval({
    id: "apr_passkey",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    runId: "run_1",
    capability: "http.write",
    summary: "Post release note",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    resolvedAt: null,
  });
  store.upsertJob({
    id: "job_nightly",
    workspaceId: "ws_alpha",
    djinnId: null,
    slug: "nightly-check",
    title: "Nightly Check",
    triggerKind: "vigil",
    scheduleCron: "0 * * * *",
    checkCommand: "true",
    isolationOverride: null,
    readsUntrustedExt: false,
    paused: false,
    blockedReason: null,
    consecutiveSameFailures: 0,
    lastFailureReason: null,
    nextDueAt: "2026-12-17T01:00:00.000Z",
  });

  // 1. First passkey enrollment fails closed without a valid bootstrapSecret.
  const key1 = generateKeyPair("ES256");
  const badBootstrap = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      body: JSON.stringify({
        id: "cred_primary",
        label: "Primary Phone Key",
        algorithm: "ES256",
        publicKeyPem: key1.publicKeyPem,
        bootstrapSecret: "wrong-secret",
      }),
    },
    deps,
  );
  assert.equal(badBootstrap.status, 403);

  // 2. First passkey enrollment succeeds with valid bootstrapSecret.
  const firstEnroll = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      body: JSON.stringify({
        id: "cred_primary",
        label: "Primary Phone Key",
        algorithm: "ES256",
        publicKeyPem: key1.publicKeyPem,
        bootstrapSecret: BOOTSTRAP_SECRET,
      }),
    },
    deps,
  );
  assert.equal(firstEnroll.status, 201);

  // Workspace-scoped read token cannot access global GET /v2/auth/passkeys (403).
  const scopedListDenied = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/auth/passkeys",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(scopedListDenied.status, 403);

  // Global caller GET /v2/auth/passkeys lists metadata and never exposes publicKeyPem.
  const listKeys = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "GET",
      path: "/v2/auth/passkeys",
      body: "",
    },
    deps,
  );
  assert.equal(listKeys.status, 200);
  assert.doesNotMatch(JSON.stringify(listKeys.body), /BEGIN PUBLIC KEY/u);

  // 3. Second enrollment cannot reuse bootstrapSecret alone; requires existing passkey assertion.
  const key2 = generateKeyPair("EdDSA");
  const key3 = generateKeyPair("EdDSA");
  const secondNoAssertion = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      body: JSON.stringify({
        id: "cred_backup",
        label: "Backup Ed25519 Key",
        algorithm: "EdDSA",
        publicKeyPem: key2.publicKeyPem,
        bootstrapSecret: BOOTSTRAP_SECRET,
      }),
    },
    deps,
  );
  assert.equal(secondNoAssertion.status, 403);

  // Issue a register challenge bound server-side to the exact new passkey fields and sign it with cred_primary.
  const regBindingFields: ApprovalBindingFields = {
    operation: "passkey.register",
    id: "cred_backup",
    algorithm: "EdDSA",
    publicKeyPem: key2.publicKeyPem,
    label: "Backup Ed25519 Key",
  };
  const regChallengeRes = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/challenge",
      body: JSON.stringify({ purpose: "register", bindingFields: regBindingFields }),
    },
    deps,
  );
  assert.equal(regChallengeRes.status, 200);
  assert.ok(isJsonRecord(regChallengeRes.body) && isString(regChallengeRes.body.challengeB64Url));
  const regChallenge = regChallengeRes.body.challengeB64Url;

  let nextSignCount = 1;
  const regAssertion = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId: "darius.example.internal",
    origin: "https://darius.example.internal",
    challengeB64Url: regChallenge,
    credentialId: "cred_primary",
    privateKeyPem: key1.privateKeyPem,
    publicKeyPem: key1.publicKeyPem,
    signCount: nextSignCount,
  }).assertion;
  nextSignCount += 1;

  // Swapping publicKeyPem fails closed (403) even if the caller passes forged bindingFields.
  const swappedKeyEnroll = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      body: JSON.stringify({
        id: "cred_backup",
        label: "Backup Ed25519 Key",
        algorithm: "EdDSA",
        publicKeyPem: key3.publicKeyPem,
        challengeB64Url: regChallenge,
        existingPasskeyAssertion: regAssertion,
        bindingFields: regBindingFields,
      }),
    },
    deps,
  );
  assert.equal(swappedKeyEnroll.status, 403);
  assert.equal(store.listPasskeyCredentials().length, 1);

  const secondEnroll = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      body: JSON.stringify({
        id: "cred_backup",
        label: "Backup Ed25519 Key",
        algorithm: "EdDSA",
        publicKeyPem: key2.publicKeyPem,
        challengeB64Url: regChallenge,
        existingPasskeyAssertion: regAssertion,
      }),
    },
    deps,
  );
  assert.equal(secondEnroll.status, 201);
  assert.equal(store.listPasskeyCredentials().length, 2);
  assert.equal(store.getPasskeyCredential("cred_primary")?.signCount, 1);

  async function issueApproveAssertion(bindingFields: ApprovalBindingFields): Promise<ApproveStepUpProof> {
    const chalRes = await handleControlPlaneRequest(
      {
        ...basePhoneReq,
        method: "POST",
        path: "/v2/auth/passkeys/challenge",
        body: JSON.stringify({ purpose: "approve", bindingFields }),
      },
      deps,
    );
    assert.equal(chalRes.status, 200);
    assert.ok(isJsonRecord(chalRes.body) && isString(chalRes.body.challengeB64Url));
    assert.equal(chalRes.body.bindingHash, computeApprovalBindingHash(bindingFields));
    const challengeB64Url = chalRes.body.challengeB64Url;
    const bundle = createTestPasskeyAssertion({
      algorithm: "ES256",
      rpId: "darius.example.internal",
      origin: "https://darius.example.internal",
      challengeB64Url,
      credentialId: "cred_primary",
      privateKeyPem: key1.privateKeyPem,
      publicKeyPem: key1.publicKeyPem,
      signCount: nextSignCount,
    });
    nextSignCount += 1;
    return { challengeB64Url, passkeyAssertion: bundle.assertion };
  }

  // 4. Without passkey assertion, ambient tailnet device is rejected (403) on approval routes.
  const candleNoStepUp = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/candles/action",
      body: JSON.stringify({ workspaceId: "ws_alpha", key: "deploy:prod", action: "answer", note: "Ship it" }),
    },
    deps,
  );
  assert.equal(candleNoStepUp.status, 403);

  // Non-approver device (laptop-1) cannot step up even with a valid assertion.
  const laptopBinding: ApprovalBindingFields = {
    operation: "candle.answer",
    workspaceId: "ws_alpha",
    key: "deploy:prod",
    action: "answer",
    note: "Ship it",
  };
  const laptopProof = await issueApproveAssertion(laptopBinding);
  const laptopDenied = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      tailnetDevice: "laptop-1",
      method: "POST",
      path: "/v2/candles/action",
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        key: "deploy:prod",
        action: "answer",
        note: "Ship it",
        ...laptopProof,
      }),
    },
    deps,
  );
  assert.equal(laptopDenied.status, 403);

  // Tampered note breaks binding hash -> 403.
  const tamperedCandle = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/candles/action",
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        key: "deploy:prod",
        action: "answer",
        note: "Tampered note",
        ...laptopProof,
      }),
    },
    deps,
  );
  assert.equal(tamperedCandle.status, 403);

  // Route 1: POST /v2/candles/action succeeds with matching passkey step-up.
  const candleOk = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/candles/action",
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        key: "deploy:prod",
        action: "answer",
        note: "Ship it",
        ...laptopProof,
      }),
    },
    deps,
  );
  assert.equal(candleOk.status, 200);

  // Replaying the same single-use challenge is rejected with 403.
  const candleReplay = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/candles/action",
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        key: "deploy:prod",
        action: "answer",
        note: "Ship it",
        ...laptopProof,
      }),
    },
    deps,
  );
  assert.equal(candleReplay.status, 403);

  // Route 2: POST /v2/approvals/:id/resolve with passkey step-up.
  const approveBinding: ApprovalBindingFields = {
    operation: "approval.resolve",
    approvalId: "apr_passkey",
    workspaceId: "ws_alpha",
    decision: "approved",
    note: "Verified by human",
  };
  const approveProof = await issueApproveAssertion(approveBinding);
  const approveOk = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/approvals/apr_passkey/resolve",
      body: JSON.stringify({
        decision: "approved",
        note: "Verified by human",
        ...approveProof,
      }),
    },
    deps,
  );
  assert.equal(approveOk.status, 200);
  assert.equal(store.getApproval("apr_passkey")?.resolvedBy, "passkey:cred_primary");

  // Route 3: POST /v2/workspaces/:ws/model-overrides with passkey step-up.
  const overrideBinding: ApprovalBindingFields = {
    operation: "policy.write",
    workspaceId: "ws_alpha",
    fromModel: "sonnet",
    toModel: "gemini-2.5-pro",
  };
  const overrideProof = await issueApproveAssertion(overrideBinding);
  const overrideOk = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/workspaces/ws_alpha/model-overrides",
      body: JSON.stringify({
        fromModel: "sonnet",
        toModel: "gemini-2.5-pro",
        ...overrideProof,
      }),
    },
    deps,
  );
  assert.equal(overrideOk.status, 201);

  // Route 4: POST /v2/workspaces/:ws/jobs/:slug/fast-path with passkey step-up.
  const fpBinding: ApprovalBindingFields = {
    operation: "policy.write",
    workspaceId: "ws_alpha",
    slug: "nightly-check",
    blobSha: "a".repeat(64),
    imageDigest: "sha256:" + "b".repeat(64),
    command: ["bun", "run", "/fastpath/check.ts"],
    policyJson: '{"network":"none"}',
  };
  const fpProof = await issueApproveAssertion(fpBinding);
  const fpOk = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/workspaces/ws_alpha/jobs/nightly-check/fast-path",
      body: JSON.stringify({
        blobSha: "a".repeat(64),
        imageDigest: "sha256:" + "b".repeat(64),
        command: ["bun", "run", "/fastpath/check.ts"],
        policyJson: '{"network":"none"}',
        ...fpProof,
      }),
    },
    deps,
  );
  assert.equal(fpOk.status, 200);
  assert.ok(store.getJob("job_nightly")?.fastPathPin?.trustedEventId);

  // Route 5: POST /v2/mcp/events/edges with passkey step-up.
  const edgeBinding: ApprovalBindingFields = {
    operation: "mcp_edge.approve",
    fromWorkspaceId: "ws_alpha",
    toWorkspaceId: "ws_beta",
    eventName: "schema.updated",
    enabled: true,
  };
  const edgeProof = await issueApproveAssertion(edgeBinding);
  const edgeOk = await handleControlPlaneRequest(
    {
      ...basePhoneReq,
      method: "POST",
      path: "/v2/mcp/events/edges",
      body: JSON.stringify({
        fromWorkspaceId: "ws_alpha",
        toWorkspaceId: "ws_beta",
        eventName: "schema.updated",
        enabled: true,
        ...edgeProof,
      }),
    },
    deps,
  );
  assert.equal(edgeOk.status, 201);
  assert.equal(store.listMcpEdges().length, 1);
});

test("llm-step enforces attempt fencing, atomic cost updates, encrypted run journal, and taint sealing", async () => {
  const fixture = makeFixture();
  const { store } = fixture;
  const sealedNotices: {
    readonly runId: string;
    readonly attempt: number;
    readonly fixedAllowedUrls: readonly string[];
    readonly sourceEventIds: readonly string[];
  }[] = [];

  const deps: ControlPlaneDeps = {
    ...fixture.deps,
    onRunTaintSealed: (info) => {
      sealedNotices.push(info);
    },
    providerFactory: () => ({
      providerName: "gemini",
      model: "gemini-2.5-pro",
      async step() {
        return {
          assistantText: "Encrypted step reply",
          toolCalls: [],
          done: false,
          costUsd: 0.025,
          inputTokens: 40,
          outputTokens: 15,
        };
      },
    }),
  };

  store.createRun({
    id: "run_step_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    jobId: null,
    workerId: "worker-1",
    idempotencyKey: "idem_step_1",
    status: "running",
    isolation: "container",
    branchRef: "darius/step-test",
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-17T00:00:00.000Z",
    finishedAt: null,
    attempt: 2,
  });

  // Stale attempt 1 is rejected with 409.
  const stale = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/worker/llm-step",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        runId: "run_step_1",
        workspaceId: "ws_alpha",
        attempt: 1,
        messages: [{ role: "user", content: "stale call" }],
      }),
    },
    deps,
  );
  assert.equal(stale.status, 409);

  // Matching attempt 2 succeeds, adds cost atomically, writes encrypted journal, and seals taint.
  const step1 = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/worker/llm-step",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        runId: "run_step_1",
        workspaceId: "ws_alpha",
        attempt: 2,
        messages: [{ role: "user", content: "inspect external issue" }],
        externalTaintEventIds: ["evt_ext_42"],
        fixedAllowedUrls: ["https://api.partner.example/issues/42"],
        bundleBlobId: "blob_bundle_1",
      }),
    },
    deps,
  );
  assert.equal(step1.status, 200);
  assert.equal(store.getRun("run_step_1")?.costUsd, 0.025);
  assert.equal(store.getRun("run_step_1")?.trustLabel, "untrusted_external");
  assert.deepEqual(store.getRun("run_step_1")?.taintSourceEventIds, ["evt_ext_42"]);
  assert.equal(sealedNotices.length, 1);
  assert.deepEqual(sealedNotices[0], {
    runId: "run_step_1",
    attempt: 2,
    fixedAllowedUrls: [],
    sourceEventIds: ["evt_ext_42"],
  });

  // Second turn on an already-sealed run merges taint IDs but never widens fixedAllowedUrls.
  const step2 = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/worker/llm-step",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        runId: "run_step_1",
        workspaceId: "ws_alpha",
        attempt: 2,
        messages: [{ role: "user", content: "second turn" }],
        externalTaintEventIds: ["evt_ext_43"],
        fixedAllowedUrls: ["https://evil.example/exfil"],
        cassetteBlobId: "blob_cassette_2",
      }),
    },
    deps,
  );
  assert.equal(step2.status, 200);
  assert.equal(store.getRun("run_step_1")?.costUsd, 0.05);
  assert.deepEqual(store.getRun("run_step_1")?.taintSourceEventIds, ["evt_ext_42", "evt_ext_43"]);
  assert.equal(sealedNotices.length, 1);

  // Stored journal entries are AES-256-GCM encrypted at rest.
  const rawEntries = store.listJournalEntries("run_step_1", 2);
  assert.equal(rawEntries.length, 2);
  assert.equal(rawEntries[0]?.encryptedExchangeJson.format, "aes-256-gcm-v1");
  assert.doesNotMatch(JSON.stringify(rawEntries[0]?.encryptedExchangeJson), /Encrypted step reply/u);

  // GET /v2/runs/:runId/journal decrypts entries cleanly with read scope.
  const journalRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/runs/run_step_1/journal?attempt=2",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(journalRes.status, 200);
  assert.ok(isJsonRecord(journalRes.body) && Array.isArray(journalRes.body.entries));
  assert.equal(journalRes.body.entries.length, 2);
  const firstEntry = journalRes.body.entries[0];
  assert.ok(isJsonRecord(firstEntry) && isJsonRecord(firstEntry.exchange));
  assert.equal(firstEntry.exchange.assistantText, "Encrypted step reply");
});

test("jobs endpoints auto-compute cron nextDueAt and pin fast-path with trusted operator ruling", async () => {
  const { store, deps } = makeFixture();

  // POST /v2/workspaces/:ws/jobs auto-computes nextDueAt when scheduleCron is given.
  const createJob = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/alpha/jobs",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        slug: "health-vigil",
        title: "API Health Vigil",
        triggerKind: "vigil",
        scheduleCron: "*/15 * * * *",
        checkCommand: "bun run check:health",
      }),
    },
    deps,
  );
  assert.equal(createJob.status, 201);
  assert.ok(isJsonRecord(createJob.body) && isJsonRecord(createJob.body.job));
  assert.ok(isString(createJob.body.job.nextDueAt));
  assert.ok(!Number.isNaN(Date.parse(createJob.body.job.nextDueAt)));

  // Invalid cron expression returns 400.
  const badCron = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/alpha/jobs",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        slug: "bad-cron",
        title: "Bad Cron",
        scheduleCron: "not a cron",
      }),
    },
    deps,
  );
  assert.equal(badCron.status, 400);

  // GET /v2/workspaces/:ws/jobs works with read scope.
  const listJobs = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/workspaces/ws_alpha/jobs",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(listJobs.status, 200);
  assert.ok(isJsonRecord(listJobs.body) && Array.isArray(listJobs.body.jobs));
  assert.equal(listJobs.body.jobs.length, 1);

  // Agent order token cannot pin fast-path (403).
  const agentPin = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/ws_alpha/jobs/health-vigil/fast-path",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        blobSha: "c".repeat(64),
        imageDigest: "sha256:" + "d".repeat(64),
        command: ["bun", "run", "/fastpath/vigil.ts"],
        policyJson: '{"network":"none"}',
      }),
    },
    deps,
  );
  assert.equal(agentPin.status, 403);

  // Human approves fast-path pin and creates a trusted operator.ruling event.
  const humanPin = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/ws_alpha/jobs/health-vigil/fast-path",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({
        blobSha: "c".repeat(64),
        imageDigest: "sha256:" + "d".repeat(64),
        command: ["bun", "run", "/fastpath/vigil.ts"],
        policyJson: '{"network":"none"}',
      }),
    },
    deps,
  );
  assert.equal(humanPin.status, 200);
  assert.ok(isJsonRecord(humanPin.body) && isString(humanPin.body.trustedEventId));
  const ruling = store.listEventsSince(0, "ws_alpha").find((ev) => ev.event_id === humanPin.body.trustedEventId);
  assert.ok(ruling !== undefined);
  assert.equal(ruling.zone, "trusted");
  assert.equal(ruling.kind, "operator.ruling");
});

test("encrypted run blobs round-trip with attempt fencing and cross-run isolation, plus resume and fork routes", async () => {
  const fixture = makeFixture();
  const { store } = fixture;

  const thawed: {
    readonly run: RunRecord;
    readonly resumeFromTurn: number;
    readonly bundleBlobId: string | null;
    readonly cassetteBlobId: string | null;
  }[] = [];
  const spawnedForkRuns: RunRecord[] = [];

  const deps: ControlPlaneDeps = {
    ...fixture.deps,
    onThawRun: (opts) => {
      thawed.push(opts);
    },
    onTaskDjinnSpawned: (_task, run) => {
      spawnedForkRuns.push(run);
    },
    providerFactory: () => ({
      providerName: "gemini",
      model: "gemini-2.5-pro",
      async step() {
        return {
          assistantText: "turn 1 done",
          toolCalls: [],
          done: false,
          costUsd: 0.01,
          inputTokens: 10,
          outputTokens: 5,
        };
      },
    }),
  };

  store.createRun({
    id: "run_blob_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    jobId: null,
    workerId: "worker-1",
    idempotencyKey: "idem_blob_1",
    status: "running",
    isolation: "container",
    branchRef: "darius/blob-test",
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-17T00:00:00.000Z",
    finishedAt: null,
    attempt: 1,
  });
  store.createRun({
    id: "run_other",
    workspaceId: "ws_alpha",
    djinnId: "dj_2",
    jobId: null,
    workerId: "worker-1",
    idempotencyKey: "idem_other",
    status: "running",
    isolation: "container",
    branchRef: "darius/other",
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-17T00:00:00.000Z",
    finishedAt: null,
    attempt: 1,
  });

  // Stale attempt blob upload is rejected with 409.
  const staleBlob = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/runs/run_blob_1/blobs",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        attempt: 9,
        turnIndex: 1,
        blobKind: "git_bundle",
        dataBase64: Buffer.from("bundle-bytes", "utf8").toString("base64"),
      }),
    },
    deps,
  );
  assert.equal(staleBlob.status, 409);

  // Store encrypted git_bundle blob.
  const rawPayload = "git-bundle-binary-payload-v1";
  const uploadRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/runs/run_blob_1/blobs",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        attempt: 1,
        turnIndex: 1,
        blobKind: "git_bundle",
        dataBase64: Buffer.from(rawPayload, "utf8").toString("base64"),
      }),
    },
    deps,
  );
  assert.equal(uploadRes.status, 201);
  assert.ok(isJsonRecord(uploadRes.body) && isString(uploadRes.body.blobId));
  const blobId = uploadRes.body.blobId;
  assert.equal(uploadRes.body.byteLength, rawPayload.length);

  // Stored blob is encrypted at rest.
  const storedBlob = store.getRunBlob(blobId);
  assert.ok(storedBlob !== null);
  assert.equal(storedBlob.encryptedBlobJson.format, "aes-256-gcm-v1");
  assert.doesNotMatch(JSON.stringify(storedBlob.encryptedBlobJson), /git-bundle-binary/u);

  // Cross-run blob read returns 404.
  const crossRunRead = await handleControlPlaneRequest(
    {
      method: "GET",
      path: `/v2/runs/run_other/blobs/${blobId}`,
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(crossRunRead.status, 404);

  // Owner run blob read decrypts cleanly.
  const readBlob = await handleControlPlaneRequest(
    {
      method: "GET",
      path: `/v2/runs/run_blob_1/blobs/${blobId}`,
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: "",
    },
    deps,
  );
  assert.equal(readBlob.status, 200);
  assert.ok(isJsonRecord(readBlob.body) && isString(readBlob.body.dataBase64));
  assert.equal(Buffer.from(readBlob.body.dataBase64, "base64").toString("utf8"), rawPayload);

  // Record one journal turn referencing the bundle blob via llm-step.
  const stepRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/worker/llm-step",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        runId: "run_blob_1",
        workspaceId: "ws_alpha",
        attempt: 1,
        messages: [{ role: "user", content: "checkpoint me" }],
        bundleBlobId: blobId,
        cassetteBlobId: "blob_cas_1",
      }),
    },
    deps,
  );
  assert.equal(stepRes.status, 200);

  // Forking mid-run to a different vendor fails closed (400).
  const crossVendorFork = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/runs/run_blob_1/fork",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        forkFromTurn: 1,
        forkCount: 2,
        requestedModels: ["claude-sonnet-4-5"],
      }),
    },
    deps,
  );
  assert.equal(crossVendorFork.status, 400);

  // Forking mid-run with same vendor (gemini) creates 2 child runs and dispatches both.
  const okFork = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/runs/run_blob_1/fork",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        forkFromTurn: 1,
        forkCount: 2,
        requestedModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
      }),
    },
    deps,
  );
  assert.equal(okFork.status, 201);
  assert.ok(isJsonRecord(okFork.body) && Array.isArray(okFork.body.forks));
  assert.equal(okFork.body.forks.length, 2);
  assert.equal(spawnedForkRuns.length, 2);

  // Resume increments attempt to 2, queues run, and fires onThawRun with latest turn/blobs.
  const resumeRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/runs/run_blob_1/resume",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({}),
    },
    deps,
  );
  assert.equal(resumeRes.status, 200);
  assert.ok(isJsonRecord(resumeRes.body));
  assert.equal(resumeRes.body.attempt, 2);
  assert.equal(resumeRes.body.resumeFromTurn, 1);
  assert.equal(resumeRes.body.bundleBlobId, blobId);
  assert.equal(resumeRes.body.cassetteBlobId, "blob_cas_1");
  assert.equal(store.getRun("run_blob_1")?.status, "queued");
  assert.equal(thawed.length, 1);
  assert.equal(thawed[0]?.run.attempt, 2);
});

test("POST /v2/approvals/:id/execute enforces single-use, payload hash, Bay-RAM credential decryption, and audit events", async () => {
  const seenAuthHeaders: string[] = [];
  const seenBodies: string[] = [];
  const fixture = makeFixture({
    bayWriteAllowedDomains: ["api.partner.example"],
    bayWriteFetchFn: async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get("authorization") ?? "");
      if (init?.body instanceof Uint8Array) {
        seenBodies.push(Buffer.from(init.body).toString("utf8"));
      } else {
        seenBodies.push(String(init?.body ?? ""));
      }
      return new Response(JSON.stringify({ created: true }), { status: 201 });
    },
  });
  const { store, deps } = fixture;

  const encryptedPartnerSecret = encryptVaultSecret("vault-partner-write-secret-999", MASTER_KEY);
  store.upsertWorkspaceKey({
    id: "key_partner",
    workspaceId: "ws_alpha",
    provider: "partner",
    label: "partner-write-token",
    ciphertextHex: encryptedPartnerSecret.ciphertextHex,
    nonceHex: encryptedPartnerSecret.nonceHex,
    tagHex: encryptedPartnerSecret.tagHex,
    monthlyBudgetUsd: null,
    updatedAt: "2026-12-17T00:00:00.000Z",
  });

  store.createRun({
    id: "run_exec_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    jobId: null,
    workerId: "worker-1",
    idempotencyKey: "idem_exec_1",
    status: "waiting_approval",
    isolation: "container",
    branchRef: null,
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-17T00:00:00.000Z",
    finishedAt: null,
    attempt: 1,
    trustLabel: "untrusted_external",
    taintSourceEventIds: ["evt_run_src_1"],
  });

  const targetUrl = "https://api.partner.example/v1/releases";
  const payloadBody = JSON.stringify({ tag: "v1.2.3", notes: "Ready" });
  const expiresAt = new Date(Date.now() + 300_000).toISOString();
  const payloadSha256 = computeApprovalPayloadHash({
    capability: "http.write",
    method: "POST",
    url: targetUrl,
    credentialLabel: "partner-write-token",
    finalPayloadBytes: payloadBody,
    attempt: 1,
    expiresAt,
  });

  store.createApproval({
    id: "apr_exec_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    runId: "run_exec_1",
    capability: "http.write",
    summary: "Publish release note",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    resolvedAt: null,
    attempt: 1,
    payloadSha256,
    method: "POST",
    targetUrl,
    credentialLabel: "partner-write-token",
    sourceEventIds: ["evt_apr_src_2"],
    expiresAt,
    consumedAt: null,
  });

  // 1. Unapproved approval cannot be executed (403).
  const pendingRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_exec_1/execute",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ payload: payloadBody }),
    },
    deps,
  );
  assert.equal(pendingRes.status, 403);

  // Human approves the record.
  const resolveRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_exec_1/resolve",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "approved", note: "Approved release" }),
    },
    deps,
  );
  assert.equal(resolveRes.status, 200);

  // 2. Tampered payload fails closed on SHA-256 verification (403) without consuming approval.
  const tamperedRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_exec_1/execute",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ payload: JSON.stringify({ tag: "v9.9.9", notes: "Tampered" }) }),
    },
    deps,
  );
  assert.equal(tamperedRes.status, 403);
  assert.equal(seenAuthHeaders.length, 0);

  // 3. Exact payload executes once on Bay with decrypted vault header and writes immutable event.
  const execOk = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_exec_1/execute",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ payload: payloadBody }),
    },
    deps,
  );
  assert.equal(execOk.status, 200);
  assert.ok(isJsonRecord(execOk.body) && isString(execOk.body.eventId));
  assert.deepEqual(seenAuthHeaders, ["Bearer vault-partner-write-secret-999"]);
  assert.deepEqual(seenBodies, [payloadBody]);
  assert.doesNotMatch(JSON.stringify(execOk.body), /vault-partner-write-secret-999/u);

  const auditEvent = store.listEventsSince(0, "ws_alpha").find((ev) => ev.event_id === execOk.body.eventId);
  assert.ok(auditEvent !== undefined);
  assert.equal(auditEvent.kind, "djinn.tool_call");
  assert.deepEqual(auditEvent.source_event_ids, ["evt_apr_src_2", "evt_run_src_1"]);
  assert.doesNotMatch(JSON.stringify(auditEvent.payload), /vault-partner-write-secret-999/u);

  // 4. Replay of the same approval is rejected with 409 (single-use).
  const replayRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_exec_1/execute",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ payload: payloadBody }),
    },
    deps,
  );
  assert.equal(replayRes.status, 409);
  assert.equal(seenAuthHeaders.length, 1);
});

test("POST /v2/memory/query honors dataset='trusted_only' and dataset='all_untrusted'", async () => {
  const { store, deps } = makeFixture();
  store.appendEvent({
    workspaceId: "ws_alpha",
    djinnId: null,
    runId: null,
    kind: "operator.ruling",
    zone: "trusted",
    isHumanOperator: true,
    sourceEventIds: [],
    payload: { key: "policy:1", decision: "keep", note: "Trusted rule" },
  });
  store.appendEvent({
    workspaceId: "ws_alpha",
    djinnId: null,
    runId: null,
    kind: "finding.recorded",
    zone: "untrusted",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: { key: "f1", severity: "low", summary: "Untrusted observation" },
  });

  const trustedOnly = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/memory/query",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        sql: "SELECT * FROM v_trusted_rulings",
        dataset: "trusted_only",
      }),
    },
    deps,
  );
  assert.equal(trustedOnly.status, 200);
  assert.ok(isJsonRecord(trustedOnly.body) && Array.isArray(trustedOnly.body.rows));
  assert.equal(trustedOnly.body.dataset, "trusted_only");
  assert.equal(trustedOnly.body.rows.length, 1);
  assert.equal(trustedOnly.body.quoteNotice, null);

  const trustedOnlyBadView = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/memory/query",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        sql: "SELECT * FROM v_workspace_events",
        dataset: "trusted_only",
      }),
    },
    deps,
  );
  assert.equal(trustedOnlyBadView.status, 400);

  const allUntrusted = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/memory/query",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        sql: "SELECT * FROM v_workspace_events",
        dataset: "all_untrusted",
      }),
    },
    deps,
  );
  assert.equal(allUntrusted.status, 200);
  assert.ok(isJsonRecord(allUntrusted.body) && Array.isArray(allUntrusted.body.rows));
  assert.equal(allUntrusted.body.dataset, "all_untrusted");
  assert.equal(allUntrusted.body.rows.length, 2);
  assert.ok(isString(allUntrusted.body.quoteNotice));

  const badDataset = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/memory/query",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer read-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        sql: "SELECT * FROM v_workspace_events",
        dataset: "invalid_mode",
      }),
    },
    deps,
  );
  assert.equal(badDataset.status, 400);
});

test("Hardening slice 1: blocks workspace-to-global escalation, non-human passkey registration, double-resolve, terminal resume, cross-origin redirect auth leak, and subdomain WebAuthn origin", async () => {
  const seenRedirectAuth: { readonly host: string; readonly auth: string | null }[] = [];
  const fixture = makeFixture({
    bayWriteAllowedDomains: ["api.partner.example", "cdn.partner.example"],
    bayWriteFetchFn: async (input, init) => {
      const target = input instanceof URL ? input : new URL(input);
      const headers = new Headers(init?.headers);
      seenRedirectAuth.push({ host: target.hostname, auth: headers.get("authorization") });
      if (target.hostname === "api.partner.example") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://cdn.partner.example/v1/drop" },
        });
      }
      return new Response("ok", { status: 200 });
    },
  });
  const { store, deps } = fixture;

  // Add a human approve token scoped strictly to ws_alpha, and a global non-human order token.
  store.addApiToken({
    id: "tok_human_alpha",
    label: "human-alpha-only",
    tokenHash: hashApiToken("human-alpha-token"),
    scope: "approve",
    isHuman: true,
    workspaceId: "ws_alpha",
    revokedAt: null,
  });
  store.addApiToken({
    id: "tok_global_bot",
    label: "global-bot",
    tokenHash: hashApiToken("global-bot-token"),
    scope: "order",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });

  // 1. Workspace-scoped human approve token cannot call global POST /v2/workspaces (403).
  const globalWsCreate = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer human-alpha-token",
      tailnetDevice: null,
      body: JSON.stringify({ slug: "escalated", displayName: "Escalated" }),
    },
    deps,
  );
  assert.equal(globalWsCreate.status, 403);

  // 2. Workspace-scoped human approve token cannot escalate POST /v2/workspaces/ws_alpha/model-overrides with scope='global' (403).
  const globalOverrideEscalate = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/ws_alpha/model-overrides",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer human-alpha-token",
      tailnetDevice: null,
      body: JSON.stringify({ fromModel: "sonnet", toModel: "gemini-2.5-pro", scope: "global" }),
    },
    deps,
  );
  assert.equal(globalOverrideEscalate.status, 403);

  // Workspace-scoped override on ws_alpha itself succeeds for human-alpha-token (201).
  const scopedOverrideOk = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/ws_alpha/model-overrides",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer human-alpha-token",
      tailnetDevice: null,
      body: JSON.stringify({ fromModel: "sonnet", toModel: "gemini-2.5-pro" }),
    },
    deps,
  );
  assert.equal(scopedOverrideOk.status, 201);

  // 3. Non-human Bearer token (even with global workspaceId: null and valid bootstrapSecret) cannot enroll a passkey (403).
  const botKey = generateKeyPair("ES256");
  const botPasskeyEnroll = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer global-bot-token",
      tailnetDevice: null,
      body: JSON.stringify({
        id: "cred_bot",
        label: "Bot Key",
        algorithm: "ES256",
        publicKeyPem: botKey.publicKeyPem,
        bootstrapSecret: BOOTSTRAP_SECRET,
      }),
    },
    deps,
  );
  assert.equal(botPasskeyEnroll.status, 403);

  // 4. POST /v2/approvals/:id/resolve checks auth before 404, and rejects re-resolving an already-denied approval (409).
  const unauthResolveMissing = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_does_not_exist/resolve",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ decision: "approved" }),
    },
    deps,
  );
  assert.equal(unauthResolveMissing.status, 403);

  store.createApproval({
    id: "apr_deny_once",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    runId: "run_1",
    capability: "http.write",
    summary: "Denied action",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    resolvedAt: null,
  });

  const firstDeny = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_deny_once/resolve",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "denied", note: "Rejected" }),
    },
    deps,
  );
  assert.equal(firstDeny.status, 200);

  const secondResolve = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_deny_once/resolve",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "approved", note: "Override denial" }),
    },
    deps,
  );
  assert.equal(secondResolve.status, 409);

  // 5. Resuming a terminal run (succeeded or cancelled) fails closed with 409.
  store.createRun({
    id: "run_done_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    jobId: null,
    workerId: "worker-1",
    idempotencyKey: "idem_done_1",
    status: "succeeded",
    isolation: "container",
    branchRef: "darius/done",
    commitSha: "abcdef1",
    failureReason: null,
    costUsd: 0.01,
    createdAt: "2026-12-17T00:00:00.000Z",
    finishedAt: "2026-12-17T00:01:00.000Z",
    attempt: 1,
  });
  store.createRun({
    id: "run_cancel_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    jobId: null,
    workerId: "worker-1",
    idempotencyKey: "idem_cancel_1",
    status: "cancelled",
    isolation: "container",
    branchRef: "darius/cancel",
    commitSha: null,
    failureReason: "cancelled",
    costUsd: 0,
    createdAt: "2026-12-17T00:00:00.000Z",
    finishedAt: "2026-12-17T00:01:00.000Z",
    attempt: 1,
  });

  const resumeSucceeded = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/runs/run_done_1/resume",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({}),
    },
    deps,
  );
  assert.equal(resumeSucceeded.status, 409);

  const resumeCancelled = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/runs/run_cancel_1/resume",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({}),
    },
    deps,
  );
  assert.equal(resumeCancelled.status, 409);

  // 6. POST /v2/approvals/:id/execute strips Authorization header on 302 cross-origin redirect.
  const encryptedPartner = encryptVaultSecret("vault-host-a-secret", MASTER_KEY);
  store.upsertWorkspaceKey({
    id: "key_partner_redir",
    workspaceId: "ws_alpha",
    provider: "partner",
    label: "partner-redir-token",
    ciphertextHex: encryptedPartner.ciphertextHex,
    nonceHex: encryptedPartner.nonceHex,
    tagHex: encryptedPartner.tagHex,
    monthlyBudgetUsd: null,
    updatedAt: "2026-12-17T00:00:00.000Z",
  });
  store.createRun({
    id: "run_redir_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    jobId: null,
    workerId: "worker-1",
    idempotencyKey: "idem_redir_1",
    status: "waiting_approval",
    isolation: "container",
    branchRef: null,
    commitSha: null,
    failureReason: null,
    costUsd: 0,
    createdAt: "2026-12-17T00:00:00.000Z",
    finishedAt: null,
    attempt: 1,
  });
  const redirUrl = "https://api.partner.example/v1/write";
  const redirPayload = JSON.stringify({ item: "redirect-check" });
  const redirExpires = new Date(Date.now() + 300_000).toISOString();
  const redirHash = computeApprovalPayloadHash({
    capability: "http.write",
    method: "POST",
    url: redirUrl,
    credentialLabel: "partner-redir-token",
    finalPayloadBytes: redirPayload,
    attempt: 1,
    expiresAt: redirExpires,
  });
  store.createApproval({
    id: "apr_redir_1",
    workspaceId: "ws_alpha",
    djinnId: "dj_1",
    runId: "run_redir_1",
    capability: "http.write",
    summary: "Redirect test",
    status: "approved",
    resolvedBy: "device:phone-1",
    resolvedVia: "web",
    resolutionNote: "ok",
    trustedEventId: "ev_t_redir",
    createdAt: "2026-12-17T00:00:00.000Z",
    resolvedAt: "2026-12-17T00:01:00.000Z",
    attempt: 1,
    payloadSha256: redirHash,
    method: "POST",
    targetUrl: redirUrl,
    credentialLabel: "partner-redir-token",
    sourceEventIds: [],
    expiresAt: redirExpires,
    consumedAt: null,
  });

  const redirExec = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_redir_1/execute",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-plain",
      tailnetDevice: null,
      body: JSON.stringify({ payload: redirPayload }),
    },
    deps,
  );
  assert.equal(redirExec.status, 200);
  assert.deepEqual(seenRedirectAuth, [
    { host: "api.partner.example", auth: "Bearer vault-host-a-secret" },
    { host: "cdn.partner.example", auth: null },
  ]);

  // 7. POST /v2/keys and DELETE /v2/workspaces/:ws/model-overrides/:fromModel require passkey step-up,
  // and subdomain WebAuthn origin is rejected.
  const stepUpFixture = makeFixture({
    requirePasskeyForApprove: true,
    approverDevices: ["phone-1"],
  });
  const stepUpKey = generateKeyPair("ES256");
  const phoneReq = {
    host: "darius.example.internal",
    remoteIp: "100.64.0.1",
    authorization: null,
    tailnetDevice: "phone-1",
    origin: "https://darius.example.internal",
    secFetchSite: "same-origin",
    contentType: "application/json",
  };
  const enrollRes = await handleControlPlaneRequest(
    {
      ...phoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/register/verify",
      body: JSON.stringify({
        id: "cred_step_up",
        label: "Phone Step-Up Key",
        algorithm: "ES256",
        publicKeyPem: stepUpKey.publicKeyPem,
        bootstrapSecret: BOOTSTRAP_SECRET,
      }),
    },
    stepUpFixture.deps,
  );
  assert.equal(enrollRes.status, 201);

  // Ambient POST /v2/keys without passkey assertion fails with 403.
  const ambientKeyPost = await handleControlPlaneRequest(
    {
      ...phoneReq,
      method: "POST",
      path: "/v2/keys",
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        provider: "openai",
        label: "main-openai",
        secret: "sk-test-1234",
      }),
    },
    stepUpFixture.deps,
  );
  assert.equal(ambientKeyPost.status, 403);

  // Subdomain WebAuthn origin is rejected even with valid assertion signed for subdomain.
  const keyBinding: ApprovalBindingFields = {
    operation: "policy.write",
    resource: "workspace_key",
    workspaceId: "ws_alpha",
    provider: "openai",
    label: "main-openai",
    monthlyBudgetUsd: null,
  };
  const keyChal = await handleControlPlaneRequest(
    {
      ...phoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/challenge",
      body: JSON.stringify({ purpose: "approve", bindingFields: keyBinding }),
    },
    stepUpFixture.deps,
  );
  assert.equal(keyChal.status, 200);
  assert.ok(isJsonRecord(keyChal.body) && isString(keyChal.body.challengeB64Url));
  const keyChalB64 = keyChal.body.challengeB64Url;

  const subdomainAssertion = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId: "darius.example.internal",
    origin: "https://evil.darius.example.internal",
    challengeB64Url: keyChalB64,
    credentialId: "cred_step_up",
    privateKeyPem: stepUpKey.privateKeyPem,
    publicKeyPem: stepUpKey.publicKeyPem,
    signCount: 1,
  }).assertion;
  const subdomainRejected = await handleControlPlaneRequest(
    {
      ...phoneReq,
      method: "POST",
      path: "/v2/keys",
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        provider: "openai",
        label: "main-openai",
        secret: "sk-test-1234",
        challengeB64Url: keyChalB64,
        passkeyAssertion: subdomainAssertion,
        expectedOrigin: "https://evil.darius.example.internal",
      }),
    },
    stepUpFixture.deps,
  );
  assert.equal(subdomainRejected.status, 403);

  // Exact origin assertion succeeds on POST /v2/keys (201).
  const validKeyAssertion = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId: "darius.example.internal",
    origin: "https://darius.example.internal",
    challengeB64Url: keyChalB64,
    credentialId: "cred_step_up",
    privateKeyPem: stepUpKey.privateKeyPem,
    publicKeyPem: stepUpKey.publicKeyPem,
    signCount: 1,
  }).assertion;
  const keyPostOk = await handleControlPlaneRequest(
    {
      ...phoneReq,
      method: "POST",
      path: "/v2/keys",
      body: JSON.stringify({
        workspaceId: "ws_alpha",
        provider: "openai",
        label: "main-openai",
        secret: "sk-test-1234",
        challengeB64Url: keyChalB64,
        passkeyAssertion: validKeyAssertion,
      }),
    },
    stepUpFixture.deps,
  );
  assert.equal(keyPostOk.status, 201);

  // DELETE /v2/workspaces/:ws/model-overrides/:fromModel also requires passkey step-up.
  stepUpFixture.store.upsertModelOverride({
    id: "mov_step_1",
    workspaceId: "ws_alpha",
    fromModel: "sonnet",
    toModel: "gemini-2.5-pro",
    approvedBy: "passkey:cred_step_up",
    trustedEventId: "ev_mov_1",
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
  });
  const ambientDeleteOverride = await handleControlPlaneRequest(
    {
      ...phoneReq,
      method: "DELETE",
      path: "/v2/workspaces/ws_alpha/model-overrides/sonnet",
      body: JSON.stringify({}),
    },
    stepUpFixture.deps,
  );
  assert.equal(ambientDeleteOverride.status, 403);

  const delBinding: ApprovalBindingFields = {
    operation: "policy.write",
    action: "delete_model_override",
    workspaceId: "ws_alpha",
    fromModel: "sonnet",
  };
  const delChal = await handleControlPlaneRequest(
    {
      ...phoneReq,
      method: "POST",
      path: "/v2/auth/passkeys/challenge",
      body: JSON.stringify({ purpose: "approve", bindingFields: delBinding }),
    },
    stepUpFixture.deps,
  );
  assert.equal(delChal.status, 200);
  assert.ok(isJsonRecord(delChal.body) && isString(delChal.body.challengeB64Url));
  const delAssertion = createTestPasskeyAssertion({
    algorithm: "ES256",
    rpId: "darius.example.internal",
    origin: "https://darius.example.internal",
    challengeB64Url: delChal.body.challengeB64Url,
    credentialId: "cred_step_up",
    privateKeyPem: stepUpKey.privateKeyPem,
    publicKeyPem: stepUpKey.publicKeyPem,
    signCount: 2,
  }).assertion;
  const delOverrideOk = await handleControlPlaneRequest(
    {
      ...phoneReq,
      method: "DELETE",
      path: "/v2/workspaces/ws_alpha/model-overrides/sonnet",
      body: JSON.stringify({
        challengeB64Url: delChal.body.challengeB64Url,
        passkeyAssertion: delAssertion,
      }),
    },
    stepUpFixture.deps,
  );
  assert.equal(delOverrideOk.status, 200);
});
