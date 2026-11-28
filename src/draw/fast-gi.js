// EEVEE's Fast GI (Render > Raytracing > Fast GI Approximation), with EEVEE Parity: in its Ambient Occlusion method each
// pixel's visibility of the world by EEVEE's horizon scan (eevee_fast_gi.bsl.hh fast_gi::eval, as Blender's shader tool
// lowers it, gpu-library.js `draw`), over Babylon's geometry buffer, drawn before the camera's surfaces; in its Global
// Illumination method also the light the view drew last (fast-gi-setup.js) that reaches it, resolved at full resolution.
// A material occludes its environment's diffuse light by the visibility and adds that light, as EEVEE does to its
// probes' light, never to lights'. Babylon only: the settings come from a lookup, so an exported page loads it too.
import { Constants, EffectRenderer, EffectWrapper, GeometryBufferRenderer, Matrix, MaterialPluginBase, MultiRenderTarget, RawTexture, RenderTargetTexture } from '@babylonjs/core';
import { draw, glsl } from '../nodes/blender/gpu-library.js';
import { createHiZ } from './hiz.js';
import { createFastGISetup } from './fast-gi-setup.js';
import { setting } from '../io_scene_babylon/runtime/shader-host.js';
import { engineGLSL, glslShader, reachable, SHADER_TOOL_MACROS, withLibrary } from '../nodes/blender/glsl.js';

const FILES = ['draw_shader_shared.hh', 'eevee_ray_types_lib.bsl.hh', 'eevee_raytrace_shared.hh', 'eevee_sampling_lib.bsl.hh',
  'eevee_spherical_harmonics.bsl.hh', 'eevee_fast_gi.bsl.hh', 'eevee_filter.bsl.hh'];
// Its instances: the Ambient Occlusion method's visibility, the Global Illumination method's light (and visibility, in w).
const EVAL = { ao: 'eevee_fast_gi_evalTfloat', gi: 'eevee_fast_gi_evalTSphericalHarmonicL1Tfloat4' };
// What its create infos declare (the uniform data it reads through srt_access, its images ahead of it as WebGPU samples
// them in place), and bitCount, which GLSL ES 3.0 lacks (renamed: WebGPU's GLSL has it and rejects an overload).
const prelude = (gi) => `precision highp float;
precision highp int;
struct eevee_Uniform { int unused; };
struct bl_AOData { float lod_factor; };
struct bl_HiZData { vec2 uv_scale; };
struct bl_UniformData { bl_AOData ao; bl_HiZData hiz; };
struct bl_RayTraceData { vec2 fast_gi_uv_scale; float fast_gi_lod_bias; float backface_hit_scale; };
bl_UniformData uniform_buf;
bl_RayTraceData raytrace_buf;
uniform sampler2D depthSampler;
uniform sampler2D normalSampler;
${gi ? 'uniform sampler2D radianceSampler;\nuniform sampler2D screenNormalSampler;\n' : ''}int bl_bitCount(uint v) { v = v - ((v >> 1u) & 0x55555555u); v = (v & 0x33333333u) + ((v >> 2u) & 0x33333333u); return int((((v + (v >> 4u)) & 0x0F0F0F0Fu) * 0x01010101u) >> 24u); }
ivec4 bl_bitCount(uvec4 v) { return ivec4(bl_bitCount(v.x), bl_bitCount(v.y), bl_bitCount(v.z), bl_bitCount(v.w)); }
#define bitCount bl_bitCount`;
// The normal of a pixel of Babylon's geometry buffer, in Blender's view axes (z toward the eye).
const VIEW_NORMAL = `uniform mat4 winmat;
uniform mat4 wininv;
uniform float normalsUnsigned;
vec3 bl_view_normal(ivec2 texel) {
  vec3 n = texelFetch(normalSampler, min(texel, textureSize(normalSampler, 0) - 1), 0).xyz;
  n = normalize(normalsUnsigned > 0.5 ? n * 2.0 - 1.0 : n);
  return vec3(n.xy, -n.z);
}`;
// blender-port: eevee_ambient_occlusion.cc (AmbientOcclusion::render_pass's shader, eevee_ambient_occlusion_pass) and
// eevee_fast_gi.bsl.hh scan as a fragment pass over Babylon's geometry buffer. The Ambient Occlusion method writes its
// visibility in w (no light); the Global Illumination method its light and visibility, as the 4 bands of EEVEE's SH.
const MAIN = `${VIEW_NORMAL}
#ifdef GLOBAL_ILLUMINATION
layout(location = 0) out vec4 glFragData[4];
#endif
uniform vec4 thickness;
uniform vec2 pixelSize;
uniform vec4 scan;
uniform float noiseOffset;
uniform vec2 hizScale;
varying vec2 vUV;
float bl_noise(vec2 pixel, float offset) { return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715))) + offset); }
void main() {
  uniform_buf.ao.lod_factor = scan.z;
  uniform_buf.hiz.uv_scale = hizScale;
  raytrace_buf.fast_gi_uv_scale = vec2(1.0);
  raytrace_buf.fast_gi_lod_bias = 0.0;
  raytrace_buf.backface_hit_scale = 0.0;
  float depth = textureLod(depthSampler, vUV * hizScale, 0.0).r;
#ifdef GLOBAL_ILLUMINATION
  if (depth >= 1.0) { gl_FragData[0] = vec4(0.0); gl_FragData[1] = vec4(0.0); gl_FragData[2] = vec4(0.0); gl_FragData[3] = vec4(0.0); return; }
#else
  if (depth >= 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
#endif
  ViewMatrices view = ViewMatrices(mat4(1.0), mat4(1.0), winmat, wininv);
  vec3 vP = _point_screen_to_view(view, vec3(vUV, depth));
  vec3 vN = bl_view_normal(ivec2(vUV * vec2(textureSize(normalSampler, 0))));
  vec2 pixel = gl_FragCoord.xy;
  vec4 noise = vec4(bl_noise(pixel, noiseOffset), bl_noise(pixel + 17.0, noiseOffset * 1.618), bl_noise(pixel + 41.0, noiseOffset * 2.414), bl_noise(pixel + 73.0, noiseOffset * 3.302));
  ScreenThicknessParameters thickness_params = ScreenThicknessParameters(thickness.x, thickness.y, thickness.z, thickness.w);
#ifdef GLOBAL_ILLUMINATION
  SphericalHarmonicL1Tfloat4 sh = ${EVAL.gi}(eevee_Uniform(0), view, thickness_params, depthSampler, radianceSampler, screenNormalSampler,
    vP, vN, noise, pixelSize, scan.x, scan.y, int(scan.w), STEP_COUNT, false, false);
  gl_FragData[0] = sh.L0.M0;
  gl_FragData[1] = sh.L1.Mn1;
  gl_FragData[2] = sh.L1.M0;
  gl_FragData[3] = sh.L1.Mp1;
#else
  float visibility = ${EVAL.ao}(eevee_Uniform(0), view, thickness_params, depthSampler, depthSampler, depthSampler, vP, vN, noise,
    pixelSize, scan.x, scan.y, int(scan.w), STEP_COUNT, false, true);
  gl_FragColor = vec4(0.0, 0.0, 0.0, clamp(visibility, 0.0, 1.0));
#endif
}`;
// blender-port: eevee_fast_gi.bsl.hh resolve and SampleInput::sample_weight_get: at full resolution, the scan's light
// of the 4 texels around, each weighted bilinearly and by how near its point lies to the pixel's plane and how alike
// their normals are, evaluated for the pixel's normal. In view space, where EEVEE's is in world space: the same weights.
const RESOLVE = `${VIEW_NORMAL}
uniform sampler2D sh0Sampler;
uniform sampler2D sh1Sampler;
uniform sampler2D sh2Sampler;
uniform sampler2D sh3Sampler;
uniform float resolutionScale;
varying vec2 vUV;
SphericalHarmonicL1Tfloat4 bl_load_sh(ivec2 texel) {
  SphericalHarmonicL1Tfloat4 sh = SphericalHarmonicL1Tfloat4_ctor_();
  sh.L0.M0 = texelFetch(sh0Sampler, texel, 0);
  sh.L1.Mn1 = texelFetch(sh1Sampler, texel, 0);
  sh.L1.M0 = texelFetch(sh2Sampler, texel, 0);
  sh.L1.Mp1 = texelFetch(sh3Sampler, texel, 0);
  return sh;
}
float bl_sample_weight(ViewMatrices view, vec3 center_N, vec3 center_P, ivec2 texel) {
  ivec2 size = textureSize(depthSampler, 0);
  ivec2 full = min(texel * int(resolutionScale), size - 1);
  float depth = texelFetch(depthSampler, full, 0).r;
  if (depth >= 1.0 || any(greaterThanEqual(texel, textureSize(sh0Sampler, 0)))) return 0.0;
  vec3 P = _point_screen_to_view(view, vec3((vec2(full) + 0.5) / vec2(size), depth));
  return max(1e-4, filters_planar_weight(center_N, center_P, P, 10000.0) * filters_angle_weight(center_N, bl_view_normal(full)));
}
void main() {
  ivec2 size = textureSize(depthSampler, 0);
  ivec2 full = min(ivec2(vUV * vec2(size)), size - 1);
  float depth = texelFetch(depthSampler, full, 0).r;
  if (depth >= 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
  ViewMatrices view = ViewMatrices(mat4(1.0), mat4(1.0), winmat, wininv);
  vec3 center_N = bl_view_normal(full);
  vec3 center_P = _point_screen_to_view(view, vec3((vec2(full) + 0.5) / vec2(size), depth));
  int scale = int(resolutionScale);
  ivec2 texel = full / scale;
  vec2 interp = vec2(full - texel * scale) / float(scale);
  vec4 interp4 = vec4(interp, 1.0 - interp);
  vec4 weights = interp4.zxzx * interp4.wwyy * vec4(bl_sample_weight(view, center_N, center_P, texel), bl_sample_weight(view, center_N, center_P, texel + ivec2(1, 0)),
    bl_sample_weight(view, center_N, center_P, texel + ivec2(0, 1)), bl_sample_weight(view, center_N, center_P, texel + ivec2(1, 1)));
  weights /= max(1e-8, dot(weights, vec4(1.0)));
  SphericalHarmonicL1Tfloat4 sh = SphericalHarmonicL1Tfloat4_ctor_();
  ivec2 offsets[4] = ivec2[4](ivec2(0, 0), ivec2(1, 0), ivec2(0, 1), ivec2(1, 1));
  for (int i = 0; i < 4; i++) {
    if (weights[i] <= 0.0) continue;
    SphericalHarmonicL1Tfloat4 s = bl_load_sh(texel + offsets[i]);
    sh.L0.M0 += s.L0.M0 * weights[i];
    sh.L1.Mn1 += s.L1.Mn1 * weights[i];
    sh.L1.M0 += s.L1.M0 * weights[i];
    sh.L1.Mp1 += s.L1.Mp1 * weights[i];
  }
  // The visibility of distant light, as EEVEE approximates it from evaluate_lambert: its w over 3.
  vec4 radiance = _evaluate_lambert(sh, center_N);
  gl_FragColor = vec4(radiance.rgb, clamp(radiance.w / 3.0, 0.0, 1.0));
}`;
// The constants and macros of Blender's that its code uses, first, as their includes would put them.
const LIBRARIES = ['gpu_shader_math_constants_lib.glsl', 'gpu_shader_utildefines_lib.glsl'];
const libraries = new Map();
const scanCode = (roots) => {
  const key = roots.join();
  if (!libraries.has(key)) libraries.set(key, withLibrary(reachable(glslShader([...LIBRARIES.map((file) => glsl[file]), ...FILES.map((file) => draw[file])].join('\n'),
    'fragment', { ...SHADER_TOOL_MACROS, CREATE_INFO_eevee_Uniform: '1', BLI_STATIC_ASSERT_ALIGN: [['a', 'b'], ''] }), roots)));
  return libraries.get(key);
};
const GI_ROOTS = [EVAL.gi, '_evaluate_lambert', 'filters_planar_weight', 'filters_angle_weight'];

// The scan pass's fragment shader, GLSL ES, at a step count, for the Ambient Occlusion method or (`gi`) the Global
// Illumination one.
export const scanShader = (stepCount, gi = false) => `${gi ? '#extension GL_EXT_draw_buffers : require\n#define GLOBAL_ILLUMINATION\n' : ''}${prelude(gi)}
#define STEP_COUNT ${stepCount}
${scanCode(gi ? GI_ROOTS : [EVAL.ao])}
${MAIN}`;
// The Global Illumination method's resolve pass's fragment shader.
export const resolveShader = () => `${prelude(false)}\n${scanCode(GI_ROOTS)}\n${RESOLVE}`;

// Blender's view axes from Babylon's (z away from the eye): its projection, as clip space a WebGPU depth range [0, 1] maps
// to OpenGL's [-1, 1], which Blender's screen depth (gl_FragCoord.z, as the geometry buffer writes it) assumes.
const FLIP_Z = Matrix.Scaling(1, 1, -1), HALF_Z = Matrix.FromValues(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0, 0, -1, 1);
function blenderWinmat(camera) {
  const winmat = FLIP_Z.multiply(camera.getProjectionMatrix());
  return camera.getScene().getEngine().isNDCHalfZRange ? winmat.multiply(HALF_Z) : winmat;
}

// blender-port: eevee_raytrace.cc RayTraceModule::thickness_parameters_setup and ScreenThicknessParameters::build
// (eevee_raytrace_shared.hh): the fast GI's minimum thickness of a pixel, at its step count, from the projection.
export function thicknessParameters(winmat, width, height, stepCount, thicknessNear) {
  const m = winmat.m, perspective = m[15] === 0;
  // projmat_dimensions: the near plane's extent (perspective) or the view's (orthographic).
  const near = perspective ? m[14] / (m[10] - 1) : (m[14] + 1) / m[10];
  const [left, right, bottom, top] = perspective
    ? [near * (m[8] - 1) / m[0], near * (m[8] + 1) / m[0], near * (m[9] - 1) / m[5], near * (m[9] + 1) / m[5]]
    : [(-1 - m[12]) / m[0], (1 - m[12]) / m[0], (-1 - m[13]) / m[5], (1 - m[13]) / m[5]];
  const farRadius = Math.hypot(Math.abs(left - right) / width, Math.abs(bottom - top) / height);
  const unit = (perspective ? farRadius / near : farRadius) * 4 * Math.sqrt(64 / stepCount);
  return perspective ? [m[14] * 0.5, 0, unit, -thicknessNear] : [0, -(unit + thicknessNear) * m[10] * 0.5, 0, 1];
}

/**
 * A camera's Fast GI: `settings()` gives EEVEE's (Scene > EEVEE: method, distance, quality, bias, thicknessNear,
 * stepCount, rayCount, resolution) or null for none, `sample()` the film's sample (each draws its own noise) and
 * `history()` the film's samples (render/film.js), the light its Global Illumination method gathers. None where the
 * engine has no geometry buffer (a NullEngine, in Node).
 */
export function createFastGI(camera, settings, sample = () => 0, history = () => null) {
  const scene = camera.getScene(), engine = scene.getEngine(), geometry = scene.enableGeometryBufferRenderer();
  if (!geometry) return null;
  geometry.enableScreenspaceDepth = true;
  const renderer = new EffectRenderer(engine), wrappers = new Map(), hiz = createHiZ(scene), setup = createFastGISetup(scene);
  const SCAN_UNIFORMS = ['winmat', 'wininv', 'thickness', 'pixelSize', 'scan', 'noiseOffset', 'normalsUnsigned', 'hizScale'];
  const effect = (key, make) => {
    if (!wrappers.has(key)) wrappers.set(key, make());
    return wrappers.get(key);
  };
  const scanEffect = (stepCount, gi) => effect(`scan ${stepCount} ${gi}`, () => new EffectWrapper({ engine, name: 'fastGI', useShaderStore: false,
    fragmentShader: engineGLSL(engine, scanShader(stepCount, gi)), uniforms: SCAN_UNIFORMS,
    samplers: ['depthSampler', 'normalSampler', ...(gi ? ['radianceSampler', 'screenNormalSampler'] : [])] }));
  const resolveEffect = () => effect('resolve', () => new EffectWrapper({ engine, name: 'fastGIResolve', useShaderStore: false,
    fragmentShader: engineGLSL(engine, resolveShader()), uniforms: ['winmat', 'wininv', 'normalsUnsigned', 'resolutionScale'],
    samplers: ['depthSampler', 'normalSampler', 'sh0Sampler', 'sh1Sampler', 'sh2Sampler', 'sh3Sampler'] }));
  // Its targets: the scan's (the Ambient Occlusion method's visibility; the Global Illumination method's 4 SH bands) and
  // the resolve's (the Global Illumination method's light and visibility at full resolution).
  const targets = {};
  const sized = (name, width, height, make) => {
    const size = targets[name]?.getSize();
    if (!size || size.width !== width || size.height !== height) { targets[name]?.dispose(); targets[name] = make(); }
    return targets[name];
  };
  const OPTIONS = { generateMipMaps: false, type: Constants.TEXTURETYPE_HALF_FLOAT, generateDepthBuffer: false };
  const NEAREST = Constants.TEXTURE_NEAREST_SAMPLINGMODE, HALF = Constants.TEXTURETYPE_HALF_FLOAT;
  // `drawn`: what surfaces read once this frame's passes drew it; until then they read no occlusion.
  let drawn = null;
  const draw = () => {
    drawn = null;
    const values = scene.activeCamera === camera ? settings() : null;
    if (!values) return;
    const gi = values.method === 'GLOBAL_ILLUMINATION';
    // The view's pixels (its region of the canvas), as EEVEE's extent: the geometry buffer spans its frustum whole.
    const view = viewSize(camera), width = Math.max(1, Math.ceil(view.width / values.resolution)), height = Math.max(1, Math.ceil(view.height / values.resolution));
    const scan = scanEffect(values.stepCount, gi);
    if (!scan.isReady() || (gi && !resolveEffect().isReady())) return;
    const buffer = scene.geometryBufferRenderer, gbuffer = buffer?.getGBuffer(), winmat = blenderWinmat(camera);
    if (!gbuffer) return;
    // blender-port: eevee_ambient_occlusion.cc AmbientOcclusion::init and ::sync: the search distance (twice the
    // camera's bounding radius where it is 0), the scan's level of detail factor and angle bias.
    const distance = values.distance > 0 ? values.distance : 2 * cameraBoundRadius(camera);
    // Its depth as EEVEE's scan reads it: the HiZ of the geometry buffer's screen depth (draw/hiz.js), else that depth.
    const depth = gbuffer.textures[buffer.getTextureIndex(GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE)];
    const hizBuilt = hiz.update(depth.getInternalTexture(), depth.getSize().width, depth.getSize().height);
    const normals = gbuffer.textures[buffer.getTextureIndex(GeometryBufferRenderer.NORMAL_TEXTURE_TYPE)];
    if (gi && !setup.update(camera, { depth, normals, normalsUnsigned: buffer.normalsAreUnsigned, history: history(),
      clampIndirect: setting(scene, 'eevee.clamp_surface_indirect') ?? 0, width, height })) return;
    const bindView = (e) => {
      e.setTexture('normalSampler', normals);
      e.setMatrix('winmat', winmat);
      e.setMatrix('wininv', winmat.clone().invert());
      e.setFloat('normalsUnsigned', buffer.normalsAreUnsigned ? 1 : 0);
    };
    scan.onApplyObservable.addOnce(() => {
      const e = scan.effect;
      bindView(e);
      e._bindTexture('depthSampler', hizBuilt ? hiz.texture : depth.getInternalTexture());
      e.setFloat4('thickness', ...thicknessParameters(winmat, view.width, view.height, values.stepCount, values.thicknessNear));
      e.setFloat2('pixelSize', 2 / view.width, 2 / view.height);
      e.setFloat4('scan', distance, 1 / Math.max(1e-8, 1 - values.bias), (1 - values.quality) * 0.2, values.rayCount);
      e.setFloat('noiseOffset', (sample() ?? 0) * 0.618034);
      e.setFloat2('hizScale', ...(hizBuilt ? hiz.uvScale : [1, 1]));
      if (gi) {
        e.setTexture('radianceSampler', setup.radiance);
        e.setTexture('screenNormalSampler', setup.normal);
      }
    });
    if (!gi) {
      renderer.render(scan, sized('ao', width, height, () => new RenderTargetTexture('fastGI', { width, height }, scene, OPTIONS)));
      drawn = targets.ao;
      return;
    }
    const bands = sized('bands', width, height, () => new MultiRenderTarget('fastGIBands', { width, height }, 4, scene,
      { ...OPTIONS, types: [HALF, HALF, HALF, HALF], samplingModes: [NEAREST, NEAREST, NEAREST, NEAREST] }));
    renderer.render(scan, bands);
    const resolve = resolveEffect();
    resolve.onApplyObservable.addOnce(() => {
      const e = resolve.effect;
      bindView(e);
      e.setTexture('depthSampler', depth);
      e.setFloat('resolutionScale', values.resolution);
      bands.textures.forEach((texture, i) => e.setTexture(`sh${i}Sampler`, texture));
    });
    renderer.render(resolve, sized('light', view.width, view.height, () => new RenderTargetTexture('fastGILight', { width: view.width, height: view.height }, scene,
      { ...OPTIONS, samplingMode: NEAREST })));
    drawn = targets.light;
  };
  // After the camera's render targets (the geometry buffer among them), before its surfaces.
  const observer = scene.onAfterRenderTargetsRenderObservable.add(draw);
  fastGITargets.set(camera, () => drawn);
  // Its surfaces read it: their shaders made again.
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
  return {
    get texture() { return drawn; },
    dispose() {
      scene.onAfterRenderTargetsRenderObservable.remove(observer);
      fastGITargets.delete(camera);
      scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
      Object.values(targets).forEach((t) => t.dispose());
      wrappers.forEach((w) => w.dispose());
      renderer.dispose();
      hiz.dispose();
      setup.dispose();
    },
  };
}

// blender-port: eevee_camera.cc Camera::bound_radius: the radius of the sphere around the view's frustum.
function cameraBoundRadius(camera) {
  const inverse = camera.getTransformationMatrix().clone().invert(), corners = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [camera.getScene().getEngine().isNDCHalfZRange ? 0 : -1, 1]) corners.push(Vector3TransformCoordinates(inverse, x, y, z));
  const center = corners.reduce((sum, c) => sum.map((v, i) => v + c[i] / corners.length), [0, 0, 0]);
  return Math.max(...corners.map((c) => Math.hypot(c[0] - center[0], c[1] - center[1], c[2] - center[2])));
}
const Vector3TransformCoordinates = (m, x, y, z) => {
  const e = m.m, w = x * e[3] + y * e[7] + z * e[11] + e[15];
  return [(x * e[0] + y * e[4] + z * e[8] + e[12]) / w, (x * e[1] + y * e[5] + z * e[9] + e[13]) / w, (x * e[2] + y * e[6] + z * e[10] + e[14]) / w];
};

// The cameras whose surfaces read a Fast GI, to their light textures: rgb the light it adds, a the visibility of the
// environment's (a camera without one reads none).
const fastGITargets = new WeakMap();
const viewSize = (camera) => { const engine = camera.getScene().getEngine(); return camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()); };
const NAME = 'BlenderFastGI', DEFINE = 'BL_FAST_GI', SAMPLER = 'bl_fast_gi', VIEWPORT = 'bl_fast_gi_viewport';
const LIGHT = `texture2D(${SAMPLER},(gl_FragCoord.xy-${VIEWPORT}.xy)/${VIEWPORT}.zw)`;
let unoccluded = null;
const fastGIOn = (scene) => scene.cameras.some((camera) => fastGITargets.has(camera));
// The active camera's light (none, and all visible, where none is drawn) and its view's region of the canvas, which it spans whole
// (as the geometry buffer does).
function fastGIInputs(scene) {
  const texture = fastGITargets.get(scene.activeCamera)?.() ?? (unoccluded ??= RawTexture.CreateRGBATexture(new Uint8Array([0, 0, 0, 255]), 1, 1, scene));
  const { x, y, width, height } = scene.activeCamera ? viewSize(scene.activeCamera) : { x: 0, y: 0, width: 1, height: 1 };
  return { texture, viewport: [x, y, width, height] };
}
// Babylon's PBR code (a PBR material's or a node material's PBR block) with the environment's diffuse light occluded
// and Fast GI's light added, as EEVEE's resolve does, before the albedo and the rest scale it: Babylon's ambient
// occlusion would darken the lights' diffuse too.
const IRRADIANCE = /vec3 finalIrradiance=reflectionOut\.environmentIrradiance;/;
const occluded = (line) => `${line}\n#ifdef ${DEFINE}\nfinalIrradiance=finalIrradiance*${LIGHT}.a+${LIGHT}.rgb;\n#endif\n`;
export const occludeIrradiance = (code) => code.replace(IRRADIANCE, occluded('$&'));

class BlenderFastGIPlugin extends MaterialPluginBase {
  constructor(material) {
    super(material, NAME, 320, { [DEFINE]: false }, true, false);
    Object.assign(this, { doNotSerialize: true, registerForExtraEvents: true });
    this._enable(true);
  }
  getClassName() { return `${NAME}Plugin`; }
  prepareDefines(defines, scene) { defines[DEFINE] = fastGIOn(scene); }
  getSamplers(samplers) { samplers.push(SAMPLER); }
  getUniforms(shaderLanguage = 0) { return shaderLanguage === 0 ? { ubo: [{ name: VIEWPORT, size: 4, type: 'vec4' }], fragment: `uniform vec4 ${VIEWPORT};` } : {}; }
  hardBindForSubMesh(uniformBuffer, scene) {
    if (this._material.shaderLanguage !== 0) return;
    const { texture, viewport } = fastGIInputs(scene);
    uniformBuffer.setTexture(SAMPLER, texture);
    uniformBuffer.updateFloat4(VIEWPORT, ...viewport);
  }
  getCustomCode(shaderType, shaderLanguage = 0) {
    if (shaderType !== 'fragment' || shaderLanguage !== 0) return null;
    return {
      CUSTOM_FRAGMENT_DEFINITIONS: `#ifdef ${DEFINE}\nuniform sampler2D ${SAMPLER};\n#endif\n`,
      [`!(${IRRADIANCE.source})`]: occluded('$1'),
    };
  }
}

/** A node material's PBR block's Fast GI (shader-nodes.js): its define, its sampler and viewport, and their binding. */
export const nodeFastGI = {
  define: DEFINE, sampler: SAMPLER, viewport: VIEWPORT,
  on: fastGIOn,
  bind(effect, scene) {
    const { texture, viewport } = fastGIInputs(scene);
    effect.setTexture(SAMPLER, texture);
    effect.setFloat4(VIEWPORT, ...viewport);
  },
};

// Gives a PBR material of Blender's data EEVEE's Fast GI occlusion of its indirect light where a camera draws one.
export function blenderFastGI(material) {
  if (!material.pluginManager?.getPlugin(NAME)) new BlenderFastGIPlugin(material);
  return material;
}
