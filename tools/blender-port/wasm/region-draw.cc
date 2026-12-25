/* A region drawn without a GPU. What Blender's drawing code draws (its GPU module's draw calls, gpu-record.cc, and round
 * boxes, text, SVG icons) is recorded in region pixels (y up), and the buttons its blocks define are listed, both
 * written as JSON that JS draws and hit-tests (src/editors/interface/region-draw.js). Interface code above these calls is Blender's own:
 * resources.cc gives the theme, interface_style.cc the fonts' styles, interface_icons.cc the icons' sizes and colors.
 * Text is measured by JS, which draws it with the browser's fonts. */
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "BKE_context.hh"
#include "BKE_icons.hh"
#include "BKE_preview_image.hh"
#include "BLI_map.hh"
#include "BKE_screen.hh"
#include "BLF_api.hh"
#include "BLI_array_utils.hh"
#include "BLI_math_color.h"
#include "BLI_math_geom.h"
#include "BLI_math_matrix.hh"
#include "BLI_math_vector.h"
#include "BLI_rect.h"
#include "BLI_string.h"
#include "BLI_string_utf8.h"
#include "BLI_task.hh"
#include "BLI_listbase_iterator.hh"
#include "DNA_color_types.h"
#include "DNA_screen_types.h"
#include "DNA_userdef_types.h"
#include "DNA_view3d_types.h"
#include "ED_render.hh"
#include "GPU_framebuffer.hh"
#include "GPU_immediate.hh"
#include "GPU_matrix.hh"
#include "GPU_state.hh"
#include "GPU_shader_builtin.hh"
#include "GPU_shader_shared.hh"
#include "GPU_viewport.hh"
#include "IMB_colormanagement.hh"
#include "OCIO_colorspace.hh"
#include "MEM_guardedalloc.h"
#include "RNA_access.hh"
#include "UI_interface_c.hh"
#include "UI_interface_icons.hh"
#include "UI_interface_layout.hh"
#include "UI_resources.hh"
#include "WM_api.hh"

#include "BKE_wm_runtime.hh"
#include "BLI_set.hh"
#include "WM_types.hh"
#include "interface_intern.hh"

#include "gpu-record.hh"

using namespace blender;

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))
#define IMPORT(name) extern "C" __attribute__((import_module("env"), import_name(#name)))

/* Text metrics of the browser's font at a size in pixels. */
IMPORT(region_text_width) float region_text_width(const char *str, int len, float size);
IMPORT(region_font_ascender) float region_font_ascender(float size);
IMPORT(region_mono_width) float region_mono_width(float size);
IMPORT(region_font_descender) float region_font_descender(float size);

/* The JSON of what one region draw recorded. */
struct RegionRecording {
  std::string draw, buttons;
  /* What is drawn into the image under the region (its viewport's render frame buffer), shown where the region is cut
   * open to it (GPU_BLEND_OVERLAY_MASK_FROM_ALPHA), and what goes into textures, which nothing shows. */
  std::string render, unseen;
  /* The theme colors of multicolor icons' groups (blender_* ids), as "id":"rrggbbaa". */
  std::string icon_colors;
  int winx = 0, winy = 0;
  /* The images' pixels, RGBA bytes, bottom row first, which JS copies as it reads the recording: allocated, none in the
   * array itself, as the recording holds their addresses. */
  Vector<Array<uchar4, 0>> images;
};
static RegionRecording rec;

/* Picking in a circle of a 3D View, while on, instead of recording: the select ids drawn in it with their nearest depths. */
static struct {
  bool on = false;
  float2 center;
  float radius;
  blender::Map<int, float> hits;
} pick;
namespace blender {
/* The select id Blender's drawing loaded last (gpu-select.cc). */
extern int gpu_select_id;
}  // namespace blender

static void number(std::string &s, float v) { gpu::json_number(s, v); }

static void color_json(std::string &s, const float c[4])
{
  s += '[';
  for (int i = 0; i < 4; i++) {
    if (i) {
      s += ',';
    }
    number(s, c[i]);
  }
  s += ']';
}

static void string_json(std::string &s, StringRef text)
{
  s += '"';
  for (const char c : text) {
    if (c == '"' || c == '\\') {
      s += '\\';
      s += c;
    }
    else if (uchar(c) < 0x20) {
      char buf[8];
      SNPRINTF(buf, "\\u%04x", c);
      s += buf;
    }
    else {
      s += c;
    }
  }
  s += '"';
}

/* A point of the current matrices in region pixels, with its depth from 0 to 1, and behind the view (a 3D one's) what
 * is not drawn, negative. */
static float3 to_region(const float3 &co)
{
  float4x4 matrix;
  GPU_matrix_model_view_projection_get(matrix.ptr());
  const float4 p = matrix * float4(co, 1.0f);
  if (p.w <= 0.0f) {
    return float3(0.0f, 0.0f, -1.0f);
  }
  int view[4];
  GPU_viewport_size_get_i(view);
  const float2 at = (float2(p) / p.w * 0.5f + 0.5f) * float2(view[2], view[3]) + float2(view[0], view[1]);
  return float3(at.x, at.y, std::max(p.z / p.w * 0.5f + 0.5f, 0.0f));
}
static float2 to_region(float x, float y) { return float2(to_region(float3(x, y, 0.0f))); }

/* What the scissor leaves of the region. */
static rcti scissor_rect()
{
  const rcti region = {0, rec.winx, 0, rec.winy};
  if (!gpu::region_scissored()) {
    return region;
  }
  int scissor[4];
  GPU_scissor_get(scissor);
  const rcti rect = {scissor[0], scissor[0] + scissor[2], scissor[1], scissor[1] + scissor[3]};
  rcti shown;
  BLI_rcti_isect(&rect, &region, &shown);
  return shown;
}

/* Where draw commands go: the region's, or those of the frame buffer bound. */
static std::string &target()
{
  switch (gpu::region_target()) {
    case gpu::RegionTarget::Region:
      return rec.draw;
    case gpu::RegionTarget::Render:
      return rec.render;
    case gpu::RegionTarget::Texture:
      break;
  }
  return rec.unseen;
}

/* Starts a draw command: {"op":kind, "clip":[...]?, ...}. */
static std::string &command(const char *op, const rcti &clip)
{
  std::string &s = target();
  if (!s.empty()) {
    s += ',';
  }
  s += "{\"op\":\"";
  s += op;
  s += '"';
  if (clip.xmin > 0 || clip.ymin > 0 || clip.xmax < rec.winx || clip.ymax < rec.winy) {
    s += ",\"clip\":[" + std::to_string(clip.xmin) + ',' + std::to_string(clip.ymin) + ',' + std::to_string(clip.xmax) + ',' +
         std::to_string(clip.ymax) + ']';
  }
  return s;
}
static std::string &command(const char *op) { return command(op, scissor_rect()); }

/* Points in region pixels. */
static void points_json(std::string &s, const char *key, Span<float2> points)
{
  s += ",\"";
  s += key;
  s += "\":[";
  for (const int i : points.index_range()) {
    const float2 p = points[i];
    if (i) {
      s += ',';
    }
    number(s, p.x);
    s += ',';
    number(s, p.y);
  }
  s += ']';
}

/* The icon names of UI_icons.hh, by icon id. */
static const char *icon_names[] = {
#define DEF_ICON(name) #name,
#define DEF_ICON_VECTOR(name) #name,
#define DEF_ICON_BLANK(name) #name,
#include "UI_icons.hh"
#undef DEF_ICON
#undef DEF_ICON_VECTOR
#undef DEF_ICON_BLANK
};

/* Tools' geometry icons by icon id, as `tools/` and the name of the file Blender reads its triangles from. */
static blender::Map<int, std::string> &geom_icons()
{
  static blender::Map<int, std::string> icons;
  return icons;
}

EXPORT(ui_icon_name) const char *ui_icon_name(int icon)
{
  if (const std::string *geom = geom_icons().lookup_ptr(icon)) {
    return geom->c_str();
  }
  return icon >= 0 && icon < int(ARRAY_SIZE(icon_names)) ? icon_names[icon] : "NONE";
}

/* bpy.app.icons.new_triangles_from_file (bpy_app_icons.cc): a tool's icon registered in Blender's icon system as a
 * geometry icon (BKE_icon_geom_ensure), its icon_value Blender's own. port-override: without its triangles, which the
 * web draws from the SVG made of the same file (tools/blender-ui/icons.py), known by the file's name. */
EXPORT(icon_geom_new) int icon_geom_new(const char *name)
{
  blender::Icon_Geom *geom = MEM_new_zeroed<blender::Icon_Geom>(__func__);
  const int icon_id = blender::BKE_icon_geom_ensure(geom);
  geom_icons().add_overwrite(icon_id, std::string("tools/") + name);
  return icon_id;
}
/* bpy.app.icons.release. */
EXPORT(icon_release) void icon_release(int icon_id)
{
  geom_icons().remove(icon_id);
  blender::BKE_icon_delete(icon_id);
}

namespace blender {

/* The GPU module's draw calls (gpu-record.cc), as the shapes their shaders draw. */

namespace gpu {

void region_clear(const float4 &color)
{
  color_json(command("clear") += ",\"color\":", color);
  target() += '}';
}

static float4 constant_color(const StringRefNull name, const float4 &fallback)
{
  const Span<float> value = region_constant(name);
  return value.size() == 4 ? float4(value.data()) : fallback;
}
static float constant_float(const StringRefNull name, const float fallback)
{
  const Span<float> value = region_constant(name);
  return value.is_empty() ? fallback : value[0];
}

/* Corners of a call's primitives, by element: three to a triangle, two to a line. */
static Vector<int> corners(const GPUPrimType prim, const int num)
{
  Vector<int> list;
  switch (prim) {
    case GPU_PRIM_TRI_FAN:
      for (int i = 2; i < num; i++) {
        list.extend({0, i - 1, i});
      }
      break;
    case GPU_PRIM_TRI_STRIP:
      for (int i = 2; i < num; i++) {
        list.extend({i - 2, i - 1, i});
      }
      break;
    case GPU_PRIM_LINE_STRIP:
    case GPU_PRIM_LINE_LOOP:
      for (int i = 1; i < num; i++) {
        list.extend({i - 1, i});
      }
      if (prim == GPU_PRIM_LINE_LOOP && num > 2) {
        list.extend({num - 1, 0});
      }
      break;
    default:
      list.resize(num);
      array_utils::fill_index_range<int>(list);
  }
  return list;
}

/* The color transforms of a frame's draw (IMB_colormanagement_setup_glsl_draw_from_space, which binds its shader): the
 * display's, after one to scene linear where the region's viewport holds the frame, which it blends in those colors. */
struct ImageTransform {
  ColormanageProcessor display;
  bool predivide;
  std::optional<ColormanageProcessor> linear = std::nullopt;
};
static std::optional<ImageTransform> image_transform;

/* Pixels shown on a rectangle of the region. */
static void image_record(const float2 &from, const float2 &to, const int2 &size, Array<uchar4, 0> pixels, const rcti &clip)
{
  std::string &s = command("image", clip);
  points_json(s, "rect", {from, to});
  s += ",\"size\":[" + std::to_string(size.x) + ',' + std::to_string(size.y) + "],\"pixels\":" + std::to_string(uintptr_t(pixels.data())) + '}';
  rec.images.append(std::move(pixels));
}

/* An image drawn on a rectangle (its corners' positions and texture coordinates), sampled where the region shows it, no
 * finer than its own pixels: a pixel of the region's, or a texel where those are larger. */
static void image_draw(const float2 pos[2], const float2 uv[2], const float4 &color, const float desaturate, rcti clip)
{
  const std::optional<RegionImage> image = region_image();
  const float2 low = math::round(math::min(pos[0], pos[1])), high = math::round(math::max(pos[0], pos[1]));
  float2 from = math::max(low, float2(clip.xmin, clip.ymin)), to = math::min(high, float2(clip.xmax, clip.ymax));
  if (!image || !(from.x < to.x && from.y < to.y)) {
    return;
  }
  const float2 texels = float2(image->size) * (uv[1] - uv[0]) / (pos[1] - pos[0]), texels_per_pixel = math::abs(texels);
  const auto texel_at = [&](const float at, const int axis) { return uv[0][axis] * image->size[axis] + (at - pos[0][axis]) * texels[axis]; };
  int2 size = int2(to - from);
  const rcti shown = {int(from.x), int(to.x), int(from.y), int(to.y)};
  for (const int axis : IndexRange(2)) {
    if (texels_per_pixel[axis] >= 1.0f || texels_per_pixel[axis] == 0.0f) {
      continue;
    }
    /* Out to whole texels, clipped to what shows. */
    clip = shown;
    const float2 at(texel_at(from[axis], axis), texel_at(to[axis], axis));
    const float first = std::max(floorf(math::reduce_min(at)), 0.0f), last = std::min(ceilf(math::reduce_max(at)), float(image->size[axis]));
    size[axis] = std::max(int(last - first), 1);
    from[axis] = pos[0][axis] + ((texels[axis] > 0.0f ? first : last) - uv[0][axis] * image->size[axis]) / texels[axis];
    to[axis] = from[axis] + size[axis] / texels_per_pixel[axis];
  }
  /* A shrunk image's pixel is the mean of up to 4 by 4 of the texels it covers. */
  const int2 mean = image->linear ? math::clamp(int2(math::ceil(texels_per_pixel)), int2(1), int2(4)) : int2(1);
  const auto texels_along = [&](const int axis) {
    Array<int> list(size[axis] * mean[axis]);
    for (const int i : list.index_range()) {
      list[i] = clamp_i(int(floorf(texel_at(from[axis] + (to[axis] - from[axis]) * (i + 0.5f) / list.size(), axis))), 0, image->size[axis] - 1);
    }
    return list;
  };
  const Array<int> columns = texels_along(0), rows = texels_along(1);
  const bool premultiplied = GPU_blend_get() == GPU_BLEND_ALPHA_PREMULT || (image_transform && image->is_float);
  const bool linear = image_transform && image_transform->linear;
  const bool opaque = GPU_blend_get() == GPU_BLEND_NONE && region_target() == RegionTarget::Region;
  Array<uchar4, 0> pixels(int64_t(size.x) * size.y);
  threading::parallel_for(IndexRange(size.y), 16, [&](const IndexRange range) {
    Array<float4> row_pixels(range.size() * size.x);
    region_image_sample(columns, rows.as_span().slice(range.start() * mean.y, range.size() * mean.y), mean, row_pixels);
    if (linear) {
      image_transform->linear->apply(&row_pixels[0].x, size.x, int(range.size()), 4, image_transform->predivide);
      for (float4 &c : row_pixels) {
        c = image->is_float ? c : float4(float3(c) * c.w, c.w);
      }
    }
    if (image_transform) {
      image_transform->display.apply(&row_pixels[0].x, size.x, int(range.size()), 4, !linear && image_transform->predivide);
    }
    for (const int64_t i : row_pixels.index_range()) {
      float4 c = row_pixels[i] * color;
      if (desaturate != 0.0f) {
        c = math::interpolate(c, float4(float3(math::dot(float3(c), float3(0.2126f, 0.7152f, 0.0722f))), c.w), desaturate);
      }
      if (linear) {
        /* Its color over black is as shown; what is behind it shows through no more than that leaves room for. */
        const float3 shown = math::clamp(float3(c), 0.0f, 1.0f);
        c = float4(shown, std::max(c.w, math::reduce_max(shown)));
      }
      if ((linear || premultiplied) && c.w > 0.0f) {
        c = float4(float3(c) / c.w, c.w);
      }
      if (opaque) {
        c.w = 1.0f;
      }
      rgba_float_to_uchar(pixels[range.start() * size.x + i], c);
    }
  });
  image_record(from, to, size, std::move(pixels), clip);
}

/* blender-port: gpu_shader_checker_frag.glsl main, a pixel to a square. The one behind an image Blender draws without
 * alpha, for its viewport to add. */
static void checker_draw(const float2 pos[2])
{
  const int square = std::max(int(constant_float("size", 8.0f)), 1);
  const rcti scissor = scissor_rect();
  const rcti rect = {int(roundf(pos[0].x)), int(roundf(pos[1].x)), int(roundf(pos[0].y)), int(roundf(pos[1].y))};
  rcti clip;
  if (!BLI_rcti_isect(&rect, &scissor, &clip) || BLI_rcti_is_empty(&clip)) {
    return;
  }
  const int2 first = int2(clip.xmin, clip.ymin) / square, last = int2(clip.xmax - 1, clip.ymax - 1) / square + 1, size = last - first;
  uchar4 colors[2];
  rgba_float_to_uchar(colors[0], float4(float3(constant_color("color2", float4(1.0f))), 1.0f));
  rgba_float_to_uchar(colors[1], float4(float3(constant_color("color1", float4(1.0f))), 1.0f));
  Array<uchar4, 0> pixels(int64_t(size.x) * size.y);
  for (const int64_t i : pixels.index_range()) {
    pixels[i] = colors[(first.x + i % size.x + first.y + i / size.x) & 1];
  }
  image_record(float2(first * square), float2(last * square), size, std::move(pixels), clip);
}

/* The box a strip's shape is within: Blender's rounding of it to pixels (gpu_shader_sequencer_lib.glsl strip_box). */
static rctf strip_box(const SeqStripDrawData &strip, float &r_radius)
{
  const auto *context = static_cast<const SeqContextDrawData *>(region_uniform_buffer("context_data"));
  rctf box = {roundf(strip.left_handle), roundf(strip.right_handle), roundf(strip.bottom), roundf(strip.top)};
  box.xmax = std::max(box.xmax, box.xmin + 1.0f);
  r_radius = context->round_radius > BLI_rctf_size_x(&box) / 2.0f ? 0.0f : context->round_radius;
  return box;
}

/* blender-port: gpu_shader_sequencer_strips_frag.glsl main, a strip's body, handles and outlines, each area its shader
 * colors apart as a round box of the strip within a clip. */
static void strip_draw(const SeqStripDrawData &strip, const SeqContextDrawData &context)
{
  float radius;
  const rctf box = strip_box(strip, radius);
  const rcti scissor = scissor_rect();
  const auto flag = [&](const uint bit) { return (strip.flags & bit) != 0; };
  const auto unpack = [](const uint packed) {
    float4 color;
    rgba_uchar_to_float(color, reinterpret_cast<const uchar *>(&packed));
    return color;
  };
  const auto shade = [](const float4 &c, const float offset) {
    return float4(math::clamp(float3(c) + offset / 255.0f, float3(0.0f), float3(1.0f)), c.w);
  };
  /* The strip's shape inset by `inset`, filled within a part of it. */
  const auto fill = [&](const float4 &color, const float xmin, const float xmax, const float ymin, const float ymax) {
    rcti part = {int(roundf(xmin)), int(roundf(xmax)), int(roundf(ymin)), int(roundf(ymax))}, clip;
    if (color.w <= 0.0f || !BLI_rcti_isect(&part, &scissor, &clip) || BLI_rcti_is_empty(&clip)) {
      return;
    }
    std::string &s = command("roundbox", clip);
    points_json(s, "rect", {{box.xmin, box.ymin}, {box.xmax, box.ymax}});
    number(s += ",\"radius\":", radius);
    color_json(s += ",\"corners\":15,\"inner\":", color);
    s += ",\"outline\":[0,0,0,0],\"outlineWidth\":0}";
  };
  /* A ring of the shape between two distances inside its edge, in pixels of the interface's scale. */
  const auto ring = [&](const float from, const float to, const float4 &color, const rctf &shape) {
    const float inset = from * context.pixelsize;
    std::string &s = command("roundbox");
    points_json(s, "rect", {{shape.xmin + inset, shape.ymin + inset}, {shape.xmax - inset, shape.ymax - inset}});
    number(s += ",\"radius\":", std::max(radius - inset, 0.0f));
    color_json(s += ",\"corners\":15,\"inner\":[0,0,0,0],\"outline\":", color);
    number(s += ",\"outlineWidth\":", (to - from) * context.pixelsize);
    s += '}';
  };
  const float top = strip.strip_content_top, content_start = std::clamp(strip.content_start, box.xmin, box.xmax),
              content_end = std::clamp(strip.content_end, content_start, box.xmax);
  if (flag(GPU_SEQ_FLAG_BACKGROUND)) {
    const float4 background = unpack(strip.col_background);
    const bool band = flag(GPU_SEQ_FLAG_COLOR_BAND), transition = flag(GPU_SEQ_FLAG_TRANSITION);
    /* The still regions of a strip that holds its first and last image are darker. */
    const auto body = [&](const float xmin, const float xmax, const float4 &color, const bool content) {
      fill(color, xmin, xmax, band || (transition && content) ? top : box.ymin, box.ymax);
    };
    if (flag(GPU_SEQ_FLAG_SINGLE_IMAGE)) {
      body(box.xmin, box.xmax, background, false);
    }
    else {
      body(box.xmin, content_start, shade(background, -35.0f), false);
      body(content_start, content_end, background, true);
      body(content_end, box.xmax, shade(background, -35.0f), false);
    }
    if (band) {
      const float4 color(float3(unpack(strip.col_color_band)), background.w);
      fill(color, box.xmin, box.xmax, box.ymin, top - 1.0f);
      fill(shade(color, -20.0f), box.xmin, box.xmax, top - 1.0f, top);
    }
    if (transition) {
      for (const bool in : {true, false}) {
        std::string &s = command("tris");
        points_json(s, "points", {{content_start, top}, {content_end, box.ymin}, in ? float2(content_start, box.ymin) : float2(content_end, top)});
        color_json(s += ",\"color\":", float4(float3(unpack(in ? strip.col_transition_in : strip.col_transition_out)), background.w));
        s += '}';
      }
    }
  }
  if (flag(GPU_SEQ_FLAG_MISSING_TITLE)) {
    fill(float4(112.0f / 255.0f, 0.0f, 0.0f, 230.0f / 255.0f), box.xmin, box.xmax, top, box.ymax);
  }
  if (flag(GPU_SEQ_FLAG_MISSING_CONTENT)) {
    fill(float4(64.0f / 255.0f, 0.0f, 0.0f, 230.0f / 255.0f), box.xmin, box.xmax, box.ymin, top);
  }
  rcti content = {int(box.xmin), int(box.xmax), int(box.ymin), int(roundf(top))};
  if (flag(GPU_SEQ_FLAG_LOCKED) && BLI_rcti_isect(&content, &scissor, &content) && !BLI_rcti_is_empty(&content)) {
    /* Diagonal stripes, 4 pixels of every 12. */
    Vector<float2> stripes;
    const float height = BLI_rcti_size_y(&content);
    for (float x = floorf((content.xmin + content.ymin) / 12.0f) * 12.0f + 8.0f; x < content.xmax + content.ymax; x += 12.0f) {
      const float2 a(x - content.ymin, content.ymin), b = a + float2(4.0f, 0.0f), up(-height, height);
      stripes.extend({a, b, b + up, a, b + up, a + up});
    }
    std::string &s = command("tris", content);
    points_json(s, "points", stripes);
    s += ",\"color\":[0,0,0,0.25]}";
  }
  if (flag(GPU_SEQ_FLAG_HIGHLIGHT)) {
    fill(float4(1.0f, 1.0f, 1.0f, 48.0f / 255.0f), box.xmin, box.xmax, box.ymin, box.ymax);
  }
  const float4 outline = unpack(strip.col_outline);
  const bool selected = flag(GPU_SEQ_FLAG_SELECTED);
  if (flag(GPU_SEQ_FLAG_ANY_HANDLE)) {
    const float center = BLI_rctf_cent_x(&box);
    if (flag(GPU_SEQ_FLAG_SELECTED_LH)) {
      fill(outline, box.xmin, std::min(box.xmin + strip.handle_width, center), box.ymin, box.ymax);
    }
    if (flag(GPU_SEQ_FLAG_SELECTED_RH)) {
      fill(outline, std::max(box.xmax - strip.handle_width, center), box.xmax, box.ymin, box.ymax);
    }
  }
  if (!flag(GPU_SEQ_FLAG_BORDER)) {
    return;
  }
  if (selected) {
    ring(1.0f, 3.0f, outline, box);
    ring(3.0f, 4.0f, float4(0.0f, 0.0f, 0.0f, 0.33f), box);
  }
  else if (flag(GPU_SEQ_FLAG_ACTIVE)) {
    ring(1.0f, 2.0f, outline, box);
  }
  if (flag(GPU_SEQ_FLAG_OVERLAP) || flag(GPU_SEQ_FLAG_CLAMPED)) {
    ring(1.0f, 3.0f, outline, box);
  }
  ring(0.0f, 1.0f, unpack(context.col_back), box);
}

/* A strip's thumbnail (gpu_shader_sequencer_thumbs_frag.glsl), in the box of its strip. */
static void thumb_draw(const SeqStripThumbData &thumb)
{
  const float2 pos[2] = {{thumb.x1, thumb.y1}, {thumb.x2, thumb.y2}}, uv[2] = {{thumb.u1, thumb.v1}, {thumb.u2, thumb.v2}};
  const rcti strip = {int(roundf(thumb.left)), int(roundf(thumb.right)), int(roundf(thumb.bottom)), int(roundf(thumb.top))}, scissor = scissor_rect();
  rcti clip;
  if (BLI_rcti_isect(&strip, &scissor, &clip)) {
    image_draw(pos, uv, float4(thumb.tint_color), 0.0f, clip);
  }
}

/* A widget's box (interface_draw.cc, interface_widgets.cc, gpu_shader_2D_widget_base.bsl.hh): filled inside its outline;
 * its shading in its mean color, its emboss and a scroller's arrows left out. */
static void widget_draw(const ui::WidgetBaseParameters &widget)
{
  const auto point = [](float x, float y) { return to_region(x, y); };
  int corners = 0;
  for (const auto &[i, corner] : {std::pair{0, ui::CNR_BOTTOM_LEFT}, {1, ui::CNR_BOTTOM_RIGHT}, {2, ui::CNR_TOP_RIGHT}, {3, ui::CNR_TOP_LEFT}}) {
    corners |= widget.round_corners[i] ? int(corner) : 0;
  }
  std::string &s = command("roundbox");
  points_json(s, "rect", {point(widget.rect.xmin, widget.rect.ymin), point(widget.rect.xmax, widget.rect.ymax)});
  number(s += ",\"radius\":", widget.rad);
  s += ",\"corners\":" + std::to_string(corners);
  color_json(s += ",\"inner\":", math::midpoint(float4(widget.color_inner1), float4(widget.color_inner2)));
  color_json(s += ",\"outline\":", widget.color_outline);
  number(s += ",\"outlineWidth\":", widget.recti.xmin - widget.rect.xmin);
  s += '}';
}

/* A node's socket: its shape (eNodeSocketDisplayShape) and colors, as gpu_shader_2D_node_socket_frag.glsl draws it. */
static void socket_draw(const NodeSocketShaderParameters &socket)
{
  std::string &s = command("socket");
  points_json(s, "rect", {to_region(socket.rect[0], socket.rect[2]), to_region(socket.rect[1], socket.rect[3])});
  s += ",\"shape\":" + std::to_string(int(socket.shape));
  number(s += ",\"outlineWidth\":", socket.outline_thickness);
  color_json(s += ",\"inner\":", socket.color_inner);
  color_json(s += ",\"outline\":", socket.color_outline);
  s += '}';
}

/* A node link: its curve, its colors at both ends and its shadow's (theme colors from 3 on), its thickness in pixels and
 * its dash, as gpu_shader_2D_nodelink.bsl.hh draws it. */
static void link_draw(const NodeLinkData &link, const NodeLinkUniformData &shared)
{
  const uchar *ids = reinterpret_cast<const uchar *>(&link.color_ids);
  std::string &s = command("link");
  points_json(s, "points", {to_region(link.bezier_P0.x, link.bezier_P0.y), to_region(link.bezier_P1.x, link.bezier_P1.y),
                            to_region(link.bezier_P2.x, link.bezier_P2.y), to_region(link.bezier_P3.x, link.bezier_P3.y)});
  color_json(s += ",\"start\":", ids[0] < 3 ? link.start_color : shared.colors[ids[0]]);
  color_json(s += ",\"end\":", ids[1] < 3 ? link.end_color : shared.colors[ids[1]]);
  color_json(s += ",\"shadow\":", shared.colors[ids[2]]);
  number(s += ",\"alpha\":", link.dim_factor);
  number(s += ",\"width\":", link.thickness);
  if (link.dash_factor < 1.0f) {
    number(s += ",\"dash\":[", link.dash_length * link.dash_factor);
    number(s += ",", link.dash_length * (1.0f - link.dash_factor));
    number(s += "],\"dashAlpha\":", link.dash_alpha);
  }
  for (const auto &[name, set] : {std::pair{"arrow", bool(link.do_arrow)}, {"muted", bool(link.do_muted)}, {"back", bool(link.has_back_link)}}) {
    if (set) {
      s += std::string(",\"") + name + "\":true";
    }
  }
  s += '}';
}

/* Each key's size, fill and outline (RGBA, 0 to 255) and shape flags (GPU_KEYFRAME_SHAPE_*), as
 * gpu_shader_keyframe_shape_vert.glsl reads them. */
static void keys_draw(const RegionDraw &draw, const Span<float2> positions)
{
  std::string &s = command("keys");
  points_json(s, "points", positions);
  s += ",\"keys\":[";
  for (const int i : positions.index_range()) {
    float4 size(0.0f), color(0.0f), outline(0.0f), flags(0.0f);
    draw.attribute("size", i, size);
    draw.attribute("color", i, color);
    draw.attribute("outlineColor", i, outline);
    draw.attribute("flags", i, flags);
    number(s += i ? "," : "", size.x);
    for (const float4 &c : {color, outline}) {
      for (const int channel : IndexRange(4)) {
        s += ',' + std::to_string(int(roundf(c[channel] * 255.0f)));
      }
    }
    s += ',' + std::to_string(uint(flags.x));
  }
  s += "]}";
}

/* Round points of the point shaders' size, fill and outline. */
static void points_draw(const RegionDraw &draw, const Span<float2> positions, const FunctionRef<float4(int)> color)
{
  const float size = constant_float("size", 1.0f), width = constant_float("outlineWidth", 0.0f);
  const float4 outline = constant_color("outlineColor", float4(0.0f));
  for (const int i : positions.index_range()) {
    float4 own;
    const float radius = (draw.attribute("size", i, own) ? own.x : size) / 2.0f;
    std::string &s = command("roundbox");
    points_json(s, "rect", {positions[i] - radius, positions[i] + radius});
    number(s += ",\"radius\":", radius);
    color_json(s += ",\"corners\":15,\"inner\":", color(i));
    color_json(s += ",\"outline\":", outline);
    number(s += ",\"outlineWidth\":", width);
    s += '}';
  }
}

/* The first and third corner of a draw call's rectangle. */
static void corners_get(const RegionDraw &draw, const StringRefNull name, float4 r_corners[2])
{
  draw.attribute(name, 0, r_corners[0]);
  draw.attribute(name, 2, r_corners[1]);
}

/* Where the region is cut open to what its viewport holds under it, that is drawn, over black unless the cut has an
 * image's alpha. A marking of overexposed pixels (zebra) cuts all of it open; its stripes are left out. */
static bool render_shown(const RegionDraw &draw)
{
  const bool zebra = region_shader() == "gpu_shader_sequencer_zebra";
  if (!(zebra || GPU_blend_get() == GPU_BLEND_OVERLAY_MASK_FROM_ALPHA) || region_target() != RegionTarget::Region) {
    return false;
  }
  if (zebra || !draw.has("texCoord")) {
    float4 corners[2];
    corners_get(draw, "pos", corners);
    std::string &s = command("roundbox");
    points_json(s, "rect", {to_region(corners[0].x, corners[0].y), to_region(corners[1].x, corners[1].y)});
    s += ",\"radius\":0,\"corners\":0,\"inner\":[0,0,0,1],\"outline\":[0,0,0,0],\"outlineWidth\":0}";
  }
  if (!rec.render.empty()) {
    rec.draw += (rec.draw.empty() ? "" : ",") + std::exchange(rec.render, {});
  }
  return true;
}

/* The triangles or lines (corners by index, `size` each) that reach into the picked circle. */
static void pick_shapes(const Span<float2> positions, const Span<float> depths, const Span<int> list, const int size, const float line_width)
{
  const float reach = pick.radius + (size == 2 ? line_width * 0.5f : 0.0f);
  for (int first = 0; first + size <= list.size(); first += size) {
    const Span<int> shape = list.slice(first, size);
    bool hit = size == 3 && isect_point_tri_v2(pick.center, positions[shape[0]], positions[shape[1]], positions[shape[2]]);
    float depth = FLT_MAX;
    for (const int i : IndexRange(size)) {
      hit |= dist_squared_to_line_segment_v2(pick.center, positions[shape[i]], positions[shape[(i + 1) % size]]) <= reach * reach;
      depth = std::min(depth, depths[shape[i]]);
    }
    if (hit) {
      float &nearest = pick.hits.lookup_or_add(gpu_select_id, FLT_MAX);
      nearest = std::min(nearest, depth);
    }
  }
}

/* A drawing in a 3D View's space, between region draws, whose last recording is kept aside. */
static std::string view3d_draw(const RegionView3D &rv3d, const int winx, const int winy, const FunctionRef<void()> draw)
{
  RegionRecording region = std::exchange(rec, {});
  rec.winx = winx;
  rec.winy = winy;
  region_begin(winx, winy);
  GPU_matrix_projection_set(rv3d.winmat);
  GPU_matrix_set(rv3d.viewmat);
  draw();
  region_end();
  return std::exchange(rec, std::move(region)).draw;
}
std::string view3d_record(const RegionView3D &rv3d, const int winx, const int winy, const FunctionRef<void()> draw)
{
  return "[" + view3d_draw(rv3d, winx, winy, draw) + "]";
}
Map<int, float> view3d_pick(const RegionView3D &rv3d, const int winx, const int winy, const float2 &center, const float radius, const FunctionRef<void()> draw)
{
  pick = {true, center, radius, {}};
  view3d_draw(rv3d, winx, winy, draw);
  pick.on = false;
  return std::move(pick.hits);
}

void region_draw(const RegionDraw &draw)
{
  if (render_shown(draw) || region_target() == RegionTarget::Texture) {
    return;
  }
  const StringRefNull shader = region_shader();
  if (shader == "gpu_shader_sequencer_strips" || shader == "gpu_shader_sequencer_thumbs") {
    const void *data = region_uniform_buffer(shader == "gpu_shader_sequencer_strips" ? "strip_data" : "thumb_data");
    for (const int i : IndexRange(draw.instances_num)) {
      if (shader == "gpu_shader_sequencer_strips") {
        strip_draw(static_cast<const SeqStripDrawData *>(data)[i], *static_cast<const SeqContextDrawData *>(region_uniform_buffer("context_data")));
      }
      else {
        thumb_draw(static_cast<const SeqStripThumbData *>(data)[i]);
      }
    }
    return;
  }
  if (ELEM(shader, "gpu_shader_2D_widget_base", "gpu_shader_2D_widget_base_inst")) {
    const auto *widgets = reinterpret_cast<const ui::WidgetBaseParameters *>(
        region_constant(shader == "gpu_shader_2D_widget_base" ? "parameters" : "parameters_inst").data());
    for (const int i : IndexRange(draw.instances_num)) {
      widget_draw(widgets[i]);
    }
    return;
  }
  if (ELEM(shader, "gpu_shader_2D_node_socket", "gpu_shader_2D_node_socket_inst")) {
    const auto *sockets = reinterpret_cast<const NodeSocketShaderParameters *>(region_constant("parameters").data());
    for (const int i : IndexRange(draw.instances_num)) {
      socket_draw(sockets[i]);
    }
    return;
  }
  if (shader == "gpu_shader_2D_nodelink") {
    const auto *links = static_cast<const NodeLinkData *>(region_storage_buffer(0));
    for (const int i : IndexRange(draw.instances_num)) {
      link_draw(links[i], *static_cast<const NodeLinkUniformData *>(region_uniform_buffer("link_uniforms")));
    }
    return;
  }
  /* What other shaders draw of no positions (a panel's or popup's shadow) is left out. */
  if (!draw.has("pos") || draw.elements.is_empty()) {
    return;
  }
  /* The part of a gizmo's dial behind its center is cut (the clipped shaders' ClipPlane). */
  const Span<float> clip_plane = region_constant("ClipPlane"), clip_model = region_constant("ModelMatrix");
  const bool clipped = shader.find("clipped") != StringRef::not_found && clip_plane.size() == 4 && clip_model.size() == 16;
  Array<float2> positions(draw.elements.size());
  Array<float> depths(draw.elements.size());
  for (const int i : positions.index_range()) {
    float4 pos;
    draw.attribute("pos", i, pos);
    const float3 at = to_region(float3(pos));
    const bool cut = clipped && math::dot(float4(clip_plane.data()), float4x4(clip_model.data()) * float4(float3(pos), 1.0f)) < 0.0f;
    positions[i] = float2(at);
    depths[i] = cut ? -1.0f : at.z;
  }
  if (shader == "gpu_shader_2D_checker") {
    const float2 pos[2] = {positions[0], positions[2]};
    checker_draw(pos);
    return;
  }
  const float4 uniform = constant_color("color", constant_color("color1", float4(1.0f)));
  const auto color_of = [&](const int i) {
    float4 color;
    return draw.attribute("color", i, color) ? color : uniform;
  };
  if (draw.has("texCoord")) {
    if (ELEM(shader, "gpu_shader_3D_image", "gpu_shader_3D_image_color", "gpu_shader_2D_image_desaturate_color") && positions.size() >= 4) {
      float4 uv[2];
      corners_get(draw, "texCoord", uv);
      const float2 pos[2] = {positions[0], positions[2]}, corners_uv[2] = {float2(uv[0]), float2(uv[1])};
      image_draw(pos, corners_uv, uniform, shader == "gpu_shader_2D_image_desaturate_color" ? constant_float("factor", 0.0f) : 0.0f, scissor_rect());
    }
    return;
  }
  if (draw.prim == GPU_PRIM_POINTS) {
    if (shader == "gpu_shader_keyframe_shape") {
      keys_draw(draw, positions);
    }
    else {
      points_draw(draw, positions, color_of);
    }
    return;
  }
  /* Primitives of one color after another are one command; a gradient's draws in its mean. */
  const int size = ELEM(draw.prim, GPU_PRIM_TRIS, GPU_PRIM_TRI_FAN, GPU_PRIM_TRI_STRIP) ? 3 : 2;
  Vector<int> list = corners(draw.prim, int(positions.size()));
  if (std::any_of(depths.begin(), depths.end(), [](const float depth) { return depth < 0.0f; })) {
    Vector<int> shown;
    for (int first = 0; first + size <= list.size(); first += size) {
      const Span<int> shape = list.as_span().slice(first, size);
      if (std::all_of(shape.begin(), shape.end(), [&](const int i) { return depths[i] >= 0.0f; })) {
        shown.extend(shape);
      }
    }
    list = std::move(shown);
  }
  const float line_width = shader.startswith("gpu_shader_3D_polyline") ? constant_float("lineWidth", 1.0f) : GPU_line_width_get();
  if (pick.on) {
    pick_shapes(positions, depths, list, size, line_width);
    return;
  }
  const bool colored = draw.has("color"), flat = shader.find("flat_color") != StringRef::not_found;
  const auto color_at = [&](const int first) {
    if (!colored) {
      return uniform;
    }
    /* A flat color is the last corner's; the others' may be unset. */
    if (flat) {
      return color_of(list[first + size - 1]);
    }
    float4 sum(0.0f);
    for (const int i : IndexRange(size)) {
      sum += color_of(list[first + i]);
    }
    return sum / float(size);
  };
  Vector<float2> points;
  for (int first = 0; first + size <= list.size();) {
    const float4 color = color_at(first);
    points.clear();
    do {
      for (const int i : IndexRange(size)) {
        points.append(positions[list[first + i]]);
      }
      first += size;
    } while (first + size <= list.size() && color_at(first) == color);
    std::string &s = command(size == 3 ? "tris" : "lines");
    points_json(s, "points", points);
    color_json(s += ",\"color\":", color);
    if (size == 2) {
      number(s += ",\"width\":", line_width);
      const float dash = constant_float("udash_factor", 1.0f), dash_width = constant_float("dash_width", 0.0f);
      if (shader == "gpu_shader_3D_line_dashed_uniform_color" && dash < 1.0f) {
        number(s += ",\"dash\":[", dash_width * dash);
        number(s += ",", dash_width * (1.0f - dash));
        s += ']';
      }
    }
    s += '}';
  }
}

}  // namespace gpu

/* A frame drawn in a scene's colors (the Sequencer's preview, a movie clip): Blender's color management binds a shader of
 * its transform, which here is its CPU processor, applied to the pixels the region shows. */

static void image_transform_bind(gpu::ImageTransform &&transform)
{
  gpu::image_transform.emplace(std::move(transform));
  immBindBuiltinProgram(GPU_SHADER_3D_IMAGE_COLOR);
  immUniformColor4f(1.0f, 1.0f, 1.0f, 1.0f);
}

/* port-override: colormanagement.cc binds OpenColorIO's GPU shader. */
bool IMB_colormanagement_setup_glsl_draw_from_space(const ColorManagedViewSettings *view_settings,
                                                    const ColorManagedDisplaySettings *display_settings,
                                                    const ColorSpace *from_colorspace,
                                                    float /*dither*/,
                                                    bool predivide,
                                                    bool /*do_overlay_merge*/,
                                                    ColorManagedDisplaySpace display_space,
                                                    float /*opacity*/)
{
  image_transform_bind({ColormanageProcessor::display_processor_new(view_settings, display_settings, display_space, false,
                                                                    from_colorspace ? from_colorspace->name().c_str() : nullptr),
                        predivide});
  return true;
}

/* port-override: what a region's viewport holds is in scene linear colors, which the viewport displays by the settings it
 * was given (the scene's); the image goes through both transforms as it is drawn. */
static struct {
  const ColorManagedViewSettings *view;
  const ColorManagedDisplaySettings *display;
} viewport_colors;
void GPU_viewport_colorspace_set(GPUViewport * /*viewport*/,
                                 const ColorManagedViewSettings *view_settings,
                                 const ColorManagedDisplaySettings *display_settings,
                                 float /*dither*/)
{
  viewport_colors = {view_settings, display_settings};
}
bool IMB_colormanagement_setup_glsl_draw_to_scene_linear(const char *from_colorspace_name, const bool predivide)
{
  image_transform_bind({ColormanageProcessor::display_processor_new(viewport_colors.view, viewport_colors.display),
                        predivide,
                        ColormanageProcessor::colorspace_processor_new(
                            from_colorspace_name, IMB_colormanagement_role_colorspace_name_get(COLOR_ROLE_SCENE_LINEAR))});
  return true;
}
void IMB_colormanagement_finish_glsl_draw()
{
  if (gpu::image_transform) {
    gpu::image_transform.reset();
    immUnbindProgram();
  }
}

/* Fonts: each font id's size, position, color and clipping; JS draws and measures the text.
 *
 * Text that goes into an image (a color grid's labels, render stamps, the Sequencer's text strips) and fonts read from
 * files or data-blocks are Blender's own blenfont, built with its functions renamed vfont_BLF_ (manifest.json): their
 * ids start at FILE_FONTS. RENDER_FONT is the monospace font Blender keeps apart for images (blf_mono_font_render), read
 * at its first use, as the interface's style asks for it before the page has put the datafiles in place. */

#define FILE_FONT_API(X) \
  X(BLF_load) X(BLF_load_unique) X(BLF_load_mem_unique) X(BLF_load_mono_default) X(BLF_unload) X(BLF_unload_id) X(BLF_is_loaded_id) \
  X(BLF_addref_id) X(BLF_is_builtin) X(BLF_has_glyph) X(BLF_enable) X(BLF_disable) X(BLF_size) X(BLF_position) X(BLF_aspect) \
  X(BLF_rotation) X(BLF_character_weight) X(BLF_default_weight) X(BLF_has_variable_weight) X(BLF_wordwrap) X(BLF_width) X(BLF_height) \
  X(BLF_width_max) X(BLF_height_max) X(BLF_ascender) X(BLF_descender) X(BLF_bounds_max) X(BLF_boundbox) X(BLF_info_foreach_glyph) \
  X(BLF_buffer) X(BLF_buffer_col) X(BLF_draw_buffer) X(BLF_buffer_state_push) X(BLF_buffer_state_pop) X(BLF_buffer_state_free) \
  X(BLF_thumb_preview) X(BLF_display_name_from_file)
#define DECLARE_FILE_FONT(name) decltype(name) vfont_##name;
FILE_FONT_API(DECLARE_FILE_FONT)

constexpr int RENDER_FONT = 4, FILE_FONTS = 8;
static int render_font = -1;
/* A font's id in blenfont, or none for a font of the page. */
static std::optional<int> file_font(const int fontid)
{
  if (fontid >= FILE_FONTS) {
    return fontid - FILE_FONTS;
  }
  if (fontid != RENDER_FONT) {
    return std::nullopt;
  }
  if (render_font == -1) {
    render_font = vfont_BLF_load_mono_default(true);
  }
  return render_font;
}
static int file_font_id(const int blenfont_id) { return blenfont_id == -1 ? -1 : blenfont_id + FILE_FONTS; }
/* The call answered by blenfont for one of its fonts. */
#define IN_FILE_FONT(call, fontid, ...) \
  if (const std::optional<int> file = file_font(fontid)) { \
    return vfont_##call(*file, ##__VA_ARGS__); \
  }

static struct Font {
  float size = 11.0f;
  float2 pos = {};
  float color[4] = {1.0f, 1.0f, 1.0f, 1.0f};
  rcti clip = {};
  FontFlags flag = BLF_NONE;
} fonts[4];

static Font &font(int fontid) { return fonts[clamp_i(fontid, 0, ARRAY_SIZE(fonts) - 1)]; }

int BLF_load_default(bool /*unique*/) { return 0; }
/* The interface's style asks for its own monospace font (blf_mono_font) first, then for the images'. */
int BLF_load_mono_default(bool /*unique*/) { return blf_mono_font == -1 ? 1 : RENDER_FONT; }
/* The interface's own font chosen in the Preferences stays the page's. */
int BLF_load(const char *filepath)
{
  return STREQ(filepath, U.font_path_ui) || STREQ(filepath, U.font_path_ui_mono) ? 0 : file_font_id(vfont_BLF_load(filepath));
}
int BLF_load_unique(const char *filepath) { return file_font_id(vfont_BLF_load_unique(filepath)); }
int BLF_load_mem_unique(const char *name, const uchar *mem, int mem_size) { return file_font_id(vfont_BLF_load_mem_unique(name, mem, mem_size)); }
void BLF_unload_all() {}
/* port-override: the page's text is in the browser's fonts, which have no files to unload or glyph caches to clear. */
bool BLF_unload_id(int fontid)
{
  if (fontid == RENDER_FONT) {
    return render_font == -1 || vfont_BLF_unload_id(std::exchange(render_font, -1));
  }
  return fontid < FILE_FONTS || vfont_BLF_unload_id(fontid - FILE_FONTS);
}
void BLF_cache_clear() {}
void BLF_load_font_stack() {}
void BLF_default_set(int /*fontid*/) {}
void BLF_default_size(float size) { fonts[0].size = size; }
int BLF_default() { return 0; }
int BLF_set_default() { return 0; }
void BLF_cache_flush_set_fn(void (* /*cache_flush_fn*/)()) {}
void BLF_size(int fontid, float size)
{
  IN_FILE_FONT(BLF_size, fontid, size);
  font(fontid).size = size;
}
void BLF_character_weight(int fontid, int weight) { IN_FILE_FONT(BLF_character_weight, fontid, weight); }
void BLF_position(int fontid, float x, float y, float z)
{
  IN_FILE_FONT(BLF_position, fontid, x, y, z);
  font(fontid).pos = {x, y};
}
void BLF_color4fv(int fontid, const float rgba[4]) { copy_v4_v4(font(fontid).color, rgba); }
void BLF_color4ubv(int fontid, const uchar rgba[4]) { rgba_uchar_to_float(font(fontid).color, rgba); }
void BLF_color3ubv(int fontid, const uchar rgb[3])
{
  rgb_uchar_to_float(font(fontid).color, rgb);
  font(fontid).color[3] = 1.0f;
}
void BLF_enable(int fontid, FontFlags flag)
{
  IN_FILE_FONT(BLF_enable, fontid, flag);
  font(fontid).flag |= flag;
}
void BLF_disable(int fontid, FontFlags flag)
{
  IN_FILE_FONT(BLF_disable, fontid, flag);
  font(fontid).flag &= ~flag;
}
void BLF_clipping(int fontid, int xmin, int ymin, int xmax, int ymax) { font(fontid).clip = {xmin, xmax, ymin, ymax}; }
/* port-override: text is drawn without shadows; the browser's text rendering is not Blender's. */
void BLF_shadow(int /*fontid*/, FontShadowType /*type*/, const float /*rgba*/[4]) {}
void BLF_shadow_offset(int /*fontid*/, int /*x*/, int /*y*/) {}
void BLF_rotation(int fontid, float angle) { IN_FILE_FONT(BLF_rotation, fontid, angle); }

static size_t text_length(const char *str, size_t str_len) { return strnlen(str, str_len); }

float BLF_width(int fontid, const char *str, size_t str_len, ResultBLF *r_info)
{
  IN_FILE_FONT(BLF_width, fontid, str, str_len, r_info);
  return region_text_width(str, int(text_length(str, str_len)), font(fontid).size);
}
int BLF_height_max(int fontid)
{
  IN_FILE_FONT(BLF_height_max, fontid);
  return int(ceilf(region_font_ascender(font(fontid).size) - region_font_descender(font(fontid).size)));
}
int BLF_ascender(int fontid)
{
  IN_FILE_FONT(BLF_ascender, fontid);
  return int(region_font_ascender(font(fontid).size));
}
int BLF_descender(int fontid)
{
  IN_FILE_FONT(BLF_descender, fontid);
  return int(region_font_descender(font(fontid).size));
}
/* The font's ascender stands in for the text's ink height, which JS does not measure. */
float BLF_height(int fontid, const char *str, size_t str_len, ResultBLF *r_info)
{
  IN_FILE_FONT(BLF_height, fontid, str, str_len, r_info);
  return region_font_ascender(font(fontid).size);
}
void BLF_width_and_height(int fontid, const char *str, size_t str_len, float *r_width, float *r_height)
{
  *r_width = BLF_width(fontid, str, str_len);
  *r_height = file_font(fontid) ? BLF_height(fontid, str, str_len, nullptr) : BLF_height_max(fontid);
}

/* port-override: the rest of blf.cc's font API over the page's text metrics (region_text_width), as BLF_width is:
 * fonts are the browser's, so loading, batching and glyph caches do nothing, and positions within a string are the
 * measured widths of its prefixes. Text goes into image buffers by blenfont alone. */
void BLF_buffer(int fontid, float *fbuf, uchar *cbuf, int w, int h, int channels, const ColorSpace *colorspace) { IN_FILE_FONT(BLF_buffer, fontid, fbuf, cbuf, w, h, channels, colorspace); }
void BLF_buffer_col(int fontid, const float srgb_color[4]) { IN_FILE_FONT(BLF_buffer_col, fontid, srgb_color); }
void BLF_draw_buffer(int fontid, const char *str, size_t str_len, ResultBLF *r_info) { IN_FILE_FONT(BLF_draw_buffer, fontid, str, str_len, r_info); }
BLFBufferState *BLF_buffer_state_push(int fontid)
{
  IN_FILE_FONT(BLF_buffer_state_push, fontid);
  return nullptr;
}
void BLF_buffer_state_pop(BLFBufferState *state)
{
  if (state) {
    vfont_BLF_buffer_state_pop(state);
  }
}
void BLF_buffer_state_free(BLFBufferState *state)
{
  if (state) {
    vfont_BLF_buffer_state_free(state);
  }
}
bool BLF_thumb_preview(const char *filepath, uchar *buf, int w, int h, int channels) { return vfont_BLF_thumb_preview(filepath, buf, w, h, channels); }
char *BLF_display_name_from_file(const char *filepath) { return vfont_BLF_display_name_from_file(filepath); }
void BLF_info_foreach_glyph(int fontid, const char *str, size_t str_len, FunctionRef<void(int, size_t, int, int)> callback)
{
  IN_FILE_FONT(BLF_info_foreach_glyph, fontid, str, str_len, callback);
}
void BLF_aspect(int fontid, float x, float y, float z) { IN_FILE_FONT(BLF_aspect, fontid, x, y, z); }
void BLF_color3f(int fontid, float r, float g, float b) { BLF_color4f(fontid, r, g, b, 1.0f); }
void BLF_color4f(int fontid, float r, float g, float b, float a)
{
  const float rgba[4] = {r, g, b, a};
  copy_v4_v4(font(fontid).color, rgba);
}
void BLF_color3ub(int fontid, unsigned char r, unsigned char g, unsigned char b)
{
  const uchar rgb[3] = {r, g, b};
  BLF_color3ubv(fontid, rgb);
}
void BLF_wordwrap(int fontid, int wrap_width, BLFWrapMode mode) { IN_FILE_FONT(BLF_wordwrap, fontid, wrap_width, mode); }
bool BLF_has_glyph(int fontid, unsigned int unicode)
{
  IN_FILE_FONT(BLF_has_glyph, fontid, unicode);
  return true;
}
bool BLF_is_builtin(int fontid)
{
  IN_FILE_FONT(BLF_is_builtin, fontid);
  return true;
}
bool BLF_is_loaded_id(int fontid)
{
  IN_FILE_FONT(BLF_is_loaded_id, fontid);
  return fontid >= 0;
}
void BLF_addref_id(int fontid) { IN_FILE_FONT(BLF_addref_id, fontid); }
void BLF_unload(const char *filepath) { vfont_BLF_unload(filepath); }
void BLF_reset_fonts() {}
void BLF_exit() {}
void BLF_batch_discard() {}
void BLF_batch_draw_flush() {}
int BLF_default_weight(int fontid)
{
  IN_FILE_FONT(BLF_default_weight, fontid);
  return 400;
}
bool BLF_has_variable_weight(int fontid)
{
  IN_FILE_FONT(BLF_has_variable_weight, fontid);
  return false;
}
/* The widest glyph stands in as the font's "W". */
int BLF_width_max(int fontid)
{
  IN_FILE_FONT(BLF_width_max, fontid);
  return int(ceilf(BLF_width(fontid, "W", 1)));
}
bool BLF_bounds_max(int fontid, rctf *r_bounds)
{
  IN_FILE_FONT(BLF_bounds_max, fontid, r_bounds);
  BLI_rctf_init(r_bounds, 0.0f, float(BLF_width_max(fontid)), region_font_descender(font(fontid).size), region_font_ascender(font(fontid).size));
  return true;
}
void BLF_boundbox(int fontid, const char *str, size_t str_len, rcti *r_box, ResultBLF *r_info)
{
  IN_FILE_FONT(BLF_boundbox, fontid, str, str_len, r_box, r_info);
  BLI_rcti_init(r_box, 0, int(ceilf(BLF_width(fontid, str, str_len))), int(region_font_descender(font(fontid).size)), int(region_font_ascender(font(fontid).size)));
}
/* The bytes of whole characters from the string's start (or, rstrlen, its end) that fit a width, and their width. */
size_t BLF_width_to_strlen(int fontid, const char *str, size_t str_len, float width, float *r_width)
{
  const size_t len = text_length(str, str_len);
  size_t fit = 0, i = 0;
  float fit_width = 0.0f;
  while (i < len) {
    BLI_str_utf8_as_unicode_step_safe(str, len, &i);
    const float w = BLF_width(fontid, str, i);
    if (w > width) {
      break;
    }
    fit = i, fit_width = w;
  }
  if (r_width) {
    *r_width = fit_width;
  }
  return fit;
}
size_t BLF_width_to_rstrlen(int fontid, const char *str, size_t str_len, float width, float *r_width)
{
  const size_t len = text_length(str, str_len);
  size_t fit = len;
  float fit_width = 0.0f;
  for (size_t i = len; i > 0;) {
    i = size_t(BLI_str_find_prev_char_utf8(str + i, str) - str);
    const float w = BLF_width(fontid, str + i, len - i);
    if (w > width) {
      break;
    }
    fit = i, fit_width = w;
  }
  if (r_width) {
    *r_width = fit_width;
  }
  return fit;
}
int BLF_str_offset_to_cursor(int fontid, const char *str, size_t str_len, size_t str_offset, int /*cursor_width*/)
{
  return int(BLF_width(fontid, str, std::min(str_offset, text_length(str, str_len))));
}
/* The offset of the character boundary nearest a position. */
size_t BLF_str_offset_from_cursor_position(int fontid, const char *str, size_t str_len, int location_x)
{
  const size_t len = text_length(str, str_len);
  size_t best = 0, i = 0;
  float best_distance = fabsf(float(location_x));
  while (i < len) {
    BLI_str_utf8_as_unicode_step_safe(str, len, &i);
    const float distance = fabsf(BLF_width(fontid, str, i) - float(location_x));
    if (distance < best_distance) {
      best = i, best_distance = distance;
    }
  }
  return best;
}
bool BLF_str_offset_to_glyph_bounds(int fontid, const char *str, size_t str_offset, rcti *r_glyph_bounds)
{
  const size_t len = strlen(str);
  if (str_offset >= len) {
    return false;
  }
  size_t next = str_offset;
  BLI_str_utf8_as_unicode_step_safe(str, len, &next);
  BLI_rcti_init(r_glyph_bounds, int(BLF_width(fontid, str, str_offset)), int(ceilf(BLF_width(fontid, str, next))),
                int(region_font_descender(font(fontid).size)), int(region_font_ascender(font(fontid).size)));
  return true;
}
Vector<Bounds<int>> BLF_str_selection_boxes(int fontid, const char *str, size_t str_len, size_t sel_start, size_t sel_length)
{
  const size_t len = text_length(str, str_len), end = std::min(sel_start + sel_length, len);
  return {Bounds<int>(int(BLF_width(fontid, str, std::min(sel_start, len))), int(ceilf(BLF_width(fontid, str, end))))};
}

void BLF_draw(int fontid, const char *str, size_t str_len, ResultBLF * /*r_info*/)
{
  const Font &f = font(fontid);
  std::string &s = command("text");
  string_json(s += ",\"text\":", StringRef(str, text_length(str, str_len)));
  points_json(s, "at", {to_region(f.pos.x, f.pos.y)});
  number(s += ",\"size\":", f.size);
  color_json(s += ",\"color\":", f.color);
  if (f.flag & BLF_CLIPPING) {
    points_json(s, "textClip", {to_region(f.clip.xmin, f.clip.ymin), to_region(f.clip.xmax, f.clip.ymax)});
  }
  s += '}';
}
/* Monospace text (the Text Editor's, the Console's): one cell of `cwidth` per column, a tab to the next multiple of
 * `tab_columns`, as blf_font_draw_mono lays it out; returns the columns drawn. */
int BLF_draw_mono(int fontid, const char *str, size_t str_len, int cwidth, int tab_columns)
{
  const Font &f = font(fontid);
  std::string cells;
  int columns = 0;
  for (const char *c = str, *end = str + text_length(str, str_len); c < end; c = BLI_str_find_next_char_utf8(c, end)) {
    const int width = *c == '\t' ? tab_columns - columns % tab_columns : 1;
    cells.append(*c == '\t' ? std::string(width, ' ') : std::string(c, BLI_str_find_next_char_utf8(c, end) - c));
    columns += width;
  }
  std::string &s = command("text");
  string_json(s += ",\"text\":", cells);
  points_json(s, "at", {to_region(f.pos.x, f.pos.y)});
  number(s += ",\"size\":", f.size);
  number(s += ",\"mono\":", cwidth);
  color_json(s += ",\"color\":", f.color);
  s += '}';
  return columns;
}
float BLF_fixed_width(int fontid) { return region_mono_width(font(fontid).size); }

void BLF_draw_default(float x, float y, float z, const char *str, size_t str_len)
{
  BLF_position(BLF_default(), x, y, z);
  BLF_draw(BLF_default(), str, str_len);
}
void BLF_batch_draw_begin() {}
void BLF_batch_draw_end() {}

/* The colors an icon's edit (icon_source_edit_cb) gives its themed groups: it edits a probe with one group per id of
 * svg_replace_color_attributes. */
static void icon_colors_record(FunctionRef<void(std::string &)> edit_source_cb)
{
  static const char *ids[] = {"blender_white", "blender_black", "blender_logo_orange", "blender_logo_blue", "blender_selected",
                              "blender_mesh_selected", "blender_back", "blender_text", "blender_text_hi", "blender_red_alert",
                              "blender_error", "blender_warning", "blender_info", "blender_scene", "blender_collection",
                              "blender_collection_color_01", "blender_collection_color_02", "blender_collection_color_03",
                              "blender_collection_color_04", "blender_collection_color_05", "blender_collection_color_06",
                              "blender_collection_color_07", "blender_collection_color_08", "blender_object", "blender_object_data",
                              "blender_modifier", "blender_shading", "blender_folder", "blender_fund", "blender_autokey",
                              "blender_tool_add", "blender_tool_remove", "blender_tool_select", "blender_tool_transform",
                              "blender_tool_white", "blender_tool_red", "blender_bevel", "blender_crease", "blender_seam",
                              "blender_sharp", "blender_ipo_linear", "blender_ipo_constant", "blender_ipo_other"};
  std::string probe;
  for (const char *id : ids) {
    probe += std::string("<g id=\"") + id + "\" fill=\"?\"></g>";
  }
  edit_source_cb(probe);
  for (const char *id : ids) {
    const size_t at = probe.find(std::string("id=\"") + id + "\" fill=\"#");
    if (at == std::string::npos) {
      continue;
    }
    const size_t start = probe.find('#', at) + 1;
    if (!rec.icon_colors.empty()) {
      rec.icon_colors += ',';
    }
    rec.icon_colors += std::string("\"") + id + "\":\"" + probe.substr(start, probe.find('"', start) - start) + '"';
  }
}

/* An SVG icon at a size in pixels, monochrome in a color (or its own colors), with an outline of some opacity. */
void BLF_draw_svg_icon(uint icon_id,
                       float x,
                       float y,
                       float size,
                       const float color[4],
                       float outline_alpha,
                       bool multicolor,
                       FunctionRef<void(std::string &)> edit_source_cb)
{
  if (multicolor && edit_source_cb && rec.icon_colors.empty()) {
    icon_colors_record(edit_source_cb);
  }
  std::string &s = command("icon");
  string_json(s += ",\"icon\":", ui_icon_name(int(icon_id)));
  points_json(s, "at", {to_region(x, y)});
  number(s += ",\"size\":", size);
  const float white[4] = {1.0f, 1.0f, 1.0f, 1.0f};
  color_json(s += ",\"color\":", color ? color : white);
  number(s += ",\"outline\":", outline_alpha);
  if (multicolor) {
    s += ",\"multicolor\":true";
  }
  s += '}';
}

}  // namespace blender

/* Blocks and buttons are Blender's (interface.cc), defined by a region's code. Drawing a block draws the icon buttons
 * a region's code defines (button_draw) and records each button with its rectangle, which JS hit-tests and presses
 * (region_button_press, region_button_text); a block laid out by Blender's layout (the channel search row) is
 * recorded as its layout tree (ui-tree.cc), drawn by the shared layout renderer over the region. JS draws text
 * buttons being edited with its own field. */

namespace blender::ui {

void layouts_forget();
std::string block_layout_json(const Block *block, rctf *r_rect);
void block_layouts_forget();
std::string number_layout_json(Button *but);

/* The buttons the last draw drew, by their index in it, and the region they are in, whose blocks go at the next draw. */
static Vector<Button *> &buttons()
{
  static Vector<Button *> list;
  return list;
}
static struct {
  const bContext *C = nullptr;
  ARegion *region = nullptr;
} drawn;

/* port-override: JS applies a button within the event that pressed it, so the active button is only the one marked for
 * the operators it runs (BUT_ACTIVE_OVERRIDE, which context_button_active looks for first), and none shows a tooltip. */
Button *context_active_but_get(const bContext *C)
{
  if (ARegion *region = CTX_wm_region(C)) {
    for (Block &block : region->runtime->uiblocks) {
      for (Button &but : block.buttons()) {
        if (but.flag & BUT_ACTIVE_OVERRIDE) {
          return &but;
        }
      }
    }
  }
  return nullptr;
}
void button_tooltip_timer_remove(bContext * /*C*/, Button * /*but*/) {}

/* port-override: JS edits a text button in its own field until it applies or cancels the edit. */
static Set<const Button *> editing;
static bool text_edit_cancelled = false;
bool button_active_only(const bContext * /*C*/, ARegion * /*region*/, Block * /*block*/, Button *but)
{
  const bool active = !std::exchange(text_edit_cancelled, false);
  if (active) {
    editing.add(but);
  }
  return active;
}

/* port-override: interface_widgets.cc's draw_button for the icon buttons a region's code defines (WidgetStyle::Icon,
 * IconLabel: icon toggles without embossing, text buttons' icons), with its widget_state, widget_state_label,
 * widget_color_disabled and widget_draw_icon; text buttons being edited are JS's own field. Labels are label_draw's. */
static void button_draw(const Button *but)
{
  const bool is_label = but->type == ButtonType::Text;
  if (!(but->flag & UI_HAS_ICON) || !(is_label || ELEM(but->emboss, EmbossType::None, EmbossType::NoneOrStatus))) {
    return;
  }
  uiWidgetColors wcol = theme::theme_get()->tui.wcol_regular;
  if (but->flag & (BUT_DISABLED | BUT_INACTIVE)) {
    wcol.text[3] *= 0.5f;
    wcol.text_sel[3] *= 0.5f;
  }
  if (but->flag & UI_SELECT) {
    copy_v3_v3_uchar(wcol.text, wcol.text_sel);
  }
  if (is_label) {
    theme::get_color_3ubv((but->flag & UI_SELECT) ? TH_TEXT_HI : TH_TEXT, wcol.text);
  }
  const bool dimmed = ELEM(but->type, ButtonType::Toggle, ButtonType::Row, ButtonType::ToggleN, ButtonType::ListRow) &&
                      !(but->flag & (UI_SELECT | UI_HOVER));
  float alpha = dimmed ? 0.75f : wcol.text[3] / 255.0f;
  const float aspect = UI_INV_SCALE_FAC;
  const float height = ICON_DEFAULT_HEIGHT / aspect;
  const float xs = roundf((but->rect.xmin + but->rect.xmax - height) / 2.0f);
  const float ys = roundf((but->rect.ymin + but->rect.ymax - height) / 2.0f);
  uchar color[4] = {wcol.text[0], wcol.text[1], wcol.text[2], wcol.text[3]};
  const int icon = button_icon(but);
  const bool has_theme = icon_get_theme_color(icon, color);
  const bool outline = theme::theme_get()->tui.icon_border_intensity > 0.0f && has_theme;
  if (!(but->flag & (UI_HOVER | UI_SELECT)) && has_theme) {
    alpha *= 0.8f;
  }
  icon_draw_ex(xs, ys, icon, aspect, alpha, 0.0f, color, outline, nullptr);
}

/* A label (a Spreadsheet cell, a row number) drawn by Blender's draw_button as block_draw draws it, in region pixels
 * with the block's font scale: its widget has no background, so its text and icon are BLF and icon draws. */
static void label_draw(const bContext *C, ARegion *region, Block *block, Button *but)
{
  uiStyle style = *style_get_dpi();
  fontscale(&style.widget.points, block->aspect);
  rcti rect;
  button_to_pixelrect(&rect, region, block, but);
  if (rect.xmin >= rect.xmax || rect.ymin >= rect.ymax) {
    return;
  }
  GPU_matrix_push_projection();
  GPU_matrix_push();
  GPU_matrix_identity_set();
  wmOrtho2_region_pixelspace(region);
  draw_button(C, region, &style, but, &rect);
  GPU_matrix_pop();
  GPU_matrix_pop_projection();
}

/* A layout's tree, which the layout renderer draws in its rectangle over the region. */
static void layout_record(const rctf &rect, const std::string &layout)
{
  std::string &s = command("layout");
  points_json(s, "rect", {to_region(rect.xmin, rect.ymin), to_region(rect.xmax, rect.ymax)});
  s += ",\"layout\":" + layout + '}';
}

/* port-override: a block's draw is recorded: its labels and icon buttons, every button with its rectangle, its layout's
 * tree and its number buttons as layouts of their own; the layout renderer draws the labels of a laid out block. */
void block_draw(const bContext *C, Block *block)
{
  drawn = {C, CTX_wm_region(C)};
  const int64_t first = buttons().size();
  rctf layout_rect;
  const std::string layout = block_layout_json(block, &layout_rect);
  if (!layout.empty()) {
    layout_record(layout_rect, layout);
  }
  for (Button &but : block->buttons()) {
    if (layout.empty() && but.type == ButtonType::Label && !(but.flag & (UI_HIDDEN | UI_SCROLLED))) {
      label_draw(C, drawn.region, block, &but);
    }
    else if (layout.empty() && ELEM(but.type, ButtonType::Num, ButtonType::NumSlider) && but.rnaprop && !(but.flag & (UI_HIDDEN | UI_SCROLLED))) {
      layout_record(but.rect, number_layout_json(&but));
    }
    else {
      button_draw(&but);
    }
    std::string &s = rec.buttons;
    if (!s.empty()) {
      s += ',';
    }
    char head[96];
    SNPRINTF(head, "{\"index\":%d,\"type\":%d,\"flag\":%d,\"retval\":%d", int(buttons().size()), int(but.type), but.flag, but.retval);
    s += head;
    points_json(s, "rect", {to_region(but.rect.xmin, but.rect.ymin), to_region(but.rect.xmax, but.rect.ymax)});
    if (!but.tip.is_empty()) {
      string_json(s += ",\"tip\":", but.tip);
    }
    /* The labels a laid out block has beside its layout (a node's name, its panels') are the page's to draw. */
    if (!layout.empty() && but.type == ButtonType::Label && !but.str.empty()) {
      string_json(s += ",\"text\":", but.str);
    }
    if (but.type == ButtonType::Text) {
      char text[UI_MAX_DRAW_STR];
      StringRef shown = but.str;
      if (but.poin || but.rnaprop) {
        button_string_get(&but, text, sizeof(text));
        shown = text;
      }
      string_json(s += ",\"text\":", shown);
      number(s += ",\"maxlength\":", but.hardmax);
    }
    if (editing.contains(&but)) {
      s += ",\"active\":true";
    }
    if (but.optype) {
      string_json(s += ",\"operator\":", but.optype->idname);
    }
    if (button_is_toggle(&but)) {
      s += (but.flag & UI_SELECT) ? ",\"selected\":true" : ",\"selected\":false";
    }
    s += '}';
    buttons().append(&but);
  }
  /* What was drawn since the block before is this one's (a node's). */
  std::string &s = command("block");
  string_json(s += ",\"name\":", block->name);
  s += ",\"buttons\":[" + std::to_string(first) + ',' + std::to_string(buttons().size()) + "]}";
}

}  // namespace blender::ui

/* port-override: render_preview.cc renders a material's, world's, light's, texture's, object's or collection's preview
 * with a render engine, which needs a GPU (EEVEE, Workbench): the page renders those it shows. An image's is its own
 * pixels, scaled, and previews saved in files and thumbnails load as Blender loads them (PreviewLoadJob). */
bool blender::ED_preview_id_render_is_supported(const ID *id, const char **r_disabled_hint)
{
  const bool supported = id && GS(id->name) == ID_IM;
  if (!supported && r_disabled_hint) {
    *r_disabled_hint = "Previews of this type need a GPU render, which the web version does not make";
  }
  return supported;
}

/* Starts recording a region's draw, `winx` by `winy` pixels; the last draw's blocks go. */
extern "C" void region_draw_begin(int winx, int winy)
{
  ui::layouts_forget();
  if (ui::drawn.region) {
    ui::blocklist_free(ui::drawn.C, ui::drawn.region);
    ui::drawn = {};
  }
  ui::block_layouts_forget();
  ui::editing.clear();
  ui::buttons().clear();
  rec = {};
  rec.winx = winx;
  rec.winy = winy;
  /* On still where a gizmo's drawing stopped as it was picked, and set where a frame's drawing stopped. */
  pick.on = false;
  gpu::image_transform.reset();
  gpu::region_begin(winx, winy);
  wmOrtho2(0.0f, winx, 0.0f, winy);
  /* A region draws from the interface's text size, as Blender's regions find the fonts after its widgets' text: a
   * view's text cache (the NLA's strip names) draws in the default font's last size. */
  for (Font &f : fonts) {
    f.size = ui::style_get()->widget.points * UI_SCALE_FAC;
  }
}

/* A region about to be freed (its area's): its blocks go now, as ED_screen_state_toggle frees an area's, and none is
 * left for the next draw to free. */
extern "C" void region_draw_free(const bContext *C, ARegion *region)
{
  ui::blocklist_free(C, region);
  if (ui::drawn.region == region) {
    ui::drawn = {};
  }
}

/* The recording since region_draw_begin, as JSON: what was drawn, the buttons, and the colors of multicolor icons. */
extern "C" const char *region_draw_end()
{
  static std::string json;
  gpu::region_end();
  json = "{\"draw\":[" + rec.draw + "],\"buttons\":[" + rec.buttons + "],\"iconColors\":{" + rec.icon_colors + "}}";
  return json.c_str();
}

/* The window's event state while a button applies: what its function reads of the keys held (Ctrl isolates, Shift sets
 * children). */
static void event_modifier_set(bContext *C, int modifier)
{
  wmWindow *win = CTX_wm_window(C);
  if (win && win->runtime && win->runtime->eventstate) {
    win->runtime->eventstate->modifier = wmEventModifierFlag(modifier);
  }
}

extern "C" int ui_button_press(bContext *C, ui::Button *but, int value);
extern "C" void ui_button_text_set(bContext *C, ui::Button *but, const char *text);

/* A drawn button pressed, as Blender applies it (ui-tree.cc's ui_button_press), with keys held. */
EXPORT(region_button_press) int region_button_press(bContext *C, int index, int value, int modifier)
{
  event_modifier_set(C, modifier);
  const int state = ui_button_press(C, ui::buttons()[index], value);
  event_modifier_set(C, 0);
  return state;
}

/* Applies a text button's edit (its new text), or cancels it (null), as its text editing ends. */
EXPORT(region_button_text) void region_button_text(bContext *C, int index, const char *text)
{
  if (!text) {
    ui::text_edit_cancelled = true;
    return;
  }
  ui_button_text_set(C, ui::buttons()[index], text);
}
