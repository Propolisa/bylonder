/* SPDX-FileCopyrightText: 2009-2010 Sony Pictures Imageworks Inc., et al. All Rights Reserved.
 * SPDX-FileCopyrightText: 2011-2022 Blender Foundation
 *
 * SPDX-License-Identifier: BSD-3-Clause AND Apache-2.0
 *
 * In place of kernel/svm/noise.h and kernel/svm/fractal_noise.h: the same Perlin noise and fractals of it, each written
 * once with its number of dimensions and its type as arguments (the noise adapted, as Cycles', from Open Shading
 * Language). GPU compilers write every call out, and Cycles' code calls a noise of 2 to 16 corners from each of 20
 * fractals up to three times: a shader with one Noise Texture took DXC 15 seconds, now 2.6. */
#pragma once

#include "util/hash.h"
#include "util/math.h"
#include "util/types.h"

#include "kernel/svm/node_types.h"

CCL_NAMESPACE_BEGIN

ccl_device_inline uint webgpu_noise_hash(const int4 cell, const int dimensions)
{
  switch (dimensions) {
    case 1:
      return hash_uint(cell.x);
    case 2:
      return hash_uint2(cell.x, cell.y);
    case 3:
      return hash_uint3(cell.x, cell.y, cell.z);
    default:
      return hash_uint4(cell.x, cell.y, cell.z, cell.w);
  }
}

ccl_device_inline float webgpu_noise_signed(const float value, const uint negative)
{
  return negative ? -value : value;
}

/* grad1 to grad4: a corner's gradient, picked by its hash, along `d`. */
ccl_device_inline float webgpu_noise_gradient(const uint hash, const float4 d, const int dimensions)
{
  if (dimensions == 1) {
    return webgpu_noise_signed(float(1u + (hash & 7u)), hash & 8u) * d.x;
  }
  float u, v, s = 0.0f;
  if (dimensions == 2) {
    const uint h = hash & 7u;
    u = h < 4u ? d.x : d.y;
    v = 2.0f * (h < 4u ? d.y : d.x);
  }
  else if (dimensions == 3) {
    const uint h = hash & 15u;
    u = h < 8u ? d.x : d.y;
    v = h < 4u ? d.y : (h == 12u || h == 14u) ? d.x : d.z;
  }
  else {
    const uint h = hash & 31u;
    u = h < 24u ? d.x : d.y;
    v = h < 16u ? d.y : d.z;
    s = h < 8u ? d.z : d.w;
  }
  return webgpu_noise_signed(u, hash & 1u) + webgpu_noise_signed(v, hash & 2u) + webgpu_noise_signed(s, hash & 4u);
}

/* snoise_1d to snoise_4d of `p`'s first `dimensions` coordinates. */
ccl_device_noinline float webgpu_snoise(float4 p, const int dimensions)
{
  p = fmod(p, 100000.0f) + 0.5f * mask(fabs(p) >= make_float4(1000000.0f), one_float4());
  const float4 cell = floor(p), f = p - cell;
  const float4 to = f * f * f * (f * (f * 6.0f - 15.0f) + 10.0f), from = one_float4() - to;
  const int4 corner = make_int4(cell);
  float sum = 0.0f;
  for (int i = 0; i < (1 << dimensions); i++) {
    const int4 at = make_int4(i & 1, (i >> 1) & 1, (i >> 2) & 1, i >> 3);
    const float weight = (at.x ? to.x : from.x) * (dimensions < 2 ? 1.0f : at.y ? to.y : from.y) *
                         (dimensions < 3 ? 1.0f : at.z ? to.z : from.z) * (dimensions < 4 ? 1.0f : at.w ? to.w : from.w);
    sum += weight * webgpu_noise_gradient(webgpu_noise_hash(corner + at, dimensions), f - make_float4(at), dimensions);
  }
  return sum * (dimensions == 1 ? 0.2500f : dimensions == 2 ? 0.6616f : dimensions == 3 ? 0.9820f : 0.8344f);
}

/* noise_fbm, noise_multi_fractal, noise_hybrid_multi_fractal, noise_ridged_multi_fractal and noise_hetero_terrain: one
 * loop over the octaves, the last of them by the part of it `detail` has. */
ccl_device_noinline float webgpu_fractal_noise(float4 p,
                                               const int dimensions,
                                               const int type,
                                               const float detail,
                                               const float roughness,
                                               const float lacunarity,
                                               const float offset,
                                               const float gain,
                                               const bool normalize)
{
  const int whole = float_to_int(detail);
  const float part = detail - floorf(detail);
  const bool ridged = type == NODE_NOISE_RIDGED_MULTIFRACTAL;
  const int octaves = whole + (part != 0.0f && !ridged ? 2 : 1);

  float amplitude = ridged || type == NODE_NOISE_HETERO_TERRAIN ? roughness : 1.0f;
  float value = type == NODE_NOISE_MULTIFRACTAL ? 1.0f : 0.0f;
  float weight = 1.0f, signal = 0.0f, total = 0.0f;

  for (int i = 0; i < octaves; i++) {
    const float share = i > whole ? part : 1.0f;
    if (type == NODE_NOISE_HYBRID_MULTIFRACTAL && !(weight > 0.001f)) {
      break;
    }
    const float noise = webgpu_snoise(p, dimensions);
    switch (type) {
      case NODE_NOISE_FBM: {
        const float sum = value + noise * amplitude;
        if (i > whole) {
          return normalize ? mix(0.5f * value / total + 0.5f, 0.5f * sum / (total + amplitude) + 0.5f, part) :
                             mix(value, sum, part);
        }
        value = sum;
        total += amplitude;
        break;
      }
      case NODE_NOISE_MULTIFRACTAL:
        value *= share * amplitude * noise + 1.0f;
        break;
      case NODE_NOISE_HYBRID_MULTIFRACTAL:
        weight = fminf(weight, 1.0f);
        signal = (noise + offset) * amplitude;
        value += share * weight * signal;
        weight *= gain * signal;
        break;
      case NODE_NOISE_RIDGED_MULTIFRACTAL:
        weight = i == 0 ? 1.0f : saturatef(signal * gain);
        signal = sqr(offset - fabsf(noise)) * weight;
        value += i == 0 ? signal : signal * amplitude;
        break;
      default:
        value += i == 0 ? offset + noise : share * (noise + offset) * amplitude * value;
        break;
    }
    /* The first octave of these two is not scaled. */
    if (i > 0 || !(ridged || type == NODE_NOISE_HETERO_TERRAIN)) {
      amplitude *= roughness;
    }
    p *= lacunarity;
  }
  return type == NODE_NOISE_FBM && normalize ? 0.5f * value / total + 0.5f : value;
}

ccl_device_inline float noise_fbm(
    const float3 p, const float detail, const float roughness, const float lacunarity, const bool normalize)
{
  return webgpu_fractal_noise(
      make_float4(p, 0.0f), 3, NODE_NOISE_FBM, detail, roughness, lacunarity, 0.0f, 0.0f, normalize);
}

CCL_NAMESPACE_END
