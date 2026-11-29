/**
 * The terminal-multiplexer markers a run never inherits (0.149.0, src/core/multiplexer-env.ts): the list, the
 * one function, and every place that builds the environment of a harness child: `buildEnv` (the headless
 * launch), the gate check of a harness version, the box environment and the login probe. The names are
 * placeholders set in the test's own process; no multiplexer is reached.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const SANDBOX = mkdtempSync(join(tmpdir(), "darius-mux-env-"));
process.env.DARIUS_STATE_DIR = join(SANDBOX, "state");
process.env.DARIUS_CONFIG_DIR = join(SANDBOX, "config");
mkdirSync(process.env.DARIUS_CONFIG_DIR, { recursive: true });
writeFileSync(join(process.env.DARIUS_CONFIG_DIR, "config.toml"), 'host = "host-a"\n\n[run]\nsandbox = "off"\n');

const { MULTIPLEXER_MARKERS, withoutMultiplexerMarkers } = await import("../src/core/multiplexer-env.ts");
const { buildEnv } = await import("../src/runner/launch.ts");
const { hostBoxFacts } = await import("../src/core/box-host.ts");
const { readPlanLogin } = await import("../src/runner/plan-login.ts");
const { runHarnessCheck } = await import("../src/runner/harness-check.ts");
const { claudeHarness } = await import("../src/harness/claude.ts");
const { GLOBAL_PROJECT, openProject } = await import("../src/core/store.ts");

test.after(() => rmSync(SANDBOX, { recursive: true, force: true }));

/** The names the decision lists. A name added or dropped here needs the decision. */
const LISTED = [
  "HERDR_ENV", "HERDR_PANE_ID", "HERDR_SOCKET_PATH", "HERDR_TAB_ID", "HERDR_WORKSPACE_ID",
  "TMUX", "TMUX_PANE", "ZELLIJ", "ZELLIJ_PANE_ID", "ZELLIJ_SESSION_NAME",
  "HC_TERMINAL_ID", "HC_TERMINAL_SOCKET", "TERN_PANE", "TERN_PANE_SOCKET", "REX_BLOCK", "REX_SERVER",
];

/** Sets every marker in the parent, runs `body`, and restores the environment. */
async function withMarkers<T>(body: () => Promise<T> | T): Promise<T> {
  const saved = new Map(MULTIPLEXER_MARKERS.map((name) => [name, process.env[name]]));
  const keepBin = process.env.HERDR_BIN_PATH;
  for (const name of MULTIPLEXER_MARKERS) process.env[name] = `parent-${name}`;
  process.env.HERDR_BIN_PATH = "/opt/herdr/bin/herdr";
  try {
    return await body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (keepBin === undefined) delete process.env.HERDR_BIN_PATH;
    else process.env.HERDR_BIN_PATH = keepBin;
  }
}

function markersIn(env: { readonly [name: string]: string | undefined }): string[] {
  return LISTED.filter((name) => env[name] !== undefined);
}

test("the list is the decision's sixteen names, and HERDR_BIN_PATH, which names a program, is not on it", () => {
  assert.deepEqual([...MULTIPLEXER_MARKERS].toSorted(), [...LISTED].toSorted());
  assert.equal(MULTIPLEXER_MARKERS.includes("HERDR_BIN_PATH"), false);
  assert.equal(new Set(MULTIPLEXER_MARKERS).size, MULTIPLEXER_MARKERS.length, "no name twice");
});

test("withoutMultiplexerMarkers drops the markers, keeps every other variable and leaves its input alone", () => {
  const env = { PATH: "/usr/bin", HOME: "/home/robin", HERDR_PANE_ID: "p1", TMUX: "/tmp/tmux-1000/default,1,0", HERDR_BIN_PATH: "/opt/herdr", DARIUS_RUN: "r1", EMPTY: undefined };
  const cleaned = withoutMultiplexerMarkers(env);
  assert.deepEqual(cleaned, { PATH: "/usr/bin", HOME: "/home/robin", HERDR_BIN_PATH: "/opt/herdr", DARIUS_RUN: "r1", EMPTY: undefined });
  assert.equal(env.HERDR_PANE_ID, "p1", "the input is not changed");
});

test("buildEnv, the environment of a headless run and of the gate check, carries none of the markers and keeps PATH, HOME and the run variables", async () => {
  await withMarkers(() => {
    const env = buildEnv({ project: "acme-web", run: "01RUN", files: { dir: "/s/runs/01RUN", policy: "/s/runs/01RUN/policy.json", prompt: "/s/runs/01RUN/prompt.md" }, harness: claudeHarness });
    assert.deepEqual(markersIn(env), []);
    assert.ok((env.PATH ?? "").length > 0);
    assert.equal(env.HOME, process.env.HOME);
    assert.equal(env.DARIUS_RUN, "01RUN");
    assert.equal(env.DARIUS_PROJECT, "acme-web");
    assert.equal(env.DARIUS_RUN_POLICY, "/s/runs/01RUN/policy.json");
    assert.equal(env.DARIUS_WHO, "claude:01RUN");
    assert.equal(env.HERDR_BIN_PATH, "/opt/herdr/bin/herdr", "a program's path stays");
  });
});

test("the box environment carries none of the markers", async () => {
  // The box needs a runtime dir; a build sandbox has none, so the test makes its own and restores the variable.
  const runtime = join(SANDBOX, "runtime");
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const savedRuntime = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtime;
  try {
    await withMarkers(() => {
      const workDir = join(SANDBOX, "work");
      mkdirSync(workDir, { recursive: true });
      const facts = hostBoxFacts({ workDir });
      assert.deepEqual(markersIn(facts.env), []);
      assert.equal(facts.env.HOME, process.env.HOME);
      assert.ok((facts.env.PATH ?? "").length > 0);
      assert.equal(facts.env.HERDR_BIN_PATH, "/opt/herdr/bin/herdr");
    });
  } finally {
    if (savedRuntime === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = savedRuntime;
  }
});

/** A fake `claude`: a version for the probe, `auth status` for the login probe, and an env dump for a model call. */
interface FakeClaude {
  bin: string;
  dump: string;
}

function fakeClaude(name: string): FakeClaude {
  const dir = join(SANDBOX, name);
  mkdirSync(dir, { recursive: true });
  const dump = join(dir, "env.txt");
  const bin = join(dir, "claude");
  writeFileSync(
    bin,
    `#!/bin/sh
case "\${1:-}" in
  --version) env > "${dump}.version"; printf '2.1.999 (Claude Code)\\n'; exit 0 ;;
  auth) env > "${dump}.auth"; printf '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}\\n'; exit 0 ;;
esac
env > "${dump}"
printf '{"type":"result","subtype":"success","is_error":false,"session_id":"s1","result":"x"}\\n'
exit 0
`,
  );
  chmodSync(bin, 0o755);
  return { bin, dump };
}

function dumpedNames(file: string): string[] {
  assert.ok(existsSync(file), `${file} was written`);
  return readFileSync(file, "utf8").split("\n").map((entry) => entry.split("=")[0] ?? "");
}

test("the gate check of a harness version and its version probe start the harness with none of the markers", async () => {
  const fake = fakeClaude("check");
  const global = openProject(GLOBAL_PROJECT, { create: true });
  await withMarkers(async () => {
    await runHarnessCheck({ harness: claudeHarness, bin: fake.bin, version: "2.1.999", global, who: "test", login: { kind: "plan" }, timeoutMs: 30_000 });
    const names = dumpedNames(fake.dump);
    assert.deepEqual(LISTED.filter((name) => names.includes(name)), [], "the model call's environment");
    assert.ok(names.includes("PATH") && names.includes("HOME"));
    assert.ok(names.includes("DARIUS_RUN"), "the run variables stay");
    assert.ok(names.includes("HERDR_BIN_PATH"));
  });
  const { readVersion } = await import("../src/runner/harness-check.ts");
  await withMarkers(() => {
    assert.deepEqual(readVersion(claudeHarness, fake.bin), { version: "2.1.999" });
    assert.deepEqual(LISTED.filter((name) => dumpedNames(`${fake.dump}.version`).includes(name)), []);
  });
});

test("the login probe starts the harness with none of the markers", async () => {
  const fake = fakeClaude("probe");
  await withMarkers(() => {
    assert.equal(readPlanLogin({ bin: fake.bin }).present, true);
    assert.deepEqual(LISTED.filter((name) => dumpedNames(`${fake.dump}.auth`).includes(name)), []);
  });
});

test("the list has one source: no other file of src/ spells out a marker name", () => {
  const root = join(import.meta.dirname, "..", "src");
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "legacy") walk(path);
        continue;
      }
      if (!entry.name.endsWith(".ts") || path.endsWith(join("core", "multiplexer-env.ts"))) continue;
      const source = readFileSync(path, "utf8");
      if (LISTED.some((name) => new RegExp(`["'\`]${name}["'\`]`, "u").test(source))) offenders.push(relative(root, path));
    }
  };
  walk(root);
  assert.deepEqual(offenders, [], "a second copy of the list");
});
