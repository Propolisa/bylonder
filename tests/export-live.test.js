import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { NullEngine, Scene, FreeCamera, Vector3 } from '@babylonjs/core';
import { createPrimitive, shadeSmooth } from '../src/editors/object/mesh-catalog.js';
import { createModifierSystem } from '../src/modifiers/stack.js';
import { createAnimationModel } from '../src/blenkernel/animation/model.js';
import { registerObjects } from '../src/blenkernel/animation/bindings.js';
import { createRenderSettings } from '../src/blenkernel/scene/render.js';
import { createSceneSettings } from '../src/blenkernel/scene/settings.js';
import { sceneMain } from './scene-main.js';
import { asObject } from '../src/runtime/object-transform.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { writePackage } from './export-package.js';
import { irOf } from './valid-ir.js';

// Live Modifiers: an exported scene's modifier settings are controls by their Blender paths, and the `modifiers`
// evaluator (modifiers.wasm in a worker) runs a stack when one of them is set, or animated: its result must be the
// applied export's geometry, for each modifier type, a stack of several, a set setting and an animated one. A stand-in
// unit registered for one type key (`modifier:BEVEL`, docs/units/licence-free-live.md step 2) takes over its entities
// with no other change, its inputs parsed with its schema.

// Every modifier Bylonder offers evaluates in the committed module without trapping (the build's check, which it also
// runs with the module's data moved: tools/blender-port/check-modifiers.mjs).
const checked = execFileSync(process.execPath, [fileURLToPath(new URL('../tools/blender-port/check-modifiers.mjs', import.meta.url)), fileURLToPath(new URL('../src/modifiers/modifiers.wasm', import.meta.url))], { encoding: 'utf8' });
assert.deepEqual(checked.split('\n').filter((line) => line.includes('error:')), [], 'no modifier reports an error');

const engine = new NullEngine(), scene = new Scene(engine);
const camera = new FreeCamera('Camera', new Vector3(0, 5, -20), scene);
const STACKS = [['Subdivision', 'SUBSURF', { levels: 2 }], ['Array', 'ARRAY', { count: 3 }], ['Bevel', 'BEVEL', { width: 0.2, segments: 3 }],
  ['Mirror', 'MIRROR', { use_mirror_merge: false }], ['Solidify', 'SOLIDIFY', { thickness: 0.3 }]];
// A stack whose Bevel marks its edges sharp and sets its faces' strength, which Edge Split and Weighted Normal after a
// Subdivision read.
const STACK = [['BEVEL', { width: 0.2, segments: 2, mark_sharp: true, face_strength_mode: 'FSTR_ALL' }], ['EDGE_SPLIT', { use_edge_angle: false, use_edge_sharp: true }],
  ['SUBSURF', { levels: 1 }], ['WEIGHTED_NORMAL', { mode: 'FACE_AREA', use_face_influence: true }]];
// Shaded smooth: the polyfill takes a Mesh without its sharp faces, which Main's evaluation keeps.
const [stacked, ...cubes] = ['Stack', ...STACKS.map(([name]) => name)].map((name, i) => {
  const cube = shadeSmooth(createPrimitive(name, 'mesh.primitive_cube_add', { size: 2 }, scene));
  cube.metadata.wbId = name;
  cube.position.x = i * 4;
  return cube;
});
const animation = createAnimationModel();
const objects = Object.assign([...cubes, stacked, asObject(camera)], { scene });
const world = { scene, objects, animation };
world.sceneSettings = createSceneSettings(world, { cameras: { list: () => [camera], get: () => camera, set: () => {} } });
world.renderSettings = createRenderSettings(world);
world.modifiers = createModifierSystem(world, { notify: (message) => { throw Error(message); } });
// Blender's modifiers evaluate in Main.
sceneMain(world);
registerObjects(animation, objects);
const added = STACKS.map(([, type, values], i) => world.modifiers.add(cubes[i], type, values));
const [stackedBevel] = STACK.map(([type, values]) => world.modifiers.add(stacked, type, values));
// The Solidify thickness, keyed from 0.1 to 0.5 over the scene range.
animation.time.configure({ frameStart: 1, frameEnd: 20 });
const thickness = animation.ref(`modifier:Solidify:${added[4].id}`, 'thickness');
animation.insert([thickness], 1, 0.1);
animation.insert([thickness], 20, 0.5);
animation.seek(1);
await world.modifiers.settled();

// The package as the Live Modifiers zip has it, bylonder-modifiers/ included.
const files = await exportModule(world, { live: true });
const written = writePackage(files), ir = irOf(files);
const controls = Object.entries(ir.properties).map(([path, p]) => ({ path, ...p }));
const thicknessPath = 'objects["Solidify"].modifiers["Solidify"].thickness';
assert.ok(['objects["Subdivision"].modifiers["Subdivision"].levels', 'objects["Array"].modifiers["Array"].relative_offset_displace[0]', thicknessPath]
  .every((path) => controls.some((c) => c.path === path)), 'modifier settings are controls by their Blender paths');
assert.doesNotMatch(files['scene.js'], /bylonderModifiers|base64/, 'no Babylon-side paths and no geometry in the source');
assert.deepEqual(Object.entries(ir.entities).filter(([, e]) => e.implementation === 'modifiers').map(([key, e]) => [key, e.type]).sort(), [
  ...STACKS.map(([name, type]) => [`OB:${name}/modifier/${name}`, `modifier:${type}`]),
  ['OB:Stack/modifier/Bevel', 'modifier:BEVEL'], ['OB:Stack/modifier/EdgeSplit', 'modifier:EDGE_SPLIT'], ['OB:Stack/modifier/Subdivision', 'modifier:SUBSURF'],
  ['OB:Stack/modifier/WeightedNormal', 'modifier:WEIGHTED_NORMAL']].sort(), 'an entity for each modifier');
assert.deepEqual(ir.entities['OB:Stack/modifier/Subdivision'].inputs.mesh, { entity: 'OB:Stack/modifier/EdgeSplit', output: 'mesh' }, 'each modifier reads the one before');

const geometry = (mesh) => ['position', 'normal'].map((kind) => Array.from(mesh.getVerticesData(kind))).concat([Array.from(mesh.getIndices())]);
// Normals within a 16-bit snorm step: the app draws Blender's draw buffers' normals (draw-mesh.cc), the export's
// polyfill its own float ones.
const TOLERANCE = [1e-5, 1 / 32767, 0];
const same = (a, b) => a.length === b.length && a.every((array, i) => array.length === b[i].length && array.every((v, j) => Math.abs(v - b[i][j]) <= TOLERANCE[i] + 1e-6));

// Node has no Web Worker: the evaluator runs the worker's module in this thread, which reads modifiers.wasm.
let wasmReads = 0;
const fs = process.getBuiltinModule('fs/promises'), readFile = fs.readFile;
fs.readFile = (path, ...rest) => (wasmReads += String(path).endsWith('modifiers.wasm'), readFile(path, ...rest));
const blend = await (await import(written.url)).load(new NullEngine());
const built = blend.scene;
blend.playhead.pause();
blend.playhead.seek(1);
built.render();
await blend.settled();
assert.equal(wasmReads, 0, 'no stack runs before a setting changes: the page draws the applied geometry');

// Each stack run with one setting changed, and again at its value at export: the result is the applied geometry.
const DEFAULTS = { Subdivision: ['levels', 2], Array: ['count', 3], Bevel: ['segments', 3], Mirror: ['use_axis[1]', false], Solidify: ['thickness', 0.1] };
for (const cube of cubes) {
  const [setting, value] = DEFAULTS[cube.name], path = `objects["${cube.name}"].modifiers["${cube.name}"].${setting}`;
  const mesh = built.getMeshByName(cube.name);
  blend.set(path, typeof value === 'boolean' ? !value : value + 1);
  await blend.settled();
  assert.ok(!same(geometry(mesh), geometry(cube)), `${cube.name}: another ${setting} draws another result`);
  blend.set(path, value);
  await blend.settled();
  assert.ok(same(geometry(mesh), geometry(cube)), `${cube.name}: the live result is the applied geometry`);
}
assert.equal(wasmReads, 1, 'one module runs every stack');

// Frame 20: the animation group sets the thickness through its channel, the stack runs again, and the result is Bylonder's.
blend.playhead.seek(20);
built.render();
await blend.settled();
animation.seek(20);
await world.modifiers.settled();
assert.equal(blend.get(thicknessPath).toFixed(3), '0.500');
assert.ok(same(geometry(built.getMeshByName('Solidify')), geometry(cubes[4])), 'Solidify at frame 20: the live result is the applied geometry');

// Set by path: Bylonder's own stack at the same setting gives the same geometry.
blend.set(thicknessPath, 0.25);
await blend.settled();
world.modifiers.set(cubes[4], added[4].id, 'thickness', 0.25);
await world.modifiers.settled();
assert.ok(same(geometry(built.getMeshByName('Solidify')), geometry(cubes[4])), 'Solidify set to 0.25 by path: the live result is the applied geometry');
fs.readFile = readFile;

// The stack runs in one kernel call: what Bevel writes reaches the modifiers after it.
blend.set('objects["Stack"].modifiers["Bevel"].segments', 3);
await blend.settled();
world.modifiers.set(stacked, stackedBevel.id, 'segments', 3);
await world.modifiers.settled();
assert.ok(same(geometry(built.getMeshByName('Stack')).slice(0, 2), geometry(stacked).slice(0, 2)), "the stack's result is the app's, the sharp edges and face strengths Bevel writes included");

// A stand-in for Bevel, registered with the package's own registry and schema library: it scales the mesh by 1 + width.
const packaged = (file) => import(new URL(`bylonder/${file}`, written.url).href);
const [{ register }, z, { MeshSchema }, { triangulate }] = await Promise.all(['units.js', 'zod.js', 'ir.js', 'mesh.js'].map(packaged));
const calls = [], scaled = ({ mesh, width }) => ({ ...mesh, vert_positions: mesh.vert_positions.map((v) => v * (1 + width)) });
register('modifier:BEVEL', {
  inputs: z.looseObject({ mesh: MeshSchema, width: z.number(), segments: z.int(), harden_normals: z._default(z.boolean(), false) }),
  run(inputs) {
    calls.push(inputs);
    return { mesh: scaled(inputs) };
  },
});
blend.set('objects["Bevel"].modifiers["Bevel"].width', 0.25);
await blend.settled();
assert.equal(calls.length, 1, 'the stand-in runs once');
const [inputs] = calls;
assert.ok(inputs.width === 0.25 && inputs.segments === 3 && inputs.harden_normals === false && inputs.mesh.vert_positions instanceof Float32Array,
  'its inputs resolved and parsed with its schema, a default filled');
const positions = (name) => Array.from(built.getMeshByName(name).getVerticesData('position')), expected = triangulate(scaled(inputs)).positions;
assert.ok(positions('Bevel').length === expected.length && positions('Bevel').every((v, i) => Math.abs(v - expected[i]) < 1e-5), "the stand-in's mesh is drawn");
// The stack's Bevel is a BEVEL too: the stand-in takes it over, and the rest of the stack runs on the kernel after it.
blend.set('objects["Stack"].modifiers["Bevel"].width', 0.25);
await blend.settled();
assert.equal(calls.length, 2, "the stand-in takes over the stack's Bevel");
assert.ok(positions('Stack').length > calls[1].mesh.corner_verts.length * 3, 'and the rest of the stack runs on its mesh');
blend.dispose();
written.remove();
console.log('Live modifiers: settings by Blender path; Subdivision, Array, Bevel, Mirror and Solidify, a stack of four and an animated Solidify thickness match the applied export; nothing runs until a setting changes; a stand-in unit takes over modifier:BEVEL');
