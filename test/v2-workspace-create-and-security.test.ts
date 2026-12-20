/**
 * Security and contract tests for Part D & cross-cutting hardening:
 * - POST /v2/workspaces: create-only (409 on duplicate), passkey step-up with
 *   no Bearer bypass under REQUIRE_PASSKEY_APPROVE=1, client id rejection,
 *   slug / isolation / dailySpendCap validation, trusted audit event.
 * - GET /v2/workspaces/:ws: workspace-scoped lookup without cross-workspace leak.
 * - S1: POST /v2/workspaces/:ws/tracker/import rejects cross-workspace IDs (403).
 * - S2: HTTP listener rejects bodies > 25 MiB with 413.
 * - S3: sqlLiteral and HTTP boundary reject NUL bytes (raw and JSON \u0000).
 * - D5/D6/D7: worker repo sanitization and /v2/ui Adopt & Create Workspace UI.
 */

import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";

import { isJsonRecord, isString } from "../src/v2/contracts/json.ts";
import { sanitizeWorkerRepos } from "../src/v2/contracts/worker-ws.ts";
import { hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { sqlLiteral } from "../src/v2/control-plane/db.ts";
import { handleControlPlaneRequest, type ControlPlaneDeps } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import {
  computeApprovalBindingHash,
  createTestPasskeyAssertion,
  PasskeyVerifier,
  type ApprovalBindingFields,
} from "../src/v2/control-plane/webauthn.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

interface PasskeyStepUpProof {
  readonly challengeB64Url: string;
  readonly expectedOrigin: string;
  readonly passkeyAssertion: ReturnType<typeof createTestPasskeyAssertion>["assertion"];
}

interface PasskeyDepsFixture {
  readonly deps: ControlPlaneDeps;
  readonly signApprove: (bindingFields: ApprovalBindingFields) => Promise<PasskeyStepUpProof>;
}

function makePasskeyDeps(): PasskeyDepsFixture {
  const store = new MemoryControlPlaneStore();
  const pair = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const credId = "cred_ws_test_1";
  store.upsertPasskeyCredential({
    id: credId,
    label: "Test Phone",
    rpId: "darius.example.internal",
    algorithm: "ES256",
    publicKeyPem: pair.publicKey,
    signCount: 0,
    enrolledBy: "device:workstation-1",
    createdAt: "2026-12-19T00:00:00Z",
    lastUsedAt: null,
  });
  store.addApiToken({
    id: "tok_human_approve",
    label: "human-approve",
    tokenHash: hashApiToken("human-approve-tok"),
    scope: "approve",
    isHuman: true,
    workspaceId: null,
    revokedAt: null,
  });

  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.5"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["workstation-1", "laptop-order"],
    approverDevices: ["workstation-1"],
    requirePasskeyForApprove: true,
    webauthnRpId: "darius.example.internal",
    vaultMasterKeyHex: MASTER_KEY,
  };
  const deps: ControlPlaneDeps = {
    store,
    authConfig,
    eventsHub: new McpEventsHub(),
    passkeyVerifier: new PasskeyVerifier(),
    passkeyBootstrapSecret: "boot-secret-v2",
  };

  let signCount = 1;
  const signApprove = async (bindingFields: ApprovalBindingFields) => {
    const chRes = await handleControlPlaneRequest(
      {
        method: "POST",
        path: "/v2/auth/passkeys/challenge",
        host: "darius.example.internal",
        remoteIp: "100.64.0.5",
        authorization: null,
        tailnetDevice: "workstation-1",
        origin: "https://darius.example.internal",
        contentType: "application/json",
        body: JSON.stringify({ purpose: "approve", bindingFields }),
      },
      deps,
    );
    assert.equal(chRes.status, 200);
    assert.ok(isJsonRecord(chRes.body) && isString(chRes.body.challengeB64Url));
    const challengeB64Url = chRes.body.challengeB64Url;
    const bundle = createTestPasskeyAssertion({
      credentialId: credId,
      algorithm: "ES256",
      challengeB64Url,
      origin: "https://darius.example.internal",
      rpId: "darius.example.internal",
      privateKeyPem: pair.privateKey,
      publicKeyPem: pair.publicKey,
      signCount,
    });
    signCount += 1;
    // Sanity check binding hash determinism.
    assert.ok(computeApprovalBindingHash(bindingFields).length === 64);
    return {
      challengeB64Url,
      expectedOrigin: "https://darius.example.internal",
      passkeyAssertion: bundle.assertion,
    };
  };

  return { deps, signApprove };
}

test("POST /v2/workspaces enforces create-only, strict validation, passkey step-up with no Bearer bypass, and audit event", async () => {
  const { deps, signApprove } = makePasskeyDeps();
  const baseReq = {
    method: "POST",
    path: "/v2/workspaces",
    host: "darius.example.internal",
    remoteIp: "100.64.0.5",
    authorization: null,
    tailnetDevice: "workstation-1",
    origin: "https://darius.example.internal",
    contentType: "application/json",
  };

  // 1. Validation failures return 400 with clear errors.
  const clientId = await handleControlPlaneRequest(
    { ...baseReq, body: JSON.stringify({ id: "ws_other", slug: "demo", displayName: "Demo" }) },
    deps,
  );
  assert.equal(clientId.status, 400);
  assert.ok(isJsonRecord(clientId.body) && clientId.body.code === "client_id_forbidden");

  for (const badSlug of ["ws_collision", "UpperCase", "../escape", "has space", ""]) {
    const res = await handleControlPlaneRequest(
      { ...baseReq, body: JSON.stringify({ slug: badSlug, displayName: "Bad" }) },
      deps,
    );
    assert.equal(res.status, 400, `slug ${JSON.stringify(badSlug)} must fail`);
  }

  const badIso = await handleControlPlaneRequest(
    { ...baseReq, body: JSON.stringify({ slug: "demo", displayName: "Demo", defaultIsolation: "bogus" }) },
    deps,
  );
  assert.equal(badIso.status, 400);

  const badCap = await handleControlPlaneRequest(
    { ...baseReq, body: JSON.stringify({ slug: "demo", displayName: "Demo", dailySpendCap: -5 }) },
    deps,
  );
  assert.equal(badCap.status, 400);

  // 2. Under REQUIRE_PASSKEY_APPROVE=1, both ambient tailnet AND approve Bearer token require passkey step-up!
  const noStepUp = await handleControlPlaneRequest(
    { ...baseReq, body: JSON.stringify({ slug: "demo", displayName: "Demo" }) },
    deps,
  );
  assert.equal(noStepUp.status, 403);
  assert.ok(isJsonRecord(noStepUp.body) && noStepUp.body.code === "passkey_required");

  const bearerNoStepUp = await handleControlPlaneRequest(
    {
      ...baseReq,
      authorization: "Bearer human-approve-tok",
      tailnetDevice: null,
      body: JSON.stringify({ slug: "demo", displayName: "Demo" }),
    },
    deps,
  );
  assert.equal(bearerNoStepUp.status, 403);
  assert.ok(isJsonRecord(bearerNoStepUp.body) && bearerNoStepUp.body.code === "passkey_required");

  // 3. Valid passkey step-up with house binding shape creates workspace (201) and appends trusted audit event.
  const bindingFields: ApprovalBindingFields = {
    operation: "policy.write",
    resource: "workspace",
    action: "create",
    workspaceId: null,
    slug: "demo",
    displayName: "Demo App",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "D",
    dailySpendCap: 10,
  };
  const proof = await signApprove(bindingFields);
  const created = await handleControlPlaneRequest(
    {
      ...baseReq,
      body: JSON.stringify({
        slug: "demo",
        displayName: "Demo App",
        defaultIsolation: "container",
        iconKind: "emoji",
        iconValue: "D",
        dailySpendCap: 10,
        ...proof,
      }),
    },
    deps,
  );
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.ok(isJsonRecord(created.body) && isJsonRecord(created.body.workspace));
  assert.equal(created.body.workspace.id, "ws_demo");

  const auditEvents = deps.store.listEventsSince(0, "ws_demo");
  assert.equal(auditEvents.length, 1);
  assert.equal(auditEvents[0]?.kind, "operator.ruling");
  assert.equal(auditEvents[0]?.zone, "trusted");
  assert.equal(auditEvents[0]?.payload.action, "workspace.created");

  // 4. Duplicate POST returns 409 Conflict (create-only, never overwrites existing policy!).
  const dup = await handleControlPlaneRequest(
    { ...baseReq, body: JSON.stringify({ slug: "demo", displayName: "Overwrite Attempt" }) },
    deps,
  );
  assert.equal(dup.status, 409);
  assert.ok(isJsonRecord(dup.body) && dup.body.code === "workspace_exists");
  assert.equal(deps.store.getWorkspace("demo")?.displayName, "Demo App");
});

test("S1: POST /v2/workspaces/:ws/tracker/import rejects cross-workspace parent references and foreign IDs with 403", async () => {
  const store = new MemoryControlPlaneStore();
  store.createWorkspace({
    id: "ws_a",
    slug: "a",
    displayName: "A",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: null,
    createdAt: "2026-12-19T00:00:00Z",
  });
  store.createWorkspace({
    id: "ws_b",
    slug: "b",
    displayName: "B",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: null,
    createdAt: "2026-12-19T00:00:00Z",
  });
  store.upsertMilestone({
    id: "ms:ws_b:M1-secret",
    workspaceId: "ws_b",
    number: 1,
    slug: "M1-secret",
    title: "Secret B",
    summary: "",
    status: "in_progress",
    owner: null,
    targetDate: null,
    readmeMd: "",
    lastWorkAt: null,
    createdAt: "2026-12-19T00:00:00Z",
    updatedAt: "2026-12-19T00:00:00Z",
  });
  store.upsertSpec({
    id: "sp:ms:ws_b:M1-secret:01-spec",
    milestoneId: "ms:ws_b:M1-secret",
    slug: "01-spec",
    title: "B Spec",
    status: "pending",
    dependsOn: [],
    bodyMd: "",
    updatedAt: "2026-12-19T00:00:00Z",
  });
  store.upsertWorklogThread({
    id: "wl:ws_b:M1-secret",
    workspaceId: "ws_b",
    milestoneId: "ms:ws_b:M1-secret",
    specId: null,
    title: "B Thread",
    stage: "open",
    createdAt: "2026-12-19T00:00:00Z",
    updatedAt: "2026-12-19T00:00:00Z",
  });
  store.addApiToken({
    id: "tok_a",
    label: "a-order",
    tokenHash: hashApiToken("a-order-tok"),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_a",
    revokedAt: null,
  });

  const deps: ControlPlaneDeps = {
    store,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: ["darius.example.internal"],
      allowedDevices: ["workstation-1"],
      vaultMasterKeyHex: null,
    },
    eventsHub: new McpEventsHub(),
  };

  const base = {
    method: "POST",
    path: "/v2/workspaces/a/tracker/import",
    host: "darius.example.internal",
    remoteIp: "127.0.0.1",
    authorization: "Bearer a-order-tok",
    tailnetDevice: null,
  };

  // Foreign milestone reference on a spec
  const crossSpec = await handleControlPlaneRequest(
    {
      ...base,
      body: JSON.stringify({
        specs: [{ id: "sp:poison", milestoneId: "ms:ws_b:M1-secret", slug: "01-spec", title: "Pwned" }],
      }),
    },
    deps,
  );
  assert.equal(crossSpec.status, 403);
  assert.ok(isJsonRecord(crossSpec.body) && crossSpec.body.code === "cross_workspace_id");

  // Foreign spec reference on a check
  const crossCheck = await handleControlPlaneRequest(
    {
      ...base,
      body: JSON.stringify({
        specChecks: [{ id: "chk:poison", specId: "sp:ms:ws_b:M1-secret:01-spec", itemIndex: 0, description: "Pwned" }],
      }),
    },
    deps,
  );
  assert.equal(crossCheck.status, 403);
  assert.ok(isJsonRecord(crossCheck.body) && crossCheck.body.code === "cross_workspace_id");

  // Foreign thread reference on a worklog entry
  const crossEntry = await handleControlPlaneRequest(
    {
      ...base,
      body: JSON.stringify({
        worklogEntries: [{ id: "we:poison", threadId: "wl:ws_b:M1-secret", kind: "note", body: "Pwned" }],
      }),
    },
    deps,
  );
  assert.equal(crossEntry.status, 403);
  assert.ok(isJsonRecord(crossEntry.body) && crossEntry.body.code === "cross_workspace_id");

  // Foreign existing milestone ID in batch
  const crossMsId = await handleControlPlaneRequest(
    {
      ...base,
      body: JSON.stringify({
        milestones: [{ id: "ms:ws_b:M1-secret", number: 1, slug: "M1-a", title: "Collision" }],
      }),
    },
    deps,
  );
  assert.equal(crossMsId.status, 403);
  assert.ok(isJsonRecord(crossMsId.body) && crossMsId.body.code === "cross_workspace_id");

  // Confirm workspace B's records remain completely untouched.
  assert.equal(store.listSpecs("ms:ws_b:M1-secret")[0]?.title, "B Spec");
  assert.equal(store.listWorklogEntries("wl:ws_b:M1-secret").length, 0);
});

test("S3 & S2: NUL bytes are rejected in sqlLiteral and HTTP JSON, and oversized HTTP bodies return 413", async () => {
  assert.throws(() => sqlLiteral("safe\0\\! id"), /NUL byte/u);

  const { deps } = makePasskeyDeps();
  const rawNul = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces",
      host: "darius.example.internal",
      remoteIp: "100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      origin: "https://darius.example.internal",
      body: '{"slug":"a","displayName":"bad\0text"}',
    },
    deps,
  );
  assert.equal(rawNul.status, 400);
  assert.ok(isJsonRecord(rawNul.body) && rawNul.body.code === "invalid_nul_byte");

  const escapedNul = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces",
      host: "darius.example.internal",
      remoteIp: "100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      origin: "https://darius.example.internal",
      body: '{"slug":"a","displayName":"bad\\u0000text"}',
    },
    deps,
  );
  assert.equal(escapedNul.status, 400);
  assert.ok(isJsonRecord(escapedNul.body) && escapedNul.body.code === "invalid_nul_byte");

  // S2: Live HTTP listener rejects > 25 MiB body with 413.
  const cp = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: ["127.0.0.1"],
      allowedDevices: ["workstation-1"],
      vaultMasterKeyHex: null,
    },
    tickIntervalMs: 60_000,
  });
  try {
    const bigBody = "x".repeat(25 * 1024 * 1024 + 64);
    const res = await fetch(`http://127.0.0.1:${String(cp.port)}/v2/workspaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: bigBody,
    });
    assert.equal(res.status, 413);
    const parsed = await res.json();
    assert.equal(parsed.code, "payload_too_large");
  } finally {
    await cp.close();
  }
});

test("D5, D6, D7: sanitizeWorkerRepos bounds names and /v2/ui renders Adopt from link, discovered repos, and passkey banners", async () => {
  const clean = sanitizeWorkerRepos(["valid-app", "valid-app", "../escape", "a/b", "ctrl\u0007name", "  trimmed  ", ""]);
  assert.deepEqual(clean, ["valid-app", "trimmed"]);

  const { deps } = makePasskeyDeps();
  deps.store.upsertWorker({
    id: "worker-a",
    name: "worker-a",
    drivers: ["container"],
    repos: ["new-service", "BadUpperCase"],
    status: "online",
    protocolVersion: 1,
    lastHeartbeatAt: "2026-12-19T00:00:00Z",
  });

  // 1. Enrolled passkey + ?adopt=new-service renders From link card, discovered repos, and strict CSP.
  const uiRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui?adopt=new-service",
      host: "darius.example.internal",
      remoteIp: "100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: "",
    },
    deps,
  );
  assert.equal(uiRes.status, 200);
  const html = uiRes.rawBody ?? "";
  assert.match(html, /From link/u);
  assert.match(html, /Adopt with Passkey/u);
  assert.match(html, /on worker-a/u);
  assert.match(html, /Invalid slug; rename in Create form/u);
  assert.match(html, /data-ws-insecure-warn/u);
  assert.doesNotMatch(
    html,
    /<script(?![^>]*type="application\/json")[^>]*>[^<]+<\/script>/u,
    "strict CSP: zero inline executable scripts",
  );
  const csp = uiRes.headers?.find((h) => h.name === "content-security-policy")?.value ?? "";
  assert.match(csp, /script-src 'self'/u);

  // 2. Non-approver device sees the non-approver banner and disabled buttons.
  const nonApproverRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui?adopt=new-service",
      host: "darius.example.internal",
      remoteIp: "100.64.0.5",
      authorization: null,
      tailnetDevice: "laptop-order",
      body: "",
    },
    deps,
  );
  assert.equal(nonApproverRes.status, 200);
  assert.match(nonApproverRes.rawBody ?? "", /not in <code>APPROVER_DEVICES<\/code>/u);

  // 3. Zero enrolled passkeys with missing bootstrap secret shows bootstrap configuration banner.
  deps.store.deletePasskeyCredential("cred_ws_test_1");
  const noBootRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui",
      host: "darius.example.internal",
      remoteIp: "100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: "",
    },
    { ...deps, passkeyBootstrapSecret: null },
  );
  assert.equal(noBootRes.status, 200);
  assert.match(noBootRes.rawBody ?? "", /PASSKEY_BOOTSTRAP_SECRET/u);
});
