// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// A Babylon light as a Blender Light's settings give it, from its record alone: the editor's lights
// (blenkernel/light/light-home.js) and an exported page's world sun (polyfill/node-materials.js) share it.
import { Light } from '@babylonjs/core';
import { influenceRadius } from './light-influence.js';
import { shaderHost } from './shader-host.js';
/** @typedef {import('./light-influence.js').LightRecord} LightRecord */

// The glTF exporter's lighting modes: Unitless (COMPAT, its candela without the 683 lm/W), Standard (SPEC, physical)
// and Raw. A scene's choice is kept on the scene.
const PBR_WATTS_TO_LUMENS = 683;
/** @param {any} scene @returns {string} */
export const lightingMode = (scene) => scene?.metadata?.wbLightingMode ?? 'COMPAT';

/**
 * Blender's power (W, or W/m² for a sun) as Babylon's intensity, and back: a point's over the sphere (4 pi), an area
 * light's as the radiance of a Lambertian emitter of its shape (1 / (pi * area), `area` in m²), which Babylon's
 * rectangular light takes.
 * @param {string} type @param {number} watts @param {string} mode @param {number} [area]
 */
export function intensityOf(type, watts, mode, area = 1) {
  if (mode === 'RAW') return watts;
  const luminous = type === 'SUN' ? watts : type === 'AREA' ? watts / (Math.PI * area) : watts / (4 * Math.PI);
  return mode === 'SPEC' ? luminous * PBR_WATTS_TO_LUMENS : luminous;
}
/** @param {string} type @param {number} intensity @param {string} mode @param {number} [area] */
export const wattsOf = (type, intensity, mode, area = 1) => intensity / intensityOf(type, 1, mode, area);
/** An Area light's surface in m²: its rectangle's, a disk's or ellipse's the inscribed one (pi / 4 of it). @param {any} record */
export const areaOf = (record) => {
  const rectangle = ['RECTANGLE', 'ELLIPSE'].includes(record.shape), area = record.size * (rectangle ? record.size_y : record.size);
  return ['DISK', 'ELLIPSE'].includes(record.shape) ? area * Math.PI / 4 : area;
};

// Blender's blackbody table (IMB_colormanagement_blackbody_temperature_to_rgb_table): 257 RGBA texels from 800 K to
// 12000 K, the colors its Light's temperature_color takes, sampled between texels as the Blackbody node does.
const [TABLE_MIN, TABLE_MAX] = [800, 12000];
/** @param {number} kelvin @returns {number[]} */
function temperatureColor(kelvin) {
  const table = shaderHost.blackbodyTable();
  if (!table) return [1, 1, 1];
  const texels = table.length / 4 - 1, at = Math.min(Math.max((kelvin - TABLE_MIN) / (TABLE_MAX - TABLE_MIN), 0), 1) * texels;
  const i = Math.min(Math.floor(at), texels - 1), f = at - i;
  return [0, 1, 2].map((c) => table[i * 4 + c] * (1 - f) + table[(i + 1) * 4 + c] * f);
}
// A light's color, times its temperature's where Temperature is on.
const lightColor = (/** @type {LightRecord} */ record) => {
  if (!record.use_temperature) return record.color;
  const tint = temperatureColor(record.temperature ?? 6500);
  return record.color.map((c, i) => c * tint[i]);
};

/** A Babylon light as a Blender Light's record (its settings in RNA's terms) gives it. @param {any} light @param {any} record */
export function deriveLight(light, record) {
  // Its light per closure: its color times its Diffuse and Specular factors.
  const color = lightColor(record);
  light.diffuse.copyFromFloats(...color).scaleInPlace(record.diffuse_factor ?? 1);
  light.specular.copyFromFloats(...color).scaleInPlace(record.specular_factor ?? 1);
  light.intensity = intensityOf(record.type, record.energy * 2 ** (record.exposure ?? 0), lightingMode(light.getScene()), record.type === 'AREA' ? areaOf(record) : 1);
  if (record.type !== 'SUN') light.falloffType = Light.FALLOFF_GLTF;
  // An area light's extent is its size; a radius would zero its photometric scale, which Babylon has no case for.
  if (record.type !== 'AREA') light.radius = shapeRadius(record);
  light.shadowEnabled = record.use_shadow;
  // EEVEE fades a light to nothing at its influence radius as Babylon's glTF falloff does at its range.
  if (record.type !== 'SUN') light.range = influenceRadius(record).surface;
  if (record.type === 'SPOT') {
    light.angle = record.spot_size;
    light.innerAngle = spotInnerAngle(record.spot_size, record.spot_blend);
  }
  if (record.type === 'AREA') {
    light.width = record.size;
    light.height = ['RECTANGLE', 'ELLIPSE'].includes(record.shape) ? record.size_y : record.size;
    light.ellipse = ['DISK', 'ELLIPSE'].includes(record.shape);
  }
}

/**
 * A spot's Blend as Babylon's inner angle: the share of its cone's cosine range, from the edge inward, over which it
 * fades in; Babylon's spot fades between the cosines of its angle and its inner angle.
 * @param {number} size @param {number} blend
 */
export const spotInnerAngle = (size, blend) => {
  const edge = Math.cos(size / 2);
  return 2 * Math.acos(Math.min(1, edge + blend * (1 - edge)));
};
/** @param {number} size @param {number} innerAngle */
export const spotBlend = (size, innerAngle) => {
  const edge = Math.cos(size / 2);
  return edge < 1 ? Math.min(1, Math.max(0, (Math.cos(innerAngle / 2) - edge) / (1 - edge))) : 0;
};

// A light's radius: a sun's at unit distance, tan(angle / 2) of its Angle (under 179.9 degrees), in [0.001, 20]; a
// point's or spot's its Radius, at least 0.001.
const SUN_MAX_ANGLE = (179.9 * Math.PI) / 180;
const shapeRadius = (/** @type {any} */ record) => (record.type === 'SUN' ? Math.min(Math.max(Math.tan(Math.min(record.angle, SUN_MAX_ANGLE) / 2), 0.001), 20)
  : Math.max(0.001, record.shadow_soft_size));
