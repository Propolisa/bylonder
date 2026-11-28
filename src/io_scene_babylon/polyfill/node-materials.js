// SPDX-License-Identifier: GPL-3.0-or-later
// Blender's shader nodes for an exported page's node materials (runtime/page-materials.js): importing it registers
// Blender's node library (nodes/blender/shader-blocks.js), which builds each node no unit takes, drawn at the scene's
// EEVEE Parity, with the tables Blender's module made as the export recorded them. Bundled into
// node-materials.bundle.js by scripts/modifiers-polyfill.mjs, a package's bylonder-materials/materials.js. Blender's
// library and node types are the package's files beside it, the part its materials use (node-material-export.js
// materialLibrary).
import './page-library.js';
import '../../nodes/blender/shader-blocks.js';
import { recordedTables } from '../../nodes/blender/shader-host-record.js';
import { setEeveeLightShapes, setEeveeParity } from '../../draw/eevee-parity.js';
import { worldNodesView } from '../../draw/world-nodes.js';
import { readNodeMaterials } from '../runtime/page-materials.js';
import { setShaderHost } from '../runtime/shader-host.js';

const tables = {};
setShaderHost(recordedTables(tables));
readNodeMaterials((entries, ir, scene) => {
  const render = ir.scene.render ?? {};
  setEeveeParity(scene, render.use_eevee_parity ?? true);
  setEeveeLightShapes(scene, render.use_eevee_light_shapes ?? true);
  for (const entry of entries) for (const [name, record] of Object.entries(entry.blenderHost?.tables ?? {})) Object.assign(tables[name] ??= {}, record);
});

/**
 * A world of nodes, drawn and baked as the app draws it (draw/world-nodes.js): its box around the eye and its probe,
 * whose texture lights the scene from the start, as the materials made after it take only an environment present then.
 * @returns {{ box: import('@babylonjs/core').Mesh }} as runtime/world.js gives a world
 */
export function nodeWorld(scene, material) {
  const view = worldNodesView(scene, (baked) => { scene.environmentTexture = baked; }, () => {});
  scene.environmentTexture = view.texture;
  view.set(material);
  // Asked again before each frame until baked: a bake waits for the material's shader.
  const observer = scene.onBeforeRenderObservable.add(() => (view.baked ? scene.onBeforeRenderObservable.remove(observer) : view.show(true, true)));
  return { box: view.box };
}
