import { BackgroundMaterial, Color3, Color4, Constants, Vector3, CubeMapToSphericalPolynomialTools, CubeTexture, HDRCubeTexture, HDRFiltering, Matrix, MeshBuilder, BaseTexture, Texture, RenderTargetTexture, Scene } from '@babylonjs/core';
import { RAY_TYPE, setRayType } from '../../nodes/blender/shader-nodes.js';
import { createLight, deriveBabylonLight, lightRecord } from '../light/light-home.js';
import { aimLight } from '../../runtime/object-transform.js';
import { StudioLightTexture, firstBand } from './world-sun.js';
import { cubeSun } from '../../overrides/babylon/world-sun.js';
import { uprightProbe } from '../../overrides/babylon/world-probe.js';
import { setProbeWorld } from '../../draw/light-probes.js';
import { cubeHarmonics } from '../../overrides/babylon/cube-harmonics.js';
import { PrefilteredEXRCubeTexture } from '../../overrides/webgpu/prefiltered-ready.js';
import { WORLD_CUBE_TYPE } from '../../overrides/webgpu/float-world-cube.js';

// Babylon adapter for a World datablock. Babylon has no World object, so a world is pushed into
// scene.clearColor, environmentTexture/environmentIntensity, a skybox and fog. Nothing else touches these.
export const fogModes = { NONE: Scene.FOGMODE_NONE, SCATTER: Scene.FOGMODE_EXP, EXP2: Scene.FOGMODE_EXP2, LINEAR: Scene.FOGMODE_LINEAR };
const rgb = color => [color.r, color.g, color.b].map(v => +v.toFixed(6));
const linear = color => rgb(new Color3(color.r, color.g, color.b).toLinearSpace());
// A scene's world node tree as a node material (main-view.js adoptWorld), which its authored world draws.
export const worldNodes = new WeakMap();

// Reads what the code-built scene set up, as World fields: a world Blender's (createWorld), or Babylon's clear color.
export function readAuthoredWorld(scene, defaults) {
  const texture = scene.environmentTexture, skyboxes = scene.meshes.filter(m => m.infiniteDistance && !m.name.startsWith('__'));
  const blender = scene.metadata?.wbWorld;
  return {
    home: blender ? defaults.home : 'BABYLON',
    background: texture
      ? { ...defaults.background, input: 'ENVIRONMENT', image: 'scene', color: linear(scene.clearColor), strength: scene.environmentIntensity, rotation: texture.rotationY || 0 }
      : { ...defaults.background, input: 'COLOR', color: blender?.color ?? linear(scene.clearColor), strength: blender?.strength ?? 1, node: blender?.node ?? defaults.background.node },
    volume: { type: Object.entries(fogModes).find(([, mode]) => mode === scene.fogMode)?.[0] || 'NONE', color: rgb(scene.fogColor), density: scene.fogDensity, start: scene.fogStart, end: scene.fogEnd },
    visibility: { camera: texture ? skyboxes.some(m => m.isEnabled(false)) : true },
  };
}

// blender-port: eevee_lookdev.cc LookdevWorld: Material Preview's world is a World of Blender's defaults (DNA_world_defaults.h:
// Sun Threshold 10, Sun Angle 0.526 degrees, sun shadows on) around the studio light, so EEVEE lights the studio's
// light above the threshold as a sun with shadows (world-sun.js), the rest from the probe.
const LOOKDEV = { threshold: 10, angle: (0.526 * Math.PI) / 180 };

// `studioLight`: Material Preview's default studio light (its image's URL); `studioImage(url)`: a studio light's pixels
// as Blender reads them (a function giving a promise of them), null for another image.
export function createWorldRenderer(scene, { asset = path => path, studioLight, studioImage = () => null } = {}) {
  const authoredTexture = scene.environmentTexture;
  const authoredSkyboxes = scene.meshes.filter(m => m.infiniteDistance && !m.name.startsWith('__'));
  const textures = new Map(authoredTexture ? [['scene', authoredTexture]] : []);
  let skybox = null, skyboxKey = '', rendered = false, sceneLinear = false, useAuthored = false, backgroundColor = new Color3();
  const probe = worldProbe(scene);
  // A baked probe of the world's nodes lights the scene in place of the one before it.
  const nodes = worldNodesView(scene, (baked) => { if (scene.environmentTexture === probe.texture) scene.environmentTexture = baked; }, (sun, settings) => setWorldSun(sun, settings));
  // EEVEE's world sun: the light above the world's Sun Threshold as a sun of its Sun Angle, casting shadows by its
  // Shadow setting (World > Settings > Sun); none where nothing is above it.
  let worldSun = null;
  const setWorldSun = (sun, { angle = 0, shadow = true } = {}) => {
    if (!sun) { worldSun?.dispose(); worldSun = null; return; }
    const strength = Math.max(sun.color.r, sun.color.g, sun.color.b);
    worldSun ??= createLight('__worldSun', 'SUN', { energy: 0, angle, use_shadow: shadow }, scene);
    Object.assign(lightRecord(worldSun), { energy: strength, color: sun.color.asArray().map((c) => c / strength), angle, use_shadow: shadow });
    deriveBabylonLight(worldSun);
    aimLight(worldSun, sun.direction.scale(-1));
  };
  const texture = key => {
    if (!key) return null;
    if (!textures.has(key)) {
      const url = /^(https?|file):/.test(key) ? key : asset(key);
      const read = studioImage(key);
      const tex = read ? new StudioLightTexture(url, scene, 256, LOOKDEV.threshold, read)
        : /\.hdr$/i.test(key) ? new HDRCubeTexture(url, scene, 256)
        : /\.exr$/i.test(key) ? new PrefilteredEXRCubeTexture(url, scene, 256)
        : CubeTexture.CreateFromPrefilteredData(url, scene);
      tex.name = key;
      textures.set(key, tex);
    }
    return textures.get(key);
  };
  // The world's background and volume show only where a view is rendered. Content (skybox, fog settings) is
  // built once per world change; gate() only flips visibility, so views with different shading can alternate
  // every frame at no cost.
  const gate = () => {
    authoredSkyboxes.forEach(mesh => mesh.setEnabled(useAuthored && rendered));
    skybox?.setEnabled(rendered);
    scene.fogEnabled = rendered;
    // A view not rendered draws its own background.
    if (rendered) showBackground();
  };
  const showBackground = () => {
    scene.clearColor = Color4.FromColor3(rendered && sceneLinear ? backgroundColor : backgroundColor.toGammaSpace().clampToRef(0, 1, new Color3()));
  };
  // The scene's own sky meshes show for its own world: lit by its environment, or without one (a shader sky).
  const setSkybox = (key, tex, background, authoredWorld) => {
    useAuthored = authoredSkyboxes.length > 0 && (tex ? key === 'scene' : authoredWorld);
    if (!tex || useAuthored || skyboxKey !== key) { skybox?.dispose(false, true); skybox = null; skyboxKey = ''; }
    if (!tex || useAuthored) return;
    if (!skybox) {
      skybox = scene.createDefaultSkybox(tex, true, 1000, 0, false);
      Object.assign(skybox, { name: '__worldSkybox', isPickable: false, applyFog: false, doNotSerialize: true, metadata: { editable: false } });
      skyboxKey = key;
    }
    skybox.material.reflectionTexture.rotationY = background.rotation;
    skybox.material.environmentIntensity = background.strength;
  };
  // Material Preview: its studio light (the shading's, forest.exr by default, at its Strength) lighting the scene, with
  // neither the scene's lights nor its world, behind the scene at its World Opacity and Blur. Set when shading or the
  // studio light changes, not per view: switching the environment or lights recompiles materials. The scene's lights
  // are left out by a layer no mesh is on, which leaves their settings as they are.
  const NO_MESH_LAYER = 0x10000000;
  let preview = null, lookdev = studioLight, lookdevSky = null;
  // blender-port: eevee_lookdev.cc LookdevModule::rotate_world: the studio light (its probe and sun) turned by the
  // view's Rotation (studiolight_rotate_z), fixed in the world unless it turns with the view
  // (use_studiolight_view_rotation: viewinv * basis * rotation), per view.
  // STUDIO_YAW: Blender's equirectangular image as Babylon lays it out on the cube, turned about the vertical.
  const STUDIO_YAW = -Math.PI / 2, studioRotation = new Matrix(), studioYaw = new Matrix();
  let studio = { viewRotation: false, rotateZ: 0, light: studioLight, intensity: 1, opacity: 0, blur: 0.5 };
  const orientStudio = (camera) => {
    Matrix.RotationYToRef(STUDIO_YAW - studio.rotateZ, studioYaw);
    if (studio.viewRotation) camera.getViewMatrix().getRotationMatrixToRef(studioRotation).multiplyToRef(studioYaw, studioRotation);
    else studioRotation.copyFrom(studioYaw);
    texture(lookdev).setReflectionTextureMatrix(studioRotation);
    lookdevSky?.material.reflectionTexture.setReflectionTextureMatrix(studioRotation);
    // Its sun from the cube's direction, through the inverse of the turn.
    if (lookdevSun) Vector3.TransformNormalToRef(lookdevSun.cubeDirection, studioRotation.clone().invert(), lookdevSun.light.direction).scaleInPlace(-1);
  };
  let lookdevSun = null;
  const firstBandOnly = new WeakSet();
  // The sun is made dark at the switch, before the studio light's image has loaded, so the materials' first compile
  // already lights them with it (a light's defines); its image then gives it its strength, color and direction, which
  // are uniforms. An image without a sun takes it away again.
  const makeLookdevSun = () => {
    const light = createLight('__lookdevSun', 'SUN', { energy: 0, angle: LOOKDEV.angle, use_shadow: true }, scene);
    // Fixed in the world, its shadow spans what casts rather than the view: orbiting draws no shadow map.
    light.metadata = { ...light.metadata, shadowFitsCasters: true };
    lookdevSun = { light, cubeDirection: new Vector3(0, 1, 0) };
  };
  const studioSun = async (studio) => {
    if (!studio.isReady()) await new Promise((resolve) => studio.onLoadObservable.addOnce(resolve));
    if (!firstBandOnly.has(studio) && studio.sphericalPolynomial) { studio.sphericalPolynomial = firstBand(studio.sphericalPolynomial); firstBandOnly.add(studio); }
    const { sun } = studio;
    if (!preview || studio !== texture(lookdev)) return;
    if (!lookdevSun) makeLookdevSun();
    if (!sun) { lookdevSun.light.dispose(); lookdevSun = null; return; }
    const strength = Math.max(sun.color.r, sun.color.g, sun.color.b);
    Object.assign(lightRecord(lookdevSun.light), { energy: strength, color: sun.color.asArray().map((c) => c / strength) });
    deriveBabylonLight(lookdevSun.light);
    lookdevSun.cubeDirection = sun.direction;
  };
  let orienting = null;
  const applyPreview = () => {
    scene.environmentTexture = texture(lookdev);
    orienting ??= scene.onBeforeCameraRenderObservable.add(orientStudio);
    scene.environmentIntensity = studio.intensity ?? 1;
    for (const light of scene.lights) if (!preview.lights.has(light) && light !== lookdevSun?.light) { preview.lights.set(light, light.includeOnlyWithLayerMask); light.includeOnlyWithLayerMask = NO_MESH_LAYER; }
    if (lookdevSun) lookdevSun.light.setEnabled(true);
    else makeLookdevSun();
    studioSun(texture(lookdev));
    showLookdevSky();
  };
  // blender-port: eevee_lookdev.cc LookdevWorld and eevee_film.cc background_opacity: the studio light behind the
  // scene, blurred by its mips (studiolight_background_blur) and as opaque as World Opacity
  // (studiolight_background_alpha), over the view's own background; per view.
  const showLookdevSky = () => {
    const light = texture(lookdev), shown = !!preview && studio.preview && studio.opacity > 0 && light.isReady();
    if (!shown) return lookdevSky?.setEnabled(false);
    if (lookdevSky?.metadata.light !== light) {
      lookdevSky?.dispose(false, true);
      lookdevSky = skyOf(scene, light);
    }
    lookdevSky.setEnabled(true);
    Object.assign(lookdevSky.material, { alpha: studio.opacity, reflectionBlur: studio.blur, reflectionAmount: studio.intensity ?? 1 });
  };
  const setPreview = (value) => {
    if (!!preview === value) return;
    if (value) {
      preview = { env: scene.environmentTexture, intensity: scene.environmentIntensity, lights: new Map() };
      applyPreview();
      return;
    }
    scene.environmentTexture = preview.env;
    scene.environmentIntensity = preview.intensity;
    lookdevSky?.setEnabled(false);
    for (const [light, mask] of preview.lights) light.includeOnlyWithLayerMask = mask;
    preview = null;
    // Kept, off: its shadow generator's depth programs stay valid for the materials that drew with it.
    lookdevSun?.light.setEnabled(false);
    scene.onBeforeCameraRenderObservable.remove(orienting);
    orienting = null;
  };
  return {
    hasAuthoredTexture: !!authoredTexture,
    // Material Preview's studio light for the view about to render ({ viewRotation, rotateZ, light: its image's URL,
    // intensity, opacity, blur, preview: whether the view shows Material Preview }). Cheap unless the light or its
    // Strength changes; per view.
    setStudio(value) {
      const light = value.light ?? studioLight, relit = light !== lookdev || (value.intensity ?? 1) !== (studio.intensity ?? 1);
      studio = value;
      lookdev = light;
      if (preview && relit) applyPreview();
      else showLookdevSky();
    },
    // Material Preview's lighting for the scene, while a view shows it.
    setPreview,
    // Rebuilds the world's Babylon state. Solid and Wireframe views show no world background or volume, as in Blender.
    render(world) {
      const background = world?.background, volume = world?.volume;
      const env = background?.input === 'ENVIRONMENT' ? texture(background.image) : null;
      if (env) env.rotationY = background.rotation;
      const color = Color3.FromArray(background ? background.color.map(v => v * (env ? 1 : background.strength)) : [0, 0, 0]);
      const lights = world?.home === 'BLENDER' && !env;
      const material = lights && world.id === 'world' ? worldNodes.get(scene) ?? null : null;
      nodes.set(material);
      // Until the world's nodes are baked, its color lights the scene.
      if (lights && !(material && nodes.baked)) probe.set(color);
      scene.environmentTexture = env ?? (material && nodes.baked ? nodes.texture : lights ? probe.texture : null);
      scene.environmentIntensity = env ? background.strength : 1;
      backgroundColor = color;
      setProbeWorld(scene, color);
      showBackground();
      setSkybox(background?.image, env && world.visibility.camera ? env : null, background, world?.home === 'BABYLON' && world.visibility.camera);
      if (preview) {
        Object.assign(preview, { env: scene.environmentTexture, intensity: scene.environmentIntensity });
        applyPreview();
      }
      scene.fogMode = volume ? fogModes[volume.type] : Scene.FOGMODE_NONE;
      if (volume) Object.assign(scene, { fogColor: Color3.FromArray(volume.color), fogDensity: volume.density, fogStart: volume.start, fogEnd: volume.end });
      gate();
    },
    // Rendered shading for the view about to render. Cheap; called per view.
    setRendered(value, linear = false) {
      nodes.show(value, linear);
      if (rendered !== value || sceneLinear !== linear) { rendered = value; sceneLinear = linear; gate(); }
    },
    dispose() {
      skybox?.dispose(false, true);
      if (scene.environmentTexture === probe.texture || scene.environmentTexture === nodes.texture) scene.environmentTexture = null;
      nodes.dispose();
      setWorldSun(null);
      probe.dispose();
      for (const [key, tex] of textures) if (key !== 'scene') tex.dispose();
    },
  };
}

// A world color as EEVEE's world probe (eevee_lightprobe_sphere.cc): the world drawn into a cubemap, which surfaces
// reflect at every roughness and whose spherical harmonics light them diffusely.
function worldProbe(scene) {
  const texture = new RenderTargetTexture('__worldProbe', 1, scene, { isCube: true, type: WORLD_CUBE_TYPE, generateMipMaps: false, doNotChangeAspectRatio: true });
  Object.assign(texture, { gammaSpace: false, renderList: [], refreshRate: RenderTargetTexture.REFRESHRATE_RENDER_ONCE });
  scene.customRenderTargets.push(texture);
  return {
    texture,
    set(color) {
      texture.clearColor = Color4.FromColor3(color);
      texture.resetRefreshCounter();
      const face = Float32Array.of(color.r, color.g, color.b, 1);
      texture.sphericalPolynomial = CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial({
        size: 1, right: face, left: face, up: face, down: face, front: face, back: face, format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_FLOAT, gammaSpace: false });
    },
    dispose() {
      scene.customRenderTargets.splice(scene.customRenderTargets.indexOf(texture), 1);
      texture.dispose();
    },
  };
}

// A world's node tree as EEVEE draws it: its material on a box around the eye, behind all the view draws, shown where a
// view is rendered; and its world probe (eevee_view.cc CaptureView): the box drawn into a cubemap that surfaces reflect,
// with the spherical harmonics of the diffuse rays' drawing lighting them. A tree with a Light Path node draws the
// two kinds of rays apart; others draw both alike, as glossy rays. The probe is drawn while a view draws scene linear
// colors (the material's display encoding left to the view), once the material is ready for it.
const SHOWN = 0x0fffffff;
function worldNodesView(scene, onTexture, onSun) {
  let box = null, baking = null, bakes = 0;
  // What the scene's materials read: one texture for every bake, so a rebake rebuilds none of them.
  const texture = Object.assign(new BaseTexture(scene), { name: '__worldNodesProbe', isCube: true, gammaSpace: false, coordinatesMode: Texture.CUBIC_MODE });
  // Babylon's GGX filtering of the mips (HDRFiltering, as for .env files), as EEVEE's sphere probe filters its own. It
  // filters into the probe's texture, which it keeps: each bake draws with a probe of its own, whose texture the
  // scene's then takes.
  const bake = async () => {
    baking = null;
    const { material } = box, id = ++bakes;
    if (!scene.imageProcessingConfiguration.applyByPostProcess || !box.subMeshes.every((subMesh) => material.isReadyForSubMesh(box, subMesh))) return;
    const probe = newProbe(scene), drawn = probe.cubeTexture;
    probe.renderList.push(box);
    probe.position.copyFrom(scene.activeCamera?.globalPosition ?? probe.position);
    while (!readyInPasses(drawn, box)) await new Promise((resolve) => setTimeout(resolve, 16));
    if (id !== bakes || !box) { probe.dispose(); return; }
    // The box follows the active camera (infiniteDistance), whose matrix this frame may have been placed for another view.
    box.computeWorldMatrix(true);
    const render = (type) => { setRayType(scene, type); try { drawn.render(); } finally { setRayType(scene, RAY_TYPE.CAMERA); } };
    const lightPath = material.attachedBlocks.some((block) => block.idname === 'ShaderNodeLightPath');
    // The world unclamped first, for the sun EEVEE takes out of it above its Sun Threshold (overrides/babylon/world-sun.js).
    render(RAY_TYPE.CAMERA);
    // Read in this frame, before the probe's own draws: a frame between them changes what it draws.
    const sun = cubeSun(drawn, material.blenderProbeClamp?.[0]);
    render(lightPath ? RAY_TYPE.DIFFUSE : RAY_TYPE.GLOSSY);
    const sh = cubeHarmonics(drawn);
    if (lightPath) render(RAY_TYPE.GLOSSY);
    box.metadata.baked = true;
    const polynomial = await sh;
    if (id === bakes) onSun(await sun, material.blenderWorldSun);
    await new HDRFiltering(scene.getEngine()).prefilter(drawn);
    if (id === bakes) {
      const filtered = drawn.getInternalTexture();
      filtered.incrementReferences();
      texture._texture?.dispose();
      Object.assign(texture, { _texture: filtered, lodGenerationScale: drawn.lodGenerationScale, lodGenerationOffset: drawn.lodGenerationOffset, _prefiltered: true });
      texture.sphericalPolynomial = polynomial;
      onTexture(texture);
    }
    probe.dispose();
  };
  return {
    texture,
    get baked() { return !!texture.getInternalTexture(); },
    set(material) {
      if (box?.material === material) return;
      box?.dispose(false, false);
      box = null;
      onSun(null);
      if (!material) return;
      box = MeshBuilder.CreateBox('__worldNodes', { size: 2 }, scene);
      Object.assign(box, { material, infiniteDistance: true, isPickable: false, applyFog: false, doNotSerialize: true, alwaysSelectAsActiveMesh: true, layerMask: 0,
        metadata: { editable: false, baked: false } });
    },
    // Per view: shown where it is rendered; the probe drawn before the next frame of one in scene linear colors.
    show(rendered, linear) {
      if (!box) return;
      box.layerMask = rendered ? SHOWN : 0;
      if (rendered && linear && !box.metadata.baked && !baking) baking = scene.onBeforeRenderObservable.addOnce(() => { if (box) bake(); else baking = null; });
    },
    dispose() { box?.dispose(false, false); texture.dispose(); if (baking) scene.onBeforeRenderObservable.remove(baking); },
  };
}
// Whether a render target's passes have the shaders to draw `mesh`: a probe draws in render passes of its own, whose
// shaders compile apart from the views'; drawn before they are ready, it holds only its clear color.
export function readyInPasses(target, mesh) {
  const engine = mesh.getEngine(), current = engine.currentRenderPassId;
  try {
    return target.renderPassIds.every((pass) => {
      engine.currentRenderPassId = pass;
      return mesh.subMeshes.every((subMesh) => mesh.material.isReadyForSubMesh(mesh, subMesh));
    });
  } finally { engine.currentRenderPassId = current; }
}
const newProbe = (scene) => uprightProbe('__worldNodesProbe', 256, scene);

// A studio light's image as a sky box around the view, in Babylon's background material (its blur sampling the
// image's filtered mips), the image read in the sky box's own mode (a copy).
function skyOf(scene, light) {
  const reflectionTexture = Object.assign(light.clone(), { coordinatesMode: Texture.SKYBOX_MODE });
  const material = Object.assign(new BackgroundMaterial('__lookdevSky', scene), { reflectionTexture, backFaceCulling: false, enableNoise: false });
  const box = MeshBuilder.CreateBox('__lookdevSky', { size: 1000 }, scene);
  return Object.assign(box, { material, infiniteDistance: true, ignoreCameraMaxZ: true, isPickable: false, applyFog: false, doNotSerialize: true, metadata: { editable: false, light } });
}
