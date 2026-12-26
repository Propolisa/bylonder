// Cycles as the side module cycles.wasm (src/render/cycles.js, src/port/side-modules.js): loaded into Blender's module
// on first use, its add-on enabled, and Blender's render operator rendering Window Light (examples/rendering) with it at
// a few samples into a Render Result read through the view transform (wasm/render-api.cc), as desktop Blender 5.2's
// Cycles renders it on the CPU (tools/blender-reference/cycles-window-light.py), again the same, and denoised, its weights
// fetched when it first needs them, and as it was rendered where they cannot be, whole and in tiles; faces of two materials
// each in its own, their image files JPEG and OpenEXR; bakes in a row; a panorama saved as Radiance HDR and opened again; a
// large mesh; the 3D View's Rendered shading (wasm/cycles-view.cc), which follows a moved object, undenoised until its
// weights are there; and an animation's frames (editors/render/cycles-source.js), each as a render at that frame gives it,
// also cancelled, while it denoises too. Denoised with Use GPU, its commands pass the WebGPU worker's own checks on a
// stand-in for the GPU, and the CPU takes over where the GPU has no memory for it or stops; cancelled there, the render is
// still read, and the next one denoised. With Open Shading Language (render/osl.js), fetched when the
// scene uses it: the same image from Cycles' nodes and through a Custom camera, and a Script node, whose shader may be wrong.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Worker } from 'node:worker_threads';
import { until } from './until.js';

// Cycles renders on threads of its own (its session's).
process.env.BYLONDER_THREADS ??= '4';
const { blenderMain, blenderModule } = await import('../src/bmesh/bmesh-wasm.js');
const { panels } = await import('../src/python/bpy_interface.js');
const { blendData, pointerStruct, setContextPointer, structFind } = await import('../src/python/bpy_rna.js');
const { cyclesWarm, loadCycles } = await import('../src/render/cycles.js');
const { takeFailure } = await import('../src/render/cycles-webgpu/device.js');
const { files, provided, remoteFolder } = await import('../src/port/wasm.js');
const { weightsURL } = await import('../src/render/oidn.js');
const { subscribeReports } = await import('../src/windowmanager/wm-reports.js');
const { cyclesSource } = await import('../src/editors/render/cycles-source.js');

const { exports: x } = blenderModule;
const OPERATOR_FINISHED = 1 << 2;
const main = blenderMain();
setContextPointer(main.C);
main.readBlend(await readFile(new URL('../examples/rendering/rendering.blend', import.meta.url)));
const cycles = await loadCycles();
await cyclesWarm();
// The WebGPU device's kernels are made for this Cycles.
const kernels = JSON.parse(await readFile(new URL('../src/bmesh/cycles-kernels.json', import.meta.url), 'utf8'));
assert.equal(kernels.constants.layout, cycles.cycles_webgpu_layout() >>> 0, 'cycles-kernels.json is of another build than cycles.wasm: node tools/blender-port/cycles-webgpu/build.mjs');
// Every worker of the thread pool, spares too, loaded Cycles and its denoiser before the bytes it loads them from were freed
// (a page that rendered before reuses that memory at once).
const loads = () => Atomics.load(new Int32Array(x.memory.buffer, x.side_modules_list() >>> 0, 1), 0);
await until(() => loads() === 2 * blenderModule.workers);
assert.ok(panels.DATA_PT_lens.COMPAT_ENGINES.includes('CYCLES'), "Cycles shows Blender's camera Lens panel, as its add-on adds it");
assert.ok(!panels.DATA_PT_camera_dof.COMPAT_ENGINES.includes('CYCLES'), 'but not a panel Cycles replaces with its own');
const python = (source) => {
  files.set('/test.py', new TextEncoder().encode(source));
  main.run('script.python_file_run', { filepath: '/test.py' });
};
const written = (path) => JSON.parse(new TextDecoder().decode(files.get(path)));
const scene = pointerStruct(structFind('Scene'), main.scene, main.scene);
scene.render.engine = 'CYCLES';
assert.equal(scene.render.engine, 'CYCLES', "Cycles' add-on registered its render engine");
Object.assign(scene.render, { resolution_x: 64, resolution_y: 48, resolution_percentage: 100 });
Object.assign(scene.cycles, { samples: 4, use_denoising: false });
// A render's pixels, as 8-bit RGBA in display space.
const size = x.malloc(8) >>> 0;
function render() {
  const { status, report } = main.run('render.render', {});
  assert.ok(status & OPERATOR_FINISHED, `render.render finished: status ${status}, ${report}`);
  return result();
}
function result() {
  assert.ok(x.render_result_size(main.scene, size), 'a render result');
  const [width, height] = new Int32Array(x.memory.buffer, size, 2);
  assert.deepEqual([width, height], [scene.render.resolution_x, scene.render.resolution_y]);
  const pixels = x.malloc(width * height * 4) >>> 0;
  x.render_result_pixels(main.scene, pixels);
  const rgba = new Uint8Array(x.memory.buffer, pixels, width * height * 4).slice();
  x.free(pixels);
  return rgba;
}
const rgba = render(), count = rgba.length / 4;
assert.match(blenderModule.cString(x.render_job_status()), /Finished/, "Cycles' own status, as Blender's render_stats handlers hear it, in an opened file too");
// Lit, shaded and not blank: the pixels' brightness spreads.
const brightness = Array.from({ length: count }, (_, i) => rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2]);
const mean = brightness.reduce((a, b) => a + b) / brightness.length;
const spread = Math.sqrt(brightness.reduce((a, b) => a + (b - mean) ** 2, 0) / brightness.length);
assert.ok(mean > 30 && spread > 20, `a lit, shaded image: mean ${mean.toFixed(0)}, spread ${spread.toFixed(0)}`);
// Desktop Blender's pixels for the same samples and seed: each channel's mean difference within a few levels.
const differencesOf = (pixels, others) => [0, 1, 2].map((c) => pixels.reduce((sum, v, i) => (i % 4 === c ? sum + Math.abs(v - others[i]) : sum), 0) / (pixels.length / 4));
const differencesFrom = async (pixels, fixture) => differencesOf(pixels, await readFile(new URL(`./fixtures/cycles/${fixture}`, import.meta.url)));
const rounded = (values) => values.map((d) => d.toFixed(2)).join(', ');
const differences = await differencesFrom(rgba, 'window-light-64x48.rgba');
assert.ok(differences.every((d) => d < 2), `the render matches desktop Blender's: mean differences ${rounded(differences)} of 255`);
// Denoised by Open Image Denoise's small network. Without its weights the render ends all the same, with a warning, and
// is the same image as before (F12 twice): its session's new thread starts clean on the memory the first freed.
Object.assign(scene.cycles, { use_denoising: true, denoising_prefilter: 'FAST', denoising_quality: 'FAST' });
assert.equal(scene.cycles.denoiser, 'OPENIMAGEDENOISE', "the add-on offers Blender's denoiser");
const warnings = [];
subscribeReports(({ type, message }) => { if (type === 'WARNING') warnings.push(message); });
remoteFolder('/blender/oidn/', () => new URL('file:///none'));
assert.deepEqual(render(), rgba, 'a render again, without weights to denoise with, gives the same image');
await until(() => warnings.length);
assert.match(warnings.join(), /^Not denoised: .*weights/);
remoteFolder('/blender/oidn/', (file) => weightsURL(file.replace('.tza', '')));
const onCPU = render(), denoised = await differencesFrom(onCPU, 'window-light-64x48-denoised.rgba');
assert.ok(denoised.every((d) => d < 1), `denoised as desktop Blender does: mean differences ${rounded(denoised)} of 255`);
// In tiles, as Cycles renders what is larger than 2048 pixels, each written to a file (OpenEXR) and read back at the end,
// where the whole is denoised.
scene.cycles.tile_size = 32;
assert.ok((await differencesFrom(render(), 'window-light-64x48-denoised.rgba')).every((d) => d < 1), 'denoised in tiles too');
// Use GPU: gpu-worker.js in a thread with a stand-in for the browser's WebGPU, which takes every call as a GPU would whose
// buffers stay empty, but for a binding outside its buffer. The worker checks that it has each kernel and that each pointer
// is in the buffer its argument names.
const [CONVOLUTIONS, READY, READS, ASKED] = [0, 1, 2, 3], [NO_TENSORS, NO_READS, HOLD] = [1, 2, 3], told = (what) => Atomics.load(standIn, what);
const standIn = new Int32Array(new SharedArrayBuffer(16));
const gpu = new Worker(new URL(`data:text/javascript,${encodeURIComponent(`(${standInGPU})(${JSON.stringify(new URL('../src/render/cycles-webgpu/gpu-worker.js', import.meta.url).href)})`)}`), { workerData: standIn });
gpu.on('error', (error) => { throw error; });
gpu.postMessage({ memory: x.memory, channel: cycles.cycles_webgpu_channel() >>> 0, kernels: new URL('../src/bmesh/cycles-kernels.json', import.meta.url).href });
await until(() => told(READY));
const renderDevice = (type) => {
  python(`import bpy
preferences = bpy.context.preferences.addons['cycles'].preferences
preferences.compute_device_type = '${type}'
preferences.refresh_devices()
for device in preferences.devices: device.use = device.type == '${type}'
`);
};
renderDevice('WEBGPU');
assert.equal(scene.cycles.denoising_use_gpu, true, 'renders denoise on the GPU by default');
scene.cycles.tile_size = 2048;
render();
assert.equal(takeFailure(), null, 'the worker takes every command of the denoiser');
assert.equal(told(CONVOLUTIONS), 16, "each of the network's convolutions, whole");
Atomics.store(standIn, ASKED, NO_TENSORS);
warnings.length = 0;
assert.deepEqual(render(), onCPU, 'without memory on the GPU the CPU denoises');
assert.equal(takeFailure(), null, 'and the render is not started again');
await until(() => warnings.length);
assert.deepEqual(warnings, ['Cycles denoises on the CPU: out of memory'], 'it says why, once');
Object.assign(scene.cycles, { use_denoising: false, tile_size: 32 });
assert.deepEqual(render(), rgba, 'and one in tiles is the same image');
scene.cycles.tile_size = 2048;
// Each face its own material: eight strips, red and blue by their material index, filling the camera's view across.
// Cycles (the side module) reads the faces' material_index through Blender's attribute API in the module, by C++
// types the two share. The colours are image files, red a JPEG and blue an OpenEXR, which Cycles reads itself.
const PATTERN = [0, 1, 1, 0, 1, 0, 0, 1];
python(`import bpy
scene = bpy.context.scene
for ob in list(scene.objects):
    bpy.data.objects.remove(ob)
mesh = bpy.data.meshes.new('Strips')
mesh.from_pydata([(x, y, 0) for x in range(9) for y in (0, 1)], [], [(2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1) for i in range(8)])
for name, color, format, path in (('Red', (1, 0, 0, 1), 'JPEG', '/tmp/red.jpg'), ('Blue', (0, 0, 1, 1), 'OPEN_EXR', '/tmp/blue.exr')):
    image = bpy.data.images.new(name, 8, 8, float_buffer=format == 'OPEN_EXR')
    image.generated_color = color
    image.pixels[0]  # Generated by now, or it is saved as PNG.
    image.file_format, image.filepath_raw = format, path
    image.save()
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    emission = nodes.new('ShaderNodeEmission')
    texture = nodes.new('ShaderNodeTexImage')
    texture.image = bpy.data.images.load(path)
    mat.node_tree.links.new(texture.outputs['Color'], emission.inputs['Color'])
    mat.node_tree.links.new(emission.outputs[0], nodes.new('ShaderNodeOutputMaterial').inputs['Surface'])
    mesh.materials.append(mat)
mesh.polygons.foreach_set('material_index', ${JSON.stringify(PATTERN)})
mesh.update()
scene.collection.objects.link(bpy.data.objects.new('Strips', mesh))
camera = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
camera.data.type, camera.data.ortho_scale, camera.location = 'ORTHO', 8, (4, 0.5, 5)
scene.collection.objects.link(camera)
scene.camera = camera
`);
assert.deepEqual(['/tmp/red.jpg', '/tmp/blue.exr'].map((path) => files.get(path)[0]), [0xff, 0x76], 'a JPEG and an OpenEXR file');
const strips = (pixels) => PATTERN.map((_, i) => { const [r, , b] = pixels.slice((24 * 64 + i * 8 + 4) * 4); return r > 2 * b ? 0 : b > 2 * r ? 1 : '?'; });
const plain = render();
assert.deepEqual(strips(plain), PATTERN, 'each strip renders its own material');
// A GPU that stops once it has denoised, as the picture is read back.
scene.cycles.use_denoising = true;
Atomics.store(standIn, ASKED, NO_READS);
warnings.length = 0;
assert.deepEqual(strips(render()), PATTERN, 'the CPU denoises what the GPU cannot give back');
await until(() => warnings.length);
assert.deepEqual(warnings, ['Cycles denoises on the CPU: WebGPU: no reads'], 'and says why');
// Cancelled while the GPU denoises what it rendered: the picture is still read from it, not denoised, and with Persistent
// Data, which keeps the device, the next render runs on it.
globalThis.ImageData ??= class { constructor(data) { this.data = data; } };
globalThis.createImageBitmap ??= async (image) => image;
// A page stays while a render's loop waits; Node would end.
setInterval(() => {}, 1000);
const world = { mainSync: { blender: main, withMeshes: (run) => run() } };
scene.cycles.device = 'GPU';
scene.render.use_persistent_data = true;
Atomics.store(standIn, CONVOLUTIONS, 0);
Atomics.store(standIn, ASKED, HOLD);
const onGPU = await cyclesSource(world), cancelled = onGPU.renderFrame();
await until(() => told(CONVOLUTIONS));
const reads = told(READS);
await Promise.all([onGPU.dispose(), assert.rejects(cancelled, { name: 'AbortError' })]);
assert.ok(told(READS) > reads, 'the picture of a render cancelled in its denoise is read');
Atomics.store(standIn, CONVOLUTIONS, 0);
render();
assert.ok(told(CONVOLUTIONS) >= 16, 'the next render is denoised');
assert.equal(takeFailure(), null, 'on the same device');
scene.render.use_persistent_data = false;
Object.assign(scene.cycles, { device: 'CPU', use_denoising: false });
renderDevice('NONE');
await gpu.terminate();
// With Open Shading Language, of which nothing is loaded before: a render waits on its own thread until the page has it, or
// it is cancelled, and Cycles' nodes as its shaders give the same image, also through a camera like the scene's written in it.
assert.equal(loads(), 2 * blenderModule.workers, 'a scene without it loads nothing of Open Shading Language');
scene.cycles.shading_system = true;
const load = provided.osl_load;
let wanted = false;
provided.osl_load = () => { wanted = true; };
const waiting = await cyclesSource(world), givenUp = assert.rejects(waiting.renderFrame(), { name: 'AbortError' });
await until(() => wanted);
await Promise.all([waiting.dispose(), givenUp]);
provided.osl_load = load;
await (await cyclesSource(world)).renderFrame();
const same = (pixels, what) => assert.ok(differencesOf(pixels, plain).every((d) => d < 0.5), `${what} renders the same image: mean differences ${rounded(differencesOf(pixels, plain))} of 255`);
same(result(), 'Open Shading Language');
await until(() => loads() === 3 * blenderModule.workers);
python(`import bpy
text = bpy.data.texts.new('Lens')
text.write("""shader lens(float scale = 1.0, output point position = 0.0, output vector direction = vector(0, 0, 1), output color throughput = 1.0)
{
  position = (camera_shader_raster_position() - point(0.5)) * vector(scale, scale * 0.75, 0);
}""")
camera = bpy.context.scene.camera.data
camera.type, camera.custom_mode, camera.custom_shader = 'CUSTOM', 'INTERNAL', text
camera.cycles_custom['scale'] = camera.ortho_scale
`);
same(render(), 'a Custom camera');
scene.camera.data.type = 'ORTHO';
// A Script node on the red strips: Update makes the sockets its shader has, and the shader runs, with a loop, a break and a
// division by zero; an edit leaves no more of what was compiled than there was. What is wrong in one is reported, and the
// next render is as the one before.
python(`import bpy
text = bpy.data.texts.new('Steps')
text.write("""shader steps(int Count = 3, float Grey = 0.25 [[ string label = "Shade of Grey" ]], string Name = "a", color Tint = color(1, 0, 0), output closure color Glow = 0)
{
  color sum = Count / (Count - Count);
  for (int i = 0; i < 10; i++) {
    if (i == Count)
      break;
    sum += Grey * Tint;
  }
  Glow = sum * emission();
}
#if 0
Isn't read.
#endif""")
tree = bpy.data.materials['Red'].node_tree
node = tree.nodes.new('ShaderNodeScript')
node.script = text
tree.links.new(node.outputs['Glow'], next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL').inputs['Surface'])
import json
open('/sockets.json', 'w').write(json.dumps([[s.bl_idname, s.name, list(v) if hasattr(v := s.default_value, '__len__') and not isinstance(v, str) else v] for s in node.inputs]))
`);
assert.deepEqual(written('/sockets.json'), [['NodeSocketInt', 'Count', 3], ['NodeSocketFloat', 'Shade of Grey', 0.25], ['NodeSocketString', 'Name', 'a'], ['NodeSocketColor', 'Tint', [1, 0, 0, 1]]]);
const scripted = render(), red = PATTERN.indexOf(0) * 8 + 4, modules = provided.osl_jit_modules();
const lit = (pixels, x) => [...pixels.slice((24 * 64 + x) * 4, (24 * 64 + x) * 4 + 3)];
assert.ok(lit(scripted, red)[0] > 100 && lit(scripted, red)[1] < 60, `the shader's red: ${lit(scripted, red)}`);
const edit = (from, to) => python(`import bpy
text = bpy.data.texts['Steps']
source = text.get('source') or text.as_string()
text['source'] = source
text.from_string(source.replace(${JSON.stringify(from)}, ${JSON.stringify(to)}))
next(n for n in bpy.data.materials['Red'].node_tree.nodes if n.type == 'SCRIPT').script = text
`);
const errors = [], listen = subscribeReports(({ type, message }) => { if (type === 'ERROR') errors.push(message); });
edit('sum * emission', 'transformc("ACEScg", "Linear Rec.709", sum) * emission');
assert.ok(lit(render(), red)[0] > lit(scripted, red)[0], "an edited shader renders, with a color space of Blender's");
assert.equal(provided.osl_jit_modules(), modules, 'and what was compiled for the last one is freed');
// What a render finds out: a loop without an end, one that fills the memory, more variables than a thread's stack has room
// for, a regular expression that is none; and what the shader itself says.
for (const [from, to, error] of [['Grey * Tint;', 'Grey * Tint; i = 0;', /a loop does not end/], ['* emission();', '* emission(); for (int i = 0; i < 9; i = 0) Glow += emission();', /a loop fills the memory/],
  ['color sum =', 'float many[300000]; many[(int)(u * 9)] = u; color sum = many[(int)(v * 9)] +', /its variables need \d+ KB/],
  ['color sum =', 'color sum = regex_search(Name, "([") +', /"\(\[" is not a regular expression/], ['color sum =', 'error("at %g", P[0]); color sum =', /: at .* \(and \d+ more like it\)$/]]) {
  edit(from, to);
  render();
  await until(() => errors.some((message) => error.test(message)));
}
const says = () => errors.filter((message) => message.includes(': at ')).length;
await until(() => says() > 1);
edit('', '');
assert.deepEqual(render(), scripted, 'the next render is as before');
edit('color sum =', '\n#define TWICE(a, b) (a + b)\ncolor sum = TWICE(1) *');
assert.match(errors.join('\n'), /:5: error: .*TWICE/, 'a macro used wrongly is reported with its line');
assert.deepEqual(render(), scripted, 'and the shader stays as it was');
assert.equal(says(), 2, 'what every sample says is told once, and how often');
listen();
scene.cycles.shading_system = false;
python(`import bpy
tree = bpy.data.materials['Red'].node_tree
tree.links.new(next(n for n in tree.nodes if n.type == 'EMISSION').outputs[0], next(n for n in tree.nodes if n.type == 'OUTPUT_MATERIAL').inputs['Surface'])
`);
// Baking again and again, on the page's thread and Cycles' (object.bake into an image of the strips): the page's
// thread-locals of Cycles are its own, so no bake overwrites the allocator's state, which a later allocation trapped on.
python(`import bpy, json
ob = bpy.data.objects['Strips']
ob.data.uv_layers.new()
mat = ob.active_material
node = mat.node_tree.nodes.new('ShaderNodeTexImage')
mat.node_tree.nodes.active = node
for o in bpy.context.view_layer.objects: o.select_set(o == ob)
bpy.context.view_layer.objects.active = ob
done = 0
for i in range(8):
    node.image = bpy.data.images.new(f'Bake {i}', 32, 32, float_buffer=True)
    done += bpy.ops.object.bake(type='COMBINED', margin=2) == {'FINISHED'}
bpy.data.images['blue.exr'].reload()  # Blue's active image, baked into too.
open('/bakes.json', 'w').write(json.dumps(done))
`);
assert.equal(written('/bakes.json'), 8, 'eight bakes in a row finish');
// A panoramic camera renders the scene whole around it, which Blender's image writer saves as Radiance HDR, its range kept.
const PANORAMA = '/tmp/panorama.hdr', images = blendData(main.C).images;
Object.assign(scene.camera.data, { type: 'PANO', panorama_type: 'EQUIRECTANGULAR' });
scene.render.resolution_y = 32;
scene.render.image_settings.file_format = 'HDR';
assert.ok(main.run('render.render', {}).status & OPERATOR_FINISHED, 'a panorama renders');
images.get('Render Result').save_render(PANORAMA, scene);
assert.match(Buffer.from(files.get(PANORAMA).slice(0, 10)).toString('latin1'), /^#\?RADIANCE/, 'Blender wrote a Radiance HDR file');
const panorama = images.load(PANORAMA);
assert.deepEqual([...panorama.size], [64, 32], 'the panorama, twice as wide as high');
assert.ok(panorama.is_float, 'opened again as a float image');
scene.camera.data.type = 'ORTHO';
scene.render.resolution_y = 48;
// A mesh of 720000 triangles, whose BVH Embree builds in blocks of the system's memory, covers the strips in red.
python(`import bpy
bpy.ops.mesh.primitive_grid_add(x_subdivisions=600, y_subdivisions=600, size=10, location=(4, 0.5, 1))
bpy.context.object.data.materials.append(bpy.data.materials['Red'])
`);
const large = render();
assert.ok(large.every((value, i) => (i % 4 === 0 ? value > 200 : i % 4 === 3 || value < 50)), `a large mesh renders red, not ${large.slice(0, 3)}`);
python('import bpy\nbpy.data.objects.remove(bpy.context.object)');
// The 3D View looking down on the strips, 8 by 1 units, refines to all its samples, and again after the strips moved up
// out of the lower half, without asking for more than Blender's viewport does (view_update, view_draw). It shows them before
// the weights it denoises with have come (from a server that waits for the test), and denoised after.
const asked = [], answers = [];
let arrived = false;
const server = createServer(({ url }, response) => answers.push(async () => response.end(await readFile(weightsURL(url.slice(1))))));
await new Promise((listening) => server.listen(0, listening));
remoteFolder('/blender/oidn/', (file) => new URL(`http://localhost:${server.address().port}/${file.replace('.tza', '')}`), { starting: (file) => asked.push(file), arrived: () => { arrived = true; } });
Object.assign(scene.cycles, { preview_samples: 2, use_preview_denoising: true, preview_denoising_input_passes: 'RGB_ALBEDO', preview_denoising_quality: 'FAST' });
const [W, H] = [64, 48], half = 4;
main.view = { viewmat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -4, -0.5, -5, 1], winmat: [1 / half, 0, 0, 0, 0, W / H / half, 0, 0, 0, 0, -0.01, 0, 0, 0, 0, 1],
  winx: W, winy: H, persp: false, ofs: [-4, -0.5, 0], dist: (half * 50) / 36 };
let view = cycles.cycles_view_start(main.C, W, H, false);
// Its next image once refined: the red or blue of each strip across its middle row, whether the first, red, is in a row
// below it, and that red.
let shown = 0;
async function refined(H = 48) {
  const drawn = () => new Int32Array(x.memory.buffer, cycles.cycles_view_draw(view, main.C, W, H) >>> 0, 6), middle = H / 2;
  await until(() => {
    const [, , height, generation, status] = drawn();
    return generation !== shown && height === H && Buffer.from(x.memory.buffer, status >>> 0, 14).toString() === 'Rendering Done' && !cycles.cycles_view_pending(view);
  });
  const [pixels, width, height, generation] = drawn();
  shown = generation;
  const halves = new Uint16Array(x.memory.buffer, pixels >>> 0, width * height * 4), texel = (px, py) => halves.slice((py * width + px) * 4, (py * width + px) * 4 + 3);
  // Lit: over half (0x3800), as a denoised view is not exact.
  const lit = (px, py) => [...texel(px, py)].map((half) => +(half > 0x3800 && half < 0x8000)).join();
  return { strips: PATTERN.map((_, i) => ['1,0,0', '0,0,1'].indexOf(lit(i * 8 + 4, middle))), below: lit(4, middle - 3) === '1,0,0', red: texel(4, middle)[0] };
}
const first = await refined();
assert.deepEqual(first.strips, PATTERN, 'the 3D View shows each strip');
assert.ok(first.below, 'and them below its middle');
await until(() => answers.length);
answers.pop()();
await until(() => arrived);
// As render/cycles-view.js starts it again then.
cycles.cycles_view_stop(view);
view = cycles.cycles_view_start(main.C, W, H, false);
shown = 0;
const again = await refined();
assert.deepEqual(again.strips, PATTERN);
assert.notEqual(again.red, first.red, 'denoised, a colour is not exact');
assert.deepEqual(asked, ['rt_hdr_alb_small.tza'], 'each file is fetched once');
python(`import bpy
bpy.data.objects['Strips'].location.y = 0.45
bpy.context.view_layer.update()
`);
const moved = await refined();
assert.ok(!moved.below && moved.strips.join() === PATTERN.join(), 'the 3D View follows the strips moved up');
// The denoiser forgets the albedo it no longer gets, of another size than the view's now.
scene.cycles.preview_denoising_input_passes = 'RGB';
assert.deepEqual((await refined(40)).strips, PATTERN);
cycles.cycles_view_stop(view);
// Render Animation: each frame is the scene there, as a render at that frame gives it (the strips keyed, a marker's wide
// camera at the last), and a file of Blender's writer. The GPU stops in the first: that frame and the later ones go on
// the CPU, until the animation ends.
python(`import bpy
scene = bpy.context.scene
strips, camera = bpy.data.objects['Strips'], scene.camera
for frame, x in ((1, 0), (3, 3)):
    strips.location.x = x
    strips.keyframe_insert('location', index=0, frame=frame)
wide = bpy.data.objects.new('Wide', camera.data.copy())
wide.data.ortho_scale, wide.location = 16, camera.location
scene.collection.objects.link(wide)
scene.timeline_markers.new('Near', frame=1).camera = camera
scene.timeline_markers.new('Wide', frame=3).camera = wide
`);
Object.assign(scene.render, { resolution_x: 16, resolution_y: 16 });
scene.render.image_settings.file_format = 'OPEN_EXR';
scene.cycles.samples = 1;
const stills = [1, 2, 3].map((frame) => { main.frame = frame; return render(); });
// The WebGPU device's channel (cycles-webgpu.cc): the device withheld, and stopped with an error's text.
const [WITHHELD, STOPPED, ERROR] = [5, 6, 124], words = cycles.cycles_webgpu_channel() >>> 0, channel = new Int32Array(x.memory.buffer, words, STOPPED + 1);
function stopDevice() {
  new Uint8Array(x.memory.buffer, words + ERROR).set(new TextEncoder().encode('WebGPU: lost\0'));
  Atomics.store(channel, STOPPED, 1);
}
warnings.length = 0;
const ended = [];
// Its waits (Atomics.waitAsync) do not hold Node.
setInterval(() => {}, 1000);
const animation = () => cyclesSource(world, () => ({ async advance(frame) { main.frame = frame; }, dispose: () => ended.push(x.render_job_running(main.C, main.scene)) }));
const upright = (rgba) => Array.from({ length: 16 }, (_, y) => [...rgba.subarray((15 - y) * 64, (16 - y) * 64)]).flat();
const source = await animation();
for (const [i, still] of stills.entries()) {
  let stopping = !i;
  const image = await source.renderFrame(i + 1, () => { if (stopping) stopDevice(); stopping = false; });
  assert.deepEqual([...image.data], upright(still), `frame ${i + 1} is the scene at that frame`);
  assert.equal(channel[WITHHELD], 1, `frame ${i + 1} is rendered without the GPU that stopped`);
  const [{ blob, suffix }] = source.files();
  assert.deepEqual([suffix, new DataView(await blob.arrayBuffer()).getUint32(0, true)], ['.exr', 20000630], 'saved as OpenEXR');
}
assert.equal(new Set(stills.map(String)).size, 3, 'and no two are alike');
await source.dispose();
assert.deepEqual(warnings, ["Cycles' WebGPU device stopped (lost): rendering on the CPU"], 'told once');
assert.equal(channel[WITHHELD], 0, 'the next render takes the GPU again');
// Cancelled in a frame of far more samples than it is given time for, the job has ended before the scene is put back.
scene.cycles.samples = 1 << 20;
const long = await animation(), frame = long.renderFrame(1, () => { throw new DOMException('Render cancelled', 'AbortError'); });
await assert.rejects(frame, { name: 'AbortError' });
await long.dispose();
assert.deepEqual(ended.map(Boolean), [false, false], 'no job is left');
// Cancelled while it denoises and waits for the first of its networks, it asks for no other.
Object.assign(scene.cycles, { samples: 1, use_denoising: true, denoising_prefilter: 'ACCURATE' });
asked.length = 0;
const denoising = await animation();
await assert.rejects(denoising.renderFrame(1, () => { if (asked.length) throw new DOMException('Render cancelled', 'AbortError'); }), { name: 'AbortError' });
await denoising.dispose();
assert.equal(asked.length, 1, `asked for ${asked}`);
scene.cycles.use_denoising = false;
// One cancelled while Cycles loads never takes hold of the scene.
let held = 0;
await (await cyclesSource(world, () => held++)).dispose();
assert.equal(held, 0);
// Stereoscopy gives a file a view; a format Blender does not write here says so.
Object.assign(scene.render, { use_multiview: true });
Object.assign(scene.render.image_settings, { file_format: 'PNG', views_format: 'INDIVIDUAL' });
const pair = await animation();
await pair.renderFrame(1);
assert.deepEqual(pair.files().map(({ suffix }) => suffix).sort(), ['_L.png', '_R.png'], 'a left and a right file');
scene.render.use_multiview = false;
scene.render.image_settings.file_format = 'AVIF';
assert.throws(() => pair.files(), /^Error: Blender wrote no AVIF file \(.+\): pick another/);
assert.deepEqual([...files.keys()].filter((path) => path.startsWith('/tmp/render/')), [], 'nothing stays behind');
await pair.dispose();
// With motion blur a frame's shutter ends in the next one: a simulation is stepped there first, so a frame just reached
// is the frame it is once played past.
python(`import bpy
scene, strips = bpy.context.scene, bpy.data.objects['Strips']
strips.animation_data_clear()
bpy.context.view_layer.objects.active = strips
bpy.ops.rigidbody.object_add(type='ACTIVE')
scene.gravity = (0, -300, 0)
scene.render.use_motion_blur = True
`);
scene.cycles.samples = 4;
const falls = await animation(), reached = await falls.renderFrame(4);
main.frame = 8;
assert.deepEqual(await falls.renderFrame(4), reached, 'a blurred frame of a simulation is whole when it is reached');
await falls.dispose();
x.free(size);
console.log(`Cycles renders Window Light as desktop Blender does, again too: mean differences ${rounded(differences)} of 255 per channel, denoised ${rounded(denoised)}; each face its own material, a panorama as HDR, a large mesh, the 3D View, an animation, and Open Shading Language`);
process.exit(0);

// In a thread of its own: `standIn` counts the convolutions launched and the buffers read, and has that the worker is ready
// and what is asked of the GPU: to have no memory for the denoiser's tensors, to let nothing be read, or not to end a
// denoise before something else is read.
async function standInGPU(url) {
  const { parentPort, workerData: standIn } = process.getBuiltinModule('node:worker_threads'), { readFileSync } = process.getBuiltinModule('node:fs');
  const nothing = () => {}, [NO_TENSORS, NO_READS, HOLD] = [1, 2, 3], asked = (what) => Atomics.load(standIn, 3) === what;
  let work = Promise.resolve(), end = nothing;
  const buffer = ({ size, label }) => ({
    size, label, destroy: nothing, unmap: nothing,
    async mapAsync() { if (asked(NO_READS)) throw Error('no reads'); },
    getMappedRange(at, length = size) { Atomics.add(standIn, 2, 1); return new ArrayBuffer(length); },
  });
  function launch(label) {
    if (!label.startsWith('conv_')) return;
    if (Atomics.compareExchange(standIn, 3, HOLD, 0) === HOLD) work = new Promise((resolve) => { end = resolve; });
    Atomics.add(standIn, 0, 1);
  }
  const pass = (label) => ({ setPipeline: nothing, setBindGroup: nothing, end: nothing, dispatchWorkgroupsIndirect: nothing, dispatchWorkgroups: () => launch(label) });
  const device = {
    features: new Set(), limits: { maxBufferSize: 2 ** 30 }, lost: new Promise(nothing), addEventListener: nothing,
    queue: { submit: nothing, writeBuffer: nothing, onSubmittedWorkDone: () => work },
    createBuffer: buffer, createShaderModule: nothing, createBindGroupLayout: nothing, createPipelineLayout: nothing, createComputePipeline: nothing, createComputePipelineAsync: async () => ({}),
    createCommandEncoder: () => ({ beginComputePass: ({ label }) => pass(label), copyBufferToBuffer: () => end(), clearBuffer: nothing, finish: nothing }),
    createBindGroup({ entries }) {
      for (const { resource: { buffer, offset = 0, size = buffer.size - offset } } of entries) if (offset % 256 || offset + size > buffer.size) throw Error(`a binding of ${size} at ${offset} in ${buffer.label}`);
    },
    pushErrorScope: nothing, popErrorScope: async () => (asked(NO_TENSORS) ? {} : null),
  };
  const constants = new Proxy({}, { get: () => 0 });
  Object.assign(globalThis, { GPUBufferUsage: constants, GPUShaderStage: constants, GPUMapMode: constants });
  const adapter = { features: new Set(), limits: { maxBufferSize: 2 ** 30, maxStorageBufferBindingSize: 2 ** 30 }, requestDevice: async () => device };
  Object.defineProperty(globalThis, 'navigator', { value: { gpu: { requestAdapter: async () => adapter } } });
  globalThis.fetch = async (file) => ({ ok: true, json: async () => JSON.parse(readFileSync(new URL(file))) });
  globalThis.addEventListener = (type, listener) => parentPort.on('message', (data) => listener({ data }));
  globalThis.postMessage = ({ ready }) => ready && Atomics.store(standIn, 1, 1);
  await import(url);
}
