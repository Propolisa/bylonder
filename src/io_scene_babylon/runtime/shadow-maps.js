// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// Lights' shadow maps as the app draws them (blenkernel/light/light-shadows.js) and an exported page does: each light's
// generator made by its type, a point or spot light moved within its radius for each film sample, and each map drawn
// again only when what it shows changed, a sun's cascades fitted to the view.
import { CascadedShadowGenerator, Constants, Light, Matrix, RenderTargetTexture, ShadowGenerator, Texture, Vector3 } from '@babylonjs/core';
import { setRenderList } from '../../overrides/babylon/render-list.js';
import { drawAgainUntilComplete } from '../../overrides/babylon/shadow-map-complete.js';
import '../../overrides/babylon/shadow-receiver-offset.js';
import { transparentShadows } from '../../overrides/babylon/transparent-shadow.js';
import { shadowBackfaceCulling } from '../../overrides/babylon/shadow-backface-culling.js';
import { setting } from './shader-host.js';
import { softSun } from '../../overrides/babylon/soft-sun.js';
import { fitCascadeDepths } from '../../overrides/babylon/sun-cascades.js';
import { halton } from './halton.js';

/** @typedef {import('@babylonjs/core').AbstractMesh} AbstractMesh */
/** @typedef {'POINT' | 'SUN' | 'SPOT' | 'AREA'} LightType */
/** @typedef {{ generator: ShadowGenerator, type: LightType, scale: number, state?: string }} ShadowMap */

const MAP_SIZE = 2048;
// A sun whose map spans its casters, not the view (light.metadata.shadowFitsCasters: Material Preview's studio sun), so
// that moving the view draws no map: one map, as large as the cascades together.
const FITTED_MAP_SIZE = 4096;
// How far, in meters, a caster's depth is pushed back from the light: below a brick's bump, past a cube map texel.
const DEPTH_BIAS = 0.005;
// How far a caster's depth is pushed back in its map's depth units (Babylon's generator bias).
export const SHADOW_BIAS = 0.002;

// Render > Shadows > Resolution: the maps' size scale (EEVEE's shadow_resolution_scale).
const resolutionScale = (/** @type {import('@babylonjs/core').Scene} */ scene) => setting(scene, 'eevee.shadow_resolution_scale') ?? 1;
const mapSize = (/** @type {number} */ size, /** @type {number} */ scale) => Math.max(16, Math.round(size * scale));

/** A light's type as Blender names it, from its Babylon class. @param {Light} light @returns {LightType | null} */
export const lightType = (light) => /** @type {(LightType | null)[]} */ (['POINT', 'SUN', 'SPOT', null, 'AREA'])[light.getTypeID()] ?? null;

// Each generator's filter as its light's settings chose it, whatever the drawing engine supports (Babylon's filters fall
// back to Poisson sampling without shadow samplers, as in Node's Null engine): what an export writes, so a package does
// not depend on the engine that wrote it.
/** @type {WeakMap<ShadowGenerator, object>} */
const FILTERS = new WeakMap();
/** @param {ShadowGenerator} generator */
export const shadowFilter = (generator) => ({ usePoissonSampling: false, usePercentageCloserFiltering: false, useContactHardeningShadow: false, ...FILTERS.get(generator),
  filteringQuality: generator.filteringQuality });
/** Whether a material's shadow lets light through by its alpha (Transparent Shadows, on by default). @param {any} material */
export const castsTransparentShadow = (material) => setting(material, 'use_transparent_shadow') !== false;
/** Whether a material's faces turned away from a light cast no shadow (Shadow Backface Culling). @param {any} material */
export const cullsShadowBackfaces = (material) => !!setting(material, 'use_backface_culling_shadow');
/** Whether a generator softens by its light's size (a sun's). @param {ShadowGenerator} generator */
export const softensBySize = (generator) => !!(/** @type {any} */ (FILTERS.get(generator))?.useContactHardeningShadow);

/**
 * Sets a shadow map's casters, in place and only when they changed; gives whether they did. Babylon's materials take a
 * light's shadow only while its map holds a caster: they take it again when that changes.
 * @param {ShadowGenerator} generator @param {AbstractMesh[]} meshes
 */
export function setCasters(generator, meshes) {
  const map = generator.getShadowMap();
  if (!map) return false;
  const had = !!map.renderList?.length, changed = setRenderList(map, meshes);
  if (had !== !!meshes.length) map.getScene()?.markAllMaterialsAsDirty(Constants.MATERIAL_LightDirtyFlag);
  return changed;
}

/**
 * A light's shadow generator, drawn once until `resetRefreshCounter`.
 * @param {Light} light @param {LightType} type
 */
export function createShadowGenerator(light, type) {
  // A sun's map spans the view's frustum in cascades, fine near the eye, as EEVEE's clipmaps are: one map over the
  // whole scene's bounds is too coarse for what a large scene (a sky dome, a ground plane) holds.
  const cascaded = type === 'SUN' && !light.metadata?.shadowFitsCasters && CascadedShadowGenerator.IsSupported;
  const shadowLight = /** @type {import('@babylonjs/core').IShadowLight} */ (/** @type {unknown} */ (light));
  if (type === 'SUN' && !cascaded) Object.assign(light, { autoUpdateExtends: true, autoCalcShadowZBounds: true });
  const scale = resolutionScale(light.getScene());
  const generator = cascaded ? Object.assign(new CascadedShadowGenerator(mapSize(MAP_SIZE, scale), /** @type {any} */ (light)), { numCascades: 4, lambda: 0.9, cascadeBlendPercentage: 0.05 })
    : new ShadowGenerator(mapSize(type === 'SUN' ? FITTED_MAP_SIZE : MAP_SIZE, scale), shadowLight);
  const cube = shadowLight.needCube();
  // EEVEE filters its shadows by a pixel or two (shadow_filter_radius); a cube map (a point or area light's) takes
  // Poisson sampling.
  // A cube map's depths are compared point by point, as EEVEE's shadow maps are: Babylon samples it bilinearly, which
  // blends a hashed (Dithered) caster's depths with what lies behind and shadows as if it were nearly opaque.
  FILTERS.set(generator, cube ? { usePoissonSampling: true } : type === 'SUN' ? { useContactHardeningShadow: true } : { usePercentageCloserFiltering: true });
  if (cube) {
    generator.usePoissonSampling = true;
    generator.getShadowMap()?.updateSamplingMode(Texture.NEAREST_SAMPLINGMODE);
  }
  else if (type === 'SUN') softSun(/** @type {any} */ (light), generator);
  else Object.assign(generator, { usePercentageCloserFiltering: true, filteringQuality: ShadowGenerator.QUALITY_HIGH });
  // Casters stay where they are: each receiver offsets its own lookup (overrides/babylon/shadow-receiver-offset.js).
  Object.assign(generator, { bias: SHADOW_BIAS, normalBias: 0 });
  const map = generator.getShadowMap();
  if (map) map.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE;
  drawAgainUntilComplete(generator);
  return shadowBackfaceCulling(transparentShadows(generator, castsTransparentShadow), cullsShadowBackfaces);
}

/**
 * A local light's depth bias, a share of its map's depth range (its shadowMinZ to shadowMaxZ).
 * @param {Light} light @param {ShadowGenerator} generator
 */
export const fitShadowBias = (light, generator) => {
  const { shadowMinZ, shadowMaxZ } = /** @type {any} */ (light);
  if (shadowMinZ + shadowMaxZ > 0) generator.bias = DEPTH_BIAS / (shadowMinZ + shadowMaxZ);
};

/**
 * A light's offset within its radius for a film's sample: none for the first (what a moving view shows, one stable
 * shadow), then points alternately on its sphere and within it, whose views from any side together spread evenly over
 * the disk the sphere shows, so the samples average the soft shadow of EEVEE's sphere light. A spot's (axis: the way it
 * shines) lie on the disk facing its cone: EEVEE draws the map from the light's center and traces toward that disk, so
 * what lies behind the light (a lamp's housing) casts no shadow. Babylon's radius of a light without one is 0.001.
 * @param {number | null} index @param {number} radius @param {Vector3 | null} [axis]
 */
export function shadowJitter(index, radius, axis = null) {
  if (!index || !(radius > 0.001)) return null;
  const phi = 2 * Math.PI * halton(index, 7);
  if (axis) {
    const r = radius * Math.sqrt(halton(index, 5)), side = Vector3.Cross(axis, Math.abs(axis.x) < 0.9 ? Vector3.Right() : Vector3.Up()).normalize();
    const up = Vector3.Cross(axis, side).normalize();
    return side.scale(r * Math.cos(phi)).addInPlace(up.scale(r * Math.sin(phi)));
  }
  const z = 2 * halton(index, 5) - 1, s = Math.sqrt(1 - z * z);
  const r = radius * (index % 2 ? 1 : Math.cbrt(halton(index, 11)));
  return new Vector3(r * s * Math.cos(phi), r * s * Math.sin(phi), r * z);
}

/**
 * Where a light is placed by something other than its position (the app's evaluated matrices of Blender's objects).
 * @typedef {{ matrixOf: (light: Light) => Matrix | null, setMatrix: (light: Light, matrix: Matrix) => void }} Placement
 */
/** @type {Placement} */
const POSITIONED = { matrixOf: () => null, setMatrix: () => {} };

// Where each jittered light rests, for what draws the light itself (its overlay) rather than its shadow.
/** @type {WeakMap<Light, Vector3>} */
const resting = new WeakMap();
/** A light's world position without a film sample's shadow jitter. @param {Light} light */
export const restingPosition = (light) => resting.get(light);

/**
 * Moves a point or spot light within its radius for the film's sample while its shadow map and the view draw, and back
 * after.
 * @param {import('@babylonjs/core').Scene} scene @param {(scene: any) => number | null} sample @param {Placement} placement
 */
function jitterPerSample(scene, sample, { matrixOf, setMatrix }) {
  /** @type {Map<Light, () => void>} */
  const moved = new Map();
  const before = (/** @type {any} */ light) => {
    if (moved.has(light)) return;
    const matrix = matrixOf(light), forward = new Vector3(0, -1, 0);
    // A Blender light shines along its local -Y in Babylon's axes (runtime/object-transform.js BLENDER_FORWARD).
    const axis = lightType(light) !== 'SPOT' ? null : matrix ? Vector3.TransformNormal(forward, matrix).normalize() : light.direction;
    const offset = shadowJitter(sample(scene), light.radius, axis);
    if (!offset) return;
    resting.set(light, matrix ? matrix.getTranslation() : light.computeWorldMatrix(true).getTranslation());
    if (matrix) {
      moved.set(light, () => setMatrix(light, matrix));
      setMatrix(light, matrix.clone().addTranslationFromFloats(offset.x, offset.y, offset.z));
    } else {
      const position = light.position.clone();
      moved.set(light, () => light.position.copyFrom(position));
      light.position.addInPlace(light.parent ? Vector3.TransformNormal(offset, Matrix.Invert(light.parent.getWorldMatrix())) : offset);
    }
  };
  const restore = () => {
    for (const [light, back] of moved) {
      back();
      light.computeWorldMatrix(true);
      resting.delete(light);
    }
    moved.clear();
  };
  // After the camera's draw, or after the frame where a frame graph draws it (no camera observables fire then).
  const afterCamera = scene.onAfterCameraRenderObservable.add(restore), afterFrame = scene.getEngine().onEndFrameObservable.add(restore);
  return {
    /** @param {Light} light @param {ShadowGenerator} generator */
    add: (light, generator) => generator.getShadowMap()?.onBeforeBindObservable.add(() => before(light), undefined, true),
    dispose: () => { scene.onAfterCameraRenderObservable.remove(afterCamera); scene.getEngine().onEndFrameObservable.remove(afterFrame); },
  };
}

// What a light's map shows, which no camera changes: the light where it draws (a film sample's jitter included), its
// casters, where they are, how their bones and shape keys pose them and whether their shadows let light through; a baked
// vertex animation changes always.
const ids = new WeakMap();
let nextId = 0;
const idOf = (/** @type {object | null | undefined} */ object) => (object ? ids.get(object) ?? ids.set(object, ++nextId).get(object) : 0);
// A skeleton's pose: its bones' world matrices' update flags, which Babylon raises whenever one changes.
const poseOf = (/** @type {import('@babylonjs/core').Skeleton | null} */ skeleton) => skeleton?.bones.reduce((sum, bone) => sum + bone.getWorldMatrix().updateFlag, 0);
/** @param {any} light @param {AbstractMesh[]} casters @param {number} sample */
function shadowState(light, casters, sample, matrixOf = POSITIONED.matrixOf) {
  const parts = [matrixOf(light)?.m.join() ?? light.position.asArray().join(), light.direction?.asArray().join(), light.shadowMinZ, light.shadowMaxZ, sample];
  for (const mesh of casters) {
    if (mesh.bakedVertexAnimationManager) return String(++nextId);
    parts.push(mesh.uniqueId, mesh.getWorldMatrix().updateFlag, idOf(mesh.getVertexBuffer('position')), /** @type {any} */ (mesh).thinInstanceCount, mesh.metadata?.instancesVersion,
      poseOf(mesh.skeleton), /** @type {any} */ (mesh).morphTargetManager?.influences.join(' '), castsTransparentShadow(mesh.material));
  }
  return parts.join();
}

/**
 * What a sun's cascades are fitted to: the camera's view, its film's jitter left out, and the casters' bounds.
 * @param {import('@babylonjs/core').Scene} scene @param {ShadowGenerator} generator @param {(mesh: AbstractMesh) => boolean} shaded
 */
function cascadeState(scene, generator, shaded) {
  const camera = scene.activeCamera, engine = scene.getEngine();
  if (!camera || !(generator instanceof CascadedShadowGenerator)) return '';
  fitCascadeDepths(camera, generator, shaded);
  const { fov, minZ, maxZ, mode, orthoLeft, orthoRight, orthoTop, orthoBottom, viewport } = camera, box = generator.shadowCastersBoundingInfo.boundingBox;
  return [camera.uniqueId, camera.getViewMatrix().m.join(), fov, minZ, maxZ, mode, orthoLeft, orthoRight, orthoTop, orthoBottom, viewport.width, viewport.height,
    engine.getRenderWidth(), engine.getRenderHeight(), box.minimumWorld.asArray().join(), box.maximumWorld.asArray().join(), generator.minDistance, generator.maxDistance].join();
}

/**
 * The shadow maps of a scene's lights: `add` makes a light's, which then follows the film's samples (`sample`, the
 * scene's sample index) and draws again whenever what it shows changed. `shaded`: the scene's own meshes, which a sun's
 * cascades span in an orthographic view; `active`: whether the maps draw at all; `version`: a count that changes when
 * what they show changed in ways their state does not see.
 * @param {import('@babylonjs/core').Scene} scene
 * @param {{ sample: (scene: any) => number | null, shaded: (mesh: AbstractMesh) => boolean, placement?: Placement, active?: () => boolean, version?: () => number }} options
 */
export function shadowMaps(scene, { sample, shaded, placement = POSITIONED, active = () => true, version = () => 0 }) {
  /** @type {Map<Light, ShadowMap>} */
  const maps = new Map();
  const jitter = jitterPerSample(scene, sample, placement);
  // After the film chose its sample (onBeforeCameraRender), before the camera draws its render targets. A sun takes no
  // sample's offset; its cascades follow the camera's view, not the film's jitter.
  const remove = (/** @type {Light} */ light) => {
    maps.get(light)?.generator.dispose();
    maps.delete(light);
  };
  /** A light's shadow map, made again. @param {Light} light @param {LightType} type */
  const add = (light, type) => {
    remove(light);
    const generator = createShadowGenerator(light, type);
    maps.set(light, { generator, type, scale: resolutionScale(scene) });
    if (type === 'POINT' || type === 'SPOT') jitter.add(light, generator);
    if (type !== 'SUN') fitShadowBias(light, generator);
    return generator;
  };
  const refresh = scene.onBeforeActiveMeshesEvaluationObservable.add(() => {
    // Render > Shadows: off, no light casts (Babylon's own switch, which leaves each light's Shadow as it is).
    scene.shadowsEnabled = setting(scene, 'eevee.use_shadows') ?? true;
    // A new resolution remakes each map at its size, with the casters it had.
    const scale = resolutionScale(scene);
    for (const [light, entry] of [...maps]) {
      if (entry.scale === scale) continue;
      const casters = [...(entry.generator.getShadowMap()?.renderList ?? [])];
      setCasters(add(light, entry.type), casters);
    }
    if (!active()) return;
    for (const [light, entry] of maps) {
      const map = entry.generator.getShadowMap(), sun = entry.type === 'SUN';
      if (!map) continue;
      // A map without casters is drawn empty once.
      const state = !map.renderList?.length ? 'empty'
        : `${version()}:${cascadeState(scene, entry.generator, shaded)}:${shadowState(light, map.renderList, sun ? 0 : sample(scene) ?? 0, placement.matrixOf)}`;
      if (state === entry.state) continue;
      entry.state = state;
      map.resetRefreshCounter();
      // Babylon splits a sun's cascades by the camera's clip range only when told: a view through a camera of another
      // Clip End otherwise picks cascades by the old depths and reads an empty one.
      if (entry.generator instanceof CascadedShadowGenerator) entry.generator.splitFrustum();
    }
  });
  return {
    maps,
    add,
    remove,
    dispose() {
      scene.onBeforeActiveMeshesEvaluationObservable.remove(refresh);
      for (const light of [...maps.keys()]) remove(light);
      jitter.dispose();
    },
  };
}

/** @type {WeakMap<import('@babylonjs/core').Scene, ReturnType<typeof shadowMaps>>} */
const pages = new WeakMap();
/** A mesh a page draws: not a helper of its own, nor one without vertices. @param {AbstractMesh} mesh */
export const drawnOnPage = (mesh) => !mesh.name.startsWith('__') && mesh.getTotalVertices() > 0;
/**
 * A page's shadow maps, one set per scene.
 * @param {import('@babylonjs/core').Scene} scene @param {(scene: any) => number | null} [sample]
 */
export function pageShadowMaps(scene, sample = () => null) {
  if (!pages.has(scene)) {
    const made = shadowMaps(scene, { sample, shaded: drawnOnPage });
    pages.set(scene, made);
    scene.onDisposeObservable.addOnce(() => made.dispose());
  }
  return /** @type {ReturnType<typeof shadowMaps>} */ (pages.get(scene));
}
