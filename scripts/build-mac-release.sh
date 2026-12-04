#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" = Darwin ]]
# Keep the existing branded icon while meeting the macOS builder's 512 px requirement.
icon_dir="$(mktemp -d)"
trap 'rm -rf "$icon_dir"' EXIT
sips -z 512 512 assets/icon.png --out "$icon_dir/icon.png" >/dev/null
npm run build
./node_modules/.bin/electron-builder --mac dmg --arm64 --publish never --config.mac.icon="$icon_dir/icon.png"
bash scripts/verify-mac-release.sh
