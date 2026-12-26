#!/usr/bin/env bash
# Open Shading Language 1.15 (Cycles' Open Shading Language, Script nodes and Custom cameras) for wasm32-wasi-threads,
# position independent for its side module: its compiler, runtime optimizer, code generator and runtime functions. What it
# has from LLVM is replaced: the generator's LLVM_Util writes WebAssembly (osl/wasm-util.cc), simplecpp preprocesses
# instead of Clang (osl/preprocessor.cc). Batched shading and OptiX are left out.
# Usage: deps/osl.sh OSL_SOURCE SIMPLECPP OPENIMAGEIO IMATH ROBIN_MAP BUILD
#   (BUILD gets libosl.a, oslcmain.o, include/ and shaders/)
set -euo pipefail
SRC=$(realpath "$1")/src
mkdir -p "$6/objects" "$6/generated"
BUILD=$(realpath "$6")
TOOLS=$(dirname "$(realpath "$0")")
OWN=$TOOLS/osl
WASM=$TOOLS/../wasm
INCLUDES="-I$OWN -I$BUILD/generated -I$SRC/include -I$SRC/liboslexec -I$SRC/liboslcomp -I$SRC/liboslnoise -I$2 -I$3/src/include
  -I$3/src/include/OpenImageIO/detail/pugixml -I$4/src -I$4/src/Imath -I$5/include"

for grammar in liboslcomp/osl liboslexec/oso; do
  name=$(basename "$grammar")
  bison -d -p "$name" -o "$BUILD/generated/${name}gram.cpp" "$SRC/${grammar}gram.y"
  flex --prefix="$name" -o "$BUILD/generated/${name}lex.cpp" "$SRC/$(dirname "$grammar")/$([ "$name" = osl ] && echo osllex || echo osolex).l"
done

source_file() {
  "$TOOLS/clang-wasi" --driver-mode=g++ -std=gnu++20 -O2 -DNDEBUG -fPIC -fignore-exceptions -fvisibility=hidden -fvisibility-inlines-hidden -Wno-everything \
    -D_WASI_EMULATED_PROCESS_CLOCKS -D_WASI_EMULATED_MMAN -DFMT_HEADER_ONLY -DOIIO_STATIC_DEFINE -DOSL_INTERNAL=1 -DOSL_LLVM_NO_BITCODE -DOSL_FAST_MATH=1 \
    -DOSL_LLVM_VERSION=210 -DOSL_LLVM_FULL_VERSION='"WebAssembly"' -DOSL_CUDA_VERSION='""' -DOSL_OPTIX_VERSION='""' \
    -D__STDC_LIMIT_MACROS -D__STDC_CONSTANT_MACROS -Dosoparse=OSL_v1_15_osoparse -Doslparse=OSL_v1_15_oslparse \
    -isystem "$WASM/include" -include "$WASM/compat.h" -include sys/stat.h -include "$TOOLS/errno-location.h" $INCLUDES \
    -c "$1" -o "$BUILD/objects/$(basename "$1").o"
}
export -f source_file
export BUILD TOOLS WASM INCLUDES

sources=("$OWN"/*.cc "$BUILD"/generated/*.cpp "$SRC/oslc/oslcmain.cpp" "$SRC/liboslquery/oslquery.cpp" "$SRC"/liboslnoise/{gabornoise,simplexnoise}.cpp
  "$SRC"/liboslcomp/{ast,codegen,oslcomp,symtab,typecheck}.cpp)
for file in "$SRC"/liboslexec/*.cpp; do
  case $(basename "$file") in batched_* | *_test.cpp | llvm_util.cpp | shadeimage.cpp) ;; *) sources+=("$file") ;; esac
done
printf '%s\0' "${sources[@]}" | xargs -0 -n1 -P "${JOBS:-8}" bash -c 'set -e; source_file "$0"'

rm -f "$BUILD/libosl.a"
mv "$BUILD/objects/oslcmain.cpp.o" "$BUILD/oslcmain.o"
llvm-ar-18 rcs "$BUILD/libosl.a" "$BUILD"/objects/*.o
rm -rf "$BUILD/include" "$BUILD/shaders"
cp -r "$SRC/include" "$BUILD/include"
cp "$OWN/guard.h" "$BUILD/include/OSL/"
mkdir "$BUILD/shaders" && cp "$SRC"/shaders/*.h "$BUILD/shaders/"
