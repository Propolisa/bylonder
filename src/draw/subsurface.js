// EEVEE's subsurface scattering (eevee_subsurface.bsl.hh), with EEVEE Parity: Babylon's screen-space pass
// (SubSurfaceScatteringPostProcess, Babylon's Burley diffusion profiles) over the view's targets (view-targets.js), first
// in the view's chain. A scattering surface writes its diffuse light without its color and its profile (IRRADIANCE),
// its scattering color and radius (ALBEDO) and its view depth (DEPTH), and leaves that light out of its own color; the
// pass adds the color times the light blurred over the radius. A material's profile is its Radius (the shape of its
// spread over the channels), up to Babylon's five a scene; the radius in scene units and the albedo are per pixel, as
// EEVEE's G-buffer holds them.
import { Constants, ShaderStore } from '@babylonjs/core';
import { SubSurfaceScatteringPostProcess } from '@babylonjs/core/PostProcesses/subSurfaceScatteringPostProcess.js';
import { setViewTargets } from './view-targets.js';

const T = Constants, TARGETS = [T.PREPASS_IRRADIANCE_TEXTURE_TYPE, T.PREPASS_ALBEDO_TEXTURE_TYPE, T.PREPASS_DEPTH_TEXTURE_TYPE];
const MAX_PROFILES = 5, PROFILES = Array.from({ length: MAX_PROFILES }, (_, i) => `blProfile${i}`);
const SHADER = 'blenderSubsurface';
// Babylon's filter radius over a profile's distance: the Burley profile's radius at its 0.997 CDF
// (SubSurfaceConfiguration._sampleBurleyDiffusionProfile), its number of samples sized to it.
const FILTER_RADIUS = (() => {
  const u = 1 - 0.997, g = 1 + 4 * u * (2 * u + Math.sqrt(1 + 4 * u * u)), n = g ** (-1 / 3), p = g * n * n, c = 1 + p + n;
  return 3 * Math.log(c / (4 * u));
})();

// Babylon's shader, with a profile's spread per pixel and the view's depth test. Its own name: Babylon's stays as it is.
const EDITS = [
  // blender-port: eevee_subsurface.bsl.hh convolve_main, eevee_subsurface_shared.hh burley_setup: the mean free path per
  // channel from the radius (the profile's shape times the pixel's radius, clamped as EEVEE's min_radius) and the
  // albedo scaled to its largest channel.
  ['vec3 S =diffusionS[diffusionProfileIndex];float d =diffusionD[diffusionProfileIndex];float filterRadius=filterRadii[diffusionProfileIndex];',
    `vec4 blAlbedo=texture2D(albedoSampler,vUV);
vec3 blRadius=max(bl_profile(diffusionProfileIndex),vec3(1e-4))*blAlbedo.a*1000.;
vec3 blA=blAlbedo.rgb/max(1e-6,max(blAlbedo.r,max(blAlbedo.g,blAlbedo.b)));
vec3 blD=0.25*0.318309886*blRadius/(1.9-blA+3.5*(blA-0.8)*(blA-0.8));
vec3 S=1./max(blD,vec3(1e-6));float d=max(blD.r,max(blD.g,blD.b));float filterRadius=d*${FILTER_RADIUS.toFixed(6)};`],
  // The profiles as uniforms of their own: Babylon's arrays of them do not convert to WebGPU's shaders.
  ['#include<diffusionProfile>', `uniform vec3 blProfile0;uniform vec3 blProfile1;uniform vec3 blProfile2;uniform vec3 blProfile3;uniform vec3 blProfile4;
vec3 bl_profile(int i){return i==0?blProfile0:i==1?blProfile1:i==2?blProfile2:i==3?blProfile3:blProfile4;}`],
  // An orthographic view's pixel is as wide at every depth (its projection's w row: 0 0 0 1).
  ['float unitsPerPixel=2.*abs(cornerPosVS.x-centerPosVS.x);', 'float unitsPerPixel=2.*abs(cornerPosVS.x-centerPosVS.x)/(blUnproject.w>0.5?max(abs(centerDepth),1e-6):1.);'],
  // A pixel another surface covers (a material that draws its color alone) keeps its color, and lends none.
  ['if (!passedStencilTest) { ', 'passedStencilTest=passedStencilTest&&bl_visible(vUV,centerDepth);\nif (!passedStencilTest) { '],
  ['if (testLightingForSSS(textureSample.a))', 'if (testLightingForSSS(textureSample.a)&&bl_visible(position,viewZ))'],
  ['const float LOG2_E=', `uniform sampler2D blDepth;
uniform vec4 blUnproject;
uniform float blHalfZ;
// The view depth of what the view's depth buffer holds there, against a surface's.
bool bl_visible(vec2 uv,float viewZ){
float ndc=blHalfZ>0.5?texture2D(blDepth,uv).r:texture2D(blDepth,uv).r*2.-1.;
float z=(blUnproject.y-ndc*blUnproject.w)/(ndc*blUnproject.z-blUnproject.x);
return abs(z-viewZ)<=1e-3*abs(z)+1e-4;}
const float LOG2_E=`],
];
export function subsurfaceShader(source = ShaderStore.ShadersStore.subSurfaceScatteringPixelShader) {
  return EDITS.reduce((code, [search, replace]) => {
    if (!code.includes(search)) throw Error(`Babylon's subsurface shader changed: ${search}`);
    return code.replace(search, replace);
  }, source).replace(/\btextureSample\b/g, 'blSample'); // WGSL's builtin of that name, where WebGPU converts the shader
}

const profilesOf = new WeakMap();
const profiles = (scene) => { let list = profilesOf.get(scene); if (!list) profilesOf.set(scene, (list = [])); return list; };
/** The index of a profile of the scene with this Radius (its channels' spread), made the first time; the last when full. */
export function subsurfaceProfile(scene, radius) {
  const max = Math.max(...radius, 1e-6), shape = radius.map((r) => r / max), list = profiles(scene);
  const found = list.findIndex((p) => p.every((v, i) => Math.abs(v - shape[i]) < 1e-4));
  if (found >= 0) return found;
  if (list.length === MAX_PROFILES) return MAX_PROFILES - 1;
  list.push(shape);
  return list.length - 1;
}

export class BlenderSubsurfacePostProcess extends SubSurfaceScatteringPostProcess {
  constructor(name, camera, targets) {
    super(name, camera.getScene(), { size: 1, camera, engine: camera.getScene().getEngine(), textureType: T.TEXTURETYPE_HALF_FLOAT });
    this.targets = targets;
    this.onApplyObservable.clear();
    this.onApplyObservable.add((effect) => this._bindTargets(effect, camera));
  }
  getClassName() { return 'BlenderSubsurfacePostProcess'; }

  updateEffect(defines, uniforms, samplers, indexParameters, onCompiled, onError, vertexUrl) {
    ShaderStore.ShadersStore[`${SHADER}PixelShader`] ??= subsurfaceShader();
    super.updateEffect(defines, ['scale', 'texelSize', 'viewportSize', 'metersPerUnit', 'blUnproject', 'blHalfZ', ...PROFILES],
      ['textureSampler', 'irradianceSampler', 'depthSampler', 'albedoSampler', 'blDepth'], indexParameters, onCompiled, onError, vertexUrl, SHADER);
  }

  _bindTargets(effect, camera) {
    const scene = camera.getScene(), m = camera.getProjectionMatrix().m, texel = this.texelSize, list = profiles(scene);
    effect.setFloat('metersPerUnit', 1);
    effect.setFloat2('texelSize', texel.x, texel.y);
    // A pixel's size in view space at depth 1: the view's width over its pixels (Babylon's takes half of it).
    effect.setFloat2('viewportSize', 2 / m[0], 2 / m[5]);
    effect.setFloat4('blUnproject', m[10], m[14], m[11], m[15]);
    effect.setFloat('blHalfZ', scene.getEngine().isNDCHalfZRange ? 1 : 0);
    PROFILES.forEach((name, i) => effect.setFloat3(name, ...(list[i] ?? [1, 1, 1])));
    effect.setTexture('irradianceSampler', this.targets.texture(T.PREPASS_IRRADIANCE_TEXTURE_TYPE));
    effect.setTexture('albedoSampler', this.targets.texture(T.PREPASS_ALBEDO_TEXTURE_TYPE));
    effect.setTexture('depthSampler', this.targets.texture(T.PREPASS_DEPTH_TEXTURE_TYPE));
    effect.setTexture('blDepth', this.targets.depth);
  }
}

/**
 * A view's subsurface scattering: on while `wanted()` (EEVEE Parity on, the scene holding a scattering material),
 * checked before each of its frames; the pass first in its chain, over targets of its own. `restart()` starts the view's
 * samples again: a frame drawn while the pass compiles (WebGPU compiles it a while) holds nothing.
 */
export function cameraSubsurface(camera, wanted, restart = () => {}) {
  const scene = camera.getScene();
  let pass = null;
  const off = () => {
    if (!pass) return;
    camera.detachPostProcess(pass);
    pass.dispose(camera);
    pass = null;
    setViewTargets(camera, []);
  };
  const observer = scene.onBeforeCameraRenderObservable.add((rendering) => {
    if (rendering !== camera) return;
    if (!wanted()) return off();
    if (pass) { if (!pass.isReady()) restart(); return; }
    pass = new BlenderSubsurfacePostProcess(`__subsurface:${camera.uniqueId}`, camera, setViewTargets(camera, TARGETS));
    camera.detachPostProcess(pass);
    camera.attachPostProcess(pass, 0);
  });
  return { get pass() { return pass; }, dispose() { scene.onBeforeCameraRenderObservable.remove(observer); off(); } };
}
