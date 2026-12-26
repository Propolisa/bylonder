// Blender's compositor on its CPU path off the page's thread (compositor-final.js): a module of its own, given the page's
// compiled one, reads the scene's .blend and composites the render with it. The first time a Denoise node runs, the
// denoiser is fetched (render/oidn.js) and the render composited again, so one request waits for the one before.
import { provided, provideModule } from '../port/wasm.js';
import { BMESH_WASM } from '../bmesh/bmesh-module.js';

// The page's window manager keeps it. A warning is given once a composite.
const report = (type, message) => postMessage({ report: { type, message } });
const warned = new Set();
function warn(message) {
  if (!warned.has(message)) report('WARNING', message);
  warned.add(message);
}

let modules = null, last = Promise.resolve(), denoises = false;
provided.oidnIsCPUDeviceSupported = () => { denoises = true; return 0; };

async function composite({ id, blend, render, width, height }) {
  try {
    const [{ blenderMain, blenderModule }, { compositeOnCPU }] = await modules, blender = blenderMain();
    provided.report_warning = (warning) => warn(typeof warning === 'string' ? warning : blenderModule.cString(warning));
    warned.clear();
    blender.readBlend(blend);
    denoises = false;
    let result = compositeOnCPU(blender, render, width, height);
    if (denoises) {
      try {
        await (await import('../render/oidn.js')).loadDenoiser(report);
        result = compositeOnCPU(blender, render, width, height);
      } catch (error) { warn(`Not denoised: Open Image Denoise could not be fetched: ${error.message}`); }
    }
    postMessage({ id, result }, result ? [result.buffer] : []);
  } catch (error) {
    postMessage({ id, error: error.message });
  }
}
onmessage = ({ data }) => {
  if (!data.module) return void (last = last.then(() => composite(data)));
  provideModule(BMESH_WASM, data.module);
  modules = Promise.all([import('../bmesh/bmesh-wasm.js'), import('./compositor-cpu.js')]);
};
