/* What the view (src/blenkernel/main-view.js) reads of Main besides RNA's values and the extracted geometry: a Mesh's
 * attributes, so a mesh is drawn whole whoever made it (Bylonder, a read file or an undo step), an object's edit mesh
 * in Edit Mode, and Main evaluated for a frame by its depsgraph. */
#include "BKE_attribute.hh"
#include "BKE_context.hh"
#include "BKE_editmesh.hh"
#include "BLI_map.hh"
#include "BKE_main.hh"
#include "BKE_mesh.hh"
#include "BKE_scene.hh"
#include "BKE_pointcache.h"
#include "BKE_bake_geometry_nodes_modifier.hh"
#include "BKE_node_runtime.hh"
#include "DNA_modifier_types.h"
#include "MOD_nodes.hh"
#include "BLI_listbase.h"
#include "DEG_depsgraph_query.hh"
#include "DNA_mesh_types.h"
#include "DNA_object_types.h"
#include "DNA_scene_types.h"
#include "DNA_view3d_types.h"
#include "extraction.hh"

#include <memory>

#include <string>

/* ED_clip.hh declares Blender's types outside its namespace, which makes them ambiguous here. */
namespace blender {
void ED_clip_update_frame(const Main *mainp, int cfra);
}
using namespace blender;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

/* A mesh object's Mesh attributes besides its topology and positions, one per line: name, AttrDomain and AttrType,
 * separated by tabs; valid until the next call. */
EXPORT(mesh_attributes_list) const char *mesh_attributes_list(const Object *ob)
{
  static std::string list;
  list.clear();
  id_cast<const Mesh *>(ob->data)->attributes().foreach_attribute([&](const bke::AttributeIter &iter) {
    if (!ELEM(iter.name, "position", ".edge_verts", ".corner_vert", ".corner_edge")) {
      list += iter.name + "\t" + std::to_string(int(iter.domain)) + "\t" + std::to_string(int(iter.data_type)) + "\n";
    }
  });
  return list.c_str();
}

/* The scene at a frame, evaluated by its depsgraph as Blender evaluates a new frame (animation, drivers and what
 * depends on them). */
/* The last frame a geometry nodes modifier's simulation zones were stepped to, as their caches hold it (the last frame
 * cached, or the previous state kept), the frame before the start for a zone not simulated yet; baked zones are left out. */
static void simulation_zones_until(const Object &ob, const int start, int &until)
{
  for (const ModifierData &md : ob.modifiers) {
    const NodesModifierData &nmd = reinterpret_cast<const NodesModifierData &>(md);
    if (md.type != eModifierType_Nodes || !(md.mode & eModifierMode_Realtime) || !nmd.node_group) {
      continue;
    }
    for (const bNestedNodeRef &ref : nmd.node_group->nested_node_refs_span()) {
      const bNode *node = nmd.node_group->find_nested_node(ref.id);
      if (!node || !STREQ(node->idname, "GeometryNodeSimulationOutput")) {
        continue;
      }
      int last = start - 1;
      if (const bke::bake::ModifierCache *cache = nmd.runtime->cache.get()) {
        std::lock_guard lock{cache->mutex};
        if (const std::unique_ptr<bke::bake::SimulationNodeCache> *zone = cache->simulation_cache_by_id.lookup_ptr(ref.id)) {
          if ((*zone)->cache_status == bke::bake::CacheStatus::Baked) {
            continue;
          }
          if (!(*zone)->bake.frames.is_empty()) {
            last = (*zone)->bake.frames.last()->frame.frame();
          }
          else if ((*zone)->prev_cache) {
            last = (*zone)->prev_cache->frame.frame();
          }
        }
      }
      until = std::min(until, last);
    }
  }
}

/* The last frame Main's simulations (particles, cloth, soft body, dynamic paint, rigid bodies, geometry nodes'
 * simulation zones) were stepped to without a gap since their caches started, as their caches record it
 * (PointCache.last_exact, which an edit that outdates a cache resets); INT_MAX without one that could step further. */
static int simulated_until(Depsgraph *depsgraph)
{
  Scene *scene = DEG_get_evaluated_scene(depsgraph);
  int until = INT_MAX;
  for (Object &ob : DEG_get_bmain(depsgraph)->objects) {
    Object *evaluated = DEG_get_evaluated(depsgraph, &ob);
    ListBaseT<PTCacheID> pids;
    BKE_ptcache_ids_from_object(&pids, evaluated ? evaluated : &ob, scene, 0);
    for (PTCacheID &pid : pids) {
      const PointCache *cache = pid.cache;
      const int exact = cache->flag & PTCACHE_OUTDATED ? cache->startframe - 1 : std::max(cache->last_exact, cache->startframe - 1);
      if (!(cache->flag & PTCACHE_BAKED) && exact < cache->endframe) {
        until = std::min(until, exact);
      }
    }
    BLI_freelistN(&pids);
    simulation_zones_until(ob, int(scene->r.sfra), until);
  }
  return until;
}

/* The next frame Main's simulations have to be stepped to on the way to `frame`, or `frame` where none has one before it. */
EXPORT(view_simulations_next) int view_simulations_next(bContext *C, int frame)
{
  const int until = simulated_until(CTX_data_depsgraph_pointer(C));
  return until < frame ? until + 1 : frame;
}

/* The scene at a frame, as Blender's depsgraph evaluates a new frame. Simulations step a frame at a time, so frames they
 * have not reached are stepped first, from the start of their caches, which may be before the scene's: a jump ahead, or a
 * frame rendered on its own, shows the state playing from there gives. */
EXPORT(view_frame_set) void view_frame_set(bContext *C, float frame)
{
  Scene *scene = CTX_data_scene(C);
  Depsgraph *depsgraph = CTX_data_depsgraph_pointer(C);
  for (int step = view_simulations_next(C, int(frame)); step < int(frame);
       step = std::max(step + 1, view_simulations_next(C, int(frame))))
  {
    BKE_scene_frame_set(scene, step);
    BKE_scene_graph_update_for_newframe(depsgraph);
  }
  BKE_scene_frame_set(scene, frame);
  /* As ED_update_for_newframe does for the Movie Clip Editors, which keep a frame of their own. */
  ED_clip_update_frame(CTX_data_main(C), scene->r.cfra);
  BKE_scene_graph_update_for_newframe(depsgraph);
}

/* For a render of the scene's frame with motion blur: the simulations one frame further, whose caches then hold the
 * end of its shutter, as a baked one's do; the scene is left at its frame. Not where a simulation zone keeps no frames
 * (Object.use_simulation_cache off), which a step back would lose. */
EXPORT(view_simulate_shutter) void view_simulate_shutter(bContext *C)
{
  const Scene *scene = CTX_data_scene(C);
  const int frame = scene->r.cfra;
  if (!(scene->r.mode & R_MBLUR) || view_simulations_next(C, frame + 2) > frame + 1) {
    return;
  }
  for (const Object &ob : CTX_data_main(C)->objects) {
    int until = INT_MAX;
    simulation_zones_until(ob, frame, until);
    if (until != INT_MAX && !(ob.flag & OB_FLAG_USE_SIMULATION_CACHE)) {
      return;
    }
  }
  view_frame_set(C, frame + 1);
  view_frame_set(C, frame);
}

/* An object Main holds in Edit Mode: its edit mesh's arrays as the draw cache extracts them (extraction.hh), the parts
 * that changed (ExtractFlag) refilled, valid until its next extraction; null when it is not in Edit Mode. */
EXPORT(view_edit_mesh_extract) const ExtractionHeader *view_edit_mesh_extract(Object *ob, int what)
{
  static Map<const Object *, std::unique_ptr<Extraction>> extractions;
  BMEditMesh *em = BKE_editmesh_from_object(ob);
  if (!em) {
    extractions.remove(ob);
    return nullptr;
  }
  Extraction &extraction = *extractions.lookup_or_add_cb(ob, [] { return std::make_unique<Extraction>(); });
  extraction_update(em->bm, extraction, what, em->looptris);
  return &extraction.header;
}
/* Its select mode (SCE_SELECT_*), as its overlay draws it. */
EXPORT(view_edit_mesh_selectmode) int view_edit_mesh_selectmode(Object *ob) { return BKE_editmesh_from_object(ob)->selectmode; }
