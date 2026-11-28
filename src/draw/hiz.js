// EEVEE's Hierarchical-Z buffer (eevee_hiz.cc, eevee_hiz_update.bsl.hh): a view's screen depth with a chain of mip levels,
// each texel of a level the farthest (max) depth of the 2x2 texels under it, which screen-space scans read at a level of
// detail growing with their step (Fast GI's horizon scan; screen refraction and traced reflections later). Blender
// builds the chain in one compute dispatch (images, shared memory and atomics, which WebGL 2 lacks); here each level is
// a fragment pass of that shader's step reading the level before it (the texture's base and max level narrowed to it,
// so the read and the write are different levels). Babylon only: an exported page builds it the same.
import { Constants, EffectRenderer, EffectWrapper } from '@babylonjs/core';
import { glslFunction } from '../nodes/blender/glsl.js';

const LEVELS = 7;
// Level 0: the depth, its padding the depth's border texels.
const COPY = `uniform sampler2D depthSampler;
void main(void) { gl_FragColor = vec4(texelFetch(depthSampler, min(ivec2(gl_FragCoord.xy), textureSize(depthSampler, 0) - 1), 0).r); }`;
// blender-port: eevee_hiz_update.bsl.hh update_main, a level from the one before: Blender's reduce_max of the 2x2
// texels under each texel; the buffer padded to a multiple of its coarsest level, as Blender's, so every level halves.
const reduceShader = () => `${glslFunction('reduce_max').map(([, code]) => code).join('\n')}
uniform sampler2D previous;
void main(void) {
  ivec2 px = ivec2(gl_FragCoord.xy) * 2;
  vec4 samp = vec4(texelFetch(previous, px + ivec2(0, 1), 0).r, texelFetch(previous, px + ivec2(1, 1), 0).r,
    texelFetch(previous, px + ivec2(1, 0), 0).r, texelFetch(previous, px, 0).r);
  gl_FragColor = vec4(bl_reduce_max(samp));
}`;

/** A view's HiZ for `scene` (`texture`, once built): `update(depth, width, height)` builds it from a screen depth texture. */
export function createHiZ(scene) {
  const engine = scene.getEngine(), gl = engine._gl, renderer = new EffectRenderer(engine);
  const copy = new EffectWrapper({ engine, name: 'hizCopy', useShaderStore: false, fragmentShader: COPY, samplers: ['depthSampler'] });
  const reduce = new EffectWrapper({ engine, name: 'hizReduce', useShaderStore: false, fragmentShader: reduceShader(), samplers: ['previous'] });
  let target = null, scale = [1, 1];
  const resource = () => target.texture._hardwareTexture.underlyingResource;
  const narrow = (base, max) => {
    gl.bindTexture(gl.TEXTURE_2D, resource());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_BASE_LEVEL, base);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, max);
    gl.bindTexture(gl.TEXTURE_2D, null);
    engine.resetTextureCache();
  };
  // Its storage immutable with every level (texStorage2D): a framebuffer may then draw into a level outside the base and
  // max level the pass reads, which a texture of Babylon's (mutable) would leave incomplete.
  const allocate = (width, height) => {
    target?.dispose();
    target = engine.createRenderTargetTexture({ width, height }, { generateMipMaps: false, generateDepthBuffer: false, type: Constants.TEXTURETYPE_FLOAT,
      format: Constants.TEXTUREFORMAT_R, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE });
    const storage = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, storage);
    gl.texStorage2D(gl.TEXTURE_2D, LEVELS, gl.R32F, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    engine.resetTextureCache();
    gl.deleteTexture(resource());
    target.texture._hardwareTexture.set(storage);
    target._currentLOD = -1;
  };
  const pass = (wrapper, level, input, name) => {
    const width = Math.max(1, target.width >> level), height = Math.max(1, target.height >> level);
    renderer.saveStates();
    engine.bindFramebuffer(target, 0, width, height, true, level);
    renderer.applyEffectWrapper(wrapper);
    wrapper.effect._bindTexture(name, input);
    renderer.draw();
    engine.unBindFramebuffer(target, true);
    renderer.restoreStates();
  };
  return {
    get texture() { return target?.texture ?? null; },
    get levels() { return LEVELS; },
    // The part of its texture the depth fills (uniform_buf.hiz.uv_scale): a screen uv times it reads the HiZ.
    get uvScale() { return scale; },
    // Built from `depth` (an internal texture of screen depths, gl_FragCoord.z) of `width` x `height`. WebGL 2 only.
    update(depth, width, height) {
      if (!gl || !copy.effect.isReady() || !reduce.effect.isReady()) return false;
      // blender-port: eevee_hiz.cc HiZBuffer::sync: its extent aligned to the coarsest level, which uv_scale undoes.
      const align = 1 << (LEVELS - 1), padded = [Math.ceil(width / align) * align, Math.ceil(height / align) * align];
      if (!target || target.width !== padded[0] || target.height !== padded[1]) allocate(...padded);
      scale = [width / padded[0], height / padded[1]];
      narrow(0, 0);
      pass(copy, 0, depth, 'depthSampler');
      for (let level = 1; level < LEVELS; level++) {
        narrow(level - 1, level - 1);
        pass(reduce, level, target.texture, 'previous');
      }
      narrow(0, LEVELS - 1);
      return true;
    },
    dispose() { target?.dispose(); copy.dispose(); reduce.dispose(); renderer.dispose(); },
  };
}
