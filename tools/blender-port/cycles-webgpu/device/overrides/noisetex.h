/* SPDX-FileCopyrightText: 2011-2022 Blender Foundation
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * In place of kernel/svm/noisetex.h: the Noise Texture node over overrides/fractal_noise.h, its dimensions, distortion
 * and color components loops rather than copies. */
#pragma once

#include "kernel/svm/fractal_noise.h"
#include "kernel/svm/node_types.h"
#include "kernel/svm/util.h"

CCL_NAMESPACE_BEGIN

/* random_float_offset to random_float4_offset: what is added to a coordinate for the noise of another seed. */
ccl_device_noinline float4 webgpu_noise_offset(const float seed, const int dimensions)
{
  if (dimensions == 1) {
    return make_float4(100.0f + hash_float_to_float(seed) * 100.0f, 0.0f, 0.0f, 0.0f);
  }
  float4 offset = zero_float4();
  for (int i = 0; i < dimensions; i++) {
    const float value = 100.0f + hash_float2_to_float(make_float2(seed, float(i))) * 100.0f;
    offset += value * make_float4(float(i == 0), float(i == 1), float(i == 2), float(i == 3));
  }
  return offset;
}

ccl_device_noinline void svm_node_tex_noise(ccl_private float *ccl_restrict stack,
                                            const ccl_global SVMNodeTexNoise &ccl_restrict node)
{
  const float3 vector = stack_load_float3(stack, node.vector) * stack_load(stack, node.scale);
  const float w = stack_load(stack, node.w) * stack_load(stack, node.scale);
  const float detail = clamp(stack_load(stack, node.detail), 0.0f, 15.0f);
  const float roughness = fmaxf(stack_load(stack, node.roughness), 0.0f);
  const float lacunarity = stack_load(stack, node.lacunarity);
  const float offset = stack_load(stack, node.offset);
  const float gain = stack_load(stack, node.gain);
  const float distortion = stack_load(stack, node.distortion);
  const int dimensions = node.dimensions;

  float4 p = dimensions == 1 ? make_float4(w, 0.0f, 0.0f, 0.0f) :
                               make_float4(vector.x, vector.y, dimensions > 2 ? vector.z : 0.0f, dimensions > 3 ? w : 0.0f);
  if (distortion != 0.0f) {
    float4 moved = zero_float4();
    for (int i = 0; i < dimensions; i++) {
      const float by = webgpu_snoise(p + webgpu_noise_offset(float(i), dimensions), dimensions) * distortion;
      moved += by * make_float4(float(i == 0), float(i == 1), float(i == 2), float(i == 3));
    }
    p += moved;
  }

  float3 color = zero_float3();
  const int components = stack_valid(node.color_offset) ? 3 : 1;
  for (int i = 0; i < components; i++) {
    const float4 at = i == 0 ? p : p + webgpu_noise_offset(float(dimensions + i - 1), dimensions);
    const float value = webgpu_fractal_noise(
        at, dimensions, node.noise_type, detail, roughness, lacunarity, offset, gain, node.normalize);
    color += value * make_float3(float(i == 0), float(i == 1), float(i == 2));
  }

  if (stack_valid(node.value_offset)) {
    stack_store_float(stack, node.value_offset, color.x);
  }
  if (stack_valid(node.color_offset)) {
    stack_store_float3(stack, node.color_offset, color);
  }
}

CCL_NAMESPACE_END
