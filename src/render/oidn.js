// Open Image Denoise: the denoiser of Cycles and of the compositor's Denoise node, OIDN's own CPU device built as the
// side module oidn.wasm (tools/blender-port/deps/oidn.sh, 0.1 MB compressed). Its trained weights are a file per network
// (0.6 to 7.7 MB each), fetched when a filter first needs one (deps/oidn/weights.cc opens it by its name). The
// compositor's worker loads it too, so it knows nothing of the window manager: oidn-page.js is the page's side.
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { read, remoteFolder } from '../port/wasm.js';
import { loadSideModule } from '../port/side-modules.js';

const MODULE = new URL('../bmesh/oidn.wasm', import.meta.url), WEIGHTS = '/blender/oidn/';
const GIVEN_UP_MS = 30000;
export const weightsURL = (network) => new URL(`../bmesh/oidn/${network}.tza`, import.meta.url);

let loading = null;
const told = new Set();
// Loads it once, again after it could not be fetched. `report` (wm-reports.js) hears of the weights it fetches, `arrived` of
// those a filter did not wait for.
export const loadDenoiser = (report, arrived) => (loading ??= (async () => {
  const starting = (file) => {
    if (!told.has(file)) report('INFO', `Fetching Open Image Denoise's weights: ${file}`);
    told.add(file);
  };
  remoteFolder(WEIGHTS, (file) => weightsURL(file.replace(/\.tza$/, '')), { starting, arrived });
  await loadSideModule(blenderModule.exports, await read(MODULE, AbortSignal.timeout(GIVEN_UP_MS)), blenderModule.workers);
})().catch((error) => { loading = null; throw error; }));
