// SPDX-License-Identifier: MIT OR Apache-2.0
// EEVEE's sun casts the soft shadow of its disk (Angle): Babylon's contact hardening filter (PCSS), whose penumbra widens
// by the sun's radius (light.radius, at unit distance) per meter from the caster. Babylon measures it in the first
// cascade's (or the map's) texels per depth: refitted each time the map is drawn. The app's suns and an exported page's
// share it (light-shadows.js).
import { CascadedShadowGenerator } from '@babylonjs/core';

/**
 * Makes a sun's shadow generator soft by the sun's radius.
 * @param {import('@babylonjs/core').DirectionalLight} light
 * @param {import('@babylonjs/core').ShadowGenerator} generator
 */
export function softSun(light, generator) {
  Object.assign(generator, { useContactHardeningShadow: true, penumbraDarkness: 0 });
  const halfZ = light.getScene().getEngine().isNDCHalfZRange ? 1 : 2;
  const extent = () => {
    if (generator instanceof CascadedShadowGenerator) {
      const m = generator.getCascadeProjectionMatrix(0)?.m;
      return m ? { width: 2 / Math.abs(m[0]), depth: halfZ / Math.abs(m[10]) } : { width: 0, depth: 0 };
    }
    return { width: (light.orthoRight - light.orthoLeft) * (1 + 2 * light.shadowOrthoScale), depth: light.shadowMaxZ - light.shadowMinZ };
  };
  generator.getShadowMap()?.onAfterRenderObservable.add(() => {
    const { width, depth } = extent();
    if (width > 0 && depth > 0) generator.contactHardeningLightSizeUVRatio = (light.radius * depth) / width;
  });
}
