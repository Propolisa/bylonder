// tags: live
// Which value edits reach a run: every property Bylonder keeps equal in Main (rna-bylonder.js syncNames) of a struct an
// export ships is in controls-export.js SYNCED: set fast through its controls (or kept as it is), remade by the export's
// patch, or reloading the run. A property in none of them is a gap: an edit of it would change nothing in a running
// game. The scene is the Rigged Character's with a light of each type and a node material. Material colours,
// shape keys and custom properties are controls outside the sync table (node sockets, ID properties), fast already
// (tests/game-instant-edits-wasm.test.js).
import assert from 'node:assert/strict';
import { NodeMaterial } from '@babylonjs/core';
import { openExample } from './open-example.js';
import { blendData, contextStruct } from '../src/python/bpy_rna.js';
import { createRNA, LIGHT_STRUCTS, syncNames } from '../src/makesrna/rna-bylonder.js';
import { SYNCED, KEPT, REBUILD, RELOAD, NONE, APP, kindOf } from '../src/io_scene_babylon/controls-export.js';

// The editor's own structs, which no export ships: the 3D cursor, the tool settings and the scene's display units.
const APP_STRUCTS = new Set(['View3DCursor', 'ToolSettings', 'UnitSettings']);
// The scene's own structs, read over the app's world.
const SCENE_STRUCTS = ['Scene', 'RenderSettings', 'SceneEEVEE', 'RaytraceEEVEE', 'ColorManagedViewSettings', 'ColorManagedDisplaySettings'];

const { world, sync } = openExample('rigged-character');
world.mainSync = sync;
const { objects, lights } = blendData();
for (const type of Object.keys(LIGHT_STRUCTS)) contextStruct().scene.collection.objects.link(objects.new(type, lights.new(type, type)));
sync.view();
const r = createRNA({ world }), synced = {};
const add = (struct, owner) => { if (struct && !APP_STRUCTS.has(struct)) for (const name of syncNames(struct, owner)) (synced[struct] ??= new Set()).add(name); };
for (const node of world.objects) {
  add('Object', node);
  add(r.pointer('Object', node)?.data?.rna_type?.identifier, node);
}
new NodeMaterial('Nodes', world.scene);
for (const material of world.scene.materials) add('Material', material);
for (const struct of SCENE_STRUCTS) add(struct, world);
for (const struct of ['Object', 'Camera', 'Material', ...Object.values(LIGHT_STRUCTS), ...SCENE_STRUCTS]) assert.ok(synced[struct], `the scene has a ${struct}`);

// A light of any type binds as Light.
const bound = (struct) => (/Light$/.test(struct) ? 'Light' : struct);
const names = { [KEPT]: 'Fast', [REBUILD]: 'Rebuild', [RELOAD]: 'Reload', [NONE]: 'Not drawn by pages', [APP]: "The editor's own" }, kinds = {}, gaps = new Set();
for (const [struct, properties] of Object.entries(synced)) for (const name of properties) {
  const kind = kindOf(SYNCED[bound(struct)]?.[name]);
  if (kind === undefined) gaps.add(`${struct}.${name}`);
  else (kinds[typeof kind === 'function' ? 'Fast, or Rebuild where nothing is bound' : names[kind]] ??= new Set()).add(`${bound(struct)}.${name}`);
}
assert.deepEqual([...gaps], [], 'synced properties with no kind in controls-export.js SYNCED');
for (const [kind, properties] of Object.entries(kinds)) console.log(`${kind}: ${[...properties].sort().join(', ')}`);
console.log('Controls coverage: every synced property of what an export ships has a kind');
process.exit(0);
