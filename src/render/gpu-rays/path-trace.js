// SPDX-License-Identifier: MIT OR Apache-2.0
// A diffuse path tracer on WebGPU compute over bvh.js's hierarchy: camera rays, a sun and point lights sampled with
// shadow rays at each bounce, a uniform world, one sample per pixel per dispatch accumulated in a buffer.
import { buildBVH } from './bvh.js';
import { traceWGSL } from './trace.wgsl.js';

const GROUP = 8;
const SHADER = /* wgsl */ `
struct Light { position: vec4f, direction: vec4f, color: vec4f } // position.w: 0 sun, 1 point; direction.w: radius or half angle
struct Frame { camera: mat4x4f, world: vec4f, size: vec2u, sample: u32, bounces: u32, tan_half: vec2f, lights: u32, _pad: u32 }
@group(0) @binding(0) var<storage, read> nodes: array<vec4f>;
@group(0) @binding(1) var<storage, read> triangles: array<vec4f>;
@group(0) @binding(2) var<storage, read> albedo: array<vec4f>;
@group(0) @binding(3) var<storage, read> lights: array<Light>;
@group(0) @binding(4) var<uniform> frame: Frame;
@group(0) @binding(5) var<storage, read_write> film: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> rays: atomic<u32>;
@group(0) @binding(7) var<storage, read> normals: array<vec4f>;
${traceWGSL(GROUP * GROUP)}
const PI = 3.14159265;
var<private> seed: u32;
fn random() -> f32 {
  seed = seed * 747796405u + 2891336453u;
  var w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u;
  return f32((w >> 22u) ^ w) / 4294967296.0;
}
fn basis(n: vec3f) -> mat3x3f {
  let s = select(-1.0, 1.0, n.z >= 0.0);
  let a = -1.0 / (s + n.z);
  let b = n.x * n.y * a;
  return mat3x3f(vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x), vec3f(b, s + n.y * n.y * a, -n.y), n);
}
fn cone(axis: vec3f, half_angle: f32) -> vec3f {
  let z = 1.0 - random() * (1.0 - cos(half_angle));
  let phi = 2.0 * PI * random();
  let r = sqrt(max(0.0, 1.0 - z * z));
  return basis(axis) * vec3f(r * cos(phi), r * sin(phi), z);
}
fn cosine(n: vec3f) -> vec3f {
  let r = sqrt(random());
  let phi = 2.0 * PI * random();
  return basis(n) * vec3f(r * cos(phi), r * sin(phi), sqrt(max(0.0, 1.0 - r * r)));
}
// Direct light at p of normal n from each light, by a shadow ray each.
fn direct(p: vec3f, n: vec3f, face: vec3f, count: ptr<function, u32>) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < frame.lights; i++) {
    let light = lights[i];
    var to: vec3f;
    var far: f32;
    var irradiance: vec3f;
    if (light.position.w == 0.0) {
      to = cone(-light.direction.xyz, light.direction.w);
      far = NO_HIT;
      irradiance = light.color.rgb;
    } else {
      let spot = light.position.xyz + light.direction.w * normalize(vec3f(random(), random(), random()) * 2.0 - 1.0);
      let d = spot - p;
      far = length(d);
      to = d / far;
      irradiance = light.color.rgb / (4.0 * PI * far * far);
      far *= 0.999;
    }
    let c = dot(n, to);
    if (c <= 0.0 || dot(face, to) <= 0.0) { continue; }
    *count += 1u;
    if (trace(p + face * 1e-4, to, far, true).triangle == 0xffffffffu) { sum += irradiance * c; }
  }
  return sum / PI;
}
@compute @workgroup_size(${GROUP}, ${GROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) local: u32) {
  lane = local;
  if (id.x >= frame.size.x || id.y >= frame.size.y) { return; }
  let pixel = id.y * frame.size.x + id.x;
  seed = pixel * 9781u + frame.sample * 6271u + 1u;
  _ = random();
  let ndc = vec2f((f32(id.x) + random()) / f32(frame.size.x) * 2.0 - 1.0, 1.0 - (f32(id.y) + random()) / f32(frame.size.y) * 2.0);
  var origin = frame.camera[3].xyz;
  var direction = normalize((frame.camera * vec4f(ndc * frame.tan_half, -1.0, 0.0)).xyz);
  var throughput = vec3f(1.0);
  var light = vec3f(0.0);
  var count = 0u;
  for (var bounce = 0u; bounce <= frame.bounces; bounce++) {
    count++;
    let hit = trace(origin, direction, NO_HIT, false);
    if (hit.triangle == 0xffffffffu) { light += throughput * frame.world.rgb; break; }
    let e1 = triangles[hit.triangle * 3u + 1u].xyz;
    let e2 = triangles[hit.triangle * 3u + 2u].xyz;
    // The corners' normals interpolated, as Cycles shades smooth faces; facing the ray as the face does.
    var face = normalize(cross(e1, e2));
    let corner = hit.triangle * 3u;
    var n = normalize((1.0 - hit.u - hit.v) * normals[corner].xyz + hit.u * normals[corner + 1u].xyz + hit.v * normals[corner + 2u].xyz);
    if (dot(face, direction) > 0.0) { face = -face; }
    if (dot(n, face) < 0.0) { n = -n; }
    let p = origin + direction * hit.t;
    let a = albedo[bitcast<u32>(triangles[hit.triangle * 3u].w)].rgb;
    throughput *= a;
    light += throughput * direct(p, n, face, &count);
    if (bounce == frame.bounces) { break; }
    origin = p + face * 1e-4;
    direction = cosine(n);
  }
  film[pixel] += vec4f(light, 1.0);
  atomicAdd(&rays, count);
}
`;

const SUN = 0, POINT = 1;

/** The scene of tools/benchmarks/scene-triangles.py on `device`, ready to trace. */
export function pathTracer(device, scene) {
  const { nodes, triangles, normals } = buildBVH(new Float32Array(scene.positions), new Float32Array(scene.normals));
  const albedoOf = new Float32Array(scene.materials.length * 4);
  scene.materials.forEach((m, t) => albedoOf.set([...scene.colors[m], 0], t * 4));
  const lights = scene.lights.filter((l) => l.type === 'SUN' || l.type === 'POINT');
  const lightData = new Float32Array(Math.max(1, lights.length) * 12);
  lights.forEach((l, i) => {
    const sun = l.type === 'SUN';
    lightData.set([...l.position, sun ? SUN : POINT, ...l.direction, sun ? l.angle / 2 : l.radius, ...l.color.map((c) => c * l.energy), 0], i * 12);
  });
  const storage = (data, usage = GPUBufferUsage.STORAGE) => {
    const buffer = device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  };
  const module = device.createShaderModule({ code: SHADER });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const buffers = { nodes: storage(nodes), triangles: storage(triangles), albedo: storage(albedoOf), lights: storage(lightData), normals: storage(normals) };
  const frame = device.createBuffer({ size: 128, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const counter = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });

  /** Traces `samples` per pixel at width x height; resolves with the film (RGBA sums) and the rays traced. */
  async function render(width, height, samples, bounces) {
    const film = device.createBuffer({ size: width * height * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readFilm = device.createBuffer({ size: width * height * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const readCount = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(counter, 0, new Uint32Array(4));
    const entries = [buffers.nodes, buffers.triangles, buffers.albedo, buffers.lights, frame, film, counter, buffers.normals]
      .map((buffer, binding) => ({ binding, resource: { buffer } }));
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
    const tanX = Math.tan(scene.camera.angle / 2), aspect = height / width;
    const halfs = width >= height ? [tanX, tanX * aspect] : [tanX / aspect, tanX];
    const camera = scene.camera.matrix;
    const columns = [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((r) => camera[r][c]));
    const start = performance.now();
    for (let sample = 0; sample < samples; sample++) {
      const data = new ArrayBuffer(128), f = new Float32Array(data), u = new Uint32Array(data);
      f.set(columns, 0); f.set([...scene.world, 0], 16);
      u.set([width, height, sample, bounces], 20); f.set(halfs, 24); u[26] = lights.length;
      device.queue.writeBuffer(frame, 0, data);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(width / GROUP), Math.ceil(height / GROUP));
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    await device.queue.onSubmittedWorkDone();
    const seconds = (performance.now() - start) / 1000;
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(film, 0, readFilm, 0, film.size);
    encoder.copyBufferToBuffer(counter, 0, readCount, 0, 16);
    device.queue.submit([encoder.finish()]);
    await Promise.all([readFilm.mapAsync(GPUMapMode.READ), readCount.mapAsync(GPUMapMode.READ)]);
    const sums = new Float32Array(readFilm.getMappedRange().slice(0));
    const rays = new Uint32Array(readCount.getMappedRange())[0];
    [film, readFilm, readCount].forEach((b) => b.destroy());
    return { sums, rays, seconds };
  }
  return { render, triangles: triangles.length / 12, nodes: nodes.length / 16 };
}
