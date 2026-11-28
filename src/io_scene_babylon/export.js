// File > Export > Babylon (.babylon) and JavaScript (.zip), run in the scene window. JavaScript is a package: scene.js
// with its types, scene.bin, images/, the page runtime in bylonder/ and the blocks library files it imports (runtime/,
// MIT OR Apache-2.0); with Live Modifiers, modifiers.wasm in bylonder-modifiers/, and with Geometry Nodes, Blender's
// Geometry Nodes kernels in bylonder-geometry-nodes/, with curves their blocks in bylonder-curves/, with point clouds
// their drawing in bylonder-pointclouds/ and with volumes the volume passes in bylonder-volumes/ (GPL, runtime-files.js
// gplFiles). Bundled (the default), its modules are one bundle
// with Babylon's (bundle.js), made here from the app's own copy of Babylon's sources and esbuild.
import { AbstractEngine } from '@babylonjs/core';
import { zipSync, strToU8 } from 'fflate';
import { serializeScene } from './babylon-export.js';
import { exportSampling } from './sampling.js';
import { exportModule } from './js-export.js';
import { appFiles, gplFiles, packagedModules, packagedRuntime, packageOverrides, packageRuntime } from './runtime-files.js';
import { MODULES } from './module-files.js';
import { exportOptions } from './export-options.js';
import { eeveeParity } from '../draw/eevee-parity.js';
import { gameFiles, hasGame } from './game-export.js';

const runtime = import.meta.glob('./runtime/**/*', { query: '?raw', import: 'default', eager: true });
const overrides = import.meta.glob('../overrides/**/*', { query: '?raw', import: 'default', eager: true });

// The files of gplFiles as the app serves them, by src/ path: text, or a module's bytes.
const bytes = (url) => async () => new Uint8Array(await (await fetch(await url())).arrayBuffer());
const text = (load) => async () => (await load()).default;
const SOURCES = {
  'io_scene_babylon/polyfill/modifiers-worker.bundle.js': text(() => import('./polyfill/modifiers-worker.bundle.js?raw')),
  'io_scene_babylon/polyfill/constraints-kernels.bundle.js': text(() => import('./polyfill/constraints-kernels.bundle.js?raw')),
  'io_scene_babylon/polyfill/geometry-nodes-kernels.bundle.js': text(() => import('./polyfill/geometry-nodes-kernels.bundle.js?raw')),
  'draw/curves-blocks.js': text(() => import('../draw/curves-blocks.js?raw')),
  'draw/pointcloud.js': text(() => import('../draw/pointcloud.js?raw')),
  'io_scene_babylon/polyfill/volumes.bundle.js': text(() => import('./polyfill/volumes.bundle.js?raw')),
  'io_scene_babylon/polyfill/node-materials.bundle.js': text(() => import('./polyfill/node-materials.bundle.js?raw')),
  'blenkernel/light/area-specular.js': text(() => import('../blenkernel/light/area-specular.js?raw')),
  'compositor/fog-glow.js': text(() => import('../compositor/fog-glow.js?raw')),
  'io_scene_babylon/panel-icons.js': text(() => import('./panel-icons.js?raw')),
  'io_scene_babylon/blender-code.LICENSE.md': text(() => import('./blender-code.LICENSE.md?raw')),
  '../LICENSES/GPL-3.0-or-later.txt': text(() => import('../../LICENSES/GPL-3.0-or-later.txt?raw')),
  ...Object.fromEntries(Object.entries(MODULES).map(([path, url]) => [path, bytes(url)])),
};

// A file the app serves from public/ (runtime-files.js appFiles).
async function appFile(path) {
  const response = await fetch(new URL(path, document.baseURI));
  if (!response.ok) throw Error(`${path} answered ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}
async function bundled(files, minify) {
  const [{ bundlePackage }, { babylonSources }, { esbuildService }] = await Promise.all([import('./bundle.js'), import('./babylon-sources.js'), import('../workspace/esbuild.js')]);
  return bundlePackage(files, { minify, esbuild: await esbuildService(), babylon: await babylonSources(AbstractEngine.Version) });
}

// An export's files (js-export.js exportPackage's) as the package holds them: with the runtime, Blender's code it loads
// and the app's files, bundled unless `bundle` is off.
export async function packagedFiles(files, options) {
  if (options.game && options.project) Object.assign(files, await projectGame(options.project));
  for (const [path, name] of packageRuntime(files)) files[path] = packagedRuntime(runtime['./runtime/' + name]);
  for (const [path, from] of packageOverrides(files)) files[path] = overrides['../' + from];
  for (const [path, from] of gplFiles(files)) files[path] = await SOURCES[from]();
  const modules = packagedModules(files), shipped = options.bundle ? await bundled(modules, options.minify) : modules;
  for (const [path, from] of appFiles(files)) shipped[path] = await appFile(from);
  return Object.fromEntries(Object.entries(shipped).map(([path, data]) => [path, typeof data === 'string' ? strToU8(data) : data]));
}

// The project's game (game-export.js): game.js, made with the app's esbuild and its archive of the libraries game code imports.
async function projectGame(project) {
  const [{ esbuildService }, { archivedLibrary }, { babylonSources }] = await Promise.all([import('../workspace/esbuild.js'), import('./game-libraries.js'), import('./babylon-sources.js')]);
  return gameFiles(project, { esbuild: await esbuildService(), library: archivedLibrary, babylon: await babylonSources(AbstractEngine.Version) });
}
/**
 * Export options for `world`'s project: with its game (game.js) when it has one, which the page's load() plays, and the
 * .blend's actions as clips too, which behaviours play (entity.play), as the Export editor's Game mode exports them.
 */
export const withProject = (world, options) => (hasGame(world.project) ? { ...options, game: true, project: world.project, animations: 'BOTH' } : options);

const scenePackage = async (world, options) => packagedFiles(await exportModule(world, withProject(world, options)), withProject(world, options));

const FORMATS = {
  babylon: { extension: 'babylon', type: 'application/json', build: async (world, name, { parity, runtime, runtimes, sampleRate, animations }) => JSON.stringify(await serializeScene(world, { parity, runtime, runtimes, animations, sampling: exportSampling(world.animation.time.state, sampleRate) })) },
  js: { extension: 'zip', type: 'application/zip', build: async (world, name, options) => zipSync(await scenePackage(world, options)) },
  'js-live': { extension: 'zip', type: 'application/zip', build: async (world, name, options) => zipSync(await scenePackage(world, { ...options, live: true })) },
};

// `options`: export-options.js ExportOptionsSchema's, which export-dialog.js asks for.
// `selected`: the objects a Selected Objects scope exports.
export async function exportScene(world, { format, selected = [], ...options }) {
  const { extension, type, build } = FORMATS[format];
  const name = world.sceneSettings.state.name || 'scene';
  const blob = new Blob([await build(world, name, { parity: eeveeParity(world.scene), selected, ...exportOptions(options) })], { type });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${name}.${extension}` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
