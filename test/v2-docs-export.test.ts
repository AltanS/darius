import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildDocsReferenceBundle, PUBLIC_DOC_MANIFEST, writeDocsReferenceBundle } from "../scripts/export_docs_ref.ts";
import { CONSOLE_SLASH_COMMANDS } from "../src/v2/contracts/console.ts";
import { DARIUS_V2_ENV_SPECS } from "../src/v2/contracts/env-spec.ts";
import { EVENT_KINDS } from "../src/v2/contracts/events.ts";
import { DARIUS_MCP_EVENT_CATALOG } from "../src/v2/contracts/mcp-events.ts";
import { DARIUS_MCP_TOOLS, HUMAN_ONLY_ACTIONS } from "../src/v2/mcp/catalog.ts";

const ROOT = join(import.meta.dirname, "..");

test("export_docs_ref.ts generates schemaVersion 1 JSON covering CLI, console, MCP, env, and data model", () => {
  const outDir = mkdtempSync(join(tmpdir(), "darius-docs-ref-"));
  try {
    const bundle = writeDocsReferenceBundle(outDir);
    for (const file of ["manifest.json", "cli.json", "console.json", "mcp.json", "env.json", "data-model.json"]) {
      assert.equal(existsSync(join(outDir, file)), true, `missing ${file}`);
    }

    // Every doc listed in PUBLIC_DOC_MANIFEST must exist on disk.
    for (const doc of PUBLIC_DOC_MANIFEST) {
      assert.equal(existsSync(join(ROOT, doc.path)), true, `missing public doc ${doc.path}`);
    }

    assert.equal(bundle.cli.schemaVersion, 1);
    assert.equal(bundle.cli.kind, "cli");
    assert.ok(bundle.cli.items.length >= 40);

    assert.equal(bundle.console.schemaVersion, 1);
    assert.equal(bundle.console.items.length, CONSOLE_SLASH_COMMANDS.length);

    assert.equal(bundle.mcp.schemaVersion, 1);
    assert.equal(bundle.mcp.kind, "mcp");
    assert.equal(bundle.mcp.items.filter((i) => i.category === "tool").length, DARIUS_MCP_TOOLS.length);
    assert.equal(bundle.mcp.items.filter((i) => i.category === "event").length, DARIUS_MCP_EVENT_CATALOG.length);
    assert.equal(bundle.mcp.items.filter((i) => i.category === "human_only").length, HUMAN_ONLY_ACTIONS.size);

    assert.equal(bundle.env.schemaVersion, 1);
    assert.equal(bundle.env.kind, "env");
    assert.equal(bundle.env.items.length, DARIUS_V2_ENV_SPECS.length);

    assert.equal(bundle.dataModel.schemaVersion, 1);
    assert.equal(bundle.dataModel.kind, "model");
    assert.equal(bundle.dataModel.items.filter((i) => i.group === "duckdb-views").length, 5);
    const eventKindsItem = bundle.dataModel.items.find((i) => i.group === "event-kinds");
    assert.equal(eventKindsItem?.fields.length, EVENT_KINDS.size);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("DARIUS_V2_ENV_SPECS stays synchronized with Control Plane and Worker runtime env parsers", () => {
  const names = new Set(DARIUS_V2_ENV_SPECS.map((s) => s.name));
  assert.equal(names.size, DARIUS_V2_ENV_SPECS.length, "duplicate env var name in DARIUS_V2_ENV_SPECS");

  const mainSrc = readFileSync(join(ROOT, "src/v2/main.ts"), "utf8");
  const workerSrc = readFileSync(join(ROOT, "src/v2/worker/main.ts"), "utf8");
  const reposSrc = readFileSync(join(ROOT, "src/v2/worker/repos.ts"), "utf8");

  for (const src of [mainSrc, workerSrc, reposSrc]) {
    for (const match of src.matchAll(/\benv\.([A-Z][A-Z0-9_]+)\b/gu)) {
      const envName = match[1] ?? "";
      if (envName === "DARIUS_WORKER_EXIT_AFTER_WELCOME") continue;
      assert.ok(names.has(envName), `env var ${envName} parsed in code is missing from DARIUS_V2_ENV_SPECS`);
    }
  }

  // Bundle builder must remain side-effect-free on repeat calls.
  const b = buildDocsReferenceBundle();
  assert.equal(b.manifest.schemaVersion, 1);
});
