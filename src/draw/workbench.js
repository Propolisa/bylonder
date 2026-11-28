// Blender's Workbench engine for Solid and Wireframe shading (draw/engines/workbench): Solid lights every object by its
// view's Lighting (Studio, MatCap or Flat) with Blender's own functions (workbench_world_light_lib.glsl,
// workbench_matcap_lib.glsl) in its material's color, never the scene's lights, and with X-ray see-through at the X-ray
// alpha; Wireframe draws unlit edges in the theme's wire colors through
// everything (X-ray). Each view's camera has its own render pass, so a view in Solid or Wireframe gives every object a
// Workbench material for its pass only, and views in Material Preview or Rendered keep the scene's materials and lights.
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { LinesMesh } from '@babylonjs/core/Meshes/linesMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { MultiRenderTarget } from '@babylonjs/core/Materials/Textures/multiRenderTarget.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { mesh_batch_cache_wire_indices } from './mesh-batch-cache.js';
import { createFullscreenPass } from './fullscreen-pass.js';
import { CURVES_VERTEX_GLSL, CURVES_UNIFORMS, CURVES_SAMPLERS, curvesDefines, bindCurves } from './curves.js';
import { view_3d as theme } from '../editors/interface/userdef-default-theme.js';
import { imagePremultiplied } from '../imbuf/image-textures.js';
import { meshHidden } from '../blenkernel/scene/mesh-hiding.js';
import { glslFunction, glslShader } from '../nodes/blender/glsl.js';
import { draw } from '../nodes/blender/gpu-library.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import { PassPostProcess } from '@babylonjs/core/PostProcesses/passPostProcess.js';
import { Observable } from '@babylonjs/core/Misc/observable.js';
import { OBJECT_ID_TEXTURE_TYPE, WORKBENCH_NORMAL_TEXTURE_TYPE, setViewTargets, viewTargets } from './view-targets.js';
import { createCavityPass } from './workbench-cavity.js';
import { createShadowPass } from './workbench-shadow.js';
import { toBlenderView } from '../editors/space_view3d/view3d-project.js';

// BKE_studiolight_default (studiolight.cc), a view's lighting until the module gives its own (workbench_world): each
// light's direction, diffuse color with wrap (smooth) and specular color.
const STUDIO_LIGHT_DEFAULT = [
  [[-0.352546, 0.170931, -0.920051], [0.033103, 0.033103, 0.033103, 0.52662], [0.266761, 0.266761, 0.266761]],
  [[-0.408163, 0.346939, 0.844415], [0.521083, 0.538226, 0.538226, 0], [0.59903, 0.59903, 0.59903]],
  [[0.521739, 0.826087, 0.212999], [0.038403, 0.034357, 0.04953, 0.478261], [0.106102, 0.125981, 0.158523]],
  [[0.624519, -0.562067, -0.542269], [0.090838, 0.08208, 0.072255, 0.2], [0.106535, 0.084771, 0.06608]],
];
const DEFAULT_LIGHTING = {
  lighting: 1, specular: true, flipped: false, ambient: [0, 0, 0],
  lights: Float32Array.from(STUDIO_LIGHT_DEFAULT.flatMap(([d, c, sp]) => [...d, 0, ...c, ...sp, 0])),
};
// blender-port: workbench_resources.cc get_world_shading_rotation_matrix and get_light_data_from_studio_solidlight: World
// Space Lighting's lights (`lights` as workbench_world gives them) turned with the view (`viewmat`, RegionView3D.viewmat
// column-major) and by its Rotation `rotZ`.
function worldSpaceLights(lights, viewmat, rotZ) {
  const c = Math.cos(-rotZ), s = Math.sin(-rotZ), column = (i) => viewmat.slice(i * 4, i * 4 + 3);
  const [v0, v1, v2] = [column(0), column(1), column(2)];
  const axes = [v0.map((x, k) => c * x + s * v1[k]), v2, v0.map((x, k) => s * x - c * v1[k])];
  const out = Float32Array.from(lights);
  for (let i = 0; i < 4; i++) {
    for (let k = 0; k < 3; k++) out[i * 12 + k] = axes.reduce((sum, axis, j) => sum + lights[i * 12 + j] * axis[k], 0);
  }
  return out;
}
// Blender's lighting functions with what they call, each once. The matcap one reads the matcap samplers itself: WebGPU's
// GLSL takes no sampler as a function argument (glslang: "sampler constructor must appear at point of use").
const LIGHTING_GLSL = [...new Map([...glslFunction('get_world_lighting'), ...glslFunction('get_matcap_lighting'), ...glslFunction('normal_encode')]).values()].join('\n')
  .replace(/sampler2D diffuse_matcap, sampler2D specular_matcap, /, '').replace(/\bdiffuse_matcap\b/g, 'matcapDiffuse').replace(/\bspecular_matcap\b/g, 'matcapSpecular')
  .replace(/vec3 bl_get_matcap_lighting\(sampler2DArray[^]*?\n}\n?/, '');
// View3DShading.xray_alpha's default.
const XRAY_ALPHA = 0.5;
// Blender's default surface: the startup cube's material (base color 0.8, roughness 0.5, not metallic).
const DEFAULT_SURFACE = { color: [0.8, 0.8, 0.8], roughness: 0.5, metallic: 0 };

const VERTEX = `precision highp float;
attribute vec3 position;
attribute vec3 normal;
#include<bonesDeclaration>
#include<bakedVertexAnimationDeclaration>
#include<instancesDeclaration>
#include<morphTargetsVertexGlobalDeclaration>
#include<morphTargetsVertexDeclaration>[0..maxSimultaneousMorphTargets]
uniform mat4 view;
uniform mat4 viewProjection;
varying vec3 vNormalView;
varying vec3 vPositionView;
#ifdef TEXTURE_COLOR
attribute vec2 uv;
varying vec2 vUV;
#endif
#ifdef ATTRIBUTE_COLOR
attribute vec4 color;
varying vec4 vColor;
#endif
void main() {
#ifdef TEXTURE_COLOR
  vUV = uv;
#endif
#ifdef ATTRIBUTE_COLOR
  vColor = color;
#endif
  vec3 positionUpdated = position;
  vec3 normalUpdated = normal;
#include<morphTargetsVertexGlobal>
#include<morphTargetsVertex>[0..maxSimultaneousMorphTargets]
#include<instancesVertex>
#include<bonesVertex>
#include<bakedVertexAnimation>
  vec4 worldPos = finalWorld * vec4(positionUpdated, 1.0);
  mat3 normalWorld = mat3(finalWorld);
  vec3 normalW = normalUpdated / vec3(dot(normalWorld[0], normalWorld[0]), dot(normalWorld[1], normalWorld[1]), dot(normalWorld[2], normalWorld[2]));
  vNormalView = mat3(view) * normalize(normalWorld * normalW);
  vPositionView = (view * worldPos).xyz;
  gl_Position = viewProjection * worldPos;
}`;

// blender-port: workbench_prepass.bsl.hh vert_curves. Curves (curves.js) as Workbench's hair: Blender's strand vertex,
// and the material's values varied per strand (Blender's hair_random_material).
const CURVES_VERTEX = `precision highp float;
precision highp int;
attribute vec3 position;
uniform mat4 view;
uniform mat4 viewProjection;
uniform vec3 baseColor;
uniform float roughness;
uniform float metallic;
varying vec3 vNormalView;
varying vec3 vPositionView;
varying vec3 vColor;
varying float vRoughness;
varying float vMetallic;
${CURVES_VERTEX_GLSL}
void main() {
  vec3 P, N;
  float rand;
  curves_vertex(P, N, rand);
  vec4 worldPos = vec4(curves_babylon(P), 1.0);
  vNormalView = mat3(view) * normalize(curves_babylon(N));
  vPositionView = (view * worldPos).xyz;
  gl_Position = viewProjection * worldPos;
  vColor = baseColor;
  vRoughness = roughness;
  vMetallic = metallic;
  bl_hair_random_material(rand, vColor, vRoughness, vMetallic);
}`;

// Babylon's view space looks down +Z; Blender's down -Z, so Z flips.
const LIGHTING = `precision highp float;
precision highp sampler2DArray;
varying vec3 vNormalView;
varying vec3 vPositionView;
uniform mat4 projection;
#ifdef CURVES
varying vec3 vColor;
varying float vRoughness;
varying float vMetallic;
#define baseColor vColor
#define roughness vRoughness
#define metallic vMetallic
#else
uniform vec3 baseColor;
uniform float roughness;
uniform float metallic;
#endif
// What workbench_shader_shared.hh's WorldData holds that Blender's functions read, from the view's uniforms
// (workbench_world: 4 lights of direction, diffuse color and wrap, specular color).
uniform vec4 lights[12];
uniform vec3 ambientColor;
uniform int lighting;
uniform int useSpecular;
uniform int matcapFlipped;
uniform sampler2D matcapDiffuse;
uniform sampler2D matcapSpecular;
struct LightData { vec4 direction; vec4 specular_color; vec4 diffuse_color_wrap; };
struct WorldData { LightData lights[4]; vec4 ambient_color; bool use_specular; int matcap_orientation; };
WorldData world_data;
void world_data_load() {
  for (int i = 0; i < 4; i++) world_data.lights[i] = LightData(lights[i * 3], lights[i * 3 + 2], lights[i * 3 + 1]);
  world_data.ambient_color = vec4(ambientColor, 0.0);
  world_data.use_specular = useSpecular != 0;
  world_data.matcap_orientation = matcapFlipped;
}
${LIGHTING_GLSL}
vec3 linear_to_srgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
// The color type (V3D_SHADING_*_COLOR): the material's, the paint slot's image (Texture Paint) or the active color
// attribute (Vertex Paint), as workbench_engine.cc forces them in those modes; both are linear here.
#if defined(TEXTURE_COLOR)
uniform sampler2D colorTexture;
uniform bool imagePremultiplied;
varying vec2 vUV;
// blender-port: workbench_image_lib.glsl workbench_image_color, straight alpha from a premultiplied texture.
vec3 image_color() {
  vec4 color = texture(colorTexture, vUV);
  if (imagePremultiplied && !(color.a == 0.0 || color.a == 1.0)) color.rgb /= color.a;
  return color.rgb;
}
#define BASE_COLOR image_color()
#elif defined(ATTRIBUTE_COLOR)
varying vec4 vColor;
#define BASE_COLOR vColor.rgb
#else
#define BASE_COLOR baseColor
#endif
// The surface's normal in Blender's view space, facing the eye, as shaded_color found it.
vec3 bl_view_normal;
vec3 shaded_color() {
  vec3 N = normalize(vec3(vNormalView.xy, -vNormalView.z));
  vec3 P = vec3(vPositionView.xy, -vPositionView.z);
  vec3 I = projection[3][3] == 0.0 ? normalize(-P) : vec3(0.0, 0.0, 1.0);
  if (dot(N, I) < 0.0) N = -N;
  bl_view_normal = N;
  world_data_load();
  // V3D_LIGHTING_*, as workbench_composite.bsl.hh picks them.
  if (lighting == 2) return bl_get_matcap_lighting(BASE_COLOR, N, I);
  if (lighting == 0) return BASE_COLOR;
  return bl_get_world_lighting(BASE_COLOR, roughness, metallic, N, I);
}`;
const FRAGMENT = `${LIGHTING}
void main() { gl_FragColor = vec4(linear_to_srgb(shaded_color()), 1.0); }`;
// With Outline or Cavity: the surface's object id and encoded normal beside its color, into the view's OBJECT_ID and
// NORMAL targets (view-targets.js), as Workbench's prepass writes object_id_tx and normal_tx.
const ID_FRAGMENT = `${LIGHTING}
uniform float objectId;
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragObjectId;
layout(location = 2) out vec4 fragNormal;
void main() {
  fragColor = vec4(linear_to_srgb(shaded_color()), 1.0);
  fragObjectId = vec4(objectId, 0.0, 0.0, 1.0);
  fragNormal = vec4(bl_normal_encode(true, bl_view_normal), 0.0, 1.0);
}`;
// Blender's Outline (workbench_effect_outline_frag.glsl as it is) over a copy of the view's object ids, its
// premultiplied outline blended over the view's color as Workbench's OutlinePass blends it; what it reads of WorldData
// from uniforms.
const OUTLINE_FRAGMENT = `precision highp float;
uniform highp sampler2D objectIds;
uniform vec2 viewportSizeInv;
uniform float uiScale;
uniform vec4 outlineColor;
struct WorldData { vec2 viewport_size_inv; float ui_scale; vec4 object_outline_color; };
WorldData world_data;
layout(location = 0) out vec4 frag_color;
uvec4 bl_object_ids(vec2 uv) { return uvec4(texture(objectIds, uv)); }
#define object_id_buffer objectIds
#define texture(buffer, uv) bl_object_ids(uv)
${glslShader(draw['workbench_effect_outline_frag.glsl'], 'fragment', {}).replace('void main()', 'void bl_outline()')}
#undef texture
void main() {
  world_data = WorldData(viewportSizeInv, uiScale, outlineColor);
  bl_outline();
}`;
// The object ids copied out of the view's targets, which the outline cannot read while they are bound.
const COPY_FRAGMENT = `precision highp float;
uniform highp sampler2D source;
layout(location = 0) out vec4 frag_color;
void main() { frag_color = texelFetch(source, ivec2(gl_FragCoord.xy), 0); }`;

// X-ray (workbench_transparent_accum_frag.glsl, workbench_transparent_resolve_frag.glsl): every surface at the X-ray
// alpha, blended in any order by weighted blended order-independent transparency. Blender multiplies revealage into
// the accumulation's alpha by a blend mode Babylon lacks; here the alpha sums -log(1 - alpha), whose exponent is the
// same product, under the additive blend both targets share. Weights use the view-space depth.
const ACCUM_FRAGMENT = `${LIGHTING}
uniform float xray_alpha;
layout(location = 0) out vec4 out_transparent_accum;
layout(location = 1) out vec4 out_revealage_accum;
float calculate_transparent_weight() {
  /* Eq 7 of McGuire and Bavoil, Weighted Blended Order-Independent Transparency (JCGT 2013), optimized. */
  float a = abs(vPositionView.z) / 5.0;
  float b = abs(vPositionView.z) / 200.0;
  b *= b;
  float w = 10.0 / ((1e-5 + a * a) + b * (b * b));
  return clamp(w, 1e-2, 3e2);
}
void main() {
#ifdef CURVES
  /* Hairs have lots of layer and can rapidly become the most prominent surface. So we lower their alpha artificially. */
  float alpha = xray_alpha * 0.3;
#else
  float alpha = xray_alpha;
#endif
  float weight = calculate_transparent_weight() * alpha;
  out_transparent_accum = vec4(shaded_color() * weight, -log(1.0 - alpha));
  out_revealage_accum = vec4(weight);
}`;
const RESOLVE_FRAGMENT = `precision highp float;
uniform sampler2D transparent_accum;
uniform sampler2D transparent_revealage;
uniform vec4 region;
layout(location = 0) out vec4 frag_color;
vec3 linear_to_srgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
  ivec2 texel = clamp(ivec2(gl_FragCoord.xy), ivec2(region.xy), ivec2(region.zw));
  vec4 trans_accum = texelFetch(transparent_accum, texel, 0);
  float trans_weight = texelFetch(transparent_revealage, texel, 0).r;
  float trans_reveal = exp(-trans_accum.a);
  /* Listing 4 */
  frag_color.rgb = linear_to_srgb(trans_accum.rgb / clamp(trans_weight, 1e-4, 5e4));
  frag_color.a = 1.0 - trans_reveal;
}`;

// Wireframe: each object's edges as lines sharing its positions, in its wire color; the object itself draws nothing.
const WIRE_VERTEX = `precision highp float;
attribute vec3 position;
#include<instancesDeclaration>
uniform mat4 viewProjection;
void main() {
#include<instancesVertex>
  gl_Position = viewProjection * finalWorld * vec4(position, 1.0);
}`;
const WIRE_FRAGMENT = `precision highp float;
uniform vec4 wireColor;
void main() { gl_FragColor = wireColor; }`;
const HIDDEN_VERTEX = `precision highp float;
attribute vec3 position;
void main() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`;
const HIDDEN_FRAGMENT = `precision highp float;
void main() { gl_FragColor = vec4(0.0); }`;

const LIGHTING_UNIFORMS = ['lights', 'ambientColor', 'lighting', 'useSpecular', 'matcapFlipped'];
const LIGHTING_SAMPLERS = ['matcapDiffuse', 'matcapSpecular'];
const UNIFORMS = ['world', 'view', 'viewProjection', 'projection', 'mBones', 'morphTargetInfluences', 'morphTargetCount', 'morphTargetTextureInfo', 'morphTargetTextureIndices', 'bakedVertexAnimationSettings', 'bakedVertexAnimationTextureSizeInverted', 'bakedVertexAnimationTime'];
const SAMPLERS = ['boneSampler', 'morphTargets', 'bakedVertexAnimationTexture'];

// A material's Solid color: a Blender material's Viewport Display, a Babylon one's base color, or Blender's default surface.
// Babylon's colors are display (sRGB) values; Workbench lights in linear.
export function solidSurface(material, out) {
  // A Blender material shows its Viewport Display settings (workbench_material.cc), its color scene linear.
  const display = material?.metadata?.wbViewportDisplay;
  if (display) {
    for (let i = 0; i < 3; i++) out.color[i] = display.color[i];
    out.roughness = Math.sqrt(display.roughness);
    out.metallic = display.metallic;
    return out;
  }
  const color = material?.albedoColor ?? material?.diffuseColor;
  const source = color ? [color.r, color.g, color.b] : DEFAULT_SURFACE.color;
  for (let i = 0; i < 3; i++) out.color[i] = color ? (source[i] <= 0.04045 ? source[i] / 12.92 : ((source[i] + 0.055) / 1.055) ** 2.4) : source[i];
  out.roughness = Math.sqrt(material?.roughness ?? DEFAULT_SURFACE.roughness);
  out.metallic = material?.metallic ?? DEFAULT_SURFACE.metallic;
  return out;
}

//   wireColor(mesh) -> RGBA theme color of a mesh's wire (selected, active or not); paintTexture(mesh) -> the Babylon
//   texture of the image its active material's paint slot paints (Texture Paint, and Solid's Texture color), or null;
//   objectColor(mesh, random) -> its object's Object (or Random) color, scene linear RGB, or null
export function createWorkbench(scene, { wireColor = () => theme.wire, paintTexture: textureOf = () => null, objectColor = () => null } = {}) {
  // Looked up once per frame for each mesh, whichever views draw it.
  const textures = new WeakMap();
  const paintTexture = (mesh) => {
    const frame = scene.getFrameId(), known = textures.get(mesh);
    if (known?.frame === frame) return known.texture;
    const texture = textureOf(mesh);
    textures.set(mesh, { frame, texture });
    return texture;
  };
  const shaded = new Map(); // camera -> 'solid' | 'xray' | 'wire'
  const colorTypes = new Map(); // camera -> View3DShading.color_type
  const current = { color: [0, 0, 0], roughness: 0, metallic: 0 };
  // Each view's Single color (View3DShading.single_color, scene linear), and the views with Backface Culling.
  const singleColors = new Map(), culled = new Set();
  // workbench_engine.cc get_material: Solid's Object, Random and Single colors at Material(color)'s roughness (0.4).
  const surfaceOf = (mesh, material, camera) => {
    const colorType = colorTypes.get(camera);
    const flat = colorType === 'SINGLE' ? singleColors.get(camera) : colorType === 'OBJECT' || colorType === 'RANDOM' ? objectColor(mesh, colorType === 'RANDOM') : null;
    if (!flat) return solidSurface(material, current);
    for (let i = 0; i < 3; i++) current.color[i] = flat[i];
    return Object.assign(current, { roughness: Math.sqrt(0.4), metallic: 0 });
  };
  // Each view's Solid lighting (workbench_world, with its MatCap's images), set on every lit material before it renders.
  const lightings = new Map(), lightMaterials = new Set();
  let black = null;
  const matcapTexture = (image) => (image ? Object.assign(new RawTexture(image.data, image.width, image.height, Constants.TEXTUREFORMAT_RGBA, scene, false, false,
    Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT), { wrapU: Constants.TEXTURE_CLAMP_ADDRESSMODE, wrapV: Constants.TEXTURE_CLAMP_ADDRESSMODE })
    : (black ??= new RawTexture(new Uint8Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene)));
  const light = (material, value) => {
    material.setArray4('lights', value.lights);
    material.setVector3('ambientColor', { x: value.ambient[0], y: value.ambient[1], z: value.ambient[2] });
    material.setInt('lighting', value.lighting);
    material.setInt('useSpecular', value.specular ? 1 : 0);
    material.setInt('matcapFlipped', value.flipped ? 1 : 0);
    material.setTexture('matcapDiffuse', value.matcap?.diffuse ?? matcapTexture(null));
    material.setTexture('matcapSpecular', value.matcap?.specular ?? matcapTexture(null));
  };
  const lightViews = scene.onBeforeCameraRenderObservable.add((camera) => {
    for (const material of lightMaterials) material.backFaceCulling = culled.has(camera);
    let value = lightings.get(camera) ?? DEFAULT_LIGHTING;
    if (value.worldSpace) value = { ...value, lights: worldSpaceLights(value.lights, toBlenderView(camera.getViewMatrix()), value.rotateZ) };
    for (const material of lightMaterials) light(material, value);
  });
  // A lit material: of meshes, or of curves of a Hair shape (`curves`: its mesh, for its defines).
  // `colorType`: the color type's attribute ('uv' for the paint slot's image, 'color' for the color attribute), if not the
  // material's.
  const lit = (name, fragmentSource, uniforms = [], curves = null, colorType = null) => {
    const material = new ShaderMaterial(name, scene, { vertexSource: curves ? CURVES_VERTEX : VERTEX, fragmentSource }, curves
      ? { attributes: ['position'], uniforms: ['view', 'viewProjection', 'projection', 'baseColor', 'roughness', 'metallic', ...LIGHTING_UNIFORMS, ...CURVES_UNIFORMS, ...uniforms],
        samplers: [...CURVES_SAMPLERS, ...LIGHTING_SAMPLERS], defines: ['#define CURVES', ...curvesDefines(curves.metadata.curves.faces)] }
      : { attributes: ['position', 'normal', ...(colorType ? [colorType] : [])], uniforms: [...UNIFORMS, 'baseColor', 'roughness', 'metallic', ...LIGHTING_UNIFORMS, ...uniforms, ...(colorType === 'uv' ? ['imagePremultiplied'] : [])],
        samplers: [...SAMPLERS, ...LIGHTING_SAMPLERS, ...(colorType === 'uv' ? ['colorTexture'] : [])], defines: { uv: ['#define TEXTURE_COLOR'], color: ['#define ATTRIBUTE_COLOR'] }[colorType] ?? [] });
    material.backFaceCulling = false;
    lightMaterials.add(material);
    light(material, DEFAULT_LIGHTING);
    // Each material slot shows its own color (workbench_material.cc): the part being drawn's slot of a MultiMaterial.
    let part = null;
    const bindForSubMesh = material.bindForSubMesh.bind(material);
    material.bindForSubMesh = (world, mesh, subMesh) => { part = subMesh; bindForSubMesh(world, mesh, subMesh); };
    material.onBindObservable.add((mesh) => {
      const own = mesh.material instanceof MultiMaterial ? mesh.material.subMaterials[part?.materialIndex ?? 0] : mesh.material;
      const { color, roughness, metallic } = surfaceOf(mesh, own, scene.activeCamera);
      const effect = material.getEffect();
      effect.setFloat3('baseColor', color[0], color[1], color[2]);
      effect.setFloat('roughness', roughness);
      effect.setFloat('metallic', metallic);
      if (curves) bindCurves(effect, mesh);
      if (colorType === 'uv') {
        const texture = paintTexture(mesh) ?? missing();
        effect.setTexture('colorTexture', texture);
        effect.setBool('imagePremultiplied', imagePremultiplied(texture));
      }
    });
    return material;
  };
  // What an object without a paint slot shows in Texture Paint: the missing texture's magenta, as Blender's engines.
  let missingTexture = null;
  const missing = () => (missingTexture ??= new RawTexture(new Uint8Array([255, 0, 255, 255]), 1, 1, Constants.TEXTUREFORMAT_RGBA, scene));
  const solid = lit('__workbenchSolid', FRAGMENT);
  // Babylon marks multi-target effects only for its own materials; view-targets.js binds every target for one that is.
  const solidId = lit('__workbenchSolidId', ID_FRAGMENT, ['objectId']);
  solidId.onCompiled = (effect) => { effect._multiTarget = true; };
  solidId.onBindObservable.add((mesh) => solidId.getEffect().setFloat('objectId', mesh.uniqueId));
  const paint = { TEXTURE_PAINT: lit('__workbenchTexture', FRAGMENT, [], null, 'uv'), VERTEX_PAINT: lit('__workbenchAttribute', FRAGMENT, [], null, 'color') };
  // Solid's Texture and Attribute colors (workbench_material.cc): the active image texture or the color attribute, the
  // material's color without one. Texture Paint and Vertex Paint show them whatever the view's color, Texture Paint
  // magenta without an image.
  const paintMaterial = (mesh, colorType) => {
    const mode = mesh.metadata?.wbMode;
    if (mode === 'TEXTURE_PAINT' || (colorType === 'TEXTURE' && paintTexture(mesh))) return paint.TEXTURE_PAINT;
    if ((mode === 'VERTEX_PAINT' || colorType === 'VERTEX') && mesh.isVerticesDataPresent?.('color')) return paint.VERTEX_PAINT;
    return null;
  };
  const accum = lit('__workbenchTransparentAccum', ACCUM_FRAGMENT, ['xray_alpha']);
  Object.assign(accum, { alphaMode: Constants.ALPHA_ONEONE_ONEONE, disableDepthWrite: true, depthFunction: Constants.ALWAYS, transparencyMode: Material.MATERIAL_ALPHABLEND });
  accum.setFloat('xray_alpha', XRAY_ALPHA);
  const wire = new ShaderMaterial('__workbenchWire', scene, { vertexSource: WIRE_VERTEX, fragmentSource: WIRE_FRAGMENT }, {
    attributes: ['position'], uniforms: ['world', 'viewProjection', 'wireColor'],
  });
  // X-ray: every edge shows.
  Object.assign(wire, { backFaceCulling: false, disableDepthWrite: true, depthFunction: Constants.ALWAYS });
  wire.onBindObservable.add((mesh) => {
    const c = wireColor(mesh.metadata.wireOwner);
    wire.getEffect().setFloat4('wireColor', c[0], c[1], c[2], c[3] ?? 1);
  });
  // An object displayed as wire in a view with surfaces: its edges hidden behind them, as Blender's wire overlay.
  const wireBehind = Object.assign(wire.clone('__workbenchWireBehind'), { depthFunction: Constants.LEQUAL });
  wireBehind.onBindObservable.add((mesh) => {
    const c = wireColor(mesh.metadata.wireOwner);
    wireBehind.getEffect().setFloat4('wireColor', c[0], c[1], c[2], c[3] ?? 1);
  });
  const hidden = new ShaderMaterial('__workbenchHidden', scene, { vertexSource: HIDDEN_VERTEX, fragmentSource: HIDDEN_FRAGMENT }, { attributes: ['position'] });
  const materials = { solid, xray: hidden, wire: hidden };
  // Curves' Solid and X-ray materials, by their Hair shape; curves Workbench does not draw (their viewport display is
  // not Path) and Wireframe draw none.
  const curvesMaterials = new Map();
  const curvesMaterial = (mesh, type) => {
    const { faces, viewport } = mesh.metadata.curves, key = type + faces;
    if (!viewport || type === 'wire') return hidden;
    if (!curvesMaterials.has(key)) {
      const material = type === 'solid' ? lit('__workbenchCurves' + faces, FRAGMENT, [], mesh) : lit('__workbenchCurvesAccum' + faces, ACCUM_FRAGMENT, ['xray_alpha'], mesh);
      if (type !== 'solid') {
        Object.assign(material, { alphaMode: Constants.ALPHA_ONEONE_ONEONE, disableDepthWrite: true, depthFunction: Constants.ALWAYS, transparencyMode: Material.MATERIAL_ALPHABLEND });
        material.setFloat('xray_alpha', XRAY_ALPHA);
      }
      curvesMaterials.set(key, material);
    }
    return curvesMaterials.get(key);
  };
  const materialOf = (mesh, type, colorType, outlined) => (mesh.metadata?.curves ? curvesMaterial(mesh, type === 'xray' ? 'accum' : type)
    : (type === 'solid' && paintMaterial(mesh, colorType)) || (type === 'solid' && outlined ? solidId : materials[type]));
  // Overlays (grid, extras, Edit Mode) and line meshes draw themselves; curves draw as Workbench's hair; the view's own
  // meshes (named __) draw only when Workbench shades them (instances of objects and meshes, main-view.js drawInstances).
  const shadedMesh = (mesh) => (mesh.metadata?.curves ? !mesh.metadata.overlay : (!mesh.name.startsWith('__') || mesh.metadata?.workbench) && !mesh.metadata?.overlay && !(mesh instanceof LinesMesh) && mesh.getTotalVertices() > 0);
  const assign = (mesh, camera) => mesh.setMaterialForRenderPass(camera.renderPassId, materialOf(mesh, shaded.get(camera), colorTypes.get(camera), outlines.has(camera)));
  // Each view's Outline (View3DShading.show_object_outline color), Cavity and Shadow (their settings), and the pass its
  // targets are the input of (view-targets.js draws a view into its targets for its first post-process); such views draw
  // object ids and normals too.
  const outlines = new Map();
  const outline = (camera, effects) => {
    const known = outlines.get(camera);
    if (!effects) {
      if (!known) return;
      setViewTargets(camera, []);
      camera.detachPostProcess(known.pass);
      known.pass.dispose();
      outlines.delete(camera);
      return;
    }
    if (known) { Object.assign(known, effects); return; }
    const pass = new PassPostProcess('__workbenchOutlinePass', 1, null, Constants.TEXTURE_NEAREST_SAMPLINGMODE, scene.getEngine());
    camera.attachPostProcess(pass, 0);
    setViewTargets(camera, [OBJECT_ID_TEXTURE_TYPE, WORKBENCH_NORMAL_TEXTURE_TYPE]);
    outlines.set(camera, { ...effects, pass });
  };
  const added = scene.onNewMeshAddedObservable.add((mesh) => {
    // Builders add vertices after construction; decide once the mesh is set up.
    scene.onBeforeRenderObservable.addOnce(() => { if (shadedMesh(mesh)) for (const camera of shaded.keys()) assign(mesh, camera); });
  });
  // Each shaded object's edges, shown only while a Wireframe view renders, and those of an object displayed as wire
  // (Display As > Wire) while its surface is hidden; rebuilt when its geometry is replaced.
  const wires = new Map(); // mesh -> lines mesh
  const displayedAsWire = new Set();
  const edges = (mesh) => {
    let lines = wires.get(mesh);
    const positions = mesh.getVertexBuffer('position');
    if (lines && !lines.isDisposed() && lines.metadata.positions === positions) return instancedAs(mesh, lines);
    lines?.dispose();
    lines = new Mesh('__wire ' + mesh.name, scene);
    // A view of the object's position buffer, which it keeps owning.
    lines.setVerticesBuffer(new VertexBuffer(scene.getEngine(), positions.getWrapperBuffer(), VertexBuffer.PositionKind, {
      stride: positions.byteStride, offset: positions.byteOffset, size: positions.getSize(), type: positions.type, useBytes: true,
    }), false);
    lines.setIndices(mesh_batch_cache_wire_indices(mesh), mesh.getTotalVertices());
    Object.assign(lines, { parent: mesh, material: wire, isPickable: false, alwaysSelectAsActiveMesh: true, doNotSerialize: true });
    lines.overrideRenderingFillMode = Material.LineListDrawMode;
    lines.metadata = { overlay: true, wireOwner: mesh, positions, instances: null };
    wires.set(mesh, lines);
    return instancedAs(mesh, lines);
  };
  // An instance carrier's edges at each of its instances, thin instances on its matrices (overlay-outline.js does so too).
  const instancedAs = (mesh, lines) => {
    const instances = mesh.thinInstanceCount ? mesh._thinInstanceDataStorage.matrixData : null;
    if (instances !== lines.metadata.instances) lines.thinInstanceSetBuffer('matrix', instances, 16, false);
    else if (instances) lines.thinInstanceBufferUpdated('matrix');
    if (instances) lines.thinInstanceCount = mesh.thinInstanceCount;
    lines.metadata.instances = instances;
    return lines;
  };
  const showWires = scene.onBeforeCameraRenderObservable.add((camera) => {
    const show = shaded.get(camera) === 'wire';
    if (show) for (const mesh of scene.meshes) if (shadedMesh(mesh) && !mesh.metadata?.curves && !wires.has(mesh)) edges(mesh);
    for (const mesh of displayedAsWire) if (mesh.isDisposed()) displayedAsWire.delete(mesh); else if (!wires.has(mesh)) edges(mesh);
    for (const [mesh, lines] of wires) {
      if (mesh.isDisposed()) { lines.dispose(); wires.delete(mesh); continue; }
      const asWire = displayedAsWire.has(mesh) && mesh.isEnabled() && !mesh.isVisible && !meshHidden(mesh);
      edges(mesh).isVisible = (show && mesh.isVisible) || asWire;
      lines.material = asWire && !show ? wireBehind : wire;
    }
  });
  // X-ray: a view's surfaces accumulate into the transparent targets before it renders (TransparentPass), and the
  // resolve draws them over its background before anything else.
  const engine = scene.getEngine(), pass = createFullscreenPass(engine);
  const transparent = new MultiRenderTarget('__workbenchTransparent', pass.size, 2, scene, {
    generateMipMaps: false, generateDepthBuffer: false, types: [Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTURETYPE_HALF_FLOAT],
    samplingModes: [Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURE_NEAREST_SAMPLINGMODE],
  });
  Object.assign(transparent, { clearColor: new Color4(0, 0, 0, 0), renderParticles: false, renderSprites: false });
  transparent.renderListPredicate = (mesh) => {
    if (!shadedMesh(mesh)) return false;
    const material = mesh.metadata?.curves ? curvesMaterial(mesh, 'accum') : accum;
    if (mesh.getMaterialForRenderPass(transparent.renderPassId) !== material) transparent.setMaterialForRendering(mesh, material);
    return true;
  };
  const fitted = transparent.onBeforeBindObservable.add(() => pass.fit([transparent]));
  const resolve = pass.effect('workbenchTransparentResolve', RESOLVE_FRAGMENT, [], ['transparent_accum', 'transparent_revealage']);
  // Outline: after the scene's objects (rendering group 0) and before the overlays drawn after them (the selection
  // outline), as Workbench draws it before the overlay engine; the ids copied first, then the outline over the color.
  const outlineIds = new RenderTargetTexture('__workbenchOutlineIds', pass.size, scene, {
    generateMipMaps: false, generateDepthBuffer: false, type: Constants.TEXTURETYPE_FLOAT, format: Constants.TEXTUREFORMAT_R, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
  });
  const copyIds = pass.effect('workbenchOutlineIds', COPY_FRAGMENT, [], ['source']);
  const outlinePass = pass.effect('workbenchOutline', OUTLINE_FRAGMENT, ['viewportSizeInv', 'uiScale', 'outlineColor'], ['objectIds']);
  const cavityPass = createCavityPass(scene, pass), shadowPass = createShadowPass(scene), onEffectsReady = new Observable();
  // The meshes a view shades in Solid that cast shadows: those of objects, visible to it.
  const casters = (camera) => scene.meshes.filter((mesh) => shadedMesh(mesh) && !mesh.metadata?.curves && mesh.isEnabled() && mesh.isVisible
    && (mesh.layerMask & camera.layerMask) && mesh.getIndices()?.length);
  const outlined = scene.onAfterRenderingGroupObservable.add(({ renderingGroupId, camera }) => {
    const effects = outlines.get(camera), targets = effects && viewTargets(camera);
    if (renderingGroupId !== 0 || !targets || engine._currentRenderTarget !== targets.renderTarget) return;
    // The pass at the canvas's size, the Outline's target with it. Cavity first, as workbench_composite.bsl.hh applies
    // it before the outline pass.
    pass.fit([outlineIds]);
    // Samples drawn while a pass compiles lack it: the view starts its samples again once all its passes draw.
    const ready = (!effects.shadow || shadowPass.ready()) && (!(effects.cavity || effects.shadow) || cavityPass.ready())
      && (!effects.color || (copyIds.effect.isReady() && outlinePass.effect.isReady()));
    if (!ready) effects.waiting = true;
    else if (effects.waiting) { effects.waiting = false; onEffectsReady.notifyObservers(camera); }
    const shadow = effects.shadow && shadowPass.ready() ? effects.shadow : null;
    if (shadow) shadowPass.draw(camera, casters(camera), shadow.direction);
    if ((effects.cavity || shadow) && cavityPass.ready()) cavityPass.draw(camera, targets, { cavity: effects.cavity, shadow });
    const color = effects.color;
    if (!color || !copyIds.effect.isReady() || !outlinePass.effect.isReady()) return;
    engine.bindFramebuffer(outlineIds.renderTarget);
    pass.draw(copyIds, camera, (effect) => effect.setTexture('source', targets.texture(OBJECT_ID_TEXTURE_TYPE)));
    engine.unBindFramebuffer(outlineIds.renderTarget);
    engine.bindFramebuffer(targets.renderTarget);
    targets.bindColor();
    engine.setAlphaMode(Constants.ALPHA_PREMULTIPLIED);
    pass.draw(outlinePass, camera, (effect) => {
      effect.setTexture('objectIds', outlineIds);
      effect.setFloat2('viewportSizeInv', 1 / pass.size.width, 1 / pass.size.height);
      effect.setFloat('uiScale', Math.max(1, Math.round(globalThis.devicePixelRatio || 1)));
      effect.setFloat4('outlineColor', color[0], color[1], color[2], 1);
    });
    engine.setAlphaMode(Constants.ALPHA_DISABLE);
    scene.resetCachedMaterial();
  }, undefined, true);
  const resolved = scene.onBeforeRenderingGroupObservable.add(({ renderingGroupId, camera }) => {
    if (renderingGroupId !== 0 || shaded.get(camera) !== 'xray' || engine.currentRenderPassId !== camera.renderPassId || !resolve.effect.isReady()) return;
    engine.setAlphaMode(Constants.ALPHA_COMBINE);
    pass.draw(resolve, camera, (effect) => {
      effect.setTexture('transparent_accum', transparent.textures[0]);
      effect.setTexture('transparent_revealage', transparent.textures[1]);
    });
    engine.setAlphaMode(Constants.ALPHA_DISABLE);
    scene.resetCachedMaterial();
  });
  return {
    // A mesh's Workbench materials again, after its mode or color data changed.
    refresh(mesh) { if (mesh.getTotalVertices && shadedMesh(mesh)) for (const camera of shaded.keys()) assign(mesh, camera); },
    // Display As > Wire for `mesh`: its edges drawn in every shading while its surface is hidden (main-view.js).
    displayAsWire(mesh, on) { if (on) displayedAsWire.add(mesh); else displayedAsWire.delete(mesh); },
    // `camera`'s Solid lighting as workbenchWorld (bmesh-wasm.js) gives it, with World Space Lighting (`worldSpace`,
    // `rotateZ`), and its MatCap's images ({ name, diffuse, specular } as studioLights.image gives them) where it shows
    // one; null for Blender's default.
    setLighting(camera, value, matcap = null) {
      const old = lightings.get(camera);
      const kept = old?.matcap && old.matcap.name === matcap?.name ? old.matcap : null;
      if (old?.matcap && !kept) { old.matcap.diffuse.dispose(); old.matcap.specular?.dispose(); }
      if (!value) { lightings.delete(camera); return; }
      lightings.set(camera, { ...value, matcap: kept ?? (matcap?.diffuse ? { name: matcap.name, diffuse: matcapTexture(matcap.diffuse), specular: matcap.specular && matcapTexture(matcap.specular) } : null) });
    },
    // What `camera` renders: 'solid', 'xray', 'wire', or undefined for the scene's materials.
    shading: (camera) => shaded.get(camera),
    // A view's Outline, Cavity and Shadow drawing after they compiled: its samples start again.
    onEffectsReady,
    // Solid ('solid'), Solid with X-ray ('xray'), Wireframe ('wire') or the scene's materials (null) for what `camera`
    // renders, with Solid's color type (View3DShading.color_type), its Single color and Backface Culling. Not per frame.
    setShading(camera, type, colorType = 'MATERIAL', { singleColor = null, backfaceCulling = false, outlineColor = null, cavity = null, shadow = null } = {}) {
      if (singleColor) singleColors.set(camera, singleColor); else singleColors.delete(camera);
      if (backfaceCulling) culled.add(camera); else culled.delete(camera);
      const outlined = type === 'solid' && !!(outlineColor || cavity || shadow);
      const reassign = outlined !== outlines.has(camera);
      outline(camera, outlined ? { color: outlineColor, cavity, shadow } : null);
      if (!reassign && (shaded.get(camera) ?? null) === type && colorTypes.get(camera) === colorType) return;
      if (type) shaded.set(camera, type); else shaded.delete(camera);
      colorTypes.set(camera, colorType);
      const assignAll = (withIds) => { for (const mesh of scene.meshes) if (shadedMesh(mesh)) mesh.setMaterialForRenderPass(camera.renderPassId, type ? materialOf(mesh, type, colorType, withIds) : undefined); };
      // Turning Outline on, the material that writes ids compiles first, the plain one drawing meanwhile: a view that
      // adds up samples (its film) never takes a frame without its objects.
      assignAll(outlined && !reassign);
      if (outlined && reassign) {
        Promise.all(scene.meshes.filter(shadedMesh).map((mesh) => solidId.forceCompilationAsync(mesh)))
          .then(() => { if (outlines.has(camera) && shaded.get(camera) === 'solid') assignAll(true); });
      }
      const targets = camera.customRenderTargets, index = targets.indexOf(transparent);
      if (type === 'xray' && index < 0) targets.push(transparent);
      else if (type !== 'xray' && index >= 0) targets.splice(index, 1);
    },
    dispose() {
      scene.onNewMeshAddedObservable.remove(added);
      scene.onBeforeCameraRenderObservable.remove(showWires);
      scene.onBeforeCameraRenderObservable.remove(lightViews);
      for (const camera of [...lightings.keys()]) this.setLighting(camera, null);
      black?.dispose();
      scene.onBeforeRenderingGroupObservable.remove(resolved);
      scene.onAfterRenderingGroupObservable.remove(outlined);
      cavityPass.dispose();
      shadowPass.dispose();
      onEffectsReady.clear();
      transparent.onBeforeBindObservable.remove(fitted);
      for (const lines of wires.values()) lines.dispose();
      for (const camera of [...shaded.keys()]) this.setShading(camera, null);
      for (const camera of [...outlines.keys()]) outline(camera, null);
      for (const resource of [hidden, solid, solidId, outlineIds, copyIds, outlinePass, accum, wire, transparent, resolve, pass, ...curvesMaterials.values()]) resource.dispose();
    },
  };
}
