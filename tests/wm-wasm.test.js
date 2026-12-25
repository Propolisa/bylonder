// Blender's window manager in the module: browser input as GHOST events into Main's window, whose 3D View area runs
// Blender's own keymaps (loaded from Blender's keyconfig data) and its modal transform handler. G moves the selected
// object with the mouse until a click confirms, as in Blender. A top orthographic view of 100 pixels per unit. Then a
// Graph Editor area of the same window moves keys the same way.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { BlenderMain, datafiles } from '../src/bmesh/bmesh-wasm.js';
import { blendData, contextStruct, inPythonContext, pointerStruct, setContextPointer, structFind } from '../src/python/bpy_rna.js';
import '../src/python/bpy_interface.js';
import { files, provided } from '../src/port/wasm.js';
import { Window, Area, loadKeyconfig, SPACE_VIEW3D, RGN_TYPE_WINDOW, RGN_TYPE_CHANNELS, RGN_TYPE_HEADER, RGN_TYPE_PREVIEW, RGN_TYPE_TOOLS, RGN_TYPE_UI, RGN_TYPE_HUD, RGN_TYPE_TOOL_HEADER } from '../src/windowmanager/wm-window.js';
import { buttonsOf } from '../src/editors/space_node/node-drawing.js';
import { BlenderAnimation, animatedProperty } from '../src/blenkernel/animation/anim-blender.js';
import { AnimArea, SPACE_GRAPH } from '../src/editors/animation/anim-area.js';
import { buttonApplied, regionHeader, regionPanels, panelClosedSet } from '../src/editors/interface/ui-tree.js';
import { operatorFailures, pollOperator, registerOperator, registerOperators, windowRuns } from '../src/windowmanager/wm-operators.js';
import { areaRegions, editorTypes } from '../src/editors/screen/editor-types.js';
import { areaSettings, keepAreas, keptAreas, screenSettings, withContextArea } from '../src/editors/screen/area-settings.js';
import policy from '../src/windowmanager/operator-policy.json' with { type: 'json' };
import screens from '../src/editors/screen/screens.json' with { type: 'json' };

const TOP = { viewmat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -10, 1], winmat: [0.2, 0, 0, 0, 0, 0.2, 0, 0, 0, 0, -0.02, 0, 0, 0, 0, 1], persp: false };
const round = (values) => Array.from(values, (v) => Math.round(v * 1e4) / 1e4 + 0);

const main = new BlenderMain();
const ob = main.add('EMPTY', 'Empty');
main.setBase(ob, { select: true, active: true });
main.evaluate();

const window = new Window(main);
window.size = { width: 1200, height: 1000 };
loadKeyconfig(main.C);
// Every operator of the module runs but those the page has its own of, whose keymap items give the page their events.
registerOperators({ 'object.select_all': { run() {} }, 'view3d.select': { run() {} }, 'text.save': { run() {} } });
window.space = 'VIEW_3D';
const view = window.area(SPACE_VIEW3D);
// The area 200 pixels from the page's left, its window region filling it.
const rect = { x: 200, y: 0, width: 1000, height: 1000 };
view.layout(rect, { [RGN_TYPE_WINDOW]: rect });
view.view3d = TOP;

main.undoInit();
const atStart = main.undoStep;
const move = (px, py) => window.event('pointermove', [px, py]);
const key = (code, k) => [window.event('keydown', [0], { code, key: k, text: k.length === 1 ? k : '' }), window.event('keyup', [0], { code, key: k })][0];
const click = () => [window.event('buttondown', [0]), window.event('buttonup', [0])];

move(700, 500);
const pressed = key('KeyG', 'g');
assert.equal(pressed.modal, true, 'G runs Move modally');
move(800, 500);
move(900, 400);
assert.deepEqual(round(main.transform(ob).location), [2, 1, 0], 'the object follows the mouse');
const [confirmed] = click();
assert.equal(confirmed.modal, false, 'a click confirms');
assert.deepEqual(round(main.transform(ob).location), [2, 1, 0]);
assert.ok(confirmed.redraw.some(([area, type]) => area === view.pointer && type === RGN_TYPE_WINDOW), 'the view is tagged for redrawing');

// Its redo panel (ED_area_type_hud) shows until it is undone. A property changed in it asks the page to undo the
// operator and run it again.
const hud = { x: 260, y: 700, width: 280, height: 290 }, redo = () => view.regionsShown([RGN_TYPE_HUD])[RGN_TYPE_HUD] > 0;
assert.ok(redo(), 'the redo panel shows');
const redoButtons = () => {
  view.layout(rect, { [RGN_TYPE_WINDOW]: rect, [RGN_TYPE_HUD]: hud });
  const buttons = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttons));
  return view.inContext(RGN_TYPE_HUD, (C) => regionPanels(C)).panels.flatMap((panel) => panel.parts.flatMap((part) => buttons(part.layout)));
};
redoButtons();
view.inContext(RGN_TYPE_HUD, (C) => panelClosedSet(C, 'OPERATOR_PT_redo', false));
let asked = 0;
provided.page_operator_repeat = () => { asked++; };
for (const x of [4, 2]) {
  const moveX = redoButtons().find((b) => b.rna?.prop === 'value');
  pointerStruct(...moveX.rna.pointer).value[0] = x;
  view.inContext(RGN_TYPE_HUD, (C) => buttonApplied(C, moveX));
  assert.equal(asked, 1, 'its button asks for the operator again');
  asked = 0;
  assert.ok(main.undoLoad(atStart));
  assert.deepEqual(round(main.transform(ob).location), [0, 0, 0]);
  window.repeat(view.pointer);
  assert.deepEqual(round(main.transform(ob).location), [x, 1, 0], 'the object moves by the new value');
}
assert.ok(redo(), 'the panel stays');
window.clearRedo();
assert.ok(!redo(), 'it goes with an undo');

// Escape cancels: the object goes back.
key('KeyG', 'g');
move(1000, 300);
key('Escape', 'Escape');
assert.deepEqual(round(main.transform(ob).location), [2, 1, 0], 'Escape cancels');

// An operator the page runs itself passes its event on, as do the events no keymap uses: the press here; the click
// view3d.select's item handles, which uses the release as Blender's would.
const select = key('KeyA', 'a');
assert.deepEqual(select.unhandled.map(({ type, value }) => [type, value]), [['A', 'PRESS']], 'A selects all in the page');
const [press, release] = click();
assert.deepEqual([...press.unhandled, ...release.unhandled].map(({ type, value, xy }) => [type, value, ...xy]),
  [['LEFTMOUSE', 'PRESS', 1000, 300], ['LEFTMOUSE', 'CLICK', 1000, 300]], 'Blender makes the click');
assert.deepEqual(confirmed.finished, [{ idname: 'TRANSFORM_OT_translate', undo: true }], 'a finished move is an undo step');

// A popup menu an operator builds (Move to Collection) polls its items in the context it was built in.
const moveTo = main.invoke('object.move_to_collection', {}, { type: 'M', value: 'PRESS', x: 10, y: 10 }).popup;
assert.equal(moveTo?.title, 'Move to Collection');
assert.ok(moveTo.text.includes('New Collection') && !moveTo.text.includes('"disabled":true'), 'its items poll');
const uid = Number(moveTo.text.match(/collection_uid\D+(\d+)/)[1]);
const newCollection = main.invoke('object.move_to_collection', { collection_uid: uid, is_new: true }, { type: 'M', value: 'PRESS' });
const nameButton = JSON.parse(newCollection.popup.text).layout.children.flatMap(function buttons(node) { return [node, ...(node.children ?? []).flatMap(buttons)]; })
  .find((node) => node.type === 'TEXT');
assert.equal(nameButton.rna.index, -1, "the name field's property is no array, so the page sets it whole");
main.finishPopup(newCollection.dialog, false);

// The view Object Mode's operators act in (main.view) is an area of the window's screen too, whose gizmo map stands in
// for the page's: Blender's event handling reads it after a press it checked for a drag (Ctrl, then P's click).
main.view = { ...TOP, winx: 1000, winy: 1000 };
move(500, 500);
window.event('keydown', [0], { code: 'ControlLeft', key: 'Control' });
window.event('keydown', [0], { code: 'KeyP', key: 'p', text: 'p' });
const released = window.event('keyup', [0], { code: 'KeyP', key: 'p' });
window.event('keyup', [0], { code: 'ControlLeft', key: 'Control' });
assert.ok(released.unhandled.some(({ type, value }) => type === 'P' && value === 'CLICK'), 'the release of Ctrl P is handled');

// Undo is the page's whatever it registered (operator-policy.json): its key comes back once, and Blender's never runs.
window.event('keydown', [0], { code: 'ControlLeft', key: 'Control' });
const undo = key('KeyZ', 'z');
window.event('keyup', [0], { code: 'ControlLeft', key: 'Control' });
assert.deepEqual([undo.unhandled.map(({ type, value }) => [type, value]), undo.finished], [[['Z', 'PRESS']], []], 'Ctrl Z is the page\'s');

// A function the module lacks is a failure of the operator that reached it (Snap, without what runs its Python), which is
// withheld from then on, and the window goes on.
const scripts = (stand, run) => {
  const own = provided.bpy_class_call;
  provided.bpy_class_call = stand;
  try {
    return run();
  } finally {
    provided.bpy_class_call = own;
  }
};
const held = (modifier, run) => {
  window.event('keydown', [0], { code: `${modifier}Left`, key: modifier });
  try {
    return run();
  } finally {
    window.event('keyup', [0], { code: `${modifier}Left`, key: modifier });
  }
};
move(700, 500);
// The window asked to run by what an event runs leaves its handling to that event.
const classCall = provided.bpy_class_call, snapping = () => contextStruct(main.C).scene.tool_settings.use_snap, snapped = snapping();
held('Shift', () => scripts((...args) => { window.tick(); return classCall(...args); }, () => key('Tab', 'Tab')));
assert.equal(snapping(), !snapped, 'Shift Tab turns Snap on');
assert.equal(key('KeyG', 'g').modal, true, 'and the next key runs');
key('Escape', 'Escape');
held('Shift', () => scripts(undefined, () => key('Tab', 'Tab')));
assert.deepEqual(operatorFailures.map(({ id, space, kind }) => `${id} ${space} ${kind}`), ['wm.context_toggle VIEW_3D gap'], 'the gap names its operator');
assert.equal(windowRuns('wm.context_toggle', 'VIEW_3D'), false, 'which is withheld');

// Code that stops, as an operator starts (after it asked for the next events, too) and as it runs modally, ends its event
// only: the operator is named, its handler, header text and gestures are gone, and the next key runs as ever.
const stops = () => { throw new WebAssembly.RuntimeError('unreachable'); };
const valueDrag = () => window.invoke(view, 'wm.context_modal_mouse', { data_path_iter: 'selected_editable_objects', data_path_item: 'empty_display_size', header_text: 'Size: %.3f' });
for (const [idname, run] of [
  ['wm.batch_rename', () => held('Control', () => scripts(stops, () => key('F2', 'F2')))],
  ['wm.context_modal_mouse', () => scripts((...args) => { classCall(...args); stops(); }, valueDrag)],
  ['wm.context_modal_mouse', () => { assert.equal(valueDrag().modal, true); move(610, 500); assert.match(view.status, /Size/); scripts(stops, () => move(600, 500)); }],
]) {
  assert.throws(run, /unreachable/, `${idname}: the page is told`);
  assert.deepEqual([operatorFailures.at(-1).id, operatorFailures.at(-1).kind], [idname, 'trap'], 'the trap names its operator');
  assert.deepEqual([window.modalOperator, window.gestures, view.status], [null, [], ''], 'which is over');
  window.event('keyup', [0], { code: 'F2', key: 'F2' });
  assert.equal(key('KeyG', 'g').modal, true, 'the window goes on');
  key('Escape', 'Escape');
}

// An operator Bylonder owns in one space is Blender's in the others: G is the page's in the 3D View here, and moves keys
// in the Graph Editor below.
registerOperator('transform.translate', { poll: () => false, run() {} }, 'VIEW_3D');
assert.equal(pollOperator('transform.translate'), false, 'an entry for the space that does not poll means no');
window.space = 'VIEW_3D';
move(900, 500);
const owned = key('KeyG', 'g');
assert.deepEqual([owned.modal, owned.unhandled.length], [false, 1], 'G is the page\'s in the 3D View');
window.space = 'GRAPH_EDITOR';

// The Graph Editor below the 3D View, 10 pixels a frame: G moves the selected keys 10 frames for 100 pixels.
const anim = new BlenderAnimation(main);
anim.setTime({ frame: 1, start: 1, end: 250, previewStart: 0, previewEnd: 0, preview: false, fps: 24 });
const { type, subtype } = animatedProperty('Object', 'location');
const fc = anim.fcurve(ob, 'location', 0, { group: 'Object Transforms', type, subtype });
anim.insert(fc, 1, 0);
anim.insert(fc, 11, 1);
fc.keys = fc.keys.map((k) => ({ ...k, select: [true, true, true] }));
const graph = new AnimArea(main, SPACE_GRAPH);
const top = { x: 200, y: 0, width: 1000, height: 500 }, bottom = { x: 200, y: 500, width: 1000, height: 500 };
view.layout(top, { [RGN_TYPE_WINDOW]: top });
Area.prototype.layout.call({ window, pointer: graph.pointer }, bottom, { [RGN_TYPE_WINDOW]: bottom });
graph.v2d().cur = { xmin: 0, xmax: 100, ymin: -5, ymax: 5 };
move(400, 750);
const gg = key('KeyG', 'g');
assert.equal(gg.modal, true, 'G in the Graph Editor runs Move modally');
move(500, 750);
click();
assert.deepEqual(anim.fcurves(ob)[0].keys.map((k) => Math.round(k.co[0])), [11, 21], 'the keys moved 10 frames');

// A drag from empty space is Blender's box gesture (wm_gesture_ops.cc), drawn by the page as the window gives it, which
// selects the keys inside it when the button comes up.
const selected = () => anim.fcurves(ob)[0].keys.map((k) => k.select[1]);
window.event('keydown', [0], { code: 'AltLeft', key: 'Alt' });
key('KeyA', 'a');
window.event('keyup', [0], { code: 'AltLeft', key: 'Alt' });
assert.deepEqual(selected(), [false, false], 'Alt A deselects the keys');
move(290, 720);
window.event('buttondown', [0]);
move(300, 730);
move(330, 780);
assert.deepEqual(window.gestures, [{ type: 'BOX', rect: [290, 720, 330, 780] }], 'the box runs from the press to the pointer');
window.event('buttonup', [0]);
assert.deepEqual(window.gestures, [], 'the box ends with the button');
assert.deepEqual(selected(), [true, false], 'the key inside the box is selected');
graph.dispose();

// A Text Editor in its place: Alt S matches text.save, an operator the page runs, so the event goes to the page and stops
// there, as Blender's handled item would, instead of falling through to text.insert, which would type the letter.
const SPACE_TEXT = 9;
setContextPointer(main.C);
window.space = 'TEXT_EDITOR';
const textArea = window.area(SPACE_TEXT);
textArea.layout(bottom, { [RGN_TYPE_WINDOW]: bottom });
const text = blendData().texts.new('Text');
pointerStruct(structFind('Area'), 0, textArea.pointer).spaces.active.text = text;
move(400, 750);
key('KeyA', 'a');
window.event('keydown', [0], { code: 'AltLeft', key: 'Alt' });
const save = window.event('keydown', [0], { code: 'KeyS', key: 's', text: 's' });
window.event('keyup', [0], { code: 'KeyS', key: 's' });
window.event('keyup', [0], { code: 'AltLeft', key: 'Alt' });
assert.equal(text.as_string(), 'a', 'Alt S types nothing');
assert.deepEqual(save.unhandled.map(({ type, value, modifier }) => [type, value, modifier]), [['S', 'PRESS', 4]], 'Alt S goes to the page');
textArea.free();

// The window's timers run when it ticks: a Properties editor's panel closed animates (a timer and a modal panel
// handler, as in Blender) until its time is up.
const SPACE_PROPERTIES = 4, RGN_TYPE_NAV_BAR = 9;
const properties = new AnimArea(main, SPACE_PROPERTIES);
properties.layout(RGN_TYPE_NAV_BAR, 0, 0, 30, 600);
properties.layout(RGN_TYPE_WINDOW, 30, 0, 270, 600);
const drawPanels = () => properties.inContext(RGN_TYPE_WINDOW, (C) => regionPanels(C));
drawPanels();
properties.inContext(RGN_TYPE_WINDOW, (C) => panelClosedSet(C, 'OBJECT_PT_transform', true));
drawPanels();
properties.layout(RGN_TYPE_WINDOW, 30, 0, 200, 300);
drawPanels();
assert.equal(window.pending, true, 'the panels animate');
for (let i = 0; i < 10 && window.pending; i++) {
  await new Promise((resolve) => setTimeout(resolve, 100));
  window.tick();
}
assert.equal(window.pending, false, 'the animation ends, its timer and handler gone');
properties.dispose();

// A macro runs its steps too, though the page has one of them for itself (Move, above): Shift D duplicates once, and the
// duplicate follows the pointer until a click.
window.space = 'VIEW_3D';
const objects = () => blendData().objects.length;
const before = objects();
move(700, 250);
window.event('keydown', [0], { code: 'ShiftLeft', key: 'Shift' });
const duplicated = key('KeyD', 'D');
window.event('keyup', [0], { code: 'ShiftLeft', key: 'Shift' });
assert.equal(duplicated.modal, true, 'Shift D moves the duplicate');
assert.deepEqual(duplicated.unhandled, [], 'the macro handles it');
click();
assert.equal(objects(), before + 1, 'one duplicate');

// The screens of Blender's startup file and templates as data (screens.json): one area of each type shows on them in
// turn and takes what each gives it, but for the data-blocks and regions this Main lacks and what its region's size gives.
// Back on a screen it is as it was left there, also once a project gives the settings back.
{
  const near = (a, b) => (Array.isArray(a) ? Array.isArray(b) && a.every((v, i) => near(v, b[i])) : typeof a === 'number' ? Math.abs(a - b) < 1e-4 : a === b);
  const missing = (path, value) => (Array.isArray(value) && typeof value[0] === 'string') || /HUD|zoom_percentage|frame_current$/.test(path);
  // A view fitted to another size than the screen's region had (its width and height, area-settings.js).
  const fitted = (path, value, got) => path.endsWith('.view') && !!got && [8, 9].some((i) => got[i] !== value[i]);
  const shared = {}, wrong = [], view = { viewmat: TOP.viewmat, winmat: TOP.winmat, persp: true };
  const areaOf = (uiType) => shared[uiType] ??= (() => {
    const { spacetype, subtype } = editorTypes().find((type) => type.uiType === uiType), area = window.area(spacetype, subtype);
    const inArea = (fn) => area.inContext(RGN_TYPE_WINDOW, (C) => withContextArea(C, fn)), made = { area, inArea, place: screenSettings(inArea) };
    area.layout(rect, { [RGN_TYPE_WINDOW]: rect });
    if (uiType === 'VIEW_3D') area.view3d = view;
    area.refresh();
    return made;
  })();
  for (const [template, workspaces] of Object.entries(screens)) for (const { name, areas } of workspaces) areas.forEach(({ ui_type, space = {} }, slot) => {
    const uiType = ui_type === 'UV' ? 'IMAGE_EDITOR' : ui_type, { area, inArea, place } = areaOf(uiType);
    place({ id: uiType, screen: `${template}:${name}:${slot}`, space });
    // Its regions' polls and its refresh, which set a region up anew, leave them.
    area.regionsShown(areaRegions(area.pointer).map(({ type }) => type));
    area.refresh();
    const now = inArea(areaSettings);
    for (const [path, value] of Object.entries(space)) if (!missing(path, value) && !fitted(path, value, now[path]) && !near(value, now[path])) wrong.push([name, ui_type, path, value, now[path]]);
    const shelf = now['regions.ASSET_SHELF.shown'];
    if (shelf !== undefined && shelf !== !!space['regions.ASSET_SHELF.shown']) wrong.push([name, ui_type, 'its asset shelf shows', shelf]);
    const toolHeader = space['regions.TOOL_HEADER.shown'], setting = inArea((area) => area.spaces.active.show_region_tool_header);
    if (toolHeader !== undefined && setting !== toolHeader) wrong.push([name, ui_type, 'show_region_tool_header', toolHeader, setting]);
    if (now.menus !== (space.menus ?? true)) wrong.push([name, ui_type, 'menus', space.menus ?? true, now.menus]);
  });
  assert.deepEqual(wrong, [], 'an area takes what a screen gives it');
  const { inArea, place } = areaOf('DOPESHEET'), [first, second] = ['first', 'second'].map((screen) => ({ id: 'DOPESHEET', screen, space: { mode: 'ACTION' } }));
  place(first);
  inArea((area) => { area.spaces.active.mode = 'GPENCIL'; });
  place(second);
  assert.equal(inArea((area) => area.spaces.active.mode), 'ACTION', 'another screen has its own');
  keepAreas(JSON.parse(JSON.stringify(keptAreas())));
  place(first);
  assert.equal(inArea((area) => area.spaces.active.mode), 'GPENCIL', 'and back on the first it is as it was');
  Object.values(shared).forEach(({ area }) => area.free());
}

// Every editor type of Blender's opens as an area with each of its regions drawing or laying out, but those the page
// draws itself, and closes; so does the next one of its type.
const DRAWN_BY_PAGE = { VIEW_3D: [RGN_TYPE_WINDOW], OUTLINER: [RGN_TYPE_WINDOW], ShaderNodeTree: [RGN_TYPE_WINDOW] };
const LAID_OUT = { [RGN_TYPE_HEADER]: regionHeader, [RGN_TYPE_TOOLS]: regionPanels, [RGN_TYPE_UI]: regionPanels };
const full = { x: 0, y: 0, width: 1600, height: 900 };
const types = editorTypes(), used = new Set(Object.values(screens).flat().flatMap(({ areas }) => areas.map((area) => area.ui_type)));
assert.deepEqual([...used].filter((uiType) => !types.some((type) => type.uiType === uiType)), [], 'Blender lists every editor its workspaces have');
for (const { uiType, spacetype, subtype } of types) {
  for (const time of ['first', 'second']) {
    const area = window.area(spacetype, subtype), regions = areaRegions(area.pointer);
    assert.ok(regions.length > 1, `${uiType}: its regions`);
    area.regionsShown(regions.map(({ type }) => type));
    area.layout(full, Object.fromEntries(regions.map(({ type }, i) => [type, { x: 0, y: i * 60, width: 600, height: type === RGN_TYPE_WINDOW ? 400 : 60 }])));
    area.refresh();
    for (const { type } of regions) {
      if (DRAWN_BY_PAGE[uiType]?.includes(type)) continue;
      const { draw } = area.draw(type), wrong = draw?.find(({ color = [], inner = [], outline = [] }) => [color, inner, outline].flat().some((v) => !(v >= 0 && v <= 1)));
      assert.ok(draw && !wrong, `${uiType}: region ${type} draws, the ${time} time, in colors (${JSON.stringify(wrong)})`);
    }
    // Laying out its headers and panels tags no other area: each redraw of the whole window would lay them out again.
    window.tick();
    for (const { type } of regions) LAID_OUT[type] && area.inContext(type, LAID_OUT[type]);
    assert.ok(window.tick().redraw.every(([tagged]) => tagged === area.pointer), `${uiType}: its layouts redraw no other area`);
    if (uiType === 'VIEW_3D') {
      area.ensureTool();
      const icon = area.inContext(RGN_TYPE_TOOL_HEADER, regionHeader).flatMap(buttonsOf).find((button) => button.icon?.startsWith('tools/'));
      assert.equal(icon?.w, 1, "a number a script passes is brought into its parameter's range: the icon's scale of 0.5, whose least is 1");
    }
    area.free();
  }
}
window.tick();

// Blender's Sequencer: strips draw their bodies (sequencer_strips_batch.cc) and its preview the frame, a text strip's
// text included, which Blender's own font code draws.
await datafiles;
files.set('/ramp.png', new Uint8Array(await readFile(new URL('./fixtures/images/ramp.png', import.meta.url))));
const sequencer = types.find(({ uiType }) => uiType === 'SEQUENCE_EDITOR'), strips = window.area(sequencer.spacetype, sequencer.subtype);
const script = (fn) => strips.inContext(RGN_TYPE_WINDOW, (C) => inPythonContext(C, () => fn(contextStruct())));
script(({ workspace, scene, space_data: space }) => {
  workspace.sequencer_scene = scene;
  space.view_type = 'SEQUENCER_PREVIEW';
  const made = scene.sequence_editor_create().strips, color = made.new_effect('Color', 'COLOR', 1, 1, 50);
  color.color = [1, 0, 0];
  made.new_effect('Text', 'TEXT', 2, 1, 50).text = 'MMMM';
  // A picture's strip, whose thumbnail's job would wait for itself on one thread.
  made.new_image('Picture', '/ramp.png', 3, 60);
  scene.view_settings.view_transform = 'Standard';
});
const widths = Object.fromEntries(areaRegions(strips.pointer).map(({ type, units }) => [type, units]));
assert.deepEqual([widths[RGN_TYPE_CHANNELS], widths[RGN_TYPE_UI]], [8, 18.2], 'its side regions have the widths Blender prefers');
const seen = { x: 0, y: 0, width: 800, height: 400 };
strips.regionsShown([RGN_TYPE_WINDOW, RGN_TYPE_PREVIEW]);
strips.layout({ ...seen, height: 800 }, { [RGN_TYPE_WINDOW]: seen, [RGN_TYPE_PREVIEW]: { ...seen, y: 400 } });
strips.refresh();
// A strip's thumbnail is asked for once its picture was rendered.
script(({ scene, space_data: space }) => { space.timeline_overlay.thumbnail_display_style = 'STRIP_ENDS'; scene.frame_set(60); });
strips.draw(RGN_TYPE_PREVIEW);
script(({ scene }) => { scene.frame_set(1); [...scene.sequence_editor.strips_all].forEach((strip) => { strip.select = true; }); });
const timeline = strips.draw(RGN_TYPE_WINDOW).draw, bodies = timeline.filter(({ op, inner }) => op === 'roundbox' && inner[3] > 0);
assert.ok(bodies.some(({ inner }) => inner[0] > 0.9 && inner[1] < 0.1), `the color strip's band is its color (${JSON.stringify(bodies.map(({ inner }) => round(inner)))})`);
assert.ok(timeline.some(({ op, outline, inner }) => op === 'roundbox' && inner[3] === 0 && outline[3] > 0), 'selected strips have their outlines');
const previewed = (settings = {}) => {
  script(({ space_data: space }) => { Object.assign(space, settings); });
  return strips.draw(RGN_TYPE_PREVIEW).draw;
};
const colorsOf = ({ pixels }) => new Set(Array.from({ length: pixels.length / 4 }, (_, i) => pixels.slice(i * 4, i * 4 + 3).join(' ')));
previewed();
const [checker, frame] = previewed().filter(({ op }) => op === 'image');
assert.ok(frame && colorsOf(checker).size === 2, 'the preview draws the frame over a checkerboard');
const colors = colorsOf(frame);
assert.ok(colors.has('255 0 0') && colors.has('255 255 255'), `the red strip under the white text (${[...colors].slice(0, 8)})`);
for (const settings of [{ preview_channels: 'COLOR' }, { show_overexposed: 80 }]) {
  const [black, over] = previewed(settings).filter(({ op }) => op === 'image' || op === 'roundbox');
  assert.ok(black.inner?.join() === '0,0,0,1' && over.op === 'image', `the frame is over black (${JSON.stringify(settings)})`);
}
// The Sample tool shows the color under the pointer over the preview until its button is released (ED_imbuf_sample_draw).
script(({ space_data: space }) => { space.view_type = 'PREVIEW'; });
strips.regionsShown([RGN_TYPE_PREVIEW]);
strips.layout(seen, { [RGN_TYPE_PREVIEW]: seen });
strips.refresh();
strips.inContext(RGN_TYPE_PREVIEW, () => main.run('wm.tool_set_by_id', { name: 'builtin.sample' }));
window.space = 'SEQUENCE_EDITOR';
window.tick();
move(400, 200);
window.event('buttondown', [0]);
const sampled = () => previewed().some(({ op, text }) => op === 'text' && text.includes('R:'));
assert.ok(sampled(), 'the Sample tool shows the color');
window.event('buttonup', [0]);
assert.ok(!sampled(), 'and stops with the button');
strips.free();

console.log('window manager: G, mouse moves and a click move an object in a 3D View and keys in a Graph Editor through Blender\'s own handlers');
