// SPDX-License-Identifier: MIT OR Apache-2.0
// Camera paths through a scene of scene.js on WebGPU: one sample per pixel per dispatch, summed in a film buffer.
import { kernel, LANES, readable } from './scene.js';

const GROUP = Math.sqrt(LANES);
const RENDER = /* wgsl */ `
struct Frame { camera: mat4x4f, size: vec2u, sample: u32, bounces: u32, tan_half: vec2f }
@group(1) @binding(0) var<uniform> frame: Frame;
@group(1) @binding(1) var<storage, read_write> film: array<vec4f>;
@group(1) @binding(2) var<storage, read_write> rays: atomic<u32>;
@compute @workgroup_size(${GROUP}, ${GROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) local: u32) {
  lane = local;
  if (id.x >= frame.size.x || id.y >= frame.size.y) { return; }
  let pixel = id.y * frame.size.x + id.x;
  seed = pixel * 9781u + frame.sample * 6271u + 1u;
  _ = random();
  let ndc = vec2f((f32(id.x) + random()) / f32(frame.size.x) * 2.0 - 1.0, 1.0 - (f32(id.y) + random()) / f32(frame.size.y) * 2.0);
  let origin = frame.camera[3].xyz;
  let direction = normalize((frame.camera * vec4f(ndc * frame.tan_half, -1.0, 0.0)).xyz);
  var count = 0u;
  let light = radiance(origin, direction, CAMERA, frame.bounces, &count);
  film[pixel] += vec4f(light, 1.0);
  atomicAdd(&rays, count);
}
`;

/** Renders through `camera` ({ matrix: Blender's matrix_world rows, angle }) of a scene uploaded by uploadScene. */
export function pathTracer(device, scene, camera) {
  const pipeline = kernel(device, RENDER);
  const sceneGroup = scene.bindGroup(pipeline);
  const frame = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const columns = [0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((r) => camera.matrix[r][c]));

  /** Traces `samples` per pixel; resolves with the film (RGB sums and the count in w), the rays and seconds taken. */
  async function render(width, height, samples, bounces) {
    const film = readable(device, width * height * 16), counter = readable(device, 16);
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(1), entries: [frame, film.buffer, counter.buffer].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const tanX = Math.tan(camera.angle / 2), aspect = height / width;
    const halfs = width >= height ? [tanX, tanX * aspect] : [tanX / aspect, tanX];
    const start = performance.now();
    for (let sample = 0; sample < samples; sample++) {
      const data = new ArrayBuffer(96), f = new Float32Array(data), u = new Uint32Array(data);
      f.set(columns, 0); u.set([width, height, sample, bounces], 16); f.set(halfs, 20);
      device.queue.writeBuffer(frame, 0, data);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, sceneGroup);
      pass.setBindGroup(1, group);
      pass.dispatchWorkgroups(Math.ceil(width / GROUP), Math.ceil(height / GROUP));
      pass.end();
      device.queue.submit([encoder.finish()]);
    }
    await device.queue.onSubmittedWorkDone();
    const seconds = (performance.now() - start) / 1000;
    const [sums, rays] = await Promise.all([film.read(), counter.read()]);
    film.buffer.destroy(); counter.buffer.destroy();
    return { sums: new Float32Array(sums), rays: new Uint32Array(rays)[0], seconds };
  }
  return { render };
}
