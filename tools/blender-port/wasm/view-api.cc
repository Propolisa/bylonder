/* What the view (src/blenkernel/main-view.js) reads of Main besides RNA's values and the extracted geometry: a Mesh's
 * attributes, so a mesh is drawn whole whoever made it (Bylonder, a read file or an undo step), an object's edit mesh
 * in Edit Mode, and Main evaluated for a frame by its depsgraph. */
#include "BKE_attribute.hh"
#include "BKE_context.hh"
#include "BKE_editmesh.hh"
#include "BLI_map.hh"
#include "BKE_main.hh"
#include "BKE_mesh.hh"
#include "BKE_modifier.hh"
#include "BKE_particle.h"
#include "BKE_scene.hh"
#include "BKE_pointcache.h"
#include "BKE_bake_geometry_nodes_modifier.hh"
#include "BKE_node_runtime.hh"
#include "DNA_modifier_types.h"
#include "MOD_nodes.hh"
#include "BLI_listbase.h"
#include "BLI_vector.hh"
#include "DEG_depsgraph_query.hh"
#include "DNA_mesh_types.h"
#include "DNA_object_types.h"
#include "DNA_particle_types.h"
#include "DNA_rigidbody_types.h"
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
          /* One evaluated first at a later frame, or edited there, starts again. */
          if ((*zone)->cache_status == bke::bake::CacheStatus::Invalid) {
            last = start - 1;
          }
          else if (!(*zone)->bake.frames.is_empty()) {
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

/* The last frame a point cache holds without a gap from `start` on, the frame before it where it holds none; the start
 * itself may be missing, as some simulations write none. An outdated cache starts again, at its own start frame only.
 * Blender's own record of it (PointCache.last_exact) is lost each time the start frame is evaluated again, so it is put
 * right here. */
static int point_cache_reached(Scene *scene, PTCacheID &pid, const int start)
{
  PointCache &cache = *pid.cache;
  /* Its cached_frames made as long as its range. */
  BKE_ptcache_id_time(&pid, scene, 0.0f, nullptr, nullptr, nullptr);
  int reached = start - 1;
  if (cache.cached_frames && !((cache.flag & PTCACHE_OUTDATED) && start == cache.startframe)) {
    const int gap = std::max(cache.step, 1);
    for (int frame = start; frame <= cache.endframe && frame - reached <= gap + (reached < start); frame++) {
      if (cache.cached_frames[frame - cache.startframe]) {
        reached = frame;
        cache.last_exact = std::max(cache.last_exact, frame);
      }
    }
  }
  return reached;
}

/* Whether an object's evaluation runs a point cache's simulation: hair without dynamics has none, a disabled modifier's
 * stands still. */
static bool point_cache_simulates(Object *ob, const PTCacheID &pid)
{
  const ModifierData *md = nullptr;
  if (pid.type == PTCACHE_TYPE_PARTICLES) {
    ParticleSystem *psys = static_cast<ParticleSystem *>(pid.calldata);
    md = psys->part->type == PART_HAIR ? nullptr : reinterpret_cast<ModifierData *>(psys_get_modifier(ob, psys));
  }
  else if (pid.type == PTCACHE_TYPE_CLOTH) {
    md = &static_cast<ClothModifierData *>(pid.calldata)->modifier;
  }
  else if (ELEM(pid.type, PTCACHE_TYPE_SOFTBODY, PTCACHE_TYPE_DYNAMICPAINT)) {
    md = BKE_modifiers_findby_type(ob, pid.type == PTCACHE_TYPE_SOFTBODY ? eModifierType_Softbody : eModifierType_DynamicPaint);
  }
  return md && (md->mode & eModifierMode_Realtime);
}

/* The frames Main's simulations (particles, cloth, soft body, dynamic paint, rigid bodies, geometry nodes' simulation
 * zones) go on from on their way to `frame`: the last each has, or its start; those that have `frame` or end before it are
 * left out, as those of objects that are not evaluated. They start where their caches do, or with `scene_start` no earlier
 * than the scene, as playing it does. */
static Vector<int> simulations_at(bContext *C, const int frame, const bool scene_start)
{
  Depsgraph *depsgraph = CTX_data_depsgraph_pointer(C);
  Scene *scene = DEG_get_evaluated_scene(depsgraph);
  const int first = scene->r.sfra;
  Vector<int> at;
  const auto point_cache = [&](PTCacheID &pid) {
    const PointCache &cache = *pid.cache;
    const int start = scene_start ? std::max(cache.startframe, first) : cache.startframe;
    if ((cache.flag & PTCACHE_BAKED) || start > cache.endframe) {
      return;
    }
    const int reached = point_cache_reached(scene, pid, start);
    /* Rigid bodies start at their cache's start frame only (BKE_rigidbody_rebuild_world). */
    if (pid.type == PTCACHE_TYPE_RIGIDBODY && reached < start && start > cache.startframe) {
      return;
    }
    if (reached < std::min(frame, cache.endframe)) {
      /* What it holds past a gap would be read in place of the frames stepped now. */
      BKE_ptcache_id_clear(&pid, reached < cache.startframe ? PTCACHE_CLEAR_ALL : PTCACHE_CLEAR_AFTER, reached);
      at.append(std::max(reached, start));
    }
  };
  for (Object &ob : DEG_get_bmain(depsgraph)->objects) {
    Object *evaluated = DEG_get_evaluated(depsgraph, &ob);
    if (evaluated == &ob || !DEG_object_geometry_is_evaluated(*evaluated)) {
      continue;
    }
    ListBaseT<PTCacheID> pids;
    BKE_ptcache_ids_from_object(&pids, evaluated, nullptr, 0);
    for (PTCacheID &pid : pids) {
      if (point_cache_simulates(evaluated, pid)) {
        point_cache(pid);
      }
    }
    BLI_freelistN(&pids);
    int zones_until = INT_MAX;
    simulation_zones_until(ob, first, zones_until);
    if (zones_until < frame) {
      at.append(std::max(zones_until, first));
    }
  }
  if (RigidBodyWorld *rbw = scene->rigidbody_world; rbw && !(rbw->flag & RBW_FLAG_MUTED)) {
    PTCacheID pid;
    BKE_ptcache_id_from_rigidbody(&pid, nullptr, rbw);
    point_cache(pid);
  }
  return at;
}

/* The next frame to evaluate, `from` at least, for Main's simulations to reach `frame` as playing every frame reaches it,
 * or `frame`: each goes on from the last frame it has, evaluated first where the scene is at another. One that a step left
 * where it was is behind `from` then, and not tried again. */
EXPORT(view_simulations_next) int view_simulations_next(bContext *C, const int from, const int frame, const bool scene_start)
{
  const float current = DEG_get_ctime(CTX_data_depsgraph_pointer(C));
  int next = frame;
  for (const int at : simulations_at(C, frame, scene_start)) {
    const int step = at + (at == current);
    if (step >= from) {
      next = std::min(next, step);
    }
  }
  return next;
}

/* The scene at a frame, as Blender's depsgraph evaluates a new frame. */
EXPORT(view_frame_step) void view_frame_step(bContext *C, const float frame)
{
  Scene *scene = CTX_data_scene(C);
  BKE_scene_frame_set(scene, frame);
  /* As ED_update_for_newframe does for the Movie Clip Editors, which keep a frame of their own. */
  ED_clip_update_frame(CTX_data_main(C), scene->r.cfra);
  BKE_scene_graph_update_for_newframe(CTX_data_depsgraph_pointer(C));
}

/* The scene at a frame, the ones its simulations have not reached stepped first from the scene's start: a jump ahead, or a
 * frame on its own, shows the state playing up to it gives. */
EXPORT(view_frame_set) void view_frame_set(bContext *C, const float frame)
{
  /* What is not evaluated after this is hidden. */
  BKE_scene_graph_update_tagged(CTX_data_depsgraph_pointer(C), CTX_data_main(C));
  const int end = int(frame);
  for (int step = view_simulations_next(C, INT_MIN, end, true); step < end; step = view_simulations_next(C, step + 1, end, true)) {
    view_frame_step(C, step);
  }
  view_frame_step(C, frame);
}

/* For a Cycles render of the scene's frame with motion blur: the simulations that are at it stepped one further, whose
 * caches then hold the end of its shutter, as a baked one's do; the scene is left at its frame. Not where a simulation
 * zone keeps no frames (Object.use_simulation_cache off), which a step back would lose. */
EXPORT(view_simulate_shutter) void view_simulate_shutter(bContext *C)
{
  const Scene *scene = CTX_data_scene(C);
  const int frame = scene->r.cfra;
  if (!(scene->r.mode & R_MBLUR) || !simulations_at(C, frame + 1, true).contains(frame)) {
    return;
  }
  for (const Object &ob : CTX_data_main(C)->objects) {
    int until = INT_MAX;
    simulation_zones_until(ob, frame, until);
    if (until != INT_MAX && !(ob.flag & OB_FLAG_USE_SIMULATION_CACHE)) {
      return;
    }
  }
  view_frame_step(C, frame + 1);
  view_frame_step(C, frame);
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
