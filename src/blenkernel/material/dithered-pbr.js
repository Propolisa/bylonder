// EEVEE's Dithered render method on a Principled BSDF drawn as a PBRMaterial: a surface Alpha lets through is hashed in
// the opaque pass, kept where its alpha passes the pixel's noise for the film's sample (render/dither.js), as a node
// material's Material Output does (nodes/blender/shader-nodes.js). Babylon's alpha test is the hashed test, through a
// material plugin's code replacement, and the shadow draws with the material's own shader (Babylon's
// ShadowDepthWrapper), so its samples average a shadow as dense as its coverage; with Transparent Shadows off it keeps
// every texel there (OPAQUE_SHADOW).
import { Material, MaterialPluginBase } from '@babylonjs/core';
import { SharedShadowDepthWrapper } from '../../overrides/babylon/shared-shadow-depth.js';
import { OPAQUE_SHADOW } from '../../overrides/babylon/transparent-shadow.js';
import { DITHER_NOISE, ditherOffset } from '../../render/dither.js';

const NAME = 'BlenderDitheredPBR', DEFINE = 'BL_DITHERED_PBR', OFFSET = 'bl_dither_offset';
const CODE = {
  CUSTOM_FRAGMENT_DEFINITIONS: `${DITHER_NOISE}
#if defined(${OPAQUE_SHADOW})
#define BL_ALPHA_DISCARDS(a) false
#elif defined(${DEFINE})
#define BL_ALPHA_DISCARDS(a) ((a) <= bl_dither(vPositionW, ${OFFSET}))
#else
#define BL_ALPHA_DISCARDS(a) ((a) < ALPHATESTVALUE)
#endif
`,
  '!if \\((\\w+(?:\\.alpha)?)<ALPHATESTVALUE\\)': 'if (BL_ALPHA_DISCARDS($1))',
};

class BlenderDitheredPBRPlugin extends MaterialPluginBase {
  constructor(material) {
    super(material, NAME, 310, { [DEFINE]: false }, true, false);
    // Bound at every draw (hardBindForSubMesh, one of Babylon's extra plugin events).
    Object.assign(this, { doNotSerialize: true, registerForExtraEvents: true });
    this._enable(true);
  }
  getClassName() { return `${NAME}Plugin`; }
  // A WGSL material keeps Babylon's alpha test: Blender's hash is GLSL (overrides/webgpu/pbr-from-glsl.js).
  isCompatible() { return true; }
  prepareDefines(defines, scene, mesh) { defines[DEFINE] = isDithered(this._material); }
  // In the material's uniform block (no uniform buffer of its own, of the 12 a WebGPU stage may have), set at every
  // draw: Babylon's material cache skips a rebind between a frame's draws.
  getUniforms(shaderLanguage = 0) { return shaderLanguage === 0 ? { ubo: [{ name: OFFSET, size: 1, type: 'float' }], fragment: `uniform float ${OFFSET};` } : {}; }
  hardBindForSubMesh(uniformBuffer, scene) { if (this._material.shaderLanguage === 0) uniformBuffer.updateFloat(OFFSET, ditherOffset(scene)); }
  getCustomCode(shaderType, shaderLanguage = 0) { return shaderType === 'fragment' && shaderLanguage === 0 ? CODE : null; }
}

const isDithered = (material) => !!material.blenderDithered && material.transparencyMode === Material.MATERIAL_ALPHATEST;

// Gives a material of Blender's data the Dithered render method's hashing where it is alpha tested as Dithered.
export function blenderDitheredPBR(material) {
  if (!material.pluginManager?.getPlugin(NAME)) new BlenderDitheredPBRPlugin(material);
  if (isDithered(material)) material.shadowDepthWrapper ??= new SharedShadowDepthWrapper(material, material.getScene());
  return material;
}

// A Dithered node material picks its shadow's program as it builds.
const rebuildShadow = (material) => { if (material.blenderDithered && typeof material.build === 'function') material.build(); };

// A library material's Transparent Shadows (the shader host's setting): its shadow follows it at once (OPAQUE_SHADOW).
// A Blender material reads its own from Blender's data.
export function setTransparentShadow(material, value) {
  if (!material.blenderTree) (material.metadata ??= {}).materialSettings = { ...material.metadata.materialSettings, use_transparent_shadow: value };
}

// A material's Render Method: EEVEE draws a Blended surface without writing its depth (no depth prepass), so what lies
// behind shows through.
export function setRenderMethod(material, method) {
  const transparencyMode = method === 'BLENDED' ? Material.MATERIAL_ALPHABLEND : null;
  if (material.transparencyMode === transparencyMode) return;
  Object.assign(material, { transparencyMode, disableDepthWrite: method === 'BLENDED' });
  rebuildShadow(material);
}
