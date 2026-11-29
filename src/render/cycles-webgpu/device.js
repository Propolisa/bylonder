// Cycles' WebGPU device (Preferences > System > Cycles Render Devices > WebGPU): its worker (gpu-worker.js) starts
// with Cycles where the browser has WebGPU, on the module's memory and the device's command channel, and Cycles lists
// the device at once (the channel's ready word, cycles-webgpu.cc); without a GPU adapter the worker withdraws it and
// renders go on the CPU. The kernels are tools/cycles-webgpu's, shipped beside the module.
import { report } from '../../windowmanager/wm-reports.js';

// A folder, which Vite's asset rewriting of a literal `new URL` would lose.
const KERNEL_FOLDER = '../../bmesh/cycles-webgpu/';
const KERNELS = new URL(KERNEL_FOLDER, import.meta.url);
// The channel's ready word (gpu-worker.js READY).
const READY = 4;

export function startWebGPUDevice(memory, channel) {
  if (!globalThis.navigator?.gpu || !channel) return;
  Atomics.store(new Int32Array(memory.buffer, channel, 5), READY, 1);
  const worker = new Worker(new URL('./gpu-worker.js', import.meta.url), { type: 'module', name: 'Cycles WebGPU' });
  worker.onmessage = ({ data }) => report('WARNING', `Cycles: no WebGPU device (${data.unavailable}), Cycles renders on the CPU`);
  worker.postMessage({ memory, channel, kernels: KERNELS.href });
}

// Whether Cycles' shading kernels are shipped, so Cycles itself can render on the device.
let shipped = null;
export const shadingKernelsShipped = () => (shipped ??= fetch(new URL('kernel_gpu_integrator_shade_surface.wgsl', KERNELS))
  .then((response) => response.ok && !response.headers.get('content-type')?.includes('html'), () => false));
