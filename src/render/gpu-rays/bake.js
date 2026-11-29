// SPDX-License-Identifier: MIT OR Apache-2.0
// Light reaching texels of a lightmap, traced on WebGPU through a scene of scene.js: what Cycles' Diffuse bake gives
// without its colour, its lamps' direct light optional. One sample of every texel per dispatch.
import { kernel, LANES, readable } from './scene.js';

const BAKE = /* wgsl */ `
struct Bake { count: u32, sample: u32, bounces: u32, lamps: u32 }
@group(1) @binding(0) var<uniform> bake: Bake;
@group(1) @binding(1) var<storage, read> points: array<vec4f>;
@group(1) @binding(2) var<storage, read> facing: array<vec4f>;
@group(1) @binding(3) var<storage, read_write> light: array<vec4f>;
@compute @workgroup_size(${LANES})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u, @builtin(local_invocation_index) local: u32) {
  lane = local;
  let i = id.y * groups.x * ${LANES}u + id.x;
  if (i >= bake.count || points[i].w == 0.0) { return; }
  seed = i * 9781u + bake.sample * 6271u + 1u;
  _ = random();
  let n = normalize(facing[i].xyz);
  let texel = white(points[i].xyz, n, n);
  var count = 0u;
  var sum = select(vec3f(0.0), direct(texel, n, &count), bake.lamps != 0u);
  if (bake.bounces > 0u) { sum += radiance(texel.p + n * 1e-4, cosine(n), DIFFUSE, bake.bounces - 1u, &count); }
  light[i] += vec4f(sum, 1.0);
}
`;

const pipelines = new WeakMap();
// WebGPU's least limit of workgroups along a dimension: more texels run in rows of it.
const MAX_GROUPS = 65535;

/**
 * The light at each texel (`points`: xyz and w, 0 where no surface; `normals`: xyz), `samples` paths each of up to
 * `bounces` diffuse bounces, with the lamps' direct light if `lamps`: RGB floats per texel.
 */
export async function bakeLight(device, scene, { points, normals, samples, bounces, lamps }) {
  if (!pipelines.has(device)) pipelines.set(device, kernel(device, BAKE));
  const pipeline = pipelines.get(device), count = points.length / 4, groups = Math.ceil(count / LANES);
  const input = (data) => {
    const buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  };
  const settings = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const pointBuffer = input(points), normalBuffer = input(normals), light = readable(device, count * 16);
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [settings, pointBuffer, normalBuffer, light.buffer].map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const sceneGroup = scene.bindGroup(pipeline);
  for (let sample = 0; sample < samples; sample++) {
    device.queue.writeBuffer(settings, 0, new Uint32Array([count, sample, bounces, lamps ? 1 : 0]));
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, sceneGroup);
    pass.setBindGroup(1, group);
    pass.dispatchWorkgroups(Math.min(groups, MAX_GROUPS), Math.ceil(groups / MAX_GROUPS));
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
  const sums = new Float32Array(await light.read());
  [settings, pointBuffer, normalBuffer, light.buffer].forEach((b) => b.destroy());
  const rgb = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const weight = sums[i * 4 + 3] || 1;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = sums[i * 4 + c] / weight;
  }
  return rgb;
}
