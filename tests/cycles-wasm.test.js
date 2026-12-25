// Cycles as the side module cycles.wasm (src/render/cycles.js, src/port/side-modules.js): loaded into Blender's module
// on first use, its add-on enabled, and Blender's render operator rendering Window Light (examples/rendering) with it at
// a few samples into a Render Result read through the view transform (wasm/render-api.cc), as desktop Blender 5.2's
// Cycles renders it on the CPU (tools/blender-reference/cycles-window-light.py), and again the same; faces of two
// materials each in its own; bakes in a row; a panorama saved as Radiance HDR and opened again; a large mesh; and the 3D
// View's Rendered shading (wasm/cycles-view.cc), which follows a moved object.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { until } from './until.js';

// Cycles renders on threads of its own (its session's).
process.env.BYLONDER_THREADS ??= '4';
const { blenderMain, blenderModule } = await import('../src/bmesh/bmesh-wasm.js');
const { panels } = await import('../src/python/bpy_interface.js');
const { blendData, pointerStruct, setContextPointer, structFind } = await import('../src/python/bpy_rna.js');
const { cyclesWarm, loadCycles } = await import('../src/render/cycles.js');
const { files } = await import('../src/port/wasm.js');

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
// Every worker of the thread pool, spares too, loaded Cycles before the bytes it loads them from were freed (a page that
// rendered before reuses that memory at once).
const loads = () => Atomics.load(new Int32Array(x.memory.buffer, x.side_modules_list() >>> 0, 1), 0);
await until(() => loads() === blenderModule.workers);
assert.ok(panels.DATA_PT_lens.COMPAT_ENGINES.includes('CYCLES'), "Cycles shows Blender's camera Lens panel, as its add-on adds it");
assert.ok(!panels.DATA_PT_camera_dof.COMPAT_ENGINES.includes('CYCLES'), 'but not a panel Cycles replaces with its own');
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
  assert.ok(x.render_result_size(main.scene, size), 'a render result');
  const [width, height] = new Int32Array(x.memory.buffer, size, 2);
  assert.deepEqual([width, height], [64, 48]);
  const pixels = x.malloc(width * height * 4) >>> 0;
  x.render_result_pixels(main.scene, pixels);
  const rgba = new Uint8Array(x.memory.buffer, pixels, width * height * 4).slice();
  x.free(pixels);
  return rgba;
}
const rgba = render(), count = rgba.length / 4;
// Lit, shaded and not blank: the pixels' brightness spreads.
const brightness = Array.from({ length: count }, (_, i) => rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2]);
const mean = brightness.reduce((a, b) => a + b) / brightness.length;
const spread = Math.sqrt(brightness.reduce((a, b) => a + (b - mean) ** 2, 0) / brightness.length);
assert.ok(mean > 30 && spread > 20, `a lit, shaded image: mean ${mean.toFixed(0)}, spread ${spread.toFixed(0)}`);
// Desktop Blender's pixels for the same samples and seed: each channel's mean difference within a few levels.
const blender = await readFile(new URL('./fixtures/cycles/window-light-64x48.rgba', import.meta.url));
const differences = [0, 1, 2].map((c) => rgba.reduce((sum, v, i) => (i % 4 === c ? sum + Math.abs(v - blender[i]) : sum), 0) / count);
assert.ok(differences.every((d) => d < 2), `the render matches desktop Blender's: mean differences ${differences.map((d) => d.toFixed(2)).join(', ')} of 255`);
// Rendering again (F12 twice) renders the same image: its session's new thread starts clean on the memory the first freed.
assert.deepEqual(render(), rgba, 'a render again gives the same image');
// Each face its own material: eight strips, red and blue by their material index, filling the camera's view across.
// Cycles (the side module) reads the faces' material_index through Blender's attribute API in the module, by C++
// types the two share.
const PATTERN = [0, 1, 1, 0, 1, 0, 0, 1];
files.set('/strips.py', new TextEncoder().encode(`import bpy
scene = bpy.context.scene
for ob in list(scene.objects):
    bpy.data.objects.remove(ob)
mesh = bpy.data.meshes.new('Strips')
mesh.from_pydata([(x, y, 0) for x in range(9) for y in (0, 1)], [], [(2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1) for i in range(8)])
for name, color in (('Red', (1, 0, 0, 1)), ('Blue', (0, 0, 1, 1))):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    emission = nodes.new('ShaderNodeEmission')
    emission.inputs['Color'].default_value = color
    mat.node_tree.links.new(emission.outputs[0], nodes.new('ShaderNodeOutputMaterial').inputs['Surface'])
    mesh.materials.append(mat)
mesh.polygons.foreach_set('material_index', ${JSON.stringify(PATTERN)})
mesh.update()
scene.collection.objects.link(bpy.data.objects.new('Strips', mesh))
camera = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
camera.data.type, camera.data.ortho_scale, camera.location = 'ORTHO', 8, (4, 0.5, 5)
scene.collection.objects.link(camera)
scene.camera = camera
`));
main.run('script.python_file_run', { filepath: '/strips.py' });
const strips = render(), at = (x, y) => strips.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 3);
const seen = PATTERN.map((_, i) => { const [r, , b] = at(i * 8 + 4, 24); return r > b ? 0 : 1; });
assert.deepEqual(seen, PATTERN, `each strip renders its own material: ${seen.join('')}, not ${PATTERN.join('')}`);
// Baking again and again, on the page's thread and Cycles' (object.bake into an image of the strips): the page's
// thread-locals of Cycles are its own, so no bake overwrites the allocator's state, which a later allocation trapped on.
files.set('/bakes.py', new TextEncoder().encode(`import bpy, json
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
open('/bakes.json', 'w').write(json.dumps(done))
`));
main.run('script.python_file_run', { filepath: '/bakes.py' });
assert.equal(JSON.parse(new TextDecoder().decode(files.get('/bakes.json'))), 8, 'eight bakes in a row finish');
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
files.set('/large.py', new TextEncoder().encode(`import bpy
bpy.ops.mesh.primitive_grid_add(x_subdivisions=600, y_subdivisions=600, size=10, location=(4, 0.5, 1))
bpy.context.object.data.materials.append(bpy.data.materials['Red'])
`));
main.run('script.python_file_run', { filepath: '/large.py' });
const large = render();
assert.ok(large.every((value, i) => (i % 4 === 0 ? value > 200 : i % 4 === 3 || value < 50)), `a large mesh renders red, not ${large.slice(0, 3)}`);
files.set('/large.py', new TextEncoder().encode('import bpy\nbpy.data.objects.remove(bpy.context.object)'));
main.run('script.python_file_run', { filepath: '/large.py' });
x.free(size);
// The 3D View looking down on the strips, 8 by 1 units, refines to all its samples, and again after the strips moved up
// out of the lower half, without asking for more than Blender's viewport does (view_update, view_draw).
scene.cycles.preview_samples = 2;
scene.cycles.use_preview_denoising = false;
const [W, H] = [64, 48], half = 4;
main.view = { viewmat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -4, -0.5, -5, 1], winmat: [1 / half, 0, 0, 0, 0, W / H / half, 0, 0, 0, 0, -0.01, 0, 0, 0, 0, 1],
  winx: W, winy: H, persp: false, ofs: [-4, -0.5, 0], dist: (half * 50) / 36 };
const view = cycles.cycles_view_start(main.C, W, H, false);
// Its next image once refined: the red or blue of each strip across its middle row, and whether the first, red, is in a row below it.
let shown = 0;
async function refined() {
  const drawn = () => new Int32Array(x.memory.buffer, cycles.cycles_view_draw(view, main.C, W, H) >>> 0, 6);
  await until(() => {
    const [, , , generation, status] = drawn();
    return generation !== shown && Buffer.from(x.memory.buffer, status >>> 0, 14).toString() === 'Rendering Done' && !cycles.cycles_view_pending(view);
  });
  const [pixels, width, height, generation] = drawn();
  shown = generation;
  const halves = new Uint16Array(x.memory.buffer, pixels >>> 0, width * height * 4), texel = (px, py) => halves.slice((py * width + px) * 4, (py * width + px) * 4 + 3);
  return { strips: PATTERN.map((_, i) => { const [r, , b] = texel(i * 8 + 4, 24); return r > b ? 0 : 1; }), below: texel(4, 21)[0] > 0 && !texel(4, 21)[2] };
}
const first = await refined();
assert.deepEqual(first.strips, PATTERN, 'the 3D View shows each strip');
assert.ok(first.below, 'and them below its middle');
files.set('/move.py', new TextEncoder().encode(`import bpy
bpy.data.objects['Strips'].location.y = 0.45
bpy.context.view_layer.update()
`));
main.run('script.python_file_run', { filepath: '/move.py' });
const moved = await refined();
assert.ok(!moved.below && moved.strips.join() === PATTERN.join(), 'the 3D View follows the strips moved up');
cycles.cycles_view_stop(view);
console.log(`Cycles renders Window Light as desktop Blender does, again too: mean differences ${differences.map((d) => d.toFixed(2)).join(', ')} of 255 per channel; each face its own material, a panorama as HDR, a large mesh and the 3D View`);
process.exit(0);
