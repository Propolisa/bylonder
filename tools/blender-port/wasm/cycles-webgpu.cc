/* Cycles' WebGPU device, in the side module cycles.wasm: a GPU device as CUDA's is (device/cuda), whose queue runs the
 * kernels tools/cycles-webgpu makes from Cycles' own (kernel/device/gpu/kernel.h) in a worker that holds a WebGPU
 * device (src/render/cycles-webgpu/gpu-worker.js). WebGPU has no device addresses, so all device memory is one buffer,
 * the heap, and a device pointer is an offset in it; the kernels get each array's offset (offsets.h). The device
 * writes its commands to a channel in the module's shared memory, which the worker reads, and waits on the channel's
 * words for those whose answer it needs. */
#include <cstring>
#include <string>

#include "device/device.h"
#include "device/kernel.h"
#include "device/queue.h"

#include "kernel/integrator/state.h"
#include "kernel/types.h"

#include "util/log.h"
#include "util/set.h"
#include "util/time.h"
#include "util/string.h"

#include "../../cycles-webgpu/device/offsets.h"

/* threads.cc's futex wait, which spins on the page's thread and sleeps on the others; the worker's notify wakes it. */
extern "C" int __wrap___wasilibc_futex_wait(volatile void *addr, int op, int val, int64_t max_wait_ns);

CCL_NAMESPACE_BEGIN

namespace {

/* Commands, each a length then JSON text, written in order and read by the worker in order; gpu-worker.js reads the
 * fields at these offsets. */
struct Channel {
  int written = 0;
  int done = 0;
  /* The first command that failed, and why. */
  int failed = 0;
  /* The heap's size in MiB, which the worker sets as its WebGPU device allows. */
  int heap_mib = 0;
  /* Set by the worker when it starts, which it does where the browser has WebGPU. */
  int ready = 0;
  char error[1024] = {};
  char ring[1 << 20] = {};
};
static_assert(offsetof(Channel, error) == 20 && offsetof(Channel, ring) == 1044);

Channel channel;
uint32_t head = 0;
/* Bytes written since the worker was last seen to have read everything: at most half the ring, so a wrap never
 * overtakes what it has still to read. */
size_t unread = 0;
/* A device pointer is never 0: the heap's first block is not handed out. */
constexpr size_t HEAP_ALIGNMENT = 256;
/* Memory the kernels change atomically lives in a buffer of its own (Tint makes every access of a buffer with an
 * atomic in it atomic): its device pointers have this bit set, gpu-worker.js ATOMICS. */
constexpr uintptr_t ATOMICS = uintptr_t(1) << 31;
constexpr size_t ATOMICS_MIB = 256;
/* Word offset of a device pointer in its buffer, as the kernels take it. */
uint word_offset(const uintptr_t pointer)
{
  return uint((pointer & ~ATOMICS) / 4);
}
/* Cycles' memory that its GPU kernels change with atomics (counters, queues, the render buffers). */
bool is_atomic(const string &name)
{
  static const set<string> names = {"integrator_queue_counter",
                                    "integrator_shader_sort_counter",
                                    "integrator_shader_raytrace_sort_counter",
                                    "integrator_shader_mnee_sort_counter",
                                    "integrator_shader_sort_prefix_sum",
                                    "integrator_shader_sort_partition_key_offsets",
                                    "integrator_next_main_path_index",
                                    "integrator_next_shadow_path_index",
                                    "num_queued_paths",
                                    "num_active_pixels",
                                    "RenderBuffers"};
  return names.count(name) != 0;
}
constexpr uint32_t WRAP = 0xffffffffu;

/* Waits for command `seq`, at most `seconds` (no limit if negative); false if it timed out. */
bool wait_done(const int seq, const double seconds)
{
  const double until = time_dt() + seconds;
  for (int done; (done = __atomic_load_n(&channel.done, __ATOMIC_ACQUIRE)) < seq;) {
    if (seconds >= 0.0 && time_dt() > until) {
      return false;
    }
    __wrap___wasilibc_futex_wait(&channel.done, 0, done, seconds < 0.0 ? -1 : 100000000);
  }
  return true;
}

int wait_done(const int seq)
{
  wait_done(seq, -1.0);
  if (seq == channel.written) {
    unread = 0;
  }
  return __atomic_load_n(&channel.failed, __ATOMIC_ACQUIRE);
}

/* Writes a command and returns its number. */
int post(const string &json)
{
  const uint32_t size = uint32_t(json.size()), record = (4 + size + 3) & ~3u;
  if (unread + record > sizeof(channel.ring) / 2) {
    wait_done(channel.written);
  }
  if (head + record + 4 > sizeof(channel.ring)) {
    /* Back to the ring's start, which the worker follows when it reads this mark. */
    memcpy(channel.ring + head, &WRAP, 4);
    head = 0;
  }
  memcpy(channel.ring + head, &size, 4);
  memcpy(channel.ring + head + 4, json.data(), size);
  head += record;
  unread += record;
  const int seq = __atomic_add_fetch(&channel.written, 1, __ATOMIC_RELEASE);
  __builtin_wasm_memory_atomic_notify(&channel.written, 1);
  return seq;
}

string field(const char *key, const size_t value)
{
  return string_printf("\"%s\":%zu", key, value);
}

/* First-fit blocks of the heap, kept by offset. */
class HeapAllocator {
 public:
  void reset(const size_t size)
  {
    free_.clear();
    used_blocks_.clear();
    free_[HEAP_ALIGNMENT] = size - HEAP_ALIGNMENT;
    size_ = size;
    used_ = 0;
  }
  size_t alloc(size_t size)
  {
    size = align_up(max(size, size_t(1)), HEAP_ALIGNMENT);
    for (auto it = free_.begin(); it != free_.end(); ++it) {
      if (it->second < size) {
        continue;
      }
      const size_t offset = it->first, rest = it->second - size;
      free_.erase(it);
      if (rest) {
        free_[offset + size] = rest;
      }
      used_ += size;
      used_blocks_[offset] = size;
      return offset;
    }
    return 0;
  }
  void free(const size_t offset)
  {
    const auto block = used_blocks_.find(offset);
    if (block == used_blocks_.end()) {
      return;
    }
    const size_t size = block->second;
    used_blocks_.erase(block);
    used_ -= size;
    auto next = free_.emplace(offset, size).first;
    if (next != free_.begin()) {
      auto previous = std::prev(next);
      if (previous->first + previous->second == offset) {
        previous->second += size;
        free_.erase(next);
        next = previous;
      }
    }
    auto after = std::next(next);
    if (after != free_.end() && next->first + next->second == after->first) {
      next->second += after->second;
      free_.erase(after);
    }
  }
  size_t size_ = 0, used_ = 0;

 private:
  map<size_t, size_t> free_, used_blocks_;
};

/* Image textures in pages of a texture array, one array per format class (tools/cycles-webgpu/device/image.h): each
 * image shelf-packed with a one texel gutter of its edge texels around it. Pages are 4096 square, 8192 once an image
 * needs it (WebGPU's least maxTextureDimension2D); a page whose images are all freed is packed again from empty. */
class TextureAtlas {
 public:
  struct Place {
    int page = -1, x = 0, y = 0;
  };
  int size = 4096;

  /* The image's corner in its page, or page -1 if it cannot fit even an 8192 page; `grown` if pages became 8192. */
  Place alloc(const int width, const int height, bool &grown)
  {
    const int w = width + 2, h = height + 2;
    grown = false;
    if (w > size || h > size) {
      if (w > 8192 || h > 8192) {
        return {};
      }
      grown = size != 8192;
      size = 8192;
    }
    for (int page = 0;; page++) {
      if (page == int(pages_.size())) {
        pages_.emplace_back();
      }
      Page &p = pages_[page];
      for (Shelf &shelf : p.shelves) {
        if (shelf.height >= h && shelf.x + w <= size) {
          p.images++;
          const Place place = {page, shelf.x + 1, shelf.y + 1};
          shelf.x += w;
          return place;
        }
      }
      if (p.top + h <= size) {
        p.shelves.push_back({p.top, h, w});
        p.top += h;
        p.images++;
        return {page, 1, p.top - h + 1};
      }
    }
  }

  void free(const int page)
  {
    if (page >= 0 && page < int(pages_.size()) && --pages_[page].images == 0) {
      pages_[page] = Page();
    }
  }

 private:
  struct Shelf {
    int y, height, x;
  };
  struct Page {
    vector<Shelf> shelves;
    int top = 0, images = 0;
  };
  vector<Page> pages_;
};

/* An image's format class: its texture array's (gpu-worker.js FORMATS), or -1 for a type WebGPU textures do not hold. */
int format_class(const uint data_type)
{
  switch (data_type) {
    case IMAGE_DATA_TYPE_BYTE4:
      return 0;
    case IMAGE_DATA_TYPE_FLOAT4:
    case IMAGE_DATA_TYPE_HALF4:
    case IMAGE_DATA_TYPE_USHORT4:
      return 1;
    case IMAGE_DATA_TYPE_BYTE:
      return 2;
    case IMAGE_DATA_TYPE_FLOAT:
    case IMAGE_DATA_TYPE_HALF:
    case IMAGE_DATA_TYPE_USHORT:
      return 3;
    default:
      return -1;
  }
}

}  // namespace

class WebGPUDevice : public GPUDevice {
 public:
  WebGPUDevice(const DeviceInfo &info, Stats &stats, Profiler &profiler, const bool headless)
      : GPUDevice(info, stats, profiler, headless)
  {
    /* The worker's GPU may still be on its way; a page blocked in a script's render never lets it arrive. */
    const int init = post("{\"op\":\"init\"}");
    if (!wait_done(init, 10.0)) {
      set_error("WebGPU: the browser's GPU did not answer within 10 seconds (a script rendering on the page's thread holds it)");
    }
    else if (check(init)) {
      heap_.reset(size_t(channel.heap_mib) << 20);
      atomics_.reset(ATOMICS_MIB << 20);
    }
  }

  BVHLayoutMask get_bvh_layout_mask(uint /*kernel_features*/) const override
  {
    return BVH_LAYOUT_BVH2;
  }

  /* The kernels the scene's features use, as Cycles' adaptive compilation leaves out the rest: compiling a kernel is
   * the costly part of a WebGPU pipeline. */
  static bool kernel_used(const DeviceKernel kernel, const uint features)
  {
    switch (kernel) {
      case DEVICE_KERNEL_INTEGRATOR_INTERSECT_MNEE:
      case DEVICE_KERNEL_INTEGRATOR_SHADOW_PATH_MNEE_PENDING:
        return features & KERNEL_FEATURE_MNEE;
      case DEVICE_KERNEL_INTEGRATOR_INTERSECT_SUBSURFACE:
        return features & KERNEL_FEATURE_SUBSURFACE;
      case DEVICE_KERNEL_INTEGRATOR_INTERSECT_VOLUME_STACK:
      case DEVICE_KERNEL_INTEGRATOR_SHADE_VOLUME:
      case DEVICE_KERNEL_INTEGRATOR_SHADE_VOLUME_RAY_MARCHING:
      case DEVICE_KERNEL_SHADER_EVAL_VOLUME_DENSITY:
      case DEVICE_KERNEL_VOLUME_GUIDING_FILTER_X:
      case DEVICE_KERNEL_VOLUME_GUIDING_FILTER_Y:
        return features & KERNEL_FEATURE_VOLUME;
      case DEVICE_KERNEL_INTEGRATOR_SHADE_SURFACE_RAYTRACE:
        return features & KERNEL_FEATURE_NODE_RAYTRACE;
      case DEVICE_KERNEL_INTEGRATOR_INTERSECT_DEDICATED_LIGHT:
      case DEVICE_KERNEL_INTEGRATOR_SHADE_DEDICATED_LIGHT:
        return features & KERNEL_FEATURE_SHADOW_LINKING;
      case DEVICE_KERNEL_INTEGRATOR_INIT_FROM_BAKE:
        return features & KERNEL_FEATURE_BAKING;
      case DEVICE_KERNEL_INTEGRATOR_SHADOW_CATCHER_COUNT_POSSIBLE_SPLITS:
        return features & KERNEL_FEATURE_SHADOW_CATCHER;
      case DEVICE_KERNEL_SHADER_EVAL_CURVE_SHADOW_TRANSPARENCY:
        return features & KERNEL_FEATURE_HAIR;
      default:
        return true;
    }
  }

  bool load_kernels(const uint kernel_features) override
  {
    string names;
    for (int kernel = 0; kernel < DEVICE_KERNEL_NUM; kernel++) {
      if (kernel_used(DeviceKernel(kernel), kernel_features)) {
        names += string_printf("%s\"%s\"", names.empty() ? "" : ",", device_kernel_as_string(DeviceKernel(kernel)));
      }
    }
    return check(post(string_printf("{\"op\":\"load\",\"kernels\":[%s]}", names.c_str())));
  }

  /* Waits for command `seq`; false, with the device's error set, if any command failed. */
  bool check(const int seq)
  {
    if (wait_done(seq) && !have_error()) {
      set_error(string("WebGPU: ") + channel.error);
    }
    return !have_error();
  }

  void mem_alloc(device_memory &mem) override
  {
    allocating_atomics_ = is_atomic(mem.log_name());
    generic_alloc(mem);
    allocating_atomics_ = false;
  }

  void mem_copy_to(device_memory &mem) override
  {
    if (mem.type == MEM_GLOBAL) {
      global_copy_to(mem);
    }
    else if (mem.type == MEM_IMAGE_TEXTURE) {
      image_copy_to(static_cast<device_image &>(mem));
    }
    else {
      if (!mem.device_pointer) {
        mem_alloc(mem);
      }
      generic_copy_to(mem);
    }
  }

  void mem_move_to_host(device_memory & /*mem*/) override {}

  void mem_copy_from(device_memory &mem, const size_t y, size_t w, const size_t h, size_t elem) override
  {
    if (mem.host_pointer && mem.device_pointer) {
      const size_t offset = elem * y * w;
      read(mem.device_pointer + offset, static_cast<char *>(mem.host_pointer) + offset, elem * w * h);
    }
  }

  void read(const device_ptr from, void *to, const size_t size)
  {
    check(post(string_printf("{\"op\":\"read\",%s,%s,%s}",
                             field("from", from).c_str(),
                             field("to", uintptr_t(to)).c_str(),
                             field("size", size).c_str())));
  }

  void zero(const device_ptr at, const size_t size)
  {
    post(string_printf("{\"op\":\"zero\",%s,%s}", field("at", at).c_str(), field("size", size).c_str()));
  }

  void mem_zero(device_memory &mem) override
  {
    if (!mem.device_pointer) {
      mem_alloc(mem);
    }
    if (mem.device_pointer) {
      zero(mem.device_pointer, mem.memory_size());
    }
  }

  void mem_free(device_memory &mem) override
  {
    if (mem.type == MEM_IMAGE_TEXTURE) {
      image_free(static_cast<device_image &>(mem));
    }
    else {
      generic_free(mem);
    }
  }

  device_ptr mem_alloc_sub_ptr(device_memory &mem, const size_t offset, size_t /*size*/) override
  {
    return mem.device_pointer + mem.memory_elements_size(offset);
  }

  /* KernelData, the integrator state's arrays and each data array's place, as the kernels find them (offsets.h). */
  void const_copy_to(const char *name, void *host, const size_t size) override
  {
    if (strcmp(name, "data") == 0) {
      write_buffer("data", host, size);
      return;
    }
    if (strcmp(name, "integrator_state") == 0) {
      const IntegratorStateOffsets offsets = state_offsets(*static_cast<const IntegratorStateGPU *>(host));
      write_buffer("state", &offsets, sizeof(offsets));
      return;
    }
#define KERNEL_DATA_ARRAY(type, data_name) \
  if (strcmp(name, #data_name) == 0) { \
    data_offsets_.data_name = word_offset(*static_cast<const device_ptr *>(host)); \
    write_buffer("offsets", &data_offsets_, sizeof(data_offsets_)); \
    return; \
  }
#include "kernel/data_arrays.h"
#undef KERNEL_DATA_ARRAY
  }

  void global_copy_to(device_memory &mem)
  {
    if (!mem.device_pointer) {
      mem_alloc(mem);
    }
    generic_copy_to(mem);
    const_copy_to(mem.global_name(), &mem.device_pointer, sizeof(mem.device_pointer));
  }

  /* An image's pixels in its format's texture array, copied by the worker at once; its texture object says where
   * (image.h): low word its info's index, page, format and page size, high word its corner in the page. */
  void image_copy_to(device_image &mem)
  {
    const int format = format_class(mem.info.data_type);
    const int width = int(mem.info.width), height = int(max(mem.info.height, 1u));
    if (format < 0) {
      set_error(string_printf("WebGPU: image %s is of a type WebGPU textures do not hold", mem.log_name().c_str()));
      return;
    }
    const thread_scoped_lock lock(image_info_mutex);
    TextureAtlas &atlas = atlases_[format];
    auto placed = images_.find(mem.image_info_id);
    if (placed != images_.end() && (placed->second.width != width || placed->second.height != height)) {
      atlas.free(placed->second.place.page);
      images_.erase(placed);
      placed = images_.end();
    }
    if (placed == images_.end()) {
      bool grown;
      const TextureAtlas::Place place = atlas.alloc(width, height, grown);
      if (place.page < 0) {
        set_error(string_printf("WebGPU: image %s is larger than a texture holds", mem.log_name().c_str()));
        return;
      }
      placed = images_.emplace(mem.image_info_id, Placed{format, width, height, place}).first;
      if (grown) {
        for (const auto &[id, image] : images_) {
          if (image.format == format) {
            image_info[id].data = texture_object(id, image, atlas.size);
          }
        }
      }
      mem.device_pointer = device_ptr(mem.image_info_id) + 1;
      mem.device_size = mem.memory_size();
      stats.mem_alloc(mem.device_size);
    }
    const Placed &image = placed->second;
    check(post(string_printf("{\"op\":\"texture\",%s,%s,%s,%s,%s,%s,%s,%s,%s}",
                             field("format", format).c_str(),
                             field("page", image.place.page).c_str(),
                             field("size", atlas.size).c_str(),
                             field("x", image.place.x).c_str(),
                             field("y", image.place.y).c_str(),
                             field("width", width).c_str(),
                             field("height", height).c_str(),
                             field("data_type", mem.info.data_type).c_str(),
                             field("from", uintptr_t(mem.host_pointer)).c_str())));
    KernelImageInfo info = mem.info;
    info.data = texture_object(mem.image_info_id, image, atlas.size);
    if (mem.image_info_id >= image_info.size()) {
      image_info.host_only_resize(max(size_t(mem.image_info_id) + 128, image_info.size() * 2));
    }
    image_info[mem.image_info_id] = info;
    need_image_info = true;
  }

  void image_free(device_image &mem)
  {
    if (!mem.device_pointer) {
      return;
    }
    const thread_scoped_lock lock(image_info_mutex);
    const auto placed = images_.find(mem.image_info_id);
    if (placed != images_.end()) {
      atlases_[placed->second.format].free(placed->second.place.page);
      images_.erase(placed);
    }
    image_info[mem.image_info_id] = KernelImageInfo();
    stats.mem_free(mem.device_size);
    mem.device_pointer = 0;
    mem.device_size = 0;
  }

  void get_device_memory_info(size_t &total, size_t &free) override
  {
    total = heap_.size_ + atomics_.size_;
    free = total - heap_.used_ - atomics_.used_;
  }

  bool alloc_device(void *&device_pointer, const size_t size) override
  {
    device_pointer = reinterpret_cast<void *>(allocating_atomics_ ? atomics_.alloc(size) | ATOMICS : heap_.alloc(size));
    return device_pointer != nullptr;
  }

  void free_device(void *device_pointer) override
  {
    const uintptr_t pointer = uintptr_t(device_pointer);
    (pointer & ATOMICS ? atomics_ : heap_).free(pointer & ~ATOMICS);
  }

  bool shared_alloc(void *& /*shared_pointer*/, const size_t /*size*/) override
  {
    return false;
  }
  void shared_free(void * /*shared_pointer*/) override {}
  void *shared_to_device_pointer(const void * /*shared_pointer*/) override
  {
    return nullptr;
  }

  void copy_host_to_device(void *device_pointer, void *host_pointer, const size_t size) override
  {
    write(uintptr_t(device_pointer), host_pointer, size);
  }

  /* A copy the worker makes at once, from the host's memory, before the device goes on. */
  void write(const device_ptr to, const void *from, const size_t size)
  {
    check(post(string_printf("{\"op\":\"write\",%s,%s,%s}",
                             field("to", to).c_str(),
                             field("from", uintptr_t(from)).c_str(),
                             field("size", size).c_str())));
  }

  void write_buffer(const char *buffer, const void *from, const size_t size)
  {
    check(post(string_printf("{\"op\":\"write\",\"buffer\":\"%s\",%s,%s}",
                             buffer,
                             field("from", uintptr_t(from)).c_str(),
                             field("size", size).c_str())));
  }

  unique_ptr<DeviceQueue> gpu_queue_create() override;

 private:
  static IntegratorStateOffsets state_offsets(const IntegratorStateGPU &state)
  {
    IntegratorStateOffsets offsets = {};
    const auto word = [](const void *pointer) { return word_offset(uintptr_t(pointer)); };
    /* As PathTraceWorkGPU::alloc_integrator_soa walks the state, arrays of structs one element at a time. */
#define KERNEL_STRUCT_BEGIN(name) for (int array_index = 0;; array_index++) {
#define KERNEL_STRUCT_BEGIN_PACKED(parent_struct, feature) KERNEL_STRUCT_BEGIN(parent_struct)
#define KERNEL_STRUCT_MEMBER(parent_struct, type, name, feature) \
  offsets.parent_struct.name = word(state.parent_struct.name);
#define KERNEL_STRUCT_MEMBER_PACKED KERNEL_STRUCT_MEMBER
#define KERNEL_STRUCT_ARRAY_MEMBER(parent_struct, type, name, feature) \
  offsets.parent_struct[array_index].name = word(state.parent_struct[array_index].name);
#define KERNEL_STRUCT_END(name) \
  (void)array_index; \
  break; \
  }
#define KERNEL_STRUCT_END_ARRAY(name, cpu_array_size, gpu_array_size) \
  if (array_index >= gpu_array_size - 1) { \
    break; \
  } \
  }
#define KERNEL_STRUCT_VOLUME_STACK_SIZE MAX_VOLUME_STACK_SIZE
#include "kernel/integrator/shadow_state_template.h"
#include "kernel/integrator/state_template.h"
#undef KERNEL_STRUCT_BEGIN
#undef KERNEL_STRUCT_BEGIN_PACKED
#undef KERNEL_STRUCT_MEMBER
#undef KERNEL_STRUCT_MEMBER_PACKED
#undef KERNEL_STRUCT_ARRAY_MEMBER
#undef KERNEL_STRUCT_END
#undef KERNEL_STRUCT_END_ARRAY
#undef KERNEL_STRUCT_VOLUME_STACK_SIZE
    offsets.queue_counter = word(state.queue_counter);
    for (int i = 0; i < DEVICE_GPU_KERNEL_INTEGRATOR_NUM; i++) {
      offsets.sort_key_counter[i] = word(state.sort_key_counter[i]);
    }
    offsets.next_shadow_path_index = word(state.next_shadow_path_index);
    offsets.next_main_path_index = word(state.next_main_path_index);
    offsets.sort_partition_key_offsets = word(state.sort_partition_key_offsets);
    offsets.sort_partition_divisor = uint(state.sort_partition_divisor);
    return offsets;
  }

  struct Placed {
    int format, width, height;
    TextureAtlas::Place place;
  };
  static uint64_t texture_object(const uint id, const Placed &image, const int page_size)
  {
    const uint64_t low = (id & 0xffffu) | (uint64_t(image.place.page) << 16) | (uint64_t(image.format) << 28) |
                         (uint64_t(page_size == 8192) << 30);
    return low | (uint64_t(image.place.x | (image.place.y << 16)) << 32);
  }

  HeapAllocator heap_, atomics_;
  bool allocating_atomics_ = false;
  KernelDataOffsets data_offsets_ = {};
  TextureAtlas atlases_[4];
  map<uint, Placed> images_;
};

class WebGPUDeviceQueue : public DeviceQueue {
 public:
  explicit WebGPUDeviceQueue(WebGPUDevice *device) : DeviceQueue(device), webgpu_(device) {}

  int num_concurrent_states(const size_t state_size) const override
  {
    /* A quarter of the heap for the integrator state, at most as many paths as CUDA keeps busy. */
    size_t total, free;
    webgpu_->get_device_memory_info(total, free);
    return int(std::min(std::max(total / 4 / std::max(state_size, size_t(1)), size_t(1024)), size_t(1 << 20)));
  }

  int num_concurrent_busy_states(const size_t state_size) const override
  {
    return num_concurrent_states(state_size) / 4;
  }

  void init_execution() override
  {
    webgpu_->load_image_info(this);
    synchronize();
  }

  void load_image_info() override
  {
    webgpu_->load_image_info(this);
  }

  /* The kernel's arguments by kind, in order: device pointers (heap offsets), 32-bit scalars (as their bits), and
   * structs (their bytes as hex). */
  bool enqueue(const DeviceKernel kernel, const int work_size, const DeviceKernelArguments &args) override
  {
    if (webgpu_->have_error()) {
      return false;
    }
    webgpu_->load_image_info(this);
    string list;
    for (size_t i = 0; i < args.count; i++) {
      list += i ? "," : "";
      switch (args.types[i]) {
        case DeviceKernelArguments::POINTER:
          list += string_printf("[\"p\",%llu]", (unsigned long long)*static_cast<const device_ptr *>(args.values[i]));
          break;
        case DeviceKernelArguments::INT32:
        case DeviceKernelArguments::FLOAT32:
          list += string_printf("[\"w\",%u]", *static_cast<const uint32_t *>(args.values[i]));
          break;
        default: {
          list += "[\"b\",\"";
          for (size_t byte = 0; byte < args.sizes[i]; byte++) {
            list += string_printf("%02x", static_cast<const uint8_t *>(args.values[i])[byte]);
          }
          list += "\"]";
        }
      }
    }
    post(string_printf("{\"op\":\"dispatch\",\"kernel\":\"%s\",\"size\":%d,\"args\":[%s]}",
                       device_kernel_as_string(kernel),
                       work_size,
                       list.c_str()));
    return true;
  }

  bool synchronize() override
  {
    return webgpu_->check(post("{\"op\":\"sync\"}"));
  }

  void zero_to_device(device_memory &mem) override
  {
    if (mem.memory_size() == 0) {
      return;
    }
    if (!mem.device_pointer) {
      webgpu_->mem_alloc(mem);
    }
    webgpu_->zero(mem.device_pointer, mem.memory_size());
  }

  void copy_to_device(device_memory &mem) override
  {
    if (mem.memory_size() == 0) {
      return;
    }
    if (mem.type == MEM_GLOBAL) {
      webgpu_->global_copy_to(mem);
      return;
    }
    if (!mem.device_pointer) {
      webgpu_->mem_alloc(mem);
    }
    webgpu_->write(mem.device_pointer, mem.host_pointer, mem.memory_size());
  }

  void copy_from_device(device_memory &mem) override
  {
    if (mem.memory_size()) {
      webgpu_->read(mem.device_pointer, mem.host_pointer, mem.memory_size());
    }
  }

  void *copy_from_device_synchronized(device_memory &mem, vector<uint8_t> &storage) override
  {
    if (mem.memory_size() == 0) {
      return nullptr;
    }
    storage.resize(mem.memory_size());
    webgpu_->read(mem.device_pointer, storage.data(), mem.memory_size());
    return storage.data();
  }

 private:
  WebGPUDevice *webgpu_;
};

unique_ptr<DeviceQueue> WebGPUDevice::gpu_queue_create()
{
  return make_unique<WebGPUDeviceQueue>(this);
}

/* The one WebGPU device, the worker's, once it runs. */
void device_webgpu_info(vector<DeviceInfo> &devices)
{
  if (!__atomic_load_n(&channel.ready, __ATOMIC_ACQUIRE)) {
    return;
  }
  DeviceInfo info;
  info.type = DEVICE_WEBGPU;
  info.description = "WebGPU";
  info.id = "WEBGPU_0";
  info.has_gpu_queue = true;
  info.has_nanovdb = false;
  info.has_osl = false;
  info.has_mnee_ = false;
  info.denoisers = DENOISER_NONE;
  devices.push_back(info);
}

unique_ptr<Device> device_webgpu_create(const DeviceInfo &info, Stats &stats, Profiler &profiler, bool headless)
{
  return make_unique<WebGPUDevice>(info, stats, profiler, headless);
}

CCL_NAMESPACE_END

/* Where the worker finds the channel (src/render/cycles-webgpu/gpu-worker.js). */
extern "C" __attribute__((export_name("cycles_webgpu_channel"))) void *cycles_webgpu_channel()
{
  return &ccl::channel;
}
