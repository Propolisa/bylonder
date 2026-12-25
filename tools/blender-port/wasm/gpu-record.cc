/* The module's GPU backend (gpu_backend.hh): Blender's GPU module front end (gpu_shader.cc, gpu_texture.cc,
 * gpu_compute.cc, its create infos) runs on it as on any backend, and what it is asked to do is recorded, for Babylon
 * to replay on its own textures (src/compositor/compositor-replay.js): each texture's size and format, uploads,
 * clears, copies, and compute dispatches with their shader's create info, push constants and bound textures. Vertex
 * buffers are Blender's dummy backend's, which keep their data in module memory (draw-mesh.cc reads them). Nothing
 * runs here: a texture read gives zeros and is listed as unsupported, as are uniform and storage buffers.
 * Outside a Recording the context is a region's: Blender's immediate mode, batches, matrices, state and frame buffers
 * run on it, and each draw call goes to the region's recording (region-draw.cc). */
#include <cmath>
#include <cstring>
#include <string>

#include "BLI_array.hh"
#include "BLI_array_utils.hh"
#include "BLI_map.hh"
#include "BLI_math_half.hh"
#include "BLI_set.hh"
#include "BLI_vector.hh"
#include "GPU_batch.hh"
#include "GPU_capabilities.hh"
#include "GPU_context.hh"
#include "GPU_matrix.hh"
#include "GPU_state.hh"
#include "GPU_texture.hh"
#include "GPU_viewport.hh"
#include "dummy/dummy_batch.hh"
#include "dummy/dummy_framebuffer.hh"
#include "dummy/dummy_vertex_buffer.hh"
#include "gpu_immediate_private.hh"
#include "gpu_matrix_private.hh"
#include "gpu_backend.hh"
#include "gpu_capabilities_private.hh"
#include "gpu_context_private.hh"
#include "gpu_shader_create_info.hh"
#include "gpu_shader_create_info_private.hh"
#include "gpu_shader_dependency_private.hh"
#include "gpu_shader_interface.hh"
#include "gpu_shader_private.hh"
#include "gpu_state_private.hh"
#include "gpu_storage_buffer_private.hh"
#include "gpu_texture_pool_private.hh"
#include "gpu_texture_private.hh"
#include "gpu_uniform_buffer_private.hh"

#include "gpu-record.hh"

namespace blender::gpu {

IndexBuf *module_index_buf_alloc();
const void *module_indices(const IndexBuf &buffer);

using shader::ShaderCreateInfo;

class RecordContext;

/* What is being recorded, between a Recording's start and end. */
static struct {
  Vector<std::string> textures, commands;
  Map<std::string, std::string> shaders;
  Vector<uint8_t> data;
  Set<std::string> unsupported;
  int textures_made = 0;
  RecordContext *context = nullptr;
} record;

/* A command of the recording; a region's draw keeps none. */
static void command_add(std::string command)
{
  if (record.context) {
    record.commands.append(std::move(command));
  }
}

static std::string quoted(const StringRef text) { return "\"" + std::string(text) + "\""; }

void json_number(std::string &json, const double value)
{
  /* A region's draw writes thousands: printf takes most of its time. */
  constexpr double SCALE = 1e5, LARGEST = 1e12;
  if (!std::isfinite(value)) {
    json += '0';
    return;
  }
  if (std::abs(value) > LARGEST) {
    json += std::to_string(value);
    return;
  }
  uint64_t scaled = uint64_t(std::abs(value) * SCALE + 0.5);
  char text[24];
  char *at = std::end(text);
  for (int digit = 0; digit < 5; digit++, scaled /= 10) {
    if (const char c = char('0' + scaled % 10); c != '0' || at != std::end(text)) {
      *--at = c;
    }
  }
  if (at != std::end(text)) {
    *--at = '.';
  }
  do {
    *--at = char('0' + scaled % 10);
    scaled /= 10;
  } while (scaled);
  if (value < 0.0 && (*at != '0' || at + 1 != std::end(text))) {
    *--at = '-';
  }
  json.append(at, std::end(text));
}

template<typename T> static std::string json_list(const Span<T> values)
{
  std::string text = "[";
  for (const int64_t i : values.index_range()) {
    text += i ? "," : "";
    if constexpr (std::is_floating_point_v<T>) {
      text += std::isfinite(values[i]) ? std::to_string(values[i]) : "0";
    }
    else {
      text += std::to_string(values[i]);
    }
  }
  return text + "]";
}

static std::string json_object(const Map<std::string, std::string> &members)
{
  std::string text = "{";
  for (const auto item : members.items()) {
    text += (text.size() > 1 ? "," : "") + quoted(item.key) + ":" + item.value;
  }
  return text + "}";
}

static const char *data_format_name(const eGPUDataFormat format)
{
  switch (format) {
    case GPU_DATA_FLOAT:
      return "float";
    case GPU_DATA_HALF_FLOAT:
      return "half";
    case GPU_DATA_INT:
      return "int";
    case GPU_DATA_UINT:
      return "uint";
    case GPU_DATA_UBYTE:
      return "ubyte";
    default:
      return "packed";
  }
}

static const char *extend_name(const GPUSamplerExtendMode mode)
{
  switch (mode) {
    case GPU_SAMPLER_EXTEND_MODE_REPEAT:
      return "repeat";
    case GPU_SAMPLER_EXTEND_MODE_MIRRORED_REPEAT:
      return "mirrored_repeat";
    case GPU_SAMPLER_EXTEND_MODE_CLAMP_TO_BORDER:
      return "clamp_to_border";
    default:
      return "extend";
  }
}

/* port-override: a texture is its size, format and id; what is done to it is recorded. One a region's draw makes keeps
 * its first level's pixels instead, which the region's recording samples. */
class RecordTexture : public Texture {
  eGPUDataFormat pixels_format_ = GPU_DATA_UBYTE;
  Array<uchar> pixels_;

 public:
  const int id = record.textures_made++;

  RecordTexture(const char *name) : Texture(name) {}
  ~RecordTexture() override { Context::get()->state_manager->texture_unbind(this); }

  bool has_pixels() const { return !pixels_.is_empty(); }
  int2 size() const { return {w_, h_}; }
  bool is_linear() const { return sampler_state.filtering & GPU_SAMPLER_FILTERING_LINEAR; }
  bool is_float() const { return pixels_format_ != GPU_DATA_UBYTE; }
  void sample(const Span<int> columns, const Span<int> rows, const int2 &mean, MutableSpan<float4> r_pixels) const
  {
    if (pixels_format_ == GPU_DATA_UBYTE) {
      this->sample(pixels_.data(), [](const uchar value) { return value / 255.0f; }, columns, rows, mean, r_pixels);
    }
    else if (pixels_format_ == GPU_DATA_FLOAT) {
      this->sample(reinterpret_cast<const float *>(pixels_.data()), [](const float value) { return value; }, columns, rows, mean, r_pixels);
    }
    else {
      this->sample(reinterpret_cast<const uint16_t *>(pixels_.data()), math::half_to_float, columns, rows, mean, r_pixels);
    }
  }

  void generate_mipmap() override { command_add("{\"op\":\"mipmap\",\"texture\":" + std::to_string(id) + "}"); }
  void copy_to(Texture *destination, IndexRange /*mip_levels*/) override
  {
    command_add("{\"op\":\"copy\",\"from\":" + std::to_string(id) + ",\"to\":" +
                           std::to_string(static_cast<RecordTexture *>(destination)->id) + "}");
  }
  void clear(const double4 value) override
  {
    command_add("{\"op\":\"clear\",\"texture\":" + std::to_string(id) + ",\"value\":" +
                           json_list(Span<double>(&value.x, 4)) + "}");
  }
  void swizzle_set(const char mask[4]) override
  {
    command_add("{\"op\":\"swizzle\",\"texture\":" + std::to_string(id) + ",\"mask\":" +
                           quoted(StringRef(mask, 4)) + "}");
  }
  void mip_range_set(int /*min*/, int /*max*/) override {}
  void read(int /*mip*/, eGPUDataFormat format, void *destination) override
  {
    record.unsupported.add("texture read");
    memset(destination, 0, this->read_size_get(0, format));
  }
  void update_sub(int mip, int offset[3], int extent[3], eGPUDataFormat format, const void *data, uint row_length) override
  {
    if (!record.context) {
      this->keep(mip, offset, extent, format, static_cast<const uchar *>(data), row_length);
      return;
    }
    const size_t bytes = to_bytesize(format_, format) * size_t(extent[0]) * std::max(extent[1], 1) * std::max(extent[2], 1);
    if (row_length && row_length != uint(extent[0])) {
      record.unsupported.add("texture update with a row length");
    }
    command_add("{\"op\":\"update\",\"texture\":" + std::to_string(id) + ",\"mip\":" + std::to_string(mip) +
                           ",\"offset\":" + json_list(Span<int>(offset, 3)) + ",\"extent\":" + json_list(Span<int>(extent, 3)) +
                           ",\"format\":" + quoted(data_format_name(format)) + ",\"data\":" + std::to_string(record.data.size()) +
                           ",\"bytes\":" + std::to_string(bytes) + "}");
    record.data.extend(Span<uint8_t>(static_cast<const uint8_t *>(data), bytes));
  }
  void update_sub(int /*offset*/[3], int /*extent*/[3], eGPUDataFormat /*format*/, GPUPixelBuffer * /*pixbuf*/) override
  {
    record.unsupported.add("pixel buffer upload");
  }

 private:
  template<typename T, typename ToFloat>
  void sample(const T *pixels, const ToFloat to_float, const Span<int> columns, const Span<int> rows, const int2 &mean, MutableSpan<float4> r_pixels) const
  {
    const int channels = to_component_len(format_);
    const int64_t width = columns.size() / mean.x;
    const float share = 1.0f / (mean.x * mean.y);
    r_pixels.fill(float4(0.0f));
    for (const int64_t y : rows.index_range()) {
      const T *row = pixels + int64_t(rows[y]) * w_ * channels;
      float4 *sum = &r_pixels[y / mean.y * width];
      for (const int64_t x : IndexRange(width)) {
        for (const int column : columns.slice(x * mean.x, mean.x)) {
          const T *texel = row + column * channels;
          sum[x] += channels == 4 ? float4(to_float(texel[0]), to_float(texel[1]), to_float(texel[2]), to_float(texel[3])) :
                    channels == 1 ? float4(float3(to_float(texel[0])), 1.0f) :
                                    float4(to_float(texel[0]), to_float(texel[1]), channels == 3 ? to_float(texel[2]) : 0.0f, 1.0f);
        }
      }
    }
    for (float4 &pixel : r_pixels) {
      pixel *= share;
    }
  }
  void keep(int mip, const int offset[3], const int extent[3], eGPUDataFormat format, const uchar *data, uint row_length)
  {
    if (mip != 0 || !data || h_ <= 0 || !ELEM(format, GPU_DATA_UBYTE, GPU_DATA_FLOAT, GPU_DATA_HALF_FLOAT)) {
      return;
    }
    const int64_t pixel = to_bytesize(format_, format), row = w_ * pixel;
    if (pixels_.size() != row * h_ || pixels_format_ != format) {
      pixels_format_ = format;
      pixels_ = Array<uchar>(row * h_, uchar(0));
    }
    const int64_t data_row = (row_length ? row_length : extent[0]) * pixel;
    for (const int y : IndexRange(std::max(extent[1], 1))) {
      memcpy(&pixels_[(offset[1] + y) * row + offset[0] * pixel], data + y * data_row, extent[0] * pixel);
    }
  }

 protected:
  bool init_internal() override
  {
    if (!record.context) {
      return true;
    }
    record.textures.append("{\"id\":" + std::to_string(id) + ",\"size\":" + json_list(Span<int>({w_, h_, d_})) +
                           ",\"type\":" + std::to_string(int(type_)) + ",\"format\":" + quoted(GPU_texture_format_name(format_)) + "}");
    return true;
  }
  bool init_internal(VertBuf * /*vbo*/) override
  {
    record.unsupported.add("buffer texture");
    return init_internal();
  }
  bool init_internal(Texture * /*src*/, int /*mip_offset*/, int /*layer_offset*/, bool /*use_stencil*/) override
  {
    record.unsupported.add("texture view");
    return init_internal();
  }
};

/* blender-port: vulkan/vk_shader_interface.cc VKShaderInterface::populate_shader_inputs, for uniform and storage
 * buffers, push constants, samplers and images: each push constant's location is its index, the others' binding their
 * slot. */
class RecordInterface : public ShaderInterface {
 public:
  RecordInterface(const ShaderCreateInfo &info)
  {
    const Vector<ShaderCreateInfo::Resource> resources = info.resources_get_all_();
    uniform_len_ = info.push_constants_.size();
    for (const ShaderCreateInfo::Resource &resource : resources) {
      uniform_len_ += ELEM(resource.bind_type, ShaderCreateInfo::Resource::SAMPLER, ShaderCreateInfo::Resource::IMAGE);
      ubo_len_ += resource.bind_type == ShaderCreateInfo::Resource::UNIFORM_BUFFER;
      ssbo_len_ += resource.bind_type == ShaderCreateInfo::Resource::STORAGE_BUFFER;
    }
    inputs_ = MEM_new_array_zeroed<ShaderInput>(ubo_len_ + uniform_len_ + ssbo_len_, __func__);
    name_buffer_ = MEM_new_array_uninitialized<char>(info.interface_names_size_ + 1, "name_buffer");
    ShaderInput *input = inputs_;
    uint32_t offset = 0;
    for (const ShaderCreateInfo::Resource &resource : resources) {
      if (resource.bind_type == ShaderCreateInfo::Resource::UNIFORM_BUFFER) {
        copy_input_name(input, resource.uniformbuf.name, name_buffer_, offset);
        input->location = input->binding = resource.slot;
        enabled_ubo_mask_ |= 1 << resource.slot;
        input++;
      }
    }
    for (const ShaderCreateInfo::Resource &resource : resources) {
      if (resource.bind_type == ShaderCreateInfo::Resource::SAMPLER) {
        copy_input_name(input, resource.sampler.name, name_buffer_, offset);
        enabled_tex_mask_ |= uint64_t(1) << resource.slot;
      }
      else if (resource.bind_type == ShaderCreateInfo::Resource::IMAGE) {
        copy_input_name(input, resource.image.name, name_buffer_, offset);
        enabled_ima_mask_ |= uint8_t(1 << resource.slot);
      }
      else {
        continue;
      }
      input->location = input->binding = resource.slot;
      input++;
    }
    for (const int i : info.push_constants_.index_range()) {
      copy_input_name(input, info.push_constants_[i].name, name_buffer_, offset);
      input->location = i;
      input->binding = -1;
      input++;
    }
    for (const ShaderCreateInfo::Resource &resource : resources) {
      if (resource.bind_type == ShaderCreateInfo::Resource::STORAGE_BUFFER) {
        copy_input_name(input, resource.storagebuf.name, name_buffer_, offset);
        input->location = input->binding = resource.slot;
        enabled_ssbo_mask_ |= 1 << resource.slot;
        input++;
      }
    }
    set_image_formats_from_info(info);
    sort_inputs();
    for (const int i : IndexRange(GPU_NUM_UNIFORMS)) {
      const ShaderInput *uniform = this->uniform_get(builtin_uniform_name(GPUUniformBuiltin(i)));
      builtins_[i] = uniform ? uniform->location : -1;
    }
    for (int i = 0; i < GPU_NUM_UNIFORM_BLOCKS; i++) {
      builtin_blocks_[i] = -1;
    }
  }
};

/* Blender's GLSL names of its shader types (gpu_shader_compat_glsl.glsl). */
static const char *type_name(const shader::Type type)
{
  using shader::Type;
  switch (type) {
    case Type::float_t:
      return "float";
    case Type::float2_t:
      return "float2";
    case Type::float3_t:
      return "float3";
    case Type::float4_t:
      return "float4";
    case Type::float3x3_t:
      return "float3x3";
    case Type::float4x4_t:
      return "float4x4";
    case Type::uint_t:
      return "uint";
    case Type::uint2_t:
      return "uint2";
    case Type::uint3_t:
      return "uint3";
    case Type::uint4_t:
      return "uint4";
    case Type::int_t:
      return "int";
    case Type::int2_t:
      return "int2";
    case Type::int3_t:
      return "int3";
    case Type::int4_t:
      return "int4";
    case Type::bool_t:
      return "bool";
    default:
      return "unsupported";
  }
}

/* blender-port: opengl/gl_shader.cc print_image_type, the GLSL type of a sampler or image. */
static std::string image_type_name(const shader::ImageType type, const bool image)
{
  using shader::ImageType;
  std::string name;
  switch (type) {
    case ImageType::Int1D:
    case ImageType::Int1DArray:
    case ImageType::Int2D:
    case ImageType::Int2DArray:
    case ImageType::Int3D:
      name = "i";
      break;
    case ImageType::Uint1D:
    case ImageType::Uint1DArray:
    case ImageType::Uint2D:
    case ImageType::Uint2DArray:
    case ImageType::Uint3D:
      name = "u";
      break;
    default:
      break;
  }
  name += image ? "image" : "sampler";
  switch (type) {
    case ImageType::Float1D:
    case ImageType::Int1D:
    case ImageType::Uint1D:
      return name + "1D";
    case ImageType::Float1DArray:
    case ImageType::Int1DArray:
    case ImageType::Uint1DArray:
      return name + "1DArray";
    case ImageType::Float2D:
    case ImageType::Int2D:
    case ImageType::Uint2D:
      return name + "2D";
    case ImageType::Float2DArray:
    case ImageType::Int2DArray:
    case ImageType::Uint2DArray:
      return name + "2DArray";
    case ImageType::Float3D:
    case ImageType::Int3D:
    case ImageType::Uint3D:
      return name + "3D";
    default:
      return "unsupported";
  }
}

static std::string qualifiers_name(const shader::Qualifier qualifiers)
{
  using shader::Qualifier;
  const bool read = bool(qualifiers & Qualifier::read), write = bool(qualifiers & Qualifier::write);
  return read && write ? "read_write" : read ? "read" : "write";
}

/* A create info as JSON: what the replay declares (defines, push constants, samplers, images) around its compute
 * source, and its work group size. */
static std::string info_json(const ShaderCreateInfo &info)
{
  std::string defines = "[", push_constants = "[", samplers = "[", images = "[";
  for (const auto &define : info.defines_) {
    defines += std::string(defines.size() > 1 ? "," : "") + "[" + quoted(define[0]) + "," + quoted(define[1]) + "]";
  }
  for (const ShaderCreateInfo::PushConst &constant : info.push_constants_) {
    push_constants += std::string(push_constants.size() > 1 ? "," : "") + "{\"name\":" + quoted(constant.name.str_no_array()) +
                      ",\"type\":" + quoted(type_name(constant.type)) + ",\"array\":" + std::to_string(constant.array_size) + "}";
  }
  for (const ShaderCreateInfo::Resource &resource : info.resources_get_all_()) {
    if (resource.bind_type == ShaderCreateInfo::Resource::SAMPLER) {
      samplers += std::string(samplers.size() > 1 ? "," : "") + "{\"slot\":" + std::to_string(resource.slot) + ",\"name\":" +
                  quoted(resource.sampler.name) + ",\"type\":" + quoted(image_type_name(resource.sampler.type, false)) + "}";
    }
    else if (resource.bind_type == ShaderCreateInfo::Resource::IMAGE) {
      images += std::string(images.size() > 1 ? "," : "") + "{\"slot\":" + std::to_string(resource.slot) + ",\"name\":" +
                quoted(resource.image.name) + ",\"type\":" + quoted(image_type_name(resource.image.type, true)) + ",\"format\":" +
                quoted(GPU_texture_format_name(TextureFormat(resource.image.format))) + ",\"access\":" +
                quoted(qualifiers_name(resource.image.qualifiers)) + "}";
    }
    else {
      record.unsupported.add(info.name_ + " buffers");
    }
  }
  std::string typedefs = "[";
  for (const StringRefNull source : info.typedef_sources_) {
    typedefs += (typedefs.size() > 1 ? "," : "") + quoted(source);
  }
  /* Compilation constants, as opengl/gl_shader.cc resources_declare declares them. */
  std::string constants = "[";
  for (const shader::CompilationConstant &constant : info.compilation_constants_) {
    const std::string value = constant.type == shader::Type::uint_t ? std::to_string(constant.value.u) + "u" :
                              constant.type == shader::Type::bool_t ? (constant.value.u ? "true" : "false") :
                                                                      std::to_string(constant.value.i);
    constants += std::string(constants.size() > 1 ? "," : "") + "{\"name\":" + quoted(constant.name) + ",\"type\":" +
                 quoted(type_name(constant.type)) + ",\"value\":" + quoted(value) + "}";
  }
  const ShaderCreateInfo::ComputeStageLayout &layout = info.compute_layout_;
  return "{\"source\":" + quoted(info.compute_source_) + ",\"group\":" +
         json_list(Span<int>({layout.local_size_x, std::max(layout.local_size_y, 1), std::max(layout.local_size_z, 1)})) +
         ",\"typedefs\":" + typedefs + "],\"defines\":" + defines + "],\"constants\":" + constants + "],\"push_constants\":" +
         push_constants + "],\"samplers\":" + samplers + "],\"images\":" + images + "]}";
}

/* port-override: a shader is its create info, recorded once, and the push constants last set, which each dispatch
 * records. */
class RecordShader : public Shader {
  /* A push constant as set last. */
  struct Constant {
    bool is_int = false;
    Vector<float> floats;
    Vector<int> ints;
  };
  std::string info_name_;
  Vector<std::string> push_constant_names_;
  Array<Constant> push_constants_;

 public:
  RecordShader(const char *name) : Shader(name) {}

  void init(const ShaderCreateInfo &info, bool /*is_codegen_only*/) override
  {
    info_name_ = info.name_;
    for (const ShaderCreateInfo::PushConst &constant : info.push_constants_) {
      push_constant_names_.append(constant.name.str_no_array());
    }
    push_constants_.reinitialize(info.push_constants_.size());
    interface = new RecordInterface(info);
    if (record.context) {
      record.shaders.lookup_or_add_cb(info_name_, [&]() { return info_json(info); });
    }
  }
  const ShaderCreateInfo &patch_create_info(const ShaderCreateInfo &info) override { return info; }
  void vertex_shader_from_glsl(const ShaderCreateInfo & /*info*/, MutableSpan<StringRefNull> /*sources*/) override {}
  void geometry_shader_from_glsl(const ShaderCreateInfo & /*info*/, MutableSpan<StringRefNull> /*sources*/) override {}
  void fragment_shader_from_glsl(const ShaderCreateInfo & /*info*/, MutableSpan<StringRefNull> /*sources*/) override {}
  void compute_shader_from_glsl(const ShaderCreateInfo & /*info*/, MutableSpan<StringRefNull> /*sources*/) override {}
  bool finalize(const ShaderCreateInfo * /*info*/) override { return true; }
  void warm_cache(int /*limit*/) override {}
  void bind(const shader::SpecializationConstants * /*constants_state*/) override {}
  void unbind() override {}
  /* A name the shader does not declare (location -1) sets nothing, as in GL: Sun Beams sets jitter_factor on both of
   * its shaders. */
  void uniform_float(int location, int comp_len, int array_size, const float *data) override
  {
    if (push_constants_.index_range().contains(location)) {
      push_constants_[location] = {false, Vector<float>(Span<float>(data, comp_len * array_size)), {}};
    }
  }
  void uniform_int(int location, int comp_len, int array_size, const int *data) override
  {
    if (push_constants_.index_range().contains(location)) {
      const Span<int> values(data, comp_len * array_size);
      push_constants_[location] = {true, Vector<float>(values), Vector<int>(values)};
    }
  }
  std::string resources_declare(const ShaderCreateInfo & /*info*/) const override { return {}; }
  std::string vertex_interface_declare(const ShaderCreateInfo & /*info*/) const override { return {}; }
  std::string fragment_interface_declare(const ShaderCreateInfo & /*info*/) const override { return {}; }
  std::string geometry_interface_declare(const ShaderCreateInfo & /*info*/) const override { return {}; }
  std::string geometry_layout_declare(const ShaderCreateInfo & /*info*/) const override { return {}; }
  std::string compute_layout_declare(const ShaderCreateInfo & /*info*/) const override { return {}; }

  const std::string &info_name() const { return info_name_; }
  Span<float> constant(const StringRef name) const
  {
    const int i = push_constant_names_.first_index_of_try(name);
    return i == -1 ? Span<float>() : push_constants_[i].floats.as_span();
  }
  std::string push_constants_json() const
  {
    Map<std::string, std::string> named;
    for (const int i : push_constants_.index_range()) {
      const Constant &constant = push_constants_[i];
      if (!constant.floats.is_empty() || !constant.ints.is_empty()) {
        named.add(push_constant_names_[i], constant.is_int ? json_list(constant.ints.as_span()) : json_list(constant.floats.as_span()));
      }
    }
    return json_object(named);
  }
};

/* port-override: uniform buffers are not replayed, a shader of a Recording that uses one is listed as unsupported; a
 * region's draw reads their data. */
class RecordUniformBuf : public UniformBuf {
  Array<uchar> bytes_;

 public:
  RecordUniformBuf(size_t size, const char *name) : UniformBuf(size, name), bytes_(size, uchar(0)) {}
  void update(const void *data) override { memcpy(bytes_.data(), data, bytes_.size()); }
  void clear_to_zero() override { bytes_.fill(0); }
  void bind(int slot) override;
  void bind_as_ssbo(int /*slot*/) override { record.unsupported.add("uniform buffer"); }
  void unbind() override {}
  const void *bytes() const { return bytes_.data(); }
};

class RecordStorageBuf;

/* port-override: the textures bound to each sampler and image unit, which each dispatch records. */
class RecordStateManager : public StateManager {
 public:
  Map<int, std::string> samplers, images;
  /* What a region's draw samples and reads: the first unit's texture, the uniform and storage buffers by slot. */
  const RecordTexture *first_texture = nullptr;
  Map<int, const RecordUniformBuf *> uniform_buffers;
  Map<int, const RecordStorageBuf *> storage_buffers;

  void apply_state() override {}
  void force_state() override {}
  void issue_barrier(GPUBarrier /*barrier_bits*/) override {}
  void texture_bind(Texture *texture, GPUSamplerState sampler, int unit) override
  {
    if (unit == 0) {
      first_texture = static_cast<const RecordTexture *>(texture);
    }
    samplers.add_overwrite(unit, "{\"texture\":" + std::to_string(static_cast<RecordTexture *>(texture)->id) +
                                     ",\"linear\":" + (sampler.filtering & GPU_SAMPLER_FILTERING_LINEAR ? "true" : "false") +
                                     ",\"extend\":[" + quoted(extend_name(sampler.extend_x)) + "," +
                                     quoted(extend_name(sampler.extend_yz)) + "]}");
  }
  void texture_unbind(Texture *texture) override
  {
    if (first_texture == texture) {
      first_texture = nullptr;
    }
    samplers.remove_if([&](auto item) { return item.value.find("\"texture\":" + std::to_string(static_cast<RecordTexture *>(texture)->id) + ",") != std::string::npos; });
  }
  void texture_unbind_all() override
  {
    samplers.clear();
    first_texture = nullptr;
  }
  void image_bind(Texture *texture, int unit) override
  {
    images.add_overwrite(unit, std::to_string(static_cast<RecordTexture *>(texture)->id));
  }
  void image_unbind(Texture *texture) override
  {
    images.remove_if([&](auto item) { return item.value == std::to_string(static_cast<RecordTexture *>(texture)->id); });
  }
  void image_unbind_all() override { images.clear(); }
};

static std::string slots_json(const Map<int, std::string> &slots)
{
  Map<std::string, std::string> named;
  for (const auto item : slots.items()) {
    named.add(std::to_string(item.key), item.value);
  }
  return json_object(named);
}

void RecordUniformBuf::bind(int slot)
{
  if (record.context) {
    record.unsupported.add("uniform buffer");
  }
  static_cast<RecordStateManager *>(Context::get()->state_manager)->uniform_buffers.add_overwrite(slot, this);
}

/* port-override: immediate mode's vertices in module memory, drawn as a region's draw call. */
class RecordImmediate : public Immediate {
  Vector<uchar> data_;

 public:
  uchar *begin() override
  {
    data_.reinitialize(size_t(vertex_len) * vertex_format.stride);
    return data_.data();
  }
  void end() override;
};

/* port-override: a batch keeps its buffers in module memory; a draw is a region's draw call. */
class RecordBatch : public DummyBatch {
 public:
  void draw(int vertex_first, int vertex_count, int instance_first, int instance_count) override;
};

/* port-override: a frame buffer holds no pixels: a region's own, the one its viewport shows under it, or a texture's. */
class RecordFrameBuffer : public DummyFrameBuffer {
 public:
  const RegionTarget target;

  RecordFrameBuffer(const char *name, RegionTarget target = RegionTarget::Texture) : DummyFrameBuffer(name), target(target) {}
  ~RecordFrameBuffer() override
  {
    if (Context *context = Context::get(); context && context->active_fb == this) {
      context->active_fb = context->back_left;
    }
  }
  void bind(bool /*enabled_srgb*/) override
  {
    if (const Texture *texture = this->color_tex(0); texture && dirty_attachments_) {
      this->size_set(texture->width_get(), texture->height_get());
      this->viewport_reset();
      this->scissor_reset();
      dirty_attachments_ = false;
    }
    Context::get()->active_fb = this;
  }
  void clear(GPUFrameBufferBits buffers, const double4 color, float /*depth*/, uint /*stencil*/) override
  {
    if (target == RegionTarget::Region && (buffers & GPU_COLOR_BIT)) {
      region_clear(float4(color));
    }
  }
};

/* port-override: the context the recording runs in, and a region's: its frame buffers are the region's own and the one
 * its viewport holds under it. */
class RecordContext : public Context {
 public:
  RecordFrameBuffer *render_fb;

  RecordContext()
  {
    matrix_state = GPU_matrix_state_create();
    state_manager = new RecordStateManager;
    imm = new RecordImmediate;
    back_left = active_fb = new RecordFrameBuffer("region", RegionTarget::Region);
    front_left = render_fb = new RecordFrameBuffer("render", RegionTarget::Render);
  }
  ~RecordContext() override { free_resources(); }
  void activate() override {}
  void deactivate() override {}
  void begin_frame() override {}
  void end_frame() override {}
  void flush() override {}
  void finish() override {}
  void memory_statistics_get(int * /*r_total_mem*/, int * /*r_free_mem*/) override {}
  void debug_group_begin(const char * /*name*/, int /*index*/) override {}
  void debug_group_end() override {}
  bool debug_capture_begin(const char * /*title*/) override { return false; }
  void debug_capture_end() override {}
  void *debug_capture_scope_create(const char * /*name*/) override { return nullptr; }
  bool debug_capture_scope_begin(void * /*scope*/) override { return false; }
  void debug_capture_scope_end(void * /*scope*/) override {}
  void debug_unbind_all_ubo() override {}
  void debug_unbind_all_ssbo() override {}
};

/* The context regions draw in, kept; a Recording's takes its place while it lives. */
static RecordContext &region_context()
{
  static RecordContext *context = nullptr;
  if (!context) {
    context = new RecordContext;
  }
  return *context;
}

static const RecordShader *bound_shader() { return static_cast<const RecordShader *>(Context::get()->shader); }
static const RecordStateManager &bound_state() { return *static_cast<const RecordStateManager *>(Context::get()->state_manager); }

void RecordImmediate::end()
{
  Vector<int> elements(vertex_idx);
  array_utils::fill_index_range<int>(elements);
  region_draw({prim_type, vertex_format, data_.data(), int(vertex_idx), std::move(elements), 1});
}

void RecordBatch::draw(int vertex_first, int vertex_count, int /*instance_first*/, int instance_count)
{
  const VertBuf *vertices = verts[0];
  if (!vertices) {
    /* Its shader makes the vertices (a node's sockets). */
    static const GPUVertFormat none = {};
    region_draw({prim_type, none, nullptr, 0, {}, instance_count});
    return;
  }
  Vector<int> elements(vertex_count);
  if (elem) {
    const void *indices = module_indices(*elem);
    for (const int i : elements.index_range()) {
      const int at = int(elem->index_start_get()) + vertex_first + i;
      elements[i] = int(elem->index_base_get()) +
                    int(elem->is_32bit() ? static_cast<const uint32_t *>(indices)[at] : static_cast<const uint16_t *>(indices)[at]);
    }
  }
  else {
    array_utils::fill_index_range<int>(elements, vertex_first);
  }
  region_draw({prim_type, vertices->format, const_cast<VertBuf *>(vertices)->data<uchar>().data(), int(vertices->vertex_len),
               std::move(elements), instance_count});
}

static const GPUVertAttr *attribute_find(const GPUVertFormat &format, const StringRefNull name)
{
  for (const int i : IndexRange(format.attr_len)) {
    for (const int n : IndexRange(format.attrs[i].name_len)) {
      if (name == GPU_vertformat_attr_name_get(&format, &format.attrs[i], n)) {
        return &format.attrs[i];
      }
    }
  }
  return nullptr;
}

bool RegionDraw::has(const StringRefNull name) const { return attribute_find(format, name) != nullptr; }

bool RegionDraw::attribute(const StringRefNull name, const int element, float4 &r_value) const
{
  const GPUVertAttr *attr = attribute_find(format, name);
  if (!attr) {
    return false;
  }
  const uchar *data = vertices;
  if (format.deinterleaved) {
    for (const GPUVertAttr *before = format.attrs; before != attr; before++) {
      data += before->type.size() * vertices_num;
    }
    data += attr->type.size() * elements[element];
  }
  else {
    data += int64_t(format.stride) * elements[element] + attr->offset;
  }
  r_value = float4(0.0f, 0.0f, 0.0f, 1.0f);
  for (const int c : IndexRange(std::min(attr->type.comp_len(), 4))) {
    switch (attr->type.comp_type()) {
      case GPU_COMP_F32:
        r_value[c] = reinterpret_cast<const float *>(data)[c];
        break;
      case GPU_COMP_U8:
        r_value[c] = data[c] / (attr->type.fetch_mode() == GPU_FETCH_INT_TO_FLOAT_UNIT ? 255.0f : 1.0f);
        break;
      case GPU_COMP_I32:
        r_value[c] = reinterpret_cast<const int *>(data)[c];
        break;
      case GPU_COMP_U32:
        r_value[c] = reinterpret_cast<const uint *>(data)[c];
        break;
      default:
        return false;
    }
  }
  return true;
}

StringRefNull region_shader() { return bound_shader() ? StringRefNull(bound_shader()->info_name()) : ""; }
Span<float> region_constant(const StringRefNull name) { return bound_shader() ? bound_shader()->constant(name) : Span<float>(); }
const void *region_uniform_buffer(const StringRefNull name)
{
  const ShaderInput *input = bound_shader() ? bound_shader()->interface->ubo_get(name) : nullptr;
  const RecordUniformBuf *buffer = input ? bound_state().uniform_buffers.lookup_default(input->binding, nullptr) : nullptr;
  return buffer ? buffer->bytes() : nullptr;
}

std::optional<RegionImage> region_image()
{
  const RecordTexture *texture = bound_state().first_texture;
  if (!texture || !texture->has_pixels()) {
    return std::nullopt;
  }
  return RegionImage{texture->size(), texture->is_linear(), texture->is_float()};
}
void region_image_sample(const Span<int> columns, const Span<int> rows, const int2 &mean, MutableSpan<float4> r_pixels)
{
  bound_state().first_texture->sample(columns, rows, mean, r_pixels);
}

RegionTarget region_target() { return static_cast<const RecordFrameBuffer *>(Context::get()->active_fb)->target; }

bool region_scissored() { return Context::get()->active_fb->scissor_test_get(); }

/* blender-port: gpu_init_exit.cc GPU_init, the part shaders are created from. */
static void create_infos_ensure()
{
  static const bool infos = (gpu_shader_create_info_init(), true);
  UNUSED_VARS(infos);
}

void region_begin(int winx, int winy)
{
  create_infos_ensure();
  RecordContext &context = region_context();
  immActivate();
  context.active_fb = context.back_left;
  for (FrameBuffer *fb : {context.back_left, context.front_left}) {
    fb->size_set(winx, winy);
    fb->viewport_reset();
    fb->scissor_reset();
    fb->scissor_test_set(true);
  }
  GPU_matrix_reset();
  GPU_line_width(1.0f);
  GPU_line_smooth(false);
  GPU_blend(GPU_BLEND_ALPHA);
}

void region_end() { region_context().texture_pool->reset(true); }

/* port-override: a storage buffer is not replayed; a recorded shader that uses one is listed as unsupported. A region's
 * draw reads it (region_storage_buffer). */
class RecordStorageBuf : public StorageBuf {
  Array<uchar> bytes_;

 public:
  RecordStorageBuf(size_t size, const char *name) : StorageBuf(size, name), bytes_(size, uchar(0)) {}
  void update(const void *data) override { memcpy(bytes_.data(), data, bytes_.size()); }
  void bind(int slot) override
  {
    if (record.context) {
      record.unsupported.add("storage buffer");
    }
    static_cast<RecordStateManager *>(Context::get()->state_manager)->storage_buffers.add_overwrite(slot, this);
  }
  const void *bytes() const { return bytes_.data(); }
  void unbind() override {}
  void clear(uint32_t /*clear_value*/) override {}
  void copy_sub(VertBuf * /*src*/, uint /*dst_offset*/, uint /*src_offset*/, uint /*copy_size*/) override {}
  void read(void *data) override
  {
    record.unsupported.add("storage buffer read");
    memset(data, 0, size_in_bytes_);
  }
  void async_flush_to_host() override {}
  void sync_as_indirect_buffer() override {}
};

const void *region_storage_buffer(const int slot)
{
  const RecordStorageBuf *buffer = bound_state().storage_buffers.lookup_default(slot, nullptr);
  return buffer ? buffer->bytes() : nullptr;
}

/* port-override: the module's GPU backend (GPU_BACKEND_NONE, as in background mode): vertex buffers are Blender's dummy
 * backend's, index buffers draw-mesh.cc's, everything else recorded. Shaders compile on the calling thread. */
class ModuleBackend : public GPUBackend {
 public:
  ModuleBackend()
  {
    GCaps.use_main_context_workaround = true;
    compiler_ = new ShaderCompiler();
  }
  VertBuf *vertbuf_alloc() override { return new DummyVertexBuffer; }
  IndexBuf *indexbuf_alloc() override { return module_index_buf_alloc(); }
  void init_resources() override {}
  void delete_resources() override {}
  void compute_dispatch(int x, int y, int z) override
  {
    Context &context = *Context::get();
    const RecordShader &shader = *static_cast<RecordShader *>(context.shader);
    const RecordStateManager &state = *static_cast<RecordStateManager *>(context.state_manager);
    command_add("{\"op\":\"dispatch\",\"shader\":" + quoted(shader.info_name()) + ",\"groups\":" +
                           json_list(Span<int>({x, y, z})) + ",\"push_constants\":" + shader.push_constants_json() +
                           ",\"samplers\":" + slots_json(state.samplers) + ",\"images\":" + slots_json(state.images) + "}");
  }
  void compute_dispatch_indirect(StorageBuf * /*indirect_buf*/) override { record.unsupported.add("indirect dispatch"); }
  Context *context_alloc(GHOST_IWindow * /*window*/, GHOST_IContext * /*context*/) override { return new RecordContext; }
  Batch *batch_alloc() override { return new RecordBatch; }
  Fence *fence_alloc() override { return nullptr; }
  FrameBuffer *framebuffer_alloc(const char *name) override { return new RecordFrameBuffer(name); }
  PixelBuffer *pixelbuf_alloc(size_t /*size*/) override { return nullptr; }
  QueryPool *querypool_alloc() override { return nullptr; }
  Shader *shader_alloc(const char *name) override { return new RecordShader(name); }
  Texture *texture_alloc(const char *name) override { return new RecordTexture(name); }
  TexturePool *texturepool_alloc() override { return new TexturePoolImpl; }
  UniformBuf *uniformbuf_alloc(size_t size, const char *name) override { return new RecordUniformBuf(size, name); }
  StorageBuf *storagebuf_alloc(size_t size, GPUUsageType /*usage*/, const char *name) override
  {
    return new RecordStorageBuf(size, name);
  }
  void shader_cache_dir_clear_old() override {}
  void render_begin() override {}
  void render_end() override {}
  void render_step(bool /*force_resource_release*/) override {}
};

GPUBackend *GPUBackend::get()
{
  static ModuleBackend backend;
  return &backend;
}

/* blender-port: gpu_context.cc Context methods, without procedural batches; the one context is the recording's, else the
 * regions'. */
Context::Context()
{
  thread_ = pthread_self();
  is_active_ = false;
  texture_pool = GPUBackend::get()->texturepool_alloc();
  context_id = Context::context_counter++;
}

Context::~Context()
{
  GPU_matrix_state_discard(matrix_state);
  delete state_manager;
  delete imm;
}

void Context::free_resources()
{
  active_fb = nullptr;
  delete back_left;
  delete front_left;
  back_left = front_left = nullptr;
  delete texture_pool;
  texture_pool = nullptr;
}

bool Context::is_active_on_thread() { return this == record.context; }

Context *Context::get() { return record.context ? record.context : &region_context(); }

Recording::Recording()
{
  create_infos_ensure();
  record.textures.clear();
  record.commands.clear();
  record.shaders.clear();
  record.data.clear();
  record.unsupported.clear();
  record.textures_made = 0;
  record.context = new RecordContext;
}

Recording::~Recording()
{
  record.context->texture_pool->reset(true);
  delete record.context;
  record.context = nullptr;
}

int Recording::id(const Texture *texture) { return static_cast<const RecordTexture *>(texture)->id; }

std::string Recording::json()
{
  auto list = [](const Span<std::string> items) {
    std::string text = "[";
    for (const int64_t i : items.index_range()) {
      text += (i ? "," : "") + items[i];
    }
    return text + "]";
  };
  Vector<std::string> unsupported;
  for (const std::string &what : record.unsupported) {
    unsupported.append(quoted(what));
  }
  return "{\"textures\":" + list(record.textures) + ",\"shaders\":" + json_object(record.shaders) + ",\"commands\":" +
         list(record.commands) + ",\"unsupported\":" + list(unsupported) + "}";
}

Span<uint8_t> Recording::data() { return record.data; }

}  // namespace blender::gpu

namespace blender {

using namespace gpu;

/* port-override: the active context is the recording's (gpu_context.cc keeps one per thread): a region's has no GPU to
 * offer, so code that asks for one works on the CPU. */
void GPU_context_active_set(GPUContext * /*ctx*/) {}
GPUContext *GPU_context_active_get() { return wrap(static_cast<Context *>(record.context)); }
/* port-override: the recording backend draws through no GHOST context, so it keeps none of the system's. */
void GPU_backend_ghost_system_set(GHOST_ISystem * /*ghost_system*/) {}
void GPU_context_begin_frame(GPUContext * /*ctx*/) {}
void GPU_context_end_frame(GPUContext * /*ctx*/) {}
void GPU_context_main_lock() {}
void GPU_context_main_unlock() {}
void GPU_render_begin() {}
void GPU_render_end() {}
void GPU_render_step(bool /*force_resource_release*/) {}

/* port-override: a region samples textures at their first level. */
void GPU_texture_update_mipmap_chain(gpu::Texture * /*texture*/) {}

/* port-override: a region is drawn with no window behind it (wm_draw.cc's GPUViewport): what the viewport holds under
 * the region is the region context's render frame buffer, drawn where the region's own is transparent. */
gpu::FrameBuffer *GPU_viewport_framebuffer_render_get(GPUViewport * /*viewport*/) { return static_cast<RecordContext *>(Context::get())->render_fb; }
gpu::FrameBuffer *GPU_viewport_framebuffer_overlay_get(GPUViewport * /*viewport*/) { return Context::get()->back_left; }
GPUViewport *GPU_viewport_create() { return nullptr; }
void GPU_viewport_free(GPUViewport * /*viewport*/) {}
void GPU_viewport_bind(GPUViewport * /*viewport*/, int /*view*/, const rcti * /*rect*/) {}
void GPU_viewport_unbind(GPUViewport * /*viewport*/) {}

/* port-override: a polyline shader draws lines as they are, not as the triangles its vertex stage makes of them
 * (polyline_draw_workaround). */
void GPU_batch_draw(gpu::Batch *batch) { GPU_batch_draw_range(batch, 0, 0); }
void GPU_batch_draw_range(gpu::Batch *batch, int vertex_first, int vertex_count)
{
  GPU_shader_bind(batch->shader);
  GPU_batch_draw_advanced(batch, vertex_first, vertex_count, 0, 0);
}

}  // namespace blender

namespace blender::gpu::shader {

/* port-override: the module ships no GLSL (gpu_shader_dependency.cc reads Blender's, built in); the replay resolves a
 * compute source's includes from the GLSL Bylonder ships (src/nodes/blender/gpu-library.js). */
BuiltinBits gpu_shader_dependency_get_builtins(const StringRefNull /*source_name*/) { return BuiltinBits::NONE; }

Span<ShaderCreateInfo::SharedVariable> gpu_shader_dependency_get_shared_variables(const StringRefNull /*source_name*/)
{
  return {};
}

Vector<StringRefNull> gpu_shader_dependency_get_resolved_source(const StringRefNull /*source_name*/,
                                                                const GeneratedSourceList & /*generated_sources*/,
                                                                const StringRefNull /*shader_name*/)
{
  return {};
}

bool gpu_shader_dependency_force_gpu_print_injection() { return false; }

}  // namespace blender::gpu::shader
