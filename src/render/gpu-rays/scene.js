// SPDX-License-Identifier: MIT OR Apache-2.0
// The scene of bylonder_gpu_scene.py on a WebGPU device, and the WGSL its kernels shade it with (bind group 0): each
// object's hierarchy and the instances' over them (bvh.js), corner normals, materials, sun and point lights each
// sampled by a shadow ray, a uniform world. Surfaces are Cycles' Diffuse BSDF or a dielectric Principled BSDF: a
// diffuse base under a GGX specular layer with dielectric Fresnel (the one closure written here; Cycles' own kernels
// are to replace it). Light units are Blender's (sun W/m², point W).
import { buildBLAS, buildTLAS, packNodes, relocateNodes, transformBox } from './bvh.js';
import { traceWGSL } from './trace.wgsl.js';

/** Kernels' workgroup: 64 invocations. */
export const LANES = 64;
const SUN = 0, POINT = 1;

export const SCENE_WGSL = /* wgsl */ `
struct Light { position: vec4f, direction: vec4f, color: vec4f } // position.w: 0 sun, 1 point; direction.w: half angle or radius
// clamp: Clamping Direct and Indirect (0: off), and 1 / Filter Glossy (0: off).
struct World { color: vec4f, lights: u32, instances: u32, tlas: u32, clamp: vec4f }
@group(0) @binding(0) var<storage, read> nodes: array<vec4f>;
@group(0) @binding(6) var<storage, read> top: array<vec4f>;
@group(0) @binding(1) var<storage, read> triangles: array<vec4f>;
@group(0) @binding(2) var<storage, read> normals: array<vec4f>;
@group(0) @binding(3) var<storage, read> materials: array<vec4f>; // (base colour, roughness) (specular IOR)
@group(0) @binding(4) var<storage, read> lights: array<Light>;
@group(0) @binding(5) var<uniform> world: World;
${traceWGSL(LANES)}
const PI = 3.14159265;
// Ray kinds, as Cycles' ray visibility names them (Object properties > Visibility > Ray Visibility).
const CAMERA = 1u;
const DIFFUSE = 2u;
const GLOSSY = 4u;
const SHADOW = 8u;
var<private> seed: u32;
fn random() -> f32 {
  seed = seed * 747796405u + 2891336453u;
  let w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u;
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
struct Surface { p: vec3f, n: vec3f, face: vec3f, base: vec3f, alpha: f32, eta: f32 }
// The surface a ray hit: smooth normal from the corners' as Cycles interpolates them, both facing the ray; its
// material's base colour, GGX alpha (roughness squared, as Cycles) and specular IOR (0: none).
fn surface(hit: Hit, origin: vec3f, direction: vec3f) -> Surface {
  let t = hit.triangle * 3u;
  // Object to world for normals: the transpose of world to object.
  let m = hit.instance * 4u;
  let turn = transpose(mat3x3f(top[m].xyz, top[m + 1u].xyz, top[m + 2u].xyz));
  var face = normalize(turn * cross(triangles[t + 1u].xyz, triangles[t + 2u].xyz));
  var n = normalize(turn * ((1.0 - hit.u - hit.v) * normals[t].xyz + hit.u * normals[t + 1u].xyz + hit.v * normals[t + 2u].xyz));
  if (dot(face, direction) > 0.0) { face = -face; }
  if (dot(n, face) < 0.0) { n = -n; }
  let k = (bitcast<u32>(triangles[t].w) & MATERIAL) * 2u;
  let a = materials[k];
  let roughness = max(a.w, 1e-3);
  return Surface(origin + direction * hit.t, n, face, a.rgb, roughness * roughness, materials[k + 1u].x);
}
// A white diffuse surface: a bake's texel, whose light is baked without its colour.
fn white(p: vec3f, n: vec3f, face: vec3f) -> Surface { return Surface(p, n, face, vec3f(1.0), 1.0, 0.0); }

fn fresnel(cosine: f32, eta: f32) -> f32 {
  let c = abs(cosine);
  let g2 = eta * eta - 1.0 + c * c;
  if (g2 < 0.0) { return 1.0; }
  let g = sqrt(g2);
  let a = (g - c) / (g + c);
  let b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0);
  return 0.5 * a * a * (1.0 + b * b);
}
fn lambda(c: f32, alpha2: f32) -> f32 {
  let c2 = max(c * c, 1e-8);
  return 0.5 * (-1.0 + sqrt(1.0 + alpha2 * (1.0 - c2) / c2));
}
// The specular layer's directional albedo, an analytic fit (Karis) of what Cycles tabulates: the energy the diffuse
// base below it loses, as Cycles' Principled BSDF layers them.
fn specular_albedo(s: Surface, nv: f32) -> f32 {
  if (s.eta == 0.0) { return 0.0; }
  let q = sqrt(s.alpha) * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
  let a004 = min(q.x * q.x, exp2(-9.28 * nv)) * q.x + q.y;
  let ab = vec2f(-1.04, 1.04) * a004 + q.zw;
  let f0 = (s.eta - 1.0) * (s.eta - 1.0) / ((s.eta + 1.0) * (s.eta + 1.0));
  return clamp(f0 * ab.x + ab.y, 0.0, 1.0);
}
// The surface's BSDF times the cosine, light arriving from wi and leaving to wo.
fn evaluate(s: Surface, wo: vec3f, wi: vec3f) -> vec3f {
  let nl = dot(s.n, wi);
  let nv = max(dot(s.n, wo), 1e-4);
  if (nl <= 0.0) { return vec3f(0.0); }
  var f = s.base * (1.0 - specular_albedo(s, nv)) * nl / PI;
  if (s.eta > 0.0) {
    let h = normalize(wo + wi);
    let nh = max(dot(s.n, h), 0.0);
    let a2 = s.alpha * s.alpha;
    let d = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
    let g = 1.0 / (1.0 + lambda(nv, a2) + lambda(nl, a2));
    f += vec3f(d * g * fresnel(dot(wo, h), s.eta) / (4.0 * nv));
  }
  return f;
}
// The lamps' light the surface sends to wo: one shadow ray each.
fn direct(s: Surface, wo: vec3f, count: ptr<function, u32>) -> vec3f {
  var sum = vec3f(0.0);
  for (var i = 0u; i < world.lights; i++) {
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
      let d = spot - s.p;
      far = length(d);
      to = d / far;
      irradiance = light.color.rgb / (4.0 * PI * far * far);
      far *= 0.999;
    }
    if (dot(s.face, to) <= 0.0) { continue; }
    let f = evaluate(s, wo, to);
    if (all(f == vec3f(0.0))) { continue; }
    *count += 1u;
    if (trace(s.p + s.face * 1e-4, to, far, true, SHADOW).triangle == 0xffffffffu) { sum += irradiance * f; }
  }
  return sum;
}
// GGX's visible normals sampled (Heitz 2018), in the frame of n.
fn visible_normal(s: Surface, wo: vec3f) -> vec3f {
  let frame = basis(s.n);
  let v = transpose(frame) * wo;
  let vh = normalize(vec3f(s.alpha * v.x, s.alpha * v.y, v.z));
  let l2 = vh.x * vh.x + vh.y * vh.y;
  let t1 = select(vec3f(1.0, 0.0, 0.0), vec3f(-vh.y, vh.x, 0.0) / sqrt(l2), l2 > 0.0);
  let t2 = cross(vh, t1);
  let r = sqrt(random());
  let phi = 2.0 * PI * random();
  let p1 = r * cos(phi);
  let k = 0.5 * (1.0 + vh.z);
  let p2 = (1.0 - k) * sqrt(max(0.0, 1.0 - p1 * p1)) + k * r * sin(phi);
  let nh = p1 * t1 + p2 * t2 + sqrt(max(0.0, 1.0 - p1 * p1 - p2 * p2)) * vh;
  return frame * normalize(vec3f(s.alpha * nh.x, s.alpha * nh.y, max(1e-6, nh.z)));
}
// The next direction from the surface and its ray's kind (DIFFUSE or GLOSSY), one lobe picked by its share of the
// energy; its weight multiplies throughput. A zero direction ends the path.
fn scatter(s: Surface, wo: vec3f, throughput: ptr<function, vec3f>) -> vec4f {
  let nv = max(dot(s.n, wo), 1e-4);
  let e = specular_albedo(s, nv);
  let diffuse = s.base * (1.0 - e);
  let share = e / max(e + dot(diffuse, vec3f(0.2126, 0.7152, 0.0722)), 1e-6);
  if (random() >= share) {
    *throughput *= diffuse / (1.0 - share);
    return vec4f(cosine(s.n), f32(DIFFUSE));
  }
  let h = visible_normal(s, wo);
  let wi = reflect(-wo, h);
  let nl = dot(s.n, wi);
  if (nl <= 0.0 || dot(s.face, wi) <= 0.0) { return vec4f(0.0); }
  let a2 = s.alpha * s.alpha;
  let g1 = 1.0 / (1.0 + lambda(nv, a2));
  let g2 = 1.0 / (1.0 + lambda(nv, a2) + lambda(nl, a2));
  *throughput *= vec3f(fresnel(dot(wo, h), s.eta) * g2 / g1 / share);
  return vec4f(wi, f32(GLOSSY));
}
// A contribution clamped as Cycles clamps samples (Light Paths > Clamping): Direct at the first bounce, Indirect after.
fn clamped(light: vec3f, bounce: u32) -> vec3f {
  let limit = select(world.clamp.y, world.clamp.x, bounce == 0u);
  let peak = max(light.r, max(light.g, light.b));
  return select(light, light * (limit / peak), limit > 0.0 && peak > limit);
}
// Light arriving along a ray, its first hit the path's bounce \`first\`: up to \`bounces\` more scatterings off the
// scene, the lamps' light at each surface, and the world where a ray leaves. \`smallest\` is the smallest pdf of the
// path's diffuse bounces so far, which Filter Glossy blurs glossy surfaces by, as Cycles does.
fn radiance(start: vec3f, heading: vec3f, kind: u32, first: u32, smallest: f32, bounces: u32, count: ptr<function, u32>) -> vec3f {
  var origin = start;
  var direction = heading;
  var ray = kind;
  var throughput = vec3f(1.0);
  var light = vec3f(0.0);
  var pdf = smallest;
  for (var bounce = first; bounce <= first + bounces; bounce++) {
    *count += 1u;
    let hit = trace(origin, direction, NO_HIT, false, ray);
    if (hit.triangle == NONE) { light += clamped(throughput * world.color.rgb, bounce); break; }
    var s = surface(hit, origin, direction);
    let blur = pdf * world.clamp.z;
    if (world.clamp.z > 0.0 && blur < 1.0) { s.alpha = max(s.alpha, sqrt(1.0 - blur) * 0.5); }
    light += clamped(throughput * direct(s, -direction, count), bounce);
    if (bounce == first + bounces) { break; }
    let next = scatter(s, -direction, &throughput);
    if (all(next.xyz == vec3f(0.0))) { break; }
    direction = next.xyz;
    ray = u32(next.w);
    if (ray == DIFFUSE) { pdf = min(pdf, max(dot(s.n, direction), 0.0) / PI); }
    origin = s.p + s.face * 1e-4;
  }
  return light;
}
`;

// Lights as the kernels read them: position (w: 0 sun, 1 point), direction (w: half angle or radius), colour by power.
function lightData(lights) {
  const data = new Float32Array(Math.max(1, lights.length) * 12);
  lights.forEach((l, i) => {
    const sun = l.type === 'SUN';
    data.set([...l.position, sun ? SUN : POINT, ...l.direction, sun ? l.angle / 2 : l.radius, ...l.color.map((c) => c * l.energy), 0], i * 12);
  });
  return data;
}

// Objects' hierarchies, in a worker where the page has workers (its build of a large object takes a while), else here.
let worker = null, asked = 0;
const waiting = new Map();
function buildObject({ positions, normals }) {
  if (!globalThis.Worker) {
    const { nodes, ...rest } = buildBLAS(positions, normals);
    return { nodes: packNodes(nodes), ...rest };
  }
  if (!worker) {
    worker = new Worker(new URL('./bvh-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, ...blas } }) => { waiting.get(id)(blas); waiting.delete(id); };
  }
  const id = ++asked;
  worker.postMessage({ id, positions: positions.slice(), normals: normals.slice() });
  return new Promise((resolve) => waiting.set(id, resolve));
}

/**
 * The scene on `device`, kept as bylonder_gpu_scene gives it: `update(source)` takes a whole scene (building only the
 * objects whose geometry changed), `move(instances)` only new instance transforms (the instances' hierarchy built again,
 * no object's); `bindGroup(pipeline)` binds it as a kernel's group 0, again after either.
 */
export function createGpuScene(device) {
  const objects = new Map(); // key -> { hash, blas }
  let buffers = null, layout = null, objectBoxes = [], source = null, version = 0;
  const groups = new WeakMap();
  const buffer = (data, usage) => {
    const made = device.createBuffer({ size: Math.max(16, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(made, 0, data);
    return made;
  };
  const replace = (name, data, usage = GPUBufferUsage.STORAGE) => {
    buffers[name]?.destroy();
    buffers[name] = buffer(data, usage);
  };

  // The instances (TLAS leaf order) and the TLAS's nodes after them; the world's settings with their counts.
  function placeInstances(instances) {
    const boxes = new Float32Array(instances.length * 6);
    instances.forEach(({ object, matrix }, i) => boxes.set(transformBox(objectBoxes[object], matrix), i * 6));
    const { nodes, order } = instances.length ? buildTLAS(boxes) : { nodes: [], order: [] };
    const top = new Float32Array(instances.length * 16 + nodes.length * 16), ints = new Int32Array(top.buffer);
    order.forEach((index, i) => {
      const { object, inverse } = instances[index];
      for (let r = 0; r < 3; r++) top.set(inverse[r], i * 16 + r * 4);
      ints[i * 16 + 12] = layout.roots[object];
    });
    top.set(packNodes(nodes), instances.length * 16);
    replace('top', top);
    const world = new ArrayBuffer(48);
    new Float32Array(world).set(source.world);
    new Uint32Array(world).set([source.lights.length, instances.length, instances.length * 4], 4);
    const [direct, indirect] = source.clamp ?? [0, 0], glossy = source.blur_glossy ?? 0;
    new Float32Array(world).set([direct, indirect, glossy > 0 ? 1 / glossy : 0], 8);
    replace('world', world, GPUBufferUsage.UNIFORM);
    version++;
  }

  return {
    get triangles() { return layout?.triangles ?? 0; },
    get version() { return version; },
    /** Takes a whole scene; resolves once on the GPU, the objects whose geometry changed built again off the page's thread. */
    async update(next) {
      const kept = new Map();
      await Promise.all(next.objects.map(async (object) => {
        const known = objects.get(object.key);
        kept.set(object.key, { hash: object.hash, object, blas: known?.hash === object.hash ? known.blas : await buildObject(object) });
      }));
      source = { ...next, lights: next.lights.filter((l) => l.type === 'SUN' || l.type === 'POINT') };
      buffers ??= {};
      objects.clear();
      for (const [key, value] of kept) objects.set(key, value);
      // Every object's nodes and triangles one after another, their leaves and roots offset to their place.
      const parts = next.objects.map((object) => objects.get(object.key));
      const nodeCount = parts.reduce((sum, { blas }) => sum + blas.nodes.length / 16, 0);
      const triangleCount = parts.reduce((sum, { blas }) => sum + blas.triangles.length / 12, 0);
      const nodes = new Float32Array(Math.max(1, nodeCount) * 16), triangles = new Float32Array(triangleCount * 12), normals = new Float32Array(triangleCount * 12);
      const roots = [];
      let nodeAt = 0, triangleAt = 0;
      for (const { blas, object } of parts) {
        roots.push(nodeAt);
        nodes.set(relocateNodes(blas.nodes, nodeAt, triangleAt), nodeAt * 16);
        const own = new Uint32Array(blas.triangles.slice().buffer), count = own.length / 12;
        // Triangles name their source triangle: its material's index and the ray kinds that see it instead.
        for (let i = 3; i < own.length; i += 12) own[i] = object.materials[own[i]];
        triangles.set(new Float32Array(own.buffer), triangleAt * 12);
        normals.set(blas.normals, triangleAt * 12);
        nodeAt += blas.nodes.length / 16;
        triangleAt += count;
      }
      layout = { roots, triangles: triangleCount };
      objectBoxes = parts.map(({ blas }) => blas.box);
      const materials = new Float32Array(Math.max(1, next.surfaces.length) * 8);
      next.surfaces.forEach(([color, roughness, eta], i) => materials.set([...color, roughness, eta], i * 8));
      replace('nodes', nodes);
      replace('triangles', triangles);
      replace('normals', normals);
      replace('materials', materials);
      replace('lights', lightData(source.lights));
      placeInstances(next.instances);
    },
    /** New transforms of the same instances: false where they are not the same (an update is needed). */
    move(instances) {
      if (!source || instances.length !== source.instances.length || instances.some((instance, i) => instance.object !== source.instances[i].object)) return false;
      source.instances = instances;
      placeInstances(instances);
      return true;
    },
    bindGroup(pipeline) {
      const cached = groups.get(pipeline);
      if (cached?.version === version) return cached.group;
      const order = ['nodes', 'triangles', 'normals', 'materials', 'lights', 'world', 'top'];
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: order.map((name, binding) => ({ binding, resource: { buffer: buffers[name] } })) });
      groups.set(pipeline, { version, group });
      return group;
    },
    destroy() {
      for (const b of Object.values(buffers ?? {})) b.destroy();
      buffers = null;
    },
  };
}

/** A scene uploaded once (createGpuScene's), resolved once it is on the GPU. */
export async function uploadScene(device, source) {
  const scene = createGpuScene(device);
  await scene.update(source);
  return scene;
}

const kernels = new WeakMap();
/**
 * A compute pipeline of `code` (after SCENE_WGSL) with entry point main, once per device: made asynchronously, as its
 * compile can take seconds (D3D's FXC) and the GPU process would hold the page's WebGL meanwhile.
 */
export function kernel(device, code) {
  if (!kernels.has(device)) kernels.set(device, new Map());
  const made = kernels.get(device);
  if (!made.has(code)) made.set(code, device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: SCENE_WGSL + code }), entryPoint: 'main' } }));
  return made.get(code);
}

/** A storage buffer of `size` bytes that can be read back, and its reading. */
export function readable(device, size) {
  const storage = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  async function read() {
    const staging = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(storage, 0, staging, 0, size);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const data = staging.getMappedRange().slice(0);
    staging.destroy();
    return data;
  }
  return { buffer: storage, read };
}
