/* SPDX-License-Identifier: Apache-2.0
 * Closes the WebGPU kernel context class, as kernel/device/metal/context_end.h closes Metal's: the kernels' own code in
 * kernel/device/gpu/kernel.h reaches the launch's data through the context their entry made. */
}; /* WebGPUKernelContext */

#undef webgpu_launch
#define webgpu_launch context.launch
