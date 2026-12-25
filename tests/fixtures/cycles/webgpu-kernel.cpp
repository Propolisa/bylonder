// SPDX-License-Identifier: MIT OR Apache-2.0
// A small kernel in the shape of Cycles', for tests/cycles-webgpu-ir.test.js: webgpu-kernel.ll is what clang and opt 18
// make of it with the flags and first passes of tools/blender-port/cycles-webgpu/build.mjs.
struct Closure { int type; float weight; float data[2]; };
struct Shading { int count; Closure closures[4]; };
struct Params { const float *scene; float *heap; unsigned *counters; int use_extra; };
extern "C" const Params kernel_params;
extern "C" const int webgpu_uses_EXTRA;

extern "C" __attribute__((noinline)) void add_closure(Shading *sd, int type, float weight)
{
  if (sd->count == 4) {
    return;
  }
  Closure *sc = &sd->closures[sd->count++];
  sc->type = type;
  sc->weight = weight;
  sc->data[type & 1] = weight * 2.0f;
}
extern "C" __attribute__((noinline)) float sum(const float *from, int count)
{
  float total = 0.0f;
  for (int i = 0; i < count; i++) {
    if (from[i] < 0.0f) {
      break;
    }
    total += from[i];
  }
  return total;
}
extern "C" void kernel_gpu_shade(const int *queue, float *render_buffer, int count);
extern "C" int webgpu_global_id();
extern "C" void kernel_gpu_shade(const int *queue, float *render_buffer, int count)
{
  int id = webgpu_global_id();
  if (id >= count) {
    return;
  }
  const int state = queue[id];
  Shading sd;
  sd.count = 0;
  for (int i = 0; i < 3; i++) {
    const float weight = kernel_params.scene[state + i];
    switch (int(weight)) {
      case 0: add_closure(&sd, 1, weight); break;
      case 1:
      case 2: add_closure(&sd, 2, weight + 1.0f); break;
      case 7:
        if (webgpu_uses_EXTRA && kernel_params.use_extra) {
          add_closure(&sd, 7, sum(kernel_params.scene, state));
        }
        break;
      default: break;
    }
  }
  float result = sum(kernel_params.heap, 8);
  for (int i = 0; i < sd.count; i++) {
    result += sd.closures[i].weight * sd.closures[i].data[i & 1];
  }
  kernel_params.heap[state] = result;
  __atomic_fetch_add(kernel_params.counters + 3, 1u, __ATOMIC_RELAXED);
}
