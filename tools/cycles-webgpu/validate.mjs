// Whether Chrome's WebGPU takes transpiled kernels: each WGSL file as a shader module, and a compute pipeline per
// entry point, in one Chrome on this machine's GPU (E2E_CHROME for an installed Chrome). Compile times are taken
// REPEATS times, each of a source made distinct by a comment so no cache answers, as median and range: the machine is
// shared with other work.
//   node tools/cycles-webgpu/validate.mjs kernel.wgsl...   prints a JSON object per file, keyed by its path
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { E2E_CHROME, GL_ARGS } from '../../tests/e2e/tools.mjs';
import { chromium } from 'playwright';

/** Chrome's verdict on each WGSL file: module time and messages, and each entry point's pipeline time or error. */
const REPEATS = Number(process.env.CYCLES_REPEATS ?? 3);

export async function validateWGSL(files) {
  const server = createServer((request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')).listen(0);
  const browser = await chromium.launch({ args: GL_ARGS, executablePath: E2E_CHROME });
  const results = {};
  try {
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    for (const file of files) {
      const code = await readFile(file, 'utf8');
      const entries = [...code.matchAll(/@compute[^\n]*\n?\s*fn (\w+)/g)].map(([, name]) => name);
      results[file] = await page.evaluate(async ({ code, entries, repeats }) => {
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
            for (let repeat = 0; repeat < repeats; repeat++) {
              const distinct = repeat ? device.createShaderModule({ code: `${code}
// ${repeat}
` }) : module;
              start = performance.now();
              await device.createComputePipelineAsync({ layout: 'auto', compute: { module: distinct, entryPoint } });
              times.push(Math.round(performance.now() - start));
            }
            times.sort((a, b) => a - b);
            pipelines.push({ entryPoint, ms: times[times.length >> 1], minMs: times[0], maxMs: times.at(-1) });
          } catch (error) {
            pipelines.push({ entryPoint, error: error.message.slice(0, 500) });
          }
        }
        device.destroy();
        return { characters: code.length, moduleMs, messages: messages.slice(0, 5), pipelines };
      }, { code, entries, repeats: REPEATS });
    }
  } finally {
    await browser.close();
    server.close();
  }
  return results;
}

if (import.meta.url === `file:///${process.argv[1].replaceAll('\\', '/')}` || process.argv[1]?.endsWith('validate.mjs')) {
  console.log(JSON.stringify(await validateWGSL(process.argv.slice(2)), null, 1));
}
