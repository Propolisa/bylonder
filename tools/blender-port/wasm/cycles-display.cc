/* port-override: Cycles' display driver for F12 (intern/cycles/blender/display_driver.cpp, which draws with Blender's
 * GPU module into the Image Editor) on the CPU. Each display update Cycles makes while it renders lands in a frame of
 * linear RGBA floats that the page reads (cycles_display_frame) and draws through the scene's view transform
 * (render_display_pixels in render-api.cc), so Render Image refines as desktop Blender's does. */
#include <algorithm>
#include <cstring>
#include <mutex>
#include <vector>

#include "DNA_view3d_types.h"

#include "blender/display_driver.h"
#include "util/half.h"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

CCL_NAMESPACE_BEGIN

struct BlenderDisplayDriver::Tiles {
  Params params;
  int width = 0, height = 0;
  std::vector<half4> texture;
};

/* The last update, full size, for the page; `generation` counts the updates. */
static struct {
  std::mutex mutex;
  int width = 0, height = 0, generation = 0;
  std::vector<float4> pixels;
} frame;

BlenderDisplayDriver::BlenderDisplayDriver(blender::RenderEngine &b_engine,
                                           blender::Scene & /*b_scene*/,
                                           blender::RegionView3D *b_rv3d,
                                           const bool background)
    : b_engine_(b_engine), b_rv3d_(b_rv3d), background_(background), tiles_(make_unique<Tiles>())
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
  const std::lock_guard lock(frame.mutex);
  std::fill(frame.pixels.begin(), frame.pixels.end(), zero_float4());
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
  const std::lock_guard lock(frame.mutex);
  if (frame.width != params.full_size.x || frame.height != params.full_size.y) {
    frame.width = params.full_size.x;
    frame.height = params.full_size.y;
    frame.pixels.assign(size_t(frame.width) * frame.height, zero_float4());
  }
  for (int y = 0; y < params.size.y; y++) {
    const int fy = params.full_offset.y + y;
    if (fy < 0 || fy >= frame.height) {
      continue;
    }
    const half4 *row = tile.texture.data() + size_t(y * tile.height / params.size.y) * tile.width;
    float4 *out = frame.pixels.data() + size_t(fy) * frame.width;
    for (int x = 0; x < params.size.x; x++) {
      const int fx = params.full_offset.x + x;
      if (fx >= 0 && fx < frame.width) {
        out[fx] = half4_to_float4_image(row[x * tile.width / params.size.x]);
      }
    }
  }
  frame.generation++;
}

CCL_NAMESPACE_END

/* The last display update into `dst` (size[0] * size[1] linear RGBA floats, bottom row first) when it has that size
 * and is newer than generation `seen`; its generation then, else `seen`. Without `dst`, its generation. `size` is set
 * to the update's. */
EXPORT(cycles_display_frame) int cycles_display_frame(int seen, int *size, float *dst)
{
  auto &frame = ccl::frame;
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
  std::memcpy(dst, frame.pixels.data(), frame.pixels.size() * sizeof(ccl::float4));
  return frame.generation;
}
