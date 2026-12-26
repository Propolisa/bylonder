/* SPDX-License-Identifier: Apache-2.0
 * Cycles' GPU kernels (kernel/device/gpu/kernel.h, all of them) as WebGPU compute entry points, after
 * kernel/device/cuda/kernel.cu: Cycles' own functions over global launch parameters. The entries are plain C++
 * functions; wgsl.mjs makes their arguments a uniform block. */
#include "kernel/device/webgpu/compat.h"
#include "kernel/device/webgpu/globals.h"

/* An entry's workgroup size, read from the annotation. */
#define WEBGPU_STRING(x) #x
#define WEBGPU_KERNEL(threads) extern "C" __attribute__((annotate("webgpu_threads=" WEBGPU_STRING(threads))))
#define ccl_gpu_kernel(block_num_threads, thread_num_registers) WEBGPU_KERNEL(block_num_threads)
#define ccl_gpu_kernel_threads(block_num_threads) WEBGPU_KERNEL(block_num_threads)

#define ccl_gpu_kernel_signature(name, ...) void kernel_gpu_##name(__VA_ARGS__)
#define ccl_gpu_kernel_postfix
#define ccl_gpu_kernel_call(x) x
#define ccl_gpu_kernel_within_bounds(i, n) ((i) < (n))

/* A function object of `func`, whose extra parameters are its captured state, as CUDA's compat defines it. */
#define ccl_gpu_kernel_lambda(func, ...) \
  struct KernelLambda { \
    __VA_ARGS__; \
    __device__ int operator()(const int state) \
    { \
      return (func); \
    } \
  } ccl_gpu_kernel_lambda_pass

#include "kernel/device/gpu/kernel.h"

#include "kernel/device/webgpu/oidn.h"

/* The launch's pointers into the atomics buffer (what kernels count or write atomically) and into the heap (what else
 * they write), by their place in it; the others are into the scene. */
#define WEBGPU_MEMBER(name) offsetof(KernelParamsWebGPU, name), sizeof(KernelParamsWebGPU::name)
#define WEBGPU_STATE_MEMBER(name) \
  offsetof(KernelParamsWebGPU, integrator_state) + offsetof(IntegratorStateGPU, name), sizeof(IntegratorStateGPU::name)
extern "C" __attribute__((used)) constexpr uint webgpu_atomic_members[] = {
    WEBGPU_STATE_MEMBER(queue_counter),
    WEBGPU_STATE_MEMBER(sort_key_counter),
    WEBGPU_STATE_MEMBER(next_shadow_path_index),
    WEBGPU_STATE_MEMBER(next_main_path_index),
    WEBGPU_STATE_MEMBER(sort_partition_key_offsets),
};
extern "C" __attribute__((used)) constexpr uint webgpu_heap_members[] = {
    WEBGPU_MEMBER(image_texture_tile_descriptors),
    WEBGPU_MEMBER(image_texture_tile_access_state),
    WEBGPU_MEMBER(integrator_state),
};

extern "C" __attribute__((used)) constexpr uint webgpu_params_layout = kernel_params_layout();
/* Where KernelData counts the scene's shader nodes by type, and says what else it uses (uses.h): what the page puts its
 * kernels together for. */
extern "C" __attribute__((used)) constexpr uint webgpu_usage[] = {offsetof(KernelData, svm_usage), WEBGPU_USES_TABLE};
