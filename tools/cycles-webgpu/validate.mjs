// Whether Chrome's WebGPU takes the transpiled kernels: the WGSL as a shader module, and a compute pipeline per entry
// point, with the time each took, in Playwright's Chromium on this machine's GPU (E2E_CHROME for an installed Chrome).
//   node tools/cycles-webgpu/validate.mjs [kernel.wgsl]
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { E2E_CHROME, GL_ARGS } from '../../tests/e2e/tools.mjs';
import { chromium } from 'playwright';

const file = process.argv[2] ?? fileURLToPath(new URL('../../.tools/cycles-webgpu/kernel.wgsl', import.meta.url));
const code = await readFile(file, 'utf8');
const entries = [...code.matchAll(/@compute[^\n]*\n?\s*fn (\w+)/g)].map(([, name]) => name);
const server = createServer((request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')).listen(0);
const browser = await chromium.launch({ args: GL_ARGS, executablePath: E2E_CHROME });
try {
  const page = await browser.newPage();
  await page.goto(`http://localhost:${server.address().port}/`);
  const result = await page.evaluate(async ({ code, entries }) => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const device = await adapter.requestDevice({ requiredLimits: { maxStorageBuffersPerShaderStage: adapter.limits.maxStorageBuffersPerShaderStage } });
    let start = performance.now();
    const module = device.createShaderModule({ code });
    const messages = (await module.getCompilationInfo()).messages.map((m) => `${m.type} ${m.lineNum}:${m.linePos} ${m.message}`);
    const moduleMs = performance.now() - start;
    const pipelines = [];
    for (const entryPoint of entries) {
      start = performance.now();
      try {
        await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint } });
        pipelines.push({ entryPoint, ms: Math.round(performance.now() - start) });
      } catch (error) {
        pipelines.push({ entryPoint, error: error.message.slice(0, 2000) });
      }
    }
    return { adapter: adapter.info?.architecture, moduleMs: Math.round(moduleMs), messages: messages.slice(0, 20), pipelines };
  }, { code, entries });
  console.log(JSON.stringify({ wgsl: file, characters: code.length, entries, ...result }, null, 1));
} finally {
  await browser.close();
  server.close();
}
