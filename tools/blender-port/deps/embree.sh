#!/usr/bin/env bash
# Embree 4 (Cycles' BVH on the CPU, as Blender's builds use it) for wasm32-wasi-threads, position independent for
# Cycles' side module: its SSE2 code on WebAssembly SIMD through Emscripten's SSE headers, as Embree's own WebAssembly
# build runs it, and its tasks on the module's oneTBB, which Cycles' tasks run on.
# Usage: deps/embree.sh EMBREE_SOURCE TBB BUILD   (BUILD gets the archives and include/)
set -euo pipefail
SRC=$(realpath "$1")
TBB=$(realpath "$2")
mkdir -p "$3"
BUILD=$(realpath "$3")
HERE=$(dirname "$(realpath "$0")")/embree
EMSCRIPTEN=3.1.74

# Emscripten's SSE intrinsics on WebAssembly SIMD (MIT), at a pinned release.
mkdir -p "$BUILD/compat"
for h in $(awk '{print $2}' "$HERE/sse-headers.sha256"); do
  [ -f "$BUILD/compat/$h" ] || curl -sfL --retry 6 --retry-all-errors -o "$BUILD/compat/$h" \
    "https://raw.githubusercontent.com/emscripten-core/emscripten/$EMSCRIPTEN/system/include/compat/$h"
done
(cd "$BUILD/compat" && sha256sum --quiet -c "$HERE/sse-headers.sha256")

# oneTBB's headers as an installed TBB for Embree's FindTBB; the module defines its functions.
mkdir -p "$BUILD/tbb/lib"
ln -sfn "$TBB/include" "$BUILD/tbb/include"
[ -f "$BUILD/tbb/lib/libtbb.a" ] || llvm-ar-18 rcs "$BUILD/tbb/lib/libtbb.a"

FLAGS="--target=wasm32-wasi-threads -pthread --sysroot=${WASI_SYSROOT:-/opt/wasi-sysroot} -D__EMSCRIPTEN__ -D__UNIX__"
FLAGS="$FLAGS -D_WASI_EMULATED_MMAN -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -I$HERE -include $HERE/wasi-compat.h"
FLAGS="$FLAGS -I$BUILD/compat -msimd128 -fPIC -fignore-exceptions -Wno-everything"
# The compilers with the flags built in: Embree's CMake sets CMAKE_CXX_FLAGS over the ones given to it.
printf '#!/bin/sh\nexec clang-18 %s "$@"\n' "$FLAGS" >"$BUILD/cc" && printf '#!/bin/sh\nexec clang++-18 %s "$@"\n' "$FLAGS" >"$BUILD/c++"
chmod +x "$BUILD/cc" "$BUILD/c++"
rm -rf "$BUILD/cmake"
cmake -S "$SRC" -B "$BUILD/cmake" -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=wasm32 \
  -DCMAKE_C_COMPILER="$BUILD/cc" -DCMAKE_CXX_COMPILER="$BUILD/c++" -DCMAKE_AR=$(command -v llvm-ar-18) \
  -DCMAKE_RANLIB=$(command -v llvm-ranlib-18) -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY -DCMAKE_BUILD_TYPE=Release \
  -DTBB_ROOT="$BUILD/tbb" \
  -DEMBREE_STATIC_LIB=ON -DEMBREE_TUTORIALS=OFF -DEMBREE_ISPC_SUPPORT=OFF -DEMBREE_TASKING_SYSTEM=TBB \
  -DEMBREE_MAX_ISA=NONE -DEMBREE_ISA_SSE2=ON -DEMBREE_ISA_SSE42=OFF -DEMBREE_ISA_AVX=OFF -DEMBREE_ISA_AVX2=OFF \
  -DEMBREE_ISA_AVX512=OFF -DFLAGS_SSE2="-D__SSE__ -D__SSE2__" -DEMBREE_STACK_PROTECTOR=OFF \
  -DEMBREE_GEOMETRY_GRID=OFF -DEMBREE_GEOMETRY_SUBDIVISION=OFF -DEMBREE_GEOMETRY_QUAD=OFF \
  >"$BUILD/configure.log" 2>&1 || { tail -40 "$BUILD/configure.log"; exit 1; }
cmake --build "$BUILD/cmake" -j "${JOBS:-8}" >"$BUILD/make.log" 2>&1 || { grep -m5 -A8 "error:" "$BUILD/make.log"; exit 1; }

"$BUILD/cc" -O2 -c "$HERE/wasi-stubs.c" -o "$BUILD/wasi-stubs.o"
llvm-ar-18 rcs "$BUILD/libembree_wasi.a" "$BUILD/wasi-stubs.o"
for a in libembree4.a libsys.a libmath.a libsimd.a liblexers.a libtasking.a; do cp "$BUILD/cmake/$a" "$BUILD/$a"; done
rm -rf "$BUILD/include" && cp -r "$SRC/include" "$BUILD/include"
cp "$BUILD/cmake/include/embree4/rtcore_config.h" "$BUILD/include/embree4/" 2>/dev/null || true
