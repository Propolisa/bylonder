// WebGPU: render pipelines are made asynchronously, a draw skipped while its pipeline is being made; a pipeline the GPU
// rejects (FXC failing a shader on D3D12) fails its effect as a compile error, once, so its meshes are skipped instead
// of the invalid pipeline invalidating every frame's command buffer.
import assert from 'node:assert/strict';
import { asyncPipelines } from '../src/overrides/webgpu/async-pipelines.js';

const rejections = [];
const device = { createRenderPipelineAsync: async (descriptor) => { const error = rejections.shift(); if (error) throw error; return { made: descriptor.label }; } };
// A cache as Babylon's: getRenderPipeline makes a pipeline on a miss, through its device, and keeps it.
const cache = {
  _device: null, kept: new Map(),
  _createRenderPipeline(effect) { return this._device.createRenderPipeline({ label: effect.name }); },
  getRenderPipeline(fill, effect) {
    if (!this.kept.has(effect)) this.kept.set(effect, this._createRenderPipeline(effect));
    return this.kept.get(effect);
  },
};
const drawn = [];
const engine = { _cacheRenderPipeline: cache, _device: device, _draw(effect) { drawn.push(cache.getRenderPipeline(0, effect).made); } };
cache._device = device;
asyncPipelines(engine);
let ready = 0;
engine.onPipelinesReadyObservable.add(() => ready++);

const effect = (name) => {
  const context = { stages: {} };
  return { name, _isReady: true, _pipelineContext: context, failures: [], _processCompilationErrors(error) { this.failures.push(error.message); }, isReady() { return this._isReady && !!this._pipelineContext.stages; } };
};
const settle = () => new Promise((resolve) => setTimeout(resolve));

const good = effect('good');
engine._draw(good);
assert.deepEqual(drawn, [], 'a draw waits while its pipeline is made');
await settle();
assert.equal(ready, 1, 'the views are told the pipelines arrived');
engine._draw(good);
assert.deepEqual(drawn, ['good'], 'then draws with it');
assert.deepEqual(good.failures, []);

const bad = effect('bad');
rejections.push({ message: 'FXC compile failed with error: E_FAIL' });
engine._draw(bad);
engine._draw(bad);
await settle();
assert.deepEqual(bad.failures, ['FXC compile failed with error: E_FAIL'], 'reported once, as a compile error');
assert.equal(bad.isReady(), false, 'its meshes are skipped');
console.log('WebGPU pipelines: made asynchronously, a draw waiting for its own; one the GPU rejects fails its effect once');
