import assert from "node:assert/strict";
import { test } from "node:test";

import type { JsonValue } from "../src/core/model.ts";
import { isJsonRecord, isString } from "../src/v2/contracts/json.ts";
import { encryptVaultSecret, hashApiToken, type AuthConfig } from "../src/v2/control-plane/auth.ts";
import { handleControlPlaneRequest } from "../src/v2/control-plane/http.ts";
import { McpEventsHub } from "../src/v2/control-plane/mcp-events-hub.ts";
import { fetchProviderModels, ProviderModelCatalogCache } from "../src/v2/control-plane/model-catalog.ts";
import { resolveModelSelection } from "../src/v2/control-plane/model-routing.ts";
import { HYDRATE_ALL_SQL, PostgresControlPlaneStore, type SyncSqlDriver } from "../src/v2/control-plane/pg-store.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { createPiModelProvider } from "../src/v2/worker/providers.ts";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function makeFixture() {
  const store = new MemoryControlPlaneStore();
  store.upsertWorkspace({
    id: "ws_darius",
    slug: "darius",
    displayName: "Darius",
    defaultIsolation: "container",
    iconKind: "emoji",
    iconValue: "D",
    dailySpendCap: 25,
    createdAt: "2026-12-14T10:00:00Z",
  });
  store.addApiToken({
    id: "tok_agent",
    label: "agent-order",
    tokenHash: hashApiToken("agent-order-token"),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_darius",
    revokedAt: null,
  });

  // Configure ONLY a Gemini API key (no Anthropic key).
  const enc = encryptVaultSecret("fake-gemini-key-for-test", MASTER_KEY);
  store.upsertWorkspaceKey({
    id: "key_gem",
    workspaceId: "ws_darius",
    provider: "gemini",
    label: "default",
    ciphertextHex: enc.ciphertextHex,
    nonceHex: enc.nonceHex,
    tagHex: enc.tagHex,
    monthlyBudgetUsd: 50,
    updatedAt: "2026-12-14T10:00:00Z",
  });

  const authConfig: AuthConfig = {
    proxyIps: ["100.64.0.5"],
    allowedHosts: ["darius.example.internal"],
    allowedDevices: ["workstation-1"],
    vaultMasterKeyHex: MASTER_KEY,
  };
  return { store, authConfig, eventsHub: new McpEventsHub() };
}

test("Option A: pinned sonnet with only Gemini key fails closed, lights one Candle, and resolves after trusted human remap", async () => {
  const deps = makeFixture();

  // 1. Ritual asks for concrete pin 'sonnet' with only Gemini key -> fails closed (422) and lights missing-key:anthropic Candle.
  const unresolved = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/darius/model-resolve",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: JSON.stringify({ ritualSlug: "nightly-audit", requested: "sonnet" }),
    },
    deps,
  );
  assert.equal(unresolved.status, 422);
  assert.ok(isJsonRecord(unresolved.body));
  assert.equal(unresolved.body.resolved, false);
  assert.ok(isJsonRecord(unresolved.body.failure));
  assert.equal(unresolved.body.failure.missingProvider, "anthropic");
  assert.ok(isJsonRecord(unresolved.body.candle));
  assert.equal(unresolved.body.candle.key, "missing-key:anthropic");
  assert.equal(unresolved.body.candle.state, "lit");

  // 2. Non-human agent cannot ratify a model override (strict human approve scope).
  const agentDenied = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/darius/model-overrides",
      host: "darius.example.internal",
      remoteIp: "127.0.0.1",
      authorization: "Bearer agent-order-token",
      tailnetDevice: null,
      body: JSON.stringify({ fromModel: "sonnet", toModel: "gemini-2.5-pro" }),
    },
    deps,
  );
  assert.equal(agentDenied.status, 403);

  // 3. Human operator ratifies trusted workspace override sonnet -> gemini-2.5-pro, which also closes the missing-key Candle.
  const overrideRes = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/darius/model-overrides",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: JSON.stringify({ fromModel: "sonnet", toModel: "gemini-2.5-pro" }),
    },
    deps,
  );
  assert.equal(overrideRes.status, 201);
  assert.ok(isJsonRecord(overrideRes.body));
  assert.equal(overrideRes.body.closedCandleKey, "missing-key:anthropic");
  assert.equal(deps.store.getCandleByKey("ws_darius", "missing-key:anthropic")?.state, "answered");

  // 4. Now 'sonnet' resolves cleanly to gemini-2.5-pro via trusted_override!
  const resolved = await handleControlPlaneRequest(
    {
      method: "POST",
      path: "/v2/workspaces/darius/model-resolve",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: JSON.stringify({ ritualSlug: "nightly-audit", requested: "sonnet" }),
    },
    deps,
  );
  assert.equal(resolved.status, 200);
  assert.ok(isJsonRecord(resolved.body));
  assert.ok(isJsonRecord(resolved.body.selection));
  assert.equal(resolved.body.selection.provider, "gemini");
  assert.equal(resolved.body.selection.model, "gemini-2.5-pro");
  assert.equal(resolved.body.selection.source, "trusted_override");
});

test("neutral tiers, OpenRouter exact-model proxy, and explicit opt-in fallback lists resolve cleanly", () => {
  // Neutral tiers resolve directly to configured Gemini key with zero Candles.
  const fast = resolveModelSelection({
    workspaceId: "ws_1",
    requested: "fast",
    availableProviders: new Set(["gemini"]),
    overrides: [],
  });
  assert.equal(fast.ok, true);
  if (fast.ok) {
    assert.equal(fast.provider, "gemini");
    assert.equal(fast.model, "gemini-2.5-flash");
    assert.equal(fast.source, "tier");
  }

  const balanced = resolveModelSelection({
    workspaceId: "ws_1",
    requested: "balanced",
    availableProviders: new Set(["gemini"]),
    overrides: [],
  });
  assert.equal(balanced.ok, true);
  if (balanced.ok) {
    assert.equal(balanced.provider, "gemini");
    assert.equal(balanced.model, "gemini-2.5-pro");
  }

  // OpenRouter runs real Sonnet without swapping vendors when Anthropic direct key is absent.
  const viaOr = resolveModelSelection({
    workspaceId: "ws_1",
    requested: "sonnet",
    availableProviders: new Set(["openrouter"]),
    overrides: [],
  });
  assert.equal(viaOr.ok, true);
  if (viaOr.ok) {
    assert.equal(viaOr.provider, "openrouter");
    assert.equal(viaOr.model, "anthropic/claude-sonnet-4.6");
    assert.equal(viaOr.source, "openrouter_proxy");
  }

  // Explicit opt-in fallback list walks in order.
  const fallbackList = resolveModelSelection({
    workspaceId: "ws_1",
    requested: ["sonnet", "gemini-2.5-pro"],
    availableProviders: new Set(["gemini"]),
    overrides: [],
  });
  assert.equal(fallbackList.ok, true);
  if (fallbackList.ok) {
    assert.equal(fallbackList.provider, "gemini");
    assert.equal(fallbackList.model, "gemini-2.5-pro");
    assert.equal(fallbackList.source, "fallback_list");
  }

  // Explicit allowProviderFallback opt-in resolves same tier on available provider.
  const optIn = resolveModelSelection({
    workspaceId: "ws_1",
    requested: "haiku",
    availableProviders: new Set(["gemini"]),
    overrides: [],
    allowProviderFallback: true,
  });
  assert.equal(optIn.ok, true);
  if (optIn.ok) {
    assert.equal(optIn.provider, "gemini");
    assert.equal(optIn.model, "gemini-2.5-flash");
    assert.equal(optIn.source, "explicit_provider_fallback");
  }
});

test("PostgresControlPlaneStore persists and hydrates workspace_model_overrides across restarts", () => {
  const statements: string[] = [];
  const driver: SyncSqlDriver = {
    exec(sql: string): void {
      statements.push(sql);
    },
    queryJsonValue(sql: string): JsonValue {
      if (sql === HYDRATE_ALL_SQL) {
        return {
          model_overrides: [
            {
              id: "mov_1",
              workspace_id: "ws_darius",
              from_model: "sonnet",
              to_model: "gemini-2.5-pro",
              approved_by: "device:workstation-1",
              trusted_event_id: "ev_123",
              created_at: "2026-12-14T10:00:00Z",
              updated_at: "2026-12-14T10:00:00Z",
            },
          ],
        };
      }
      return null;
    },
  };

  const store = new PostgresControlPlaneStore(driver);
  assert.equal(store.hydrateCounts().modelOverrides, 1);
  assert.equal(store.listModelOverrides("ws_darius")[0]?.toModel, "gemini-2.5-pro");

  store.upsertModelOverride({
    id: "mov_2",
    workspaceId: "ws_darius",
    fromModel: "opus",
    toModel: "gemini-2.5-pro",
    approvedBy: "device:workstation-1",
    trustedEventId: "ev_124",
    createdAt: "2026-12-14T10:05:00Z",
    updatedAt: "2026-12-14T10:05:00Z",
  });
  assert.ok(statements.some((s) => s.includes("INSERT INTO workspace_model_overrides")));

  const deleted = store.deleteModelOverride("ws_darius", "opus");
  assert.equal(deleted, true);
  assert.ok(statements.some((s) => s.includes("DELETE FROM workspace_model_overrides")));
  assert.equal(store.listModelOverrides("ws_darius").length, 1);
});

test("createPiModelProvider supports Gemini, Anthropic, OpenAI, and OpenRouter over fetch", async () => {
  const seenHeaders: { provider: string; headerName: string; url: string }[] = [];

  const gemini = createPiModelProvider({
    provider: "gemini",
    model: "gemini-2.5-pro",
    apiKey: "gem-test-key",
    fetchFn: async (input, init) => {
      const url = isString(input) ? input : input instanceof URL ? input.toString() : input.url;
      const hdrs = new Headers(init?.headers);
      seenHeaders.push({ provider: "gemini", headerName: hdrs.get("x-goog-api-key") ?? "", url });
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Gemini reply ok" }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 25 },
        }),
        { status: 200 },
      );
    },
  });
  const gemOut = await gemini.step([{ role: "user", content: "Hello" }]);
  assert.equal(gemOut.assistantText, "Gemini reply ok");
  assert.equal(gemOut.done, true);
  assert.equal(gemOut.inputTokens, 100);
  assert.equal(seenHeaders[0]?.headerName, "gem-test-key");

  const anthropic = createPiModelProvider({
    provider: "anthropic",
    model: "claude-sonnet-4-6",
    apiKey: "ant-test-key",
    fetchFn: async (input, init) => {
      const url = isString(input) ? input : input instanceof URL ? input.toString() : input.url;
      const hdrs = new Headers(init?.headers);
      seenHeaders.push({ provider: "anthropic", headerName: hdrs.get("x-api-key") ?? "", url });
      return new Response(
        JSON.stringify({
          content: [
            { type: "text", text: "Running tool" },
            { type: "tool_use", id: "tu_1", name: "sandbox_exec", input: { cmd: ["ls"] } },
          ],
          usage: { input_tokens: 50, output_tokens: 10 },
        }),
        { status: 200 },
      );
    },
  });
  const antOut = await anthropic.step([{ role: "user", content: "Check files" }]);
  assert.equal(antOut.done, false);
  assert.equal(antOut.toolCalls.length, 1);
  assert.equal(antOut.toolCalls[0]?.name, "sandbox_exec");

  const openrouter = createPiModelProvider({
    provider: "openrouter",
    model: "anthropic/claude-sonnet-4.6",
    apiKey: "or-test-key",
    fetchFn: async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "OpenRouter reply ok" } }],
          usage: { prompt_tokens: 20, completion_tokens: 5 },
        }),
        { status: 200 },
      ),
  });
  const orOut = await openrouter.step([{ role: "user", content: "Ping" }]);
  assert.equal(orOut.assistantText, "OpenRouter reply ok");
  assert.equal(orOut.done, true);
});

test("fetchProviderModels and GET /v2/models discover live models with TTL cache, single-flight dedupe, and background prefetch", async () => {
  const seenUrls: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = isString(input) ? input : input instanceof URL ? input.toString() : input.url;
    seenUrls.push(url);
    if (url.includes("generativelanguage.googleapis.com")) {
      return new Response(
        JSON.stringify({
          models: [
            { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: ["generateContent"], inputTokenLimit: 1048576 },
            { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", supportedGenerationMethods: ["generateContent"], inputTokenLimit: 1048576 },
            { name: "models/gemini-3-pro-image", displayName: "Image Model", supportedGenerationMethods: ["generateContent"] },
            { name: "models/text-embedding-004", displayName: "Embed", supportedGenerationMethods: ["embedContent"] },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes("api.openai.com")) {
      return new Response(
        JSON.stringify({
          data: [
            { id: "gpt-4.1", created: 2000 },
            { id: "gpt-4.1-mini", created: 1900 },
            { id: "whisper-1", created: 1000 },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ data: [{ id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6" }] }), { status: 200 });
  };

  const gem = await fetchProviderModels({ provider: "gemini", apiKey: "gem-k", fetchFn: mockFetch });
  assert.equal(gem.status, "ok");
  assert.deepEqual(
    gem.models.map((m) => m.id),
    ["gemini-2.5-pro", "gemini-2.5-flash"],
  );
  assert.equal(gem.models[0]?.tier, "balanced");
  assert.equal(gem.models[1]?.tier, "fast");

  const openai = await fetchProviderModels({ provider: "openai", apiKey: "oai-k", fetchFn: mockFetch });
  assert.equal(openai.status, "ok");
  assert.deepEqual(
    openai.models.map((m) => m.id),
    ["gpt-4.1", "gpt-4.1-mini"],
  );

  // HTTP GET /v2/models caches per vaulted key and supports refresh=1.
  const baseDeps = makeFixture();
  const catalog = new ProviderModelCatalogCache();
  let httpCalls = 0;
  const deps = {
    ...baseDeps,
    modelCatalog: catalog,
    enableModelPrefetch: true,
    modelCatalogFetch: async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      httpCalls += 1;
      return mockFetch(input, init);
    },
  };

  const first = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/models?workspace=darius",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: "",
    },
    deps,
  );
  assert.equal(first.status, 200);
  assert.equal(httpCalls, 1);

  const second = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/models?workspace=darius",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: "",
    },
    deps,
  );
  assert.equal(second.status, 200);
  assert.equal(httpCalls, 1);

  const refreshed = await handleControlPlaneRequest(
    {
      method: "GET",
      path: "/v2/models?workspace=darius&refresh=1",
      host: "darius.example.internal",
      remoteIp: "::ffff:100.64.0.5",
      authorization: null,
      tailnetDevice: "workstation-1",
      body: "",
    },
    deps,
  );
  assert.equal(refreshed.status, 200);
  assert.equal(httpCalls, 2);
  assert.ok(seenUrls.some((u) => u.includes("generativelanguage.googleapis.com")));
});
