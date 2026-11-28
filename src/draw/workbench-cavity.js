// Solid shading's Cavity (Options > Cavity), as Blender's Workbench draws it: its data built as the CPU builds it (the
// jittered sample disk, the 64 x 64 jitter texture from EEVEE's blue noise, blue-noise-lut.js), and its pass, Blender's
// cavity_compute and curvature_compute as they are, scaling the view's linear color as workbench_composite.bsl.hh does.
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { RawTexture } from '@babylonjs/core/Materials/Textures/rawTexture.js';
import { RenderTargetTexture } from '@babylonjs/core/Materials/Textures/renderTargetTexture.js';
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
layout(location = 0) out vec4 frag_color;
struct WorldData {
  vec2 viewport_size; vec2 viewport_size_inv; float ui_scale; float cavity_jitter_scale; float cavity_distance; float cavity_attenuation;
  int cavity_sample_start; int cavity_sample_end; float cavity_sample_count_inv; float cavity_valley_factor; float cavity_ridge_factor;
  float curvature_ridge; float curvature_valley;
};
WorldData world_data;
struct ViewMatrices { mat4 winmat; };
ViewMatrices drw_view() { mat4 m = mat4(0.0); m[0][0] = winmat.x; m[1][1] = winmat.y; m[2][3] = winmat.z; m[3][3] = winmat.w; return ViewMatrices(m); }
// A point of the view's screen (0..1, its depth) in Blender's view space, through Babylon's projection (its z turned).
vec3 drw_point_screen_to_view(vec3 p) {
  vec4 v = inverseProjection * vec4(p * 2.0 - 1.0, 1.0);
  return vec3(v.xy, -v.z) / v.w;
}
${[...new Map([...glslFunction('normal_decode'), ...glslFunction('cavity_compute'), ...glslFunction('curvature_compute')]).values()].join('\n')}
// Solid's color is sRGB encoded (workbench.js); Blender's composite scales it linear.
vec3 srgb_to_linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 linear_to_srgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
void main() {
  vec2 size = region.zw - region.xy + 1.0;
  world_data = WorldData(size, 1.0 / size, cavityData.w, 1.0 / ${JITTER_SIZE}.0, cavityData.x, cavityData.y,
    int(cavityRange.x), int(cavityRange.y), cavityRange.z, cavityData.z, cavityRange.w, curvatureData.x, curvatureData.y);
  vec2 uv = (gl_FragCoord.xy - region.xy) / size;
  float cavity = 0.0, edges = 0.0, curvature = 0.0;
  if (cavityType != 1) bl_cavity_compute(depthCopy, normalCopy, uv, cavity, edges);
  if (cavityType != 0) bl_curvature_compute(idCopy, normalCopy, uv, curvature);
  // workbench_composite.bsl.hh: the color times this.
  vec4 color = texture(colorCopy, uv);
  color.rgb = linear_to_srgb(srgb_to_linear(color.rgb) * clamp((1.0 - cavity) * (1.0 + edges) * (1.0 + curvature), 0.0, 4.0));
  frag_color = color;
}`;
// A target of the view's, its region copied out (`offset`, its lower left corner), read whole.
const COPY_FRAGMENT = `precision highp float;
uniform highp sampler2D source;
uniform vec2 offset;
layout(location = 0) out vec4 frag_color;
void main() { frag_color = texelFetch(source, ivec2(gl_FragCoord.xy + offset), 0); }`;
const WHOLE = { viewport: { x: 0, y: 0, width: 1, height: 1 } };
const TYPES = { WORLD: 0, SCREEN: 1, BOTH: 2 };

// Workbench's CavityEffect over a view's targets (view-targets.js: their color, OBJECT_ID and NORMAL, and depth),
// drawn into its color by `pass` (fullscreen-pass.js) after the scene's objects.
export function createCavityPass(scene, pass) {
  const engine = scene.getEngine(), made = { samples: 0 };
  const target = (name, type, format) => new RenderTargetTexture(name, { width: 1, height: 1 }, scene, { generateMipMaps: false, generateDepthBuffer: false, type, format, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE });
  const copies = { depth: target('__cavityDepth', Constants.TEXTURETYPE_FLOAT, Constants.TEXTUREFORMAT_R), normal: target('__cavityNormal', Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTUREFORMAT_RGBA),
    id: target('__cavityIds', Constants.TEXTURETYPE_FLOAT, Constants.TEXTUREFORMAT_R), color: target('__cavityColor', Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTUREFORMAT_RGBA) };
  const copy = pass.effect('workbenchCavityCopy', COPY_FRAGMENT, ['offset'], ['source']);
  const cavity = pass.effect('workbenchCavity', CAVITY_FRAGMENT, ['inverseProjection', 'winmat', 'cavityData', 'cavityRange', 'curvatureData', 'cavityType', 'cavity_samples'],
    ['colorCopy', 'depthCopy', 'normalCopy', 'idCopy', 'cavity_jitter_tx']);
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
  const ready = () => copy.effect.isReady() && cavity.effect.isReady();
  return {
    ready,
    // Over the bound targets' color; `settings`: the view's Cavity (cavity_type, its factors, the scene's ssao values).
    draw(camera, targets, settings) {
      data(settings.ssaoSamples);
      const { width: W, height: H } = pass.size, v = camera.viewport;
      const x0 = Math.round(v.x * W), y0 = Math.round(v.y * H), size = { width: Math.round(v.width * W), height: Math.round(v.height * H) };
      for (const copyTarget of Object.values(copies)) if (copyTarget.getSize().width !== size.width || copyTarget.getSize().height !== size.height) copyTarget.resize(size);
      const bound = targets.renderTarget;
      for (const [name, source] of [['depth', targets.depth], ['normal', targets.texture(WORKBENCH_NORMAL_TEXTURE_TYPE)], ['id', targets.texture(OBJECT_ID_TEXTURE_TYPE)],
        ['color', targets.texture(Constants.PREPASS_COLOR_TEXTURE_TYPE)]]) {
        engine.bindFramebuffer(copies[name].renderTarget);
        pass.draw(copy, WHOLE, (effect) => { effect.setTexture('source', source); effect.setFloat2('offset', x0, y0); });
        engine.unBindFramebuffer(copies[name].renderTarget);
      }
      engine.bindFramebuffer(bound);
      targets.bindColor();
      const projection = camera.getProjectionMatrix(), p = projection.m, inverse = projection.clone().invert();
      pass.draw(cavity, camera, (effect) => {
        effect.setTexture('colorCopy', copies.color);
        effect.setTexture('depthCopy', copies.depth);
        effect.setTexture('normalCopy', copies.normal);
        effect.setTexture('idCopy', copies.id);
        effect.setTexture('cavity_jitter_tx', jitter);
        effect.setArray4('cavity_samples', samples);
        effect.setMatrix('inverseProjection', inverse);
        // drw_view().winmat's entries the cavity reads, in Blender's view space (its z turned from Babylon's).
        effect.setFloat4('winmat', p[0], p[5], -p[11], p[15]);
        effect.setFloat4('cavityData', settings.distance, settings.attenuation, settings.valley, Math.max(1, Math.round(globalThis.devicePixelRatio || 1)));
        effect.setFloat4('cavityRange', 0, made.samples, 1 / made.samples, settings.ridge);
        effect.setFloat4('curvatureData', 0.5 / Math.max(settings.curvatureRidge ** 2, 1e-4), 0.7 / Math.max(settings.curvatureValley ** 2, 1e-4), 0, 0);
        effect.setInt('cavityType', TYPES[settings.type]);
      });
    },
    dispose() { for (const t of [...Object.values(copies), copy, cavity, jitter]) t?.dispose(); },
  };
}
