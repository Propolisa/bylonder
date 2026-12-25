// The page's scene over Blender's module in Node, for the sweep (coverage-sweep.mjs): an operator run as the page runs it,
// Blender's Main kept equal to Babylon's objects, then undone.
import { NullEngine, Scene } from '@babylonjs/core';
import { createAnimationModel } from '../src/blenkernel/animation/model.js';
import { registerObjects } from '../src/blenkernel/animation/bindings.js';
import { createBlenderIDs } from '../src/blenkernel/blender-ids.js';
import { createMainSync } from '../src/blenkernel/main-sync.js';
import { provided } from '../src/port/wasm.js';
import { createMaterialLibrary } from '../src/blenkernel/material/library.js';
import { createCollections } from '../src/blenkernel/scene/collections.js';
import { createRenderSettings } from '../src/blenkernel/scene/render.js';
import { createSceneSettings } from '../src/blenkernel/scene/settings.js';
import { createWorlds } from '../src/blenkernel/scene/world.js';
import { OPERATOR_FINISHED } from '../src/bmesh/bmesh-wasm.js';
import { createCurveObjects } from '../src/editors/curve/curve-objects.js';
import { createSelection } from '../src/editors/object/selection.js';
import { createHistory } from '../src/editors/undo/storage.js';
import { createRNA } from '../src/makesrna/rna-bylonder.js';
import { createModifierSystem } from '../src/modifiers/stack.js';
import { build, main } from './coverage-world.mjs';

/** A state made through the scene sync: try(idname, region, props) gives { differs, undoDiffers }, the first difference
 * between Babylon and Main after the operator and after its undo, or null where it did not finish. */
export function sceneOf(state) {
  const scene = new Scene(new NullEngine()), objects = Object.assign([], { scene });
  const world = { scene, objects, animation: createAnimationModel(() => {}, { ids: createBlenderIDs(main) }) };
  let camera = null;
  world.sceneSettings = createSceneSettings(world, { cameras: { list: () => scene.cameras, get: () => camera, set: (value) => { camera = value; } } });
  world.renderSettings = createRenderSettings(world);
  world.collections = createCollections(world);
  world.materials = createMaterialLibrary(world);
  world.worlds = createWorlds(world);
  world.modifiers = createModifierSystem(world);
  world.curves = createCurveObjects(world);
  registerObjects(world.animation, objects);
  const sync = createMainSync({ rna: createRNA({ world, selection: createSelection(scene, objects) }), ids: world.animation.ids });
  world.mainSync = sync;
  provided.view3d_standins_fill = () => !!sync.fillStandins();
  const { area } = sync.run(() => build(state)), history = createHistory(objects, () => {}, { main: sync });
  // What already differs says nothing of an operator.
  const before = new Set(sync.check()), difference = () => sync.check().find((message) => !before.has(message));
  return {
    before: [...before],
    try(idname, props) {
      const { status } = sync.run(() => area.inContext(0, () => main.run(idname, props)));
      if (!(status & OPERATOR_FINISHED)) return null;
      const differs = difference();
      history.commit();
      history.undo();
      return { differs, undoDiffers: difference() };
    },
  };
}
