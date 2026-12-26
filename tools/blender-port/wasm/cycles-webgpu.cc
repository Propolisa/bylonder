/* Cycles' WebGPU device, in the side module cycles.wasm: a GPU device as CUDA's is (device/cuda), whose queue runs the
 * kernels tools/blender-port/cycles-webgpu makes from Cycles' own (kernel/device/gpu/kernel.h) in a worker that holds a
 * WebGPU device (src/render/cycles-webgpu/gpu-worker.js). WebGPU has no device addresses, so device memory is a few
 * buffers and a device pointer says which and where in it. The device writes its commands to a channel in the module's
 * shared memory, which the worker reads, and waits on the channel's words for those whose answer it needs. */
#include <algorithm>
#include <cstring>
#include <string>

#include "device/device.h"
#include "device/kernel.h"
#include "device/queue.h"

#include "integrator/denoiser.h"
#include "integrator/path_trace_work_gpu.h"

#include "kernel/integrator/state.h"
#include "kernel/types.h"

#include "scene/film.h"
#include "scene/scene.h"

#include "session/buffers.h"

#include "util/log.h"
#include "util/set.h"
#include "util/string.h"
#include "util/thread.h"
#include "util/time.h"

#include "../cycles-webgpu/device/closures.h"
#include "../cycles-webgpu/device/params.h"
#include "../deps/oidn/webgpu/webgpu_queue.h"

#include "kernel/svm/node_types.h"

/* threads.cc's futex wait, which spins on the page's thread and sleeps on the others; the worker's notify wakes it. */
#ifndef __wrap___wasilibc_futex_wait
extern "C" int __wrap___wasilibc_futex_wait(volatile void *addr, int op, int val, int64_t max_wait_ns);
#endif

CCL_NAMESPACE_BEGIN

/* Set by a caller whose sessions take the CPU (cycles-view.cc, blender/python.cpp bake_func), and by one whose sessions
 * are a 3D View's, which the page's thread waits for as the view moves (cycles-view.cc). */
thread_local bool device_webgpu_withheld = false;
thread_local bool device_webgpu_view = false;

namespace {

/* The most devices at once: a render's, and one for each 3D View. */
constexpr int MAX_DEVICES = 8;
/* Commands, each a length then JSON text, in the order written; the worker (gpu-worker.js) and the page (device.js) read
 * the fields at these offsets. */
struct Channel {
  /* Commands written, and those the worker has read, whose room in the ring is free again. */
  int written = 0;
  int taken = 0;
  /* What the worker's WebGPU device allows a buffer, in MiB, and the most paths to trace at once on its GPU. */
  int heap_mib = 0;
  int paths = 0;
  /* The worker has a WebGPU device, and the page keeps it from renders. */
  int ready = 0;
  int withheld = 0;
  /* A device stopped since the page last asked, for the reason in `error`. */
  int stopped = 0;
  /* Of each device: its commands done, whether one failed, and whether its session ends (cancel). */
  int done[MAX_DEVICES] = {};
  int failed[MAX_DEVICES] = {};
  int cancelled[MAX_DEVICES] = {};
  char error[1024] = {};
  char ring[1 << 20] = {};
};
static_assert(offsetof(Channel, done) == 28 && offsetof(Channel, error) == 124 && offsetof(Channel, ring) == 1148);

Channel channel;
/* The commands written for each device, and the devices there are. */
int posted[MAX_DEVICES] = {};
bool taken[MAX_DEVICES] = {};
/* The renders' and the 3D Views' sessions write to it, each from its threads. */
thread_mutex writing;
uint32_t head = 0;
/* Bytes written since the worker was last seen to have read everything: at most half the ring, so a wrap never
 * overtakes what it has still to read. */
size_t unread = 0;
/* A device pointer is never 0: the heap's first block is not handed out. */
constexpr size_t HEAP_ALIGNMENT = 256;
/* Device memory is four buffers, told apart by a device pointer's upper bits (gpu-worker.js SPACES): the heap, the
 * scene's arrays, which kernels only read, what kernels change atomically, as WGSL makes every access of a buffer with an
 * atomic in it atomic, and the images' pixels. */
enum Space { HEAP, SCENE, ATOMICS, IMAGES, NUM_SPACES };
constexpr int SPACE_SHIFT = 30;
constexpr uintptr_t OFFSET_MASK = (uintptr_t(1) << SPACE_SHIFT) - 1;
/* Word offset of a device pointer in its buffer, as the kernels take it. */
uint word_offset(const uintptr_t pointer)
{
  return uint((pointer & OFFSET_MASK) / 4);
}
Space space_of(device_memory &mem)
{
  /* Cycles' memory that its GPU kernels change with atomics (counters, queues, the render buffers), and what the
   * denoiser reads beside the render buffers. */
  static const set<string> atomics = {"integrator_queue_counter",
                                      "integrator_shader_sort_counter",
                                      "integrator_shader_raytrace_sort_counter",
                                      "integrator_shader_mnee_sort_counter",
                                      "integrator_shader_sort_prefix_sum",
                                      "integrator_shader_sort_partition_key_offsets",
                                      "integrator_next_main_path_index",
                                      "integrator_next_shadow_path_index",
                                      "num_queued_paths",
                                      "num_active_pixels",
                                      "RenderBuffers",
                                      "denoiser guiding passes buffer"};
  /* The scene's arrays that kernels write (data_arrays.h KERNEL_DATA_ARRAY_WRITABLE). */
  static const set<string> written = {"image_texture_tile_descriptors", "image_texture_tile_access_state"};
  const string name = mem.log_name();
  return mem.type == MEM_IMAGE_TEXTURE ? IMAGES : atomics.count(name) ? ATOMICS : mem.type == MEM_GLOBAL && !written.count(name) ? SCENE : HEAP;
}
constexpr uint32_t WRAP = 0xffffffffu;

/* Waits until a counter of the channel's reaches `count`, at most `seconds` (no limit if negative); false if it timed
 * out. */
bool wait_for(int &counter, const int count, const double seconds = -1.0)
{
  const double until = time_dt() + seconds;
  for (int value; (value = __atomic_load_n(&counter, __ATOMIC_ACQUIRE)) < count;) {
    if (seconds >= 0.0 && time_dt() > until) {
      return false;
    }
    __wrap___wasilibc_futex_wait(&counter, 0, value, seconds < 0.0 ? -1 : 100000000);
  }
  return true;
}

/* Writes a command of a device and returns its number among the device's. */
int post(const int device, const string &json)
{
  const thread_scoped_lock lock(writing);
  const uint32_t size = uint32_t(json.size()), record = (4 + size + 3) & ~3u;
  if (unread + record > sizeof(channel.ring) / 2) {
    wait_for(channel.taken, channel.written);
  }
  if (__atomic_load_n(&channel.taken, __ATOMIC_ACQUIRE) == channel.written) {
    unread = 0;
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
  __atomic_add_fetch(&channel.written, 1, __ATOMIC_RELEASE);
  __builtin_wasm_memory_atomic_notify(&channel.written, 1);
  return ++posted[device];
}

/* A free place among the devices, or -1. */
int take_place()
{
  const thread_scoped_lock lock(writing);
  for (int device = 0; device < MAX_DEVICES; device++) {
    if (!taken[device]) {
      taken[device] = true;
      return device;
    }
  }
  return -1;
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
    used_ = top_ = 0;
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
      top_ = max(top_, offset + size);
      used_blocks_[offset] = size;
      return offset;
    }
    return 0;
  }
  bool has_room(const size_t size) const
  {
    return std::any_of(free_.begin(), free_.end(), [&](const auto &block) { return block.second >= align_up(size, HEAP_ALIGNMENT); });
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
  /* `top_` is the end of what was ever handed out: the buffer the worker keeps is that large. */
  size_t size_ = 0, used_ = 0, top_ = 0;

 private:
  map<size_t, size_t> free_, used_blocks_;
};

}  // namespace

class WebGPUDevice : public GPUDevice {
 public:
  WebGPUDevice(const DeviceInfo &info, Stats &stats, Profiler &profiler, const bool headless)
      : GPUDevice(info, stats, profiler, headless)
  {
    if (number_ < 0) {
      set_error(string_printf("WebGPU: more than %d renders and views at once", MAX_DEVICES));
      return;
    }
    const int init = send(string_printf("\"op\":\"init\",%s,%s,%s",
                                        field("view", device_webgpu_view).c_str(),
                                        field("layout", kernel_params_layout()).c_str(),
                                        field("params", sizeof(KernelParamsWebGPU)).c_str()));
    if (!wait_for(channel.done[number_], init, 10.0)) {
      set_error("WebGPU: the browser's GPU did not answer within 10 seconds");
    }
    else if (check(init)) {
      for (HeapAllocator &memory : memory_) {
        memory.reset(size_t(channel.heap_mib) << 20);
      }
    }
  }

  ~WebGPUDevice() override
  {
    /* While it can still be freed on this device, as CUDA's does. */
    image_info.free();
    if (number_ >= 0) {
      send("\"op\":\"free\"");
      const thread_scoped_lock lock(writing);
      taken[number_] = false;
    }
  }

  /* What stops the device is told the page as well, which takes the scene to the CPU (cycles-webgpu/device.js), but for
   * one that only denoises what the CPU renders (OIDNDenoiserGPU). */
  void set_error(const string &error) override
  {
    if (!have_error() && (renders || !memory_[HEAP].size_)) {
      const thread_scoped_lock lock(writing);
      channel.error[error.copy(channel.error, sizeof(channel.error) - 1)] = 0;
      __atomic_store_n(&channel.stopped, 1, __ATOMIC_RELEASE);
    }
    GPUDevice::set_error(error);
  }

  /* The session ends: what it still waits for, a kernel that compiles, is not run any more (gpu-worker.js dispatch). */
  void cancel() override
  {
    if (number_ >= 0) {
      __atomic_store_n(&channel.cancelled[number_], 1, __ATOMIC_RELEASE);
      __builtin_wasm_memory_atomic_notify(&channel.cancelled[number_], -1);
    }
  }

  /* Posts a command for this device, which one that has no place among the devices takes as done. */
  int send(const string &fields)
  {
    return number_ < 0 ? 0 : post(number_, string_printf("{\"on\":%d,%s}", number_, fields.c_str()));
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
    /* The denoiser's, asked for beside the scene's (Denoiser::load_kernels). A device that has stopped says so when it is to
     * denoise, where the CPU takes over. */
    if (kernel_features == KERNEL_FEATURE_DENOISING) {
      send("\"op\":\"denoiser\"");
      return true;
    }
    if (kernel_features & KERNEL_FEATURE_OSL_CAMERA) {
      set_error("WebGPU: a Custom camera is an Open Shading Language shader, which only the CPU runs");
      return false;
    }
    string names;
    for (int kernel = 0; kernel < DEVICE_KERNEL_NUM; kernel++) {
      if (kernel_used(DeviceKernel(kernel), kernel_features)) {
        names += string_printf("%s\"%s\"", names.empty() ? "" : ",", device_kernel_as_string(DeviceKernel(kernel)));
      }
    }
    return check(send(string_printf("\"op\":\"load\",\"kernels\":[%s]", names.c_str())));
  }

  /* Waits for command `seq`; false, with the device's error set, if any command failed. */
  bool check(const int seq)
  {
    if (number_ >= 0) {
      wait_for(channel.done[number_], seq);
      if (__atomic_load_n(&channel.failed[number_], __ATOMIC_ACQUIRE) && !have_error()) {
        set_error(string("WebGPU: ") + channel.error);
      }
    }
    return !have_error();
  }

  void mem_alloc(device_memory &mem) override
  {
    space_ = space_of(mem);
    /* Integrator state of 8 and 16 bits takes a word on the device (sources.mjs): WGSL stores no less. */
    const size_t element = datatype_size(mem.data_type);
    const bool narrow = element < 4 && mem.log_name().find("integrator_state_") != string::npos;
    generic_alloc(mem, narrow ? mem.memory_size() * (4 / element - 1) : 0);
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
    read_later(from, to, size);
    synchronize();
  }

  /* What the memory holds between the commands before and after, which the host has from the next synchronize() on. */
  void read_later(const device_ptr from, void *to, const size_t size)
  {
    send(string_printf("\"op\":\"read\",%s,%s,%s",
                       field("from", from).c_str(),
                       field("to", uintptr_t(to)).c_str(),
                       field("size", size).c_str()));
  }

  bool synchronize()
  {
    return check(send("\"op\":\"sync\""));
  }

  /* From here on nothing more is launched, nor read back, once `unwanted` is true; null for all is wanted. */
  void watch(const bool *unwanted)
  {
    send(string_printf("\"op\":\"watch\",%s", field("flag", uintptr_t(unwanted)).c_str()));
  }

  /* Waits for the denoiser's commands. A moved view the worker sees itself (watch); a render that ends asks the denoiser,
   * and the device drops the denoise alone: the render is still read from it, and with Persistent Data the next one runs
   * on it. */
  bool synchronize(const Denoiser &denoiser)
  {
    const int last = send("\"op\":\"sync\"");
    bool dropped = false;
    while (!have_error() && !wait_for(channel.done[number_], last, 0.1)) {
      if (denoiser.is_cancelled() && !(denoiser.cancel_requested && *denoiser.cancel_requested)) {
        cancel();
        dropped = true;
      }
    }
    if (dropped) {
      __atomic_store_n(&channel.cancelled[number_], 0, __ATOMIC_RELEASE);
    }
    return check(last);
  }

  /* The denoiser's tensors' buffer, made anew with `size` bytes (none for 0); false without the memory. */
  bool reserve_tensors(const size_t size)
  {
    bool made = false;
    return check(send(string_printf("\"op\":\"tensors\",%s,%s", field("size", size).c_str(), field("made", uintptr_t(&made)).c_str()))) && made;
  }

  /* Memory for the denoiser's weights; without any the device has stopped, and nothing uses the place. */
  void *alloc_weights(const size_t size)
  {
    space_ = HEAP;
    void *pointer = nullptr;
    return alloc_device(pointer, size) ? pointer : reinterpret_cast<void *>(4);
  }

  void zero(const device_ptr at, const size_t size)
  {
    if (!have_error()) {
      send(string_printf("\"op\":\"zero\",%s,%s", field("at", at).c_str(), field("size", size).c_str()));
    }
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

  /* KernelData, the integrator state and the data arrays' places in the launch's constants, pointers as the kernels take
   * them: word offsets. */
  void const_copy_to(const char *name, void *host, const size_t size) override
  {
    if (strcmp(name, "data") == 0) {
      params_.data = *static_cast<const KernelData *>(host);
      params_.data.WEBGPU_LIGHT_BITS = int(lights_used_[0] | lights_used_[1] | lights_used_[2]);
      write_params(&params_.data, size);
      return;
    }
    if (strcmp(name, "integrator_state") == 0) {
      params_.integrator_state = *static_cast<const IntegratorStateGPU *>(host);
      uint *pointers = reinterpret_cast<uint *>(&params_.integrator_state);
      for (size_t i = 0; i < offsetof(IntegratorStateGPU, sort_partition_divisor) / sizeof(uint); i++) {
        pointers[i] = word_offset(pointers[i]);
      }
      write_params(&params_.integrator_state, size);
      return;
    }
#define KERNEL_DATA_ARRAY(type, data_name) \
  if (strcmp(name, #data_name) == 0) { \
    *reinterpret_cast<uint *>(&params_.data_name) = word_offset(uintptr_t(*static_cast<const device_ptr *>(host))); \
    write_params(&params_.data_name, sizeof(uint)); \
    return; \
  }
#include "kernel/data_arrays.h"
#undef KERNEL_DATA_ARRAY
  }

  void global_copy_to(device_memory &mem)
  {
    /* Images in the tiles of Cycles' texture cache, which overrides/image.h does not read. */
    if (mem.data_size && strcmp(mem.global_name(), "image_texture_tile_descriptors") == 0) {
      set_error("WebGPU: the render's Texture Cache is for the CPU only");
      return;
    }
    if (!mem.device_pointer) {
      mem_alloc(mem);
    }
    generic_copy_to(mem);
    const_copy_to(mem.global_name(), &mem.device_pointer, sizeof(mem.device_pointer));
    note_lights(mem);
  }

  /* The kinds of lights in the scene's arrays (closures.h), which KernelData, written after them, tells the kernels. */
  void note_lights(const device_memory &mem)
  {
    if (strcmp(mem.global_name(), "lights") == 0) {
      lights_used_[0] = 0;
      for (size_t i = 0; i < mem.data_size; i++) {
        lights_used_[0] |= 1u << static_cast<const KernelLight *>(mem.host_pointer)[i].type;
      }
    }
    else if (strcmp(mem.global_name(), "light_distribution") == 0) {
      lights_used_[1] = 0;
      /* But for the entry that ends it. */
      for (size_t i = 0; i + 1 < mem.data_size; i++) {
        lights_used_[1] |= uint(static_cast<const KernelLightDistribution *>(mem.host_pointer)[i].prim >= 0) << LIGHT_TRIANGLE;
      }
    }
    else if (strcmp(mem.global_name(), "light_tree_emitters") == 0) {
      lights_used_[2] = 0;
      for (size_t i = 0; i < mem.data_size; i++) {
        lights_used_[2] |= uint(static_cast<const KernelLightTreeEmitter *>(mem.host_pointer)[i].light.id >= 0) << LIGHT_TRIANGLE;
      }
    }
  }

  /* An image's pixels, as the host has them; its info says where (overrides/image.h). */
  void image_copy_to(device_image &mem)
  {
    if (!mem.device_pointer) {
      mem_alloc(mem);
    }
    if (!mem.device_pointer) {
      return;
    }
    generic_copy_to(mem);
    const thread_scoped_lock lock(image_info_mutex);
    if (mem.image_info_id >= image_info.size()) {
      image_info.host_only_resize(max(size_t(mem.image_info_id) + 128, image_info.size() * 2));
    }
    image_info[mem.image_info_id] = mem.info;
    image_info[mem.image_info_id].data = word_offset(uintptr_t(mem.device_pointer));
    need_image_info = true;
  }

  void image_free(device_image &mem)
  {
    if (!mem.device_pointer) {
      return;
    }
    generic_free(mem);
    const thread_scoped_lock lock(image_info_mutex);
    image_info[mem.image_info_id] = KernelImageInfo();
  }

  void get_device_memory_info(size_t &total, size_t &free) override
  {
    total = memory_[HEAP].size_;
    free = total - memory_[HEAP].used_;
  }

  /* Whether render buffers of `size` bytes would be allocated (GPUDevice::generic_alloc). */
  bool has_room(const size_t size)
  {
    size_t total, free;
    get_device_memory_info(total, free);
    return size + device_working_headroom < free && memory_[ATOMICS].has_room(size);
  }

  bool alloc_device(void *&device_pointer, const size_t size) override
  {
    HeapAllocator &memory = memory_[space_];
    const size_t top = memory.top_, offset = memory.alloc(size);
    device_pointer = offset ? reinterpret_cast<void *>(offset | (uintptr_t(space_) << SPACE_SHIFT)) : nullptr;
    if (!offset) {
      set_error(string_printf("WebGPU: the %s more than the %zu MB this browser gives a buffer",
                              space_ == IMAGES ? "scene's images take" :
                              space_ == SCENE  ? "scene takes" :
                                                 "render takes",
                              memory.size_ >> 20));
    }
    if (memory.top_ > top) {
      send(string_printf("\"op\":\"reserve\",%s,%s", field("space", space_).c_str(), field("size", memory.top_).c_str()));
    }
    return device_pointer != nullptr;
  }

  void free_device(void *device_pointer) override
  {
    const uintptr_t pointer = uintptr_t(device_pointer);
    memory_[pointer >> SPACE_SHIFT].free(pointer & OFFSET_MASK);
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

  /* A copy the worker makes at once, from the host's memory, before the device goes on. On a device that has stopped the
   * place may be none, for want of memory: an invalid write stops the worker's other devices too. */
  void write(const device_ptr to, const void *from, const size_t size)
  {
    if (have_error()) {
      return;
    }
    check(send(string_printf("\"op\":\"write\",%s,%s,%s",
                             field("to", to).c_str(),
                             field("from", uintptr_t(from)).c_str(),
                             field("size", size).c_str())));
  }

  /* A member of the launch's constants, copied by the worker at once. */
  void write_params(const void *member, const size_t size)
  {
    check(send(string_printf("\"op\":\"params\",%s,%s,%s",
                             field("at", uintptr_t(member) - uintptr_t(&params_)).c_str(),
                             field("from", uintptr_t(member)).c_str(),
                             field("size", size).c_str())));
  }

  unique_ptr<DeviceQueue> gpu_queue_create() override;

  /* Paths are traced on it. */
  bool renders = false;

 private:
  /* The worker keeps each device's memory and constants apart by its place among them. */
  const int number_ = take_place();
  HeapAllocator memory_[NUM_SPACES];
  /* Where the memory being allocated goes. */
  Space space_ = HEAP;
  KernelParamsWebGPU params_ = {};
  /* From the lights, the light distribution and the light tree. */
  uint lights_used_[3] = {};
};

class WebGPUDeviceQueue : public DeviceQueue {
 public:
  explicit WebGPUDeviceQueue(WebGPUDevice *device) : DeviceQueue(device), webgpu_(device) {}

  int num_concurrent_states(const size_t state_size) const override
  {
    /* At most a quarter of the heap for the integrator state, half of a small one. */
    size_t total, free;
    webgpu_->get_device_memory_info(total, free);
    return int(std::min(std::max(total / (total < size_t(1) << 29 ? 2 : 4) / std::max(state_size, size_t(1)), size_t(1024)), size_t(channel.paths)));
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
    return enqueue_counted(kernel, work_size, args, 0);
  }

  void watch(const bool *unwanted)
  {
    webgpu_->watch(unwanted);
  }

  /* With a `count` on the device, that many work items, as it is once all before has run, and `work_size` at most: the
   * launch's last argument, its work size, is taken from there. */
  bool enqueue_counted(const DeviceKernel kernel, const int work_size, const DeviceKernelArguments &args, const device_ptr count)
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
    webgpu_->send(string_printf("\"op\":\"dispatch\",\"kernel\":\"%s\",\"size\":%d,%s,\"args\":[%s]",
                                device_kernel_as_string(kernel),
                                work_size,
                                field("count", count).c_str(),
                                list.c_str()));
    return true;
  }

  bool synchronize() override
  {
    /* Commands run in order: only values read back are waited for. */
    if (!reads_) {
      return !webgpu_->have_error();
    }
    reads_ = false;
    return webgpu_->synchronize();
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
      webgpu_->read_later(mem.device_pointer, mem.host_pointer, mem.memory_size());
      reads_ = true;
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
  /* Values were read since the last synchronize(). */
  bool reads_ = false;
};

unique_ptr<DeviceQueue> WebGPUDevice::gpu_queue_create()
{
  return make_unique<WebGPUDeviceQueue>(this);
}

void device_webgpu_watch(Device *device, const bool *unwanted)
{
  static_cast<WebGPUDevice *>(device)->watch(unwanted);
}

bool device_webgpu_has_room(Device *device, const size_t size)
{
  return static_cast<WebGPUDevice *>(device)->has_room(size);
}

/* Open Image Denoise's WebGPU device (deps/oidn/webgpu) on the denoiser's: its weights in the heap, its tensors in a
 * buffer of their own, and the images it denoises in the render buffers, where Cycles has them. */
static WebGPUDevice &device_of(void *denoiser)
{
  return *static_cast<WebGPUDevice *>(static_cast<Denoiser *>(denoiser)->get_denoiser_device());
}
OIDNDevice device_webgpu_denoiser(Denoiser *denoiser)
{
  const OIDNWebGPUQueue queue = {
      denoiser,
      [](void *denoiser, const char *command) {
        if (!device_of(denoiser).have_error()) {
          device_of(denoiser).send(command);
        }
      },
      [](void *denoiser) { return device_of(denoiser).synchronize(*static_cast<Denoiser *>(denoiser)); },
      [](void *denoiser, const size_t size) { return device_of(denoiser).reserve_tensors(size); },
      [](void *denoiser, const size_t size) { return device_of(denoiser).alloc_weights(size); },
      [](void *denoiser, void *pointer) { device_of(denoiser).free_device(pointer); },
      [](void *denoiser, void *to, const void *from, const size_t size) { device_of(denoiser).write(uintptr_t(to), from, size); },
      size_t(channel.heap_mib) << 20};
  return oidnNewWebGPUDevice(&queue);
}

/* Cycles' path tracing with whole bounces between two reads of its counters. PathTraceWorkGPU runs the kernel most paths
 * wait for, reads how many now wait for which, and goes on: a read through a browser takes milliseconds, in which a GPU
 * traces a bounce. Here the kernels that paths have waited for so far run one after the other in the order of a bounce,
 * each on the paths that wait for it by then, which the device counts itself. */
class PathTraceWorkWebGPU : public PathTraceWorkGPU {
 public:
  using PathTraceWorkGPU::PathTraceWorkGPU;

  void render_samples(RenderStatistics &statistics,
                      const int start_sample,
                      const int samples_num,
                      const int sample_offset) override
  {
    queue().watch(cancel_requested_flag_);
    /* Shadow caustics keep shadow paths over bounces, which a bounce here is not reckoned to. */
    if (device_scene_->data.kernel_features & KERNEL_FEATURE_MNEE) {
      PathTraceWorkGPU::render_samples(statistics, start_sample, samples_num, sample_offset);
    }
    else {
      trace_bounces(statistics, start_sample, samples_num, sample_offset);
    }
    queue().watch(nullptr);
  }

 private:
  void trace_bounces(RenderStatistics &statistics, const int start_sample, const int samples_num, const int sample_offset)
  {
    work_tile_scheduler_.set_max_num_path_states(max_num_paths_ / 8);
    work_tile_scheduler_.set_accelerated_rt(false);
    work_tile_scheduler_.reset(effective_buffer_params_,
                               start_sample,
                               samples_num,
                               sample_offset,
                               device_scene_->data.integrator.scrambling_distance);
    enqueue_reset();
    /* What a cancelled render left is not known here. */
    integrator_next_shadow_path_index_.data()[0] = 0;
    queue_->copy_to_device(integrator_next_shadow_path_index_);
    /* Kernels the scene no longer has find nothing made for them. */
    if (features_ != device_scene_->data.kernel_features) {
      features_ = device_scene_->data.kernel_features;
      waited_ = 1u << DEVICE_KERNEL_INTEGRATOR_INTERSECT_CLOSEST;
    }

    int batches = 0;
    uint64_t busy = 0;
    while (true) {
      bool finished = false;
      const bool added = add_paths(finished);
      if (finished || is_cancel_requested()) {
        break;
      }
      /* The places in use: paths added are not counted yet, and a shadow catcher may split some. */
      const int active = num_active_main_paths_paths();
      const int paths = added || (active && has_shadow_catcher()) ? max_active_main_path_index_ : active;
      const double start = time_dt();
      const int bounces = run_bounces(paths);
      if (!read_counters()) {
        break;
      }
      if (paths && !is_cancel_requested()) {
        seconds_ = (time_dt() - start) / bounces / paths;
      }
      busy += paths;
      batches++;
    }
    statistics.occupancy = batches ? float(busy) / batches / max_num_paths_ : 0.0f;
  }

  /* The kernels in a bounce's order: what a path goes through from one intersection to the next, then its shadow paths. */
  static constexpr DeviceKernel BOUNCE[] = {
      DEVICE_KERNEL_INTEGRATOR_INTERSECT_VOLUME_STACK,
      DEVICE_KERNEL_INTEGRATOR_INTERSECT_CLOSEST,
      DEVICE_KERNEL_INTEGRATOR_INTERSECT_DEDICATED_LIGHT,
      DEVICE_KERNEL_INTEGRATOR_SHADE_DEDICATED_LIGHT,
      DEVICE_KERNEL_INTEGRATOR_SHADE_VOLUME,
      DEVICE_KERNEL_INTEGRATOR_SHADE_VOLUME_RAY_MARCHING,
      DEVICE_KERNEL_INTEGRATOR_SHADE_LIGHT_FORWARD,
      DEVICE_KERNEL_INTEGRATOR_SHADE_BACKGROUND,
      DEVICE_KERNEL_INTEGRATOR_SHADE_SURFACE,
      DEVICE_KERNEL_INTEGRATOR_SHADE_SURFACE_RAYTRACE,
      DEVICE_KERNEL_INTEGRATOR_INTERSECT_SUBSURFACE,
      DEVICE_KERNEL_INTEGRATOR_SHADE_LIGHT_NEE,
      DEVICE_KERNEL_INTEGRATOR_INTERSECT_SHADOW,
      DEVICE_KERNEL_INTEGRATOR_SHADE_SHADOW,
  };
  static constexpr uint SHADOW_KERNELS = 1u << DEVICE_KERNEL_INTEGRATOR_SHADE_LIGHT_NEE |
                                         1u << DEVICE_KERNEL_INTEGRATOR_INTERSECT_SHADOW |
                                         1u << DEVICE_KERNEL_INTEGRATOR_SHADE_SHADOW;
  /* Those that paths have waited for in a scene of these features, a bit each. */
  uint waited_ = 0, features_ = 0;
  /* What a path took for a bounce in the last batch. */
  double seconds_ = 1.0;

  /* The bounces between two reads of the counters: as many as take a tenth of a second, many times a read's, and no more, as
   * paths that end leave room for others. A cancel does not wait for them (watch). */
  int bounces_of(const int paths) const
  {
    return int(std::clamp(0.1 / (seconds_ * max(paths, 1)), 1.0, 8.0));
  }

  WebGPUDeviceQueue &queue()
  {
    return static_cast<WebGPUDeviceQueue &>(*queue_);
  }

  /* The most shadow paths a path makes in a bounce: at a surface, for ambient occlusion there, in a volume, and for a
   * light whose shadows are linked. */
  int shadow_paths_per_bounce() const
  {
    const uint features = device_scene_->data.kernel_features;
    return 1 + bool(features & KERNEL_FEATURE_AO) + bool(features & KERNEL_FEATURE_VOLUME) +
           bool(features & KERNEL_FEATURE_SHADOW_LINKING);
  }

  /* More paths from the tiles left, no more than leave each path the shadow paths of a bounce. */
  bool add_paths(bool &finished)
  {
    const int states = max_num_paths_, busy = min_num_active_main_paths_;
    max_num_paths_ = states / shadow_paths_per_bounce();
    min_num_active_main_paths_ = min(busy, max_num_paths_ / 2);
    const bool added = enqueue_work_tiles(finished);
    max_num_paths_ = states;
    min_num_active_main_paths_ = busy;
    return added;
  }

  /* The next bounces of at most `paths` paths, which add_paths leaves room for one at least; how many. */
  int run_bounces(const int paths)
  {
    /* The shadow paths made so far, or at most so many until the device's own count is read again. */
    int &shadow_paths = integrator_next_shadow_path_index_.data()[0];
    const int added = paths * shadow_paths_per_bounce();
    if (!shadow_paths_wait() || max_num_paths_ - shadow_paths < added) {
      compact_shadow_paths(true);
    }
    /* Where no surface lets light through, a bounce ends all its shadow paths and the next has their room. */
    const bool drains = !device_scene_->data.integrator.transparent_shadows && !shadow_paths_wait();
    const int fit = !added || drains ? 8 : (max_num_paths_ - shadow_paths) / added, bounces = clamp(fit, 1, bounces_of(paths));
    if (drains) {
      waited_ |= SHADOW_KERNELS;
    }
    /* Without room for one, the shadow paths that wait go first. */
    const int main_paths = fit ? paths : 0;
    for (int bounce = 0; bounce < bounces; bounce++) {
      if (drains && bounce) {
        shadow_paths = 0;
        queue_->zero_to_device(integrator_next_shadow_path_index_);
      }
      shadow_paths += fit ? added : 0;
      for (const DeviceKernel kernel : BOUNCE) {
        const int most = kernel_is_shadow_path(kernel) ? shadow_paths : main_paths;
        if (waited_ >> kernel & 1 && most) {
          run(kernel, most);
        }
      }
    }
    queue_->copy_from_device(integrator_next_shadow_path_index_);
    return bounces;
  }

  bool shadow_paths_wait()
  {
    const int *queued = integrator_queue_counter_.data()->num_queued;
    return queued[DEVICE_KERNEL_INTEGRATOR_SHADE_LIGHT_NEE] || queued[DEVICE_KERNEL_INTEGRATOR_INTERSECT_SHADOW] ||
           queued[DEVICE_KERNEL_INTEGRATOR_SHADE_SHADOW];
  }

  /* `kernel` on the paths that wait for it, `most` at most. */
  void run(const DeviceKernel kernel, const int most)
  {
    if (kernel_uses_sorting(kernel)) {
      compute_sorted_queued_paths(kernel, INT_MAX);
    }
    else {
      compute_queued_paths(kernel_is_shadow_path(kernel) ? DEVICE_KERNEL_INTEGRATOR_QUEUED_SHADOW_PATHS_ARRAY :
                                                           DEVICE_KERNEL_INTEGRATOR_QUEUED_PATHS_ARRAY,
                           kernel);
    }
    DeviceKernelArguments args(&queued_paths_.device_pointer);
    /* The intersection kernels after intersect_closest take no render buffer. */
    if (kernel == DEVICE_KERNEL_INTEGRATOR_INTERSECT_CLOSEST || kernel > DEVICE_KERNEL_INTEGRATOR_INTERSECT_MNEE) {
      args.add(&buffers_->buffer.device_pointer);
    }
    args.add(&most);
    queue().enqueue_counted(kernel,
                            most,
                            args,
                            integrator_queue_counter_.device_pointer + offsetof(IntegratorQueueCounter, num_queued) +
                                kernel * sizeof(int));
  }

  /* How many paths wait for which kernel, and so which kernels a bounce of this scene has. */
  bool read_counters()
  {
    if (!update_queue_counter_and_cache()) {
      return false;
    }
    for (const DeviceKernel kernel : BOUNCE) {
      waited_ |= uint(integrator_queue_counter_.data()->num_queued[kernel] > 0) << kernel;
    }
    return true;
  }
};

unique_ptr<PathTraceWork> device_webgpu_path_trace_work(Device *device,
                                                        Film *film,
                                                        DeviceScene *device_scene,
                                                        const bool *cancel_requested_flag)
{
  static_cast<WebGPUDevice *>(device)->renders = true;
  return make_unique<PathTraceWorkWebGPU>(device, film, device_scene, cancel_requested_flag);
}

/* Marks what a BSDF node needs of the kernels (closures.h), as Cycles compiles it (svm.h add_bsdf_node): an input that is
 * a constant 0 turns its part off. */
void device_webgpu_closure_used(KernelData &data, const SVMNodeClosureBsdf &node, const void *node_data)
{
  uint bits = 0;
  const auto use = [&bits](const std::initializer_list<WebGPUClosure> parts) {
    for (const WebGPUClosure part : parts) {
      bits |= 1u << part;
    }
  };
  const auto varies = [](const SVMInputFloat &input) { return input.bits != 0; };
  switch (node.closure_type) {
    case CLOSURE_BSDF_PRINCIPLED_ID: {
      const auto &d = *static_cast<const SVMNodePrincipledBsdfData *>(node_data);
      use({WEBGPU_CLOSURE_PRINCIPLED, WEBGPU_CLOSURE_GGX, WEBGPU_CLOSURE_SCHLICK});
      if (varies(d.sheen_weight)) {
        use({WEBGPU_CLOSURE_SHEEN});
      }
      if (varies(d.coat_weight)) {
        use({WEBGPU_CLOSURE_COAT});
      }
      if (varies(d.metallic)) {
        use({WEBGPU_CLOSURE_METALLIC, WEBGPU_CLOSURE_F82});
      }
      if (varies(d.transmission_weight)) {
        use({WEBGPU_CLOSURE_TRANSMISSION});
      }
      if (varies(d.subsurface_weight)) {
        use({WEBGPU_CLOSURE_SUBSURFACE_LOBE});
      }
      if (d.thin_wall.value || d.thin_wall.offset != SVM_STACK_INVALID) {
        use({WEBGPU_CLOSURE_THIN_WALL, WEBGPU_CLOSURE_TRANSLUCENT, WEBGPU_CLOSURE_OREN_NAYAR});
      }
      if (varies(d.thin_film_thickness)) {
        use({WEBGPU_CLOSURE_THIN_FILM});
      }
      if (varies(d.diffuse_roughness)) {
        use({WEBGPU_CLOSURE_OREN_NAYAR});
      }
      break;
    }
    case CLOSURE_BSDF_DIFFUSE_ID:
      use({WEBGPU_CLOSURE_DIFFUSE_NODE});
      if (varies(static_cast<const SVMNodeDiffuseBsdfData *>(node_data)->roughness)) {
        use({WEBGPU_CLOSURE_OREN_NAYAR});
      }
      break;
    case CLOSURE_BSDF_TRANSLUCENT_ID:
      use({WEBGPU_CLOSURE_TRANSLUCENT});
      break;
    case CLOSURE_BSDF_PHYSICAL_CONDUCTOR:
    case CLOSURE_BSDF_F82_CONDUCTOR: {
      const auto &d = *static_cast<const SVMNodeMetallicBsdfData *>(node_data);
      use({WEBGPU_CLOSURE_CONDUCTOR_NODE,
           node.closure_type == CLOSURE_BSDF_F82_CONDUCTOR ? WEBGPU_CLOSURE_F82 : WEBGPU_CLOSURE_CONDUCTOR,
           d.distribution == CLOSURE_BSDF_MICROFACET_BECKMANN_ID ? WEBGPU_CLOSURE_BECKMANN : WEBGPU_CLOSURE_GGX});
      if (varies(d.thin_film_thickness)) {
        use({WEBGPU_CLOSURE_THIN_FILM});
      }
      break;
    }
    case CLOSURE_BSDF_RAY_PORTAL_ID:
      use({WEBGPU_CLOSURE_PORTAL});
      break;
    case CLOSURE_BSDF_MICROFACET_GGX_ID:
    case CLOSURE_BSDF_MICROFACET_MULTI_GGX_ID:
      use({WEBGPU_CLOSURE_GLOSSY_NODE, WEBGPU_CLOSURE_GGX});
      break;
    case CLOSURE_BSDF_MICROFACET_BECKMANN_ID:
      use({WEBGPU_CLOSURE_GLOSSY_NODE, WEBGPU_CLOSURE_BECKMANN});
      break;
    case CLOSURE_BSDF_ASHIKHMIN_SHIRLEY_ID:
      use({WEBGPU_CLOSURE_GLOSSY_NODE, WEBGPU_CLOSURE_SHIRLEY});
      break;
    case CLOSURE_BSDF_MICROFACET_GGX_REFRACTION_ID:
      use({WEBGPU_CLOSURE_REFRACTION_NODE, WEBGPU_CLOSURE_GGX});
      break;
    case CLOSURE_BSDF_MICROFACET_BECKMANN_REFRACTION_ID:
      use({WEBGPU_CLOSURE_REFRACTION_NODE, WEBGPU_CLOSURE_BECKMANN});
      break;
    case CLOSURE_BSDF_MICROFACET_GGX_GLASS_ID:
    case CLOSURE_BSDF_MICROFACET_MULTI_GGX_GLASS_ID:
    case CLOSURE_BSDF_MICROFACET_BECKMANN_GLASS_ID:
      use({WEBGPU_CLOSURE_GLASS_NODE,
           WEBGPU_CLOSURE_SCHLICK,
           node.closure_type == CLOSURE_BSDF_MICROFACET_BECKMANN_GLASS_ID ? WEBGPU_CLOSURE_BECKMANN : WEBGPU_CLOSURE_GGX});
      if (varies(static_cast<const SVMNodeGlassBsdfData *>(node_data)->thin_film_thickness)) {
        use({WEBGPU_CLOSURE_THIN_FILM});
      }
      break;
    case CLOSURE_BSDF_ASHIKHMIN_VELVET_ID:
      use({WEBGPU_CLOSURE_VELVET});
      break;
    case CLOSURE_BSDF_SHEEN_ID:
      use({WEBGPU_CLOSURE_SHEEN});
      break;
    case CLOSURE_BSDF_GLOSSY_TOON_ID:
    case CLOSURE_BSDF_DIFFUSE_TOON_ID:
      use({WEBGPU_CLOSURE_TOON});
      break;
    case CLOSURE_BSDF_HAIR_REFLECTION_ID:
    case CLOSURE_BSDF_HAIR_TRANSMISSION_ID:
      use({WEBGPU_CLOSURE_HAIR_CURVE});
      break;
    case CLOSURE_BSDF_HAIR_CHIANG_ID:
    case CLOSURE_BSDF_HAIR_HUANG_ID:
      use({WEBGPU_CLOSURE_HAIR_PRINCIPLED});
      break;
    case CLOSURE_BSSRDF_BURLEY_ID:
    case CLOSURE_BSSRDF_RANDOM_WALK_ID:
    case CLOSURE_BSSRDF_RANDOM_WALK_LEGACY_ID:
    case CLOSURE_BSSRDF_RANDOM_WALK_SKIN_ID:
      use({WEBGPU_CLOSURE_BSSRDF_NODE});
      break;
    default:
      break;
  }
  /* Shaders compile on several threads. */
  __atomic_fetch_or(reinterpret_cast<uint *>(&data.WEBGPU_CLOSURE_BITS), bits, __ATOMIC_RELAXED);
}

/* The one WebGPU device, the worker's, once it runs. */
void device_webgpu_info(vector<DeviceInfo> &devices)
{
  if (device_webgpu_withheld || !__atomic_load_n(&channel.ready, __ATOMIC_ACQUIRE) ||
      __atomic_load_n(&channel.withheld, __ATOMIC_ACQUIRE))
  {
    return;
  }
  DeviceInfo info;
  info.type = DEVICE_WEBGPU;
  info.description = "WebGPU";
  info.id = "WEBGPU_0";
  info.has_gpu_queue = true;
  info.has_nanovdb = false;
  info.has_osl = false;
  info.denoisers = DENOISER_OPENIMAGEDENOISE;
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

/* The layout of the launch's constants, which the kernels it runs must have been made for (cycles-kernels.json). */
extern "C" __attribute__((export_name("cycles_webgpu_layout"))) uint32_t cycles_webgpu_layout()
{
  return ccl::kernel_params_layout();
}
