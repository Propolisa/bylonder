// SPDX-License-Identifier: MIT OR Apache-2.0
// Camera paths through a scene of scene.js on WebGPU, summed in a film a sample per pixel per dispatch: what a render
// and the Cycles viewport's progressive refinement share. Its interface (view, sample, read) is what a WebGPU Cycles
// device's film would offer in its place.
import { kernel, LANES, readable } from './scene.js';

const GROUP = Math.sqrt(LANES);
const FRAME_SIZE = 96;
// The most passes a sample spreads over; a pixel without samples yet shows the nearest row that has them, at most
// this far away.
const MAX_STRIDE = 16;
const RENDER = /* wgsl */ `
// A dispatch traces every stride-th row from row on: a pass of the sample over the whole view.
struct Frame { camera: mat4x4f, size: vec2u, sample: u32, bounces: u32, tan_half: vec2f, row: u32, stride: u32 }
@group(1) @binding(0) var<uniform> frame: Frame;
@group(1) @binding(1) var<storage, read_write> film: array<vec4f>;
@group(1) @binding(2) var<storage, read_write> rays: atomic<u32>;
@compute @workgroup_size(${GROUP}, ${GROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) local: u32) {
  lane = local;
  let y = id.y * frame.stride + frame.row;
  if (id.x >= frame.size.x || y >= frame.size.y) { return; }
  let pixel = y * frame.size.x + id.x;
  seed = pixel * 9781u + frame.sample * 6271u + 1u;
  _ = random();
  let ndc = vec2f((f32(id.x) + random()) / f32(frame.size.x) * 2.0 - 1.0, 1.0 - (f32(y) + random()) / f32(frame.size.y) * 2.0);
  let origin = frame.camera[3].xyz;
  let direction = normalize((frame.camera * vec4f(ndc * frame.tan_half, -1.0, 0.0)).xyz);
  var count = 0u;
  let light = radiance(origin, direction, CAMERA, 0u, NO_HIT, frame.bounces, &count);
  film[pixel] += vec4f(light, 1.0);
  atomicAdd(&rays, count);
}
`;

/**
 * A camera's view in Blender's space: its matrix_world as rows (it looks down its -Z, Y up) and the tangents of half
 * its field of view across and up, `angle` spanning the wider side.
 */
export function cameraView(matrix, angle, width, height) {
  const tan = Math.tan(angle / 2), aspect = height / width;
  return { matrix, halfs: width >= height ? [tan, tan * aspect] : [tan / aspect, tan] };
}

// The film's mean, for display: into a half float texture (the image a view samples where Babylon shares this device),
// or packed as half floats into a buffer to read back (where it draws with WebGL).
const RESOLVE = (target) => /* wgsl */ `
@group(0) @binding(0) var<storage, read> film: array<vec4f>;
@group(0) @binding(1) var<uniform> size: vec2u;
${target === 'texture' ? '@group(0) @binding(2) var image: texture_storage_2d<rgba16float, write>;' : '@group(0) @binding(2) var<storage, read_write> image: array<vec2u>;'}
@compute @workgroup_size(${GROUP}, ${GROUP})
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= size.x || id.y >= size.y) { return; }
  var sum = film[id.y * size.x + id.x];
  // A pixel without samples yet (its rows' pass still to come) shows the nearest row's, above or below.
  for (var d = 1u; d < ${MAX_STRIDE}u && sum.w == 0.0; d++) {
    if (id.y >= d) { sum = film[(id.y - d) * size.x + id.x]; }
    if (sum.w == 0.0 && id.y + d < size.y) { sum = film[(id.y + d) * size.x + id.x]; }
  }
  let mean = vec4f(sum.rgb / max(sum.w, 1.0), 1.0);
  ${target === 'texture' ? 'textureStore(image, id.xy, mean);' : 'image[id.y * size.x + id.x] = vec2u(pack2x16float(mean.rg), pack2x16float(mean.ba));'}
}`;
const resolvers = new WeakMap();
const resolver = (device, target) => {
  if (!resolvers.has(device)) resolvers.set(device, {});
  const made = resolvers.get(device);
  return (made[target] ??= device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: RESOLVE(target) }), entryPoint: 'main' } }));
};

/** Starts compiling the film's kernel on `device`, so the first film need not wait for it. */
export const prepareFilm = (device) => kernel(device, RENDER);

/** A film of `scene` (createGpuScene's) on `device`, refined a sample at a time, again from the start when it changes. */
export async function createFilm(device, scene) {
  const [pipeline, toTexture, toHalves] = await Promise.all([kernel(device, RENDER), resolver(device, 'texture'), resolver(device, 'buffer')]);
  const sizeBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  let halves = null;
  const frame = device.createBuffer({ size: FRAME_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const counter = readable(device, 16);
  let film = null, group = null, key = '', width = 0, height = 0, columns = null, halfs = null, bounces = 0, samples = 0, row = 0, stride = 1, drawn = scene.version;
  let resolved = null;
  const group0 = (resolvePipeline, target) => device.createBindGroup({ layout: resolvePipeline.getBindGroupLayout(0), entries: [{ buffer: film.buffer }, { buffer: sizeBuffer }, target].map((resource, binding) => ({ binding, resource })) });
  const dispatchResolve = (resolvePipeline, bindGroup) => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(resolvePipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / GROUP), Math.ceil(height / GROUP));
    pass.end();
    device.queue.submit([encoder.finish()]);
  };
  const resolve = (resolvePipeline, target) => dispatchResolve(resolvePipeline, group0(resolvePipeline, target));
  const reset = () => {
    samples = row = 0;
    if (film) device.queue.writeBuffer(film.buffer, 0, new Float32Array(width * height * 4));
    device.queue.writeBuffer(counter.buffer, 0, new Uint32Array(4));
  };
  return {
    /** Sets the image size, camera ({ matrix, halfs } of cameraView) and bounces; starts over when they change. */
    view(size, camera, pathBounces) {
      const next = JSON.stringify([size, camera, pathBounces]);
      if (next === key) return;
      key = next;
      if (size[0] !== width || size[1] !== height) {
        [width, height] = size;
        film?.buffer.destroy();
        film = readable(device, Math.max(16, width * height * 16));
        halves?.buffer.destroy();
        halves = readable(device, Math.max(16, width * height * 8));
        device.queue.writeBuffer(sizeBuffer, 0, new Uint32Array([width, height, 0, 0]));
        group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [frame, film.buffer, counter.buffer].map((buffer, binding) => ({ binding, resource: { buffer } })) });
      }
      columns = [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((r) => camera.matrix[r][c]));
      halfs = camera.halfs;
      bounces = pathBounces;
      reset();
    },
    reset,
    get samples() { return samples; },
    get size() { return { width, height }; },
    /** Queues `count` more samples of every pixel. */
    sample(count = 1) {
      for (let i = 0; i < count; i++) this.sampleRows(height);
    },
    /**
     * Queues about `count` more rows of the sample under way, spread over the whole view (every stride-th row), so a
     * view can spread a sample over frames and still refine everywhere at once; the sample counts once every row is in.
     */
    sampleRows(count) {
      // The scene changed: what the film holds is of the scene before.
      if (drawn !== scene.version) { drawn = scene.version; reset(); }
      if (row === 0) stride = Math.max(1, Math.min(MAX_STRIDE, Math.floor(height / Math.max(1, count))));
      const rows = Math.ceil((height - row) / stride);
      const data = new ArrayBuffer(FRAME_SIZE), f = new Float32Array(data), u = new Uint32Array(data);
      f.set(columns, 0); u.set([width, height, samples, bounces], 16); f.set(halfs, 20); u.set([row, stride], 22);
      device.queue.writeBuffer(frame, 0, data);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, scene.bindGroup(pipeline));
      pass.setBindGroup(1, group);
      pass.dispatchWorkgroups(Math.ceil(width / GROUP), Math.ceil(rows / GROUP));
      pass.end();
      device.queue.submit([encoder.finish()]);
      if (++row >= stride) { row = 0; samples++; }
    },
    /** Writes the film's mean into `texture` (rgba16float, the film's size, storage binding), rows from the top. */
    resolveTo(texture) {
      // Its view and bind group made once a texture and film.
      if (resolved?.texture !== texture || resolved.film !== film) resolved = { texture, film, group: group0(toTexture, texture.createView()) };
      dispatchResolve(toTexture, resolved.group);
    },
    /** The film's mean as half floats, RGBA per pixel, rows from the top. */
    async readHalves() {
      resolve(toHalves, { buffer: halves.buffer });
      return { halves: new Uint16Array(await halves.read()), width, height };
    },
    /** The film so far: RGB sums with the samples in w, rows from the top; and the rays traced since the start. */
    async read() {
      const [sums, rays] = await Promise.all([film.read(), counter.read()]);
      return { sums: new Float32Array(sums), rays: new Uint32Array(rays)[0], width, height };
    },
    dispose() {
      film?.buffer.destroy();
      halves?.buffer.destroy();
      sizeBuffer.destroy();
      frame.destroy();
      counter.buffer.destroy();
    },
  };
}
