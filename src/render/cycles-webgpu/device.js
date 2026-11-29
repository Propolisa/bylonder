// Cycles' WebGPU device (Preferences > System > Cycles Render Devices > WebGPU): its worker (gpu-worker.js) starts
// with Cycles where the browser has WebGPU, on the module's memory and the device's command channel; Cycles lists the
// device once it runs. The kernels are tools/cycles-webgpu's, shipped beside the module.
// A folder, which Vite's asset rewriting of a literal `new URL` would lose.
const KERNEL_FOLDER = '../../bmesh/cycles-webgpu/';
const KERNELS = new URL(KERNEL_FOLDER, import.meta.url);

export function startWebGPUDevice(memory, channel) {
  if (!globalThis.navigator?.gpu || !channel) return;
  const worker = new Worker(new URL('./gpu-worker.js', import.meta.url), { type: 'module', name: 'Cycles WebGPU' });
  worker.postMessage({ memory, channel, kernels: KERNELS.href });
}

// Whether Cycles' shading kernels are shipped, so Cycles itself can render on the device.
let shipped = null;
export const shadingKernelsShipped = () => (shipped ??= fetch(new URL('kernel_gpu_integrator_shade_surface.wgsl', KERNELS))
  .then((response) => response.ok && !response.headers.get('content-type')?.includes('html'), () => false));
