// EEVEE's Fast GI in its Ambient Occlusion method (Render > Raytracing > Fast GI Approximation), with EEVEE Parity: each
// pixel's visibility of the world by EEVEE's horizon scan (eevee_fast_gi.bsl.hh fast_gi::eval, as Blender's shader tool
// lowers it, gpu-library.js `draw`), over Babylon's geometry buffer, drawn before the camera's surfaces; a PBR material
// takes it as the ambient occlusion of its indirect light (Babylon's applies to the environment, never to lights), as
// EEVEE occludes only its probes' light. Babylon only: the settings come from a lookup, so an exported page loads it too.
import { Constants, EffectRenderer, EffectWrapper, GeometryBufferRenderer, Matrix, MaterialPluginBase, RawTexture, RenderTargetTexture } from '@babylonjs/core';
import { draw, glsl } from '../nodes/blender/gpu-library.js';
import { createHiZ } from './hiz.js';
import { engineGLSL, glslShader, reachable, SHADER_TOOL_MACROS, withLibrary } from '../nodes/blender/glsl.js';

const FILES = ['draw_shader_shared.hh', 'eevee_ray_types_lib.bsl.hh', 'eevee_raytrace_shared.hh', 'eevee_sampling_lib.bsl.hh',
  'eevee_spherical_harmonics.bsl.hh', 'eevee_fast_gi.bsl.hh'];
const EVAL = 'eevee_fast_gi_evalTfloat';
// What its create infos declare (the uniform data it reads through srt_access, its images ahead of it as WebGPU samples
// them in place), and bitCount, which GLSL ES 3.0 lacks (renamed: WebGPU's GLSL has it and rejects an overload).
const PRELUDE = `precision highp float;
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
int bl_bitCount(uint v) { v = v - ((v >> 1u) & 0x55555555u); v = (v & 0x33333333u) + ((v >> 2u) & 0x33333333u); return int((((v + (v >> 4u)) & 0x0F0F0F0Fu) * 0x01010101u) >> 24u); }
ivec4 bl_bitCount(uvec4 v) { return ivec4(bl_bitCount(v.x), bl_bitCount(v.y), bl_bitCount(v.z), bl_bitCount(v.w)); }
#define bitCount bl_bitCount`;
// blender-port: eevee_ambient_occlusion.cc (AmbientOcclusion::render_pass's shader, eevee_ambient_occlusion_pass) as a
// fragment pass: the view's point and normal from Babylon's geometry buffer, in Blender's view axes (z toward the eye).
const MAIN = `uniform mat4 winmat;
uniform mat4 wininv;
uniform vec4 thickness;
uniform vec2 pixelSize;
uniform vec4 scan;
uniform float noiseOffset;
uniform float normalsUnsigned;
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
  if (depth >= 1.0) { gl_FragColor = vec4(1.0); return; }
  ViewMatrices view = ViewMatrices(mat4(1.0), mat4(1.0), winmat, wininv);
  vec3 vP = _point_screen_to_view(view, vec3(vUV, depth));
  vec3 n = texelFetch(normalSampler, ivec2(vUV * vec2(textureSize(normalSampler, 0))), 0).xyz;
  n = normalize(normalsUnsigned > 0.5 ? n * 2.0 - 1.0 : n);
  vec3 vN = vec3(n.xy, -n.z);
  vec2 pixel = gl_FragCoord.xy;
  vec4 noise = vec4(bl_noise(pixel, noiseOffset), bl_noise(pixel + 17.0, noiseOffset * 1.618), bl_noise(pixel + 41.0, noiseOffset * 2.414), bl_noise(pixel + 73.0, noiseOffset * 3.302));
  ScreenThicknessParameters thickness_params = ScreenThicknessParameters(thickness.x, thickness.y, thickness.z, thickness.w);
  float visibility = ${EVAL}(eevee_Uniform(0), view, thickness_params, depthSampler, depthSampler, depthSampler, vP, vN, noise,
    pixelSize, scan.x, scan.y, int(scan.w), STEP_COUNT, false, true);
  gl_FragColor = vec4(vec3(clamp(visibility, 0.0, 1.0)), 1.0);
}`;
// The constants and macros of Blender's that its code uses, first, as their includes would put them.
const LIBRARIES = ['gpu_shader_math_constants_lib.glsl', 'gpu_shader_utildefines_lib.glsl'];
let library = null;
const scanCode = () => (library ??= withLibrary(reachable(glslShader([...LIBRARIES.map((file) => glsl[file]), ...FILES.map((file) => draw[file])].join('\n'),
  'fragment', { ...SHADER_TOOL_MACROS, CREATE_INFO_eevee_Uniform: '1', BLI_STATIC_ASSERT_ALIGN: [['a', 'b'], ''] }), [EVAL])));

// The scan pass's fragment shader, GLSL ES, at a step count.
export const scanShader = (stepCount) => `${PRELUDE}\n#define STEP_COUNT ${stepCount}\n${scanCode()}\n${MAIN}`;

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
 * A camera's Fast GI: `settings()` gives EEVEE's (Scene > EEVEE: distance, quality, bias, thicknessNear, stepCount,
 * rayCount, resolution) or null for none, and `sample()` the film's sample (each draws its own noise).
 */
export function createFastGI(camera, settings, sample = () => 0) {
  const scene = camera.getScene(), engine = scene.getEngine();
  scene.enableGeometryBufferRenderer().enableScreenspaceDepth = true;
  const renderer = new EffectRenderer(engine), wrappers = new Map(), hiz = createHiZ(scene);
  // `drawn`: the target once a scan drew into it this frame; surfaces read no occlusion until then.
  let target = null, drawn = null;
  const wrapper = (stepCount) => {
    if (!wrappers.has(stepCount)) {
      const fragmentShader = engineGLSL(engine, scanShader(stepCount));
      wrappers.set(stepCount, new EffectWrapper({ engine, name: 'fastGI', useShaderStore: false, fragmentShader,
        uniforms: ['winmat', 'wininv', 'thickness', 'pixelSize', 'scan', 'noiseOffset', 'normalsUnsigned', 'hizScale'], samplers: ['depthSampler', 'normalSampler'] }));
    }
    return wrappers.get(stepCount);
  };
  const draw = () => {
    drawn = null;
    const values = scene.activeCamera === camera ? settings() : null;
    if (!values) return;
    // The view's pixels (its region of the canvas), as EEVEE's extent: the geometry buffer spans its frustum whole.
    const view = viewSize(camera), width = Math.max(1, Math.ceil(view.width / values.resolution)), height = Math.max(1, Math.ceil(view.height / values.resolution));
    if (!target || target.getSize().width !== width || target.getSize().height !== height) {
      target?.dispose();
      target = new RenderTargetTexture('fastGI', { width, height }, scene, { generateMipMaps: false, type: Constants.TEXTURETYPE_HALF_FLOAT, generateDepthBuffer: false });
    }
    const effect = wrapper(values.stepCount);
    if (!effect.isReady()) return;
    const buffer = scene.geometryBufferRenderer, gbuffer = buffer?.getGBuffer(), winmat = blenderWinmat(camera);
    if (!gbuffer) return;
    // blender-port: eevee_ambient_occlusion.cc AmbientOcclusion::init and ::sync: the search distance (twice the
    // camera's bounding radius where it is 0), the scan's level of detail factor and angle bias.
    const distance = values.distance > 0 ? values.distance : 2 * cameraBoundRadius(camera);
    // Its depth as EEVEE's scan reads it: the HiZ of the geometry buffer's screen depth (draw/hiz.js), else that depth.
    const depth = gbuffer.textures[buffer.getTextureIndex(GeometryBufferRenderer.SCREENSPACE_DEPTH_TEXTURE_TYPE)];
    const hizBuilt = hiz.update(depth.getInternalTexture(), depth.getSize().width, depth.getSize().height);
    effect.onApplyObservable.addOnce(() => {
      const e = effect.effect;
      e._bindTexture('depthSampler', hizBuilt ? hiz.texture : depth.getInternalTexture());
      e.setTexture('normalSampler', gbuffer.textures[buffer.getTextureIndex(GeometryBufferRenderer.NORMAL_TEXTURE_TYPE)]);
      e.setMatrix('winmat', winmat);
      e.setMatrix('wininv', winmat.clone().invert());
      e.setFloat4('thickness', ...thicknessParameters(winmat, view.width, view.height, values.stepCount, values.thicknessNear));
      e.setFloat2('pixelSize', 2 / view.width, 2 / view.height);
      e.setFloat4('scan', distance, 1 / Math.max(1e-8, 1 - values.bias), (1 - values.quality) * 0.2, values.rayCount);
      e.setFloat('noiseOffset', (sample() ?? 0) * 0.618034);
      e.setFloat('normalsUnsigned', buffer.normalsAreUnsigned ? 1 : 0);
      e.setFloat2('hizScale', ...(hizBuilt ? hiz.uvScale : [1, 1]));
    });
    renderer.render(effect, target);
    drawn = target;
  };
  // After the camera's render targets (the geometry buffer among them), before its surfaces.
  const observer = scene.onAfterRenderTargetsRenderObservable.add(draw);
  fastGITargets.set(camera, () => drawn);
  // Its surfaces read it: their shaders made again.
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
  return {
    get texture() { return target; },
    dispose() {
      scene.onAfterRenderTargetsRenderObservable.remove(observer);
      fastGITargets.delete(camera);
      scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
      target?.dispose();
      wrappers.forEach((w) => w.dispose());
      renderer.dispose();
      hiz.dispose();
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

// The cameras whose surfaces read a Fast GI, to their visibility textures (a camera without one reads none).
const fastGITargets = new WeakMap();
const viewSize = (camera) => { const engine = camera.getScene().getEngine(); return camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()); };
const NAME = 'BlenderFastGI', DEFINE = 'BL_FAST_GI', SAMPLER = 'bl_fast_gi', VIEWPORT = 'bl_fast_gi_viewport';
const VISIBILITY = `texture2D(${SAMPLER},(gl_FragCoord.xy-${VIEWPORT}.xy)/${VIEWPORT}.zw).r`;
let unoccluded = null;
const fastGIOn = (scene) => scene.cameras.some((camera) => fastGITargets.has(camera));
// The active camera's visibility (white where none is drawn) and its view's region of the canvas, which it spans whole
// (as the geometry buffer does).
function fastGIInputs(scene) {
  const texture = fastGITargets.get(scene.activeCamera)?.() ?? (unoccluded ??= RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene));
  const { x, y, width, height } = scene.activeCamera ? viewSize(scene.activeCamera) : { x: 0, y: 0, width: 1, height: 1 };
  return { texture, viewport: [x, y, width, height] };
}
// Babylon's PBR code (a PBR material's or a node material's PBR block) with the environment's diffuse light alone
// occluded: Babylon's ambient occlusion would darken the lights' diffuse too.
const AO_LINE = /finalIrradiance\*=aoOut\.ambientOcclusionColor;/;
const occluded = (line) => `${line}\n#ifdef ${DEFINE}\nfinalIrradiance*=${VISIBILITY};\n#endif\n`;
export const occludeIrradiance = (code) => code.replace(AO_LINE, occluded('$&'));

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
      [`!(${AO_LINE.source})`]: occluded('$1'),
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
