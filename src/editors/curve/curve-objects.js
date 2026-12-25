// Curve and text objects in Bylonder's scene: a Babylon mesh drawn from the mesh Main's depsgraph evaluates for its
// Curve data (main-view.js), which is held in its creation recipe (metadata.wbCreation.curve) like a mesh's Mesh data,
// so undo, saving and duplicating carry it. Objects it follows (follow_curve, bevel and taper objects, a Curve
// modifier's object) are named by name; Main's depsgraph evaluates it with them.
import { CurveObject } from '../../blenkernel/curve/curve.js';

export const curveData = (node) => node?.metadata?.wbCreation?.curve ?? null;

export function createCurveObjects(world) {
  return {
    // A curve object's data as it is now (the edit data in Edit Mode, whose selection no recipe follows).
    data(node) { return node.metadata?.wbMode === 'EDIT' ? { ...this.object(node).data, modifiers: curveData(node).modifiers } : curveData(node); },
    // Changes a copy of its data with fn and sets it, as an RNA write does.
    update(node, fn) {
      const data = structuredClone(this.data(node));
      fn(data);
      this.set(node, data);
    },
    // Sets a curve object's data: Main takes it, evaluates and draws it.
    set(node, data) {
      node.metadata = { ...node.metadata, wbCreation: { curve: data } };
      world.mainSync?.objectChanged(node);
    },
    // Main's curve or text object of the node.
    object(node) {
      world.mainSync.flush(false);
      return new CurveObject(curveData(node).type, node.name, world.mainSync.objectOf(node), world.mainSync.blender);
    },
  };
}
