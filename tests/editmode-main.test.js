// Edit Mode as Blender's mode on Main's object: Blender's operators enter it (the Mesh's BMEditMesh), edit it and leave
// it; the view draws the edit mesh and its overlay; undo and redo load Blender's edit-mode steps.
import assert from 'node:assert/strict';
import { ArcRotateCamera, MeshBuilder, NullEngine, Scene, Vector3 } from '@babylonjs/core';
import { createCollections } from '../src/blenkernel/scene/collections.js';
import { createSelection } from '../src/editors/object/selection.js';
import { buildMesh } from '../src/editors/object/mesh-catalog.js';
import { createHistory } from '../src/editors/undo/storage.js';
import { blenderModule, OPERATOR_FINISHED } from '../src/bmesh/bmesh-wasm.js';
import { idStruct } from '../src/python/bpy_rna.js';
import { buttonTextSet } from '../src/editors/interface/ui-tree.js';
import { sceneMain } from './scene-main.js';
import { createMeshEditMode } from '../src/editors/mesh/editmesh-mode.js';
import '../src/python/bpy_interface.js';
import { createContext } from '../src/blenkernel/context.js';
import { createRNA } from '../src/makesrna/rna-bylonder.js';
import { createMainModes } from '../src/editors/object/main-modes.js';
import { createMainEditOverlay } from '../src/draw/overlay-main-edit.js';
import { setOperatorScene } from '../src/windowmanager/blender-operators.js';
import { defaultOperator, operatorFailures, registerOperator } from '../src/windowmanager/wm-operators.js';
import { provided } from '../src/port/wasm.js';
import { blenderWindow, runWindow } from '../src/windowmanager/wm-areas.js';
import { SPACE_VIEW3D, RGN_TYPE_WINDOW } from '../src/windowmanager/wm-window.js';
import { createEventSystem } from '../src/windowmanager/wm-event-system.js';

const scene = new Scene(new NullEngine()), objects = [];
objects.scene = scene;
const world = { scene, objects };
world.collections = createCollections(world);
const cube = buildMesh(scene, 'Cube', { operator: 'mesh.primitive_cube_add', options: {} });
cube.metadata = { wbId: 'cube', wbCreation: { operator: 'mesh.primitive_cube_add', options: {} } };
objects.push(cube);
const selection = createSelection(scene, objects);
selection.replace([cube]);
const sync = sceneMain(world, selection), { blender } = sync;
const history = createHistory(objects, () => {}, { main: sync });
const run = (idname, props) => sync.run(() => blender.run(idname, props));
const vertices = () => cube.getTotalVertices();

assert.equal(run('object.editmode_toggle').status, OPERATOR_FINISHED);
assert(blender.editMesh(sync.objectOf(cube)), "Main's Mesh has its edit mesh");
assert.equal(cube.metadata.wbMode, 'EDIT');
assert(scene.meshes.some((mesh) => mesh.parent === cube && mesh.metadata?.overlay), 'the edit overlay is drawn');
history.commit();
const before = vertices();
assert.equal(run('mesh.select_all', { action: 'SELECT' }).status, OPERATOR_FINISHED);
assert.equal(run('mesh.subdivide', { number_cuts: 1 }).status, OPERATOR_FINISHED);
assert(vertices() > before, `the subdivided edit mesh is drawn: ${before} to ${vertices()}`);
const subdivided = vertices();
history.commit();
history.undo();
assert.equal(vertices(), before, 'undo loads the edit-mode step before');
assert(blender.editMesh(sync.objectOf(cube)), 'still in Edit Mode');
history.redo();
assert.equal(vertices(), subdivided);
assert.equal(run('object.editmode_toggle').status, OPERATOR_FINISHED);
assert.equal(cube.metadata.wbMode, 'OBJECT');
assert(!scene.meshes.some((mesh) => mesh.parent === cube && mesh.metadata?.overlay), 'the overlay goes');
assert.equal(blender.mesh(sync.objectOf(cube)).faces_num, 24, "leaving Edit Mode writes the edit mesh to Main's Mesh");
assert.deepEqual(sync.check(), []);

// Blender's operators read the depth under the pointer from the evaluated meshes: the 3D cursor lands on the cube's top,
// in an orthographic and a perspective view, and keeps its depth beside the cube.
const VIEW = { viewmat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -10, 1], winmat: [0.2, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, -0.02, 0, 0, 0, 0, 1], persp: false, winx: 1000, winy: 1000 };
const CLOSE_VIEW = { ...VIEW, winmat: [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, -1.002, -1, 0, 0, -0.2002, 0], persp: true };
const cursorAt = (view, px) => {
  Object.assign(blender, { view }).invoke('view3d.cursor3d', { use_depth: true, orientation: 'NONE' }, { type: 'RIGHTMOUSE', x: px, y: 500 });
  return idStruct(blender.scene).cursor.location[2];
};
idStruct(blender.scene).cursor.location = [0, 0, -0.5];
assert.deepEqual([[VIEW, 990], [VIEW, 510], [CLOSE_VIEW, 510]].map((at) => cursorAt(...at).toFixed(3)), ['-0.500', '1.000', '1.000']);
idStruct(blender.scene).cursor.location = [0, 0, 0];

// The editor's Edit Mode (editmesh-mode.js) is that one: it enters and leaves it with object.mode_set, runs Blender's
// operators on it as undo steps and reads its select mode and statistics.
world.mainSync = sync;
const host = { transaction: (fn) => { fn(); history.commit(); }, notify: (text) => assert(!text, text), keying: (fn) => fn(), commit: () => history.commit(),
  wm: () => null, pointer: () => null, view: () => null };
const mode = createMeshEditMode({ world, selection, host: () => host });
assert(mode.editable() && !mode.active);
assert(mode.enter() && mode.active && mode.object === cube);
assert.deepEqual(mode.stats.faces, [24, 24], 'the selection the Mesh kept');
mode.module('mesh.select_all', { action: 'DESELECT' });
assert.deepEqual(mode.stats.faces, [0, 24]);
mode.setSelectMode('FACE');
assert.equal(mode.selectmode, 4, 'face select mode');
mode.module('mesh.select_all', { action: 'SELECT' });
assert.deepEqual(mode.stats.faces, [24, 24]);
assert(mode.gizmoStats(), 'the tools gizmo has a selection');
// Blender's Scale Cage around the selected cube: drawn, picked by its corner and naming the operator that scales from it.
const CAGE = 'VIEW3D_GGT_xform_cage';
blender.view = VIEW;
assert(blender.drawGizmos(CAGE, -1).some(({ op, points }) => op === 'lines' && points.length));
assert.equal(blender.pickGizmo(CAGE, 900, 900), -1);
const corner = blender.gizmoOperator(CAGE, blender.pickGizmo(CAGE, 600, 600), { type: 'LEFTMOUSE', value: 'CLICK_DRAG', x: 600, y: 600 });
assert.equal(corner.operator, 'transform.resize');
assert.deepEqual([corner.properties.constraint_axis.slice(0, 2), corner.properties.center_override.slice(0, 2).map(Math.round)], [[true, true], [-1, -1]]);
mode.addPrimitive('mesh.primitive_cube_add', { size: 0.5, location: [3, 0, 0] });
assert.equal(mode.stats.faces[1], 30, 'a primitive joins the edit mesh');
history.undo();
assert.equal(mode.stats.faces[1], 24);
assert(mode.exit() && !mode.active);
assert.equal(blender.mesh(sync.objectOf(cube)).faces_num, 24);
// A Bezier curve in Edit Mode draws its evaluated wire, not hair: only Curves objects' curves are drawn as curves.
assert.equal(run('curve.primitive_bezier_curve_add').status, OPERATOR_FINISHED);
assert.equal(run('object.editmode_toggle').status, OPERATOR_FINISHED);
assert.deepEqual(blender.curves(), [], 'a curve in Edit Mode draws no curves');
assert.equal(run('object.editmode_toggle').status, OPERATOR_FINISHED);

// Lattices, metaballs, surfaces and Curves: Edit Mode with Blender's keymaps in Blender's window, their points drawn, each
// finished operator one undo step. The page's own curve operators, there while it edits a curve, leave a surface's to Blender.
globalThis.innerWidth = globalThis.innerHeight = 1000;
registerOperator('curve.select_all', { when: () => false, run: () => assert.fail('the page edits no curve') });
let commits = 0;
setOperatorScene({ sync, ...host, commit: () => { commits++; history.commit(); } });
const modes = createMainModes({ sync, selection, options: host }), rna = createRNA({ world, selection }), overlay = createMainEditOverlay({ scene, sync: () => sync, wake: () => {} });
const area = blenderWindow().area(SPACE_VIEW3D), rect = { x: 0, y: 0, width: 1000, height: 1000 };
area.layout(rect, { [RGN_TYPE_WINDOW]: rect });
area.view3d = { viewmat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -10, 1], winmat: [0.2, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, -0.02, 0, 0, 0, 0, 1], persp: false };
const send = (kind, data, strings) => runWindow((w) => w.event(kind, data, strings), { area: { space: {} }, acting: kind !== 'pointermove' });
const key = (code) => [send('keydown', [0], { code }), send('keyup', [0], { code })].flatMap(({ finished }) => finished.map(({ idname }) => idname));
const move = (x) => send('pointermove', [x, 300]), confirm = () => [send('buttondown', [0]), send('buttonup', [0])].flatMap(({ finished }) => finished.map(({ idname }) => idname));
const shift = (run) => { send('keydown', [0], { code: 'ShiftLeft' }); const result = run(); send('keyup', [0], { code: 'ShiftLeft' }); return result; };
const TYPES = [
  { add: ['object.add', { type: 'LATTICE' }], mode: 'EDIT_LATTICE', keymap: 'Lattice', select: 'LATTICE_OT_select_all', points: 8 },
  { add: ['object.metaball_add', { type: 'BALL' }], mode: 'EDIT_METABALL', keymap: 'Metaball', select: 'MBALL_OT_select_all', points: 2, duplicate: 'MBALL_OT_duplicate_move', x: 'Delete selected metaball elements?' },
  { add: ['surface.primitive_nurbs_surface_sphere_add'], mode: 'EDIT_SURFACE', select: 'CURVE_OT_select_all', points: 40, duplicate: 'CURVE_OT_duplicate_move' },
  { add: ['object.curves_random_add'], mode: 'EDIT_CURVES', keymap: 'Curves', select: 'CURVES_OT_select_all', points: 4000, duplicate: 'CURVES_OT_duplicate_move', x: 'CURVES_OT_delete' },
];
for (const type of TYPES) {
  run('object.select_all', { action: 'DESELECT' });
  run(...type.add);
  const node = selection.active;
  const points = () => {
    scene.getEngine().onBeginFrameObservable.notifyObservers(scene.getEngine());
    return scene.meshes.find((mesh) => mesh.parent === node && mesh.metadata?.overlay && mesh.forcedInstanceCount)?.forcedInstanceCount;
  };
  assert(!mode.editable() && points() === undefined, `${type.mode}: not the page's mesh Edit Mode`);
  run('object.mode_set', { mode: 'EDIT' });
  history.commit();
  assert.deepEqual([modes.contextMode, modes.mode(), createContext(rna).mode], [type.mode, 'EDIT', type.mode]);
  assert(!modes.keymapActive('Object Mode') && (!type.keymap || modes.keymapActive(type.keymap)));
  if (type.mode === 'EDIT_METABALL') {
    // A click on an element's circle and a box over it pick it.
    const element = idStruct(sync.objectOf(node)).data.elements[0];
    const picks = (idname, props) => { run('mball.select_all', { action: 'DESELECT' }); blender.view = VIEW; run(idname, props); return element.select; };
    const box = (xmin, xmax) => picks('view3d.select_box', { xmin, xmax, ymin: xmin, ymax: xmax, mode: 'SET', wait_for_input: false });
    assert.deepEqual([box(100, 900), box(10, 50)], [true, false]);
    assert(Array.from({ length: 40 }, (_, i) => 500 + i * 8).some((x) => picks('view3d.select', { location: [x, 500] })));
    run('mball.select_all', { action: 'SELECT' });
  }
  const drawn = points();
  assert.equal(drawn, type.points, type.mode);
  assert.equal(overlay.gizmoStats(node)?.center.length, type.mode === 'EDIT_CURVES' ? 3 : undefined, "where Curves' tools show their gizmo");
  commits = 0;
  move(300);
  assert.deepEqual(key('KeyA'), [type.select]);
  key('KeyG');
  move(400);
  assert.deepEqual(confirm(), ['TRANSFORM_OT_translate']);
  assert.equal(commits, 2);
  if (type.mode === 'EDIT_LATTICE') assert.equal(node.metadata.lattice.points[0].toFixed(4), '0.5000', 'its lines follow its points');
  if (type.duplicate) {
    shift(() => key('KeyD'));
    move(300);
    assert.deepEqual(confirm(), [type.duplicate]);
    assert.deepEqual([commits, points()], [3, drawn * 2]);
    history.undo();
    assert.deepEqual([modes.contextMode, points()], [type.mode, drawn], 'one undo step');
    // By Blender's window alone, as the page would open the popup.
    const { finished, popup } = blenderWindow().event('keydown', [0], { code: 'KeyX' });
    assert.deepEqual(popup?.title ?? finished[0]?.idname, type.x);
    blenderWindow().event('keyup', [0], { code: 'KeyX' });
  }
  run('object.mode_set', { mode: 'OBJECT' });
  assert.deepEqual([modes.mode(), points()], [null, undefined]);
  assert.deepEqual(sync.check(), [], type.mode);
}
// The dialog Blender's code makes with popup_block_invoke: its text field types a character in and closes it.
const curves = selection.active;
run('object.text_add');
run('object.mode_set', { mode: 'EDIT' });
const { popup: dialog } = blender.invoke('font.text_insert_unicode', {}, {});
const buttons = (tree) => (tree.kind === 'button' ? [tree] : tree.children.flatMap(buttons));
sync.run(() => buttonTextSet(blender.C, buttons(JSON.parse(dialog.text)).find(({ type }) => type === 'TEXT'), '3a9'));
assert(blenderModule.exports.ui_popup_closed());
run('object.mode_set', { mode: 'OBJECT' });
assert.equal(idStruct(sync.objectOf(selection.active)).data.body, 'Text\u03a9');
run('object.delete');
selection.replace([curves]);
run('object.mode_set', { mode: 'SCULPT_CURVES' });
assert.deepEqual([modes.contextMode, modes.keymapActive('Sculpt Curves')], ['SCULPT_CURVES', true]);
run('object.mode_set', { mode: 'OBJECT' });
run('object.armature_add');
let told = 0;
world.onModeChange = () => { told++; };
run('object.mode_set', { mode: 'EDIT' });
run('object.mode_set', { mode: 'OBJECT' });
assert.equal(told, 2, "the page hears of an armature's mode too");
overlay.dispose();
// A mesh Babylon built, whose Mesh in Main is empty until Blender's code needs it, has depth under the pointer too and
// stays Babylon's.
const built = MeshBuilder.CreateBox('Built', { size: 2 }, scene);
built.metadata = {};
built.position.y = 5;
objects.push(built);
sync.flush();
assert.equal(cursorAt(VIEW, 510).toFixed(3), '6.000');
assert(!built.metadata.wbCreation);
idStruct(blender.scene).cursor.location = [0, 0, 0];
objects.splice(objects.indexOf(built), 1);
sync.flush();

// The browser's input through Blender's window: DOM events become Blender's, a modal transform runs on Blender's
// handlers, and what Blender leaves unhandled reaches the page's keymaps with Blender's values (a press, then Blender's
// click).
run('object.select_all', { action: 'DESELECT' });
run('object.empty_add');
const listeners = {}, view = { id: 'view' }, page = [], empty = sync.objectOf(selection.active);
globalThis.addEventListener = (name, fn) => { listeners[name] = fn; };
globalThis.removeEventListener = () => {};
const dom = (name, fields) => listeners[name]({ type: name, isTrusted: true, preventDefault() {}, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...fields });
const wm = createEventSystem({
  layers: () => [(event) => { page.push(`${event.type} ${event.value}`); return event.type === 'j'; }],
  viewAt: () => view,
  blender: { takes: () => true, yields: (e) => !!e.gizmo, send: (kind, data, strings) => blenderWindow().event(kind, data, strings), pressHandled: () => blenderWindow().pressHandled() },
});
const press = (code, k) => { dom('keydown', { code, key: k }); dom('keyup', { code, key: k }); };
const click = () => { for (const name of ['pointerdown', 'pointerup']) dom(name, { button: 0, clientX: 600, clientY: 500, target: view }); };
// The page's layout, as it gives it before each event: Blender's redo panel pads the area it shows in.
area.layout(rect, { [RGN_TYPE_WINDOW]: rect });
dom('pointermove', { clientX: 500, clientY: 500, target: view });
press('KeyG', 'g');
assert.ok(wm.modal?.blender, "G runs a modal operator of Blender's");
dom('pointermove', { clientX: 600, clientY: 500, target: view });
click();
assert.equal(wm.modal, null, 'the click confirms');
assert.deepEqual(Array.from(blender.transform(empty).location, (v) => Math.round(v * 1e4) / 1e4), [1, 0, 0]);
assert.deepEqual(page, [], 'Blender handled all of it');
press('KeyJ', 'j');
click();
assert.deepEqual(page.filter((e) => !e.endsWith('RELEASE')), ['j PRESS', 'leftmouse PRESS', 'leftmouse CLICK'],
  "the page gets what Blender leaves: no click of a press it used, Blender's click of one it did not");
// A press Blender's window yields (on a gizmo) is the page's until its release: a click, or a drag.
for (const [x, expected] of [[601, 'CLICK'], [640, 'CLICK_DRAG']]) {
  page.length = 0;
  dom('pointerdown', { button: 0, buttons: 1, clientX: 600, clientY: 500, target: view, gizmo: true });
  dom('pointermove', { buttons: 1, clientX: x, clientY: 500, target: view });
  dom('pointerup', { button: 0, buttons: 0, clientX: x, clientY: 500, target: view });
  assert.deepEqual(page.filter((e) => !e.endsWith('RELEASE')), ['leftmouse PRESS', `leftmouse ${expected}`]);
}

// An operator a menu runs in the view gets the page's events: where its code stops as it runs, it is over and named, and
// the next one runs.
const camera = new ArcRotateCamera('view', 0, 1, 10, Vector3.Zero(), scene), rectOf = { left: 0, top: 0, width: 1000, height: 1000 };
const menuView = { camera, canvas: { width: 1000, height: 1000, clientWidth: 1000, clientHeight: 1000, getBoundingClientRect: () => rectOf } };
setOperatorScene({ sync, ...host, notify() {}, wm: () => wm, pointer: () => ({ x: 500, y: 500 }), view: () => menuView });
const valueDrag = () => defaultOperator('wm.context_modal_mouse')?.run({ data_path_iter: 'selected_editable_objects', data_path_item: 'empty_display_size' }, { type: 'LEFTMOUSE', value: 'PRESS', x: 500, y: 500, view: menuView });
valueDrag();
assert.ok(wm.modal && !wm.modal.blender, 'the page runs it modally');
const classCall = provided.bpy_class_call, thrown = [], own = globalThis.queueMicrotask;
globalThis.queueMicrotask = (fn) => thrown.push(fn);
provided.bpy_class_call = () => { throw new WebAssembly.RuntimeError('unreachable'); };
dom('pointermove', { clientX: 520, clientY: 500, target: menuView });
provided.bpy_class_call = classCall;
globalThis.queueMicrotask = own;
assert.throws(() => thrown.forEach((fn) => fn()), /unreachable/, 'the page is told');
assert.equal(wm.modal, null, 'the mouse is free again');
assert.deepEqual([operatorFailures.at(-1).id, operatorFailures.at(-1).kind, valueDrag()], ['wm.context_modal_mouse', 'trap', undefined], 'it is named and withheld');
dom('pointermove', { clientX: 500, clientY: 500, target: view });
press('KeyG', 'g');
assert.ok(wm.modal?.blender, 'the next one runs');
press('Escape', 'Escape');
console.log("Edit Mode on Main: Blender's operators enter, edit and leave it, the view draws it, undo is Blender's edit-mode undo; lattices, metaballs, surfaces and Curves have theirs; the browser's input runs through Blender's window");
