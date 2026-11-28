// EEVEE's raytraced transmission (a Material's Raytraced Transmission, with the scene's Raytracing): a surface refracts
// the opaque scene drawn behind it, as EEVEE traces its radiance buffer, not the world alone. Blended surfaces too, which
// EEVEE does not trace (they refract its probes): what the setting means, as Cycles shows it. Babylon's way of it, as its
// glTF transmission draws it (KHR_materials_transmission's TransmissionHelper): the scene's opaque objects drawn again,
// for each camera before its own pass (scene.customRenderTargets), into a target the refraction block samples where the
// refracted ray meets the screen (Texture.PROJECTION_MODE). The ray is followed a millimetre, where EEVEE traces it to
// what it hits: a surface shows what lies straight behind it.
import { Constants, Material, RenderTargetTexture, Texture } from '@babylonjs/core';
import { setting } from '../io_scene_babylon/runtime/shader-host.js';

const STATE = Symbol('screenRefraction');
// The Material's Raytraced Transmission, and the value its shader was last marked for.
const refracts = (material) => !!(material && setting(material, 'use_raytrace_refraction'));
const traced = new WeakMap();
// What a refracting surface sees: the opaque objects of the scene's main pass, not itself nor what blends over it.
const opaque = (mesh) => mesh.renderingGroupId === 0 && !refracts(mesh.material) && !mesh.material?.needAlphaBlendingForMesh?.(mesh);

function stateOf(scene) {
  return (scene[STATE] ??= { raytracing: false, target: null });
}

function target(scene) {
  const state = stateOf(scene);
  if (state.target) return state.target;
  const texture = new RenderTargetTexture('__screenRefraction', { ratio: 1 }, scene, true, true, Constants.TEXTURETYPE_HALF_FLOAT);
  Object.assign(texture, { coordinatesMode: Texture.PROJECTION_MODE, depth: 0.001, gammaSpace: false, ignoreCameraViewport: true,
    disableImageProcessing: true, renderParticles: true, renderList: [], renderListPredicate: opaque });
  texture.clearColor = scene.clearColor.toLinearSpace();
  scene.customRenderTargets.push(texture);
  return (state.target = texture);
}

/** The scene's Raytracing (EEVEE's): refracting materials take the opaque scene while it is on, else the world. */
export function setScreenRefraction(scene, raytracing) {
  const state = stateOf(scene);
  if (state.raytracing === raytracing) return;
  state.raytracing = raytracing;
  if (!raytracing && state.target) {
    scene.customRenderTargets.splice(scene.customRenderTargets.indexOf(state.target), 1);
    state.target.dispose();
    state.target = null;
  }
  scene.markAllMaterialsAsDirty(Material.TextureDirtyFlag, refracts);
}

/** A Material's Raytraced Transmission, which may have changed: its shader follows. */
export function screenRefractionChanged(material) {
  const on = refracts(material);
  if (traced.get(material) === on) return;
  traced.set(material, on);
  material.markAsDirty(Material.TextureDirtyFlag);
}

/** A refraction block's texture: the opaque scene where the material traces transmission, else `fallback()`. */
export const refractionTexture = (material, fallback) => () =>
  (refracts(material) && stateOf(material.getScene()).raytracing ? target(material.getScene()) : fallback());
