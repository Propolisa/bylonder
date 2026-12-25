// The JavaScript export's object constraints against Blender's: copies of the NLA example's Ground, each with a
// constraint on the animated Box (Copy Location of x and y, Track To, Copy Rotation, Child Of) and named after it,
// follow the box in the page as Main evaluates them at frames of the range, the constraint applied in the page (not a
// sample per frame).
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core';
import { babylonMatrix } from '../src/blenkernel/main-view.js';
import { blendData, contextStruct } from '../src/python/bpy_rna.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { openExample } from './open-example.js';
import { writePackage, sceneTable } from './export-package.js';

const CASES = {
  COPY_LOCATION: (c) => { c.use_z = false; },
  TRACK_TO: (c) => { c.track_axis = 'TRACK_NEGATIVE_Z'; c.up_axis = 'UP_Y'; },
  COPY_ROTATION: () => {},
  // An inverse of a turn about Z and a move, as Set Inverse leaves one.
  CHILD_OF: (c) => { c.inverse_matrix = [Math.cos(0.5), Math.sin(0.5), 0, 0, -Math.sin(0.5), Math.cos(0.5), 0, 0, 0, 0, 1, 0, 1, 2, 0.5, 1]; },
};
const FRAMES = [1, 20, 49, 60, 96];

const { world, sync, node } = openExample('nla');
const data = blendData(), ground = data.objects.get('Ground');
for (const [type, set] of Object.entries(CASES)) {
  const copy = Object.assign(data.objects.new(type, ground.data), { location: ground.location, rotation_euler: ground.rotation_euler, scale: ground.scale });
  contextStruct().scene.collection.objects.link(copy);
  const constraint = copy.constraints.new(type);
  constraint.target = data.objects.get('Box');
  set(constraint);
}
sync.view();
const files = await exportModule(world), { entities } = JSON.parse(files['scene.ir.json']), groups = sceneTable(files, 'ANIMATION_GROUPS');
for (const type of Object.keys(CASES)) {
  assert.equal(entities[`OB:${type}/constraints/object`]?.implementation, 'constraints', `${type}: the page applies it`);
  assert.ok(!groups.some((g) => g.targetedAnimations.some((t) => t.targetId === type)), `${type}: its object is not sampled`);
}
const written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine());
await blend.settled();
const frameControl = blend.controls().find((c) => c.path.endsWith('.frame_current'));
blend.playhead.pause();
for (const frame of FRAMES) {
  blend.set(frameControl.path, frame);
  blend.scene.render();
  await blend.settled();
  blend.scene.render();
  sync.frameChanged(frame);
  for (const type of Object.keys(CASES)) {
    const drawn = blend.scene.getNodeById(type).computeWorldMatrix(true).asArray(), main = babylonMatrix(sync.blender.transform(sync.objectOf(node(type))).matrix_world).asArray();
    assert.ok(drawn.every((v, i) => Math.abs(v - main[i]) < 1e-4), `${type} at frame ${frame}: ${drawn.map((v) => v.toFixed(3))}, Main ${main.map((v) => v.toFixed(3))}`);
  }
}
blend.dispose();
written.remove();
console.log(`Export constraints: Copy Location, Track To, Copy Rotation and Child Of run in the page as Main evaluates them at ${FRAMES.length} frames`);
process.exit(0);
