// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// The 3D View's shadings a package ships (its IR's `shading:MATERIAL` and `shading:RENDERED` entities), one shown at a
// time: the scene's world and lights, or the studio light lighting the scene at its Strength and Rotation and behind it
// at its World Opacity and Blur, as the 3D View draws Material Preview (eevee_lookdev.cc; studio-light.js).
import { HDRCubeTexture, Matrix } from '@babylonjs/core';
import { NO_MESH_LAYER, studioSky, studioYawToRef } from './studio-light.js';

/** @typedef {import('@babylonjs/core').Scene} Scene */
/** @typedef {import('@babylonjs/core').AbstractMesh} AbstractMesh */
/** @typedef {'MATERIAL' | 'RENDERED'} ShadingType */
/** @typedef {{ names: ShadingType[], current: () => ShadingType, set: (name: ShadingType) => void }} Shadings */

/**
 * The scene's shadings, `opening` shown.
 * @param {Scene} scene
 * @param {import('./ir.js').IR} ir
 * @param {string} root the package's URL, the studio lights' files relative to it
 * @param {{ box?: AbstractMesh } | undefined} world the scene's world (world.js), whose box a studio light hides
 * @param {ShadingType} opening
 * @returns {Shadings}
 */
export function shadings(scene, ir, root, world, opening) {
  const profiles = Object.fromEntries(Object.values(ir.entities).filter((e) => e.type.startsWith('shading:')).map((e) => [e.inputs.type, e.inputs]));
  const own = { environment: scene.environmentTexture, intensity: scene.environmentIntensity }, masks = new Map(), textures = new Map();
  /** @type {AbstractMesh | null} */
  let sky = null, current = opening;
  /** @param {string} file @returns {HDRCubeTexture} */
  const studio = (file) => textures.get(file) ?? textures.set(file, new HDRCubeTexture(new URL(file, root).href, scene, 256, false, true, false, true)).get(file);
  /** @param {boolean} on */
  const sceneLights = (on) => {
    for (const light of scene.lights) {
      if (!masks.has(light)) masks.set(light, light.includeOnlyWithLayerMask);
      light.includeOnlyWithLayerMask = on ? masks.get(light) : NO_MESH_LAYER;
    }
  };
  /** @param {ShadingType} name */
  const set = (name) => {
    const p = profiles[name];
    if (!p) return;
    current = name;
    const rendered = p.type === 'RENDERED';
    sceneLights(rendered ? p.use_scene_lights_render : p.use_scene_lights);
    const sceneWorld = !p.file;
    world?.box?.setEnabled(sceneWorld);
    sky?.setEnabled(false);
    if (sceneWorld) return void Object.assign(scene, { environmentTexture: own.environment, environmentIntensity: own.intensity });
    const light = studio(p.file), rotation = studioYawToRef(p.studiolight_rotate_z, new Matrix());
    light.setReflectionTextureMatrix(rotation);
    Object.assign(scene, { environmentTexture: light, environmentIntensity: p.studiolight_intensity });
    if (p.studiolight_background_alpha <= 0) return;
    if (sky?.metadata.light !== light) {
      sky?.dispose(false, true);
      sky = studioSky(scene, light);
    }
    const material = /** @type {import('@babylonjs/core').BackgroundMaterial} */ (sky.material);
    /** @type {HDRCubeTexture} */ (material.reflectionTexture).setReflectionTextureMatrix(rotation);
    Object.assign(material, { alpha: p.studiolight_background_alpha, reflectionBlur: p.studiolight_background_blur, reflectionAmount: p.studiolight_intensity });
    sky.setEnabled(true);
  };
  set(opening);
  return { names: /** @type {ShadingType[]} */ (Object.keys(profiles)), current: () => current, set };
}
