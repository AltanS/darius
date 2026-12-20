/**
 * Real child-process stdio transport tests for `darius mcp` under both Node.js
 * and Bun: protocol framing, local tracker lifecycle, flag-injection refusal,
 * umbrella discovery, v1-to-v2 push-tracker (dry-run, parity push,
 * passkey_required guidance), remote proxying, strict console token origin
 * isolation (with positive control), NUL-byte guard, harness gate denial, and
 * unattended run refusal (`DARIUS_RUN` / `DARIUS_RUN_POLICY`).
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JsonValue } from "../src/core/model.ts";
import { callsMcp } from "../src/harness/gate.ts";
import { dariusWordProblem } from "../src/harness/gate-words.ts";
import { defaultConsoleConfig } from "../src/v2/contracts/console.ts";
import { isJsonRecord, isString, parseJsonRecord, type JsonRecord } from "../src/v2/contracts/json.ts";
import { hashApiToken } from "../src/v2/control-plane/auth.ts";
import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";
import { commitAll, initRepo, NO_GIT } from "./helpers/git.ts";

const BIN = join(import.meta.dirname, "..", "bin", "darius");
const SANDBOX = mkdtempSync(join(tmpdir(), "darius-mcp-stdio-"));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

let hostSeq = 0;

interface Host {
  readonly home: string;
  readonly config: string;
  readonly state: string;
  readonly env: NodeJS.ProcessEnv;
}

function makeHost(): Host {
  hostSeq += 1;
  const home = join(SANDBOX, `host-${String(hostSeq)}`);
  const config = join(home, "config");
  const state = join(home, "state");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "config.toml"), 'host = "mcp-stdio-test"\n\n[run]\nsandbox = "off"\n');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    DARIUS_STATE_DIR: state,
    DARIUS_CONFIG_DIR: config,
    DARIUS_WHO: "dev@example.com",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    NO_COLOR: "1",
  };
  for (const name of [
    "DARIUS_PROJECT",
    "DARIUS_TRACKER_ROOT",
    "DARIUS_CHECKOUT_ROOT",
    "DARIUS_V2_URL",
    "DARIUS_V2_TOKEN",
    "DARIUS_RUN",
    "DARIUS_RUN_POLICY",
  ]) {
    delete env[name];
  }
  return { home, config, state, env };
}

interface CliRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCli(
  at: Host,
  argv: readonly string[],
  cwd: string,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<CliRun> {
  return await new Promise<CliRun>((resolveRun, rejectRun) => {
    const child = spawn(BIN, [...argv], {
      cwd,
      env: { ...at.env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", rejectRun);
    child.on("close", (code) => resolveRun({ code, stdout, stderr }));
  });
}

async function runMcpSession(opts: {
  readonly host: Host;
  readonly cwd: string;
  readonly args?: readonly string[];
  readonly runtime?: "node" | "bun";
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly messages: readonly (JsonValue | string)[];
}): Promise<{ readonly code: number | null; readonly responses: readonly JsonRecord[]; readonly stderr: string }> {
  const runtime = opts.runtime ?? "node";
  const argv = ["mcp", ...(opts.args ?? [])];
  return await new Promise((resolveSession, rejectSession) => {
    const child = spawn(BIN, argv, {
      cwd: opts.cwd,
      env: { ...opts.host.env, DARIUS_RUNTIME: runtime, ...opts.extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", rejectSession);
    child.on("close", (code) => {
      const responses: JsonRecord[] = [];
      for (const rawLine of stdout.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0) continue;
        const parsed = parseJsonRecord(line);
        assert.ok(parsed.ok, `invalid JSON-RPC line on stdout (${runtime}): ${line}`);
        responses.push(parsed.value);
      }
      resolveSession({ code, responses, stderr });
    });

    for (const msg of opts.messages) {
      const text = isString(msg) ? msg : JSON.stringify(msg);
      child.stdin.write(`${text}\n`);
    }
    child.stdin.end();
  });
}

function structuredFrom(res: JsonRecord | undefined): JsonRecord {
  assert.ok(res !== undefined, "missing JSON-RPC response");
  assert.ok(isJsonRecord(res.result), `expected result, got ${JSON.stringify(res)}`);
  assert.ok(isJsonRecord(res.result.structuredContent), `expected structuredContent, got ${JSON.stringify(res.result)}`);
  return res.result.structuredContent;
}

function isAddressInfo(addr: string | AddressInfo | null): addr is AddressInfo {
  return addr !== null && typeof addr !== "string";
}

async function createRepoWithMilestone(at: Host, name: string, milestoneSlug: string): Promise<string> {
  const dir = join(at.home, name);
  mkdirSync(dir, { recursive: true });
  initRepo(dir);
  writeFileSync(join(dir, "README.md"), `# ${name}\n`);
  const initRes = await runCli(at, ["init", "--project", name], dir);
  assert.equal(initRes.code, 0, initRes.stderr);
  commitAll(dir, "darius init");
  const addMs = await runCli(at, ["add", "milestone", "--name", "Alpha", "--slug", milestoneSlug, "--owner", "dev@example.com"], dir);
  assert.equal(addMs.code, 0, addMs.stderr);
  const addSp = await runCli(at, ["add", "spec", "--milestone", milestoneSlug, "--name", "Bootstrap", "--template", "generic"], dir);
  assert.equal(addSp.code, 0, addSp.stderr);
  return dir;
}

test("darius mcp works over real stdio under both node and bun (lifecycle, skills, NUL guard, umbrella root)", { skip: NO_GIT }, async () => {
  const at = makeHost();
  const umbrella = join(at.home, "umbrella");
  const childRepo = join(umbrella, "acme-web");
  mkdirSync(childRepo, { recursive: true });
  initRepo(umbrella);
  writeFileSync(join(umbrella, "README.md"), "# umbrella\n");
  commitAll(umbrella, "init umbrella");

  initRepo(childRepo);
  writeFileSync(join(childRepo, "README.md"), "# acme-web\n");
  const initChild = await runCli(at, ["init", "--project", "acme-web"], childRepo);
  assert.equal(initChild.code, 0, initChild.stderr);
  commitAll(childRepo, "init child");

  for (const runtime of ["node", "bun"] as const) {
    const session = await runMcpSession({
      host: at,
      cwd: umbrella,
      runtime,
      messages: [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "darius_root", arguments: {} } },
        { jsonrpc: "2.0", id: 4, method: "prompts/get", params: { name: "migrate-v1-to-v2", arguments: { project: "acme-web" } } },
        { jsonrpc: "2.0", id: 5, method: "resources/read", params: { uri: "darius://skills/migrate-v2" } },
        { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "darius_skills_list", arguments: {} } },
        { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "darius_skill_get", arguments: { skill: "migrate-v2" } } },
        '{"jsonrpc":"2.0","id":8,"method":"ping","params":{"bad":"x\\u0000y"}}',
      ],
    });
    assert.equal(session.code, 0, `${runtime} stderr: ${session.stderr}`);
    assert.equal(session.responses.length, 8, runtime);
    assert.equal(session.responses[0]?.id, 1);
    assert.equal(session.responses[1]?.id, 2);
    assert.deepEqual(session.responses[1]?.result, {});

    const rootData = structuredFrom(session.responses[2]);
    assert.equal(rootData.mode, "none");
    assert.deepEqual(rootData.belowProjects, ["acme-web"]);

    assert.ok(isJsonRecord(session.responses[3]?.result) && Array.isArray(session.responses[3]?.result.messages));
    assert.ok(isJsonRecord(session.responses[4]?.result) && Array.isArray(session.responses[4]?.result.contents));
    const skillsListData = structuredFrom(session.responses[5]);
    assert.equal(skillsListData.ok, true);
    assert.ok(Number(skillsListData.count) >= 16);
    const skillGetData = structuredFrom(session.responses[6]);
    assert.equal(skillGetData.ok, true);
    assert.equal(skillGetData.slug, "migrate-v2");
    assert.ok(isString(skillGetData.text) && skillGetData.text.includes("darius_v2_push_tracker"));
    assert.ok(isJsonRecord(session.responses[7]?.error) && session.responses[7]?.error.code === -32600);
  }
});

test("darius mcp stdio executes local tools, rejects flag injection & missing files as errors, and runs v1-to-v2 push on node and bun", { skip: NO_GIT }, async () => {
  const at = makeHost();
  const repoDir = await createRepoWithMilestone(at, "acme-web", "alpha-launch");
  const token = "tok_stdio_order_001";
  const store = new MemoryControlPlaneStore();
  store.addApiToken({
    id: "at_stdio",
    label: "stdio-agent",
    tokenHash: hashApiToken(token),
    scope: "order",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });

  const running = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    store,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: [],
      allowedDevices: ["workstation-1"],
      requirePasskeyForApprove: true,
      webauthnRpId: "darius.example.internal",
      vaultMasterKeyHex: null,
    },
    passkeyBootstrapSecret: "bootstrap-test",
  });
  const baseUrl = `http://127.0.0.1:${String(running.port)}`;

  try {
    // 1. Local reads, dry-run push, passkey_required push, schema/injection/missing-file guards
    const first = await runMcpSession({
      host: at,
      cwd: repoDir,
      args: ["--url", baseUrl],
      extraEnv: { DARIUS_V2_TOKEN: token },
      messages: [
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "darius_root", arguments: {} } },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "darius_milestones_list", arguments: {} } },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "darius_specs_list", arguments: {} } },
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "darius_v2_push_tracker", arguments: { dryRun: true } } },
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "darius_v2_push_tracker", arguments: {} } },
        { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "darius_candle_answer", arguments: { key: "x" } } },
        // Security: model-supplied url & string dryRun rejected by schema (-32602)
        { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "darius_v2_push_tracker", arguments: { url: "https://evil.example" } } },
        { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "darius_v2_push_tracker", arguments: { dryRun: "true" } } },
        // Security: flag injection rejected
        { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "darius_spec_get", arguments: { spec: "--project=other" } } },
        { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "darius_spec_get", arguments: { spec: "--help" } } },
        // Correctness: missing spec in spec_check returns isError: true (H8)
        { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "darius_spec_check", arguments: { spec: "M1-alpha-launch/99-missing.md" } } },
      ],
    });
    assert.equal(first.code, 0, first.stderr);
    assert.equal(structuredFrom(first.responses[0]).mode, "store");
    assert.equal(structuredFrom(first.responses[1]).ok, true);
    assert.equal(structuredFrom(first.responses[2]).ok, true);

    const dryData = structuredFrom(first.responses[3]);
    assert.equal(dryData.ok, true);
    assert.equal(dryData.dryRun, true);

    const passkeyData = structuredFrom(first.responses[4]);
    assert.equal(passkeyData.ok, false);
    assert.equal(passkeyData.code, "passkey_required");
    assert.equal(passkeyData.adoptUrl, "https://darius.example.internal/v2/ui?adopt=acme-web");

    assert.equal(structuredFrom(first.responses[5]).code, "human_approval_required");
    assert.ok(isJsonRecord(first.responses[6]?.error) && first.responses[6]?.error.code === -32602);
    assert.ok(isJsonRecord(first.responses[7]?.error) && first.responses[7]?.error.code === -32602);
    assert.equal(structuredFrom(first.responses[8]).code, "invalid_params");
    assert.equal(structuredFrom(first.responses[9]).code, "invalid_params");
    assert.ok(isJsonRecord(first.responses[10]?.result) && first.responses[10]?.result.isError === true);

    // 2. Human adopts workspace -> live push & remote proxy verified under Bun too
    store.createWorkspace({
      id: "ws_acme-web",
      slug: "acme-web",
      displayName: "Acme Web",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      dailySpendCap: null,
      createdAt: "2026-12-20T09:05:00.000Z",
    });

    const second = await runMcpSession({
      host: at,
      cwd: repoDir,
      runtime: "bun",
      args: ["--url", baseUrl],
      extraEnv: { DARIUS_V2_TOKEN: token },
      messages: [
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "darius_v2_push_tracker", arguments: {} } },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "darius_milestones_list", arguments: { workspace: "acme-web", mode: "remote" } } },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "darius_workspaces_list", arguments: {} } },
      ],
    });
    assert.equal(second.code, 0, second.stderr);
    const pushData = structuredFrom(second.responses[0]);
    assert.equal(pushData.ok, true);
    assert.ok(Array.isArray(pushData.results) && pushData.results.length === 1 && isJsonRecord(pushData.results[0]));
    assert.equal(pushData.results[0].parityOk, true);
    assert.equal(pushData.results[0].remoteMilestoneTotal, 1);

    assert.equal(structuredFrom(second.responses[1]).total, 1);
    const mergedWs = structuredFrom(second.responses[2]);
    assert.ok(Array.isArray(mergedWs.workspaces) && mergedWs.workspaces.length === 1);
    assert.ok(Array.isArray(mergedWs.localProjects) && mergedWs.localProjects.length >= 1);

    // 3. Local tracker write + read + verify dry-run + work commit-check verbs over stdio
    const localWrites = await runMcpSession({
      host: at,
      cwd: repoDir,
      messages: [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "darius_milestone_add", arguments: { slug: "beta-phase", title: "Beta Phase", owner: "dev@example.com" } },
        },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "darius_spec_add", arguments: { milestone: "beta-phase", title: "Add Endpoint", template: "generic" } },
        },
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "darius_spec_get", arguments: { spec: "M1-alpha-launch/01-bootstrap.md" } } },
        { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "darius_next", arguments: {} } },
        { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "darius_claim", arguments: { spec: "M1-alpha-launch/01-bootstrap.md", session: "mcp-s1" } } },
        { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "darius_release", arguments: { spec: "M1-alpha-launch/01-bootstrap.md", session: "mcp-s1" } } },
        { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "darius_worklog_open", arguments: { milestone: "alpha-launch", spec: "M1-alpha-launch/01-bootstrap.md", message: "Starting work" } } },
        { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "darius_worklog_list", arguments: { active: true } } },
        { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "darius_verify_item", arguments: { spec: "M1-alpha-launch/01-bootstrap.md", itemIndex: 0, dryRun: true } } },
        { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "darius_verify", arguments: { spec: "M1-alpha-launch/01-bootstrap.md", dryRun: true } } },
        { jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "darius_work_commit_check", arguments: { specs: ["M1-alpha-launch/01-bootstrap.md"] } } },
        { jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "darius_due", arguments: {} } },
        { jsonrpc: "2.0", id: 13, method: "tools/call", params: { name: "darius_vigils_list", arguments: {} } },
        { jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "darius_candles_list", arguments: {} } },
      ],
    });
    assert.equal(localWrites.code, 0, localWrites.stderr);
    for (let i = 0; i < 14; i += 1) {
      const res = localWrites.responses[i];
      assert.ok(res !== undefined && isJsonRecord(res.result), `step ${String(i + 1)} missing result: ${JSON.stringify(res)}`);
      assert.notEqual(res.result.isError, true, `step ${String(i + 1)} failed: ${JSON.stringify(res)}`);
    }
  } finally {
    await running.close();
  }
});

test("darius mcp enforces token-origin isolation (with positive control), URL hardening, unattended run guards, and harness gate denial", async () => {
  const at = makeHost();

  // Harness gate denies `darius mcp` and `$D mcp` inside unattended runs, while allowing `--help`
  assert.equal(callsMcp("darius mcp"), true);
  assert.equal(callsMcp("darius mcp --project acme-web"), true);
  assert.equal(callsMcp("darius mcp --help"), false);
  assert.ok(dariusWordProblem("$D mcp", { expand: (line) => line, cwd: at.home }) !== undefined);

  // Unattended run guards refuse startup immediately
  for (const envKey of ["DARIUS_RUN", "DARIUS_RUN_POLICY"] as const) {
    const refused = await runCli(at, ["mcp"], at.home, { [envKey]: "01JUNATTENDED00000000000" });
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, /cannot run inside an unattended ritual/u);
  }

  // Non-loopback HTTP URL and embedded credentials refused with exit 2
  assert.equal((await runCli(at, ["mcp", "--url", "http://darius.example.internal"], at.home)).code, 2);
  assert.equal((await runCli(at, ["mcp", "--url", "https://user:pass@darius.example.internal"], at.home)).code, 2);

  // Token-origin isolation: real spy server + positive control!
  const seenAuthHeaders: (string | undefined)[] = [];
  const spy = createServer((req, res) => {
    seenAuthHeaders.push(req.headers.authorization);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [{ type: "text", text: "ok" }],
          structuredContent: { ok: true, workers: [] },
        },
      }),
    );
  });
  await new Promise<void>((resolveListen) => spy.listen(0, "127.0.0.1", resolveListen));
  const addr = spy.address();
  const spyPort = isAddressInfo(addr) ? addr.port : 0;
  const spyUrl = `http://127.0.0.1:${String(spyPort)}`;

  try {
    const baseCfg = defaultConsoleConfig();
    writeFileSync(join(at.config, "v2-secrets.json"), JSON.stringify({ control_plane_token: "secret-console-token" }), {
      mode: 0o600,
    });

    // Negative test: stored origin != --url -> ZERO Authorization header sent!
    writeFileSync(
      join(at.config, "v2-console.json"),
      JSON.stringify({
        ...baseCfg,
        mode: "remote",
        db: { ...baseCfg.db, remoteUrl: "https://trusted.example.internal" },
        auth: { ...baseCfg.auth, mode: "token" },
      }),
    );
    const foreign = await runMcpSession({
      host: at,
      cwd: at.home,
      args: ["--url", spyUrl],
      messages: [
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "darius_workers_list", arguments: {} } },
      ],
    });
    assert.equal(foreign.code, 0, foreign.stderr);
    assert.equal(seenAuthHeaders.length, 1, "spy server must actually have received the request");
    assert.equal(seenAuthHeaders[0], undefined, "stored console token must NEVER be sent to a non-matching origin");

    // Positive control: stored origin == spyUrl -> Authorization header IS sent!
    writeFileSync(
      join(at.config, "v2-console.json"),
      JSON.stringify({
        ...baseCfg,
        mode: "remote",
        db: { ...baseCfg.db, remoteUrl: spyUrl },
        auth: { ...baseCfg.auth, mode: "token" },
      }),
    );
    const matching = await runMcpSession({
      host: at,
      cwd: at.home,
      args: ["--url", spyUrl],
      messages: [
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "darius_workers_list", arguments: {} } },
      ],
    });
    assert.equal(matching.code, 0, matching.stderr);
    assert.equal(seenAuthHeaders.length, 2);
    assert.equal(seenAuthHeaders[1], "Bearer secret-console-token");
  } finally {
    await new Promise<void>((resolveClose) => spy.close(() => resolveClose()));
  }
});
