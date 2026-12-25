// Cycles' WebGPU device (Preferences > System > Cycles Render Devices > WebGPU) on the page: its worker (gpu-worker.js)
// starts with Cycles where the browser has WebGPU, on the module's memory and the device's command channel
// (cycles-webgpu.cc). Cycles lists the device while the worker has a GPU; without one renders go on the CPU, as a
// render or a view does that the device failed (withhold).
import { report } from '../../windowmanager/wm-reports.js';

const KERNELS = new URL('../../bmesh/cycles-kernels.json', import.meta.url);
// The channel's words the page uses, and its error (cycles-webgpu.cc Channel).
const WITHHELD = 5, STOPPED = 6, ERROR = 124, ERROR_SIZE = 1024;
// How long Cycles' start waits for the browser's GPU, in ms.
const PATIENCE = 10000;

let memory, channel = 0, compiling = 0;
const words = () => new Int32Array(memory.buffer, channel >>> 0, STOPPED + 1);

/** Starts the worker; resolved once it has a GPU, or the browser gives none. */
export async function startWebGPUDevice(sharedMemory, at) {
  [memory, channel] = [sharedMemory, at];
  if (!globalThis.navigator?.gpu) return;
  const worker = new Worker(new URL('./gpu-worker.js', import.meta.url), { type: 'module', name: 'Cycles WebGPU' });
  await new Promise((resolve) => {
    worker.onmessage = ({ data }) => {
      if ('compiling' in data) compiling = data.compiling;
      if (data.unavailable) report('INFO', `Cycles renders on the CPU: WebGPU is not available (${data.unavailable})`);
      if (data.unavailable || data.ready) resolve();
    };
    worker.postMessage({ memory, channel, kernels: KERNELS.href });
    setTimeout(resolve, PATIENCE);
  });
}

/** How many of its kernels the browser is compiling. */
export const compilingKernels = () => compiling;

/** Why a device stopped since this was last asked, or null. */
export function takeFailure() {
  if (!channel || !Atomics.exchange(words(), STOPPED, 0)) return null;
  const text = new Uint8Array(memory.buffer, (channel + ERROR) >>> 0, ERROR_SIZE).slice();
  return new TextDecoder().decode(text.subarray(0, text.indexOf(0))).replace(/^WebGPU: /, '');
}

/** The device kept from the renders and views Cycles starts, which then take the CPU, until the function returned runs. */
export function withhold() {
  Atomics.store(words(), WITHHELD, 1);
  return () => Atomics.store(words(), WITHHELD, 0);
}
