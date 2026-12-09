#!/bin/sh
# Checks that scripts/pack.sh is reproducible and that the archive has the
# layout the installer expects. Run after `npm ci && npm run build`.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

first=$(sh "$root/scripts/pack.sh" "$work/a" | tail -n 1)
second=$(sh "$root/scripts/pack.sh" "$work/b" | tail -n 1)
if [ "$first" != "$second" ]; then
  printf 'Archive is not reproducible:\n  %s\n  %s\n' "$first" "$second" >&2
  exit 1
fi

archive=$(ls "$work"/a/rurout-opencode-*.tar.gz)
version=$(node -p "require('$root/package.json').version")
case "$archive" in
  *"-$version.tar.gz") ;;
  *) printf 'Archive name does not carry version %s: %s\n' "$version" "$archive" >&2; exit 1 ;;
esac

listing=$(tar -tzf "$archive")
for f in index.js package.json; do
  printf '%s\n' "$listing" | grep -qx "$f" || { printf 'Archive is missing %s\n' "$f" >&2; exit 1; }
done
if printf '%s\n' "$listing" | grep -Eq '^/|\.\.|/|\.d\.ts$'; then
  printf '%s\n' 'Archive must hold only flat runtime files.' >&2
  exit 1
fi

tar -xzOf "$archive" package.json | node -e '
const pkg = JSON.parse(require("fs").readFileSync(0, "utf8"));
const expected = process.argv[1];
if (pkg.name !== "rurout-connect" || pkg.version !== expected || pkg.type !== "module" || pkg.main !== "index.js") {
  console.error("Unexpected runtime package.json: " + JSON.stringify(pkg));
  process.exit(1);
}
' "$version"

neutral_first=$(sh "$root/scripts/pack.sh" --projectrai "$work/neutral-a" | tail -n 1)
neutral_second=$(sh "$root/scripts/pack.sh" --projectrai "$work/neutral-b" | tail -n 1)
[ "$neutral_first" = "$neutral_second" ] || { echo 'ProjectRAI archive is not reproducible' >&2; exit 1; }
neutral="$work/neutral-a/projectrai-opencode-v2-$version.tar.gz"
mkdir "$work/neutral"
tar -xzf "$neutral" -C "$work/neutral"
node --input-type=module - "$work/neutral" "2" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

const [dir, major] = process.argv.slice(2);
const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
assert.equal(pkg.name, "projectrai-connect");
for (const file of readdirSync(dir)) {
  assert.doesNotMatch(file + readFileSync(join(dir, file), "utf8"), /rurout/i);
}
assert.match(readFileSync(join(dir, major === "1" ? "index.js" : "branding.js"), "utf8"), /https:\/\/projectrai\.online\/v1/);
const { default: plugin } = await import(pathToFileURL(join(dir, "index.js")).href);
if (major === "1") {
  const hooks = await plugin({ directory: dir });
  assert.equal(hooks.auth.provider, "projectrai");
  const config = {};
  await hooks.config(config);
  assert.equal(config.provider.projectrai.name, "External API");
} else {
  assert.equal(plugin.id, "projectrai");
}
NODE

printf 'ok  %s\nok  %s\n' "$first" "$neutral_first"
