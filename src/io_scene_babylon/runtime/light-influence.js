// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// A light's reach, which needs nothing but its record: exported pages' volumes read it too (draw/volume-passes.js).

// Blender's default Light Threshold (Render > Light Threshold), a value.
const LIGHT_THRESHOLD = 0.01;
/**
 * Where a point, spot or area light's power falls to the light threshold under inverse-square falloff,
 * r = sqrt(factor * power / threshold), as EEVEE fades lights (or its Custom Distance): for its surface lighting (its
 * diffuse and specular factors), for volumes (its volume factor) and at most.
 * @param {LightRecord} record
 */
export function influenceRadius(record) {
  const power = Math.max(...record.color) * Math.abs(record.energy * 2 ** (record.exposure ?? 0) / 100);
  const radius = (/** @type {number} */ factor) => (record.use_custom_distance ? record.cutoff_distance ?? 0 : Math.sqrt(factor * power / LIGHT_THRESHOLD));
  const surface = radius(Math.max(record.diffuse_factor ?? 1, record.specular_factor ?? 1)), volume = radius(record.volume_factor ?? 1);
  return { surface, volume, max: Math.max(surface, volume) };
}

/**
 * A Blender Light's settings in RNA's terms, as far as its Babylon light reads them.
 * @typedef {{ type: string, color: number[], energy: number, exposure?: number, diffuse_factor?: number, specular_factor?: number,
 *   volume_factor?: number, use_custom_distance?: boolean, cutoff_distance?: number, use_shadow?: boolean, angle?: number,
 *   shadow_soft_size?: number, spot_size?: number, spot_blend?: number, shape?: string, size?: number, size_y?: number,
 *   use_temperature?: boolean, temperature?: number }} LightRecord
 */
