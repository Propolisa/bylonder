/* What the library asks Cycles' seam (wasm/cycles-osl.cc). */
#pragma once
#include <OpenImageIO/color.h>

namespace ccl {
/* Whether the render whose shaders run is cancelled. */
bool osl_cancelled();
/* From one color space of Blender's configuration to another, or nothing where it has not both. */
OIIO::ColorProcessorHandle osl_color_processor(const char *from, const char *to);
}  // namespace ccl
