// A rig's description (rig-description.js), as the native rig runtime reads it, on the Rigged Character. The scene's
// Simplify: its viewport Max Subdivision, which caps Subdivision and Multires levels in Blender's viewport and so in the
// meshes the export compares with. Each vertex's group indices in its weight list's order where the Armature modifier
// preserves volume, which Blender's dual quaternion blend follows, packed and read back as the page reads it. A
// lattice: its object's vertex groups and its Hook modifiers; a mesh's shape keys, named as their Key. The body, on the
// runtime for an Action constraint, deformed by a lattice parented to its chest whose top points a Hook on the head
// pulls (as Snow's face mask), deforms in the page as Main's: the runtime runs the Hook, and places the lattice, which
// the page does not draw, by its parent bone.
import assert from 'node:assert/strict';
import { blendData, contextStruct } from '../src/python/bpy_rna.js';
import { packDescription, rigDescription } from '../src/io_scene_babylon/rig-description.js';
import { unpackDescription } from '../src/io_scene_babylon/runtime/native-rig.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { subscribeReports } from '../src/windowmanager/wm-reports.js';
import { NullEngine, VertexBuffer } from '@babylonjs/core';
import { writePackage } from './export-package.js';
import { openExample } from './open-example.js';

const { world, sync } = openExample('rigged-character');
const data = blendData(), C = contextStruct(), rig = data.objects.get('Rig'), body = data.objects.get('Body');
const key = sync.objectOf(world.objects.find((n) => n.name === 'Body')), describe = () => rigDescription(rig, [body], () => sync.blender.mesh(key));
const objectIn = (description, name) => description.objects.find((o) => o.name === name);

const { render } = C.scene;
assert.deepEqual(describe().scene, { simplify: null }, 'none with Simplify off');
Object.assign(render, { use_simplify: true, simplify_subdivision: 0, simplify_subdivision_render: 6 });
sync.view();
assert.deepEqual(describe().scene, { simplify: { enabled: true, subdivision: 0 } }, "the viewport's Max Subdivision");
render.use_simplify = false;

// A vertex in two groups or more, taken out of its first group and put back, which lists that group last.
const at = [...body.data.vertices].findIndex((v) => v.groups.length > 1), first = body.data.vertices[at].groups[0];
const group = body.vertex_groups[first.group], weight = first.weight;
group.remove([at]);
group.add([at], weight, 'REPLACE');
sync.view();
const stored = [...body.data.vertices].map((v) => [...v.groups].map((g) => g.group));
assert.notDeepEqual(stored[at], [...stored[at]].sort((a, b) => a - b), 'the vertex lists its groups out of index order');
const orderOf = ({ data: { vertex_group_order: { offsets, indices } } }) => Array.from({ length: offsets.length - 1 }, (_, v) => Array.from(indices.subarray(offsets[v], offsets[v + 1])));
assert.deepEqual(orderOf(objectIn(describe(), 'Body')), stored, "every vertex's groups in its weight list's order");
const { packed, arrays } = packDescription(describe());
// The `{ array }` references back to their arrays, as the page's scheduler resolves them.
const resolve = (value) => (Array.isArray(value) ? value.map(resolve) : value?.array !== undefined ? arrays[value.array]
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v)])) : value);
assert.deepEqual(orderOf(objectIn(unpackDescription(resolve(packed)), 'Body')), stored, 'packed and read back');
body.modifiers.get('Armature').use_deform_preserve_volume = false;
assert.equal(objectIn(describe(), 'Body').data.vertex_group_order, undefined, 'none without Preserve Volume');
body.modifiers.get('Armature').use_deform_preserve_volume = true;

Object.assign(rig.pose.bones.get('chest').constraints.new('ACTION'), { use_eval_time: true, eval_time: 0.5, frame_start: 1, frame_end: 21,
  use_bone_object_action: false }).action = rig.animation_data.action;
// A twin the skeleton skins, as the rig's skeleton lives on its skinned meshes.
const twin = data.objects.new('Twin', body.data);
C.scene.collection.objects.link(twin);
Object.assign(twin, { parent: body.parent, matrix_parent_inverse: body.matrix_parent_inverse, location: body.location, rotation_euler: body.rotation_euler, scale: body.scale });
twin.modifiers.new('Armature', 'ARMATURE').object = rig;
const lattice = data.lattices.new('Cage'), cage = data.objects.new('Cage', lattice);
C.scene.collection.objects.link(cage);
Object.assign(cage, { location: [0, 0, 1], scale: [4, 4, 4] });
sync.view();
const placed = Array.from(cage.matrix_world);
Object.assign(cage, { parent: rig, parent_type: 'BONE', parent_bone: 'chest' });
sync.view();
cage.matrix_world = placed;
const top = cage.vertex_groups.new('Top'), TOP = [4, 5, 6, 7];
top.add(TOP, 0.75, 'REPLACE');
Object.assign(cage.modifiers.new('Hook Top', 'HOOK'), { object: rig, subtarget: 'head', vertex_group: 'Top' });
Object.assign(body.modifiers.new('Cage', 'LATTICE'), { object: cage });
sync.blender.tag(sync.objectOf(world.objects.find((n) => n.name === 'Rig')), 2);
sync.view();

const description = describe(), described = objectIn(description, 'Cage');
// The body's shape keys named as its Key, which the drivers of its correctives name.
assert.equal(objectIn(description, 'Body').data.shape_keys.name, body.data.shape_keys.name, "the body's Key is named");
assert.ok(description.drivers.some((d) => d.id_type === 'KEY' && d.id === body.data.shape_keys.name), 'as its drivers name it');
const weights = described.data.vertex_groups.find((g) => g.name === 'Top').weights;
assert.deepEqual(weights.map((w, i) => (w ? i : -1)).filter((i) => i >= 0), TOP, 'the group holds the points assigned');
assert.ok(TOP.every((i) => Math.abs(weights[i] - 0.75) < 1e-6), 'with their weight');
const hook = described.modifiers.find((m) => m.type === 'HOOK');
assert.deepEqual([hook.object, hook.subtarget, hook.vertex_group, hook.vertex_indices], ['Rig', 'head', 'Top', []], "the Hook's settings, by group and no indices");

const reports = [];
subscribeReports((r) => reports.push(r));
const files = await exportModule(world);
const entity = Object.values(JSON.parse(files['scene.ir.json']).entities).find((e) => e.type === 'constraints:POSE');
assert.equal(entity?.implementation, 'native-rig', JSON.stringify(reports.filter((r) => r.type !== 'INFO').map((r) => r.message)));
assert.ok(!reports.some((r) => /native rig runtime does not run/.test(r.message)), 'the runtime runs every step');
assert.ok(Object.keys(entity.inputs.native.meshes).includes('Body'), 'the body deforms on the runtime');
// Not by its node's world, which Main leaves where the file saved it when only a modifier reads the lattice (Snow's cheeks).
assert.ok(!('Cage' in entity.inputs.native.objects), 'the runtime places the lattice by its bone');

const written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine());
await blend.settled();
blend.playhead.pause();
const frame = blend.controls().find((c) => c.path.endsWith('.frame_current')).path, drawn = blend.scene.getMeshByName('Body');
for (const f of [1, 11, 21]) {
  blend.set(frame, f);
  for (let i = 0; i < 2; i++) { blend.scene.render(); await blend.settled(); }
  sync.frameChanged(f);
  const mesh = sync.blender.evaluatedMesh(key), p = mesh.vert_positions;
  const theirs = [...mesh.corner_verts].flatMap((v) => [p[v * 3], p[v * 3 + 2], p[v * 3 + 1]]), ours = drawn.getVerticesData(VertexBuffer.PositionKind);
  const error = Math.max(...theirs.map((v, i) => Math.abs(v - ours[i])));
  // As Main's to a float's precision (export-native-rig-wasm.test.js).
  assert.ok(error < 1e-4, `frame ${f}: the body is off Main's by ${error}`);
}
blend.dispose();
written.remove();
console.log("Rig description: the scene's Simplify and each vertex's group order are described; a lattice's vertex groups and Hooks are described, and a bone-parented lattice with a Hook deforms the body in the page as Main's");
process.exit(0);
