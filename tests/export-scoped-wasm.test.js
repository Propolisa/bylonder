// An export of what changed alone (scoped-export.js) gives the patch a whole export gives: for a moved constraint target
// (the constrained object follows), a changed driver input (the driven parts follow), a moved and a posed rig, a
// material's node value and a mesh the native rig runtime deforms (a moved light: live-package-wasm.test.js). The
// changed IDs are those Blender's depsgraph updated, as the app collects them after each evaluation.
import assert from 'node:assert/strict';
import { blendData, contextStruct } from '../src/python/bpy_rna.js';
import { actionFCurves } from '../src/io_scene_babylon/ir-export.js';
import { exportPackage } from '../src/io_scene_babylon/js-export.js';
import { packageState, tablesPatch } from '../src/io_scene_babylon/scene-patch.js';
import { exportChanged, keyOfPointer } from '../src/io_scene_babylon/scoped-export.js';
import { rigMemo } from '../src/io_scene_babylon/rig-description.js';
import { closeExample, openExample } from './open-example.js';

const changes = (patch) => Object.fromEntries(Object.entries(patch.tables).map(([table, entries]) => [table, Object.keys(entries).sort()]).sort());

// The example open, its last whole export (`last`) and the IDs evaluated since.
async function session(example, setup) {
  const opened = openExample(example), { world, sync } = opened, updated = new Set();
  setup?.(world, sync);
  sync.view();
  sync.onEvaluated((updates) => { for (const id of updates.keys()) updated.add(id); });
  let last = packageState(await exportPackage(world));
  return {
    world, close: () => closeExample(opened),
    // An edit, exported by what changed (or by `ids`) and whole, which is what the next edit's exports follow.
    async same(edit, what, { check, scopedCheck, ids } = {}) {
      updated.clear();
      edit(world, sync);
      sync.view();
      const scoped = await exportChanged(world, last, ids ?? new Set(updated));
      scopedCheck?.();
      const whole = packageState(await exportPackage(world));
      const ours = tablesPatch(last, scoped), theirs = tablesPatch(last, whole);
      assert.ok(Object.keys(theirs.tables).length, `${what} changes the package`);
      assert.deepEqual(changes(ours), changes(theirs), `${what}: the scoped export patches the entries a whole export patches`);
      assert.equal(scoped.version, whole.version, `${what}: and makes the same version`);
      check?.(ours);
      last = whole;
    },
  };
}

{
  const nla = await session('nla', () => { blendData().objects.get('Ground').constraints.new('COPY_LOCATION').target = blendData().objects.get('Box'); });
  await nla.same(() => { blendData().objects.get('Box').location[1] += 0.5; }, 'a moved constraint target');
  nla.close();
}
// A mesh the native rig runtime deforms, widened: its Mesh's data is patched, the rig's entity referencing it kept.
{
  const native = await session('rigged-character', (world, sync) => {
    const data = blendData(), rig = data.objects.get('Rig'), body = data.objects.get('Body');
    // An Action constraint, which Blender's constraint kernels do not run, puts the rig on the native runtime.
    Object.assign(rig.pose.bones.get('chest').constraints.new('ACTION'), { use_eval_time: true, eval_time: 0.5, frame_start: 1, frame_end: 21,
      use_bone_object_action: false }).action = rig.animation_data.action;
    // A copy of the body with a Corrective Smooth only the runtime runs.
    const smooth = data.objects.new('Smooth', body.data.copy());
    contextStruct().scene.collection.objects.link(smooth);
    Object.assign(smooth, { parent: body.parent, matrix_parent_inverse: body.matrix_parent_inverse, location: body.location, rotation_euler: body.rotation_euler, scale: body.scale });
    smooth.modifiers.new('Armature', 'ARMATURE').object = rig;
    Object.assign(smooth.modifiers.new('Smooth', 'CORRECTIVE_SMOOTH'), { factor: 0.8, iterations: 4, use_only_smooth: true });
    sync.blender.tag(sync.objectOf(world.objects.find((n) => n.name === 'Rig')), 2);
  });
  // What the full export kept of the rig's descriptions, before the edit.
  const data = blendData(), memo = () => rigMemo(data.objects.get('Rig'), new Set()), kept = new Map(memo());
  await native.same(() => {
    const mesh = data.objects.get('Smooth').data, widen = (p) => { p.co = [p.co[0] * 1.3, p.co[1] * 1.3, p.co[2]]; };
    for (const v of mesh.vertices) widen(v);
    for (const block of mesh.shape_keys?.key_blocks ?? []) for (const p of block.data) widen(p);
    mesh.update();
  }, 'a widened mesh the native runtime deforms', {
    check(patch) {
      assert.deepEqual(Object.keys(patch.tables.meshes ?? {}), ['ME:Body.001'], `the Mesh's data is patched: ${JSON.stringify(changes(patch))}`);
      assert.ok(!patch.tables.entities, `and the rig's entity, which references it, is not: ${JSON.stringify(changes(patch))}`);
    },
    // The live export reads again only what the edit changed: the widened mesh's data, not the rig's or the body's.
    scopedCheck() {
      const now = memo();
      assert.equal(now.get('Rig'), kept.get('Rig'), "the rig's description is kept");
      assert.equal(now.get('data:Body'), kept.get('data:Body'), "the body's data is kept");
      assert.ok(kept.get('data:Smooth') && now.get('data:Smooth') !== kept.get('data:Smooth'), "the widened mesh's is read again");
      // Its vertices counted as before, the runtime's judgement of it is kept: no rig compiled to judge it again.
      assert.ok(kept.get('runs:Smooth')?.runs && now.get('runs:Smooth') === kept.get('runs:Smooth'), 'the judgement that the runtime runs it is kept');
    },
  });
  native.close();
}
{
  const engine = await session('drivers-and-graph-editor');
  // The flywheel turns by its animation: a key of it is moved.
  await engine.same(() => { actionFCurves(blendData().objects.get('Flywheel').animation_data)[0].keyframe_points[0].co[1] += 0.7; }, 'a changed driver input');
  engine.close();
}
{
  const character = await session('rigged-character'), { world } = character, objects = blendData().objects;
  // A moved rig: the live re-export takes the rig's verdict and its sampled pose from the full export before it (its
  // pose is the armature's own, which a move leaves alone).
  assert.ok(world.rigVerdicts?.has('Rig'), "the full export kept the rig's verdict");
  await character.same(() => { objects.get('Rig').location[0] += 0.6; }, 'a moved rig',
    { scopedCheck: () => assert.deepEqual(world.rigSamples.sampled, [], "the move keeps the rig's sampled pose") });
  // A posed bone: the rig's pose changed, so the live re-export samples it again.
  await character.same(() => {
    const bone = objects.get('Rig').pose.bones.get('chest');
    bone.rotation_mode = 'XYZ';
    bone.rotation_euler[0] += 0.4;
  }, 'a posed bone', { scopedCheck: () => assert.deepEqual(world.rigSamples.sampled, ['Rig'], 'a pose edit samples the rig again') });
  // A material's own node tree is the material's change, which reaches the objects using it, not the scene as a whole.
  await character.same(() => {
    const material = [...blendData().materials].find((m) => m.node_tree?.nodes.get('Principled BSDF'));
    assert.equal(keyOfPointer(material.node_tree.as_pointer()), `MA:${material.name}`, "an embedded node tree is its material's");
    material.node_tree.nodes.get('Principled BSDF').inputs.get('Roughness').default_value = 0.123;
  }, "a material's node value");
  // Updates naming no ID the export knows: the whole scene is exported, never an empty patch.
  await character.same(() => { objects.get('Key').location[0] += 0.5; }, 'a light moved by unknown updates', { ids: new Set([0x7fffffff]) });
  character.close();
}
console.log('Export scoped: what changed exported alone patches as a whole export does');
process.exit(0);
