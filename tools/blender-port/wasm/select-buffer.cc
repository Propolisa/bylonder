/* The select buffer Blender's edit-mesh picking reads (draw_select_buffer.cc), drawn on the CPU: the module has no GPU
 * past the seam. Each selectable object's faces, edges and vertices write their select IDs where they are nearest, as
 * select_engine.cc numbers and depth-tests them (edges and vertices a little in front of their faces), so a click
 * picks what is in view and X-ray, which skips the buffer (XRAY_ENABLED), picks through. */

#include "BKE_editmesh.hh"
#include "BKE_object.hh"
#include "BLI_array.hh"
#include "BLI_math_matrix.hh"
#include "DEG_depsgraph_query.hh"
#include "DNA_object_types.h"
#include "DNA_scene_types.h"
#include "DNA_screen_types.h"
#include "DNA_view3d_types.h"
#include "DRW_select_buffer.hh"
#include "GPU_framebuffer.hh"
#include "bmesh.hh"

#include <algorithm>
#include <cmath>

namespace blender {

namespace {

/* Edges and vertices win over the faces they lie on, as select_engine.cc's polygon offsets make them. */
constexpr float EDGE_IN_FRONT = 1.002f, VERT_IN_FRONT = 1.004f;

struct SelectImage {
  int width = 0, height = 0;
  /* Per pixel: the select ID (0: none) and the inverse view depth, larger nearer, which is linear on the screen. */
  Array<uint> ids;
  Array<float> nearness;

  void clear(const int w, const int h)
  {
    width = w;
    height = h;
    ids.reinitialize(w * h);
    nearness.reinitialize(w * h);
    ids.fill(0);
    nearness.fill(0.0f);
  }

  void write(const int x, const int y, const float near, const uint id)
  {
    if (x < 0 || y < 0 || x >= width || y >= height) {
      return;
    }
    const int i = y * width + x;
    if (near >= nearness[i]) {
      nearness[i] = near;
      ids[i] = id;
    }
  }
};

SELECTID_Context select_context;
SelectImage image;

/* A point on the region (pixels, y up) with its inverse view depth; w <= 0 behind the view. */
struct Projected {
  float x, y, near;
  bool in_front;
};

Projected project(const float4x4 &persmat, const float3 &co, const int w, const int h)
{
  const float4 clip = persmat * float4(co, 1.0f);
  if (clip.w <= 1e-6f) {
    return {0, 0, 0, false};
  }
  return {(clip.x / clip.w + 1.0f) * 0.5f * w, (clip.y / clip.w + 1.0f) * 0.5f * h, 1.0f / clip.w, true};
}

void draw_triangle(const Projected &a, const Projected &b, const Projected &c, const uint id)
{
  if (!a.in_front || !b.in_front || !c.in_front) {
    return;
  }
  const float area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  if (std::abs(area) < 1e-12f) {
    return;
  }
  const int x0 = std::max(0, int(std::floor(std::min({a.x, b.x, c.x}))));
  const int x1 = std::min(image.width - 1, int(std::ceil(std::max({a.x, b.x, c.x}))));
  const int y0 = std::max(0, int(std::floor(std::min({a.y, b.y, c.y}))));
  const int y1 = std::min(image.height - 1, int(std::ceil(std::max({a.y, b.y, c.y}))));
  for (int y = y0; y <= y1; y++) {
    for (int x = x0; x <= x1; x++) {
      const float px = x + 0.5f, py = y + 0.5f;
      const float wa = ((b.x - px) * (c.y - py) - (c.x - px) * (b.y - py)) / area;
      const float wb = ((c.x - px) * (a.y - py) - (a.x - px) * (c.y - py)) / area;
      const float wc = 1.0f - wa - wb;
      if (wa >= 0 && wb >= 0 && wc >= 0) {
        image.write(x, y, wa * a.near + wb * b.near + wc * c.near, id);
      }
    }
  }
}

void draw_line(const Projected &a, const Projected &b, const uint id)
{
  if (!a.in_front || !b.in_front) {
    return;
  }
  const int steps = std::max(1, int(std::ceil(std::max(std::abs(b.x - a.x), std::abs(b.y - a.y)))));
  for (int s = 0; s <= steps; s++) {
    const float t = float(s) / steps;
    image.write(int(a.x + (b.x - a.x) * t), int(a.y + (b.y - a.y) * t), (a.near + (b.near - a.near) * t) * EDGE_IN_FRONT, id);
  }
}

IndexRange alloc_range(IndexRange &total, const int size)
{
  const IndexRange range = IndexRange::from_begin_size(total.one_after_last(), size);
  total = IndexRange::from_begin_end(total.first(), range.one_after_last());
  return range;
}

/* select_engine.cc's edit_mesh_sync: faces, then edges, then vertices, each numbered from `initial_index` on. */
ElemIndexRanges draw_edit_mesh(Object *ob, const float4x4 &persmat, const short select_mode, const uint initial_index)
{
  BMEditMesh *em = BKE_editmesh_from_object(ob);
  ElemIndexRanges ranges{};
  ranges.total = IndexRange::from_begin_size(initial_index, 0);
  if (!em) {
    return ranges;
  }
  BMesh *bm = em->bm;
  BM_mesh_elem_index_ensure(bm, BM_VERT | BM_EDGE | BM_FACE);
  const float4x4 to_region = persmat * ob->object_to_world();
  Array<Projected> verts(bm->totvert);
  BMIter iter;
  BMVert *v;
  int i;
  BM_ITER_MESH_INDEX (v, &iter, bm, BM_VERTS_OF_MESH, i) {
    verts[i] = project(to_region, float3(v->co), image.width, image.height);
  }
  const bool faces_selectable = select_mode & SCE_SELECT_FACE;
  if (faces_selectable) {
    ranges.face = alloc_range(ranges.total, bm->totface);
  }
  if (faces_selectable || ob->dt >= OB_SOLID) {
    for (const std::array<BMLoop *, 3> &tri : em->looptris) {
      const BMFace *f = tri[0]->f;
      if (BM_elem_flag_test(f, BM_ELEM_HIDDEN)) {
        continue;
      }
      const uint id = faces_selectable ? uint(ranges.face.start() + BM_elem_index_get(f)) : 0;
      draw_triangle(verts[BM_elem_index_get(tri[0]->v)], verts[BM_elem_index_get(tri[1]->v)], verts[BM_elem_index_get(tri[2]->v)], id);
    }
  }
  if (select_mode & SCE_SELECT_EDGE) {
    ranges.edge = alloc_range(ranges.total, bm->totedge);
    BMEdge *e;
    BM_ITER_MESH_INDEX (e, &iter, bm, BM_EDGES_OF_MESH, i) {
      if (!BM_elem_flag_test(e, BM_ELEM_HIDDEN)) {
        draw_line(verts[BM_elem_index_get(e->v1)], verts[BM_elem_index_get(e->v2)], uint(ranges.edge.start() + i));
      }
    }
  }
  if (select_mode & SCE_SELECT_VERTEX) {
    ranges.vert = alloc_range(ranges.total, bm->totvert);
    BM_ITER_MESH_INDEX (v, &iter, bm, BM_VERTS_OF_MESH, i) {
      const Projected &p = verts[i];
      if (p.in_front && !BM_elem_flag_test(v, BM_ELEM_HIDDEN)) {
        image.write(int(p.x), int(p.y), p.near * VERT_IN_FRONT, uint(ranges.vert.start() + i));
      }
    }
  }
  return ranges;
}

}  // namespace

/* port-override: select_engine.cc's context, kept by the CPU drawing below. */
SELECTID_Context *DRW_select_engine_context_get() { return &select_context; }

/* port-override: select_engine.cc's draw of the select IDs, on the CPU. */
void DRW_draw_select_id(Depsgraph * /*depsgraph*/, ARegion *region, View3D * /*v3d*/)
{
  RegionView3D *rv3d = static_cast<RegionView3D *>(region->regiondata);
  SELECTID_Context &ctx = select_context;
  ctx.persmat = float4x4(rv3d->persmat);
  ctx.elem_ranges.clear();
  ctx.max_index_drawn_len = 1;
  image.clear(region->winx, region->winy);
  for (Object *ob : ctx.objects) {
    ctx.elem_ranges.lookup_or_add_cb(ob, [&]() {
      const ElemIndexRanges ranges = draw_edit_mesh(ob, ctx.persmat, ctx.select_mode, ctx.max_index_drawn_len);
      ctx.max_index_drawn_len = ranges.total.one_after_last();
      return ranges;
    });
  }
}

/* The GPU calls draw_select_buffer.cc's DRW_select_buffer_read makes, on the CPU image: its frame buffer is the image,
 * read as GPU_framebuffer_read_color reads a rectangle of it; there is no GPU context to enable or frame buffer to bind. */
void DRW_gpu_context_enable_ex(bool /*restore*/) {}
void DRW_gpu_context_disable_ex(bool /*restore*/) {}
void GPU_framebuffer_bind(gpu::FrameBuffer * /*fb*/) {}
void GPU_framebuffer_restore() {}
gpu::FrameBuffer *DRW_engine_select_framebuffer_get() { return reinterpret_cast<gpu::FrameBuffer *>(&image); }
void GPU_framebuffer_read_color(gpu::FrameBuffer * /*fb*/, int x, int y, int w, int h, int /*channels*/, int /*slot*/,
                                eGPUDataFormat /*format*/, void *data)
{
  uint *out = static_cast<uint *>(data);
  for (int row = 0; row < h; row++) {
    for (int col = 0; col < w; col++) {
      const int ix = x + col, iy = y + row;
      const bool inside = ix >= 0 && iy >= 0 && ix < image.width && iy < image.height;
      out[row * w + col] = inside ? image.ids[iy * image.width + ix] : 0;
    }
  }
}

}  // namespace blender
