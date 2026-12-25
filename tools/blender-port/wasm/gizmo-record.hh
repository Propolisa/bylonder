/* The drawing of 3D gizmos, whose vertices region-draw.cc projects to the view's pixels: recorded, or tested against the
 * pointer (view3d-gizmos.cc). */
#pragma once

#include "BLI_map.hh"
#include "BLI_math_vector_types.hh"

#include <string>

namespace blender {

struct RegionView3D;

void gizmo_draw_begin(const RegionView3D &rv3d, int winx, int winy);
/* What was drawn since, as a region's recording lists it (region_draw_end's `draw`). */
std::string gizmo_draw_end();

void gizmo_pick_begin(const RegionView3D &rv3d, int winx, int winy, const float2 &center, float radius);
/* The select ids (GPU_select_load_id) of what was drawn within the circle since, each with its nearest distance from the
 * view. */
Map<int, float> gizmo_pick_end();

}  // namespace blender
