// What a page's SDK reads of a package's IR by RNA path (runtime/ir.js dataAt) after File > Export > JavaScript leaves
// out what no page reads (a shape key's per-vertex points, the editors' channel and bone colors), on the Rigged
// Character: a rig's pose bones, their bones and actions, and a shape key's settings resolve to Main's values, each
// float written as the shortest text that reads back as Blender's (ir-export.js float32). A mesh with shape keys whose
// vertices a script moved off Basis (not in Edit Mode) draws and exports from its keys, as Blender evaluates it.
import assert from 'node:assert/strict';
import { VertexBuffer } from '@babylonjs/core';
import { blendData, contextStruct } from '../src/python/bpy_rna.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { float32 } from '../src/io_scene_babylon/ir-export.js';
import { dataAt } from '../src/io_scene_babylon/runtime/ir.js';
import { openExample } from './open-example.js';

// Float32 values of every magnitude read back as themselves from fewer digits.
const bits = new Uint32Array(1), as = new Float32Array(bits.buffer);
for (let i = 0; i < 20000; i++) {
  bits[0] = i * 214741;
  const v = as[0];
  if (!Number.isFinite(v)) continue;
  const short = float32(v);
  assert.equal(Math.fround(short), v, `${v} reads back as itself`);
  assert.ok(short.toExponential().split('e')[0].replace(/[-.]/g, '').length <= 9, `${v}: at most 9 significant digits (${short})`);
}
assert.equal(float32(0.1 + 0.2), 0.1 + 0.2, 'a value that is no float32 stays as it is');

const near = (a, b) => Math.abs(a - b) < 1e-6;
const { world, sync } = openExample('rigged-character');
const read = async () => {
  sync.view();
  return JSON.parse((await exportModule(world, { animations: 'CLIPS' }))['scene.ir.json']);
};
const ir = await read(), rig = blendData().objects.get('Rig'), rigKey = `OB:${rig.name}`, body = blendData().objects.get('Body');

// A rig: its pose bones, each one's bone and constraints, and the actions they play.
{
  const pose = rig.pose.bones[1];
  assert.equal(dataAt(ir, [rigKey, `pose.bones["${pose.name}"].rotation_mode`]) ?? 'QUATERNION', pose.rotation_mode, 'a pose bone');
  const head = dataAt(ir, [rigKey, `pose.bones["${pose.name}"].bone.head_local`]);
  assert.ok(head && [...pose.bone.head_local].every((v, i) => near(v, head[i])), "a pose bone's bone");
  const action = rig.animation_data.action, actionKey = `AC:${action.name}`;
  const paths = (dataAt(ir, [actionKey, 'layers[0].strips[0].channelbags[0].fcurves']) ?? []).map((fc) => fc.data_path);
  assert.ok(paths.length && paths.every((p) => typeof p === 'string'), "an action's F-Curves, by what they animate");
  assert.equal(dataAt(ir, [actionKey, 'layers[0].strips[0].channelbags[0].fcurves[0].color']), undefined, "an F-Curve's editor color is left out");
}
// A shape key: its key blocks' names, values and ranges, not their points.
{
  const key = `KE:${body.data.shape_keys.name}`, block = body.data.shape_keys.key_blocks[1];
  assert.equal(dataAt(ir, [key, `key_blocks["${block.name}"].name`]), block.name, 'a key block by name');
  assert.ok(near(dataAt(ir, [key, `key_blocks["${block.name}"].slider_max`]) ?? 1, block.slider_max), "a key block's range");
  assert.equal(dataAt(ir, [key, `key_blocks["${block.name}"].data`]), undefined, "a key block's points are bulk data, left out");
}
// Its floats, bit for bit Blender's with no float64 digits left over.
{
  let checked = 0;
  for (const ob of blendData().objects) for (const name of ['location', 'rotation_euler', 'scale']) {
    const exported = ir.ids[`OB:${ob.name}`]?.data?.[name];
    if (!exported) continue;
    [...ob[name]].forEach((v, i) => assert.equal(Math.fround(exported[i]), v, `${ob.name}.${name}[${i}] reads back as Blender's float`));
    checked++;
  }
  assert.ok(checked > 3, `objects' transforms checked (${checked})`);
  const location = ir.properties['objects["Key"].location[0]'];
  assert.equal(Math.fround(location.default), blendData().objects.get('Key').location[0], "a FLOAT control's default reads back as Blender's float");
  const long = JSON.stringify(ir.ids).match(/-?\d+\.\d{10,}/g) ?? [];
  assert.ok(long.every((text) => Math.fround(+text) !== +text), `no float32 value spelled with float64's digits: ${long.filter((t) => Math.fround(+t) === +t).slice(0, 3)}`);
}
// The body's vertices moved off Basis: the node draws Basis with Basis's normals.
{
  const node = world.objects.find((n) => n.name === 'Body');
  const drawn = () => [VertexBuffer.PositionKind, VertexBuffer.NormalKind].map((kind) => Array.from(node.getVerticesData(kind)));
  const [positions, normals] = drawn();
  for (const v of body.data.vertices) v.co = [v.co[0], v.co[1], v.co[2] + 0.01];
  body.data.update();
  sync.view();
  const basis = body.data.shape_keys.key_blocks[0].data[0].co;
  assert.ok(Math.abs(body.data.vertices[0].co[2] - basis[2] - 0.01) < 1e-6, 'Main moved the Mesh, not Basis');
  const [movedPositions, movedNormals] = drawn();
  const farthest = (a, b) => a.reduce((worst, x, i) => Math.max(worst, Math.abs(x - b[i])), 0);
  assert.ok(farthest(movedPositions, positions) < 1e-6, `the node draws Basis, as Blender evaluates (${farthest(movedPositions, positions)})`);
  assert.ok(farthest(movedNormals, normals) < 1e-5, `with Basis's normals (${farthest(movedNormals, normals)})`);
}
// A bone whose B-Bone end handle is the tip of a chain of bones: the IR meets the chain first through the handle, its
// parents past the depth it writes structs to, and names each by where it is written in full instead of losing it
// (a Rigify rig's DEF bone reaching the head's ROOT bone this way).
contextStruct().view_layer.objects.active = rig;
sync.blender.run('object.mode_set', { mode: 'EDIT' });
const lead = Object.assign(rig.data.edit_bones.new('Lead'), { head: [1, 0, 0], tail: [1, 0.05, 0] });
const chain = Array.from({ length: 8 }, (_, i) => Object.assign(rig.data.edit_bones.new(`Chain-${i}`), { head: [0, 0, (i + 1) * 0.1], tail: [0, 0.05, (i + 1) * 0.1] }));
chain.forEach((bone, i) => { if (i) bone.parent = chain[i - 1]; });
Object.assign(lead, { bbone_segments: 2, bbone_handle_type_end: 'ABSOLUTE', bbone_custom_handle_end: chain.at(-1) });
sync.blender.run('object.mode_set', { mode: 'OBJECT' });
const edited = await read();
for (let i = 0; i < chain.length; i++) {
  const at = (path) => dataAt(edited, [rigKey, path])?.[2];
  assert.ok(near(at(`pose.bones["Chain-${i}"].bone.head_local`) ?? NaN, (i + 1) * 0.1), `Chain-${i}'s bone`);
  assert.ok(near(at(`pose.bones["Lead"].bone.bbone_custom_handle_end${'.parent'.repeat(chain.length - 1 - i)}.head_local`) ?? NaN, (i + 1) * 0.1), `Chain-${i}'s bone through the handle`);
}
const keyControls = ({ properties }) => Object.keys(properties).filter((path) => path.startsWith('shape_keys'));
assert.ok(keyControls(ir).length, 'the shape keys have controls');
assert.deepEqual(keyControls(edited), keyControls(ir), 'which the export keeps of the moved mesh');
console.log("IR paths: pose bones, their bones, actions and shape keys resolve to Main, floats at their shortest exact text; bulk data and editor colors left out; a mesh moved off Basis draws and exports from its keys");
process.exit(0);
