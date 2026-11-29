#!/usr/bin/env bash
# scripts/vendor-collie-sdk.sh <version>: refresh vendor/collie-durable-sdk/ from the npm package
# @colliepwa/durable-sdk (docs/collie.md, docs/concept.md decision 34).
#
# darius has no runtime dependency and no install step, so it ships a copy of the SDK's published
# `dist`. Only the files that the root, ./bun, ./node and ./core entries import are copied, each with
# its .d.ts, plus the LICENSE. The ./pi and ./durable-harness entries need optional peer packages
# and stay out. Nothing else in the repo imports this folder but src/collie/.
#
# The script runs `npm pack`, checks the tarball against `npm view ... dist.integrity`, writes
# VERSION and MANIFEST.sha256 (sha256sum format, paths relative to the folder), and replaces the
# folder. test/collie-vendor.test.ts checks the folder against the manifest. It needs node, npm,
# openssl, sha256sum and tar. Review the diff, then bump VERSION in the test.
set -euo pipefail

package="@colliepwa/durable-sdk"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="$root/vendor/collie-durable-sdk"

version="${1:-}"
if [ -z "$version" ] || [ "$#" -ne 1 ]; then
  echo "usage: scripts/vendor-collie-sdk.sh <version>   (for example 0.2.0)" >&2
  exit 2
fi
case "$version" in
  *[!0-9A-Za-z.-]*) echo "✗ '$version' is not a version" >&2; exit 2 ;;
esac

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

(cd "$work" && npm pack "$package@$version" --silent >/dev/null)
tarball="$(ls "$work"/*.tgz)"
expected="$(npm view "$package@$version" dist.integrity)"
actual="sha512-$(openssl dgst -sha512 -binary "$tarball" | base64 -w0)"
if [ "$expected" != "$actual" ]; then
  echo "✗ the tarball does not match the registry's integrity ($expected, got $actual). Nothing was changed." >&2
  exit 1
fi

mkdir -p "$work/unpacked"
tar -xzf "$tarball" -C "$work/unpacked"
src="$work/unpacked/package"
[ "$(node -p "require('$src/package.json').version")" = "$version" ] || { echo "✗ package.json of the tarball is not version $version" >&2; exit 1; }

# The files the four entries import, found from their import lines, each with its .d.ts.
files="$(cd "$src/dist" && node --input-type=module - index.js bun/index.js node/index.js core/index.js <<'JS'
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const seen = new Set();
function visit(file) {
  const path = normalize(file);
  if (seen.has(path)) return;
  seen.add(path);
  const text = readFileSync(path, "utf8");
  for (const match of text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/gu)) {
    if (match[1].startsWith(".")) visit(join(dirname(path), match[1]));
  }
}
for (const entry of process.argv.slice(2)) visit(entry);
const all = [...seen].sort();
for (const file of all) {
  console.log(file);
  const types = file.replace(/\.js$/u, ".d.ts");
  if (!existsSync(types)) throw new Error(`no ${types}`);
  console.log(types);
}
JS
)"

rm -rf "$dest"
mkdir -p "$dest"
while IFS= read -r file; do
  mkdir -p "$dest/dist/$(dirname "$file")"
  cp "$src/dist/$file" "$dest/dist/$file"
done <<<"$files"
cp "$src/LICENSE" "$dest/LICENSE"
printf '%s\n' "$version" >"$dest/VERSION"
(cd "$dest" && find . -type f ! -name MANIFEST.sha256 -printf '%P\n' | LC_ALL=C sort | xargs sha256sum >MANIFEST.sha256)

count="$(wc -l <"$dest/MANIFEST.sha256" | tr -d ' ')"
echo "✓ vendored $package $version into vendor/collie-durable-sdk ($count files, integrity checked)"
