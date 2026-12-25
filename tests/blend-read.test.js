// Shares a process
// Opening a .blend (File > Open): Blender's reader in the module puts the file's data in Main and the scene sync makes it
// Babylon's (main-sync.js adopt), as a project's code opens it before the world starts (sdk.openBlend). A file Bylonder
// wrote (File > Save As) opens as it was saved, here and in the reference Blender, which renders it too; a file the
// reference Blender made opens with the objects, transforms, data, materials, modifiers, keys and collections Blender
// reads in it (tools/blender-reference/blend-check.py).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NullEngine, Scene, TransformNode, Vector3, PointLight, DirectionalLight, FreeCamera, PBRMaterial, Color3, Quaternion } from '@babylonjs/core';
import { BlenderMain } from '../src/bmesh/bmesh-wasm.js';
import { createBlenderIDs } from '../src/blenkernel/blender-ids.js';
import { createAnimationModel } from '../src/blenkernel/animation/model.js';
import { registerObjects } from '../src/blenkernel/animation/bindings.js';
import { createSceneSettings } from '../src/blenkernel/scene/settings.js';
import { createRenderSettings } from '../src/blenkernel/scene/render.js';
import { createCollections } from '../src/blenkernel/scene/collections.js';
import { createMaterialLibrary } from '../src/blenkernel/material/library.js';
import { createWorlds } from '../src/blenkernel/scene/world.js';
import { createModifierSystem, addModifier } from '../src/modifiers/stack.js';
import { createSelection } from '../src/editors/object/selection.js';
import { createRNA } from '../src/makesrna/rna-bylonder.js';
import { createMainSync } from '../src/blenkernel/main-sync.js';
import { ID_OB } from '../src/blenkernel/main-view.js';
import { buildMesh } from '../src/editors/object/mesh-catalog.js';
import { mesh_serialize } from '../src/blenkernel/mesh/mesh.js';
import { primitive_add } from '../src/editors/mesh/editmesh-add.js';
import { asObject } from '../src/runtime/object-transform.js';
import { objectMesh } from '../src/editors/object/object-mesh.js';
import { createCurveObjects } from '../src/editors/curve/curve-objects.js';
import { referenceBlender } from './blender-reference.js';
import { solidSurface } from '../src/draw/workbench.js';
import { blendData, setContextPointer } from '../src/python/bpy_rna.js';
import { fileWorkspaces } from '../src/editors/screen/file-workspaces.js';
import screens from '../src/editors/screen/screens.json' with { type: 'json' };

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const close = (a, b, tolerance = 1e-4) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < tolerance);

// A world as createWorld makes one, over its own Main: `build` makes the scene as a project's code does, then the
// world's slices and its scene sync start.
async function makeWorld(build) {
  const scene = new Scene(new NullEngine());
  const animation = createAnimationModel(() => {}, { ids: createBlenderIDs(new BlenderMain()) });
  const objects = await build(scene, animation);
  objects.scene = scene;
  const world = { scene, objects, animation };
  let camera = scene.activeCamera;
  world.sceneSettings = createSceneSettings(world, { cameras: { list: () => scene.cameras, get: () => camera, set: (c) => { camera = c; } } });
  world.renderSettings = createRenderSettings(world);
  world.collections = createCollections(world);
  world.materials = createMaterialLibrary(world);
  world.worlds = createWorlds(world);
  world.modifiers = createModifierSystem(world, { notify: (message) => { throw Error(message); } });
  world.curves = createCurveObjects(world);
  registerObjects(animation, objects);
  const selection = createSelection(scene, objects);
  const sync = createMainSync({ rna: createRNA({ world, selection }), ids: animation.ids });
  sync.debug = true;
  return { world, sync, scene };
}
// A project's code opening a .blend into its scene (sdk.openBlend).
const opening = (bytes, report = []) => async (scene, animation) => {
  const sync = createMainSync({ rna: createRNA({ world: { scene, objects: [] } }), ids: animation.ids });
  const { nodes, warnings } = sync.readBlend(bytes, scene);
  report.push(...warnings);
  sync.dispose();
  return nodes;
};
// A file's own workspaces as Load UI shows them, each area with the settings of its space: Blender's 2D Animation
// template as screens.json has it. Main keeps nothing of them.
{
  const file = new BlenderMain(), bytes = new Uint8Array(readFileSync(join(root, 'examples/2d-animation/startup.blend')));
  file.readBlend(bytes);
  const { active, workspaces } = fileWorkspaces(file, bytes);
  assert(workspaces.some(({ name }) => name === active));
  assert.deepEqual(workspaces, screens['2D_Animation']);
  assert.deepEqual([blendData().workspaces.length, blendData().libraries.length], [0, 0]);
}
const rna = (world) => createRNA({ world });
const object = (world, name) => rna(world).pointer('Object', world.objects.find((n) => n.name === name));

// Round trip: Bylonder's scene saved and opened again, with a material, modifiers, a parent, keys, a sun and a collection.
const saved = await makeWorld(async (scene) => {
  const mesh = mesh_serialize(primitive_add('mesh.primitive_cube_add'));
  const pivot = new TransformNode('Pivot', scene);
  pivot.metadata = { wbId: 'pivot' };
  pivot.position = new Vector3(0, 1, 0);
  const cube = buildMesh(scene, 'Cube', { mesh });
  cube.metadata = { wbId: 'cube', wbCreation: { mesh } };
  cube.parent = pivot;
  cube.position = new Vector3(1, 2, 3);
  cube.rotation = new Vector3(0.1, 0.2, 0.3);
  cube.material = Object.assign(new PBRMaterial('Red', scene), { albedoColor: new Color3(0.8, 0.1, 0.1), metallic: 0.3, roughness: 0.6 });
  addModifier(cube, 'SUBSURF', { levels: 2 });
  const row = buildMesh(scene, 'Row', { mesh });
  row.metadata = { wbId: 'row', wbCreation: { mesh } };
  row.position = new Vector3(-4, 0, 0);
  addModifier(row, 'ARRAY', { count: 3, 'relative_offset_displace[0]': 1.5 });
  const light = asObject(new PointLight('Light', new Vector3(4, 6, 1), scene));
  light.metadata = { wbId: 'light' };
  const sun = asObject(new DirectionalLight('Sun', new Vector3(-1, -2, 1), scene));
  sun.metadata = { wbId: 'sun' };
  const camera = asObject(new FreeCamera('Camera', new Vector3(7, 5, -7), scene));
  camera.metadata = { wbId: 'camera' };
  camera.setTarget(new Vector3(2, 3, 3));
  scene.activeCamera = camera;
  return [pivot, cube, row, light, sun, camera];
});
{
  const { animation, objects, collections } = saved.world, x = [animation.ref('object:cube', 'position.x')];
  animation.insert(x, 1);
  objects.find((n) => n.name === 'Cube').position.x = 3;
  animation.insert(x, 20);
  collections.create({ name: 'Props', objects: ['cube'], move: true });
}
const NAMES = ['Camera', 'Cube', 'Light', 'Pivot', 'Row', 'Sun'];
const placed = ({ world }) => NAMES.map((name) => { const ob = object(world, name); return [...ob.location, ...ob.rotation_euler, ...ob.scale]; });
const bytes = saved.sync.writeBlend('/round.blend'), places = placed(saved);
saved.sync.dispose();
const warnings = [];
const opened = await makeWorld(opening(bytes, warnings));
assert.deepEqual(warnings, [], 'a file Bylonder wrote opens whole');
assert.deepEqual(opened.world.objects.map((n) => n.name).sort(), NAMES);
placed(opened).forEach((place, i) => assert(close(place, places[i]), `${NAMES[i]} opens where it was saved: ${place}, ${places[i]}`));
{
  setContextPointer(opened.sync.blender.C);
  const { objects, collections } = blendData(), cube = objects.get('Cube'), [array] = objects.get('Row').modifiers;
  assert.deepEqual([cube.parent.name, cube.rotation_mode], ['Pivot', 'YXZ']);
  assert.deepEqual([array.type, array.count, ...array.relative_offset_displace], ['ARRAY', 3, 1.5, 0, 0], "Blender's Array");
  assert.deepEqual([...collections.get('Props').objects].map((ob) => ob.name), ['Cube']);
  assert.equal(objects.get('Sun').data.type, 'SUN');
  assert(Math.abs(objects.get('Light').data.energy - 4 * Math.PI) < 1e-3, "Babylon's intensity 1 as Blender's glTF importer reads it (Unitless: 4 pi W)");
  const keys = opened.world.animation.serialize().action.tracks.find((t) => t.path === 'position.x').keys;
  assert.deepEqual(keys.map((k) => [k.frame, k.value]), [[1, 1], [20, 3]]);
}
const cube = opened.world.objects.find((n) => n.name === 'Cube');
assert.equal(objectMesh(cube).faces_num, 6, 'the geometry is Babylon\'s');
assert.deepEqual(opened.world.modifiers.stack(cube).map((m) => [m.type, m.values.levels]), [['SUBSURF', 2]]);
assert(close(cube.material.albedoColor.asArray(), [0.8, 0.1, 0.1]) && Math.abs(cube.material.metallic - 0.3) < 1e-5, 'the material opens with its values');
assert.equal(opened.scene.activeCamera?.name, 'Camera');
opened.sync.flush();
assert.deepEqual(opened.sync.check(), [], 'Babylon and Main agree after opening');

// The round trip's file as Blender reads it, and rendered with Cycles, small and with few samples.
function checkInBlender(file, run) {
  writeFileSync(file, bytes);
  const out = run([file, '--python', join(root, 'tools/blender-reference/blend-check.py'), '--', `${file}.png`, 'CYCLES', '4', '5']);
  const line = (name) => {
    const found = out.split('\n').find((l) => l.startsWith(`${name} `));
    assert(found, `Blender read the file:\n${out.slice(-2000)}`);
    return JSON.parse(found.slice(name.length));
  };
  const read = line('BLEND-CHECK'), ob = read.objects;
  assert.deepEqual(Object.keys(ob).sort(), NAMES);
  assert.deepEqual(ob.Row.modifiers.map((m) => [m.type, m.count, m.relative_offset_displace]), [['ARRAY', 3, [1.5, 0, 0]]], "Blender's Array");
  // At frame 1, where Blender evaluates the location F-Curve to x = 1.
  assert(close(ob.Cube.location, [1, 3, 2]) && ob.Cube.parent === 'Pivot', `Cube in Blender's axes: ${JSON.stringify(ob.Cube)}`);
  assert.equal(ob.Cube.rotation_mode, 'YXZ');
  assert(close(ob.Cube.rotation, [-0.1, -0.3, -0.2]));
  assert.deepEqual([ob.Cube.data.verts, ob.Cube.data.faces], [8, 6], 'the geometry, filled as Main was written');
  assert.deepEqual(ob.Cube.modifiers.map((m) => [m.type, m.levels]), [['SUBSURF', 2]]);
  assert.deepEqual(ob.Cube.materials, ['Red']);
  assert.equal(ob.Cube.bylonder_id, 'cube');
  const principled = read.materials.Red.tree.nodes['Principled BSDF'];
  assert(close(principled.inputs['Base Color'], [0.8, 0.1, 0.1, 1]) && Math.abs(principled.inputs.Metallic - 0.3) < 1e-5, JSON.stringify(principled));
  assert.deepEqual([ob.Light.data.light, ob.Sun.data.light, ob.Camera.data.camera], ['POINT', 'SUN', 'PERSP']);
  assert(Math.abs(ob.Light.data.energy - 4 * Math.PI) < 1e-3);
  assert.deepEqual(read.collections.Props, ['Cube']);
  // The camera looks at the cube: the middle of the render is not the world's color, which fills the corners.
  const render = line('BLEND-RENDER');
  assert(render.middle.some((v, i) => Math.abs(v - render.corners[i]) > 0.05), `the render shows the scene: ${JSON.stringify(render)}`);
  const keys = ob.Cube.animation?.fcurves.find((f) => f.path === 'location' && f.index === 0)?.keys;
  assert(keys && close(keys.flat(), [1, 1, 20, 3]), `location keys: ${JSON.stringify(ob.Cube.animation)}`);
  assert.equal(read.world?.tree.nodes.Background.type, 'ShaderNodeBackground');
  assert.equal(read.scene.camera, 'Camera');
}

// A file opened over a Main that held a keyed object (an example run after another): the read freed it, so no id or
// track stands for it any more (issue #130).
{
  const animation = createAnimationModel(() => {}, { ids: createBlenderIDs(new BlenderMain()) }), { ids } = animation;
  animation.load({ version: 3, action: { name: 'Action', tracks: [{ id: 'object:old', path: 'position.x', keys: [{ frame: 1, value: 2 }] }] } });
  assert.equal(animation.action.tracks.length, 1, 'the object is keyed before the file opens');
  await opening(bytes)(new Scene(new NullEngine()), animation);
  const held = new Set(ids.blender.ids(ID_OB));
  assert.equal(ids.find('object:old'), null, 'the freed object has no id');
  assert(ids.entries().every(({ ob }) => held.has(ob)), 'every id is an object Main holds');
  assert.deepEqual(animation.action.tracks, [], 'no track reads the freed object\'s F-Curves');
}

// The reference Blender opens the file Bylonder wrote, and makes one that Bylonder opens.
const reference = referenceBlender();
if (!reference) console.log('.blend: a file Bylonder wrote opens again (no reference Blender to read it or to make a user\'s file)');
else {
  const dir = mkdtempSync(join(tmpdir(), 'blend-read-'));
  try {
    const run = (args) => execFileSync(reference, ['-b', '--factory-startup', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
    checkInBlender(join(dir, 'round.blend'), run);
    const file = join(dir, 'user.blend');
    run(['--python', join(root, 'tools/blender-reference/user-file.py'), '--', file]);
    const line = run([file, '--python', join(root, 'tools/blender-reference/blend-check.py')]).split('\n').find((l) => l.startsWith('BLEND-CHECK '));
    const expected = JSON.parse(line.slice('BLEND-CHECK '.length));
    const report = [];
    const user = await makeWorld(opening(readFileSync(file), report));
    assert.deepEqual(user.world.objects.map((n) => n.name).sort(), Object.keys(expected.objects).sort());
    user.sync.flush();
    for (const [name, ob] of Object.entries(expected.objects)) {
      const node = user.world.objects.find((n) => n.name === name), r = rna(user.world).pointer('Object', node);
      // Where it draws and lights from: Main's evaluated matrix (a light's transformed position).
      const world = node.computeTransformedInformation ? (node.computeTransformedInformation(), node.transformedPosition) : node.computeWorldMatrix(true).getTranslation();
      assert(close([world.x, world.z, world.y], ob.world), `${name} opens where Blender has it: ${world} in Babylon's axes, ${ob.world} in Blender's`);
      // Blender's own values, a Ctrl P child's too (its parent inverse stays Main's).
      assert(close([...r.location], ob.location) && close([...r.scale], ob.scale), `${name}'s location and scale: ${[...r.location]}, ${ob.location}`);
      // Blender's rotation mode and values, and the orientation they give.
      if (!ob.parent && ob.type !== 'CAMERA' && ob.type !== 'LIGHT') {
        assert.equal(r.rotation_mode, ob.rotation_mode, `${name}'s rotation mode`);
        assert(close([...(ob.rotation_mode === 'QUATERNION' ? r.rotation_quaternion : r.rotation_euler)], ob.rotation), `${name}'s rotation: ${[...r.rotation_euler]}`);
        const turned = Quaternion.FromRotationMatrix(node.computeWorldMatrix(true).getRotationMatrix());
        const [w, x, y, z] = ob.world_rotation, same = Math.abs(turned.w * w - turned.x * x - turned.z * y - turned.y * z);
        assert(same > 1 - 1e-4, `${name} turns as in Blender: ${turned}, ${ob.world_rotation}`);
      }
      // The same rotation in Bylonder's rotation order.
      const matrix = (n) => n.computeWorldMatrix(true).getRotationMatrix().asArray();
      assert(node.computeWorldMatrix(true) && matrix(node).every(Number.isFinite));
      if (ob.data?.type === 'Mesh') assert.equal(objectMesh(node).faces_num, ob.data.faces, `${name}'s faces`);
      if (ob.type === 'MESH') assert.deepEqual(user.world.modifiers.stack(node).map((m) => m.type), ob.modifiers.map((m) => m.type), `${name}'s modifiers`);
      if (ob.type === 'FONT') {
        assert.equal(node.metadata.wbCreation.curve.text?.body, ob.data.body, `${name}'s text`);
        // in the file's own font (packed in it), not Blender's built-in one
        assert.equal(node.metadata.wbCreation.curve.text?.fonts[0], ob.data.font, `${name}'s font`);
      }
      if (ob.type === 'LIGHT') assert(Math.abs(r.data.energy - ob.data.energy) < 1e-3, `${name}'s energy ${r.data.energy}`);
    }
    const red = user.world.objects.find((n) => n.name === 'Cube').material;
    assert(close(red.albedoColor.asArray(), [0.8, 0.05, 0.05]) && Math.abs(red.roughness - 0.3) < 1e-5, 'the Principled BSDF inputs');
    const solid = solidSurface(red, { color: [], roughness: 0, metallic: 0 });
    assert(close(solid.color, [0.1, 0.6, 0.2]) && close([solid.roughness, solid.metallic], [0.5, 0.5]), `Solid shading draws its Viewport Display: ${JSON.stringify(solid)}`);
    const { color, strength } = user.world.worlds.active().background;
    assert(close(color, [0.2, 0.3, 0.6]) && Math.abs(strength - 0.35) < 1e-6, `the world's Background color and strength: ${color}, ${strength}`);
    assert.deepEqual(user.world.collections.state.collections.map((c) => c.name).sort(), Object.keys(expected.collections).sort());
    assert.equal(user.scene.activeCamera?.name, expected.scene.camera);
    const keys = user.world.animation.serialize().action.tracks.find((t) => t.id === 'object:Cube' && t.path === 'position.y');
    assert.deepEqual(keys?.keys.map((k) => [k.frame, k.value]), [[1, 0], [40, 2]], 'the location keys, in Babylon\'s axes');
    user.sync.flush();
    assert.deepEqual(user.sync.check(), [], 'Babylon and Main agree after opening');
    // Saved again, it reads back with the same values and places (a Ctrl P child keeps its parent inverse).
    const again = join(dir, 'again.blend');
    writeFileSync(again, user.sync.blender.writeBlend('/again.blend'));
    const line2 = run([again, '--python', join(root, 'tools/blender-reference/blend-check.py')]).split('\n').find((l) => l.startsWith('BLEND-CHECK '));
    const reread = JSON.parse(line2.slice('BLEND-CHECK '.length)).objects;
    for (const [name, ob] of Object.entries(expected.objects)) {
      assert(close(reread[name].location, ob.location) && close(reread[name].world, ob.world), `${name} saved again: ${JSON.stringify([reread[name].location, reread[name].world])}`);
    }
    console.log(`.blend: a file Bylonder wrote opens again; a user's file from Blender 5.2 opens with ${user.world.objects.length} objects` +
      (report.length ? `; reported: ${report.join('; ')}` : ''));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
