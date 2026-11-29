// The WebGPU device's worker (src/render/cycles-webgpu/gpu-worker.js) running a transpiled kernel in Chrome, driven
// as cycles-webgpu.cc drives it: commands on the channel in shared memory. integrator_reset with every state array at
// one heap block must zero the block's first words, one per path.
//   node tools/cycles-webgpu/check-device.mjs
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { E2E_CHROME, GL_ARGS } from '../../tests/e2e/tools.mjs';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../..', import.meta.url));
const kernels = join(root, '.tools/cycles-webgpu');
const ISOLATED = { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' };
const TYPES = { js: 'text/javascript', wgsl: 'text/plain', json: 'application/json', html: 'text/html' };

const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://x').pathname;
  const file = path === '/' ? null : path.startsWith('/kernels/') ? join(kernels, path.slice(9)) : join(root, path);
  try {
    const body = file ? await readFile(file) : '<!doctype html>';
    response.writeHead(200, { ...ISOLATED, 'content-type': TYPES[(file ?? '.html').split('.').pop()] ?? 'application/octet-stream' }).end(body);
  } catch {
    response.writeHead(404, ISOLATED).end();
  }
}).listen(0);

const browser = await chromium.launch({ args: GL_ARGS, executablePath: E2E_CHROME });
try {
  const page = await browser.newPage();
  page.on('console', (message) => console.log(`page: ${message.text()}`));
  await page.goto(`http://localhost:${server.address().port}/`);
  const result = await page.evaluate(async () => {
    const memory = new WebAssembly.Memory({ initial: 64, maximum: 64, shared: true });
    const CHANNEL = 4096, RING = CHANNEL + 1044, STATE = 1 << 20, PATHS = 1000;
    const words = new Int32Array(memory.buffer, CHANNEL, 4);
    const worker = new Worker('/src/render/cycles-webgpu/gpu-worker.js', { type: 'module' });
    worker.postMessage({ memory, channel: CHANNEL, kernels: new URL('/kernels/', location.href).href });
    let head = 0;
    const post = async (command) => {
      const text = new TextEncoder().encode(JSON.stringify(command));
      new Uint32Array(memory.buffer, RING + head, 1)[0] = text.length;
      new Uint8Array(memory.buffer, RING + head + 4, text.length).set(text);
      head += Math.ceil((4 + text.length) / 4) * 4;
      const seq = Atomics.add(words, 0, 1) + 1;
      Atomics.notify(words, 0);
      for (let done; (done = Atomics.load(words, 1)) < seq;) await Atomics.waitAsync(words, 1, done).value;
      if (Atomics.load(words, 2)) throw Error(new TextDecoder().decode(new Uint8Array(memory.buffer, CHANNEL + 20, 1024).slice()).replace(/\0.*$/s, ''));
    };
    const start = performance.now();
    await post({ op: 'init' });
    await post({ op: 'load', kernels: ['integrator_reset'] });
    const loaded = performance.now() - start;
    // The state offsets: every array at the heap's block at 64 KiB (word 16384).
    const offsets = new Uint32Array(memory.buffer, STATE, 4096).fill(16384);
    await post({ op: 'write', buffer: 'state', from: STATE, size: offsets.byteLength });
    new Uint32Array(memory.buffer, STATE + 65536, PATHS + 8).fill(0xffffffff);
    await post({ op: 'write', to: 65536, from: STATE + 65536, size: 4 * (PATHS + 8) });
    await post({ op: 'dispatch', kernel: 'integrator_reset', size: PATHS, args: [['w', PATHS]] });
    await post({ op: 'read', from: 65536, to: STATE + 65536, size: 4 * (PATHS + 8) });
    await post({ op: 'sync' });
    const back = new Uint32Array(memory.buffer, STATE + 65536, PATHS + 8);
    return { heapMiB: Atomics.load(words, 3), loadMs: Math.round(loaded), zeroed: back.subarray(0, PATHS).every((v) => v === 0), untouched: back.subarray(PATHS).every((v) => v === 0xffffffff), first: [...back.subarray(0, 4)] };
  });
  console.log(JSON.stringify(result));
  process.exitCode = result.zeroed && result.untouched ? 0 : 1;
} finally {
  await browser.close();
  server.close();
}
