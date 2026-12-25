/* SPDX-License-Identifier: Apache-2.0
 * In place of kernel/util/lookup_table.h: the same interpolation read without branches, its 2D and 3D forms not made of
 * calls of the one below. Every BSDF of a surface reads these tables, and GPU compilers write each call out: this is a
 * quarter of the code. */
#pragma once

#include "kernel/globals.h"

CCL_NAMESPACE_BEGIN

/* The two entries `x` in [0, 1] is between, in a table of `size`, and how far it is to the second. */
ccl_device_inline int2 lookup_table_between(const float x, const int size, ccl_private float &t)
{
  const float at = saturatef(x) * (size - 1);
  const int index = min(float_to_int(at), size - 1);
  t = at - index;
  return make_int2(index, min(index + 1, size - 1));
}

ccl_device_inline float lookup_table_read(KernelGlobals kg, const float x, const int offset, const int size)
{
  float t;
  const int2 at = offset + lookup_table_between(x, size, t);
  return mix(kernel_data_fetch(lookup_table, at.x), kernel_data_fetch(lookup_table, at.y), t);
}

ccl_device_inline float lookup_table_read_2D(
    KernelGlobals kg, const float x, const float y, const int offset, const int xsize, const int ysize)
{
  float tx, ty;
  const int2 ix = lookup_table_between(x, xsize, tx);
  const int2 iy = offset + xsize * lookup_table_between(y, ysize, ty);
  const float2 rows = mix(
      make_float2(kernel_data_fetch(lookup_table, iy.x + ix.x), kernel_data_fetch(lookup_table, iy.y + ix.x)),
      make_float2(kernel_data_fetch(lookup_table, iy.x + ix.y), kernel_data_fetch(lookup_table, iy.y + ix.y)),
      tx);
  return mix(rows.x, rows.y, ty);
}

ccl_device_noinline float lookup_table_read_3D(KernelGlobals kg,
                                               const float x,
                                               const float y,
                                               const float z,
                                               const int offset,
                                               const int xsize,
                                               const int ysize,
                                               const int zsize)
{
  float tx, ty, tz;
  const int2 ix = lookup_table_between(x, xsize, tx);
  const int2 iy = xsize * lookup_table_between(y, ysize, ty);
  const int2 iz = offset + xsize * ysize * lookup_table_between(z, zsize, tz);
  const int4 rows = make_int4(iz.x + iy.x, iz.x + iy.y, iz.y + iy.x, iz.y + iy.y);
  const int4 from = rows + ix.x, to = rows + ix.y;
  const float4 a = make_float4(kernel_data_fetch(lookup_table, from.x),
                               kernel_data_fetch(lookup_table, from.y),
                               kernel_data_fetch(lookup_table, from.z),
                               kernel_data_fetch(lookup_table, from.w));
  const float4 b = make_float4(kernel_data_fetch(lookup_table, to.x),
                               kernel_data_fetch(lookup_table, to.y),
                               kernel_data_fetch(lookup_table, to.z),
                               kernel_data_fetch(lookup_table, to.w));
  const float4 row = mix(a, b, tx);
  const float2 plane = mix(make_float2(row.x, row.z), make_float2(row.y, row.w), ty);
  return mix(plane.x, plane.y, tz);
}

CCL_NAMESPACE_END
