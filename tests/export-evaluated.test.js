// Exports of what Blender evaluates (babylon-export.js, js-export.js), from the examples opened as a project opens
// them: Geometry Nodes' instances and constrained objects come out as Blender shows them (drivers and NLA strips:
// export-animation-wasm.test.js), and an object the scene's code animates as the code moves it.
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from '@babylonjs/core';
import { idStruct } from '../src/python/bpy_rna.js';
import { closeExample, openCodeExample, openExample } from './open-example.js';
import { serializeScene } from '../src/io_scene_babylon/babylon-export.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';

const animated = (json, name, property) => json.animationGroups.flatMap((g) => g.targetedAnimations).find((t) => t.targetId === name && t.animation.property === property);

{
  // Geometry Nodes' instances (the planet's trees and rocks) are thin instances in both exports, which no longer throw.
  const opened = openExample('geometry-nodes'), { world } = opened;
  const json = await serializeScene(world);
  const instanced = json.meshes.filter((m) => m.thinInstances?.instancesCount);
  assert.ok(instanced.length && instanced.every((m) => m.name.endsWith('Instances')), `instances are exported: ${json.meshes.map((m) => m.name)}`);
  assert.ok(instanced.every((m) => m.thinInstances.matrixData.length >= 16 * m.thinInstances.instancesCount && json.geometries.vertexData.some((g) => g.id === m.geometryId)),
    'each with its matrices and its source geometry');
  assert.match((await exportModule(world))['scene.js'], /"thinInstances":"f32\./, 'the JavaScript export writes them too');
  closeExample(opened);
}
{
  // A constrained object is written where its constraint puts it, not at its own location; a camera and a sun aimed by
  // Track To at the moving box look at it in the export, and follow it.
  const opened = openExample('nla'), { world, sync, node } = opened, object = (name) => idStruct(sync.objectOf(node(name)));
  object('Ground').constraints.new('COPY_LOCATION').target = object('Camera');
  for (const name of ['Camera', 'Light']) {
    Object.assign(object(name).constraints.new('TRACK_TO'), { target: object('Box'), track_axis: 'TRACK_NEGATIVE_Z', up_axis: 'UP_Y' });
  }
  sync.sceneChanged();
  const json = await serializeScene(world);
  const at = Vector3.FromArray(json.meshes.find((m) => m.name === 'Ground').position), expected = sync.worldMatrix(node('Camera')).getTranslation();
  assert.ok(Vector3.Distance(at, expected) < 1e-3, `the ground is at the camera's location: ${at} vs ${expected}`);
  const target = sync.worldMatrix(node('Box')).getTranslation();
  const camera = json.cameras.find((c) => c.name === 'Camera'), light = json.lights.find((l) => l.name === 'Light');
  const toBox = (from) => target.subtract(Vector3.FromArray(from)).normalize();
  // Babylon's camera parser reads its rotation as Euler angles.
  const looks = new Vector3(0, 0, 1).applyRotationQuaternion(Quaternion.FromEulerVector(Vector3.FromArray(camera.rotation)));
  assert.ok(Vector3.Dot(looks, toBox(camera.position)) > 0.999, `the camera looks at the box: ${looks} vs ${toBox(camera.position)}`);
  assert.ok(Vector3.Dot(Vector3.FromArray(light.direction), toBox(light.position)) > 0.999, 'the sun shines at the box');
  assert.ok(animated(json, 'Camera', 'rotationQuaternion') && animated(json, 'Light', 'direction'), 'and both follow it as it moves');
  closeExample(opened);
}
{
  // The Animation example's ball: its keys are the scene's, as its code animates it, and Main holds it still.
  const { world, sync } = await openCodeExample('animation');
  sync.view();
  const json = await serializeScene(world);
  const across = animated(json, 'Ball', 'position.x')?.animation.keys.map((key) => key.values[0]);
  assert.deepEqual(across, [-4, -2, 0, 2, 4], 'the ball bounces across');
}
console.log('Export of evaluated scenes: Geometry Nodes instances, constrained objects and what code animates come out as the app shows them');
process.exit(0);
