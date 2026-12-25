// Curves in the JavaScript export: each set of curves a render draws (here a Curves object's, Hair Dynamics' Tentacles)
// is an IR entity holding Main's curves draw in scene.bin, and the page draws it as the app does: the same buffers and
// Hair shape on a mesh of Blender's batch vertices, in the exported material with the app's curves blocks. The world's
// Volume Scatter, the example's water, ships as a volume material (an object's: export-volumes-wasm.test.js). Curves and
// Volumes Off in File > Export's Branches leave them out.
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { openExample } from './open-example.js';
import { writePackage } from './export-package.js';
import { sceneBranches } from '../src/io_scene_babylon/branches.js';
import { gplFiles } from '../src/io_scene_babylon/runtime-files.js';

const { world, sync } = openExample('hair-dynamics', { frames: 3 });
sync.view();
const files = await exportModule(world, { live: true });
const ir = JSON.parse(files['scene.ir.json']);
const entities = Object.entries(ir.entities).filter(([, e]) => e.type === 'curves:CURVES');
assert.deepEqual(entities.map(([key]) => key), ['OB:Tentacles/curves/curves'], 'one entity for the Curves object');
const [[, entity]] = entities;
assert.equal(entity.inputs.material, 'Tentacle', 'drawn in its material');
assert.ok(files['bylonder-curves/glsl.js']?.includes('GPL-3.0-or-later') && files['scene.js'].includes("import './bylonder-curves/glsl.js'"), "Blender's curves GLSL ships as GPL");
assert.deepEqual(JSON.parse(files['scene.js'].match(/const VOLUMES = (.*);/)[1]).domains.map(([id]) => id), [null], "its volume is the world's");
const volumePasses = (files) => gplFiles(files).some(([path]) => path === 'bylonder-volumes/volumes.js');
assert.ok(volumePasses(files), 'the package ships the volume passes');

const [record] = sync.blender.curves().filter((r) => r.render);
const app = { posRad: Float32Array.from(record.posRad), indirection: Int32Array.from(record.indirection), faces: record.faces };

const written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine());
const page = blend.scene;
await blend.settled();
const mesh = page.getMeshById(`${entity.outputs.geometry.draw}/curves/curves`);
assert.ok(mesh, 'the page draws the curves');
assert.equal(mesh.material?.name, 'Tentacle', 'in the exported material');
assert.ok(mesh.material.attachedBlocks.some((b) => b.getClassName() === 'CurvesGeometryBlock'), "with the app's curves blocks");
const { data, faces } = mesh.metadata.curves;
assert.equal(faces, app.faces, "the scene's Hair shape");
assert.equal(data.segments, app.indirection.length, "Blender's drawn segments");
assert.deepEqual(data.pos_rad.getInternalTexture()._bufferView.subarray(0, app.posRad.length), app.posRad, "Main's points");
const water = page.materials.find((m) => m.name.startsWith('__volume'));
assert.ok(water?.attachedBlocks.some((b) => b.idname === 'ShaderNodeVolumeScatter'), "the page builds the world's volume from Blender's nodes");
assert.ok(water.attachedBlocks.some((b) => b.getInputByName?.('blLocal')), "with the app's Volume output (its froxel point)");
page.render();
blend.dispose();
written.remove();
assert.ok(sceneBranches(world).curves && sceneBranches(world).volumes, 'Branches lists the curves and the volume');
const OFF = { state: 'OFF', instances: {} }, off = await exportModule(world, { live: true, branches: { curves: OFF, volumes: OFF } });
assert.ok(!Object.values(JSON.parse(off['scene.ir.json']).entities).some((e) => e.type === 'curves:CURVES') && !off['bylonder-curves/glsl.js'], 'Off ships no curves');
assert.ok(!off['scene.js'].includes('const VOLUMES =') && !volumePasses(off), 'nor volumes');
console.log(`Export curves: ${record.length.length} curves of ${app.posRad.length / 4} points drawn with the app's curves blocks, in the world's volume`);
process.exit(0);
