#!/usr/bin/env bash
# Ceres Solver and the Abseil it uses, at Blender's pins (motion tracking's solver, intern/libmv), for
# wasm32-wasi-threads by their own CMake builds, without LAPACK, SuiteSparse and METIS, and with Schur complements of any
# block size by one implementation (Blender's WITH_LIBMV_SCHUR_SPECIALIZATIONS off: the same results, a smaller module).
# Usage: deps/ceres.sh CERES_SOURCE ABSEIL EIGEN TBB BUILD   (BUILD gets libceres.a, with Abseil in it, and include/)
set -euo pipefail
SRC=$(realpath "$1")
ABSEIL=$(realpath "$2")
EIGEN=$(realpath "$3")
TBB=$(realpath "$4")
mkdir -p "$5"
BUILD=$(realpath "$5")
TOOLS=$(dirname "$(realpath "$0")")

FLAGS="-fignore-exceptions -ffunction-sections -fdata-sections -D_WASI_EMULATED_MMAN -D_WASI_EMULATED_SIGNAL -D_WASI_EMULATED_PROCESS_CLOCKS -Wno-everything"
configure() {
  cmake -S "$1" -B "$2" -G Ninja -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=wasm32 \
    -DCMAKE_C_COMPILER="$TOOLS/clang-wasi" -DCMAKE_CXX_COMPILER="$TOOLS/clang-wasi" \
    -DCMAKE_AR="$(command -v llvm-ar-18)" -DCMAKE_RANLIB="$(command -v llvm-ranlib-18)" \
    -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY -DCMAKE_FIND_ROOT_PATH_MODE_PACKAGE=NEVER -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_CXX_FLAGS_RELEASE="-O2 -DNDEBUG" -DCMAKE_CXX_STANDARD=17 -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF \
    -DCMAKE_INSTALL_PREFIX="$BUILD/prefix" "${@:3}" >"$2.log" 2>&1 || { tail -40 "$2.log"; exit 1; }
}
build() {
  cmake --build "$1" -j "${JOBS:-8}" --target install >"$1.make.log" 2>&1 || { grep -m5 -A8 "error:" "$1.make.log"; exit 1; }
}

configure "$ABSEIL" "$BUILD/abseil" -DCMAKE_CXX_FLAGS="$FLAGS" -DABSL_PROPAGATE_CXX_STD=ON
build "$BUILD/abseil"
mkdir -p "$BUILD/eigen"
echo "add_library(Eigen3::Eigen INTERFACE IMPORTED)
set_target_properties(Eigen3::Eigen PROPERTIES INTERFACE_INCLUDE_DIRECTORIES \"$EIGEN\")
set(EIGEN3_FOUND TRUE)
set(Eigen3_VERSION 5.0.0)" >"$BUILD/eigen/Eigen3Config.cmake"
configure "$SRC" "$BUILD/ceres" -DCMAKE_CXX_FLAGS="$FLAGS -I$TBB/include" -Dabsl_DIR="$BUILD/prefix/lib/cmake/absl" \
  -DEigen3_DIR="$BUILD/eigen" -DBUILD_EXAMPLES=OFF -DBUILD_BENCHMARKS=OFF -DUSE_CUDA=OFF -DLAPACK=OFF -DSUITESPARSE=OFF \
  -DEIGENMETIS=OFF -DSCHUR_SPECIALIZATIONS=OFF
build "$BUILD/ceres"

{ echo "create $BUILD/libceres.a"; printf 'addlib %s\n' "$BUILD"/prefix/lib/*.a; echo save; echo end; } | llvm-ar-18 -M
rm -rf "$BUILD/include" && cp -r "$BUILD/prefix/include" "$BUILD/include"
