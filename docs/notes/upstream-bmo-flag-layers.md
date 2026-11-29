# Upstream proposal: BMesh operator flag layers without copying

A proposal for Blender, for the project owner to submit. Bylonder carries the same change as
`tools/blender-port/wasm/patches/bmo_flag_layers.patch`.

## Problem

Each BMesh operator runs on a tool flag layer of its own: `BMO_push` (`source/blender/bmesh/intern/bmesh_operators.cc`)
makes three new mempools of records one layer wider (vertices, edges, faces) and copies every element's flags into
them, and `BMO_pop` does the same into narrower pools. Two reallocations and copies of every element's flags per
operator call weigh most on operators that call other operators per step. In Bylonder's WebAssembly build of Blender
5.2.3, on a 500 x 500 grid (251,001 vertices), the share of each operator's time spent in `BMO_push`, `BMO_pop` and
the flag layer functions (inclusive):

| Operator | Time | Share |
|---|---|---|
| `extrude_face_region`, all faces | 0.86 s | 11% |
| `inset_region`, all faces | 0.11 s | 13% |
| `bevel`, a quarter of the edges, 2 segments | 1.40 s | 4% |
| `subdivide_edges`, 1 cut, grid fill | 1.17 s | 7% |
| `subdivide_edgering`, 2,000 edges | 0.35 s | 21% |
| `spin`, 64 steps | 11.5 s | 72% |
| `remove_doubles` | 1.12 s | 9% |

## Change

The flag records keep room for more layers than are in use: `totflags` is the room, doubled when an operator nests
deeper than it. `BMO_push` clears its own layer in place, in the pass over the elements it already makes to set their
indices and clear their API flags; `BMO_pop` only makes that pass again, without new pools or copies. Elements made
during an operator get records of the full room, all cleared, as before. The flags' reads and writes and the operator
API do not change.

## Measurements

The same build, before and after, operators called from Python on the 251,001-vertex grid, runs interleaved (before,
after) over four rounds, with a control of the build before against itself:

| Operator | Before (median) | After (median) | Change | Control's spread |
|---|---|---|---|---|
| `spin`, 64 steps | 10.7 s | 7.2 s | 1.5x faster in every round | up to 7% |
| `remove_doubles` | 0.88 s | 0.86 s | none | up to 30% |
| `extrude_face_region` | 0.37 s | 0.36 s | none | up to 17% |
| `subdivide_edges` | 1.07 s | 1.04 s | none | up to 14% |

Results are the same: on a 120 x 120 grid, inset, bevel, subdivide, the edge ring cut and remove doubles give the same
vertex positions, edges and faces in the same order; extrude and spin give the same vertex positions and the same
edges and faces in another order, which already depends on memory addresses (`extrude_edge_only` and
`extrude_face_region` make their new elements in the iteration order of a GHash keyed by element pointers). Circles,
cylinders and cones of 3 to 16,000 vertices are the same in every element.

What remains of push and pop is that pass over every element (spin still spends about 59% in it). Doing without it
would mean relying on `elem_index_dirty` for indices and not clearing API flags as an operator ends, which callers may
depend on, so it is left as it is.

## Patch

```diff
--- a/source/blender/bmesh/intern/bmesh_operators.cc
+++ b/source/blender/bmesh/intern/bmesh_operators.cc
@@ -24,9 +24,9 @@
 namespace blender {
 
 /* forward declarations */
-static void bmo_flag_layer_alloc(BMesh *bm);
-static void bmo_flag_layer_free(BMesh *bm);
-static void bmo_flag_layer_clear(BMesh *bm);
+static void bmo_flag_layer_grow(BMesh *bm);
+static void bmo_flag_layer_clear(BMesh *bm, bool clear_api_flags);
+static void bmo_flag_layer_reindex(BMesh *bm);
 static int bmo_name_to_slotcode(const BMOpSlot slot_args[BMO_OP_MAX_SLOTS],
                                 const char *identifier);
 static int bmo_name_to_slotcode_check(const BMOpSlot slot_args[BMO_OP_MAX_SLOTS],
@@ -59,25 +59,25 @@
   op->flag &= ~op_flag;
 }
 
+/* The tool flag records keep room for more layers than are in use (`totflags`, doubled when an operator nests deeper
+ * than it), so an operator's layer is cleared in place instead of every record being copied into new pools as it
+ * starts and again as it ends. */
 void BMO_push(BMesh *bm, BMOperator * /*op*/)
 {
   bm->toolflag_index++;
 
   BLI_assert(bm->totflags > 0);
 
-  /* add flag layer, if appropriate */
-  if (bm->toolflag_index > 0) {
-    bmo_flag_layer_alloc(bm);
-  }
-  else {
-    bmo_flag_layer_clear(bm);
+  if (bm->toolflag_index >= bm->totflags) {
+    bmo_flag_layer_grow(bm);
   }
+  bmo_flag_layer_clear(bm, bm->toolflag_index > 0);
 }
 
 void BMO_pop(BMesh *bm)
 {
   if (bm->toolflag_index > 0) {
-    bmo_flag_layer_free(bm);
+    bmo_flag_layer_reindex(bm);
   }
 
   bm->toolflag_index--;
@@ -1193,19 +1193,16 @@
  * all operators have been executed. This would
  * save a lot of realloc potentially.
  */
-static void bmo_flag_layer_alloc(BMesh *bm)
+/* Room for twice the layers: each record copied into pools of the larger size, the new layers cleared. */
+static void bmo_flag_layer_grow(BMesh *bm)
 {
-  /* set the index values since we are looping over all data anyway,
-   * may save time later on */
-
-  BLI_mempool *voldpool = bm->vtoolflagpool; /* old flag pool */
-  BLI_mempool *eoldpool = bm->etoolflagpool; /* old flag pool */
-  BLI_mempool *foldpool = bm->ftoolflagpool; /* old flag pool */
+  BLI_mempool *voldpool = bm->vtoolflagpool;
+  BLI_mempool *eoldpool = bm->etoolflagpool;
+  BLI_mempool *foldpool = bm->ftoolflagpool;
 
-  /* store memcpy size for reuse */
   const size_t old_totflags_size = (bm->totflags * sizeof(BMFlagLayer));
 
-  bm->totflags++;
+  bm->totflags *= 2;
 
   bm->vtoolflagpool = BLI_mempool_create(
       sizeof(BMFlagLayer) * bm->totflags, bm->totvert, 512, BLI_MEMPOOL_NOP);
@@ -1214,114 +1211,67 @@
   bm->ftoolflagpool = BLI_mempool_create(
       sizeof(BMFlagLayer) * bm->totflags, bm->totface, 512, BLI_MEMPOOL_NOP);
 
-  /* now go through and memcpy all the flags. Loops don't get a flag layer at this time. */
+  /* Loops don't get a flag layer at this time. */
   BMIter iter;
-  int i;
 
   BMVert_OFlag *v_oflag;
-  BLI_mempool *newpool = bm->vtoolflagpool;
-  BM_ITER_MESH_INDEX (v_oflag, &iter, bm, BM_VERTS_OF_MESH, i) {
+  BM_ITER_MESH (v_oflag, &iter, bm, BM_VERTS_OF_MESH) {
     void *oldflags = v_oflag->oflags;
-    v_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_calloc(newpool));
+    v_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_calloc(bm->vtoolflagpool));
     memcpy(v_oflag->oflags, oldflags, old_totflags_size);
-    BM_elem_index_set(&v_oflag->base, i); /* set_inline */
-    BM_ELEM_API_FLAG_CLEAR((BMElemF *)v_oflag);
   }
 
   BMEdge_OFlag *e_oflag;
-  newpool = bm->etoolflagpool;
-  BM_ITER_MESH_INDEX (e_oflag, &iter, bm, BM_EDGES_OF_MESH, i) {
+  BM_ITER_MESH (e_oflag, &iter, bm, BM_EDGES_OF_MESH) {
     void *oldflags = e_oflag->oflags;
-    e_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_calloc(newpool));
+    e_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_calloc(bm->etoolflagpool));
     memcpy(e_oflag->oflags, oldflags, old_totflags_size);
-    BM_elem_index_set(&e_oflag->base, i); /* set_inline */
-    BM_ELEM_API_FLAG_CLEAR((BMElemF *)e_oflag);
   }
 
   BMFace_OFlag *f_oflag;
-  newpool = bm->ftoolflagpool;
-  BM_ITER_MESH_INDEX (f_oflag, &iter, bm, BM_FACES_OF_MESH, i) {
+  BM_ITER_MESH (f_oflag, &iter, bm, BM_FACES_OF_MESH) {
     void *oldflags = f_oflag->oflags;
-    f_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_calloc(newpool));
+    f_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_calloc(bm->ftoolflagpool));
     memcpy(f_oflag->oflags, oldflags, old_totflags_size);
-    BM_elem_index_set(&f_oflag->base, i); /* set_inline */
-    BM_ELEM_API_FLAG_CLEAR((BMElemF *)f_oflag);
   }
 
   BLI_mempool_destroy(voldpool);
   BLI_mempool_destroy(eoldpool);
   BLI_mempool_destroy(foldpool);
-
-  bm->elem_index_dirty &= ~(BM_VERT | BM_EDGE | BM_FACE);
 }
 
-static void bmo_flag_layer_free(BMesh *bm)
+/* As an operator ends: the elements' indices set and their API flags cleared, as when its layer was freed. */
+static void bmo_flag_layer_reindex(BMesh *bm)
 {
-  /* set the index values since we are looping over all data anyway,
-   * may save time later on */
-
-  BLI_mempool *voldpool = bm->vtoolflagpool;
-  BLI_mempool *eoldpool = bm->etoolflagpool;
-  BLI_mempool *foldpool = bm->ftoolflagpool;
-
-  /* store memcpy size for reuse */
-  const size_t new_totflags_size = ((bm->totflags - 1) * sizeof(BMFlagLayer));
-
-  /* de-increment the totflags first. */
-  bm->totflags--;
-
-  bm->vtoolflagpool = BLI_mempool_create(new_totflags_size, bm->totvert, 512, BLI_MEMPOOL_NOP);
-  bm->etoolflagpool = BLI_mempool_create(new_totflags_size, bm->totedge, 512, BLI_MEMPOOL_NOP);
-  bm->ftoolflagpool = BLI_mempool_create(new_totflags_size, bm->totface, 512, BLI_MEMPOOL_NOP);
-
-  /* now go through and memcpy all the flag */
   BMIter iter;
   int i;
 
-  BMVert_OFlag *v_oflag;
-  BLI_mempool *newpool = bm->vtoolflagpool;
-  BM_ITER_MESH_INDEX (v_oflag, &iter, bm, BM_VERTS_OF_MESH, i) {
-    void *oldflags = v_oflag->oflags;
-    v_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_alloc(newpool));
-    memcpy(v_oflag->oflags, oldflags, new_totflags_size);
-    BM_elem_index_set(&v_oflag->base, i); /* set_inline */
-    BM_ELEM_API_FLAG_CLEAR((BMElemF *)v_oflag);
-  }
-
-  BMEdge_OFlag *e_oflag;
-  newpool = bm->etoolflagpool;
-  BM_ITER_MESH_INDEX (e_oflag, &iter, bm, BM_EDGES_OF_MESH, i) {
-    void *oldflags = e_oflag->oflags;
-    e_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_alloc(newpool));
-    memcpy(e_oflag->oflags, oldflags, new_totflags_size);
-    BM_elem_index_set(&e_oflag->base, i); /* set_inline */
-    BM_ELEM_API_FLAG_CLEAR((BMElemF *)e_oflag);
-  }
-
-  BMFace_OFlag *f_oflag;
-  newpool = bm->ftoolflagpool;
-  BM_ITER_MESH_INDEX (f_oflag, &iter, bm, BM_FACES_OF_MESH, i) {
-    void *oldflags = f_oflag->oflags;
-    f_oflag->oflags = static_cast<BMFlagLayer *>(BLI_mempool_alloc(newpool));
-    memcpy(f_oflag->oflags, oldflags, new_totflags_size);
-    BM_elem_index_set(&f_oflag->base, i); /* set_inline */
-    BM_ELEM_API_FLAG_CLEAR((BMElemF *)f_oflag);
+  BMElemF *ele;
+  BM_ITER_MESH_INDEX (ele, &iter, bm, BM_VERTS_OF_MESH, i) {
+    BM_elem_index_set(ele, i); /* set_inline */
+    BM_ELEM_API_FLAG_CLEAR(ele);
+  }
+  BM_ITER_MESH_INDEX (ele, &iter, bm, BM_EDGES_OF_MESH, i) {
+    BM_elem_index_set(ele, i); /* set_inline */
+    BM_ELEM_API_FLAG_CLEAR(ele);
+  }
+  BM_ITER_MESH_INDEX (ele, &iter, bm, BM_FACES_OF_MESH, i) {
+    BM_elem_index_set(ele, i); /* set_inline */
+    BM_ELEM_API_FLAG_CLEAR(ele);
   }
 
-  BLI_mempool_destroy(voldpool);
-  BLI_mempool_destroy(eoldpool);
-  BLI_mempool_destroy(foldpool);
-
   bm->elem_index_dirty &= ~(BM_VERT | BM_EDGE | BM_FACE);
 }
 
-static void bmo_flag_layer_clear(BMesh *bm)
+/* The current operator's layer cleared, the elements' indices set (and their API flags cleared, as a nested operator
+ * starts). */
+static void bmo_flag_layer_clear(BMesh *bm, const bool clear_api_flags)
 {
   /* set the index values since we are looping over all data anyway,
    * may save time later on */
   const BMFlagLayer zero_flag = {0};
 
-  const int totflags_offset = bm->totflags - 1;
+  const int totflags_offset = bm->toolflag_index;
 
   /* now go through and memcpy all the flag */
   {
@@ -1331,6 +1281,9 @@
     BM_ITER_MESH_INDEX (ele, &iter, bm, BM_VERTS_OF_MESH, i) {
       ele->oflags[totflags_offset] = zero_flag;
       BM_elem_index_set(&ele->base, i); /* set_inline */
+      if (clear_api_flags) {
+        BM_ELEM_API_FLAG_CLEAR((BMElemF *)ele);
+      }
     }
   }
   {
@@ -1340,6 +1293,9 @@
     BM_ITER_MESH_INDEX (ele, &iter, bm, BM_EDGES_OF_MESH, i) {
       ele->oflags[totflags_offset] = zero_flag;
       BM_elem_index_set(&ele->base, i); /* set_inline */
+      if (clear_api_flags) {
+        BM_ELEM_API_FLAG_CLEAR((BMElemF *)ele);
+      }
     }
   }
   {
@@ -1349,6 +1305,9 @@
     BM_ITER_MESH_INDEX (ele, &iter, bm, BM_FACES_OF_MESH, i) {
       ele->oflags[totflags_offset] = zero_flag;
       BM_elem_index_set(&ele->base, i); /* set_inline */
+      if (clear_api_flags) {
+        BM_ELEM_API_FLAG_CLEAR((BMElemF *)ele);
+      }
     }
   }
 
```
