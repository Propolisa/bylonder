/* SPDX-License-Identifier: Apache-2.0
 * In place of kernel/device/gpu/image.h: image textures read from a buffer that has their pixels as the host has them
 * (wasm/cycles-webgpu.cc image_copy_to), wrapped and interpolated here as Cycles' CPU kernels do
 * (kernel/device/cpu/image.h). WebGPU binds a fixed number of textures of one size and format each, so textures would
 * have to share pages, with their edges, wrapping and sizes made up for. */
#pragma once

#include "kernel/globals.h"
#include "kernel/util/image_2d.h"
#include "util/defines.h"
#include "util/half.h"
#include "util/types_image.h"

CCL_NAMESPACE_BEGIN

/* A word of the images' pixels. */
extern "C" __attribute__((const)) uint webgpu_image_word(uint at);

/* A texel's coordinate as the image's extension wraps it; negative outside a clipped one. */
ccl_device_inline int webgpu_image_wrap(const uint extension, const int x, const int size)
{
  switch (extension) {
    case EXTENSION_REPEAT: {
      const int m = x % size;
      return m < 0 ? m + size : m;
    }
    case EXTENSION_CLIP:
      return x < size ? x : -1;
    case EXTENSION_MIRROR: {
      const int m = abs(x + (x < 0)) % (2 * size);
      return m >= size ? 2 * size - m - 1 : m;
    }
    default:
      return clamp(x, 0, size - 1);
  }
}

ccl_device_inline float2 webgpu_image_halves(const uint word)
{
  return make_float2(half_to_float_image(half(word & 0xffffu)), half_to_float_image(half(word >> 16)));
}
ccl_device_inline float2 webgpu_image_shorts(const uint word)
{
  return make_float2(float(word & 0xffffu), float(word >> 16)) * (1.0f / 65535.0f);
}

ccl_device_noinline float4 webgpu_image_texel(const ccl_global KernelImageInfo &info, const int px, const int py)
{
  const int x = webgpu_image_wrap(info.extension, px, info.width);
  const int y = webgpu_image_wrap(info.extension, py, info.height);
  if (x < 0 || y < 0) {
    return zero_float4();
  }
  const uint from = uint(info.data), at = uint(y) * info.width + uint(x);
  float value;
  switch (info.data_type) {
    case IMAGE_DATA_TYPE_BYTE4: {
      const uint word = webgpu_image_word(from + at);
      return make_float4(float(word & 0xffu), float((word >> 8) & 0xffu), float((word >> 16) & 0xffu), float(word >> 24)) *
             (1.0f / 255.0f);
    }
    case IMAGE_DATA_TYPE_FLOAT4:
      return make_float4(as_float(webgpu_image_word(from + at * 4)),
                         as_float(webgpu_image_word(from + at * 4 + 1)),
                         as_float(webgpu_image_word(from + at * 4 + 2)),
                         as_float(webgpu_image_word(from + at * 4 + 3)));
    case IMAGE_DATA_TYPE_HALF4: {
      const float2 xy = webgpu_image_halves(webgpu_image_word(from + at * 2));
      const float2 zw = webgpu_image_halves(webgpu_image_word(from + at * 2 + 1));
      return make_float4(xy.x, xy.y, zw.x, zw.y);
    }
    case IMAGE_DATA_TYPE_USHORT4: {
      const float2 xy = webgpu_image_shorts(webgpu_image_word(from + at * 2));
      const float2 zw = webgpu_image_shorts(webgpu_image_word(from + at * 2 + 1));
      return make_float4(xy.x, xy.y, zw.x, zw.y);
    }
    case IMAGE_DATA_TYPE_BYTE:
      value = float((webgpu_image_word(from + (at >> 2)) >> ((at & 3u) * 8)) & 0xffu) * (1.0f / 255.0f);
      break;
    case IMAGE_DATA_TYPE_HALF: {
      const float2 pair = webgpu_image_halves(webgpu_image_word(from + (at >> 1)));
      value = (at & 1u) ? pair.y : pair.x;
      break;
    }
    case IMAGE_DATA_TYPE_USHORT: {
      const float2 pair = webgpu_image_shorts(webgpu_image_word(from + (at >> 1)));
      value = (at & 1u) ? pair.y : pair.x;
      break;
    }
    default:
      value = as_float(webgpu_image_word(from + at));
      break;
  }
  return make_float4(value, value, value, 1.0f);
}

/* The weights of the texels a position lies between, `t` of the way from the first of a pair to the second: nearest,
 * linear, or those of a cubic B-spline. */
ccl_device_inline float4 webgpu_image_weights(const uint interpolation, const float t)
{
  switch (interpolation) {
    case INTERPOLATION_CLOSEST:
      return make_float4(0.0f, 1.0f, 0.0f, 0.0f);
    case INTERPOLATION_LINEAR:
      return make_float4(0.0f, 1.0f - t, t, 0.0f);
    default:
      return make_float4((((-1.0f / 6.0f) * t + 0.5f) * t - 0.5f) * t + (1.0f / 6.0f),
                         ((0.5f * t - 1.0f) * t) * t + (2.0f / 3.0f),
                         ((-0.5f * t + 0.5f) * t + 0.5f) * t + (1.0f / 6.0f),
                         (1.0f / 6.0f) * t * t * t);
  }
}

ccl_device_noinline float4 kernel_image_interp(KernelGlobals kg,
                                               ccl_private ShaderData *sd,
                                               const int image_texture_id,
                                               dual2 uv)
{
  if (image_texture_id == KERNEL_IMAGE_NONE) {
    return IMAGE_MISSING_RGBA;
  }
  const ccl_global KernelImageTexture &tex = kernel_data_fetch(image_textures, image_texture_id);
  if (tex.image_info_id == KERNEL_IMAGE_NONE) {
    return IMAGE_MISSING_RGBA;
  }
  const ccl_global KernelImageInfo &info = kernel_data_fetch(image_info, tex.image_info_id);

  if (uint(info.data) == 0) {
    return zero_float4();
  }

  const uint interpolation = info.interpolation;
  const float center = interpolation == INTERPOLATION_CLOSEST ? 0.0f : 0.5f;
  const float x = uv.val.x * float(info.width) - center, y = uv.val.y * float(info.height) - center;
  const float4 column = webgpu_image_weights(interpolation, x - floorf(x));
  const float4 row = webgpu_image_weights(interpolation, y - floorf(y));
  const int px = float_to_int(floorf(x)) - 1, py = float_to_int(floorf(y)) - 1;
  float4 sum = zero_float4();
  for (int i = 0; i < 16; i++) {
    const float weight = column[i & 3] * row[i >> 2];
    if (weight != 0.0f) {
      sum += weight * webgpu_image_texel(info, px + (i & 3), py + (i >> 2));
    }
  }
  return sum;
}

ccl_device_forceinline float4 kernel_image_interp_with_udim(KernelGlobals kg,
                                                            ccl_private ShaderData *sd,
                                                            const int udim_id,
                                                            dual2 uv)
{
  const int image_texture_id = kernel_image_udim_map(kg, udim_id, uv.val);
  if (image_texture_id == KERNEL_IMAGE_NONE) {
    return IMAGE_MISSING_RGBA;
  }
  return kernel_image_interp(kg, sd, image_texture_id, uv);
}

CCL_NAMESPACE_END
