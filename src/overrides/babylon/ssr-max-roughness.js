// Extension of Babylon's screen-space reflections (SSRRenderingPipeline): a surface rougher than EEVEE's Raytrace Max
// Roughness (Render > Raytracing) takes no screen-traced reflection, fading over 0.2 above it, as EEVEE leaves those to
// its probes; Babylon's traces every surface its reflectivity passes. The reflections read the geometry buffer's
// reflectivity faded so (a pass of its own, bound through the post processes' onApplyObservable), which Babylon's own
// reflectivity test and blend then follow.
import { Constants, EffectRenderer, EffectWrapper, GeometryBufferRenderer, RenderTargetTexture } from '@babylonjs/core';

// blender-port: eevee_raytrace.cc RayTraceModule roughness_mask_scale and _bias, eevee_fast_gi.bsl.hh resolve mix_fac:
// the traced share 1 - saturate((roughness - max) / 0.2), Babylon's roughness being 1 - its reflectivity's alpha.
const FADE = `varying vec2 vUV;
uniform sampler2D reflectivitySampler;
uniform float maxRoughness;
void main(void) {
  vec4 reflectivity = texture2D(reflectivitySampler, vUV);
  float traced = 1.0 - clamp(((1.0 - reflectivity.a) - maxRoughness) * 5.0, 0.0, 1.0);
  gl_FragColor = vec4(reflectivity.rgb * traced, reflectivity.a);
}`;

const faded = new WeakMap();
/** Fades an SSRRenderingPipeline's reflections on surfaces rougher than `maxRoughness` (EEVEE's Raytrace Max Roughness). */
export function traceMaxRoughness(pipeline, maxRoughness = 0.5) {
  if (!faded.has(pipeline)) faded.set(pipeline, fade(pipeline));
  faded.get(pipeline).maxRoughness = maxRoughness;
}

function fade(pipeline) {
  const scene = pipeline._scene, engine = scene.getEngine(), renderer = new EffectRenderer(engine);
  const wrapper = new EffectWrapper({ engine, name: 'ssrMaxRoughness', useShaderStore: false, fragmentShader: FADE, uniforms: ['maxRoughness'], samplers: ['reflectivitySampler'] });
  const state = { maxRoughness: 0.5, target: null }, bound = new WeakSet();
  const reflectivity = () => {
    const buffer = scene.geometryBufferRenderer, index = buffer?.getTextureIndex(GeometryBufferRenderer.REFLECTIVITY_TEXTURE_TYPE) ?? -1;
    return index < 0 ? null : buffer.getGBuffer().textures[index];
  };
  // After the geometry buffer is drawn, before the reflections read it.
  scene.onAfterRenderTargetsRenderObservable.add(() => {
    const source = reflectivity();
    if (!source || !wrapper.effect.isReady()) return;
    const { width, height } = source.getSize();
    if (state.target?.getSize().width !== width || state.target?.getSize().height !== height) {
      state.target?.dispose();
      state.target = new RenderTargetTexture('ssrReflectivity', { width, height }, scene,
        { generateMipMaps: false, generateDepthBuffer: false, type: Constants.TEXTURETYPE_HALF_FLOAT, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE });
    }
    wrapper.onApplyObservable.addOnce(() => {
      wrapper.effect.setTexture('reflectivitySampler', source);
      wrapper.effect.setFloat('maxRoughness', state.maxRoughness);
    });
    renderer.render(wrapper, state.target);
    // The pipeline's own binding runs first (its onApply), then this one's: it rebuilds its post processes at times.
    for (const postProcess of [pipeline._ssrPostProcess, pipeline._blurCombinerPostProcess]) {
      if (!postProcess || bound.has(postProcess)) continue;
      bound.add(postProcess);
      postProcess.onApplyObservable.add((effect) => state.target && effect.setTexture('reflectivitySampler', state.target));
    }
  });
  return state;
}
