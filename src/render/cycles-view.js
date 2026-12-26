// SPDX-License-Identifier: MIT OR Apache-2.0
// Cycles' Rendered shading in the 3D Viewport: with the scene's Render Engine set to Cycles, a view in Rendered shading
// shows Cycles' own interactive session of the scene (tools/blender-port/wasm/cycles-view.cc) on the device the scene
// and the Preferences name, refining up to Viewport Max Samples and starting over when the view or Main changes, as
// desktop Blender's viewport does. Its image enters the view's camera as the scene linear image before the display
// transform, so the view transform, look and exposure apply as to EEVEE's.
import { Color3, Constants, Effect, PostProcess, RawTexture, StandardMaterial } from '@babylonjs/core';
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { regionView3D } from '../editors/space_view3d/view3d-project.js';
import { RGN_TYPE_WINDOW } from '../windowmanager/wm-window.js';
import { report } from '../windowmanager/wm-reports.js';
import { cyclesModule, sceneEngine } from './cycles.js';
import { compilingKernels } from './cycles-webgpu/device.js';
import { onDenoiserArrived } from './oidn-page.js';
import { whenShadersLoad } from './osl.js';

const SHADER = 'bylonderCyclesView';
Effect.ShadersStore[`${SHADER}FragmentShader`] = `
varying vec2 vUV;
uniform sampler2D traced;
void main(void) { gl_FragColor = texture2D(traced, vUV); }`;
// How often Cycles is asked whether a view has something new to show.
const POLL = 30;
// The views Cycles renders at a time: each session holds one of the module's few spare threads (port/wasm.js), and a
// render takes two.
const SESSIONS = 3;

const { exports: x } = blenderModule;
const text = (at) => {
  const bytes = new Uint8Array(x.memory.buffer, at >>> 0);
  return new TextDecoder().decode(bytes.slice(0, bytes.indexOf(0)));
};
const displayPass = (passes) => passes?.findIndex((post) => post?.name?.startsWith('__displayTransform:')) ?? -1;

/**
 * Shows Cycles in the Rendered views of `scene` (Babylon's) of `world`: `views()` are the 3D Views, `wake()` has them
 * drawn again.
 */
export function registerCyclesView({ world, scene, views, wake }) {
  // 3D View -> its session's View and what draws its image: `camera` is the one that has them now, which views may share
  // (a camera view), each taking it as it draws.
  const shown = new Map(), engine = scene.getEngine();
  // None while a render holds the views: their sessions would take its threads and GPU.
  const wanted = (view3d) => cyclesModule() && !world.views?.held && view3d.active && view3d.rendered && views().includes(view3d) && sceneEngine(world) === 'CYCLES';

  // The view's session at the view it is drawn at, and its state: a new image goes into its texture.
  function trace(view, area, width, height) {
    if (!view.session && [...shown.values()].filter(({ session }) => session).length >= SESSIONS) {
      view.view3d.engineInfo = `Cycles renders ${SESSIONS} 3D Views at a time`;
      return;
    }
    const cycles = cyclesModule();
    world.mainSync.fillStandins(true);
    area.view3d = regionView3D(view.view3d);
    const [pixels, w, h, generation, status, error] = area.inContext(RGN_TYPE_WINDOW, (C) => {
      view.session ||= cycles.cycles_view_start(C, width, height, view.onCPU);
      return new Int32Array(x.memory.buffer, cycles.cycles_view_draw(view.session, C, width, height) >>> 0, 6).slice();
    });
    const failure = text(error), compiling = compilingKernels();
    if (failure && !view.onCPU) return onCPU(view, failure);
    view.view3d.engineInfo = failure || (compiling ? `GPU kernels to compile: ${compiling}` : text(status));
    if (!w || generation === view.generation) return;
    view.generation = generation;
    const halves = new Uint16Array(x.memory.buffer, pixels >>> 0, w * h * 4).slice(), size = view.texture?.getSize();
    if (size?.width === w && size.height === h) return view.texture.update(halves);
    view.texture?.dispose();
    view.texture = new RawTexture(halves, w, h, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
  }
  // A new session, the view showing its image until the first of it.
  function restart(view) {
    if (view.session) cyclesModule().cycles_view_stop(view.session);
    Object.assign(view, { session: 0, generation: 0 });
    wake();
  }
  // A scene the GPU cannot render goes on the CPU until the view leaves Rendered shading.
  function onCPU(view, failure) {
    report('WARNING', `Cycles' viewport renders on the CPU: ${failure}`);
    view.onCPU = true;
    restart(view);
  }
  // One whose session goes on without the denoiser may have rendered its last sample, and one that began without Open
  // Shading Language shades without it.
  const unheard = [onDenoiserArrived, whenShadersLoad].map((when) => when(() => shown.forEach(restart)));

  // The image right before the display transform, again after the camera's pipeline builds its post processes anew.
  function place(view, camera) {
    view.camera = camera;
    view.post ??= Object.assign(new PostProcess(SHADER, SHADER, [], ['traced'], 1, null, Constants.TEXTURE_NEAREST_SAMPLINGMODE, engine, false, null, Constants.TEXTURETYPE_HALF_FLOAT),
      { onApply: (effect) => effect.setTexture('traced', view.texture) });
    const passes = camera._postProcesses;
    if (passes[displayPass(passes) - 1] === view.post) return;
    if (passes.includes(view.post)) camera.detachPostProcess(view.post);
    camera.attachPostProcess(view.post, displayPass(camera._postProcesses));
  }
  // While a view shows Cycles' image, its pass draws the scene with an unlit material only, for the depth its overlays
  // test against (as Blender's overlays over Cycles draw over the scene's depth): EEVEE's materials are not drawn, nor
  // compiled, for it.
  let plain = null;
  function cover(view) {
    plain ??= Object.assign(new StandardMaterial('__cyclesViewDepth', scene), { disableLighting: true, emissiveColor: Color3.Black(), doNotSerialize: true });
    const pass = view.camera.renderPassId;
    for (const mesh of scene.meshes) {
      if (!mesh.material || mesh.metadata?.overlay || mesh.name.startsWith('__') || mesh.getMaterialForRenderPass(pass) === plain) continue;
      mesh.setMaterialForRenderPass(pass, plain);
      view.covered.add(mesh);
    }
  }
  // The camera as it was, for another view or shading.
  function lift(view) {
    if (!view?.camera) return;
    for (const mesh of view.covered) if (!mesh.isDisposed()) mesh.setMaterialForRenderPass(view.camera.renderPassId, undefined);
    view.covered.clear();
    view.camera.detachPostProcess(view.post);
    view.camera = null;
  }

  function leave(view) {
    lift(view);
    view.post?.dispose();
    view.texture?.dispose();
    view.view3d.engineInfo = '';
    if (view.session) cyclesModule().cycles_view_stop(view.session);
    shown.delete(view.view3d);
    wake();
  }

  function draw(camera) {
    const canvas = engine.activeView?.target, view3d = canvas && views().find((view) => view.canvas === canvas && view.camera === camera);
    const area = view3d && wanted(view3d) && displayPass(camera._postProcesses) >= 0 && world.view3dArea?.(view3d, false);
    const view = area ? shown.get(view3d) ?? { view3d, camera: null, session: 0, onCPU: false, generation: 0, texture: null, post: null, covered: new Set() } : null;
    for (const other of shown.values()) if (other !== view && other.camera === camera) lift(other);
    if (!view) return;
    shown.set(view3d, view);
    if (view.camera !== camera) lift(view);
    const { width, height } = camera.viewport;
    // While a job works on Main the view keeps its image.
    if (!world.mainSync.jobHoldsMain()) trace(view, area, Math.max(1, Math.round(engine.getRenderWidth() * width)), Math.max(1, Math.round(engine.getRenderHeight() * height)));
    // Until its first image the view draws as it did.
    if (!view.texture) return;
    place(view, camera);
    cover(view);
  }
  const observer = scene.onBeforeCameraRenderObservable.add(draw);

  // A session ends with its view's Rendered shading: also of a view that is not drawn any more.
  let compiling = 0;
  const poll = setInterval(() => {
    for (const view of shown.values()) if (!wanted(view.view3d)) leave(view);
    const news = [...shown.values()].some(({ session }) => session && cyclesModule().cycles_view_pending(session)) || (shown.size && compiling !== compilingKernels());
    compiling = compilingKernels();
    if (news) wake();
  }, POLL);

  return () => {
    clearInterval(poll);
    unheard.forEach((stop) => stop());
    scene.onBeforeCameraRenderObservable.remove(observer);
    for (const view of shown.values()) leave(view);
    plain?.dispose();
  };
}
