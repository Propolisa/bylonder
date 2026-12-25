/* SPDX-License-Identifier: Apache-2.0
 * Kernel globals on WebGPU, as CUDA's (kernel/device/cuda/globals.h): the scene's data, its arrays and the integrator
 * state in one constant (params.h), whose pointers are word offsets into the heap or the atomics buffer (memory.mjs). */
#pragma once

#include "kernel/types.h"

#include "kernel/integrator/state.h"
#include "kernel/util/profiler.h"

#include "util/color.h"
#include "util/types_image.h"

#include "kernel/device/webgpu/params.h"

CCL_NAMESPACE_BEGIN

struct KernelGlobalsGPU {
  int unused[1];
};
using KernelGlobals = const ccl_global KernelGlobalsGPU *;

extern "C" const KernelParamsWebGPU kernel_params;

/* What a scene's kernels are specialized by (as Metal's function constants): whether its shaders use a node type. */
#define SHADER_NODE_TYPE(type) extern "C" const int kernel_data_svm_usage_##type;
#define SHADER_NODE_TYPE_DERIVATIVE(type) SHADER_NODE_TYPE(type) SHADER_NODE_TYPE(type##_DERIVATIVE)
#include "kernel/svm/node_types_template.h"
#include "kernel/device/webgpu/uses.h"

#define kernel_data kernel_params.data
#define kernel_data_fetch(name, index) kernel_params.name[(index)]
#define kernel_data_write(name, index, value) kernel_params.name[(index)] = (value)
#define kernel_data_array(name) (kernel_params.name)
#define kernel_integrator_state kernel_params.integrator_state

CCL_NAMESPACE_END

#include "kernel/device/gpu/image.h"
