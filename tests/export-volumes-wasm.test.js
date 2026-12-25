// EEVEE's volumes in exported pages as in the app: the Volumes example's dust (an object's Volume; the world's:
// export-curves-wasm.test.js) ships as a volume material built from the IR's graph, drawn by the app's volume passes in
// bylonder-volumes/ (GPL, beside its notice). Volumes Off in File > Export's Branches leaves them out.
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core';
import { openExample } from './open-example.js';
import { sceneTable, writePackage } from './export-package.js';
import { sceneBranches } from '../src/io_scene_babylon/branches.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { gplFiles } from '../src/io_scene_babylon/runtime-files.js';

const { world, sync } = openExample('volumes', { frames: 3 });
sync.view();
const files = await exportModule(world), shipped = (files) => gplFiles(files).map(([path]) => path).filter((path) => path.startsWith('bylonder-volumes/'));
assert.deepEqual(JSON.parse(files['scene.js'].match(/const VOLUMES = (.*);/)[1]).domains.map(([id]) => id), ['Dust'], 'its volume is the dust');
assert.ok(['volumes.js', 'LICENSE.md'].every((name) => shipped(files).includes(`bylonder-volumes/${name}`)), "the package ships the volume passes beside GPL's notice");
const entry = sceneTable(files, 'MATERIALS').find((m) => m.name.startsWith('__volume'));
assert.ok(entry?.blenderVolumeOutput && entry.blenderGraph, "the volume's material is its graph, which the page builds with the app's blocks");
const written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine());
const volume = blend.scene.materials.find((m) => m.name.startsWith('__volume'));
assert.ok(volume?.attachedBlocks.some((b) => b.getInputByName?.('blLocal')), "the page builds the volume material with the app's Volume output (its froxel point)");
assert.ok(volume.attachedBlocks.some((b) => b.idname === 'ShaderNodeVolumePrincipled'), "its nodes are Blender's, built from the IR");
// Without a GPU the page draws no volumes, and renders.
blend.scene.render();
blend.dispose();
written.remove();
assert.ok(sceneBranches(world).volumes, 'Branches lists its volumes');
const off = await exportModule(world, { branches: { volumes: { state: 'OFF', instances: {} } } });
assert.ok(!off['scene.js'].includes('const VOLUMES =') && !shipped(off).length, 'Off ships no volumes');
console.log("Export volumes: an object's volume ships with the app's volume passes, its material made from the IR");
process.exit(0);
