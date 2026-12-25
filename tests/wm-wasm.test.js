// Blender's window manager in the module: browser input as GHOST events into Main's window, whose 3D View area runs
// Blender's own keymaps (loaded from Blender's keyconfig data) and its modal transform handler. G moves the selected
// object with the mouse until a click confirms, as in Blender. A top orthographic view of 100 pixels per unit. Then a
// Graph Editor area of the same window moves keys the same way.
import assert from 'node:assert/strict';
import { BlenderMain } from '../src/bmesh/bmesh-wasm.js';
import { blendData, pointerStruct, setContextPointer, structFind } from '../src/python/bpy_rna.js';
import '../src/python/bpy_interface.js';
import { provided } from '../src/port/wasm.js';
import { Window, Area, loadKeyconfig, SPACE_VIEW3D, RGN_TYPE_WINDOW, RGN_TYPE_HEADER, RGN_TYPE_TOOLS, RGN_TYPE_UI } from '../src/windowmanager/wm-window.js';
import { BlenderAnimation, animatedProperty } from '../src/blenkernel/animation/anim-blender.js';
import { AnimArea, SPACE_GRAPH } from '../src/editors/animation/anim-area.js';
import { regionHeader, regionPanels, panelClosedSet } from '../src/editors/interface/ui-tree.js';
import { operatorFailures, pollOperator, registerOperator, registerOperators, windowRuns } from '../src/windowmanager/wm-operators.js';
import { areaRegions, editorTypes } from '../src/editors/screen/editor-types.js';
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

// A function the module lacks (the depth under the pointer, view3d.view_center_pick without its policy row) is a failure
// of the operator the press ran, which is withheld from then on, and the window goes on.
delete policy['view3d.view_center_pick'];
window.allow([]);
window.space = 'VIEW_3D';
move(700, 500);
window.event('keydown', [0], { code: 'AltLeft', key: 'Alt' });
window.event('buttondown', [1]);
window.event('buttonup', [1]);
window.event('keyup', [0], { code: 'AltLeft', key: 'Alt' });
assert.deepEqual([...new Set(operatorFailures.map(({ id, space, kind }) => `${id} ${space} ${kind}`))], ['view3d.view_center_pick VIEW_3D gap'], 'the gap names its operator');
assert.equal(windowRuns('view3d.view_center_pick', 'VIEW_3D'), false, 'which is withheld');

// Code of Blender's that stops (Zoom Region, at the end of its box, where that depth would be read) ends its event only:
// the operator is named and withheld, its box and handler are gone, and the next key runs as ever.
delete policy['view3d.zoom_border'];
provided._ZN7blender19GPU_viewport_createEv = () => { throw new WebAssembly.RuntimeError('unreachable'); };
window.allow([]);
window.space = 'VIEW_3D';
window.event('keydown', [0], { code: 'ShiftLeft', key: 'Shift' });
key('KeyB', 'B');
window.event('keyup', [0], { code: 'ShiftLeft', key: 'Shift' });
window.event('buttondown', [0]);
move(800, 600);
assert.throws(() => window.event('buttonup', [0]), /unreachable/, 'the page is told');
delete provided._ZN7blender19GPU_viewport_createEv;
assert.deepEqual([operatorFailures.at(-1).id, operatorFailures.at(-1).kind], ['view3d.zoom_border', 'trap'], 'the trap names its operator');
assert.deepEqual([window.modalOperator, window.gestures, windowRuns('view3d.zoom_border', 'VIEW_3D')], [null, [], false], 'which is over and withheld');
assert.equal(key('KeyG', 'g').modal, true, 'the window goes on');
key('Escape', 'Escape');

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
      assert.ok(area.draw(type).draw, `${uiType}: region ${type} draws, the ${time} time`);
    }
    // Laying out its headers and panels tags no other area: each redraw of the whole window would lay them out again.
    window.tick();
    for (const { type } of regions) LAID_OUT[type] && area.inContext(type, LAID_OUT[type]);
    assert.ok(window.tick().redraw.every(([tagged]) => tagged === area.pointer), `${uiType}: its layouts redraw no other area`);
    area.free();
  }
}
window.tick();

console.log('window manager: G, mouse moves and a click move an object in a 3D View and keys in a Graph Editor through Blender\'s own handlers');
