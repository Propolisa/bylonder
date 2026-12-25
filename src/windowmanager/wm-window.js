// Blender's window manager in the module (tools/blender-port/wasm/wm-api.cc): Main's window, whose screen holds the
// editors' areas, and the browser as GHOST's system. The page lays the areas out and gives their rectangles, one way;
// its input becomes GHOST's events, which Blender's own event system handles with Blender's keymaps, modal handlers,
// macros and gestures. Each event returns the regions Blender tagged for redrawing.
import { blenderModule, newOperator } from '../bmesh/bmesh-wasm.js';
import { contextStruct, inPythonContext, pointerOf, registerClass } from '../python/bpy_rna.js';
import { lenient, provided } from '../port/wasm.js';
import { parseRecording } from '../editors/interface/region-draw.js';
import { moduleOperators } from '../python/bpy_interface.js';
import { setKeyconfigSource, setModalKeymaps, keymapsChanged } from './keyconfig.js';
import { operatorFailed, operatorsRevision, pageTakes, windowRuns } from './wm-operators.js';

const { exports: x, withArrays, withString, cString } = blenderModule;
// The space type whose events the window handles (Window.space), and whether the page takes the event of a keymap item
// of an operator the window does not run there (wm-api.cc).
let eventSpace = 'VIEW_3D';
provided.wm_page_operator = (idname) => pageTakes(cString(idname), eventSpace);

// Blender's space and region types (eSpace_Type, eRegion_Type).
export const SPACE_VIEW3D = 1, SPACE_IMAGE = 6, SPACE_INFO = 7, SPACE_SEQ = 8, SPACE_ACTION = 12, SPACE_NODE = 16, SPACE_CLIP = 20;
export const RGN_TYPE_WINDOW = 0, RGN_TYPE_HEADER = 1, RGN_TYPE_CHANNELS = 2, RGN_TYPE_UI = 4, RGN_TYPE_TOOLS = 5, RGN_TYPE_TOOL_PROPS = 6, RGN_TYPE_PREVIEW = 7, RGN_TYPE_HUD = 8, RGN_TYPE_EXECUTE = 10, RGN_TYPE_FOOTER = 11, RGN_TYPE_TOOL_HEADER = 12;
export const RGN_TYPE_ASSET_SHELF = 14, RGN_TYPE_ASSET_SHELF_HEADER = 15, RGN_TYPE_SCRUBBING = 16;
// What the asset shelf takes of an area's height, of its regions' (Area.regionsShown).
export const shelfHeight = (heights) => (heights[RGN_TYPE_ASSET_SHELF] ?? 0) + (heights[RGN_TYPE_ASSET_SHELF_HEADER] ?? 0);
// The browser's input as wm_event takes it (BrowserEvent in wm-api.cc).
const KINDS = { pointermove: 0, buttondown: 1, buttonup: 2, wheel: 3, trackpad: 4, keydown: 5, keyup: 6 };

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
// The active key configuration's preferences (Preferences > Keymap, its Prefs), its keymaps made again with them.
export function setKeyconfigPreferences(C, values) {
  const name = inContext(C, (context) => {
    const keyconfig = context.window_manager.keyconfigs.active;
    Object.assign(keyconfig.preferences, values);
    return keyconfig.name;
  });
  keyconfigSet(C, name);
}
export const windowConfigured = ({ C }) => keyconfigLoaded.has(C);
// Blender's key configuration, once, before Blender's window first takes an event (Blender's Python is loaded by then).
export function configureWindow(window) {
  if (!windowConfigured(window)) loadKeyconfig(window.C);
}

const withStrings = (strings, fn, pointers = []) => (strings.length
  ? withString(strings[0], (p) => withStrings(strings.slice(1), fn, [...pointers, p]))
  : fn(pointers));

// The areas of the window's screen by pointer, as they were made ({ spacetype, subtype }).
const areas = new Map();
// An area of a space type in the window's screen, made for a sub-type (a SpaceImage's mode) or its default (-1).
export function areaNew(C, spacetype, subtype = -1) {
  const area = x.wm_area_new(C, spacetype, subtype) >>> 0;
  areas.set(area, { spacetype, subtype });
  return area;
}
export function areaClose(C, area) {
  areas.delete(area);
  x.wm_area_free(C, area);
}
// An area's sub-type (a SpaceAction's mode), and a region of it hidden (RGN_FLAG_HIDDEN).
export const areaSubtype = (area, subtype) => x.anim_area_subtype_set(area, subtype);
export function areaRegionHide(area, type) {
  const region = x.anim_area_region(area, type) >>> 0;
  if (region) x.anim_region_flag_set(region, x.anim_region_flag(region) | 1);
}
// The area made last for a space type and sub-type, or 0.
export const areaOf = (spacetype, subtype) => [...areas].findLast(([, made]) => made.spacetype === spacetype && Math.max(made.subtype, 0) === subtype)?.[0] ?? 0;
// fn() with the context's area and region given back after it, and the module's stack where it throws: a trap unwinds
// nothing, and what it left of a drawing or a layout goes with the next one. An area closed meanwhile is given back no more.
function contained(C, fn) {
  const area = x.wm_context_area(C) >>> 0, region = x.wm_context_region(C), stack = x.__stack_pointer.value, open = areas.has(area);
  try {
    return fn();
  } catch (error) {
    x.__stack_pointer.value = stack;
    if (error instanceof WebAssembly.RuntimeError) error.recovered ??= '';
    throw error;
  } finally {
    if (open && !areas.has(area)) x.wm_context_restore(C, 0, 0);
    else x.wm_context_restore(C, area, region);
  }
}
export class Area {
  constructor(window, spacetype, subtype = -1) {
    Object.assign(this, { window, pointer: areaNew(window.C, spacetype, subtype), laidOut: new Set() });
  }
  // Its rectangle and those of the regions it shows ({ [regiontype]: rect }), in page pixels ({ x, y, width, height }
  // from the page's top left); the regions left out are hidden. `laidOut`: the types it last showed.
  layout(rect, regions = {}) {
    const entries = [[-1, rect], ...Object.entries(regions).map(([type, r]) => [Number(type), r])];
    const rects = Int32Array.from(entries.flatMap(([type, r]) => [type, r.x, r.y, r.width, r.height].map(Math.round)));
    withArrays([rects], ([p]) => x.wm_area_layout(this.window.C, this.pointer, p, entries.length));
    this.laidOut = new Set(entries.map(([type]) => type));
  }
  // Of the region types given, those Blender shows by its own polls and flags (the asset shelf), which layout() then
  // lists as Blender shows them: { [regiontype]: height in pixels }.
  regionsShown(types) {
    return withArrays([Int32Array.from(types)], ([p]) => JSON.parse(cString(x.wm_area_regions_shown(this.window.C, this.pointer, p, types.length))));
  }
  // The hidden regions a tab at the area's edge shows again: [[regiontype, RGN_ALIGN_*]].
  hiddenRegions() { return JSON.parse(cString(x.wm_area_hidden_regions(this.pointer))); }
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
    const { C } = this.window;
    return contained(C, () => parseRecording(cString(x.wm_region_draw(C, this.pointer, regiontype, overlay))));
  }
  // The active brush's cursor at a point of the page, recorded in the main region's pixels, or null.
  brushCursor(px, py) {
    const { C } = this.window, json = contained(C, () => cString(x.wm_brush_cursor(C, this.pointer, Math.round(px), Math.round(py))));
    return json ? parseRecording(json) : null;
  }
  // Runs fn(C) with this area's region as the context's, then gives back the context's own.
  inContext(regiontype, fn) {
    const { C } = this.window;
    return contained(C, () => {
      x.wm_area_context_set(C, this.pointer, regiontype);
      return fn(C);
    });
  }
  // An operator (newOperator) executed in a region, then freed; its wmOperatorStatus.
  run(op, regiontype) {
    try {
      return this.inContext(regiontype, (C) => x.operator_exec(C, op));
    } finally {
      x.operator_free(op);
    }
  }
  // What its operator shows in its header (ED_area_status_text), or ''.
  get status() { return cString(x.wm_area_status(this.pointer)); }
  // Its space's refresh (SpaceType.refresh, which the module exports by the animation editors' name), which a new area
  // needs once it is laid out: the File Browser's parameters and directory. After that the window's events run it when
  // Blender tags the area.
  refresh() { this.inContext(RGN_TYPE_WINDOW, (C) => x.anim_area_refresh(C, this.pointer)); }
  // Its mode's tool, Blender's default at first.
  ensureTool() { this.inContext(RGN_TYPE_WINDOW, (C) => x.wm_area_tool_ensure(C, this.pointer)); }
  free() { areaClose(this.window.C, this.pointer); }
}

// Main's window (a BlenderMain's context).
export class Window {
  #pointer = [0, 0];
  constructor(main) {
    this.main = main;
    this.C = main.C;
  }
  set size({ width, height }) { x.wm_window_size_set(this.C, width, height); }
  // Whether the page plays the scene.
  set playing(on) { x.wm_animation_playing_set(this.C, on); }
  // The name of the workspace the page shows, its screen's too.
  set workspace(name) { withString(name, (p) => x.wm_workspace_name_set(this.C, p)); }
  // Whether the window shows its status bar (Window > Show Status Bar).
  get statusbar() { return inContext(this.C, (context) => context.screen.show_statusbar); }
  set statusbar(on) { inContext(this.C, (context) => { context.screen.show_statusbar = on; }); }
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
  // What fails ends this event only: a gap returns 0 and is recorded; a trap drops its event with the operator it ran
  // (wm_event_drop), which is withheld.
  handle(run, idname = null) {
    const stack = x.__stack_pointer.value;
    try {
      const result = JSON.parse(cString(lenient(run, (name) => this.#gap(name, cString(x.wm_event_operator()) || idname))));
      return { ...result, modal: !!result.modal && !!this.modalOperator };
    } catch (error) {
      x.__stack_pointer.value = stack;
      operatorFailed(cString(x.wm_event_drop(this.C, false)) || idname, error, eventSpace);
      throw error;
    }
  }
  // A function the module lacks that an event reached, told to the error tray with the operator that ran.
  #gap(name, idname) {
    const error = new Error(`Blender's ${name} is not in this WebAssembly module`);
    if (operatorFailed(idname, error, eventSpace)) globalThis.reportError?.(error);
  }
  // The page's keymaps used an unhandled press: no click or drag of it follows.
  pressHandled() { x.wm_event_press_handled(this.C); }
  area(spacetype, subtype) { return new Area(this, spacetype, subtype); }
  // An operator invoked in an area's region as a gizmo invokes it (wm_area_operator_invoke): returns what
  // event() does.
  invoke(area, idname, props = {}, regiontype = RGN_TYPE_WINDOW) {
    const op = newOperator(idname, props);
    try {
      return this.handle(() => x.wm_area_operator_invoke(this.C, area.pointer, regiontype, op), idname);
    } finally {
      x.operator_free(op);
    }
  }
  // The last operator run again in an area with the properties its redo panel set, once the page has undone it, and the
  // panels put away.
  repeat(area) { return this.handle(() => x.wm_operator_repeat(this.C, area)); }
  clearRedo() { x.wm_operator_redo_clear(this.C); }
  // One input event: `kind` a key of KINDS; `data` its numbers (the pointer's page x and y, or a button's number and 0,
  // then a pen's mode, pressure and tilts (wm-event-system.js pen); the
  // wheel's axis and steps; a trackpad's subtype, x, y, deltas and inversion; a key's repeat); a key's DOM `code`,
  // `key` and text. Returns wm-api.cc's event_result: { redraw: [[area, regiontype], ...], modal, finished: [{ idname,
  // undo }], popup: { type, title, text, idname, values } or { menu } or null, unhandled: [{ type, value, modifier,
  // xy, press, direction, repeat }] } with page coordinates.
  event(kind, data, { code = '', key = '', text = '' } = {}, time = performance.now()) {
    if (kind === 'pointermove') this.#pointer = data;
    const numbers = Int32Array.from({ length: 6 }, (_, i) => Math.round(data[i] ?? 0));
    return this.handle(() => withArrays([numbers], ([p]) => withStrings([code, key, text], ([c, k, t]) => x.wm_event(this.C, KINDS[kind], p, c, k, t, time))));
  }
  // Whether the window has work without input (timers: panel animations, operators' timers, jobs; queued notifiers):
  // then tick() each animation frame, which handles it and returns what event() does.
  get pending() { return !!x.wm_pending(this.C); }
  tick() { return this.handle(() => x.wm_tick(this.C)); }
  get jobsRun() { return !!x.wm_jobs_running(this.C); }
  // The pointer moved to where it is.
  stir() { return this.event('pointermove', this.#pointer); }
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
