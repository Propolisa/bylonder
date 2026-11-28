// EEVEE's light shapes, a Bylonder extension of Babylon's PBR lighting under EEVEE Parity (Properties > Render >
// EEVEE Parity > Light Shapes): a sun's, a point's and a spot's specular is EEVEE's integral of the GGX lobe over the
// light's disk (linearly transformed cosines, with EEVEE's tables), where Babylon evaluates the lobe toward the light's
// center alone, so a rough surface lit at a grazing view darkens as EEVEE's does instead of keeping a bright rim. Off:
// Babylon's evaluation. Blender-derived (GPL), so it stays outside src/overrides/.
import { Constants, MaterialPluginBase, RawTexture } from '@babylonjs/core';
import { eeveeLightShapes } from '../../draw/eevee-parity.js';
import { LTC_LUT } from './light-ltc-lut.js';

export const LIGHT_LUT = 'blLightLut';

// blender-port: eevee_ltc_lib.bsl.hh evaluate_disk and detail::*, eevee_light_lib.bsl.hh light_shape_corners and
// light_sphere_disk_radius, eevee_light.cc Light::shape_radiance_get, eevee_bxdf_lut_lib.bsl.hh GGXBrdfData.
// A table of the texture (0 LTC matrix, 1 split sum, 2 disk integral, 3 to 6 transmission) at uv, as EEVEE's
// UTIL_TEX_UV_SCALE and UTIL_TEX_UV_BIAS sample it.
export const LUT_SAMPLE = `vec4 bl_ltc_lut(vec2 uv, float layer) {
  return texture(blLightLut, vec2(uv.x * (63.0 / 64.0) + 0.5 / 64.0, (layer * 64.0 + uv.y * 63.0 + 0.5) / 448.0));
}
`;
export const LIGHT_LTC_FUNCTIONS = `
float bl_ltc_sphere_integral(float avg_dir_z, float form_factor) {
  return bl_ltc_lut(vec2(avg_dir_z * 0.5 + 0.5, form_factor), 2.0).r;
}
vec3 bl_ltc_solve_cubic(vec4 coefs) {
  coefs.xyz /= coefs.w;
  coefs.yz /= 3.0;
  float A = coefs.w, B = coefs.z, C = coefs.y, D = coefs.x;
  vec3 delta = vec3(-coefs.zy * coefs.zz + coefs.yx, dot(vec2(coefs.z, -coefs.y), coefs.xy));
  float discr = dot(vec2(4.0 * delta.x, -delta.y), delta.zy);
  float sqrt_discr = sqrt(clamp(discr, 0.0, 3.4e38));
  vec2 xlc, xsc;
  {
    float C_a = delta.x, D_a = -2.0 * B * delta.x + delta.y;
    float theta = atan(sqrt_discr, -D_a) / 3.0, s = 2.0 * sqrt(-C_a);
    float x_1a = s * cos(theta), x_3a = s * cos(theta + (2.0 / 3.0) * 3.14159265);
    xlc = vec2(((x_1a + x_3a) > 2.0 * B ? x_1a : x_3a) - B, A);
  }
  {
    float C_d = delta.z, D_d = -D * delta.y + 2.0 * C * delta.z;
    float theta = atan(D * sqrt_discr, -D_d) / 3.0, s = 2.0 * sqrt(-C_d);
    float x_1d = s * cos(theta), x_3d = s * cos(theta + (2.0 / 3.0) * 3.14159265);
    xsc = vec2(-D, (x_1d + x_3d < 2.0 * C ? x_1d : x_3d) + C);
  }
  float E = xlc.y * xsc.y, F = -xlc.x * xsc.y - xlc.y * xsc.x, G = xlc.x * xsc.x;
  vec2 xmc = vec2(C * F - B * G, -B * F + C * E);
  vec3 root = vec3(xsc.x / xsc.y, xmc.x / xmc.y, xlc.x / xlc.y);
  if (root.x < root.y && root.x < root.z) root.xyz = root.yxz;
  else if (root.z < root.x && root.z < root.y) root.xyz = root.xzy;
  return root;
}
mat3 bl_ltc_tangent_basis(vec3 N, vec3 V) {
  float NV = dot(N, V);
  vec3 T1 = NV > 0.999999 ? normalize(abs(N.z) < 0.99999 ? cross(N, vec3(0.0, 0.0, 1.0)) : cross(N, vec3(1.0, 0.0, 0.0))) : normalize(V - N * NV);
  return mat3(T1, cross(N, T1), N);
}
float bl_ltc_disk(vec3 N, vec3 V, mat3 Minv, vec3 p0, vec3 p1, vec3 p2) {
  mat3 R = transpose(bl_ltc_tangent_basis(N, V));
  vec3 L0 = R * p0, L1_ = R * p1, L2_ = R * p2;
  vec3 C = Minv * (0.5 * (L0 + L2_));
  vec3 V1 = Minv * (0.5 * (L1_ - L2_));
  vec3 V2 = Minv * (0.5 * (L1_ - L0));
  float d11 = dot(V1, V1), d22 = dot(V2, V2), d12 = dot(V1, V2);
  float a, inv_b;
  if (abs(d12) / sqrt(d11 * d22) > 0.0007) {
    float tr = d11 + d22, det = sqrt(-d12 * d12 + d11 * d22);
    float u = 0.5 * sqrt(tr - 2.0 * det), v = 0.5 * sqrt(tr + 2.0 * det);
    float e_max = (u + v) * (u + v), e_min = (u - v) * (u - v);
    vec3 V1_, V2_;
    if (d11 > d22) { V1_ = d12 * V1 + (e_max - d11) * V2; V2_ = d12 * V1 + (e_min - d11) * V2; }
    else { V1_ = d12 * V2 + (e_max - d22) * V1; V2_ = d12 * V2 + (e_min - d22) * V1; }
    a = 1.0 / e_max;
    inv_b = e_min;
    V1 = normalize(V1_);
    V2 = normalize(V2_);
  } else {
    a = 1.0 / d11;
    inv_b = d22;
    V1 *= sqrt(a);
    V2 *= inversesqrt(inv_b);
  }
  vec3 V3 = normalize(cross(V1, V2));
  if (dot(C, V3) < 0.0) V3 *= -1.0;
  float inv_L = 1.0 / dot(V3, C);
  float x0 = dot(V1, C) * inv_L, y0 = dot(V2, C) * inv_L;
  float ab = a * inv_b;
  inv_b *= inv_L * inv_L;
  float t = 1.0 + x0 * x0;
  float c0 = ab * inv_b, c1 = ab * (t + y0 * y0) - c0 - inv_b, c2 = inv_b - ab * t - (1.0 + y0 * y0);
  vec3 roots = bl_ltc_solve_cubic(vec4(c0, c1, c2, 1.0));
  vec3 avg_dir = normalize(mat3(V1, V2, V3) * vec3(ab * x0 / (ab - roots.y), y0 / (1.0 - roots.y), 1.0));
  float L1 = inversesqrt(-roots.z / roots.y), L2 = inversesqrt(-roots.x / roots.y);
  float form_factor = clamp(L1 * L2 * inversesqrt((1.0 + L1 * L1) * (1.0 + L2 * L2)), 0.0, 1.0);
  return form_factor * bl_ltc_sphere_integral(avg_dir.z, form_factor);
}
vec3 bl_ltc_edge_integral(vec3 v1, vec3 v2) {
  float x = dot(v1, v2), y = abs(x);
  float v = (0.8543985 + (0.4965155 + 0.0145206 * y) * y) / (3.4175940 + (4.1616724 + y) * y);
  float theta_sintheta = x > 0.0 ? v : 0.5 * inversesqrt(max(1.0 - x * x, 1e-7)) - v;
  return cross(v1, v2) * theta_sintheta;
}
float bl_ltc_quad(vec3 N, vec3 V, mat3 Minv, vec3 c0, vec3 c1, vec3 c2, vec3 c3) {
  Minv = Minv * transpose(bl_ltc_tangent_basis(N, V));
  c0 = normalize(Minv * c0);
  c1 = normalize(Minv * c1);
  c2 = normalize(Minv * c2);
  c3 = normalize(Minv * c3);
  vec3 avg_dir = bl_ltc_edge_integral(c0, c1) + bl_ltc_edge_integral(c1, c2) + bl_ltc_edge_integral(c2, c3) + bl_ltc_edge_integral(c3, c0);
  float form_factor_inv = inversesqrt(dot(avg_dir, avg_dir));
  float form_factor = clamp(1.0 / form_factor_inv, 0.0, 1.0);
  return form_factor * bl_ltc_sphere_integral((avg_dir * form_factor_inv).z, form_factor);
}
// A sun (sun: a disk of radius, the tangent of its half angle, at unit distance) or a sphere light (of radius, dist
// away) toward L: its specular as EEVEE's light_eval_single_closure weighs it, the LTC integral over its disk times the
// GGX split sum, its radiance from the power Babylon's light carries (attenuation, falling off with the square of the
// distance, and lightColor) as eevee_light.cc shape_radiance_get makes it.
vec3 bl_light_ltc_specular(vec3 L, float dist, float radius, bool sun, vec3 N, vec3 V, vec3 F0, vec3 F90, float roughness, vec3 lightColor, float attenuation) {
  float cos_theta = clamp(dot(N, V), 1e-4, 1.0);
  vec2 coords = vec2(roughness, sqrt(1.0 - cos_theta));
  vec4 m = bl_ltc_lut(coords, 0.0);
  mat3 Minv = mat3(vec3(m.x, 0.0, m.y), vec3(0.0, 1.0, 0.0), vec3(m.z, 0.0, m.w));
  vec4 split = bl_ltc_lut(coords, 1.0);
  float size = sun ? radius : radius * inversesqrt(max(1e-8, 1.0 - (radius / dist) * (radius / dist)));
  vec3 Px = normalize(abs(L.z) < 0.99999 ? cross(L, vec3(0.0, 0.0, 1.0)) : cross(L, vec3(1.0, 0.0, 0.0))), Py = cross(L, Px);
  vec3 center = L * (sun ? 1.0 : dist);
  float ltc = bl_ltc_disk(N, V, Minv, center - (Px + Py) * size, center + (Px - Py) * size, center + (Px + Py) * size);
  // The shape's radiance per unit of the power Babylon's falloff leaves at the shading point.
  float radiance = sun ? (1.0 + 1.0 / (radius * radius)) / 3.14159265 : dist * dist / (3.14159265 * radius * radius);
  return (F0 * split.x + F90 * split.y) * ltc * radiance * attenuation * lightColor;
}
// An area light, center C from the shading point, half extents W and H (an ellipse when ellipse > 0.5): its specular as
// EEVEE's, the LTC integral over its rectangle (evaluate_quad) or ellipse (evaluate_disk) times the GGX split sum; Babylon's
// area light carries its radiance as its color.
vec3 bl_area_ltc_specular(vec3 C, vec3 W, vec3 H, float ellipse, vec3 N, vec3 V, vec3 F0, vec3 F90, float roughness, vec3 lightColor) {
  float cos_theta = clamp(dot(N, V), 1e-4, 1.0);
  vec2 coords = vec2(roughness, sqrt(1.0 - cos_theta));
  vec4 m = bl_ltc_lut(coords, 0.0);
  mat3 Minv = mat3(vec3(m.x, 0.0, m.y), vec3(0.0, 1.0, 0.0), vec3(m.z, 0.0, m.w));
  vec4 split = bl_ltc_lut(coords, 1.0);
  float ltc = ellipse > 0.5 ? bl_ltc_disk(N, V, Minv, C - W - H, C + W - H, C + W + H) : bl_ltc_quad(N, V, Minv, C + W - H, C + W + H, C - W + H, C - W - H);
  return (F0 * split.x + F90 * split.y) * ltc * lightColor;
}
`;

// Babylon's light fragment's specular calls as EEVEE's: each call's search, with the light's index where {i} stands,
// and its replacement from that index at each place it takes (a material plugin's replacement puts each $n in once).
const PUNCTUAL = 'info\\.specular=computeSpecularLighting\\(preInfo,normalW,clearcoatOut\\.specularEnvironmentR0,coloredFresnel,'
  + 'AARoughnessFactors\\.x,(?:diffuse|light){i}[^;]*\\);';
const AREA = 'info\\.specular=computeAreaSpecularLighting\\(preInfo,light{i}\\.vLightSpecular\\.rgb,clearcoatOut\\.specularEnvironmentR0,'
  + 'reflectivityOut\\.colorReflectanceF90\\);';
const SURFACE = 'normalW,viewDirectionW,clearcoatOut.specularEnvironmentR0,reflectivityOut.colorReflectanceF90,roughness';
const punctual = (dist, sun) => (radius, color) => `info.specular=bl_light_ltc_specular(preInfo.L,${dist},light${radius}.vLightSpecular.a,${sun},`
  + `${SURFACE},light${color}.vLightSpecular.rgb,preInfo.attenuation);`;
const CALLS = [
  { search: PUNCTUAL, places: 5, build: ([dir, ...sun]) => `\n#ifdef DIRLIGHT${dir}\n${punctual('1.0', 'true')(sun[0], sun[1])}\n#else\n`
    + `${punctual('preInfo.lightDistance', 'false')(sun[2], sun[3])}\n#endif\n` },
  { search: AREA, places: 5, build: ([center, width, height, ellipse, color]) => `info.specular=bl_area_ltc_specular(light${center}.vLightData.xyz-vPositionW,`
    + `light${width}.vLightWidth.xyz,light${height}.vLightHeight.xyz,light${ellipse}.vLightData.w,${SURFACE},light${color}.vLightSpecular.rgb);` },
];
// The light fragment's text (its {X} or a light's number) with each call as EEVEE's.
export const shapeLights = (code) => CALLS.reduce((text, { search, places, build }) =>
  text.replace(new RegExp(search.replace('{i}', '(\\{X\\}|\\d+)'), 'g'), (_, x) => build(Array(places).fill(x))), code);
// The same as a material plugin's code replacements, kept as they were ($0) while the define is off.
const pluginCalls = (define) => Object.fromEntries(CALLS.map(({ search, places, build }) => [
  `!${search.replace('{i}', `${'(?=(\\d+))'.repeat(places - 1)}(\\d+)`)}`,
  `\n#ifdef ${define}\n${build(Array.from({ length: places }, (_, n) => `$${n + 1}`))}\n#else\n$0\n#endif\n`]));

// blender-port: eevee_nodetree_lib.bsl.hh bsdf_lut (IOR above 1) with eevee_bxdf_lut_lib.bsl.hh GGXBrdfData and
// GGXBtdfGt1Data: a refracting surface's reflectance (x) and transmittance (y) at the view's cosine, from EEVEE's split
// sum and transmission tables, with its multiple scattering (multiscatter 1).
export const BSDF_LUT_FUNCTIONS = `
float bl_btdf_layer(vec2 uv, float layer) {
  vec4 v = bl_ltc_lut(uv, 3.0 + floor(layer / 4.0));
  float c = mod(layer, 4.0);
  return c < 0.5 ? v.x : c < 1.5 ? v.y : c < 2.5 ? v.z : v.w;
}
vec2 bl_eevee_bsdf(float cos_theta, float roughness, float ior, float multiscatter) {
  if (ior <= 1.0) return vec2(0.0, 1.0);
  float f0 = (ior - 1.0) / (ior + 1.0), F0 = f0 * f0, F90 = clamp(2.33 / 0.33 * f0, 0.0, 1.0);
  vec2 coords = vec2(roughness, sqrt(clamp(1.0 - cos_theta, 0.0, 1.0)));
  vec4 brdf = bl_ltc_lut(coords, 1.0);
  vec2 btdf_uv = vec2(sqrt(f0), coords.y);
  float layer = clamp(roughness, 0.0, 1.0) * 15.0, below = floor(layer);
  float transmission = mix(bl_btdf_layer(btdf_uv, below), bl_btdf_layer(btdf_uv, min(below + 1.0, 15.0)), layer - below);
  vec2 bsdf = vec2(F0 * brdf.x + F90 * brdf.y, (1.0 - F0) * transmission);
  // The energy single scattering loses, given back as EEVEE does for a transmitting tint (taken as white).
  if (multiscatter > 0.5) bsdf /= max(F0 * brdf.x + brdf.y + (1.0 - F0) * transmission, 1e-4);
  return bsdf;
}
`;

const textures = new WeakMap();
// EEVEE's GGX tables (LTC matrix, split sum, disk integral, transmission factor), one 64 x 448 half-float texture per scene.
export function lightLut(scene) {
  if (!textures.has(scene)) {
    const bytes = Uint8Array.from(atob(LTC_LUT), (c) => c.charCodeAt(0));
    const texture = new RawTexture(new Uint16Array(bytes.buffer), 64, 448, Constants.TEXTUREFORMAT_RGBA, scene, false, false,
      Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
    Object.assign(texture, { name: '__lightLtcLut', wrapU: Constants.TEXTURE_CLAMP_ADDRESSMODE, wrapV: Constants.TEXTURE_CLAMP_ADDRESSMODE });
    textures.set(scene, texture);
  }
  return textures.get(scene);
}

// A PBRMaterial of Blender's data (principled-gltf.js) lit by light shapes while its scene has them on.
const PLUGIN = 'BlenderLightShapes', DEFINE = 'BL_LIGHT_SHAPES';
class BlenderLightShapesPlugin extends MaterialPluginBase {
  constructor(material) {
    super(material, PLUGIN, 310, { [DEFINE]: false }, true, true);
    this.doNotSerialize = true;
  }
  getClassName() { return `${PLUGIN}Plugin`; }
  isCompatible() { return true; }
  prepareDefines(defines, scene) { defines[DEFINE] = eeveeLightShapes(scene); }
  getSamplers(samplers) { samplers.push(LIGHT_LUT); }
  // The table is made before the first draw: a texture made mid-draw takes one of that draw's units.
  isReadyForSubMesh(defines, scene) { if (defines[DEFINE]) lightLut(scene); return true; }
  bindForSubMesh(uniformBuffer, scene) { if (eeveeLightShapes(scene)) uniformBuffer.setTexture(LIGHT_LUT, lightLut(scene)); }
  // GLSL: Bylonder's PBR materials compile from it on WebGPU too (overrides/webgpu/pbr-from-glsl.js).
  getCustomCode(shaderType, shaderLanguage = 0) {
    if (shaderType !== 'fragment' || shaderLanguage !== 0) return null;
    return { CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef ${DEFINE}\nuniform sampler2D ${LIGHT_LUT};\n${LUT_SAMPLE}${LIGHT_LTC_FUNCTIONS}#endif\n`, ...pluginCalls(DEFINE) };
  }
}
export function blenderLightShapes(material) {
  if (!material.pluginManager?.getPlugin(PLUGIN)) new BlenderLightShapesPlugin(material);
  return material;
}
