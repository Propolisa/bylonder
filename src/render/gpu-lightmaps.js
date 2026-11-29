// SPDX-License-Identifier: MIT OR Apache-2.0
// Bake Lightmaps on the GPU (Render properties > Bake > Lightmaps > GPU): Cycles bakes where each texel is, and
// Bylonder's WebGPU ray tracer (render/gpu-rays, in a worker of its own) traces its light, as Cycles' Diffuse bake
// gives it. Where the scene has what the tracer cannot shade as Cycles does (bylonder_gpu_scene.issues), Cycles bakes
// the light itself.
import { __class__, __kwargtrans__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { files } from '../port/wasm.js';
import { registerClass } from '../python/bpy_rna.js';
import { registerSettings } from '../runtimes/runtimes.js';
import { report } from '../windowmanager/wm-reports.js';
import { whenCyclesLoads } from './cycles.js';
import { installScene, readScene, sceneCall } from './gpu-rays/scene-source.js';
import { sceneMessage, tracer } from './gpu-rays/tracer-client.js';

const kw = (keywords) => __kwargtrans__(keywords);

registerSettings('Scene', {
  settings: (props) => ({
    lightmap_gpu: props.BoolProperty(kw({ name: 'GPU', description: "Trace the lightmaps' light on the GPU with WebGPU, as Cycles bakes diffuse light; Cycles bakes it where the scene has what the GPU cannot shade (materials other than plain diffuse and Principled, lights other than sun and point, a world that is not uniform)", default: false, options: new Set() })),
  }),
});

/**
 * The GPU's lightmap baker for the scene of `blender` (a BlenderMain), or null where its setting is off, there is no
 * WebGPU or the scene has what it cannot shade (reported). `run(expression)` evaluates Python beside
 * bylonder_lightmaps (as `lightmaps`). Its `light(samples)` traces the light of the bake started and hands it to the bake.
 */
export async function gpuLightmaps(blender, run) {
  if (!globalThis.navigator?.gpu || !run('lightmaps.bpy.context.scene.bylonder.lightmap_gpu')) return null;
  const worker = tracer();
  const [ok] = await Promise.all([worker.ready, installScene()]);
  if (!ok) return null;
  const issues = sceneCall(blender, 'issues()');
  if (issues.length) {
    report('INFO', `Bake Lightmaps on Cycles: the GPU cannot shade ${issues.join('; ')}`);
    return null;
  }
  const source = readScene(blender);
  worker.post(...sceneMessage(source));
  return {
    async light(samples) {
      const texels = '/bylonder-gpu-texels.f32', light = '/bylonder-gpu-light.f32';
      const lamps = run(`lightmaps.write_texels(${JSON.stringify(texels)})`);
      const data = new Float32Array(files.get(texels).slice().buffer);
      files.delete(texels);
      const rgb = await bakeInWorker(worker, { texels: data, samples, bounces: source.bounces, lamps });
      files.set(light, new Uint8Array(rgb.buffer));
      run(`lightmaps.set_light(${JSON.stringify(light)})`);
      files.delete(light);
    },
    end() {},
  };
}

let bakes = 0;
// A bake's light traced in the tracer's worker.
function bakeInWorker(worker, request) {
  const id = ++bakes;
  return new Promise((resolve, reject) => {
    const stops = [
      worker.on('baked', (answer) => { if (answer.id === id) { stops.forEach((stop) => stop()); resolve(answer.rgb); } }),
      worker.on('error', ({ message }) => { stops.forEach((stop) => stop()); reject(Error(message)); }),
    ];
    worker.post({ type: 'bake', id, ...request }, [request.texels.buffer]);
  });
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
