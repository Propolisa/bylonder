/* The transform gizmos of the 3D View's tools in the modes Blender runs on Main (VIEW3D_GGT_xform_gizmo, _cage and _shear:
 * Move, Rotate, Scale, Transform, Scale Cage and Shear): Blender's own gizmo groups, set up, refreshed, drawn and picked by
 * their own callbacks in the context's 3D View. The page draws the recording and runs the operator a gizmo names
 * (src/editors/space_view3d/view3d-gizmo-xform.js), in place of the window's gizmo maps (wm_gizmo_map.cc). */
#include "BKE_context.hh"
#include "BKE_global.hh"
#include "BLI_listbase.h"
#include "BLI_listbase_iterator.hh"
#include "BLI_math_matrix.h"
#include "DNA_screen_types.h"
#include "DNA_view3d_types.h"
#include "DNA_workspace_types.h"
#include "ED_transform.hh"
#include "ED_view3d.hh"
#include "WM_api.hh"
#include "WM_toolsystem.hh"
#include "WM_types.hh"
#include "gpu-record.hh"
#include "gizmo/WM_gizmo_api.hh"
#include "gizmo/WM_gizmo_types.hh"
#include "gizmo/intern/wm_gizmo_intern.hh"

#include <cfloat>
#include <string>

using namespace blender;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

namespace blender {
std::string operator_values_json(PointerRNA *ptr);
}

/* The one group shown, of the tool it was set up for: what a group shows follows from its tool. */
static struct {
  wmGizmoMap map = {};
  wmGizmoGroup *group = nullptr;
  std::string key;
} shown;

namespace blender {
/* port-override: gizmo_library_utils.cc looks a gizmo up in Main's screens' gizmo maps; the shown group is in none. */
extern "C" wmGizmo *__wrap__ZN7blender26gizmo_find_from_propertiesEPKNS_10IDPropertyEii(const IDProperty *properties, int /*spacetype*/,
                                                                                        int /*regionid*/)
{
  for (wmGizmo &gz : shown.group ? shown.group->gizmos : ListBaseT<wmGizmo>{}) {
    if (gz.properties == properties) {
      return &gz;
    }
  }
  return nullptr;
}

/* The shown group where it is a tool's in the mode edited, whether or not something selected shows its gizmos, as a gizmo
 * map keeps it: the keymaps of the module's window then put the fallback tool's before the tool's own
 * (WM_event_get_keymap_from_toolsystem_with_gizmos). */
wmGizmoGroup *shown_gizmo_group(const bContext *C, const StringRef idname)
{
  return shown.group && idname == shown.group->type->idname && CTX_data_mode_enum(C) != CTX_MODE_OBJECT ? shown.group : nullptr;
}
}  // namespace blender

static void group_free(bContext *C)
{
  if (shown.group) {
    wm_gizmogroup_free(C, std::exchange(shown.group, nullptr));
  }
}

/* The group as its map would have it before a draw (gizmomap_prepare_drawing), or null while elements are transformed. */
static wmGizmoGroup *group_prepare(bContext *C, const char *idname)
{
  wmGizmoGroupType *type = WM_gizmogrouptype_find(idname, true);
  ScrArea *area = CTX_wm_area(C);
  if (!type || !area || !CTX_wm_region_view3d(C) || (G.moving & (G_TRANSFORM_OBJ | G_TRANSFORM_EDIT))) {
    return nullptr;
  }
  bToolRef *tool = WM_toolsystem_ref_from_context(C);
  const std::string key = std::string(idname) + "|" + (tool ? tool->idname : "");
  if (key != shown.key) {
    group_free(C);
    shown.key = key;
  }
  if (!shown.group) {
    shown.group = wm_gizmogroup_new_from_type(&shown.map, type);
    bToolRef *outer = std::exchange(area->runtime.tool, tool);
    type->setup(C, shown.group);
    area->runtime.tool = outer;
  }
  type->refresh(C, shown.group);
  type->draw_prepare(C, shown.group);
  for (wmGizmo &gz : shown.group->gizmos) {
    wm_gizmo_calculate_scale(&gz, C);
  }
  return shown.group;
}

/* A gizmo's place in its group and a part of it as one id, as gizmo_draw_select_3d_loop makes select ids. */
static int gizmo_id(const int index, const int part) { return (index << 8) | part; }

/* The group's gizmos drawn, the one `highlight` names highlighted: a recording's operations (region-draw.cc). */
EXPORT(view3d_gizmos_draw) const char *view3d_gizmos_draw(bContext *C, const char *idname, int highlight)
{
  static std::string json;
  json = "[]";
  if (wmGizmoGroup *group = group_prepare(C, idname)) {
    const ARegion *region = CTX_wm_region(C);
    json = gpu::view3d_record(*CTX_wm_region_view3d(C), region->winx, region->winy, [&]() {
      int index = 0;
      for (wmGizmo &gz : group->gizmos) {
        const bool highlighted = highlight >= 0 && highlight >> 8 == index++;
        if (gz.flag & WM_GIZMO_HIDDEN || (gz.flag & WM_GIZMO_DRAW_HOVER && !highlighted)) {
          continue;
        }
        SET_FLAG_FROM_TEST(gz.state, highlighted, WM_GIZMO_STATE_HIGHLIGHT);
        gz.highlight_part = highlighted ? highlight & 0xff : -1;
        gz.type->draw(C, &gz);
      }
    });
  }
  return json.c_str();
}

/* The gizmo under a point of the region, or -1: as gizmo_find_intersected_3d finds it, within a small radius, else a
 * larger one, the nearest to the view by its selection bias, one behind the others (WM_GIZMO_SELECT_BACKGROUND) last. */
EXPORT(view3d_gizmos_pick) int view3d_gizmos_pick(bContext *C, const char *idname, float x, float y)
{
  wmGizmoGroup *group = group_prepare(C, idname);
  if (!group) {
    return -1;
  }
  const ARegion *region = CTX_wm_region(C);
  const RegionView3D &rv3d = *CTX_wm_region_view3d(C);
  for (const float radius : {3.0f, 10.0f}) {
    const Map<int, float> hits = gpu::view3d_pick(rv3d, region->winx, region->winy, float2(x, y), radius, [&]() {
      int index = 0;
      for (wmGizmo &gz : group->gizmos) {
        if (!(gz.flag & (WM_GIZMO_HIDDEN | WM_GIZMO_HIDDEN_SELECT)) && gz.type->draw_select) {
          gz.type->draw_select(C, &gz, gizmo_id(index, 0));
        }
        index++;
      }
    });
    int best = -1;
    float nearest = FLT_MAX;
    for (const auto item : hits.items()) {
      const wmGizmo *gz = static_cast<const wmGizmo *>(BLI_findlink(&group->gizmos, item.key >> 8));
      float co[3] = {0.0f, 0.0f, FLT_MAX / 2.0f};
      if (!(gz->flag & WM_GIZMO_SELECT_BACKGROUND)) {
        ED_view3d_unproject_v3(region, x, y, item.value, co);
        mul_m4_v3(rv3d.viewmat, co);
        co[2] = -co[2] - gz->select_bias * std::max(gz->scale_final, 1e-2f);
      }
      if (co[2] < nearest) {
        nearest = co[2];
        best = item.key;
      }
    }
    if (best != -1) {
      return best;
    }
  }
  return -1;
}

/* The operator pressing a gizmo runs, with its properties, made ready for the event (the group's invoke_prepare):
 * { operator, properties }, or an empty string. The group's gizmos show the drag from then on, so it is set up anew. */
EXPORT(view3d_gizmos_operator) const char *view3d_gizmos_operator(bContext *C, const char *idname, int id, const wmEvent *event)
{
  static std::string json;
  json = "";
  wmGizmoGroup *group = group_prepare(C, idname);
  wmGizmo *gz = group ? static_cast<wmGizmo *>(BLI_findlink(&group->gizmos, id >> 8)) : nullptr;
  if (!gz) {
    return "";
  }
  if (group->type->invoke_prepare) {
    group->type->invoke_prepare(C, group, gz, event);
  }
  wmGizmoOpElem *op = WM_gizmo_operator_get(gz, id & 0xff);
  if (op && op->type) {
    char name[OP_MAX_TYPENAME];
    WM_operator_py_idname(name, op->type->idname);
    json = std::string("{\"operator\":\"") + name + "\",\"properties\":" + operator_values_json(&op->ptr) + "}";
  }
  group_free(C);
  return json.c_str();
}
