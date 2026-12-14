import assert from "node:assert/strict";
import { test } from "node:test";

import { type AuthConfig } from "../src/v2/control-plane/auth.ts";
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
  store.createDjinn({
    id: "dj_master_1",
    workspaceId: "ws_1",
    role: "master",
    parentDjinnId: null,
    title: "Master <img src=x onerror=alert(2)>",
    status: "idle",
    harness: "pi",
    model: "claude-sonnet",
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
  store.upsertWorker({
    id: "wk_1",
    name: "worker-1",
    drivers: ["container"],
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
    readmeMd: "## Goal\nSmall kernel.",
    lastWorkAt: "2026-12-14T10:00:00Z",
    createdAt: "2026-12-14T00:00:00Z",
    updatedAt: "2026-12-14T10:00:00Z",
  });
  store.upsertSpec({
    id: "sp:1",
    milestoneId: "ms:ws_1:M3-v2",
    slug: "01-contracts",
    title: "Core Contracts",
    status: "complete",
    dependsOn: [],
    bodyMd: "# Contracts",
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

test("Automation Dashboard UI routes enforce auth, set CSP, escape untrusted HTML, and render finder and top summary", async () => {
  const deps = makeUiFixture();

  // Unauthenticated UI request fails closed.
  const denied = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui",
      host: "darius.example.internal",
      remoteIp: "100.64.9.9",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(denied.status, 403);

  // Fleet dashboard renders with CSP, zero raw XSS tags, and no left accent border rule.
  const fleet = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(fleet.status, 200);
  assert.equal(fleet.contentType, "text/html; charset=utf-8");
  assert.ok(fleet.headers?.some((h) => h.name === "content-security-policy"));
  const fleetHtml = fleet.rawBody ?? "";
  assert.ok(fleetHtml.includes("DuckDB Memory Explorer"));
  assert.ok(fleetHtml.includes("worker-1"));
  assert.ok(!fleetHtml.includes("<script>alert(1)</script>"));
  assert.ok(!fleetHtml.includes("<img src=x onerror=alert(2)>"));
  assert.ok(fleetHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!fleetHtml.includes("border-left:"));

  // Workspace view renders icon badge and Milestone Finder with Last worked on & Newest.
  const wsRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui/w/darius",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(wsRes.status, 200);
  const wsHtml = wsRes.rawBody ?? "";
  assert.ok(wsHtml.includes('id="milestone-finder-dialog"'));
  assert.ok(wsHtml.includes("Last worked on"));
  assert.ok(wsHtml.includes("Newest"));
  assert.ok(wsHtml.includes("ws-icon"));
  assert.ok(!wsHtml.includes("<script>bad()</script>"));

  // Milestone detail renders simple top summary card BEFORE specs section.
  const detailRes = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/ui/w/darius/milestones/M3-v2",
      host: "darius.example.internal",
      remoteIp: "100.64.0.1",
      authorization: null,
      tailnetDevice: "phone-1",
      body: "",
    },
    deps,
  );
  assert.equal(detailRes.status, 200);
  const detailHtml = detailRes.rawBody ?? "";
  const summaryPos = detailHtml.indexOf('data-testid="milestone-summary"');
  const specsPos = detailHtml.indexOf("Specs (1)");
  assert.ok(summaryPos > 0);
  assert.ok(specsPos > summaryPos);
  assert.ok(detailHtml.includes("1/1 checks verified"));
  assert.ok(!detailHtml.includes("<script>bad()</script>"));
  assert.ok(detailHtml.includes("&lt;script&gt;bad()&lt;/script&gt;"));
});
