// Final renders composited by Blender's compositor on its CPU path, in a worker with a module of its own
// (compositor-worker.js), so the page stays responsive.
import { BMESH_WASM } from '../bmesh/bmesh-module.js';
import { compile } from '../port/wasm.js';
import { halfFloats } from '../blenkernel/colorband.js';
import { report } from '../windowmanager/wm-reports.js';

// `render` composited by a .blend's scene (compositor-cpu.js).
let worker = null, requests = 0;
const replies = new Map();
async function compositeInWorker(blend, render, width, height) {
  if (!worker) {
    worker = new Worker(new URL('./compositor-worker.js', import.meta.url), { type: 'module' });
    worker.postMessage({ module: await compile(BMESH_WASM) });
    worker.onmessage = ({ data }) => {
      if (data.report) return report(data.report.type, data.report.message);
      replies.get(data.id)(data);
      replies.delete(data.id);
    };
  }
  const id = ++requests;
  const { result, error } = await new Promise((resolve) => {
    replies.set(id, resolve);
    worker.postMessage({ id, blend, render, width, height }, [blend.buffer, render.buffer]);
  });
  if (error) throw Error(error);
  return result;
}
// Ends a composite that still runs, with its worker, which hears nothing meanwhile: the next has one of its own.
export function cancelComposite() {
  if (!replies.size) return;
  worker.terminate();
  worker = null;
  for (const reply of replies.values()) reply({ error: 'Render cancelled' });
  replies.clear();
}

// A final frame composited as Blender's render pipeline does: the render as the view transform would take it is read,
// composited, written back and displayed. Resolves to whether it composited.
export async function compositeFinalFrame(world, camera) {
  const display = world.renderSettings.display(camera), target = display?.input;
  if (!target || !world.mainSync) return false;
  const engine = world.scene.getEngine(), { texture, width, height } = target;
  const render = await engine._readTexturePixels(texture, width, height);
  const composite = await compositeInWorker(world.mainSync.writeBlend('/compositor.blend'), render, width, height);
  if (!composite) return false;
  // In place, at the target's own size (an upload of a whole texture would make it a power of two).
  engine.updateTextureData(texture, halfFloats(composite), 0, 0, width, height);
  world.scene.postProcessManager.directRender(display.passes, null, true);
  // Submitted for the canvas to show it at once: WebGPU submits its draws at the end of a frame.
  engine.flushFramebuffer();
  return true;
}
