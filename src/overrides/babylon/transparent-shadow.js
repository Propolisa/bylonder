// SPDX-License-Identifier: MIT OR Apache-2.0
// EEVEE's Transparent Shadows (Material > Settings): a caster lets light through its shadow by its alpha, hashed, or casts
// an opaque shadow, whatever its Render Method. Babylon leaves blended casters out of its shadow maps unless a generator
// takes transparent ones (transparencyShadow), then dithers them by their alpha (enableSoftTransparentShadow) or not, for
// all of them: a material's own setting (blenderTransparentShadow, false for off) picks it per caster here.
/** @typedef {import('@babylonjs/core').ShadowGenerator} ShadowGenerator */
/** @typedef {import('@babylonjs/core').Material} Material */

const SOFT = '#define SM_SOFTTRANSPARENTSHADOW 1';
/** Defined in an opaque caster's depth program: a material drawing its own shadow (ShadowDepthWrapper) keeps every texel. */
export const OPAQUE_SHADOW = 'BL_OPAQUE_SHADOW';

/** Whether a material's shadow lets light through by its alpha (Blender's default). @param {Material | null | undefined} material */
export const castsTransparentShadow = (material) => /** @type {any} */ (material)?.blenderTransparentShadow !== false;

/** Makes a generator cast its transparent casters' shadows as their Transparent Shadows setting says. @param {ShadowGenerator} generator */
export function transparentShadows(generator) {
  Object.assign(generator, { transparencyShadow: true, enableSoftTransparentShadow: true });
  const any = /** @type {any} */ (generator), customDefines = any._isReadyCustomDefines.bind(generator);
  any._isReadyCustomDefines = (/** @type {string[]} */ defines, /** @type {any} */ subMesh, /** @type {boolean} */ useInstances) => {
    customDefines(defines, subMesh, useInstances);
    if (castsTransparentShadow(subMesh.getMaterial())) return;
    const soft = defines.indexOf(SOFT);
    if (soft >= 0) defines[soft] = '#define SM_SOFTTRANSPARENTSHADOW 0';
    defines.push(`#define ${OPAQUE_SHADOW}`);
  };
  return generator;
}
