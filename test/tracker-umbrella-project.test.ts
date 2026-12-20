/**
 * Umbrella sibling discovery hints (`noTreeReason`) and `--project` /
 * `DARIUS_PROJECT` targeting across legacy and native tracker verbs.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { commitAll, initRepo, NO_GIT } from "./helpers/git.ts";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-umbrella-project-"));
after(() => rmSync(SANDBOX, { recursive: true, force: true }));

process.env.DARIUS_STATE_DIR = join(SANDBOX, "unit-state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "unit-config");
delete process.env.DARIUS_PROJECT;
mkdirSync(process.env.DARIUS_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.DARIUS_CONFIG_DIR, "config.toml"), 'host = "umbrella-unit"\n\n[run]\nsandbox = "off"\n');

const { noTreeReason, resolveTrackerRoot } = await import("../src/core/tracker-root.ts");
const { writeLink } = await import("../src/core/links.ts");

const BIN = join(import.meta.dirname, "..", "bin", "darius");
let hosts = 0;

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

interface Host {
  home: string;
  state: string;
  env: NodeJS.ProcessEnv;
}

function makeHost(): Host {
  hosts += 1;
  const home = join(SANDBOX, `host-${String(hosts)}`);
  mkdirSync(join(home, "config"), { recursive: true });
  writeFileSync(join(home, "config", "config.toml"), 'host = "umbrella-cli"\n\n[run]\nsandbox = "off"\n');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    DARIUS_STATE_DIR: join(home, "state"),
    DARIUS_CONFIG_DIR: join(home, "config"),
    DARIUS_WHO: "dev@example.com",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    NO_COLOR: "1",
  };
  for (const name of ["DARIUS_PROJECT", "DARIUS_TRACKER_ROOT", "DARIUS_CHECKOUT_ROOT", "CLAUDE_CODE_SESSION_ID", "CLAUDE_SESSION_ID"]) {
    delete env[name];
  }
  return { home, state: join(home, "state"), env };
}

function darius(at: Host, argv: string[], cwd: string, extraEnv: Record<string, string> = {}): Run {
  const result = spawnSync(BIN, argv, {
    cwd,
    env: { ...at.env, ...extraEnv },
    encoding: "utf8",
    input: "",
    timeout: 60_000,
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function ok(at: Host, argv: string[], cwd: string, extraEnv: Record<string, string> = {}): string {
  const run = darius(at, argv, cwd, extraEnv);
  assert.equal(run.code, 0, `darius ${argv.join(" ")}: ${run.stdout}${run.stderr}`);
  return run.stdout;
}

interface SeededRepo {
  readonly tree: string;
  readonly spec: string;
}

function seedWorkRepo(at: Host, dir: string, name: string): SeededRepo {
  mkdirSync(dir, { recursive: true });
  initRepo(dir);
  writeFileSync(join(dir, "README.md"), "# app\n");
  ok(at, ["init", "--project", name], dir);
  commitAll(dir, "darius init");
  ok(at, ["add", "milestone", "--name", "Alpha", "--slug", "alpha", "--owner", "dev@example.com"], dir);
  ok(at, ["add", "spec", "--milestone", "alpha", "--name", "Spec one", "--template", "generic"], dir);
  const tree = join(at.state, name, "tracker");
  const spec = "M1-alpha/01-spec-one.md";
  writeFileSync(
    join(tree, spec),
    [
      "---",
      "updated: 2026-10-08",
      "depends_on: []",
      "agent: unassigned",
      "template: generic",
      "---",
      "",
      "# Spec one",
      "",
      "## Goal",
      "",
      "Create `out.txt`.",
      "",
      "## Ground Truth",
      "",
      "The repo has README.md only.",
      "",
      "## Verification Checklist",
      "",
      "- [ ] Create `out.txt`",
      "  - Command: `test -f out.txt`",
      "  - Expected: `exit 0`",
      "",
    ].join("\n"),
  );
  ok(at, ["index", "--rebuild"], dir);
  return { tree, spec };
}

test("noTreeReason finds sibling projects in an umbrella git repo and in a non-milestone umbrella marker, without scanning unrelated parent dirs", () => {
  // 1. Umbrella git repo with no root .darius.toml: sibling repo and deep subdir find ../app and ../../../app.
  const gitUmbrella = join(SANDBOX, "git-umbrella");
  mkdirSync(join(gitUmbrella, ".git"), { recursive: true });
  mkdirSync(join(gitUmbrella, "app"), { recursive: true });
  writeFileSync(join(gitUmbrella, "app", ".darius.toml"), 'v = 3\nproject = "app"\ntz = "UTC"\nkinds = ["ritual", "vigil", "milestone"]\n');
  mkdirSync(join(gitUmbrella, "studio", ".git"), { recursive: true });
  mkdirSync(join(gitUmbrella, "studio", "src", "ui"), { recursive: true });
  mkdirSync(join(gitUmbrella, "docs"), { recursive: true });

  assert.match(noTreeReason(gitUmbrella), /a darius project is below: app\/ \(cd app\); or /u);
  assert.match(noTreeReason(join(gitUmbrella, "studio")), /a darius project is nearby: \.\.\/app\/ \(cd \.\.\/app\); or /u);
  assert.match(noTreeReason(join(gitUmbrella, "studio", "src", "ui")), /a darius project is nearby: \.\.\/\.\.\/\.\.\/app\/ \(cd \.\.\/\.\.\/\.\.\/app\); or /u);
  assert.match(noTreeReason(join(gitUmbrella, "docs")), /a darius project is nearby: \.\.\/app\/ \(cd \.\.\/app\); or /u);

  // 2. Non-git umbrella with a root .darius.toml whose kinds omits "milestone".
  const markedUmbrella = join(SANDBOX, "marked-umbrella");
  mkdirSync(join(markedUmbrella, "core"), { recursive: true });
  mkdirSync(join(markedUmbrella, "sdk"), { recursive: true });
  writeFileSync(join(markedUmbrella, ".darius.toml"), 'v = 3\nproject = "umb"\ntz = "UTC"\nkinds = ["ritual", "vigil"]\n');
  writeFileSync(join(markedUmbrella, "core", ".darius.toml"), 'v = 3\nproject = "core"\ntz = "UTC"\nkinds = ["ritual", "vigil", "milestone"]\n');

  assert.match(noTreeReason(markedUmbrella), /a darius project is below: core\/ \(cd core\); or /u);
  assert.match(noTreeReason(join(markedUmbrella, "sdk")), /a darius project is nearby: \.\.\/core\/ \(cd \.\.\/core\); or /u);

  // 3. Unrelated sibling repo under a plain non-git, non-marker parent (like ~/projects): no false nearby hint.
  const projectsParent = join(SANDBOX, "plain-projects-root");
  mkdirSync(join(projectsParent, "tracked-app"), { recursive: true });
  writeFileSync(join(projectsParent, "tracked-app", ".darius.toml"), 'v = 3\nproject = "tracked-app"\ntz = "UTC"\n');
  mkdirSync(join(projectsParent, "unrelated", ".git"), { recursive: true });
  mkdirSync(join(projectsParent, "unrelated", "src"), { recursive: true });

  assert.doesNotMatch(noTreeReason(join(projectsParent, "unrelated")), /nearby:|below:/u);
  assert.doesNotMatch(noTreeReason(join(projectsParent, "unrelated", "src")), /nearby:|below:/u);

  // 4. A1: --project targeting an external umbrella with no tracker names `--project <child>` instead of `cd <child>`.
  writeLink("umb", markedUmbrella);
  const extHint = noTreeReason(join(projectsParent, "unrelated"), "umb");
  assert.match(extHint, /core\/ \(--project core\)/u);
  assert.doesNotMatch(extHint, /\(cd core\)/u);
});

test("resolveTrackerRoot: --project beats cwd, cwd beats ambient DARIUS_PROJECT, DARIUS_PROJECT fills none, and worktrees stay isolated", () => {
  const mainDir = join(SANDBOX, "wt-main");
  const worktreeDir = join(SANDBOX, "wt-branch");
  const otherTrackedDir = join(SANDBOX, "wt-other-tracked");
  const outsideDir = join(SANDBOX, "wt-outside");
  mkdirSync(mainDir, { recursive: true });
  mkdirSync(worktreeDir, { recursive: true });
  mkdirSync(otherTrackedDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  const markerText = 'v = 3\nproject = "wt-app"\ntz = "UTC"\nkinds = ["ritual", "vigil", "milestone"]\n';
  writeFileSync(join(mainDir, ".darius.toml"), markerText);
  writeFileSync(join(worktreeDir, ".darius.toml"), markerText);
  writeFileSync(join(otherTrackedDir, ".darius.toml"), 'v = 3\nproject = "wt-other"\ntz = "UTC"\nkinds = ["ritual", "vigil", "milestone"]\n');
  writeLink("wt-app", mainDir);
  writeLink("wt-other", otherTrackedDir);

  process.env.DARIUS_PROJECT = "wt-app";
  try {
    const insideWorktree = resolveTrackerRoot(worktreeDir);
    assert.equal(insideWorktree.mode, "store");
    assert.equal(insideWorktree.checkout, worktreeDir, "worktree checkout is preserved when marker matches selected project");

    // B1: inside another tracked repo, cwd beats ambient DARIUS_PROJECT!
    const insideOther = resolveTrackerRoot(otherTrackedDir);
    assert.equal(insideOther.mode, "store");
    assert.equal(insideOther.project, "wt-other", "cwd tracker beats ambient DARIUS_PROJECT");
    assert.equal(insideOther.checkout, otherTrackedDir);

    // Explicit --project still beats cwd even inside another tracked repo.
    const explicitWins = resolveTrackerRoot(otherTrackedDir, "wt-app");
    assert.equal(explicitWins.mode, "store");
    assert.equal(explicitWins.project, "wt-app");
    assert.equal(explicitWins.checkout, mainDir);

    // Outside any tracker (mode === none), ambient DARIUS_PROJECT fills in cleanly.
    const fromOutside = resolveTrackerRoot(outsideDir);
    assert.equal(fromOutside.mode, "store");
    assert.equal(fromOutside.checkout, mainDir, "outside cwd resolves linked checkout via DARIUS_PROJECT");
  } finally {
    delete process.env.DARIUS_PROJECT;
  }
});

test("CLI sibling hint and --project / DARIUS_PROJECT across legacy and native tracker verbs", { skip: NO_GIT }, () => {
  const at = makeHost();
  const umbrella = join(at.home, "acme-workspace");
  mkdirSync(umbrella, { recursive: true });
  initRepo(umbrella);
  writeFileSync(join(umbrella, ".gitignore"), "/app/\n/studio/\n");
  commitAll(umbrella, "umbrella root");

  const appDir = join(umbrella, "app");
  const studioDir = join(umbrella, "studio");
  mkdirSync(studioDir, { recursive: true });
  initRepo(studioDir);
  writeFileSync(join(studioDir, "README.md"), "# studio\n");
  commitAll(studioDir, "studio init");

  const { tree, spec } = seedWorkRepo(at, appDir, "acme-app");

  // 1. Without --project in sibling studio/, CLI prints the nearby hint pointing at ../app/.
  const bareStatus = darius(at, ["status"], studioDir);
  assert.equal(bareStatus.code, 1);
  assert.match(bareStatus.stderr, /a darius project is nearby: \.\.\/app\/ \(cd \.\.\/app\)/u);

  // 2. Native root, spec check, tree log with --project and DARIUS_PROJECT from studio/.
  const rootJson = JSON.parse(ok(at, ["root", "--project", "acme-app", "--json"], studioDir));
  assert.deepEqual(rootJson, { mode: "store", trackerRoot: tree, project: "acme-app", linked: false });

  const rootEnvJson = JSON.parse(ok(at, ["root", "--json"], studioDir, { DARIUS_PROJECT: "acme-app" }));
  assert.deepEqual(rootEnvJson, rootJson);

  // --project overrides a conflicting DARIUS_PROJECT env var.
  const overrideRoot = JSON.parse(ok(at, ["root", "--project", "acme-app", "--json"], studioDir, { DARIUS_PROJECT: "other-missing" }));
  assert.equal(overrideRoot.project, "acme-app");

  const specCheck = JSON.parse(ok(at, ["spec", "check", spec, "--project", "acme-app", "--json"], studioDir));
  assert.equal(specCheck.ok, true);

  const treeLog = JSON.parse(ok(at, ["tree", "log", spec, "--project", "acme-app", "--json"], studioDir));
  assert.equal(treeLog.project, "acme-app");

  // 3. Legacy tracker verbs with --project and DARIUS_PROJECT from studio/.
  const listed: { path: string }[] = JSON.parse(ok(at, ["list", "specs", "--project", "acme-app", "--json"], studioDir));
  assert.deepEqual(listed.map((item) => item.path), [spec]);

  const listedEnv: { path: string }[] = JSON.parse(ok(at, ["list", "specs", "--json"], studioDir, { DARIUS_PROJECT: "acme-app" }));
  assert.deepEqual(listedEnv.map((item) => item.path), [spec]);

  const shown = JSON.parse(ok(at, ["show", spec, "--project=acme-app", "--json"], studioDir));
  assert.equal(shown.path, spec);

  // 4. verify-item executes in appDir (the linked checkout), not studioDir!
  writeFileSync(join(appDir, "out.txt"), "ok\n");
  assert.equal(existsSync(join(studioDir, "out.txt")), false);
  ok(at, ["verify-item", spec, "0", "--project", "acme-app"], studioDir);
  assert.match(readFileSync(join(tree, spec), "utf8"), /- \[x\] Create `out\.txt`/u);

  // 5. Usage / missing project errors.
  const missingVal = darius(at, ["list", "--project"], studioDir);
  assert.equal(missingVal.code, 2);
  assert.match(missingVal.stderr, /--project needs a project name/u);

  const unlinked = darius(at, ["list", "specs", "--project", "no-such-proj"], studioDir);
  assert.equal(unlinked.code, 1);
  assert.match(unlinked.stderr, /project 'no-such-proj' is not linked on this host/u);
});

test("darius work plan, verify, and commit-check honor --project from an umbrella sibling directory", { skip: NO_GIT }, () => {
  const at = makeHost();
  const umbrella = join(at.home, "work-umb");
  const appDir = join(umbrella, "app");
  const siblingDir = join(umbrella, "docs");
  mkdirSync(siblingDir, { recursive: true });

  const { spec } = seedWorkRepo(at, appDir, "work-app");

  const planned = JSON.parse(ok(at, ["work", "plan", "--project", "work-app", "--session", "s-umb", "--json"], siblingDir));
  assert.equal(planned.status, "ready", JSON.stringify(planned));
  assert.equal(planned.tasks.length, 1);
  const threadId: string = planned.tasks[0].threadId;
  assert.ok(threadId.length > 0);

  // B2: a touched path existing in siblingDir (outside appDir) must be refused, never silently skipped!
  writeFileSync(join(siblingDir, "outside-only.txt"), "console.log('oops')\n");
  const outsideTouched = darius(
    at,
    ["work", "verify", spec, "--thread", threadId, "--touched", "outside-only.txt", "--project", "work-app", "--json"],
    siblingDir,
  );
  assert.equal(outsideTouched.code, 1);
  assert.match(outsideTouched.stderr, /outside checkout/u);

  // Create the artifact in appDir (NOT siblingDir) and verify from siblingDir.
  writeFileSync(join(appDir, "out.txt"), "done\n");
  const verified = JSON.parse(
    ok(at, ["work", "verify", spec, "--thread", threadId, "--touched", "out.txt", "--project", "work-app", "--json"], siblingDir),
  );
  assert.equal(verified.status, "pass", JSON.stringify(verified));
  assert.deepEqual(verified.touched, ["out.txt"]);

  const commitChecked = JSON.parse(ok(at, ["work", "commit-check", spec, "--project", "work-app", "--json"], siblingDir));
  assert.deepEqual(commitChecked.problems, []);
  assert.deepEqual(commitChecked.add, ["out.txt"]);
  assert.equal(commitChecked.checkout, appDir);

  // B3: text commit-check from outside prints CHECKOUT line naming the judged checkout.
  const commitTextOut = ok(at, ["work", "commit-check", spec, "--project", "work-app"], siblingDir);
  assert.match(commitTextOut, new RegExp(`^CHECKOUT: ${appDir.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}$`, "mu"));
});

test("legacy tracker verb honors --project for a linked git-mode (.tracker/) repo from outside", { skip: NO_GIT }, () => {
  const at = makeHost();
  const gitDir = join(at.home, "legacy-git-app");
  const outside = join(at.home, "somewhere-else");
  mkdirSync(join(gitDir, ".tracker", "M1-legacy"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  initRepo(gitDir);
  writeFileSync(join(gitDir, ".darius.toml"), 'v = 3\nproject = "legacy-git-app"\ntz = "UTC"\n');
  writeFileSync(join(gitDir, ".tracker", "00-INDEX.md"), "# index\n");
  writeFileSync(join(gitDir, ".tracker", "M1-legacy", "00-README.md"), "---\nname: Legacy\nslug: legacy\n---\n# Legacy\n");
  writeFileSync(
    join(gitDir, ".tracker", "M1-legacy", "01-task.md"),
    "---\nupdated: 2026-10-08\ndepends_on: []\nagent: unassigned\ntemplate: generic\n---\n\n# Task\n\n## Verification Checklist\n\n- [ ] Check\n  - Command: `true`\n  - Expected: `exit 0`\n",
  );
  ok(at, ["link"], gitDir);

  const listed: { path: string }[] = JSON.parse(ok(at, ["list", "specs", "--project", "legacy-git-app", "--json"], outside));
  assert.equal(listed.length, 1);
  assert.match(listed[0]?.path ?? "", /M1-legacy\/01-task\.md$/u);
});
