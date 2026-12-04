#!/bin/bash
# Validate the exact DMG to be uploaded without launching its app.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$#" -gt 1 ]]; then echo "Usage: $0 [path/to/installer.dmg]" >&2; exit 2; fi
image="${1:-dist/Pets-Setup-$(node -p "require('./package.json').version")-arm64.dmg}"
name="$(basename "$image")"
if ! [[ "$name" =~ ^Pets-Setup-((0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5}))-arm64\.dmg$ ]]; then
  echo 'Mac release name must be Pets-Setup-X.Y.Z-arm64.dmg' >&2; exit 1
fi
expected="${BASH_REMATCH[1]}"
hdiutil verify "$image" >/dev/null
mount_dir="$(mktemp -d)"
mounted=0
cleanup() {
  if [[ "$mounted" = 1 ]] && ! hdiutil detach "$mount_dir" >/dev/null; then
    echo "Could not detach the temporary read-only volume: $mount_dir" >&2
    return 1
  fi
  rmdir "$mount_dir"
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount_dir" "$image" >/dev/null
mounted=1
app="$mount_dir/醒酒器桌宠.app"
plist="$app/Contents/Info.plist"
version="$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$plist")"
exe="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$plist")"
bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$plist")"
[[ "$version" = "$expected" && "$bundle" = 'com.giovan.glasses-pet' && "$exe" != *'/'* ]]
[[ "$(lipo -archs "$app/Contents/MacOS/$exe")" = 'arm64' ]]
codesign --verify --deep --strict "$app"
nodebin="$app/Contents/MacOS/$exe"
resources="$app/Contents/Resources"
adapter="$resources/app.asar.unpacked/build/pets-mcp.js"
[[ -f "$adapter" ]]
# Use the Electron binary inside the mounted DMG, not a dev copy. This catches
# packaging rules that ship a standalone CLI while omitting the main module.
ELECTRON_RUN_AS_NODE=1 "$nodebin" -e '
  const assert=require("node:assert/strict");
  const fs=require("node:fs");
  const main=process.argv[1];
  const fromMain=require("node:module").createRequire(main);
  const entry=fromMain.resolve("./pets-mcp");
  assert.ok(entry.endsWith("/app.asar/build/pets-mcp.js"));
  assert.deepEqual(fs.readFileSync(entry), fs.readFileSync(process.argv[2]));
  const mod=fromMain("./pets-mcp");
  assert.equal(typeof mod.startDesktopMcp,"function");
  assert.equal(typeof mod.codexMcpCommand,"function");
' "$resources/app.asar/build/main.js" "$adapter"
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25"}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' |
  ELECTRON_RUN_AS_NODE=1 "$nodebin" "$adapter" |
  node -e '
    const assert=require("node:assert/strict");
    const lines=require("node:fs").readFileSync(0,"utf8").trim().split("\n").map(JSON.parse);
    assert.equal(lines[0]?.result.serverInfo.name,"giovan-pets");
    assert.deepEqual(lines[1]?.result.tools.map(tool=>tool.name),[
      "pets_list_roles","pets_get_role_reference","pets_validate_action","pets_import_role","pets_import_action"
    ]);
  '
echo "Verified packaged main MCP module and Codex adapter"
echo "Verified macOS arm64 version $version: $name"
shasum -a 512 "$image"
