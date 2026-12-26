// Blender's compositor on its CPU path, in the module (tools/blender-port/wasm/compositor-api.cc): the scene's
// compositing node group evaluated by Blender's own operations on a render, every node as Blender runs it. Final
// renders composite with it, in a worker (compositor-final.js), and it is the reference the GPU compositor's tests
// compare with.
import { blenderModule } from '../bmesh/bmesh-wasm.js';

const { exports: x, withArrays } = blenderModule;

// The composite of `render` (width by height RGBA floats, scene linear, bottom row first) by the scene's compositing
// node group in Main, as the same; null when it has none or it outputs nothing.
export function compositeOnCPU(blender, render, width, height) {
  return withArrays([render], ([pointer]) => {
    const result = x.compositor_evaluate(blender.bmain, blender.scene, pointer, width, height);
    return result ? new Float32Array(x.memory.buffer, result >>> 0, width * height * 4).slice() : null;
  });
}
