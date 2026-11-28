// The page runtime's files (runtime/), which every JavaScript package carries in bylonder/.
import { deepImports } from './babylon-modules.js';
import { DEV_TOOLS } from './runtime/dev-tools.js';
import native from './runtime/native/files.json' with { type: 'json' };

const declared = (...names) => names.flatMap((name) => [`${name}.js`, `${name}.d.ts`]);
// The character animation system (runtime/character/), for a scene.js that exports it (a scene with an armature).
export const CHARACTER_FILES = declared(...['api', 'names', 'core', 'pose-api', 'roles', 'movement', 'collision', 'input', 'contacts', 'locomotion', 'camera', 'sound', 'rootmotion', 'clip', 'pose', 'rig', 'procedural', 'mirror', 'quality', 'collections', ...['index', 'aim', 'feet', 'gaze', 'impact', 'lean', 'limbs', 'reach', 'space', 'springs', 'breathe', 'eyes'].map((n) => `effects/${n}`)].map((n) => `character/${n}`));
// The game framework (runtime/game/), which a package carries when its scene.js runs game code.
export const GAME_FILES = [...declared(...['define', 'world', 'blend-host', 'input', 'character', 'physics', 'run'].map((n) => `game/${n}`)), 'game/names.d.ts'];
export const RUNTIME_FILES = [...declared('blend-scene', 'collections', 'playhead', 'clips', 'buffers', 'world', 'scheduler', 'ready', 'skin-skeleton', 'ir', 'units', 'mesh', 'ortho-scale', 'zod', 'asset', 'scene-loader', 'dual-quaternion-skinning', 'tiled-images', 'scene-tables', 'shared-resources', 'package-modules', 'camera-effects', 'film', 'sockets', 'attributes', 'shader-host', 'node-code', 'node-materials', 'axes', 'texels', 'shadow-maps', 'halton', 'statics'), 'ir.schema.json', 'implementations.json', 'LICENSE.md'];
// GPL's notice and text, beside Blender's code in a package (src/ paths).
const NOTICE = { 'LICENSE.md': 'io_scene_babylon/blender-code.LICENSE.md', COPYING: '../LICENSES/GPL-3.0-or-later.txt' };
// Stopgap: the scene module stands in as a package's Geometry Nodes kernels (its gn_* entry points, one node a call)
// until a module of their own is built; point this at it to swap.
export const GEOMETRY_NODES_KERNELS = 'bmesh/bmesh.wasm';
// The clean-room driver units (runtime/drivers/), which the driver and pose implementations run.
const DRIVER_UNITS = ['driver', 'expression', 'fcurve', 'float32', 'rotation-reading'].flatMap((n) => declared(`drivers/${n}`));
// Each implementation an IR's entities name: its runtime/ files, in bylonder/ when an entity runs on it, and the folder
// of Blender's code it loads, its files from src/ (GPL-3.0-or-later).
export const EVALUATOR_FILES = {
  driver: { runtime: [...declared('driver-evaluator'), ...DRIVER_UNITS] },
  fcurve: { runtime: [...declared('fcurve-evaluator'), ...declared('drivers/fcurve')] },
  constraints: { runtime: declared('constraints-evaluator') },
  pose: { runtime: [...declared('pose-constraints', 'constraints-evaluator'), ...DRIVER_UNITS] },
  'pose-kernels': { runtime: [...declared('pose-kernels', 'pose-constraints', 'constraints-evaluator'), ...DRIVER_UNITS], folder: 'bylonder-constraints',
    files: { 'constraints.js': 'io_scene_babylon/polyfill/constraints-kernels.bundle.js', 'constraints.wasm': 'constraints/constraints.wasm' } },
  // The clean room's rig runtime (MIT), in bylonder/ beside the page's own files.
  'native-rig': { runtime: [...declared('native-solve', 'native-rig', 'pose-constraints', 'constraints-evaluator'), ...DRIVER_UNITS, ...native.files.map((f) => `native/${f}`), 'native/files.json'] },
  modifiers: { runtime: declared('modifiers-evaluator'), folder: 'bylonder-modifiers',
    files: { 'modifiers-worker.js': 'io_scene_babylon/polyfill/modifiers-worker.bundle.js', 'modifiers.wasm': 'modifiers/modifiers.wasm' } },
  'geometry-nodes': { runtime: [...declared('geometry-nodes-evaluator'), ...['index', 'evaluator', 'geometry', 'convert', 'kernels'].flatMap((n) => declared(`geometry-nodes/${n}`))],
    folder: 'bylonder-geometry-nodes',
    files: { 'kernels.js': 'io_scene_babylon/polyfill/geometry-nodes-kernels.bundle.js', 'geometry-nodes.wasm': GEOMETRY_NODES_KERNELS } },
  grease_pencil: { runtime: declared('grease-pencil') },
  curves: { runtime: declared('curves'), folder: 'bylonder-curves', files: { 'curves.js': 'draw/curves-blocks.js' } },
  pointcloud: { runtime: declared('pointclouds'), folder: 'bylonder-pointclouds', files: { 'pointcloud.js': 'draw/pointcloud.js' } },
};
// GPL's notice and text in a folder of a package: [package path, src/ path].
export const noticeFiles = (folder) => Object.entries(NOTICE).map(([name, from]) => [`${folder}/${name}`, from]);
// The per-node shader kernels made at export from Blender's GLSL (node-material-export.js materialKernels).
export const NODE_KERNELS = 'bylonder-nodes/nodes.js';
// EEVEE's volume passes and blocks, the app's (polyfill/volumes.js), for a package that draws volumes (volumes-export.js).
const VOLUMES = { folder: 'bylonder-volumes', files: { 'volumes.js': 'io_scene_babylon/polyfill/volumes.bundle.js' } };
// The app's node material blocks (polyfill/node-materials.js), for a package whose page builds its node materials.
const NODE_MATERIALS = { folder: 'bylonder-materials', files: { 'materials.js': 'io_scene_babylon/polyfill/node-materials.bundle.js' } };
export const NODE_MATERIALS_FILE = `${NODE_MATERIALS.folder}/materials.js`;
// EEVEE's light specular for the page's PBR materials, as the app gives its own (blenkernel/light/area-specular.js).
export const AREA_SPECULAR = 'bylonder-area-specular/area-specular.js';
// Glare's Fog Glow kernel, Blender's, for a composite whose plans convolve with it (compositor/fog-glow.js).
export const FOG_GLOW = 'bylonder-fog-glow/fog-glow.js';
// Blender's icons the control panel's Collections view draws (scripts/panel-icons.mjs).
export const PANEL_ICONS = 'bylonder-icons/icons.js';
// A package's files (scene.js, scene.ir.json) as text, or the IR's alone.
const text = (files) => (typeof files === 'string' ? files : `${files['scene.ir.json'] ?? ''}${files['scene.js'] ?? ''}`);
const evaluatorsOf = (files) => Object.entries(EVALUATOR_FILES).filter(([name]) => text(files).includes(`"implementation":"${name}"`)).map(([, e]) => e);
// The folders of Blender's code a package with these files ships, and their files: [package path, src/ path].
const withFolders = (files) => [...evaluatorsOf(files), ...[VOLUMES, NODE_MATERIALS].filter((e) => text(files).includes(`${e.folder}/`))];
// The package's manifest of units (unit-manifest.js), beside scene.js.
export const UNITS_FILE = 'units.json';
// Whether a GPL file ships: while a unit the manifest does not replace uses it, or always for a package without one.
const shipping = (files) => {
  const manifest = typeof files === 'object' && files[UNITS_FILE];
  if (!manifest) return () => true;
  const used = new Set(Object.values(JSON.parse(manifest).units).filter((u) => !u.replaced).flatMap((u) => u.files));
  return (path) => used.has(path);
};
const folderPaths = ({ folder, files: own }) => Object.entries(own).map(([name, from]) => [`${folder}/${name}`, from]);
export const gplFolders = (files) => {
  const ships = shipping(files);
  return withFolders(files).filter((e) => e.folder && folderPaths(e).some(([path]) => ships(path))).map((e) => e.folder);
};
export const gplFiles = (files) => {
  const ships = shipping(files);
  const own = withFolders(files).filter((e) => e.folder).flatMap(folderPaths)
    .concat([AREA_SPECULAR, FOG_GLOW, PANEL_ICONS].filter((path) => text(files).includes(path)).map((path) => [path, SOURCES[path]])).filter(([path]) => ships(path));
  const kernels = text(files).includes(NODE_KERNELS) && ships(NODE_KERNELS) ? [NODE_KERNELS] : [];
  return [...own, ...[...new Set([...own.map(([path]) => path), ...kernels].map((path) => path.split('/')[0]))].flatMap(noticeFiles)];
};
// Bylonder's overrides of Babylon and WebGPU (src/overrides/), which a package carries in bylonder/overrides/ when its
// scene.js or runtime files import them, and how a runtime file imports one there.
const OVERRIDES = ['webgpu/float-world-cube', 'webgpu/derivative-uniformity', 'webgpu/reserved-names', 'webgpu/samplers', 'webgpu/maximum-limits', 'webgpu/missing-attributes', 'webgpu/depth-metric-varyings', 'webgpu/vertex-light-blocks', 'webgpu/pbr-from-glsl', 'babylon/area-light-parse', 'babylon/pbr-block-area-lights', 'babylon/camera-quaternion', 'babylon/god-rays-parse', 'babylon/pipeline-effects', 'babylon/linear-image-processing', 'babylon/chromatic-aberration-size', 'babylon/geometry-gamma-albedo', 'babylon/environment-probe', 'babylon/lit-side-normal-bias', 'babylon/srgb-texture-parse', 'babylon/light-reach', 'babylon/clustered-lights', 'babylon/cube-harmonics', 'babylon/world-probe', 'babylon/soft-sun', 'babylon/sun-cascades', 'babylon/transparent-shadow', 'babylon/shadow-map-complete'];
const declaredOverrides = (names) => names.flatMap((name) => [`${name}.js`, `${name}.d.ts`]);
export const OVERRIDE_FILES = declaredOverrides(OVERRIDES);
// The overrides a package's files (scene.js and its runtime files) import: [package path, src/ path].
export const packageOverrides = (files) => {
  const code = Object.values(files).filter((data) => typeof data === 'string').join('\n');
  return declaredOverrides(OVERRIDES.filter((name) => code.includes(`overrides/${name}.js'`))).map((name) => [`bylonder/overrides/${name}`, `overrides/${name}`]);
};
export const packagedRuntime = (text) => text.replaceAll("'../../overrides/", "'./overrides/");
// The scheduler's implementations but those a package does not ship, so that a bundler finds every module it names.
const shippedEvaluators = (text, files) => text.replace(/^ +'?[\w-]+'?: .*import\('\.\/([\w-]+\.js)'\).*\n/gm, (line, file) => (`bylonder/${file}` in files ? line : ''));
// A package's files as it ships them: its modules import @babylonjs/core module by module (babylon-modules.js).
export const packagedModules = (files) => Object.fromEntries(Object.entries(files).map(([path, data]) => {
  if (!path.endsWith('.js')) return [path, data];
  const code = deepImports(String(data));
  return [path, path === 'bylonder/scheduler.js' ? shippedEvaluators(code, files) : code];
}));
// A bundled package's chunks (bundle.js), and Babylon's GLSL to WGSL compilers a bundled WebGPU page carries.
export const CHUNKS = 'bundle', COMPILER_FOLDER = `${CHUNKS}/webgpu`;
// Babylon's assets a page loads (its area lights' LTC table), beside scene.js as the app serves them.
export const BABYLON_ASSETS = 'babylon-assets', AREA_LIGHTS_LTC = `${BABYLON_ASSETS}/areaLights/areaLightsLTC.bin`;
// Files the app serves from public/ (scripts/babylon-assets.mjs) that a package ships where scene.js names their
// folder: [package path, the app's path].
const APP_FILES = [...['glslang.js', 'glslang.wasm', 'twgsl.js', 'twgsl.wasm'].map((name) => [`${COMPILER_FOLDER}/${name}`, `webgpu/${name}`]), [AREA_LIGHTS_LTC, AREA_LIGHTS_LTC]];
// Babylon's editors with their notices, for a page whose control panel loads them from the package (Editors: In the Package).
const DEV_TOOL_FILES = [...Object.values(DEV_TOOLS).flatMap((path) => (path.startsWith('gui/') ? [path] : [path, `${path}.LICENSE.txt`])), 'LICENSE.md']
  .map((path) => [`bylonder-dev-tools/${path}`, `bylonder-dev-tools/${path}`]);
export const appFiles = (files) => [...APP_FILES.filter(([path]) => String(files['scene.js']).includes(path.slice(0, path.lastIndexOf('/') + 1))),
  ...(String(files['scene.js']).includes('"tools":"PACKAGE"') ? DEV_TOOL_FILES : [])];
// The blocks library and Bylonder's extensions of Babylon, by package path: runtime/ files a package ships beside its
// scene.js only when it imports them.
export const BLOCK_FILES = { 'bylonder-blocks.js': 'blocks.js', 'bylonder-view-transform.js': 'view-transform.js', 'bylonder-area-light.js': 'area-light.js',
  'bylonder-fft-convolution.js': 'fft-convolution.js' };
// The material builder (runtime/materials.js) and the registry it resolves nodes through, for a scene.js that imports it.
export const MATERIAL_FILES = declared('materials');
// The control panel (runtime/control-panel.js) and what it loads on first open, for a scene.js that imports it.
export const PANEL_FILES = declared('control-panel', 'control-panel-ui', 'control-panel-model', 'control-panel-camera', 'control-panel-coverage', 'dev-tools');
// A scene.js that runs the project's game (game.js) ships the game runtime, and the character runtime its Character uses.
const hasGameRun = (files) => text(files).includes("import('./bylonder/game/run.js')");
// The runtime/ files a package with these files ships: [package path, runtime/ file name].
export const packageRuntime = (files) => [...RUNTIME_FILES, ...evaluatorsOf(files).flatMap((e) => e.runtime),
  ...(text(files).includes("from './bylonder/materials.js'") ? MATERIAL_FILES : []), ...(text(files).includes("from './bylonder/character/api.js'") || hasGameRun(files) ? CHARACTER_FILES : []), ...(text(files).includes("from './bylonder/game/world.js'") || hasGameRun(files) ? GAME_FILES : []), ...(text(files).includes("from './bylonder/control-panel.js'") ? PANEL_FILES : [])].map((name) => [`bylonder/${name}`, name])
  .concat(Object.entries(BLOCK_FILES).filter(([path]) => text(files).includes(`from './${path}'`)));
// The app's own module (its src/ path) each Bylonder module a package ships is a copy of, for a package run in the
// app's module graph (space_export/package-link.js); undefined for what the export writes.
// The volume passes are their bundle's source, which the app imports itself.
const SOURCES = { [AREA_SPECULAR]: 'blenkernel/light/area-specular.js', [FOG_GLOW]: 'compositor/fog-glow.js', [PANEL_ICONS]: 'io_scene_babylon/panel-icons.js',
  [`${VOLUMES.folder}/volumes.js`]: 'io_scene_babylon/polyfill/volumes.js', [NODE_MATERIALS_FILE]: 'io_scene_babylon/polyfill/node-materials.js', ...Object.fromEntries(folderPaths(EVALUATOR_FILES.curves)), ...Object.fromEntries(folderPaths(EVALUATOR_FILES.pointcloud)) };
export const appSource = (path) => {
  const [folder, ...rest] = path.split('/'), name = rest.join('/');
  if (folder === 'bylonder') return name.startsWith('overrides/') ? name : `io_scene_babylon/runtime/${name}`;
  return path in BLOCK_FILES ? `io_scene_babylon/runtime/${BLOCK_FILES[path]}` : SOURCES[path];
};
