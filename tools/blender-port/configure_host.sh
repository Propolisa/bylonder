#!/usr/bin/env bash
# Blender's own CMake configure, for its compile commands (blender_build.py retargets them to wasm32): Blender at the
# manifest's tag with its LFS datafiles, configured headless without the libraries on the far side of Bylonder's seams.
# Usage: tools/blender-port/configure_host.sh DIR   (DIR/blender is the source tree, DIR/build-host the configure)
set -euo pipefail
mkdir -p "$1"
DIR=$(realpath "$1")
TAG=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1]))['blender'])" "$(dirname "$0")/manifest.json")
LFS=https://projects.blender.org/blender/blender.git/info/lfs

# Headers the configure looks for. Ubuntu's OpenColorIO installs its CMake config one directory off, and OpenImageIO's
# names an OpenCV include directory it does not install.
SUDO=$([ "$(id -u)" = 0 ] || echo sudo)
$SUDO apt-get install -y -q libjpeg-dev libpng-dev libfreetype-dev libepoxy-dev libtbb-dev libzstd-dev libbrotli-dev libfmt-dev \
  libeigen3-dev libopenexr-dev libopenimageio-dev openimageio-tools libopencolorio-dev libosd-dev libopenvdb-dev flex bison >/dev/null
$SUDO mkdir -p /usr/lib/x86_64-linux-gnu/cmake/OpenColorIO /usr/include/opencv4
$SUDO cp -n /usr/share/cmake/OpenColorIO*.cmake /usr/lib/x86_64-linux-gnu/cmake/OpenColorIO/ 2>/dev/null || true

if [ ! -d "$DIR/blender/.git" ]; then
  GIT_LFS_SKIP_SMUDGE=1 git clone -q --depth 1 --branch "$TAG" https://github.com/blender/blender.git "$DIR/blender"
  git -C "$DIR/blender" config lfs.url "$LFS"
  git -C "$DIR/blender" config "lfs.$LFS.access" none
  # LFS objects kept beside the checkout (CI caches them by tag), so they are fetched from Blender's server once.
  git -C "$DIR/blender" config lfs.storage "$DIR/blender-lfs"
  (cd "$DIR/blender" && GIT_TERMINAL_PROMPT=0 git lfs pull --include="release/datafiles/**")
fi
# The reviewed patches: left as they are when all are in the tree, else (one is new or changed) all applied to the files
# as they come.
patched() { git -C "$DIR/blender" apply "$@"; }
PATCHES=$(realpath "$(dirname "$0")"/wasm/patches/*.patch)
for p in $PATCHES; do
  patched --reverse --check "$p" 2>/dev/null && continue
  for q in $PATCHES; do patched --numstat "$q" | cut -f3; done | (cd "$DIR/blender" && xargs git checkout -q --)
  for q in $PATCHES; do patched "$q"; done
  break
done

OFF="PYTHON_INSTALL FREESTYLE OPENGL_BACKEND VULKAN_BACKEND METAL_BACKEND GHOST_X11 GHOST_WAYLAND GHOST_SDL AUDASPACE CODEC_FFMPEG CODEC_SNDFILE
OPENAL JACK PULSEAUDIO SDL OPENIMAGEIO OPENCOLORIO OPENEXR IMAGE_OPENJPEG IMAGE_WEBP MOD_FLUID MOD_OCEANSIM
FFTW3 ALEMBIC USD HYDRA MATERIALX OPENIMAGEDENOISE GMP MANIFOLD QUADRIFLOW POTRACE HARU LIBMV_SCHUR_SPECIALIZATIONS XR_OPENXR INPUT_NDOF INTERNATIONAL
HARFBUZZ FRIBIDI DRACO MESHOPTIMIZER TESTS GTESTS NANOVDB CPU_CHECK MEM_JEMALLOC BLENDER_THUMBNAILER LIBS_PRECOMPILED STRICT_BUILD_OPTIONS"
# Cycles is configured for its compile commands (blender_build.py builds it as the side module cycles.wasm), with its CPU
# device only and without its optional libraries.
OFF="$OFF CYCLES_EMBREE CYCLES_OSL CYCLES_PATH_GUIDING CYCLES_DEVICE_CUDA CYCLES_DEVICE_OPTIX CYCLES_DEVICE_HIP CYCLES_DEVICE_HIPRT
CYCLES_DEVICE_METAL CYCLES_DEVICE_ONEAPI CYCLES_CUDA_BINARIES CYCLES_HIP_BINARIES CYCLES_ONEAPI_BINARIES CYCLES_HYDRA_RENDER_DELEGATE"
args=()
# What the shipped module builds with (manifest defines); TBB is the manifest's oneTBB. Python is found at the host's
# python3.13, whose headers blender_build.py replaces with the module's CPython's (manifest cpython).
ON="PYTHON BULLET OPENSUBDIV OPENVDB TBB MOD_REMESH CYCLES LIBMV"
for o in $OFF; do args+=("-DWITH_$o=OFF"); done
for o in $ON; do args+=("-DWITH_$o=ON"); done
args+=("-DPYTHON_ROOT_DIR=$(python3.13 -c 'import sys; print(sys.base_prefix)')")
# Motion tracking's Ceres is the manifest's, which blender_build.py gives its sources: the configure only looks for the name.
mkdir -p "$DIR/build-host/ceres"
echo 'add_library(Ceres::ceres INTERFACE IMPORTED)' >"$DIR/build-host/ceres/CeresConfig.cmake"
args+=("-DCeres_DIR=$DIR/build-host/ceres")
cmake -S "$DIR/blender" -B "$DIR/build-host" -G Ninja -DCMAKE_EXPORT_COMPILE_COMMANDS=ON -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ -DWITH_HEADLESS=ON -DWITH_COMPOSITOR_CPU=ON -DWITH_IO_WAVEFRONT_OBJ=ON \
  -DWITH_IO_PLY=ON -DWITH_IO_STL=ON -DWITH_IO_FBX=ON -DOpenColorIO_DIR=/usr/lib/x86_64-linux-gnu/cmake/OpenColorIO "${args[@]}" >/dev/null
echo "configured $DIR/build-host: $(python3 -c "import json,sys; print(len(json.load(open(sys.argv[1]))))" "$DIR/build-host/compile_commands.json") compile commands"
