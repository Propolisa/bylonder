// SPDX-License-Identifier: MIT OR Apache-2.0
// Override of Babylon's HDRFiltering.prefilter: an environment's prefiltering (a 256 texel cube, 4096 samples a texel)
// held the GPU for a few hundred milliseconds in one frame. Here its faces are filtered a frame apart, and on WebGPU,
// where Babylon compiled its pipeline at once as a bake whose draws cannot wait (async-pipelines.js), its pipeline is
// asked for asynchronously first by one draw into a one texel cube. Goes when Babylon spreads its prefiltering itself.
import { EffectRenderer, HDRFiltering, Vector3 } from '@babylonjs/core';
import { nextFrame } from '../../windowmanager/frame-budget.js';

const prefilter = HDRFiltering.prototype.prefilter;
// Each face's up, right and front (Babylon's hdrFiltering.js _prefilterInternal).
const FACES = [
  [[0, 0, -1], [0, -1, 0], [1, 0, 0]], [[0, 0, 1], [0, -1, 0], [-1, 0, 0]], [[1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[1, 0, 0], [0, 0, -1], [0, -1, 0]], [[1, 0, 0], [0, -1, 0], [0, 0, 1]], [[-1, 0, 0], [0, -1, 0], [0, 0, -1]],
].map((face) => face.map((v) => Vector3.FromArray(v)));

// The filter drawn into `target`'s face, for its levels from `lods` (all of them, or the first only).
function drawFace(filtering, texture, target, face, lods) {
  const engine = filtering._engine, renderer = filtering._effectRenderer, effect = filtering._effectWrapper.effect;
  const width = texture.getSize().width;
  renderer.saveStates();
  renderer.setViewport();
  renderer.applyEffectWrapper(filtering._effectWrapper);
  effect.setFloat('hdrScale', filtering.hdrScale);
  effect.setFloat2('vFilteringInfo', width, Math.floor(Math.log2(width)) + 1);
  effect.setTexture('inputTexture', texture);
  effect.setVector3('up', FACES[face][0]);
  effect.setVector3('right', FACES[face][1]);
  effect.setVector3('front', FACES[face][2]);
  for (let lod = 0; lod < lods; lod++) {
    engine.bindFramebuffer(target, face, undefined, undefined, true, lod);
    renderer.applyEffectWrapper(filtering._effectWrapper);
    effect.setFloat('alphaG', lod === 0 ? 0 : 2 ** ((lod - filtering._lodGenerationOffset) / filtering._lodGenerationScale) / width);
    renderer.draw();
  }
  renderer.restoreStates();
  engine.restoreDefaultFramebuffer();
}

// Babylon's HDRFiltering._prefilterInternal, a face a frame.
async function prefilterOverFrames(filtering, texture) {
  const engine = filtering._engine, width = texture.getSize().width, levels = Math.log2(width) + 1;
  if (engine.pipelinesFor) {
    const probe = filtering._createRenderTarget(1);
    await engine.pipelinesFor(() => drawFace(filtering, texture, probe, 0, 1));
    probe.dispose();
  }
  const intTexture = texture.getInternalTexture();
  if (intTexture) engine.updateTextureSamplingMode(3, intTexture, true);
  const output = filtering._createRenderTarget(width);
  for (let face = 0; face < 6; face++) {
    if (face) await nextFrame();
    drawFace(filtering, texture, output, face, levels);
  }
  engine._releaseTexture(texture._texture);
  const { type, format } = output.texture;
  output._swapAndDie(texture._texture);
  Object.assign(texture._texture, { type, format });
  Object.assign(texture, { gammaSpace: false, lodGenerationOffset: filtering._lodGenerationOffset, lodGenerationScale: filtering._lodGenerationScale, _prefiltered: true });
}

HDRFiltering.prototype.prefilter = async function (texture) {
  if (!this._engine._features.allowTexturePrefiltering) return prefilter.call(this, texture);
  this._effectRenderer = new EffectRenderer(this._engine);
  this._effectWrapper = this._createEffect(texture);
  await this._effectWrapper.effect.whenCompiledAsync();
  await prefilterOverFrames(this, texture);
  this._effectRenderer.dispose();
  this._effectWrapper.dispose();
};
