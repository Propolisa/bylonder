// Open Image Denoise (oidn.js) on the page: fetched with Cycles, or when a strip's Compositor modifier or a script's
// composite first needs it. Until it is there, images stay as they were rendered; where it could not be fetched a warning
// says so, once until the next render, and it is tried again while something asks for it.
import { blenderMain } from '../bmesh/bmesh-wasm.js';
import { provided } from '../port/wasm.js';
import { report } from '../windowmanager/wm-reports.js';
import { loadDenoiser } from './oidn.js';

const RESTS_MS = 10000;
// The Sequencer's caches hold the images it was not there for.
const listeners = new Set([() => blenderMain().run('sequencer.refresh_all')]);
// fn() each time an image that did not wait for the denoiser, or for weights of it, can be denoised.
export function onDenoiserArrived(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const arrived = () => listeners.forEach((fn) => fn());

let failure = null, warned = false, asked = null;
const load = () => loadDenoiser(report, arrived).then(() => { failure = null; }, (error) => { failure = { error, at: performance.now() }; });
// Resolved once it is loaded or could not be.
export function denoiserReady() {
  warned = false;
  return load();
}

function warn() {
  if (!warned) report('WARNING', `Not denoised: Open Image Denoise could not be fetched: ${failure.error.message}`);
  warned = true;
}
// What the module asks before it denoises, answered by the denoiser itself once it is loaded.
provided.oidnIsCPUDeviceSupported = () => {
  if (failure) warn();
  if (!failure || performance.now() - failure.at > RESTS_MS) asked ??= load().then(() => (failure ? warn() : arrived())).finally(() => { asked = null; });
  return 0;
};
