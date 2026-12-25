/* The module's GPU backend records what Blender's GPU code asks of it (gpu-record.cc): textures, uploads, clears,
 * copies and compute dispatches with the shader, push constants and bindings of each, for Babylon to replay; and gives
 * what a region draws, batches and immediate mode alike, to the region's recording (region-draw.cc). */
#pragma once

#include <optional>
#include <string>

#include "BLI_function_ref.hh"
#include "BLI_math_vector_types.hh"
#include "BLI_span.hh"
#include "GPU_primitive.hh"
#include "GPU_vertex_format.hh"
#include "BLI_map.hh"

namespace blender {
struct RegionView3D;
}

namespace blender::gpu {

class Texture;
class IndexBuf;

/* Writes a number as JSON to five decimals: what is not finite (an empty block's bounds) as 0. */
void json_number(std::string &json, double value);

/* While it lives, a GPU context is active whose work is recorded. */
class Recording {
 public:
  Recording();
  ~Recording();

  /* The recorded texture's id. */
  static int id(const Texture *texture);
  /* What was recorded as JSON: {"textures", "shaders", "commands", "unsupported"}; uploads' bytes are data(). */
  static std::string json();
  static Span<uint8_t> data();
};

/* A draw call in a region's context: the elements of its vertices, with the bound shader. */
struct RegionDraw {
  GPUPrimType prim;
  const GPUVertFormat &format;
  const uchar *vertices;
  int vertices_num;
  /* The vertex each element is, in order. */
  Vector<int> elements;
  int instances_num;

  /* An attribute's value at an element, as floats (a color's bytes as 0 to 1), false for one the vertices lack. */
  bool attribute(StringRefNull name, int element, float4 &r_value) const;
  bool has(StringRefNull name) const;
};

/* The bound shader: its create info's name, a push constant as set last (empty before), a uniform and a storage buffer's data. */
StringRefNull region_shader();
Span<float> region_constant(StringRefNull name);
const void *region_uniform_buffer(StringRefNull name);
const void *region_storage_buffer(int slot);

/* The texture bound to the first unit, when it has pixels. */
struct RegionImage {
  int2 size;
  bool linear;
  bool is_float;
};
std::optional<RegionImage> region_image();
/* Its texels at columns and rows (the bottom row first) as RGBA, the mean of each `mean.x` by `mean.y` of them. */
void region_image_sample(Span<int> columns, Span<int> rows, const int2 &mean, MutableSpan<float4> r_pixels);

/* Where a region draws: its own pixels, the image its viewport holds under them (GPUViewport's render frame buffer),
 * or a texture, which nothing draws into. */
enum class RegionTarget { Region, Render, Texture };
RegionTarget region_target();
bool region_scissored();

/* Starts a region's draw, `winx` by `winy` pixels, in the region's context, and ends it. */
void region_begin(int winx, int winy);
void region_end();

/* What the region's recording makes of a draw call and a clear (region-draw.cc). */
void region_draw(const RegionDraw &draw);
void region_clear(const float4 &color);

/* What a 3D View's gizmos draw, in its space (view3d-gizmos.cc): as a region's recording lists it, or, within a circle, the
 * select ids drawn (GPU_select_load_id), each with its nearest distance from the view. */
std::string view3d_record(const RegionView3D &rv3d, int winx, int winy, FunctionRef<void()> draw);
Map<int, float> view3d_pick(const RegionView3D &rv3d, int winx, int winy, const float2 &center, float radius, FunctionRef<void()> draw);

}  // namespace blender::gpu
