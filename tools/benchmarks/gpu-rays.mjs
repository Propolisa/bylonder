// The WebGPU path tracer (src/render/gpu-rays) on a scene of cycles-rays.mjs, in Playwright's Chromium on this machine's GPU.
//   node tools/benchmarks/gpu-rays.mjs scene.json [picture.png] [samples] [bounces] [width] [high-performance|low-power]
// Prints rays and samples per second per size; writes Cycles (scene.rgba, if there) | this tracer | their difference
// side by side, and the mean CIE76 colour difference of the two.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { E2E_CHROME, GL_ARGS } from '../../tests/e2e/tools.mjs';
import { chromium } from 'playwright';

const [sceneFile, picture = 'gpu-rays.png', samples = '128', bounces = '4', across = '320', power = 'high-performance'] = process.argv.slice(2);
const root = fileURLToPath(new URL('../../', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.html': 'text/html' };
const server = createServer(async (request, response) => {
  const path = join(root, decodeURIComponent(new URL(request.url, 'http://x').pathname));
  const body = await readFile(path).catch(() => null);
  if (!body) return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body);
}).listen(0);
const scene = JSON.parse(await readFile(sceneFile, 'utf8'));
const arrays = new Float32Array((await readFile(sceneFile.replace(/\.json$/, '.f32'))).buffer.slice(0));
scene.positions = [...arrays.subarray(0, arrays.length / 2)];
scene.normals = [...arrays.subarray(arrays.length / 2)];
const rgba = sceneFile.replace(/\.json$/, '.rgba');
const width = Number(across), height = Math.round((width * scene.resolution[1]) / scene.resolution[0]);
const cycles = existsSync(rgba) ? [...(await readFile(rgba))] : null;

const args = GL_ARGS.filter((arg) => power === 'high-performance' || arg !== '--force_high_performance_gpu');
const browser = await chromium.launch({ args, executablePath: E2E_CHROME });
try {
  const page = await browser.newPage();
  page.on('console', (m) => m.type() === 'error' && console.error(m.text()));
  page.on('pageerror', (e) => console.error(e.message));
  await page.goto(`http://localhost:${server.address().port}/tools/benchmarks/gpu-rays.html`);
  await page.waitForFunction(() => window.ready);
  const sizes = [[width, height], [width * 4, height * 4]];
  const result = await page.evaluate((options) => window.run(options), { scene, sizes, samples: Number(samples), bounces: Number(bounces), power, cycles: cycles?.length === width * height * 4 ? cycles : null });
  await writeFile(picture, Buffer.from(result.picture.split(',')[1], 'base64'));
  delete result.picture;
  console.log(JSON.stringify(result, null, 1));
} finally {
  await browser.close();
  server.close();
}
