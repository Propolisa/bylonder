/* Cycles' Rendered shading of the app's 3D Views (src/render/cycles-view.js), in the side module cycles.wasm: for each
 * view an interactive session of the scene, run as Blender's viewport runs one (intern/cycles/blender/addon/engine.py
 * view_update and view_draw), seen through the 3D View the editor gives Main (main_view_set). */
#include <algorithm>
#include <string>
#include <vector>

#include "BKE_context.hh"
#include "DEG_depsgraph_query.hh"
#include "DNA_screen_types.h"
#include "RE_engine.h"
#include "RNA_access.hh"

#include "blender/session.h"
#include "blender/sync.h"
#include "cycles-display.hh"
#include "session/session.h"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

CCL_NAMESPACE_BEGIN
extern thread_local bool device_webgpu_withheld, device_webgpu_view; /* cycles-webgpu.cc */
CCL_NAMESPACE_END

using namespace ccl;

/* main-api.cc: what hears of each evaluation of Main before the depsgraph clears its flags. */
void main_evaluated_listener_set(void (*listener)(blender::Depsgraph *depsgraph));

namespace {

struct View {
  blender::RenderEngine *engine;
  /* On the CPU, whatever device the scene asks for: the GPU could not render it. */
  bool on_cpu;
  bool paused = false;
  unique_ptr<BlenderSession> session;
  std::vector<half4> pixels;
  std::string status, error;
  /* What the page reads (src/render/cycles-view.js). */
  struct {
    const half4 *pixels = nullptr;
    int width = 0, height = 0, generation = 0;
    const char *status = nullptr, *error = nullptr;
  } state;
};

std::vector<View *> views;

/* The devices a view's session may take, and that they are a view's, while this lives. */
struct ViewDevices {
  explicit ViewDevices(const View &view)
  {
    device_webgpu_withheld = view.on_cpu;
    device_webgpu_view = true;
  }
  ~ViewDevices()
  {
    device_webgpu_withheld = device_webgpu_view = false;
  }
};

/* The session follows the scene, whose Main an undo may have replaced (engine.py reset and sync). */
void follow(View &view, blender::Depsgraph &depsgraph)
{
  const ViewDevices devices(view);
  view.session->reset_session(*DEG_get_bmain(&depsgraph), depsgraph);
  view.session->synchronize(depsgraph);
  view.paused = BlenderSync::get_session_pause(*view.session->b_scene, false);
}

/* As ED_render_scene_update has every Rendered view's engine follow the scene (view_update). */
void evaluated(blender::Depsgraph *depsgraph)
{
  for (View *view : views) {
    follow(*view, *depsgraph);
  }
}

/* A view turned to Rendered renders, also where the last one was paused (addon/__init__.py view_update). */
void unpause(blender::Scene &scene)
{
  using namespace blender;
  PointerRNA ptr = RNA_id_pointer_create(&scene.id), cycles = RNA_pointer_get(&ptr, "cycles");
  RNA_boolean_set(&cycles, "preview_pause", false);
}

}  // namespace

/* A session of the scene in C's 3D View, `width` by `height` pixels. */
EXPORT(cycles_view_start) View *cycles_view_start(blender::bContext *C, const int width, const int height, const bool on_cpu)
{
  using namespace blender;
  Main *bmain = CTX_data_main(C);
  Depsgraph *depsgraph = CTX_data_ensure_evaluated_depsgraph(C);
  unpause(*CTX_data_scene(C));
  unpause(*DEG_get_evaluated_scene(depsgraph));
  View *view = new View{.engine = RE_engine_create(RE_engines_find("CYCLES")), .on_cpu = on_cpu};
  const ViewDevices devices(*view);
  view->session = make_unique<BlenderSession>(
      *view->engine, U, *bmain, CTX_wm_screen(C), CTX_wm_view3d(C), CTX_wm_region_view3d(C), width, height);
  follow(*view, *depsgraph);
  views.push_back(view);
  main_evaluated_listener_set(evaluated);
  return view;
}

/* The view drawn: its session follows C's 3D View (its camera and size) and what Main's evaluations left to follow, and
 * its latest image and state are read. */
EXPORT(cycles_view_draw) const void *cycles_view_draw(View *view, blender::bContext *C, const int width, const int height)
{
  blender::Depsgraph *depsgraph = blender::CTX_data_ensure_evaluated_depsgraph(C);
  if (view->engine->flag & blender::RE_ENGINE_DO_UPDATE) {
    view->engine->flag &= ~blender::RE_ENGINE_DO_UPDATE;
    follow(*view, *depsgraph);
  }
  view->engine->flag &= ~blender::RE_ENGINE_DO_DRAW;
  view->session->view_draw(width, height);
  {
    DisplayFrame &frame = view_frame(view->engine);
    const std::lock_guard lock(frame.mutex);
    if (view->state.generation != frame.generation) {
      view->pixels = frame.pixels;
      view->state = {view->pixels.data(), frame.width, frame.height, frame.generation};
    }
  }
  const Progress &progress = view->session->session->progress;
  std::string substatus;
  progress.get_status(view->status, substatus);
  view->error = progress.get_error() ? progress.get_error_message() : "";
  view->state.status = view->status.c_str();
  view->state.error = view->error.c_str();
  return &view->state;
}

/* Whether Cycles asked for the view to be drawn again: a new image, or a change it could not take while it was busy. One
 * it takes once it is no longer paused comes with an evaluation. */
EXPORT(cycles_view_pending) bool cycles_view_pending(const View *view)
{
  return view->engine->flag & (blender::RE_ENGINE_DO_DRAW | (view->paused ? 0 : blender::RE_ENGINE_DO_UPDATE));
}

EXPORT(cycles_view_stop) void cycles_view_stop(View *view)
{
  views.erase(std::find(views.begin(), views.end(), view));
  view->session.reset();
  view_frame_free(view->engine);
  blender::RE_engine_free(view->engine);
  delete view;
}
