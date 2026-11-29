/* SPDX-License-Identifier: Apache-2.0
 * Cycles' kernel for WebGPU: plain C++17 for the spir target (builtins.h), whose LLVM IR clspv turns into Vulkan
 * SPIR-V with logical addressing, and Tint into WGSL. C++ with native vector types and built-in geometry functions,
 * as Metal is: rewrite.mjs points Cycles' Metal branches of its math at this device, and the `metal` namespace below
 * gives them OpenCL's equivalents. */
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
/* WGSL has no 64-bit integers: uint64_t is two 32-bit words, laid out as the host's (light linking's set masks, image
 * handles, feature masks keep their meaning and the host's structs their layout). It converts to its low word where
 * Cycles uses one as an index or offset, as WebGPU indexes buffers in 32 bits. int64_t only ever indexes. */
struct alignas(8) ccl_uint64 {
  uint lo, hi;
  ccl_uint64() = default;
  /* Copied word by word: a trivial copy is an 8-byte memcpy, which LLVM turns into i64 loads and stores. */
  constexpr ccl_uint64(const ccl_uint64 &other) : lo(other.lo), hi(other.hi) {}
  constexpr ccl_uint64 &operator=(const ccl_uint64 &other)
  {
    lo = other.lo;
    hi = other.hi;
    return *this;
  }
  constexpr ccl_uint64(const uint low, const uint high) : lo(low), hi(high) {}
  constexpr ccl_uint64(const uint x) : lo(x), hi(0) {}
  constexpr ccl_uint64(const int x) : lo(uint(x)), hi(x < 0 ? ~0u : 0u) {}
  /* Cycles' 64-bit constants (feature masks, 1ULL << n), folded by the front end. */
  constexpr ccl_uint64(const unsigned long long x) : lo(uint(x)), hi(uint(x >> 32)) {}
  constexpr operator uint() const
  {
    return lo;
  }
};
typedef ccl_uint64 uint64_t;
typedef int int64_t;

/* Mixed operations take a ccl_uint64 exactly on one side, so they never claim an int and an enum, whose built-in
 * operators then stay unambiguous. */
template<typename T> struct ccl_is_uint64 {
  static constexpr bool value = false;
};
template<> struct ccl_is_uint64<ccl_uint64> {
  static constexpr bool value = true;
};
template<bool B> struct ccl_enable {};
template<> struct ccl_enable<true> {
  using type = void;
};
template<typename T> struct ccl_is_pointer {
  static constexpr bool value = false;
};
template<typename T> struct ccl_is_pointer<T *> {
  static constexpr bool value = true;
};
template<typename U, typename T>
using ccl_mixed_uint64 =
    typename ccl_enable<ccl_is_uint64<U>::value && !ccl_is_uint64<T>::value && !ccl_is_pointer<T>::value>::type;

constexpr inline ccl_uint64 operator+(const ccl_uint64 a, const ccl_uint64 b)
{
  const uint lo = a.lo + b.lo;
  return {lo, a.hi + b.hi + (lo < a.lo ? 1u : 0u)};
}
constexpr inline ccl_uint64 operator-(const ccl_uint64 a, const ccl_uint64 b)
{
  return {a.lo - b.lo, a.hi - b.hi - (a.lo < b.lo ? 1u : 0u)};
}
constexpr inline ccl_uint64 operator*(const ccl_uint64 a, const ccl_uint64 b)
{
  /* The low 64 bits of the product, from 16-bit halves of the low words. */
  const uint a0 = a.lo & 0xffffu, a1 = a.lo >> 16, b0 = b.lo & 0xffffu, b1 = b.lo >> 16;
  const uint low = a0 * b0, middle = a1 * b0 + (low >> 16), middle2 = a0 * b1 + (middle & 0xffffu);
  const uint high = a1 * b1 + (middle >> 16) + (middle2 >> 16);
  return {a.lo * b.lo, high + a.lo * b.hi + a.hi * b.lo};
}
constexpr inline ccl_uint64 operator<<(const ccl_uint64 a, const uint n)
{
  return n == 0 ? a : n < 32 ? ccl_uint64(a.lo << n, (a.hi << n) | (a.lo >> (32 - n))) : ccl_uint64(0u, a.lo << (n - 32));
}
constexpr inline ccl_uint64 operator>>(const ccl_uint64 a, const uint n)
{
  return n == 0 ? a : n < 32 ? ccl_uint64((a.lo >> n) | (a.hi << (32 - n)), a.hi >> n) : ccl_uint64(a.hi >> (n - 32), 0u);
}
constexpr inline ccl_uint64 operator&(const ccl_uint64 a, const ccl_uint64 b)
{
  return {a.lo & b.lo, a.hi & b.hi};
}
constexpr inline ccl_uint64 operator|(const ccl_uint64 a, const ccl_uint64 b)
{
  return {a.lo | b.lo, a.hi | b.hi};
}
constexpr inline ccl_uint64 operator^(const ccl_uint64 a, const ccl_uint64 b)
{
  return {a.lo ^ b.lo, a.hi ^ b.hi};
}
constexpr inline ccl_uint64 operator~(const ccl_uint64 a)
{
  return {~a.lo, ~a.hi};
}
constexpr inline bool operator==(const ccl_uint64 a, const ccl_uint64 b)
{
  return a.lo == b.lo && a.hi == b.hi;
}
constexpr inline bool operator!=(const ccl_uint64 a, const ccl_uint64 b)
{
  return !(a == b);
}
constexpr inline bool operator<(const ccl_uint64 a, const ccl_uint64 b)
{
  return a.hi < b.hi || (a.hi == b.hi && a.lo < b.lo);
}
constexpr inline bool operator>(const ccl_uint64 a, const ccl_uint64 b)
{
  return b < a;
}
constexpr inline bool operator<=(const ccl_uint64 a, const ccl_uint64 b)
{
  return !(b < a);
}
constexpr inline bool operator>=(const ccl_uint64 a, const ccl_uint64 b)
{
  return !(a < b);
}
/* Mixed with a 32-bit operand, as a 64-bit one: exact matches, so no built-in operator of the low word competes. */
#define CCL_UINT64_MIXED(op, R) \
  template<typename U, typename T, typename = ccl_mixed_uint64<U, T>> \
  constexpr inline R operator op(const U a, const T b) \
  { \
    return a op ccl_uint64(b); \
  } \
  template<typename T, typename U, typename = ccl_mixed_uint64<U, T>, typename = void> \
  constexpr inline R operator op(const T a, const U b) \
  { \
    return ccl_uint64(a) op b; \
  }
CCL_UINT64_MIXED(+, ccl_uint64)
CCL_UINT64_MIXED(-, ccl_uint64)
CCL_UINT64_MIXED(*, ccl_uint64)
CCL_UINT64_MIXED(&, ccl_uint64)
CCL_UINT64_MIXED(|, ccl_uint64)
CCL_UINT64_MIXED(^, ccl_uint64)
CCL_UINT64_MIXED(==, bool)
CCL_UINT64_MIXED(!=, bool)
CCL_UINT64_MIXED(<, bool)
CCL_UINT64_MIXED(>, bool)
CCL_UINT64_MIXED(<=, bool)
CCL_UINT64_MIXED(>=, bool)
#undef CCL_UINT64_MIXED
#define CCL_UINT64_ASSIGN(op) \
  template<typename U, typename T, typename = ccl_mixed_uint64<U, T>> constexpr inline U &operator op##=(U &a, const T b) \
  { \
    return a = a op ccl_uint64(b); \
  }
CCL_UINT64_ASSIGN(+)
CCL_UINT64_ASSIGN(*)
CCL_UINT64_ASSIGN(-)
CCL_UINT64_ASSIGN(&)
CCL_UINT64_ASSIGN(|)
CCL_UINT64_ASSIGN(^)
#undef CCL_UINT64_ASSIGN
constexpr inline ccl_uint64 &operator<<=(ccl_uint64 &a, const uint n)
{
  return a = a << n;
}
constexpr inline ccl_uint64 &operator>>=(ccl_uint64 &a, const uint n)
{
  return a = a >> n;
}

#define FLT_MIN 1.175494350822287507969e-38f
#define FLT_MAX 340282346638528859811704183484516925440.0f
#define FLT_EPSILON 1.192092896e-07F
#define INT_MAX 2147483647
#define memcpy __builtin_memcpy

/* Kernel functions are methods of the kernel's context class (kernel.cpp), as on Metal, and all are inlined into their
 * kernel: WebGPU cannot keep a storage buffer's pointer in memory or pass it to a function, so the context's pointers
 * into the bound buffers must resolve to those buffers in each kernel. GPU shader compilers inline everything in the
 * end, so this costs no registers that a call would save. */
#define ccl_device inline __attribute__((always_inline))
#define ccl_device_extern extern "C"
#define ccl_device_inline ccl_device
#define ccl_device_forceinline ccl_device
#define ccl_device_noinline ccl_device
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

/* WebGPU's default limit of invocations per workgroup; registers are the driver's to choose. */
#define GPU_KERNEL_BLOCK_NUM_THREADS 256
#define GPU_KERNEL_MAX_REGISTERS 0

#define ccl_gpu_thread_idx_x (get_local_id(0))
#define ccl_gpu_block_dim_x (get_local_size(0))
#define ccl_gpu_block_idx_x (get_group_id(0))
#define ccl_gpu_grid_dim_x (get_num_groups(0))
/* A warp of one: WGSL's subgroups are optional and vary in size, so Cycles' warp-wide steps (active index, prefix
 * sums) run per thread, and a workgroup's counts are combined in workgroup memory. */
#define ccl_gpu_warp_size 1
#define ccl_gpu_thread_warp 0
#define ccl_gpu_thread_mask(thread_warp) 0u
#define ccl_gpu_ballot(predicate) ((predicate) ? 1u : 0u)
#define ccl_gpu_global_id_x() (get_global_id(0))
#define ccl_gpu_global_size_x() (get_global_size(0))
#define ccl_gpu_syncthreads() barrier(CLK_LOCAL_MEM_FENCE | CLK_GLOBAL_MEM_FENCE)
#define ccl_gpu_local_syncthreads() barrier(CLK_LOCAL_MEM_FENCE)
/* Sizes of workgroup arrays CUDA sizes at launch: a sort's buckets bound the shaders a sort can tell apart. */
#define WEBGPU_SORT_SHARED_SIZE 2048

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

/* A pointer kept in memory as a byte offset from itself, for closures' pointers into the closure storage they live in:
 * WebGPU cannot store a pointer, and an offset from the same object keeps the target an element of that storage. */
template<typename T> struct ccl_relative_ptr {
  int offset;
  ccl_relative_ptr &operator=(T *target)
  {
    offset = target ? int((char *)target - (char *)this) : 0;
    return *this;
  }
  operator T *() const
  {
    return offset ? (T *)((char *)this + offset) : nullptr;
  }
  T *operator->() const
  {
    return *this;
  }
  /* A cast to the target's actual type, as Cycles casts its void pointers. */
  template<typename U> explicit operator U *() const
  {
    return (U *)(T *)*this;
  }
};

/* What Cycles' Metal branches call, as OpenCL's built-ins. */
typedef int3 bool3;
typedef int4 bool4;
namespace metal {
using ::abs;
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
inline uint reverse_bits(uint x)
{
  x = ((x >> 1) & 0x55555555u) | ((x & 0x55555555u) << 1);
  x = ((x >> 2) & 0x33333333u) | ((x & 0x33333333u) << 2);
  x = ((x >> 4) & 0x0F0F0F0Fu) | ((x & 0x0F0F0F0Fu) << 4);
  x = ((x >> 8) & 0x00FF00FFu) | ((x & 0x00FF00FFu) << 8);
  return (x >> 16) | (x << 16);
}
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
/* Metal names it unqualified too. */
using metal::reverse_bits;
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
  return sincos(x, &c);
}
inline float3 sincos(const float3 x, float3 &c)
{
  return sincos(x, &c);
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
#define sinf(x) native_sin((float)(x))
#define cosf(x) native_cos((float)(x))
#define tanf(x) native_tan((float)(x))
#define expf(x) native_exp((float)(x))
#define logf(x) native_log((float)(x))
#define exp2f(x) native_exp2((float)(x))
#define log2f(x) native_log2((float)(x))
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
#define CCL_PACKED_OPERATOR(op)   inline float3 operator op(const packed_float3 a, const float b)   {     return float3(a) op b;   }   inline float3 operator op(const float a, const packed_float3 b)   {     return a op float3(b);   }   inline float3 operator op(const packed_float3 a, const float3 b)   {     return float3(a) op b;   }   inline float3 operator op(const float3 a, const packed_float3 b)   {     return a op float3(b);   }   inline float3 operator op(const packed_float3 a, const packed_float3 b)   {     return float3(a) op float3(b);   }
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
#define CCL_PACKED_ASSIGN(op)   inline packed_float3 &operator op##=(packed_float3 &a, const float3 b)   {     return a = float3(a) op b;   }   inline packed_float3 &operator op##=(packed_float3 &a, const float b)   {     return a = float3(a) op b;   }
CCL_PACKED_ASSIGN(+)
CCL_PACKED_ASSIGN(-)
CCL_PACKED_ASSIGN(*)
CCL_PACKED_ASSIGN(/)
#undef CCL_PACKED_ASSIGN
