// Shares a process
// Deleting every object by Blender's operator and undoing it: the operator's run is one undo step (the view reading
// Main's collections makes none), and undo brings the objects back into the view. A mesh Babylon built, of which Main
// holds a stand-in, keeps its geometry through the undo of a move, and has one through the undo of a change of it.
import assert from 'node:assert/strict';
import { NullEngine, Scene, Vector3, PointLight, FreeCamera, MeshBuilder } from '@babylonjs/core';
import { createCollections } from '../src/blenkernel/scene/collections.js';
import { createSelection } from '../src/editors/object/selection.js';
import { buildMesh } from '../src/editors/object/mesh-catalog.js';
import { createHistory } from '../src/editors/undo/storage.js';
import { asObject } from '../src/runtime/object-transform.js';
import { registerObjects } from '../src/blenkernel/animation/bindings.js';
import { sceneMain } from './scene-main.js';

const scene = new Scene(new NullEngine()), objects = [];
objects.scene = scene;
const world = { scene, objects };
let history;
// The slice commits its own edits, as the app wires it; what the view reads from Main is not one.
world.collections = createCollections(world, { commit: () => history?.commit() });
const cube = buildMesh(scene, 'Cube', { operator: 'mesh.primitive_cube_add', options: {} });
cube.metadata = { wbId: 'cube', wbCreation: { operator: 'mesh.primitive_cube_add', options: {} } };
const lamp = asObject(new PointLight('Light', new Vector3(4, 5, 6), scene));
lamp.metadata = { wbId: 'light' };
const camera = asObject(new FreeCamera('Camera', new Vector3(7, 3, -7), scene));
camera.metadata = { wbId: 'camera' };
const ball = MeshBuilder.CreateSphere('Ball', { diameter: 2 }, scene);
ball.metadata = { wbId: 'ball' };
objects.push(cube, lamp, camera, ball);
const selection = createSelection(scene, objects);
const sync = sceneMain(world, selection);
history = createHistory(objects, () => {}, { main: sync, capture: () => world.collections.capture() ?? null, restore: (state) => world.collections.apply(state ?? undefined) });
const live = () => objects.filter((n) => !n.metadata?.wbDeleted && n.isEnabled(false)).map((n) => n.name).sort().join();
selection.replace([cube, lamp, camera, ball]);
// The keys an operator inserted are read (keying) before the view follows it: not those of the objects it deleted.
registerObjects(world.animation, objects);
sync.run(() => {
  world.animation.keying(() => sync.blender.run('object.delete', { use_global: false, confirm: false }));
  assert.ok(!world.animation.ids.has('object:cube'), 'the deleted objects are forgotten as their keys are read');
});
history.commit();
assert.equal(live(), '');
history.undo();
assert.equal(live(), 'Ball,Camera,Cube,Light', 'undo brings the deleted objects back');
assert.deepEqual(sync.check(), []);

const built = ball.getTotalVertices(), run = (idname, props) => { sync.run(() => sync.blender.run(idname, props), { meshes: [ball] }); history.commit(); };
selection.replace([ball]);
run('transform.translate', { value: [1, 0, 0] });
history.undo();
assert.deepEqual([ball.position.x, ball.getTotalVertices()], [0, built], "the undone move leaves Babylon's geometry");
run('object.shade_smooth', {});
history.undo();
assert.ok(ball.getTotalVertices() > 0, 'the undone change leaves a mesh');
console.log('Undo of a delete: one step, which brings the objects back');
