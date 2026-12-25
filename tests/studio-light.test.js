// Shares a process
// Material Preview's studio light turns as Blender's lookdev turns it (eevee_lookdev.cc rotate_world): by the view's
// studio light Rotation, fixed in the world with World Space Lighting, else turning with the view. Scene World
// and Scene Lights off put the studio light in place of the world and leave the scene's lights out, each on its own.
import assert from 'node:assert/strict';
import { FreeCamera, Matrix, NullEngine, PointLight, Scene, ShaderStore, Vector3 } from '@babylonjs/core';
import '../src/overrides/babylon/filter-sample-directions.js';
import '@babylonjs/core/Shaders/hdrFiltering.fragment.js';
import { createWorldRenderer } from '../src/blenkernel/scene/world-babylon.js';

// What blurs it samples in as many directions where a shader's integers have 16 bits (filter-sample-directions.js).
assert.match(ShaderStore.IncludesShadersStore.hdrFilteringFunctions, /radicalInverse_VdC\(highp uint bits\)[^]*hammersley\(highp uint i,highp uint N\)/);

// The studio light's file never loads here: its orientation is what is tested.
globalThis.XMLHttpRequest ??= class { open() {} send() {} abort() {} addEventListener() {} removeEventListener() {} setRequestHeader() {} };
const scene = new Scene(new NullEngine());
const camera = new FreeCamera('View', new Vector3(0, 2, -5), scene);
camera.setTarget(Vector3.Zero());
const lamp = new PointLight('Lamp', Vector3.Zero(), scene), lampMask = lamp.includeOnlyWithLayerMask;
const renderer = createWorldRenderer(scene, { studioLight: 'studio.env' });
renderer.setPreview({ world: false, lights: false });
assert.equal(scene.environmentTexture, null, "Scene World on keeps the scene's world");
assert.notEqual(lamp.includeOnlyWithLayerMask, lampMask, 'Scene Lights off leaves the lamp out');
renderer.setPreview({ world: true, lights: true });
assert.equal(lamp.includeOnlyWithLayerMask, lampMask, 'Scene Lights on keeps the lamp');
const studio = scene.environmentTexture;
const near = (a, b) => a.m.every((v, i) => Math.abs(v - b.m[i]) < 1e-6);
const view = (studioSettings) => {
  renderer.setStudio(studioSettings);
  scene.onBeforeCameraRenderObservable.notifyObservers(camera);
  return studio.getReflectionTextureMatrix();
};
assert.ok(near(view({ worldSpace: true, rotateZ: 0 }), Matrix.RotationY(-Math.PI / 2)), 'fixed in the world');
assert.ok(near(view({ worldSpace: true, rotateZ: 0.5 }), Matrix.RotationY(-Math.PI / 2 - 0.5)), 'turned by its Rotation');
const rotation = new Matrix();
camera.getViewMatrix().getRotationMatrixToRef(rotation);
assert.ok(near(view({ worldSpace: false, rotateZ: 0 }), rotation.multiply(Matrix.RotationY(-Math.PI / 2))), 'turning with the view');
renderer.setPreview();
assert.equal(scene.environmentTexture, null, "the scene's world again");
console.log("Studio light: the studio light is fixed in the world, or turns with the view, and by its rotation, as Blender's lookdev, in place of the world and lights as Scene World and Scene Lights say");
