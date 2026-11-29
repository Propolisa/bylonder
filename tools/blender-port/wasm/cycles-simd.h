/* Included first in each source of Cycles' side module (blender_build.py, CYCLES_PIC): Cycles' SSE4.2 kernel on
 * WebAssembly SIMD, as its Arm build runs that kernel on Neon (util/optimization.h). SIMDe gives SSE's intrinsics on
 * simd128, which util/simd.h finds no header for on wasm32. */
#pragma once

#define __KERNEL_SSE__
#define __KERNEL_SSE2__
#define __KERNEL_SSE3__
#define __KERNEL_SSE42__

#define SIMDE_ENABLE_NATIVE_ALIASES
#include <simde/x86/sse4.2.h>
