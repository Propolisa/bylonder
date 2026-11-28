// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// An exported page's settings of Blender's IDs (shader-host.js setting), from its IR: a material's by the ID the IR says
// it draws (`material`), the scene's by the IR's scene. Each material the scene makes reads its drawn settings off them.
import { readsSettings, setShaderHost, valueAt } from './shader-host.js';

/** @type {WeakMap<any, { scene: any, materials: Map<string, any> }>} */
const pages = new WeakMap();

/** @param {any} owner */
function idData(owner) {
  const isMaterial = typeof owner?.getScene === 'function', page = pages.get(isMaterial ? owner.getScene() : owner);
  return isMaterial ? page?.materials.get(owner.id) : page?.scene;
}
setShaderHost({ setting: (owner, path) => valueAt(idData(owner), path) });

/** Gives `scene` and the materials it makes their IDs' settings in `ir`. @param {any} ir @param {any} scene */
export function irSettings(ir, scene) {
  if (!pages.has(scene)) {
    pages.set(scene, { scene: ir.ids[ir.scene.id]?.data, materials: new Map() });
    scene.onNewMaterialAddedObservable.add(readsSettings);
  }
  const { materials } = /** @type {{ materials: Map<string, any> }} */ (pages.get(scene));
  for (const id of Object.values(ir.ids)) if (id.material !== undefined) materials.set(id.material, id.data);
}
