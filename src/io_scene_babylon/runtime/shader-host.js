// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// What the shader node blocks (node-materials.js) and the drawing they share read of Blender beyond a material's tree,
// given by whoever builds them: the editor from Blender's data and module (shader-nodes.js), an exported page from its
// IR (io_scene_babylon/polyfill/node-materials.js). Without a host, a node samples no image, the scene has no light
// probes and every setting is Blender's default.

/** @typedef {any} Value */
/**
 * @typedef {object} ShaderHost
 * @property {(name: string) => Value} image
 * @property {(image: Value, scene: Value, sampling?: Value, block?: Value) => Value} imageTexture
 * @property {(image: Value, scene: Value, options?: Value) => Value} tiledImageTextures
 * @property {(ramp: Value) => Value} colorRampTable
 * @property {(mapping: Value) => Value} curveMappingGPU
 * @property {() => Value} blackbodyTable
 * @property {() => Value} wavelengthTable
 * @property {(sky: Value) => Value} skyTexture
 * @property {(scene: Value, P: Value) => Value} sphereProbeAt
 * @property {(scene: Value) => Value} probeCapture
 * @property {(scene: Value, capture: Value) => Value} volumeProbeTextures
 * @property {(scene: Value, texture: Value) => number} probeAmbient
 * @property {(owner: Value, path: string) => Value} setting
 */
/** @type {ShaderHost} */
export const shaderHost = {
  // The Image an Image or Environment Texture node samples, as RNA reads it (alpha_mode, colorspace_settings, is_float,
  // source), by name; its texture for a scene, as the node `block` samples it, and a UDIM image's tile textures.
  image: (name) => null,
  imageTexture: (image, scene, sampling, block) => null,
  tiledImageTextures: (image, scene, options) => null,
  // The tables Blender's module makes (colorband.js, colortools.js, sky.js).
  colorRampTable: (ramp) => null,
  curveMappingGPU: (mapping) => null,
  blackbodyTable: () => null,
  wavelengthTable: () => null,
  skyTexture: (sky) => null,
  // The scene's light probes (draw/light-probes.js).
  sphereProbeAt: (scene, P) => null,
  probeCapture: (scene) => null,
  volumeProbeTextures: (scene, capture) => null,
  probeAmbient: (scene, texture) => 1,
  // A setting of the Blender ID a Babylon material or scene draws (controls-export.js SYNCED marks it `drawn`, which
  // the IR's writer carries); undefined where none is known.
  setting: (owner, path) => undefined,
};
/** @param {Partial<ShaderHost>} host */
export const setShaderHost = (host) => Object.assign(shaderHost, host);

/** The value at an RNA path (`eevee.taa_samples`) in an ID's data: its RNA struct, or its data in the IR. @param {any} data @param {string} path */
export const valueAt = (data, path) => path.split('.').reduce((value, name) => value?.[name], data);

/** A setting of the ID `owner` draws (a material, its copy, or a scene): one SYNCED marks `drawn`. @param {any} owner @param {string} path */
export const setting = (owner, path) => shaderHost.setting(owner?.blenderCopyOf ?? owner, path);

// The settings Babylon's drawing reads off a material (overrides/babylon/transparent-shadow.js, shadow-backface-culling.js).
const MATERIAL_SETTINGS = { blenderTransparentShadow: 'use_transparent_shadow', blenderShadowBackfaceCulling: 'use_backface_culling_shadow' };
/** Gives a material, or a material class's prototype, the settings Babylon's drawing reads off it. @param {any} target */
export function readsSettings(target) {
  for (const [property, path] of Object.entries(MATERIAL_SETTINGS)) {
    if (!(property in target)) Object.defineProperty(target, property, { get() { return setting(this, path); }, configurable: true });
  }
  return target;
}
