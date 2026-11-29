// Whether Chrome's WebGPU takes transpiled kernels: each WGSL file as a shader module, a compute pipeline per entry
// point, and, with the kernel's launch layout beside it (its .json), a bind group as the device makes it and one
// dispatch, in one Chrome on this machine's GPU (E2E_CHROME for an installed Chrome). Compile times are taken REPEATS
// times, each of a source made distinct by a comment so no cache answers, as median and range: the machine is shared
// with other work.
//   node tools/cycles-webgpu/validate.mjs kernel.wgsl...   prints a JSON object per file, keyed by its path
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { E2E_CHROME, GL_ARGS } from '../../tests/e2e/tools.mjs';
import { chromium } from 'playwright';

const REPEATS = Number(process.env.CYCLES_REPEATS ?? 3);

/** Chrome's verdict on each WGSL file: module time and messages, and each entry point's pipeline time or error. */
export async function validateWGSL(files) {
  const server = createServer((request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')).listen(0);
  // CYCLES_CHROME_ARGS: more flags, space-separated (on a machine without a GPU: --use-webgpu-adapter=swiftshader).
  const browser = await chromium.launch({ args: [...GL_ARGS, ...(process.env.CYCLES_CHROME_ARGS?.split(' ').filter(Boolean) ?? [])], executablePath: E2E_CHROME });
  const results = {};
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    for (const file of files) {
      const code = await readFile(file, 'utf8');
      const layout = JSON.parse(await readFile(file.replace(/\.wgsl$/, '.json'), 'utf8').catch(() => 'null'));
      const entries = [...code.matchAll(/@compute[^\n]*\n?\s*fn (\w+)/g)].map(([, name]) => name);
      results[file] = await page.evaluate(checkKernel, { code, entries, repeats: REPEATS, layout });
    }
  } finally {
    await browser.close();
    server.close();
  }
  return results;
}

// In the page: the module, each entry point's pipeline timed, and one dispatch of it.
async function checkKernel({ code, entries, repeats, layout }) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  const device = await adapter.requestDevice({ requiredLimits: { maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage } });
  let start = performance.now();
  const module = device.createShaderModule({ code });
  const messages = (await module.getCompilationInfo()).messages.map((m) => `${m.type} ${m.lineNum}:${m.linePos} ${m.message}`);
  const moduleMs = Math.round(performance.now() - start);
  const pipelines = [];
  for (const entryPoint of entries) {
    const times = [];
    try {
      let pipeline;
      for (let repeat = 0; repeat < repeats; repeat++) {
        const distinct = repeat ? device.createShaderModule({ code: `${code}\n// ${repeat}\n` }) : module;
        start = performance.now();
        pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: distinct, entryPoint } });
        times.push(Math.round(performance.now() - start));
      }
      times.sort((a, b) => a - b);
      const error = layout && (await dispatchOnce(device, pipeline, code, layout));
      pipelines.push({ entryPoint, ms: times[times.length >> 1], minMs: times[0], maxMs: times.at(-1), ...(error ? { error } : {}) });
    } catch (error) {
      pipelines.push({ entryPoint, error: error.message.slice(0, 500) });
    }
  }
  device.destroy();
  return { characters: code.length, moduleMs, messages: messages.slice(0, 5), pipelines };

  // The kernel bound as the device binds it (kernelLayout in spirv-wgsl.mjs), with zeroed buffers and empty textures,
  // and run once with no work: what WebGPU says of the bind group and the dispatch, if anything.
  async function dispatchOnce(device, pipeline, code, layout) {
    const used = new Set([...code.matchAll(/@binding\((\d+)\)/g)].map(([, binding]) => Number(binding)));
    const buffer = (usage) => ({ buffer: device.createBuffer({ size: 1 << 16, usage }) });
    const formats = ['rgba8unorm', 'rgba16float', 'r8unorm', 'r16float'];
    const resources = new Map();
    for (const name of ['kernelData', 'heap', 'offsets', 'atomics', 'stateOffsets']) if (layout[name] !== null) resources.set(layout[name], buffer(GPUBufferUsage.STORAGE));
    layout.textures.forEach((binding, i) => binding !== null && resources.set(binding, device.createTexture({ size: [1, 1, 1], format: formats[i], usage: GPUTextureUsage.TEXTURE_BINDING }).createView({ dimension: '2d-array' })));
    layout.samplers.forEach((binding, i) => binding !== null && resources.set(binding, device.createSampler({ magFilter: i ? 'linear' : 'nearest', minFilter: i ? 'linear' : 'nearest' })));
    if (layout.uniform !== null) resources.set(layout.uniform, buffer(GPUBufferUsage.UNIFORM));
    for (const arg of layout.args) if (arg?.kind === 'struct') resources.set(arg.binding, buffer(GPUBufferUsage.STORAGE));
    device.pushErrorScope('validation');
    const entries = [...resources].filter(([binding]) => used.has(binding)).map(([binding, resource]) => ({ binding, resource }));
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries }));
    pass.dispatchWorkgroups(1);
    pass.end();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    return (await device.popErrorScope())?.message.slice(0, 500) ?? null;
  }
}

if (import.meta.url === `file:///${process.argv[1].replaceAll('\\', '/')}` || process.argv[1]?.endsWith('validate.mjs')) {
  console.log(JSON.stringify(await validateWGSL(process.argv.slice(2)), null, 1));
}
