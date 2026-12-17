import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  completeSlashCommand,
  defaultConsoleConfig,
  parseConsoleConfigJson,
  parseSlashInput,
  validateConsoleConfig,
} from "../src/v2/contracts/console.ts";
import {
  consoleConfigPath,
  consoleSecretsPath,
  loadConsoleConfig,
  readConsoleSecret,
  removeConsoleSecret,
  saveConsoleConfig,
  saveConsoleSecret,
} from "../src/v2/console/config-store.ts";
import {
  createHttpConsoleBackend,
  createMaskedInputState,
  createSelectMenuState,
  executeConsoleLine,
  getFilteredOptions,
  processMaskedInputChunk,
  renderSelectMenuFrame,
  stepSelectMenu,
  stripAnsi,
  type ConsoleBackend,
  type ConsoleSessionContext,
} from "../src/v2/console/app.ts";
import { decryptVaultSecret, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest, type ControlPlaneDeps } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { ProviderModelCatalogCache } from "../src/v2/control-plane/model-catalog.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { isString } from "../src/v2/contracts/json.ts";

const sandbox = mkdtempSync(join(tmpdir(), "darius-v2-console-"));
process.env.DARIUS_CONFIG_DIR = sandbox;
process.env.CLAUDE_CONFIG_DIR = join(sandbox, "claude");
test.after(() => rmSync(sandbox, { recursive: true, force: true }));

test("ConsoleConfig validates local and remote modes and rejects secret leaks", () => {
  const def = defaultConsoleConfig();
  assert.equal(validateConsoleConfig(def).ok, true);

  const remoteBad = validateConsoleConfig({ ...def, mode: "remote", db: { ...def.db, remoteUrl: "http://insecure.example.com" } });
  assert.equal(remoteBad.ok, false);

  const remoteOk = validateConsoleConfig({ ...def, mode: "remote", db: { ...def.db, remoteUrl: "https://darius.example.internal" } });
  assert.equal(remoteOk.ok, true);

  const secretLeak = validateConsoleConfig({
    ...def,
    auth: { ...def.auth, tokenLabel: ["sk", "ant", "api03", "leak"].join("-") },
  });
  assert.equal(secretLeak.ok, false);

  const roundTrip = parseConsoleConfigJson(JSON.stringify(def));
  assert.equal(roundTrip.ok, true);
});

test("parseSlashInput and completeSlashCommand handle slash commands, aliases, and chat", () => {
  assert.deepEqual(parseSlashInput("   "), { kind: "empty" });
  assert.deepEqual(parseSlashInput("/db remote https://darius.example.internal"), {
    kind: "slash",
    command: "db",
    args: ["remote", "https://darius.example.internal"],
  });
  assert.deepEqual(parseSlashInput("/exit"), { kind: "slash", command: "quit", args: [] });
  assert.deepEqual(parseSlashInput("/nope"), { kind: "unknown_slash", rawCommand: "/nope" });
  assert.deepEqual(parseSlashInput("check the failing vigil"), { kind: "chat", text: "check the failing vigil" });

  assert.deepEqual(completeSlashCommand("/st"), ["/status"]);
  assert.deepEqual(completeSlashCommand("/mo"), ["/model"]);
  assert.deepEqual(completeSlashCommand("/w"), ["/workspaces", "/workers"]);
  assert.deepEqual(completeSlashCommand("/auth key g"), ["/auth key gemini"]);
  assert.deepEqual(completeSlashCommand("/model av"), ["/model available"]);
  assert.deepEqual(parseSlashInput("/"), { kind: "slash", command: "palette", args: [] });
  assert.deepEqual(parseSlashInput("/ws darius"), { kind: "slash", command: "workspaces", args: ["darius"] });
  assert.deepEqual(completeSlashCommand("hello"), []);
});

test("select menu widget supports arrow navigation, live search filtering, quick keys, and Esc cancel", () => {
  const opts = {
    title: "Select Gemini model",
    options: [
      { value: "gemini-2.5-pro", label: "gemini-2.5-pro", badge: "balanced", hint: "Gemini 2.5 Pro · 1M ctx" },
      { value: "gemini-2.5-flash", label: "gemini-2.5-flash", badge: "fast", hint: "Gemini 2.5 Flash · 1M ctx" },
      { value: "gemini-2.5-flash-lite", label: "gemini-2.5-flash-lite", badge: "fast", hint: "Lite" },
    ],
    filterable: true,
  };
  const state = createSelectMenuState(opts);
  stepSelectMenu(state, "flash");
  assert.equal(getFilteredOptions(state).length, 2);
  stepSelectMenu(state, "\u001b[B");
  const frame = renderSelectMenuFrame(opts, state);
  assert.match(frame.join("\n"), /gemini-2\.5-flash-lite/);
  stepSelectMenu(state, "\r");
  assert.equal(state.done, true);
  assert.equal(state.cancelled, false);
  assert.equal(state.selectedValue, "gemini-2.5-flash-lite");

  const quickState = createSelectMenuState({ ...opts, filterable: false });
  stepSelectMenu(quickState, "2");
  assert.equal(quickState.selectedValue, "gemini-2.5-flash");

  const escState = createSelectMenuState(opts);
  stepSelectMenu(escState, "\u001b");
  assert.equal(escState.cancelled, true);
});

test("processMaskedInputChunk strips bracketed paste, ANSI escapes, and handles backspace/cancel", () => {
  const pasted = createMaskedInputState();
  processMaskedInputChunk(pasted, "\u001b[200~my-pasted-api-key-123\u001b[201~\r");
  assert.equal(pasted.done, true);
  assert.equal(pasted.cancelled, false);
  assert.equal(pasted.buffer, "my-pasted-api-key-123");

  const split = createMaskedInputState();
  processMaskedInputChunk(split, "\u001b[20");
  processMaskedInputChunk(split, "0~abcX\u007fdef\u001b[A\u001b[201~\n");
  assert.equal(split.done, true);
  assert.equal(split.buffer, "abcdef");

  const cancelled = createMaskedInputState();
  processMaskedInputChunk(cancelled, "partial\u0003");
  assert.equal(cancelled.done, true);
  assert.equal(cancelled.cancelled, true);
});

test("config-store persists v2-console.json and 0o600 v2-secrets.json separately", () => {
  const cfg = defaultConsoleConfig();
  assert.equal(saveConsoleConfig(cfg).ok, true);
  assert.deepEqual(loadConsoleConfig(), cfg);

  saveConsoleSecret("provider:anthropic", "placeholder-secret-value");
  assert.equal(readConsoleSecret("provider:anthropic"), "placeholder-secret-value");
  assert.equal(statSync(consoleSecretsPath()).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(consoleConfigPath(), "utf8"), /placeholder-secret-value/);

  assert.equal(removeConsoleSecret("provider:anthropic"), true);
  assert.equal(readConsoleSecret("provider:anthropic"), null);
});

test("executeConsoleLine runs /status, /db, /backup, /auth, /djinn, /candles, and plain chat", async () => {
  const sentMessages: string[] = [];
  const candleActions: string[] = [];
  const backend: ConsoleBackend = {
    async fetchDashboard() {
      return {
        generatedAt: "2026-12-14T11:00:00Z",
        djinns: [
          {
            id: "dj_master_1",
            workspaceId: "demo-ws",
            role: "master",
            title: "Master Djinn",
            status: "idle",
            harness: "pi",
            model: "gemini-4-neon",
            pendingMessages: 0,
            activeRunId: null,
            spendTodayUsd: 0.12,
          },
        ],
        litCandles: [
          {
            id: "c_1",
            workspaceId: "demo-ws",
            key: "vigil:daily",
            title: "Daily check failed",
            severity: "high",
            state: "lit",
            owningDjinnId: "dj_master_1",
            litAt: "2026-12-14T08:00:00Z",
          },
        ],
        pendingApprovals: 1,
        dueJobs: 2,
        failingVigils: 1,
        onlineWorkers: 2,
      };
    },
    async sendDjinnMessage(_cfg, workspace, body) {
      sentMessages.push(`${workspace}:${body}`);
      return `Delivered to ${workspace}`;
    },
    async applyCandleAction(_cfg, opts) {
      candleActions.push(`${opts.workspace}/${opts.key}:${opts.action}:${opts.note ?? ""}`);
      return `Updated ${opts.key}`;
    },
  };

  const ctx: ConsoleSessionContext = {
    config: defaultConsoleConfig(),
    promptSecret: async () => "masked-test-key-value",
    saveConfig: saveConsoleConfig,
    saveSecret: saveConsoleSecret,
    removeSecret: removeConsoleSecret,
    backend,
  };

  const statusRes = await executeConsoleLine("/status", ctx);
  assert.equal(statusRes.exit, false);
  assert.match(statusRes.lines.join("\n"), /2 workers, 1 djinns, 1 lit candles/);
  assert.match(statusRes.lines.join("\n"), /skills:\s+not installed \(run darius skill install\)/);

  const dbRes = await executeConsoleLine("/db remote https://darius.example.internal", ctx);
  assert.match(dbRes.lines[0] ?? "", /Switched to remote mode/);
  assert.equal(ctx.config.mode, "remote");

  const backupRes = await executeConsoleLine("/backup set my-darius-bucket https://s3.example.internal eu-central", ctx);
  assert.match(backupRes.lines[0] ?? "", /my-darius-bucket/);

  const authRes = await executeConsoleLine("/auth key anthropic", ctx);
  assert.match(authRes.lines[0] ?? "", /Saved anthropic API key/);
  assert.deepEqual(ctx.config.auth.providersConfigured, ["anthropic"]);

  const useRes = await executeConsoleLine("/djinn use demo-ws", ctx);
  assert.match(useRes.lines[0] ?? "", /Attached console to workspace 'demo-ws'/);

  const chatRes = await executeConsoleLine("summarize the failing vigil", ctx);
  assert.deepEqual(sentMessages, ["demo-ws:summarize the failing vigil"]);
  assert.match(chatRes.lines[0] ?? "", /Delivered to demo-ws/);

  const candleRes = await executeConsoleLine("/candles answer demo-ws vigil:daily Keep old config", ctx);
  assert.deepEqual(candleActions, ["demo-ws/vigil:daily:answer:Keep old config"]);
  assert.match(candleRes.lines[0] ?? "", /Updated vigil:daily/);

  const quitRes = await executeConsoleLine("/quit", ctx);
  assert.equal(quitRes.exit, true);
});

test("console /auth and /model sync end-to-end with real Control Plane HTTP routes", async () => {
  const masterKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_darius",
    slug: "darius",
    displayName: "Darius",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 25,
    createdAt: "2026-12-15T08:00:00Z",
  });
  store.upsertWorker({
    id: "workstation-1",
    name: "workstation-1",
    drivers: ["container", "microvm"],
    status: "online",
    protocolVersion: 1,
    lastHeartbeatAt: "2026-12-15T10:00:00Z",
  });
  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.5"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["workstation-1"],
    vaultMasterKeyHex: masterKey,
  };
  const deps = { store, authConfig, eventsHub: new McpEventsHub() };

  const fetchFn: typeof fetch = async (input, init) => {
    const rawUrl = isString(input) ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl);
    const hdrs = new Headers(init?.headers);
    const body = isString(init?.body) ? init.body : "";
    const out = await handleControlPlaneRequest(
      {
        method: init?.method ?? "GET",
        path: `${parsed.pathname}${parsed.search}`,
        host: parsed.host,
        remoteIp: "::ffff:100.64.0.5",
        authorization: hdrs.get("authorization"),
        tailnetDevice: "workstation-1",
        body,
      },
      deps,
    );
    const resBody = out.rawBody ?? JSON.stringify(out.body);
    return new Response(resBody, {
      status: out.status,
      headers: { "content-type": out.contentType ?? "application/json" },
    });
  };

  let nextSecret = "gem-placeholder-secret-value";
  const cfg = {
    ...defaultConsoleConfig(),
    mode: "remote" as const,
    db: { ...defaultConsoleConfig().db, remoteUrl: "https://darius.example.internal" },
  };
  const ctx: ConsoleSessionContext = {
    config: cfg,
    promptSecret: async () => nextSecret,
    saveConfig: saveConsoleConfig,
    saveSecret: saveConsoleSecret,
    removeSecret: removeConsoleSecret,
    backend: createHttpConsoleBackend({ fetchFn }),
  };

  // Refuse raw API keys passed directly on the command line.
  const leakedArg = await executeConsoleLine(`/auth key gemini ${["AI", "zaSyFakeKeyValue123456"].join("")}`, ctx);
  assert.match(leakedArg.lines[0] ?? "", /never pass API keys on the command line/);

  // Attach workspace and check /workspaces lists real workspaces from GET /v2/workspaces.
  await executeConsoleLine("/djinn use darius", ctx);
  const wsOut = await executeConsoleLine("/workspaces", ctx);
  assert.match(wsOut.lines.join("\n"), /\*\s+darius\s+Darius\s+\[container\]/);

  // Upload a Gemini key via /auth key google (alias normalized to gemini).
  const addGem = await executeConsoleLine("/auth key google prod-gem --budget 40", ctx);
  assert.match(addGem.lines[0] ?? "", /Saved gemini API key \(label=prod-gem, scope=global/);
  assert.match(addGem.lines[0] ?? "", /remote Control Plane vault/);
  const storedGem = store.listWorkspaceKeys(null).find((k) => k.provider === "gemini");
  assert.ok(storedGem !== undefined);
  assert.equal(decryptVaultSecret(storedGem, masterKey), "gem-placeholder-secret-value");

  // /auth keys and /status reflect remote vaulted keys without leaking plaintext.
  const keysOut = await executeConsoleLine("/auth keys", ctx);
  assert.match(keysOut.lines.join("\n"), /gemini\s+prod-gem\s+\[global\]\s+budget=\$40\/mo/);
  assert.doesNotMatch(keysOut.lines.join("\n"), /gem-placeholder-secret-value/);

  // Neutral tier resolves immediately to Gemini.
  const tierOut = await executeConsoleLine("/model resolve balanced", ctx);
  assert.match(tierOut.lines[0] ?? "", /Resolved 'balanced' -> gemini\/gemini-2\.5-pro \(tier: balanced, source: tier\)/);

  // Pinned sonnet fails closed, lights missing-key:anthropic when --light-candle is passed, and suggests remap.
  const blocked = await executeConsoleLine("/model resolve sonnet --light-candle", ctx);
  assert.match(blocked.lines.join("\n"), /Blocked: 'sonnet' requires 'anthropic'/);
  assert.match(blocked.lines.join("\n"), /Lit Candle: missing-key:anthropic/);
  assert.match(blocked.lines.join("\n"), /\/model remap sonnet gemini-2\.5-pro/);

  // Approve trusted remap via /model remap -> closes missing-key:anthropic Candle.
  const remapped = await executeConsoleLine("/model remap sonnet gemini-2.5-pro", ctx);
  assert.match(remapped.lines.join("\n"), /Approved trusted remap \[darius\]: sonnet -> gemini-2\.5-pro/);
  assert.match(remapped.lines.join("\n"), /Answered open Candle: missing-key:anthropic/);

  // /model list shows the trusted override and /model resolve sonnet now succeeds.
  const listOverrides = await executeConsoleLine("/model list", ctx);
  assert.match(listOverrides.lines.join("\n"), /sonnet -> gemini-2\.5-pro/);
  const resolvedNow = await executeConsoleLine("/model resolve sonnet", ctx);
  assert.match(resolvedNow.lines[0] ?? "", /Resolved 'sonnet' -> gemini\/gemini-2\.5-pro.*trusted_override/);

  // Clear the override via /model clear sonnet -> sonnet blocks again until Anthropic key is added.
  const cleared = await executeConsoleLine("/model clear sonnet", ctx);
  assert.match(cleared.lines[0] ?? "", /Removed model override 'sonnet' \[darius\]/);
  const blockedAgain = await executeConsoleLine("/model resolve sonnet --light-candle", ctx);
  assert.match(blockedAgain.lines.join("\n"), /Lit Candle: missing-key:anthropic/);

  // Adding an Anthropic key automatically answers the open missing-key:anthropic Candle!
  nextSecret = "ant-placeholder-secret-value";
  const addAnt = await executeConsoleLine("/auth key anthropic", ctx);
  assert.match(addAnt.lines.join("\n"), /Answered open Candles: ws_darius\/missing-key:anthropic/);
  const directSonnet = await executeConsoleLine("/model resolve sonnet", ctx);
  assert.match(directSonnet.lines[0] ?? "", /Resolved 'sonnet' -> anthropic\/claude-sonnet-4-6.*direct/);
});

test("interactive /auth key gemini queries live Gemini models, lets operator pick defaults, and supports /ws and / palette", async () => {
  const masterKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_darius",
    slug: "darius",
    displayName: "Darius",
    defaultIsolation: "container",
    iconKind: null,
    iconValue: null,
    dailySpendCap: 25,
    createdAt: "2026-12-15T08:00:00Z",
  });
  store.upsertWorker({
    id: "workstation-1",
    name: "workstation-1",
    drivers: ["container", "microvm"],
    status: "online",
    protocolVersion: 1,
    lastHeartbeatAt: "2026-12-15T10:00:00Z",
  });
  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.5"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["workstation-1"],
    vaultMasterKeyHex: masterKey,
  };

  let upstreamCalls = 0;
  const mockProviderFetch: typeof fetch = async () => {
    upstreamCalls += 1;
    return new Response(
      JSON.stringify({
        models: [
          {
            name: "models/gemini-2.5-pro",
            displayName: "Gemini 2.5 Pro",
            supportedGenerationMethods: ["generateContent"],
            inputTokenLimit: 1048576,
            outputTokenLimit: 65536,
          },
          {
            name: "models/gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            supportedGenerationMethods: ["generateContent"],
            inputTokenLimit: 1048576,
            outputTokenLimit: 65536,
          },
          {
            name: "models/text-embedding-004",
            displayName: "Embedding",
            supportedGenerationMethods: ["embedContent"],
          },
        ],
      }),
      { status: 200 },
    );
  };

  const deps: ControlPlaneDeps = {
    store,
    authConfig,
    eventsHub: new McpEventsHub(),
    modelCatalog: new ProviderModelCatalogCache(),
    modelCatalogFetch: mockProviderFetch,
  };

  const fetchFn: typeof fetch = async (input, init) => {
    const rawUrl = isString(input) ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl);
    const hdrs = new Headers(init?.headers);
    const body = isString(init?.body) ? init.body : "";
    const out = await handleControlPlaneRequest(
      {
        method: init?.method ?? "GET",
        path: `${parsed.pathname}${parsed.search}`,
        host: parsed.host,
        remoteIp: "::ffff:100.64.0.5",
        authorization: hdrs.get("authorization"),
        tailnetDevice: "workstation-1",
        body,
      },
      deps,
    );
    const resBody = out.rawBody ?? JSON.stringify(out.body);
    return new Response(resBody, {
      status: out.status,
      headers: { "content-type": out.contentType ?? "application/json" },
    });
  };

  // Scripted interactive picks:
  // 1) Pick gemini-2.5-pro for balanced
  // 2) Follow-up: remap sonnet
  // 3) Pick gemini-2.5-flash for sonnet
  // 4) /ws picker: pick darius
  // 5) / palette: pick /status
  const pickQueue = ["gemini-2.5-pro", "sonnet", "gemini-2.5-flash", "darius", "/status"];
  const seenTitles: string[] = [];

  const ctx: ConsoleSessionContext = {
    config: {
      ...defaultConsoleConfig(),
      mode: "remote",
      db: { ...defaultConsoleConfig().db, remoteUrl: "https://darius.example.internal" },
    },
    interactive: true,
    promptSecret: async () => "live-gemini-key-test",
    promptSelect: async (opts) => {
      seenTitles.push(opts.title);
      return pickQueue.shift() ?? null;
    },
    promptText: async () => null,
    withSpinner: async (_msg, work) => work(),
    saveConfig: saveConsoleConfig,
    saveSecret: saveConsoleSecret,
    removeSecret: removeConsoleSecret,
    backend: createHttpConsoleBackend({ fetchFn }),
  };

  const addOut = await executeConsoleLine("/auth key gemini", ctx);
  assert.match(addOut.lines.join("\n"), /Discovered 2 live gemini model\(s\)/);
  assert.match(addOut.lines.join("\n"), /Approved trusted model mapping \[global\]: balanced -> gemini-2\.5-pro/);
  assert.match(addOut.lines.join("\n"), /Approved trusted model mapping \[global\]: sonnet -> gemini-2\.5-flash/);
  assert.equal(upstreamCalls, 1);

  // /model available uses cached catalog (still 1 upstream call!) and excludes embedding models.
  const availOut = await executeConsoleLine("/model available", ctx);
  assert.match(availOut.lines.join("\n"), /gemini-2\.5-pro/);
  assert.match(availOut.lines.join("\n"), /gemini-2\.5-flash/);
  assert.doesNotMatch(availOut.lines.join("\n"), /text-embedding-004/);
  assert.equal(upstreamCalls, 1);

  // default inherits balanced override, sonnet uses its trusted override!
  const resDefault = await executeConsoleLine("/model resolve default", ctx);
  assert.match(resDefault.lines[0] ?? "", /Resolved 'default' -> gemini\/gemini-2\.5-pro.*trusted_override/);
  const resSonnet = await executeConsoleLine("/model resolve sonnet", ctx);
  assert.match(resSonnet.lines[0] ?? "", /Resolved 'sonnet' -> gemini\/gemini-2\.5-flash.*trusted_override/);

  // Before picking a chat focus, /status distinguishes synced fleet workspaces from terminal chat focus.
  const preFocusStatus = await executeConsoleLine("/status", ctx);
  assert.match(stripAnsi(preFocusStatus.lines.join("\n")), /Chat focus\s+all fleet \(1 synced/);

  // Interactive /ws attaches workspace 'darius'.
  const wsOut = await executeConsoleLine("/ws", ctx);
  assert.match(wsOut.lines[0] ?? "", /Attached console to workspace 'darius'/);
  assert.equal(ctx.config.activeWorkspace, "darius");

  // Bare `/` palette opens actions and runs /status rendering the rounded Unicode box card.
  const paletteOut = await executeConsoleLine("/", ctx);
  const plainCard = stripAnsi(paletteOut.lines.join("\n"));
  assert.match(plainCard, /╭─ darius console/);
  assert.match(plainCard, /State scope\s+global on Control Plane/);
  assert.match(plainCard, /Scheduler\s+central single-dispatch/);
  assert.match(plainCard, /Workers\s+1 online: workstation-1 \[container, microvm\]/);
  assert.match(plainCard, /Chat focus\s+darius/);
  assert.match(plainCard, /Skills\s+not installed \(run darius skill install\)/);
  assert.match(plainCard, /balanced -> gemini-2\.5-pro/);
  assert.ok(seenTitles.some((t) => t.includes("Select default (balanced) model for gemini")));

  // /workers lists online worker names, drivers, and central scheduler summary.
  const workersOut = await executeConsoleLine("/workers", ctx);
  assert.match(workersOut.lines.join("\n"), /Scheduler: central/);
  assert.match(workersOut.lines.join("\n"), /workstation-1\s+\[online\]\s+drivers=container, microvm/);
});
