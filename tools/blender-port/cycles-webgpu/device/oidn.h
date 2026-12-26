/* SPDX-License-Identifier: Apache-2.0
 * Open Image Denoise's GPU kernels (devices/gpu) as WebGPU compute entry points, after devices/metal/metal_kernels.metal.
 * WGSL reads a pointer only from an entry's own arguments, so each entry takes the kernel's pointers beside it. */
#pragma once

/* The branches OIDN has for Metal, as Cycles' math takes them (sources.mjs FOLLOWS), in plain C++. */
#define __METAL_VERSION__ 300
#define constant
#define device
#define thread
#define threadgroup __attribute__((address_space(3)))
namespace oidn {
/* A tensor's value, by its word (HalfRef); images are of floats. */
struct half {
  operator float() const
  {
    return 0.0f;
  }
  void operator=(float) {}
};
}  // namespace oidn

#include "core/tensor_accessor.h"

OIDN_NAMESPACE_BEGIN
extern "C" __attribute__((const)) uint webgpu_pack_halves(float2);
extern "C" __attribute__((const)) float2 webgpu_unpack_halves(uint);

/* Halves by their word: WGSL's buffers hold no 16-bit values without shader-f16. A pixel's channels are whole words, so
 * no other work item writes to them. */
struct HalfRef {
  uint *word;
  uint odd;
  oidn_inline operator float() const { return webgpu_unpack_halves(*word)[odd]; }
  oidn_inline void operator=(const float x) const
  {
    const uint bits = webgpu_pack_halves(float2{x, 0.0f});
    *word = odd ? (*word & 0xffffu) | (bits << 16) : (*word & 0xffff0000u) | bits;
  }
};
template<> struct TensorAccessor3D<half, TensorLayout::hwc> {
  TensorByteOffset<half, TensorLayout::hwc> getByteOffset;
  uint *ptr;
  int C, H, W;
  oidn_inline HalfRef operator()(int c, int h, int w) const
  {
    const uint at = (uint(h) * uint(W) + uint(w)) * uint(C) + uint(c);
    return {ptr + (at >> 1), at & 1u};
  }
  oidn_inline vec3<float> get3(int c, int h, int w) const
  {
    return vec3<float>((*this)(c, h, w), (*this)(c + 1, h, w), (*this)(c + 2, h, w));
  }
};
OIDN_NAMESPACE_END

#include "devices/gpu/gpu_autoexposure.h"
#include "devices/gpu/gpu_image_copy.h"
#include "devices/gpu/gpu_input_process.h"
#include "devices/gpu/gpu_output_process.h"


OIDN_NAMESPACE_BEGIN
#define KERNEL(threads) WEBGPU_KERNEL(threads) void

/* The images are RGB floats, as Cycles' are; those with nothing in them stay null. */
static ImageAccessor image(ImageAccessor image, char *at)
{
  image.ptr = at;
  image.dataType = DataType::Float32;
  image.C = 3;
  return image;
}
template<typename Kernel> static Kernel scaled(Kernel kernel, const float *scale)
{
  kernel.transferFunc.inputScalePtr = scale;
  kernel.transferFunc.type = TransferFunction::Type(kernel.transferFunc.type);
  return kernel;
}
/* Launches are counted in one dimension; a kernel's rows are `width` items. */
#define ITEM(width) uint2{webgpu_global_id() % uint(width), webgpu_global_id() / uint(width)}

#define INPUT_PROCESS(N) \
  KERNEL(64) kernel_gpu_oidn_input_process_##N(char *image_input, char *image_albedo, char *image_normal, uint *tensor, \
      const float *scale, const GPUInputProcessKernel<half, TensorLayout::hwc, N> given) \
  { \
    if (webgpu_global_id() >= uint(given.dst.W * given.dst.H)) { \
      return; \
    } \
    auto kernel = scaled(given, scale); \
    kernel.input = image(kernel.input, image_input); \
    kernel.albedo = image(kernel.albedo, image_albedo); \
    kernel.normal = image(kernel.normal, image_normal); \
    kernel.dst.ptr = tensor; \
    kernel.dst.C = N; \
    const uint2 none = 0u; \
    kernel(WorkGroupItem<2>(ITEM(kernel.dst.W), none, none, none, none, none)); \
  }
INPUT_PROCESS(4)
INPUT_PROCESS(8)
INPUT_PROCESS(12)

/* Into the render's buffer, or, where the image is denoised in tiles, one kept until all are done. */
#define OUTPUT_PROCESS(name, to) \
  KERNEL(64) kernel_gpu_oidn_output_process##name(const uint *tensor, char *to, const float *scale, \
      const GPUOutputProcessKernel<half, TensorLayout::hwc> given) \
  { \
    if (webgpu_global_id() >= uint(given.tile.W * given.tile.H)) { \
      return; \
    } \
    auto kernel = scaled(given, scale); \
    kernel.src.ptr = const_cast<uint *>(tensor); \
    kernel.src.C = 4; \
    kernel.dst = image(kernel.dst, to); \
    kernel(WorkItem<2>((ITEM(kernel.tile.W)), uint2{})); \
  }
OUTPUT_PROCESS(, image_output)
OUTPUT_PROCESS(_tiled, output)

KERNEL(64) kernel_gpu_oidn_image_copy(char *from, char *image_to, const GPUImageCopyKernel given)
{
  if (webgpu_global_id() >= uint(given.dst.W * given.dst.H)) {
    return;
  }
  const GPUImageCopyKernel kernel = {image(given.src, from), image(given.dst, image_to)};
  kernel(WorkItem<2>(ITEM(kernel.dst.W), uint2{}));
}

/* Autoexposure: workgroups of 256 invocations, WebGPU's guaranteed maximum. */
static threadgroup uint shared_words[2 * 256];
template<typename Kernel> static threadgroup typename Kernel::Local *shared()
{
  return reinterpret_cast<threadgroup typename Kernel::Local *>(shared_words);
}

KERNEL(256) kernel_gpu_oidn_autoexposure_downsample(char *image_src, float *bins, const GPUAutoexposureDownsampleKernel<16> given)
{
  GPUAutoexposureDownsampleKernel<16> kernel = given;
  kernel.src = image(kernel.src, image_src);
  kernel.bins = bins;
  const int binsH = ceil_div(kernel.src.H, 16), binsW = ceil_div(kernel.src.W, 16);
  const uint2 local = {webgpu_local_id() % 16u, webgpu_local_id() / 16u}, group = {webgpu_group_id() % uint(binsW), webgpu_group_id() / uint(binsW)};
  kernel(WorkGroupItem<2>(uint2{}, uint2{}, local, uint2{16u, 16u}, group, uint2{uint(binsW), uint(binsH)}), shared<GPUAutoexposureDownsampleKernel<16>>());
}
KERNEL(256) kernel_gpu_oidn_autoexposure_reduce(const float *bins, float *sums, int *counts, const GPUAutoexposureReduceKernel<256> given)
{
  const GPUAutoexposureReduceKernel<256> kernel = {bins, given.size, sums, counts};
  kernel(WorkGroupItem<1>(webgpu_group_id() * 256u + webgpu_local_id(), webgpu_num_groups() * 256u, webgpu_local_id(), 256u, webgpu_group_id(), webgpu_num_groups()),
         shared<GPUAutoexposureReduceKernel<256>>());
}
KERNEL(256) kernel_gpu_oidn_autoexposure_reduce_final(const float *sums, const int *counts, float *result, const GPUAutoexposureReduceFinalKernel<256> given)
{
  const GPUAutoexposureReduceFinalKernel<256> kernel = {sums, counts, given.size, result};
  kernel(WorkGroupItem<1>(webgpu_local_id(), 256u, webgpu_local_id(), 256u, 0u, 1u), shared<GPUAutoexposureReduceFinalKernel<256>>());
}
OIDN_NAMESPACE_END
#undef constant
#undef device
#undef thread
#undef threadgroup
