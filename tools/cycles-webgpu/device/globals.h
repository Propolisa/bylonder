/* SPDX-License-Identifier: Apache-2.0
 * Kernel globals on WebGPU, after Metal's (kernel/device/metal/globals.h): the kernels run as methods of a context
 * class (context_begin.h) whose `launch` holds the scene's data and the integrator state. WebGPU has no device
 * addresses, so every data array lives in one bound buffer (the pool) at an offset, and the integrator state's arrays
 * in another (the state pool); a kernel's entry fills `launch` with pointers into the two once. KernelData is a
 * uniform buffer. */
#pragma once

#include "kernel/types.h"

#include "kernel/integrator/state.h"
#include "kernel/util/profiler.h"

#include "util/color.h"
#include "util/types_image.h"

CCL_NAMESPACE_BEGIN

/* Offsets (in 4-byte words) of each data array in the pool, uploaded by the host. */
struct KernelDataOffsets {
#define KERNEL_DATA_ARRAY(type, name) uint name;
#include "kernel/data_arrays.h"
};

#define KERNEL_STRUCT_BEGIN_PACKED(parent_struct, feature) KERNEL_STRUCT_BEGIN(parent_struct)
#define KERNEL_STRUCT_MEMBER_PACKED KERNEL_STRUCT_MEMBER
#define KERNEL_STRUCT_VOLUME_STACK_SIZE MAX_VOLUME_STACK_SIZE

/* Offsets (in words) of each integrator state array in the state pool. */
struct IntegratorStateOffsets {
#define KERNEL_STRUCT_BEGIN(name) struct {
#define KERNEL_STRUCT_MEMBER(parent_struct, type, name, feature) uint name;
#define KERNEL_STRUCT_ARRAY_MEMBER KERNEL_STRUCT_MEMBER
#define KERNEL_STRUCT_END(name) \
  } \
  name;
#define KERNEL_STRUCT_END_ARRAY(name, cpu_size, gpu_size) \
  } \
  name[gpu_size];
#include "kernel/integrator/shadow_state_template.h"
#include "kernel/integrator/state_template.h"
#undef KERNEL_STRUCT_BEGIN
#undef KERNEL_STRUCT_MEMBER
#undef KERNEL_STRUCT_ARRAY_MEMBER
#undef KERNEL_STRUCT_END
#undef KERNEL_STRUCT_END_ARRAY
  uint queue_counter;
  uint sort_key_counter[DEVICE_GPU_KERNEL_INTEGRATOR_NUM];
  uint next_shadow_path_index;
  uint next_main_path_index;
  uint sort_partition_key_offsets;
  uint sort_partition_divisor;
};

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
#define INTEGRATOR_STATE_ARRAY(state, nested_struct, array_index, member)   ((decltype(launch.integrator_state.nested_struct[0].member))(launch.state_pool +                                                                launch.state_offsets->nested_struct[array_index]                                                                    .member))[state]
#define INTEGRATOR_STATE_ARRAY_WRITE INTEGRATOR_STATE_ARRAY
#define WEBGPU_STATE_ARRAY_POINTER(nested_struct, index, member)   ((decltype(launch.integrator_state.nested_struct[0].member))(launch.state_pool +                                                                launch.state_offsets->nested_struct[index].member))

struct KernelGlobalsGPU {
  int unused[1];
};
using KernelGlobals = const ccl_global KernelGlobalsGPU *;

#define kernel_data (*launch.data)
#define kernel_data_fetch(name, index) launch.name[(index)]
#define kernel_data_array(name) launch.name
#define kernel_integrator_state launch.integrator_state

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
                                          ccl_global const IntegratorStateOffsets *state)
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
#define KERNEL_STRUCT_ARRAY_MEMBER(parent_struct, type, name, feature)
#define KERNEL_STRUCT_END(name)
#define KERNEL_STRUCT_END_ARRAY(name, cpu_size, gpu_size)
#include "kernel/integrator/shadow_state_template.h"
#include "kernel/integrator/state_template.h"
#undef KERNEL_STRUCT_BEGIN
#undef KERNEL_STRUCT_MEMBER
#undef KERNEL_STRUCT_ARRAY_MEMBER
#undef KERNEL_STRUCT_END
#undef KERNEL_STRUCT_END_ARRAY
  s.queue_counter = pool_array<IntegratorQueueCounter>(state_pool, state->queue_counter);
  for (int i = 0; i < DEVICE_GPU_KERNEL_INTEGRATOR_NUM; i++) {
    s.sort_key_counter[i] = pool_array<int>(state_pool, state->sort_key_counter[i]);
  }
  s.next_shadow_path_index = pool_array<int>(state_pool, state->next_shadow_path_index);
  s.next_main_path_index = pool_array<int>(state_pool, state->next_main_path_index);
  s.sort_partition_key_offsets = pool_array<int>(state_pool, state->sort_partition_key_offsets);
  s.sort_partition_divisor = state->sort_partition_divisor;
}

CCL_NAMESPACE_END
