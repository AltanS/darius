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
import { executeConsoleLine, type ConsoleBackend, type ConsoleSessionContext } from "../src/v2/console/app.ts";

const sandbox = mkdtempSync(join(tmpdir(), "darius-v2-console-"));
process.env.DARIUS_CONFIG_DIR = sandbox;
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
  assert.deepEqual(completeSlashCommand("/w"), ["/workspaces", "/workers"]);
  assert.deepEqual(completeSlashCommand("hello"), []);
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
