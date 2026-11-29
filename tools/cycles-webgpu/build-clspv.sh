#!/usr/bin/env bash
# clspv from its current main, with the LLVM it pins, built in the bylonder-build WSL distro (its disk is .tools/wsl)
# and installed to .tools/clspv-main with the opt and llvm-as of the same LLVM, so the transpiler's IR and clspv agree.
#   wsl -d bylonder-build --exec bash tools/cycles-webgpu/build-clspv.sh [jobs]
# Release only, no LLVM targets, `jobs` parallel compiles (default 6): the machine's builds share its memory.
set -euo pipefail
JOBS=${1:-6}
SRC=/root/clspv
OUT=$(cd "$(dirname "$0")/../.." && pwd)/.tools/clspv-main
log() { echo "[build-clspv $(date +%T)] $*"; }

# LLVM's main wants a newer CMake than the distro's: Kitware's release, in the distro's own disk.
CMAKE_VERSION=3.31.6
if [ ! -x /root/cmake/bin/cmake ]; then
  log "fetching CMake $CMAKE_VERSION"
  mkdir -p /root/cmake
  curl -sL "https://github.com/Kitware/CMake/releases/download/v$CMAKE_VERSION/cmake-$CMAKE_VERSION-linux-x86_64.tar.gz" |
    tar -xz -C /root/cmake --strip-components=1
fi
export PATH=/root/cmake/bin:$PATH

if [ ! -d "$SRC/.git" ]; then
  log "cloning clspv"
  git clone --depth 1 https://github.com/google/clspv "$SRC"
fi
cd "$SRC"
log "fetching pinned sources"
python3 utils/fetch_sources.py --shallow
mkdir -p build && cd build
log "configuring"
cmake -G Ninja .. -DCMAKE_BUILD_TYPE=Release -DLLVM_ENABLE_ASSERTIONS=OFF -DLLVM_TARGETS_TO_BUILD= \
  -DCLSPV_BUILD_TESTS=OFF -DCLSPV_BUILD_SPIRV_DIS=OFF -DSPIRV_SKIP_TESTS=ON
log "building clspv, opt, llvm-as with $JOBS jobs"
ninja -j "$JOBS" clspv opt llvm-as 2>&1 | awk 'NR % 200 == 0 { print "[build-clspv] " $0; fflush() } /error|FAILED/ { print; fflush() }'
mkdir -p "$OUT/bin"
cp bin/clspv bin/opt bin/llvm-as "$OUT/bin/" 2>/dev/null || cp $(find . -name clspv -type f -perm -u+x | head -1) "$OUT/bin/"
log "installed to $OUT/bin: $(ls "$OUT/bin" | tr '\n' ' ')"
