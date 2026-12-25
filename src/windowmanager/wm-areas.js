// Blender's window as the page runs it: one way to run it (an event, a tick, a gizmo's operator) for every editor, and
// the page's editors that are Blender's own areas (editors/screen/blender-area.js). The window takes the input over
// those, each laid out from its elements first, and they redraw the regions Blender tagged. What Blender leaves
// unhandled goes to the page's keymaps with the area's own first (areaKeys).
import { RGN_TYPE_HEADER, Window, configureWindow, windowConfigured } from './wm-window.js';
import { blenderMain, blenderModule, datafiles, newOperator } from '../bmesh/bmesh-wasm.js';
import { contextStruct, pointerOf } from '../python/bpy_rna.js';
import { drawGestures } from './wm-gestures.js';
import { provided } from '../port/wasm.js';
import { moves, spaceOf } from './wm-operators.js';
import './wm-clipboard.js';

const hosts = new Set(), watchers = new Set(), layouts = new Set();
let window = null, active = null, taken = null, pointer = [0, 0];
// The pointer in the page where the window's last event had it.
export const windowPointer = () => pointer;

// host: { element, area, context: its context area (wm-operators.js inArea), layout(), redraw(regions),
// finished(operators), ran?(): after an operator ended or went on in it, keys(event), button?(native): whether a press was
// of a button its drawing made, which it pressed, takes?(native): whether Blender's window takes an event over the element (by default
// every one), window: whether it is in a window of its own }.
export function registerArea(host) {
  hosts.add(host);
  return () => { hosts.delete(host); if (active === host) active = null; if (lastArea === host.context) lastArea = null; };
}
// fn(redraw) after each run of the window, with the regions Blender tagged ([area, regiontype] pairs), for regions of
// areas that are not Blender's editors (a 3D View's).
export function watchRedraws(fn) {
  watchers.add(fn);
  return () => watchers.delete(fn);
}
// fn() before each event of the window, for areas that are not Blender's editors to lay themselves out: one left where it
// was drawn last would take the events of the editor there now.
export const watchLayout = (fn) => layouts.add(fn);
export const blenderWindow = () => (window ??= new Window(blenderMain()));

// What the page does around a run (blender-operators.js): begin() makes the scene Main's before an operator may start,
// view({ moving }) draws what a running one did and end({ moving }) what an ended one did (`moving`: elements moved only),
// keying(run) takes the keys it inserted, commit(group) makes an undo step
// (`group`: the operator whose runs in a row are one), undoStep() is Blender's active one, notify(text)
// shows a running operator's status, and popup(popup, area) opens the popup or menu one asked for.
let page = { undo() {}, begin() {}, view() {}, end() {}, keying: (run) => run(), commit() {}, undoStep: () => 0, notify() {}, popup() {} };
export const setWindowHost = (host) => { page = host; };

const { exports: x } = blenderModule;
const OPTYPE_UNDO_GROUPED = 1 << 10, grouped = new Map();
function undoGroup(idname) {
  if (!grouped.has(idname)) {
    const op = newOperator(idname);
    grouped.set(idname, !!(x.operator_type_flag(op) & OPTYPE_UNDO_GROUPED));
    x.operator_free(op);
  }
  return grouped.get(idname) ? idname : undefined;
}

// The operator the window runs modally: { idname }, or null.
let modal = null;
export const windowModal = () => modal;

// Runs run(window) in an area (its context area; by default the last run's) and does what the result asks, in every
// editor alike: the tagged regions drawn, the scene viewed, one undo step when an operator that makes one finished, its
// popup opened. acting: whether an operator may start (a pointer's move starts none); status(): the running operator's
// header text. Returns Window.event's result.
let lastArea = null;
export function runWindow(run, { area = lastArea, acting = true, status = () => '' } = {}) {
  const w = blenderWindow(), ran = modal;
  configureWindow(w);
  // Without an area what the window may run stays; the first run's is the 3D View's.
  if (area || w.allowed === undefined) w.space = spaceOf(area);
  lastArea = area;
  if (acting && !ran) page.begin();
  const step = page.undoStep();
  let result;
  try {
    if (acting || ran) page.keying(() => { result = run(w); });
    else result = run(w);
  } catch (error) {
    modal = null;
    drawGestures([]);
    page.notify('');
    // What the scene shows after a trap may fail as well: the first error tells.
    try { page.end({}); } catch {}
    throw error;
  }
  const { redraw, finished, popup } = result;
  modal = result.modal ? { idname: w.modalOperator } : null;
  const mine = hosts.has(active) && active.context === area ? active : null;
  for (const host of hosts) {
    const regions = redraw.filter(([pointer]) => pointer === host.area.pointer).map(([, region]) => region);
    if (regions.length || (host === mine && finished.length)) host.redraw(regions);
  }
  for (const fn of watchers) fn(redraw);
  // Operators that push their own undo steps (sculpt and paint strokes, an import from its File Browser) are not flagged
  // OPTYPE_UNDO, or not listed.
  const stepped = page.undoStep() !== step;
  if (acting || ran || modal || finished.length || stepped) {
    const moving = moves(ran?.idname) || moves(modal?.idname);
    if (modal) page.view({ moving });
    else page.end({ moving });
    if (modal) page.notify(status());
    else if (ran || finished.length) page.notify('');
    if (modal || ran || finished.length) mine?.ran?.();
    if (finished.length) mine?.finished(finished);
    const steps = finished.filter(({ undo }) => undo);
    if (stepped || steps.length) page.commit(steps.length === 1 ? undoGroup(steps[0].idname) : undefined);
  }
  if (modal || ran) drawGestures(modal ? w.gestures : []);
  if (popup) page.popup(popup, area);
  ticking();
  return result;
}

// After a button of one of these editors changed Blender's data: the scene shows it, as one undo step.
// `ran`: what the editor does with the change first (runWindow's order).
export function edited(ran = () => {}) {
  page.end({});
  ran();
  page.commit();
}

// Blender's redo panel changed a property of the last operator (ED_undo_operator_repeat_cb_evt): the page undoes it and runs it
// again in the panel's area, once the button's functions have returned.
let repeating = false;
provided.page_operator_repeat = () => {
  const area = pointerOf(contextStruct().area)[2];
  if (repeating) return;
  repeating = true;
  queueMicrotask(() => {
    repeating = false;
    page.undo();
    runWindow((w) => w.repeat(area));
  });
};
export const clearRedo = () => blenderWindow().clearRedo();

// Every area drawn again whole, after a change of what all of them show or an undo step that brought other data (ED_undo's NC_WINDOW).
export const redrawAreas = () => { for (const host of hosts) host.redraw([RGN_TYPE_HEADER]); };

const hostOf = (native) => [...hosts].find((host) => host.element.contains(native.target) && (host.takes?.(native) ?? true));
export const takes = (native) => !!hostOf(native);
// Whether an event is over an area in a window of its own (the File Browser's), whose events the page never gets.
export const keeps = (native) => !!hostOf(native)?.window;

// The color the page shows at a pixel, for Blender's eyedropper: what is there drawn from the bottom up, a canvas's pixel,
// a drawn region's shape or an element's background. An icon is a mask, which colors only part of its element.
provided.wm_page_color = (px, py, out) => {
  const ctx = new OffscreenCanvas(1, 1).getContext('2d');
  for (const element of document.elementsFromPoint(px, py).reverse()) {
    const { fill, backgroundColor, maskImage } = getComputedStyle(element);
    if (element instanceof HTMLCanvasElement) {
      const { left, top, width, height } = element.getBoundingClientRect(), scale = [element.width / width, element.height / height];
      ctx.drawImage(element, (px - left) * scale[0], (py - top) * scale[1], 1, 1, 0, 0, 1, 1);
    } else if (maskImage === 'none') {
      ctx.fillStyle = 'transparent';
      ctx.fillStyle = element instanceof SVGGeometryElement ? fill : backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
    }
  }
  new Float32Array(blenderModule.exports.memory.buffer, out >>> 0, 3).set([...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((value) => value / 255));
};

// Every area where the page shows it now, before an event: one left at its place on another screen would take it.
export function layoutAreas() {
  blenderWindow().size = { width: innerWidth, height: innerHeight };
  for (const layout of layouts) layout();
  for (const host of hosts) host.layout();
}

export function send(native, kind, data, strings) {
  active = hostOf(native);
  taken = native;
  if (native.clientX !== undefined) pointer = [native.clientX, native.clientY];
  layoutAreas();
  if (kind === 'buttondown' && !modal && active.button?.(native)) return { redraw: [], finished: [], unhandled: [], popup: null, modal: false };
  // At the time the browser took the event, as GHOST's events carry the system's: a double click is timed by them.
  return runWindow((w) => w.event(kind, data, strings, native.timeStamp), { area: active.context, acting: kind !== 'pointermove', status: () => active?.area.status ?? '' });
}

// The window's queued events, timers and notifiers handled now (an event added outside the page's input: a file
// dialog's choice, wm-fileselect.js).
export function tick() {
  const jobsRan = blenderWindow().jobsRun, result = runWindow((w) => w.tick(), { acting: false });
  // An operator whose job ended (a bake) sees it at its next event, which in Blender the mouse gives.
  return jobsRan && modal && !blenderWindow().jobsRun ? runWindow((w) => w.stir(), { acting: false }) : result;
}
// The window's timers (panel animations, operators' timers, jobs) and notifiers run each animation frame while it has any.
// None before the page has read the Preferences and loaded the key configuration with them (main.js).
let frame = 0;
export function ticking() {
  if (frame || !windowConfigured(blenderWindow()) || !blenderWindow().pending || typeof requestAnimationFrame === 'undefined') return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    tick();
  });
}
// The Essentials' files arrive after the page starts, and a tree type's as its editor shows: what listed them before does again.
export const essentialsChanged = () => {
  x.wm_essentials_changed(blenderWindow().C);
  ticking();
};
datafiles.then(essentialsChanged);
// The keymaps of the area an event Blender's window left unhandled came from.
// By the event, not its target: a redraw replaces what a region drew, the element under the pointer with it.
const ofArea = (event) => !!active && event.native === taken;
export const areaKeys = (event) => ofArea(event) && active.keys(event);
// A layer of the 3D View's keymaps, which an event over one of those areas never reaches.
export const outsideAreas = (keys) => (event) => !ofArea(event) && keys(event);
