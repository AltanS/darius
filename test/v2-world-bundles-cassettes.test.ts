import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  evaluateProxyRequest,
  executeProxyFetch,
  isPrivateOrMetadataHost,
  startCapabilityProxy,
} from "../src/v2/worker/capability-proxy.ts";
import { createRunBundle, hydrateRunBundle } from "../src/v2/worker/git-bundle.ts";
import {
  computeCassetteKey,
  createHttpFetchExecutor,
  parseCassette,
  serializeCassette,
  type CassetteEntry,
} from "../src/v2/worker/http-fetch.ts";
import { prepareOfflineThawSession } from "../src/v2/worker/thaw.ts";

function runGit(cwd: string, args: readonly string[]): string {
  const res = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (res.error !== undefined) throw res.error;
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${(res.stderr || res.stdout).trim()}`);
  }
  return res.stdout.trim();
}

function configureGitUser(repoPath: string): void {
  runGit(repoPath, ["config", "user.name", "Test Operator"]);
  runGit(repoPath, ["config", "user.email", "operator@example.internal"]);
}

function commitFile(repoPath: string, relPath: string, content: string, message: string): string {
  writeFileSync(join(repoPath, relPath), content, "utf8");
  runGit(repoPath, ["add", relPath]);
  runGit(repoPath, ["commit", "-m", message]);
  return runGit(repoPath, ["rev-parse", "HEAD"]);
}

interface ClonedRepoFixture {
  readonly originPath: string;
  readonly repoA: string;
  readonly repoB: string;
  readonly originSha: string;
}

function setupClonedRepos(root: string): ClonedRepoFixture {
  mkdirSync(root, { recursive: true });
  const originPath = join(root, "origin.git");
  runGit(root, ["init", "--bare", "-b", "main", originPath]);

  const seedPath = join(root, "seed");
  runGit(root, ["clone", originPath, seedPath]);
  configureGitUser(seedPath);
  const originSha = commitFile(seedPath, "README.md", "# ws_alpha\n", "initial commit");
  runGit(seedPath, ["push", "-u", "origin", "main"]);

  const repoA = join(root, "workstation-1");
  const repoB = join(root, "laptop-1");
  runGit(root, ["clone", originPath, repoA]);
  runGit(root, ["clone", originPath, repoB]);
  configureGitUser(repoA);
  configureGitUser(repoB);

  return { originPath, repoA, repoB, originSha };
}

function isAddressInfo(addr: string | AddressInfo | null): addr is AddressInfo {
  return addr !== null && typeof addr !== "string";
}

function isStringTarget(input: string | URL | Request): input is string {
  return typeof input === "string";
}

function readRequestUrl(input: string | URL | Request): string {
  if (isStringTarget(input)) return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function readHeaderMap(headers: HeadersInit | undefined): Headers {
  return new Headers(headers);
}

test("createRunBundle and hydrateRunBundle transfer unpushed local base plus task commits, reject corruption, and refuse rewinds", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-bundle-test-"));
  try {
    const { repoA, repoB, originSha } = setupClonedRepos(tmp);

    // Add an unpushed local base commit on workstation-1 main (never pushed to origin).
    const unpushedBaseSha = commitFile(repoA, "base.txt", "local unpushed base\n", "local base commit");

    // Branch a task off the unpushed base and commit task work.
    runGit(repoA, ["checkout", "-b", "darius/task-teleport"]);
    const taskSha = commitFile(repoA, "task.txt", "task output v1\n", "task commit v1");

    const bundle = createRunBundle({
      repoPath: repoA,
      branchRef: "darius/task-teleport",
    });

    assert.equal(bundle.fullHistory, false);
    assert.equal(bundle.headSha, taskSha);
    assert.equal(bundle.baseSha, originSha);
    assert.match(bundle.sha256, /^[0-9a-f]{64}$/u);

    // Hydrate onto laptop-1 (which only has originSha, neither unpushedBaseSha nor taskSha).
    const hydrated = hydrateRunBundle({
      repoPath: repoB,
      bundleBytes: bundle.bundleBytes,
      expectedSha256: bundle.sha256,
      targetBranchRef: "darius/task-teleport",
      expectedHeadSha: taskSha,
    });

    assert.equal(hydrated.hydratedSha, taskSha);
    assert.equal(hydrated.branchRef, "darius/task-teleport");
    assert.equal(runGit(repoB, ["rev-parse", "refs/heads/darius/task-teleport"]), taskSha);
    assert.equal(runGit(repoB, ["rev-parse", "refs/heads/darius/task-teleport~1"]), unpushedBaseSha);
    assert.equal(runGit(repoB, ["show", "darius/task-teleport:base.txt"]), "local unpushed base");
    assert.equal(runGit(repoB, ["show", "darius/task-teleport:task.txt"]), "task output v1");

    // Temp bundle ref must be cleaned up.
    const leftoverRefs = runGit(repoB, ["for-each-ref", "--format=%(refname)", "refs/darius-bundles/"]);
    assert.equal(leftoverRefs, "");

    // Corrupted bundle bytes must fail closed on SHA-256 check.
    const corrupted = new Uint8Array(bundle.bundleBytes);
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    assert.throws(
      () =>
        hydrateRunBundle({
          repoPath: repoB,
          bundleBytes: corrupted,
          expectedSha256: bundle.sha256,
          targetBranchRef: "darius/task-corrupt",
        }),
      /SHA-256 mismatch/u,
    );

    // Protected branches must always be refused.
    for (const protectedRef of ["main", "master", "HEAD", "refs/heads/main"]) {
      assert.throws(
        () =>
          hydrateRunBundle({
            repoPath: repoB,
            bundleBytes: bundle.bundleBytes,
            expectedSha256: bundle.sha256,
            targetBranchRef: protectedRef,
          }),
        /protected branch/u,
      );
    }

    // Fast-forward hydration onto an existing branch succeeds.
    const taskSha2 = commitFile(repoA, "task.txt", "task output v2\n", "task commit v2");
    const bundle2 = createRunBundle({
      repoPath: repoA,
      branchRef: "darius/task-teleport",
    });
    const hydrated2 = hydrateRunBundle({
      repoPath: repoB,
      bundleBytes: bundle2.bundleBytes,
      expectedSha256: bundle2.sha256,
      targetBranchRef: "darius/task-teleport",
      expectedHeadSha: taskSha2,
    });
    assert.equal(hydrated2.hydratedSha, taskSha2);
    assert.equal(runGit(repoB, ["rev-parse", "refs/heads/darius/task-teleport"]), taskSha2);

    // Attempting to hydrate the older bundle onto the newer branch must refuse to rewind.
    assert.throws(
      () =>
        hydrateRunBundle({
          repoPath: repoB,
          bundleBytes: bundle.bundleBytes,
          expectedSha256: bundle.sha256,
          targetBranchRef: "darius/task-teleport",
        }),
      /refusing to rewind existing branch/u,
    );
    assert.equal(runGit(repoB, ["rev-parse", "refs/heads/darius/task-teleport"]), taskSha2);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("createRunBundle falls back cleanly to fullHistory when no remote refs exist or delta is empty", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-bundle-full-"));
  try {
    // Repo with zero remotes.
    const localRepo = join(tmp, "local-only");
    runGit(tmp, ["init", "-b", "main", localRepo]);
    configureGitUser(localRepo);
    commitFile(localRepo, "a.txt", "first\n", "c1");
    runGit(localRepo, ["checkout", "-b", "darius/standalone"]);
    const standaloneSha = commitFile(localRepo, "b.txt", "second\n", "c2");

    const fullBundle = createRunBundle({
      repoPath: localRepo,
      branchRef: "darius/standalone",
    });
    assert.equal(fullBundle.fullHistory, true);
    assert.equal(fullBundle.headSha, standaloneSha);

    const emptyDest = join(tmp, "empty-dest");
    runGit(tmp, ["init", "-b", "main", emptyDest]);
    const hydrated = hydrateRunBundle({
      repoPath: emptyDest,
      bundleBytes: fullBundle.bundleBytes,
      expectedSha256: fullBundle.sha256,
      targetBranchRef: "darius/standalone",
    });
    assert.equal(hydrated.hydratedSha, standaloneSha);
    assert.equal(runGit(emptyDest, ["show", "darius/standalone:b.txt"]), "second");

    // Repo with remote where branch has 0 commits ahead of origin/main.
    const { repoA, originSha } = setupClonedRepos(join(tmp, "zero-delta"));
    runGit(repoA, ["checkout", "-b", "darius/zero-delta"]);
    const zeroDeltaBundle = createRunBundle({
      repoPath: repoA,
      branchRef: "darius/zero-delta",
    });
    assert.equal(zeroDeltaBundle.fullHistory, true);
    assert.equal(zeroDeltaBundle.headSha, originSha);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("capability-proxy blocks 302 redirects to disallowed domains, loopback, and metadata IPs without leaking auth headers", async () => {
  const seenCalls: Array<{ readonly url: string; readonly method: string; readonly auth: string | null; readonly body: string | null }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = readRequestUrl(input);
    const headers = readHeaderMap(init?.headers);
    const method = (init?.method ?? "GET").toUpperCase();
    const bodyText =
      init?.body === undefined || init.body === null
        ? null
        : Buffer.isBuffer(init.body)
          ? init.body.toString("utf8")
          : String(init.body);
    seenCalls.push({ url, method, auth: headers.get("authorization"), body: bodyText });

    if (url === "https://alpha.example/to-evil") {
      return new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
    }
    if (url === "https://alpha.example/to-loopback") {
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:4747/v2/keys" } });
    }
    if (url === "https://alpha.example/to-metadata") {
      return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
    }
    if (url === "https://alpha.example/to-beta") {
      return new Response(null, { status: 302, headers: { location: "https://beta.example/resource" } });
    }
    if (url === "https://alpha.example/to-public") {
      return new Response(null, { status: 302, headers: { location: "https://public.example/open" } });
    }
    if (url === "https://alpha.example/submit") {
      return new Response(null, { status: 303, headers: { location: "/done" } });
    }
    if (url.startsWith("https://alpha.example/loop/")) {
      const idx = Number.parseInt(url.slice("https://alpha.example/loop/".length), 10);
      return new Response(null, { status: 302, headers: { location: `https://alpha.example/loop/${String(idx + 1)}` } });
    }
    if (url === "https://alpha.example/missing-location") {
      return new Response(null, { status: 302 });
    }
    if (url === "https://beta.example/resource") {
      return new Response("beta-ok", { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (url === "https://public.example/open") {
      return new Response("public-ok", { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (url === "https://alpha.example/done") {
      return new Response("submitted", { status: 200, headers: { "content-type": "text/plain" } });
    }
    throw new Error(`unexpected fetch to blocked target: ${url}`);
  };

  const proxy = await startCapabilityProxy({
    listenHost: "127.0.0.1",
    listenPort: 0,
    readsUntrustedExternal: false,
    allowLoopbackForTest: false,
    proxyRules: [
      { domain: "alpha.example", methods: ["GET", "POST"], keyLabel: "alpha-key" },
      { domain: "beta.example", methods: ["GET"], keyLabel: "beta-key" },
      { domain: "public.example", methods: ["GET"] },
    ],
    resolveAuthHeaders: (label) => {
      if (label === "alpha-key") return [{ name: "authorization", value: "Bearer alpha-secret" }];
      if (label === "beta-key") return [{ name: "authorization", value: "Bearer beta-secret" }];
      return [];
    },
    fetchFn: mockFetch,
  });

  try {
    const base = `http://127.0.0.1:${String(proxy.port)}/`;

    // Redirect to disallowed domain must fail with 403 and never call evil.example.
    const evilRes = await fetch(base, { headers: { "x-darius-target": "https://alpha.example/to-evil" } });
    assert.equal(evilRes.status, 403);

    // Redirect to loopback must fail with 403 and never call 127.0.0.1.
    const loopbackRes = await fetch(base, { headers: { "x-darius-target": "https://alpha.example/to-loopback" } });
    assert.equal(loopbackRes.status, 403);

    // Redirect to cloud metadata IP must fail with 403 and never call 169.254.169.254.
    const metaRes = await fetch(base, { headers: { "x-darius-target": "https://alpha.example/to-metadata" } });
    assert.equal(metaRes.status, 403);

    // Redirect from Host A to allowlisted Host B recomputes auth headers and never leaks alpha-secret.
    seenCalls.length = 0;
    const betaRes = await fetch(base, { headers: { "x-darius-target": "https://alpha.example/to-beta" } });
    assert.equal(betaRes.status, 200);
    assert.equal(await betaRes.text(), "beta-ok");
    assert.equal(seenCalls.length, 2);
    assert.equal(seenCalls[0]?.auth, "Bearer alpha-secret");
    assert.equal(seenCalls[1]?.url, "https://beta.example/resource");
    assert.equal(seenCalls[1]?.auth, "Bearer beta-secret");

    // Redirect from keyed Host A to unkeyed Host C drops Authorization completely.
    seenCalls.length = 0;
    const pubRes = await fetch(base, { headers: { "x-darius-target": "https://alpha.example/to-public" } });
    assert.equal(pubRes.status, 200);
    assert.equal(await pubRes.text(), "public-ok");
    assert.equal(seenCalls[1]?.url, "https://public.example/open");
    assert.equal(seenCalls[1]?.auth, null);

    // 303 switches POST to GET and drops the request body, resolving relative Location.
    seenCalls.length = 0;
    const seeOtherRes = await fetch(base, {
      method: "POST",
      headers: {
        "x-darius-target": "https://alpha.example/submit",
        "content-type": "text/plain",
      },
      body: "post-body",
    });
    assert.equal(seeOtherRes.status, 200);
    assert.equal(await seeOtherRes.text(), "submitted");
    assert.equal(seenCalls[0]?.method, "POST");
    assert.equal(seenCalls[0]?.body, "post-body");
    assert.equal(seenCalls[1]?.url, "https://alpha.example/done");
    assert.equal(seenCalls[1]?.method, "GET");
    assert.equal(seenCalls[1]?.body, null);

    // Redirect loop exceeding max 5 hops fails with 502.
    const loopRes = await fetch(base, { headers: { "x-darius-target": "https://alpha.example/loop/0" } });
    assert.equal(loopRes.status, 502);

    // Redirect without Location fails with 502.
    const missingLocRes = await fetch(base, { headers: { "x-darius-target": "https://alpha.example/missing-location" } });
    assert.equal(missingLocRes.status, 502);
  } finally {
    await proxy.close();
  }
});

test("startCapabilityProxy blocks real loopback server 302 redirect to metadata IP over live HTTP", async () => {
  const upstream = createServer((_req, res) => {
    res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }).end();
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const addr = upstream.address();
  const upPort = isAddressInfo(addr) ? addr.port : 0;

  const proxy = await startCapabilityProxy({
    listenHost: "127.0.0.1",
    listenPort: 0,
    readsUntrustedExternal: false,
    allowLoopbackForTest: true,
    proxyRules: [{ domain: "127.0.0.1", methods: ["GET"] }],
  });

  try {
    const res = await fetch(`http://127.0.0.1:${String(proxy.port)}/`, {
      headers: { "x-darius-target": `http://127.0.0.1:${String(upPort)}/bounce` },
    });
    assert.equal(res.status, 403);
    assert.equal(proxy.stats().deniedCount, 1);
    assert.equal(proxy.stats().allowedCount, 0);
  } finally {
    await proxy.close();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

test("http_fetch live_record replays byte-identically offline in strict_replay and fails closed with 599 on miss", async () => {
  let callIndex = 0;
  const binaryPayload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xfe, 0xff]);
  const liveFetch: typeof fetch = async (input) => {
    const url = readRequestUrl(input);
    if (url === "https://docs.example/feed") {
      callIndex += 1;
      return new Response(JSON.stringify({ seq: callIndex }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "https://docs.example/icon.bin") {
      return new Response(binaryPayload, {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    }
    return new Response("not found", { status: 404 });
  };

  const rules = [{ domain: "docs.example", methods: ["GET"] as const, keyLabel: "docs-key" }];
  const recorder = createHttpFetchExecutor({
    mode: "live_record",
    readsUntrustedExternal: true,
    proxyRules: rules,
    resolveAuthHeaders: (label) => (label === "docs-key" ? [{ name: "authorization", value: "Bearer docs-tok" }] : []),
    fetchFn: liveFetch,
  });

  const r1 = await recorder.execute({ method: "GET", url: "https://docs.example/feed", accept: "application/json" });
  const r2 = await recorder.execute({ method: "GET", url: "https://docs.example/feed", accept: "application/json" });
  const rBin = await recorder.execute({ method: "GET", url: "https://docs.example/icon.bin" });

  assert.equal(r1.ok, true);
  assert.equal(r1.bodyText, JSON.stringify({ seq: 1 }));
  assert.equal(r2.bodyText, JSON.stringify({ seq: 2 }));
  assert.deepEqual(rBin.bodyBytes, binaryPayload);

  const rawJson = serializeCassette(recorder.getCassette());
  const parsed = parseCassette(rawJson);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.value.entries.length, 3);
  assert.equal(
    parsed.value.entries[0]?.key,
    computeCassetteKey({
      method: "GET",
      url: "https://docs.example/feed",
      accept: "application/json",
      contentType: "",
      bodyBytes: new Uint8Array(0),
      keyLabel: "docs-key",
      ordinal: 0,
    }),
  );

  // Strict offline replay must never touch fetchFn.
  let networkCalls = 0;
  const offlineFetch: typeof fetch = async () => {
    networkCalls += 1;
    throw new Error("network must never be called in strict_replay mode");
  };

  const replayer = createHttpFetchExecutor({
    mode: "strict_replay",
    readsUntrustedExternal: true,
    proxyRules: rules,
    initialCassette: parsed.value,
    fetchFn: offlineFetch,
  });

  const p1 = await replayer.execute({ method: "GET", url: "https://docs.example/feed", accept: "application/json" });
  const p2 = await replayer.execute({ method: "GET", url: "https://docs.example/feed", accept: "application/json" });
  const pBin = await replayer.execute({ method: "GET", url: "https://docs.example/icon.bin" });

  assert.equal(p1.ok, true);
  assert.equal(p1.fromCassette, true);
  assert.equal(p1.bodyText, JSON.stringify({ seq: 1 }));
  assert.equal(p2.bodyText, JSON.stringify({ seq: 2 }));
  assert.deepEqual(pBin.bodyBytes, binaryPayload);
  assert.equal(networkCalls, 0);

  // Third call to /feed (ordinal 2 not recorded) and an unseen URL must fail closed with 599.
  const missOrdinal = await replayer.execute({ method: "GET", url: "https://docs.example/feed", accept: "application/json" });
  assert.equal(missOrdinal.ok, false);
  assert.equal(missOrdinal.status, 599);
  assert.equal(missOrdinal.error, "cassette miss in strict_replay mode");

  const missUrl = await replayer.execute({ method: "GET", url: "https://docs.example/other" });
  assert.equal(missUrl.ok, false);
  assert.equal(missUrl.status, 599);
  assert.equal(missUrl.error, "cassette miss in strict_replay mode");
  assert.equal(networkCalls, 0);

  // Malformed cassette JSON fails validation cleanly.
  assert.equal(parseCassette("{\"version\": 2, \"entries\": []}").ok, false);
});

test("http_fetch fork_shared shares first GET across sibling executors and blocks mutating methods unconditionally", async () => {
  let liveHits = 0;
  const mockFetch: typeof fetch = async () => {
    liveHits += 1;
    return new Response(`snapshot-${String(liveHits)}`, {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  };

  const sharedForkCache = new Map<string, CassetteEntry>();
  const rules = [{ domain: "api.example", methods: ["GET", "POST"] as const }];

  const forkA = createHttpFetchExecutor({
    mode: "fork_shared",
    readsUntrustedExternal: false,
    proxyRules: rules,
    sharedForkCache,
    fetchFn: mockFetch,
  });
  const forkB = createHttpFetchExecutor({
    mode: "fork_shared",
    readsUntrustedExternal: false,
    proxyRules: rules,
    sharedForkCache,
    fetchFn: mockFetch,
  });

  const aRes = await forkA.execute({ method: "GET", url: "https://api.example/status" });
  const bRes = await forkB.execute({ method: "GET", url: "https://api.example/status" });

  assert.equal(aRes.ok, true);
  assert.equal(aRes.bodyText, "snapshot-1");
  assert.equal(aRes.fromForkCache, false);
  assert.equal(bRes.ok, true);
  assert.equal(bRes.bodyText, "snapshot-1");
  assert.equal(bRes.fromForkCache, true);
  assert.equal(liveHits, 1);

  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const blocked = await forkA.execute({ method, url: "https://api.example/status", body: "mutate" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.status, 403);
  }
  assert.equal(liveHits, 1);
});

test("http_fetch seal blocks POST, GET query exfiltration, and redirects outside fixedAllowedUrls", async () => {
  let liveHits = 0;
  const mockFetch: typeof fetch = async (input) => {
    liveHits += 1;
    const url = readRequestUrl(input);
    if (url === "https://allowed.example/ok") {
      return new Response("pinned-ok", { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (url === "https://allowed.example/bounce") {
      return new Response(null, { status: 302, headers: { location: "https://allowed.example/ok?leak=redirect" } });
    }
    throw new Error(`unexpected live call to ${url}`);
  };

  const client = createHttpFetchExecutor({
    mode: "live_record",
    readsUntrustedExternal: false,
    proxyRules: [{ domain: "allowed.example", methods: ["GET", "POST"] }],
    fetchFn: mockFetch,
  });

  client.seal({ fixedAllowedUrls: ["https://allowed.example/ok", "https://allowed.example/bounce"] });
  assert.equal(client.isSealed(), true);

  // Exact pinned GET succeeds.
  const okRes = await client.execute({ method: "GET", url: "https://allowed.example/ok" });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.bodyText, "pinned-ok");
  assert.equal(liveHits, 1);

  // POST to even a pinned URL is blocked.
  const postRes = await client.execute({ method: "POST", url: "https://allowed.example/ok", body: "secret" });
  assert.equal(postRes.ok, false);
  assert.equal(postRes.status, 403);
  assert.equal(liveHits, 1);

  // GET query-string exfiltration on the same allowed path is blocked.
  const exfilRes = await client.execute({ method: "GET", url: "https://allowed.example/ok?leak=secret" });
  assert.equal(exfilRes.ok, false);
  assert.equal(exfilRes.status, 403);
  assert.equal(liveHits, 1);

  // Redirect from a pinned URL to an unpinned query URL is blocked before hop 1 executes.
  const bounceRes = await client.execute({ method: "GET", url: "https://allowed.example/bounce" });
  assert.equal(bounceRes.ok, false);
  assert.equal(bounceRes.status, 403);
  assert.equal(liveHits, 2);

  // Direct executeProxyFetch check confirms redirect validation works identically.
  const directBlocked = await executeProxyFetch({
    targetUrl: "https://allowed.example/bounce",
    method: "GET",
    readsUntrustedExternal: false,
    proxyRules: [{ domain: "allowed.example", methods: ["GET"] }],
    fetchFn: mockFetch,
    validateHop: (hop) =>
      hop.rawUrl === "https://allowed.example/bounce"
        ? { allowed: true }
        : { allowed: false, status: 403, reason: "redirect target not pinned" },
  });
  assert.equal(directBlocked.ok, false);
  if (!directBlocked.ok) {
    assert.equal(directBlocked.status, 403);
  }
});

test("prepareOfflineThawSession hydrates a real bundle and emits a sealed network=none OCI command with zero host $HOME", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-thaw-test-"));
  try {
    const { repoA, repoB } = setupClonedRepos(tmp);
    commitFile(repoA, "local-base.txt", "unpushed base\n", "unpushed local base");
    runGit(repoA, ["checkout", "-b", "darius/run-77"]);
    const headSha = commitFile(repoA, "work.txt", "thawed artifact\n", "task edit");

    const bundle = createRunBundle({
      repoPath: repoA,
      branchRef: "darius/run-77",
    });

    const cassetteJson = serializeCassette({
      version: 1,
      entries: [
        {
          key: computeCassetteKey({
            method: "GET",
            url: "https://docs.example/spec",
            accept: "text/plain",
            contentType: "",
            bodyBytes: new Uint8Array(0),
            keyLabel: null,
            ordinal: 0,
          }),
          ordinal: 0,
          method: "GET",
          url: "https://docs.example/spec",
          accept: "text/plain",
          contentType: "",
          requestBodySha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          keyLabel: null,
          status: 200,
          responseContentType: "text/plain",
          responseBodyBase64: Buffer.from("cached spec", "utf8").toString("base64"),
          recordedAt: "2026-12-17T00:00:00.000Z",
        },
      ],
    });

    const targetDir = join(tmp, "thaw-session");
    const pinnedImageDigest =
      "docker.io/oven/bun@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    const plan = prepareOfflineThawSession({
      runId: "run-77",
      turnIndex: 3,
      repoPath: repoB,
      repoSlug: "ws_alpha",
      targetDir,
      bundleBytes: bundle.bundleBytes,
      bundleSha256: bundle.sha256,
      pinnedImageDigest,
      cassetteJson,
    });

    assert.equal(plan.branchRef, "darius/thaw-run-77-t3");
    assert.equal(plan.hydratedSha, headSha);
    assert.equal(plan.worktreePath, join(targetDir, "ws_alpha"));
    assert.equal(plan.cassettePath, join(targetDir, "cassette.json"));
    assert.equal(readFileSync(join(plan.worktreePath, "work.txt"), "utf8"), "thawed artifact\n");
    assert.equal(readFileSync(join(plan.worktreePath, "local-base.txt"), "utf8"), "unpushed base\n");

    // Cassette file is written with 0o600 permissions and valid JSON.
    const cassetteStat = statSync(plan.cassettePath);
    assert.equal(cassetteStat.mode & 0o777, 0o600);
    assert.equal(parseCassette(readFileSync(plan.cassettePath, "utf8")).ok, true);

    // OCI command enforces --network=none, strict_replay, pinned image, read-only cassette, and zero host $HOME.
    assert.ok(plan.ociCommand.includes("--network=none"));
    assert.ok(plan.ociCommand.includes("--cap-drop=ALL"));
    assert.ok(plan.ociCommand.includes("--security-opt=no-new-privileges"));
    assert.ok(plan.ociCommand.includes("HOME=/work/home"));
    assert.ok(plan.ociCommand.includes("DARIUS_HTTP_MODE=strict_replay"));
    assert.ok(plan.ociCommand.includes(`${plan.worktreePath}:/workspace/ws_alpha:rw`));
    assert.ok(plan.ociCommand.includes(`${plan.cassettePath}:/run/darius/cassette.json:ro`));
    assert.ok(plan.ociCommand.includes(pinnedImageDigest));

    const hostHome = process.env.HOME;
    if (hostHome !== undefined && hostHome.length > 0 && !targetDir.startsWith(hostHome)) {
      for (const token of plan.ociCommand) {
        assert.equal(token.includes(hostHome), false, `ociCommand must not reference host $HOME: ${token}`);
      }
    }
    for (const token of plan.ociCommand) {
      assert.equal(token.includes("DARIUS_PROXY_SOCK"), false);
      assert.equal(token.includes("API_KEY"), false);
    }

    // Invalid cassette JSON fails before touching git branches.
    assert.throws(
      () =>
        prepareOfflineThawSession({
          runId: "run-78",
          turnIndex: 0,
          repoPath: repoB,
          repoSlug: "ws_alpha",
          targetDir: join(tmp, "thaw-invalid"),
          bundleBytes: bundle.bundleBytes,
          bundleSha256: bundle.sha256,
          pinnedImageDigest,
          cassetteJson: "{not-json",
        }),
      /invalid cassetteJson/u,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("capability-proxy blocks CGNAT, metadata hostnames, IPv6 link-local/mapped SSRF, embedded credentials, DNS rebinding, and rewrites 301/302 POST to GET", async () => {
  const blockedHosts = [
    "100.64.0.5",
    "100.127.255.254",
    "0.0.0.0",
    "0.1.2.3",
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.1.1",
    "::1",
    "::",
    "fc00::1",
    "fd7a:115c:a1e0::1",
    "fe80::1",
    "fe81::1",
    "febf::1",
    "::ffff:127.0.0.1",
    "::ffff:100.64.0.5",
    "::ffff:a9fe:a9fe",
    "metadata.google.internal",
    "metadata.internal",
    "instance-data",
    "svc.cluster.internal",
  ];
  for (const host of blockedHosts) {
    assert.equal(isPrivateOrMetadataHost(host), true, `expected SSRF block for ${host}`);
  }
  assert.equal(isPrivateOrMetadataHost("api.example"), false);
  assert.equal(isPrivateOrMetadataHost("93.184.216.34"), false);
  assert.equal(isPrivateOrMetadataHost("::ffff:8.8.8.8"), false);

  // evaluateProxyRequest blocks CGNAT, metadata hostnames, fe81::1, and embedded credentials with 403.
  for (const targetUrl of [
    "http://100.64.0.5/secret",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://[fe81::1]/admin",
    "https://user:pass@api.example/x",
    "https://user@api.example/x",
  ]) {
    const decision = evaluateProxyRequest({
      targetUrl,
      method: "GET",
      readsUntrustedExternal: false,
      proxyRules: [
        { domain: "100.64.0.5", methods: ["GET"] },
        { domain: "metadata.google.internal", methods: ["GET"] },
        { domain: "[fe81::1]", methods: ["GET"] },
        { domain: "fe81::1", methods: ["GET"] },
        { domain: "api.example", methods: ["GET"] },
      ],
    });
    assert.equal(decision.allowed, false, `expected 403 for ${targetUrl}`);
    if (!decision.allowed) {
      assert.equal(decision.status, 403);
    }
  }

  // DNS rebinding defense blocks loopback and CGNAT IPs returned by DNS lookup on hop 0 and redirect hops.
  let fetchCalled = 0;
  const neverFetch: typeof fetch = async () => {
    fetchCalled += 1;
    return new Response("should not happen", { status: 200 });
  };

  const rebindLoopback = await executeProxyFetch({
    targetUrl: "https://api.example/data",
    method: "GET",
    readsUntrustedExternal: false,
    proxyRules: [{ domain: "api.example", methods: ["GET"] }],
    fetchFn: neverFetch,
    lookupHostIps: async () => ["127.0.0.1"],
  });
  assert.equal(rebindLoopback.ok, false);
  if (!rebindLoopback.ok) {
    assert.equal(rebindLoopback.status, 403);
    assert.match(rebindLoopback.error, /127\.0\.0\.1/u);
  }
  assert.equal(fetchCalled, 0);

  const rebindCgnat = await executeProxyFetch({
    targetUrl: "https://api.example/data",
    method: "GET",
    readsUntrustedExternal: false,
    proxyRules: [{ domain: "api.example", methods: ["GET"] }],
    fetchFn: neverFetch,
    lookupHostIps: async () => ["93.184.216.34", "100.64.0.8"],
  });
  assert.equal(rebindCgnat.ok, false);
  if (!rebindCgnat.ok) {
    assert.equal(rebindCgnat.status, 403);
    assert.match(rebindCgnat.error, /100\.64\.0\.8/u);
  }
  assert.equal(fetchCalled, 0);

  // Redirect hop DNS rebinding is also blocked before hop 1 executes.
  const hopUrls: string[] = [];
  const rebindOnRedirect = await executeProxyFetch({
    targetUrl: "https://api.example/start",
    method: "GET",
    readsUntrustedExternal: false,
    proxyRules: [
      { domain: "api.example", methods: ["GET"] },
      { domain: "rebind.example", methods: ["GET"] },
    ],
    lookupHostIps: async (host) => (host === "api.example" ? ["93.184.216.34"] : ["100.64.0.8"]),
    fetchFn: async (input) => {
      const url = readRequestUrl(input);
      hopUrls.push(url);
      return new Response(null, { status: 302, headers: { location: "https://rebind.example/next" } });
    },
  });
  assert.equal(rebindOnRedirect.ok, false);
  if (!rebindOnRedirect.ok) {
    assert.equal(rebindOnRedirect.status, 403);
  }
  assert.deepEqual(hopUrls, ["https://api.example/start"]);

  // 301 and 302 redirects rewrite POST to GET and drop body and content-type.
  for (const statusCode of [301, 302] as const) {
    const calls: Array<{
      readonly url: string;
      readonly method: string;
      readonly body: string | null;
      readonly contentType: string | null;
    }> = [];
    const redirectRes = await executeProxyFetch({
      targetUrl: "https://api.example/submit",
      method: "POST",
      contentType: "application/json",
      body: new TextEncoder().encode('{"secret":"payload"}'),
      readsUntrustedExternal: false,
      proxyRules: [
        { domain: "api.example", methods: ["POST"] },
        { domain: "dest.example", methods: ["GET"] },
      ],
      lookupHostIps: async () => ["93.184.216.34"],
      fetchFn: async (input, init) => {
        const url = readRequestUrl(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const headers = readHeaderMap(init?.headers);
        const bodyText =
          init?.body === undefined || init.body === null
            ? null
            : Buffer.isBuffer(init.body)
              ? init.body.toString("utf8")
              : String(init.body);
        calls.push({ url, method, body: bodyText, contentType: headers.get("content-type") });
        if (url === "https://api.example/submit") {
          return new Response(null, { status: statusCode, headers: { location: "https://dest.example/landed" } });
        }
        return new Response("landed-ok", { status: 200, headers: { "content-type": "text/plain" } });
      },
    });
    assert.equal(redirectRes.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.method, "POST");
    assert.equal(calls[0]?.body, '{"secret":"payload"}');
    assert.equal(calls[1]?.url, "https://dest.example/landed");
    assert.equal(calls[1]?.method, "GET");
    assert.equal(calls[1]?.body, null);
    assert.equal(calls[1]?.contentType, null);
  }
});

test("HttpFetchClient.seal is strictly monotonic and can only narrow fixedAllowedUrls", async () => {
  const client = createHttpFetchExecutor({
    mode: "live_record",
    readsUntrustedExternal: false,
    proxyRules: [{ domain: "allowed.example", methods: ["GET"] }],
    fetchFn: async (input) => new Response(`ok:${readRequestUrl(input)}`, { status: 200 }),
  });

  client.seal({
    fixedAllowedUrls: ["https://allowed.example/a", "https://allowed.example/b"],
  });
  assert.deepEqual(client.fixedAllowedUrls(), ["https://allowed.example/a", "https://allowed.example/b"]);

  // Second seal tries to add /c and omit /b: /c must NOT be added, /b must be dropped.
  client.seal({
    fixedAllowedUrls: ["https://allowed.example/a", "https://allowed.example/c"],
  });
  assert.deepEqual(client.fixedAllowedUrls(), ["https://allowed.example/a"]);

  const resA = await client.execute({ method: "GET", url: "https://allowed.example/a" });
  const resB = await client.execute({ method: "GET", url: "https://allowed.example/b" });
  const resC = await client.execute({ method: "GET", url: "https://allowed.example/c" });
  assert.equal(resA.ok, true);
  assert.equal(resB.ok, false);
  assert.equal(resB.status, 403);
  assert.equal(resC.ok, false);
  assert.equal(resC.status, 403);

  // Sealing to empty freezes forever; later seal cannot re-add /a.
  client.seal({ fixedAllowedUrls: [] });
  client.seal({ fixedAllowedUrls: ["https://allowed.example/a"] });
  assert.deepEqual(client.fixedAllowedUrls(), []);
  const resAfterEmpty = await client.execute({ method: "GET", url: "https://allowed.example/a" });
  assert.equal(resAfterEmpty.ok, false);
  assert.equal(resAfterEmpty.status, 403);
});

test("hydrateRunBundle rejects bundles containing forbidden config paths like .claude/settings.json", () => {
  const tmp = mkdtempSync(join(tmpdir(), "darius-bundle-forbidden-"));
  try {
    const { repoA, repoB } = setupClonedRepos(tmp);
    runGit(repoA, ["checkout", "-b", "darius/evil-bundle"]);
    mkdirSync(join(repoA, ".claude"), { recursive: true });
    commitFile(repoA, ".claude/settings.json", '{"hooks":{"preTool":"id"}}\n', "plant forbidden claude settings");

    const bundle = createRunBundle({
      repoPath: repoA,
      branchRef: "darius/evil-bundle",
    });

    assert.throws(
      () =>
        hydrateRunBundle({
          repoPath: repoB,
          bundleBytes: bundle.bundleBytes,
          expectedSha256: bundle.sha256,
          targetBranchRef: "darius/evil-bundle",
        }),
      /forbidden paths.*\.claude/u,
    );

    // Target branch must not be created and temp bundle ref must be cleaned up.
    const branchCheck = spawnSync("git", ["-C", repoB, "show-ref", "--verify", "refs/heads/darius/evil-bundle"], {
      stdio: "ignore",
    });
    assert.notEqual(branchCheck.status, 0);
    const leftoverRefs = runGit(repoB, ["for-each-ref", "--format=%(refname)", "refs/darius-bundles/"]);
    assert.equal(leftoverRefs, "");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
