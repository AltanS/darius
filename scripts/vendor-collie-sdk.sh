#!/usr/bin/env bash
# scripts/vendor-collie-sdk.sh <version> [<integrity>]: refresh vendor/collie-durable-sdk/ from the npm package
# @colliepwa/durable-sdk (docs/collie.md, docs/concept.md decision 34).
#
# darius has no runtime dependency and no install step, so it ships a copy of the SDK's published
# `dist`. Only the files that the root, ./bun, ./node and ./core entries import are copied, each with
# its .d.ts, plus the LICENSE. The ./pi and ./durable-harness entries need optional peer packages
# and stay out. Nothing else in the repo imports this folder but src/collie/.
#
# The script runs `npm pack`, checks the tarball against `npm view ... dist.integrity` and, when a
# second argument is given, against that expected integrity string too (sha512-<base64>, from a
# source you trust apart from the registry). It writes VERSION, INTEGRITY (the tarball's checked
# sha512) and MANIFEST.sha256 (sha256sum format, paths relative to the folder), and replaces the
# folder. test/collie-vendor.test.ts checks the folder against the manifest. It needs node, npm,
# sha256sum and tar (the sha512 comes from node:crypto, so no openssl). Review the diff, then bump VERSION in the test.
set -euo pipefail

package="@colliepwa/durable-sdk"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="$root/vendor/collie-durable-sdk"

version="${1:-}"
pinned="${2:-}"
if [ -z "$version" ] || [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: scripts/vendor-collie-sdk.sh <version> [<integrity>]   (for example 0.3.0 sha512-...)" >&2
  exit 2
fi
case "$version" in
  *[!0-9A-Za-z.-]*) echo "✗ '$version' is not a version" >&2; exit 2 ;;
esac
if [ "$#" -eq 2 ] && ! [[ "$pinned" =~ ^sha512-[A-Za-z0-9+/]{86}==$ ]]; then
  echo "✗ '$pinned' is not a sha512 integrity string (sha512-<base64>)" >&2
  exit 2
fi

work="$(mktemp -d)"
# The new folder is built beside the old one (the same file system, so the swap at the end is two renames) and
# moved in only when every step passed. A failed run leaves the old folder as it was.
mkdir -p "$root/vendor"
stage="$(mktemp -d "$root/vendor/.collie-durable-sdk.new.XXXXXX")"
trap 'rm -rf "$work" "$stage" "$stage.old"' EXIT

# DARIUS_VENDOR_TARBALL: a local tarball instead of `npm pack`, for the script's own test. It needs the expected
# integrity argument, because the registry is not asked then. The script never turns an npm rule off itself.
if [ -n "${DARIUS_VENDOR_TARBALL:-}" ]; then
  [ -n "$pinned" ] || { echo "✗ DARIUS_VENDOR_TARBALL needs the expected integrity as the second argument" >&2; exit 2; }
  cp "$DARIUS_VENDOR_TARBALL" "$work/local.tgz"
else
  (cd "$work" && npm pack "$package@$version" --silent >/dev/null)
fi
tarball="$(ls "$work"/*.tgz)"
actual="sha512-$(node -e 'process.stdout.write(require("node:crypto").createHash("sha512").update(require("node:fs").readFileSync(process.argv[1])).digest("base64"))' "$tarball")"
expected="$actual"
[ -n "${DARIUS_VENDOR_TARBALL:-}" ] || expected="$(npm view "$package@$version" dist.integrity)"
if [ "$expected" != "$actual" ]; then
  echo "✗ the tarball does not match the registry's integrity ($expected, got $actual). Nothing was changed." >&2
  exit 1
fi
if [ -n "$pinned" ] && [ "$pinned" != "$actual" ]; then
  echo "✗ the tarball does not match the expected integrity ($pinned, got $actual). Nothing was changed." >&2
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
  // A path that leaves dist/ is refused before it is read.
  if (path.startsWith("/") || path.split("/").includes("..")) throw new Error(`a path outside dist: ${path}`);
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

# Every path once more, in the shell: no absolute path and no `..` segment reaches cp.
while IFS= read -r file; do
  case "/$file/" in
    *"/../"* | "//"*) echo "✗ the file list holds a path outside dist ($file). Nothing was changed." >&2; exit 1 ;;
  esac
  case "$file" in /*) echo "✗ the file list holds an absolute path ($file). Nothing was changed." >&2; exit 1 ;; esac
done <<<"$files"

while IFS= read -r file; do
  mkdir -p "$stage/dist/$(dirname "$file")"
  cp "$src/dist/$file" "$stage/dist/$file"
done <<<"$files"
cp "$src/LICENSE" "$stage/LICENSE"
printf '%s\n' "$version" >"$stage/VERSION"
printf '%s\n' "$actual" >"$stage/INTEGRITY"
(cd "$stage" && find . -type f ! -name MANIFEST.sha256 -printf '%P\n' | LC_ALL=C sort | xargs sha256sum >MANIFEST.sha256)
chmod 755 "$stage"

# The swap: the old folder aside, the new one in, the old one gone. If the second rename fails, the old one comes back.
if [ -e "$dest" ]; then mv "$dest" "$stage.old"; fi
if ! mv "$stage" "$dest"; then
  [ -e "$stage.old" ] && mv "$stage.old" "$dest"
  echo "✗ could not move the new folder in. The old folder is back." >&2
  exit 1
fi
rm -rf "$stage.old"

count="$(wc -l <"$dest/MANIFEST.sha256" | tr -d ' ')"
echo "✓ vendored $package $version into vendor/collie-durable-sdk ($count files, integrity checked${pinned:+, and pinned})"
