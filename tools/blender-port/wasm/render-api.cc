/* F12 with an engine Blender renders in the module (Cycles, src/editors/render/cycles-source.js): Blender's own render
 * job, its progress, and its result's size and pixels through the scene's view transform, as Blender's render window
 * shows them. And Blender's preview scene, which the page draws material, world and light previews from. */

#include "BKE_callbacks.hh"
#include "BKE_context.hh"
#include "BKE_global.hh"
#include "BKE_layer.hh"
#include "BKE_main.hh"
#include "BKE_object.hh"
#include "BKE_scene.hh"
#include "BLI_listbase_iterator.hh"
#include "BLO_readfile.hh"
#include "DEG_depsgraph.hh"
#include "DEG_depsgraph_build.hh"
#include "DEG_depsgraph_query.hh"
#include "DNA_object_types.h"
#include "MEM_guardedalloc.h"
#include "extraction.hh"
#include "DNA_scene_types.h"
#include "IMB_colormanagement.hh"
#include "RE_pipeline.h"
#include "RNA_types.hh"
#include "WM_api.hh"

#include <cstdint>
#include <mutex>
#include <string>

using namespace blender;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

/* What the render says of itself, as Blender's render_stats handlers hear it ("Mem: 12M | Sample 3/8 | Denoising"). */
static struct RenderStatus {
  std::mutex mutex;
  std::string text;
  bCallbackFuncStore handler = {};

  RenderStatus()
  {
    handler.func = [](Main * /*bmain*/, PointerRNA **pointers, int /*pointers_num*/, void *status) {
      static_cast<RenderStatus *>(status)->set(static_cast<const PrimitiveStringRNA *>(pointers[0]->data)->value);
    };
    handler.arg = this;
    BKE_callback_add(&handler, BKE_CB_EVT_RENDER_STATS);
  }
  void set(const char *value)
  {
    const std::lock_guard lock(mutex);
    text = value ? value : "";
  }
} render_status;

#define RENDER_VIEW_OPEN _ZN7blender16render_view_openEPNS_8bContextEiiPNS_10ReportListE
#define WRAP_(prefix, name) prefix##name
#define WRAP(prefix, name) WRAP_(prefix, name)
/* port-override: the page shows a render in its own Render Result window (editors/render/host.js), so F12 opens no
 * Image Editor area or window, as with the Preferences' Render In set to Keep User Interface. The job starts next. */
extern "C" ScrArea *WRAP(__wrap_, RENDER_VIEW_OPEN)(bContext * /*C*/, int /*mx*/, int /*my*/, ReportList * /*reports*/)
{
  render_status.set("");
  return nullptr;
}

/* Whether the scene's render job runs (render.render's invoke started it), how far it is (0 to 1), and its status. */
EXPORT(render_job_running) bool render_job_running(const bContext *C, const Scene *scene)
{
  return WM_jobs_test(CTX_wm_manager(C), scene, WM_JOB_TYPE_RENDER);
}
EXPORT(render_job_status) const char *render_job_status()
{
  static std::string text;
  const std::lock_guard lock(render_status.mutex);
  text = render_status.text;
  return text.c_str();
}
EXPORT(render_job_progress) float render_job_progress(const bContext *C, const Scene *scene)
{
  return WM_jobs_progress(CTX_wm_manager(C), scene);
}
/* Stops it, as Esc does in Blender's render window. */
EXPORT(render_job_stop) void render_job_stop(const bContext *C, const Scene *scene)
{
  /* As Blender's Escape does, for what is no part of the job's own loop. */
  G.is_break = true;
  WM_jobs_stop_type(CTX_wm_manager(C), scene, WM_JOB_TYPE_RENDER);
}

/* The width and height of the scene's last render result, in `r_size`; false when it has none. */
EXPORT(render_result_size) bool render_result_size(const Scene *scene, int *r_size)
{
  Render *re = RE_GetSceneRender(scene);
  if (!re) {
    return false;
  }
  RenderResult result;
  RE_AcquireResultImage(re, &result, 0);
  r_size[0] = result.rectx;
  r_size[1] = result.recty;
  RE_ReleaseResultImage(re);
  return r_size[0] > 0 && r_size[1] > 0;
}

/* Its pixels as 8-bit RGBA in display space, bottom row first, into `dst` (width * height * 4 bytes). */
EXPORT(render_result_pixels) void render_result_pixels(const Scene *scene, uint8_t *dst)
{
  RE_ResultGet32(RE_GetSceneRender(scene), dst);
}

/* Linear RGBA floats of a render in progress (Cycles' display updates, wasm/cycles-display.cc) as 8-bit RGBA through
 * the scene's view transform, as its render result is (render_result_rect_get_pixels). */
EXPORT(render_display_pixels)
void render_display_pixels(const Scene *scene, const float *linear, int width, int height, uint8_t *dst)
{
  IMB_colormanagement_scene_linear_to_display_buffer(
      dst, linear, width, height, &scene->view_settings, &scene->display_settings);
}

/* Blender's preview scene (preview.blend, which a headless build does not embed) from the datafile's bytes the page
 * gives, read into G.pr_main as render_preview.cc's load_main_from_memory reads it; editors/render/preview-scene.js
 * draws previews from it. */
EXPORT(preview_main_read) Main *preview_main_read(const void *blend, int size)
{
  if (!G.pr_main) {
    const int fileflags = G.fileflags;
    G.fileflags |= G_FILE_NO_UI;
    if (BlendFileData *bfd = BLO_read_from_memory(blend, size, BLO_READ_SKIP_NONE, nullptr)) {
      G.pr_main = bfd->main;
      MEM_delete(bfd);
    }
    G.fileflags = fileflags;
  }
  return G.pr_main;
}

/* The preview scene's IDs of a type (ID_Type), written to r_ids when given, as main_ids lists Main's. */
EXPORT(preview_main_ids) int preview_main_ids(int type, ID **r_ids)
{
  int count = 0;
  if (G.pr_main) {
    for (ID &id : *which_libbase(G.pr_main, short(type))) {
      if (r_ids) {
        r_ids[count] = &id;
      }
      count++;
    }
  }
  return count;
}

/* The preview scene evaluated for rendering, as its render evaluates it (every collection, its render settings: the
 * sphere's and cube's subdivision), once; a preview scene object's evaluated copy, or null where it has none. */
static const Object *preview_evaluated(Object *ob)
{
  static Depsgraph *depsgraph = nullptr;
  if (!depsgraph) {
    Scene *scene = static_cast<Scene *>(G.pr_main->scenes.first);
    depsgraph = DEG_graph_new(G.pr_main, scene, BKE_view_layer_default_view(scene), DAG_EVAL_RENDER);
    DEG_graph_build_from_view_layer(depsgraph);
    BKE_scene_graph_update_tagged(depsgraph, G.pr_main);
  }
  const Object *evaluated = DEG_get_evaluated(depsgraph, ob);
  return evaluated != ob ? evaluated : nullptr;
}

/* A preview scene object's mesh with its modifiers, read through the header until the next call; null without one. */
EXPORT(preview_object_mesh) const ExtractionHeader *preview_object_mesh(Object *ob)
{
  static ExtractionHeader header;
  const Object *evaluated = preview_evaluated(ob);
  const Mesh *mesh = evaluated && evaluated->type == OB_MESH ? BKE_object_get_evaluated_mesh(evaluated) : nullptr;
  if (!mesh) {
    return nullptr;
  }
  mesh_extraction(*mesh, header);
  return &header;
}

/* A preview scene object's world matrix as evaluated (4x4, column-major); null where it is not evaluated. */
EXPORT(preview_object_matrix) const float *preview_object_matrix(Object *ob)
{
  const Object *evaluated = preview_evaluated(ob);
  return evaluated ? &evaluated->object_to_world().ptr()[0][0] : nullptr;
}
