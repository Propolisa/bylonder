/* The images Cycles' renders in progress show (cycles-display.cc). */
#pragma once

#include <mutex>
#include <vector>

#include "util/half.h"

namespace blender {
struct RenderEngine;
}

CCL_NAMESPACE_BEGIN

/* The last display update, full size, scene linear, bottom row first; `generation` counts the updates. */
struct DisplayFrame {
  std::mutex mutex;
  int width = 0, height = 0, generation = 0;
  std::vector<half4> pixels;
};

/* The frame of the 3D View an engine renders, made with its first use on the page's thread, before the session runs. */
DisplayFrame &view_frame(const blender::RenderEngine *engine);
void view_frame_free(const blender::RenderEngine *engine);

CCL_NAMESPACE_END
