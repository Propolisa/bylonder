// SPDX-License-Identifier: GPL-3.0-or-later
// The node materials of an exported page, built as the app builds them: Blender's shader nodes as Babylon blocks
// (nodes/blender/shader-blocks.js) from the IR's graphs, drawn at the scene's EEVEE Parity, with what the app read of
// Blender (its images, the tables its module makes) as the export recorded it. Bundled into node-materials.bundle.js
// by scripts/modifiers-polyfill.mjs, a package's bylonder-materials/materials.js; importing it registers the blocks.
// Blender's library and node types are the package's files beside it, the part its materials use
// (node-material-export.js materialLibrary).
import { Texture } from '@babylonjs/core';
import { setShaderHost, treeFromGraph } from '../../nodes/blender/shader-blocks.js';
import { recordedTables } from '../../nodes/blender/shader-host-record.js';
import { setEeveeLightShapes, setEeveeParity } from '../../draw/eevee-parity.js';
import { ADDRESS, ADDRESS_UV, SAMPLING } from '../../imbuf/image-sampling.js';

const tables = {}, images = {}, textures = new Map();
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
});

/**
 * Readies the package's node materials (their `blenderGraph`) to parse in `scene`: each takes its graph's tree and its
 * recorded images and tables, and the scene its render settings. `base`: the folder the package's images are in.
 */
export function nodeMaterials(entries, ir, scene, base) {
  root = base;
  const render = ir.scene.render ?? {};
  setEeveeParity(scene, render.use_eevee_parity ?? true);
  setEeveeLightShapes(scene, render.use_eevee_light_shapes ?? true);
  for (const entry of entries.filter((e) => e.blenderGraph)) {
    entry.blenderTree = treeFromGraph(ir.graphs[entry.blenderGraph], ir.properties);
    for (const [name, record] of Object.entries(entry.blenderHost?.tables ?? {})) Object.assign(tables[name] ??= {}, record);
    for (const image of entry.blenderHost?.images ?? []) images[image.image] = image;
  }
  // Loaded with the scene, not as the nodes' shaders first compile.
  for (const image of Object.values(images)) imageTexture(image, scene);
}
