// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// A view's film, as the editor's views and an exported page draw it: its samples, each rendered with its own sub-pixel
// jitter, accumulated in scene linear with a Blackman-Harris reconstruction filter's weights, and their weighted average
// shown. Two post-processes first in the camera's chain: the film draws each sample's weighted colors and weights
// additively into the resolve's input, which keeps them from sample to sample, and the resolve divides; the display
// transform comes after.
import { Camera, Constants, Matrix, NullEngine, PostProcess, ShaderStore } from '@babylonjs/core';
import { halton } from './halton.js';

/** @typedef {import('@babylonjs/core').Scene} Scene */
/** @typedef {import('@babylonjs/core').RenderTargetWrapper} RenderTargetWrapper */
/** @typedef {[number, number]} Jitter */

/** The filter's radius in pixels: Blender's default Filter Size. */
export const FILTER_RADIUS = 1.5;

// The 4-term Blackman-Harris window's coefficients, as a function of the distance from its center.
const BLACKMAN_HARRIS = [0.35875, 0.48829, 0.14128, 0.01168];

ShaderStore.ShadersStore.bylonderFilmFragmentShader = `precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec2 texelSize;
uniform vec2 jitter;
uniform float radius;
uniform float weightScale;
// A view's first sample (all a moving view shows) takes its own pixel alone, unjittered: no filtering to pay for.
uniform float single;
const float PI = 3.14159265;
float filterWeight(float d) {
  float x = PI * d / radius;
  return ${BLACKMAN_HARRIS[0]} + ${BLACKMAN_HARRIS[1]} * cos(x) + ${BLACKMAN_HARRIS[2]} * cos(2.0 * x) + ${BLACKMAN_HARRIS[3]} * cos(3.0 * x);
}
void main(void) {
  if (single > 0.5) { gl_FragColor = texture2D(textureSampler, vUV) * weightScale; return; }
  vec4 sum = vec4(0.0);
  for (int y = -2; y <= 2; y++) {
    for (int x = -2; x <= 2; x++) {
      // A neighbor's sample lies at its pixel less the jitter the projection moved the image by.
      float d = length(vec2(float(x), float(y)) - jitter);
      if (d > radius) continue;
      sum += texture2D(textureSampler, vUV + vec2(float(x), float(y)) * texelSize) * filterWeight(d);
    }
  }
  gl_FragColor = sum * weightScale;
}`;

ShaderStore.ShadersStore.bylonderFilmResolveFragmentShader = `precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform float weights;
void main(void) {
  gl_FragColor = texture2D(textureSampler, vUV) / max(weights, 1e-8);
}`;

/** The filter's weight at a distance `d` within `radius`. @param {number} d @param {number} radius */
const filterWeight = (d, radius) => BLACKMAN_HARRIS.reduce((sum, a, i) => sum + a * Math.cos((i * Math.PI * d) / radius), 0);

/**
 * The weights a sample with this jitter adds to every pixel, the same for each: the film keeps its colors and coverage
 * (alpha, which a view without a background leaves for its own) and divides by these.
 * @param {Jitter} jitter @param {number} [radius]
 */
export function filmWeights(jitter, radius = FILTER_RADIUS) {
  let sum = 0;
  for (let y = -2; y <= 2; y++) {
    for (let x = -2; x <= 2; x++) {
      const d = Math.hypot(x - jitter[0], y - jitter[1]);
      if (d <= radius) sum += filterWeight(d, radius);
    }
  }
  return sum;
}

/** The jitter of a view's sample, in pixels, within its pixel (Halton bases 2 and 3). @param {number} sample @returns {Jitter} */
export const filmJitter = (sample) => [halton(sample + 1, 2) - 0.5, halton(sample + 1, 3) - 0.5];

/**
 * Adds a pixel offset to a projection matrix's values (Babylon's m), in place. A perspective projection carries it in
 * its z row, scaled by m[11] (+1 left-handed, -1 right-handed), so it survives the perspective divide; an orthographic
 * one in its translation.
 * @param {number[]} m @param {Jitter} jitter @param {number} width @param {number} height @param {boolean} [orthographic]
 */
export function jitterProjection(m, [dx, dy], width, height, orthographic = false) {
  const x = (2 * dx) / width, y = (2 * dy) / height;
  if (orthographic) { m[12] += x; m[13] += y; } else { m[8] += x * m[11]; m[9] += y * m[11]; }
  return m;
}

// The sample a scene's film is adding: its index, and a noise offset of its own that effects varying per sample (hashed
// transparency) shift their noise by.
/** @type {WeakMap<Scene, { index: number, offset: number }>} */
const sampling = new WeakMap();
/** The index of the sample a scene's film is adding, or null when it adds none. @param {Scene} scene */
export const filmSample = (scene) => sampling.get(scene)?.index ?? null;
/** The noise offset of the sample a scene's film is adding, in [0, 1), or 0 when it adds none. @param {Scene} scene */
export const filmOffset = (scene) => sampling.get(scene)?.offset ?? 0;

/**
 * A film on `camera`: up to `samples()` samples while the view stays the same, each jittered; any change of its view,
 * its size or the shaders its meshes drew with (one compiled, swapped in), or a `reset()`, starts again. Shaders of
 * other passes (shadows, overlays, probes) do not. `manual` leaves the samples to a caller, which jitters and adds them
 * itself.
 * @param {Scene} scene @param {Camera} camera
 */
export function createFilm(scene, camera) {
  const engine = scene.getEngine(), type = Constants.TEXTURETYPE_HALF_FLOAT;
  const film = new PostProcess('__film', 'bylonderFilm', ['texelSize', 'jitter', 'radius', 'weightScale', 'single'], null, 1, null, Constants.TEXTURE_NEAREST_SAMPLINGMODE, engine, false, null, type);
  const resolve = new PostProcess('__filmResolve', 'bylonderFilmResolve', ['weights'], null, 1, null, Constants.TEXTURE_NEAREST_SAMPLINGMODE, engine, false, null, type);
  camera.attachPostProcess(film, 0);
  camera.attachPostProcess(resolve, 1);
  film.alphaMode = Constants.ALPHA_ONEONE_ONEONE;
  // Its input is the scene's render, cleared to the world as the first post-process's is.
  film.forceAutoClearInAlphaMode = true;
  // The scene's depth as a texture, which what draws over the film reads.
  const stencil = engine.isStencilEnable;
  film.onSizeChangedObservable.add(() => {
    const target = film.inputTexture;
    if (!target.depthStencilTexture) target.createDepthStencilTexture(0, false, stencil, 1, stencil ? Constants.TEXTUREFORMAT_DEPTH24_STENCIL8 : Constants.TEXTUREFORMAT_DEPTH24);
  });
  const state = { jitter: /** @type {Jitter} */ ([0, 0]), adding: true, clear: true, size: '', weights: 0, single: false };
  // The resolve's input is the film's sum: cleared once per reset (and when its size changes), then each sample adds to
  // it, and its weights to the film's.
  resolve.autoClear = false;
  resolve.onActivateObservable.add(() => {
    const size = `${resolve.width}x${resolve.height}`;
    if (state.clear || size !== state.size) {
      Object.assign(state, { clear: false, size, weights: 0 });
      engine.clear({ r: 0, g: 0, b: 0, a: 0 }, true, false, false);
    }
  });
  // Neither pass draws until its shader has compiled: a sample's weights go in with its colors, and it counts once shown.
  let count = 0, signature = '', sampled = false, drawn = 0, shaders = 0;
  resolve.onApply = (effect) => {
    effect.setFloat('weights', state.weights);
    sampled = state.adding && state.weights > 0;
  };
  film.onApply = (effect) => {
    if (state.adding) state.weights += state.single ? 1 : filmWeights(state.jitter);
    effect.setFloat2('texelSize', 1 / film.width, 1 / film.height);
    effect.setFloat2('jitter', state.jitter[0], state.jitter[1]);
    effect.setFloat('radius', FILTER_RADIUS);
    effect.setFloat('weightScale', state.adding ? 1 : 0);
    effect.setFloat('single', state.single ? 1 : 0);
  };
  /** @type {Matrix | null} */
  let jittered = null;
  const viewOf = () => {
    const projection = camera.getProjectionMatrix(true).m;
    return [...camera.getViewMatrix().m, ...projection, engine.getRenderWidth(), engine.getRenderHeight(), shaders].join();
  };
  // The effect each of the camera's submeshes drew with in its own pass: a count that grows when one draws with another
  // (or for the first time), counted once compiled. Not the set of meshes drawn, which a sample's jitter can change at
  // the view's edge.
  const drew = new WeakMap();
  const drawnShaders = () => {
    const meshes = scene.getActiveMeshes();
    let changed = shaders;
    for (let i = 0; i < meshes.length; i++) {
      for (const subMesh of meshes.data[i].subMeshes ?? []) {
        const effect = /** @type {any} */ (subMesh)._drawWrappers?.[camera.renderPassId]?.effect;
        if (effect?.isReady() && drew.get(subMesh) !== effect.uniqueId) { drew.set(subMesh, effect.uniqueId); changed = shaders + 1; }
      }
    }
    return changed;
  };
  const before = scene.onBeforeCameraRenderObservable.add((rendering) => {
    if (rendering !== camera || controls.manual) return;
    const now = viewOf();
    if (now !== signature) { signature = now; count = 0; }
    if (count >= controls.samples()) { controls.sample(null); return; }
    if (!count) { state.clear = true; controls.sample([0, 0], 0, true); return; }
    const jitter = filmJitter(count), width = engine.getRenderWidth() * camera.viewport.width, height = engine.getRenderHeight() * camera.viewport.height;
    jittered = Matrix.FromArray(jitterProjection(Array.from(camera.getProjectionMatrix(true).m), jitter, width, height, camera.mode === Camera.ORTHOGRAPHIC_CAMERA));
    camera.freezeProjectionMatrix(jittered);
    // The scene took the camera's matrices before this observer: it takes them again, jittered.
    scene.updateTransformMatrix(true);
    controls.sample(jitter, count);
  });
  const after = scene.onAfterCameraRenderObservable.add((rendering) => {
    if (rendering !== camera) return;
    shaders = drawnShaders();
    sampling.delete(scene);
    if (jittered) camera.unfreezeProjectionMatrix();
    if (sampled && !controls.manual) count++;
    sampled = false;
    jittered = null;
  });
  // A frame a frame graph draws fires no camera observables: its sample ends with the frame.
  const afterFrame = scene.onAfterRenderObservable.add(() => sampling.delete(scene));
  // A lost context loses the samples the film holds: it starts again.
  const restored = engine.onContextRestoredObservable.add(() => controls.reset());
  const controls = {
    manual: false,
    /** The render target the scene draws into: the first post-process's input (the film's, or one before it), its depth a texture. @returns {RenderTargetWrapper | null} */
    target: () => (camera._postProcesses.find(Boolean) ?? film).inputTexture ?? null,
    samples: () => 1,
    /** Starts again: the next sample is the first. */
    reset() { state.clear = true; count = 0; },
    /** The camera's own projection while the sample renders, for what draws over the film unjittered; returns what puts the sample's back. */
    unjitter() {
      const sample = jittered;
      if (!sample) return () => {};
      camera.unfreezeProjectionMatrix();
      scene.updateTransformMatrix(true);
      return () => {
        camera.freezeProjectionMatrix(sample);
        scene.updateTransformMatrix(true);
      };
    },
    /** The jitter, in pixels, of the sample rendering now (none once the film is complete). @returns {Jitter} */
    get jitter() { return state.adding ? state.jitter : [0, 0]; },
    /** The samples it holds: their weighted sum and its weight (0 before the first), the light the view drew last. */
    history: () => ({ texture: resolve.inputTexture?.texture ?? null, weights: state.weights }),
    /** Whether the view holds all its samples. */
    get converged() { return controls.manual || count >= controls.samples(); },
    /**
     * The sample about to render: its jitter and index, or none to add (the film is complete and keeps what it holds);
     * single: its own pixel alone, unfiltered.
     * @param {Jitter | null} jitter @param {number} [index] @param {boolean} [single]
     */
    sample(jitter, index = 0, single = false) {
      Object.assign(state, { adding: !!jitter, single });
      if (!jitter) return void sampling.delete(scene);
      state.jitter = jitter;
      sampling.set(scene, { index, offset: halton((drawn = (drawn % 4096) + 1), 2) });
    },
    dispose() {
      scene.onBeforeCameraRenderObservable.remove(before);
      scene.onAfterCameraRenderObservable.remove(after);
      scene.onAfterRenderObservable.remove(afterFrame);
      engine.onContextRestoredObservable.remove(restored);
      if (jittered) camera.unfreezeProjectionMatrix();
      film.dispose(camera);
      resolve.dispose(camera);
    },
  };
  return controls;
}

/**
 * A page's film as a camera effect (camera-effects.js): `samples()` jittered samples, accumulated while the view stays
 * the same, started again as it moves, animates or `reset()` says. None without a GPU (a NullEngine), which draws no
 * samples.
 * @param {Scene} scene @param {() => number} samples
 */
export function filmEffect(scene, samples) {
  /** @type {ReturnType<typeof createFilm> | null} */
  let film = null;
  const animating = () => scene.animatables.length > 0 || scene.animationGroups.some((group) => group.isPlaying);
  scene.onBeforeRenderObservable.add(() => { if (animating()) film?.reset(); });
  return {
    /** @param {Camera} camera */
    attach(camera) { if (!(scene.getEngine() instanceof NullEngine)) film = Object.assign(createFilm(scene, camera), { samples }); },
    detach() { film?.dispose(); film = null; },
    reset() { film?.reset(); },
  };
}
