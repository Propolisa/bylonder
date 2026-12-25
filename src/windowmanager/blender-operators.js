// Blender's own operators, which run wherever Bylonder has none of its own (wm-operators.js): in the 3D View on Main kept
// equal to the scene, modally from an event (object-operators.js runBlenderOperator); in Blender's other areas as
// Blender's buttons, menus and bpy.ops call them (WM_operator_call_py), in the area's context.
import { blenderMain, blenderModule, hasExec, hasOperator, newOperator, POPUPS, takeOperatorPopup, OPERATOR_FINISHED, OPERATOR_RUNNING_MODAL } from '../bmesh/bmesh-wasm.js';
import { isOwnType, moduleOperators, registered } from '../python/bpy_interface.js';
import { contextStruct, onOperatorError } from '../python/bpy_rna.js';
import rnaOperators from '../makesrna/rna-operators.json' with { type: 'json' };
import { openModulePopup, runBlenderOperator } from '../editors/object/object-operators.js';
import { guard } from './wm-guard.js';
import { contextArea, defaultOperator, inArea, invokeOperator, operatorFailed, setDefaultOperator, spaceOf } from './wm-operators.js';
import { buttonOperator } from '../editors/interface/ui-tree.js';
import { setWindowHost, tick } from './wm-areas.js';
import { readClipboard } from './wm-clipboard.js';
import { provided } from '../port/wasm.js';

const { exports: x, withString, cString } = blenderModule;
const OPTYPE_UNDO = 1 << 1, OPTYPE_LOCK_BYPASS = 1 << 9, OPTYPE_UNDO_GROUPED = 1 << 10;
// wm::OpCallContext.
const INVOKE_DEFAULT = 0, EXEC_DEFAULT = 6;

// The scene the operators run on, once the page has one: sync (createMainSync) and the options runBlenderOperator takes
// (transaction, notify, keying, commit, wm, pointer, view).
let scene = null;
//   before(): what the page finishes before an operator runs (a pending Add).
export function setOperatorScene({ sync, before = () => {}, ...options }) {
  scene = { sync, options };
  setWindowHost({
    undo: options.undo,
    begin: () => { before(); sync.begin({ meshes: sync.selected() }); },
    view: (how) => sync.view(how),
    end: (how) => sync.end(how),
    keying: options.keying,
    commit: options.commit,
    undoStep: () => sync.blender.undoStep,
    notify: options.notify,
    popup: ({ type, idname, values, ...popup }, area) => openPopup({ type: POPUPS[type], ...popup }, idname, values, area),
  });
}
// The view's depth (select-buffer.cc) is drawn of what Main holds.
provided.view3d_standins_fill = () => !!scene?.sync.fillStandins();

onOperatorError(operatorFailed);
const polls = (C, idname, context) => !!withString(idname, (p) => x.bpy_operator_poll(C, p, context));
// Whether a job locks the interface against an operator, as it does for the window's events
// (wm_operator_check_locked_interface): tracking reads the tracks that others would delete.
function locked(idname) {
  if (!contextStruct().window_manager?.is_interface_locked) return false;
  const op = newOperator(idname, {});
  try {
    return !(x.operator_type_flag(op) & OPTYPE_LOCK_BYPASS);
  } finally {
    x.operator_free(op);
  }
}

// Blender's context for a call: a layout tree's (`at.C`: tree-menu.js runs its buttons' operators in their region), else
// the context area's.
const inContext = (at, fn) => (at?.C ? fn(at.C) : contextArea()?.inContext ? contextArea().inContext(fn) : fn(blenderMain().C));
const callContext = (event, context) => context ?? event?.context ?? (event ? INVOKE_DEFAULT : EXEC_DEFAULT);

// Runs an operator, or the button of one (`button`): its status, error, and whether it makes an undo step.
function called(C, idname, props, context, button) {
  const op = newOperator(idname, props);
  try {
    const status = button ? buttonOperator(C, button) : Math.max(0, x.bpy_operator_call(C, op, context));
    return { status, error: button ? '' : cString(x.bpy_operator_call_error()), undo: !!(x.operator_type_flag(op) & (OPTYPE_UNDO | OPTYPE_UNDO_GROUPED)) };
  } finally {
    x.operator_free(op);
  }
}
// A button's operator runs its exec where Blender's C has one, with the button active: a template's New and Open assign
// what they make through it.
function call(idname, props, event, context) {
  const { sync, options } = scene ?? {}, step = sync?.blender.undoStep, keying = options?.keying ?? ((run) => run());
  const button = event?.button && hasExec(idname) ? event.button : null;
  let result;
  sync?.begin({ meshes: sync.selected() });
  try {
    keying(() => { result = inContext(event, (C) => called(C, idname, props, context, button)); });
  } finally {
    sync?.end();
  }
  const { status, undo, error } = result, popup = takeOperatorPopup(), menu = cString(x.operator_menu_called());
  if (status & OPERATOR_FINISHED && (undo || sync?.blender.undoStep !== step)) options?.commit();
  if (error) options?.notify(error);
  if (popup || menu) openPopup(menu ? { menu } : popup, idname, props, contextArea(), event);
  if (status & OPERATOR_RUNNING_MODAL) tick();
  return { status, error };
}

// The popup an operator opened (operator_popup), or the menu it called, in its area, at an event's pointer: a properties
// dialog is the operator invoked again and kept for it; a confirmation's or an enum's runs it with what it was invoked
// with and what was chosen. An operator another one invoked (`by`) opened its own.
export function openPopup({ menu, idname: by, values: given, ...popup }, idname, values = {}, area = null, event = spaceOf(area) === 'VIEW_3D' ? scene?.options.pointer() : null) {
  if (by && by !== idname) [idname, values] = [by, given];
  if (menu) return inArea(area, () => invokeOperator('wm.call_menu', { name: menu }, event));
  const sync = scene?.sync ?? { blender: blenderMain() };
  const props = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
  if (popup.type !== 'PROPS') {
    return inArea(area, () => openModulePopup(sync, popup, event, { idname, ui: popup.type === 'LAYOUT' ? contextArea()?.ui : undefined, finish: (chosen) => chosen && inArea(area, () => defaultOperator(idname)?.run({ ...props, ...chosen })) }));
  }
  if (scene && spaceOf(area) === 'VIEW_3D') return inArea(area, () => runBlenderOperator(sync, idname, props, { ...scene.options, event: { ...event, type: 'NONE', value: 'NOTHING' } }));
  const run = (fn) => inArea(area, () => inContext(null, fn));
  const { popup: dialog, dialog: op } = run(() => sync.blender.invoke(idname, props, {}));
  const finish = (confirmed) => {
    const end = () => guard(idname, () => run(() => sync.blender.finishPopup(op, !!confirmed)));
    if (!confirmed || !scene) return end();
    scene.options.transaction(() => sync.run(end, { meshes: sync.selected() }));
  };
  if (dialog) openModulePopup(sync, dialog, event, { idname, finish });
}

const TEMPLATE_BUTTON = /\.(new|open|new_\w+)$/;
// The 3D View's operators that run by the window's timers, or change its view or tool, so in it alone.
const IN_WINDOW = /^(view3d\.(fly|walk|navigate|dolly|zoom\w*|clip_border|view_\w+)|wm\.tool_set_\w+)$/;
// The operators that read the system's clipboard: a menu's or button's reads the browser's first; a key's came with it.
const PASTES = /^(font\.text_paste|(text|console)\.paste|sequencer\.text_edit_paste|image\.clipboard_paste)$/;
const in3DView = (idname, event) => scene && spaceOf(contextArea()) === 'VIEW_3D' && !(event?.button && TEMPLATE_BUTTON.test(idname));
// Whether the module has a type of its name that is not Bylonder's own, whose poll asks the page: an add-on's in its
// CPython is known to the module alone.
function found(idname) {
  if (isOwnType(idname)) return false;
  if (hasOperator(idname) || idname in registered) return true;
  const op = withString(idname, (p) => x.operator_new_named(p));
  if (op) x.operator_free(op);
  return !!op;
}

const made = new Map();
function blenderOperator(idname) {
  if (made.has(idname)) return made.get(idname);
  if (!found(idname)) return null;
  const operator = {
    blender: true,
    poll: (props, event) => {
      scene?.sync.flush();
      try {
        return guard(idname, () => !locked(idname) && inContext(event, (C) => polls(C, idname, callContext(event))));
      } catch (error) {
        // Told by the error tray, not to what asked: a menu drawing its entries.
        queueMicrotask(() => { throw error; });
        return false;
      }
    },
    // `context`: bpy.ops's call context, whose errors are Python's.
    run: (props, event, context) => {
      if (event?.type === 'NONE' && !event.pasting && PASTES.test(idname)) {
        const area = contextArea();
        return void readClipboard().then(() => inArea(area, () => operator.run(props, { ...event, pasting: true }, context)));
      }
      if (context === undefined && in3DView(idname, event)) {
        if (IN_WINDOW.test(idname)) return void scene.options.inWindow(idname, props, event);
        const result = runBlenderOperator(scene.sync, idname, props, { ...scene.options, event });
        return result.status ?? result;
      }
      const { status, error } = guard(idname, () => call(idname, props, event, callContext(event, context)));
      if (error && context !== undefined) throw new Error(error);
      return status;
    },
    // Blender's items in context (object_mode_set_itemf: the active object's modes), with RNA's names and icons.
    enumItems: (prop) => {
      if (!hasOperator(idname)) return undefined;
      scene?.sync.flush();
      const items = rnaOperators[idname]?.properties[prop]?.items ?? [];
      return blenderMain().enumItems(idname, prop).map(([id, name]) => items.find(([item]) => item === id) ?? [id, name]);
    },
  };
  made.set(idname, operator);
  return operator;
}
setDefaultOperator(blenderOperator, moduleOperators);
