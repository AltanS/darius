/**
 * CLI tests for `darius v2 push-tracker`: one-way, idempotent push of local v1
 * markdown tracker trees (store or git `.tracker/`) to a live darius v2 Control
 * Plane, including passkey preflight, token origin scoping, run-guard refusal,
 * workspace-scoped tokens, `--as`, URL hardening, and exit-code contract.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defaultConsoleConfig } from "../src/v2/contracts/console.ts";
import { isString } from "../src/v2/contracts/json.ts";
import { hashApiToken } from "../src/v2/control-plane/auth.ts";
import { startControlPlaneServer } from "../src/v2/server.ts";
import { commitAll, initRepo, NO_GIT } from "./helpers/git.ts";

const BIN = join(import.meta.dirname, "..", "bin", "darius");
const SANDBOX = mkdtempSync(join(tmpdir(), "darius-v2-push-cli-"));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

let hosts = 0;

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface Host {
  home: string;
  config: string;
  state: string;
  env: NodeJS.ProcessEnv;
}

function makeHost(): Host {
  hosts += 1;
  const home = join(SANDBOX, `host-${String(hosts)}`);
  const config = join(home, "config");
  const state = join(home, "state");
  mkdirSync(config, { recursive: true });
  writeFileSync(join(config, "config.toml"), 'host = "v2-push-cli"\n\n[run]\nsandbox = "off"\n');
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
  for (const name of ["DARIUS_PROJECT", "DARIUS_TRACKER_ROOT", "DARIUS_CHECKOUT_ROOT", "DARIUS_V2_URL", "DARIUS_V2_TOKEN", "DARIUS_RUN"]) {
    delete env[name];
  }
  return { home, config, state, env };
}

async function darius(at: Host, argv: string[], cwd: string, extraEnv: Record<string, string> = {}): Promise<Run> {
  return await new Promise<Run>((resolveRun, rejectRun) => {
    const child = spawn(BIN, argv, {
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

async function ok(at: Host, argv: string[], cwd: string, extraEnv: Record<string, string> = {}): Promise<string> {
  const run = await darius(at, argv, cwd, extraEnv);
  assert.equal(run.code, 0, `darius ${argv.join(" ")}: ${run.stdout}${run.stderr}`);
  return run.stdout;
}

async function createProjectWithMilestone(at: Host, name: string, milestoneSlug: string): Promise<string> {
  const dir = join(at.home, name);
  mkdirSync(dir, { recursive: true });
  initRepo(dir);
  writeFileSync(join(dir, "README.md"), `# ${name}\n`);
  await ok(at, ["init", "--project", name], dir);
  commitAll(dir, "darius init");
  await ok(at, ["add", "milestone", "--name", "Alpha", "--slug", milestoneSlug, "--owner", "dev@example.com"], dir);
  await ok(at, ["add", "spec", "--milestone", milestoneSlug, "--name", "Bootstrap", "--template", "generic"], dir);
  return dir;
}

test("darius v2 --help, usage validation, URL rules, and unattended run guard", { skip: NO_GIT }, async () => {
  const at = makeHost();
  const help = await darius(at, ["v2", "--help"], at.home);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /v2 push-tracker/u);

  assert.equal((await darius(at, ["v2"], at.home)).code, 2);
  assert.equal((await darius(at, ["v2", "unknown"], at.home)).code, 2);

  const conflict = await darius(at, ["v2", "push-tracker", "--project", "a", "--all-projects"], at.home);
  assert.equal(conflict.code, 2);
  assert.match(conflict.stderr, /not both/u);

  const asAll = await darius(at, ["v2", "push-tracker", "--all-projects", "--as", "x"], at.home);
  assert.equal(asAll.code, 2);

  const badAs = await darius(at, ["v2", "push-tracker", "--as", "ws_reserved", "--dry-run"], at.home);
  assert.equal(badAs.code, 2);
  assert.match(badAs.stderr, /reserved prefix 'ws_'/u);

  // C8: non-loopback HTTP and embedded URL credentials are refused.
  const plainHttp = await darius(at, ["v2", "push-tracker", "--url", "http://darius.example.internal"], at.home);
  assert.equal(plainHttp.code, 2);
  assert.match(plainHttp.stderr, /https:\/\//u);

  const userinfoUrl = await darius(at, ["v2", "push-tracker", "--url", "https://user:pass@darius.example.internal"], at.home);
  assert.equal(userinfoUrl.code, 2);
  assert.match(userinfoUrl.stderr, /credentials/u);

  const noUrl = await darius(at, ["v2", "push-tracker", "--project", "a"], at.home);
  assert.equal(noUrl.code, 1);
  assert.match(noUrl.stderr, /no v2 Control Plane URL configured/u);

  // C1: refused inside an unattended ritual run (DARIUS_RUN set).
  const inRun = await darius(at, ["v2", "push-tracker", "--dry-run"], at.home, { DARIUS_RUN: "run_test_1" });
  assert.equal(inRun.code, 1);
  assert.match(inRun.stderr, /unattended ritual or sandboxed run/u);
});

test("darius v2 push-tracker live push, workspace preservation, workspace-scoped token, --as, slug parity, token origin guard, and passkey preflight", { skip: NO_GIT }, async () => {
  const at = makeHost();
  const alphaDir = await createProjectWithMilestone(at, "alpha-proj", "alpha");
  const betaDir = await createProjectWithMilestone(at, "beta-proj", "beta");
  const outsideDir = join(at.home, "outside");
  mkdirSync(outsideDir, { recursive: true });

  // Git-mode repo with NO .darius.toml marker (for --as <slug> test).
  const bareGitDir = join(at.home, "app");
  mkdirSync(join(bareGitDir, ".tracker", "M1-git"), { recursive: true });
  writeFileSync(join(bareGitDir, ".tracker", "00-INDEX.md"), "# index\n");
  writeFileSync(join(bareGitDir, ".tracker", "M1-git", "00-README.md"), "---\nname: Git Mode\nslug: git\n---\n# Git Mode\n");
  writeFileSync(
    join(bareGitDir, ".tracker", "M1-git", "01-check.md"),
    "# Check\n\n## Verification Checklist\n\n- [ ] Ok\n  - Command: `true`\n  - Expected: `exit 0`\n",
  );

  // 1. Dry run requires no Control Plane URL and verifies local parity.
  const dry = JSON.parse(await ok(at, ["v2", "push-tracker", "--project", "alpha-proj", "--dry-run", "--json"], outsideDir));
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.results[0].slug, "alpha-proj");
  assert.equal(dry.results[0].imported.milestones, 1);

  // 2. Start live local Control Plane with approve, global order, and workspace-scoped order tokens.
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

  cp.store.addApiToken({
    id: "tok_approve",
    label: "approve-cli",
    tokenHash: hashApiToken("approve-token-1"),
    scope: "approve",
    isHuman: true,
    workspaceId: null,
    revokedAt: null,
  });
  cp.store.addApiToken({
    id: "tok_ws_alpha",
    label: "ws-alpha-order",
    tokenHash: hashApiToken("ws-alpha-token-1"),
    scope: "order",
    isHuman: false,
    workspaceId: "ws_alpha-proj",
    revokedAt: null,
  });

  // Separate spy server on another port to prove C1 (stored console token is never sent to foreign origin).
  const spyAuthHeaders: Array<string | undefined> = [];
  const spyServer = createServer((req, res) => {
    spyAuthHeaders.push(req.headers.authorization);
    res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ ok: false, error: "unauthorized" }));
  });
  await new Promise<void>((resolveListen) => spyServer.listen(0, "127.0.0.1", resolveListen));
  const spyAddr = spyServer.address();
  assert.ok(spyAddr !== null && !isString(spyAddr));
  const spyUrl = `http://127.0.0.1:${String(spyAddr.port)}`;

  // Passkey-enforced Control Plane server for D6 preflight verification.
  const passkeyCp = await startControlPlaneServer({
    host: "127.0.0.1",
    port: 0,
    authConfig: {
      proxyIps: ["127.0.0.1"],
      allowedHosts: ["127.0.0.1"],
      allowedDevices: ["workstation-1"],
      approverDevices: ["workstation-1"],
      requirePasskeyForApprove: true,
      webauthnRpId: "darius.example.internal",
      vaultMasterKeyHex: null,
    },
    passkeyBootstrapSecret: "boot-secret-1",
    tickIntervalMs: 60_000,
  });
  passkeyCp.store.addApiToken({
    id: "tok_pk_order",
    label: "pk-order",
    tokenHash: hashApiToken("pk-order-token"),
    scope: "order",
    isHuman: false,
    workspaceId: null,
    revokedAt: null,
  });
  const passkeyUrl = `http://127.0.0.1:${String(passkeyCp.port)}`;

  const baseUrl = `http://127.0.0.1:${String(cp.port)}`;

  try {
    // 3. Initial live push creates workspace via --url + DARIUS_V2_TOKEN.
    const first = JSON.parse(
      await ok(at, ["v2", "push-tracker", "--url", baseUrl, "--json"], alphaDir, { DARIUS_V2_TOKEN: "approve-token-1" }),
    );
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.results[0].slug, "alpha-proj");
    assert.equal(first.results[0].remoteMilestoneTotal, 1);
    assert.equal(first.results[0].parityOk, true);

    // Customize workspace metadata on the Control Plane to verify re-push never clobbers it.
    const existing = cp.store.getWorkspace("alpha-proj");
    assert.ok(existing !== null);
    cp.store.upsertWorkspace({
      ...existing,
      displayName: "Alpha Custom Name",
      defaultIsolation: "microvm",
      iconKind: "emoji",
      iconValue: "A",
      dailySpendCap: 42,
    });

    // Add a second milestone locally via v1 CLI.
    await ok(at, ["add", "milestone", "--name", "Second Wave", "--slug", "second-wave", "--owner", "dev@example.com"], alphaDir);

    // Configure v2-console.json + v2-secrets.json with the WORKSPACE-SCOPED order token (C3!).
    await ok(at, ["console", "--exec", `/db remote ${baseUrl}`], outsideDir);
    const consoleCfg = defaultConsoleConfig();
    writeFileSync(
      join(at.config, "v2-console.json"),
      JSON.stringify({
        ...consoleCfg,
        mode: "remote",
        activeWorkspace: "alpha-proj",
        db: { ...consoleCfg.db, remoteUrl: baseUrl },
        auth: { ...consoleCfg.auth, mode: "token", tokenLabel: "ws-alpha-order" },
      }),
    );
    writeFileSync(join(at.config, "v2-secrets.json"), JSON.stringify({ control_plane_token: "ws-alpha-token-1" }));

    // 4. Re-push from outside using workspace-scoped console token + --project (no --url, no approve token!).
    const second = JSON.parse(await ok(at, ["v2", "push-tracker", "--project", "alpha-proj", "--json"], outsideDir));
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.results[0].imported.milestones, 2);
    assert.equal(second.results[0].remoteMilestoneTotal, 2);
    assert.equal(second.results[0].parityOk, true);

    // Confirm existing workspace settings were preserved intact.
    const afterRePush = cp.store.getWorkspace("alpha-proj");
    assert.ok(afterRePush !== null);
    assert.equal(afterRePush.displayName, "Alpha Custom Name");
    assert.equal(afterRePush.defaultIsolation, "microvm");
    assert.equal(afterRePush.iconValue, "A");
    assert.equal(afterRePush.dailySpendCap, 42);

    // C2 + C3: workspace-scoped token for alpha-proj attempting to push beta-proj gets hard 403 on GET (no POST fallback).
    const crossWs = await darius(at, ["v2", "push-tracker", "--project", "beta-proj", "--json"], outsideDir);
    assert.equal(crossWs.code, 1);
    const crossParsed = JSON.parse(crossWs.stdout);
    assert.equal(crossParsed.ok, false);
    assert.match(crossParsed.errors[0].error, /GET \/v2\/workspaces\/beta-proj failed \(403\)/u);

    // C1: pushing with foreign --url MUST NOT send the stored console token!
    const spyRun = await darius(at, ["v2", "push-tracker", "--project", "alpha-proj", "--url", spyUrl, "--json"], outsideDir);
    assert.equal(spyRun.code, 1);
    assert.equal(spyAuthHeaders.length, 1);
    assert.equal(spyAuthHeaders[0], undefined, "stored console token must never leak to foreign origin");

    // C5: push bare git-mode repo with --as <slug>.
    const asRun = JSON.parse(
      await ok(at, ["v2", "push-tracker", "--as", "custom-git-ws", "--url", baseUrl, "--json"], bareGitDir, {
        DARIUS_V2_TOKEN: "approve-token-1",
      }),
    );
    assert.equal(asRun.ok, true, JSON.stringify(asRun));
    assert.equal(asRun.results[0].slug, "custom-git-ws");
    assert.equal(asRun.results[0].imported.milestones, 1);

    // C4: extra v2-only milestone reports explicit extraRemoteSlugs and parityOk=false.
    cp.store.upsertMilestone({
      id: "ms:ws_custom-git-ws:M99-extra",
      workspaceId: "ws_custom-git-ws",
      number: 99,
      slug: "M99-extra",
      title: "Extra in v2",
      summary: "",
      status: "not_started",
      owner: null,
      targetDate: null,
      readmeMd: "",
      lastWorkAt: null,
      createdAt: "2026-12-19T00:00:00Z",
      updatedAt: "2026-12-19T00:00:00Z",
    });
    const extraRun = await darius(at, ["v2", "push-tracker", "--as", "custom-git-ws", "--url", baseUrl, "--json"], bareGitDir, {
      DARIUS_V2_TOKEN: "approve-token-1",
    });
    assert.equal(extraRun.code, 1);
    const extraJson = JSON.parse(extraRun.stdout);
    assert.equal(extraJson.results[0].parityOk, false);
    assert.deepEqual(extraJson.results[0].extraRemoteSlugs, ["M99-extra"]);
    assert.deepEqual(extraJson.results[0].missingRemoteSlugs, []);

    // D6 + D8: passkey-enforced Control Plane preflight exits 3 with structured adoptUrl built from rpId.
    const pkNew = await darius(
      at,
      ["v2", "push-tracker", "--project", "alpha-proj", "--url", passkeyUrl, "--json"],
      outsideDir,
      { DARIUS_V2_TOKEN: "pk-order-token" },
    );
    assert.equal(pkNew.code, 3, pkNew.stdout + pkNew.stderr);
    const pkJson = JSON.parse(pkNew.stdout);
    assert.equal(pkJson.ok, false);
    assert.equal(pkJson.code, "passkey_required");
    assert.equal(pkJson.adoptUrl, "https://darius.example.internal/v2/ui?adopt=alpha-proj");
    assert.equal(pkJson.passkeysUrl, "https://darius.example.internal/v2/ui/settings/models#passkeys");

    // Once the workspace exists on the passkey-enforced server, order-scoped push succeeds (exit 0)!
    passkeyCp.store.createWorkspace({
      id: "ws_alpha-proj",
      slug: "alpha-proj",
      displayName: "Alpha",
      defaultIsolation: "container",
      iconKind: null,
      iconValue: null,
      dailySpendCap: null,
      createdAt: "2026-12-19T00:00:00Z",
    });
    const pkExisting = JSON.parse(
      await ok(at, ["v2", "push-tracker", "--project", "alpha-proj", "--url", passkeyUrl, "--json"], outsideDir, {
        DARIUS_V2_TOKEN: "pk-order-token",
      }),
    );
    assert.equal(pkExisting.ok, true);
    assert.equal(pkExisting.results[0].imported.milestones, 2);

    // 5. Push all local projects via --all-projects (creates beta-proj using approve token).
    const allRun = JSON.parse(
      await ok(at, ["v2", "push-tracker", "--all-projects", "--json"], outsideDir, { DARIUS_V2_TOKEN: "approve-token-1" }),
    );
    assert.equal(allRun.ok, true, JSON.stringify(allRun));
    assert.deepEqual(
      allRun.results.map((r: { slug: string; remoteMilestoneTotal: number }) => [r.slug, r.remoteMilestoneTotal]),
      [
        ["alpha-proj", 2],
        ["beta-proj", 1],
      ],
    );

    // C9: unreachable host exits 3 (probe contract inconclusive environment).
    const unreachable = await darius(
      at,
      ["v2", "push-tracker", "--project", "alpha-proj", "--url", "http://127.0.0.1:1", "--json"],
      outsideDir,
    );
    assert.equal(unreachable.code, 3);
    assert.ok(betaDir.length > 0);
  } finally {
    await cp.close();
    await passkeyCp.close();
    await new Promise<void>((resolveClose) => spyServer.close(() => resolveClose()));
  }
});
