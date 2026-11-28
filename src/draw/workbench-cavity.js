// Solid shading's Cavity (Options > Cavity), as Blender's Workbench draws it: its data built as the CPU builds it (the
// jittered sample disk, the 64 x 64 jitter texture from EEVEE's blue noise, blue-noise-lut.js), and its pass, Blender's
// cavity_compute and curvature_compute as they are, scaling the view's linear color as workbench_composite.bsl.hh does.
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { glslFunction } from '../nodes/blender/glsl.js';
import { BLUE_NOISE } from './blue-noise-lut.js';
import { OBJECT_ID_TEXTURE_TYPE, WORKBENCH_NORMAL_TEXTURE_TYPE } from './view-targets.js';

export const JITTER_SIZE = 64;
// The most samples a view draws Cavity with: one viewport sample's (Solid draws one), the scene's Samples, 16 by default.
const MAX_SAMPLES = 64;
let noise = null;
const blueNoise = () => (noise ??= Uint8Array.from(atob(BLUE_NOISE), (c) => c.charCodeAt(0)));

// blender-port: BLI_math_rotation.cc BLI_hammersley_1d (its radical inverse, base 2).
function hammersley1d(n) {
  let bits = n >>> 0;
  bits = ((bits << 16) | (bits >>> 16)) >>> 0;
  bits = (((bits & 0x55555555) << 1) | ((bits & 0xAAAAAAAA) >>> 1)) >>> 0;
  bits = (((bits & 0x33333333) << 2) | ((bits & 0xCCCCCCCC) >>> 2)) >>> 0;
  bits = (((bits & 0x0F0F0F0F) << 4) | ((bits & 0xF0F0F0F0) >>> 4)) >>> 0;
  bits = (((bits & 0x00FF00FF) << 8) | ((bits & 0xFF00FF00) >>> 8)) >>> 0;
  return bits / 4294967296;
}

// blender-port: workbench_effect_cavity.cc CavityEffect::load_samples_buf: `sampleCount` disk samples (cos, sin of
// their direction, their distance from the center, 0), `ssaoSamples` a sample.
export function cavitySamples(sampleCount, ssaoSamples) {
  const out = new Float32Array(sampleCount * 4), iterationSamplesInv = 1 / ssaoSamples;
  for (let i = 0; i < sampleCount; i++) {
    const itAdd = Math.floor(i / ssaoSamples) * 0.499;
    const r = ((i + 0.5 + itAdd) * iterationSamplesInv) % 1;
    const phi = hammersley1d(i) * 2 * Math.PI + itAdd;
    out.set([Math.cos(phi), Math.sin(phi), r, 0], i * 4);
  }
  return out;
}

// blender-port: workbench_resources.cc SceneResources::load_jitter_tx: per texel a rotation (cos, sin), an offset
// along it over the samples, and the noise's second value; RGBA floats, rows first.
export function cavityJitter(totalSamples) {
  const values = blueNoise(), out = new Float32Array(JITTER_SIZE * JITTER_SIZE * 4), samplesInv = 1 / totalSamples;
  for (let i = 0; i < JITTER_SIZE * JITTER_SIZE; i++) {
    const phi = (values[i * 4] / 256) * 2 * Math.PI, second = values[i * 4 + 1] / 256;
    // Clamped against fireflies, as Blender does.
    const bn = Math.min(Math.max(second - 0.5, -0.499), 0.499);
    out.set([Math.cos(phi), Math.sin(phi), bn * samplesInv, second], i * 4);
  }
  return out;
}

// What Workbench's resource tables and drw_view() give Blender's cavity and curvature functions, from uniforms; the
// view's region is where its screen coordinates are, its region-sized copies what they read.
const CAVITY_FRAGMENT = `precision highp float;
uniform highp sampler2D colorCopy;
uniform highp sampler2D depthCopy;
uniform highp sampler2D normalCopy;
uniform highp sampler2D idCopy;
uniform sampler2D cavity_jitter_tx;
uniform vec4 cavity_samples[${MAX_SAMPLES}];
uniform vec4 region;
uniform mat4 inverseProjection;
uniform vec4 winmat;
uniform vec4 cavityData;
uniform vec4 cavityRange;
uniform vec4 curvatureData;
uniform int cavityType;
uniform int shadowMode;
uniform vec4 shadowDirection;
uniform vec4 shadowData;
layout(location = 0) out vec4 frag_color;
struct WorldData {
  vec2 viewport_size; vec2 viewport_size_inv; float ui_scale; float cavity_jitter_scale; float cavity_distance; float cavity_attenuation;
  int cavity_sample_start; int cavity_sample_end; float cavity_sample_count_inv; float cavity_valley_factor; float cavity_ridge_factor;
  float curvature_ridge; float curvature_valley;
  vec4 shadow_direction_vs; float shadow_shift; float shadow_focus; float shadow_mul; float shadow_add;
};
WorldData world_data;
struct ViewMatrices { mat4 winmat; };
ViewMatrices drw_view() { mat4 m = mat4(0.0); m[0][0] = winmat.x; m[1][1] = winmat.y; m[2][3] = winmat.z; m[3][3] = winmat.w; return ViewMatrices(m); }
// A point of the view's screen (0..1, its depth) in Blender's view space, through Babylon's projection (its z turned).
vec3 drw_point_screen_to_view(vec3 p) {
  vec4 v = inverseProjection * vec4(p * 2.0 - 1.0, 1.0);
  return vec3(v.xy, -v.z) / v.w;
}
${[...new Map([...glslFunction('normal_decode'), ...glslFunction('cavity_compute'), ...glslFunction('curvature_compute'), ...glslFunction('get_shadow')]).values()].join('\n')}
// Solid's color is sRGB encoded (workbench.js); Blender's composite scales it linear.
vec3 srgb_to_linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 linear_to_srgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
  vec2 size = region.zw - region.xy + 1.0;
  world_data = WorldData(size, 1.0 / size, cavityData.w, 1.0 / ${JITTER_SIZE}.0, cavityData.x, cavityData.y,
    int(cavityRange.x), int(cavityRange.y), cavityRange.z, cavityData.z, cavityRange.w, curvatureData.x, curvatureData.y,
    shadowDirection, shadowData.x, shadowData.y, shadowData.z, shadowData.w);
  vec2 uv = (gl_FragCoord.xy - region.xy) / size;
  vec4 color = texture(colorCopy, uv);
  frag_color = color;
  // workbench_composite.bsl.hh: the background left as it is, the color times the cavity, then the shadow.
  if (texture(depthCopy, uv).r == 1.0) return;
  float cavity = 0.0, edges = 0.0, curvature = 0.0;
  if (cavityType == 0 || cavityType == 2) bl_cavity_compute(depthCopy, normalCopy, uv, cavity, edges);
  if (cavityType >= 1) bl_curvature_compute(idCopy, normalCopy, uv, curvature);
  float factor = clamp((1.0 - cavity) * (1.0 + edges) * (1.0 + curvature), 0.0, 4.0);
  if (shadowMode != 0) factor *= bl_get_shadow(bl_normal_decode(texture(normalCopy, uv)), shadowMode == 2);
  frag_color.rgb = linear_to_srgb(srgb_to_linear(color.rgb) * factor);
}`;
// A target of the view's, its region copied out (`offset`, its lower left corner), read whole.
const COPY_FRAGMENT = `precision highp float;
uniform highp sampler2D source;
uniform vec2 offset;
layout(location = 0) out vec4 frag_color;
void main() { frag_color = texelFetch(source, ivec2(gl_FragCoord.xy + offset), 0); }`;
const WHOLE = { viewport: { x: 0, y: 0, width: 1, height: 1 } };
const TYPES = { WORLD: 0, SCREEN: 1, BOTH: 2 };
// A stencil test against a count of zero, the stencil kept.
const STENCIL_TEST = { mask: 0, funcRef: 0, funcMask: 0xff, opStencilFail: Constants.KEEP, opDepthFail: Constants.KEEP,
  opStencilDepthPass: Constants.KEEP, backOpStencilFail: Constants.KEEP, backOpDepthFail: Constants.KEEP, backOpStencilDepthPass: Constants.KEEP };
// ShadowPass::init's shadow_direction_vs: the light's direction (Blender's world) in Blender's view space, from Babylon's
// view (its axes y and z swapped from Blender's world, its view's z turned from Blender's).
function shadowDirectionView(camera, [x, y, z]) {
  const v = Vector3.TransformNormal(new Vector3(x, z, y), camera.getViewMatrix());
  return [v.x, v.y, -v.z];
}

// Workbench's CavityEffect over a view's targets (view-targets.js: their color, OBJECT_ID and NORMAL, and depth),
// drawn into its color by `pass` (fullscreen-pass.js) after the scene's objects.
export function createCavityPass(scene, pass) {
  const engine = scene.getEngine(), made = { samples: 0 };
  const target = (name, type, format) => new RenderTargetTexture(name, { width: 1, height: 1 }, scene, { generateMipMaps: false, generateDepthBuffer: false, type, format, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE });
  const copies = { depth: target('__cavityDepth', Constants.TEXTURETYPE_FLOAT, Constants.TEXTUREFORMAT_R), normal: target('__cavityNormal', Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTUREFORMAT_RGBA),
    id: target('__cavityIds', Constants.TEXTURETYPE_FLOAT, Constants.TEXTUREFORMAT_R), color: target('__cavityColor', Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTUREFORMAT_RGBA) };
  const copy = pass.effect('workbenchCavityCopy', COPY_FRAGMENT, ['offset'], ['source']);
  const composite = pass.effect('workbenchComposite', CAVITY_FRAGMENT, ['inverseProjection', 'winmat', 'cavityData', 'cavityRange', 'curvatureData', 'cavityType',
    'cavity_samples', 'shadowMode', 'shadowDirection', 'shadowData'], ['colorCopy', 'depthCopy', 'normalCopy', 'idCopy', 'cavity_jitter_tx']);
  let jitter = null, samples = null;
  // CavityEffect::init: the samples of one viewport sample (Solid draws one), the disk and jitter for them.
  const data = (ssaoSamples) => {
    const count = Math.min(ssaoSamples, MAX_SAMPLES);
    if (made.samples === count) return;
    made.samples = count;
    samples = cavitySamples(count, count);
    jitter?.dispose();
    jitter = new RawTexture(cavityJitter(count), JITTER_SIZE, JITTER_SIZE, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    jitter.wrapU = jitter.wrapV = Constants.TEXTURE_WRAP_ADDRESSMODE;
  };
  const ready = () => copy.effect.isReady() && composite.effect.isReady();
  // The view's targets copied out of its region, what the composite reads.
  const copyTargets = (camera, targets) => {
    const { width: W, height: H } = pass.size, v = camera.viewport;
    const x0 = Math.round(v.x * W), y0 = Math.round(v.y * H), size = { width: Math.round(v.width * W), height: Math.round(v.height * H) };
    for (const copyTarget of Object.values(copies)) if (copyTarget.getSize().width !== size.width || copyTarget.getSize().height !== size.height) copyTarget.resize(size);
    for (const [name, source] of [['depth', targets.depth], ['normal', targets.texture(WORKBENCH_NORMAL_TEXTURE_TYPE)], ['id', targets.texture(OBJECT_ID_TEXTURE_TYPE)],
      ['color', targets.texture(Constants.PREPASS_COLOR_TEXTURE_TYPE)]]) {
      engine.bindFramebuffer(copies[name].renderTarget);
      pass.draw(copy, WHOLE, (effect) => { effect.setTexture('source', source); effect.setFloat2('offset', x0, y0); });
      engine.unBindFramebuffer(copies[name].renderTarget);
    }
  };
  return {
    ready,
    // Over the bound targets' color: `cavity` (cavity_type, its factors, the scene's ssao values) and `shadow` (its
    // direction in Blender's world, shift, focus and intensity), each or null; the shadow's volumes are in the targets'
    // stencil (workbench-shadow.js).
    draw(camera, targets, { cavity = null, shadow = null }) {
      if (cavity) data(cavity.ssaoSamples);
      copyTargets(camera, targets);
      engine.bindFramebuffer(targets.renderTarget);
      targets.bindColor();
      const projection = camera.getProjectionMatrix(), p = projection.m, inverse = projection.clone().invert();
      const bind = (mode) => (effect) => {
        effect.setTexture('colorCopy', copies.color);
        effect.setTexture('depthCopy', copies.depth);
        effect.setTexture('normalCopy', copies.normal);
        effect.setTexture('idCopy', copies.id);
        effect.setMatrix('inverseProjection', inverse);
        // drw_view().winmat's entries the cavity reads, in Blender's view space (its z turned from Babylon's).
        effect.setFloat4('winmat', p[0], p[5], -p[11], p[15]);
        effect.setInt('cavityType', cavity ? TYPES[cavity.type] : -1);
        if (cavity) {
          effect.setTexture('cavity_jitter_tx', jitter);
          effect.setArray4('cavity_samples', samples);
          effect.setFloat4('cavityData', cavity.distance, cavity.attenuation, cavity.valley, Math.max(1, Math.round(globalThis.devicePixelRatio || 1)));
          effect.setFloat4('cavityRange', 0, made.samples, 1 / made.samples, cavity.ridge);
          effect.setFloat4('curvatureData', 0.5 / Math.max(cavity.curvatureRidge ** 2, 1e-4), 0.7 / Math.max(cavity.curvatureValley ** 2, 1e-4), 0, 0);
        }
        effect.setInt('shadowMode', mode);
        if (shadow) {
          effect.setFloat4('shadowDirection', ...shadowDirectionView(camera, shadow.direction), 0);
          // blender-port: workbench_shadow.cc ShadowPass::init, the focus clamped against overshadowing.
          const focus = Math.min(Math.max(shadow.focus, 0.0001), 0.99999);
          effect.setFloat4('shadowData', shadow.shift, 1 - focus * (1 - shadow.shift), shadow.intensity, 1 - shadow.intensity);
        }
      };
      if (!shadow) { pass.draw(composite, camera, bind(0)); return; }
      // Lit where the stencil's count is zero, shadowed elsewhere (the stencil test standing in for stencil_tx).
      for (const [mode, func] of [[1, Constants.EQUAL], [2, Constants.NOTEQUAL]]) {
        pass.draw(composite, camera, bind(mode), false, { ...STENCIL_TEST, func, backFunc: func });
      }
    },
    dispose() { for (const t of [...Object.values(copies), copy, composite, jitter]) t?.dispose(); },
  };
}
