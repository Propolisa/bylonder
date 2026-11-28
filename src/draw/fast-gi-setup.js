// EEVEE's Fast GI setup stage (eevee_fast_gi.bsl.hh fast_gi::setup) for its Global Illumination method: at the scan's
// resolution, the light the view drew last, reprojected onto this frame and clamped as EEVEE's Clamp Indirect, and the
// view's normals, each with 3 levels more of 2x2 averages, which the scan reads as its screen radiance and normals.
// The light is the film's own history (render/film.js): its sum of samples over their weight. Babylon only: an exported
// page builds it the same.
import { Constants, EffectRenderer, EffectWrapper, RenderTargetTexture } from '@babylonjs/core';

const LEVELS = 4;
// blender-port: eevee_fast_gi.bsl.hh setup: the radiance of the pixel's point in the frame before, reprojected.
const RADIANCE = `varying vec2 vUV;
uniform sampler2D depthSampler;
uniform sampler2D historySampler;
uniform float historyWeight;
uniform mat4 reprojection;
uniform float halfZ;
uniform float clampIndirect;
void main(void) {
  ivec2 size = textureSize(depthSampler, 0);
  ivec2 texel = min(ivec2(vUV * vec2(size)), size - 1);
  float depth = texelFetch(depthSampler, texel, 0).r;
  vec4 ndc = vec4((vec2(texel) + 0.5) / vec2(size) * 2.0 - 1.0, halfZ > 0.5 ? depth : depth * 2.0 - 1.0, 1.0);
  vec4 previous = reprojection * ndc;
  vec2 uv = previous.xy / previous.w * 0.5 + 0.5;
  vec3 radiance = textureLod(historySampler, uv, 0.0).rgb / max(historyWeight, 1e-8);
  // colorspace::brightness_clamp_max: the brightest channel held to Clamp Indirect, 0 for none.
  float brightness = max(1e-8, max(radiance.r, max(radiance.g, radiance.b)));
  if (clampIndirect > 0.0) radiance *= min(1.0, clampIndirect / brightness);
  gl_FragColor = vec4(radiance, 0.0);
}`;
// The view normal as the scan reads it (eevee_fast_gi.bsl.hh sample_normal): Blender's view axes (z toward the eye), in [0, 1].
const NORMAL = `varying vec2 vUV;
uniform sampler2D normalSampler;
uniform float normalsUnsigned;
void main(void) {
  ivec2 size = textureSize(normalSampler, 0);
  vec3 n = texelFetch(normalSampler, min(ivec2(vUV * vec2(size)), size - 1), 0).xyz;
  n = normalize(normalsUnsigned > 0.5 ? n * 2.0 - 1.0 : n);
  gl_FragColor = vec4(vec3(n.xy, -n.z) * 0.5 + 0.5, 1.0);
}`;

/** The setup of a camera's Fast GI: `update(...)` fills `radiance` and `normal` (textures with LEVELS levels). */
export function createFastGISetup(scene) {
  const engine = scene.getEngine(), renderer = new EffectRenderer(engine);
  const radianceWrapper = new EffectWrapper({ engine, name: 'fastGISetupRadiance', useShaderStore: false, fragmentShader: RADIANCE,
    uniforms: ['historyWeight', 'reprojection', 'halfZ', 'clampIndirect'], samplers: ['depthSampler', 'historySampler'] });
  const normalWrapper = new EffectWrapper({ engine, name: 'fastGISetupNormal', useShaderStore: false, fragmentShader: NORMAL,
    uniforms: ['normalsUnsigned'], samplers: ['normalSampler'] });
  let radiance = null, normal = null, previous = null;
  const target = (name, width, height) => new RenderTargetTexture(name, { width, height }, scene,
    { generateMipMaps: true, type: Constants.TEXTURETYPE_HALF_FLOAT, generateDepthBuffer: false, samplingMode: Constants.TEXTURE_LINEAR_LINEAR_MIPNEAREST });
  const pass = (wrapper, output, bind) => {
    wrapper.onApplyObservable.addOnce(() => bind(wrapper.effect));
    renderer.render(wrapper, output);
    engine.generateMipmaps(output.getInternalTexture());
  };
  return {
    get radiance() { return radiance; },
    get normal() { return normal; },
    get levels() { return LEVELS; },
    /**
     * From the camera's geometry buffer (`depth` and `normals` textures) and its film's `history` ({ texture, weights }),
     * at `width` x `height`. False until it can.
     */
    update(camera, { depth, normals, normalsUnsigned, history, clampIndirect, width, height }) {
      const viewProjection = camera.getTransformationMatrix().clone();
      const reprojection = viewProjection.clone().invert().multiply(previous ?? viewProjection);
      previous = viewProjection;
      if (!history?.texture || !history.weights || !radianceWrapper.effect.isReady() || !normalWrapper.effect.isReady()) return false;
      if (!radiance || radiance.getSize().width !== width || radiance.getSize().height !== height) {
        radiance?.dispose(); normal?.dispose();
        radiance = target('fastGIRadiance', width, height);
        normal = target('fastGINormal', width, height);
      }
      pass(radianceWrapper, radiance, (e) => {
        e.setTexture('depthSampler', depth);
        e._bindTexture('historySampler', history.texture);
        e.setFloat('historyWeight', history.weights);
        e.setMatrix('reprojection', reprojection);
        e.setFloat('halfZ', engine.isNDCHalfZRange ? 1 : 0);
        e.setFloat('clampIndirect', clampIndirect);
      });
      pass(normalWrapper, normal, (e) => {
        e.setTexture('normalSampler', normals);
        e.setFloat('normalsUnsigned', normalsUnsigned ? 1 : 0);
      });
      return true;
    },
    dispose() { radiance?.dispose(); normal?.dispose(); radianceWrapper.dispose(); normalWrapper.dispose(); renderer.dispose(); },
  };
}
