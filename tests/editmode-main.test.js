// Edit Mode as Blender's mode on Main's object: Blender's operators enter it (the Mesh's BMEditMesh), edit it and leave
// it; the view draws the edit mesh and its overlay; undo and redo load Blender's edit-mode steps.
import assert from 'node:assert/strict';
import { ArcRotateCamera, FreeCamera, Matrix, MeshBuilder, NullEngine, Scene, Vector3 } from '@babylonjs/core';
import { createCollections } from '../src/blenkernel/scene/collections.js';
import { createSelection } from '../src/editors/object/selection.js';
import { buildMesh } from '../src/editors/object/mesh-catalog.js';
import { createHistory } from '../src/editors/undo/storage.js';
import { blenderModule, datafiles, OPERATOR_FINISHED } from '../src/bmesh/bmesh-wasm.js';
import { idStruct } from '../src/python/bpy_rna.js';
import { buttonTextSet } from '../src/editors/interface/ui-tree.js';
import { sceneMain } from './scene-main.js';
import { createMeshEditMode } from '../src/editors/mesh/editmesh-mode.js';
import { moduleOperators } from '../src/python/bpy_interface.js';
import { replayCurveEdits } from './curve-edits.js';
import { createContext } from '../src/blenkernel/context.js';
import { createRNA } from '../src/makesrna/rna-bylonder.js';
import { createCurveObjects } from '../src/editors/curve/curve-objects.js';
import { createMainModes } from '../src/editors/object/main-modes.js';
import { createMainEditOverlay } from '../src/draw/overlay-main-edit.js';
import { polygonOffsetFactor } from '../src/draw/overlay-edit-mesh.js';
import { createWorkbench } from '../src/draw/workbench.js';
import { setOperatorScene } from '../src/windowmanager/blender-operators.js';
import { defaultOperator, operatorFailures, registerOperator } from '../src/windowmanager/wm-operators.js';
import { provided } from '../src/port/wasm.js';
import { blenderWindow, runWindow } from '../src/windowmanager/wm-areas.js';
import { SPACE_VIEW3D, RGN_TYPE_WINDOW } from '../src/windowmanager/wm-window.js';
import { createEventSystem } from '../src/windowmanager/wm-event-system.js';
import { setClipboardText } from '../src/windowmanager/wm-clipboard.js';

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

// Edit Mode's overlay is pulled toward the eye by Blender's ndc offset (overlay_edit_mesh_vert.glsl, GPU_polygon_offset_calc):
// an offset in clip space, so in depth it shrinks with distance as depth precision does. A fixed offset in window depth
// showed Impact Fracture's back edges through its cube from afar.
{
  // Blender's default 3D Viewport: 50 mm lens, clip 0.01 to 1000.
  const near = 0.01, far = 1000, projection = Matrix.PerspectiveFovLH(0.69, 16 / 9, near, far);
  const factor = polygonOffsetFactor(projection);
  assert.ok(Math.abs(factor - (2 * far * near / (far - near)) * 0.0025 * 0.5) < 1e-9, "Blender's unit: its share of the perspective's depth term");

  // A point's window depth at view distance z, pulled by `offset` units as the overlay's vertex shader pulls it.
  const depth = (z, offset = 0) => {
    const clip = Vector3.TransformCoordinates(new Vector3(0, 0, z), projection);
    const w = z, zc = clip.z * w - factor * offset;
    return (zc / w) * 0.5 + 0.5;
  };
  // The cube's front face 30 m away, its back 2 m behind: an edge (offset 1) wins against the face it lies on and stays
  // behind the face in front of it.
  for (const z of [3, 30, 300]) {
    assert.ok(depth(z, 1) < depth(z), `an edge on its face draws over it at ${z} m`);
    assert.ok(depth(z + 2, 1) > depth(z), `a back edge stays hidden behind a face 2 m in front at ${z} m`);
  }
  assert.ok(depth(302) - depth(300) < 4e-5, 'where a fixed window-depth bias (the old 4e-5 for edges) showed the back edge');
  const ortho = Matrix.OrthoLH(20, 10, -100, 100);
  assert.ok(Math.abs(polygonOffsetFactor(ortho) - 0.00001 * 0.5 * 5) < 1e-12, 'orthographic: a share of its smaller half extent');
}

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

// The editor's Edit Mode (editmesh-mode.js) is that one: it runs Blender's operators on it as undo steps and reads its
// select mode and statistics.
world.mainSync = sync;
world.curves = createCurveObjects(world);
const host = { transaction: (fn) => { fn(); history.commit(); }, notify: (text) => assert(!text, text), keying: (fn) => fn(), commit: () => history.commit(),
  wm: () => null, pointer: () => null, view: () => null };
const mode = createMeshEditMode({ world, selection, host: () => host });
assert(!mode.active);
run('object.mode_set', { mode: 'EDIT' });
history.commit();
assert(mode.active && mode.object === cube);
const edit = (idname, props) => host.transaction(() => run(idname, props));
assert.deepEqual(mode.stats.faces, [24, 24], 'the selection the Mesh kept');
edit('mesh.select_all', { action: 'DESELECT' });
assert.deepEqual(mode.stats.faces, [0, 24]);
mode.setSelectMode('FACE');
assert.equal(mode.selectmode, 4, 'face select mode');
edit('mesh.select_all', { action: 'SELECT' });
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
run('object.mode_set', { mode: 'OBJECT' });
assert(!mode.active);
assert.equal(blender.mesh(sync.objectOf(cube)).faces_num, 24);
// A Bezier curve in Edit Mode draws its evaluated wire, not hair: only Curves objects' curves are drawn as curves.
assert.equal(run('curve.primitive_bezier_curve_add').status, OPERATOR_FINISHED);
assert.equal(run('object.editmode_toggle').status, OPERATOR_FINISHED);
assert.deepEqual(blender.curves(), [], 'a curve in Edit Mode draws no curves');
assert.equal(run('object.editmode_toggle').status, OPERATOR_FINISHED);

// Curves, lattices, metaballs, surfaces and Curves objects: Edit Mode with Blender's keymaps in Blender's window, their points
// drawn, each finished operator one undo step.
globalThis.innerWidth = globalThis.innerHeight = 1000;
let commits = 0;
setOperatorScene({ sync, ...host, commit: () => { commits++; history.commit(); } });
const modes = createMainModes({ sync, selection, options: host }), rna = createRNA({ world, selection }), overlay = createMainEditOverlay({ scene, sync: () => sync, wake: () => {} });
const area = blenderWindow().area(SPACE_VIEW3D), rect = { x: 0, y: 0, width: 1000, height: 1000 };
// The page's layout and view, as it gives them before each event: Blender's redo panel pads the area it shows in.
const shown = { viewmat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -10, 1], winmat: [0.2, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, -0.02, 0, 0, 0, 0, 1], persp: false };
const layout = () => { area.layout(rect, { [RGN_TYPE_WINDOW]: rect }); area.view3d = shown; };
layout();
const send = (kind, data, strings) => (layout(), runWindow((w) => w.event(kind, data, strings), { area: { space: {} }, acting: kind !== 'pointermove' }));
const key = (code) => [send('keydown', [0], { code }), send('keyup', [0], { code })].flatMap(({ finished }) => finished.map(({ idname }) => idname));
const move = (x) => send('pointermove', [x, 300]), confirm = () => [send('buttondown', [0]), send('buttonup', [0])].flatMap(({ finished }) => finished.map(({ idname }) => idname));
const shift = (run) => { send('keydown', [0], { code: 'ShiftLeft' }); const result = run(); send('keyup', [0], { code: 'ShiftLeft' }); return result; };
const TYPES = [
  { add: ['curve.primitive_bezier_curve_add'], mode: 'EDIT_CURVE', keymap: 'Curve', select: 'CURVE_OT_select_all', points: 2, duplicate: 'CURVE_OT_duplicate_move', stats: [2, 2] },
  { add: ['object.add', { type: 'LATTICE' }], mode: 'EDIT_LATTICE', keymap: 'Lattice', select: 'LATTICE_OT_select_all', points: 8 },
  { add: ['object.metaball_add', { type: 'BALL' }], mode: 'EDIT_METABALL', keymap: 'Metaball', select: 'MBALL_OT_select_all', points: 2, duplicate: 'MBALL_OT_duplicate_move', x: 'Delete selected metaball elements?' },
  { add: ['surface.primitive_nurbs_surface_sphere_add'], mode: 'EDIT_SURFACE', select: 'CURVE_OT_select_all', points: 40, duplicate: 'CURVE_OT_duplicate_move' },
  { add: ['object.curves_random_add'], mode: 'EDIT_CURVES', keymap: 'Curves', select: 'CURVES_OT_select_all', points: 4000, duplicate: 'CURVES_OT_duplicate_move', x: 'CURVES_OT_delete' },
];
// Solid shading's Workbench, which gives the view's objects its lit material, leaves overlays their own, so a curve's handle
// lines do not fill as dark triangles.
const workbench = createWorkbench(scene);
function keepsOverlay(node) {
  const view = new FreeCamera('Solid view', Vector3.Zero(), scene);
  workbench.setShading(view, 'solid');
  const parts = scene.meshes.filter((mesh) => mesh.parent === node && mesh.metadata?.overlay);
  assert.ok(parts.some((mesh) => mesh.getTotalVertices()), `${node.name}: the overlay is drawn`);
  for (const mesh of parts) assert.equal(mesh.getMaterialForRenderPass(view.renderPassId), undefined, `${mesh.name} keeps its own material`);
  return node.getMaterialForRenderPass(view.renderPassId)?.name;
}
for (const type of TYPES) {
  run('object.select_all', { action: 'DESELECT' });
  run(...type.add);
  const node = selection.active;
  const points = () => {
    scene.getEngine().onBeginFrameObservable.notifyObservers(scene.getEngine());
    return scene.meshes.find((mesh) => mesh.parent === node && mesh.metadata?.overlay && mesh.forcedInstanceCount)?.forcedInstanceCount;
  };
  assert.equal(points(), undefined);
  run('object.mode_set', { mode: 'EDIT' });
  history.commit();
  assert.deepEqual([modes.contextMode, modes.mode(), createContext(rna).mode], [type.mode, 'EDIT', type.mode]);
  assert(!mode.active, `${type.mode}: not the page's mesh Edit Mode`);
  assert.deepEqual(modes.stats?.verts, type.stats, 'the selected control points the status bar counts');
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
  if (type.mode === 'EDIT_CURVE') keepsOverlay(node);
  assert.equal(overlay.gizmoStats(node)?.center.length, /CURVE|SURFACE/.test(type.mode) ? 3 : undefined, "where a curve's tools show their gizmo");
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
  if (type.mode === 'EDIT_CURVE') {
    // What the page's code sets goes in once: Blender's edits after it stay, and the same set again after Blender changed it.
    const data = () => world.curves.data(node), set = () => world.curves.update(node, ({ settings, targets }) => { settings.bevel_depth = 0.25; targets.taper_object = cube.name; });
    set();
    run('curve.select_all', { action: 'SELECT' });
    run('transform.translate', { value: [0, 5, 0] });
    const [{ co }] = data().splines[0].bezier_points;
    cube.name = 'Renamed';
    sync.flush();
    sync.objectChanged(node);
    assert.deepEqual([data().splines[0].bezier_points[0].co, data().targets.taper_object], [co, 'Renamed']);
    // The Pen tool finds the point under the pointer in the object's place, without a selection before it: 100 pixels a unit.
    sync.run(() => { idStruct(sync.objectOf(node)).location = [1, -5, 0]; });
    area.inContext(RGN_TYPE_WINDOW, () => run('wm.tool_set_by_id', { name: 'builtin.pen' }));
    send('pointermove', [600 + 100 * co[0], 500]);
    assert.deepEqual(confirm(), ['CURVE_OT_pen']);
    assert.deepEqual(data().splines[0].bezier_points.map((p) => p.select_control_point), [true, false], 'the point is selected, none is added');
    area.inContext(RGN_TYPE_WINDOW, () => run('wm.tool_set_by_id', { name: 'builtin.select' }));
    run('object.mode_set', { mode: 'OBJECT' });
    set();
    sync.run(() => { idStruct(sync.objectOf(node)).data.bevel_depth = 0; });
    set();
    assert.equal(idStruct(sync.objectOf(node)).data.bevel_depth, 0.25);
    run('object.mode_set', { mode: 'EDIT' });
    run('curve.select_all', { action: 'SELECT' });
    run('curve.delete', { type: 'VERT' });
    assert.equal(node.getTotalVertices(), 0, 'a curve without points draws nothing');
  }
  run('object.mode_set', { mode: 'OBJECT' });
  assert.deepEqual([modes.mode(), points()], [null, undefined]);
  assert.deepEqual(sync.check(), [], type.mode);
}
// A text in Edit Mode: typed into and selected by the Font keymap, its cursor and selection drawn, one undo step per operator.
const curves = selection.active;
run('object.text_add');
run('object.mode_set', { mode: 'EDIT' });
history.commit();
const text = selection.active, body = () => world.curves.data(text).text.body;
const quads = () => {
  scene.getEngine().onBeginFrameObservable.notifyObservers(scene.getEngine());
  return scene.meshes.find((mesh) => mesh.parent === text && mesh.metadata?.overlay && mesh.isEnabled())?.getTotalVertices() / 6;
};
assert.deepEqual([modes.contextMode, modes.keymapActive('Font'), quads()], ['EDIT_TEXT', true, 1]);
assert.equal(keepsOverlay(text), '__workbenchSolid', 'the text itself is Solid');
move(300);
for (const [code, letter] of [['KeyA', 'a'], ['KeyB', 'B']]) { send('keydown', [0], { code, key: letter, text: letter }); send('keyup', [0], { code, key: letter }); }
assert.deepEqual(shift(() => key('ArrowLeft')), ['FONT_OT_move_select']);
assert.deepEqual([body(), quads()], ['TextaB', 2], 'the selected letter and the cursor');
assert.deepEqual(key('Backspace'), ['FONT_OT_delete']);
history.undo();
assert.equal(body(), 'TextaB');
history.redo();
assert.equal(body(), 'Texta');
key('Backspace');
send('keydown', [0], { code: 'ControlLeft' });
key('KeyA');
send('keyup', [0], { code: 'ControlLeft' });
key('Backspace');
assert.deepEqual([body(), text.getTotalVertices()], ['', 0], 'an empty text draws nothing');
history.undo();
history.undo();
assert.deepEqual([body(), text.getTotalVertices() > 0, quads()], ['Text', true, 1], 'the deletion and the selection undone');
// The dialog Blender's code makes with popup_block_invoke: its text field types a character in and closes it.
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
  blender: { takes: (e) => !e.menu, yields: (e) => !!e.gizmo, send: (kind, data, strings) => blenderWindow().event(kind, data, strings), pressHandled: () => blenderWindow().pressHandled() },
});
const press = (code, k) => { dom('keydown', { code, key: k }); dom('keyup', { code, key: k }); };
const click = () => { for (const name of ['pointerdown', 'pointerup']) dom(name, { button: 0, clientX: 600, clientY: 500, target: view }); };
layout();
// A key goes where the pointer is: moved over a menu of the page's, which Blender's window does not see, and left there by an
// operator the page ran in its view's own pixels.
dom('pointermove', { clientX: 300, clientY: 300, target: view });
dom('pointermove', { clientX: 500, clientY: 500, target: view, menu: true });
sync.run(() => blender.invoke('object.select_all', { action: 'SELECT' }, { type: 'LEFTMOUSE', value: 'PRESS', x: 400, y: 700 }));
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

// Ctrl V waits for the paste event, which brings what another program copied; the next key goes after it, with or without one.
run('object.text_add');
run('object.mode_set', { mode: 'EDIT' });
const typedText = () => idStruct(sync.objectOf(selection.active)).data.body, ctrl = (name, code, k) => dom(name, { code, key: k, ctrlKey: k !== 'Control' || name === 'keydown' });
for (const event of [true, false]) {
  setClipboardText('old');
  ctrl('keydown', 'ControlLeft', 'Control');
  ctrl('keydown', 'KeyV', 'v');
  setClipboardText(event ? 'new' : 'known');
  if (event) listeners.paste({ type: 'paste' });
  ctrl('keyup', 'KeyV', 'v');
  ctrl('keyup', 'ControlLeft', 'Control');
}
run('object.mode_set', { mode: 'OBJECT' });
assert.equal(typedText(), 'Textnewknown');

// Every curve, surface and font operator, and clicks, drags, keys and typing in Curve and Text Edit Mode, as Blender has them.
blenderWindow().allow(moduleOperators());
await datafiles;
const { ran, failed } = replayCurveEdits({ main: blender, window: blenderWindow(), area });
assert.deepEqual(failed, [], 'curves and texts edited as in Blender 5.2');
console.log(`Edit Mode on Main: Blender's operators enter, edit and leave it, the view draws it, undo is Blender's edit-mode undo; curves, texts, lattices, metaballs, surfaces and Curves have theirs; ${ran} edits of curves and texts match Blender 5.2; the browser's input runs through Blender's window`);
