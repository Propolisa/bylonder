// The Outliner's area in the module (tools/blender-port/wasm/outliner-api.cc): Blender's ScrArea with the
// SpaceOutliner its space type creates and its regions, in a BlenderMain's context. Its main region draws through
// region-draw; operators run in it as Blender's handlers run them: invoked with an event in region pixels (y up), modal
// ones kept until they end, a box gesture run by the window manager and then exec'd.
import { blenderModule, newOperator, setOperatorProperties } from '../../bmesh/bmesh-wasm.js';
import { dnaStruct } from '../../makesrna/dna-struct.js';
import { parseRecording } from '../interface/region-draw.js';
import { areaNew } from '../../windowmanager/wm-window.js';
import { guard } from '../../windowmanager/wm-guard.js';

const { exports: x, withString, cString } = blenderModule;

// wmEventModifierFlag, wmOperatorStatus and wmOperatorTypeFlag.
export const KM_SHIFT = 1, KM_CTRL = 2, KM_ALT = 4, KM_OSKEY = 8;
export const OPERATOR_RUNNING_MODAL = 1, OPERATOR_CANCELLED = 2, OPERATOR_FINISHED = 4, OPERATOR_PASS_THROUGH = 8;
const OPTYPE_UNDO = 1 << 1;
const GESTURES = [null, 'BOX', 'CIRCLE', 'LASSO'];

// Blender's event types and values by identifier (rna_enum_event_type_items, rna_enum_event_value_items).
const enumTable = (which) => new Map(cString(x.rna_enum_text(which)).split('\n').filter(Boolean).map((line) => {
  const [id, value] = line.split('\t');
  return [id, Number(value)];
}));
const EVENT_TYPES = enumTable(0), EVENT_VALUES = enumTable(1);

export const modifierOf = (event) => (event.shift ? KM_SHIFT : 0) | (event.ctrl ? KM_CTRL : 0) | (event.alt ? KM_ALT : 0) | (event.oskey ? KM_OSKEY : 0);

// Blender's space and region types (eSpace_Type, eRegion_Type).
const SPACE_OUTLINER = 3, RGN_TYPE_WINDOW = 0;
export const RGN_TYPE_HEADER = 1;

export class OutlinerArea {
  constructor(main) {
    this.main = main;
    this.pointer = areaNew(main.C, SPACE_OUTLINER);
    x.outliner_area_init(this.pointer);
    this.space = dnaStruct('SpaceOutliner', x.outliner_space(this.pointer) >>> 0);
    this.size = [0, 0];
    this.modal = null;
    this.gesture = null;
  }
  resize(width, height) {
    this.size = [width, height];
    x.outliner_region_size(this.pointer, 0, 0, width, height);
  }
  // The main region's draw (region-draw.cc's recording).
  draw() { return parseRecording(cString(x.wm_region_draw(this.main.C, this.pointer, RGN_TYPE_WINDOW, false))); }
  // The selection changed elsewhere: the Outliner syncs its own from the view layer's when it next draws.
  selectionChanged() { x.outliner_select_sync_from_objects(this.pointer); }

  // The view scrolled by pixels (view2d.pan's exec, as Blender's trackpad pan runs it): positive dy shows rows further down.
  pan(dx, dy) { if (dx || dy) this.run('view2d.pan', { deltax: dx, deltay: -dy }); }
  // The mouse at (x, y) in region pixels, outside it once it left: the scroll-bars fade in as it nears them, as
  // Blender's scroll action zones show them. Returns whether they changed.
  hoverScrollers(px, py) { return !!x.region_scrollers_hover?.(x.outliner_region(this.pointer), Math.round(px), Math.round(py)); }

  // The header region's size in pixels.
  layoutHeader(width, height) { x.anim_region_layout(this.main.C, x.anim_area_region(this.pointer, RGN_TYPE_HEADER), 0, 0, width, height); }

  // `changes`: fn may change Main (an undoable operator, a drop, a button), after which its collections are resynced:
  // the module's scene is not in Main's scenes, which BKE_main_collection_sync resyncs after IDs change. A hover, a
  // scroll, a poll or a draw changes nothing, and resyncing (a depsgraph rebuild) after each would cost every one.
  inContext(fn, regiontype = RGN_TYPE_WINDOW, changes = false) {
    x.wm_area_context_set(this.main.C, this.pointer, regiontype);
    try {
      return fn(this.main.C);
    } finally {
      x.wm_area_context_set(this.main.C, 0, 0);
      if (changes) this.main.syncCollections();
    }
  }
  #event(C, { type, value = 'PRESS', region: [rx, ry] = [0, 0], modifier = 0, text = '' }) {
    return withString(text, (t) => x.wm_event_set(C, EVENT_TYPES.get(type) ?? 0, EVENT_VALUES.get(value) ?? 0, Math.round(rx), Math.round(ry),
      modifier, t, EVENT_TYPES.get(type) ?? 0, EVENT_VALUES.get(value) ?? 0)) >>> 0;
  }
  // Runs an operator by idname: invoked with an event ({ type, value, region, modifier } in Blender's identifiers),
  // else its exec. Returns { status, undo }: an operator that goes modal keeps running (handle()), one that started a
  // box gesture waits for finishGesture().
  run(idname, props = {}, event = null) {
    this.cancel();
    const op = newOperator(idname, props);
    const undo = !!(x.operator_type_flag(op) & OPTYPE_UNDO);
    const status = guard(idname, () => this.inContext((C) => (event ? x.operator_invoke(C, op, this.#event(C, event)) : x.operator_exec(C, op)), RGN_TYPE_WINDOW, undo));
    const modal = x.operator_modal_added(this.main.C) >>> 0, gesture = GESTURES[x.operator_gesture()];
    if (status & OPERATOR_RUNNING_MODAL && modal && gesture) this.gesture = { type: gesture, idname, op, undo };
    else if (status & OPERATOR_RUNNING_MODAL && modal) this.modal = { idname, op, undo };
    else x.operator_free(op);
    return { status, undo };
  }
  // Gives the running modal operator an event; returns its status, and frees it once it ends.
  handle(event) {
    const { modal, modal: { idname, op, undo } } = this;
    // One whose code stops is over.
    this.modal = null;
    const status = guard(idname, () => this.inContext((C) => x.operator_modal(C, op, this.#event(C, event)), RGN_TYPE_WINDOW, undo));
    if (status & OPERATOR_RUNNING_MODAL) this.modal = modal;
    else x.operator_free(op);
    return { status, undo };
  }
  // Ends the box gesture an operator waits for: its exec run with the gesture's properties, or cancelled (null).
  finishGesture(props) {
    if (!this.gesture) return { status: OPERATOR_CANCELLED, undo: false };
    const { idname, op, undo } = this.gesture;
    this.gesture = null;
    try {
      if (!props) return { status: OPERATOR_CANCELLED, undo };
      setOperatorProperties(op, props);
      return { status: guard(idname, () => this.inContext((C) => x.operator_exec(C, op), RGN_TYPE_WINDOW, undo)), undo };
    } finally {
      x.operator_free(op);
    }
  }
  cancel() {
    if (this.dragging) this.dragCancel();
    if (this.modal) this.handle({ type: 'ESC' });
    if (this.gesture) this.finishGesture(null);
  }

  // A drag an operator started (WM_event_start_prepared_drag), moved over the main region: the tooltip of the drop it
  // would make there; dropped there (the drop operator's status, 0 when none); or cancelled.
  get dragging() { return !!x.drag_running(this.main.C); }
  dragUpdate(event) { return this.inContext((C) => cString(x.drag_update(C, this.#event(C, event)))); }
  drop(event) { return { status: this.inContext((C) => x.drag_drop(C, this.#event(C, event)), RGN_TYPE_WINDOW, true), undo: true }; }
  dragCancel() { x.drag_cancel(this.main.C); }

  // A button of the last draw pressed as Blender's handlers apply it: a toggle set to `value` (or flipped when not
  // given), with the keys held (KM_*). Returns the toggle's state after.
  press(index, { value = -1, modifier = 0 } = {}) { return !!this.inContext((C) => x.region_button_press(C, index, value, modifier), RGN_TYPE_WINDOW, true); }
  // A text button's edit applied, or cancelled (null).
  editText(index, text) {
    this.inContext((C) => (text === null ? x.region_button_text(C, index, 0) : withString(text, (p) => x.region_button_text(C, index, p))), RGN_TYPE_WINDOW, true);
  }
}
