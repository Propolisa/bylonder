// A camera looking straight up keeps its roll in its exported page (Spiral Stair's, turned 20 degrees about the tower):
// Euler angles there lose it, so the page parses the camera's quaternion. Exported live, its stair and handrail stay
// applied: their modifiers read another ID, the Turn empty, which the page's modifier module does not have. A panoramic
// camera stays one through the app's sync, though Babylon draws it as a perspective camera, as EEVEE renders one.
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core';
import { openExample } from './open-example.js';
import { writePackage } from './export-package.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { contextStruct } from '../src/python/bpy_rna.js';

const { world, sync, scene } = openExample('arrays');
sync.view();
const files = await exportModule(world, { live: true });
assert.deepEqual(Object.keys(JSON.parse(files['scene.ir.json']).properties).filter((path) => /^objects\["(Step|Handrail)"\]\.modifiers/.test(path)), [], "the stair's modifiers are applied, not controls");
const written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine());
const app = scene.activeCamera, page = blend.scene.activeCamera;
const view = (camera) => camera.getViewMatrix(true).asArray();
view(app).forEach((value, i) => assert.ok(Math.abs(value - view(page)[i]) < 1e-4, `the page's view matrix is the app's (${i}: ${value} vs ${view(page)[i]})`));
blend.dispose();
written.remove();
contextStruct().scene.camera.data.type = 'PANO';
sync.view();
assert.deepEqual(sync.check().filter((difference) => /data\.type/.test(difference)), [], 'a panoramic camera is the same in Main and the app');
console.log('Export: a camera looking straight up keeps its roll in the page, a stack offset by another object stays applied, and a panoramic camera keeps its type in Main');
process.exit(0);
