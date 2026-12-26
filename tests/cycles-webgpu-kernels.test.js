// Full suite only: it drives Chromium.
// Cycles' WebGPU kernels (src/bmesh/cycles-kernels.json, tools/blender-port/cycles-webgpu) in Playwright's Chromium, on
// its software GPU: WebGPU takes each one's WGSL, with every node type and with none, and one of them, the prefix sum,
// runs on the arguments and the buffers as the page binds them. The denoiser's convolution (conv.js) gives what a plain loop
// does, in one variant of each shape of its workgroups; with --all in every variant, and in halves where the GPU has them,
// which a change to it is tried with by hand. What has passed before is not checked again.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { E2E_CHROME } from './e2e/tools.mjs';
import { blockOf, convolution, groupsOf, rangesOf, VARIANTS, variantOf } from '../src/render/cycles-webgpu/conv.js';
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
const key = `${json.key} ${createHash('sha256').update(VARIANTS.map((variant) => convolution(variant, false)).join()).digest('hex').slice(0, 16)}`;
const all = process.argv.includes('--all');
if (!all && existsSync(passed) && readFileSync(passed, 'utf8') === key) {
  console.log(`cycles-webgpu-kernels: checked before (${key})`);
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
    window.device = await adapter?.requestDevice({ requiredFeatures: ['shader-f16'].filter((feature) => adapter.features.has(feature)) });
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

  // The smallest that go over the edge of a workgroup's region of pixels and of the vectors it takes and makes.
  const single = { height: 18, width: 18, in0: 3, in1: 0, out: 1, pool: 0 }, concat = { height: 6, width: 10, in0: 7, in1: 2, out: 9, pool: 0 }, plain = { ...concat, in0: 9, in1: 0 };
  const halves = all && await page.evaluate(() => window.device.features.has('shader-f16'));
  const cases = (all ? [single, concat, plain, { ...plain, pool: 1 }] : [single, concat]).flatMap((conv) => (halves ? [false, true] : [false]).map((f16) => ({ conv, f16 })));
  // Side by side, as most of their time is the compiler's.
  await Promise.all(cases.map(async ({ conv, f16 }) => {
    const variant = variantOf(conv), { given, expected } = plainConvolution(conv), { across, rows, deep } = groupsOf(conv, f16);
    // The tensors one after the other in one buffer, the weights in another, each from where a binding may start.
    const sizes = rangesOf(conv).map(({ size }) => Math.ceil(size / 256) * 256), [src0, src1, dst, weight, bias] = [0, sizes[0], sizes[0] + sizes[1], 0, sizes[3]];
    const made = await page.evaluate(convolve, { code: convolution(variant, f16), block: [...blockOf(conv, 0)], ranges: rangesOf({ ...conv, src0, src1, dst, weight, bias }), given, groups: [across, rows, deep] });
    const off = expected.findIndex((value, i) => !(Math.abs(value - made[i]) <= 1e-3 * Math.max(Math.abs(value), 1)));
    if (off >= 0 || made.length !== expected.length) throw Error(`the ${variant} convolution in ${f16 ? 'halves' : 'floats'} gives ${made[off]}, not ${expected[off]}, at ${off} of ${expected.length}`);
  }));
} finally {
  await browser.close();
  server.close();
}
mkdirSync(new URL('.', passed), { recursive: true });
writeFileSync(passed, key);
console.log(`cycles-webgpu-kernels: WebGPU takes all ${kernels.length} kernels, and the convolution is right (${key})`);

// A convolution of values halves hold exactly, one channel after the other: what it is given, as the shader's tensors and
// weights are laid out (src0, src1, nothing for dst, weight, bias), and the tensor it makes.
function plainConvolution({ height, width, in0, in1, out, pool }) {
  let seed = 1;
  const some = (length) => Array.from({ length }, () => (seed = (seed * 48271) % 2147483647) % 128 / 64 - 1);
  const src0 = some(height * width * in0 * 4 / (in1 ? 4 : 1)), src1 = some(height * width * in1 * 4), inputs = in0 + in1, weight = some(out * inputs * 9 * 16), bias = some(out * 4);
  const input = (y, x, channel) => {
    if (y < 0 || x < 0 || y >= height || x >= width) return 0;
    if (channel >= in0 * 4) return src1[(y * width + x) * in1 * 4 + channel - in0 * 4];
    return in1 ? src0[((y >> 1) * (width / 2) + (x >> 1)) * in0 * 4 + channel] : src0[(y * width + x) * in0 * 4 + channel];
  };
  const value = (y, x, to) => {
    let sum = bias[to];
    for (let channel = 0; channel < inputs * 4; channel++) for (let place = 0; place < 9; place++) {
      sum += input(y + Math.floor(place / 3) - 1, x + place % 3 - 1, channel) * weight[(((to >> 2) * inputs + (channel >> 2)) * 9 + place) * 16 + (channel & 3) * 4 + (to & 3)];
    }
    return Math.max(sum, 0);
  };
  const step = pool ? 2 : 1, expected = [];
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) for (let to = 0; to < out * 4; to++) {
    expected.push(pool ? Math.max(value(y, x, to), value(y, x + 1, to), value(y + 1, x, to), value(y + 1, x + 1, to)) : value(y, x, to));
  }
  return { given: [src0, src1, [], weight, bias], expected };
}

// In the page: the convolution of `given` in the buffers' ranges, as gpu-worker.js conv binds them.
async function convolve({ code, block, ranges, given, groups }) {
  const { device } = window, usage = GPUBufferUsage, end = (list) => Math.max(...list.map(({ offset, size }) => offset + size));
  const buffer = (size, use) => device.createBuffer({ size, usage: use | usage.COPY_DST });
  const tensors = buffer(end(ranges.slice(0, 3)), usage.STORAGE | usage.COPY_SRC), weights = buffer(end(ranges.slice(3)), usage.STORAGE), uniform = buffer(256, usage.UNIFORM), dst = ranges[2];
  given.forEach((values, i) => values.length && device.queue.writeBuffer(i < 3 ? tensors : weights, ranges[i].offset, Float16Array.from(values)));
  device.queue.writeBuffer(uniform, 0, Uint8Array.from(block));
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code }) } });
  const entries = ranges.map(({ offset, size }, i) => ({ binding: i + 1, resource: { buffer: i < 3 ? tensors : weights, offset, size } })).filter(({ resource }) => resource.size);
  const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass(), read = device.createBuffer({ size: dst.size, usage: usage.MAP_READ | usage.COPY_DST });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniform } }, ...entries] }));
  pass.dispatchWorkgroups(...groups);
  pass.end();
  encoder.copyBufferToBuffer(tensors, dst.offset, read, 0, dst.size);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  return [...new Float16Array(read.getMappedRange())];
}
