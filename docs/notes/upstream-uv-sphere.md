# Upstream proposal: a UV sphere in linear time

A proposal for Blender, for the project owner to submit. Bylonder carries the same change as
`tools/blender-port/wasm/patches/uv_sphere_direct.patch`.

## Problem

`bmo_create_uvsphere_exec` (`source/blender/bmesh/operators/bmo_primitive.cc`) builds one meridian, then runs
`extrude_edge_only` and `rotate` once per segment. Each of those operators passes over the whole mesh (operator flag
layers in `BMO_push` and `BMO_pop`, `BMO_slot_buffer_from_enabled_flag`, mempool iteration), so the work grows with
segments times vertices. Desktop Blender 5.2.3 on one thread, `mesh.primitive_uv_sphere_add` with segments equal to
rings:

| Segments | Vertices | Time |
|---|---|---|
| 64 | 4,034 | 0.10 s |
| 128 | 16,258 | 0.67 s |
| 256 | 65,282 | 6.26 s |
| 362 | 130,684 | 21.7 s |
| 500 | 249,502 | 68.8 s |

A CPU profile of the 65k case: mempool iteration 24%, `BMO_push` and `BMO_pop` 24%, flag counting and slot buffers
13%. The geometry work itself is a few percent.

## Change

The meridians and the quads between them are made directly: each meridian's vertices are copied from the last and
rotated with the same matrix the `rotate` operator builds (`copy_m4_m3`, `transform_pivot_set_m4`, `mul_m4_v3`), and
each quad is made with the corner order `extrude_edge_only` gives it. The final `remove_doubles` and the UV and matrix
steps are unchanged. The vertices are created in the same order with bit-identical coordinates, so `remove_doubles`
keeps the same ones: vertex indices, positions and selection do not change.

Edges and faces are the same, each face with the same corners from the same first corner and the same UVs. Their
order changes, and becomes deterministic: today it follows the iteration order of `extrude_edge_only`'s
`boundary_map.out`, a GHash keyed by element pointers, so it depends on memory addresses. Two builds of 5.2.3 already
give different edge and face orders for the same sphere (Windows desktop and a WebAssembly build were compared).

A further step for Blender's developers to decide: making the final mesh directly, without `remove_doubles`, in a
clean order (north pole, each meridian's rings, south pole). It would be faster still and simpler, and it would change
vertex indices, which today follow from which duplicates `remove_doubles` keeps.

## Measurements

The change in Bylonder's WebAssembly build of 5.2.3, the operator timed from Python. Before and after give the same
vertex positions index for index (bit-exact), the same selection, the same edge set and the same face set with corner
UVs at every size below:

| Size | Vertices | Before | After | Speedup |
|---|---|---|---|---|
| 33 x 17 | 530 | 0.011 s | 0.003 s | 3.4x |
| 64 x 32 | 1,986 | 0.047 s | 0.006 s | 7.8x |
| 101 x 51 | 5,052 | 0.163 s | 0.011 s | 14.7x |
| 128 x 128 | 16,258 | 0.609 s | 0.033 s | 18.4x |
| 256 x 256 | 65,282 | 6.50 s | 0.14 s | 46x |
| 500 x 500 | 249,502 | 73.7 s | 0.84 s | 88x (operator called directly, not compared) |

Also checked equal at 3 x 2, 4 x 3, 5 x 4, 8 x 6, 12 x 7, 9 x 5, 7 x 13, 16 x 8, 32 x 16 and 100 x 50.

## Patch

```diff
--- a/source/blender/bmesh/operators/bmo_primitive.cc
+++ b/source/blender/bmesh/operators/bmo_primitive.cc
@@ -12,6 +12,7 @@
 
 #include "MEM_guardedalloc.h"
 
+#include "BLI_array.hh"
 #include "BLI_math_base_safe.h"
 #include "BLI_math_matrix.h"
 #include "BLI_math_rotation.h"
@@ -852,9 +853,7 @@
   const int cd_loop_uv_offset = CustomData_get_offset(&bm->ldata, CD_PROP_FLOAT2);
   const bool calc_uvs = (cd_loop_uv_offset != -1) && BMO_slot_bool_get(op->slots_in, "calc_uvs");
 
-  BMOperator bmop, prevop;
-  BMVert *eve, *preveve;
-  BMEdge *e;
+  BMVert *eve;
   BMIter iter;
   const float axis[3] = {0, 0, 1};
   float vec[3], mat[4][4], cmat[3][3];
@@ -865,48 +864,46 @@
   const float phid = float(M_PI) / tot;
   // const float phi = 0.25f * float(M_PI); /* UNUSED. */
 
-  /* one segment first */
+  /* One segment first: a meridian from the north pole to the south pole. */
+  Array<BMVert *> meridian(tot + 1), next(tot + 1);
   for (a = 0; a <= tot; a++) {
-    /* Going in this direction, then edge extruding, makes normals face outward */
+    /* Going in this direction makes normals face outward. */
     float sin_phi, cos_phi;
     sin_cos_from_fraction(a, 2 * tot, &sin_phi, &cos_phi);
 
     vec[0] = 0.0f;
     vec[1] = rad * sin_phi;
     vec[2] = rad * cos_phi;
-    eve = BM_vert_create(bm, vec, nullptr, BM_CREATE_NOP);
-    BMO_vert_flag_enable(bm, eve, VERT_MARK);
+    meridian[a] = BM_vert_create(bm, vec, nullptr, BM_CREATE_NOP);
+    BMO_vert_flag_enable(bm, meridian[a], VERT_MARK);
 
     if (a != 0) {
-      e = BM_edge_create(bm, preveve, eve, nullptr, BM_CREATE_NOP);
-      BMO_edge_flag_enable(bm, e, EDGE_ORIG);
+      BM_edge_create(bm, meridian[a - 1], meridian[a], nullptr, BM_CREATE_NOP);
     }
-
-    preveve = eve;
   }
 
-  /* extrude and rotate; negative phi to make normals face outward */
+  /* Each next meridian is the last one rotated about the south pole (negative phi to make normals face outward) and
+   * joined to it by quads, made directly rather than by an extrude and a rotate per segment, which pass over the whole
+   * mesh each: the vertices are created in the same order with the same coordinates, so the merge below keeps the same
+   * ones. */
   axis_angle_to_mat3(cmat, axis, -(M_PI * 2) / seg);
+  float rotate[4][4];
+  copy_m4_m3(rotate, cmat);
+  transform_pivot_set_m4(rotate, vec);
 
   for (a = 0; a < seg; a++) {
-    if (a) {
-      BMO_op_initf(bm, &bmop, op->flag, "extrude_edge_only edges=%S", &prevop, "geom.out");
-      BMO_op_exec(bm, &bmop);
-      BMO_op_finish(bm, &prevop);
+    for (int ring = 0; ring <= tot; ring++) {
+      float co[3];
+      copy_v3_v3(co, meridian[ring]->co);
+      mul_m4_v3(rotate, co);
+      next[ring] = BM_vert_create(bm, co, nullptr, BM_CREATE_NOP);
+      BMO_vert_flag_enable(bm, next[ring], VERT_MARK);
     }
-    else {
-      BMO_op_initf(bm, &bmop, op->flag, "extrude_edge_only edges=%fe", EDGE_ORIG);
-      BMO_op_exec(bm, &bmop);
+    for (int ring = 0; ring < tot; ring++) {
+      BMVert *quad[4] = {meridian[ring + 1], meridian[ring], next[ring], next[ring + 1]};
+      BM_face_create_verts(bm, quad, 4, nullptr, BM_CREATE_NOP, true);
     }
-
-    BMO_slot_buffer_flag_enable(bm, bmop.slots_out, "geom.out", BM_VERT, VERT_MARK);
-    BMO_op_callf(bm, op->flag, "rotate cent=%v matrix=%m3 verts=%S", vec, cmat, &bmop, "geom.out");
-
-    prevop = bmop;
-  }
-
-  if (a) {
-    BMO_op_finish(bm, &bmop);
+    std::swap(meridian, next);
   }
 
   {
```
