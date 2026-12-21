#!/bin/bash
# Local Apple Silicon build. Never loads a signing identity or submits a release.
set -euo pipefail
cd "$(dirname "$0")/../../.."
export NEXT_TELEMETRY_DISABLED=1 CSC_IDENTITY_AUTO_DISCOVERY=false
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
out="$PWD/dist/local-schach"
temp="$(mktemp -d)"
trap 'rm -rf "$temp"' EXIT
npm run build
node scripts/smoke-provider-runtime.mjs
node scripts/build-server.mjs
node scripts/smoke-server.mjs --electron

# Ad-hoc signatures have no team ID. Keep the exception restricted to this
# build so Electron can load its embedded framework and the native server deps.
cp build/entitlements.mac.plist "$temp/local.plist"
/usr/libexec/PlistBuddy -c 'Add :com.apple.security.cs.disable-library-validation bool true' "$temp/local.plist"
./node_modules/.bin/electron-builder --mac dmg --arm64 --publish never \
  -c.mac.notarize=false -c.mac.identity=- \
  -c.mac.entitlements="$temp/local.plist" -c.mac.entitlementsInherit="$temp/local.plist" \
  -c.extraMetadata.updateChannel=local -c.directories.output="$out" \
  -c.dmg.sign=false -c.dmg.artifactName='LearnHarness-${version}-Schach-${arch}.dmg'

app="$out/mac-arm64/LearnHarness.app"
dmg="$out/LearnHarness-$(node -p "require('./package.json').version")-Schach-arm64.dmg"
codesign --verify --deep --strict --verbose=1 "$app"
ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/LearnHarness" --version
codesign --force --sign - "$dmg"
codesign --verify --strict "$dmg"
hdiutil verify "$dmg"
shasum -a 256 "$dmg"
