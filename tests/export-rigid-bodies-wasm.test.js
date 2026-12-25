// tags: export, physics
// Rigid bodies (Physics properties > Rigid Body): the IR carries an object's rigid_body settings. Without a game that
// runs physics the page plays Blender's own simulation, baked as the scene's animation, also where nothing else of the
// scene moves (a ball falling); with one (`physics: 'havok'` in src/game.js), the game simulates it, so its motion is
// not baked.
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
sync.view();
const exported = async (options) => {
  const files = await exportModule(world, options), { type, collision_shape, mass } = JSON.parse(files['scene.ir.json']).ids['OB:Sphere'].data.rigid_body;
  assert.deepEqual({ type, collision_shape, mass }, { type: undefined, collision_shape: 'CYLINDER', mass: 0.3 }, "the ball's rigid body: Active (Blender's default, left out), a cylinder of 0.3 kg");
  return sceneTable(files, 'ANIMATION_GROUPS').flatMap((group) => group.targetedAnimations).filter((t) => t.targetId === 'Sphere');
};
const [fall] = await exported({}), heights = fall?.animation.keys.map((key) => key.values[1]);
assert.ok(heights?.length === 10 && heights.every((y, i) => !i || y < heights[i - 1]), `without game physics, Blender's simulation is baked: the ball falls (${heights})`);
const project = { files: ['src/game.js'], read: async () => "export default defineGame({ physics: 'havok' });" };
assert.deepEqual(await exported({ project }), [], 'with game physics, the game simulates the ball: nothing baked');
console.log("Export rigid bodies: the IR carries them; Blender's simulation is baked unless the game runs physics");
process.exit(0);
