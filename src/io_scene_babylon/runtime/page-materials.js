// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// An exported page's node materials, built as the editor builds them (node-materials.js BlenderNodeMaterial) from the
// IR's graphs: each node by the unit the page registers for it, else by Blender's node library where the package ships
// it (bylonder-materials/, which adds what Blender's nodes read through `readNodeMaterials`), with the images and
// settings the export recorded.
import { Texture } from '@babylonjs/core';
import { ADDRESS, ADDRESS_UV, SAMPLING } from './image-sampling.js';
import { treeFromGraph } from './node-materials.js';
import { setShaderHost, valueAt } from './shader-host.js';
import { loadedTileTextures, pageTileTextures } from './tiled-images.js';

/** @typedef {any} Any */
/** @typedef {(entries: Any[], ir: Any, scene: Any) => void} Reader */

/** @type {Record<string, Any>} */
const images = {};
const textures = new Map();
// Each built material's Blender ID in the IR (by the material's id), and each scene's IR.
const idKeys = new Map(), irs = new WeakMap();
/** @type {Reader[]} */
const readers = [];
let root = '';

/** Adds what a node library reads of the package's materials as they are readied (Blender's tables, its settings). @param {Reader} read */
export const readNodeMaterials = (read) => { readers.push(read); };

// The IR data of the ID a material or scene draws (ir-export.js carries each drawn setting there).
/** @param {Any} owner */
function idData(owner) {
  const isMaterial = typeof owner?.getScene === 'function', ir = irs.get(isMaterial ? owner.getScene() : owner);
  return ir?.ids[isMaterial ? idKeys.get(owner.id) : ir.scene.id]?.data;
}

// An image's file as a texture of a scene, sampled as a node asks; its rows top first, its bytes sRGB unless data. A
// node whose image a control swapped (blend-scene.js) samples the file at its `imageUrl`.
/** @param {Any} image @param {Any} scene @param {{ interpolation?: string, extension?: string }} [sampling] @param {Any} [block] */
function imageTexture(image, scene, { interpolation = 'Linear', extension = 'REPEAT' } = {}, block = null) {
  if (!image?.url && !block?.imageUrl) return null;
  const url = block?.imageUrl ?? root + image.url, key = `${scene.uid} ${url} ${interpolation} ${extension}`;
  if (textures.has(key)) return textures.get(key);
  const texture = new Texture(url, scene, { noMipmap: false, invertY: true, samplingMode: SAMPLING[interpolation] ?? SAMPLING.Linear, useSRGBBuffer: image.srgb });
  [texture.wrapU, texture.wrapV] = ADDRESS_UV[extension] ?? [ADDRESS[extension] ?? ADDRESS.REPEAT, ADDRESS[extension] ?? ADDRESS.REPEAT];
  texture.name = image.image;
  textures.set(key, texture);
  return texture;
}

setShaderHost({
  image: (name) => images[name] ?? null,
  imageTexture,
  tiledImageTextures: (image, scene) => loadedTileTextures(scene, image.image),
  setting: (owner, path) => valueAt(idData(owner), path),
});

// Each scene's UDIM tiles loading, which its node materials sample.
const loading = new WeakMap();
/** Resolves once the scene's node materials have what they sample loaded. @param {Any} scene */
export const nodeMaterialsLoaded = (scene) => loading.get(scene);

/**
 * Readies the package's node materials (their `blenderGraph`) to parse in `scene`: each takes its graph's tree and its
 * recorded images. `base`: the folder the package's images are in.
 * @param {Any[]} entries @param {Any} ir @param {Any} scene @param {string} base
 */
export function nodeMaterials(entries, ir, scene, base) {
  root = base;
  irs.set(scene, ir);
  const built = entries.filter((e) => e.blenderGraph);
  for (const entry of built) {
    entry.blenderTree = treeFromGraph(ir.graphs[entry.blenderGraph], ir.properties);
    idKeys.set(entry.id, entry.blenderGraph.replace(/\/node_tree$/, ''));
    for (const image of entry.blenderHost?.images ?? []) images[image.image] = image;
  }
  for (const read of readers) read(built, ir, scene);
  // Loaded with the scene, not as the nodes' shaders first compile.
  for (const image of Object.values(images)) imageTexture(image, scene);
  const tiled = Object.values(images).filter((image) => image.tiles);
  loading.set(scene, Promise.all(tiled.map((image) => pageTileTextures(scene, image.image, image.tiles.map((/** @type {Any} */ tile) => ({ ...tile, url: root + tile.url }))))));
}
