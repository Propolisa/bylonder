/* What Blender's mathutils (source/blender/python/mathutils) calls of BLI's math for rotations, inverses and geometry,
 * for the mathutils Blender's scripts import on the page (src/python/mathutils.js): each function reads its floats from
 * the shared block and leaves its result there. Matrices are BLI's, column by column. */
#include "BLI_boxpack_2d.h"
#include "BLI_math_geom.h"
#include "BLI_math_matrix.h"
#include "BLI_math_rotation.h"
#include "BLI_math_vector.h"
#include "MEM_guardedalloc.h"

using namespace blender;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

static float values[32];
EXPORT(mathutils_values) float *mathutils_values() { return values; }

using Mat3 = float (*)[3];
using Mat4 = float (*)[4];

EXPORT(mathutils_euler_to_matrix) void mathutils_euler_to_matrix(const int order)
{
  const float eul[3] = {values[0], values[1], values[2]};
  eulO_to_mat3(Mat3(values), eul, order);
}
EXPORT(mathutils_quaternion_to_matrix) void mathutils_quaternion_to_matrix()
{
  float quat[4];
  copy_qt_qt(quat, values);
  quat_to_mat3(Mat3(values), quat);
}
EXPORT(mathutils_matrix_to_quaternion) void mathutils_matrix_to_quaternion()
{
  float mat[3][3];
  copy_m3_m3(mat, Mat3(values));
  mat3_to_quat(values, mat);
}
/* `compatible`: an Euler at values[9] the result stays close to. */
EXPORT(mathutils_matrix_to_euler) void mathutils_matrix_to_euler(const int order, const bool compatible)
{
  float mat[3][3];
  copy_m3_m3(mat, Mat3(values));
  compatible ? mat3_to_compatible_eulO(values, values + 9, order, mat) : mat3_to_eulO(values, order, mat);
}
/* An axis and angle, as mathutils.Quaternion takes them, and back. */
EXPORT(mathutils_axis_angle_to_quaternion) void mathutils_axis_angle_to_quaternion()
{
  const float axis[3] = {values[0], values[1], values[2]}, angle = values[3];
  axis_angle_to_quat(values, axis, angle);
}
EXPORT(mathutils_quaternion_to_axis_angle) void mathutils_quaternion_to_axis_angle()
{
  float quat[4];
  normalize_qt_qt(quat, values);
  quat_to_axis_angle(values, values + 3, quat);
}
EXPORT(mathutils_rotation_difference) void mathutils_rotation_difference()
{
  float a[3], b[3];
  normalize_v3_v3(a, values);
  normalize_v3_v3(b, values + 3);
  rotation_between_vecs_to_quat(values, a, b);
}
/* The quaternion at values[4]'s sign and turns for the one before it. */
EXPORT(mathutils_quaternion_make_compatible) void mathutils_quaternion_make_compatible()
{
  float quat[4];
  const float length = normalize_qt_qt(quat, values);
  quat_to_compatible_quat(values, quat, values + 4);
  mul_qt_fl(values, length);
}
/* A quaternion at values, a vector after it: the vector turned. */
EXPORT(mathutils_quaternion_rotate_vector) void mathutils_quaternion_rotate_vector()
{
  float vec[3];
  copy_v3_v3(vec, values + 4);
  mul_qt_v3(values, vec);
  copy_v3_v3(values, vec);
}
EXPORT(mathutils_euler_rotate_axis) void mathutils_euler_rotate_axis(const int order, const int axis) { rotate_eulO(values, order, char(axis), values[3]); }
/* A 4x4 matrix's inverse (a smaller one is its corner), or false. */
EXPORT(mathutils_invert) bool mathutils_invert()
{
  float mat[4][4];
  copy_m4_m4(mat, Mat4(values));
  return invert_m4_m4(Mat4(values), mat);
}
/* A 4x4 matrix's location, rotation (a quaternion) and scale. */
EXPORT(mathutils_decompose) void mathutils_decompose()
{
  float mat[4][4], rotation[3][3];
  copy_m4_m4(mat, Mat4(values));
  mat4_to_loc_rot_size(values, rotation, values + 7, mat);
  mat3_normalized_to_quat_fast(values + 3, rotation);
}
/* mathutils.geometry.barycentric_transform: a point and a triangle, then the triangle it moves to. */
EXPORT(mathutils_barycentric_transform) void mathutils_barycentric_transform()
{
  float point[3];
  transform_point_by_tri_v3(point, values, values + 12, values + 15, values + 18, values + 3, values + 6, values + 9);
  copy_v3_v3(values, point);
}
/* mathutils.geometry.intersect_line_plane: a line's two points, then a plane's point and normal. */
EXPORT(mathutils_intersect_line_plane) bool mathutils_intersect_line_plane()
{
  float point[3];
  const bool found = isect_line_plane_v3(point, values, values + 3, values + 6, values + 9);
  copy_v3_v3(values, point);
  return found;
}
/* mathutils.geometry.box_pack_2d: `count` boxes of x, y, width and height, placed; the size they fill, in the block. */
EXPORT(mathutils_box_pack_2d) void mathutils_box_pack_2d(float (*boxes)[4], const int count)
{
  BoxPack *packed = MEM_new_array_zeroed<BoxPack>(count, __func__);
  for (int i = 0; i < count; i++) {
    packed[i].w = boxes[i][2];
    packed[i].h = boxes[i][3];
    packed[i].index = uint(i);
  }
  BLI_box_pack_2d(packed, uint(count), true, &values[0], &values[1]);
  for (int i = 0; i < count; i++) {
    boxes[packed[i].index][0] = packed[i].x;
    boxes[packed[i].index][1] = packed[i].y;
  }
  MEM_delete(packed);
}
