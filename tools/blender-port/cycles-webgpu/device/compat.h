/* SPDX-License-Identifier: Apache-2.0
 * Cycles' kernel for WebGPU: plain C++ for a 32-bit GPU target (builtins.h), whose LLVM IR wgsl.mjs turns into WGSL.
 * C++ with native vector types and built-in geometry functions, as Metal is: sources.mjs points Cycles' Metal branches
 * of its math at this device, and the `metal` namespace below gives them their equivalents. */
#pragma once

#include "kernel/device/webgpu/builtins.h"

#define __KERNEL_GPU__
#define __KERNEL_WEBGPU__
#define CCL_NAMESPACE_BEGIN
#define CCL_NAMESPACE_END

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef short int16_t;
typedef signed char int8_t;
/* WGSL has no 64-bit integers: wgsl.mjs keeps one as two 32-bit words, with the host's layout. */
typedef unsigned long long uint64_t;
typedef long long int64_t;

#define FLT_MIN 1.175494350822287507969e-38f
#define FLT_MAX 340282346638528859811704183484516925440.0f
#define FLT_EPSILON 1.192092896e-07F
#define INT_MAX 2147483647
#define memcpy __builtin_memcpy
#define offsetof(type, member) __builtin_offsetof(type, member)

/* Cycles' own inlining marks are kept where they matter to size: a function CUDA keeps whole stays a function. */
#define ccl_device inline
#define ccl_device_extern extern "C"
#define ccl_device_inline ccl_device
#define ccl_device_forceinline inline __attribute__((always_inline))
#define ccl_device_noinline inline __attribute__((noinline))
#define ccl_device_noinline_cpu ccl_device
#define ccl_device_inline_method ccl_device
#define ccl_device_template_spec template<> ccl_device
#define ccl_global __global
#define ccl_inline_constant const
#define ccl_device_constant __constant
#define ccl_static_constexpr static constexpr
#define ccl_constant const
/* Workgroup memory: a static array in address space 3, which the tool keeps as workgroup memory. */
#define ccl_gpu_shared __attribute__((address_space(3)))
#define ccl_private
#define ccl_ray_data ccl_private
#define ccl_may_alias
#define ccl_restrict __restrict
#define ccl_align(n) __attribute__((aligned(n)))
#define ccl_try_align(n) __attribute__((aligned(n)))
#define ccl_optional_struct_init
#define ccl_attr_maybe_unused [[maybe_unused]]
#define ATTR_FALLTHROUGH __attribute__((fallthrough))
#define kernel_assert(cond)
#define assert(condition) ((void)0)
#define __device__

/* What suits kernels with this much private memory on all GPUs; registers are the driver's to choose. */
#define GPU_KERNEL_BLOCK_NUM_THREADS 64
#define GPU_KERNEL_MAX_REGISTERS 0

#define ccl_gpu_thread_idx_x (webgpu_local_id())
#define ccl_gpu_block_dim_x (webgpu_local_size())
#define ccl_gpu_block_idx_x (webgpu_group_id())
#define ccl_gpu_grid_dim_x (webgpu_num_groups())
/* A warp of one: WGSL's subgroups are optional and vary in size, so Cycles' warp-wide steps (active index, prefix
 * sums) run per thread, and a workgroup's counts are combined in workgroup memory. */
#define ccl_gpu_warp_size 1
#define ccl_gpu_thread_warp 0
#define ccl_gpu_thread_mask(thread_warp) 0u
#define ccl_gpu_ballot(predicate) ((predicate) ? 1u : 0u)
#define ccl_gpu_global_id_x() (webgpu_global_id())
#define ccl_gpu_global_size_x() (webgpu_num_groups() * webgpu_local_size())
#define ccl_gpu_syncthreads() webgpu_workgroup_barrier()
#define ccl_gpu_local_syncthreads() webgpu_workgroup_barrier()

/* Vector constructors, as Metal's compat makes them. */
#define CCL_MAKE2(V, T) \
  ccl_device_forceinline V make_##V(const T x, const T y) \
  { \
    return {x, y}; \
  }
#define CCL_MAKE3(V, T) \
  ccl_device_forceinline V make_##V(const T x, const T y, const T z) \
  { \
    return {x, y, z}; \
  }
#define CCL_MAKE4(V, T) \
  ccl_device_forceinline V make_##V(const T x, const T y, const T z, const T w) \
  { \
    return {x, y, z, w}; \
  }
CCL_MAKE2(float2, float)
CCL_MAKE3(float3, float)
CCL_MAKE4(float4, float)
CCL_MAKE2(int2, int)
CCL_MAKE3(int3, int)
CCL_MAKE4(int4, int)
CCL_MAKE2(uint2, uint)
CCL_MAKE3(uint3, uint)
CCL_MAKE4(uint4, uint)
CCL_MAKE4(uchar4, uchar)
#undef CCL_MAKE2
#undef CCL_MAKE3
#undef CCL_MAKE4

template<typename T, typename S> inline T as_type(const S x)
{
  return __builtin_bit_cast(T, x);
}
#define __uint_as_float(x) as_float((uint)(x))
#define __float_as_uint(x) as_uint((float)(x))
#define __int_as_float(x) as_float((int)(x))
#define __float_as_int(x) as_int((float)(x))

/* The one piece of the C++ library Cycles' kernel uses. */
namespace std {
template<typename U, typename V> struct is_same {
  static constexpr bool value = false;
};
template<typename U> struct is_same<U, U> {
  static constexpr bool value = true;
};
}  // namespace std

/* What Cycles' Metal branches call, as OpenCL's built-ins. */
typedef int3 bool3;
typedef int4 bool4;
namespace metal {
enum class mem_flags { mem_threadgroup };
inline void threadgroup_barrier(mem_flags)
{
  webgpu_workgroup_barrier();
}
using ::abs;
using ::exp;
using ::exp2;
using ::log2;
using ::pow;
using ::clamp;
using ::isfinite;
using ::isnan;
using ::log;
using ::max;
using ::min;
using ::mix;
using ::popcount;
using ::rsqrt;
using ::smoothstep;
using ::sqrt;
using ::clz;
using ::ctz;
using ::reverse_bits;
/* Metal's select(a, b, mask): b where mask, else a. */
template<typename T, typename M> inline T select(const T a, const T b, const M mask)
{
  return mask ? b : a;
}
inline float3 select(const float3 a, const float3 b, const int3 mask)
{
  return {mask.x ? b.x : a.x, mask.y ? b.y : a.y, mask.z ? b.z : a.z};
}
inline float4 select(const float4 a, const float4 b, const int4 mask)
{
  return {mask.x ? b.x : a.x, mask.y ? b.y : a.y, mask.z ? b.z : a.z, mask.w ? b.w : a.w};
}
}  // namespace metal
/* Metal's built-ins that OpenCL names otherwise or lacks. */
inline float saturate(const float x)
{
  return clamp(x, 0.0f, 1.0f);
}
inline float3 saturate(const float3 x)
{
  return clamp(x, 0.0f, 1.0f);
}
inline float4 saturate(const float4 x)
{
  return clamp(x, 0.0f, 1.0f);
}
inline float sincos(const float x, float &c)
{
  c = cos(x);
  return sin(x);
}
inline float3 sincos(const float3 x, float3 &c)
{
  c = cos(x);
  return sin(x);
}
inline float3 reflect(const float3 i, const float3 n)
{
  return i - 2.0f * dot(n, i) * n;
}
inline float3 refract(const float3 i, const float3 n, const float eta)
{
  const float k = 1.0f - eta * eta * (1.0f - dot(n, i) * dot(n, i));
  return k < 0.0f ? (float3)(0.0f) : eta * i - (eta * dot(n, i) + sqrt(k)) * n;
}
inline float3 faceforward(const float3 n, const float3 i, const float3 nref)
{
  return dot(nref, i) < 0.0f ? n : -n;
}

#define sqrtf(x) sqrt((float)(x))
#define fabsf(x) fabs((float)(x))
#define powf(x, y) pow((float)(x), (float)(y))
#define copysignf(x, y) copysign((float)(x), (float)(y))
#define asinf(x) asin((float)(x))
#define acosf(x) acos((float)(x))
#define atanf(x) atan((float)(x))
#define floorf(x) floor((float)(x))
#define ceilf(x) ceil((float)(x))
#define roundf(x) round((float)(x))
#define truncf(x) trunc((float)(x))
#define hypotf(x, y) hypot((float)(x), (float)(y))
#define atan2f(x, y) atan2((float)(x), (float)(y))
#define fmaxf(x, y) fmax((float)(x), (float)(y))
#define fminf(x, y) fmin((float)(x), (float)(y))
#define fmodf(x, y) fmod((float)(x), (float)(y))
#define sinhf(x) sinh((float)(x))
#define coshf(x) cosh((float)(x))
#define tanhf(x) tanh((float)(x))
#define saturatef(x) saturate((float)(x))
#define ldexpf(x, y) ldexp((float)(x), (int)(y))
#define sinf(x) sin((float)(x))
#define cosf(x) cos((float)(x))
#define tanf(x) tan((float)(x))
#define expf(x) exp((float)(x))
#define logf(x) log((float)(x))
#define exp2f(x) exp2((float)(x))
#define log2f(x) log2((float)(x))
#define cbrtf(x) cbrt((float)(x))
#define erff(x) erf((float)(x))

/* Atomics on 32-bit words as LLVM's atomic instructions; a float adds by compare and swap, as WGSL has no float
 * atomics, so only where Cycles accumulates into shared memory. */
/* Over any pointer: in a buffer (flat until the tool infers it) or in workgroup memory (ccl_gpu_shared). */
#define CCL_ATOMIC(name, op) \
  template<typename P> inline uint name(P p, const int x) \
  { \
    return __atomic_##op((int *)p, x, __ATOMIC_RELAXED); \
  }
CCL_ATOMIC(atomic_fetch_and_add_uint32, fetch_add)
CCL_ATOMIC(atomic_fetch_and_sub_uint32, fetch_sub)
CCL_ATOMIC(atomic_fetch_and_or_uint32, fetch_or)
#undef CCL_ATOMIC
template<typename P> inline uint atomic_fetch_and_inc_uint32(P p)
{
  return atomic_fetch_and_add_uint32(p, 1);
}
template<typename P> inline uint atomic_fetch_and_dec_uint32(P p)
{
  return atomic_fetch_and_sub_uint32(p, 1);
}
template<typename P> inline int atomic_fetch_and_add_uint32_shared(P p, const int x)
{
  return __atomic_fetch_add(p, x, __ATOMIC_RELAXED);
}
template<typename P> inline void atomic_store_local(P p, const int x)
{
  __atomic_store_n(p, x, __ATOMIC_RELAXED);
}
template<typename P> inline int atomic_load_local(P p)
{
  return __atomic_load_n(p, __ATOMIC_RELAXED);
}
inline float atomic_compare_and_swap_float(volatile __global float *dest, const float old_val, const float new_val)
{
  uint expected = as_uint(old_val);
  __atomic_compare_exchange_n((__global uint *)dest, &expected, as_uint(new_val), false, __ATOMIC_RELAXED, __ATOMIC_RELAXED);
  return as_float(expected);
}
inline float atomic_add_and_fetch_float(volatile __global float *p, const float x)
{
  uint old = __atomic_load_n((__global uint *)p, __ATOMIC_RELAXED);
  while (!__atomic_compare_exchange_n((__global uint *)p, &old, as_uint(as_float(old) + x), true, __ATOMIC_RELAXED, __ATOMIC_RELAXED)) {
  }
  return as_float(old) + x;
}

/* 16-bit floats, as CUDA's compat has them (rewrite.mjs points half.h's CUDA branches here): WGSL's f16 is optional. */
typedef unsigned short half;
inline float __half2float(const half h)
{
  const uint sign = uint(h & 0x8000u) << 16, magnitude = h & 0x7fffu;
  const float f = as_float((magnitude << 13) + (112u << 23)) * (magnitude >= 0x7c00u ? 65536.0f : 1.0f);
  return as_float(as_uint(magnitude < 0x0400u ? float(magnitude) * 5.9604645e-8f : f) | sign);
}
inline half __float2half(const float f)
{
  const uint x = as_uint(f), sign = (x >> 16) & 0x8000u;
  const float a = fmin(fabs(f), 65504.0f);
  const uint bits = as_uint(a);
  const uint h = a < 6.1035156e-5f ? uint(a * 16777216.0f + 0.5f) : ((bits - (112u << 23) + 0x1000u) >> 13);
  return half(sign | h);
}

#include "util/half.h"
#include "util/types.h"

/* Arithmetic on packed_float3, which Metal has natively: float3 here is a vector type, whose operators are built in
 * and so are not found through packed_float3's conversion. */
#define CCL_PACKED_OPERATOR(op) \
  inline float3 operator op(const packed_float3 a, const float b) \
  { \
    return float3(a) op b; \
  } \
  inline float3 operator op(const float a, const packed_float3 b) \
  { \
    return a op float3(b); \
  } \
  inline float3 operator op(const packed_float3 a, const float3 b) \
  { \
    return float3(a) op b; \
  } \
  inline float3 operator op(const float3 a, const packed_float3 b) \
  { \
    return a op float3(b); \
  } \
  inline float3 operator op(const packed_float3 a, const packed_float3 b) \
  { \
    return float3(a) op float3(b); \
  }
CCL_PACKED_OPERATOR(+)
CCL_PACKED_OPERATOR(-)
CCL_PACKED_OPERATOR(*)
CCL_PACKED_OPERATOR(/)
#undef CCL_PACKED_OPERATOR
#define CCL_PACKED_COMPARE(op) \
  inline int3 operator op(const packed_float3 a, const float b) \
  { \
    return float3(a) op b; \
  } \
  inline int3 operator op(const packed_float3 a, const float3 b) \
  { \
    return float3(a) op b; \
  }
CCL_PACKED_COMPARE(<)
CCL_PACKED_COMPARE(>)
CCL_PACKED_COMPARE(<=)
CCL_PACKED_COMPARE(>=)
#undef CCL_PACKED_COMPARE
#define CCL_PACKED_ASSIGN(op) \
  inline packed_float3 &operator op##=(packed_float3 &a, const float3 b) \
  { \
    return a = float3(a) op b; \
  } \
  inline packed_float3 &operator op##=(packed_float3 &a, const float b) \
  { \
    return a = float3(a) op b; \
  }
CCL_PACKED_ASSIGN(+)
CCL_PACKED_ASSIGN(-)
CCL_PACKED_ASSIGN(*)
CCL_PACKED_ASSIGN(/)
#undef CCL_PACKED_ASSIGN
