/* port-override: Cycles' display driver (intern/cycles/blender/display_driver.cpp, which draws with Blender's GPU module
 * into the Image Editor and the 3D View) on the CPU. Each display update Cycles makes while it renders lands in a frame of
 * linear RGBA half floats that the page reads and draws: F12's (cycles_display_frame) through the scene's view transform
 * (render_display_pixels in render-api.cc), a 3D View's (cycles-view.cc) as a texture, so both refine as desktop
 * Blender's do. */
#include <algorithm>
#include <map>

#include "DNA_view3d_types.h"

#include "blender/display_driver.h"
#include "cycles-display.hh"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

CCL_NAMESPACE_BEGIN

struct BlenderDisplayDriver::Tiles {
  Params params;
  int width = 0, height = 0;
  std::vector<half4> texture;
  DisplayFrame &frame;
};

static DisplayFrame render_frame;
static std::map<const blender::RenderEngine *, DisplayFrame> view_frames;

DisplayFrame &view_frame(const blender::RenderEngine *engine)
{
  return view_frames[engine];
}
void view_frame_free(const blender::RenderEngine *engine)
{
  view_frames.erase(engine);
}

BlenderDisplayDriver::BlenderDisplayDriver(blender::RenderEngine &b_engine,
                                           blender::Scene & /*b_scene*/,
                                           blender::RegionView3D *b_rv3d,
                                           const bool background)
    : b_engine_(b_engine), b_rv3d_(b_rv3d), background_(background),
      tiles_(new Tiles{.frame = b_rv3d ? view_frame(&b_engine) : render_frame})
{
}

BlenderDisplayDriver::~BlenderDisplayDriver() = default;

void BlenderDisplayDriver::graphics_interop_activate() {}
void BlenderDisplayDriver::graphics_interop_deactivate() {}
void BlenderDisplayDriver::set_zoom(const float zoom_x, const float zoom_y)
{
  zoom_ = make_float2(zoom_x, zoom_y);
}
void BlenderDisplayDriver::next_tile_begin() {}
void BlenderDisplayDriver::draw(const Params & /*params*/) {}
void BlenderDisplayDriver::flush() {}
GraphicsInteropDevice BlenderDisplayDriver::graphics_interop_get_device()
{
  return GraphicsInteropDevice();
}
void BlenderDisplayDriver::graphics_interop_update_buffer() {}

void BlenderDisplayDriver::zero()
{
  DisplayFrame &frame = tiles_->frame;
  const std::lock_guard lock(frame.mutex);
  std::fill(frame.pixels.begin(), frame.pixels.end(), half4());
  frame.generation++;
}

bool BlenderDisplayDriver::update_begin(const Params &params, const int texture_width, const int texture_height)
{
  Tiles &tile = *tiles_;
  tile.params = params;
  tile.width = texture_width;
  tile.height = texture_height;
  tile.texture.resize(size_t(texture_width) * texture_height);
  return true;
}

half4 *BlenderDisplayDriver::map_texture_buffer()
{
  return tiles_->texture.data();
}
void BlenderDisplayDriver::unmap_texture_buffer() {}

/* The tile's texture into the full frame, at its place, nearest where Cycles renders it at a lower resolution. */
void BlenderDisplayDriver::update_end()
{
  const Tiles &tile = *tiles_;
  const Params &params = tile.params;
  DisplayFrame &frame = tile.frame;
  const std::lock_guard lock(frame.mutex);
  if (frame.width != params.full_size.x || frame.height != params.full_size.y) {
    frame.width = params.full_size.x;
    frame.height = params.full_size.y;
    frame.pixels.assign(size_t(frame.width) * frame.height, half4());
  }
  for (int y = 0; y < params.size.y; y++) {
    const int fy = params.full_offset.y + y;
    if (fy < 0 || fy >= frame.height) {
      continue;
    }
    const half4 *row = tile.texture.data() + size_t(y * tile.height / params.size.y) * tile.width;
    half4 *out = frame.pixels.data() + size_t(fy) * frame.width;
    for (int x = 0; x < params.size.x; x++) {
      const int fx = params.full_offset.x + x;
      if (fx >= 0 && fx < frame.width) {
        out[fx] = row[x * tile.width / params.size.x];
      }
    }
  }
  frame.generation++;
}

CCL_NAMESPACE_END

/* F12's last display update into `dst` (size[0] * size[1] linear RGBA floats, bottom row first) when it has that size
 * and is newer than generation `seen`; its generation then, else `seen`. Without `dst`, its generation. `size` is set
 * to the update's. */
EXPORT(cycles_display_frame) int cycles_display_frame(int seen, int *size, float *dst)
{
  ccl::DisplayFrame &frame = ccl::render_frame;
  const std::lock_guard lock(frame.mutex);
  const bool fits = size[0] == frame.width && size[1] == frame.height;
  size[0] = frame.width;
  size[1] = frame.height;
  if (!dst) {
    return frame.generation;
  }
  if (!fits || frame.generation == seen) {
    return seen;
  }
  std::transform(frame.pixels.begin(), frame.pixels.end(), reinterpret_cast<ccl::float4 *>(dst), ccl::half4_to_float4_image);
  return frame.generation;
}
