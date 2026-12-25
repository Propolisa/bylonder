// A UDIM image in an exported package (runtime/tiled-images.js): the Framed Print's image texture given an image of two
// tiles that are not neighbours (1001 and 1011). The package writes each tile as an image file, and the page builds the
// material with the editor's node blocks, which sample the tiles the page loaded with its materials. The page's packing
// of the tiles, from their files, gives the layers and the map the app's packing gives.
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { blendData } from '../src/python/bpy_rna.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { packTiles } from '../src/io_scene_babylon/runtime/tiled-images.js';
import { tileLayers, imageTiles } from '../src/imbuf/tiled-image-textures.js';
import { files as moduleFiles } from '../src/port/wasm.js';
import { closeExample, openExample } from './open-example.js';
import { tempDir } from './temp-dir.js';
import { writePackage } from './export-package.js';

// The Framed Print with its print's image made UDIM, packed and saved as a .blend.
const file = join(tempDir('udim-'), 'udim.blend');
{
  const opened = openExample('framed-print'), { sync } = opened;
  for (const [number, color] of Object.entries({ 1001: [1, 0, 0, 1], 1011: [0, 1, 0, 1] })) {
    sync.blender.run('image.new', { name: `tile ${number}`, width: 8, height: 4, color });
    Object.assign(blendData().images.get(`tile ${number}`), { file_format: 'PNG', filepath_raw: `/udim/print.${number}.png` }).save();
  }
  assert.equal(sync.blender.run('image.open', { filepath: '/udim/print.1001.png', use_udim_detecting: true }).status, 4);
  const tiled = [...blendData().images].find((i) => i.source === 'TILED');
  tiled.pack();
  blendData().materials.get('Print').node_tree.nodes.get('Image Texture').image = tiled;
  // The print's UVs stretched over both tiles: its lower half on 1001, its upper half on 1011.
  const print = [...blendData().objects].find((ob) => ob.type === 'MESH' && [...ob.material_slots].some((s) => s.material?.name === 'Print'));
  for (const corner of print.data.uv_layers.active.data) corner.uv = [corner.uv[0], corner.uv[1] * 2];
  writeFileSync(file, sync.writeBlend('/udim.blend'));
  closeExample(opened);
  for (const path of [...moduleFiles.keys()].filter((name) => name.startsWith('/udim/'))) moduleFiles.delete(path);
}
const { world, sync } = openExample(file);
sync.view();
const tiled = [...blendData().images].find((i) => i.source === 'TILED');
assert.deepEqual([...tiled.tiles].map((t) => t.number).sort(), [1001, 1011], 'the image keeps its two tiles');
const files = await exportModule(world);
const urls = [...new Set([...files['scene.js'].matchAll(/"number":(10\d\d),"srgb":(true|false),"name":"(images\/[^"]+)"/g)].map(([, n, , url]) => `${n} ${url}`))];
assert.equal(urls.length, 2, `each tile is a file: ${urls.join(', ')}`);
for (const entry of urls) assert.ok(files[entry.split(' ')[1].split('?')[0]]?.length, `${entry} is in the package`);

// The page's packing from the tiles' pixels gives the app's layers and map.
const page = packTiles(imageTiles(tiled)), app = tileLayers(tiled);
assert.deepEqual([page.width, page.height, page.depth, [...page.map]], [app.width, app.height, app.depth, [...app.map]]);

// The page loads and builds the print with the editor's blocks, which sample its tiles through Blender's tiled lookup.
const written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine());
const material = blend.scene.getMaterialByName('Print');
assert.ok(material?.blenderTree, "the print is built with the editor's blocks");
assert.ok(material.attachedBlocks.some((b) => b.properties?.image === tiled.name), 'its Image Texture reads the UDIM image');
blend.dispose();
written.remove();
console.log(`Export UDIM: two tiles as files (${urls.join(', ')}), the print built with the editor's blocks`);
