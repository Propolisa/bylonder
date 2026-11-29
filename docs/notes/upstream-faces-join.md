# Upstream proposal: joining a fan of faces in linear time

A proposal for Blender, for the project owner to submit. Bylonder carries the same change as
`tools/blender-port/wasm/patches/faces_join_linear.patch`.

## Problem

Add > Mesh > Circle, Cylinder and Cone with the NGON fill build each cap as a fan of triangles around a center vertex,
then merge the fan into one n-gon with `dissolve_faces`, which calls `BM_faces_join`
(`source/blender/bmesh/intern/bmesh_core.cc`). For every edge shared by two of the joined faces, `BM_faces_join` asks
`bm_vert_is_manifold_flagged` about both of its vertices, which walks all the faces around the vertex. In a fan every
inner edge has the center vertex, so the join is quadratic in the cap's vertex count. Desktop Blender 5.2.3 on one
thread:

| Operator | Vertices | Time |
|---|---|---|
| Circle, NGON fill | 4,000 / 16,000 / 64,000 | 0.12 s / 3.6 s / 128 s |
| Cylinder, NGON caps | 8,000 / 16,000 | 0.27 s / 2.4 s |
| Cone, NGON caps | 4,000 / 8,000 | 0.26 s / 1.8 s |

A CPU profile of the 16,000 circle spends 66% of its time in `BM_faces_join` itself.

## Change

A vertex is tested once. The loop already flags a vertex it found manifold (`_FLAG_JF`), and the answer cannot change
while it runs (it depends on the faces' flags, which the loop does not change), so a flagged vertex counts as manifold
without testing it again. Nothing else changes: the joined face, its corners, the deleted edges and vertices and the
order of everything are the same.

## Measurements

The change in Bylonder's WebAssembly build of 5.2.3, each operator timed from Python. Before and after give the same
vertex positions (bit-exact), selection, edges and faces with corner UVs, all in the same element order, for circles,
cylinders and cones of 3, 4, 5, 8, 33, 1000, 4000 and 8000 or 16000 vertices:

| Case | Vertices | Before | After | Speedup |
|---|---|---|---|---|
| Circle | 4,000 | 0.137 s | 0.015 s | 9x |
| Circle | 16,000 | 2.22 s | 0.040 s | 55x |
| Cylinder | 8,000 | 0.298 s | 0.020 s | 15x |
| Cylinder | 16,000 | 1.65 s | 0.063 s | 26x |
| Cone, both radii above 0 | 8,000 | 0.323 s | 0.008 s | 40x |
| Cone, tip (radius 0) | 8,001 | 1.68 s | 1.06 s | 1.6x |

The cone with a tip stays slow for another reason: collapsing the side faces into the tip (`BM_edge_collapse` once per
side face) walks the tip's growing ring of edges each time.

## Patch

```diff
--- a/source/blender/bmesh/intern/bmesh_core.cc
+++ b/source/blender/bmesh/intern/bmesh_core.cc
@@ -1305,8 +1305,12 @@
         }
       }
       else if (rlen == 2) {
-        const bool d1 = bm_vert_is_manifold_flagged(l_iter->e->v1, _FLAG_JF);
-        const bool d2 = bm_vert_is_manifold_flagged(l_iter->e->v2, _FLAG_JF);
+        /* A vertex flagged here was found manifold already: testing it again, over all its edges' faces, would make
+         * joining a fan (a cap's triangles around its center) quadratic in the faces it has. */
+        const bool d1 = BM_ELEM_API_FLAG_TEST(l_iter->e->v1, _FLAG_JF) ||
+                        bm_vert_is_manifold_flagged(l_iter->e->v1, _FLAG_JF);
+        const bool d2 = BM_ELEM_API_FLAG_TEST(l_iter->e->v2, _FLAG_JF) ||
+                        bm_vert_is_manifold_flagged(l_iter->e->v2, _FLAG_JF);
 
         if (!d1 && !d2 && !BM_ELEM_API_FLAG_TEST(l_iter->e, _FLAG_JF)) {
           /* don't remove an edge it makes up the side of another face
```
