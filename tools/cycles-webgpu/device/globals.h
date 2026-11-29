/* SPDX-License-Identifier: Apache-2.0
 * Kernel globals on WebGPU, after Metal's (kernel/device/metal/globals.h): the kernels run as methods of a context
 * class (context_begin.h) whose `launch` holds the scene's data and the integrator state. WebGPU has no device
 * addresses, so the device keeps every array in one buffer, the heap (offsets.h), bound for plain reads and writes (as
 * the pool and the state pool) and for atomic ones (the counters); a kernel's entry fills `launch` with pointers into
 * it once. KernelData is a read-only storage buffer. */
#pragma once

#include "kernel/types.h"

#include "kernel/integrator/state.h"
#include "kernel/util/profiler.h"

#include "util/color.h"
#include "util/types_image.h"

#include "kernel/device/webgpu/offsets.h"

CCL_NAMESPACE_BEGIN

struct KernelParamsWebGPU {
#define KERNEL_DATA_ARRAY(type, name) ccl_global const type *name;
#define KERNEL_DATA_ARRAY_WRITABLE(type, name) ccl_global type *name;
#include "kernel/data_arrays.h"
  IntegratorStateGPU integrator_state;
  const KernelData *data;
  /* Arrays of state arrays (the volume stack) are indexed at run time, so they are found from these at each access
   * rather than kept as arrays of pointers, which WebGPU cannot hold. */
  uint *state_pool;
  const IntegratorStateOffsets *state_offsets;
  /* The data pool itself, for image pixels (device/image.h). */
  uint *pool;
};

#undef INTEGRATOR_STATE_ARRAY
#undef INTEGRATOR_STATE_ARRAY_WRITE
#define INTEGRATOR_STATE_ARRAY(state, nested_struct, array_index, member) \
  WEBGPU_STATE_ARRAY_POINTER(nested_struct, array_index, member)[state]
#define INTEGRATOR_STATE_ARRAY_WRITE INTEGRATOR_STATE_ARRAY
#define WEBGPU_STATE_ARRAY_POINTER(nested_struct, index, member) \
  ((decltype(webgpu_launch.integrator_state.nested_struct[0].member))( \
      webgpu_launch.state_pool + webgpu_launch.state_offsets->nested_struct[index].member))

struct KernelGlobalsGPU {
  int unused[1];
};
using KernelGlobals = const ccl_global KernelGlobalsGPU *;

/* The launch inside the context's methods; the kernels' own code reaches it through their context (context_end.h). */
#define webgpu_launch launch
#define kernel_data (*webgpu_launch.data)
#define kernel_data_fetch(name, index) webgpu_launch.name[(index)]
#define kernel_data_array(name) webgpu_launch.name
#define kernel_data_write(name, index, value) (webgpu_launch.name[(index)] = (value))
#define kernel_integrator_state webgpu_launch.integrator_state

/* The host allocates every array, so none is null: a pointer chosen between a buffer and null is one WebGPU cannot
 * hold. */
template<typename T> ccl_device_inline ccl_global T *pool_array(ccl_global uint *pool, const uint offset)
{
  return (ccl_global T *)(pool + offset);
}

/* `launch` for a kernel, from its bound buffers. */
ccl_device_inline void kernel_params_fill(ccl_private KernelParamsWebGPU &launch,
                                          const KernelData *data,
                                          ccl_global uint *pool,
                                          ccl_global const KernelDataOffsets *offsets,
                                          ccl_global uint *state_pool,
                                          ccl_global const IntegratorStateOffsets *state,
                                          ccl_global uint *counters)
{
  launch.data = data;
#define KERNEL_DATA_ARRAY(type, name) launch.name = pool_array<type>(pool, offsets->name);
#include "kernel/data_arrays.h"
  launch.pool = pool;
  launch.state_pool = state_pool;
  launch.state_offsets = state;
  ccl_private IntegratorStateGPU &s = launch.integrator_state;
#define KERNEL_STRUCT_BEGIN(name)
#define KERNEL_STRUCT_MEMBER(parent_struct, type, name, feature) \
  s.parent_struct.name = pool_array<type>(state_pool, state->parent_struct.name);
#define KERNEL_STRUCT_BEGIN_PACKED(parent_struct, feature)
#define KERNEL_STRUCT_MEMBER_PACKED KERNEL_STRUCT_MEMBER
#define KERNEL_STRUCT_ARRAY_MEMBER(parent_struct, type, name, feature)
#define KERNEL_STRUCT_END(name)
#define KERNEL_STRUCT_END_ARRAY(name, cpu_size, gpu_size)
#include "kernel/integrator/shadow_state_template.h"
#include "kernel/integrator/state_template.h"
#undef KERNEL_STRUCT_BEGIN
#undef KERNEL_STRUCT_MEMBER
#undef KERNEL_STRUCT_BEGIN_PACKED
#undef KERNEL_STRUCT_MEMBER_PACKED
#undef KERNEL_STRUCT_ARRAY_MEMBER
#undef KERNEL_STRUCT_END
#undef KERNEL_STRUCT_END_ARRAY
  s.queue_counter = pool_array<IntegratorQueueCounter>(counters, state->queue_counter);
  for (int i = 0; i < DEVICE_GPU_KERNEL_INTEGRATOR_NUM; i++) {
    s.sort_key_counter[i] = pool_array<int>(counters, state->sort_key_counter[i]);
  }
  s.next_shadow_path_index = pool_array<int>(counters, state->next_shadow_path_index);
  s.next_main_path_index = pool_array<int>(counters, state->next_main_path_index);
  s.sort_partition_key_offsets = pool_array<int>(counters, state->sort_partition_key_offsets);
  s.sort_partition_divisor = state->sort_partition_divisor;
}

/* Placeholders the tool replaces with a sample of the format's array, with the nearest or the linear sampler, at a
 * normalized position and a layer (coordinate x, y, layer). */
#define WEBGPU_TEXTURE_READS(format) \
  extern "C" float4 webgpu_texture_read_##format##_nearest(float4 coordinate); \
  extern "C" float4 webgpu_texture_read_##format##_linear(float4 coordinate);
WEBGPU_TEXTURE_READS(0)
WEBGPU_TEXTURE_READS(1)
WEBGPU_TEXTURE_READS(2)
WEBGPU_TEXTURE_READS(3)
#undef WEBGPU_TEXTURE_READS

CCL_NAMESPACE_END
