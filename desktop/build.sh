#!/bin/sh
# Pack the Claude desktop extension: desktop/build.sh -> dist/wa-inbox.mcpb
set -e
cd "$(dirname "$0")/.."
want=$(sed -n 's/.*"version": "\(.*\)".*/\1/p' .claude-plugin/plugin.json)
grep -q "\"version\": \"$want\"" desktop/manifest.json || { echo "desktop/manifest.json isn't at version $want"; exit 1; }
rm -rf dist && mkdir -p dist/pack/bin
cp desktop/index.js desktop/manifest.json desktop/icon.png LICENSE README.md dist/pack/
cp bin/wa-inbox bin/wa-send dist/pack/bin/
(cd dist/pack && zip -qrX ../wa-inbox.mcpb .)
rm -r dist/pack
echo "dist/wa-inbox.mcpb $want"
