#!/usr/bin/env bash
# Open Image Denoise 2.5 (Cycles' denoiser and the compositor's Denoise node) for wasm32-wasi-threads, position
# independent for its side module: its CPU device on the module's oneTBB, its ISPC kernels compiled by ISPC to LLVM IR
# (its generic 8 wide target; its release has none for WebAssembly) and from there to WebAssembly SIMD by clang; and a
# WebGPU device (oidn/webgpu), whose kernels cycles-webgpu/build.mjs makes.
# Usage: deps/oidn.sh OIDN_SOURCE TBB BUILD   (BUILD gets liboidn.a and include/)
set -euo pipefail
SRC=$(realpath "$1")
TBB=$(realpath "$2")
mkdir -p "$3/objects" "$3/ispc" "$3/headers/weights"
BUILD=$(realpath "$3")
TOOLS=$(dirname "$(realpath "$0")")
ISPC=1.30.0
ISPC_SHA256=63e7d61037849fa1ed644f0398d21740ee9f880b9bf81f017c65eebe1d42c02b

archive="ispc-v$ISPC-linux"
curl -sfL --retry 6 --retry-all-errors -o "$BUILD/ispc.tar.gz" "https://github.com/ispc/ispc/releases/download/v$ISPC/$archive.tar.gz"
echo "$ISPC_SHA256  $BUILD/ispc.tar.gz" | sha256sum --quiet -c
tar -xzf "$BUILD/ispc.tar.gz" -C "$BUILD/ispc" --strip-components=1 "$archive/bin/ispc"

# A kernel to an object, with its header for the C++ that calls it. ISPC_TARGET_SSE4 picks the block sizes OIDN gives
# SSE4.1, whose registers WebAssembly's are; arm's 32 bit layout is wasm32's.
kernel() {
  local source=$1 name lanes=generic-i32x8
  name=$(basename "$source" .ispc)
  case $name in cpu_pool_f16 | cpu_upsample_f16) lanes=generic-i16x16 ;; esac
  "$BUILD/ispc/bin/ispc" --target=$lanes --arch=arm --addressing=32 -O3 --opt=disable-assertions --woff --pic \
    --no-internal-export-functions -DISPC_TARGET_SSE4 --emit-llvm-text "$source" -o "$BUILD/ispc/$name.ll" -h "$BUILD/headers/${name}_ispc.h"
  python3 "$TOOLS/oidn/ispc-wasm.py" "$BUILD/ispc/$name.ll" >"$BUILD/ispc/$name-wasm.ll"
  "$TOOLS/clang-wasi" -O3 -msimd128 -fPIC -Wno-override-module -c "$BUILD/ispc/$name-wasm.ll" -o "$BUILD/objects/${name}_ispc.o"
}
source_file() {
  local visibility=hidden
  # The API, which Cycles and the compositor call from other modules.
  [ "$(basename "$1")" = api.cpp ] && visibility=default
  "$TOOLS/clang-wasi" --driver-mode=g++ -std=c++17 -O2 -DNDEBUG -fPIC -msimd128 -fignore-exceptions -fvisibility=$visibility -fvisibility-inlines-hidden \
    -Wno-everything -DOpenImageDenoise_EXPORTS -I"$SRC" -I"$SRC/include" -I"$BUILD/headers" -I"$TBB/include" -c "$1" -o "$BUILD/objects/$(basename "$1").o"
}
export -f kernel source_file
export SRC TBB BUILD TOOLS

# In place of each weights file as a C array, its name (weights.cc loadWeights).
for weights in "$SRC"/weights/*.tza; do
  name=$(basename "$weights" .tza)
  echo "namespace oidn { namespace blobs { namespace weights { static const char $name[] = \"$name\"; }}}" >"$BUILD/headers/weights/$name.h"
done
find "$SRC/devices/cpu" -maxdepth 1 -name '*.ispc' ! -name '*amx*' -print0 | xargs -0 -n1 -P "${JOBS:-8}" bash -c 'set -e; kernel "$0"'
find "$SRC/common" "$SRC/core" "$SRC/devices/cpu" "$SRC/api" "$TOOLS/oidn" "$TOOLS/oidn/webgpu" -maxdepth 1 \( -name '*.cpp' -o -name '*.cc' \) ! -name '*amx*' ! -name module.cpp ! -name thread.cpp -print0 |
  xargs -0 -n1 -P "${JOBS:-8}" bash -c 'set -e; source_file "$0"'

rm -f "$BUILD/liboidn.a"
llvm-ar-18 rcs "$BUILD/liboidn.a" "$BUILD"/objects/*.o
rm -rf "$BUILD/include" "$BUILD/objects" "$BUILD/ispc" "$BUILD/ispc.tar.gz"
cp -r "$SRC/include" "$BUILD/include"
