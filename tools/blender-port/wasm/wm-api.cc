/* Blender's window manager over the browser. Main's window manager has one window, a GHOST window of the browser
 * (ghost-window.cc), whose screen holds areas made by their space types as Blender makes them. The browser lays the
 * areas out (CSS) and gives their rectangles here, one way; it turns its input into GHOST events, which Blender's own
 * event system handles (wm_event_add_ghostevent, wm_event_do_handlers, wm_event_do_notifiers): the keymaps of the
 * window, areas and regions, modal operators, macros and gestures run as in Blender. Each event returns what Blender
 * tagged for redrawing. */
#include "AS_asset_library.hh"
#include "BKE_addon.h"
#include "BKE_camera.h"
#include "BKE_context.hh"
#include "BKE_keyconfig.h"
#include "BKE_global.hh"
#include "BKE_lib_remap.hh"
#include "BKE_main.hh"
#include "BKE_paint.hh"
#include "BKE_paint_types.hh"
#include "BKE_screen.hh"
#include "BLI_listbase.h"
#include "BLI_map.hh"
#include "BLI_math_matrix.h"
#include "BLI_math_rotation.h"
#include "BLI_math_vector.h"
#include "BLI_rect.h"
#include "BLI_set.hh"
#include "BLI_string.h"
#include "BLI_function_ref.hh"
#include "BLI_time.h"
#include "BLI_vector.hh"
#include "DNA_camera_types.h"
#include "DNA_screen_types.h"
#include "DNA_space_types.h"
#include "DNA_userdef_types.h"
#include "DNA_view3d_types.h"
#include "DNA_windowmanager_types.h"
#include "ED_asset.hh"
#include "ED_screen.hh"
#include "ED_view3d.hh"
#include "ED_space_api.hh"
#include "ED_util.hh"
#include "MEM_guardedalloc.h"
#include "RNA_access.hh"
#include "UI_interface_c.hh"
#include "UI_resources.hh"
#include "RNA_enum_types.hh"
#include "RNA_prototypes.hh"
#include "WM_api.hh"
#include "WM_keymap.hh"
#include "WM_message.hh"
#include "WM_toolsystem.hh"
#include "WM_types.hh"
#include "wm.hh"
#include "wm_event_system.hh"
#include "gizmo/WM_gizmo_api.hh"
#include "gizmo/wm_gizmo_wmapi.hh"
#include "wm_window.hh"

#include "GHOST_IWindow.hh"

#include "area.hh"
#include "rna-runtime.hh"
#include "rna_internal_types.hh"

#include <algorithm>
#include <string>

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

GHOST_IWindow *ghost_window_new(uint32_t width, uint32_t height);
extern "C" void region_draw_begin(int winx, int winy);
extern "C" const char *region_draw_end();
extern "C" void region_draw_free(const blender::bContext *C, blender::ARegion *region);
GHOST_TKey ghost_key_from_browser(const char *code, const char *key);
/* The page loads Blender's key configuration again (bpy.utils.keyconfig_init, through its preset's load). */
extern "C" __attribute__((import_module("env"), import_name("wm_keyconfig_reload"))) void wm_keyconfig_reload(blender::bContext *C);
void view3d_navigation_set(blender::View3D &v3d, blender::RegionView3D &rv3d, blender::Scene *scene, const float *ofs, float dist, bool camera_view);
void view3d_matrices_set(blender::RegionView3D &rv3d, const float *viewmat, const float *winmat, int winx, int winy, bool is_persp);
void view3d_edit_object_set(blender::bContext *C, blender::RegionView3D &rv3d);

namespace blender {

std::string operator_popup_json();
extern bool operator_run_by_page;
bool area_regions_poll(bContext *C, const bScreen *screen, ScrArea *area);
namespace ed::asset::shelf {
int region_prefsizey();
int header_region_size();
}  // namespace ed::asset::shelf
void screen_area_spacelink_add(const Scene *scene, ScrArea *area, eSpace_Type space_type);
ScrVert *screen_geom_vertex_add(bScreen *screen, short x, short y);

/* IDs Blender's code removes or remaps are remapped in the editors (WM_main_remap_editor_id_reference, through each
 * space type's id_remap), Main's screens' and the window's, which is outside Main. */
static void editor_id_remap(const bke::id::IDRemapper &mappings)
{
  WM_main_remap_editor_id_reference(mappings);
  for (wmWindow &win : static_cast<wmWindowManager *>(G_MAIN->wm.first)->windows) {
    for (ScrArea &area : WM_window_get_active_screen(&win)->areabase) {
      for (SpaceLink &sl : area.spacedata) {
        ED_spacedata_id_remap(&area, &sl, mappings);
      }
    }
  }
}

/* The window manager as WM_init sets it up for its window: its key configurations, empty until Python's keyconfig
 * (wm_keyconfig_init), and the window's GHOST window. */
/* port-override: rna_userdef_keyconfig_reload_update takes (C, bmain, scene, ptr) but RNA calls a context update as
 * (C, ptr), which WebAssembly's typed indirect calls trap on; this one has the context update's type. WM_keyconfig_reload
 * runs Python's keyconfig_init, which the page's Python does. */
void rna_userdef_is_dirty_update_impl();
static void keyconfig_reload_update(bContext *C, PointerRNA * /*ptr*/)
{
  wm_keyconfig_reload(C);
  rna_userdef_is_dirty_update_impl();
}

static void keyconfig_reload_updates_set()
{
  for (const char *name : {"use_mouse_emulate_3_button", "mouse_emulate_3_button_modifier"}) {
    PropertyRNA *prop = RNA_struct_type_find_property(RNA_PreferencesInput, name);
    prop->update = reinterpret_cast<UpdateFunc>(reinterpret_cast<void *>(keyconfig_reload_update));
  }
}

/* port-override: the module has no GPU context to make (Babylon owns the page's), so an engine Blender renders in the
 * module (Cycles) goes on without one, as where a platform cannot make one (RE_engine_gpu_context_create). */
GHOST_IContext *WM_system_gpu_context_create()
{
  return nullptr;
}

/* port-override: the page draws the window, so it is never made drawable again, which is where Blender sets the
 * window's resolution from the Preferences (WM_window_dpi_set_userdef); reading the Preferences clears the drawable to
 * ask for that, so it is set here. */
void wm_window_clear_drawable(wmWindowManager *wm)
{
  wm->runtime->windrawable = nullptr;
  for (wmWindow &win : wm->windows) {
    if (win.runtime->ghostwin) {
      WM_window_dpi_set_userdef(&win);
    }
  }
}

void wm_init(bContext *C)
{
  wmWindowManager *wm = CTX_wm_manager(C);
  /* As WM_init: the registries of add-ons' and key configurations' preferences types, once for all Mains, as making
   * them again would drop the types registered. */
  static const bool pref_types = (BKE_addon_pref_type_init(), BKE_keyconfig_pref_type_init(), true);
  (void)pref_types;
  keyconfig_reload_updates_set();
  wm->runtime->defaultconf = WM_keyconfig_new(wm, WM_KEYCONFIG_STR_DEFAULT, false);
  wm->runtime->addonconf = WM_keyconfig_new(wm, WM_KEYCONFIG_STR_DEFAULT " addon", false);
  wm->runtime->userconf = WM_keyconfig_new(wm, WM_KEYCONFIG_STR_DEFAULT " user", false);
  /* As WM_init and WM_check: the message bus Python's bpy.msgbus subscribes to (an add-on's, the pose library's). */
  static const bool msgbus_types = (WM_msgbus_types_init(), true);
  (void)msgbus_types;
  wm->runtime->message_bus = WM_msgbus_create();
  BKE_library_callback_remap_editor_id_reference_set(editor_id_remap);
  BKE_library_callback_free_notifier_reference_set(WM_main_remove_notifier_reference);
  /* As WM_init: a freed region frees its gizmo map. */
  BKE_region_callback_free_gizmomap_set(wm_gizmomap_remove);
  BKE_region_callback_refresh_tag_gizmomap_set(WM_gizmomap_tag_refresh);
  wm_ghost_init_background();
  CTX_wm_window(C)->runtime->ghostwin = ghost_window_new(1, 1);
}

/* As WM_keyconfig_init does once Python is initialized (its operators registered, which drop boxes name): the keymaps
 * and drop boxes Blender's C defines (wm_window_keymap, ED_spacetypes_keymap), then, as wm_window_ghostwindows_ensure
 * adds them, the window's handlers. Python's keyconfig data then fills the keymaps (bl_keymap_utils.io). */
EXPORT(wm_keyconfig_init) void wm_keyconfig_init(bContext *C)
{
  wmWindowManager *wm = CTX_wm_manager(C);
  if (wm->runtime->defaultconf->flag & KEYCONF_INIT_DEFAULT) {
    return;
  }
  wm_window_keymap(wm->runtime->defaultconf);
  ED_spacetypes_keymap(wm->runtime->defaultconf);
  wm->runtime->defaultconf->flag |= KEYCONF_INIT_DEFAULT;
  wmWindow *win = CTX_wm_window(C);
  wmKeyMap *keymap = WM_keymap_ensure(wm->runtime->defaultconf, "Window", SPACE_EMPTY, RGN_TYPE_WINDOW);
  WM_event_add_keymap_handler(&win->runtime->handlers, keymap);
  keymap = WM_keymap_ensure(wm->runtime->defaultconf, "Screen", SPACE_EMPTY, RGN_TYPE_WINDOW);
  WM_event_add_keymap_handler(&win->runtime->handlers, keymap);
  keymap = WM_keymap_ensure(wm->runtime->defaultconf, "Screen Editing", SPACE_EMPTY, RGN_TYPE_WINDOW);
  WM_event_add_keymap_handler(&win->runtime->modalhandlers, keymap);
  WM_event_add_dropbox_handler(&win->runtime->handlers, WM_dropboxmap_find("Window", SPACE_EMPTY, RGN_TYPE_WINDOW));
}

/* Keyconfig data is loaded by Blender's Python (bl_keymap_utils.io, through rna-bridge.cc). */
/* After loading: the user key configuration is made from the default one before the next event (WM_keyconfig_update). */
EXPORT(wm_keyconfig_loaded) void wm_keyconfig_loaded() { WM_keyconfig_update_tag(nullptr, nullptr); }
/* The user key configuration made now (as before the next event), for the page's keymaps to read. */
EXPORT(wm_keyconfig_update) void wm_keyconfig_update(bContext *C) { WM_keyconfig_update(CTX_wm_manager(C)); }

/* The window's size in pixels (the page's), which flips the browser's y down into Blender's y up. */
EXPORT(wm_window_size_set) void wm_window_size_set(bContext *C, int width, int height)
{
  wmWindow *win = CTX_wm_window(C);
  win->sizex = short(width);
  win->sizey = short(height);
}

/* An area of a space type (SPACE_VIEW3D, ...) in the window's screen, as ED_area_newspace makes one: the space its
 * type creates for the sub-type asked for (Area.ui_type within the space: a SpaceAction's mode; -1 for its default),
 * holding the space's regions. */
EXPORT(wm_area_new) ScrArea *wm_area_new(bContext *C, int spacetype, int subtype)
{
  wmWindow *win = CTX_wm_window(C);
  bScreen *screen = WM_window_get_active_screen(win);
  ScrArea *area = &MEM_new<BylonderArea>(__func__)->area;
  area->v1 = screen_geom_vertex_add(screen, 0, 0);
  area->v2 = screen_geom_vertex_add(screen, 0, 1);
  area->v3 = screen_geom_vertex_add(screen, 1, 1);
  area->v4 = screen_geom_vertex_add(screen, 1, 0);
  area->spacetype = char(spacetype);
  area->butspacetype_subtype = short(std::max(subtype, 0));
  screen_area_spacelink_add(WM_window_get_active_scene(win), area, eSpace_Type(spacetype));
  ED_area_and_region_types_init(area);
  if (area->type->space_subtype_set && subtype >= 0) {
    area->type->space_subtype_set(area, subtype);
  }
  BLI_addtail(&screen->areabase, area);
  return area;
}

/* The window's workspace and its screen by the name of the workspace the page shows, for Blender's scripts
 * (bpy.context.workspace). */
EXPORT(wm_workspace_name_set) void wm_workspace_name_set(bContext *C, const char *name)
{
  const wmWindow *win = CTX_wm_window(C);
  BLI_strncpy(WM_window_get_active_workspace(win)->id.name + 2, name, MAX_ID_NAME - 2);
  BLI_strncpy(WM_window_get_active_screen(win)->id.name + 2, name, MAX_ID_NAME - 2);
}

/* Whether the page plays the scene, for ED_screen_animation_playing (Screen.is_animation_playing: the playback controls'
 * Pause button): as while a frame is dragged, playback without a timer of Blender's. */
EXPORT(wm_animation_playing_set) void wm_animation_playing_set(bContext *C, bool playing)
{
  WM_window_get_active_screen(CTX_wm_window(C))->scrubbing = playing;
}

/* What a screen keeps of a region beside its space's settings, a file's too: its View2D's rectangles (the visible one's
 * xmin, xmax, ymin, ymax, then the total's), the size it was seen at and how it zooms, scrolls and aligns, as
 * REGION_VIEW_LENGTH numbers; false for a region without one. */
static constexpr int REGION_VIEW_LENGTH = 22;
EXPORT(wm_region_view) bool wm_region_view(const ARegion *region, float *view)
{
  const View2D &v = region->v2d;
  if (!(v.flag & V2D_IS_INIT)) {
    return false;
  }
  const float values[REGION_VIEW_LENGTH] = {
      v.cur.xmin, v.cur.xmax, v.cur.ymin, v.cur.ymax, v.tot.xmin,      v.tot.xmax,       v.tot.ymin,       v.tot.ymax,      float(v.oldwinx), float(v.oldwiny), v.min[0],
      v.min[1],   v.max[0],   v.max[1],   v.minzoom,  v.maxzoom,       float(v.scroll),  float(v.keeptot), float(v.keepzoom), float(v.keepofs), float(v.flag),   float(v.align)};
  std::copy_n(values, REGION_VIEW_LENGTH, view);
  return true;
}
/* Set, the region's next layout fits the view to its size as Blender fits a file's to the window (view2d_region_reinit).
 * The context's area polls its regions first: one its settings show now is set up anew (area_regions_poll). */
EXPORT(wm_region_view_set) void wm_region_view_set(bContext *C, ARegion *region, const float *view)
{
  area_regions_poll(C, WM_window_get_active_screen(CTX_wm_window(C)), CTX_wm_area(C));
  View2D &v = region->v2d;
  v.cur = {view[0], view[1], view[2], view[3]};
  v.tot = {view[4], view[5], view[6], view[7]};
  v.oldwinx = short(view[8]);
  v.oldwiny = short(view[9]);
  copy_v2_v2(v.min, view + 10);
  copy_v2_v2(v.max, view + 12);
  v.minzoom = view[14];
  v.maxzoom = view[15];
  v.scroll = eView2D_Scroll(int(view[16]));
  v.keeptot = eView2D_KeepTot(int(view[17]));
  v.keepzoom = eView2D_KeepZoom(int(view[18]));
  v.keepofs = eView2D_KeepOfs(int(view[19]));
  v.flag = eView2D_Flag(int(view[20]));
  v.align = eView2D_Align(int(view[21]));
}
/* The offset an Image Editor or a Movie Clip Editor shows its image at (x, then y), or null. */
EXPORT(wm_area_offset) float *wm_area_offset(ScrArea *area)
{
  SpaceLink *space = static_cast<SpaceLink *>(area->spacedata.first);
  return area->spacetype == SPACE_IMAGE ? &reinterpret_cast<SpaceImage *>(space)->xof :
         area->spacetype == SPACE_CLIP  ? &reinterpret_cast<SpaceClip *>(space)->xof :
                                          nullptr;
}
/* A Properties editor's tab as it was chosen (mainbuser), -1 for another area: the editor shows another while its context
 * has none of that kind (the Strip tab without a strip). */
EXPORT(wm_area_tab) int wm_area_tab(const ScrArea *area)
{
  return area->spacetype == SPACE_PROPERTIES ? int(static_cast<const SpaceProperties *>(area->spacedata.first)->mainbuser) : -1;
}
EXPORT(wm_area_tab_set) void wm_area_tab_set(ScrArea *area, const int tab)
{
  SpaceProperties *space = static_cast<SpaceProperties *>(area->spacedata.first);
  space->mainb = space->mainbuser = eSpaceButtons_Context(tab);
}
/* An area's tool of its mode, Blender's default at first (WM_toolsystem_refresh_screen_area). */
EXPORT(wm_area_tool_ensure) void wm_area_tool_ensure(bContext *C, ScrArea *area)
{
  WorkSpace *workspace = CTX_wm_workspace(C);
  bToolKey key{};
  if (WM_toolsystem_key_from_context(*CTX_data_main(C), CTX_data_scene(C), CTX_data_view_layer(C), area, &key) && !WM_toolsystem_ref_find(workspace, &key)) {
    WM_toolsystem_update_from_context(C, workspace, CTX_data_scene(C), CTX_data_view_layer(C), area);
  }
}
/* The sidebar tab chosen last, or ''. */
EXPORT(wm_region_category) const char *wm_region_category(const ARegion *region)
{
  const auto *active = static_cast<const PanelCategoryStack *>(region->panels_category_active.first);
  return active ? active->idname : "";
}
EXPORT(wm_region_category_set) void wm_region_category_set(ARegion *region, const char *idname) { ui::panel_category_active_set(region, idname); }

/* The asset shelves a region has shown, as its screen keeps them: a flat JSON array of each one's idname, preview size,
 * display flag (its names), rows and whether its region is hidden while it shows. */
EXPORT(wm_region_shelves) const char *wm_region_shelves(const ARegion *region)
{
  static std::string json;
  json = "[";
  const auto *shelves = region->regiontype == RGN_TYPE_ASSET_SHELF ? static_cast<const RegionAssetShelf *>(region->regiondata) : nullptr;
  if (shelves) {
    for (const AssetShelf &shelf : shelves->shelves) {
      json += std::string(json.size() > 1 ? ",\"" : "\"") + shelf.idname + "\"," + std::to_string(shelf.settings.preview_size) + "," +
              std::to_string(int(shelf.settings.display_flag)) + "," + std::to_string(shelf.preferred_row_count) + "," + std::to_string(int(shelf.instance_flag));
    }
  }
  json += "]";
  return json.c_str();
}
/* The width a side region was given, in pixels of the interface at 1x, or 0 for its type's. */
EXPORT(wm_region_sizex) int wm_region_sizex(const ARegion *region) { return region->sizex > 1 ? region->sizex : 0; }
EXPORT(wm_region_sizex_set) void wm_region_sizex_set(ARegion *region, int width) { region->sizex = short(width); }
EXPORT(wm_region_shelf_set) void wm_region_shelf_set(ARegion *region, const char *idname, int preview_size, int display_flag, int rows, int instance_flag)
{
  ListBaseT<AssetShelf> &shelves = RegionAssetShelf::ensure_from_asset_shelf_region(*region)->shelves;
  AssetShelf *shelf = static_cast<AssetShelf *>(BLI_findstring(&shelves, idname, offsetof(AssetShelf, idname)));
  if (!shelf) {
    /* As create_shelf_from_type makes one, which lists every library. */
    shelf = MEM_new<AssetShelf>(__func__);
    STRNCPY(shelf->idname, idname);
    shelf->settings.asset_library_reference = asset_system::all_library_reference();
    BLI_addtail(&shelves, shelf);
  }
  shelf->settings.preview_size = preview_size;
  shelf->settings.display_flag = AssetShelfSettings_DisplayFlag(display_flag);
  shelf->preferred_row_count = rows;
  shelf->instance_flag = AssetShelf_InstanceFlag(instance_flag);
}

/* What an operator shows in the area's header (ED_area_status_text), or ''. */
EXPORT(wm_area_status) const char *wm_area_status(ScrArea *area) { return reinterpret_cast<BylonderArea *>(area)->status.c_str(); }

EXPORT(wm_area_free) void wm_area_free(bContext *C, ScrArea *area)
{
  wmWindow *win = CTX_wm_window(C);
  bScreen *screen = WM_window_get_active_screen(win);
  for (ARegion &region : area->regionbase) {
    region_draw_free(C, &region);
  }
  ED_area_exit(C, area);
  if (BLI_findindex(&area->regionbase, screen->active_region) != -1) {
    screen->active_region = nullptr;
  }
  if (CTX_wm_area(C) == area) {
    CTX_wm_area_set(C, nullptr);
    CTX_wm_region_set(C, nullptr);
  }
  BLI_remlink(&screen->areabase, area);
  BKE_screen_area_free(area);
  /* Its own vertices only: the page's areas have no edges, so BKE_screen_remove_unused_scrverts would free all theirs. */
  for (ScrVert *vertex : {area->v1, area->v2, area->v3, area->v4}) {
    BLI_remlink(&screen->vertbase, vertex);
    MEM_delete(vertex);
  }
  MEM_delete(reinterpret_cast<BylonderArea *>(area));
}

/* A rectangle of the page (pixels from its top left) in Blender's window coordinates (from its bottom left). */
static rcti window_rect(const wmWindow *win, const int *rect)
{
  const int x = rect[0], y = win->sizey - rect[1] - rect[3];
  return rcti{x, x + rect[2] - 1, y, y + rect[3] - 1};
}

/* An area's place and its regions' as the page lays them out: (regiontype, x, y, width, height) for the area (-1)
 * and each region it shows, in page pixels; the regions it does not list are hidden, but for those Blender shows itself
 * (wm_area_regions_shown), which it lists as Blender shows them. The first layout initializes
 * the area as ED_area_init does (its handlers and keymaps, its regions' types); every layout runs the regions' init
 * as Blender does after a resize (ED_area_update_region_sizes). */
EXPORT(wm_area_layout) void wm_area_layout(bContext *C, ScrArea *area, const int *rects, int count)
{
  wmWindowManager *wm = CTX_wm_manager(C);
  wmWindow *win = CTX_wm_window(C);
  const rcti total = window_rect(win, rects + 1);
  area->v1->vec = {short(total.xmin), short(total.ymin)};
  area->v2->vec = {short(total.xmin), short(total.ymax)};
  area->v3->vec = {short(total.xmax), short(total.ymax)};
  area->v4->vec = {short(total.xmax), short(total.ymin)};
  if (!std::exchange(reinterpret_cast<BylonderArea *>(area)->initialized, true)) {
    /* It lays the regions out at sizes of Blender's own: a view set before (a file's) is fitted to the page's alone. */
    struct Seen {
      ARegion *region;
      rctf cur;
      short winx, winy;
    };
    Vector<Seen> views;
    for (ARegion &region : area->regionbase) {
      if (region.v2d.flag & V2D_IS_INIT) {
        views.append({&region, region.v2d.cur, region.v2d.oldwinx, region.v2d.oldwiny});
      }
    }
    ED_area_init(C, win, area);
    for (const Seen &view : views) {
      view.region->v2d.cur = view.cur;
      view.region->v2d.oldwinx = view.winx;
      view.region->v2d.oldwiny = view.winy;
    }
  }
  area->totrct = total;
  area->winx = short(BLI_rcti_size_x(&total) + 1);
  area->winy = short(BLI_rcti_size_y(&total) + 1);
  const Set<int> &polled = reinterpret_cast<BylonderArea *>(area)->polled;
  for (ARegion &region : area->regionbase) {
    const int *shown = nullptr;
    for (int i = 1; i < count; i++) {
      if (rects[i * 5] == region.regiontype) {
        shown = rects + i * 5 + 1;
      }
    }
    if (!polled.contains(region.regiontype)) {
      SET_FLAG_FROM_TEST(region.flag, !shown, RGN_FLAG_HIDDEN);
    }
    /* One the page shows but has not sized yet is not hidden, but laid out only once it has a size. */
    region.runtime->visible = shown && shown[2] > 0 && shown[3] > 0;
    if (!region.runtime->visible) {
      /* As region_rect_recursive leaves a hidden region: no rectangle, so no event finds it. */
      BLI_rcti_init(&region.winrct, 0, 0, 0, 0);
      continue;
    }
    region.winrct = window_rect(win, shown);
    ED_region_update_rect(&region);
    if (region.runtime->type->init) {
      region.runtime->type->init(wm, &region);
    }
  }
}

/* blender-port: area.cc region_rect_recursive, the preferred height of a region in pixels. */
static int region_height(const ARegion &region)
{
  switch (region.regiontype) {
    case RGN_TYPE_ASSET_SHELF:
      return region.sizey > 1 ? int(UI_SCALE_FAC * (region.sizey + 0.5f)) : ed::asset::shelf::region_prefsizey();
    case RGN_TYPE_ASSET_SHELF_HEADER:
      return ed::asset::shelf::header_region_size();
    default:
      return int(UI_SCALE_FAC * (region.sizey > 1 ? region.sizey + 0.5f : region.runtime->type->prefsizey));
  }
}

/* Regions Blender shows itself, by their types' polls and their flags (area_regions_poll, as a screen refresh runs it:
 * the asset shelf, by its shelf types' polls and its View > Asset Shelf toggle), of the `types` given, which the page
 * lays out from now on as Blender shows them. Returns JSON { regiontype: height in pixels } of those shown; a region
 * that hides with the one before it (the asset shelf's header, which Blender never hides itself) is shown with it. */
EXPORT(wm_area_regions_shown) const char *wm_area_regions_shown(bContext *C, ScrArea *area, const int *types, int count)
{
  static std::string json;
  Set<int> &polled = reinterpret_cast<BylonderArea *>(area)->polled;
  polled.add_multiple(Span<int>(types, count));
  /* Its asset shelves find their types again by name (ensure_shelf_has_type): a type registered again (Python's start)
   * is unlinked from Main's screens only (asset::shelf::type_unlink), which the page's window screen is not one of. */
  for (ARegion &region : area->regionbase) {
    if (RegionAssetShelf *shelves = region.regiontype == RGN_TYPE_ASSET_SHELF ? RegionAssetShelf::get_from_asset_shelf_region(region) : nullptr) {
      for (AssetShelf &shelf : shelves->shelves) {
        shelf.type = nullptr;
      }
    }
  }
  area_regions_poll(C, WM_window_get_active_screen(CTX_wm_window(C)), area);
  json = "{";
  bool previous_shown = false;
  for (const ARegion &region : area->regionbase) {
    const bool shown = !(region.flag & RGN_FLAG_POLL_FAILED) && ((region.alignment & RGN_ALIGN_HIDE_WITH_PREV) ?
                                                                    previous_shown :
                                                                    !(region.flag & RGN_FLAG_HIDDEN));
    if (shown && polled.contains(region.regiontype)) {
      json += (json.size() > 1 ? ",\"" : "\"") + std::to_string(region.regiontype) + "\":" + std::to_string(region_height(region));
    }
    previous_shown = shown;
  }
  json += "}";
  return json.c_str();
}

/* blender-port: area.cc region_azones_add and region_azone_edge_poll, whose zones follow Blender's own layout of the
 * regions, which the page replaces: the hidden regions a tab at the area's edge shows again, as JSON [[regiontype, its
 * edge (RGN_ALIGN_*)]]. */
EXPORT(wm_area_hidden_regions) const char *wm_area_hidden_regions(const ScrArea *area)
{
  static std::string json;
  json = "[";
  const auto hidden = [](const ARegion *region) { return region && (region->flag & (RGN_FLAG_HIDDEN | RGN_FLAG_TOO_SMALL)); };
  for (const ARegion &region : area->regionbase) {
    const int edge = RGN_ALIGN_ENUM_FROM_MASK(region.alignment);
    if (!hidden(&region) || (region.flag & RGN_FLAG_POLL_FAILED) || region.regiontype == RGN_TYPE_TOOL_HEADER ||
        !ELEM(edge, RGN_ALIGN_TOP, RGN_ALIGN_BOTTOM, RGN_ALIGN_LEFT, RGN_ALIGN_RIGHT) || area->winy < int(ED_area_headersize() * 1.5f) ||
        ((region.alignment & (RGN_SPLIT_PREV | RGN_ALIGN_HIDE_WITH_PREV)) && hidden(region.prev)))
    {
      continue;
    }
    json += (json.size() > 1 ? ",[" : "[") + std::to_string(region.regiontype) + "," + std::to_string(edge) + "]";
  }
  json += "]";
  return json.c_str();
}

/* A 3D View's view as the page's camera has it (port-override: Bylonder navigates the view, ED_view3d_update_viewmat
 * with Babylon's camera as its matrices): view and window matrices (Blender's axes, column-major) and whether it is a
 * perspective view, for its window region. */
EXPORT(wm_view3d_set)
void wm_view3d_set(bContext *C, ScrArea *area, const float *viewmat, const float *winmat, bool is_persp, const float *ofs, float dist, bool camera_view)
{
  ARegion *region = BKE_area_find_region_type(area, RGN_TYPE_WINDOW);
  RegionView3D &rv3d = *static_cast<RegionView3D *>(region->regiondata);
  view3d_matrices_set(rv3d, viewmat, winmat, region->winx, region->winy, is_persp);
  view3d_navigation_set(*static_cast<View3D *>(area->spacedata.first), rv3d, WM_window_get_active_scene(CTX_wm_window(C)), ofs, dist, camera_view);
  view3d_edit_object_set(C, rv3d);
}
/* The 3D View as Blender's navigation left it, for the page's camera to follow: its offset (3), view rotation (4) and
 * distance, its projection (RV3D_ORTHO, RV3D_PERSP or RV3D_CAMOB) and its axis view (RV3D_VIEW_*). */
EXPORT(wm_view3d_get) void wm_view3d_get(ScrArea *area, float *out)
{
  ARegion *region = BKE_area_find_region_type(area, RGN_TYPE_WINDOW);
  const RegionView3D &rv3d = *static_cast<const RegionView3D *>(region->regiondata);
  copy_v3_v3(out, rv3d.ofs);
  copy_v4_v4(out + 3, rv3d.viewquat);
  out[7] = rv3d.dist;
  out[8] = rv3d.persp;
  out[9] = rv3d.view;
}

/* Camera view in a 3D View's window region as Blender draws it, at the view's camera zoom and offset (view3d.zoom,
 * view3d.view_center_camera): the region's view plane (BKE_camera_params_from_view3d) as camera_view_fov gives a
 * camera's (field of view along the fitted side, whether that is the height, the plane's center as a part of its half
 * width and height), the plane's half width and height (scene units for an orthographic camera), and the camera's
 * frame in the region (ED_view3d_calc_camera_border) as xmin, ymin, xmax, ymax in pixels from its bottom left. */
EXPORT(wm_view3d_camera) const float *wm_view3d_camera(bContext *C, ScrArea *area)
{
  static float result[10];
  const ARegion *region = BKE_area_find_region_type(area, RGN_TYPE_WINDOW);
  const View3D *v3d = static_cast<const View3D *>(area->spacedata.first);
  const RegionView3D *rv3d = static_cast<const RegionView3D *>(region->regiondata);
  const Scene *scene = WM_window_get_active_scene(CTX_wm_window(C));
  const Depsgraph *depsgraph = CTX_data_depsgraph_pointer(C);
  CameraParams params;
  BKE_camera_params_init(&params);
  BKE_camera_params_from_view3d(&params, depsgraph, v3d, rv3d);
  BKE_camera_params_compute_viewplane(&params, region->winx, region->winy, 1.0f, 1.0f);
  const rctf &plane = params.viewplane;
  const bool vertical = BKE_camera_sensor_fit(params.sensor_fit, region->winx, region->winy) == CAMERA_SENSOR_FIT_VERT;
  result[0] = 2.0f * atanf((vertical ? BLI_rctf_size_y(&plane) : BLI_rctf_size_x(&plane)) / 2.0f / params.clip_start);
  result[1] = vertical;
  result[2] = (plane.xmin + plane.xmax) / BLI_rctf_size_x(&plane);
  result[3] = (plane.ymin + plane.ymax) / BLI_rctf_size_y(&plane);
  result[4] = BLI_rctf_size_x(&plane) / 2.0f;
  result[5] = BLI_rctf_size_y(&plane) / 2.0f;
  rctf border;
  ED_view3d_calc_camera_border(scene, depsgraph, region, v3d, rv3d, false, &border);
  result[6] = border.xmin;
  result[7] = border.ymin;
  result[8] = border.xmax;
  result[9] = border.ymax;
  return result;
}

/* The browser's input as GHOST's events: the pointer's place (page pixels), a button pressed or released (the DOM's
 * button number, which is GHOST's), each with a pen's pressure and tilt, the wheel, a trackpad's scroll or zoom, a key
 * pressed (with its text) or released
 * (by the DOM's code and key). */
enum BrowserEvent {
  BROWSER_POINTER_MOVE,
  BROWSER_BUTTON_DOWN,
  BROWSER_BUTTON_UP,
  BROWSER_WHEEL,
  BROWSER_TRACKPAD,
  BROWSER_KEY_DOWN,
  BROWSER_KEY_UP,
};

/* A pen's state as GHOST gives it with a pointer event, from the page's: its mode (GHOST_TTabletMode: none, stylus or
 * eraser), pressure in thousandths (0 to 1000) and tilt in thousandths of the full lean (-1000 to 1000). */
static GHOST_TabletData tablet_data(const int *data)
{
  if (data[0] == GHOST_kTabletModeNone) {
    return GHOST_TABLET_DATA_NONE;
  }
  return {GHOST_TTabletMode(data[0]), data[1] / 1000.0f, data[2] / 1000.0f, data[3] / 1000.0f};
}

static void ghost_event_add(wmWindowManager *wm, wmWindow *win, int kind, const int *data, const char *code, const char *key,
                            const char *text, uint64_t time)
{
  switch (kind) {
    case BROWSER_POINTER_MOVE: {
      GHOST_TEventCursorData cursor = {data[0], data[1], tablet_data(data + 2)};
      wm_event_add_ghostevent(wm, win, GHOST_kEventCursorMove, &cursor, time);
      break;
    }
    case BROWSER_BUTTON_DOWN:
    case BROWSER_BUTTON_UP: {
      GHOST_TEventButtonData button = {GHOST_TButton(data[0]), tablet_data(data + 2)};
      wm_event_add_ghostevent(wm, win, kind == BROWSER_BUTTON_DOWN ? GHOST_kEventButtonDown : GHOST_kEventButtonUp, &button, time);
      break;
    }
    case BROWSER_WHEEL: {
      GHOST_TEventWheelData wheel = {GHOST_TEventWheelAxis(data[0]), data[1]};
      wm_event_add_ghostevent(wm, win, GHOST_kEventWheel, &wheel, time);
      break;
    }
    case BROWSER_TRACKPAD: {
      GHOST_TEventTrackpadData pad = {GHOST_TTrackpadEventSubTypes(data[0]), data[1], data[2], data[3], data[4], char(data[5])};
      wm_event_add_ghostevent(wm, win, GHOST_kEventTrackpad, &pad, time);
      break;
    }
    case BROWSER_KEY_DOWN:
    case BROWSER_KEY_UP: {
      GHOST_TEventKeyData keydata = {};
      keydata.key = ghost_key_from_browser(code, key);
      keydata.is_repeat = data[0] != 0;
      STRNCPY(keydata.utf8_buf, kind == BROWSER_KEY_DOWN ? text : "");
      wm_event_add_ghostevent(wm, win, kind == BROWSER_KEY_DOWN ? GHOST_kEventKeyDown : GHOST_kEventKeyUp, &keydata, time);
      break;
    }
  }
}

/* The events no handler of Blender's used, as they reach the end of the window's handlers (a UI handler there, which
 * passes them on): the page's own keymaps get them. */
static std::string unhandled_events;
static int unhandled_event(bContext * /*C*/, const wmEvent *event, void * /*user_data*/)
{
  if (event->type == EVENT_NONE || ISMOUSE_MOTION(event->type) || ISTIMER(event->type) || event->type == EVT_MODAL_MAP ||
      event->type >= EVT_FILESELECT)
  {
    return WM_UI_HANDLER_CONTINUE;
  }
  const wmWindow *win = static_cast<wmWindow *>(static_cast<wmWindowManager *>(G_MAIN->wm.first)->windows.first);
  const auto identifier = [](const EnumPropertyItem *items, int value) {
    const char *id = "";
    RNA_enum_identifier(items, value, &id);
    return std::string(id);
  };
  const auto page = [&](const int *xy) { return std::to_string(xy[0]) + "," + std::to_string(win->sizey - 1 - xy[1]); };
  unhandled_events += std::string(unhandled_events.empty() ? "" : ",") + "{\"type\":\"" +
                      identifier(rna_enum_event_type_items, event->type) + "\",\"value\":\"" +
                      identifier(rna_enum_event_value_items, event->val) + "\",\"modifier\":" + std::to_string(event->modifier) +
                      ",\"xy\":[" + page(event->xy) + "],\"press\":[" + page(event->prev_press_xy) + "],\"direction\":\"" +
                      (event->val == KM_PRESS_DRAG ? identifier(rna_enum_event_direction_items, WM_event_drag_direction(event)) : "") +
                      "\",\"repeat\":" + ((event->flag & WM_EVENT_IS_REPEAT) ? "true" : "false") + "}";
  return WM_UI_HANDLER_CONTINUE;
}
static void unhandled_handler_ensure(wmWindow *win)
{
  ListBaseT<wmEventHandler> &handlers = win->runtime->handlers;
  if (handlers.last && static_cast<wmEventHandler *>(handlers.last)->type == WM_HANDLER_TYPE_UI &&
      static_cast<wmEventHandler_UI *>(handlers.last)->handle_fn == unhandled_event)
  {
    return;
  }
  WM_event_add_ui_handler(nullptr, &handlers, unhandled_event, nullptr, nullptr, WM_HANDLER_ACCEPT_DBL_CLICK);
  BLI_addtail(&handlers, BLI_pophead(&handlers));
}

/* port-override: until Bylonder's own operators are Blender's operator types, an event runs only the operators the page
 * allows (wm_operators_allow, those whose Bylonder registration runs Blender's). A keymap item of an operator the page
 * runs itself handles its event as Blender's would, by passing it on to the page, whose keymaps run that operator
 * (unhandled_events). One of an operator neither runs passes its event on, as an operator with nothing to do passes it
 * through: the next of Blender's handlers may take it (a console's typed text after the User Interface keymap's E and
 * I). While the window handles an event, the types' invoke (or exec) are wrapped to do so. The wrapping lasts only that
 * long, so types registered or copied at any other time see their own functions. */
#define IMPORT(name) extern "C" __attribute__((import_module("env"), import_name(#name)))
IMPORT(wm_page_operator) bool wm_page_operator(const char *idname);
static wmOperatorStatus page_gated(bContext *C, const wmOperator *op, const wmEvent *event)
{
  char idname[OP_MAX_TYPENAME];
  WM_operator_py_idname(idname, op->type->idname);
  if (!wm_page_operator(idname)) {
    return OPERATOR_CANCELLED | OPERATOR_PASS_THROUGH;
  }
  unhandled_event(C, event, nullptr);
  return OPERATOR_CANCELLED;
}
static Set<const wmOperatorType *> &allowed_operators()
{
  static Set<const wmOperatorType *> allowed;
  return allowed;
}

bool js_extension(const ExtensionRNA &ext);

/* An operator is allowed (or CPython's: an add-on's, the console's), or a step of a macro that is (its steps are the
 * macro's). */
static bool operator_allowed(const wmOperator *op)
{
  for (; op; op = op->opm) {
    if (allowed_operators().contains(op->type) || (op->type->rna_ext.srna && !js_extension(op->type->rna_ext))) {
      return true;
    }
  }
  return false;
}

struct OperatorCalls {
  decltype(wmOperatorType::invoke) invoke;
  decltype(wmOperatorType::exec) exec;
  decltype(wmOperatorType::modal) modal;
};
static Map<wmOperatorType *, OperatorCalls> &operator_calls()
{
  static Map<wmOperatorType *, OperatorCalls> calls;
  return calls;
}
/* The operators the window finished that Blender does not register but are undo steps (grouped ones), its mark of an edit of
 * the data (console.execute, an add-on's): the page learns of them as of the registered ones (event_result). Steps
 * that edit no data (console.insert, a typed character) are left out. */
static Vector<std::pair<std::string, bool>> &finished_unregistered()
{
  static Vector<std::pair<std::string, bool>> finished;
  return finished;
}
/* The allowed operators running, the event's first: what one runs (a script's bpy.ops in console.execute or
 * text.run_script) is its own, as in Blender. A trap unwinds nothing here, so it leaves them for wm_event_drop. */
static Vector<const wmOperator *> &running_operators()
{
  static Vector<const wmOperator *> running;
  return running;
}
template<typename Call> static wmOperatorStatus allowed_call(const wmOperator *op, Call call)
{
  const wmOperatorType *ot = op->type;
  wmWindowManager *wm = static_cast<wmWindowManager *>(G_MAIN->wm.first);
  const int64_t outer = running_operators().size();
  const short undo_depth = wm->op_undo_depth;
  running_operators().append(op);
  const wmOperatorStatus status = call();
  /* As they were, as an operator that a script of this one ran may have trapped, which the script then caught. */
  running_operators().resize(outer);
  if (G_MAIN->wm.first == wm) {
    wm->op_undo_depth = undo_depth;
  }
  if (running_operators().is_empty() && (status & OPERATOR_FINISHED) && !(ot->flag & (OPTYPE_REGISTER | OPTYPE_UNDO)) &&
      (ot->flag & OPTYPE_UNDO_GROUPED))
  {
    finished_unregistered().append({ot->idname, true});
  }
  return status;
}
/* The operator the window's event runs, by Python idname, or ''. */
EXPORT(wm_event_operator) const char *wm_event_operator()
{
  static char idname[OP_MAX_TYPENAME];
  idname[0] = '\0';
  if (!running_operators().is_empty()) {
    WM_operator_py_idname(idname, running_operators().first()->type->idname);
  }
  return idname;
}
static wmOperatorStatus page_invoke(bContext *C, wmOperator *op, const wmEvent *event)
{
  if (running_operators().is_empty() && !operator_allowed(op)) {
    return page_gated(C, op, event);
  }
  return allowed_call(op, [&]() { return operator_calls().lookup(op->type).invoke(C, op, event); });
}
static wmOperatorStatus page_exec(bContext *C, wmOperator *op)
{
  if (running_operators().is_empty() && !operator_allowed(op)) {
    return page_gated(C, op, CTX_wm_window(C)->runtime->eventstate);
  }
  return allowed_call(op, [&]() { return operator_calls().lookup(op->type).exec(C, op); });
}
/* A modal operator runs on only once allowed: what its modal step runs is its own too. */
static wmOperatorStatus page_modal(bContext *C, wmOperator *op, const wmEvent *event)
{
  return allowed_call(op, [&]() { return operator_calls().lookup(op->type).modal(C, op, event); });
}
static void operator_calls_wrap()
{
  for (wmOperatorType *ot : WM_operatortypes_registered_get()) {
    operator_calls().add_new(ot, {ot->invoke, ot->exec, ot->modal});
    if (ot->invoke) {
      ot->invoke = page_invoke;
    }
    else if (ot->exec) {
      ot->exec = page_exec;
    }
    if (ot->modal) {
      ot->modal = page_modal;
    }
  }
}
/* Those still registered: an event can unregister some (a script run again), and give others their addresses. */
static void operator_calls_unwrap()
{
  for (wmOperatorType *ot : WM_operatortypes_registered_get()) {
    const OperatorCalls calls = operator_calls().lookup_default(ot, {});
    if (ot->invoke == page_invoke) {
      ot->invoke = calls.invoke;
    }
    if (ot->exec == page_exec) {
      ot->exec = calls.exec;
    }
    if (ot->modal == page_modal) {
      ot->modal = calls.modal;
    }
  }
  operator_calls().clear();
}

/* The operators an event may run, by Python idname, one per line. */
EXPORT(wm_operators_allow) void wm_operators_allow(const char *idnames)
{
  allowed_operators().clear();
  const std::string lines = idnames;
  for (size_t start = 0, end; start < lines.size(); start = end + 1) {
    end = std::min(lines.find('\n', start), lines.size());
    char idname_bl[OP_MAX_TYPENAME];
    WM_operator_bl_idname(idname_bl, lines.substr(start, end - start).c_str());
    if (wmOperatorType *ot = WM_operatortype_find(idname_bl, true)) {
      allowed_operators().add(ot);
    }
  }
}

/* A press of the page's own keymaps used (an unhandled one): no click or drag of it follows, as when a handler of
 * Blender's uses a press. */
EXPORT(wm_event_press_handled) void wm_event_press_handled(bContext *C)
{
  wmWindow *win = static_cast<wmWindow *>(CTX_wm_manager(C)->windows.first);
  win->event_queue_check_click = false;
  win->event_queue_check_drag = false;
}

static bool modal_running(const wmWindow *win)
{
  for (const wmEventHandler &handler : win->runtime->modalhandlers) {
    if (handler.type == WM_HANDLER_TYPE_OP) {
      return true;
    }
  }
  return false;
}

/* What an event left to the page as JSON: the regions Blender tagged for redrawing ([area, regiontype] pairs, their
 * tags cleared as drawing clears them), whether an operator runs modally (the page then keeps the pointer), the
 * operators that finished (idname and whether a run is an undo step), the popup or menu an
 * operator opened, and the unhandled events. */
static const char *event_result(wmWindow *win, const Set<wmOperator *> &registered)
{
  static std::string json;
  json = "{\"redraw\":[";
  bool first = true;
  ED_screen_areas_iter (win, WM_window_get_active_screen(win), area) {
    for (ARegion &region : area->regionbase) {
      if (region.runtime->do_draw & (RGN_DRAW | RGN_DRAW_PARTIAL | RGN_DRAW_NO_REBUILD | RGN_DRAW_EDITOR_OVERLAYS)) {
        json += (first ? "[" : ",[") + std::to_string(uintptr_t(area)) + "," + std::to_string(region.regiontype) + "]";
        first = false;
        region.runtime->do_draw = 0;
      }
    }
  }
  json += "],\"modal\":" + std::string(modal_running(win) ? "true" : "false") + ",\"finished\":[";
  wmWindowManager *wm = static_cast<wmWindowManager *>(G_MAIN->wm.first);
  const auto finished = [&](const char *idname, bool undo) {
    json += std::string(json.back() == '[' ? "" : ",") + "{\"idname\":\"" + idname + "\",\"undo\":" + (undo ? "true" : "false") + "}";
  };
  for (wmOperator &op : wm->runtime->operators) {
    if (!registered.contains(&op)) {
      finished(op.type->idname, op.type->flag & (OPTYPE_UNDO | OPTYPE_UNDO_GROUPED));
    }
  }
  for (const auto &[idname, undo] : finished_unregistered()) {
    finished(idname.c_str(), undo);
  }
  json += "],\"popup\":" + operator_popup_json() + ",\"unhandled\":[" + unhandled_events + "]}";
  return json.c_str();
}

/* port-override: wm_window_timers_process (wm_window.cc) for the page's window, which has no GHOST loop to run it: the
 * window timers that are due become TIMER events in its queue (panel animations, tooltips, modal operators' timers),
 * notifier timers add their notifiers and job timers update their jobs, as Blender's do whatever their window. Autosave has
 * no timer here. */
static void wm_window_timers_process(wmWindowManager *wm)
{
  const double time = BLI_time_now_seconds();
  for (wmTimer &wt : wm->runtime->timers.items_mutable()) {
    if ((wt.flags & WM_TIMER_TAGGED_FOR_REMOVAL) || wt.sleep || wt.time_next >= time) {
      continue;
    }
    if (!ELEM(wt.event_type, TIMERNOTIFIER, TIMERJOBS) && BLI_findindex(&wm->windows, wt.win) == -1) {
      continue;
    }
    wt.time_delta = time - wt.time_last;
    wt.time_duration += wt.time_delta;
    wt.time_last = time;
    wt.time_next = wt.time_start;
    if (wt.time_step != 0.0f) {
      wt.time_next += wt.time_step * ceil(wt.time_duration / wt.time_step);
    }
    if (wt.event_type == TIMERNOTIFIER) {
      WM_main_add_notifier(POINTER_AS_UINT(wt.customdata), nullptr);
    }
    else if (wt.event_type == TIMERJOBS) {
      wm_jobs_timer(wm, &wt);
    }
    else if (wmWindow *win = wt.win; wt.event_type != TIMERAUTOSAVE) {
      wmEvent event;
      wm_event_init_from_window(win, &event);
      event.type = wt.event_type;
      event.val = KM_NOTHING;
      event.keymodifier = EVENT_NONE;
      event.flag = eWM_EventFlag(0);
      event.custom = EVT_DATA_TIMER;
      event.customdata = &wt;
      WM_event_add(win, &event);
    }
  }
  wm_window_timers_delete_removed(wm);
}

/* Blender's main loop once for the page's window, with what the page added to its queue: its due timers, its events
 * and notifiers handled (wm_event_do_handlers, wm_event_do_notifiers). Returns event_result's JSON. */
static bContext *handling_context = nullptr;
/* The context of the event the window handles, for the module's gizmo map (editor-context.cc), or null. */
bContext *wm_handling_context() { return handling_context; }
/* Whether the page's window is run (anim-api.cc's gestures are Blender's then). */
bool wm_window_handling() { return handling_context != nullptr; }

/* Whether the window's events are handled now, each at the head of its queue. */
static bool in_handlers = false;
/* The window's modal handlers as its last event left them. */
static Set<const wmEventHandler *> &settled_handlers()
{
  static Set<const wmEventHandler *> settled;
  return settled;
}
/* The modal handlers of the operators that ran in a dropped event, or that it added, and what a modal operator shows and
 * waits for, where none goes on (another's gesture is still its own). */
static void modal_drop(wmWindowManager *wm, wmWindow *win, const Vector<const wmOperator *> &running)
{
  for (wmEventHandler &handler : win->runtime->modalhandlers.items_mutable()) {
    if (handler.type != WM_HANDLER_TYPE_OP) {
      continue;
    }
    const wmEventHandler_Op &modal = reinterpret_cast<const wmEventHandler_Op &>(handler);
    if (running.contains(modal.op) || !(modal.is_fileselect || settled_handlers().contains(&handler))) {
      BLI_remlink(&win->runtime->modalhandlers, &handler);
    }
  }
  if (modal_running(win)) {
    return;
  }
  for (wmTimer &timer : wm->runtime->timers.items_mutable()) {
    if (timer.event_type == TIMER) {
      WM_event_timer_remove(wm, win, &timer);
    }
  }
  ED_screen_areas_iter (win, WM_window_get_active_screen(win), area) {
    ED_area_status_text(area, nullptr);
  }
  WM_gestures_remove(win);
  WM_cursor_grab_disable(win, nullptr);
  G.moving = 0;
}
/* After a trap in the window's work, or in an operator the page ran, which unwinds no C++: what it left behind is put
 * back as before the event, which is dropped, with the operator it ran, that operator's modal handler, timers and
 * header text, its popup and the gestures. What a dropped one had allocated stays, as it may be half made. Returns that
 * operator's Python idname, or ''. In an operator the page ran for an event the window still handles, only that one is
 * dropped. */
EXPORT(wm_event_drop) const char *wm_event_drop(bContext *C, bool of_page)
{
  operator_run_by_page = false;
  if (of_page && handling_context) {
    return "";
  }
  const char *idname = wm_event_operator();
  wmWindowManager *wm = CTX_wm_manager(C);
  wmWindow *win = static_cast<wmWindow *>(wm->windows.first);
  handling_context = nullptr;
  operator_calls_unwrap();
  finished_unregistered().clear();
  operator_popup_json();
  wm->op_undo_depth = 0;
  CTX_wm_window_set(C, win);
  CTX_store_set(C, nullptr);
  modal_drop(wm, win, std::exchange(running_operators(), {}));
  if (std::exchange(in_handlers, false)) {
    BLI_pophead(&win->runtime->event_queue);
  }
  if (const wmNotifier *note = std::exchange(wm->runtime->notifier_current, nullptr)) {
    wm->runtime->notifier_queue_set.remove(note);
    BLI_remlink(&wm->runtime->notifier_queue, const_cast<wmNotifier *>(note));
  }
  return idname;
}

/* The file calls of the module's threads, made by the page's thread (src/port/thread-files.js). */
extern "C" __attribute__((import_module("env"), import_name("serve_files"))) void serve_files();

static const char *wm_window_handle(bContext *C, FunctionRef<void(wmWindowManager *, wmWindow *)> add_events)
{
  serve_files();
  wmWindowManager *wm = CTX_wm_manager(C);
  wmWindow *win = static_cast<wmWindow *>(wm->windows.first);
  if (handling_context) {
    /* Asked by what an event runs, whose handling goes on with what this adds. */
    static std::string json;
    add_events(wm, win);
    json = std::string("{\"redraw\":[],\"modal\":") + (modal_running(win) ? "true" : "false") +
           ",\"finished\":[],\"popup\":null,\"unhandled\":[]}";
    return json.c_str();
  }
  bContext *outer = std::exchange(handling_context, C);
  BLI_SCOPED_DEFER([&]() { handling_context = outer; });
  /* Where the window last had the pointer: an operator the page ran since then left the place of its own event, in the
   * pixels of its own view's region (wm_event_set). */
  static int2 pointer;
  copy_v2_v2_int(win->runtime->eventstate->xy, pointer);
  const bool run_by_page = std::exchange(operator_run_by_page, false);
  Set<wmOperator *> registered;
  for (wmOperator &op : wm->runtime->operators) {
    registered.add(&op);
  }
  unhandled_handler_ensure(win);
  unhandled_events.clear();
  finished_unregistered().clear();
  wm_jobs_handle_finished(C);
  wm_window_timers_process(wm);
  add_events(wm, win);
  operator_calls_wrap();
  in_handlers = true;
  wm_event_do_handlers(C);
  in_handlers = false;
  wm_event_do_notifiers(C);
  pointer = int2(win->runtime->eventstate->xy);
  operator_calls_unwrap();
  operator_run_by_page = run_by_page;
  CTX_wm_window_set(C, win);
  settled_handlers().clear();
  for (const wmEventHandler &handler : win->runtime->modalhandlers) {
    settled_handlers().add(&handler);
  }
  return event_result(win, registered);
}

/* One input event of the page, added to the window's queue as GHOST adds it, and the window handled. */
EXPORT(wm_event)
const char *wm_event(bContext *C, int kind, const int *data, const char *code, const char *key, const char *text, double time)
{
  return wm_window_handle(C, [&](wmWindowManager *wm, wmWindow *win) {
    ghost_event_add(wm, win, kind, data, code, key, text, uint64_t(time));
  });
}

/* An operator invoked in an area's region as a gizmo invokes its operator on a left press (the navigation
 * gizmo's buttons and axes: view3d.zoom, view3d.move, view3d.rotate, view3d.view_axis), at the pointer's last place: a
 * modal one runs in the window until the button's release. `op` holds the operator's type and properties (newOperator).
 * Returns event_result's JSON. */
EXPORT(wm_area_operator_invoke) const char *wm_area_operator_invoke(bContext *C, ScrArea *area, int regiontype, wmOperator *op)
{
  return wm_window_handle(C, [&](wmWindowManager * /*wm*/, wmWindow *win) {
    ScrArea *area_prev = CTX_wm_area(C);
    ARegion *region_prev = CTX_wm_region(C);
    CTX_wm_area_set(C, area);
    CTX_wm_region_set(C, BKE_area_find_region_type(area, regiontype));
    wmEvent event = *win->runtime->eventstate;
    event.type = LEFTMOUSE;
    event.val = KM_PRESS;
    WM_operator_name_call_ptr(C, op->type, wm::OpCallContext::InvokeRegionWin, op->ptr, &event);
    CTX_wm_area_set(C, area_prev);
    CTX_wm_region_set(C, region_prev);
  });
}

/* The last operator run again with its properties as the redo panel set them, in the region it ran in, once the page has
 * undone it (ED_undo_operator_repeat_cb_evt, undo-api.cc). Returns event_result's JSON. */
EXPORT(wm_operator_repeat) const char *wm_operator_repeat(bContext *C, ScrArea *area)
{
  return wm_window_handle(C, [&](wmWindowManager * /*wm*/, wmWindow * /*win*/) {
    ScrArea *area_prev = CTX_wm_area(C);
    ARegion *region_prev = CTX_wm_region(C);
    ARegion *hud = BKE_area_find_region_type(area, RGN_TYPE_HUD);
    ARegion *region = hud ? ui::ED_area_type_hud_redo_region_find(area, hud) : nullptr;
    CTX_wm_area_set(C, area);
    CTX_wm_region_set(C, region ? region : BKE_area_find_region_active_win(area));
    wmOperator *op = WM_operator_last_redo(C);
    if (op && WM_operator_repeat_check(C, op) && WM_operator_poll(C, op->type)) {
      if (op->type->check) {
        op->type->check(C, op);
      }
      WM_operator_repeat(C, op);
    }
    CTX_wm_area_set(C, area_prev);
    CTX_wm_region_set(C, region_prev);
  });
}
/* The redo panels put away, as they go when the page undoes the operator they show. */
EXPORT(wm_operator_redo_clear) void wm_operator_redo_clear(bContext *C) { ui::ED_area_type_hud_clear(CTX_wm_manager(C), nullptr); }

/* The Essentials' files changed (the page read some in): their list and the one of all libraries are made anew where shown,
 * also one being read. */
EXPORT(wm_essentials_changed) void wm_essentials_changed(bContext *C)
{
  const AssetLibraryReference essentials = asset_system::essentials_library_reference();
  ed::asset::list::clear(&essentials, C);
  WM_event_add_notifier(C, NC_ASSET | ND_ASSET_LIST_READING, nullptr);
}
/* run(), which may end the window's jobs (a save does). An asset list whose reading that ends keeps what it had read as if
 * it were all, so it is read again. */
void asset_listing_kept(bContext *C, FunctionRef<void()> run)
{
  const auto listing = [&]() { return WM_jobs_has_running_type(CTX_wm_manager(C), WM_JOB_TYPE_ASSET_LIBRARY_GLOBAL_LISTING_LOAD); };
  const bool was_listing = listing();
  run();
  if (was_listing && !listing()) {
    wm_essentials_changed(C);
  }
}
void window_jobs_end(bContext *C)
{
  asset_listing_kept(C, [&]() { WM_jobs_kill_all(CTX_wm_manager(C)); });
}

/* The window handled with no input, for its timers and notifiers (each animation frame while it has some, wm_pending). */
EXPORT(wm_tick) const char *wm_tick(bContext *C)
{
  return wm_window_handle(C, [](wmWindowManager * /*wm*/, wmWindow * /*win*/) {});
}
/* Whether the window has work its main loop would do without input: notifiers queued (a file read's) or timers due. */
EXPORT(wm_pending) bool wm_pending(bContext *C)
{
  wmWindowManager *wm = CTX_wm_manager(C);
  if (!BLI_listbase_is_empty(&wm->runtime->notifier_queue)) {
    return true;
  }
  /* Events added outside the page's input (a file dialog's choice, fileselect.cc). */
  for (const wmWindow &win : wm->windows) {
    if (!BLI_listbase_is_empty(&win.runtime->event_queue)) {
      return true;
    }
  }
  for (const wmTimer &wt : wm->runtime->timers) {
    if (!wt.sleep && !(wt.flags & WM_TIMER_TAGGED_FOR_REMOVAL) && wt.event_type != TIMERAUTOSAVE &&
        (wt.event_type == TIMERJOBS || BLI_findindex(&wm->windows, wt.win) != -1))
    {
      return true;
    }
  }
  return false;
}
/* Whether a window-manager job runs: where the page or a test needs a job's result, it handles the window until this
 * ends, as Blender's code tests WM_jobs_test. */
EXPORT(wm_jobs_running) bool wm_jobs_running(bContext *C)
{
  return WM_jobs_has_running(CTX_wm_manager(C));
}
/* Whether a thread pool's work is a window-manager job, which runs on a thread of its own (platform.cc). */
extern "C" bool is_wm_job(const void *callerdata)
{
  for (const wmWindowManager &wm : G_MAIN->wm) {
    if (BLI_findindex(&wm.runtime->jobs, callerdata) != -1) {
      return true;
    }
  }
  return false;
}

/* port-override: as wm_window.cc's, but for a context without a window manager (an operator run on its own, as Edit
 * Mode's are), whose timers nothing would run. */
wmTimer *WM_event_timer_add(wmWindowManager *wm, wmWindow *win, const wmEventType event_type, const double time_step)
{
  if (!wm) {
    return nullptr;
  }
  wmTimer *wt = MEM_new_zeroed<wmTimer>("window timer");
  wt->event_type = event_type;
  wt->time_last = BLI_time_now_seconds();
  wt->time_next = wt->time_last + time_step;
  wt->time_start = wt->time_last;
  wt->time_step = time_step;
  wt->win = win;
  BLI_addtail(&wm->runtime->timers, wt);
  return wt;
}
void WM_event_timer_remove(wmWindowManager *wm, wmWindow * /*win*/, wmTimer *timer)
{
  if (!wm || BLI_findindex(&wm->runtime->timers, timer) == -1) {
    return;
  }
  timer->flags |= WM_TIMER_TAGGED_FOR_REMOVAL;
  if (wm->runtime->reports.reporttimer == timer) {
    wm->runtime->reports.reporttimer = nullptr;
  }
  for (wmWindow &win : wm->windows) {
    for (wmEvent &event : win.runtime->event_queue) {
      if (event.customdata == timer) {
        event.customdata = nullptr;
        event.type = EVENT_NONE;
      }
    }
  }
  WM_event_timer_free_data(timer);
}

/* Puts the context in an area's region (regiontype), as the window manager does before running a region's handlers;
 * a null area clears both. A script's temp_override that ended took the screen away, as the window's is none of Main's
 * (bpy_rna_context_temp_override_exit): the window gives it back. */
EXPORT(wm_area_context_set) void wm_area_context_set(bContext *C, ScrArea *area, int regiontype)
{
  if (area && !CTX_wm_screen(C)) {
    CTX_wm_window_set(C, static_cast<wmWindow *>(CTX_wm_manager(C)->windows.first));
  }
  CTX_wm_area_set(C, area);
  CTX_wm_region_set(C, area ? BKE_area_find_region_type(area, regiontype) : nullptr);
}
/* The context's area and region, to give back after a nested one (anim-area.js inContext). */
EXPORT(wm_context_area) ScrArea *wm_context_area(bContext *C) { return CTX_wm_area(C); }
EXPORT(wm_context_region) ARegion *wm_context_region(bContext *C) { return CTX_wm_region(C); }
EXPORT(wm_context_restore) void wm_context_restore(bContext *C, ScrArea *area, ARegion *region)
{
  CTX_wm_area_set(C, area);
  CTX_wm_region_set(C, region);
}

/* An area's region type: the width it prefers in pixels of the interface at 1x (ARegionType.prefsizex), and whether it
 * lies over the main region (ED_region_is_overlap). */
EXPORT(wm_region_prefsizex) int wm_region_prefsizex(ScrArea *area, int regiontype)
{
  const ARegion *region = BKE_area_find_region_type(area, regiontype);
  return !region ? 0 : region->sizex > 1 ? region->sizex : region->runtime->type ? region->runtime->type->prefsizex : 0;
}
EXPORT(wm_region_is_overlap) bool wm_region_is_overlap(ScrArea *area, int regiontype) { return ED_region_is_overlap(area->spacetype, regiontype); }

/* A region of an area laid out and drawn by its type's callbacks, then what operators draw over it in its pixels, as
 * ED_region_do_draw draws it (or by its overlay's, draw_overlay), with the area and region the context's as wm_draw.cc
 * draws them, recorded by region-draw.cc: returns the recording's JSON. */
EXPORT(wm_region_draw) const char *wm_region_draw(bContext *C, ScrArea *area, int regiontype, bool overlay)
{
  ARegion *region = BKE_area_find_region_type(area, regiontype);
  ScrArea *area_prev = CTX_wm_area(C);
  ARegion *region_prev = CTX_wm_region(C);
  CTX_wm_area_set(C, area);
  CTX_wm_region_set(C, region);
  /* The page draws a region when it needs to, whatever Blender tagged, so its tree (the Outliner's) is built each time. */
  region->runtime->do_draw &= ~RGN_DRAW_NO_REBUILD;
  region_draw_begin(region->winx, region->winy);
  ui::theme::theme_set(area->spacetype, regiontype);
  if (!overlay && region->runtime->type->layout) {
    region->runtime->type->layout(C, region);
  }
  (overlay ? region->runtime->type->draw_overlay : region->runtime->type->draw)(C, region);
  if (!overlay) {
    ED_region_pixelspace(region);
    ED_region_draw_cb_draw(C, region, REGION_DRAW_POST_PIXEL);
  }
  CTX_wm_area_set(C, area_prev);
  CTX_wm_region_set(C, region_prev);
  return region_draw_end();
}

/* port-override: kept here, as a Main of the page's may have no window manager. */
static Vector<std::unique_ptr<wmPaintCursor>> &paint_cursors()
{
  static Vector<std::unique_ptr<wmPaintCursor>> list;
  return list;
}
wmPaintCursor *WM_paint_cursor_activate(short space_type, short region_type, bool (*poll)(bContext *), wmPaintCursorDraw draw, void *customdata)
{
  paint_cursors().append(std::make_unique<wmPaintCursor>(wmPaintCursor{nullptr, nullptr, customdata, poll, draw, space_type, region_type}));
  return paint_cursors().last().get();
}
bool WM_paint_cursor_end(wmPaintCursor *handle)
{
  return paint_cursors().remove_if([&](const std::unique_ptr<wmPaintCursor> &cursor) { return cursor.get() == handle; }) > 0;
}

/* blender-port: wm_draw.cc wm_paintcursor_draw, of the active brush's cursor alone (ED_paint_cursor_start), at a page
 * pixel over an area's main region: recorded in the region's pixels, or an empty string where there is none. The
 * transform's cursor and the other operators' are the page's. */
EXPORT(wm_brush_cursor) const char *wm_brush_cursor(bContext *C, ScrArea *area, int x, int y)
{
  ARegion *region = BKE_area_find_region_type(area, RGN_TYPE_WINDOW);
  ScrArea *area_prev = CTX_wm_area(C);
  ARegion *region_prev = CTX_wm_region(C);
  CTX_wm_area_set(C, area);
  CTX_wm_region_set(C, region);
  const Paint *paint = BKE_paint_get_active_from_context(C);
  const wmPaintCursor *cursor = paint && paint->runtime ? static_cast<wmPaintCursor *>(paint->runtime->paint_cursor) : nullptr;
  const char *json = "";
  if (cursor && region->winx > 0 && (!cursor->poll || cursor->poll(C))) {
    const rcti &rect = region->winrct;
    region_draw_begin(region->winx, region->winy);
    wmOrtho2(rect.xmin, rect.xmin + region->winx, rect.ymin, rect.ymin + region->winy);
    ui::theme::theme_set(area->spacetype, region->regiontype);
    cursor->draw(C, int2(x, CTX_wm_window(C)->sizey - 1 - y), float2(0.0f), cursor->customdata);
    json = region_draw_end();
  }
  CTX_wm_area_set(C, area_prev);
  CTX_wm_region_set(C, region_prev);
  return json;
}

/* port-override: the window's pixels are the page's, so a color picked outside an image, node or clip editor (which
 * Blender reads from the image) is what the page shows there: its display color, by page pixel. */
IMPORT(wm_page_color) void wm_page_color(int x, int y, float *color);
bool WM_window_pixels_read_sample(bContext * /*C*/, wmWindow *win, const int pos[2], float r_col[3])
{
  wm_page_color(pos[0], win->sizey - 1 - pos[1], r_col);
  return true;
}

/* port-override: the page has one window, so an editor Blender opens in a temporary window of its own (the Drivers
 * Editor, the Info log, the Outliner's unused data) the page opens beside the others: its area is the context's, as
 * Blender leaves it. Null where the page has none of that space to open. */
IMPORT(wm_page_editor) ScrArea *wm_page_editor(int space_type);
wmWindow *WM_window_open_temp(bContext *C, const char * /*title*/, int space_type, bool /*dialog*/)
{
  ScrArea *area = wm_page_editor(space_type);
  if (!area) {
    return nullptr;
  }
  CTX_wm_area_set(C, area);
  CTX_wm_region_set(C, BKE_area_find_region_type(area, RGN_TYPE_WINDOW));
  return CTX_wm_window(C);
}

}  // namespace blender
