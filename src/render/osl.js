// Open Shading Language in Cycles (Properties > Render > Open Shading Language, Script nodes, Custom cameras): the library
// as the side module osl.wasm, which writes each shader as WebAssembly (tools/blender-port/deps/osl), and Cycles' nodes
// compiled for it (osl.zip). 1.3 MB compressed together, fetched when Cycles first asks for it (wasm/cycles-osl.cc).
import { unzipSync } from 'fflate';
import { blenderMain, blenderModule } from '../bmesh/bmesh-wasm.js';
import { colorManagementFiles } from '../imbuf/colormanagement.js';
import { files, provided, read, readNow } from '../port/wasm.js';
import { compileSideModule, loadSideModuleNow } from '../port/side-modules.js';
import { report } from '../windowmanager/wm-reports.js';
import { cyclesModule } from './cycles.js';

const MODULE = new URL('../bmesh/osl.wasm', import.meta.url);
const SHADERS = new URL('../bmesh/osl.zip', import.meta.url);
const GIVEN_UP_MS = 120000;

const waiting = new Set();
// fn(updated) once it is loaded: a 3D View whose session began without it starts again, and the editors show the Script
// nodes and Custom cameras whose update waited for it, if any.
export function whenShadersLoad(fn) {
  waiting.add(fn);
  return () => waiting.delete(fn);
}

// Linked into Blender's module once, `module` compiled from its bytes where there was time to: a call that cannot wait may
// come while they are fetched.
let linked = false, loading = null;
function link(bytes, shaders, module) {
  if (linked) return;
  for (const [name, data] of Object.entries(unzipSync(new Uint8Array(shaders)))) files.set(`/blender/scripts/${name}`, data);
  loadSideModuleNow(blenderModule.exports, bytes, blenderModule.workers, module);
  linked = true;
  cyclesModule().cycles_osl_loaded(true);
  // Not within the call that asked for it.
  setTimeout(() => {
    const updated = !!cyclesModule().cycles_osl_update(blenderMain().C);
    report('INFO', 'Open Shading Language loaded');
    for (const fn of waiting) fn(updated);
  });
}
async function load() {
  report('INFO', 'Open Shading Language is loading');
  // The color spaces a shader may name (transformc) have files too: one without them says so (wasm/cycles-osl.cc).
  const [bytes, shaders] = await Promise.all([...[MODULE, SHADERS].map((url) => read(url, AbortSignal.timeout(GIVEN_UP_MS))), colorManagementFiles().catch(() => {})]);
  link(bytes, shaders, await compileSideModule(bytes));
}
function failed(error) {
  if (linked) return;
  report('ERROR', `Open Shading Language did not load: ${error.message}`);
  cyclesModule().cycles_osl_loaded(false);
}
// `now`: before it returns, for a render or a compile a script waits for. Else, also for a thread, which waits for
// cycles_osl_loaded, while the page goes on.
provided.osl_load = (now) => {
  if (!now) {
    loading ??= load().catch(failed).finally(() => { loading = null; });
    return;
  }
  try { link(readNow(MODULE), readNow(SHADERS)); } catch (error) { failed(error); }
};
