// File > Export > JavaScript with Material Preview and Rendered shipped: the IR carries a shading entity for each with
// the 3D View's settings, the package the studio light's image, and the page switches between the scene's world and the
// studio light. The scene is tests/fixtures/environment-light.blend, a world of nodes.
import assert from 'node:assert/strict';
import { InternalTexture, InternalTextureSource, NullEngine } from '@babylonjs/core';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { openExample } from './open-example.js';
import { writePackage } from './export-package.js';

const { world, sync } = openExample(new URL('./fixtures/environment-light.blend', import.meta.url));
sync.view();
const files = await exportModule(world, { shadings: { MATERIAL: true, RENDERED: true } });
const shadings = Object.values(JSON.parse(files['scene.ir.json']).entities).filter((e) => e.type.startsWith('shading:'));
assert.deepEqual(shadings.map((e) => e.type).sort(), ['shading:MATERIAL', 'shading:RENDERED'], 'an entity per shipped shading');
const material = shadings.find((e) => e.type === 'shading:MATERIAL').inputs;
assert.equal(material.studio_light, 'forest.exr');
assert.equal(material.file, 'studiolights/forest.hdr', 'Material Preview lights with the studio light');
assert.ok(files['studiolights/forest.hdr']?.length > 0, 'whose image ships');
assert.equal(shadings.find((e) => e.type === 'shading:RENDERED').inputs.file, undefined, "Rendered keeps the scene's world");

const written = writePackage(files);
// Node's Null engine uploads no raw cube: the studio light's texture is made, not loaded.
const engine = new NullEngine();
engine.createRawCubeTextureFromUrl = () => new InternalTexture(engine, InternalTextureSource.CubeRaw);
const blend = await (await import(written.url)).load(engine);
const { scene } = blend, own = scene.environmentTexture;
assert.deepEqual(blend.shading.names.sort(), ['MATERIAL', 'RENDERED']);
assert.equal(blend.shading.current(), 'RENDERED', 'the page opens in Rendered');
blend.shading.set('MATERIAL');
assert.match(scene.environmentTexture.name, /studiolights\/forest\.hdr/, 'Material Preview lights with the studio light');
assert.ok(scene.lights.every((light) => light.includeOnlyWithLayerMask === 0x10000000), "and without the scene's lights");
blend.shading.set('RENDERED');
assert.equal(scene.environmentTexture, own, "Rendered shows the scene's world again");
written.remove();

const plain = await exportModule(world);
assert.ok(!plain['scene.js'].includes('bylonder/shading.js') && !Object.keys(plain).some((path) => path.startsWith('studiolights/')), 'Rendered alone ships no shading code or studio light');
console.log('Export shadings: Material Preview and Rendered shipped as IR entities, the page switching between the studio light and the world');
process.exit(0);
