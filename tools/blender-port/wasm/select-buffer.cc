/* What Blender's code reads back of a view the GPU would draw, drawn on the CPU: the module has no GPU past the seam.
 * - The select buffer of edit-mesh picking (draw_select_buffer.cc): each selectable object's faces, edges and vertices
 *   write their select IDs where they are nearest, as select_engine.cc numbers and depth-tests them (edges and vertices
 *   a little in front of their faces), so a click picks what is in view and X-ray, which skips the buffer
 *   (XRAY_ENABLED), picks through.
 * - The view's depth (ED_view3d_depth_override, view3d_depths_rect_create), which the operators that act on the surface
 *   under the pointer read: the evaluated meshes of the depsgraph's visible objects and instances, those Main holds a
 *   stand-in of (geometry Babylon built) filled by the page as it is asked. */

#include "BKE_attribute.hh"
#include "BKE_editmesh.hh"
#include "BKE_layer.hh"
#include "BKE_mesh.hh"
#include "BKE_mesh_wrapper.hh"
#include "BKE_object.hh"
#include "BKE_scene.hh"
#include "BLI_array.hh"
#include "BLI_math_matrix.hh"
#include "DEG_depsgraph_query.hh"
#include "DNA_layer_types.h"
#include "DNA_mesh_types.h"
#include "DNA_object_types.h"
#include "DNA_scene_types.h"
#include "DNA_screen_types.h"
#include "DNA_view3d_types.h"
#include "BLI_rect.h"
#include "DRW_select_buffer.hh"
#include "ED_view3d.hh"
#include "MEM_guardedalloc.h"
#include "dummy/dummy_framebuffer.hh"
#include "bmesh.hh"

#include <algorithm>
#include <cfloat>
#include <cmath>

/* Fills the Meshes standing in for the geometry Babylon built and draws (main-sync.js): whether there were any. */
extern "C" __attribute__((import_module("env"), import_name("view3d_standins_fill"))) bool view3d_standins_fill();

namespace blender {

namespace {

/* Edges and vertices win over the faces they lie on, as select_engine.cc's polygon offsets make them: a part of the
 * inverse depth in perspective, in an orthographic view one of the view's distance (GPU_polygon_offset_calc). */
struct Offsets {
  float edge = 1.002f, vert = 1.004f, ortho_step = 0.0f;
  float edge_near(const float near) const { return ortho_step ? near + ortho_step : near * edge; }
  float vert_near(const float near) const { return ortho_step ? near + 2.0f * ortho_step : near * vert; }
} offsets;

struct SelectImage {
  int width = 0, height = 0;
  /* Per pixel: the select ID (0: none) and its nearness (Projected). */
  Array<uint> ids;
  Array<float> nearness;

  void clear(const int w, const int h)
  {
    width = w;
    height = h;
    ids.reinitialize(w * h);
    nearness.reinitialize(w * h);
    ids.fill(0);
    nearness.fill(-FLT_MAX);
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

/* A point on the region (pixels, y up) with its nearness: larger nearer and linear on the screen, the inverse view depth
 * in perspective, the depth toward the view in an orthographic one. */
struct Projected {
  float x, y, near;
  bool in_front;
};

bool is_ortho(const float4x4 &persmat) { return persmat[0][3] == 0.0f && persmat[1][3] == 0.0f && persmat[2][3] == 0.0f; }

Projected project(const float4 &clip, const bool ortho, const int w, const int h)
{
  if (clip.w <= 1e-6f) {
    return {0, 0, 0, false};
  }
  return {(clip.x / clip.w + 1.0f) * 0.5f * w, (clip.y / clip.w + 1.0f) * 0.5f * h, ortho ? -clip.z : 1.0f / clip.w, true};
}

/* Each pixel of a w by h region a triangle covers: write(x, y, its nearness there). */
template<typename Fn> void rasterize(const Projected &a, const Projected &b, const Projected &c, const int w, const int h, const Fn &write)
{
  if (!a.in_front || !b.in_front || !c.in_front) {
    return;
  }
  const float area = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  if (std::abs(area) < 1e-12f) {
    return;
  }
  const int x0 = int(std::floor(std::max(0.0f, std::min({a.x, b.x, c.x}))));
  const int x1 = int(std::ceil(std::min(float(w - 1), std::max({a.x, b.x, c.x}))));
  const int y0 = int(std::floor(std::max(0.0f, std::min({a.y, b.y, c.y}))));
  const int y1 = int(std::ceil(std::min(float(h - 1), std::max({a.y, b.y, c.y}))));
  for (int y = y0; y <= y1; y++) {
    for (int x = x0; x <= x1; x++) {
      const float px = x + 0.5f, py = y + 0.5f;
      const float wa = ((b.x - px) * (c.y - py) - (c.x - px) * (b.y - py)) / area;
      const float wb = ((c.x - px) * (a.y - py) - (a.x - px) * (c.y - py)) / area;
      const float wc = 1.0f - wa - wb;
      if (wa >= 0 && wb >= 0 && wc >= 0) {
        write(x, y, wa * a.near + wb * b.near + wc * c.near);
      }
    }
  }
}

/* The part of a triangle (in clip coordinates) in front of the view's near plane, as one or two triangles: a floor the
 * view stands on reaches behind it. */
template<typename Fn> void clip_triangle(const float4 &a, const float4 &b, const float4 &c, const Fn &draw)
{
  const auto inside = [](const float4 &v) { return v.z + v.w; };
  const float4 corners[3] = {a, b, c};
  Vector<float4, 4> kept;
  for (const int i : IndexRange(3)) {
    const float4 &from = corners[i], &to = corners[(i + 1) % 3];
    const float at_from = inside(from), at_to = inside(to);
    if (at_from >= 0.0f) {
      kept.append(from);
    }
    if ((at_from >= 0.0f) != (at_to >= 0.0f)) {
      kept.append(from + (to - from) * (at_from / (at_from - at_to)));
    }
  }
  for (int i = 2; i < kept.size(); i++) {
    draw(kept[0], kept[i - 1], kept[i]);
  }
}

void draw_triangle(const Projected &a, const Projected &b, const Projected &c, const uint id)
{
  rasterize(a, b, c, image.width, image.height, [&](const int x, const int y, const float near) { image.write(x, y, near, id); });
}

void draw_line(const Projected &a, const Projected &b, const uint id)
{
  if (!a.in_front || !b.in_front) {
    return;
  }
  const int steps = std::max(1, int(std::ceil(std::max(std::abs(b.x - a.x), std::abs(b.y - a.y)))));
  for (int s = 0; s <= steps; s++) {
    const float t = float(s) / steps;
    image.write(int(a.x + (b.x - a.x) * t), int(a.y + (b.y - a.y) * t), offsets.edge_near(a.near + (b.near - a.near) * t), id);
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
  const bool ortho = is_ortho(persmat);
  Array<Projected> verts(bm->totvert);
  BMIter iter;
  BMVert *v;
  int i;
  BM_ITER_MESH_INDEX (v, &iter, bm, BM_VERTS_OF_MESH, i) {
    verts[i] = project(to_region * float4(float3(v->co), 1.0f), ortho, image.width, image.height);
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
        image.write(int(p.x), int(p.y), offsets.vert_near(p.near), uint(ranges.vert.start() + i));
      }
    }
  }
  return ranges;
}

/* The view's depth as the GPU's depth buffer has it: 0 at the near plane to 1 at the far one, 1 where nothing is. */
struct DepthImage {
  int width = 0, height = 0;
  Array<float> depths;
} depth_image;

void draw_mesh_depth(const Mesh &mesh, const float4x4 &to_region, const bool ortho, const bool skip_hidden,
                     const FunctionRef<float(float)> depth_of)
{
  const Span<float3> positions = mesh.vert_positions();
  const Span<int> corner_verts = mesh.corner_verts();
  const Span<int3> tris = mesh.corner_tris();
  const Span<int> tri_faces = mesh.corner_tri_faces();
  const VArray<bool> hidden = *mesh.attributes().lookup_or_default<bool>(".hide_poly", bke::AttrDomain::Face, false);
  Array<float4> clip(positions.size());
  for (const int i : positions.index_range()) {
    clip[i] = to_region * float4(positions[i], 1.0f);
  }
  const auto at = [&](const float4 &co) { return project(co, ortho, depth_image.width, depth_image.height); };
  for (const int i : tris.index_range()) {
    if (skip_hidden && hidden[tri_faces[i]]) {
      continue;
    }
    clip_triangle(clip[corner_verts[tris[i].x]], clip[corner_verts[tris[i].y]], clip[corner_verts[tris[i].z]],
                  [&](const float4 &a, const float4 &b, const float4 &c) {
                    rasterize(at(a), at(b), at(c), depth_image.width, depth_image.height, [&](const int x, const int y, const float near) {
                      float &depth = depth_image.depths[y * depth_image.width + x];
                      depth = std::min(depth, depth_of(near));
                    });
                  });
  }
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
  offsets.ortho_step = is_ortho(ctx.persmat) ? 1e-5f * rv3d->dist : 0.0f;
  for (Object *ob : ctx.objects) {
    ctx.elem_ranges.lookup_or_add_cb(ob, [&]() {
      const ElemIndexRanges ranges = draw_edit_mesh(ob, ctx.persmat, ctx.select_mode, ctx.max_index_drawn_len);
      ctx.max_index_drawn_len = ranges.total.one_after_last();
      return ranges;
    });
  }
}

/* The view's depth drawn, in the view as the browser shows it. Surfaces alone have depth here, not wires or points. */
static void depth_draw(Depsgraph *depsgraph, const ARegion &region, const View3D &v3d, const eV3DDepthOverrideMode mode)
{
  const RegionView3D &rv3d = *static_cast<const RegionView3D *>(region.regiondata);
  depth_image.width = region.winx;
  depth_image.height = region.winy;
  depth_image.depths.reinitialize(int64_t(region.winx) * region.winy);
  depth_image.depths.fill(1.0f);
  const float4x4 persmat(rv3d.persmat);
  const bool ortho = is_ortho(persmat);
  const double scale = rv3d.winmat[3][2], offset = rv3d.winmat[2][2];
  const auto depth_of = [&](const float near) {
    return ortho ? (1.0f - near) * 0.5f : float(std::clamp((scale * double(near) - offset + 1.0) * 0.5, 0.0, 1.0));
  };
  const Object *active = BKE_view_layer_active_object_get(DEG_get_evaluated_view_layer(depsgraph));
  DEGObjectIterSettings settings = {nullptr};
  settings.depsgraph = depsgraph;
  settings.flags = DEG_OBJECT_ITER_FOR_RENDER_ENGINE_FLAGS;
  DEG_OBJECT_ITER_BEGIN (&settings, ob) {
    if (ob->dt < OB_SOLID || !BKE_object_is_visible_in_viewport(&v3d, ob) ||
        (mode == V3D_DEPTH_SELECTED_ONLY && !(ob->base_flag & BASE_SELECTED)) || (mode == V3D_DEPTH_OBJECT_ONLY && ob != active))
    {
      continue;
    }
    if (Mesh *mesh = BKE_object_get_evaluated_mesh(ob)) {
      BKE_mesh_wrapper_ensure_mdata(mesh);
      draw_mesh_depth(*mesh, persmat * ob->object_to_world(), ortho, ob->mode != OB_MODE_OBJECT, depth_of);
    }
  }
  DEG_OBJECT_ITER_END;
}

/* A rectangle of the view's depth, as Blender's code reads it. */
static void depths_read(const rcti &rect, ViewDepths &r_depths)
{
  r_depths.x = rect.xmin;
  r_depths.y = rect.ymin;
  r_depths.w = BLI_rcti_size_x(&rect);
  r_depths.h = BLI_rcti_size_y(&rect);
  r_depths.depth_range[0] = 0.0;
  r_depths.depth_range[1] = 1.0;
  r_depths.depths = MEM_new_array_uninitialized<float>(int64_t(r_depths.w) * r_depths.h, __func__);
  for (int y = 0; y < r_depths.h; y++) {
    const float *row = &depth_image.depths[int64_t(rect.ymin + y) * depth_image.width + rect.xmin];
    std::copy_n(row, r_depths.w, r_depths.depths + int64_t(y) * r_depths.w);
  }
}

/* port-override: view3d_draw.cc draws the view's depth with the draw manager and reads it back from the viewport's depth
 * texture. As there, what is drawn stays until the view is drawn again (V3D_RUNTIME_DEPTHBUF_OVERRIDDEN). */
#define WRAP(name) __wrap__ZN7blender##name
extern "C" void WRAP(24ED_view3d_depth_overrideEPNS_9DepsgraphEPNS_7ARegionEPNS_6View3DEPNS_6ObjectENS_21eV3DDepthOverrideModeEbPPNS_10ViewDepthsE)(
    Depsgraph *depsgraph, ARegion *region, View3D *v3d, Object * /*obact*/, eV3DDepthOverrideMode mode, bool /*use_overlay*/, ViewDepths **r_depths)
{
  if ((v3d->runtime.flag & V3D_RUNTIME_DEPTHBUF_OVERRIDDEN) && (!r_depths || *r_depths)) {
    return;
  }
  if (view3d_standins_fill()) {
    BKE_scene_graph_update_tagged(depsgraph, DEG_get_bmain(depsgraph));
  }
  depth_draw(depsgraph, *region, *v3d, mode);
  v3d->runtime.flag |= V3D_RUNTIME_DEPTHBUF_OVERRIDDEN;
  if (r_depths) {
    if (*r_depths) {
      ED_view3d_depths_free(*r_depths);
    }
    *r_depths = MEM_new_zeroed<ViewDepths>(__func__);
    depths_read({0, depth_image.width, 0, depth_image.height}, **r_depths);
  }
}
extern "C" void WRAP(25view3d_depths_rect_createEPNS_7ARegionEPNS_4rctiEPNS_10ViewDepthsE)(ARegion *region, rcti *rect, ViewDepths *r_d)
{
  const rcti bounds = {0, std::min(int(region->winx), depth_image.width) - 1, 0, std::min(int(region->winy), depth_image.height) - 1};
  BLI_rcti_isect(&bounds, rect, rect);
  if (BLI_rcti_size_x(rect) <= 0 || BLI_rcti_size_y(rect) <= 0) {
    r_d->depths = nullptr;
    return;
  }
  depths_read(*rect, *r_d);
}

/* port-override: the frame buffer draw_select_buffer.cc's DRW_select_buffer_read reads a rectangle of is the CPU image;
 * there is no draw GPU context to enable. */
class SelectFrameBuffer : public gpu::DummyFrameBuffer {
 public:
  using DummyFrameBuffer::DummyFrameBuffer;
  void read(GPUFrameBufferBits /*planes*/, eGPUDataFormat /*format*/, const int area[4], int /*channels*/, int /*slot*/, void *data) override
  {
    uint *out = static_cast<uint *>(data);
    for (int row = 0; row < area[3]; row++) {
      for (int col = 0; col < area[2]; col++) {
        const int x = area[0] + col, y = area[1] + row;
        const bool inside = x >= 0 && y >= 0 && x < image.width && y < image.height;
        out[row * area[2] + col] = inside ? image.ids[y * image.width + x] : 0;
      }
    }
  }
};
void DRW_gpu_context_enable_ex(bool /*restore*/) {}
void DRW_gpu_context_disable_ex(bool /*restore*/) {}
gpu::FrameBuffer *DRW_engine_select_framebuffer_get()
{
  static SelectFrameBuffer frame_buffer("select ids");
  return &frame_buffer;
}

}  // namespace blender
