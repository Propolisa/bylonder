/* SPDX-License-Identifier: Apache-2.0
 * OpenCL's types and built-ins for Cycles' kernel compiled as plain C++17 with flat pointers, as CUDA has them: C++
 * for OpenCL cannot deduce Cycles' templates (it puts address spaces into deduced types), and Cycles calls methods of
 * objects in device memory, which C++ cannot qualify by address space. transpile.mjs infers each pointer's address
 * space from the kernel's arguments after inlining. The built-ins are declared with the names OpenCL mangles them to,
 * which clspv recognises in the IR. */
#pragma once

/* Address spaces in the front end's (32-bit nvptx) numbering, for kernel arguments only: global, constant. */
#define ccl_kernel_global __attribute__((address_space(1))) __attribute__((nonnull))
#define ccl_kernel_constant __attribute__((address_space(4)))
#define __global
#define __constant
#define __local
#define __private

typedef unsigned char uchar;
typedef unsigned short ushort;
typedef unsigned int uint;
typedef unsigned int size_t;

#define CCL_VECTORS(T, N) \
  typedef T T##N __attribute__((ext_vector_type(N)));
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

/* Work items. */
size_t get_global_id(uint);
size_t get_global_size(uint);
size_t get_local_id(uint);
size_t get_local_size(uint);
size_t get_group_id(uint);
size_t get_num_groups(uint);
void barrier(uint);
#define CLK_LOCAL_MEM_FENCE 1
#define CLK_GLOBAL_MEM_FENCE 2

/* Float built-ins for float and its vectors, declared as OpenCL declares them. */
#define CCL_DECLARE_UNARY(name) \
  float name(float); \
  float2 name(float2); \
  float3 name(float3); \
  float4 name(float4);
#define CCL_DECLARE_BINARY(name) \
  float name(float, float); \
  float2 name(float2, float2); \
  float3 name(float3, float3); \
  float4 name(float4, float4);

CCL_DECLARE_UNARY(sqrt)
CCL_DECLARE_UNARY(rsqrt)
CCL_DECLARE_UNARY(fabs)
CCL_DECLARE_UNARY(floor)
CCL_DECLARE_UNARY(ceil)
CCL_DECLARE_UNARY(round)
CCL_DECLARE_UNARY(trunc)
CCL_DECLARE_UNARY(sin)
CCL_DECLARE_UNARY(cos)
CCL_DECLARE_UNARY(tan)
CCL_DECLARE_UNARY(asin)
CCL_DECLARE_UNARY(acos)
CCL_DECLARE_UNARY(atan)
CCL_DECLARE_UNARY(sinh)
CCL_DECLARE_UNARY(cosh)
CCL_DECLARE_UNARY(tanh)
CCL_DECLARE_UNARY(exp)
CCL_DECLARE_UNARY(exp2)
CCL_DECLARE_UNARY(log)
CCL_DECLARE_UNARY(log2)
CCL_DECLARE_UNARY(cbrt)
CCL_DECLARE_UNARY(erf)
CCL_DECLARE_UNARY(native_sin)
CCL_DECLARE_UNARY(native_cos)
CCL_DECLARE_UNARY(native_tan)
CCL_DECLARE_UNARY(native_exp)
CCL_DECLARE_UNARY(native_exp2)
CCL_DECLARE_UNARY(native_log)
CCL_DECLARE_UNARY(native_log2)
CCL_DECLARE_BINARY(pow)
CCL_DECLARE_BINARY(atan2)
CCL_DECLARE_BINARY(hypot)
CCL_DECLARE_BINARY(fmod)
CCL_DECLARE_BINARY(fmax)
CCL_DECLARE_BINARY(fmin)
CCL_DECLARE_BINARY(copysign)
CCL_DECLARE_BINARY(max)
CCL_DECLARE_BINARY(min)
CCL_DECLARE_BINARY(step)
float ldexp(float, int);
float sincos(float, float *);
float3 sincos(float3, float3 *);
float4 sincos(float4, float4 *);
float mix(float, float, float);
float2 mix(float2, float2, float);
float3 mix(float3, float3, float);
float4 mix(float4, float4, float);
float3 mix(float3, float3, float3);
float4 mix(float4, float4, float4);
float clamp(float, float, float);
float2 clamp(float2, float2, float2);
float3 clamp(float3, float3, float3);
float4 clamp(float4, float4, float4);
float3 clamp(float3, float, float);
float4 clamp(float4, float, float);
float smoothstep(float, float, float);
float2 max(float2, float);
float3 max(float3, float);
float4 max(float4, float);
float2 min(float2, float);
float3 min(float3, float);
float4 min(float4, float);
float dot(float2, float2);
float dot(float3, float3);
float dot(float4, float4);
float3 cross(float3, float3);
float length(float2);
float length(float3);
float length(float4);
float distance(float2, float2);
float distance(float3, float3);
float distance(float4, float4);
float2 normalize(float2);
float3 normalize(float3);
float4 normalize(float4);
/* Float classes from the bits: OpenCL's compare with an infinity, which WGSL cannot write. */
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

/* Integer built-ins. */
int max(int, int);
int min(int, int);
uint max(uint, uint);
uint min(uint, uint);
int2 max(int2, int2);
int2 min(int2, int2);
int3 max(int3, int3);
int3 min(int3, int3);
int4 max(int4, int4);
int4 min(int4, int4);
int clamp(int, int, int);
uint clamp(uint, uint, uint);
uint abs(int);
uint3 abs(int3);
/* Bits set, in arithmetic: Tint's SPIR-V reader (chromium/7000) crashes on OpBitCount. */
inline uint popcount(uint x)
{
  x = x - ((x >> 1) & 0x55555555u);
  x = (x & 0x33333333u) + ((x >> 2) & 0x33333333u);
  return (((x + (x >> 4)) & 0x0F0F0F0Fu) * 0x01010101u) >> 24;
}
uint clz(uint);
uint ctz(uint);
int any(int2);
int all(int2);
int any(int3);
int all(int3);
int any(int4);
int all(int4);

/* Reinterpretation. */
inline float as_float(const uint x)
{
  return __builtin_bit_cast(float, x);
}
inline float as_float(const int x)
{
  return __builtin_bit_cast(float, x);
}
inline uint as_uint(const float x)
{
  return __builtin_bit_cast(uint, x);
}
inline int as_int(const float x)
{
  return __builtin_bit_cast(int, x);
}
inline float4 as_float4(const int4 x)
{
  return __builtin_bit_cast(float4, x);
}
inline float4 as_float4(const uint4 x)
{
  return __builtin_bit_cast(float4, x);
}
inline int4 as_int4(const float4 x)
{
  return __builtin_bit_cast(int4, x);
}
inline uint4 as_uint4(const float4 x)
{
  return __builtin_bit_cast(uint4, x);
}
