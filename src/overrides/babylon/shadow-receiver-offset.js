// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// Extension of Babylon's shadows: each receiver looks its shadow up from a point moved off its surface along its normal
// (facing the eye) by a share of the map's texel there, larger the more the light grazes it, where Babylon moves the
// casters along their normals (normalBias): a caster moved off itself opens a lit gap where it meets what it shadows (a
// wall and the floor at their crease), and a face lit from behind (Blender lights both sides) shadows itself. The
// standard normal-offset shadows technique (Holbe, GDC 2011), with EEVEE's amounts. A material's shadow lookups take it
// through a plugin (PBR materials) or receiverOffsetIncludes() (node materials' blocks); a light's generator then keeps no
// normal bias (shadow-maps.js).
import { MaterialPluginBase, PBRBaseMaterial, RegisterMaterialPlugin, ShaderStore } from '@babylonjs/core';

/** @typedef {import('@babylonjs/core').Scene} Scene */

const offsetOn = new WeakMap();
/** Whether a scene's receivers offset their shadow lookups (EEVEE Parity's Shadow Offset). @param {Scene} scene */
export const shadowReceiverOffset = (scene) => offsetOn.get(scene) ?? true;
/** @param {Scene} scene @param {boolean} value */
export const setShadowReceiverOffset = (scene, value) => offsetOn.set(scene, value);

// The offset point: along the normal turned to face the eye, by the texel radius at the point (half a texel's diagonal,
// widening with its distance for a perspective map) times sin(angle to the light) / cos(0.534) + 0.195, plus the
// filter's footprint on that slope: EEVEE's amounts.
export const RECEIVER_FUNCTIONS = `vec3 blShadowReceiver(vec3 position, vec3 normal, vec3 eye, vec3 toLight, float texelRadius) {
  vec3 N = normalize(normal);
  if (dot(N, toLight) < 0.0) N = -N;
  float cosTheta = abs(dot(N, normalize(toLight)));
  float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  // The filter's footprint on the receiver's slope too (tan, up to 45 degrees), as EEVEE offsets for its filter radius.
  float slope = min(sinTheta / max(cosTheta, 1e-4), 1.0);
  return position + N * (sinTheta * 1.1617 + 0.195 + slope) * texelRadius;
}
float blShadowTexelRadius(mat4 lightMatrix, vec3 position, float mapSize) {
  vec4 clip = lightMatrix * vec4(position, 1.0);
  return 1.41421356 / mapSize * abs(clip.w) / length(vec3(lightMatrix[0][0], lightMatrix[1][0], lightMatrix[2][0]));
}
`;
// A light's map size from its uniforms, by the filter Babylon set them for (ShadowGenerator.bindShadowLight).
const mapSize = (n) => `
#if defined(SHADOWPCF${n})
light${n}.shadowsInfo.y
#elif defined(SHADOWPCSS${n})
(1.0 / light${n}.shadowsInfo.y)
#else
(2.0 / light${n}.shadowsInfo.y)
#endif
`;
const toLight = (n, position) => `
#ifdef DIRLIGHT${n}
-light${n}.vLightData.xyz
#else
light${n}.vLightData.xyz - ${position}.xyz
#endif
`;


// Babylon's lookups into light n's map: in the vertex stage a sun's or spot's (shadowsVertex: vPositionFromLight =
// lightMatrix * position, per cascade or not), in the fragment stage a point light's cube map (computeShadow...Cube).
const CASCADES = ['[i]', ''];
const vertexLookup = (position, n, cascade) => `vPositionFromLight${n}${cascade}=lightMatrix${n}${cascade}*${position};`;
const vertexOffset = (position, normal, eye, n, cascade) => `vPositionFromLight${n}${cascade}=lightMatrix${n}${cascade}*vec4(blShadowReceiver(${position}.xyz,${normal},${eye},`
  + `${toLight(n, position)},blShadowTexelRadius(lightMatrix${n}${cascade},${position}.xyz,${mapSize(n)})),1.0);`;
const fragmentLookup = (position, n) => String.raw`(computeShadow\w*Cube\()` + escaped(`${position},light${n}.vLightData.xyz`);
// A cube face spans 90 degrees: its texel's radius is sqrt(2) times the distance over its size.
const fragmentOffset = (position, normal, eye, n) => `blShadowReceiver(${position},${normal},${eye},light${n}.vLightData.xyz-${position},`
  + `1.41421356*length(light${n}.vLightData.xyz-${position})/${mapSize(n)}),light${n}.vLightData.xyz`;
const escaped = (text) => text.replace(/[.*+?[\]()}{]/g, '\\$&');

/**
 * Shader code whose lookups for the lights indexed `lights` take the offset point; `position` (a vec4 in the vertex
 * stage, a vec3 in the fragment's), `normal` (world) and `eye` are the code's own names.
 * @param {string} code @param {'vertex' | 'fragment'} stage @param {{ position: string, normal: string, eye: string }} names @param {(number | string)[]} lights
 */
function receiverOffset(code, stage, { position, normal, eye }, lights) {
  for (const n of lights) {
    if (stage === 'fragment') code = code.replace(new RegExp(fragmentLookup(position, n), 'g'), (call, name) => name + fragmentOffset(position, normal, eye, n));
    else for (const cascade of CASCADES) code = code.split(vertexLookup(position, n, cascade)).join(vertexOffset(position, normal, eye, n, cascade));
  }
  return code;
}

// A sun's contact hardening filter (PCSS) compares each tap with the receiver's depth at its center: a surface sloped
// to the light then finds itself as its own blocker unless the caster's depth is pushed back. Each tap compares with
// the receiver's plane there instead (its depth slope from screen derivatives, the receiver-plane depth bias of Isidoro,
// GDC 2006), so the caster keeps no depth bias, which leaked light along creases.
const SLOPES = (guard) => `${PLANE}vec2 blSlopeM=vec2(0.),blSlopeZ=vec2(0.);
${guard ? `#ifdef ${guard}` : ''}
{vec2 blDx=dFdx(uvDepth.xy),blDy=dFdy(uvDepth.xy);float blDet=blDx.x*blDy.y-blDx.y*blDy.x;
if (abs(blDet)>1e-14) {mat2 blInv=mat2(blDy.y,-blDy.x,-blDx.y,blDx.x)/blDet;
blSlopeM=blInv*vec2(dFdx(depthMetric),dFdy(depthMetric));blSlopeZ=blInv*vec2(dFdx(uvDepth.z),dFdy(uvDepth.z));}}
${guard ? '#endif' : ''}
`;
// The plane's depth at a tap, kept within a share of the map's depth range (Babylon's former caster bias): beyond a
// silhouette or on a curved receiver the plane extrapolated over a wide filter is no longer the surface.
const PLANE = `
#define blPlane(slope, tap) clamp(dot(slope, tap), -0.0002, 0.002)
`;
const SEARCH_TAP = 'lightSizeUV*lightSizeUVCorrection*shadowMapSizeInverse*PoissonSamplers32[i].xy';
const PCSS = [
  ['uvDepth.z=clamp(ZINCLIP,0.,GREATEST_LESS_THAN_ONE);vec4 uvDepthLayer', (guard) => `uvDepth.z=clamp(ZINCLIP,0.,GREATEST_LESS_THAN_ONE);
${SLOPES(guard)}vec4 uvDepthLayer`],
  [`${SEARCH_TAP}),layer)).r;if (blockerDepth<depthMetric)`, () => `${SEARCH_TAP}),layer)).r;if (blockerDepth<depthMetric+blPlane(blSlopeM,${SEARCH_TAP}))`],
  ['shadow+=texture2D(shadowSampler,uvDepthLayer+offset*filterRadius);', () => 'shadow+=texture2D(shadowSampler,uvDepthLayer+offset*filterRadius+vec4(0.,0.,0.,blPlane(blSlopeZ,(offset*filterRadius).xy)));'],
];
/** Babylon's cascaded PCSS function comparing over the receiver's plane, under `guard` (a define) if given. @param {string} code @param {string} [guard] */
const receiverPlane = (code, guard) => PCSS.reduce((text, [plain, planar]) => text.split(plain).join(planar(guard)), code);

// A node material's code holds Babylon's lookups as includes, expanded per light only when its effect compiles (it has
// no hook after that): it includes copies of them taking the offset point, under names of its own.
const INCLUDES = { vertex: ['shadowsVertex', 'worldPos', 'blShadowNormal'], fragment: ['lightFragment', 'vPositionW', 'normalW'] };
/** A node material's fragment functions (a build state's), Babylon's shadow functions compared over the receiver's plane. @param {Record<string, string>} functions */
export function receiverPlaneFunctions(functions) {
  const store = ShaderStore.IncludesShadersStore, name = 'shadowsFragmentFunctions', own = `bl${name}`;
  if (!functions[name]) return;
  store[own] ??= receiverPlane(store[name]);
  functions[name] = functions[name].replace(`#include<${name}>`, `#include<${own}>`);
}
/**
 * Node material code whose shadow includes take the offset point; the vertex stage's world normal is `normal`.
 * @param {string} code @param {'vertex' | 'fragment'} stage @param {string} normal @param {string} eye
 */
export function receiverOffsetIncludes(code, stage, normal, eye) {
  const [name, position, offsetNormal] = INCLUDES[stage], store = ShaderStore.IncludesShadersStore, own = `bl${name}`;
  store[own] ??= receiverOffset(store[name], stage, { position, normal: offsetNormal, eye }, ['{X}']);
  const assign = stage === 'vertex' ? `${offsetNormal}=${normal};
` : '';
  return code.replaceAll(`#include<${name}>`, `${assign}#include<${own}>`);
}
export const RECEIVER_NORMAL = `vec3 ${INCLUDES.vertex[2]};
`;

const DEFINE = 'BL_SHADOW_RECEIVER_OFFSET';
// A PBR material's lookups, under its define (Babylon's own where it is off).
class ShadowReceiverOffsetPlugin extends MaterialPluginBase {
  /** @param {import('@babylonjs/core').Material} material */
  constructor(material) {
    super(material, 'BlenderShadowReceiverOffset', 310, { [DEFINE]: false }, true, true);
    this.doNotSerialize = true;
  }
  getClassName() { return 'BlenderShadowReceiverOffsetPlugin'; }
  isCompatible() { return true; }
  /** @param {any} defines @param {Scene} scene */
  prepareDefines(defines, scene) { defines[DEFINE] = shadowReceiverOffset(scene); }
  /** @param {string} shaderType @param {number} [shaderLanguage] */
  getCustomCode(shaderType, shaderLanguage = 0) {
    if (shaderLanguage !== 0) return null;
    // Injections run on the code with its includes expanded per light, so each light index has its own pattern.
    const lights = [...Array(/** @type {any} */ (this._material).maxSimultaneousLights ?? 4).keys()];
    const either = (offset, plain) => `\n#ifdef ${DEFINE}\n${offset}\n#else\n${plain}\n#endif\n`;
    if (shaderType === 'vertex') {
      return { CUSTOM_VERTEX_DEFINITIONS: RECEIVER_FUNCTIONS, ...Object.fromEntries(lights.flatMap((n) => CASCADES.map((cascade) =>
        [`!!${escaped(vertexLookup('worldPos', n, cascade))}`, either(vertexOffset('worldPos', 'vNormalW', 'vEyePosition.xyz', n, cascade), vertexLookup('worldPos', n, cascade))]))) };
    }
    return { CUSTOM_FRAGMENT_DEFINITIONS: RECEIVER_FUNCTIONS, ...Object.fromEntries(PCSS.map(([plain, planar]) => [`!!${escaped(plain)}`, planar(DEFINE)])), ...Object.fromEntries(lights.map((n) =>
      [`!${fragmentLookup('vPositionW', n)}`, `$1${either(fragmentOffset('vPositionW', 'normalW', 'vEyePosition.xyz', n), `vPositionW,light${n}.vLightData.xyz`)}`])) };
  }
}
RegisterMaterialPlugin('BlenderShadowReceiverOffset', (material) => (material instanceof PBRBaseMaterial ? new ShadowReceiverOffsetPlugin(material) : null));
