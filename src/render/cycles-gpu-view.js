// SPDX-License-Identifier: MIT OR Apache-2.0
// Cycles' Rendered shading in the 3D Viewport on the GPU (Render properties > Sampling > Viewport > GPU): with the
// scene's Render Engine set to Cycles, a view in Rendered shading path-traces the scene with WebGPU (render/gpu-rays)
// and refines it a sample a frame up to Viewport Max Samples, as desktop Blender's Cycles viewport does, starting over
// when the view or Main changes. Its image enters the view's camera as the scene linear image before the display
// transform, so the view transform, look and exposure apply as to EEVEE's.
import { __class__, __kwargtrans__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { Camera, Constants, Effect, PostProcess, RawTexture, Vector3 } from '@babylonjs/core';
import { pointerStruct, registerClass, structFind } from '../python/bpy_rna.js';
import { registerSettings } from '../runtimes/runtimes.js';
import { report } from '../windowmanager/wm-reports.js';
import { cyclesModule, sceneEngine, whenCyclesLoads } from './cycles.js';
import { shadingKernelsShipped } from './cycles-webgpu/device.js';
import { createFilm, prepareFilm } from './gpu-rays/path-trace.js';
import { blenderMain, blenderModule, ID_RECALC_SYNC_TO_EVAL, ID_RECALC_TRANSFORM } from '../bmesh/bmesh-wasm.js';
import { createGpuScene } from './gpu-rays/scene.js';
import { installScene, readInstances, readScene } from './gpu-rays/scene-source.js';
import { sceneMessage, tracer } from './gpu-rays/tracer-client.js';

const kw = (keywords) => __kwargtrans__(keywords);
const SHADER = 'bylonderCyclesGpuView';
Effect.ShadersStore[`${SHADER}FragmentShader`] = `
varying vec2 vUV;
uniform sampler2D traced;
void main(void) { gl_FragColor = texture2D(traced, vec2(vUV.x, 1.0 - vUV.y)); }`;

registerSettings('Scene', {
  settings: (props) => ({
    cycles_gpu_viewport: props.BoolProperty(kw({ name: 'GPU', description: "Path-trace Cycles' Rendered shading in the 3D Viewport on the GPU with WebGPU: with Cycles' own kernels where they are shipped, else diffuse and Principled surfaces, sun and point lights and a uniform world, as Cycles shades them", default: false, options: new Set() })),
  }),
});

// A view's camera in Blender's space: Babylon's (x, y, z) is Blender's (x, z, y) (draw/mesh-batch-cache.js).
const blender = ({ x, y, z }) => [x, z, y];
function viewOf(camera) {
  const scene = camera.getScene(), m = camera.getProjectionMatrix().m;
  const [right, up, forward] = [Vector3.Right(), Vector3.Up(), Vector3.Forward(scene.useRightHandedSystem)].map((axis) => blender(camera.getDirection(axis)));
  const position = blender(camera.globalPosition);
  const back = forward.map((v) => -v);
  const matrix = [0, 1, 2].map((r) => [right[r], up[r], back[r], position[r]]).concat([[0, 0, 0, 1]]);
  return { matrix, halfs: [1 / m[0], 1 / m[5]] };
}
// A view's tracing: `set(size, camera, bounces, limit)` each frame, `bind(effect)` its image into the post-process,
// `busy` while it refines or an image is on its way, `dispose()`. `shown()` is called once it first has an image.
// On Babylon's WebGPU device (the editor drawing with WebGPU): a film on this page that resolves into a half float
// texture wrapped as Babylon's, so the image never leaves the GPU; its kernels compile asynchronously.
function sharedTracing(engine, gpu, shown) {
  let film = null, texture = null, wrapped = null, limit = 0;
  createFilm(gpu.device, gpu.scene).then((made) => { film = made; }, (error) => report('ERROR', `Cycles viewport on the GPU: ${error.message}`));
  return {
    get busy() { return !film || film.samples < limit; },
    bind: (effect) => effect._bindTexture('traced', wrapped),
    set(size, camera, bounces, sampleLimit) {
      if (!film) return;
      limit = sampleLimit;
      film.view(size, camera, bounces);
      if (film.samples >= limit && texture) return;
      film.sample(1);
      const [width, height] = size;
      if (texture?.width !== width || texture?.height !== height) {
        wrapped?.dispose();
        texture = gpu.device.createTexture({ size: [width, height], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
        wrapped = engine.wrapWebGPUTexture(texture);
        Object.assign(wrapped, { width, height, baseWidth: width, baseHeight: height, type: Constants.TEXTURETYPE_HALF_FLOAT, format: Constants.TEXTUREFORMAT_RGBA, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE });
      }
      film.resolveTo(texture);
      shown();
    },
    dispose() { film?.dispose(); wrapped?.dispose(); },
  };
}
// Elsewhere (WebGL): the tracer's worker traces the view and sends its image as half floats, a few times a second.
let tracings = 0;
function workerTracing(scene, worker, shown) {
  const id = ++tracings;
  let texture = null, key = '', limit = 0, samples = -1;
  const stop = worker.on('image', (image) => {
    if (image.id !== id) return;
    const { halves, width, height } = image;
    if (!texture || texture.getSize().width !== width || texture.getSize().height !== height) {
      texture?.dispose();
      texture = new RawTexture(halves, width, height, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
    } else texture.update(halves);
    samples = image.samples;
    shown();
  });
  return {
    get busy() { return samples < limit; },
    bind: (effect) => effect.setTexture('traced', texture),
    set(size, camera, bounces, sampleLimit) {
      limit = sampleLimit === Infinity ? 2 ** 31 : sampleLimit;
      const next = JSON.stringify([size, camera, bounces, limit]);
      if (next === key) return;
      key = next;
      samples = -1;
      worker.post({ type: 'view', id, size, camera, bounces, limit });
    },
    dispose() {
      stop();
      worker.post({ type: 'drop', id });
      texture?.dispose();
    },
  };
}

// Where Cycles' own kernels are shipped for its WebGPU device, Cycles renders the view itself (cycles-view.cc): an
// interactive session seen through the view's RegionView3D (`region()`), its display image (scene linear half floats)
// taken between its updates. `changed()` tells it Main changed.
function cyclesTracing(scene, region, shown) {
  const x = blenderModule.exports, cycles = cyclesModule(), main = blenderMain();
  let session = 0, texture = null, version = 0, changed = true, updated = 0;
  return {
    // Until its first image, then while Cycles keeps refining it.
    get busy() { return !updated || performance.now() - updated < 2000; },
    bind: (effect) => effect.setTexture('traced', texture),
    changed() { changed = true; },
    set() {
      main.view = region();
      session ||= cycles.cycles_view_start(main.C);
      const [pixels, width, height, next] = new Int32Array(x.memory.buffer, cycles.cycles_view_update(session, main.C, changed) >>> 0, 4);
      changed = false;
      if (!pixels || next === version) return;
      version = next;
      updated = performance.now();
      const halves = new Uint16Array(x.memory.buffer, pixels >>> 0, width * height * 4).slice();
      if (texture?.getSize().width !== width || texture?.getSize().height !== height) {
        texture?.dispose();
        // Cycles' display rows run bottom first.
        texture = new RawTexture(halves, width, height, Constants.TEXTUREFORMAT_RGBA, scene, false, true, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
      } else texture.update(halves);
      shown();
    },
    dispose() {
      if (session) cycles.cycles_view_stop(session);
      texture?.dispose();
    },
  };
}

const isRendered = (camera) => camera._postProcesses?.some((post) => post?.name?.startsWith('__displayTransform:'));

/**
 * Draws Cycles' Rendered views on the GPU in `scene` (Babylon's) of `world`; `wake()` asks the views to draw again
 * while they refine.
 */
export function registerCyclesGpuView({ world, scene, wake, icon, region }) {
  const cyclesScene = () => {
    const pointer = world.mainSync?.blender.scene;
    return pointer ? pointerStruct(structFind('Scene'), pointer, pointer) : null;
  };
  const views = new Map(); // camera -> { post, texture, film, reading, shown }
  // The scene on the GPU (createGpuScene's), kept as Main changes: moved instances move it, anything else reads it again.
  let gpu = null, pending = 'read', loading = null, approximated = [];
  const onlyMoved = (updates) => [...updates.values()].every((recalc) => (recalc & ~(ID_RECALC_TRANSFORM | ID_RECALC_SYNC_TO_EVAL)) === 0);
  const stopEvaluated = () => world.mainSync?.onEvaluated((updates) => {
    if (pending !== 'read') pending = onlyMoved(updates) ? 'move' : 'read';
    for (const view of views.values()) view.tracing.changed?.();
    wake();
  });
  let byCycles = false;
  whenCyclesLoads(() => shadingKernelsShipped().then((shipped) => { byCycles = shipped; }));
  let watching = null;
  async function load(kind) {
    const blenderMain = world.mainSync.blender, engine = scene.getEngine();
    if (!gpu) {
      const worker = engine.isWebGPU ? null : tracer();
      const [ok] = await Promise.all([worker ? worker.ready : true, installScene()]);
      if (!ok) return;
      gpu = worker ? { worker, source: null } : { device: engine._device, scene: createGpuScene(engine._device), source: null };
    }
    const instances = kind === 'move' && gpu.source ? readInstances(blenderMain, gpu.source) : null;
    if (instances && gpu.worker) gpu.worker.post({ type: 'move', instances });
    if (instances && (gpu.worker || gpu.scene.move(instances))) return;
    const source = readScene(blenderMain);
    if (gpu.worker) gpu.worker.post(...sceneMessage(source));
    else await gpu.scene.update(source);
    gpu.source = source;
    const { issues } = source;
    if (issues.length && issues.join() !== approximated.join()) report('WARNING', `Cycles viewport on the GPU shades as plain diffuse or leaves out: ${issues.join('; ')}`);
    approximated = issues;
  }

  // The view's image from its first sample on, before the display transform; until then the view draws as it did.
  const showTraced = (view) => {
    const post = new PostProcess(SHADER, SHADER, [], ['traced'], 1, null, Constants.TEXTURE_NEAREST_SAMPLINGMODE, scene.getEngine(), false, null, Constants.TEXTURETYPE_HALF_FLOAT);
    post.onApply = (effect) => view.tracing.bind(effect);
    return post;
  };
  // Right before the display transform, again after the camera's pipeline builds its post processes anew.
  const placeTraced = (camera, post) => {
    const passes = camera._postProcesses, display = passes.findIndex((p) => p?.name?.startsWith('__displayTransform:'));
    if (passes[display - 1] === post) return;
    if (passes.includes(post)) camera.detachPostProcess(post);
    camera.attachPostProcess(post, camera._postProcesses.findIndex((p) => p?.name?.startsWith('__displayTransform:')));
  };
  const detach = (camera) => {
    const view = views.get(camera);
    if (!view) return;
    if (view.post) camera.detachPostProcess(view.post);
    view.post?.dispose();
    view.tracing.dispose();
    views.delete(camera);
  };

  function draw(camera) {
    const settings = cyclesScene();
    const wanted = isRendered(camera) && camera.mode === Camera.PERSPECTIVE_CAMERA && sceneEngine(world) === 'CYCLES' && settings?.bylonder?.cycles_gpu_viewport;
    if (!wanted) return detach(camera);
    watching ??= stopEvaluated();
    if (pending && !loading && !byCycles) {
      const kind = pending;
      pending = null;
      loading = load(kind).then(() => { loading = null; wake(); }, (error) => { loading = null; report('ERROR', `Cycles viewport on the GPU: ${error.message}`); });
    }
    if (!byCycles && !gpu?.source) return;
    let view = views.get(camera);
    if (!view) {
      view = { post: null, tracing: null };
      const shown = () => { view.post ??= showTraced(view); wake(); };
      view.tracing = byCycles ? cyclesTracing(scene, () => region(camera), shown)
        : gpu.worker ? workerTracing(scene, gpu.worker, shown) : sharedTracing(scene.getEngine(), gpu, shown);
      views.set(camera, view);
    }
    if (view.post) placeTraced(camera, view.post);
    const engine = scene.getEngine();
    const size = [Math.max(1, Math.round(engine.getRenderWidth() * camera.viewport.width)), Math.max(1, Math.round(engine.getRenderHeight() * camera.viewport.height))];
    const { cycles } = settings;
    view.tracing.set(size, viewOf(camera), Math.min(cycles.max_bounces, cycles.diffuse_bounces), cycles.preview_samples || Infinity);
    if (view.tracing.busy) wake();
  }
  const observer = scene.onBeforeCameraRenderObservable.add(draw);

  // Once Cycles is loaded the viewport's kernel compiles in the background: its compile takes seconds.
  whenCyclesLoads(() => { if (scene.getEngine().isWebGPU) prepareFilm(scene.getEngine()._device); else if (globalThis.navigator?.gpu) tracer(); });
  whenCyclesLoads(() => registerClass(__class__('CYCLES_RENDER_PT_sampling_viewport_bylonder_gpu', [globalThis.__py_modules['_bpy.types'].Panel], {
    bl_label: 'GPU', bl_space_type: 'PROPERTIES', bl_region_type: 'WINDOW', bl_context: 'render', bl_parent_id: 'CYCLES_RENDER_PT_sampling_viewport',
    draw_header(C) {
      this.layout.label(kw({ text: '', icon_value: icon }));
      this.layout.prop(C.scene.bylonder, 'cycles_gpu_viewport', kw({ text: '' }));
    },
    draw() {
      const { layout } = this;
      if (!globalThis.navigator?.gpu) return layout.label(kw({ text: 'Needs WebGPU', icon: 'ERROR' }));
      // What the GPU cannot shade as Cycles does yet, as the scene last read showed it.
      for (const issue of approximated) layout.label(kw({ text: issue, icon: 'INFO' }));
      if (!approximated.length) layout.label(kw({ text: 'Rendered views path-traced with WebGPU' }));
    },
  })));

  return () => {
    scene.onBeforeCameraRenderObservable.remove(observer);
    for (const camera of [...views.keys()]) detach(camera);
    watching?.();
    gpu?.scene?.destroy();
    gpu = null;
  };
}
