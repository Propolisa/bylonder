# Upstream proposal: a cone's tip in linear time

A proposal for Blender, for the project owner to submit. Bylonder carries the same change as
`tools/blender-port/wasm/patches/cone_tip_linear.patch`.

## Problem

`bmo_create_cone_exec` (`source/blender/bmesh/operators/bmo_primitive.cc`) builds a cone with a radius of 0 (the default
cone's tip) as a cylinder, then collapses each side face's top edge (`BM_edge_collapse`, from the first side face to
the last). Each collapse removes the vertex kept by the one before, whose edges grow by two with every collapse, so the
tip costs time quadratic in the vertex count: 1.8 s for a default cone of 8,000 vertices in desktop Blender 5.2.3.

## Change

The side faces are collapsed from the last to the first. Each collapse then removes a vertex with a few edges into the
same vertex (the last), and the result is the same mesh: the same vertices, edges and faces, in the same order.

## Measurements

The change in Bylonder's WebAssembly build of 5.2.3 (with `faces_join_linear.patch`, docs/notes/upstream-faces-join.md),
each operator timed from Python. Before and after give the same vertex positions (bit-exact), selection, edges and faces
with corner UVs, all in the same element order, for cones of 3, 4, 5, 8, 33, 1000, 4000 and 8000 vertices, with a tip
and without:

| Cone with a tip | Vertices | Before | After | Speedup |
|---|---|---|---|---|
| 1,000 segments | 1,001 | 0.024 s | 0.004 s | 6x |
| 4,000 segments | 4,001 | 0.366 s | 0.010 s | 35x |
| 8,000 segments | 8,001 | 1.68 s | 0.020 s | 83x |

## Patch

```diff
--- a/source/blender/bmesh/operators/bmo_primitive.cc
+++ b/source/blender/bmesh/operators/bmo_primitive.cc
@@ -1474,24 +1474,25 @@
     BM_mesh_calc_uvs_cone(bm, mat, rad2, rad1, segs, cap_ends, FACE_MARK, cd_loop_uv_offset);
   }
 
-  /* Collapse vertices at the first end. */
+  /* Collapse vertices at the first end, from the last side face back: each collapse then removes a vertex with a few
+   * edges into the one kept (the last), rather than the one kept so far, whose edges grow with every collapse. */
   if (rad1 == 0.0f) {
     if (cap_ends) {
       BM_vert_kill(bm, cent1);
     }
-    for (int i = 0; i < side_faces_len; i++) {
+    for (int i = side_faces_len - 1; i >= 0; i--) {
       f = side_faces[i];
       BMLoop *l = BM_FACE_FIRST_LOOP(f);
       BM_edge_collapse(bm, l->prev->e, l->prev->v, true, true);
     }
   }
 
-  /* Collapse vertices at the second end. */
+  /* Collapse vertices at the second end, from the last side face back (as at the first end). */
   if (rad2 == 0.0f) {
     if (cap_ends) {
       BM_vert_kill(bm, cent2);
     }
-    for (int i = 0; i < side_faces_len; i++) {
+    for (int i = side_faces_len - 1; i >= 0; i--) {
       f = side_faces[i];
       BMLoop *l = BM_FACE_FIRST_LOOP(f);
       BM_edge_collapse(bm, l->next->e, l->next->v, true, true);
```
