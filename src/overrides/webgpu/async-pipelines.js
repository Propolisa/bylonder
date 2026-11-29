// SPDX-License-Identifier: MIT OR Apache-2.0
// Override of Babylon's WebGPU engine (its render pipeline cache's device, _createRenderPipeline and
// getRenderPipeline, and _draw): render pipelines are made with createRenderPipelineAsync, and a draw whose pipeline is
// still being made is skipped, as shader-compile.js skips a mesh whose shaders compile. Babylon makes them with
// createRenderPipeline, which the GPU process compiles (FXC, DXC) before anything else it is asked, so a view turning
// to Rendered held the page for seconds. A pipeline the GPU rejects (FXC fails some WGSL) fails its effect as a compile
// error, once, so its meshes are skipped instead of an invalid pipeline voiding every frame's commands.
// `onPipelinesReadyObservable` tells when pipelines have arrived, so a view's samples start again.
// Goes when Babylon makes its render pipelines asynchronously and reports their errors to the effect.
import { Observable } from '@babylonjs/core/Misc/observable.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';

const PENDING = Symbol('pipeline pending');

export function asyncPipelines(engine) {
  const cache = engine._cacheRenderPipeline, device = engine._device;
  let effect = null, told = false;
  engine.onPipelinesReadyObservable = new Observable();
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
    const made = { pipeline: null }, owner = effect, context = owner?._pipelineContext;
    device.createRenderPipelineAsync(descriptor).then((pipeline) => { made.pipeline = pipeline; }, (error) => {
      if (!owner || owner._pipelineContext !== context || !context.stages) return;
      owner._processCompilationErrors(error);
      context.stages = null;
      owner._isReady = false;
    }).finally(tell);
    return made;
  };
  cache._device = new Proxy(device, {
    get: (target, name) => (name === 'createRenderPipeline' ? make : typeof target[name] === 'function' ? target[name].bind(target) : target[name]),
  });
  const getRenderPipeline = cache.getRenderPipeline.bind(cache);
  cache.getRenderPipeline = (...args) => {
    const made = getRenderPipeline(...args);
    if (made.pipeline) return made.pipeline;
    throw PENDING;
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

/**
 * What drew while pipelines were being made, drawn again: `scene`'s render-once targets (shadow maps, probes, the
 * world's cube) skipped the draws then, and would keep what they drew.
 */
export function drawOnceAgain(scene) {
  const once = (texture) => texture?.refreshRate === RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
  for (const texture of scene.textures) if (once(texture) && texture.resetRefreshCounter) texture.resetRefreshCounter();
  for (const light of scene.lights) {
    const map = light.getShadowGenerator?.()?.getShadowMap();
    if (once(map)) map.resetRefreshCounter();
  }
}
