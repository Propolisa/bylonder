/* SPDX-License-Identifier: Apache-2.0
 * Image textures on WebGPU, inside the kernel's context class as Metal's context_begin.h has them: Cycles' GPU image
 * code (kernel/device/gpu/image.h) reads a texture object through ccl_gpu_image_object_read_2D, which here samples
 * the pixels the host put in the data pool, as a GPU's texture unit would (closest or bilinear, by the image's
 * extension). A texture object is the image's pool offset (low word) and its KernelImageInfo index (high word). */

using ccl_gpu_image_object_2D = ccl_uint64;

/* The texel (x, y) of an image, or zero outside a clipped one. */
ccl_device float4 webgpu_image_texel(const KernelImageInfo &info, const uint offset, int x, int y)
{
  const int width = int(info.width), height = int(info.height);
  switch (info.extension) {
    case EXTENSION_REPEAT:
      x = ((x % width) + width) % width;
      y = ((y % height) + height) % height;
      break;
    case EXTENSION_MIRROR: {
      const int px = ((x % (2 * width)) + 2 * width) % (2 * width);
      const int py = ((y % (2 * height)) + 2 * height) % (2 * height);
      x = px < width ? px : 2 * width - 1 - px;
      y = py < height ? py : 2 * height - 1 - py;
      break;
    }
    case EXTENSION_CLIP:
      if (x < 0 || y < 0 || x >= width || y >= height) {
        return zero_float4();
      }
      break;
    default:
      x = clamp(x, 0, width - 1);
      y = clamp(y, 0, height - 1);
  }
  const uint index = uint(y) * info.width + uint(x);
  const ccl_global uint *words = webgpu_launch.pool + offset;
  switch (info.data_type) {
    case IMAGE_DATA_TYPE_FLOAT4: {
      const ccl_global uint *t = words + index * 4;
      return make_float4(as_float(t[0]), as_float(t[1]), as_float(t[2]), as_float(t[3]));
    }
    case IMAGE_DATA_TYPE_HALF4:
    case IMAGE_DATA_TYPE_USHORT4: {
      const uint a = words[index * 2], b = words[index * 2 + 1];
      if (info.data_type == IMAGE_DATA_TYPE_HALF4) {
        return make_float4(__half2float(half(a & 0xffffu)),
                           __half2float(half(a >> 16)),
                           __half2float(half(b & 0xffffu)),
                           __half2float(half(b >> 16)));
      }
      return make_float4(float(a & 0xffffu), float(a >> 16), float(b & 0xffffu), float(b >> 16)) *
             (1.0f / 65535.0f);
    }
    case IMAGE_DATA_TYPE_BYTE4: {
      const uint c = words[index];
      return make_float4(float(c & 0xffu), float((c >> 8) & 0xffu), float((c >> 16) & 0xffu), float(c >> 24)) *
             (1.0f / 255.0f);
    }
    case IMAGE_DATA_TYPE_FLOAT: {
      const float f = as_float(words[index]);
      return make_float4(f, f, f, 1.0f);
    }
    case IMAGE_DATA_TYPE_BYTE: {
      const float f = float((words[index >> 2] >> ((index & 3u) * 8)) & 0xffu) * (1.0f / 255.0f);
      return make_float4(f, f, f, 1.0f);
    }
    default: {
      const uint h = (words[index >> 1] >> ((index & 1u) * 16)) & 0xffffu;
      const float f = info.data_type == IMAGE_DATA_TYPE_HALF ? __half2float(half(h)) : float(h) * (1.0f / 65535.0f);
      return make_float4(f, f, f, 1.0f);
    }
  }
}

template<typename T> ccl_device T ccl_gpu_image_object_read_2D(const ccl_gpu_image_object_2D tex, const float u, const float v);

template<> ccl_device float4 ccl_gpu_image_object_read_2D<float4>(const ccl_gpu_image_object_2D tex, const float u, const float v)
{
  const KernelImageInfo info = kernel_data_fetch(image_info, tex.hi);
  const float x = u * float(info.width) - 0.5f, y = v * float(info.height) - 0.5f;
  if (info.interpolation == INTERPOLATION_CLOSEST) {
    return webgpu_image_texel(info, tex.lo, int(floorf(x + 0.5f)), int(floorf(y + 0.5f)));
  }
  const int ix = int(floorf(x)), iy = int(floorf(y));
  const float fx = x - float(ix), fy = y - float(iy);
  return (1.0f - fy) * ((1.0f - fx) * webgpu_image_texel(info, tex.lo, ix, iy) +
                        fx * webgpu_image_texel(info, tex.lo, ix + 1, iy)) +
         fy * ((1.0f - fx) * webgpu_image_texel(info, tex.lo, ix, iy + 1) +
               fx * webgpu_image_texel(info, tex.lo, ix + 1, iy + 1));
}

template<> ccl_device float ccl_gpu_image_object_read_2D<float>(const ccl_gpu_image_object_2D tex, const float u, const float v)
{
  return ccl_gpu_image_object_read_2D<float4>(tex, u, v).x;
}

#include "kernel/device/gpu/image.h"
