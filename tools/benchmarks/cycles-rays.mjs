// CPU Cycles' speed on a scene, and the scene's triangles for the GPU ray tracer.
//   node tools/benchmarks/cycles-rays.mjs [scene.blend] [out.json] [width] [samples] [bounces] [diffuse]
// diffuse: every surface Cycles' material override, a grey Diffuse BSDF, as the GPU tracer shades.
// Prints seconds per render, writes the scene (bylonder_gpu_scene.py) to out.json and out.f32 and the render's display
// RGBA to out.rgba.
import { readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';

process.env.BYLONDER_THREADS ??= String(availableParallelism());
const [blend = 'examples/rendering/rendering.blend', out = 'scene-triangles.json', width = '320', samples = '16', bounces = '4', diffuse] = process.argv.slice(2);
const { blenderMain, blenderModule } = await import('../../src/bmesh/bmesh-wasm.js');
await import('../../src/python/bpy_interface.js');
const { pointerStruct, setContextPointer, structFind } = await import('../../src/python/bpy_rna.js');
const { loadCycles } = await import('../../src/render/cycles.js');
const { files } = await import('../../src/port/wasm.js');

const main = blenderMain();
setContextPointer(main.C);
main.readBlend(await readFile(blend));
await loadCycles();

// Cycles as the GPU tracer samples: a box pixel filter, no clamping of indirect light.
files.set('/setup.py', new TextEncoder().encode(`import bpy
scene = bpy.context.scene
scene.cycles.pixel_filter_type, scene.cycles.filter_width = 'BOX', 1.0
scene.cycles.sample_clamp_indirect = 0
if ${diffuse ? 'True' : 'False'}:
    ma = bpy.data.materials.new('Diffuse Override')
    node = ma.node_tree.nodes.new('ShaderNodeBsdfDiffuse')
    node.inputs['Color'].default_value = (0.8, 0.8, 0.8, 1)
    ma.node_tree.links.new(node.outputs[0], ma.node_tree.nodes['Material Output'].inputs['Surface'])
    bpy.context.view_layer.material_override = ma
`));
main.run('script.python_file_run', { filepath: '/setup.py' });
files.set('/blender/scripts/modules/bylonder_gpu_scene.py', await readFile(new URL('../../src/render/gpu-rays/bylonder_gpu_scene.py', import.meta.url)));
files.set('/write-scene.py', new TextEncoder().encode(`import importlib
importlib.invalidate_caches()
try:
    import bylonder_gpu_scene
    bylonder_gpu_scene.write('/scene')
except Exception:
    import traceback
    open('/scene.error', 'w').write(traceback.format_exc())
`));
main.run('script.python_file_run', { filepath: '/write-scene.py' });
if (files.get('/scene.error')) throw Error(new TextDecoder().decode(files.get('/scene.error')));
await writeFile(out, files.get('/scene.json'));
await writeFile(out.replace(/\.json$/, '.f32'), files.get('/scene.f32'));

const scene = pointerStruct(structFind('Scene'), main.scene, main.scene);
const [rx, ry] = [scene.render.resolution_x, scene.render.resolution_y];
const w = Number(width), h = Math.round((w * ry) / rx);
scene.render.engine = 'CYCLES';
Object.assign(scene.render, { resolution_x: w, resolution_y: h, resolution_percentage: 100 });
Object.assign(scene.cycles, { samples: Number(samples), use_denoising: false, use_adaptive_sampling: false, max_bounces: Number(bounces) });
const time = () => {
  const start = performance.now();
  main.run('render.render', {});
  return (performance.now() - start) / 1000;
};
time();
const seconds = Math.min(time(), time());
const { exports: x } = blenderModule;
const size = x.malloc(8) >>> 0, image = x.malloc(w * h * 4) >>> 0;
x.render_result_size(main.scene, size);
x.render_result_pixels(main.scene, image);
await writeFile(out.replace(/\.json$/, '.rgba'), new Uint8Array(x.memory.buffer, image, w * h * 4));
const pixels = w * h * Number(samples);
console.log(JSON.stringify({ threads: blenderModule.workers, width: w, height: h, samples: Number(samples), bounces: Number(bounces), seconds, samplesPerSecond: pixels / seconds }));
process.exit(0);
