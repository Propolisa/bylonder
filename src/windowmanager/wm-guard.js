// The calls of the module in which the page itself runs an operator of Blender's (a menu's in the 3D View, the
// Outliner's), outside Blender's window, which contains its own (wm-window.js Window.handle).
import { blenderMain, blenderModule } from '../bmesh/bmesh-wasm.js';
import { operatorFailed } from './wm-operators.js';

const { exports: x } = blenderModule;
// Runs an operator's code, or its poll, recording its failure (operatorFailed), which withholds one the module cannot
// run. A trap's leavings are dropped (wm_event_drop).
export function guard(idname, run) {
  const stack = x.__stack_pointer.value;
  try {
    return run();
  } catch (error) {
    x.__stack_pointer.value = stack;
    if (error instanceof WebAssembly.RuntimeError) x.wm_event_drop(blenderMain().C, true);
    operatorFailed(idname, error);
    throw error;
  }
}
