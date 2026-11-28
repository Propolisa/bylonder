// EEVEE's translucency as GLSL a node material's lights run (draw/translucency.js wires it): the light a Translucent
// BSDF and a subsurface surface pass through, from behind, with the thickness EEVEE models it by, that thickness taken
// from the sun's shadow map where Thickness From Shadow is on. Blender's own thickness model, subsurface transmission
// profile and shadow offsets, as its shader tool lowers them (gpu-library.js `draw`); the shadow map read is Babylon's
// cascade, where EEVEE reads its virtual shadow map.
import { ShaderStore } from '@babylonjs/core';
import { draw, glsl } from '../nodes/blender/gpu-library.js';
import { glslShader, libraryParts, reachable, SHADER_TOOL_MACROS } from '../nodes/blender/glsl.js';
import { SSS_TRANSMITTANCE } from './sss-transmittance-lut.js';
import { SHADOW_BIAS } from '../io_scene_babylon/runtime/shadow-maps.js';

const FILES = ['eevee_sampling_lib.bsl.hh', 'eevee_thickness_lib.bsl.hh', 'eevee_subsurface_lib.bsl.hh', 'eevee_shadow_tracing.bsl.hh'];
const ROOTS = ['Thickness_from', '_value', '_mode', 'subsurface_transmission', 'eevee_shadow_normal_offset', 'eevee_shadow_pcf_offset'];
// blender-port: eevee_subsurface_shared.hh, eevee_defines.hh: the transmittance profile's layout in the utility texture.
const MACROS = { CREATE_INFO_UtilityTexture: '1', SSS_TRANSMIT_LUT_RADIUS: '2.0', SSS_TRANSMIT_LUT_SCALE: '(63.0 / 64.0)',
  SSS_TRANSMIT_LUT_BIAS: '(0.5 / 64.0)', UTIL_SSS_TRANSMITTANCE_PROFILE_LAYER: '1' };
// The utility texture's transmittance layer, sampled as its linear filter does (clamped to its edge texels).
const UTILITY = `struct UtilityTexture { int unused; };
const float bl_sss_transmittance[64] = float[64](${SSS_TRANSMITTANCE.map((v) => v.toFixed(6)).join(', ')});
vec4 _sample_extend(UtilityTexture util, vec2 uv, int layer) {
  float x = clamp(uv.x * 64.0 - 0.5, 0.0, 63.0);
  int i = int(floor(x));
  float v = mix(bl_sss_transmittance[i], bl_sss_transmittance[min(i + 1, 63)], x - float(i));
  return vec4(v);
}
`;

let library;
const lowered = () => library ??= libraryParts(reachable(glslShader([glsl['gpu_shader_math_constants_lib.glsl'], glsl['gpu_shader_utildefines_lib.glsl'],
  ...FILES.map((file) => draw[file])].join('\n'), 'fragment', { ...SHADER_TOOL_MACROS, ...MACROS }), ROOTS));

// blender-port: eevee_deferred_thickness_amend.bsl.hh FromShadowEvalCtx::eval: the depth behind the surface toward the
// light, from inside it by the shadow offsets, kept where it lies between a thousandth of the material's thickness and
// all of it. Read from a sun's cascade: its orthographic depth spans the cascade's range (Babylon's depthValues over the
// light matrix's depth gradient, less the generator's bias, which a clamped depth map adds once and its depth texture's
// clip depth half again), the texel radius is Babylon's (blShadowTexelRadius) and the light's radius is taken as none.
const THICKNESS = `const float BL_CASTER_BIAS = ${(1.5 * SHADOW_BIAS).toFixed(6)};
void bl_thickness_from_cascade(vec3 P, vec3 Ng, vec3 L, mat4 lightMatrix, highp sampler2DArray depthTex, float layer,
  vec2 depthValues, float mapSize, float materialThickness, inout vec2 accum) {
  float attenuation = clamp((0.1 - dot(L, Ng)) * 10.0, 0.0, 1.0);
  if (attenuation < 1e-6) return;
  float texel_radius = blShadowTexelRadius(lightMatrix, P, mapSize);
  float normal_offset = eevee_shadow_normal_offset(Ng, L, texel_radius);
  vec3 P_offset = P - Ng * normal_offset - texel_radius * eevee_shadow_pcf_offset(L, Ng, vec2(0.0));
  vec4 lP = lightMatrix * vec4(P_offset, 1.0);
  float depth = (lP.z + depthValues.x) / depthValues.y;
  float occluder = texture(depthTex, vec3(0.5 * lP.xy / lP.w + 0.5, layer)).r - BL_CASTER_BIAS;
  float occluder_delta = (depth - occluder) * depthValues.y / length(vec3(lightMatrix[0][2], lightMatrix[1][2], lightMatrix[2][2]));
  // Within a texel of the surface is the surface itself in Babylon's coarser map (a plane), where EEVEE finds none.
  if (occluder_delta <= texel_radius) return;
  float hit_distance = abs(occluder_delta) + (normal_offset + 1.0) * texel_radius;
  if (hit_distance > materialThickness * 0.001 && hit_distance < materialThickness) accum += vec2(hit_distance, 1.0);
}
// blender-port: eevee_shadow_tracing.bsl.hh shadow_eval for a transmission closure: a surface facing away from the light
// looks its shadow up from its thickness toward the light, offset along its normal mirrored by the light; one tap of the
// cascade where EEVEE traces its shadow map, against the casters' depth without Babylon's bias.
float bl_transmission_shadow(vec3 P, vec3 Ng, vec3 L, float thickness, mat4 lightMatrix, highp sampler2DArrayShadow shadowTex, float layer,
  vec2 depthValues, float mapSize) {
  bool facing = dot(Ng, L) > 0.0;
  vec3 N_bias = facing ? Ng : reflect(Ng, L);
  if (!facing) P += thickness * L;
  float texel_radius = blShadowTexelRadius(lightMatrix, P, mapSize);
  P += N_bias * eevee_shadow_normal_offset(Ng, L, texel_radius);
  vec4 lP = lightMatrix * vec4(P, 1.0);
  float gradient = length(vec3(lightMatrix[0][2], lightMatrix[1][2], lightMatrix[2][2])) / depthValues.y;
  return texture(shadowTex, vec4(0.5 * lP.xy / lP.w + 0.5, layer, clamp((lP.z + depthValues.x) / depthValues.y + BL_CASTER_BIAS - 2.0 * texel_radius * gradient, 0.0, 1.0)));
}
`;

/**
 * The functions the includes call, after blShadowReceiver's (overrides/babylon/shadow-receiver-offset.js), by key: the
 * library's each under its own, as other blocks emit them.
 * @returns {[string, string][]}
 */
export const translucencyFunctions = () => [...lowered().definitions, ['blTranslucency', `${UTILITY}${lowered().body}\n${THICKNESS}`]];

// The sun's cascade a light's shadow read from (lightFragment's index), under the defines Babylon declares it with.
const CASCADE = (X) => `defined(DIRLIGHT${X}) && defined(SHADOW${X}) && defined(SHADOWCSM${X}) && defined(SHADOWPCSS${X})`;
const MAP_SIZE = (X) => `(1.0 / light${X}.shadowsInfo.y)`;
export const THICKNESS_INCLUDE = 'blTranslucencyThickness', TRANSMIT_INCLUDE = 'blTranslucencyTransmit';
// Per light: its share of the thickness from shadow (blThicknessAccum, of the material's blThickness).
ShaderStore.IncludesShadersStore[THICKNESS_INCLUDE] = `#ifdef LIGHT{X}
#if ${CASCADE('{X}')}
if (index{X} >= 0) bl_thickness_from_cascade(vPositionW, normalW, -normalize(light{X}.vLightData.xyz), lightMatrix{X}[index{X}], depthTexture{X},
  float(index{X}), light{X}.depthValues, ${MAP_SIZE('{X}')}, blThickness, blThicknessAccum);
#endif
#endif
`;
// blender-port: eevee_light_eval.bsl.hh light_eval_single and eevee_closure.bsl.hh closure_light_new_ex for the
// transmission closure: a Translucent BSDF of a sphere's thickness is lit uniformly (its normal taken as the light's
// direction, the power over pi), else as a diffuse facing away; a subsurface surface's as a diffuse facing away, before
// its transmittance profile. Babylon's light color over pi (its Lambert term) is EEVEE's diffuse power. A sun's only,
// shadowed by its cascade.
ShaderStore.IncludesShadersStore[TRANSMIT_INCLUDE] = `#ifdef LIGHT{X}
#if ${CASCADE('{X}')}
{
  vec3 blL = -normalize(light{X}.vLightData.xyz);
  float blShadow = index{X} >= 0 ? bl_transmission_shadow(vPositionW, normalW, blL, _value(blThicknessShape), lightMatrix{X}[index{X}], shadowTexture{X},
    float(index{X}), light{X}.depthValues, ${MAP_SIZE('{X}')}) : 1.0;
  float blBack = clamp(dot(-normalW, blL), 0.0, 1.0) * clamp((0.1 - dot(blL, normalW)) * 10.0, 0.0, 1.0);
  vec3 blLight = light{X}.vLightDiffuse.rgb * blShadow * 0.318309886;
  bool blSphere = _mode(blThicknessShape) == ThicknessMode_Sphere && _value(blThicknessShape) != 0.0;
  blTranslucentLight += blLight * (blSphere ? 0.318309886 : blBack);
  blSubsurfaceLight += blLight * blBack;
}
#endif
#endif
`;
