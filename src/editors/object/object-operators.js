// Blender's operators run in the 3D View, on Main kept equal to the scene (main-sync.js), and the `bylonder.*` operators
// Bylonder adds to Blender's Object menu.
import { registerOperator, appendMenu, kw, invokeOperator, contextArea, spaceOf, moves } from '../../windowmanager/wm-operators.js';
import { pointerPosition } from '../interface/menu.js';
import { runModal } from '../space_view3d/view3d-modal.js';
import { regionView3D } from '../space_view3d/view3d-project.js';
import { OPERATOR_FINISHED } from '../../bmesh/bmesh-wasm.js';
import { guard } from '../../windowmanager/wm-guard.js';

//   host: commit() an undo step, wm() the window manager, pointer() its last pointer event, view() the 3D View under it.
// Runs an operator on Main with the selected objects' geometry given to it, as one undo step: its exec, or invoked with
// the event that ran it in the 3D View, as Blender's window manager runs it (view3d-modal.js), so a modal operator or
// a macro (object.duplicate_move) runs on with the following events, written back as it goes. A popup its invoke opened
// runs it again by exec with what it chose, or, for a properties dialog, runs the operator it kept.
export const runBlenderOperator = (sync, idname, props, options) => guard(idname, () => runInView(sync, idname, props, options));
function runInView(sync, idname, props, options) {
  const { event, keying, notify, commit, wm, pointer } = options;
  // An Add menu's operator runs in the 3D View (object.camera_add sets a scene without a camera's camera through it).
  const view = event?.view ?? options.view();
  if (!event) {
    if (view && /^object\.\w+_add$/.test(idname) && spaceOf(contextArea()) === 'VIEW_3D') sync.blender.view = regionView3D(view);
    return inMain(sync, options, () => sync.blender.run(idname, props));
  }
  if (!view) return inMain(sync, options, () => sync.blender.run(idname, props));
  let invoked = {};
  const moving = moves(idname);
  const keyed = (run) => { let result; keying(() => { result = run(); }); return result; };
  const target = {
    invoke: (...args) => (invoked = keyed(() => sync.blender.invoke(...args))),
    modal: (...args) => guard(idname, () => keyed(() => sync.blender.modal(...args))),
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
      if (invoked.popup) openModulePopup(sync, invoked.popup, event, { idname, finish: (chosen) => guard(idname, () => finish(chosen)) });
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
// as Blender's menus call them, with that event (none: at the pointer). `ui`: the region its buttons apply in (block-view.js's contract). A
// panel opens as wm.call_panel opens it.
export function openModulePopup(sync, popup, event, { idname, ui, finish = () => {} } = {}) {
  const pointer = pointerPosition(), at = { x: event?.clientX ?? event?.x ?? pointer.x, y: event?.clientY ?? event?.y ?? pointer.y };
  if (popup.type === 'PANEL') return invokeOperator('wm.call_panel', { name: popup.title, keep_open: !!popup.text }, { type: 'NONE', value: 'NOTHING', clientX: at.x, clientY: at.y });
  import('../../windowmanager/wm-popups.js').then(({ openPopup }) => openPopup(popup, {
    idname, at, finish, ui,
    run: (id, values) => invokeOperator(id, values, { type: 'NONE', value: 'NOTHING', clientX: at.x, clientY: at.y }),
    C: sync.blender.C,
    enumItems: (prop) => sync.blender.enumItems(idname, prop),
  }));
}

const LOCAL_VIEW = 'Babylon draws the scene, so the page hides the other objects';
// The Object menu's entries Blender has no operator for, added as an add-on would: a parent Empty made for the
// selection, and its children set free. `creator` ends a pending Add first.
export function registerObjectOperators({ editor, commands, creator }) {
  const has = () => editor.selection.size > 0;
  registerOperator('view3d.localview', { reason: LOCAL_VIEW, poll: has, run: () => commands.isolate() });
  const extras = {
    'bylonder.group': ['Parent to New Empty', () => editor.selection.size > 1, () => editor.group()],
    'bylonder.ungroup': ['Clear Empty Parent', () => editor.selection.roots.some((node) => node.metadata?.group), () => editor.ungroup()],
  };
  for (const [idname, [, poll, run]] of Object.entries(extras)) registerOperator(idname, { poll, run: () => { creator.finish(); run(); } });
  appendMenu('VIEW3D_MT_object', ({ layout }) => {
    layout.separator();
    for (const [idname, [text]] of Object.entries(extras)) layout.operator(idname, kw({ text }));
  });
}
