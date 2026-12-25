// Node trees as the IR's graphs on the Hair Dynamics example: Blender's hair node groups (bundles, closures, zones,
// structs pointing back at their owners) write as plain JSON, each pointer cycle cut. The IR's references are the
// ID pointers found by walking, and the depsgraph's relations add what no pointer says, the scene's time here
// (docs/units/licence-free-live.md, Relation gaps).
import assert from 'node:assert/strict';
import { openExample } from './open-example.js';
import { blendData } from '../src/python/bpy_rna.js';
import { writeGraph, idKey } from '../src/io_scene_babylon/ir-graphs.js';
import { depsgraphReferences, exportIDs, rootIDs } from '../src/io_scene_babylon/ir-export.js';
import { ID_OB } from '../src/blenkernel/main-evaluated.js';

const { sync } = openExample('hair-dynamics');
const graphs = {};
for (const tree of blendData().node_groups) writeGraph(tree, idKey(tree), graphs);
for (const name of ['Rename Sim Attributes', 'Set Geo Updater - Deform Only']) assert.ok(graphs[`NT:${name}`]?.nodes.length, `${name} is written`);
const text = JSON.stringify(graphs);
assert.deepEqual(JSON.parse(text), graphs, 'graphs are plain JSON');
const closure = Object.values(graphs).flatMap((g) => g.nodes).find((n) => n.type === 'node:NodeClosureInput');
assert.deepEqual(closure.settings.paired_output, { node: 'Closure Output' }, 'a zone\'s paired node by its name');

sync.view();
const { ids, references } = exportIDs(rootIDs(sync.blender.ids(ID_OB))), relations = sync.blender.relations();
assert.deepEqual(depsgraphReferences(ids, references, relations).map(({ from, to }) => `${from} reads ${to}`), ['AC:AnemoneAction reads time', 'OB:Tentacles reads time'],
  'the walk finds every other relation: Object Info nodes given their object by a link, Self Object');
console.log(`IR graphs: Hair Dynamics' ${Object.keys(graphs).length} node groups write as plain data, and the depsgraph adds that its simulation reads the scene's time`);
