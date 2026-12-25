// What the view draws of a mesh object (main-view.js drawGeometry) on the Rigged Character's body.
import assert from 'node:assert/strict';
import { VertexBuffer } from '@babylonjs/core';
import { blendData } from '../src/python/bpy_rna.js';
import { openExample } from './open-example.js';

const { world, sync } = openExample('rigged-character');
const body = blendData().objects.get('Body'), node = world.objects.find((n) => n.name === 'Body');
// Disabled in viewports (Object > Visibility > Viewports off, as a rig's render-only meshes: Snow's eyes) it is not
// drawn, as in Blender, and drawn again when enabled.
for (const disabled of [true, false]) {
  body.hide_viewport = disabled;
  sync.view();
  assert.equal(node.isVisible, !disabled, `disabled in viewports: ${disabled}`);
}

// With two UV maps it shades through its render one, as Blender's image textures read it with nothing linked into their
// Vector (mesh_cd_calc_used_gpu_layers): the app's mesh and so an exported page take that map, not the one active for
// editing (Snow's head: UVMap to render, tattoo_light_map active).
const [render, other] = [['Render', 0.25], ['Other', 0.9]].map(([name, at]) => {
  const map = body.data.uv_layers.new(name);
  for (const corner of map.data) corner.uv = [at, at];
  return map;
});
other.active = true;
render.active_render = true;
body.data.update();
sync.view();
assert.deepEqual([...node.getVerticesData(VertexBuffer.UVKind).slice(0, 2)], [0.25, 0.25], 'its render UV map, not the active one');

// Main gives no evaluated mesh for it (its depsgraph left it out): it keeps a geometry when the view draws it again,
// from its own Mesh, never nothing, so an export that samples frames never writes it empty; vertex buffers of its
// evaluated topology that its own Mesh does not fill go (mesh-batch-cache.js).
// A level of subdivision, so the evaluated mesh has more corners than the object's own Mesh.
body.modifiers.new('Subdivision', 'SUBSURF').levels = 1;
sync.view();
const evaluated = node.getTotalVertices(), own = body.data.loops.length;
assert.ok(evaluated > own, 'the evaluated mesh has more vertices than its own Mesh');
// Main leaves the object out of its evaluation, and its geometry is tagged changed, as an export's frames tag it.
const ob = sync.objectOf(node), evaluatedMesh = sync.blender.evaluatedMesh.bind(sync.blender);
sync.blender.evaluatedMesh = (o) => (o === ob ? null : evaluatedMesh(o));
sync.blender.tag(ob, 2);
sync.view();
assert.equal(node.getTotalVertices(), own, 'drawn from its own Mesh, a vertex per face corner, not empty');
for (const kind of node.getVerticesDataKinds()) assert.ok(node.getVerticesData(kind).length >= own, `${kind} holds a value per vertex`);
console.log(`View: a mesh disabled in viewports is not drawn, one with two UV maps shades through its render one, and one Main left unevaluated is drawn from its own Mesh (${own} vertices)`);
process.exit(0);
