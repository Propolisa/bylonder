// SPDX-License-Identifier: MIT OR Apache-2.0
// Bake Lightmaps on the GPU (Render properties > Bake > Lightmaps > GPU): Cycles bakes where each texel is, and
// Bylonder's WebGPU ray tracer (render/gpu-rays) traces its light, as Cycles' Diffuse bake gives it. Where the scene
// has what the tracer cannot shade as Cycles does (bylonder_gpu_scene.issues), Cycles bakes the light itself.
import { __class__, __kwargtrans__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { files, read } from '../port/wasm.js';
import { registerClass } from '../python/bpy_rna.js';
import { registerSettings } from '../runtimes/runtimes.js';
import { report } from '../windowmanager/wm-reports.js';
import { whenCyclesLoads } from './cycles.js';
import { bakeLight } from './gpu-rays/bake.js';
import { uploadScene } from './gpu-rays/scene.js';

const kw = (keywords) => __kwargtrans__(keywords);
const SCRIPT = new URL('./gpu-rays/bylonder_gpu_scene.py', import.meta.url);
const MODULE = '/blender/scripts/modules/bylonder_gpu_scene.py', SCENE = '/bylonder-gpu-scene';

registerSettings('Scene', {
  settings: (props) => ({
    lightmap_gpu: props.BoolProperty(kw({ name: 'GPU', description: "Trace the lightmaps' light on the GPU with WebGPU, as Cycles bakes diffuse light; Cycles bakes it where the scene has what the GPU cannot shade (materials other than plain diffuse and Principled, lights other than sun and point, a world that is not uniform)", default: false, options: new Set() })),
  }),
});

let device = null;
const gpu = () => (device ??= (async () => {
  const adapter = await globalThis.navigator?.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
  return adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize } });
})());

let installed = null;
const install = () => (installed ??= read(SCRIPT).then((bytes) => files.set(MODULE, new Uint8Array(bytes))));

/**
 * The GPU's lightmap baker for the scene, or null where its setting is off, there is no WebGPU or the scene has what
 * it cannot shade (reported). `run(expression)` evaluates Python beside bylonder_lightmaps (as `lightmaps`). Its
 * `light(samples)` traces the light of the bake started and hands it to the bake.
 */
export async function gpuLightmaps(run) {
  const [gpuDevice] = await Promise.all([gpu(), install()]);
  if (!gpuDevice || !run('lightmaps.bpy.context.scene.bylonder.lightmap_gpu')) return null;
  const issues = run('__import__("bylonder_gpu_scene").issues()');
  if (issues.length) {
    report('INFO', `Bake Lightmaps on Cycles: the GPU cannot shade ${issues.join('; ')}`);
    return null;
  }
  run(`__import__("bylonder_gpu_scene").write(${JSON.stringify(SCENE)})`);
  const meta = JSON.parse(new TextDecoder().decode(files.get(`${SCENE}.json`)));
  const arrays = new Float32Array(files.get(`${SCENE}.f32`).slice().buffer);
  const scene = uploadScene(gpuDevice, { ...meta, positions: arrays.subarray(0, arrays.length / 2), normals: arrays.subarray(arrays.length / 2) });
  return {
    async light(samples) {
      const texels = '/bylonder-gpu-texels.f32', light = '/bylonder-gpu-light.f32';
      const lamps = run(`lightmaps.write_texels(${JSON.stringify(texels)})`);
      const data = new Float32Array(files.get(texels).slice().buffer);
      files.delete(texels);
      const rgb = await bakeLight(gpuDevice, scene, { points: data.subarray(0, data.length / 2), normals: data.subarray(data.length / 2), samples, bounces: meta.bounces, lamps });
      files.set(light, new Uint8Array(rgb.buffer));
      run(`lightmaps.set_light(${JSON.stringify(light)})`);
      files.delete(light);
    },
    end: () => scene.destroy(),
  };
}

/** The GPU setting's panel in Render properties > Bake > Lightmaps, its header the Bylonder icon and the switch. */
export function registerGpuLightmapsPanel(icon) {
  const types = () => globalThis.__py_modules['_bpy.types'];
  whenCyclesLoads(() => registerClass(__class__('CYCLES_RENDER_PT_bake_bylonder_lightmaps_gpu', [types().Panel], {
    bl_label: 'GPU', bl_space_type: 'PROPERTIES', bl_region_type: 'WINDOW', bl_context: 'render', bl_parent_id: 'CYCLES_RENDER_PT_bake_bylonder_lightmaps',
    draw_header(C) {
      this.layout.label(kw({ text: '', icon_value: icon }));
      this.layout.prop(C.scene.bylonder, 'lightmap_gpu', kw({ text: '' }));
    },
    draw() {
      this.layout.label(kw({ text: globalThis.navigator?.gpu ? 'Diffuse light traced with WebGPU' : 'Needs WebGPU: Cycles bakes' }));
    },
  })));
}
