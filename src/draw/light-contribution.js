// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// EEVEE's surface Clamp > Direct Light and its Direct and Indirect Light Strength (Render > Clamping): a surface's light
// from lights is clamped by its brightest component, without shifting its color, then scaled; its light from the
// world, probes and traces is scaled. Uniforms read each frame, so a change draws at once. A PBR material takes it
// through a plugin, a node material's PBR block through scaleLightContribution().
import { MaterialPluginBase, PBRBaseMaterial, RegisterMaterialPlugin } from '@babylonjs/core';
import { setting } from '../io_scene_babylon/runtime/shader-host.js';
import { appObserver } from '../runtime/app-observers.js';

/** @typedef {import('@babylonjs/core').Scene} Scene */

export const DIRECT_SCALE = 'blDirectScale', INDIRECT_SCALE = 'blIndirectScale', DIRECT_CLAMP = 'blDirectClamp';
export const LIGHT_CONTRIBUTION_UNIFORMS = [DIRECT_SCALE, INDIRECT_SCALE, DIRECT_CLAMP];

/** The scene's scales and clamp; a clamp of 0 is none. @param {Scene} scene */
export function lightContribution(scene) {
  const clamp = setting(scene, 'eevee.clamp_surface_direct') ?? 0;
  return { [DIRECT_SCALE]: setting(scene, 'eevee.direct_light_intensity') ?? 1, [INDIRECT_SCALE]: setting(scene, 'eevee.indirect_light_intensity') ?? 1,
    [DIRECT_CLAMP]: clamp > 0 ? clamp : 1e20 };
}

// Babylon's PBR terms before it sums them (pbrBlockFinalColorComposition): direct (lights) and indirect.
const DIRECT = [['finalDiffuse'], ['finalSpecularScaled', 'SPECULARTERM'], ['finalSheenScaled', 'SHEEN'], ['finalClearCoatScaled', 'CLEARCOAT']];
const INDIRECT = [['finalIrradiance', 'REFLECTION'], ['finalRadianceScaled', 'REFLECTION'], ['sheenOut.finalSheenRadianceScaled', 'REFLECTION', 'SHEEN', 'ENVIRONMENTBRDF'],
  ['clearcoatOut.finalClearCoatRadianceScaled', 'REFLECTION', 'CLEARCOAT'], ['subSurfaceOut.finalRefraction', 'SS_REFRACTION']];
/** Each term's line, under the defines it exists with. @param {string[][]} terms @param {(term: string) => string} line */
const each = (terms, line) => terms.map(([term, ...defines]) => (defines.length
  ? `#if ${defines.map((d) => `defined(${d})`).join(' && ')}\n${line(term)}\n#endif\n` : `${line(term)}\n`)).join('');
const SCALE = `#ifndef UNLIT
{
vec3 blDirect=vec3(0.);
${each(DIRECT, (term) => `blDirect+=${term};`)}float blDirectFactor=${DIRECT_SCALE}*clamp(${DIRECT_CLAMP}/max(1e-8,max(max(abs(blDirect.r),abs(blDirect.g)),abs(blDirect.b))),0.,1.);
${each(DIRECT, (term) => `${term}*=blDirectFactor;`)}${each(INDIRECT, (term) => `${term}*=${INDIRECT_SCALE};`)}}
#endif
finalAmbient*=${INDIRECT_SCALE};
`;

/**
 * Babylon's screen-traced reflections scaled as the indirect light they are, each frame; they are drawn after the
 * surfaces, over the reflection the surface's material scaled already. Returns what stops it.
 * @param {import('@babylonjs/core').SSRRenderingPipeline} pipeline @param {Scene} scene
 */
export function scaleTracedReflections(pipeline, scene) {
  const observer = appObserver(scene.onBeforeRenderObservable.add(() => { pipeline.strength = lightContribution(scene)[INDIRECT_SCALE]; }));
  return () => scene.onBeforeRenderObservable.remove(observer);
}

/** Babylon's PBR code (a node material's PBR block) with its terms clamped and scaled before it sums them. @param {string} code */
export const scaleLightContribution = (code) => code.replace('vec4 finalColor=vec4(', `${SCALE}vec4 finalColor=vec4(`);

class LightContributionPlugin extends MaterialPluginBase {
  /** @param {import('@babylonjs/core').Material} material */
  constructor(material) {
    super(material, 'BlenderLightContribution', 330, {}, true, true);
    this.doNotSerialize = true;
  }
  getClassName() { return 'BlenderLightContributionPlugin'; }
  isCompatible() { return true; }
  getUniforms() { return { ubo: LIGHT_CONTRIBUTION_UNIFORMS.map((name) => ({ name, size: 1, type: 'float' })) }; }
  /** @param {import('@babylonjs/core').UniformBuffer} buffer @param {Scene} scene */
  bindForSubMesh(buffer, scene) {
    for (const [name, value] of Object.entries(lightContribution(scene))) buffer.updateFloat(name, value);
  }
  /** @param {string} shaderType @param {number} [shaderLanguage] */
  getCustomCode(shaderType, shaderLanguage = 0) {
    return shaderType === 'fragment' && shaderLanguage === 0 ? { CUSTOM_FRAGMENT_BEFORE_FINALCOLORCOMPOSITION: SCALE } : null;
  }
}
RegisterMaterialPlugin('BlenderLightContribution', (material) => (material instanceof PBRBaseMaterial ? new LightContributionPlugin(material) : null));
