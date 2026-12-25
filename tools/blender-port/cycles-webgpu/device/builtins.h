/* SPDX-License-Identifier: Apache-2.0
 * Vector types and built-in functions for Cycles' kernel compiled as plain C++ with flat pointers, as CUDA has them.
 * What LLVM knows is one of its intrinsics, so it folds and simplifies it; the rest are functions of WGSL's own, or of
 * a few lines of WGSL (wgsl.mjs BUILTINS), declared pure. */
#pragma once

#define __global
#define __constant
#define __local
#define __private

typedef unsigned char uchar;
typedef unsigned short ushort;
typedef unsigned int uint;
typedef unsigned int size_t;

#define CCL_VECTORS(T, N) typedef T T##N __attribute__((ext_vector_type(N)));
#define CCL_VECTOR_TYPES(T) CCL_VECTORS(T, 2) CCL_VECTORS(T, 3) CCL_VECTORS(T, 4) CCL_VECTORS(T, 8)
CCL_VECTOR_TYPES(float)
CCL_VECTOR_TYPES(int)
CCL_VECTOR_TYPES(uint)
CCL_VECTOR_TYPES(uchar)
CCL_VECTOR_TYPES(char)
CCL_VECTOR_TYPES(short)
CCL_VECTOR_TYPES(ushort)
#undef CCL_VECTORS
#undef CCL_VECTOR_TYPES

#define CCL_PURE __attribute__((const, nothrow))

/* Work items. */
extern "C" {
CCL_PURE uint webgpu_global_id();
CCL_PURE uint webgpu_local_id();
CCL_PURE uint webgpu_group_id();
CCL_PURE uint webgpu_num_groups();
CCL_PURE uint webgpu_local_size();
__attribute__((convergent, nothrow)) void webgpu_workgroup_barrier();
}

/* Functions by LLVM's intrinsics, for float and its vectors. */
#define CCL_FLOATS(MACRO, ...) \
  MACRO(float, __VA_ARGS__) MACRO(float2, __VA_ARGS__) MACRO(float3, __VA_ARGS__) MACRO(float4, __VA_ARGS__)
#define CCL_UNARY(T, name, builtin) \
  inline T name(const T x) \
  { \
    return builtin(x); \
  }
#define CCL_BINARY(T, name, builtin) \
  inline T name(const T x, const T y) \
  { \
    return builtin(x, y); \
  }
CCL_FLOATS(CCL_UNARY, sqrt, __builtin_elementwise_sqrt)
CCL_FLOATS(CCL_UNARY, fabs, __builtin_elementwise_abs)
CCL_FLOATS(CCL_UNARY, floor, __builtin_elementwise_floor)
CCL_FLOATS(CCL_UNARY, ceil, __builtin_elementwise_ceil)
CCL_FLOATS(CCL_UNARY, round, __builtin_elementwise_round)
CCL_FLOATS(CCL_UNARY, trunc, __builtin_elementwise_trunc)
CCL_FLOATS(CCL_UNARY, sin, __builtin_elementwise_sin)
CCL_FLOATS(CCL_UNARY, cos, __builtin_elementwise_cos)
CCL_FLOATS(CCL_UNARY, exp, __builtin_elementwise_exp)
CCL_FLOATS(CCL_UNARY, exp2, __builtin_elementwise_exp2)
CCL_FLOATS(CCL_UNARY, log, __builtin_elementwise_log)
CCL_FLOATS(CCL_UNARY, log2, __builtin_elementwise_log2)
CCL_FLOATS(CCL_BINARY, pow, __builtin_elementwise_pow)
CCL_FLOATS(CCL_BINARY, copysign, __builtin_elementwise_copysign)
CCL_FLOATS(CCL_BINARY, max, __builtin_elementwise_max)
CCL_FLOATS(CCL_BINARY, min, __builtin_elementwise_min)
CCL_FLOATS(CCL_BINARY, fmax, __builtin_elementwise_max)
CCL_FLOATS(CCL_BINARY, fmin, __builtin_elementwise_min)
CCL_UNARY(int, abs, __builtin_elementwise_abs)
CCL_UNARY(int3, abs, __builtin_elementwise_abs)
#define CCL_INTEGERS(T) \
  CCL_BINARY(T, max, __builtin_elementwise_max) \
  CCL_BINARY(T, min, __builtin_elementwise_min) \
  inline T clamp(const T x, const T a, const T b) \
  { \
    return min(max(x, a), b); \
  }
CCL_INTEGERS(int)
CCL_INTEGERS(uint)
CCL_INTEGERS(int2)
CCL_INTEGERS(int3)
CCL_INTEGERS(int4)
#undef CCL_INTEGERS
inline uint popcount(const uint x)
{
  return uint(__builtin_popcount(x));
}
inline uint reverse_bits(const uint x)
{
  return __builtin_bitreverse32(x);
}
/* 32 for 0, as WGSL's. */
inline uint clz(const uint x)
{
  return x ? uint(__builtin_clz(x)) : 32u;
}
inline uint ctz(const uint x)
{
  return x ? uint(__builtin_ctz(x)) : 32u;
}

/* WGSL's own functions, and those of a few lines of it. */
#define CCL_WGSL_UNARY(T, name, _) CCL_PURE T name(T);
#define CCL_WGSL_BINARY(T, name, _) CCL_PURE T name(T, T);
CCL_FLOATS(CCL_WGSL_UNARY, rsqrt, )
CCL_FLOATS(CCL_WGSL_UNARY, tan, )
CCL_FLOATS(CCL_WGSL_BINARY, fmod, )
CCL_PURE float2 fmod(float2, float);
CCL_PURE float3 fmod(float3, float);
CCL_PURE float4 fmod(float4, float);
CCL_PURE float asin(float);
CCL_PURE float acos(float);
CCL_PURE float atan(float);
CCL_PURE float sinh(float);
CCL_PURE float cosh(float);
CCL_PURE float tanh(float);
CCL_PURE float cbrt(float);
CCL_PURE float erf(float);
CCL_PURE float atan2(float, float);
CCL_PURE float ldexp(float, int);
CCL_PURE float dot(float2, float2);
CCL_PURE float dot(float3, float3);
CCL_PURE float dot(float4, float4);
CCL_PURE float length(float2);
CCL_PURE float length(float3);
CCL_PURE float length(float4);
CCL_PURE float distance(float2, float2);
CCL_PURE float distance(float3, float3);
CCL_PURE float distance(float4, float4);
CCL_PURE float2 normalize(float2);
CCL_PURE float3 normalize(float3);
CCL_PURE float4 normalize(float4);
CCL_PURE float3 cross(float3, float3);
#undef CCL_WGSL_UNARY
#undef CCL_WGSL_BINARY

inline float hypot(const float x, const float y)
{
  return sqrt(x * x + y * y);
}
inline float mix(const float a, const float b, const float t)
{
  return a + (b - a) * t;
}
#define CCL_MIX(T) \
  inline T mix(const T a, const T b, const float t) \
  { \
    return a + (b - a) * t; \
  } \
  inline T mix(const T a, const T b, const T t) \
  { \
    return a + (b - a) * t; \
  }
CCL_MIX(float2)
CCL_MIX(float3)
CCL_MIX(float4)
#undef CCL_MIX
#define CCL_CLAMP(T, _) \
  inline T clamp(const T x, const T a, const T b) \
  { \
    return min(max(x, a), b); \
  }
CCL_FLOATS(CCL_CLAMP, )
#undef CCL_CLAMP
#define CCL_CLAMP_SCALAR(T) \
  inline T clamp(const T x, const float a, const float b) \
  { \
    return min(max(x, (T)a), (T)b); \
  } \
  inline T max(const T x, const float a) \
  { \
    return max(x, (T)a); \
  } \
  inline T min(const T x, const float a) \
  { \
    return min(x, (T)a); \
  }
CCL_CLAMP_SCALAR(float2)
CCL_CLAMP_SCALAR(float3)
CCL_CLAMP_SCALAR(float4)
#undef CCL_CLAMP_SCALAR
inline float smoothstep(const float a, const float b, const float x)
{
  const float t = clamp((x - a) / (b - a), 0.0f, 1.0f);
  return t * t * (3.0f - 2.0f * t);
}
#undef CCL_UNARY
#undef CCL_BINARY
#undef CCL_FLOATS

/* Float classes from the bits: a compiler may take a float to be finite. */
inline int isfinite(const float x)
{
  return (__builtin_bit_cast(uint, x) & 0x7f800000u) != 0x7f800000u;
}
inline int isnan(const float x)
{
  return (__builtin_bit_cast(uint, x) & 0x7fffffffu) > 0x7f800000u;
}
inline int isinf(const float x)
{
  return (__builtin_bit_cast(uint, x) & 0x7fffffffu) == 0x7f800000u;
}
inline int3 isfinite(const float3 x)
{
  return int3{-isfinite(x.x), -isfinite(x.y), -isfinite(x.z)};
}
inline int3 isnan(const float3 x)
{
  return int3{-isnan(x.x), -isnan(x.y), -isnan(x.z)};
}
/* Of a comparison's lanes, each 0 or -1. */
inline int any(const int2 x)
{
  return (x.x | x.y) != 0;
}
inline int all(const int2 x)
{
  return (x.x & x.y) != 0;
}
inline int any(const int3 x)
{
  return (x.x | x.y | x.z) != 0;
}
inline int all(const int3 x)
{
  return (x.x & x.y & x.z) != 0;
}
inline int any(const int4 x)
{
  return (x.x | x.y | x.z | x.w) != 0;
}
inline int all(const int4 x)
{
  return (x.x & x.y & x.z & x.w) != 0;
}

/* Reinterpretation. */
#define CCL_AS(name, To, From) \
  inline To name(const From x) \
  { \
    return __builtin_bit_cast(To, x); \
  }
CCL_AS(as_float, float, uint)
CCL_AS(as_float, float, int)
CCL_AS(as_uint, uint, float)
CCL_AS(as_int, int, float)
CCL_AS(as_float4, float4, int4)
CCL_AS(as_float4, float4, uint4)
CCL_AS(as_int4, int4, float4)
CCL_AS(as_uint4, uint4, float4)
#undef CCL_AS
