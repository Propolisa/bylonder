// SPDX-License-Identifier: GPL-3.0-or-later
// The node materials of an exported page, built as the app builds them: Blender's shader nodes as Babylon blocks
// (nodes/blender/shader-blocks.js) from the IR's graphs, drawn at the scene's EEVEE Parity, with what the app read of
// Blender (its images, the tables its module makes) as the export recorded it. Bundled into node-materials.bundle.js
// by scripts/modifiers-polyfill.mjs, a package's bylonder-materials/materials.js; importing it registers the blocks.
// Blender's library and node types are the package's files beside it, the part its materials use
// (node-material-export.js materialLibrary).
import './page-library.js';
import { NullEngine, Texture } from '@babylonjs/core';
import { setShaderHost, treeFromGraph } from '../../nodes/blender/shader-blocks.js';
import { recordedTables } from '../../nodes/blender/shader-host-record.js';
import { setEeveeLightShapes, setEeveeParity } from '../../draw/eevee-parity.js';
import { ADDRESS, ADDRESS_UV, SAMPLING } from '../../imbuf/image-sampling.js';
import { worldNodesView } from '../../draw/world-nodes.js';
import { createFilm } from '../../render/film.js';

export { filmSample } from '../../render/film.js';
import { setting, valueAt } from '../../nodes/blender/shader-host.js';

const tables = {}, images = {}, textures = new Map();
// Each built material's Blender ID in the IR (by the material's id), and each scene's IR.
const idKeys = new Map(), irs = new WeakMap();
// The IR data of the ID a material or scene draws (ir-export.js carries each drawn setting there).
function idData(owner) {
  const isMaterial = typeof owner?.getScene === 'function', ir = irs.get(isMaterial ? owner.getScene() : owner);
  return ir?.ids[isMaterial ? idKeys.get(owner.id) : ir.scene.id]?.data;
}
let root = '';

// An image's file as a texture of a scene, sampled as a node asks; its rows top first, its bytes sRGB unless data. A
// node whose image a control swapped (blend-scene.js) samples the file at its `imageUrl`.
function imageTexture(image, scene, { interpolation = 'Linear', extension = 'REPEAT' } = {}, block = null) {
  if (!image.url && !block?.imageUrl) return null;
  const url = block?.imageUrl ?? root + image.url, key = `${scene.uid} ${url} ${interpolation} ${extension}`;
  if (textures.has(key)) return textures.get(key);
  const texture = new Texture(url, scene, { noMipmap: false, invertY: true, samplingMode: SAMPLING[interpolation] ?? SAMPLING.Linear, useSRGBBuffer: image.srgb });
  [texture.wrapU, texture.wrapV] = ADDRESS_UV[extension] ?? [ADDRESS[extension] ?? ADDRESS.REPEAT, ADDRESS[extension] ?? ADDRESS.REPEAT];
  texture.name = image.image;
  textures.set(key, texture);
  return texture;
}

setShaderHost({
  ...recordedTables(tables),
  image: (name) => images[name] ?? null,
  imageTexture,
  setting: (owner, path) => valueAt(idData(owner), path),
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

/**
 * The view's film as the app's viewport has it (render/film.js): jittered samples, up to the scene's Viewport Samples,
 * accumulated while the view stays the same, started again as it moves, animates or `reset()` says. A camera effect
 * (runtime/camera-effects.js).
 */
export function filmEffect(scene) {
  let film = null;
  const animating = () => scene.animatables.length > 0 || scene.animationGroups.some((group) => group.isPlaying);
  scene.onBeforeRenderObservable.add(() => { if (animating()) film?.reset(); });
  return {
    // None without a GPU (a NullEngine, in Node), which draws no samples.
    attach(camera) { if (!(scene.getEngine() instanceof NullEngine)) film = Object.assign(createFilm(scene, camera), { samples: () => Math.max(1, setting(scene, 'eevee.taa_samples') ?? 16) }); },
    detach() { film?.dispose(); film = null; },
    reset() { film?.reset(); },
  };
}

/**
 * Readies the package's node materials (their `blenderGraph`) to parse in `scene`: each takes its graph's tree and its
 * recorded images and tables, and the scene its render settings. `base`: the folder the package's images are in.
 */
export function nodeMaterials(entries, ir, scene, base) {
  root = base;
  irs.set(scene, ir);
  const render = ir.scene.render ?? {};
  setEeveeParity(scene, render.use_eevee_parity ?? true);
  setEeveeLightShapes(scene, render.use_eevee_light_shapes ?? true);
  for (const entry of entries.filter((e) => e.blenderGraph)) {
    entry.blenderTree = treeFromGraph(ir.graphs[entry.blenderGraph], ir.properties);
    idKeys.set(entry.id, entry.blenderGraph.replace(/\/node_tree$/, ''));
    for (const [name, record] of Object.entries(entry.blenderHost?.tables ?? {})) Object.assign(tables[name] ??= {}, record);
    for (const image of entry.blenderHost?.images ?? []) images[image.image] = image;
  }
  // Loaded with the scene, not as the nodes' shaders first compile.
  for (const image of Object.values(images)) imageTexture(image, scene);
}
