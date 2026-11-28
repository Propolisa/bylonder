// SPDX-License-Identifier: MIT OR Apache-2.0
// EEVEE's Transparent Shadows (Material > Settings): a caster lets light through its shadow by its alpha, hashed, or casts
// an opaque shadow, whatever its Render Method. Babylon leaves blended casters out of its shadow maps unless a generator
// takes transparent ones (transparencyShadow), then dithers them by their alpha (enableSoftTransparentShadow) or not, for
// all of them: `casts(material)`, its material's setting, picks it per caster here.
/** @typedef {import('@babylonjs/core').ShadowGenerator} ShadowGenerator */
/** @typedef {import('@babylonjs/core').Material} Material */

const SOFT = '#define SM_SOFTTRANSPARENTSHADOW 1';
/** Defined in an opaque caster's depth program: a material drawing its own shadow (ShadowDepthWrapper) keeps every texel. */
export const OPAQUE_SHADOW = 'BL_OPAQUE_SHADOW';

/**
 * Makes a generator cast its transparent casters' shadows as their Transparent Shadows setting says.
 * @param {ShadowGenerator} generator @param {(material: Material | null) => boolean} casts whether its shadow lets light through
 */
export function transparentShadows(generator, casts) {
  Object.assign(generator, { transparencyShadow: true, enableSoftTransparentShadow: true });
  const any = /** @type {any} */ (generator), customDefines = any._isReadyCustomDefines.bind(generator);
  any._isReadyCustomDefines = (/** @type {string[]} */ defines, /** @type {any} */ subMesh, /** @type {boolean} */ useInstances) => {
    customDefines(defines, subMesh, useInstances);
    if (casts(subMesh.getMaterial())) return;
    const soft = defines.indexOf(SOFT);
    if (soft >= 0) defines[soft] = '#define SM_SOFTTRANSPARENTSHADOW 0';
    defines.push(`#define ${OPAQUE_SHADOW}`);
  };
  return generator;
}
