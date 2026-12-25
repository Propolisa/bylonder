// The scene sync (blenkernel/main-sync.js) and the view (main-view.js): Main owns the scene, Babylon draws it; what
// Bylonder's editors write on Babylon's objects reaches Main, what Blender's code changes and Blender's undo restores
// is drawn, through edits from both sides, undone and redone.
import assert from 'node:assert/strict';
import { NullEngine, Scene, MeshBuilder, TransformNode, Vector3, Quaternion, PointLight, SpotLight, FreeCamera, PBRMaterial, Color3 } from '@babylonjs/core';
import { createAnimationModel } from '../src/blenkernel/animation/model.js';
import { createSceneSettings } from '../src/blenkernel/scene/settings.js';
import { createRenderSettings } from '../src/blenkernel/scene/render.js';
import { createCollections } from '../src/blenkernel/scene/collections.js';
import { createMaterialLibrary } from '../src/blenkernel/material/library.js';
import { createWorlds } from '../src/blenkernel/scene/world.js';
import { createModifierSystem, addModifier } from '../src/modifiers/stack.js';
import { createSelection } from '../src/editors/object/selection.js';
import { createRNA } from '../src/makesrna/rna-bylonder.js';
import { createMainSync } from '../src/blenkernel/main-sync.js';
import { buildMesh } from '../src/editors/object/mesh-catalog.js';
import { mesh_serialize } from '../src/blenkernel/mesh/mesh.js';
import { primitive_add } from '../src/editors/mesh/editmesh-add.js';
import { OPERATOR_FINISHED } from '../src/bmesh/bmesh-wasm.js';
import { dnaGet, dnaSet } from '../src/makesrna/dna-struct.js';
import { nodeId, hidden } from '../src/editors/object/identity.js';
import { asObject } from '../src/runtime/object-transform.js';
import { createHistory } from '../src/editors/undo/storage.js';
import '../src/editors/interface/region-draw.js';
import { OutlinerArea } from '../src/editors/space_outliner/outliner-area.js';
import { shaderNodeClasses } from '../src/nodes/blender/shader-nodes.js';
import { createTextures } from '../src/blenkernel/texture/textures.js';
import { idStruct } from '../src/python/bpy_rna.js';

const scene = new Scene(new NullEngine());
const objects = [];
objects.scene = scene;
const animation = createAnimationModel();
const world = { scene, objects, animation };
world.sceneSettings = createSceneSettings(world);
world.renderSettings = createRenderSettings(world);
world.collections = createCollections(world);
world.materials = createMaterialLibrary(world);
world.worlds = createWorlds(world);
world.textures = createTextures(world);
world.modifiers = createModifierSystem(world, { notify: (message) => { throw Error(message); } });
const selection = createSelection(scene, objects);
const rna = createRNA({ world, selection });
const sync = createMainSync({ rna, ids: animation.ids });
sync.debug = true;

const cubeMesh = mesh_serialize(primitive_add('mesh.primitive_cube_add'));
const box = (name, position) => {
  const node = buildMesh(scene, name, { mesh: cubeMesh });
  node.metadata = { wbId: name.toLowerCase(), wbCreation: { mesh: cubeMesh } };
  node.position = new Vector3(...position);
  objects.push(node);
  return node;
};
const cube = box('Cube', [1, 2, 3]), other = box('Other', [-2, 0, 1]);
const empty = new TransformNode('Empty', scene);
empty.metadata = { wbId: 'empty' };
objects.push(empty);
const lamp = new PointLight('Lamp', new Vector3(4, 5, 6), scene);
lamp.metadata = { wbId: 'lamp' };
asObject(lamp);
objects.push(lamp);
const spot = new SpotLight('Spot', new Vector3(0, 3, 0), new Vector3(0, -1, 0), Math.PI / 3, 2, scene);
spot.metadata = { wbId: 'spot' };
asObject(spot);
objects.push(spot);
const camera = new FreeCamera('Camera', new Vector3(7, 3, -7), scene);
camera.metadata = { wbId: 'camera' };
asObject(camera);
objects.push(camera);
const material = new PBRMaterial('Red', scene);
Object.assign(material, { albedoColor: new Color3(0.8, 0.1, 0.1), metallic: 0.2, roughness: 0.4 });
material.metadata = { wbId: 'red' };
cube.material = material;
world.materials.sync();

const { blender } = sync;
const ob = (node) => sync.objectOf(node);
const location = (node) => dnaGet('Object', ob(node), 'location');
const close = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-5);

// Babylon to Main: everything goes in on the first flush, and a write reaches Main by its hook at the end of the task.
sync.flush();
assert.deepEqual(sync.check(), []);
assert.deepEqual(location(cube), [1, 3, 2], "Blender's axes: Babylon's (x, y, z) is Blender's (x, z, y)");
cube.position.x = 5;
await null;
assert.equal(location(cube)[0], 5, 'a write to a Babylon vector reaches Main at the end of the task');
lamp.intensity = 2;
await null;
assert(close([dnaGet('PointLight', blender.data(ob(lamp)), 'energy')], [8 * Math.PI]), "a Babylon light's intensity is Blender's watts as the glTF exporter converts them (W / 4π)");
assert.equal(blender.materials(ob(cube))[0], sync.materialOf(material), "the cube's slot holds its material in Main");
// A material Babylon made goes into Main once, as a Principled BSDF node tree; from then on it is Main's, edited as
// Blender's Properties editor edits it, and the view derives the Babylon material.
const tree = blender.nodeTree(sync.materialOf(material));
assert.deepEqual(tree.nodes.map((node) => node.idname), ['ShaderNodeOutputMaterial', 'ShaderNodeBsdfPrincipled']);
assert.deepEqual(tree.links, [['Principled BSDF', 'BSDF', 'Material Output', 'Surface']]);
const principled = tree.nodes[1].inputs;
assert(close(principled['Base Color'], [0.8, 0.1, 0.1, 1]) && Math.abs(principled.Metallic - 0.2) < 1e-6 && Math.abs(principled.Roughness - 0.4) < 1e-6);
const inputs = idStruct(sync.materialOf(material)).node_tree.nodes.get('Principled BSDF').inputs;
inputs.get('Base Color').default_value = [0.8, 0.5, 0.1, 1];
inputs.get('Roughness').default_value = 0.9;
sync.view();
assert(close(material.albedoColor.asArray(), [0.8, 0.5, 0.1]) && Math.abs(material.roughness - 0.9) < 1e-6, "Main's Base Color and Roughness drawn");
sync.flush();
assert.deepEqual(blender.nodeTree(sync.materialOf(material)).nodes.map((node) => node.name), ['Material Output', 'Principled BSDF'], 'the tree is not built again');
assert.deepEqual(blender.nodeTree(blender.world).nodes.map((node) => node.idname), ['ShaderNodeOutputWorld', 'ShaderNodeBackground'], "the scene's world is a Background");
assert.deepEqual(sync.check(), []);

// What only Babylon has is kept as custom properties where a round trip needs it.
assert.equal(blender.property(ob(cube), 'bylonder_id'), 'cube');
assert.equal(blender.property(sync.materialOf(material), 'bylonder_material'), 'pbr');

// Main owns the geometry of Bylonder's Mesh data.
assert.equal(blender.mesh(ob(cube)).verts_num, 8, "Main's Mesh holds the cube");

// Blender to Babylon: an operator's changes come back through the same mapping.
selection.replace([cube]);
const { status } = sync.run(() => blender.run('object.location_clear'), { meshes: [cube] });
assert.equal(status, OPERATOR_FINISHED);
assert.deepEqual(cube.position.asArray(), [0, 0, 0]);
selection.replace([cube, other]);
cube.scaling = new Vector3(2, 1, 1);
sync.run(() => blender.run('object.transform_apply', { location: false, rotation: false, scale: true }), { meshes: [cube, other] });
assert.deepEqual(cube.scaling.asArray(), [1, 1, 1]);
assert.equal(JSON.parse(JSON.stringify(cube.metadata.wbCreation.mesh)).vert_positions.some((v) => Math.abs(v) === 2), true, 'the applied scale is in the geometry');
assert.deepEqual(sync.check(), []);

// A sequence of edits from both sides, each an undo step, then undone and redone: after every one the models are equal
// (sync.debug checks after each flush and run, check() once more here).
const ID_GR = 0x5247;
const history = createHistory(objects, () => world.modifiers.refresh(), { main: sync, capture: () => world.collections.capture() ?? null, restore: (state) => world.collections.apply(state ?? undefined) });
// Blender's code changing Main as its operators and buttons do: by its API, and DNA without a recalc tag.
const blenderSide = (fn) => sync.run(fn);
const steps = [
  ['move and rotate', () => { cube.position.set(1, 1, 1); other.rotation.y = 0.5; }],
  ['quaternion rotation', () => { other.rotationQuaternion = Quaternion.FromEulerAngles(0.1, 0.2, 0.3); }],
  ['parent', () => { other.parent = cube; }],
  ['rename to a taken name', () => { empty.name = 'Cube'; }],
  ['hide in renders and viewport', () => { cube.metadata = { ...cube.metadata, wbHideRender: true }; empty.setEnabled(false); }],
  ['light and camera values', () => { spot.diffuse.set(0.2, 0.4, 0.6); spot.angle = 0.8; camera.fov = 0.6; camera.maxZ = 500; }],
  ['Blender: world color', () => blenderSide(() => { idStruct(blender.world).node_tree.nodes.get('Background').inputs.get('Color').default_value = [0.1, 0.2, 0.3, 1]; }),
    () => assert.deepEqual(world.worlds.active().background.color.map((v) => Math.round(v * 1e4) / 1e4), [0.1, 0.2, 0.3], "Main's Background drawn")],
  ['Blender: base color', () => blenderSide(() => { idStruct(sync.materialOf(material)).node_tree.nodes.get('Principled BSDF').inputs.get('Base Color').default_value = [0.2, 0.3, 0.4, 1]; })],
  ['new collection', () => { world.collections.create({ name: 'Props', objects: [nodeId(lamp)], move: true }); }],
  ['exclude a collection', () => { world.collections.setLayer(world.collections.state.collections.at(-1).id, { exclude: true }); }],
  ['a modifier', () => { addModifier(other, 'SUBSURF', { levels: 2 }); world.modifiers.refresh(); sync.changed(); }],
  ['Blender: clear rotation', () => { selection.replace([other]); blenderSide(() => blender.run('object.rotation_clear')); }],
  // As Blender's code changes them: a rename, and flags through RNA, whose updates tag what the view reads.
  ['Blender: rename, flags and a collection flag', () => blenderSide(() => {
    blender.rename(ob(lamp), 'Lamp Renamed');
    idStruct(ob(spot)).hide_select = true;
    idStruct(blender.ids(ID_GR).find((c) => blender.name(c) === 'Props')).hide_render = true;
  })],
  ['Blender: select by base', () => blenderSide(() => { blender.setBase(ob(camera), { select: true, active: true }); blender.setBase(ob(other), { select: false }); }),
    () => assert.deepEqual(selection.nodes.map((node) => node.name), ['Camera'], "the base's selection comes back")],
  ['Blender: delete an object', () => blenderSide(() => blender.remove(ob(empty)))],
  ['Blender: apply scale with geometry', () => { cube.scaling.set(1, 3, 1); selection.replace([cube]); sync.run(() => blender.run('object.transform_apply', { location: false, rotation: false, scale: true }), { meshes: [cube] }); }],
  ['add an object', () => { box('Added', [0, 0, -4]); }],
  ['scene time', () => animation.time.configure({ frameCurrent: 42, frameEnd: 120, autoKey: true })],
  ['Blender: the frame and range', () => blenderSide(() => { Object.assign(idStruct(blender.scene), { frame_current: 7, frame_start: 3 }); }),
    () => assert.deepEqual([animation.time.frame, animation.time.state.frameStart], [7, 3], "Blender's frame and range come back")],
];
// What each step leaves, as the scene shows it: undo and redo must show the same.
const round = (values) => values.map((v) => Math.round(v * 1e4) / 1e4);
const shown = () => JSON.stringify({
  objects: objects.filter((node) => !node.metadata?.wbDeleted).map((node) => [node.name, node.parent?.name ?? null, round(node.position.asArray()),
    round((node.rotationQuaternion ?? node.rotation).asArray()), round(node.scaling.asArray()), !hidden(node), !!node.metadata?.wbHideRender,
    node.getTotalVertices?.() ?? 0, round([node.getVerticesData?.("position")?.reduce((sum, v) => sum + Math.abs(v), 0) ?? 0])]),
  selected: selection.nodes.map((node) => node.name),
  spot: [round(spot.diffuse.asArray()), round([spot.angle, camera.fov, camera.maxZ])],
  world: round(world.worlds.active().background.color),
  material: round([...material.albedoColor.asArray(), material.roughness]),
  collections: world.collections.state.collections.map((c) => [c.name, c.objects, !!c.hideRender]),
  time: [animation.time.frame, animation.time.state.frameStart, animation.time.state.frameEnd],
});
const states = [shown()];
for (const [name, edit, expect] of steps) {
  edit();
  sync.flush();
  assert.deepEqual(sync.check(), [], `after ${name}`);
  expect?.();
  history.commit();
  states.push(shown());
}
assert.equal(lamp.name, 'Lamp Renamed', "Blender's rename comes back");
assert.equal(spot.metadata.wbLocked, true, "Blender's hide_select comes back");
assert(world.collections.state.collections.at(-1).hideRender, "a collection's flag comes back");
assert(empty.metadata.wbDeleted, 'an object Blender deleted is deleted');
assert.deepEqual(other.rotationQuaternion.asArray().map(Math.abs), [0, 0, 0, 1], 'rotation_clear comes back');
assert.equal(dnaGet('Object', ob(other), 'rotation_mode'), 'QUATERNION');

// The Outliner's operators run on the same Main: a click selects, X deletes, and both come back.
{
  const area = new OutlinerArea(blender);
  area.resize(340, 600);
  sync.flush();
  const rowOf = (name) => { const row = area.draw().draw.find((c) => c.op === 'text' && c.text === name); return [row.at[0] + 5, row.at[1] + 4]; };
  area.run('outliner.item_activate', { deselect_all: true }, { type: 'LEFTMOUSE', value: 'CLICK', region: rowOf('Added'), modifier: 0 });
  sync.view();
  assert.deepEqual(selection.nodes.map((node) => node.name), ['Added'], 'an Outliner click selects');
  sync.flush();
  const event = (type, value, region) => ({ type, value, region, modifier: 0 });
  area.run('outliner.item_drag_drop', {}, event('LEFTMOUSE', 'CLICK_DRAG', rowOf('Added')));
  area.dragUpdate(event('MOUSEMOVE', 'NOTHING', rowOf('Scene Collection')));
  area.drop(event('LEFTMOUSE', 'RELEASE', rowOf('Scene Collection')));
  sync.view();
  assert(world.collections.state.scene.objects.includes('added'), 'dropping on the Scene Collection moves it there');
  sync.flush();
  // The Outliner redraws when the collections change, which writing back does.
  const unsubscribe = world.collections.subscribe(() => area.draw());
  area.run('outliner.delete', {});
  sync.view();
  assert(objects.find((node) => node.name === 'Added').metadata.wbDeleted, 'the Outliner deletes');
  assert.deepEqual(sync.check(), []);
  unsubscribe();
  area.cancel();
}

// The mesh an exporter writes: Blender's modifiers applied, from Main's stack.
assert.equal(sync.evaluatedMesh(other).faces_num, 6 * 16, 'Subdivision Surface at level 2');

// Writing back does not echo: the flush after it writes nothing more into Main.
const writes = sync.writes;
sync.flush();
assert.equal(sync.writes, writes, 'no echo into Main');

// Blender's undo: each step loads Main's state of that step and the view draws it (what the Outliner did after the
// last step was not one, and is undone with it).
for (let i = 0; i < steps.length; i++) {
  history.undo();
  sync.flush();
  assert.deepEqual(sync.check(), [], `after undoing ${steps.at(-1 - i)[0]}`);
  assert.equal(shown(), states.at(-2 - i), `undoing ${steps.at(-1 - i)[0]} shows the step before`);
}
for (const [i, [name]] of steps.entries()) {
  history.redo();
  sync.flush();
  assert.deepEqual(sync.check(), [], `after redoing ${name}`);
  assert.equal(shown(), states[i + 1], `redoing ${name} shows its step`);
}

// docs/lava-material.md: a node material's Blender nodes are its node tree in Main, with their values and links; a
// Displace modifier's texture is Main's Tex.
const lava = box('Lava', [0, 6, 0]);
const lavaMaterial = world.materials.newMaterial(lava, 0, 'node');
const noise = new shaderNodeClasses.ShaderNodeTexNoise();
noise.values.W = 1.3;
lavaMaterial.attachedBlocks.push(noise);
noise.getOutputByName('Fac').connectTo(lavaMaterial.attachedBlocks.find((b) => b.getClassName() === 'ShaderNodeBsdfPrincipled').getInputByName('Emission Strength'));
const clouds = world.textures.create();
world.textures.set(clouds, 'type', 'CLOUDS');
const displace = world.modifiers.add(lava, 'DISPLACE');
world.modifiers.set(lava, displace.id, 'texture', clouds.id);
sync.flush();
const lavaTree = blender.nodeTree(sync.materialOf(lavaMaterial));
assert.deepEqual(lavaTree.nodes.map((node) => node.idname).sort(), ['ShaderNodeBsdfPrincipled', 'ShaderNodeOutputMaterial', 'ShaderNodeTexNoise']);
assert.deepEqual(lavaTree.links.sort(), [['Noise Texture', 'Fac', 'Principled BSDF', 'Emission Strength'], ['Principled BSDF', 'BSDF', 'Material Output', 'Surface']]);
assert(Math.abs(lavaTree.nodes.find((node) => node.idname === 'ShaderNodeTexNoise').inputs.W - 1.3) < 1e-6);
assert.deepEqual(sync.check(), []);
// A texture is Main's Tex: an edit is the Tex's, Blender's undo restores it, and what Blender's code writes into it is
// the texture's.
const tex = clouds.tex, named = () => world.textures.all().find((entry) => entry.name === clouds.name);
assert.equal(dnaGet('Texture', tex, 'type'), 'CLOUDS');
world.textures.set(clouds, 'noise_depth', 5);
history.commit();
world.textures.set(clouds, 'noise_depth', 1);
assert.equal(dnaGet('CloudsTexture', tex, 'noise_depth'), 1, "an edit is the Tex's");
history.commit();
history.undo();
assert.equal(named().values.noise_depth, 5, "Blender's undo restores it");
dnaSet('CloudsTexture', named().tex, 'noise_depth', 3);
assert.equal(named().values.noise_depth, 3);
assert.deepEqual(sync.check(), []);

// Modifiers are Main's: Blender's Add Modifier and the page's add edit one stack, Blender's reorder is the page's, and
// an Armature keeps its target.
const stackOf = (node) => world.modifiers.stack(node).map((m) => m.type);
selection.replace([cube]);
sync.run(() => blender.run('object.modifier_add', { type: 'SUBSURF' }));
assert.deepEqual(stackOf(cube), ['SUBSURF'], "Blender's Add Modifier is the page's stack");
world.modifiers.add(cube, 'BEVEL');
assert.deepEqual(blender.modifiers(ob(cube)).map((m) => m.name), ['Subdivision', 'Bevel'], "the page's add is Main's");
sync.run(() => blender.run('object.modifier_move_down', { modifier: blender.modifiers(ob(cube))[0].name }));
assert.deepEqual(stackOf(cube), ['BEVEL', 'SUBSURF'], "Blender's reorder reaches the page");
sync.run(() => blender.run('object.armature_add'));
const rig = objects.find((node) => node.name === 'Armature');
// RNA's poll keeps an Armature's target an armature, as Blender's does.
assert.equal(world.modifiers.add(other, 'ARMATURE', { object: nodeId(cube) }).values.object, null, "an Armature's target is an armature");
const deform = world.modifiers.add(other, 'ARMATURE', { object: nodeId(rig) });
selection.replace([cube]);
sync.run(() => blender.run('object.location_clear'));
assert.equal(world.modifiers.stack(other).find((m) => m.id === deform.id).values.object, nodeId(rig), 'a scene modifier keeps its target');
assert.deepEqual(sync.check(), []);

// What Blender's code made or changed whole, undone: a material goes from both sides, a curve converted to a mesh is a
// mesh in Babylon and a curve again, and an object in no collection is in none here.
history.commit();
const names = () => world.materials.all().map(({ name }) => name).sort(), held = names();
const operate = (idname, props) => { sync.run(() => blender.run(idname, props)); history.commit(); };
operate('object.material_slot_add');
operate('material.new');
assert.equal(names().length, held.length + 1);
history.undo();
assert.deepEqual(names(), held, 'the undone material is gone');
const slotted = world.materials.newMaterial(cube);
assert.deepEqual(blender.materials(ob(cube)).at(0), sync.materialOf(slotted), "New Material is in the object's slot");
history.commit();
history.undo();
operate('curve.primitive_bezier_curve_add');
const typeOf = () => sync.entryOf(selection.active).type;
operate('object.convert', { target: 'MESH' });
assert.equal(typeOf(), 'MESH');
history.undo();
assert.equal(typeOf(), 'CURVE');
const loose = nodeId(selection.active);
operate('collection.objects_remove_all');
assert.deepEqual(world.collections.memberships(loose), []);
history.undo();
assert.deepEqual(sync.check(), []);
selection.replace([cube]);

// A material project code gives a mesh, which no hook marks, reaches Main by the next view instead of being undone by it.
const given = new PBRMaterial('Given', scene);
cube.material = given;
sync.run(() => blender.run('transform.translate', { value: [1, 0, 0] }));
assert.equal(cube.material, given);
assert.equal(blender.materials(ob(cube))[0], sync.materialOf(given));

// Runs in a row of an operator whose undo is grouped (OPTYPE_UNDO_GROUPED) are one step, and the steps before it stay.
history.commit();
const placed = cube.position.x;
for (const x of [1, 2]) { sync.run(() => blender.run('transform.translate', { value: [x, 0, 0] })); history.commit('Edit', 'transform.translate'); }
history.undo();
assert.equal(cube.position.x, placed, 'one undo takes back both runs');
history.redo();
assert.notEqual(cube.position.x, placed);

// Hooks keep a transform drag cheap: one changed object among many reaches Main without the others being read, as a
// change no hook sees has them read.
for (let i = 0; i < 300; i++) box('Many ' + i, [i, 0, 0]);
sync.flush();
// Both in turns, so that a busy machine stretches both; without debug's check after each flush, as the app runs.
sync.debug = false;
const spent = { one: 0, all: 0 }, EDITS = 30;
for (let i = 0; i < EDITS; i++) for (const read of ['one', 'all']) {
  const start = process.cpuUsage();
  cube.position.x = read === 'one' ? i : -i;
  if (read === 'all') sync.changed();
  await null;
  const { user, system } = process.cpuUsage(start);
  spent[read] += (user + system) / 1000 / EDITS;
}
// A new frame evaluates Main once: nothing takes the page back to the frame before.
let evaluations = 0;
animation.evaluateMain = (frame) => { evaluations++; sync.frameChanged(frame); };
animation.time.seek(12);
animation.evaluateMain = null;
assert.deepEqual([evaluations, animation.time.frame, idStruct(blender.scene).frame_current], [1, 12, 12], 'a new frame evaluates Main once');
sync.debug = true;
assert.equal(location(cube)[0], 1 - EDITS);
assert(spent.one < spent.all / 2, `an edit takes ${spent.one.toFixed(2)} ms to reach Main, reading all objects ${spent.all.toFixed(2)} ms`);

console.log(`Scene sync: Babylon and Main stay equal through ${steps.length} edits from both sides, undone and redone; an edit reaches Main in ${spent.one.toFixed(2)} ms among ${objects.length} objects, ${spent.all.toFixed(2)} ms with all read`);
