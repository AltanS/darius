/**
 * The vendored copy of Collie's durable agent SDK (0.149.0, docs/collie.md): `vendor/collie-durable-sdk/` holds
 * the published `dist` of `@colliepwa/durable-sdk` 0.3.0 that the root, `./bun`, `./node` and `./core` entries
 * need, with its LICENSE, a VERSION file, an INTEGRITY file and a checksum manifest. `scripts/vendor-collie-sdk.sh
 * <version> [<integrity>]` rewrites them. This file checks that the folder is what the manifest says, that it is the version darius
 * was written for, that the entries that need optional peers are left out, and that only src/collie/ imports it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const FOLDER = join(ROOT, "vendor", "collie-durable-sdk");

/** The version darius is written for. Change it only with a reviewed re-vendor and the tests that go with it. */
const EXPECTED_VERSION = "0.3.0";
/** The sha512 of the 0.3.0 tarball, checked by the script against the registry and against this pinned value. */
const EXPECTED_INTEGRITY = "sha512-eDZnt+zvYUUZoq0fbFqfCAudxgDFwOxR6WmGIjw3Qg5mrLLapbVndm6Ac6IOhNRNk9XAMEhBAwTQNnqhEW9fGQ==";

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

test("vendor: INTEGRITY holds the pinned sha512 of the tarball, and the manifest covers it with VERSION", () => {
  const integrity = readFileSync(join(FOLDER, "INTEGRITY"), "utf8");
  assert.equal(integrity, `${EXPECTED_INTEGRITY}\n`);
  assert.match(integrity.trim(), /^sha512-[A-Za-z0-9+/]{86}==$/u);
  const rows = manifest();
  assert.ok(rows.has("INTEGRITY") && rows.has("VERSION"), "the manifest lists INTEGRITY and VERSION, so a change of either fails the next test");
  // The caller rule of 0.3.0 is in the vendored files: the entry that exports it and its own module.
  assert.ok(rows.has(join("dist", "caller.js")) && rows.has(join("dist", "caller.d.ts")));
});

test("vendor: the script checks a pinned integrity besides the registry's, and refuses a malformed one before any download", () => {
  const script = readFileSync(join(ROOT, "scripts", "vendor-collie-sdk.sh"), "utf8");
  assert.match(script, /\[ "\$pinned" != "\$actual" \]/u, "the pinned value is compared with the tarball's sha512");
  assert.match(script, /printf '%s\\n' "\$actual" >"\$stage\/INTEGRITY"/u);
  assert.doesNotMatch(script, /MIN_RELEASE_AGE/u, "no npm age override lives in the script");
  const refused = spawnSync("bash", [join(ROOT, "scripts", "vendor-collie-sdk.sh"), "0.3.0", "sha512-not-a-hash"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "" } });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /is not a sha512 integrity string/u);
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

/** A fake package in a tarball, built with tar, and its sha512 integrity. */
interface Fake {
  tarball: string;
  integrity: string;
}

function fakeTarball(dir: string, files: Record<string, string>): Fake {
  const root = join(dir, "pkg");
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, "package", name, ".."), { recursive: true });
    writeFileSync(join(root, "package", name), text);
  }
  const tarball = join(dir, "fake.tgz");
  const packed = spawnSync("tar", ["-czf", tarball, "-C", root, "package"], { encoding: "utf8" });
  assert.equal(packed.status, 0, packed.stderr);
  return { tarball, integrity: `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}` };
}

test("vendor: a package whose imports leave dist is refused, and the old folder stays as it was", () => {
  const dir = mkdtempSync(join(tmpdir(), "darius-vendor-"));
  try {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    copyFileSync(join(ROOT, "scripts", "vendor-collie-sdk.sh"), join(dir, "scripts", "vendor-collie-sdk.sh"));
    const old = join(dir, "vendor", "collie-durable-sdk");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "VERSION"), "0.0.1\n");
    const entry = 'export * from "../../evil.js";\n';
    const { tarball, integrity } = fakeTarball(dir, {
      "package.json": JSON.stringify({ name: "@colliepwa/durable-sdk", version: "9.9.9" }),
      LICENSE: "MIT License\n",
      "dist/index.js": entry,
      "dist/index.d.ts": "",
      "dist/bun/index.js": "",
      "dist/bun/index.d.ts": "",
      "dist/node/index.js": "",
      "dist/node/index.d.ts": "",
      "dist/core/index.js": "",
      "dist/core/index.d.ts": "",
      "evil.js": "",
      "evil.d.ts": "",
    });
    const ran = spawnSync("bash", [join(dir, "scripts", "vendor-collie-sdk.sh"), "9.9.9", integrity], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", DARIUS_VENDOR_TARBALL: tarball } });
    assert.notEqual(ran.status, 0, ran.stdout);
    assert.match(ran.stderr, /a path outside dist/u);
    assert.equal(readFileSync(join(old, "VERSION"), "utf8"), "0.0.1\n", "the old folder is untouched");
    assert.deepEqual(readdirSync(join(dir, "vendor")), ["collie-durable-sdk"], "no staging folder is left behind");
    // A local tarball needs the expected integrity: the registry is not asked then.
    const unpinned = spawnSync("bash", [join(dir, "scripts", "vendor-collie-sdk.sh"), "9.9.9"], { encoding: "utf8", env: { PATH: process.env.PATH ?? "", DARIUS_VENDOR_TARBALL: tarball } });
    assert.equal(unpinned.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
