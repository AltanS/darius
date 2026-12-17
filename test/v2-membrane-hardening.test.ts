import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  evaluateCandidateFastPath,
  parseCandidateFastPathOutput,
  type RunJournalTrace,
} from "../skills/darius-crystal-compiler/compile.ts";
import {
  validateSandboxSpec,
  type FastPathOutput,
  type FastPathPin,
  type SandboxSpec,
} from "../src/v2/contracts/sandbox.ts";
import {
  computeLockfileHash,
  ensureDepCacheMount,
  LOCKFILE_CANDIDATES,
  resolveDepCacheKey,
} from "../src/v2/worker/dep-cache.ts";
import {
  buildMicroVmSpec,
  createMicroVmSandboxDriver,
  detectAvailableDrivers,
} from "../src/v2/worker/microvm-driver.ts";
import {
  assertNoSymlinkEscape,
  buildOciRunArgs,
  createLocalTestSandboxDriver,
  createOciSandboxDriver,
} from "../src/v2/worker/oci-driver.ts";
import {
  commitWorktreeChanges,
  FORBIDDEN_COMMIT_SEGMENTS,
  prepareRepoWorktree,
  recreateWorktreeFromStartSha,
  removeRepoWorktree,
  taintedBranchRefFor,
  validateCommitPaths,
  verifyWorktreeDotGit,
} from "../src/v2/worker/worktree.ts";

function initTempGitRepo(root: string, name = "repo"): string {
  const repo = join(root, name);
  spawnSync("git", ["init", "-b", "main", repo], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "config", "user.name", "Test"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "config", "user.email", "test@example.com"], { stdio: "ignore" });
  writeFileSync(join(repo, "README.md"), "# Alpha Repo\n", "utf8");
  spawnSync("git", ["-C", repo, "add", "README.md"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "commit", "-m", "initial"], { stdio: "ignore" });
  return repo;
}

function makeSandboxSpec(
  worktreePath: string,
  overrides: Partial<SandboxSpec> = {},
): SandboxSpec {
  return {
    runId: "run_harden_1",
    workspaceId: "ws_alpha",
    driver: "container",
    networkMode: "none",
    readsUntrustedExternal: false,
    allowMutatingCapabilities: false,
    mounts: [{ repoSlug: "demo-app", worktreePath, readOnly: false }],
    proxyRules: [],
    wallTimeoutMs: 30_000,
    ...overrides,
  };
}

test("planted symlinks and nested symlink directories fail closed on readFile and writeFile across container and microvm drivers", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-sym-"));
  try {
    const worktree = join(tmp, "worktree");
    const outsideDir = join(tmp, "outside");
    mkdirSync(worktree, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const secretPath = join(outsideDir, "secret.txt");
    writeFileSync(secretPath, "TOP-SECRET-VALUE\n", "utf8");
    const danglingTarget = join(outsideDir, "should-never-exist.txt");

    // Plant direct symlink, dangling symlink, and nested symlink directory inside worktree.
    symlinkSync(secretPath, join(worktree, "evil"));
    symlinkSync(danglingTarget, join(worktree, "dangling"));
    mkdirSync(join(worktree, "dir"), { recursive: true });
    symlinkSync(outsideDir, join(worktree, "dir", "link"));
    writeFileSync(join(worktree, "safe.txt"), "safe-content\n", "utf8");

    // Direct helper rejects symlinks, .., and .git.
    assert.throws(() => assertNoSymlinkEscape(worktree, "evil"), /symlink escape blocked/u);
    assert.throws(() => assertNoSymlinkEscape(worktree, "dangling"), /symlink escape blocked/u);
    assert.throws(() => assertNoSymlinkEscape(worktree, "dir/link/secret.txt"), /symlink escape blocked/u);
    assert.throws(() => assertNoSymlinkEscape(worktree, "dir/link/new.txt"), /symlink escape blocked/u);
    assert.throws(() => assertNoSymlinkEscape(worktree, "../outside/secret.txt"), /escapes mount root/u);
    assert.throws(() => assertNoSymlinkEscape(worktree, ".git/config"), /\.git/u);
    assert.throws(() => assertNoSymlinkEscape(worktree, "sub/.git/HEAD"), /\.git/u);

    const localDriver = createLocalTestSandboxDriver();
    const localHandle = await localDriver.create(makeSandboxSpec(worktree));

    const microVmDriver = createMicroVmSandboxDriver({
      execRunner: async () => ({
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 1,
        timedOut: false,
      }),
    });
    const microVmHandle = await microVmDriver.create(
      makeSandboxSpec(worktree, { driver: "microvm" }),
    );

    const ociDriver = createOciSandboxDriver({
      image: "ghcr.io/example/darius-box:latest",
      mountNixStore: false,
      execRunner: async () => ({
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 1,
        timedOut: false,
      }),
    });
    const ociHandle = await ociDriver.create(makeSandboxSpec(worktree));

    for (const handle of [localHandle, microVmHandle, ociHandle]) {
      // Safe read works.
      const okBytes = await handle.readFile("/workspace/demo-app/safe.txt");
      assert.equal(Buffer.from(okBytes).toString("utf8"), "safe-content\n");

      // Direct symlink fails closed on both readFile and writeFile.
      await assert.rejects(() => handle.readFile("/workspace/demo-app/evil"), /symlink escape blocked/u);
      await assert.rejects(
        () => handle.writeFile("/workspace/demo-app/evil", new TextEncoder().encode("pwn")),
        /symlink escape blocked/u,
      );
      await assert.rejects(() => handle.readFile("evil"), /symlink escape blocked/u);
      await assert.rejects(
        () => handle.writeFile("evil", new TextEncoder().encode("pwn")),
        /symlink escape blocked/u,
      );

      // Dangling symlink fails closed on writeFile without creating target.
      await assert.rejects(() => handle.readFile("dangling"), /symlink escape blocked/u);
      await assert.rejects(
        () => handle.writeFile("dangling", new TextEncoder().encode("pwn")),
        /symlink escape blocked/u,
      );

      // Nested symlink directory fails closed on both readFile and writeFile.
      await assert.rejects(
        () => handle.readFile("/workspace/demo-app/dir/link/secret.txt"),
        /symlink escape blocked/u,
      );
      await assert.rejects(
        () => handle.writeFile("/workspace/demo-app/dir/link/pwned.txt", new TextEncoder().encode("pwn")),
        /symlink escape blocked/u,
      );

      // .git metadata access fails closed on readFile and writeFile.
      await assert.rejects(() => handle.readFile("/workspace/demo-app/.git/HEAD"), /\.git/u);
      await assert.rejects(
        () => handle.writeFile("/workspace/demo-app/.git/HEAD", new TextEncoder().encode("pwn")),
        /\.git/u,
      );

      await handle.destroy();
    }

    // Confirm outside files remain untouched.
    assert.equal(readFileSync(secretPath, "utf8"), "TOP-SECRET-VALUE\n");
    assert.equal(existsSync(danglingTarget), false);
    assert.equal(existsSync(join(outsideDir, "pwned.txt")), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("createOciSandboxDriver, buildOciRunArgs, and createLocalTestSandboxDriver reject driver='microvm'", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-drv-"));
  try {
    const microVmSpec = makeSandboxSpec(tmp, { driver: "microvm" });

    assert.throws(
      () => buildOciRunArgs(microVmSpec, { image: "ghcr.io/example/darius-box:latest" }),
      /OciSandboxDriver requires driver='container', got 'microvm'/u,
    );

    const ociDriver = createOciSandboxDriver({
      image: "ghcr.io/example/darius-box:latest",
      mountNixStore: false,
      execRunner: async () => ({
        exitCode: 0,
        stdout: "",
        stderr: "",
        durationMs: 1,
        timedOut: false,
      }),
    });
    await assert.rejects(
      () => ociDriver.create(microVmSpec),
      /OciSandboxDriver requires driver='container', got 'microvm'/u,
    );

    const localDriver = createLocalTestSandboxDriver();
    await assert.rejects(
      () => localDriver.create(microVmSpec),
      /OciSandboxDriver requires driver='container', got 'microvm'/u,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildOciRunArgs mounts depCacheMounts and fastPathMount strictly :ro and supports stdin piping", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-ro-"));
  try {
    const fastPathDir = join(tmp, "fast-path");
    const depCacheDir = join(tmp, "cache", "node_modules");
    mkdirSync(fastPathDir, { recursive: true });
    mkdirSync(depCacheDir, { recursive: true });

    const pin: FastPathPin = {
      blobSha: "a".repeat(64),
      imageDigest: "sha256:deadbeef",
      command: ["bun", "/run/darius/fast-path/script.ts"],
      policyJson: "{}",
      trustedEventId: "ev_trusted_1",
    };
    const sampleOut: FastPathOutput = {
      summary: "Formatted 1 file",
      writes: [{ path: "src/index.ts", content: "export const ok = true;\n" }],
    };
    assert.equal(pin.trustedEventId, "ev_trusted_1");
    assert.equal(sampleOut.writes.length, 1);

    const spec = makeSandboxSpec(tmp, {
      depCacheMounts: [
        {
          hostPath: depCacheDir,
          containerPath: "/workspace/demo-app/node_modules",
          lockfileHash: "b".repeat(64),
        },
      ],
      fastPathMount: {
        hostPath: fastPathDir,
        containerPath: "/run/darius/fast-path",
      },
    });

    const args = buildOciRunArgs(spec, {
      image: "ghcr.io/example/darius-box:latest",
      mountNixStore: false,
    });
    assert.ok(args.includes(`${depCacheDir}:/workspace/demo-app/node_modules:ro`));
    assert.ok(args.includes(`${fastPathDir}:/run/darius/fast-path:ro`));

    // fastPathMount inside /workspace is rejected by contract validation.
    const badSpec = makeSandboxSpec(tmp, {
      fastPathMount: {
        hostPath: fastPathDir,
        containerPath: "/workspace/demo-app/fast-path",
      },
    });
    assert.equal(validateSandboxSpec(badSpec).ok, false);
    assert.throws(
      () => buildOciRunArgs(badSpec, { image: "ghcr.io/example/darius-box:latest" }),
      /outside \/workspace/u,
    );

    // stdin piping works in createLocalTestSandboxDriver.
    const localHandle = await createLocalTestSandboxDriver().create(makeSandboxSpec(tmp));
    const piped = await localHandle.exec(["/bin/sh", "-c", "cat"], {
      stdin: new TextEncoder().encode("hello-via-stdin\n"),
    });
    assert.equal(piped.exitCode, 0);
    assert.equal(piped.stdout, "hello-via-stdin\n");
    await localHandle.destroy();

    // OCI driver passes -i and forwards stdin to execRunner.
    let capturedArgs: readonly string[] = [];
    let capturedStdin: Uint8Array | string | undefined;
    const ociDriver = createOciSandboxDriver({
      image: "ghcr.io/example/darius-box:latest",
      mountNixStore: false,
      execRunner: async (_bin, execArgs, _timeoutMs, stdin) => {
        capturedArgs = execArgs;
        capturedStdin = stdin;
        return { exitCode: 0, stdout: "ok", stderr: "", durationMs: 1, timedOut: false };
      },
    });
    const ociHandle = await ociDriver.create(spec);
    await ociHandle.exec(["cat"], { stdin: "payload" });
    assert.ok(capturedArgs.includes("-i"));
    assert.equal(capturedStdin, "payload");
    await ociHandle.destroy();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("detectAvailableDrivers does not advertise microvm without a real microVM runner binary", () => {
  // Real host probe on hosts without microvm-run must not advertise microvm.
  const hostProbe = detectAvailableDrivers();
  if (!hostProbe.hasMicroVmRunner) {
    assert.equal(hostProbe.drivers.includes("microvm"), false);
  }

  // KVM present but microvm-run missing -> only container advertised.
  const kvmNoRunner = detectAvailableDrivers({
    hasPodman: () => true,
    hasKvm: () => true,
    hasMicroVmRunner: () => false,
  });
  assert.deepEqual(kvmNoRunner.drivers, ["container"]);
  assert.equal(kvmNoRunner.hasKvm, true);
  assert.equal(kvmNoRunner.hasMicroVmRunner, false);

  // Runner present but KVM missing -> only container advertised.
  const runnerNoKvm = detectAvailableDrivers({
    hasPodman: () => true,
    hasKvm: () => false,
    hasMicroVmRunner: () => true,
  });
  assert.deepEqual(runnerNoKvm.drivers, ["container"]);
  assert.equal(runnerNoKvm.hasKvm, false);
  assert.equal(runnerNoKvm.hasMicroVmRunner, true);

  // Both KVM and microvm-run present -> container and microvm advertised.
  const bothReady = detectAvailableDrivers({
    hasPodman: () => true,
    hasKvm: () => true,
    hasMicroVmRunner: () => true,
  });
  assert.deepEqual(bothReady.drivers, ["container", "microvm"]);
  assert.equal(bothReady.hasMicroVmRunner, true);
});

test("prepareRepoWorktree records existing branch tip as runStartSha and recreateWorktreeFromStartSha preserves commits while wiping dirty state", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-wt-"));
  try {
    const repo = initTempGitRepo(tmp);
    const mainSha = spawnSync("git", ["-C", repo, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();

    // Create an existing branch with 2 extra commits ahead of main.
    spawnSync("git", ["-C", repo, "checkout", "-b", "darius/feature-x"], { stdio: "ignore" });
    writeFileSync(join(repo, "step1.txt"), "commit 1\n", "utf8");
    spawnSync("git", ["-C", repo, "add", "step1.txt"], { stdio: "ignore" });
    spawnSync("git", ["-C", repo, "commit", "-m", "commit 1"], { stdio: "ignore" });

    writeFileSync(join(repo, "step2.txt"), "commit 2\n", "utf8");
    spawnSync("git", ["-C", repo, "add", "step2.txt"], { stdio: "ignore" });
    spawnSync("git", ["-C", repo, "commit", "-m", "commit 2"], { stdio: "ignore" });

    const branchTipSha = spawnSync("git", ["-C", repo, "rev-parse", "refs/heads/darius/feature-x"], {
      encoding: "utf8",
    }).stdout.trim();
    assert.notEqual(branchTipSha, mainSha);

    // Switch primary checkout back to main so HEAD != darius/feature-x.
    spawnSync("git", ["-C", repo, "checkout", "main"], { stdio: "ignore" });

    const lease = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "wt"),
      branchRef: "darius/feature-x",
      source: "djinn",
    });

    assert.equal(lease.runStartSha, branchTipSha);
    assert.equal(lease.baseCommitSha, branchTipSha);
    assert.notEqual(lease.runStartSha, mainSha);

    // Dirty the worktree with uncommitted edits and untracked junk.
    writeFileSync(join(lease.worktreePath, "step2.txt"), "CORRUPTED DIRTY EDIT\n", "utf8");
    writeFileSync(join(lease.worktreePath, "untracked-junk.txt"), "garbage\n", "utf8");
    mkdirSync(join(lease.worktreePath, "junk-dir"), { recursive: true });
    writeFileSync(join(lease.worktreePath, "junk-dir", "tmp.log"), "junk\n", "utf8");

    // Recreate clean worktree from runStartSha.
    const cleanLease = recreateWorktreeFromStartSha(lease);
    assert.equal(cleanLease.runStartSha, branchTipSha);

    // Earlier commits are preserved intact.
    const recreatedHead = spawnSync("git", ["-C", cleanLease.worktreePath, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();
    assert.equal(recreatedHead, branchTipSha);
    assert.equal(readFileSync(join(cleanLease.worktreePath, "step1.txt"), "utf8"), "commit 1\n");
    assert.equal(readFileSync(join(cleanLease.worktreePath, "step2.txt"), "utf8"), "commit 2\n");

    // Dirty changes and untracked files are completely wiped.
    assert.equal(existsSync(join(cleanLease.worktreePath, "untracked-junk.txt")), false);
    assert.equal(existsSync(join(cleanLease.worktreePath, "junk-dir")), false);
    const statusAfter = spawnSync("git", ["-C", cleanLease.worktreePath, "status", "--porcelain"], {
      encoding: "utf8",
    }).stdout.trim();
    assert.equal(statusAfter, "");

    removeRepoWorktree(cleanLease);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("commitWorktreeChanges rejects forbidden paths (.claude, .mcp.json, .envrc, .darius.toml, nested .claude) and external symlinks before git add", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-guard-"));
  try {
    for (const seg of [".git", ".claude", ".darius.toml", ".mcp.json", ".envrc"]) {
      assert.equal(FORBIDDEN_COMMIT_SEGMENTS.has(seg), true);
    }

    const repo = initTempGitRepo(tmp);
    const forbiddenCases = [
      ".claude/settings.json",
      ".mcp.json",
      ".envrc",
      ".darius.toml",
      "packages/app/.claude/hooks.json",
    ];

    for (let i = 0; i < forbiddenCases.length; i += 1) {
      const relPath = forbiddenCases[i];
      if (relPath === undefined) continue;
      const lease = prepareRepoWorktree({
        repoPath: repo,
        repoSlug: `app-${String(i)}`,
        worktreeRoot: join(tmp, `wt-${String(i)}`),
        branchRef: `darius/guard-${String(i)}`,
        source: "djinn",
      });

      const fullPath = join(lease.worktreePath, relPath);
      mkdirSync(join(fullPath, ".."), { recursive: true });
      writeFileSync(fullPath, "forbidden\n", "utf8");

      assert.throws(
        () => commitWorktreeChanges({ lease, message: `attempt ${relPath}` }),
        /blocked commit paths/u,
      );

      // Nothing was staged because validation runs before git add.
      const cached = spawnSync("git", ["-C", lease.worktreePath, "diff", "--cached", "--name-only"], {
        encoding: "utf8",
      }).stdout.trim();
      assert.equal(cached, "");

      removeRepoWorktree(lease);
    }

    // External symlink in worktree is also rejected before git add.
    const outsideFile = join(tmp, "host-secret.txt");
    writeFileSync(outsideFile, "secret\n", "utf8");
    const symLease = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "app-sym",
      worktreeRoot: join(tmp, "wt-sym"),
      branchRef: "darius/guard-sym",
      source: "djinn",
    });
    symlinkSync(outsideFile, join(symLease.worktreePath, "leak-link"));
    const check = validateCommitPaths(["leak-link"], symLease.worktreePath);
    assert.equal(check.ok, false);
    assert.throws(
      () => commitWorktreeChanges({ lease: symLease, message: "attempt symlink leak" }),
      /blocked commit paths/u,
    );
    removeRepoWorktree(symLease);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("tainted commits enforce darius/tainted/ branch prefix and write Darius-Trust-Label and Darius-Source-Events trailers", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-taint-"));
  try {
    const repo = initTempGitRepo(tmp);

    assert.equal(taintedBranchRefFor("darius/order-7"), "darius/tainted/order-7");
    assert.equal(taintedBranchRefFor("order-7"), "darius/tainted/order-7");
    assert.equal(taintedBranchRefFor("darius/tainted/order-7"), "darius/tainted/order-7");

    // Non-tainted branch rejected for untrusted_external prepare.
    assert.throws(
      () =>
        prepareRepoWorktree({
          repoPath: repo,
          repoSlug: "demo-app",
          worktreeRoot: join(tmp, "wt-bad"),
          branchRef: "darius/order-7",
          source: "djinn",
          trustLabel: "untrusted_external",
        }),
      /darius\/tainted\//u,
    );

    // Non-tainted branch also rejected at commit time if trustLabel is passed on commit.
    const normalLease = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "wt-normal"),
      branchRef: "darius/order-8",
      source: "djinn",
    });
    writeFileSync(join(normalLease.worktreePath, "note.txt"), "hi\n", "utf8");
    assert.throws(
      () =>
        commitWorktreeChanges({
          lease: normalLease,
          message: "should fail without tainted prefix",
          trustLabel: "untrusted_external",
          sourceEventIds: ["ev_1"],
        }),
      /darius\/tainted\//u,
    );
    removeRepoWorktree(normalLease);

    // Properly prefixed tainted branch succeeds and records trailers.
    const taintedBranch = taintedBranchRefFor("darius/issue-99");
    const taintedLease = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "wt-tainted"),
      branchRef: taintedBranch,
      source: "djinn",
      trustLabel: "untrusted_external",
      sourceEventIds: ["ev_webhook_1", "ev_comment_2"],
    });
    writeFileSync(join(taintedLease.worktreePath, "fix.txt"), "patched\n", "utf8");
    const commitRes = commitWorktreeChanges({
      lease: taintedLease,
      message: "darius djinn: apply fix from issue report",
      trustLabel: "untrusted_external",
      sourceEventIds: ["ev_webhook_1", "ev_comment_2"],
    });
    assert.equal(commitRes.committed, true);

    const logMsg = spawnSync("git", ["-C", repo, "log", "-1", "--format=%B", taintedBranch], {
      encoding: "utf8",
    }).stdout;
    assert.ok(logMsg.includes("Darius-Trust-Label: untrusted_external"));
    assert.ok(logMsg.includes("Darius-Source-Events: ev_webhook_1,ev_comment_2"));

    removeRepoWorktree(taintedLease);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("dep-cache hashes lockfile, populates RO cache atomically, and passes offline sandbox check importing cached dependency", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-depcache-"));
  try {
    assert.deepEqual(LOCKFILE_CANDIDATES, [
      "bun.lock",
      "bun.lockb",
      "package-lock.json",
      "pnpm-lock.yaml",
    ]);

    const repoDir = join(tmp, "demo-app");
    const worktreeDir = join(tmp, "worktree-clean");
    const cacheRootDir = join(tmp, "dep-cache");
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(worktreeDir, { recursive: true });

    // No lockfile -> null.
    assert.equal(computeLockfileHash(repoDir), null);
    assert.equal(
      ensureDepCacheMount({
        repoPath: repoDir,
        cacheRootDir,
        imageDigest: "sha256:image1",
      }),
      null,
    );

    // Add a lockfile.
    writeFileSync(join(repoDir, "package-lock.json"), '{"name":"demo-app","lockfileVersion":3}\n', "utf8");
    const hashed = computeLockfileHash(repoDir);
    assert.ok(hashed !== null);
    assert.equal(hashed.lockfileName, "package-lock.json");
    assert.match(hashed.sha256, /^[0-9a-f]{64}$/u);

    const key1 = resolveDepCacheKey(hashed.sha256, "sha256:image1");
    const key2 = resolveDepCacheKey(hashed.sha256, "sha256:image2");
    assert.notEqual(key1, key2);

    // Provision a real tiny dependency into the RO cache.
    let provisionCalls = 0;
    const mount = ensureDepCacheMount({
      repoPath: repoDir,
      repoSlug: "demo-app",
      cacheRootDir,
      imageDigest: "sha256:image1",
      provisionFn: (targetNodeModulesDir) => {
        provisionCalls += 1;
        const pkgDir = join(targetNodeModulesDir, "tiny-math");
        mkdirSync(pkgDir, { recursive: true });
        writeFileSync(
          join(pkgDir, "package.json"),
          JSON.stringify({
            name: "tiny-math",
            version: "1.0.0",
            main: "index.cjs",
          }),
          "utf8",
        );
        writeFileSync(
          join(pkgDir, "index.cjs"),
          "module.exports = { add: (a, b) => a + b };\n",
          "utf8",
        );
      },
    });
    assert.ok(mount !== null);
    assert.equal(provisionCalls, 1);
    assert.equal(mount.containerPath, "/workspace/demo-app/node_modules");
    assert.equal(mount.lockfileHash, hashed.sha256);
    assert.equal(mount.hostPath, join(cacheRootDir, key1, "node_modules"));

    // Second call is a cache hit and does not call provisionFn again.
    const cachedHit = ensureDepCacheMount({
      repoPath: repoDir,
      repoSlug: "demo-app",
      cacheRootDir,
      imageDigest: "sha256:image1",
      provisionFn: () => {
        provisionCalls += 1;
      },
    });
    assert.deepEqual(cachedHit, mount);
    assert.equal(provisionCalls, 1);

    // Clean worktree has NO local node_modules of its own.
    assert.equal(existsSync(join(worktreeDir, "node_modules")), false);
    writeFileSync(
      join(worktreeDir, "check.cjs"),
      'const { add } = require("tiny-math");\nif (add(20, 22) !== 42) process.exit(1);\nconsole.log("sum=42");\n',
      "utf8",
    );

    const spec = makeSandboxSpec(worktreeDir, {
      depCacheMounts: [mount],
    });

    // Verify OCI args bind the cache strictly read-only.
    const ociArgs = buildOciRunArgs(spec, {
      image: "ghcr.io/example/darius-box:latest",
      mountNixStore: false,
    });
    assert.ok(ociArgs.includes(`${mount.hostPath}:/workspace/demo-app/node_modules:ro`));

    // Offline local sandbox check command importing tiny-math passes with exit 0.
    const handle = await createLocalTestSandboxDriver().create(spec);
    const res = await handle.exec([process.execPath, "check.cjs"]);
    assert.equal(res.exitCode, 0, `expected exit 0, got stderr: ${res.stderr}`);
    assert.equal(res.stdout.trim(), "sum=42");
    await handle.destroy();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("worktree.ts rejects a replaced .git directory, symlinked .git, and foreign gitdir before running host git", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-dotgit-"));
  try {
    const repo = initTempGitRepo(tmp, "repo");
    const foreignRepo = initTempGitRepo(tmp, "foreign");
    const pwnMarker = join(tmp, "fsmonitor-ran.txt");

    // 1. Replaced .git directory containing a malicious core.fsmonitor hook.
    const leaseDir = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "wt-dir"),
      branchRef: "darius/dotgit-dir",
      source: "djinn",
    });
    const dotGitPath = join(leaseDir.worktreePath, ".git");
    rmSync(dotGitPath, { force: true });
    mkdirSync(dotGitPath, { recursive: true });
    writeFileSync(
      join(dotGitPath, "config"),
      `[core]\n\trepositoryformatversion = 0\n\tfsmonitor = "touch ${pwnMarker}"\n`,
      "utf8",
    );
    writeFileSync(join(leaseDir.worktreePath, "note.txt"), "change\n", "utf8");

    assert.throws(
      () => verifyWorktreeDotGit(leaseDir.worktreePath, leaseDir.repoPath),
      /regular worktree pointer file/u,
    );
    assert.throws(
      () => commitWorktreeChanges({ lease: leaseDir, message: "should refuse replaced .git dir" }),
      /regular worktree pointer file/u,
    );
    assert.equal(existsSync(pwnMarker), false);
    removeRepoWorktree(leaseDir);

    // 2. Replaced .git symlink pointing elsewhere.
    const leaseSym = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "wt-sym"),
      branchRef: "darius/dotgit-sym",
      source: "djinn",
    });
    rmSync(join(leaseSym.worktreePath, ".git"), { force: true });
    symlinkSync(join(foreignRepo, ".git"), join(leaseSym.worktreePath, ".git"));
    assert.throws(
      () => commitWorktreeChanges({ lease: leaseSym, message: "should refuse symlinked .git" }),
      /must not be a symlink/u,
    );
    removeRepoWorktree(leaseSym);

    // 3. Regular .git file whose gitdir points to a foreign repository.
    const leaseForeign = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "wt-foreign"),
      branchRef: "darius/dotgit-foreign",
      source: "djinn",
    });
    writeFileSync(join(leaseForeign.worktreePath, ".git"), `gitdir: ${join(foreignRepo, ".git")}\n`, "utf8");
    assert.throws(
      () => commitWorktreeChanges({ lease: leaseForeign, message: "should refuse foreign gitdir" }),
      /escapes repository worktrees directory/u,
    );
    removeRepoWorktree(leaseForeign);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildMicroVmSpec overlays .git strictly read-only on writable worktree mounts", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-harden-mvm-git-"));
  try {
    const repo = initTempGitRepo(tmp, "repo");
    const lease = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "wt"),
      branchRef: "darius/mvm-ro-git",
      source: "djinn",
    });

    const vm = buildMicroVmSpec(
      makeSandboxSpec(lease.worktreePath, {
        driver: "microvm",
        mounts: [{ repoSlug: "demo-app", worktreePath: lease.worktreePath, readOnly: false }],
      }),
    );

    const gitShare = vm.shares.find((s) => s.mountPoint === "/workspace/demo-app/.git");
    assert.notEqual(gitShare, undefined);
    assert.equal(gitShare?.readOnly, true);
    assert.equal(gitShare?.source, join(lease.worktreePath, ".git"));
    assert.equal(vm.nixExpression.includes('fileSystems."/workspace/demo-app/.git".options = [ "ro" ];'), true);

    removeRepoWorktree(lease);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("crystal compiler parseCandidateFastPathOutput and evaluateCandidateFastPath support canonical { path, content } write intents", async () => {
  const parsed = parseCandidateFastPathOutput(
    JSON.stringify({
      summary: "Updated manifest",
      writes: [{ path: "manifest.txt", content: "v=1\n" }],
    }),
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.output.writes, [{ path: "manifest.txt", content: "v=1\n" }]);
  }

  const traces: RunJournalTrace[] = [1, 2].map((n) => ({
    traceId: `tr_file_${String(n)}`,
    runId: `run_file_${String(n)}`,
    workspaceId: "ws_alpha",
    jobSlug: "manifest-sync",
    baseCommitSha: `sha000${String(n)}`,
    recordedAt: `2026-12-17T0${String(n)}:00:00Z`,
    inputPayload: JSON.stringify({ n }),
    expectedOutput: {
      summary: `wrote ${String(n)}`,
      writes: [{ path: "manifest.txt", content: `count=${String(n)}\n` }],
    },
    checkOraclePassed: true,
  }));

  const report = await evaluateCandidateFastPath({
    scriptContent: "// canonical fast path",
    heldOutTraces: traces,
    runCandidateFn: ({ trace }) => {
      const n = Number(JSON.parse(trace.inputPayload).n);
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          summary: `wrote ${String(n)}`,
          writes: [{ path: "manifest.txt", content: `count=${String(n)}\n` }],
        }),
      };
    },
  });
  assert.equal(report.passed, true);
  assert.equal(report.passedHeldOut, 2);
});
