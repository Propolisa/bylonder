/* SPDX-License-Identifier: Apache-2.0
 * Where a WebGPU kernel finds its arrays: WebGPU has no device addresses, so the device (WebGPUDevice, in the module)
 * keeps all its memory in one buffer, the heap, and gives the kernels each array's offset in it. The device and the
 * kernels both include this, so they agree on the layout. */
#pragma once

CCL_NAMESPACE_BEGIN

/* Offsets (in 4-byte words) of each data array in the heap. */
struct KernelDataOffsets {
#define KERNEL_DATA_ARRAY(type, name) uint name;
#include "kernel/data_arrays.h"
};

/* Offsets (in words) of each integrator state array in the heap. */
struct IntegratorStateOffsets {
#define KERNEL_STRUCT_BEGIN(name) struct {
#define KERNEL_STRUCT_BEGIN_PACKED(parent_struct, feature) KERNEL_STRUCT_BEGIN(parent_struct)
#define KERNEL_STRUCT_MEMBER(parent_struct, type, name, feature) uint name;
#define KERNEL_STRUCT_MEMBER_PACKED KERNEL_STRUCT_MEMBER
#define KERNEL_STRUCT_ARRAY_MEMBER KERNEL_STRUCT_MEMBER
#define KERNEL_STRUCT_END(name) \
  } \
  name;
#define KERNEL_STRUCT_END_ARRAY(name, cpu_size, gpu_size) \
  } \
  name[gpu_size];
#define KERNEL_STRUCT_VOLUME_STACK_SIZE MAX_VOLUME_STACK_SIZE
#include "kernel/integrator/shadow_state_template.h"
#include "kernel/integrator/state_template.h"
#undef KERNEL_STRUCT_BEGIN
#undef KERNEL_STRUCT_BEGIN_PACKED
#undef KERNEL_STRUCT_MEMBER
#undef KERNEL_STRUCT_MEMBER_PACKED
#undef KERNEL_STRUCT_ARRAY_MEMBER
#undef KERNEL_STRUCT_END
#undef KERNEL_STRUCT_END_ARRAY
#undef KERNEL_STRUCT_VOLUME_STACK_SIZE
  /* What kernels count atomically, read through the heap bound as atomic words. */
  uint queue_counter;
  uint sort_key_counter[DEVICE_GPU_KERNEL_INTEGRATOR_NUM];
  uint next_shadow_path_index;
  uint next_main_path_index;
  uint sort_partition_key_offsets;
  uint sort_partition_divisor;
};

CCL_NAMESPACE_END
