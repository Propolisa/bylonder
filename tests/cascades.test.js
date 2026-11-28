// A cascaded sun's shadow fitted to the view as the app fits it (runtime/cascades.js over overrides/babylon/sun-cascades.js):
// a perspective view's cascades span its clip range in the exported count; an orthographic view's span the depths of the
// scene it shows, refitted as the camera moves.
import assert from 'node:assert/strict';
import { Camera, CascadedShadowGenerator, DirectionalLight, FreeCamera, MeshBuilder, NullEngine, Scene, Vector3 } from '@babylonjs/core';
import { fitCascades } from '../src/io_scene_babylon/runtime/cascades.js';

const engine = new NullEngine(), scene = new Scene(engine);
const camera = Object.assign(new FreeCamera('Camera', new Vector3(0, 10, 0), scene), { minZ: 0.1, maxZ: 1000 });
camera.setTarget(new Vector3(0, 0, 0.001));
MeshBuilder.CreateGround('Ground', { width: 20, height: 20 }, scene);
MeshBuilder.CreateBox('Rock', { size: 1 }, scene);
const sun = new DirectionalLight('Sun', new Vector3(0.3, -1, 0.2), scene);
// A cascaded generator as the page parses one (a NullEngine supports none): its depth range is what is fitted.
const range = { min: -1, max: -1 };
const generator = Object.create(CascadedShadowGenerator.prototype, { numCascades: { value: 4, writable: true },
  setMinMaxDistance: { value: (min, max) => Object.assign(range, { min, max }) } });
sun.getShadowGenerator = () => generator;
const stop = fitCascades(scene);
scene.render();
assert.deepEqual(range, { min: 0, max: 1 }, 'a perspective view: the whole clip range');
assert.equal(generator.numCascades, 4, 'in the exported cascades');
Object.assign(camera, { mode: Camera.ORTHOGRAPHIC_CAMERA, orthoLeft: -10, orthoRight: 10, orthoTop: 10, orthoBottom: -10 });
scene.render();
// The ground 10 m below, its bounding sphere 14 m across each way: a few hundredths of the 1000 m clip range.
const near = { ...range };
assert.ok(near.min < 0.01 && near.max > 0.01 && near.max < 0.03, `an orthographic view: the depths of the scene it shows (${near.min}, ${near.max})`);
camera.position.y = 20;
scene.render();
assert.ok(Math.abs(range.min - near.min - 0.01) < 1e-4 && Math.abs(range.max - near.max - 0.01) < 1e-4, `refitted as the camera moves (${range.min}, ${range.max})`);
stop();
console.log("cascades: a sun's cascades fitted to the view as the app fits them");
