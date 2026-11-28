// A Babylon light as a Blender Light's settings give it, from its record alone: the editor's lights (light-home.js) and
// an exported page's world sun (io_scene_babylon/polyfill/node-materials.js) share it.
import { Light } from '@babylonjs/core';
import { influenceRadius } from './light-influence.js';

// The glTF exporter's lighting modes: Unitless (COMPAT, its candela without the 683 lm/W), Standard (SPEC, physical)
// and Raw. A scene's choice is kept on the scene.
const PBR_WATTS_TO_LUMENS = 683;
export const lightingMode = (scene) => scene?.metadata?.wbLightingMode ?? 'COMPAT';

// Blender's power (W, or W/m² for a sun) as Babylon's intensity, and back. An area light's is its radiance, as EEVEE
// converts it (blender-port: eevee_light.cc Light::shape_radiance_get: 1 / (pi * area)), `area` its shape's in m²;
// Babylon's rectangular light takes radiance.
export function intensityOf(type, watts, mode, area = 1) {
  if (mode === 'RAW') return watts;
  const luminous = type === 'SUN' ? watts : type === 'AREA' ? watts / (Math.PI * area) : watts / (4 * Math.PI);
  return mode === 'SPEC' ? luminous * PBR_WATTS_TO_LUMENS : luminous;
}
export const wattsOf = (type, intensity, mode, area = 1) => intensity / intensityOf(type, 1, mode, area);
// An Area light's surface in m²: its rectangle's, a disk's or ellipse's the inscribed one (pi / 4 of it).
export const areaOf = (record) => {
  const rectangle = ['RECTANGLE', 'ELLIPSE'].includes(record.shape), area = record.size * (rectangle ? record.size_y : record.size);
  return ['DISK', 'ELLIPSE'].includes(record.shape) ? area * Math.PI / 4 : area;
};

/** A Babylon light as a Blender Light's record (its settings in RNA's terms) gives it. */
export function deriveLight(light, record) {
  // EEVEE's light powers per closure (eevee_light.cc Light::sync): its color times its Diffuse and Specular factors.
  light.diffuse.copyFromFloats(...record.color).scaleInPlace(record.diffuse_factor ?? 1);
  light.specular.copyFromFloats(...record.color).scaleInPlace(record.specular_factor ?? 1);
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

// blender-port: eevee_light.cc Light::shape_parameters_set, eevee_light_lib.bsl.hh light_spot_attenuation: a spot's
// Blend is the share of its cone's cosine range, from the edge inward, over which it fades in; Babylon's spot fades
// between the cosines of its angle and its inner angle.
export const spotInnerAngle = (size, blend) => {
  const edge = Math.cos(size / 2);
  return 2 * Math.acos(Math.min(1, edge + blend * (1 - edge)));
};
export const spotBlend = (size, innerAngle) => {
  const edge = Math.cos(size / 2);
  return edge < 1 ? Math.min(1, Math.max(0, (Math.cos(innerAngle / 2) - edge) / (1 - edge))) : 0;
};


// blender-port: eevee_light.cc Light::shape_parameters_set: a sun's radius at unit distance from its angle, a point's or
// spot's its soft size, neither below 0.001.
const SUN_MAX_ANGLE = (179.9 * Math.PI) / 180;
const shapeRadius = (record) => (record.type === 'SUN' ? Math.min(Math.max(Math.tan(Math.min(record.angle, SUN_MAX_ANGLE) / 2), 0.001), 20)
  : Math.max(0.001, record.shadow_soft_size));
