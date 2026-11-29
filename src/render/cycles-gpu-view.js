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
import { sceneEngine, whenCyclesLoads } from './cycles.js';
import { createFilm, prepareFilm } from './gpu-rays/path-trace.js';
import { ID_RECALC_SYNC_TO_EVAL, ID_RECALC_TRANSFORM } from '../bmesh/bmesh-wasm.js';
import { createGpuScene } from './gpu-rays/scene.js';
import { gpuDevice, installScene, readInstances, readScene } from './gpu-rays/scene-source.js';

const kw = (keywords) => __kwargtrans__(keywords);
const SHADER = 'bylonderCyclesGpuView';
Effect.ShadersStore[`${SHADER}FragmentShader`] = `
varying vec2 vUV;
uniform sampler2D traced;
void main(void) { gl_FragColor = texture2D(traced, vec2(vUV.x, 1.0 - vUV.y)); }`;

registerSettings('Scene', {
  settings: (props) => ({
    cycles_gpu_viewport: props.BoolProperty(kw({ name: 'GPU', description: "Path-trace Cycles' Rendered shading in the 3D Viewport on the GPU with WebGPU: diffuse and Principled surfaces, sun and point lights and a uniform world, as Cycles shades them", default: false, options: new Set() })),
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
const isRendered = (camera) => camera._postProcesses?.some((post) => post?.name?.startsWith('__displayTransform:'));

/**
 * Draws Cycles' Rendered views on the GPU in `scene` (Babylon's) of `world`; `wake()` asks the views to draw again
 * while they refine.
 */
export function registerCyclesGpuView({ world, scene, wake, icon }) {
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
    wake();
  });
  let watching = null;
  async function load(kind) {
    const blenderMain = world.mainSync.blender;
    const [device] = await Promise.all([gpuDevice(), installScene()]);
    if (!device) return;
    gpu ??= { device, scene: createGpuScene(device), source: null };
    const instances = kind === 'move' && gpu.source ? readInstances(blenderMain, gpu.source) : null;
    if (instances && gpu.scene.move(instances)) return;
    const source = readScene(blenderMain);
    await gpu.scene.update(source);
    gpu.source = source;
    const { issues } = gpu.source;
    if (issues.length && issues.join() !== approximated.join()) report('WARNING', `Cycles viewport on the GPU shades as plain diffuse or leaves out: ${issues.join('; ')}`);
    approximated = issues;
  }

  // The view's image from its first sample on, before the display transform; until then the view draws as it did.
  const showTraced = (camera, view) => {
    const post = new PostProcess(SHADER, SHADER, [], ['traced'], 1, null, Constants.TEXTURE_NEAREST_SAMPLINGMODE, scene.getEngine(), false, null, Constants.TEXTURETYPE_HALF_FLOAT);
    post.onApply = (effect) => effect.setTexture('traced', view.texture);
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
    view.texture?.dispose();
    view.film?.dispose();
    views.delete(camera);
  };

  function draw(camera) {
    const settings = cyclesScene();
    const wanted = isRendered(camera) && camera.mode === Camera.PERSPECTIVE_CAMERA && sceneEngine(world) === 'CYCLES' && settings?.bylonder?.cycles_gpu_viewport;
    if (!wanted) return detach(camera);
    watching ??= stopEvaluated();
    if (pending && !loading) {
      const kind = pending;
      pending = null;
      loading = load(kind).then(() => { loading = null; wake(); }, (error) => { loading = null; report('ERROR', `Cycles viewport on the GPU: ${error.message}`); });
    }
    let view = views.get(camera);
    if (!view) views.set(camera, (view = { post: null, texture: null, film: null, making: null, reading: false, shown: -1 }));
    if (!gpu?.source) return;
    view.making ??= createFilm(gpu.device, gpu.scene).then((film) => { view.film = film; wake(); }, (error) => report('ERROR', `Cycles viewport on the GPU: ${error.message}`));
    if (!view.film) return;
    if (view.post) placeTraced(camera, view.post);
    const engine = scene.getEngine();
    const size = [Math.max(1, Math.round(engine.getRenderWidth() * camera.viewport.width)), Math.max(1, Math.round(engine.getRenderHeight() * camera.viewport.height))];
    const { cycles } = settings, limit = cycles.preview_samples || Infinity;
    view.film.view(size, viewOf(camera), Math.min(cycles.max_bounces, cycles.diffuse_bounces));
    if (view.film.samples < limit) view.film.sample(1);
    if (!view.reading && view.shown !== view.film.samples) {
      view.reading = true;
      const samples = view.film.samples;
      view.film.read().then(({ sums, width, height }) => {
        view.reading = false;
        if (views.get(camera) !== view) return;
        for (let i = 0; i < sums.length; i += 4) {
          const weight = sums[i + 3] || 1;
          sums[i] /= weight; sums[i + 1] /= weight; sums[i + 2] /= weight; sums[i + 3] = 1;
        }
        if (view.texture?.getSize().width !== width || view.texture?.getSize().height !== height) {
          view.texture?.dispose();
          view.texture = new RawTexture(sums, width, height, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
        } else view.texture.update(sums);
        view.post ??= showTraced(camera, view);
        view.shown = samples;
        wake();
      });
    }
    if (view.film.samples < limit || view.reading) wake();
  }
  const observer = scene.onBeforeCameraRenderObservable.add(draw);

  // Once Cycles is loaded the viewport's kernel compiles in the background: its compile takes seconds.
  whenCyclesLoads(() => gpuDevice().then((device) => device && prepareFilm(device)));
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
    gpu?.scene.destroy();
    gpu = null;
  };
}
