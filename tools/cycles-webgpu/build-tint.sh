#!/usr/bin/env bash
# Tint (Dawn's WGSL compiler) from its main, built in the bylonder-build WSL distro (its disk is .tools/wsl) and
# installed to .tools/tint: the SPIR-V reader and WGSL writer Chrome's Tint matches, which Babylon's twgsl predates.
#   bash tools/cycles-webgpu/build-tint.sh [jobs] [dawn branch] [install folder]   (DAWN_SRC: where its sources go)
# The branch chromium/7000 is checked out at the commit versions.json pins.
# A branch from before Dawn replaced its AST SPIR-V reader (chromium/7000) builds the older reader as .tools/tint-ast.
# Release only, the tint command alone, `jobs` parallel compiles (default 6): the machine's builds share its memory.
set -euo pipefail
JOBS=${1:-6}
BRANCH=${2:-main}
SRC=${DAWN_SRC:-$HOME/dawn-${BRANCH////-}}
HERE=$(cd "$(dirname "$0")" && pwd)
OUT=$(cd "$(dirname "$0")/../.." && pwd)/.tools/${3:-tint}
log() { echo "[build-tint $(date +%T)] $*"; }
export PATH=$HOME/cmake/bin:$PATH

if [ ! -d "$SRC/.git" ]; then
  log "cloning dawn"
  git clone --depth 1 --branch "$BRANCH" https://dawn.googlesource.com/dawn "$SRC"
fi
cd "$SRC"
if [ "$BRANCH" = chromium/7000 ]; then
  COMMIT=$(python3 -c "import json; print(json.load(open('$HERE/versions.json'))['dawn'])")
  git fetch --depth 1 origin "$COMMIT" && git checkout -q "$COMMIT"
fi
log "fetching dependencies"
python3 tools/fetch_dawn_dependencies.py --shallow
mkdir -p build && cd build
log "configuring"
cmake -G Ninja .. -DCMAKE_BUILD_TYPE=Release -DDAWN_BUILD_SAMPLES=OFF -DDAWN_BUILD_TESTS=OFF -DTINT_BUILD_TESTS=OFF \
  -DTINT_BUILD_CMD_TOOLS=ON -DTINT_BUILD_SPV_READER=ON -DTINT_BUILD_WGSL_WRITER=ON -DTINT_BUILD_WGSL_READER=ON \
  -DTINT_BUILD_GLSL_WRITER=OFF -DTINT_BUILD_HLSL_WRITER=OFF -DTINT_BUILD_MSL_WRITER=OFF -DTINT_BUILD_SPV_WRITER=OFF \
  -DDAWN_SUPPORTS_CXX_MODULES=OFF -DDAWN_ENABLE_VULKAN=OFF -DDAWN_ENABLE_OPENGLES=OFF -DDAWN_ENABLE_DESKTOP_GL=OFF -DDAWN_USE_X11=OFF -DDAWN_USE_WAYLAND=OFF
log "building tint with $JOBS jobs"
ninja -j "$JOBS" tint_cmd_tint_cmd 2>&1 | awk 'NR % 100 == 0 { print "[build-tint] " $0; fflush() } /error|FAILED/ { print; fflush() }' ||
  ninja -j "$JOBS" tint 2>&1 | awk 'NR % 100 == 0 { print "[build-tint] " $0; fflush() } /error|FAILED/ { print; fflush() }'
mkdir -p "$OUT/bin"
cp "$(find . -maxdepth 2 -name tint -type f -perm -u+x | head -1)" "$OUT/bin/tint"
log "installed to $OUT/bin/tint"
