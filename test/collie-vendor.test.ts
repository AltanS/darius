/**
 * The vendored copy of Collie's durable agent SDK (0.149.0, docs/collie.md): `vendor/collie-durable-sdk/` holds
 * the published `dist` of `@colliepwa/durable-sdk` 0.2.0 that the root, `./bun`, `./node` and `./core` entries
 * need, with its LICENSE, a VERSION file and a checksum manifest. `scripts/vendor-collie-sdk.sh <version>`
 * rewrites all three. This file checks that the folder is what the manifest says, that it is the version darius
 * was written for, that the entries that need optional peers are left out, and that only src/collie/ imports it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const FOLDER = join(ROOT, "vendor", "collie-durable-sdk");

/** The version darius is written for. Change it only with a reviewed re-vendor and the tests that go with it. */
const EXPECTED_VERSION = "0.2.0";

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesIn(join(dir, entry.name)) : [relative(FOLDER, join(dir, entry.name))]));
}

function manifest(): Map<string, string> {
  const rows = readFileSync(join(FOLDER, "MANIFEST.sha256"), "utf8").trim().split("\n");
  return new Map(rows.map((row): [string, string] => {
    const match = /^([0-9a-f]{64}) {2}(\S.*)$/u.exec(row);
    assert.ok(match?.[1] !== undefined && match[2] !== undefined, `a manifest row: ${row}`);
    return [match[2], match[1]];
  }));
}

test("vendor: VERSION is the version darius was written for", () => {
  assert.equal(readFileSync(join(FOLDER, "VERSION"), "utf8").trim(), EXPECTED_VERSION);
});

test("vendor: every file matches the manifest, and no file is missing from it or from the folder", () => {
  const rows = manifest();
  const files = filesIn(FOLDER).filter((file) => file !== "MANIFEST.sha256");
  assert.deepEqual([...rows.keys()].toSorted(), files.toSorted(), "the manifest lists exactly the files in the folder");
  for (const [file, sum] of rows) {
    assert.equal(createHash("sha256").update(readFileSync(join(FOLDER, file))).digest("hex"), sum, `${file} changed since it was vendored`);
  }
});

test("vendor: the MIT license is there, and the entries that need optional peers are not", () => {
  assert.match(readFileSync(join(FOLDER, "LICENSE"), "utf8"), /MIT License/u);
  assert.equal(existsSync(join(FOLDER, "dist", "pi")), false);
  assert.equal(existsSync(join(FOLDER, "dist", "durable-harness")), false);
  for (const entry of ["index", "bun/index", "node/index", "core/index"]) {
    assert.ok(existsSync(join(FOLDER, "dist", `${entry}.js`)) && existsSync(join(FOLDER, "dist", `${entry}.d.ts`)), entry);
  }
  // Import lines only: a comment may say "No Pi Durable import here".
  const imports = filesIn(FOLDER)
    .filter((file) => file.endsWith(".js"))
    .flatMap((file) => [...readFileSync(join(FOLDER, file), "utf8").matchAll(/^(?:import|export)\b[^\n]*?from\s+["']([^"']+)["']/gmu)].map((match) => match[1] ?? ""));
  assert.ok(imports.length > 10);
  assert.deepEqual(imports.filter((specifier) => /pi-durable|durable-harness|@earendil-works|@workflow|\/pi\/|\/durable-harness\//u.test(specifier)), [], "no import of an optional peer or of a left-out entry");
});

test("vendor: the vendored SDK reports its own version, and the script that refreshes it exists", async () => {
  const { SDK_VERSION, WIRE_VERSION } = await import("../src/collie/sdk.ts");
  assert.equal(SDK_VERSION, EXPECTED_VERSION);
  assert.equal(WIRE_VERSION, 1);
  assert.ok(statSync(join(ROOT, "scripts", "vendor-collie-sdk.sh")).mode & 0o111, "the script is executable");
});

test("vendor: only src/collie/ imports the vendored SDK, and only through src/collie/sdk.ts", () => {
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "legacy" && entry.name !== "node_modules") walk(path);
        continue;
      }
      if (!/\.(ts|tsx)$/u.test(entry.name)) continue;
      const relativePath = relative(ROOT, path);
      if (!readFileSync(path, "utf8").includes("collie-durable-sdk")) continue;
      if (relativePath !== join("src", "collie", "sdk.ts")) offenders.push(relativePath);
    }
  };
  walk(join(ROOT, "src"));
  assert.deepEqual(offenders, [], "nothing but src/collie/sdk.ts names the vendored folder in src/");
});
