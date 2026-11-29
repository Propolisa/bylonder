/* Cycles' kernel warmed up as it loads: a small scene of Cycles' own (a cube with a noise-driven Principled material
 * and a point light, no Blender data) rendered once on a thread of its own, so the browser has compiled and optimized
 * the kernel's hot code before the first Render Image needs it (src/render/cycles.js starts it and makes F12 wait for
 * it when it comes first). */
#include <atomic>
#include <thread>

#include "device/device.h"
#include "scene/camera.h"
#include "scene/light.h"
#include "scene/mesh.h"
#include "scene/object.h"
#include "scene/scene.h"
#include "scene/shader.h"
#include "scene/shader_graph.h"
#include "scene/shader_nodes.h"
#include "session/buffers.h"
#include "session/session.h"
#include "util/transform.h"

#define EXPORT(name) extern "C" __attribute__((export_name(#name)))

namespace {

using namespace ccl;

constexpr int WIDTH = 32, HEIGHT = 24, SAMPLES = 4;

std::atomic<bool> warming{false};

Shader *noise_material(Scene *scene)
{
  unique_ptr<ShaderGraph> graph = make_unique<ShaderGraph>();
  NoiseTextureNode *noise = graph->create_node<NoiseTextureNode>();
  noise->set_detail(4.0f);
  PrincipledBsdfNode *bsdf = graph->create_node<PrincipledBsdfNode>();
  graph->connect(noise->output("Color"), bsdf->input("Base Color"));
  graph->connect(bsdf->output("BSDF"), graph->output()->input("Surface"));
  Shader *shader = scene->create_node<Shader>();
  shader->set_graph(std::move(graph));
  shader->tag_update(scene);
  return shader;
}

/* A 2 x 2 x 2 cube in front of the camera, which looks along +Z. */
void add_cube(Scene *scene, Shader *shader)
{
  Mesh *mesh = scene->create_node<Mesh>();
  array<Node *> used_shaders;
  used_shaders.push_back_slow(shader);
  mesh->set_used_shaders(used_shaders);
  mesh->resize_mesh(8, 12);
  packed_float3 *P = mesh->get_position_for_write();
  for (int i = 0; i < 8; i++) {
    P[i] = make_float3(i & 1 ? 1.0f : -1.0f, i & 2 ? 1.0f : -1.0f, i & 4 ? 5.0f : 3.0f);
  }
  const int quads[6][4] = {{0, 1, 3, 2}, {4, 6, 7, 5}, {0, 4, 5, 1}, {2, 3, 7, 6}, {0, 2, 6, 4}, {1, 5, 7, 3}};
  int *triangles = mesh->get_triangles().data();
  for (int q = 0; q < 6; q++) {
    const int *v = quads[q];
    const int corners[6] = {v[0], v[1], v[2], v[0], v[2], v[3]};
    std::copy_n(corners, 6, triangles + q * 6);
  }
  std::ranges::fill(mesh->get_smooth(), false);
  std::ranges::fill(mesh->get_shader(), 0);
  mesh->tag_triangles_modified();
  mesh->tag_shader_modified();
  mesh->tag_smooth_modified();

  Object *object = scene->create_node<Object>();
  object->set_geometry(mesh);
  object->set_tfm(transform_identity());
}

void add_light(Scene *scene)
{
  PointLight *light = scene->create_node<PointLight>();
  light->set_strength(make_float3(200.0f, 200.0f, 200.0f));
  light->set_radius(0.1f);
  array<Node *> used_shaders;
  used_shaders.push_back_slow(scene->default_light);
  light->set_used_shaders(used_shaders);

  Object *object = scene->create_node<Object>();
  object->set_geometry(light);
  object->set_tfm(transform_translate(make_float3(2.0f, -2.0f, 0.0f)));
  object->set_visibility(PATH_RAY_VISIBILITY_ALL & ~PATH_RAY_VISIBILITY_CAMERA);
}

void warm_up()
{
  const vector<DeviceInfo> devices = Device::available_devices(DEVICE_MASK_CPU);
  if (devices.empty()) {
    return;
  }
  SessionParams params;
  params.device = devices.front();
  params.background = true;
  params.headless = true;
  params.samples = SAMPLES;
  params.use_auto_tile = false;
  params.tile_size = 0;
  Session session(params, SceneParams());
  Scene *scene = session.scene.get();

  add_cube(scene, noise_material(scene));
  add_light(scene);
  Camera *camera = scene->camera;
  camera->set_full_width(WIDTH);
  camera->set_full_height(HEIGHT);
  camera->compute_auto_viewplane();
  camera->need_flags_update = true;
  camera->need_device_update = true;

  BufferParams buffer;
  buffer.width = buffer.full_width = WIDTH;
  buffer.height = buffer.full_height = HEIGHT;
  session.reset(params, buffer);
  session.start();
  session.wait();
}

}  // namespace

/* Starts the warm-up on a thread of its own; cycles_warming() is true until it ends. */
EXPORT(cycles_warm_up) void cycles_warm_up()
{
  warming = true;
  std::thread([] {
    warm_up();
    warming = false;
  }).detach();
}

EXPORT(cycles_warming) bool cycles_warming()
{
  return warming;
}
