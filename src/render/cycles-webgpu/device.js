// Cycles' WebGPU device (Preferences > System > Cycles Render Devices > WebGPU): its worker (gpu-worker.js) starts
// with Cycles where the browser has WebGPU, on the module's memory and the device's command channel; Cycles lists the
// device once it runs. The kernels are tools/cycles-webgpu's, shipped beside the module.
const KERNELS = new URL('../../bmesh/cycles-webgpu/', import.meta.url);

export function startWebGPUDevice(memory, channel) {
  if (!globalThis.navigator?.gpu || !channel) return;
  const worker = new Worker(new URL('./gpu-worker.js', import.meta.url), { type: 'module', name: 'Cycles WebGPU' });
  worker.postMessage({ memory, channel, kernels: KERNELS.href });
}
