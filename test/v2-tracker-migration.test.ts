import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { MemoryControlPlaneStore } from "../src/v2/control-plane/store.ts";
import {
  exportTrackerSnapshotMarkdown,
  importTrackerTree,
  unquoteYamlScalar,
  verifyTrackerMigrationParity,
} from "../src/v2/tracker/migrate-from-tree.ts";

function buildFixtureTree(rootDir: string): void {
  const m2Dir = join(rootDir, "M2-djinn-core");
  const archiveDir = join(rootDir, "archive");
  const worklogDir = join(rootDir, "worklog");
  mkdirSync(m2Dir, { recursive: true });
  mkdirSync(archiveDir, { recursive: true });
  mkdirSync(worklogDir, { recursive: true });

  writeFileSync(
    join(m2Dir, "00-README.md"),
    `---
name: Djinn Core Platform
slug: djinn-core
started: 2026-12-10
target: 2026-12-20
owner: operator@example.internal
---

# Djinn Core Platform

## Goal

Build durable Djinns with **zero** secret exposure and clean [git handoff](https://example.internal/git) across workspaces.
`,
    "utf8",
  );

  writeFileSync(
    join(m2Dir, "01-schema.md"),
    `---
updated: 2026-12-12
depends_on:
  - M1-bootstrap/01-init.md
---

# Core Schema

## Verification Checklist

### Implementation

- [x] Schema validates cleanly
  - Command: \`bun run test -- test/schema.test.ts\`
  - Expected: \`exit 0\`
  - Verified: 2026-12-12T10:00:00Z
- [ ] Strict check passes
  - Command: \`bun run typecheck\`
  - Expected: \`exit 0\`
`,
    "utf8",
  );

  writeFileSync(
    join(m2Dir, "02-engine.md"),
    `---
updated: 2026-12-13
depends_on:
  - M2-djinn-core/01-schema.md
---

# Djinn Engine

## Verification Checklist

### Implementation

- [x] Engine passes tests
  - Command: \`bun run test -- test/engine.test.ts\`
  - Expected: \`exit 0\`
`,
    "utf8",
  );

  writeFileSync(
    join(archiveDir, "M1-bootstrap.md"),
    `---
name: Initial Bootstrap
slug: bootstrap
started: 2026-12-01
completed: 2026-12-05
archived: 2026-12-06
owner: operator@example.internal
goal: Prepare the initial repository layout and CI baseline for all future milestones.
---

# Archive: Initial Bootstrap (M1-bootstrap)

## Goal

Prepare the initial repository layout and CI baseline for all future milestones.
`,
    "utf8",
  );

  writeFileSync(
    join(worklogDir, "00-INDEX.md"),
    "# Worklog Index\n",
    "utf8",
  );

  writeFileSync(
    join(worklogDir, "M1-bootstrap.md"),
    `# M1-bootstrap Worklog

## Anchors

- Verified CI matrix on Linux.
`,
    "utf8",
  );
}

test("importTrackerTree is lossless, idempotent, preserves plain summaries, and passes parity check", () => {
  const treeDir = mkdtempSync(join(tmpdir(), "darius-v2-tracker-"));
  try {
    buildFixtureTree(treeDir);
    const store = new MemoryControlPlaneStore();
    store.upsertWorkspace({
      id: "ws_main",
      slug: "darius",
      displayName: "Darius",
      defaultIsolation: "container",
      iconKind: "emoji",
      iconValue: "D",
      dailySpendCap: 25,
      createdAt: "2026-12-01T00:00:00Z",
    });

    const first = importTrackerTree(store, { treeDir, workspaceId: "ws_main" });
    assert.equal(first.activeMilestones, 1);
    assert.equal(first.archivedMilestones, 1);
    assert.equal(first.specs, 2);
    assert.equal(first.specChecks, 3);
    assert.equal(first.worklogThreads, 1);
    assert.equal(first.worklogEntries, 1);

    const parity1 = verifyTrackerMigrationParity(treeDir, store, "ws_main");
    assert.equal(parity1.ok, true, parity1.mismatches.join("; "));

    // Verify plain summary stripped markdown links and bold markers.
    const activeMs = store.getMilestone("ws_main", "M2-djinn-core");
    assert.ok(activeMs !== null);
    assert.equal(activeMs.status, "in_progress");
    assert.equal(
      activeMs.summary,
      "Build durable Djinns with zero secret exposure and clean git handoff across workspaces.",
    );

    const specs = store.listSpecs(activeMs.id);
    assert.equal(specs.length, 2);
    assert.deepEqual(specs[0]?.dependsOn, ["M1-bootstrap/01-init.md"]);
    assert.equal(specs[0]?.status, "in_progress");
    assert.equal(specs[1]?.status, "complete");

    const checks = store.listSpecChecks(specs[0]?.id ?? "");
    assert.equal(checks.length, 2);
    assert.equal(checks[0]?.status, "verified");
    assert.equal(checks[0]?.command, "bun run test -- test/schema.test.ts");
    assert.equal(checks[1]?.status, "pending");

    // Re-importing the exact same tree must be 100% idempotent.
    const second = importTrackerTree(store, { treeDir, workspaceId: "ws_main" });
    assert.deepEqual(second, first);
    const parity2 = verifyTrackerMigrationParity(treeDir, store, "ws_main");
    assert.equal(parity2.ok, true);
    assert.equal(store.listMilestones("ws_main").length, 2);
    assert.equal(store.listWorklogThreads("ws_main").length, 1);

    // Markdown snapshot captures both active and archived milestones plus worklogs.
    const snapshot = exportTrackerSnapshotMarkdown(store, "ws_main");
    assert.ok(snapshot.includes("M1-bootstrap: Initial Bootstrap"));
    assert.ok(snapshot.includes("M2-djinn-core: Djinn Core Platform"));
    assert.ok(snapshot.includes("1/2 verified"));
    assert.ok(snapshot.includes("M1-bootstrap Worklog"));
  } finally {
    rmSync(treeDir, { recursive: true, force: true });
  }
});

test("acquireSpecClaim enforces exclusive TTL lock and allows takeover after expiry or release", () => {
  const store = new MemoryControlPlaneStore();
  const first = store.acquireSpecClaim({
    specId: "sp:ms_1:01-schema",
    holderId: "djinn_a",
    ttlSeconds: 300,
    nowIso: "2026-12-14T10:00:00Z",
  });
  assert.equal(first.acquired, true);

  // Another holder is rejected while the claim is active.
  const conflict = store.acquireSpecClaim({
    specId: "sp:ms_1:01-schema",
    holderId: "djinn_b",
    ttlSeconds: 300,
    nowIso: "2026-12-14T10:04:59Z",
  });
  assert.equal(conflict.acquired, false);
  if (!conflict.acquired) {
    assert.equal(conflict.existing.holderId, "djinn_a");
  }

  // Same holder can renew its lease.
  const renewed = store.acquireSpecClaim({
    specId: "sp:ms_1:01-schema",
    holderId: "djinn_a",
    ttlSeconds: 300,
    nowIso: "2026-12-14T10:02:00Z",
  });
  assert.equal(renewed.acquired, true);

  // After expiresAt <= now, another holder takes over cleanly.
  const takeover = store.acquireSpecClaim({
    specId: "sp:ms_1:01-schema",
    holderId: "djinn_b",
    ttlSeconds: 120,
    nowIso: "2026-12-14T10:07:00Z",
  });
  assert.equal(takeover.acquired, true);
  if (takeover.acquired) {
    assert.equal(takeover.claim.holderId, "djinn_b");
  }

  // Release only works for current holder when holderId is specified.
  assert.equal(store.releaseSpecClaim("sp:ms_1:01-schema", "djinn_a"), false);
  assert.equal(store.releaseSpecClaim("sp:ms_1:01-schema", "djinn_b"), true);
  assert.equal(store.getSpecClaim("sp:ms_1:01-schema", "2026-12-14T10:07:30Z"), null);
});

test("unquoteYamlScalar and importTrackerTree strip YAML quotes while preserving literal heading quotes", () => {
  assert.equal(unquoteYamlScalar("'Simple: title'"), "Simple: title");
  assert.equal(unquoteYamlScalar("'The token''s body: part 2'"), "The token's body: part 2");
  assert.equal(unquoteYamlScalar('"Double: quoted \\"value\\" \\\\ path"'), 'Double: quoted "value" \\ path');
  assert.equal(unquoteYamlScalar('""'), "");
  assert.equal(unquoteYamlScalar("''"), "");
  // Literal headings that begin and end with quotes around distinct phrases are not valid YAML scalars.
  assert.equal(
    unquoteYamlScalar('"Cannot tell": the screen now, "It arrived", "Send again"'),
    '"Cannot tell": the screen now, "It arrived", "Send again"',
  );
  assert.equal(
    unquoteYamlScalar("'First' and 'Second'"),
    "'First' and 'Second'",
  );

  const treeDir = mkdtempSync(join(tmpdir(), "darius-v2-tracker-yaml-"));
  try {
    const m3Dir = join(treeDir, "M3-quoted-fields");
    const archiveDir = join(treeDir, "archive");
    mkdirSync(m3Dir, { recursive: true });
    mkdirSync(archiveDir, { recursive: true });

    writeFileSync(
      join(m3Dir, "00-README.md"),
      `---
name: 'A durable agent: the token''s body'
owner: "operator"
target: ""
---

# A durable agent: the token's body

## Goal

Ensure YAML quotes never leak into imported titles.
`,
      "utf8",
    );

    writeFileSync(
      join(m3Dir, "01-quoted-deps.md"),
      `---
updated: 2026-12-23
depends_on:
  - '00'
  - "02"
---

# "Cannot tell": the screen now, "It arrived", "Send again"

## Verification Checklist

- [ ] Works cleanly
`,
      "utf8",
    );

    writeFileSync(
      join(archiveDir, "M1-double-quoted.md"),
      `---
name: "Steer or queue: mid-turn sends"
owner: 'maintainer'
goal: 'Archived goal: keep it clean'
---

# Steer or queue: mid-turn sends
`,
      "utf8",
    );

    const store = new MemoryControlPlaneStore();
    importTrackerTree(store, { treeDir, workspaceId: "ws_yaml" });

    const activeMs = store.getMilestone("ws_yaml", "M3-quoted-fields");
    assert.ok(activeMs !== null);
    assert.equal(activeMs.title, "A durable agent: the token's body");
    assert.equal(activeMs.owner, "operator");
    assert.equal(activeMs.targetDate, null);

    const specs = store.listSpecs(activeMs.id);
    assert.equal(specs.length, 1);
    assert.equal(specs[0]?.title, '"Cannot tell": the screen now, "It arrived", "Send again"');
    assert.deepEqual(specs[0]?.dependsOn, ["00", "02"]);

    const archivedMs = store.getMilestone("ws_yaml", "M1-double-quoted");
    assert.ok(archivedMs !== null);
    assert.equal(archivedMs.title, "Steer or queue: mid-turn sends");
    assert.equal(archivedMs.owner, "maintainer");
    assert.equal(archivedMs.summary, "Archived goal: keep it clean");
  } finally {
    rmSync(treeDir, { recursive: true, force: true });
  }
});
