// Blender's window manager in the module (tools/blender-port/wasm/wm-api.cc): Main's window, whose screen holds the
// editors' areas, and the browser as GHOST's system. The page lays the areas out and gives their rectangles, one way;
// its input becomes GHOST's events, which Blender's own event system handles with Blender's keymaps, modal handlers,
// macros and gestures. Each event returns the regions Blender tagged for redrawing.
import { blenderModule, newOperator } from '../bmesh/bmesh-wasm.js';
import { contextStruct, inPythonContext, pointerOf, registerClass } from '../python/bpy_rna.js';
import { lenient, provided } from '../port/wasm.js';
import { parseRecording } from '../editors/interface/region-draw.js';
import { moduleOperators } from '../python/bpy_interface.js';
import { setKeyconfigSource, setModalKeymaps, keymapsChanged, matchesKey } from './keyconfig.js';
import { keyType } from './input/keymap.js';
import { operatorFailed, operatorsRevision, pageTakes, windowRuns } from './wm-operators.js';

const { exports: x, withArrays, withString, cString } = blenderModule;
// The space type whose events the window handles (Window.space), and whether the page takes the event of a keymap item
// of an operator the window does not run there (wm-api.cc).
let eventSpace = 'VIEW_3D';
provided.wm_page_operator = (idname) => pageTakes(cString(idname), eventSpace);

// Blender's space and region types (eSpace_Type, eRegion_Type).
export const SPACE_VIEW3D = 1, SPACE_IMAGE = 6, SPACE_INFO = 7, SPACE_SEQ = 8, SPACE_ACTION = 12, SPACE_NODE = 16, SPACE_CLIP = 20;
export const RGN_TYPE_WINDOW = 0, RGN_TYPE_HEADER = 1, RGN_TYPE_CHANNELS = 2, RGN_TYPE_UI = 4, RGN_TYPE_TOOLS = 5, RGN_TYPE_TOOL_PROPS = 6, RGN_TYPE_PREVIEW = 7, RGN_TYPE_EXECUTE = 10, RGN_TYPE_FOOTER = 11, RGN_TYPE_TOOL_HEADER = 12;
export const RGN_TYPE_ASSET_SHELF = 14, RGN_TYPE_ASSET_SHELF_HEADER = 15, RGN_TYPE_SCRUBBING = 16;
// The browser's input as wm_event takes it (BrowserEvent in wm-api.cc).
const KINDS = { pointermove: 0, buttondown: 1, buttonup: 2, wheel: 3, trackpad: 4, keydown: 5, keyup: 6 };
// The values of a press an event may be handled with: a click comes of the release, a drag of the pointer's move.
const PRESS_VALUES = Object.fromEntries(Object.entries({ pointermove: ['CLICK_DRAG'], buttondown: ['PRESS', 'DOUBLE_CLICK'], buttonup: ['RELEASE', 'CLICK'],
  keydown: ['PRESS', 'DOUBLE_CLICK'], keyup: ['RELEASE', 'CLICK'] }).map(([kind, values]) => [kind, ['ANY', ...values]]));
const BUTTONS = ['leftmouse', 'middlemouse', 'rightmouse', 'button4mouse', 'button5mouse'];

// A key configuration preset (presets/keyconfig) loaded as bpy.utils.keyconfig_set executes its file: as __main__,
// its Prefs class registered (Blender.py's), then its load(), which makes the key configuration of its name from its
// keymap data (generate_keymaps with the Preferences' and its Prefs' settings) through bl_keymap_utils.io; then made
// the active one. The tree runs a compiled preset's module once, at load, before the keymap data module its execfile
// names was loaded, so that binding is made here and the __main__ block run here.
const PRESET_DATA = { Blender: ['blender_default', 'blender_default.py'], Industry_Compatible: ['industry_compatible', 'industry_compatible_data.py'] };
const presetsRegistered = new Set();
// fn(context) with bpy.context Main's window manager's, whatever context Python draws or runs in (a Preferences
// change reloads the key configuration from inside a button's update).
const inContext = (C, fn) => inPythonContext(C, () => fn(contextStruct(C)));
export function keyconfigSet(C, name) {
  const preset = globalThis.__py_modules[`keyconfig.${name}`];
  if (!preset) return false;
  inContext(C, (context) => {
    const [binding, file] = PRESET_DATA[name];
    preset.__py_setattr__(binding, globalThis.__py_modules['bpy.utils'].execfile(`${preset.DIRNAME}/keymap_data/${file}`));
    if (preset.Prefs && !presetsRegistered.has(name)) registerClass(preset.Prefs);
    presetsRegistered.add(name);
    // Its keymap data, as load() hands it to keyconfig_init_from_data: the page's modal keymaps (keyconfig.js).
    const io = globalThis.__py_modules['bl_keymap_utils.io'], init = io.keyconfig_init_from_data;
    io.__py_setattr__('keyconfig_init_from_data', (kc, data) => { setModalKeymaps(data); return init(kc, data); });
    try {
      preset.load();
    } finally {
      io.__py_setattr__('keyconfig_init_from_data', init);
    }
    const keyconfigs = context.window_manager.keyconfigs;
    keyconfigs.active = keyconfigs.get(name);
  });
  keyconfigUpdated(C);
  return true;
}
// Blender's key configuration as WM_keyconfig_init makes it once Python's operators are registered: its C keymaps and
// drop boxes (wm_keyconfig_init), then bpy.utils.keyconfig_init: the Blender preset, then the active one when it is
// another. WM_keyconfig_reload (a Preferences change that alters keymaps, wm-api.cc) runs it again.
const keyconfigLoaded = new Set();
export function loadKeyconfig(C) {
  keyconfigLoaded.add(C);
  x.wm_keyconfig_init(C);
  keyconfigSet(C, 'Blender');
  const active = inContext(C, (context) => context.preferences.keymap.active_keyconfig);
  if (active !== 'Blender') keyconfigSet(C, active);
  setKeyconfigSource(() => contextStruct(C).window_manager.keyconfigs.user);
}
provided.wm_keyconfig_reload = (C) => loadKeyconfig(C);
// The user key configuration made again from the presets' keymaps and the Preferences' edits (WM_keyconfig_update),
// for Blender's window and the page's keymaps.
export function keyconfigUpdated(C) {
  x.wm_keyconfig_loaded();
  x.wm_keyconfig_update(C);
  keymapsChanged();
}
const userKeymaps = (C) => [...contextStruct(C).window_manager.keyconfigs.user.keymaps];
// The keymap items a trap switched off for this session (Window.#drain); the Preferences are saved with them on.
const switchedOff = [];
export function saveKeymaps(C, save) {
  const turn = (active) => {
    for (const { keymap, id } of switchedOff) {
      const item = [...userKeymaps(C).find(({ name }) => name === keymap).keymap_items].find((kmi) => kmi.id === id);
      if (item) item.active = active;
    }
    if (switchedOff.length) keyconfigUpdated(C);
  };
  turn(true);
  try {
    save();
  } finally {
    turn(false);
  }
}
// The active key configuration's preferences (Preferences > Keymap, its Prefs), its keymaps made again with them.
export function setKeyconfigPreferences(C, values) {
  const name = inContext(C, (context) => {
    const keyconfig = context.window_manager.keyconfigs.active;
    Object.assign(keyconfig.preferences, values);
    return keyconfig.name;
  });
  keyconfigSet(C, name);
}
// Blender's key configuration, once, before Blender's window first takes an event (Blender's Python is loaded by then).
export function configureWindow({ C }) {
  if (!keyconfigLoaded.has(C)) loadKeyconfig(C);
}

const withStrings = (strings, fn, pointers = []) => (strings.length
  ? withString(strings[0], (p) => withStrings(strings.slice(1), fn, [...pointers, p]))
  : fn(pointers));

// The spaces whose regions have a gizmo map, which the module cannot free (wm_init_exit.cc sets the callback that does):
// their closed areas wait for the next one of their kind.
const GIZMO_SPACES = new Set([SPACE_VIEW3D, SPACE_IMAGE, SPACE_SEQ, SPACE_ACTION, SPACE_NODE, SPACE_CLIP]), closed = new Map();
const closedOf = (C, spacetype, subtype) => {
  const kind = [C, spacetype, subtype].join();
  return closed.get(kind) ?? closed.set(kind, []).get(kind);
};
// An area of a space type in the window's screen, made for a sub-type (a SpaceImage's mode) or its default (-1).
export function areaNew(C, spacetype, subtype = -1) {
  const area = closedOf(C, spacetype, subtype).pop();
  if (area && subtype >= 0) x.anim_area_subtype_set(area, subtype);
  return area ?? x.wm_area_new(C, spacetype, subtype) >>> 0;
}
export function areaClose(C, area, spacetype, subtype = -1) {
  if (!GIZMO_SPACES.has(spacetype)) return x.wm_area_free(C, area);
  // With no region shown, no event finds it.
  withArrays([new Int32Array([-1, 0, 0, 1, 1])], ([p]) => x.wm_area_layout(C, area, p, 1));
  closedOf(C, spacetype, subtype).push(area);
}
// An area's sub-type (a SpaceAction's mode), and a region of it hidden (RGN_FLAG_HIDDEN).
export const areaSubtype = (area, subtype) => x.anim_area_subtype_set(area, subtype);
export function areaRegionHide(area, type) {
  const region = x.anim_area_region(area, type) >>> 0;
  if (region) x.anim_region_flag_set(region, x.anim_region_flag(region) | 1);
}
export class Area {
  constructor(window, spacetype, subtype = -1) {
    Object.assign(this, { window, spacetype, subtype, pointer: areaNew(window.C, spacetype, subtype) });
  }
  // Its rectangle and those of the regions it shows ({ [regiontype]: rect }), in page pixels ({ x, y, width, height }
  // from the page's top left); the regions left out are hidden.
  layout(rect, regions = {}) {
    this.rect = rect;
    const entries = [[-1, rect], ...Object.entries(regions).map(([type, r]) => [Number(type), r])];
    const rects = Int32Array.from(entries.flatMap(([type, r]) => [type, r.x, r.y, r.width, r.height].map(Math.round)));
    withArrays([rects], ([p]) => x.wm_area_layout(this.window.C, this.pointer, p, entries.length));
  }
  // Of the region types given, those Blender shows by its own polls and flags (the asset shelf), which layout() then
  // lists as Blender shows them: { [regiontype]: height in pixels }.
  regionsShown(types) {
    return withArrays([Int32Array.from(types)], ([p]) => JSON.parse(cString(x.wm_area_regions_shown(this.window.C, this.pointer, p, types.length))));
  }
  // A 3D View's view, as regionView3D (editors/space_view3d/view3d-project.js) gives it.
  set view3d({ viewmat, winmat, persp, ofs = [0, 0, 0], dist = 0, cameraView = false }) {
    withArrays([Float32Array.from(viewmat), Float32Array.from(winmat), Float32Array.from(ofs)],
      ([v, w, o]) => x.wm_view3d_set(this.window.C, this.pointer, v, w, persp, o, dist, cameraView));
  }
  // The 3D View as Blender's navigation left it: { ofs, viewquat, dist, persp (RV3D_ORTHO, RV3D_PERSP, RV3D_CAMOB),
  // view (RV3D_VIEW_*) } in Blender's axes.
  get view3d() {
    const out = withArrays([new Float32Array(10)], ([p]) => { x.wm_view3d_get(this.pointer, p); return Array.from(new Float32Array(x.memory.buffer, p >>> 0, 10)); });
    return { ofs: out.slice(0, 3), viewquat: out.slice(3, 7), dist: out[7], persp: out[8], view: out[9] };
  }
  // Camera view as Blender draws it in the 3D View's window region (wm_view3d_camera): its view plane ({ fov, vertical,
  // shift, half: half width and height }) at the view's camera zoom and offset, and the camera's frame in the region
  // (border: xmin, ymin, xmax, ymax in pixels from its bottom left).
  camera() {
    const v = new Float32Array(x.memory.buffer, x.wm_view3d_camera(this.window.C, this.pointer) >>> 0, 10).slice();
    return { fov: v[0], vertical: !!v[1], shift: [v[2], v[3]], half: [v[4], v[5]], border: [v[6], v[7], v[8], v[9]] };
  }
  // A region drawn by its type (or its overlay), as region-draw.cc records it.
  draw(regiontype, overlay = false) {
    const stack = x.__stack_pointer.value;
    try {
      return parseRecording(cString(x.wm_region_draw(this.window.C, this.pointer, regiontype, overlay)));
    } catch (error) {
      x.__stack_pointer.value = stack;
      throw error;
    }
  }
  // Runs fn(C) with this area's region as the context's, then gives back the context's own.
  inContext(regiontype, fn) {
    const { C } = this.window, area = x.wm_context_area(C), region = x.wm_context_region(C);
    x.wm_area_context_set(C, this.pointer, regiontype);
    try {
      return fn(C);
    } finally {
      x.wm_context_restore(C, area, region);
    }
  }
  // What its operator shows in its header (ED_area_status_text), or ''.
  get status() { return cString(x.wm_area_status(this.pointer)); }
  // Its space's refresh (SpaceType.refresh, which the module exports by the animation editors' name), which a new area
  // needs once it is laid out: the File Browser's parameters and directory. After that the window's events run it when
  // Blender tags the area.
  refresh() { this.inContext(RGN_TYPE_WINDOW, (C) => x.anim_area_refresh(C, this.pointer)); }
  free() {
    this.rect = null;
    areaClose(this.window.C, this.pointer, this.spacetype, this.subtype);
  }
}

// Main's window (a BlenderMain's context).
export class Window {
  constructor(main) {
    this.main = main;
    this.C = main.C;
  }
  set size({ width, height }) { x.wm_window_size_set(this.C, width, height); }
  // What events may run now: undefined before any, 'listed' as allow() gave it, or the space and revision it is of.
  allowed;
  // The operators (Python idnames) events may run; the others pass their events on, unhandled, to the page.
  allow(idnames) {
    this.allowed = 'listed';
    withString(idnames.join('\n'), (p) => x.wm_operators_allow(p));
  }
  // The space type the next events, ticks and invokes are in: they run every operator of the module but those Bylonder
  // owns there and those withheld (wm-operators.js windowRuns). Sent again only when that changed.
  set space(space) {
    const allowed = `${space} ${operatorsRevision()}`;
    eventSpace = space;
    if (this.allowed === allowed) return;
    this.allow(moduleOperators().filter((idname) => windowRuns(idname, space)));
    this.allowed = allowed;
  }
  // The window handled by run(), which returns event_result's JSON; `idname`: the operator it runs, where that is known.
  // What fails ends this event only: a gap returns 0 and is recorded; a trap's operator is found and withheld, and the
  // module is then only probably sound, which the error tray says (its Reload).
  handle(run, idname = null) {
    const stack = x.__stack_pointer.value;
    try {
      const result = JSON.parse(cString(lenient(run, (names) => this.#gaps(names, idname))));
      this.#running = result.modal ? this.modalOperator : null;
      return { ...result, modal: !!this.#running };
    } catch (error) {
      x.__stack_pointer.value = stack;
      operatorFailed(this.#drain() ?? idname ?? this.#running, error, eventSpace);
      throw error;
    }
  }
  // Functions the module lacks that an event reached, told to the error tray. Their operator is the one the event left
  // running, else the only one its keymap items could run. One already running may only have been in the way: unnamed.
  #gaps(names, idname) {
    const id = idname ?? (this.#running ? null : this.modalOperator ?? this.#pressedOperator());
    for (const name of names) {
      const error = new Error(`Blender's ${name} is not in this WebAssembly module`);
      if (operatorFailed(id, error, eventSpace)) globalThis.reportError?.(error);
    }
  }
  #pressedOperator() {
    const { values, at: [px, py] } = this.#pressed;
    const area = this.#areas.find(({ rect: r }) => r && px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height);
    const idnames = new Set(this.#pressedItems().filter(({ keymap, item }) => ['EMPTY', eventSpace].includes(keymap.space_type) && item.active && values.includes(item.value))
      .map(({ item }) => item.idname).filter((idname) => windowRuns(idname, eventSpace)));
    const polled = [...idnames].filter((idname) => area?.inContext(RGN_TYPE_WINDOW, (C) => withString(idname, (p) => x.bpy_operator_poll(C, p, 0))));
    return polled.length === 1 ? polled[0] : null;
  }
  // The items of the user key configuration that match the last press, with their keymaps.
  #pressedItems() {
    const { type, held } = this.#pressed;
    const event = { type, shift: held.has('shift'), ctrl: held.has('ctrl') || held.has('oskey'), alt: held.has('alt') };
    return userKeymaps(this.C).filter((keymap) => !keymap.is_modal).flatMap((keymap) => [...keymap.keymap_items].map((item) => ({ keymap, item })))
      .filter(({ item }) => matchesKey(item, event));
  }
  // A trap leaves its event at the head of Blender's queue, so every later event would trap again: the event's keymap
  // items are switched off one at a time until the queue runs. Returns the operator of the one that stopped it, which
  // stays off this session (a trap leaves the module's own gate open), or null.
  #drain() {
    const stack = x.__stack_pointer.value;
    const runs = () => {
      try {
        x.wm_tick(this.C);
        return true;
      } catch {
        x.__stack_pointer.value = stack;
        return false;
      }
    };
    if (runs()) return null;
    // Read anew each time: a tick makes the user key configuration again when an item changed.
    for (let i = 0; i < this.#pressedItems().length; i++) {
      const { keymap, item } = this.#pressedItems()[i], { idname, active, id } = item, { name } = keymap;
      if (!active) continue;
      item.active = false;
      if (runs()) {
        switchedOff.push({ keymap: name, id });
        keymapsChanged();
        return idname;
      }
      this.#pressedItems()[i].item.active = true;
    }
    return null;
  }
  // The last press's event type, the modifiers held and the values the last event may have, which keymap items match, and
  // where the pointer is; the areas made.
  #pressed = { type: '', held: new Set(), values: [], at: [0, 0] };
  #areas = [];
  // The operator that ran modally after the last event.
  #running = null;
  // The page's keymaps used an unhandled press: no click or drag of it follows.
  pressHandled() { x.wm_event_press_handled(this.C); }
  area(spacetype, subtype) {
    const area = new Area(this, spacetype, subtype);
    this.#areas.push(area);
    return area;
  }
  // An operator invoked in an area's window region as a gizmo invokes it (wm_area_operator_invoke): returns what
  // event() does.
  invoke(area, idname, props = {}) {
    const op = newOperator(idname, props);
    try {
      return this.handle(() => x.wm_area_operator_invoke(this.C, area.pointer, op), idname);
    } finally {
      x.operator_free(op);
    }
  }
  // One input event: `kind` a key of KINDS; `data` its numbers (the pointer's page x and y, or a button's number and 0,
  // then a pen's mode, pressure and tilts (wm-event-system.js pen); the
  // wheel's axis and steps; a trackpad's subtype, x, y, deltas and inversion; a key's repeat); a key's DOM `code`,
  // `key` and text. Returns wm-api.cc's event_result: { redraw: [[area, regiontype], ...], modal, finished: [{ idname,
  // undo }], popup: { type, title, text, idname, values } or { menu } or null, unhandled: [{ type, value, modifier,
  // xy, press, direction, repeat }] } with page coordinates.
  event(kind, data, { code = '', key = '', text = '' } = {}, time = performance.now()) {
    this.#press(kind, data, code);
    const numbers = Int32Array.from({ length: 6 }, (_, i) => Math.round(data[i] ?? 0));
    return this.handle(() => withArrays([numbers], ([p]) => withStrings([code, key, text], ([c, k, t]) => x.wm_event(this.C, KINDS[kind], p, c, k, t, time))));
  }
  #press(kind, data, code) {
    this.#pressed.values = PRESS_VALUES[kind] ?? [];
    if (kind === 'pointermove') this.#pressed.at = data;
    if (kind === 'buttondown') this.#pressed.type = BUTTONS[data[0]] ?? '';
    if (kind !== 'keydown' && kind !== 'keyup') return;
    const type = keyType({ code }), modifier = type.replace(/^(left|right)_/, '');
    if (['shift', 'ctrl', 'alt', 'oskey'].includes(modifier)) this.#pressed.held[kind === 'keydown' ? 'add' : 'delete'](modifier);
    else if (kind === 'keydown') this.#pressed.type = type;
  }
  // Whether the window has work without input (timers: panel animations, operators' timers, jobs; queued notifiers):
  // then tick() each animation frame, which handles it and returns what event() does.
  get pending() { return !!x.wm_pending(this.C); }
  tick() {
    this.#pressed.values = [];
    return this.handle(() => x.wm_tick(this.C));
  }
  // The gestures running (box, circle, lasso) as wm-gesture.cc's wm_gestures gives them, to draw, in page pixels.
  // What the operator the window runs modally takes now (Window.modal_operators, by its modal keymap), which the touch
  // bar shows as shortcut bubbles: { name, takes(identifier) }, or null.
  modalKeymap() {
    const op = this.#modalOperator;
    const pointer = op ? pointerOf(op)[2] >>> 0 : 0, name = pointer ? cString(x.operator_modal_keymap(pointer)) : '';
    return name ? { name, takes: (id) => withString(id, (p) => x.operator_modal_item(pointer, p)) >= 0 } : null;
  }
  // The operator the window runs modally: one that waits for its File Browser, whose handler is a modal one too, does not run.
  get #modalOperator() {
    return [...contextStruct(this.C).window?.modal_operators ?? []].find((op) => !x.fileselect_held(this.C, pointerOf(op)[2]));
  }
  // Its Python idname (transform.translate), or null.
  get modalOperator() {
    return this.#modalOperator?.bl_idname.replace(/^(\w+?)_OT_/, (_, prefix) => prefix.toLowerCase() + '.') ?? null;
  }
  get gestures() { return JSON.parse(cString(x.wm_gestures(this.C))); }
}
