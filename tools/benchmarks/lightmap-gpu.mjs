// Bake Lightmaps' light by Cycles on the CPU and by the GPU tracer (render/gpu-lightmaps.js), side by side.
//   node tools/benchmarks/lightmap-gpu.mjs scene.blend out-dir [size] [samples] [object names..., or - for none]
// Bakes each named mesh (default: every mesh) with Direct on, Cycles in this process (Node, its threads) and the GPU in
// Playwright's Chromium; writes out-dir/lightmaps.png (Cycles | GPU | difference x10 per object, before denoising)
// and prints the seconds each took and the mean relative difference of their light.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';

process.env.BYLONDER_THREADS ??= String(availableParallelism());
const [blend, out, size = '256', samples = '64', ...names] = process.argv.slice(2);
const { blenderMain } = await import('../../src/bmesh/bmesh-wasm.js');
await import('../../src/python/bpy_interface.js');
const { setContextPointer } = await import('../../src/python/bpy_rna.js');
const { loadCycles } = await import('../../src/render/cycles.js');
const { files } = await import('../../src/port/wasm.js');
await import('../../src/io_scene_babylon/lightmaps.js');
const { registerRuntimeTypes } = await import('../../src/runtimes/runtimes.js');
const { bylonderIcon } = await import('../../src/python/bpy_icons.js');

registerRuntimeTypes(bylonderIcon());
const main = blenderMain();
setContextPointer(main.C);
main.readBlend(await readFile(blend));
await loadCycles();
await mkdir(out, { recursive: true });
for (const module of ['bylonder_lightmaps.py', 'gpu-rays/bylonder_gpu_scene.py']) {
  files.set(`/blender/scripts/modules/${module.split('/').pop()}`, await readFile(new URL(`../../src/render/${module}`, import.meta.url)));
}
files.set('/lightmap-gpu.py', new TextEncoder().encode(`import importlib, json, time, traceback
importlib.invalidate_caches()
try:
    import bpy
    import bylonder_lightmaps as lightmaps, bylonder_gpu_scene as scene
    names = [n for n in ${JSON.stringify(names)} if n != '-'] if ${JSON.stringify(names)} else [o.name for o in bpy.context.scene.objects if o.type == 'MESH' and not o.hide_render]
    result = {'issues': scene.issues(), 'triangles': scene.write('/scene'), 'objects': []}
    for name in names:
        ob = bpy.data.objects[name]
        timing = {}
        for gpu in (False, True):
            start = time.time()
            bake = lightmaps.Bake(ob, ${Number(size)}, True, ${Number(samples)}, gpu)
            for step in bake.steps:
                bpy.ops.object.bake(**bake.begin(step))
                bake.end(step)
            timing['gpu_texels' if gpu else 'cycles'] = time.time() - start
            lightmaps.current = bake
            if gpu:
                lightmaps.write_texels(f'/texels-{name}.f32')
            else:
                open(f'/cycles-{name}.f32', 'wb').write(bake.pixels['light'].astype('<f4').tobytes())
            bake.restore()
        result['objects'].append({'name': name, **timing})
except Exception:
    result = {'error': traceback.format_exc()}
open('/lightmap-gpu.json', 'w').write(json.dumps(result))
`));
main.run('script.python_file_run', { filepath: '/lightmap-gpu.py' });
const result = JSON.parse(new TextDecoder().decode(files.get('/lightmap-gpu.json')));
if (result.error) throw Error(result.error);
for (const name of ['scene.json', 'scene.f32']) await writeFile(join(out, name), files.get(`/${name}`));
for (const { name } of result.objects) {
  await writeFile(join(out, `texels-${name}.f32`), files.get(`/texels-${name}.f32`));
  await writeFile(join(out, `cycles-${name}.f32`), files.get(`/cycles-${name}.f32`));
}
console.log(JSON.stringify({ issues: result.issues, triangles: result.triangles, objects: result.objects }));

// The GPU's bakes in Chromium, and the picture.
const { chromium } = await import('playwright');
const { E2E_CHROME, GL_ARGS } = await import('../../tests/e2e/tools.mjs');
const { createServer } = await import('node:http');
const root = new URL('../../', import.meta.url);
const server = createServer(async (request, response) => {
  const body = await readFile(new URL(`.${new URL(request.url, 'http://x').pathname}`, root)).catch(() => null);
  if (!body) return response.writeHead(404).end();
  response.writeHead(200, { 'content-type': request.url.endsWith('.js') ? 'text/javascript' : 'text/html' }).end(body);
}).listen(0);
const browser = await chromium.launch({ args: GL_ARGS, executablePath: E2E_CHROME });
try {
  const page = await browser.newPage();
  page.on('console', (m) => m.type() === 'error' && console.error(m.text()));
  await page.goto(`http://localhost:${server.address().port}/tools/benchmarks/gpu-rays.html`);
  const floats = async (name) => [...new Float32Array((await readFile(join(out, name))).buffer.slice(0))];
  const sceneArrays = await floats('scene.f32');
  const bakes = [];
  for (const { name } of result.objects) bakes.push({ name, texels: await floats(`texels-${name}.f32`), cycles: await floats(`cycles-${name}.f32`) });
  const compared = await page.evaluate(async ({ meta, sceneArrays, bakes, size, samples }) => {
    const { uploadScene } = await import('/src/render/gpu-rays/scene.js');
    const { bakeLight } = await import('/src/render/gpu-rays/bake.js');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize } });
    device.addEventListener('uncapturederror', (event) => console.error(event.error.message));
    const arrays = new Float32Array(sceneArrays);
    const start = performance.now();
    const scene = uploadScene(device, { ...meta, positions: arrays.subarray(0, arrays.length / 2), normals: arrays.subarray(arrays.length / 2) });
    const upload = (performance.now() - start) / 1000;
    const canvas = document.createElement('canvas');
    canvas.width = size * 3; canvas.height = size * bakes.length;
    const context = canvas.getContext('2d');
    const results = [];
    for (const [row, { name, texels, cycles }] of bakes.entries()) {
      const data = new Float32Array(texels), count = data.length / 8;
      const begin = performance.now();
      const gpu = await bakeLight(device, scene, { points: data.subarray(0, count * 4), normals: data.subarray(count * 4), samples, bounces: meta.bounces, lamps: true });
      const seconds = (performance.now() - begin) / 1000;
      // Mean relative difference over texels with a surface, of the light's luminance, and pictures over the peak.
      let difference = 0, total = 0, peak = 0;
      const sums = [[0, 0, 0], [0, 0, 0]];
      for (let i = 0; i < count; i++) if (data[i * 4 + 3]) peak = Math.max(peak, cycles[i * 3], cycles[i * 3 + 1], cycles[i * 3 + 2]);
      const panels = [new Uint8ClampedArray(count * 4), new Uint8ClampedArray(count * 4), new Uint8ClampedArray(count * 4)];
      const srgb = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
      for (let i = 0; i < count; i++) {
        const y = (count / size - 1 - Math.floor(i / size)) * size + (i % size);
        const luminance = (rgb, k) => 0.2126 * rgb[k * 3] + 0.7152 * rgb[k * 3 + 1] + 0.0722 * rgb[k * 3 + 2];
        if (data[i * 4 + 3]) {
          difference += Math.abs(luminance(gpu, i) - luminance(cycles, i)); total += luminance(cycles, i);
          for (let c = 0; c < 3; c++) { sums[0][c] += cycles[i * 3 + c]; sums[1][c] += gpu[i * 3 + c]; }
        }
        for (let c = 0; c < 3; c++) {
          panels[0][y * 4 + c] = srgb(Math.min(1, cycles[i * 3 + c] / peak));
          panels[1][y * 4 + c] = srgb(Math.min(1, gpu[i * 3 + c] / peak));
          panels[2][y * 4 + c] = 2550 * Math.abs(gpu[i * 3 + c] - cycles[i * 3 + c]) / peak;
        }
        for (const panel of panels) panel[y * 4 + 3] = 255;
      }
      panels.forEach((pixels, column) => context.putImageData(new ImageData(pixels, size, size), column * size, row * size));
      results.push({ name, gpuSeconds: seconds, relativeDifference: difference / total, gpuOverCycles: sums[1].map((v, c) => v / sums[0][c]) });
    }
    return { upload, results, picture: canvas.toDataURL('image/png') };
  }, { meta: JSON.parse(await readFile(join(out, 'scene.json'), 'utf8')), sceneArrays, bakes, size: Number(size), samples: Number(samples) });
  await writeFile(join(out, 'lightmaps.png'), Buffer.from(compared.picture.split(',')[1], 'base64'));
  delete compared.picture;
  console.log(JSON.stringify(compared, null, 1));
} finally {
  await browser.close();
  server.close();
}
process.exit(0);
