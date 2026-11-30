// File > Export's options: one schema, the source of their defaults and types. A value that does not parse is repaired to
// its default with a warning, as readIR repairs an IR (runtime/ir.js).
import * as z from 'zod/mini';
import { RUNTIMES } from '../runtimes/runtimes.js';

// The GPU engine a package's page is made for: [identifier, name, description], as an EnumProperty's items.
export const TARGETS = [
  ['BOTH', 'WebGPU or WebGL 2', 'The page creates a WebGPU engine where the browser has WebGPU, else a WebGL 2 one, and ships the overrides of both'],
  ['WEBGPU', 'WebGPU', 'The page creates a WebGPU engine only, with the adapter\'s limits its materials need'],
  ['WEBGL2', 'WebGL 2', 'The page creates a WebGL 2 engine only, and ships no WebGPU overrides of its own'],
];

// What a package holds: [identifier, name, description]. Selected Objects is Blender's glTF exporter's use_selection.
export const SCOPES = [
  ['SCENE', 'Scene', "The whole scene with its settings: load(engine) builds it in a scene of its own"],
  ['SELECTED', 'Selected Objects', "The selected objects and what they need, without the scene's world, camera effects or compositor: load({ scene }) adds them to a scene of yours, as a .glb's"],
];

// Where the control panel's links load Babylon's Inspector and node editors from: [identifier, name, description].
export const DEV_TOOLS = [
  ['CDN', "Babylon's CDN", "The editors load from Babylon's CDN when a link is followed; the page itself stays offline"],
  ['PACKAGE', 'In the Package', "The package ships Babylon's editors in bylonder-dev-tools/ (about 7 MB), so they open offline"],
];

// How the viewer moves the view of a package's page (runtime/control-panel-camera.js): [identifier, name, description].
export const NAVIGATION = [
  ['FIXED', 'Fixed', 'The authored camera as exported'],
  ['ORBIT', 'Orbit', "Turns around a point ahead with Babylon's ArcRotateCamera: drag to turn, wheel or pinch to zoom, right drag or two fingers to pan"],
  ['FLY', 'Fly', "Moves freely with Babylon's UniversalCamera: drag to look, W A S D or the arrows to move, E and Q up and down"],
  ['WALK', 'Walk', "Walks at eye height with gravity, stopped by the scene's meshes"],
  ['JOYSTICKS', 'Joysticks', "Flies with two virtual thumb sticks (Babylon's VirtualJoysticksCamera), offered on touch screens"],
];

// The 3D View's shadings a package's page can show (runtime/shading.js): [identifier, name, description].
export const SHADINGS = [
  ['MATERIAL', 'Material Preview', "Lit by the 3D View's studio light, or by the scene's world and lights where its Material Preview uses them"],
  ['RENDERED', 'Rendered', "The scene's world and lights, or the 3D View's studio light where its Rendered shading leaves the world out"],
];

// What the animation exports as: [identifier, name, description]. Clips are Blender's glTF exporter's Actions mode.
export const ANIMATIONS = [
  ['TIMELINE', 'Timeline', "The scene's animation as Blender plays it (actions, NLA, drivers, constraints) in one group, which the page's playhead plays"],
  ['CLIPS', 'Clips', "A group per action, named by it and evaluated alone over its frame range, played by your code (blend.play('Walk')), as a .glb's actions are"],
  ['BOTH', 'Both', "The timeline's group, and a group per action: a clip playing takes its targets from the timeline"],
];

// How clips' bone keys are compressed (clip-export.js): [identifier, name, description, error bound in mm at the end of
// a half-meter bone]. Off keeps every key exact.
export const CLIP_COMPRESSION = [
  ['OFF', 'Off', 'Every sampled key, exact (32-bit floats)', 0],
  ['FINE', '0.25 mm', 'Keys within 0.25 mm at the end of a half-meter bone, quantized', 0.25],
  ['STANDARD', '1 mm', "Keys within 1 mm at the end of a half-meter bone, quantized (ACL's default precision)", 1],
  ['SMALL', '4 mm', 'Keys within 4 mm at the end of a half-meter bone, quantized: the smallest clips', 4],
];

// `fallback`: the default, or a function making it (a fresh object each time).
const repaired = (name, schema, fallback) => {
  const made = () => (typeof fallback === 'function' ? fallback() : fallback);
  return z.catch(z._default(schema, made), ({ value }) => {
    console.warn(`Export option ${name}: ${JSON.stringify(value)} is not valid, ${JSON.stringify(made())} used`);
    return made();
  });
};
// A runtime (runtimes.js RUNTIMES) chosen at one level of the export's tree, or null: unset, inherited from the level above.
const chosen = (name) => repaired(name, z.nullable(z.enum(Object.keys(RUNTIMES))), null);
const FeatureRuntimes = z.object({
  /** for every instance of the feature */
  runtime: chosen('runtime'),
  /** by instance name (the name of the struct the feature lives on, runtimes.js) */
  instances: repaired('instances', z.record(z.string(), chosen('instance runtime')), () => ({})),
});

// A branch of the scene (docs/features/import-export.md): run in the page, its evaluated result frozen into the package,
// or left out. [identifier, name, description], as an EnumProperty's items.
export const BRANCH_STATES = [
  ['LIVE', 'Live', 'Runs in the page, with the code it needs shipped'],
  ['BAKED', 'Baked', 'Its evaluated result frozen into the package: no code of its own shipped'],
  ['OFF', 'Off', 'Left out of the package'],
];
// The states each branch offers, by branch id.
export const BRANCHES = { modifiers: ['LIVE', 'BAKED'], geometryNodes: ['LIVE', 'BAKED'], curves: ['LIVE', 'OFF'], volumes: ['LIVE', 'OFF'],
  postProcessing: ['LIVE', 'OFF'], compositor: ['LIVE', 'BAKED', 'OFF'] };
const branchState = (name) => repaired(name, z.nullable(z.enum(BRANCH_STATES.map(([id]) => id))), null);
const Branch = z.object({
  /** for every instance of the branch */
  state: branchState('state'),
  /** by instance name (an object's, for a modifier stack) */
  instances: repaired('instances', z.record(z.string(), branchState('instance state')), () => ({})),
});
/** The state File > Export's options set for a branch's instance: set on the instance, else on the branch, else for every
 * branch (`branchState`); null: its default, also when the state chosen is one the branch does not offer. */
export function chosenState({ branchState = null, branches = {} }, id, instance) {
  const set = branches[id], state = set?.instances?.[instance] ?? set?.state ?? branchState;
  return BRANCHES[id].includes(state) ? state : null;
}

// Keys per second a baked animation is sampled at (sampling.js), or null: inherited from the level above, the scene's
// frame rate at the top.
const rate = (name) => repaired(name, z.nullable(z.number().check(z.positive())), null);
const SampleRate = z.object({
  /** for every animated object */
  rate: rate('rate'),
  /** by object name */
  instances: repaired('instances', z.record(z.string(), rate('instance rate')), () => ({})),
});

export const ExportOptionsSchema = z.object({
  /** what the package holds (SCOPES) */
  scope: repaired('scope', z.enum(SCOPES.map(([id]) => id)), 'SCENE'),
  /** materials with Bylonder's EEVEE extensions, as Babylon's blocks */
  /** a package's scene.bin uncompressed, for a host that compresses it */
  hostCompression: repaired('hostCompression', z.boolean(), false),
  /** a package's animation sampled per frame where Babylon cannot play its F-Curves, instead of run as F-Curves in the page */
  bakeAnimation: repaired('bakeAnimation', z.boolean(), false),
  /** skeletons with only the bones that skin (skeleton-export.js) */
  /** what the animation exports as (ANIMATIONS): the timeline's group, a group per action (clips), or both */
  animations: repaired('animations', z.enum(ANIMATIONS.map(([id]) => id)), 'TIMELINE'),
  /** how clips' bone keys are compressed (CLIP_COMPRESSION) */
  clipCompression: repaired('clipCompression', z.enum(CLIP_COMPRESSION.map(([id]) => id)), 'STANDARD'),
  /** keys per second of what is baked (sampled), for every object and by object name; unset, the scene's frame rate */
  sampleRate: repaired('sampleRate', SampleRate, () => ({ rate: null, instances: {} })),
  /** a package's modules as one bundle with Babylon's (bundle.js), else as ES modules importing Babylon's; unset, bundled for the Scene, not for Selected Objects, which load into a page's own Babylon */
  bundle: repaired('bundle', z.nullable(z.boolean()), null),
  /** the bundle minified */
  minify: repaired('minify', z.boolean(), true),
  /** a package's page shows a control panel of its controls (runtime/control-panel.js) */
  controlPanel: repaired('controlPanel', z.boolean(), true),
  /** a WebGL 2 page's canvas presents straight to the screen, past the browser's compositor queue (desynchronized) */
  lowLatency: repaired('lowLatency', z.boolean(), true),
  /** how the viewer moves the view when the page opens (NAVIGATION) */
  navigation: repaired('navigation', z.enum(NAVIGATION.map(([id]) => id)), 'FIXED'),
  /** the navigation modes the panel offers, by identifier; one left out is offered */
  navigationModes: repaired('navigationModes', z.record(z.enum(NAVIGATION.map(([id]) => id)), z.boolean()), () => ({})),
  /** the shading the page opens with (SHADINGS) */
  shading: repaired('shading', z.enum(SHADINGS.map(([id]) => id)), 'RENDERED'),
  /** the shadings the package ships, by identifier, each with the 3D View's settings for it */
  shadings: repaired('shadings', z.object({ MATERIAL: z._default(z.boolean(), false), RENDERED: z._default(z.boolean(), true) }), () => ({ MATERIAL: false, RENDERED: true })),
  /** where the panel's links to Babylon's editors load them from (DEV_TOOLS) */
  devTools: repaired('devTools', z.enum(DEV_TOOLS.map(([id]) => id)), 'CDN'),
  /** the GPU engine a package's page creates (TARGETS) */
  target: repaired('target', z.enum(TARGETS.map(([id]) => id)), 'BOTH'),
  /** the runtime every feature instance exports with; null: each its own (docs/runtimes.md) */
  runtime: chosen('runtime'),
  /** type keys of the units the page registers itself (`modifier:SIMPLE_DEFORM`, `node:ShaderNodeMath`, a key ending in * a prefix), which the package ships none of (unit-manifest.js) */
  replace: repaired('replace', z.array(z.string()), () => []),
  /** by runtimes.js feature id, overriding `runtime` for that feature and its instances */
  runtimes: repaired('runtimes', z.record(z.string(), repaired('feature runtimes', FeatureRuntimes, () => ({ runtime: null, instances: {} }))), () => ({})),
  /** the state of every branch (BRANCH_STATES); null: each its own */
  branchState: branchState('branchState'),
  /** by BRANCHES id, overriding `branchState` for that branch, each branch's state and its instances' (BRANCH_STATES) */
  branches: repaired('branches', z.record(z.string(), repaired('branch', Branch, () => ({ state: null, instances: {} }))), () => ({})),
});

/** The options given, with defaults filled and what does not parse repaired. */
export function exportOptions(options = {}) {
  const parsed = z.parse(ExportOptionsSchema, options);
  return { ...parsed, bundle: parsed.bundle ?? parsed.scope === 'SCENE' };
}

