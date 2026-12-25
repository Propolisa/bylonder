/* SPDX-License-Identifier: Apache-2.0
 * The launch's constants, which the WebGPU device (wasm/cycles-webgpu.cc) fills and the kernels read: KernelData, the
 * scene's arrays and the integrator state, as CUDA's kernel_params are. The device and the kernels both include this;
 * device pointers are 32 bits in both. */
#pragma once

#include "closures.h"

CCL_NAMESPACE_BEGIN

struct KernelParamsWebGPU {
  KernelData data;
#define KERNEL_DATA_ARRAY(type, name) const type *name;
#define KERNEL_DATA_ARRAY_WRITABLE(type, name) type *name;
#include "kernel/data_arrays.h"
  IntegratorStateGPU integrator_state;
};

/* A number that changes with the place or size of any of KernelData's members or of the scene's structs, and with the
 * order of the node types and of the BSDFs' parts, which are told by their place, so a device and kernels built from
 * different sources are told apart. */
constexpr uint kernel_params_layout()
{
  uint hash = 2166136261u;
  const auto mix = [&hash](const uint value) { hash = (hash ^ value) * 16777619u; };
  const auto mix_name = [&mix](const char *name) {
    for (; *name; name++) {
      mix(uint(*name));
    }
    mix(0);
  };
#define SHADER_NODE_TYPE(name) mix_name(#name);
#define SHADER_NODE_TYPE_DERIVATIVE(name) mix_name(#name);
#include "kernel/svm/node_types_template.h"
#define WEBGPU_CLOSURE_NAME(name) mix_name(#name);
  WEBGPU_CLOSURES(WEBGPU_CLOSURE_NAME)
#undef WEBGPU_CLOSURE_NAME
#define KERNEL_STRUCT_BEGIN(name, parent) mix(offsetof(KernelData, parent));
#define KERNEL_STRUCT_MEMBER(parent, type, name) mix(offsetof(KernelData, parent.name));
#include "kernel/data_template.h"
#define KERNEL_DATA_ARRAY(type, name) \
  mix(offsetof(KernelParamsWebGPU, name)); \
  mix(sizeof(type));
#define KERNEL_DATA_ARRAY_WRITABLE(type, name) mix(offsetof(KernelParamsWebGPU, name));
#include "kernel/data_arrays.h"
  mix(offsetof(KernelParamsWebGPU, integrator_state));
  mix(sizeof(KernelParamsWebGPU));
  mix(sizeof(KernelWorkTile));
  mix(sizeof(KernelFilmConvert));
  mix(sizeof(KernelShaderEvalInput));
  return hash;
}

CCL_NAMESPACE_END
