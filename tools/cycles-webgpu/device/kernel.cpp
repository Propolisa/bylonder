/* SPDX-License-Identifier: Apache-2.0
 * Cycles' wavefront kernels as WebGPU compute entry points, after kernel/device/metal/kernel.metal: Cycles' kernel
 * functions become methods of a context class holding the launch's data, and each entry fills it and calls Cycles' own
 * kernel function, as kernel/device/gpu/kernel.h does for CUDA. The entries are plain C++ functions; the tool marks
 * them as kernels in the IR for clspv. */
#include "kernel/device/webgpu/compat.h"
#include "kernel/device/webgpu/globals.h"

#include "kernel/tables.h"

class WebGPUKernelContext {
 public:
  KernelParamsWebGPU launch;

#include "kernel/device/webgpu/image.h"

#include "kernel/integrator/state.h"
#include "kernel/integrator/state_flow.h"
#include "kernel/integrator/state_util.h"

#include "kernel/integrator/intersect_closest.h"
#include "kernel/integrator/shade_surface.h"
};

/* Each kernel's bindings: their address spaces are where the tool's inference starts. */
#define WEBGPU_KERNEL_GLOBALS \
  ccl_kernel_constant const KernelData *data, ccl_kernel_global uint *pool, \
      ccl_kernel_global const KernelDataOffsets *offsets, ccl_kernel_global uint *state_pool, \
      ccl_kernel_global const IntegratorStateOffsets *state_offsets

#define WEBGPU_CONTEXT \
  WebGPUKernelContext context; \
  kernel_params_fill(context.launch, \
                     (const KernelData *)data, \
                     (uint *)pool, \
                     (const KernelDataOffsets *)offsets, \
                     (uint *)state_pool, \
                     (const IntegratorStateOffsets *)state_offsets)

/* A wavefront kernel over the paths in path_index_array (when use_path_index is set: WebGPU binds every buffer), as
 * kernel/device/gpu/kernel.h declares it. */
#define WEBGPU_PATH_KERNEL(name) \
  extern "C" void kernel_##name(WEBGPU_KERNEL_GLOBALS, \
                                ccl_kernel_global const int *path_index_array, \
                                ccl_kernel_global float *render_buffer, \
                                const int use_path_index, \
                                const int work_size) \
  { \
    WEBGPU_CONTEXT; \
    const int global_index = get_global_id(0); \
    if (global_index < work_size) { \
      const int state = use_path_index ? path_index_array[global_index] : global_index; \
      context.name(nullptr, state, (float *)render_buffer); \
    } \
  }

WEBGPU_PATH_KERNEL(integrator_intersect_closest)
WEBGPU_PATH_KERNEL(integrator_shade_surface)
