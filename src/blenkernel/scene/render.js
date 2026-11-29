import { createRenderEngine, readAuthoredRender } from './render-babylon.js';

// Render settings of the Scene, shaped like Blender's scene.render, scene.eevee, scene.view_settings and
// scene.display_settings. Document slice "render"; saved as a diff from the code-built scene.
// Post effects Blender does in the compositor (bloom/glare, vignette, grain) belong to the Compositor, not here.
export const renderDefaults = {
  render: {
    engine: 'BABYLON', useMotionBlur: false, motionBlurShutter: 0.5,
    // Output properties (Blender: Properties > Output, scene.render.*)
    resolutionX: 1920, resolutionY: 1080, resolutionPercentage: 100,
    // Post Processing > Sequencer: with strips in the edit, renders output the edit instead of the camera.
    useSequencer: true,
  },
  eevee: { taaSamples: 16, taaRenderSamples: 64, useRaytracing: false, rayTracingMethod: 'SCREEN', screenTraceQuality: 0.25, screenTraceThickness: 0.5, traceMaxRoughness: 0.5, shadowRayCount: 1,
    // Raytracing > Fast GI Approximation, as Blender's defaults.
    useFastGi: true, fastGiMethod: 'GLOBAL_ILLUMINATION', fastGiDistance: 0, fastGiResolution: '2', fastGiStepCount: 8, fastGiRayCount: 2, fastGiQuality: 0.25,
    fastGiThicknessNear: 0.1, fastGiBias: 0.05,
    // Clamping > Surface Direct Light, and the scene's Direct and Indirect Light Strength (draw/light-contribution.js).
    clampSurfaceDirect: 0, directLightIntensity: 1, indirectLightIntensity: 1,
    // Render > Shadows (runtime/shadow-maps.js).
    useShadows: true, shadowResolutionScale: 1 },
  viewSettings: { viewTransform: 'STANDARD', look: 'NONE', exposure: 0, gamma: 1 },
  displaySettings: { displayDevice: 'sRGB' },
};
// Animatable render properties, as paths relative to the scene (Blender: scene.view_settings.exposure etc.).
export const renderChannels = [['viewSettings.exposure', 'Exposure'], ['viewSettings.gamma', 'Gamma'], ['render.motionBlurShutter', 'Shutter'], ['eevee.screenTraceThickness', 'Thickness'], ['eevee.fastGiDistance', 'Fast GI Distance']];
const clone = value => JSON.parse(JSON.stringify(value));
const resolve = (state, path) => { const keys = path.split('.'), key = keys.pop(); return { owner: keys.reduce((o, k) => o?.[k], state), key }; };
export const getRenderPath = (state, path) => { const { owner, key } = resolve(state, path); return owner?.[key]; };
// Output size in pixels: resolution times percentage, like Blender's render size.
export const outputSize = render => ({ width: Math.max(4, Math.round(render.resolutionX * render.resolutionPercentage / 100)), height: Math.max(4, Math.round(render.resolutionY * render.resolutionPercentage / 100)) });

export function createRenderSettings(world, { commit = () => {}, authored = {} } = {}) {
  const { scene, animation } = world;
  const listeners = new Set();
  const emit = () => listeners.forEach(fn => fn());
  const engine = createRenderEngine(scene, { dof: (camera) => world.mainSync?.cameraDof(camera) ?? null, displayTransform: () => world.mainSync?.displayLut() ?? null });
  // The cameras of views in Rendered shading, and of those in Material Preview, which draw through a film as EEVEE's.
  let cameras = new Set(), previews = new Set();
  // Code sets render settings through the SDK's renderSettings, and view settings also through Babylon's image processing.
  const fromCode = { ...authored, viewSettings: { ...readAuthoredRender(scene), ...authored.viewSettings } };
  const baseline = clone(Object.fromEntries(Object.entries(renderDefaults).map(([group, values]) => [group, { ...values, ...fromCode[group] }])));
  let state = clone(baseline);
  const render = () => engine.render(state, { cameras: new Set([...cameras, ...previews]) });
  for (const [path, label] of renderChannels) animation.register({ id: 'scene', path, label, group: 'Scene', get: () => getRenderPath(state, path), set: v => { const { owner, key } = resolve(state, path); owner[key] = v; render(); } });
  render();
  return {
    get state() { return state; },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    // Cameras of the views in Rendered shading.
    get renderedCameras() { return [...cameras]; },
    // The view about to render ({ rendered, sceneLinear, background }). Cheap; per view.
    setView: (view) => engine.setView(view),
    sceneImageProcessing: () => engine.sceneImageProcessing(),
    film: (camera) => engine.film(camera),
    display: (camera) => engine.display(camera),
    resetFilms: () => engine.resetFilms(),
    // Whether every rendered view's film holds all its samples.
    converged: () => engine.converged(),
    // The cameras of the views in Rendered shading and in Material Preview.
    setRenderedCameras(list, previewList = []) {
      const same = (a, b) => a.size === b.size && [...a].every(c => b.has(c)), next = new Set(list), nextPreviews = new Set(previewList);
      if (same(next, cameras) && same(nextPreviews, previews)) return;
      cameras = next; previews = nextPreviews; render();
    },
    set(path, value, finish = true) {
      const { owner, key } = resolve(state, path);
      owner[key] = value; render();
      if (finish) { emit(); commit(); }
    },
    capture() {
      const out = Object.fromEntries(Object.keys(baseline).map(k => [k, Object.fromEntries(Object.entries(state[k]).filter(([f, v]) => JSON.stringify(v) !== JSON.stringify(baseline[k][f])))]).filter(([, v]) => Object.keys(v).length));
      return Object.keys(out).length ? clone(out) : undefined;
    },
    apply(saved = {}) {
      const next = Object.fromEntries(Object.keys(baseline).map(k => [k, { ...clone(baseline[k]), ...saved[k] }]));
      if (JSON.stringify(next) === JSON.stringify(state)) return;
      state = next; render(); emit();
    },
    dispose() { engine.dispose(); listeners.clear(); },
  };
}
