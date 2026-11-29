/* Cycles' Rendered shading of the app's 3D View (src/render/cycles-gpu-view.js), in the side module cycles.wasm: an
 * interactive session of the scene as Blender's viewport runs one (the add-on's view_update and view_draw), seen through
 * the 3D View the editor gives Main (main_view_set), drawn into an image in memory the page uploads: Cycles' display
 * pass in half floats, rows bottom first. */
#include "BKE_context.hh"
#include "DNA_screen_types.h"
#include "RE_engine.h"

#include "blender/session.h"
#include "session/display_driver.h"
#include "session/session.h"
#include "util/thread.h"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

CCL_NAMESPACE_BEGIN

namespace {

/* The display Cycles updates from its render thread; the page takes a copy of it between updates. */
class MemoryDisplay : public DisplayDriver {
 public:
  struct Image {
    const half4 *pixels = nullptr;
    int width = 0, height = 0, version = 0;
  };

  void next_tile_begin() override {}

  bool update_begin(const Params & /*params*/, const int width, const int height) override
  {
    mutex_.lock();
    back_.resize(size_t(width) * size_t(height));
    width_ = width;
    height_ = height;
    return true;
  }

  void update_end() override
  {
    version_++;
    mutex_.unlock();
  }

  half4 *map_texture_buffer() override
  {
    return back_.data();
  }

  void unmap_texture_buffer() override {}

  void zero() override
  {
    const thread_scoped_lock lock(mutex_);
    std::fill(back_.begin(), back_.end(), half4());
    version_++;
  }

  void draw(const Params & /*params*/) override {}

  /* The latest image, copied if Cycles changed it since the last take. */
  const Image &take()
  {
    const thread_scoped_lock lock(mutex_);
    if (image_.version != version_) {
      front_ = back_;
      image_ = {front_.data(), width_, height_, version_};
    }
    return image_;
  }

 private:
  thread_mutex mutex_;
  vector<half4> back_, front_;
  int width_ = 0, height_ = 0, version_ = 0;
  Image image_;
};

struct View {
  blender::RenderEngine *engine;
  unique_ptr<BlenderSession> session;
  MemoryDisplay *display;
};

}  // namespace

CCL_NAMESPACE_END

using namespace ccl;

/* A session of the scene in C's 3D View, as view_update first creates one (engine.create, reset, sync). */
EXPORT(cycles_view_start) View *cycles_view_start(blender::bContext *C)
{
  blender::ARegion *region = blender::CTX_wm_region(C);
  blender::Main *bmain = blender::CTX_data_main(C);
  blender::Depsgraph *depsgraph = blender::CTX_data_ensure_evaluated_depsgraph(C);
  View *view = new View{blender::RE_engine_create(blender::RE_engines_find("CYCLES"))};
  view->session = make_unique<BlenderSession>(*view->engine,
                                              blender::U,
                                              *bmain,
                                              blender::CTX_wm_screen(C),
                                              blender::CTX_wm_view3d(C),
                                              blender::CTX_wm_region_view3d(C),
                                              region->winx,
                                              region->winy);
  view->session->reset_session(*bmain, *depsgraph);
  unique_ptr<MemoryDisplay> display = make_unique<MemoryDisplay>();
  view->display = display.get();
  view->session->session->set_display_driver(std::move(display));
  view->session->synchronize(*depsgraph);
  return view;
}

/* The view after the scene or the 3D View changed (sync, then view_draw, which follows the camera and size), and its
 * latest image: { pixels, width, height, version }. Synchronized again when Cycles asks for an update, as Blender's draw
 * manager calls view_update again (RE_ENGINE_DO_UPDATE). */
EXPORT(cycles_view_update) const void *cycles_view_update(View *view, blender::bContext *C, const bool scene_changed)
{
  if (scene_changed || (view->engine->flag & blender::RE_ENGINE_DO_UPDATE)) {
    view->engine->flag &= ~blender::RE_ENGINE_DO_UPDATE;
    view->session->synchronize(*blender::CTX_data_ensure_evaluated_depsgraph(C));
  }
  const blender::ARegion *region = blender::CTX_wm_region(C);
  view->session->view_draw(region->winx, region->winy);
  return &view->display->take();
}

EXPORT(cycles_view_stop) void cycles_view_stop(View *view)
{
  view->session.reset();
  blender::RE_engine_free(view->engine);
  delete view;
}
