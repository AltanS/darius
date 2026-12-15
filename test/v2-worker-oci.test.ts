import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SandboxSpec } from "../src/v2/contracts/sandbox.ts";
import { buildOciRunArgs, createOciSandboxDriver } from "../src/v2/worker/oci-driver.ts";
import { commitWorktreeChanges, prepareRepoWorktree, removeRepoWorktree } from "../src/v2/worker/worktree.ts";

function initTempGitRepo(root: string): string {
  const repo = join(root, "repo");
  spawnSync("git", ["init", "-b", "main", repo], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "config", "user.name", "Test"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "config", "user.email", "test@example.com"], { stdio: "ignore" });
  writeFileSync(join(repo, "README.md"), "# Demo\n");
  spawnSync("git", ["-C", repo, "add", "README.md"], { stdio: "ignore" });
  spawnSync("git", ["-C", repo, "commit", "-m", "initial"], { stdio: "ignore" });
  return repo;
}

test("multi-repo worktree manager creates isolated branch, commits outside sandbox, leaves main untouched, and cleans up", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-v2-wt-"));
  try {
    const repo = initTempGitRepo(tmp);
    const mainBefore = spawnSync("git", ["-C", repo, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();

    const lease = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "worktrees"),
      branchRef: "darius/order-42",
      source: "djinn",
    });

    writeFileSync(join(lease.worktreePath, "feature.txt"), "hello djinn\n");
    const commitRes = commitWorktreeChanges({ lease, message: "feat: add feature.txt" });
    assert.equal(commitRes.committed, true);
    assert.deepEqual(commitRes.changedFiles, ["feature.txt"]);

    // Main branch is completely untouched.
    const mainAfter = spawnSync("git", ["-C", repo, "rev-parse", "main"], { encoding: "utf8" }).stdout.trim();
    assert.equal(mainAfter, mainBefore);

    // Branch exists in repo with the committed file.
    const show = spawnSync("git", ["-C", repo, "show", "darius/order-42:feature.txt"], { encoding: "utf8" }).stdout;
    assert.equal(show, "hello djinn\n");

    removeRepoWorktree(lease);

    // Plain git handoff from an existing manual branch also works cleanly.
    spawnSync("git", ["-C", repo, "branch", "feat/manual-handoff", "main"], { stdio: "ignore" });
    const handoffLease = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "worktrees-2"),
      branchRef: "feat/manual-handoff",
      source: "operator_manual",
    });
    assert.equal(handoffLease.branchRef, "feat/manual-handoff");
    removeRepoWorktree(handoffLease);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildOciRunArgs enforces network=none, ro /nix/store, zero host $HOME, ro .git, and untrusted-input isolation", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-v2-oci-"));
  try {
    const repo = initTempGitRepo(tmp);
    const lease = prepareRepoWorktree({
      repoPath: repo,
      repoSlug: "demo-app",
      worktreeRoot: join(tmp, "wt"),
      branchRef: "darius/order-99",
      source: "djinn",
    });

    const spec: SandboxSpec = {
      runId: "run_99",
      workspaceId: "ws_demo",
      driver: "container",
      networkMode: "proxy_ro",
      readsUntrustedExternal: true,
      allowMutatingCapabilities: false,
      mounts: [{ repoSlug: "demo-app", worktreePath: lease.worktreePath, readOnly: false }],
      proxyRules: [{ domain: "api.example.com", methods: ["GET"] }],
      wallTimeoutMs: 60_000,
    };

    const args = buildOciRunArgs(spec, {
      image: "ghcr.io/example/darius-box:latest",
      mountNixStore: true,
      proxySocketPath: "/tmp/proxy.sock",
    });
    assert.ok(args.includes("--network=none"));
    assert.ok(args.includes("--cap-drop=ALL"));
    assert.ok(args.includes("/nix/store:/nix/store:ro"));
    assert.ok(args.includes("HOME=/work/home"));
    assert.ok(args.includes("/workspace/demo-app"));
    assert.ok(args.includes(`${lease.worktreePath}/.git:/workspace/demo-app/.git:ro`));
    assert.ok(args.includes("/tmp/proxy.sock:/run/darius/proxy.sock:rw"));

    // Untrusted external input with proxy_rw is rejected before spawning.
    assert.throws(() =>
      buildOciRunArgs({ ...spec, networkMode: "proxy_rw" }, { image: "ghcr.io/example/darius-box:latest" }),
    );

    // Driver delegates exec and blocks writes into .git or outside mount root.
    const captured: string[][] = [];
    const driver = createOciSandboxDriver({
      image: "ghcr.io/example/darius-box:latest",
      mountNixStore: false,
      execRunner: async (_bin, execArgs) => {
        captured.push([...execArgs]);
        return { exitCode: 0, stdout: "ok\n", stderr: "", durationMs: 5, timedOut: false };
      },
    });
    const handle = await driver.create(spec);
    const res = await handle.exec(["echo", "hi"]);
    assert.equal(res.exitCode, 0);
    assert.equal(captured.length, 1);

    await handle.writeFile("/workspace/demo-app/out.txt", new TextEncoder().encode("safe"));
    assert.equal(readFileSync(join(lease.worktreePath, "out.txt"), "utf8"), "safe");
    await handle.writeFile("rel.txt", new TextEncoder().encode("relative-ok"));
    assert.equal(readFileSync(join(lease.worktreePath, "rel.txt"), "utf8"), "relative-ok");
    await assert.rejects(
      handle.writeFile("/etc/passwd", new TextEncoder().encode("nope")),
      /escapes mount root/,
    );
    await assert.rejects(
      handle.writeFile("../escape.txt", new TextEncoder().encode("nope")),
      /escapes mount root/,
    );
    await assert.rejects(
      handle.writeFile("/workspace/demo-app/.git/HEAD", new TextEncoder().encode("pwn")),
      /cannot write \.git/,
    );
    await handle.destroy();
    removeRepoWorktree(lease);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
