// EEVEE's Hierarchical-Z buffer (eevee_hiz.cc, eevee_hiz_update.bsl.hh): a view's screen depth with a chain of mip levels,
// each texel of a level the farthest (max) depth of the 2x2 texels under it, which screen-space scans read at a level of
// detail growing with their step (Fast GI's horizon scan; screen refraction and traced reflections later). On WebGPU it
// is Blender's compute shader, levels 0 to 5 in one dispatch through workgroup memory; WebGL 2 has no images or shared
// memory, so there each level is a fragment pass of that shader's step reading the level before it (the texture's base
// and max level narrowed to it, so the read and the write are different levels). Babylon only: an exported page builds
// it the same.
import { Constants, EffectRenderer, EffectWrapper } from '@babylonjs/core';
import { glslFunction } from '../nodes/blender/glsl.js';

// eevee_defines.hh HIZ_MIP_COUNT and HIZ_GROUP_SIZE.
const LEVELS = 7, GROUP = 16;

/** A view's HiZ for `scene` (`texture`, once built): `update(depth, width, height)` builds it from a screen depth texture. */
export function createHiZ(scene) {
  const engine = scene.getEngine(), build = engine.isWebGPU ? computeLevels(engine) : fragmentLevels(engine);
  let scale = [1, 1];
  return {
    get texture() { return build.texture; },
    get levels() { return LEVELS; },
    // The part of its texture the depth fills (uniform_buf.hiz.uv_scale): a screen uv times it reads the HiZ.
    get uvScale() { return scale; },
    // Built from `depth` (an internal texture of screen depths, gl_FragCoord.z) of `width` x `height`.
    update(depth, width, height) {
      // blender-port: eevee_hiz.cc HiZBuffer::sync: its extent aligned to the coarsest level, which uv_scale undoes.
      const align = 1 << (LEVELS - 1), padded = [Math.ceil(width / align) * align, Math.ceil(height / align) * align];
      if (!build.update(depth, ...padded)) return false;
      scale = [width / padded[0], height / padded[1]];
      return true;
    },
    dispose: () => build.dispose(),
  };
}

// blender-port: eevee_hiz_update.bsl.hh update_main, in WGSL: each workgroup copies a 32 x 32 tile of the depth to level
// 0 and reduces it to levels 1 to 5 in workgroup memory. Blender's last workgroup then makes level 6 from level 5, which
// needs every group's writes; WebGPU orders images only between dispatches, so level 6 is a second dispatch.
const reduceLevel = (level) => `
  workgroupBarrier();
  active_thread = all(vec2u(local_px) < vec2u(${GROUP >> (level - 1)}u));
  if (active_thread) {
    max_depth = reduce_max(load_local_depths(local_px));
    textureStore(out_mip_${level}, (kernel_origin >> vec2u(${level - 1}u)) + local_px, vec4f(max_depth));
  }
  workgroupBarrier();
  if (active_thread) { local_depths[local_px.y][local_px.x] = max_depth; }`;
const UPDATE = `
@group(0) @binding(0) var depth_tx: texture_2d<f32>;
${[0, 1, 2, 3, 4, 5].map((level) => `@group(0) @binding(${level + 1}) var out_mip_${level}: texture_storage_2d<r32float, write>;`).join('\n')}
var<workgroup> local_depths: array<array<f32, ${GROUP}>, ${GROUP}>;
fn reduce_max(v: vec4f) -> f32 { return max(max(v.x, v.y), max(v.z, v.w)); }
fn load_local_depths(pixel: vec2i) -> vec4f {
  let p = pixel * 2;
  return vec4f(local_depths[p.y + 1][p.x], local_depths[p.y + 1][p.x + 1], local_depths[p.y][p.x + 1], local_depths[p.y][p.x]);
}
// The depth's border texels pad it, as the fragment copy's clamp does.
fn depth_at(pixel: vec2i) -> f32 { return textureLoad(depth_tx, min(pixel, vec2i(textureDimensions(depth_tx)) - 1), 0).r; }
@compute @workgroup_size(${GROUP}, ${GROUP})
fn update_main(@builtin(local_invocation_id) local_id: vec3u, @builtin(workgroup_id) group_id: vec3u) {
  let local_px = vec2i(local_id.xy);
  let kernel_origin = vec2i(${GROUP} * group_id.xy);
  let src_px = (kernel_origin + local_px) * 2;
  let samp = vec4f(depth_at(src_px + vec2i(0, 1)), depth_at(src_px + vec2i(1, 1)), depth_at(src_px + vec2i(1, 0)), depth_at(src_px));
  textureStore(out_mip_0, src_px + vec2i(0, 1), vec4f(samp.x));
  textureStore(out_mip_0, src_px + vec2i(1, 1), vec4f(samp.y));
  textureStore(out_mip_0, src_px + vec2i(1, 0), vec4f(samp.z));
  textureStore(out_mip_0, src_px, vec4f(samp.w));
  var max_depth = reduce_max(samp);
  textureStore(out_mip_1, kernel_origin + local_px, vec4f(max_depth));
  local_depths[local_px.y][local_px.x] = max_depth;
  var active_thread = false;
${[2, 3, 4, 5].map(reduceLevel).join('\n')}
}`;
const LAST_LEVEL = `
@group(0) @binding(0) var mip_5: texture_2d<f32>;
@group(0) @binding(1) var out_mip_6: texture_storage_2d<r32float, write>;
fn reduce_max(v: vec4f) -> f32 { return max(max(v.x, v.y), max(v.z, v.w)); }
@compute @workgroup_size(${GROUP}, ${GROUP})
fn update_main(@builtin(global_invocation_id) id: vec3u) {
  let dst_px = vec2i(id.xy);
  if (any(dst_px >= vec2i(textureDimensions(out_mip_6)))) { return; }
  let border = vec2i(textureDimensions(mip_5)) - 1;
  let src_px = dst_px * 2;
  let samp = vec4f(textureLoad(mip_5, min(src_px + vec2i(0, 1), border), 0).r, textureLoad(mip_5, min(src_px + vec2i(1, 1), border), 0).r,
    textureLoad(mip_5, min(src_px + vec2i(1, 0), border), 0).r, textureLoad(mip_5, min(src_px, border), 0).r);
  textureStore(out_mip_6, dst_px, vec4f(reduce_max(samp)));
}`;

// The levels by Blender's compute shader, on the engine's device in its frame's command encoder.
function computeLevels(engine) {
  const device = engine._device;
  const pipeline = (code) => device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'update_main' } });
  // Used once the device has validated them: an invalid pipeline would void the frame's commands, the scan then reads the depth.
  let valid = false;
  device.pushErrorScope('validation');
  const update = pipeline(UPDATE), last = pipeline(LAST_LEVEL);
  device.popErrorScope().then((error) => { valid = !error; if (error) console.warn(`HiZ compute: ${error.message}`); });
  let storage = null, texture = null, groups = null, source = null;
  const allocate = (width, height) => {
    texture?.dispose();
    storage = device.createTexture({ size: [width, height], format: 'r32float', mipLevelCount: LEVELS,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING });
    texture = engine.wrapWebGPUTexture(storage);
    texture._hardwareTexture.createView({ format: 'r32float', dimension: '2d', mipLevelCount: LEVELS });
    Object.assign(texture, { width, height, baseWidth: width, baseHeight: height, type: Constants.TEXTURETYPE_FLOAT, format: Constants.TEXTUREFORMAT_R,
      generateMipMaps: true, samplingMode: Constants.TEXTURE_NEAREST_NEAREST_MIPNEAREST });
    source = null;
  };
  const level = (index) => storage.createView({ baseMipLevel: index, mipLevelCount: 1 });
  const bindGroups = (depth) => {
    const depthView = depth.createView({ baseMipLevel: 0, mipLevelCount: 1 });
    return [
      device.createBindGroup({ layout: update.getBindGroupLayout(0), entries: [depthView, ...[0, 1, 2, 3, 4, 5].map(level)].map((resource, binding) => ({ binding, resource })) }),
      device.createBindGroup({ layout: last.getBindGroupLayout(0), entries: [level(5), level(6)].map((resource, binding) => ({ binding, resource })) }),
    ];
  };
  return {
    get texture() { return texture; },
    update(depth, width, height) {
      if (!valid) return false;
      if (!storage || storage.width !== width || storage.height !== height) allocate(width, height);
      const depthTexture = depth._hardwareTexture?.underlyingResource;
      if (!depthTexture) return false;
      if (source !== depthTexture) [groups, source] = [bindGroups(depthTexture), depthTexture];
      engine._endCurrentRenderPass();
      const pass = engine._renderEncoder.beginComputePass();
      pass.setPipeline(update);
      pass.setBindGroup(0, groups[0]);
      pass.dispatchWorkgroups(width / (2 * GROUP), height / (2 * GROUP));
      pass.setPipeline(last);
      pass.setBindGroup(0, groups[1]);
      pass.dispatchWorkgroups(Math.ceil(width / (1 << (LEVELS - 1)) / GROUP), Math.ceil(height / (1 << (LEVELS - 1)) / GROUP));
      pass.end();
      return true;
    },
    dispose() { texture?.dispose(); },
  };
}

// Level 0: the depth, its padding the depth's border texels.
const COPY = `uniform sampler2D depthSampler;
void main(void) { gl_FragColor = vec4(texelFetch(depthSampler, min(ivec2(gl_FragCoord.xy), textureSize(depthSampler, 0) - 1), 0).r); }`;
// blender-port: eevee_hiz_update.bsl.hh update_main, a level from the one before: Blender's reduce_max of the 2x2
// texels under each texel.
const reduceShader = () => `${glslFunction('reduce_max').map(([, code]) => code).join('\n')}
uniform sampler2D previous;
void main(void) {
  ivec2 px = ivec2(gl_FragCoord.xy) * 2;
  vec4 samp = vec4(texelFetch(previous, px + ivec2(0, 1), 0).r, texelFetch(previous, px + ivec2(1, 1), 0).r,
    texelFetch(previous, px + ivec2(1, 0), 0).r, texelFetch(previous, px, 0).r);
  gl_FragColor = vec4(bl_reduce_max(samp));
}`;

// The levels by fragment passes, on WebGL 2.
function fragmentLevels(engine) {
  const gl = engine._gl, renderer = new EffectRenderer(engine);
  const copy = new EffectWrapper({ engine, name: 'hizCopy', useShaderStore: false, fragmentShader: COPY, samplers: ['depthSampler'] });
  const reduce = new EffectWrapper({ engine, name: 'hizReduce', useShaderStore: false, fragmentShader: reduceShader(), samplers: ['previous'] });
  let target = null;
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
    update(depth, width, height) {
      if (!gl || !copy.effect.isReady() || !reduce.effect.isReady()) return false;
      if (!target || target.width !== width || target.height !== height) allocate(width, height);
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
