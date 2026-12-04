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
echo "Verified macOS arm64 version $version: $name"
shasum -a 512 "$image"
