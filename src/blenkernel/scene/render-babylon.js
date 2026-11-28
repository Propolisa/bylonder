import { Camera, Constants, DepthOfFieldEffectBlurLevel, ImageProcessingConfiguration, SSAO2RenderingPipeline, SSRRenderingPipeline } from '@babylonjs/core';
import { withSeededRandom } from '../../overrides/babylon/seeded-random.js';
import { markImageProcessingDirty } from '../../overrides/babylon/image-processing-dirty.js';
import { SceneLinearPipeline } from '../../overrides/babylon/scene-linear-pipeline.js';
import '../../overrides/babylon/chromatic-aberration-size.js';
import '../../overrides/babylon/environment-probe.js';
import { createFilm, filmSample } from '../../render/film.js';
import { createFastGI } from '../../draw/fast-gi.js';
import { cameraVolumes } from '../../draw/volumes.js';
import { scaleTracedReflections } from '../../draw/light-contribution.js';
import { traceMaxRoughness } from '../../overrides/babylon/ssr-max-roughness.js';
import { setScreenRefraction } from '../../draw/screen-refraction.js';
import { cameraSubsurface } from '../../draw/subsurface.js';
import { eeveeParity, eeveeTraceRoughness } from '../../draw/eevee-parity.js';
import { createDisplayTransform, setDisplaySettings } from '../../render/display-transform.js';
import { displayedViewSettings } from '../../render/view-settings.js';

// EEVEE's Fast GI as draw/fast-gi.js takes it, where the view draws it (Raytracing on, EEVEE Parity on), else null.
const fastGIOf = (e, scene) => (e.useRaytracing && e.useFastGi && ['AMBIENT_OCCLUSION_ONLY', 'GLOBAL_ILLUMINATION'].includes(e.fastGiMethod) && eeveeParity(scene)
  ? { method: e.fastGiMethod, distance: e.fastGiDistance, quality: e.fastGiQuality, bias: e.fastGiBias, thicknessNear: e.fastGiThicknessNear, stepCount: e.fastGiStepCount,
    rayCount: e.fastGiRayCount, resolution: Number(e.fastGiResolution) } : null);

// Babylon adapter for render settings. The only code that writes scene.imageProcessingConfiguration
// tone mapping/exposure/contrast or creates render-engine effects. Effects are attached per camera, only to the
// cameras of views in Rendered shading (like EEVEE in Blender's viewport), so views with
// different shading render side by side without rebuilding anything.
// Effects that need scene geometry (Raytracing) read Babylon's geometry buffer renderer, which renders
// for whichever camera the scene renders through, never its prepass renderer: the prepass is one scene-wide switch
// that routes every camera's draw into its targets, so views without these effects would never reach their canvas.
// `ocioView`: Blender's view transform (its OCIO config's view) nearest to each: Babylon's ACES is the fit of ACES 1's
// output transform, its Standard tone map a filmic curve.
export const viewTransforms = {
  STANDARD: { label: 'Standard', ocioView: 'Standard', apply: ip => { ip.toneMappingEnabled = false; } },
  KHR_PBR_NEUTRAL: { label: 'Khronos PBR Neutral', ocioView: 'Khronos PBR Neutral', apply: ip => { ip.toneMappingEnabled = true; ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL; } },
  ACES: { label: 'ACES', ocioView: 'ACES 1.3', apply: ip => { ip.toneMappingEnabled = true; ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_ACES; } },
  BABYLON_STANDARD: { label: 'Babylon Standard', ocioView: 'Filmic', apply: ip => { ip.toneMappingEnabled = true; ip.toneMappingType = ImageProcessingConfiguration.TONEMAPPING_STANDARD; } },
};
// Blender's contrast looks, as Babylon image processing contrast.
export const looks = { NONE: ['None', 1], VERY_LOW_CONTRAST: ['Very Low Contrast', 0.6], LOW_CONTRAST: ['Low Contrast', 0.8], MEDIUM_LOW_CONTRAST: ['Medium Low Contrast', 0.9], MEDIUM_HIGH_CONTRAST: ['Medium High Contrast', 1.1], HIGH_CONTRAST: ['High Contrast', 1.2], VERY_HIGH_CONTRAST: ['Very High Contrast', 1.4] };
// A view transform or look as a .blend names it (Blender's OCIO names, AgX among them) or as Bylonder keys it; AgX,
// which Babylon lacks, takes the filmic curve nearest to it.
const OCIO_VIEWS = { AgX: 'BABYLON_STANDARD', 'Filmic Log': 'BABYLON_STANDARD', 'False Color': 'STANDARD', Raw: 'STANDARD' };
export const viewTransformOf = (name) => viewTransforms[name] ?? viewTransforms[OCIO_VIEWS[name] ?? Object.keys(viewTransforms).find((k) => viewTransforms[k].ocioView === name)] ?? viewTransforms.STANDARD;
const contrastOf = (look) => looks[look]?.[1] ?? Object.values(looks).find(([label]) => look?.endsWith(label))?.[1] ?? 1;

export function readAuthoredRender(scene) {
  const ip = scene.imageProcessingConfiguration;
  const viewTransform = !ip.toneMappingEnabled ? 'STANDARD' : ip.toneMappingType === ImageProcessingConfiguration.TONEMAPPING_ACES ? 'ACES' : ip.toneMappingType === ImageProcessingConfiguration.TONEMAPPING_KHR_PBR_NEUTRAL ? 'KHR_PBR_NEUTRAL' : 'BABYLON_STANDARD';
  const look = Object.entries(looks).find(([, [, c]]) => Math.abs(c - ip.contrast) < 1e-6)?.[0] || 'NONE';
  return { viewTransform, look, exposure: +Math.log2(Math.max(ip.exposure, 1e-6)).toFixed(6) };
}

// The widest blur of Babylon's depth of field (its High level's kernel), in pixels.
const DOF_KERNEL = 51;
// The scene linear image between effects: in 8 bits the darks band.
const HALF_FLOAT = Constants.TEXTURETYPE_HALF_FLOAT;

// dof(camera): its depth of field as Blender's camera has it ({ focusDistance in meters, fStop, lens in millimeters }), or null.
// displayTransform(): Blender's display transform of the scene as a color grading lattice (render/display-lut.js), or null
// while there is none: the view transform and look are then Babylon's nearest tone map and contrast.
export function createRenderEngine(scene, { dof = () => null, displayTransform = () => null } = {}) {
  const attached = new Map(); // camera -> { key, effects }
  const usesGeometry = effects => !!(effects.ssao || effects.ssr || effects.fastGI);
  const ownGeometryBuffer = !scene.geometryBufferRenderer;
  // The geometry buffer renders per camera; only cameras with effects that read it need it filled. A camera observer
  // leaves the scene's render observers to user code, which keeps the views rendering (main.js).
  const gateGeometryBuffer = scene.onBeforeCameraRenderObservable.add((camera) => {
    const buffer = scene.geometryBufferRenderer, effects = attached.get(camera)?.effects;
    if (buffer && ownGeometryBuffer) buffer.renderList = effects && usesGeometry(effects) ? null : [];
  });
  // Blender's depth of field on a camera that has it (EEVEE draws it through the camera and in renders) as Babylon's,
  // its circle of confusion in pixels as Blender's: a millimeter of it on the sensor is the focal length in pixels over
  // the lens's, which the blur's widest kernel spans.
  const focus = scene.onBeforeCameraRenderObservable.add((camera) => {
    const pipeline = attached.get(camera)?.effects.pipeline;
    if (!pipeline) return;
    const settings = camera.mode === Camera.PERSPECTIVE_CAMERA ? dof(camera) : null;
    if (pipeline.depthOfFieldEnabled !== !!settings) pipeline.depthOfFieldEnabled = !!settings;
    keepDisplayLast(camera, attached.get(camera).effects.display);
    if (!settings) return;
    const focalPixels = camera.getProjectionMatrix().m[0] * scene.getEngine().getRenderWidth() * camera.viewport.width / 2;
    Object.assign(pipeline.depthOfField, { focusDistance: settings.focusDistance * 1000, fStop: settings.fStop, focalLength: settings.lens, lensSize: focalPixels / DOF_KERNEL });
  });
  // The scene linear effects (the film, Fast GI, Screen Trace, depth of field) before the display transform,
  // as EEVEE's: a pipeline that builds its post processes again appends them after it.
  const keepDisplayLast = (camera, display) => {
    const passes = camera._postProcesses.filter(Boolean);
    if (passes.at(-1) === display) return;
    camera.detachPostProcess(display);
    camera.attachPostProcess(display);
  };
  const drop = camera => {
    const entry = attached.get(camera); if (!entry) return;
    const e = entry.effects; e.pipeline?.dispose(); e.unscaleSSR?.(); e.ssr?.dispose(); e.ssao?.dispose(); e.fastGI?.dispose(); e.display.dispose(camera); e.film.dispose(); e.volumes.dispose(); e.subsurface.dispose();
    attached.delete(camera);
    if (ownGeometryBuffer && ![...attached.values()].some(a => usesGeometry(a.effects))) scene.disableGeometryBufferRenderer();
  };
  let viewportSamples = 1, view = {}, shown = { rendered: true, background: null }, eevee = {};
  setDisplaySettings(scene, () => {
    const { exposure = 0, gamma = 1 } = displayedViewSettings(view, shown.rendered);
    return { exposure, gamma, lut: displayTransform()?.log ?? null, background: shown.background };
  });
  const build = (camera, settings) => {
    const e = settings.eevee, effects = {};
    // EEVEE's film first: the samples a view accumulates (its viewport samples) in scene linear.
    effects.film = Object.assign(createFilm(scene, camera), { samples: () => viewportSamples });
    // EEVEE's volumes, resolved over the render before the film (draw/volumes.js).
    effects.volumes = cameraVolumes(scene, camera, effects.film);
    // EEVEE's subsurface scattering, first, with EEVEE Parity where a material scatters (draw/subsurface.js).
    effects.subsurface = cameraSubsurface(camera, () => eeveeParity(scene) && scene.materials.some((m) => m.blenderSubsurfaceRadius), () => effects.film.reset());
    // Babylon's pipeline manager keys pipelines by name, so each camera's pipelines need their own.
    const name = id => `__${id}:${camera.uniqueId}`;
    // Drawn in half float, displayed by its own display transform (display-transform.js), after blending, as Blender's.
    effects.pipeline = new SceneLinearPipeline(name('display'), true, scene, [camera]);
    effects.pipeline.depthOfFieldBlurLevel = DepthOfFieldEffectBlurLevel.High;
    // Post processes draw a view drawn into part of the canvas (views.js regions) on whole textures, so the geometry
    // buffer must fill whole textures too and Fast GI must not crop its result to the camera viewport.
    // EEVEE Parity: EEVEE's own Fast GI, occluding indirect light only (draw/fast-gi.js); without, Babylon's SSAO2.
    if (fastGIOf(e, scene)) effects.fastGI = createFastGI(camera, () => fastGIOf(eevee, scene), () => filmSample(scene), () => effects.film.history());
    else if (e.useRaytracing && !eeveeParity(scene)) effects.ssao = Object.assign(withSeededRandom(() => new SSAO2RenderingPipeline(name('fastGI'), scene, 0.5, [camera], true, HALF_FLOAT)), { useViewportInCombineStage: false });
    // EEVEE screen-traces every glossy surface; Babylon skips reflectivities up to its threshold, by default 0.04, the F0
    // its geometry buffer writes for every dielectric (Blender's IOR 1.5), so wet ground and glass would reflect
    // nothing. Below it, near-black metals and unlit pixels still skip the trace.
    if (e.useRaytracing && e.rayTracingMethod === 'SCREEN') {
      effects.ssr = Object.assign(new SSRRenderingPipeline(name('screenTrace'), scene, [camera], true, HALF_FLOAT), { reflectivityThreshold: 0.03 });
      effects.unscaleSSR = scaleTracedReflections(effects.ssr, scene);
    }
    // No motion blur: EEVEE blurs motion in a render (frames.js spreads its samples over the shutter), never in a view.
    if (usesGeometry(effects) && scene.geometryBufferRenderer) scene.geometryBufferRenderer.getGBuffer().ignoreCameraViewport = true;
    // Last: the view settings, whole as a rendered view displays them.
    effects.display = createDisplayTransform(name('displayTransform'), camera);
    return effects;
  };
  return {
    // cameras: the cameras of rendered views (iterable). Called when settings or view shading change, not per frame.
    render(settings, { cameras = [] } = {}) {
      const ip = scene.imageProcessingConfiguration;
      view = settings.viewSettings;
      viewTransformOf(view.viewTransform).apply(ip);
      ip.contrast = contrastOf(view.look);
      const e = settings.eevee;
      // Raytracing traces transmission in every EEVEE view, Material Preview's too (draw/screen-refraction.js).
      setScreenRefraction(scene, !!e.useRaytracing);
      viewportSamples = Math.max(1, Math.round(e.taaSamples));
      const wanted = new Set([...cameras].filter(c => c && !c.isDisposed?.()));
      for (const camera of [...attached.keys()]) if (!wanted.has(camera)) drop(camera);
      eevee = e;
      const key = [e.useRaytracing && e.rayTracingMethod === 'SCREEN', e.useRaytracing, !!fastGIOf(e, scene), eeveeParity(scene), eeveeTraceRoughness(scene)].join();
      for (const camera of wanted) {
        if (attached.get(camera)?.key !== key) { drop(camera); attached.set(camera, { key, effects: build(camera, settings) }); }
        const effects = attached.get(camera).effects;
        effects.film.reset();
        if (effects.ssao) effects.ssao.radius = e.fastGiDistance;
        if (effects.ssr) Object.assign(effects.ssr, { thickness: e.screenTraceThickness, step: Math.max(1, Math.round(1 + (1 - e.screenTraceQuality) * 7)) });
        // EEVEE Parity's Rough Reflections: no screen-traced reflection above Raytrace Max Roughness, as EEVEE.
        // Without Fast GI, EEVEE traces every surface (its Max Roughness then reads as 1).
        if (effects.ssr && eeveeTraceRoughness(scene)) traceMaxRoughness(effects.ssr, e.useFastGi ? e.traceMaxRoughness : 1);
      }
    },
    // A rendered camera's film (film.js), and every film started again (Main evaluated something new).
    film: (camera) => attached.get(camera)?.effects.film ?? null,
    // A rendered camera's display: the view transform's input (scene linear, after the render's effects) and the post
    // processes that display it, between which Blender's compositor works (compositor-cpu.js).
    display(camera) {
      const transform = attached.get(camera)?.effects.display;
      return transform?.inputTexture ? { input: transform.inputTexture, passes: [transform] } : null;
    },
    resetFilms() { for (const { effects } of attached.values()) effects.film.reset(); },
    converged: () => [...attached.values()].every(({ effects }) => effects.film.converged),
    // The view about to render: whether it is rendered (its view settings as displayedViewSettings gives them) and whether
    // it draws in scene linear, its display transform a post-process. Cheap; per view.
    setView({ rendered, sceneLinear, background = null }) {
      shown = { rendered, background };
      const ip = scene.imageProcessingConfiguration;
      if (ip.applyByPostProcess !== sceneLinear) {
        ip.applyByPostProcess = sceneLinear;
        markImageProcessingDirty(scene);
      }
      const exposure = 2 ** displayedViewSettings(view, rendered).exposure, lut = displayTransform()?.grading;
      if (!lut) { ip.exposure = exposure; return; }
      // Views whose materials apply it: exposure in scene linear, then the view transform and look (the lattice).
      Object.assign(ip, { toneMappingEnabled: false, contrast: 1, colorGradingTexture: lut.texture, colorGradingEnabled: true, exposure: exposure / lut.range });
    },
    // The scene's image processing as its view settings set it, without what a view sets for itself (setView, each
    // frame): what an export writes.
    sceneImageProcessing() {
      const ip = new ImageProcessingConfiguration();
      viewTransformOf(view.viewTransform).apply(ip);
      ip.contrast = contrastOf(view.look);
      return ip;
    },
    dispose() { for (const observer of [gateGeometryBuffer, focus]) scene.onBeforeCameraRenderObservable.remove(observer); for (const camera of [...attached.keys()]) drop(camera); },
  };
}
