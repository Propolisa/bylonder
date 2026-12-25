// tags: export, physics
// Rigid bodies (Physics properties > Rigid Body): the IR carries an object's rigid_body settings. Without a game that
// runs physics the page plays Blender's own simulation, baked as the scene's animation, also where nothing else of the
// scene moves (a ball falling); with one (`physics: 'havok'` in src/game.js), the game simulates it, so its motion is
// not baked. Its child, which only the ball moves, takes no track of its own: far from the origin its place beside the
// ball is rounding noise from frame to frame, and a track of it would hold the child against the game's code.
import assert from 'node:assert/strict';
import { blendData, contextStruct } from '../src/python/bpy_rna.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { sceneTable } from './export-package.js';
import { openExample } from './open-example.js';

const { world, sync } = openExample('lava', { frames: 10 });
const ball = blendData().objects.get('Sphere');
contextStruct().view_layer.objects.active = ball;
ball.select_set(true);
sync.blender.run('rigidbody.object_add');
Object.assign(ball.rigid_body, { collision_shape: 'CYLINDER', mass: 0.3 });
Object.assign(ball, { location: [900, 700, 500], rotation_euler: [0.3, 0.5, 0.7] });
const kid = blendData().objects.new('Kid', ball.data);
contextStruct().scene.collection.objects.link(kid);
Object.assign(kid, { parent: ball, location: [0.3, 0.2, 1.2] });
sync.view();
/** The tracks of an export, by the object each plays on. */
const exported = async (options) => {
  const files = await exportModule(world, options), { type, collision_shape, mass } = JSON.parse(files['scene.ir.json']).ids['OB:Sphere'].data.rigid_body;
  assert.deepEqual({ type, collision_shape, mass }, { type: undefined, collision_shape: 'CYLINDER', mass: 0.3 }, "the ball's rigid body: Active (Blender's default, left out), a cylinder of 0.3 kg");
  return Object.groupBy(sceneTable(files, 'ANIMATION_GROUPS').flatMap((group) => group.targetedAnimations), (t) => t.targetId);
};
const plain = await exported({}), heights = plain.Sphere?.[0].animation.keys.map((key) => key.values[1]);
assert.deepEqual(Object.keys(plain), ['Sphere'], 'the ball alone is keyed, not its child');
assert.ok(heights?.length === 10 && heights.every((y, i) => !i || y < heights[i - 1]), `without game physics, Blender's simulation is baked: the ball falls (${heights})`);
const project = { files: ['src/game.js'], read: async () => "export default defineGame({ physics: 'havok' });" };
assert.deepEqual(Object.keys(await exported({ project })), [], 'with game physics, the game simulates the ball: nothing baked');
const camera = blendData().objects.get('Camera');
for (const frame of [1, 10]) { camera.location = [frame, 0, 0]; camera.keyframe_insert('location', -1, frame); }
sync.view();
assert.deepEqual(Object.keys(await exported({ project, bakeAnimation: true })), ['Camera'], "nor beside another object's animation");
console.log("Export rigid bodies: the IR carries them; Blender's simulation is baked unless the game runs physics");
process.exit(0);
