/* SPDX-License-Identifier: Apache-2.0
 * Image textures on WebGPU, inside the kernel's context class as Metal's context_begin.h has them: Cycles' GPU image
 * code (kernel/device/gpu/image.h) reads a texture object through ccl_gpu_image_object_read_2D, which here samples
 * the GPU's texture units, as CUDA's tex2D does. Each format has one array of atlas pages (4096 square, or 8192 where
 * an image needs it), with images shelf-packed in them; the device binds the four arrays and a nearest and a linear
 * sampler to every kernel (textures.mjs gives the kernels them). A texture object is, low word: the image's
 * KernelImageInfo index (16 bits), its page (12), its format (2) and whether pages are 8192 (1); high word: the image's
 * corner in the page (x, then y, 16 bits each). Wrapping, mirroring and clipping are done here; the filtered position
 * is kept half a texel inside the image's rectangle, whose edge texels the device repeats into a one-texel gutter. */

using ccl_gpu_image_object_2D = ccl_uint64;

/* A coordinate in [0, 1) of the image as its extension wraps it; false outside a clipped one. */
ccl_device_inline bool webgpu_image_wrap(const uint extension, ccl_private float &s)
{
  switch (extension) {
    case EXTENSION_REPEAT:
      s -= floorf(s);
      return true;
    case EXTENSION_MIRROR: {
      const float m = s * 0.5f - floorf(s * 0.5f);
      s = 1.0f - fabsf(2.0f * m - 1.0f);
      return true;
    }
    case EXTENSION_CLIP:
      return s >= 0.0f && s <= 1.0f;
    default:
      return true;
  }
}

template<typename T> ccl_device T ccl_gpu_image_object_read_2D(const ccl_gpu_image_object_2D tex, float u, float v);

template<> ccl_device float4 ccl_gpu_image_object_read_2D<float4>(const ccl_gpu_image_object_2D tex, float u, float v)
{
  const KernelImageInfo info = kernel_data_fetch(image_info, tex.lo & 0xffffu);
  if (!webgpu_image_wrap(info.extension, u) || !webgpu_image_wrap(info.extension, v)) {
    return zero_float4();
  }
  const float page_size = (tex.lo >> 30) & 1u ? 8192.0f : 4096.0f;
  const float x0 = float(tex.hi & 0xffffu), y0 = float(tex.hi >> 16);
  const float w = float(info.width), h = float(info.height);
  const float x = clamp(x0 + u * w, x0 + 0.5f, x0 + w - 0.5f), y = clamp(y0 + v * h, y0 + 0.5f, y0 + h - 0.5f);
  const float4 coordinate = make_float4(x / page_size, y / page_size, float((tex.lo >> 16) & 0xfffu), 0.0f);
  const bool nearest = info.interpolation == INTERPOLATION_CLOSEST;
  switch ((tex.lo >> 28) & 3u) {
#define WEBGPU_TEXTURE_CASE(format) \
  case format: \
    return nearest ? webgpu_texture_read_##format##_nearest(coordinate) : \
                     webgpu_texture_read_##format##_linear(coordinate);
    WEBGPU_TEXTURE_CASE(0)
    WEBGPU_TEXTURE_CASE(1)
    WEBGPU_TEXTURE_CASE(2)
    default:
      WEBGPU_TEXTURE_CASE(3)
#undef WEBGPU_TEXTURE_CASE
  }
}

template<> ccl_device float ccl_gpu_image_object_read_2D<float>(const ccl_gpu_image_object_2D tex, float u, float v)
{
  return ccl_gpu_image_object_read_2D<float4>(tex, u, v).x;
}

#include "kernel/device/gpu/image.h"
