/* SPDX-License-Identifier: Apache-2.0
 * Cycles' GPU kernels (kernel/device/gpu/kernel.h, all of them) as WebGPU compute entry points, after
 * kernel/device/metal/kernel.metal: Cycles' kernel functions are methods of a context class holding the launch's data
 * (context_begin.h), and each kernel's entry fills it before running the kernel's own code. The entries are plain C++
 * functions with flat pointers; the tool gives their pointer arguments the global address space and marks them as
 * kernels in the IR for clspv. */
#include "kernel/device/webgpu/compat.h"
#include "kernel/device/webgpu/globals.h"

/* Each kernel's buffers, before the kernel's own arguments: KernelData, the heap (data arrays and the integrator state),
 * the data arrays' offsets, the atomics buffer (what kernels count or accumulate atomically) and the state's offsets.
 * The kernel's own pointer arguments become offsets into the heap or the atomics buffer (heap-arguments.mjs). */
#define WEBGPU_KERNEL_GLOBALS \
  const KernelData *webgpu_data, uint *webgpu_heap, const KernelDataOffsets *webgpu_offsets, uint *webgpu_atomics, \
      const IntegratorStateOffsets *webgpu_state_offsets

/* An entry's workgroup size, which the tool reads from the annotation and gives clspv as the kernel's required one. */
#define WEBGPU_STRING(x) #x
#define WEBGPU_KERNEL(threads) extern "C" __attribute__((annotate("webgpu_threads=" WEBGPU_STRING(threads))))
#define ccl_gpu_kernel(block_num_threads, thread_num_registers) WEBGPU_KERNEL(block_num_threads)
#define ccl_gpu_kernel_threads(block_num_threads) WEBGPU_KERNEL(block_num_threads)

/* An entry's start: the context, filled from the buffers. kernel.h's body follows as a block, which postfix closes. */
#define ccl_gpu_kernel_signature(name, ...) \
  void kernel_gpu_##name(WEBGPU_KERNEL_GLOBALS, __VA_ARGS__) \
  { \
    WebGPUKernelContext context; \
    kernel_params_fill( \
        context.launch, webgpu_data, webgpu_heap, webgpu_offsets, webgpu_heap, webgpu_state_offsets, webgpu_atomics);
#define ccl_gpu_kernel_postfix }
#define ccl_gpu_kernel_call(x) context.x
#define ccl_gpu_kernel_within_bounds(i, n) ((i) < (n))

/* A function object of `func`, whose extra parameters are its captured state, as Metal's compat defines it. */
#define ccl_gpu_kernel_lambda(func, ...) \
  struct KernelLambda { \
    KernelLambda(WebGPUKernelContext &_context) : context(_context) {} \
    WebGPUKernelContext &context; \
    __VA_ARGS__; \
    int operator()(const int state) const \
    { \
      return (func); \
    } \
  } ccl_gpu_kernel_lambda_pass(context)

#include "kernel/device/gpu/kernel.h"
