#!/bin/sh
# Pack the Claude desktop extension: desktop/build.sh -> dist/wa-inbox.mcpb
# The first run also compiles whisper.cpp, which needs git, cmake and Apple's command line developer tools.
set -e
cd "$(dirname "$0")/.."
want=$(sed -n 's/.*"version": "\(.*\)".*/\1/p' .claude-plugin/plugin.json)
grep -q "\"version\": \"$want\"" desktop/manifest.json || { echo "desktop/manifest.json isn't at version $want"; exit 1; }
w=.whisper/v1.9.6
if [ ! -x $w/build/bin/whisper-cli ]; then
  rm -rf $w && git -c advice.detachedHead=false clone -q --depth 1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp $w
  [ "$(git -C $w rev-parse HEAD)" = 96ec4d9823e9d0211944172da35f9f29134af990 ] || { echo "whisper.cpp v1.9.6 isn't the commit it was"; exit 1; }
  cmake -S $w -B $w/build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=13.3 \
    -DGGML_NATIVE=OFF -DGGML_METAL_EMBED_LIBRARY=ON -DGGML_OPENMP=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF >/dev/null
  cmake --build $w/build --target whisper-cli -j 8 >/dev/null
fi
# Windows gets whisper.cpp's own build, which picks the right library for the processor
z=.whisper/whisper-bin-x64-b5907.zip
[ -f $z ] || curl -fsSL -o $z https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip
[ "$(shasum -a 256 $z | cut -d ' ' -f 1)" = ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b ] || { echo "$z isn't the file it was"; exit 1; }
# pdf.js reads PDFs. 5.4.149 because it still runs on Node 20, and the Claude app chooses which Node it has
p=.pdfjs/pdfjs-dist-5.4.149.tgz
[ -f $p ] || { mkdir -p .pdfjs && curl -fsSL -o $p https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-5.4.149.tgz; }
[ "$(shasum -a 256 $p | cut -d ' ' -f 1)" = 0f002cf949f1ba0c7a4192184616856d7f9561b7e8d08d42ef069690b90e3d23 ] || { echo "$p isn't the file it was"; exit 1; }
rm -rf .pdfjs/package && tar -xzf $p -C .pdfjs
[ "$(grep -c "$want" claude-code-windows/.claude-plugin/plugin.json)" = 2 ] || { echo "claude-code-windows/.claude-plugin/plugin.json isn't at version $want"; exit 1; }
rm -rf dist && mkdir -p dist/pack
cp desktop/*.js desktop/manifest.json desktop/icon.png LICENSE README.md "shortcut/wa-inbox message.shortcut" dist/pack/
cp $w/build/bin/whisper-cli dist/pack/ && cp $w/LICENSE dist/pack/LICENSE-whisper.cpp
strip -x dist/pack/whisper-cli 2>/dev/null && codesign -f -s - dist/pack/whisper-cli 2>/dev/null
unzip -qj $z 'Release/whisper-cli.exe' 'Release/whisper.dll' 'Release/ggml*.dll' -d dist/pack/windows
mkdir -p dist/pack/pdfjs/legacy/build && cp .pdfjs/package/LICENSE dist/pack/pdfjs/ && cp -R .pdfjs/package/cmaps dist/pack/pdfjs/
cp .pdfjs/package/legacy/build/pdf.min.mjs .pdfjs/package/legacy/build/pdf.worker.min.mjs dist/pack/pdfjs/legacy/build/
(cd dist/pack && zip -qrX ../wa-inbox.mcpb .)
rm -r dist/pack
echo "dist/wa-inbox.mcpb $want"
