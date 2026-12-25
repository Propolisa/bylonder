// SPDX-License-Identifier: MIT OR Apache-2.0
// The GPU ray tracer in a worker of its own: its WebGPU device, kernel compiles and dispatches never wait on the page's
// thread, nor the page on them. Messages in: scene (a whole scene, bylonder_gpu_scene's with its arrays), bake (lightmap
// texels). Messages out: ready (whether there is WebGPU), baked, error.
import { bakeLight } from './bake.js';
import { createGpuScene } from './scene.js';

let device = null, scene = null;

const ready = (async () => {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return false;
  const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
  device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize } });
  scene = createGpuScene(device);
  return true;
})();
ready.then((ok) => postMessage({ type: 'ready', ok }));

const handlers = {
  scene: ({ source }) => scene.update(source),
  async bake({ id, texels, samples, bounces, lamps }) {
    const rgb = await bakeLight(device, scene, { texels, samples, bounces, lamps });
    postMessage({ type: 'baked', id, rgb }, [rgb.buffer]);
  },
};

// Messages handled one at a time, in order.
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  queue = queue.then(async () => {
    if (!(await ready)) return;
    await handlers[data.type](data);
  }).catch((error) => postMessage({ type: 'error', message: error.message }));
};
