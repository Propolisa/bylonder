// Full suite only: it drives Chromium.
// Cycles' WebGPU kernels (src/bmesh/cycles-kernels.json, tools/blender-port/cycles-webgpu) in Playwright's Chromium, on
// its software GPU: WebGPU takes each one's WGSL, with every node type and with none, and one of them, the prefix sum,
// runs on the arguments and the buffers as the page binds them. Kernels it has passed before are not checked again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { E2E_CHROME } from './e2e/tools.mjs';
import { link, openLibrary } from '../src/render/cycles-webgpu/link.js';

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch {
  console.log('cycles-webgpu-kernels: skipped, Playwright is not installed');
  process.exit(0);
}
if (!process.env.CI && !existsSync(E2E_CHROME ?? chromium.executablePath())) {
  console.log('cycles-webgpu-kernels: skipped, npm run tools installs its Chromium');
  process.exit(0);
}

const root = new URL('../', import.meta.url), passed = new URL('.tools/cycles-webgpu/checked', root);
const json = JSON.parse(readFileSync(new URL('src/bmesh/cycles-kernels.json', root), 'utf8'));
if (existsSync(passed) && readFileSync(passed, 'utf8') === json.key) {
  console.log(`cycles-webgpu-kernels: checked before (${json.key})`);
  process.exit(0);
}

const library = openLibrary(json), kernels = json.functions.filter(({ entry }) => entry).map(({ name }) => name.replace(/^kernel_/, ''));
const texts = kernels.flatMap((name) => [[name, link(library, name)], [`${name}, no nodes`, link(library, name, new Set(), 8)]]);
const counts = Array.from({ length: 3000 }, (_, i) => (i * 7919) % 13);

// WebGPU needs a secure context: a page of localhost.
const server = createServer((_, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')).listen(0);
const browser = await chromium.launch({ executablePath: E2E_CHROME, args: ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader'] });
try {
  const page = await browser.newPage();
  await page.goto(`http://localhost:${server.address().port}/`);
  const started = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter();
    window.device = await adapter?.requestDevice();
    return !!window.device;
  });
  if (!started) throw Error('Chromium offers no WebGPU here');
  const rejected = [];
  for (const [name, code] of texts) {
    const errors = await page.evaluate(async (code) => (await window.device.createShaderModule({ code }).getCompilationInfo()).messages
      .filter(({ type }) => type === 'error').map(({ lineNum, message }) => `line ${lineNum}: ${message}`), code);
    if (errors.length) rejected.push(`${name}: ${errors.slice(0, 3).join('; ')}`);
  }
  if (rejected.length) throw Error(`WebGPU rejects ${rejected.length} kernels:\n${rejected.join('\n')}`);

  const { args } = json.functions.find(({ name }) => name === 'kernel_prefix_sum');
  const sums = await page.evaluate(async ({ code, args, counts, size }) => {
    const { device } = window, usage = GPUBufferUsage, bytes = counts.length * 4;
    const buffer = (data, use) => { const made = device.createBuffer({ size: data.byteLength, usage: use | usage.COPY_DST }); device.queue.writeBuffer(made, 0, data); return made; };
    const block = new Uint32Array(64), at = (name) => args.find((arg) => arg.name === name).at / 4;
    // The counters, then where their sums go, in the atomics buffer.
    Object.assign(block, { [at('counter')]: 0, [at('prefix_sum')]: counts.length, [at('num_values')]: counts.length });
    const atomics = buffer(Uint32Array.from([...counts, ...counts.map(() => 0)]), usage.STORAGE | usage.COPY_SRC), read = device.createBuffer({ size: bytes, usage: usage.MAP_READ | usage.COPY_DST });
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
    const resources = { 1: buffer(block, usage.UNIFORM), 3: atomics };
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: Object.entries(resources).filter(([binding]) => code.includes(`@binding(${binding})`)).map(([binding, buffer]) => ({ binding: Number(binding), resource: { buffer } })) });
    const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(Math.ceil(counts.length / size));
    pass.end();
    encoder.copyBufferToBuffer(atomics, bytes, read, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    return [...new Uint32Array(read.getMappedRange())];
  }, { code: link(library, 'prefix_sum'), args, counts, size: library.parts.get('kernel_prefix_sum').threads });
  let sum = 0;
  const wrong = counts.findIndex((count, i) => { const ok = sums[i] === sum; sum += count; return !ok; });
  if (wrong >= 0) throw Error(`prefix_sum gives ${sums[wrong]} at ${wrong}`);
} finally {
  await browser.close();
  server.close();
}
mkdirSync(new URL('.', passed), { recursive: true });
writeFileSync(passed, json.key);
console.log(`cycles-webgpu-kernels: WebGPU takes all ${kernels.length} kernels (${json.key})`);
