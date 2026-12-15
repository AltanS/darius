import assert from "node:assert/strict";
import { test } from "node:test";

import { hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { escapeHtml } from "../src/v2/web/dashboard-ui.ts";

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
