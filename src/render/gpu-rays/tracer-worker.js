// SPDX-License-Identifier: MIT OR Apache-2.0
// The GPU ray tracer in a worker of its own: its WebGPU device, kernel compiles and dispatches never wait on the page's
// thread, nor the page on them. Messages in: scene (a whole scene, bylonder_gpu_scene's with its arrays), move (new
// instance transforms), view (a view's size, camera, bounces and sample limit), drop (a view gone), bake (lightmap
// texels). Messages out: ready (whether there is WebGPU), image (a view's mean as half floats), baked, error.
import { bakeLight } from './bake.js';
import { createFilm, prepareFilm } from './path-trace.js';
import { createGpuScene } from './scene.js';

// A view's image goes out at most this often, once its first samples are in.
const SEND_EVERY = 100, SEND_FIRST = 8;
// Rows traced a turn, kept to about BAND_BUDGET ms of the GPU's time: the page draws on the same GPU between bands.
const BAND_BUDGET = 6;
let rows = 64;
let device = null, scene = null;
const views = new Map(); // id -> { film, making, limit, sent, at, sending }

const ready = (async () => {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return false;
  const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
  device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize } });
  scene = createGpuScene(device);
  prepareFilm(device);
  return true;
})();
ready.then((ok) => postMessage({ type: 'ready', ok }));

// Each active view a band of a sample a turn, the next turn once the GPU has done this one; images sent when due. The loop
// stops when every view is done and sent.
let running = false;
async function run() {
  if (running) return;
  running = true;
  for (;;) {
    let busy = false, sampled = false;
    const start = performance.now();
    for (const [id, view] of views) {
      if (!view.film?.size.width) continue;
      if (view.film.samples < view.limit) { view.film.sampleRows(rows); busy = sampled = true; }
      const due = view.film.samples !== view.sent && (view.film.samples <= SEND_FIRST || performance.now() - view.at >= SEND_EVERY);
      if (due && !view.sending) send(id, view);
      if (view.film.samples !== view.sent) busy = true;
    }
    if (!busy) break;
    // Waiting only to send: no work queued, so wait a little instead.
    if (sampled) {
      await device.queue.onSubmittedWorkDone();
      rows = Math.max(8, Math.min(4096, Math.round(rows * BAND_BUDGET / Math.max(0.1, performance.now() - start))));
    }
    else await new Promise((resolve) => setTimeout(resolve, 20));
  }
  running = false;
}
async function send(id, view) {
  view.sending = true;
  view.at = performance.now();
  const samples = view.film.samples;
  const { halves, width, height } = await view.film.readHalves();
  view.sending = false;
  if (views.get(id) !== view) return;
  view.sent = samples;
  postMessage({ type: 'image', id, halves, width, height, samples }, [halves.buffer]);
  run();
}

const handlers = {
  async scene({ source }) {
    await scene.update(source);
    run();
  },
  move({ instances }) {
    if (!scene.move(instances)) postMessage({ type: 'error', message: 'moved instances that are not the scene read' });
    run();
  },
  async view({ id, size, camera, bounces, limit }) {
    let view = views.get(id);
    if (!view) views.set(id, (view = { film: null, making: null, limit, sent: -1, at: 0, sending: false }));
    view.limit = limit;
    view.making ??= createFilm(device, scene).then((film) => { view.film = film; });
    await view.making;
    view.film.view(size, camera, bounces);
    if (view.film.samples !== view.sent || view.film.samples < limit) run();
  },
  drop({ id }) {
    views.get(id)?.film?.dispose();
    views.delete(id);
  },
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
