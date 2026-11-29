// Object Mode operators: Blender's own where the module runs them, on Main kept equal to the scene (main-sync.js), else Bylonder's actions
// (object-actions.js) as the Blender operators they name, so Blender's own 3D View menus and keymaps run them. Actions
// Blender lacks are `bylonder.*` operators, added to Blender's Object menu as an add-on would.
import { registerOperator, registerFallback, appendMenu, kw, invokeOperator, contextArea } from '../../windowmanager/wm-operators.js';
import rnaOperators from '../../makesrna/rna-operators.json' with { type: 'json' };
import { runModal } from '../space_view3d/view3d-modal.js';
import { regionView3D } from '../space_view3d/view3d-project.js';
import { OPERATOR_FINISHED } from '../../bmesh/bmesh-wasm.js';

// Enum items Blender makes from the context (parent_set_enum_itemf in object_relations.cc); the rest are Blender's
// static items (rna-operators.json).
const ENUMS = {};
// Blender's Object Mode operators, run by Blender's code in the module (tests/objects-wasm.test.js) where Bylonder has no
// action of its own for them, with its physics: particle systems and their settings, point caches, rigid bodies,
// boids and dynamic paint; Sculpt Mode's; and Ctrl Tab's mode toggle (an armature's Pose Mode).
const blenderOperators = (blender) => blender.operators().filter((idname) => /^(object|mesh|particle|ptcache|rigidbody|boid|dpaint|sculpt|paint|brush|grease_pencil)\.|^view3d\.(object_mode_pie_or_toggle|camera_to_view)$/.test(idname));
const isOperator = (id) => /^[a-z0-9_]+\.[a-z0-9_]+$/.test(id);
// Transforms and the macros that end in one, whose modal steps move elements without changing topology or selection.
export const moves = (idname) => /^transform\.|_(move|slide|shrink_fatten)$/.test(idname ?? '');

//   host: commit() an undo step, wm() the window manager, pointer() its last pointer event, view() the 3D View under it.
// Runs an operator on Main with the selected objects' geometry given to it, as one undo step: its exec, or invoked with
// the event that ran it in the 3D View, as Blender's window manager runs it (view3d-modal.js), so a modal operator or
// a macro (object.duplicate_move) runs on with the following events, written back as it goes. A popup its invoke opened
// runs it again by exec with what it chose, or, for a properties dialog, runs the operator it kept.
export function runBlenderOperator(sync, idname, props, options) {
  const { event, keying, notify, commit, wm, pointer } = options;
  // From one of Blender's own areas (its buttons), it runs in that area's context, which its editor set; an Add menu's
  // operator, in the 3D View (object.camera_add sets a scene without a camera's camera through it).
  const view = event?.view ?? options.view();
  if (!event || contextArea()?.blender) {
    if (view && /^object\.\w+_add$/.test(idname) && [undefined, 'VIEW_3D'].includes(contextArea()?.space)) sync.blender.view = regionView3D(view);
    return inMain(sync, options, () => sync.blender.run(idname, props));
  }
  if (!view) return inMain(sync, options, () => sync.blender.run(idname, props));
  let invoked = {};
  const moving = moves(idname);
  const keyed = (run) => { let result; keying(() => { result = run(); }); return result; };
  const target = {
    invoke: (...args) => (invoked = keyed(() => sync.blender.invoke(...args))),
    modal: (...args) => keyed(() => sync.blender.modal(...args)),
    modalItem: (...args) => sync.blender.modalItem(...args),
    get status() { return sync.blender.status; },
  };
  sync.begin({ meshes: sync.selected() });
  sync.blender.view = regionView3D(view);
  options.inView?.();
  return runModal({
    wm: wm(), view, pointer: pointer(), target, idname, props, event, notify,
    step: () => sync.view({ moving }),
    end: (status) => {
      sync.end({ moving });
      if (status & OPERATOR_FINISHED) commit();
      if (status & OPERATOR_FINISHED && sync.blender.cameraView) view.enterCameraView();
      if (invoked.menu) invokeOperator('wm.call_menu', { name: invoked.menu }, event);
      const finish = invoked.dialog
        ? (chosen) => (chosen ? inMain(sync, options, () => sync.blender.finishPopup(invoked.dialog, true)) : sync.blender.finishPopup(invoked.dialog, false))
        : (chosen) => chosen && runBlenderOperator(sync, idname, { ...invoked.values, ...chosen }, { ...options, event: null });
      if (invoked.popup) openModulePopup(sync, invoked.popup, event, { idname, finish });
    },
  }).status;
}
// Runs Blender's code on Main as one undo step, its report shown.
function inMain(sync, { transaction, notify, keying }, run) {
  let result;
  transaction(() => sync.run(() => keying(() => { result = run(); }), { meshes: sync.selected() }));
  if (result.report) notify(result.report);
  return result;
}

// Opens a popup the module's operators or menus made (wm-popups.js) at an event's pointer; its menu items are invoked
// as Blender's menus call them, with that event.
export function openModulePopup(sync, popup, event, { idname, finish = () => {} } = {}) {
  const at = { x: event?.clientX ?? event?.x ?? innerWidth / 2, y: event?.clientY ?? event?.y ?? innerHeight / 2 };
  import('../../windowmanager/wm-popups.js').then(({ openPopup }) => openPopup(popup, {
    idname, at, finish,
    run: (id, values) => invokeOperator(id, values, { type: 'NONE', value: 'NOTHING', clientX: at.x, clientY: at.y }),
    C: sync.blender.C,
    enumItems: (prop) => sync.blender.enumItems(idname, prop),
  }));
}
const OBJECT_MENU_EXTRAS = ['rename', 'group', 'ungroup'];

//   sync: the scene's (createMainSync); transaction(fn): an undo step around a change; notify(text): a report;
//   keying(run): runs an operator that may insert keys (auto keying), for the animation to take them.
export function registerObjectOperators(registry, { sync, transaction, notify, keying = (fn) => fn(), ...host } = {}) {
  const options = { transaction, notify, keying, ...host };
  if (sync) for (const idname of blenderOperators(sync.blender)) registerFallback(idname, {
    blender: true,
    poll: () => { sync.flush(); return sync.blender.poll(idname); },
    run: (props, event) => runBlenderOperator(sync, idname, props, { ...options, event }),
    // Blender's items in context (object_mode_set_itemf: the active object's modes), with RNA's names and icons.
    enumItems: (prop) => {
      sync.flush();
      const items = rnaOperators[idname]?.properties[prop]?.items ?? [];
      return sync.blender.enumItems(idname, prop).map(([id, name]) => items.find(([item]) => item === id) ?? [id, name]);
    },
  });
  const named = (action) => [action.blender ?? []].flat();
  for (const idname of new Set(registry.actions.flatMap(named).filter(isOperator))) {
    const action = () => registry.actions.find((a) => named(a).includes(idname));
    registerOperator(idname, {
      poll: () => action().enabled?.() ?? true,
      enumItems: (prop) => action()?.enumItems?.(prop) ?? ENUMS[idname]?.[prop],
      run: (props) => registry.invoke(action().id, props),
    });
  }
  const extra = (id) => registry.actions.find((action) => action.id === id);
  const bylonder = (id) => 'bylonder.' + id.replace(/-/g, '_');
  for (const id of OBJECT_MENU_EXTRAS) {
    registerOperator(bylonder(id), { poll: () => extra(id).enabled?.() ?? true, run: () => registry.invoke(id) });
  }
  // F2's panel (TOPBAR_PT_name) renames the active object.
  registerOperator('wm.call_panel', { supports: ({ name }) => name === 'TOPBAR_PT_name', poll: () => extra('rename').enabled(), run: () => registry.invoke('rename') });
  appendMenu('VIEW3D_MT_object', ({ layout }) => {
    layout.separator();
    for (const id of OBJECT_MENU_EXTRAS) layout.operator(bylonder(id), kw({ text: extra(id).label }));
  });
}
