// Cycles: Blender's path tracer, built as the side module cycles.wasm with its add-on (cycles.zip) beside Blender's
// module, fetched and linked into it (port/side-modules.js) the first time something renders with Cycles; nothing is
// downloaded before. wasm/cycles-api.cc starts it as Blender's main() does and enables its add-on.
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { files, read } from '../port/wasm.js';
import { loadSideModule } from '../port/side-modules.js';
import { startPython } from '../python/python.js';
import { unzip } from '../python/unzip.js';
import { pointerStruct, structFind } from '../python/bpy_rna.js';
import { showBlenderPanels } from './cycles-panels.js';
import { startWebGPUDevice } from './cycles-webgpu/device.js';
import { denoiserReady } from './oidn-page.js';
import './osl.js';
import { report } from '../windowmanager/wm-reports.js';

const MODULE = new URL('../bmesh/cycles.wasm', import.meta.url);
const ADDON = new URL('../bmesh/cycles.zip', import.meta.url);

let loading = null, module = null, warm = Promise.resolve();
const loaded = [];
// fn() once Cycles is loaded (its add-on's panels registered), at once if it is.
export function whenCyclesLoads(fn) {
  if (module) fn();
  else loaded.push(fn);
}
// Cycles' side module's exports once it is loaded, else null.
export const cyclesModule = () => module;
// Where it could not be fetched, the next call tries again.
export function loadCycles() {
  return (loading ??= (async () => {
    // Its session renders on a thread of its own.
    if (blenderModule.threads < 2) throw Error('Cycles needs threads: a cross-origin isolated page with Preferences > System > Threads on Auto');
    report('INFO', 'Cycles is loading');
    // Beside it: what denoises waits for it.
    denoiserReady();
    const [bytes, addon] = await Promise.all([read(MODULE), read(ADDON), startPython()]).catch((error) => { loading = null; throw error; });
    for (const [name, data] of await unzip(addon)) files.set(`/blender/scripts/${name}`, data);
    const cycles = await loadSideModule(blenderModule.exports, bytes, blenderModule.workers);
    // Its GPU first: a render or a 3D View's session that waits for it holds up the page, and with it the browser's answer.
    await startWebGPUDevice(blenderModule.exports.memory, cycles.cycles_webgpu_channel() >>> 0);
    cycles.cycles_start();
    module = cycles;
    // Its kernel warmed up meanwhile, by a small render of Cycles' own (wasm/cycles-warm-up.cc).
    cycles.cycles_warm_up();
    warm = (async () => {
      while (cycles.cycles_warming()) await new Promise((resolve) => setTimeout(resolve, 50));
    })();
    for (const fn of loaded) fn();
    showBlenderPanels();
    report('INFO', 'Cycles loaded');
    return cycles;
  })());
}

// Resolved once Cycles' warm-up render has ended, so the first Render Image runs a warm kernel.
export const cyclesWarm = () => warm;

// The render engine of the scene in `world`, as Blender's scene has it (Properties > Render > Render Engine sets it).
export function sceneEngine(world) {
  const scene = world.mainSync?.blender.scene;
  return scene ? pointerStruct(structFind('Scene'), scene, scene).render.engine : null;
}
