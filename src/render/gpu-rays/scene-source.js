// SPDX-License-Identifier: MIT OR Apache-2.0
// The GPU ray tracer's device and its scene, read from Blender's module by bylonder_gpu_scene.py: what the bake and the
// Cycles viewport share.
import { files, read } from '../../port/wasm.js';

const SCRIPT = new URL('./bylonder_gpu_scene.py', import.meta.url);
const MODULE = '/blender/scripts/modules/bylonder_gpu_scene.py';
const CALL = '/bylonder-gpu-scene-call.py', RESULT = '/bylonder-gpu-scene-result.json', SCENE = '/bylonder-gpu-scene';

let device = null;
/** This page's WebGPU device for ray tracing, with the adapter's largest buffers; null without WebGPU. */
export const gpuDevice = () => (device ??= (async () => {
  const adapter = await globalThis.navigator?.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return null;
  const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
  return adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize, maxBufferSize } });
})());

let installed = null;
/** bylonder_gpu_scene in the module's Python, once. */
export const installScene = () => (installed ??= read(SCRIPT).then((bytes) => files.set(MODULE, new Uint8Array(bytes))));

/** A call of bylonder_gpu_scene (a Python expression on it) in Blender's module (`blender`, a BlenderMain): its JSON value. */
export function sceneCall(blender, call) {
  files.set(CALL, new TextEncoder().encode(`import importlib, json, traceback
importlib.invalidate_caches()
try:
    import bylonder_gpu_scene
    result = {'value': bylonder_gpu_scene.${call}}
except Exception:
    result = {'error': traceback.format_exc()}
open(${JSON.stringify(RESULT)}, 'w').write(json.dumps(result))
`));
  blender.run('script.python_file_run', { filepath: CALL });
  const answer = files.get(RESULT);
  files.delete(CALL);
  files.delete(RESULT);
  const { value, error } = answer ? JSON.parse(new TextDecoder().decode(answer)) : { error: 'Python did not run' };
  if (error) throw Error(error);
  return value;
}

/** The scene as bylonder_gpu_scene.write gives it, each object's positions and normals as Float32Arrays. */
export function readScene(blender) {
  sceneCall(blender, `write(${JSON.stringify(SCENE)})`);
  const meta = JSON.parse(new TextDecoder().decode(files.get(`${SCENE}.json`)));
  const arrays = new Float32Array(files.get(`${SCENE}.f32`).slice().buffer);
  files.delete(`${SCENE}.json`);
  files.delete(`${SCENE}.f32`);
  return withArrays(meta, arrays);
}

/** write's JSON (`meta`) with its objects' positions and normals from its .f32 file (`arrays`). */
export function withArrays(meta, arrays) {
  let at = 0;
  const take = (count) => arrays.subarray(at, (at += count));
  for (const object of meta.objects) Object.assign(object, { positions: take(object.triangles * 9), normals: take(object.triangles * 9) });
  return meta;
}

/** The scene's instances now, as `scene`'s objects (readScene's) index them; null where one draws another object. */
export function readInstances(blender, scene) {
  const index = new Map(scene.objects.map(({ key }, i) => [key, i]));
  const instances = sceneCall(blender, 'instance_list()');
  if (instances.some(({ key }) => !index.has(key))) return null;
  return instances.map(({ key, matrix, inverse }) => ({ object: index.get(key), matrix, inverse }));
}
