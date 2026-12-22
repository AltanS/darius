/**
 * Seeded in-memory Control Plane preview for the v2 web UI (`/v2/ui`).
 *
 *   node scripts/v2-ui-preview.ts --host 127.0.0.1 --port 4790
 *
 * Pass `--host` once per bind address. Wildcard binds are refused. Every visitor acts as
 * the demo approver device, so serve it only on a private network. All data is generic,
 * lives in memory, and never leaves the process: `fetch` answers from a canned model
 * catalog and refuses every other URL.
 *
 * Extra routes: `/demo/reset` restores the seed, `/demo/event` sends one live event.
 */

import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { encryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import type {
  ControlPlaneStore,
  MilestoneStatus,
  SpecCheckStatus,
  SpecStatus,
  WorkerRecord,
} from "../src/v2/control-plane/store.ts";
import { startControlPlaneServer, type RunningControlPlane } from "../src/v2/server.ts";

const DEMO_DEVICE = "phone-1";
const DEMO_VAULT_KEY_HEX = "d5".repeat(32);
const LOOPBACK = "127.0.0.1";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Keeps the scheduler and the stale-worker sweep from touching the seeded records. */
const NEVER_TICK_MS = 2_000_000_000;

const AUTH: AuthConfig = {
  proxyIps: [LOOPBACK],
  allowedHosts: [],
  allowedDevices: [DEMO_DEVICE],
  approverDevices: [DEMO_DEVICE],
  requirePasskeyForApprove: false,
  webauthnRpId: "darius.example.internal",
  vaultMasterKeyHex: DEMO_VAULT_KEY_HEX,
};

const DEMO_CATALOG = new Map<string, string>([
  [
    "generativelanguage.googleapis.com",
    JSON.stringify({
      models: [
        { name: "models/gemini-4-helium", displayName: "Gemini 4 Helium", inputTokenLimit: 1_000_000 },
        { name: "models/gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", inputTokenLimit: 1_000_000 },
        { name: "models/gemini-4-neon", displayName: "Gemini 4 Neon", inputTokenLimit: 2_000_000 },
      ],
    }),
  ],
  [
    "api.anthropic.com",
    JSON.stringify({
      data: [
        { id: "claude-opus-5-6", display_name: "Claude Opus 5.6" },
        { id: "claude-sonnet-5-6", display_name: "Claude Sonnet 5.6" },
        { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" },
      ],
    }),
  ],
]);

function installOfflineFetch(): void {
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : input);
      const body = DEMO_CATALOG.get(url.hostname);
      if (body === undefined) throw new Error(`preview is offline: refused ${url.hostname}`);
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    },
    { preconnect: (): void => {} },
  );
}

function ago(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

function ahead(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

function seedWorkspaces(store: ControlPlaneStore): void {
  const rows = [
    { slug: "acme-web", name: "Acme Web", icon: "🏺", isolation: "container", cap: 25 },
    { slug: "northstar-api", name: "Northstar API", icon: "🧭", isolation: "microvm", cap: 40 },
    { slug: "desert-ops", name: "Desert Ops", icon: "🐪", isolation: "container", cap: 15 },
    { slug: "field-notes", name: "Field Notes", icon: null, isolation: "container", cap: null },
  ] as const;
  for (const row of rows) {
    store.upsertWorkspace({
      id: `ws_${row.slug}`,
      slug: row.slug,
      displayName: row.name,
      defaultIsolation: row.isolation,
      iconKind: row.icon === null ? null : "emoji",
      iconValue: row.icon,
      dailySpendCap: row.cap,
      createdAt: ago(60 * DAY),
    });
  }
}

function demoWorkers(): readonly WorkerRecord[] {
  return [
    {
      id: "wk_workstation",
      name: "workstation-1",
      drivers: ["container", "microvm"],
      repos: ["acme-web", "northstar-api", "desert-ops", "field-notes", "caravan-site", "oasis-mobile"],
      status: "online",
      protocolVersion: 2,
      lastHeartbeatAt: ago(4_000),
    },
    {
      id: "wk_laptop",
      name: "laptop-1",
      drivers: ["container"],
      repos: ["acme-web", "field-notes"],
      status: "online",
      protocolVersion: 2,
      lastHeartbeatAt: ago(11_000),
    },
    {
      id: "wk_buildbox",
      name: "buildbox-1",
      drivers: ["container"],
      repos: ["northstar-api"],
      status: "draining",
      protocolVersion: 2,
      lastHeartbeatAt: ago(3 * MINUTE),
    },
  ];
}

function seedDjinns(store: ControlPlaneStore): void {
  const rows = [
    { id: "dj_acme", ws: "acme-web", role: "master", title: "Master Djinn (Acme Web)", status: "running", model: "claude-sonnet-5-6", branch: null, cost: 1.84 },
    { id: "dj_acme_checkout", ws: "acme-web", role: "task", title: "Rebuild the checkout summary", status: "running", model: "claude-sonnet-5-6", branch: "darius/checkout-summary", cost: 0.92 },
    { id: "dj_north", ws: "northstar-api", role: "master", title: "Master Djinn (Northstar API)", status: "waiting_human", model: "gemini-4-helium", branch: null, cost: 0.47 },
    { id: "dj_north_limits", ws: "northstar-api", role: "task", title: "Add per-token rate limits", status: "blocked", model: "gemini-4-helium", branch: "darius/rate-limits", cost: 2.31 },
    { id: "dj_desert", ws: "desert-ops", role: "master", title: "Master Djinn (Desert Ops)", status: "idle", model: "gemini-4-hydrogen", branch: null, cost: 0.06 },
  ] as const;
  for (const row of rows) {
    store.createDjinn({
      id: row.id,
      workspaceId: `ws_${row.ws}`,
      role: row.role,
      parentDjinnId: null,
      title: row.title,
      status: row.status,
      harness: "pi",
      model: row.model,
      isolation: "container",
      branchRef: row.branch,
      baseCommitSha: null,
      createdAt: ago(9 * DAY),
      updatedAt: ago(6 * MINUTE),
    });
    store.createRun({
      id: `run_${row.id.slice(3)}`,
      workspaceId: `ws_${row.ws}`,
      djinnId: row.id,
      jobId: null,
      workerId: "wk_workstation",
      idempotencyKey: `demo:${row.id}`,
      status: row.status === "running" ? "running" : "succeeded",
      isolation: "container",
      branchRef: row.branch,
      commitSha: row.branch === null ? null : "4f1c9ae27b60",
      failureReason: null,
      costUsd: row.cost,
      createdAt: ago(40 * MINUTE),
      finishedAt: row.status === "running" ? null : ago(20 * MINUTE),
    });
  }
  store.enqueueMessage({
    djinnId: "dj_north_limits",
    senderKind: "master_djinn",
    senderId: "dj_north",
    zone: "untrusted",
    body: "Pick a limiter store before you continue.",
    branchRef: null,
    createdAt: ago(8 * MINUTE),
  });
}

function seedThreads(store: ControlPlaneStore): void {
  const say = (ws: string, djinn: string, who: "operator" | "djinn", body: string, msAgo: number): void => {
    const fromOperator = who === "operator";
    store.appendEvent({
      workspaceId: `ws_${ws}`,
      djinnId: djinn,
      runId: null,
      kind: fromOperator ? "djinn.message" : "djinn.reply",
      zone: fromOperator ? "trusted" : "untrusted",
      isHumanOperator: fromOperator,
      sourceEventIds: [],
      payload: fromOperator
        ? { senderKind: "operator", senderId: "operator", body }
        : { body, model: "claude-sonnet-5-6", costUsd: 0.0412, toolsUsed: ["list_milestones", "query_memory"] },
      createdAt: ago(msAgo),
    });
  };
  say("acme-web", "dj_acme", "operator", "What is left before we can ship the new checkout?", 52 * MINUTE);
  say(
    "acme-web",
    "dj_acme",
    "djinn",
    "Two specs are open in **M14**:\n\n- `03-tax-lines` waits for a rounding rule. I lit a Candle for it.\n- `04-receipt-email` has 1 of 3 checks verified.\n\nThe Task Djinn on `darius/checkout-summary` is running the visual checks now.",
    50 * MINUTE,
  );
  say("acme-web", "dj_acme", "operator", "Run the receipt checks on workstation-1 when the summary is done.", 14 * MINUTE);
  say("acme-web", "dj_acme", "djinn", "Queued. The receipt checks start after the summary branch passes. I will report here.", 13 * MINUTE);
  say("northstar-api", "dj_north", "operator", "Start on the rate limits.", 3 * HOUR);
  say("northstar-api", "dj_north", "djinn", "The Task Djinn needs a decision first. Where do the counters live: PostgreSQL or memory?", 2 * HOUR);
}

function seedCandles(store: ControlPlaneStore): void {
  const rows = [
    {
      ws: "acme-web",
      key: "decision:tax-rounding",
      title: "Choose how tax lines round",
      body: "The cart rounds each line. The invoice rounds the total. They differ by one cent on 3 of 40 test orders.\n\nWhich rule is correct: round each line, or round the total?",
      severity: "high",
      djinn: "dj_acme",
      msAgo: 48 * MINUTE,
    },
    {
      ws: "northstar-api",
      key: "decision:limiter-store",
      title: "Pick a store for rate limit counters",
      body: "PostgreSQL survives a restart and adds about 2 ms to each request. Memory is faster and resets on deploy.",
      severity: "medium",
      djinn: "dj_north",
      msAgo: 2 * HOUR,
    },
    {
      ws: "desert-ops",
      key: "vigil:certificate-expiry",
      title: "The staging certificate expires in 9 days",
      body: "The vigil reads the certificate each morning. Renewal did not run on the last two attempts.",
      severity: "medium",
      djinn: "dj_desert",
      msAgo: 7 * HOUR,
    },
  ] as const;
  for (const row of rows) {
    store.upsertCandle({
      id: `cnd_${row.key}`,
      workspaceId: `ws_${row.ws}`,
      key: row.key,
      title: row.title,
      body: row.body,
      severity: row.severity,
      state: "lit",
      owningDjinnId: row.djinn,
      sourceRunId: null,
      answerText: null,
      trustedEventId: null,
      litAt: ago(row.msAgo),
      updatedAt: ago(row.msAgo),
    });
    store.appendEvent({
      workspaceId: `ws_${row.ws}`,
      djinnId: row.djinn,
      runId: null,
      kind: "candle.lit",
      zone: "untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { key: row.key, title: row.title, severity: row.severity, state: "lit" },
      createdAt: ago(row.msAgo),
    });
  }
}

function seedApprovals(store: ControlPlaneStore): void {
  store.createApproval({
    id: "apr_publish",
    workspaceId: "ws_acme-web",
    djinnId: "dj_acme",
    runId: "run_acme",
    capability: "http.write",
    summary: "Publish the winter landing page to the CMS",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: ago(9 * MINUTE),
    resolvedAt: null,
    payloadSha256: hashApiToken("demo landing page payload"),
    method: "POST",
    targetUrl: "https://cms.example.com/v1/pages/winter",
    credentialLabel: "cms-publish",
  });
  store.createApproval({
    id: "apr_push",
    workspaceId: "ws_northstar-api",
    djinnId: "dj_north_limits",
    runId: "run_north_limits",
    capability: "git.push",
    summary: "Push darius/rate-limits to the shared remote",
    status: "pending",
    resolvedBy: null,
    resolvedVia: null,
    resolutionNote: null,
    trustedEventId: null,
    createdAt: ago(31 * MINUTE),
    resolvedAt: null,
  });
  store.createHandoff({
    id: "hof_demo_pair",
    kind: "pair_device",
    status: "pending",
    requestedBy: "device:laptop-1",
    workspaceId: null,
    verifyCode: "K7M-4P2",
    claimSecretSha256: hashApiToken("demo claim"),
    meta: { deviceName: "laptop-1", requestedScope: "order" },
    stagedCiphertextHex: null,
    stagedNonceHex: null,
    stagedTagHex: null,
    resultCiphertextHex: null,
    resultNonceHex: null,
    resultTagHex: null,
    resolvedBy: null,
    trustedEventId: null,
    expiresAt: ahead(6 * HOUR),
    createdAt: ago(MINUTE),
    resolvedAt: null,
    claimedAt: null,
  });
}

function seedJobs(store: ControlPlaneStore): void {
  const rows = [
    { ws: "acme-web", slug: "nightly-visual-check", title: "Nightly visual check", kind: "schedule", cron: "0 3 * * *", due: 9 * HOUR, fails: 0, paused: false, blocked: null },
    { ws: "northstar-api", slug: "contract-tests", title: "API contract tests", kind: "schedule", cron: "*/30 * * * *", due: 17 * MINUTE, fails: 0, paused: false, blocked: null },
    { ws: "desert-ops", slug: "certificate-expiry", title: "Certificate expiry vigil", kind: "vigil", cron: "0 6 * * *", due: 13 * HOUR, fails: 2, paused: false, blocked: null },
    { ws: "desert-ops", slug: "log-rotation", title: "Rotate old logs", kind: "schedule", cron: "0 1 * * 0", due: null, fails: 3, paused: false, blocked: "Disk quota reached" },
    { ws: "field-notes", slug: "weekly-digest", title: "Weekly digest", kind: "schedule", cron: "0 8 * * 1", due: null, fails: 0, paused: true, blocked: null },
  ] as const;
  for (const row of rows) {
    store.upsertJob({
      id: `job_${row.slug}`,
      workspaceId: `ws_${row.ws}`,
      djinnId: null,
      slug: row.slug,
      title: row.title,
      triggerKind: row.kind,
      scheduleCron: row.cron,
      checkCommand: null,
      isolationOverride: null,
      readsUntrustedExt: false,
      paused: row.paused,
      blockedReason: row.blocked,
      consecutiveSameFailures: row.fails,
      lastFailureReason: row.blocked,
      nextDueAt: row.due === null ? null : ahead(row.due),
    });
  }
}

interface DemoSpec {
  readonly slug: string;
  readonly title: string;
  readonly status: SpecStatus;
  readonly checks: readonly (readonly [description: string, command: string, status: SpecCheckStatus])[];
}

interface DemoMilestone {
  readonly ws: string;
  readonly number: number;
  readonly slug: string;
  readonly title: string;
  readonly summary: string;
  readonly status: MilestoneStatus;
  readonly workedMsAgo: number;
  readonly specs: readonly DemoSpec[];
}

const DEMO_MILESTONES: readonly DemoMilestone[] = [
  {
    ws: "acme-web",
    number: 14,
    slug: "M14-checkout",
    title: "One-page checkout",
    summary: "Shoppers finish an order on one page. The cart, address and payment steps no longer load separately.",
    status: "in_progress",
    workedMsAgo: 13 * MINUTE,
    specs: [
      { slug: "01-layout", title: "Single page layout", status: "complete", checks: [["The page has one form", "bun test checkout/layout", "verified"], ["No layout shift on a phone", "bun run audit --mobile", "verified"]] },
      { slug: "02-summary", title: "Order summary panel", status: "in_progress", checks: [["Totals match the cart", "bun test checkout/summary", "verified"], ["The panel stays visible while you scroll", "bun run visual summary", "pending"]] },
      { slug: "03-tax-lines", title: "Tax lines", status: "blocked", checks: [["Rounding matches the invoice", "bun test checkout/tax", "failed"]] },
      { slug: "04-receipt-email", title: "Receipt email", status: "pending", checks: [["The email renders in dark mode", "bun run visual receipt", "verified"], ["The email links to the order", "bun test receipt/link", "pending"], ["Plain text part exists", "bun test receipt/text", "pending"]] },
    ],
  },
  { ws: "acme-web", number: 13, slug: "M13-search", title: "Faster product search", summary: "Search results appear while the shopper types. Typing errors still find the right product.", status: "complete", workedMsAgo: 4 * DAY, specs: [{ slug: "01-index", title: "Search index", status: "complete", checks: [["Results return in 80 ms", "bun run bench search", "verified"]] }] },
  { ws: "acme-web", number: 15, slug: "M15-gift-cards", title: "Gift cards", summary: "Shoppers buy, send and redeem gift cards.", status: "not_started", workedMsAgo: 6 * DAY, specs: [] },
  { ws: "northstar-api", number: 7, slug: "M7-rate-limits", title: "Rate limits for each token", summary: "Each API token gets its own request limit. A client that goes over the limit gets a clear answer and a retry time.", status: "blocked", workedMsAgo: 2 * HOUR, specs: [{ slug: "01-counters", title: "Request counters", status: "blocked", checks: [["Counters survive a restart", "bun test limits/restart", "pending"], ["The 429 answer has a retry time", "bun test limits/answer", "verified"]] }] },
  { ws: "northstar-api", number: 8, slug: "M8-webhooks", title: "Signed webhooks", summary: "Partners can check that a webhook came from us.", status: "not_started", workedMsAgo: 8 * DAY, specs: [] },
  { ws: "desert-ops", number: 3, slug: "M3-backups", title: "Tested backups", summary: "A restore runs every week and proves that the backups work.", status: "in_progress", workedMsAgo: 20 * HOUR, specs: [{ slug: "01-restore", title: "Weekly restore", status: "in_progress", checks: [["The restore finishes", "make restore-test", "verified"], ["Row counts match", "make restore-compare", "pending"]] }] },
];

function seedMilestones(store: ControlPlaneStore): void {
  for (const ms of DEMO_MILESTONES) {
    const milestoneId = `ms_${ms.ws}_${String(ms.number)}`;
    store.upsertMilestone({
      id: milestoneId,
      workspaceId: `ws_${ms.ws}`,
      number: ms.number,
      slug: ms.slug,
      title: ms.title,
      summary: ms.summary,
      status: ms.status,
      owner: null,
      targetDate: null,
      readmeMd: `## Goal\n\n${ms.summary}\n\n## Out of scope\n\n- New payment providers\n- Changes to the **admin** pages`,
      lastWorkAt: ago(ms.workedMsAgo),
      createdAt: ago(40 * DAY - ms.number * DAY),
      updatedAt: ago(ms.workedMsAgo),
    });
    for (const spec of ms.specs) {
      const specId = `${milestoneId}_${spec.slug}`;
      store.upsertSpec({
        id: specId,
        milestoneId,
        slug: spec.slug,
        title: spec.title,
        status: spec.status,
        dependsOn: [],
        bodyMd: "",
        updatedAt: ago(ms.workedMsAgo),
      });
      for (const [itemIndex, [description, command, status]] of spec.checks.entries()) {
        store.upsertSpecCheck({
          id: `${specId}_${String(itemIndex)}`,
          specId,
          itemIndex,
          description,
          command,
          expected: "exit 0",
          status,
          verifiedAt: status === "verified" ? ago(ms.workedMsAgo) : null,
        });
      }
    }
  }
  store.upsertWorklogThread({
    id: "wl_checkout",
    workspaceId: "ws_acme-web",
    milestoneId: "ms_acme-web_14",
    specId: null,
    title: "Order summary panel",
    stage: "dispatched",
    createdAt: ago(5 * HOUR),
    updatedAt: ago(30 * MINUTE),
  });
  store.appendWorklogEntry({
    id: "wle_checkout",
    threadId: "wl_checkout",
    kind: "decision",
    body: "The panel stays at the side on a desktop and moves **below the form** on a phone.",
    createdAt: ago(5 * HOUR),
  });
}

function seedMemory(store: ControlPlaneStore): void {
  const ruling = (ws: string, key: string, decision: string, note: string, msAgo: number): void => {
    store.appendEvent({
      workspaceId: `ws_${ws}`,
      djinnId: null,
      runId: null,
      kind: "operator.ruling",
      zone: "trusted",
      isHumanOperator: true,
      sourceEventIds: [],
      payload: { key, decision, note },
      createdAt: ago(msAgo),
    });
  };
  ruling("acme-web", "decision:cart-storage", "answer", "Keep the cart in the session for 30 days.", 3 * DAY);
  ruling("acme-web", "decision:image-format", "answer", "Use AVIF. Keep JPEG as the fallback.", 5 * DAY);
  ruling("northstar-api", "decision:token-format", "accept", "Accepted as proposed.", 2 * DAY);
  for (const [ws, key, severity, summary] of [
    ["acme-web", "finding:slow-hero", "medium", "The hero image loads 400 ms late on slow phones."],
    ["desert-ops", "finding:renewal-hook", "high", "The certificate renewal hook exits with code 1."],
  ] as const) {
    store.appendEvent({
      workspaceId: `ws_${ws}`,
      djinnId: null,
      runId: null,
      kind: "finding.recorded",
      zone: "untrusted",
      isHumanOperator: false,
      sourceEventIds: [],
      payload: { key, severity, summary },
      createdAt: ago(DAY),
    });
  }
  store.appendEvent({
    workspaceId: "ws_desert-ops",
    djinnId: null,
    runId: null,
    kind: "vigil.checked",
    zone: "untrusted",
    isHumanOperator: false,
    sourceEventIds: [],
    payload: { vigil_slug: "certificate-expiry", outcome: "failing", detail: "9 days left" },
    createdAt: ago(7 * HOUR),
  });
}

function seedAccess(store: ControlPlaneStore): void {
  for (const [provider, label, workspaceId, budget] of [
    ["gemini", "default-gemini", null, 120],
    ["anthropic", "default-anthropic", null, 200],
    ["external-http", "cms-publish", "ws_acme-web", null],
  ] as const) {
    store.upsertWorkspaceKey({
      id: `key_${label}`,
      workspaceId,
      provider,
      label,
      ...encryptVaultSecret("demo-value-not-a-key", DEMO_VAULT_KEY_HEX),
      monthlyBudgetUsd: budget,
      updatedAt: ago(12 * DAY),
    });
  }
  for (const [fromModel, toModel, workspaceId] of [
    ["balanced", "claude-sonnet-5-6", null],
    ["fast", "gemini-4-hydrogen", "ws_desert-ops"],
  ] as const) {
    store.upsertModelOverride({
      id: `ov_${fromModel}`,
      workspaceId,
      fromModel,
      toModel,
      approvedBy: `device:${DEMO_DEVICE}`,
      trustedEventId: null,
      createdAt: ago(10 * DAY),
      updatedAt: ago(10 * DAY),
    });
  }
  for (const [id, label, expiresAt, revokedAt] of [
    ["tok_workstation", "workstation-1", ahead(80 * DAY), null],
    ["tok_laptop", "laptop-1", ahead(12 * DAY), null],
    ["tok_tablet", "tablet-1", ahead(30 * DAY), ago(2 * DAY)],
  ] as const) {
    store.addApiToken({
      id,
      label,
      tokenHash: hashApiToken(`demo ${label}`),
      scope: "order",
      isHuman: false,
      workspaceId: null,
      expiresAt,
      revokedAt,
      createdAt: ago(20 * DAY),
    });
  }
  store.upsertPasskeyCredential({
    id: "cred_demo_phone_primary",
    label: "Phone",
    rpId: "darius.example.internal",
    algorithm: "ES256",
    publicKeyPem: "-----BEGIN PUBLIC KEY-----\nDEMO\n-----END PUBLIC KEY-----\n",
    signCount: 41,
    createdAt: ago(20 * DAY),
    lastUsedAt: ago(5 * HOUR),
  });
}

async function bootControlPlane(): Promise<RunningControlPlane> {
  const plane = await startControlPlaneServer({
    host: LOOPBACK,
    port: 0,
    authConfig: AUTH,
    tickIntervalMs: NEVER_TICK_MS,
    providerFactory: ({ provider, model }) => ({
      providerName: provider,
      model,
      step: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1_400));
        return {
          assistantText:
            "This is a **demo reply**. The preview has no model behind it.\n\n- 2 machine workers are online.\n- The lit Candles need your ruling.",
          toolCalls: [],
          done: true,
          costUsd: 0.0031,
          inputTokens: 900,
          outputTokens: 60,
        };
      },
    }),
  });
  seedWorkspaces(plane.store);
  for (const worker of demoWorkers()) plane.store.upsertWorker(worker);
  seedDjinns(plane.store);
  seedThreads(plane.store);
  seedCandles(plane.store);
  seedApprovals(plane.store);
  seedJobs(plane.store);
  seedMilestones(plane.store);
  seedMemory(plane.store);
  seedAccess(plane.store);
  return plane;
}

interface PreviewArgs {
  readonly hosts: readonly string[];
  readonly port: number;
}

function parseArgs(argv: readonly string[]): PreviewArgs {
  const hosts: string[] = [];
  let port = 4790;
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`${String(flag)} needs a value`);
    if (flag === "--host") hosts.push(value);
    else if (flag === "--port") port = Number(value);
    else throw new Error(`unknown option ${String(flag)} (use --host and --port)`);
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("--port must be 1 to 65535");
  if (hosts.some((host) => host === "0.0.0.0" || host === "::" || host === "*")) {
    throw new Error("wildcard binds are refused: name each address with --host");
  }
  return { hosts: hosts.length > 0 ? hosts : [LOOPBACK], port };
}

function listen(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host, port, ipv6Only: host.includes(":") }, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function redirectHome(res: ServerResponse): void {
  res.writeHead(302, { location: "/v2/ui", "cache-control": "no-store" }).end();
}

function stop(): void {
  process.exit(0);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  installOfflineFetch();
  let plane = await bootControlPlane();

  const heartbeat = setInterval(() => {
    for (const worker of demoWorkers()) plane.store.upsertWorker(worker);
  }, 20_000);
  heartbeat.unref();

  const resetDemo = async (res: ServerResponse): Promise<void> => {
    const previous = plane;
    plane = await bootControlPlane();
    redirectHome(res);
    await previous.close();
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.url === "/" || req.url === undefined) {
      redirectHome(res);
      return;
    }
    if (req.url === "/demo/reset") {
      void resetDemo(res);
      return;
    }
    if (req.url === "/demo/event") {
      plane.eventsHub.publish({ name: "candle.lit", workspaceId: "ws_acme-web", data: { key: "demo:event" } });
      res.writeHead(204).end();
      return;
    }
    const upstream = request(
      {
        host: LOOPBACK,
        port: plane.port,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, "x-tailnet-device": DEMO_DEVICE },
      },
      (answer) => {
        // The preview changes often, so browsers must not keep an old stylesheet or script.
        res.writeHead(answer.statusCode ?? 502, { ...answer.headers, "cache-control": "no-store" });
        answer.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  };

  const servers = args.hosts.map(() => createServer(handle));
  await Promise.all(servers.map((server, i) => listen(server, args.hosts[i] ?? LOOPBACK, args.port)));
  console.log(`v2 UI preview on port ${String(args.port)}: ${args.hosts.join(", ")}`);

  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

await main();
