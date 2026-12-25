// Edits of curves, surfaces and texts in Edit Mode against Blender 5.2's (tools/blender-reference/curve-fixtures.py):
// the edit data after every curve, surface and font operator (operators.json) and after the same clicks, drags and keys in
// the 3D View of Blender's window (events.json). Run by editmode-main.test.js.
import fs from 'node:fs';
import '../src/windowmanager/wm-clipboard.js';
import { CurveObject } from '../src/blenkernel/curve/curve.js';
import { files } from '../src/port/wasm.js';
import { contextStruct } from '../src/python/bpy_rna.js';
import { RGN_TYPE_WINDOW } from '../src/windowmanager/wm-window.js';
import { selectPoints } from './edit-main.js';

const read = (file) => JSON.parse(fs.readFileSync(new URL(`./fixtures/curves/${file}`, import.meta.url)));
const BUTTONS = { LEFTMOUSE: 0, RIGHTMOUSE: 2 };
const KEYS = { LEFT_SHIFT: ['ShiftLeft', 'Shift'], LEFT_CTRL: ['ControlLeft', 'Control'], LEFT_ALT: ['AltLeft', 'Alt'], ESC: ['Escape', 'Escape'], RET: ['Enter', 'Enter'],
  SPACE: ['Space', ' '], BACK_SPACE: ['Backspace', 'Backspace'], DEL: ['Delete', 'Delete'], END: ['End', 'End'], RIGHT_ARROW: ['ArrowRight', 'ArrowRight'],
  DOWN_ARROW: ['ArrowDown', 'ArrowDown'], ZERO: ['Digit0', '0'], TWO: ['Digit2', '2'], THREE: ['Digit3', '3'] };

// The data in the fixture's terms (curve-fixtures.py edit_state), and where it differs.
const pointState = (p) => (p.handle_left ? [...p.handle_left, ...p.co, ...p.handle_right, p.handle_left_type, p.handle_right_type, p.select_left_handle,
  p.select_control_point, p.select_right_handle, p.radius, p.tilt, p.weight_softbody, p.hide] : [...p.co, p.select, p.radius, p.tilt, p.weight_softbody, p.hide]);
function editState(main, ob) {
  const curve = new CurveObject(ob.type, ob.name, ob.as_pointer(), main);
  if (ob.type === 'FONT') {
    const { body, pos, selstart, selend, boxes, format } = curve.text;
    return { body, pos, selstart, selend, boxes, format, font: ob.data.font.name };
  }
  const { splines, active } = curve.splines;
  return { active, texspace: [[...ob.data.texspace_location], [...ob.data.texspace_size]],
    splines: splines.map((s) => ({ type: s.type, cyclic: [!!(s.flagu & 1), !!(s.flagv & 1)], size: [s.point_count_u, s.point_count_v], smooth: !!(s.flag & 1),
      order: [s.order_u, s.order_v], resolution: s.resolution_u, hide: s.hide, points: (s.bezier_points ?? s.points).map(pointState) })) };
}
function difference(a, b, path = '') {
  if (typeof b === 'number') return typeof a === 'number' && Math.abs(a - b) <= 2e-4 ? null : `${path} is ${a}, Blender ${b}`;
  if (!b || typeof b !== 'object') return a === b ? null : `${path} is ${JSON.stringify(a)}, Blender ${JSON.stringify(b)}`;
  if (Array.isArray(b) && a?.length !== b.length) return `${path} has ${a?.length}, Blender ${b.length}`;
  for (const key of Object.keys(b)) {
    const found = difference(a?.[key], b[key], `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

//   main, window, area: Main, its window and a 3D View's area in it, whose active tool the cases set; the scene is cleared.
// Returns how many cases ran and those that differ.
export function replayCurveEdits({ main, window, area }) {
  const run = (idname, props) => main.run(idname, props), activeObject = () => contextStruct(main.C).object, failed = [];
  const { operators, scenes } = read('operators.json'), { view, cases: events } = read('events.json');
  const FILES = { TEXT_FILE: '/text.txt', FONT_FILE: '/blender/datafiles/fonts/DejaVuSansMono.woff2' };
  files.set(FILES.TEXT_FILE, new TextEncoder().encode('from a file\nand more'));
  function edited(scene, selected) {
    if (activeObject() && activeObject().mode !== 'OBJECT') run('object.mode_set', { mode: 'OBJECT' });
    run('object.select_all', { action: 'SELECT' });
    run('object.delete');
    for (const [idname, props] of scenes[scene]) run(idname, props);
    const ob = activeObject();
    selectPoints(ob, selected);
    return ob;
  }
  const attempt = (name, { scene, select, result, other = [] }, act) => {
    try {
      const ob = edited(scene, select);
      act();
      main.evaluate();
      const others = [...contextStruct(main.C).scene.objects].filter((o) => o !== ob).map((o) => editState(main, o).splines);
      const problem = difference(editState(main, ob), result) ?? difference(others, other, 'separated');
      if (problem) failed.push(`${name}: ${problem}`);
    } catch (error) {
      failed.push(`${name}: ${error.message ?? error}`);
    }
  };
  for (const [name, c] of Object.entries(operators)) attempt(name, c, () => {
    for (const [idname, { filepath, ...props }] of c.steps) if (!run(idname, filepath ? { ...props, filepath: FILES[filepath] } : props).status) throw new Error(`${idname} does not poll`);
  });

  const rect = { x: 0, y: 0, width: view.winx, height: view.winy };
  window.size = rect;
  let time = performance.now();
  const input = (kind, data, strings) => { window.event(kind, data, strings, time += 10); main.evaluate(); };
  const send = (type, value, x, y, text) => (type === 'MOUSEMOVE' ? input('pointermove', [x, view.winy - 1 - y])
    : type in BUTTONS ? input(value === 'PRESS' ? 'buttondown' : 'buttonup', [BUTTONS[type]])
      : input(value === 'PRESS' ? 'keydown' : 'keyup', [0], { code: KEYS[type]?.[0] ?? `Key${type}`, key: text ?? KEYS[type]?.[1] ?? type.toLowerCase(), text }));
  for (const [name, c] of Object.entries(events)) attempt(`input ${name}`, c, () => {
    area.layout(rect, { [RGN_TYPE_WINDOW]: rect });
    area.view3d = view;
    area.inContext(RGN_TYPE_WINDOW, () => run('wm.tool_set_by_id', { name: c.tool ?? 'builtin.select' }));
    time += 1000;
    for (const [type, ...given] of c.events) (type.includes('.') ? run(type, given[0]) : send(type, ...given));
  });
  return { ran: Object.keys(operators).length + Object.keys(events).length, failed };
}
