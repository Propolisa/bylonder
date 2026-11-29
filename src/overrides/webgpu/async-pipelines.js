// SPDX-License-Identifier: MIT OR Apache-2.0
// Override of Babylon's WebGPU engine (its render pipeline cache's device, _createRenderPipeline and
// getRenderPipeline, and _draw): a draw that can wait (waitWhileMade) has its render pipeline made with
// createRenderPipelineAsync and is skipped until it arrives, as shader-compile.js skips a mesh whose shaders compile, and
// drawn again then. Babylon makes them with createRenderPipeline, which the GPU process compiles (FXC, DXC) before
// anything else it is asked, so a view turning to Rendered held the page for seconds. A draw that cannot wait (a bake
// such as Babylon's environment prefiltering, run once) has its pipeline made at once, as Babylon makes it. A pipeline the GPU rejects (FXC fails some WGSL) fails its
// effect as a compile error, once, so its meshes are skipped instead of an invalid pipeline voiding every frame's
// commands. `onPipelinesReadyObservable` tells when pipelines have arrived, so a view's samples start again.
// Goes when Babylon makes its render pipelines asynchronously and reports their errors to the effect.
import { Observable } from '@babylonjs/core/Misc/observable.js';

const PENDING = Symbol('pipeline pending');

export function asyncPipelines(engine) {
  const cache = engine._cacheRenderPipeline, device = engine._device;
  let effect = null, told = false, collecting = null;
  engine.onPipelinesReadyObservable = new Observable();
  // The pipelines asked for, and how many of them have arrived.
  engine.pipelinesMade = { asked: 0, made: 0 };
  // What a draw now does while its pipeline is made (waitWhileMade's scenes say): null, it cannot wait (its pipeline is
  // made at once); else what makes it be drawn again (nothing for a view's own draws, which it redoes every frame).
  engine._waitFor = () => null;
  // The effect whose pipeline the cache makes now.
  const create = cache._createRenderPipeline.bind(cache);
  cache._createRenderPipeline = (forEffect, ...args) => {
    effect = forEffect;
    try { return create(forEffect, ...args); } finally { effect = null; }
  };
  // Once per task, however many pipelines arrived in it.
  const tell = () => {
    if (told) return;
    told = true;
    queueMicrotask(() => { told = false; engine.onPipelinesReadyObservable.notifyObservers(engine); });
  };
  // What the cache keeps for a pipeline: a placeholder that holds it once the device has made it.
  const make = (descriptor) => {
    const made = { pipeline: null, descriptor }, owner = effect, context = owner?._pipelineContext;
    if (!engine._waitFor()) {
      made.pipeline = device.createRenderPipeline(descriptor);
      return made;
    }
    engine.pipelinesMade.asked++;
    made.arrived = device.createRenderPipelineAsync(descriptor).then((pipeline) => { made.pipeline = pipeline; }, (error) => {
      if (!owner || owner._pipelineContext !== context || !context.stages) return;
      owner._processCompilationErrors(error);
      context.stages = null;
      owner._isReady = false;
    }).finally(() => {
      engine.pipelinesMade.made++;
      tell();
    });
    collecting?.push(made.arrived);
    return made;
  };
  cache._device = new Proxy(device, {
    get: (target, name) => (name === 'createRenderPipeline' ? make : typeof target[name] === 'function' ? target[name].bind(target) : target[name]),
  });
  const getRenderPipeline = cache.getRenderPipeline.bind(cache);
  cache.getRenderPipeline = (...args) => {
    const made = getRenderPipeline(...args);
    if (made.pipeline) return made.pipeline;
    const again = engine._waitFor();
    // Asked for by a draw that cannot wait: made now, as Babylon would.
    if (!again) return (made.pipeline = device.createRenderPipeline(made.descriptor));
    again();
    collecting?.push(made.arrived);
    throw PENDING;
  };
  // Runs `draws` with their pipelines made asynchronously (the draws skipped meanwhile); resolves once those arrived, so
  // a bake drawn after it finds them made.
  engine.pipelinesFor = (draws) => {
    const asked = (collecting = []), before = engine._waitFor;
    engine._waitFor = () => NOTHING;
    try { draws(); } finally { engine._waitFor = before; collecting = null; }
    return Promise.allSettled(asked);
  };
  const draw = engine._draw.bind(engine);
  engine._draw = (...args) => {
    try {
      draw(...args);
    } catch (error) {
      if (error !== PENDING) throw error;
    }
  };
  return engine;
}

const NOTHING = () => {};

/**
 * Lets `scene`'s draws wait for their pipelines: a view's own (within a camera's render, outside its render targets),
 * which it redoes every frame, and a render target's (shadow maps, probes, the world's cube), which draws again once
 * they arrive instead of keeping what it drew without them. Others (a bake such as Babylon's environment prefiltering)
 * get their pipelines at once.
 */
export function waitWhileMade(scene) {
  const engine = scene.getEngine();
  if (!engine.onPipelinesReadyObservable) return;
  let cameras = 0, targets = 0;
  scene.onBeforeCameraRenderObservable.add(() => { cameras++; });
  scene.onAfterCameraRenderObservable.add(() => { cameras--; });
  scene.onBeforeRenderTargetsRenderObservable.add(() => { targets++; });
  scene.onAfterRenderTargetsRenderObservable.add(() => { targets--; });
  // The scene's render target drawing now, if any.
  const targetDrawing = () => {
    const wrapper = engine._currentRenderTarget;
    return wrapper ? scene.textures.find((texture) => texture.renderTarget === wrapper && texture.resetRefreshCounter) : null;
  };
  const before = engine._waitFor;
  engine._waitFor = () => {
    if (cameras > 0 && targets === 0) return NOTHING;
    const target = targetDrawing();
    return target ? () => target.resetRefreshCounter() : before();
  };
}
