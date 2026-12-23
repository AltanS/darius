import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";

import { hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { PasskeyVerifier } from "../src/v2/control-plane/webauthn.ts";
import { escapeHtml } from "../src/v2/web/dashboard-ui.ts";

function fakePublicKeyCredential(): void {}
function noopTimeout(): number {
  return 0;
}

function makeUiFixture() {
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_1",
    slug: "darius",
    displayName: "Darius <script>alert(1)</script>",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "D",
    dailySpendCap: 25,
    createdAt: "2026-12-14T00:00:00Z",
  });
  store.addApiToken({
    id: "tok_order",
    label: "agent-order",
    tokenHash: hashApiToken("order-token-secret"),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_1",
    revokedAt: null,
  });
  store.createDjinn({
    id: "dj_master_1",
    workspaceId: "ws_1",
    role: "master",
    parentDjinnId: null,
    title: "Master <img src=x onerror=alert(2)>",
    status: "idle",
    harness: "pi",
    model: "gemini-4-hydrogen",
    isolation: "container",
    branchRef: null,
    baseCommitSha: null,
    createdAt: "2026-12-14T00:00:00Z",
    updatedAt: "2026-12-14T00:00:00Z",
  });
  store.upsertCandle({
    id: "cnd_1",
    workspaceId: "ws_1",
    key: "vigil:db",
    title: "DB Pool <b>Full</b>",
    body: "Need pool cap choice",
    severity: "high",
    state: "lit",
    owningDjinnId: "dj_master_1",
    sourceRunId: null,
    answerText: null,
    trustedEventId: null,
    litAt: "2026-12-14T10:00:00Z",
    updatedAt: "2026-12-14T10:00:00Z",
  });
  store.createApproval({
    id: "apr_1",
    workspaceId: "ws_1",
    djinnId: "dj_master_1",
    runId: "run_1",
    capability: "git.push",
    summary: "Push release branch",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: "2026-12-14T10:02:00Z",
    resolvedAt: null,
  });
  store.upsertWorker({
    id: "wk_1",
    name: "worker-1",
    drivers: ["container", "microvm"],
    status: "online",
    protocolVersion: 1,
    lastHeartbeatAt: "2026-12-14T10:05:00Z",
  });
  store.upsertMilestone({
    id: "ms:ws_1:M3-v2",
    workspaceId: "ws_1",
    number: 3,
    slug: "M3-v2",
    title: "v2 Djinn Platform",
    summary: "Small unopinionated Djinn kernel with <script>bad()</script> escaped cleanly.",
    status: "in_progress",
    owner: "operator@example.internal",
    targetDate: "2026-12-31",
    readmeMd: "## Goal\nSmall kernel with **bold** and `code`.",
    lastWorkAt: "2026-12-14T10:00:00Z",
    createdAt: "2026-12-14T00:00:00Z",
    updatedAt: "2026-12-14T00:00:00Z",
  });
  store.upsertSpec({
    id: "sp:1",
    milestoneId: "ms:ws_1:M3-v2",
    slug: "01-contracts",
    title: "Core Contracts",
    status: "complete",
    dependsOn: [],
    bodyMd: "# Contracts\n- [x] Verified item",
    updatedAt: "2026-12-14T09:00:00Z",
  });
  store.upsertSpecCheck({
    id: "chk:1",
    specId: "sp:1",
    itemIndex: 0,
    description: "Contracts pass",
    command: "bun run test",
    expected: "exit 0",
    status: "verified",
    verifiedAt: "2026-12-14T09:00:00Z",
  });

  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.1"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["phone-1"],
    vaultMasterKeyHex: null,
  };
  return { store, authConfig, eventsHub: new McpEventsHub() };
}

test("escapeHtml neutralizes HTML special characters", () => {
  assert.equal(
    escapeHtml(`<script>"x" & 'y'</script>`),
    "&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/script&gt;",
  );
});

test("Lut Gholein v2 UI routes enforce auth, strict CSP, static assets, XSS escaping, theme cookies, and all views", async () => {
  const deps = makeUiFixture();
  const baseReq = {
    host: "darius.example.internal",
    remoteIp: "100.64.0.1",
    authorization: null,
    tailnetDevice: "phone-1",
    body: "",
  };

  // Unauthenticated UI request fails closed.
  const denied = await handleControlPlaneRequest(
    { ...baseReq, method: "GET", path: "/v2/ui", remoteIp: "100.64.9.9" },
    deps,
  );
  assert.equal(denied.status, 403);

  // Static Lut Gholein assets serve cleanly (CSS, JS, self-hosted Cinzel woff2).
  const cssRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/assets/app.css" }, deps);
  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.contentType, "text/css; charset=utf-8");
  const cssText = cssRes.rawBody ?? "";
  assert.ok(cssText.includes("--color-night: #15100b"));
  assert.ok(cssText.includes("--color-gold: #c8a24e"));
  assert.ok(cssText.includes(':root[data-theme="light"]'));
  assert.ok(cssText.includes("border-radius: 0"));
  assert.ok(cssText.includes('font-family: "Cinzel"'));
  assert.ok(cssText.includes(".tabbar"));
  assert.ok(cssText.includes(".tbl-cards"));
  assert.ok(cssText.includes("env(safe-area-inset-bottom)"));

  const jsRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/assets/app.js" }, deps);
  assert.equal(jsRes.status, 200);
  const jsText = jsRes.rawBody ?? "";
  assert.ok(jsText.includes("/v2/mcp/events/stream"));
  assert.doesNotThrow(() => new Function(jsText), "app.js must be valid JavaScript syntax");

  const fontRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/assets/cinzel-600.woff2" }, deps);
  assert.equal(fontRes.status, 200);
  assert.equal(fontRes.contentType, "font/woff2");
  assert.ok(fontRes.rawBytes !== undefined && fontRes.rawBytes.length > 10_000);
  assert.equal(Buffer.from(fontRes.rawBytes.subarray(0, 4)).toString("ascii"), "wOF2");

  // Fleet dashboard renders with strict zero-inline CSP, Papyrus theme cookie, Lut Gholein Gem + StateMarks, and XSS escaping.
  const fleet = await handleControlPlaneRequest(
    { ...baseReq, method: "GET", path: "/v2/ui", cookie: "darius_theme=light; darius_density=compact" },
    deps,
  );
  assert.equal(fleet.status, 200);
  assert.equal(fleet.contentType, "text/html; charset=utf-8");
  const csp = fleet.headers?.find((h) => h.name === "content-security-policy")?.value ?? "";
  assert.ok(csp.includes("style-src 'self'"));
  assert.ok(csp.includes("script-src 'self'"));
  assert.ok(csp.includes("font-src 'self'"));
  assert.ok(!csp.includes("unsafe-inline"));

  const fleetHtml = fleet.rawBody ?? "";
  assert.ok(fleetHtml.includes('data-theme="light" data-density="compact"'));
  assert.ok(fleetHtml.includes('class="gem"'));
  assert.ok(fleetHtml.includes('class="tabbar"'));
  assert.ok(fleetHtml.includes('class="tab on" href="/v2/ui"'));
  assert.ok(fleetHtml.includes('href="/v2/ui/settings/models"'));
  assert.ok(fleetHtml.includes("worker-1"));
  assert.ok(fleetHtml.includes("Push release branch"));
  assert.ok(!fleetHtml.includes("<script>alert(1)</script>"));
  assert.ok(!fleetHtml.includes("<img src=x onerror=alert(2)>"));
  assert.ok(fleetHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

  // All fleet subviews render HTTP 200.
  for (const route of ["/v2/ui/djinns", "/v2/ui/workers", "/v2/ui/settings/models", "/v2/ui/memory"]) {
    const res = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: route }, deps);
    assert.equal(res.status, 200, `expected 200 for ${route}`);
    assert.ok((res.rawBody ?? "").includes('href="/v2/ui/assets/app.css"'));
  }

  // Workspace view renders icon badge, horizontal tabs, and Milestone Finder with Last worked on & Newest.
  const wsRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/w/darius" }, deps);
  assert.equal(wsRes.status, 200);
  const wsHtml = wsRes.rawBody ?? "";
  assert.ok(wsHtml.includes('id="milestone-finder"'));
  assert.ok(wsHtml.includes("Last worked on"));
  assert.ok(wsHtml.includes("Newest"));
  assert.ok(wsHtml.includes("ws-badge"));
  assert.ok(!wsHtml.includes("<script>bad()</script>"));

  const wsMsRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/w/darius?tab=milestones" }, deps);
  assert.equal(wsMsRes.status, 200);
  const wsMsHtml = wsMsRes.rawBody ?? "";
  assert.ok(wsMsHtml.includes('id="ws-ms-filter"'));
  assert.ok(wsMsHtml.includes('class="tab on" href="/v2/ui/w/darius?tab=milestones"'));
  assert.ok(wsMsHtml.includes('href="/v2/ui/w/darius?tab=candles"'));

  // Workspace Djinns tab renders unified textarea chat composer, hidden optional branch row, and compact roster.
  const wsDjRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/w/darius?tab=djinns" }, deps);
  assert.equal(wsDjRes.status, 200);
  const wsDjHtml = wsDjRes.rawBody ?? "";
  assert.ok(wsDjHtml.includes('class="dj-composer"'));
  assert.ok(wsDjHtml.includes('data-branch-row hidden'));
  assert.ok(wsDjHtml.includes('class="dj-roster"'));
  assert.ok(wsDjHtml.includes('data-chat-starter='));

  // Empty-Djinn workspace Overview renders calm first-Djinn onboarding instead of an empty chat form.
  deps.store.upsertWorkspace({
    id: "ws_empty",
    slug: "empty-ws",
    displayName: "Empty Workspace",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: null,
    createdAt: "2026-12-15T00:00:00Z",
  });
  const emptyWsRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/w/empty-ws" }, deps);
  assert.equal(emptyWsRes.status, 200);
  const emptyWsHtml = emptyWsRes.rawBody ?? "";
  assert.ok(emptyWsHtml.includes("Create your first Djinn"));
  assert.ok(emptyWsHtml.includes("Learn how Djinns work"));
  assert.ok(!emptyWsHtml.includes("data-djinn-steer-form"));

  // Milestone detail renders plain top summary card BEFORE specs section + safe AST Markdown.
  const detailRes = await handleControlPlaneRequest(
    { ...baseReq, method: "GET", path: "/v2/ui/w/darius/milestones/M3-v2" },
    deps,
  );
  assert.equal(detailRes.status, 200);
  const detailHtml = detailRes.rawBody ?? "";
  const summaryPos = detailHtml.indexOf('data-testid="milestone-summary"');
  const specsPos = detailHtml.indexOf("Specs &amp; checks (1)");
  assert.ok(summaryPos > 0);
  assert.ok(specsPos > summaryPos);
  assert.ok(detailHtml.includes("1 of 1 checks verified"));
  assert.ok(detailHtml.includes("<strong>bold</strong>"));
  assert.ok(detailHtml.includes('class="tab on" href="/v2/ui/w/darius?tab=milestones"'));
  assert.ok(!detailHtml.includes("<script>bad()</script>"));
  assert.ok(detailHtml.includes("&lt;script&gt;bad()&lt;/script&gt;"));
});

test("/v2/ui copy and empty states stay correct with one open item, no Djinn, and long setting names", async () => {
  const deps = makeUiFixture();
  const baseReq = {
    host: "darius.example.internal",
    remoteIp: "100.64.0.1",
    authorization: null,
    tailnetDevice: "phone-1",
    body: "",
  };
  const page = async (path: string): Promise<string> => {
    const res = await handleControlPlaneRequest({ ...baseReq, method: "GET", path }, deps);
    assert.equal(res.status, 200);
    return res.rawBody ?? "";
  };

  // Two open items take the plural verb, in the headline and in the banner.
  const twoOpen = await page("/v2/ui");
  assert.match(twoOpen, /1 lit candle<\/a> and <a [^>]*>1 pending approval<\/a> need you\./u);
  assert.ok(twoOpen.includes("<strong>2 items need you</strong>"));

  // One open item takes the singular verb.
  const approval = deps.store.getApproval("apr_1");
  assert.ok(approval);
  deps.store.createApproval({ ...approval, status: "denied", resolvedAt: "2026-12-14T10:06:00Z" });
  const oneOpen = await page("/v2/ui");
  assert.match(oneOpen, /1 lit candle<\/a> needs you\./u);
  assert.ok(oneOpen.includes("<strong>1 item needs you</strong>"));

  // An empty thread shows its heading, and the hint does not name a side of the screen.
  deps.store.upsertWorkspace({
    id: "ws_2",
    slug: "acme-web",
    displayName: "Acme Web",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "A",
    dailySpendCap: null,
    createdAt: "2026-12-14T00:00:00Z",
  });
  const emptyDesk = await page("/v2/ui/w/acme-web?tab=djinns");
  assert.ok(emptyDesk.includes("Wake your Master Djinn"));
  assert.ok(!emptyDesk.includes('class="dj-turn '));
  assert.ok(emptyDesk.includes("Send a message in the chat to wake its Master Djinn."));
  assert.ok(!emptyDesk.includes("on the left"));

  // Setting names wrap after an underscore.
  assert.ok((await page("/v2/ui/settings/models")).includes("REQUIRE_<wbr>PASSKEY_<wbr>APPROVE"));
});

test("POST /v2/approvals/:id/resolve enforces human approve scope and records a trusted event", async () => {
  const baseDeps = makeUiFixture();
  const notified: string[] = [];
  const deps = {
    ...baseDeps,
    onApprovalResolved: (info: { readonly approvalId: string; readonly decision: "approved" | "denied" }) => {
      notified.push(`${info.approvalId}:${info.decision}`);
    },
  };

  // Agent order token is refused on approval resolution.
  const agentDenied = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_1/resolve",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer order-token-secret",
      tailnetDevice: null,
      body: JSON.stringify({ decision: "approved", note: "auto" }),
    },
    deps,
  );
  assert.equal(agentDenied.status, 403);

  // Human operator approves cleanly.
  const humanOk = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/approvals/apr_1/resolve",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: JSON.stringify({ decision: "approved", note: "Looks safe" }),
    },
    deps,
  );
  assert.equal(humanOk.status, 200);
  assert.equal(deps.store.getApproval("apr_1")?.status, "approved");
  assert.deepEqual(notified, ["apr_1:approved"]);
});

test("/v2/ui passkey enrollment, management, and approval step-up UI renders policy states safely without leaking secrets", async () => {
  const baseDeps = makeUiFixture();
  const bootstrapSecret = "super-secret-bootstrap-passphrase-never-rendered";
  const deps = {
    ...baseDeps,
    authConfig: {
      ...baseDeps.authConfig,
      requirePasskeyForApprove: true,
      webauthnRpId: "darius.example.internal",
    },
    passkeyBootstrapSecret: bootstrapSecret,
  };
  const baseReq = {
    host: "darius.example.internal",
    remoteIp: "100.64.0.1",
    authorization: null,
    tailnetDevice: "phone-1",
    body: "",
  };

  // Client JS includes WebAuthn helpers and remains valid ES syntax.
  const jsRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/assets/app.js" }, deps);
  assert.equal(jsRes.status, 200);
  const jsText = jsRes.rawBody ?? "";
  assert.doesNotThrow(() => new Function(jsText));
  assert.ok(jsText.includes("navigator.credentials.create"));
  assert.ok(jsText.includes("navigator.credentials.get"));
  assert.ok(jsText.includes("/v2/auth/passkeys/register/verify"));
  assert.ok(jsText.includes("spkiDerToPem"));

  // /v2/ui/settings/passkeys redirects cleanly to /v2/ui/settings/models#passkeys.
  const redir = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/settings/passkeys" }, deps);
  assert.equal(redir.status, 302);
  assert.equal(redir.headers?.find((h) => h.name === "location")?.value, "/v2/ui/settings/models#passkeys");

  // With REQUIRE_PASSKEY_APPROVE=1 and 0 passkeys: overview & settings show clear enroll CTA, approval card has passkey labels & metadata, bootstrapSecret never leaks.
  const fleetRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui" }, deps);
  assert.equal(fleetRes.status, 200);
  const fleetHtml = fleetRes.rawBody ?? "";
  assert.ok(fleetHtml.includes("Required · 0 enrolled"));
  assert.ok(fleetHtml.includes("Approve with Passkey"));
  assert.ok(fleetHtml.includes('data-ws="ws_1"'));
  assert.ok(fleetHtml.includes('id="passkey-config"'));
  assert.ok(!fleetHtml.includes(bootstrapSecret));

  const zeroRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/settings/models" }, deps);
  assert.equal(zeroRes.status, 200);
  const zeroHtml = zeroRes.rawBody ?? "";
  assert.ok(zeroHtml.includes('id="passkeys"'));
  assert.ok(zeroHtml.includes('class="pk-notice"'));
  assert.ok(zeroHtml.includes('id="pk-bootstrap"'));
  assert.ok(zeroHtml.includes("Enroll First Passkey"));
  assert.ok(!zeroHtml.includes(bootstrapSecret));

  // With 1 passkey enrolled: bootstrap field disappears, CTA switches to Additional, and last key cannot be revoked.
  deps.store.upsertPasskeyCredential({
    id: "cred_pixel_primary_123456",
    label: "Phone Primary",
    rpId: "darius.example.internal",
    algorithm: "ES256",
    publicKeyPem: "-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----\n",
    signCount: 3,
    createdAt: "2026-12-17T10:00:00Z",
    lastUsedAt: "2026-12-17T12:00:00Z",
  });
  const oneRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/settings/models" }, deps);
  assert.equal(oneRes.status, 200);
  const oneHtml = oneRes.rawBody ?? "";
  assert.ok(!oneHtml.includes('id="pk-bootstrap"'));
  assert.ok(!oneHtml.includes('class="pk-notice"'));
  assert.ok(oneHtml.includes("Phone Primary"));
  assert.ok(oneHtml.includes("Enroll Additional Passkey"));
  assert.ok(oneHtml.includes("Last key"));
  assert.ok(!oneHtml.includes("data-revoke-passkey"));

  // With 2 passkeys enrolled: both show active Revoke buttons.
  deps.store.upsertPasskeyCredential({
    id: "cred_laptop_backup_789012",
    label: "Laptop Backup",
    rpId: "darius.example.internal",
    algorithm: "EdDSA",
    publicKeyPem: "-----BEGIN PUBLIC KEY-----\nTEST2\n-----END PUBLIC KEY-----\n",
    signCount: 0,
    createdAt: "2026-12-17T11:00:00Z",
    lastUsedAt: null,
  });
  const twoRes = await handleControlPlaneRequest({ ...baseReq, method: "GET", path: "/v2/ui/settings/models" }, deps);
  assert.equal(twoRes.status, 200);
  const twoHtml = twoRes.rawBody ?? "";
  assert.ok(twoHtml.includes("Laptop Backup"));
  assert.ok(twoHtml.includes('data-revoke-passkey data-id="cred_pixel_primary_123456"'));
  assert.ok(twoHtml.includes('data-revoke-passkey data-id="cred_laptop_backup_789012"'));
});

test("app.js WebAuthn enrollment and approval step-up execute end-to-end with real P-256 SPKI crypto against http.ts", async () => {
  const baseDeps = makeUiFixture();
  const rpId = "darius.example.internal";
  const origin = "https://darius.example.internal";
  const bootstrapSecret = "e2e-bootstrap-secret-42";
  const verifier = new PasskeyVerifier();
  const deps = {
    ...baseDeps,
    authConfig: {
      ...baseDeps.authConfig,
      requirePasskeyForApprove: true,
      webauthnRpId: rpId,
    },
    passkeyVerifier: verifier,
    passkeyBootstrapSecret: bootstrapSecret,
  };
  const jsRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui/assets/app.js",
      host: rpId,
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  const jsText = jsRes.rawBody ?? "";

  // Minimal DOM + WebAuthn navigator harness backed by real P-256 key generation and signing.
  interface MockEl {
    id?: string;
    value: string;
    disabled: boolean;
    textContent: string;
    className: string;
    attrs: Record<string, string>;
    listeners: Record<string, Array<(ev: { preventDefault: () => void }) => Promise<void> | void>>;
    getAttribute: (name: string) => string | null;
    setAttribute: (name: string, val: string) => void;
    addEventListener: (ev: string, fn: (e: { preventDefault: () => void }) => Promise<void> | void) => void;
    closest: (sel: string) => MockEl | null;
    querySelector: (sel: string) => MockEl | null;
    querySelectorAll: (sel: string) => MockEl[];
  }
  const makeEl = (opts: {
    id?: string;
    value?: string;
    attrs?: Record<string, string>;
    parent?: MockEl | null;
    children?: Record<string, MockEl>;
  } = {}): MockEl => {
    const el: MockEl = {
      id: opts.id,
      value: opts.value ?? "",
      disabled: false,
      textContent: "",
      className: "",
      attrs: opts.attrs ?? {},
      listeners: {},
      getAttribute(name) {
        return name in el.attrs ? (el.attrs[name] ?? null) : null;
      },
      setAttribute(name, val) {
        el.attrs[name] = val;
      },
      addEventListener(ev, fn) {
        el.listeners[ev] = el.listeners[ev] ?? [];
        el.listeners[ev]?.push(fn);
      },
      closest() {
        return opts.parent ?? null;
      },
      querySelector(sel) {
        return opts.children?.[sel] ?? null;
      },
      querySelectorAll() {
        return [];
      },
    };
    return el;
  };

  const pkLabel = makeEl({ id: "pk-label", value: "Pixel 10a" });
  const pkBootstrap = makeEl({ id: "pk-bootstrap", value: bootstrapSecret });
  const pkEnrollBtn = makeEl({ id: "pk-enroll-btn" });
  const pkMsg = makeEl({ id: "pk-msg" });
  const enrollForm = makeEl({ id: "passkey-enroll-form" });

  const aprNote = makeEl({ value: "Approved via WebAuthn" });
  const aprMsg = makeEl();
  const aprBox = makeEl({
    attrs: { "data-id": "apr_1", "data-ws": "ws_1", "data-payload-sha": "" },
    children: { "input[name=note]": aprNote, "[data-msg]": aprMsg },
  });
  const aprBtn = makeEl({
    attrs: { "data-approval-decision": "approved" },
    parent: aprBox,
  });

  const byId = new Map<string, MockEl>([
    ["pk-label", pkLabel],
    ["pk-bootstrap", pkBootstrap],
    ["pk-enroll-btn", pkEnrollBtn],
    ["pk-msg", pkMsg],
    ["passkey-enroll-form", enrollForm],
  ]);
  const mockDoc = {
    documentElement: makeEl(),
    cookie: "",
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: () => null,
    querySelectorAll: (sel: string) => (sel === "[data-approval-decision]" ? [aprBtn] : []),
    addEventListener: () => {},
  };

  let privateKeyPem = "";
  let enrolledCredId = "";
  let signCounter = 0;

  const mockNavigator = {
    credentials: {
      async create() {
        const pair = generateKeyPairSync("ec", {
          namedCurve: "prime256v1",
          publicKeyEncoding: { type: "spki", format: "der" },
          privateKeyEncoding: { type: "pkcs8", format: "pem" },
        });
        privateKeyPem = pair.privateKey;
        enrolledCredId = Buffer.from("pixel-10a-cred-id-bytes").toString("base64url");
        const spkiBuf = new Uint8Array(pair.publicKey).buffer;
        return {
          id: enrolledCredId,
          response: {
            getPublicKey: () => spkiBuf,
            getPublicKeyAlgorithm: () => -7,
          },
        };
      },
      async get(opts: { publicKey: { challenge: Uint8Array; rpId: string } }) {
        signCounter += 1;
        const challengeB64Url = Buffer.from(opts.publicKey.challenge).toString("base64url");
        const clientDataBytes = Buffer.from(
          JSON.stringify({ type: "webauthn.get", challenge: challengeB64Url, origin, crossOrigin: false }),
          "utf8",
        );
        const rpIdHash = createHash("sha256").update(opts.publicKey.rpId, "utf8").digest();
        const flagsAndCounter = Buffer.alloc(5);
        flagsAndCounter[0] = 0x05; // UP | UV
        flagsAndCounter.writeUInt32BE(signCounter, 1);
        const authDataBytes = Buffer.concat([rpIdHash, flagsAndCounter]);
        const clientDataHash = createHash("sha256").update(clientDataBytes).digest();
        const signatureBytes = sign("sha256", Buffer.concat([authDataBytes, clientDataHash]), privateKeyPem);
        return {
          id: enrolledCredId,
          response: {
            clientDataJSON: new Uint8Array(clientDataBytes).buffer,
            authenticatorData: new Uint8Array(authDataBytes).buffer,
            signature: new Uint8Array(signatureBytes).buffer,
          },
        };
      },
    },
  };

  const mockFetch = async (url: string, init?: { method?: string; body?: string }) => {
    const out = await handleControlPlaneRequest(
      {
        method: init?.method ?? "GET",
        path: url,
        host: rpId,
        remoteIp: "100.64.0.1",
        origin,
        secFetchSite: "same-origin",
        contentType: "application/json",
        authorization: null,
        tailnetDevice: "phone-1",
        body: init?.body ?? "",
      },
      deps,
    );
    const bodyText = out.rawBody ?? JSON.stringify(out.body);
    return {
      status: out.status,
      ok: out.status >= 200 && out.status < 300,
      text: async () => bodyText,
      json: async () => JSON.parse(bodyText),
    };
  };

  const mockWindow = {
    isSecureContext: true,
    PublicKeyCredential: fakePublicKeyCredential,
    location: { origin, hostname: rpId, href: `${origin}/v2/ui/settings/models`, reload: () => {} },
  };
  const runApp = new Function("window", "document", "navigator", "fetch", "setTimeout", jsText);
  runApp(mockWindow, mockDoc, mockNavigator, mockFetch, noopTimeout);

  // 1. Submit #passkey-enroll-form -> runs real SPKI PEM extraction and registers on Control Plane.
  const submitHandler = enrollForm.listeners.submit?.[0];
  assert.ok(submitHandler !== undefined, "enroll form submit listener should be attached");
  await submitHandler({ preventDefault: () => {} });
  assert.match(pkMsg.textContent, /Passkey enrolled \(Pixel 10a, ES256\)/u, pkMsg.textContent);
  assert.equal(pkBootstrap.value, "", "bootstrap secret input must be cleared after submit");
  assert.equal(deps.store.listPasskeyCredentials().length, 1);

  // 2. Refresh cached policy by clicking Approve on apr_1 -> requests challenge, signs with real P-256 key, and resolves approval!
  // Re-initialize app with a fresh page load (so cachedPasskeyPolicy reads the newly enrolled credential).
  const aprClickHandler = aprBtn.listeners.click?.[0];
  assert.ok(aprClickHandler !== undefined);
  // Reset cached policy by re-running app.js on a fresh page representing /v2/ui after reload.
  const aprBtn2 = makeEl({ attrs: { "data-approval-decision": "approved" }, parent: aprBox });
  const mockDoc2 = { ...mockDoc, querySelectorAll: (sel: string) => (sel === "[data-approval-decision]" ? [aprBtn2] : []) };
  runApp(mockWindow, mockDoc2, mockNavigator, mockFetch, noopTimeout);
  const aprClick2 = aprBtn2.listeners.click?.[0];
  assert.ok(aprClick2 !== undefined);
  await aprClick2({ preventDefault: () => {} });

  assert.match(aprMsg.textContent, /Approval approved/u, aprMsg.textContent);
  assert.equal(deps.store.getApproval("apr_1")?.status, "approved");
  assert.equal(deps.store.getApproval("apr_1")?.resolvedBy, `passkey:${enrolledCredId}`);
  assert.equal(deps.store.getPasskeyCredential(enrolledCredId)?.signCount, 1);
});
