// The Outliner (editors/space_outliner), Blender's own: its tree is built, drawn, selected and edited by Blender's code
// in the module (outliner-area.js) over Blender's Main, kept equal to the scene (blenkernel/main-sync.js). Its
// header is Blender's script (OUTLINER_HT_header, drawn by the shared layout renderer); its main region is the module's
// drawing as SVG (region-draw.js). Events become Blender's: a button under the pointer applies as
// Blender's handlers apply it, the rest runs Blender's keymaps on the Outliner's operators, registered by idname and
// run in the Outliner as the context area. After each, what Blender's code changed comes back to the scene.
import { blenderModule, operatorNames, pollOperator, takeOperatorPopup } from '../../bmesh/bmesh-wasm.js';
import { openPopup } from '../../windowmanager/blender-operators.js';
import { keymapHandler, blenderKeys } from '../../windowmanager/keyconfig.js';
import { keyType } from '../../windowmanager/input/keymap.js';
import { contextArea, inArea, invokeOperator, registerOperator } from '../../windowmanager/wm-operators.js';
import { trackpadGesture } from '../../windowmanager/wm-event-system.js';
import { startGestureBox } from '../../windowmanager/wm-gesture-box.js';
import { BUT_LABEL, BUT_TEXT, buttonAt, drawRecording } from '../interface/region-draw.js';
import { SvgContext } from '../interface/svg-context.js';
import { BlockView } from '../interface/block-view.js';
import { regionHeader } from '../interface/ui-tree.js';
import { headerRect } from '../interface/text-width.js';
import { screenSettings, withContextArea } from '../screen/area-settings.js';
import { createApp, h, reactive, markRaw } from 'vue';
import '../interface/layout-view.css';
import { hidden } from '../object/identity.js';
import { createSmoothScroll } from './outliner-scroll.js';
import { OutlinerArea, modifierOf, OPERATOR_FINISHED, OPERATOR_CANCELLED, OPERATOR_PASS_THROUGH, RGN_TYPE_HEADER } from './outliner-area.js';
import './space-outliner.css';

const { exports: x, cString } = blenderModule;
// The keymaps the Outliner's main region runs, in the order its handlers run them (ED_area_init).
const KEYMAPS = ['Outliner', 'View2D Buttons List', 'Screen', 'Window'];
// U.dbl_click_time in milliseconds, U.drag_threshold_mouse in pixels.
const DOUBLE_CLICK_TIME = 350, DRAG_THRESHOLD = 3;
// HEADERY: a header region's height in pixels at 1x scale; UI_UNIT_Y, a row's.
const HEADER_HEIGHT = 26, ROW_HEIGHT = 20;
const BUTTONS = ['LEFTMOUSE', 'MIDDLEMOUSE', 'RIGHTMOUSE', 'BUTTON4MOUSE', 'BUTTON5MOUSE'];
// The ui::ButtonType values of the buttons the Outliner defines.
const BUT_DRAG_LOCK = 1 << 12;

// Its operators run in the Outliner that is the context area, elsewhere in the first, but those for unused data, which
// Blender's File menu has too; View2D's act on the region they run in, so the Outliner's run in an Outliner only.
const outliners = new Set();
const outliner = () => contextArea()?.outliner ?? [...outliners][0];
for (const idname of operatorNames().filter((name) => /^(outliner\.(?!orphans_)|view2d\.)/.test(name))) {
  registerOperator(idname, {
    reason: "Blender's own, run in the Outliner the page gives its events, drags and renames",
    run: (props, event) => outliner().run(idname, props, event),
    poll: () => !!outliner()?.poll(idname),
  }, idname.startsWith('view2d.') ? 'OUTLINER' : null);
}

//   world, editor, commands: Bylonder's; scene: the scene's Main (createMainSync); rna: createRNA(host); section: its
//   area's element; header: the area's header element; place: what its screen says of it (screen/dock.js).
export function createOutliner({ world, editor, commands, sync: scene, rna, section, header, place }) {
  const region = section.querySelector('.bl-outliner') ?? section.appendChild(Object.assign(document.createElement('div'), { className: 'bl-outliner' }));
  const area = new OutlinerArea(scene.blender);
  const view = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  view.classList.add('bl-ui', 'bl-outliner-region');
  view.tabIndex = -1;
  view.setAttribute('aria-label', 'Outliner');
  region.replaceChildren(view);
  let recording = { draw: [], buttons: [] }, textField = null, pointer = [0, 0];

  // The Outliner as the context area: its operators act on it, and its menus draw with its header's `ui`.
  const outlinerArea = { space: 'OUTLINER', outliner: { run, poll: (idname) => area.inContext((C) => pollOperator(C, idname)) }, get ui() { return headerUI; }, inContext: (fn) => area.inContext(fn) };
  const inOutliner = (fn) => (...args) => inArea(outlinerArea, () => fn(...args));

  const keys = keymapHandler(KEYMAPS);
  const dispatch = inOutliner((event) => keys(event));

  // Main made current; the Outliner syncs its selection from the view layer's when Bylonder's changed, not the one the
  // file opens with (startup.blend's Outliner shows no row selected).
  let selection = null;
  const selected = () => editor.selection.nodes.map((node) => scene.objectOf(node)).join();
  function sync() {
    scene.flush();
    const next = selected();
    if (selection !== null && next !== selection) area.selectionChanged();
    selection = next;
  }

  // What Blender's code changed, drawn.
  function drawn() {
    scene.view();
    selection = selected();
  }

  // An operator's run ended: what it changed comes back, as one undo step when its type makes one.
  function finished({ status, undo }) {
    if (status & OPERATOR_FINISHED) {
      if (undo) commands.transaction(drawn);
      else drawn();
    }
    openCalledMenu();
    draw();
    return status & OPERATOR_PASS_THROUGH ? 'PASS_THROUGH' : status & OPERATOR_CANCELLED ? 'CANCELLED' : 'FINISHED';
  }

  // Blender's event for an event of Bylonder's window manager: its type and value by identifier, where it is in the
  // region (pixels, y up), and the keys held.
  const blenderEvent = (event) => event && { type: event.type.toUpperCase(), value: event.value, region: event.region ?? pointer, modifier: modifierOf(event) };

  // Runs an Outliner operator: invoked with the event that ran it (or one at the pointer, from a menu), as Blender's
  // handlers invoke it in its area's main region.
  function run(idname, props, event) {
    sync();
    const result = area.run(idname, props, blenderEvent(event) ?? { type: 'NONE', value: 'NOTHING', region: pointer });
    if (area.gesture) return startGesture(props, event?.value === 'CLICK_DRAG' ? { x: event.clientX, y: event.clientY } : null);
    const popup = takeOperatorPopup();
    if (popup) openPopup(popup, idname, props, outlinerArea, event ?? lastClient);
    return finished(result);
  }

  // The menu an operator called (WM_menu_name_call), at the pointer.
  const openCalledMenu = inOutliner(() => {
    const name = cString(x.operator_menu_called());
    if (name) invokeOperator('wm.call_menu', { name }, lastClient);
  });

  // The box gesture an invoke started (WM_gesture_box_invoke), run by Bylonder's window manager: from a drag it has
  // begun at the press. Its box goes to the operator in region pixels, with the mode gesture_modal_state_to_operator
  // gives when the keymap set none.
  function startGesture(props, begin) {
    startGestureBox(world.wm, {
      begin,
      select({ xmin, xmax, ymin, ymax }, mode) {
        const rect = view.getBoundingClientRect();
        finished(area.finishGesture({ xmin: Math.round(xmin - rect.left), xmax: Math.round(xmax - rect.left), ymin: Math.round(rect.bottom - ymax),
          ymax: Math.round(rect.bottom - ymin), wait_for_input: false, mode: props.mode ?? (mode === 'SUB' ? 'SUB' : 'ADD') }));
      },
    });
    return 'RUNNING_MODAL';
  }

  // Events in the main region: presses, clicks, double clicks and drags as wm_event_system.cc makes them.
  let press = null, lastPress = null, lastClient = { clientX: 0, clientY: 0 }, dragToggle = null;
  const regionAt = (e) => {
    const rect = view.getBoundingClientRect();
    return [e.clientX - rect.left, rect.height - (e.clientY - rect.top)];
  };
  const wmEvent = (e, type, value, extra = {}) => ({
    type: type.toLowerCase(), value, native: e, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, oskey: e.metaKey,
    region: regionAt(e), clientX: e.clientX, clientY: e.clientY, ...extra,
  });
  const handled = (e) => { e.preventDefault(); e.stopPropagation(); };

  view.addEventListener('pointerdown', (e) => {
    if (world.wm.modal) return;
    handled(e);
    view.focus({ preventScroll: true });
    view.setPointerCapture(e.pointerId);
    pointer = regionAt(e);
    lastClient = e;
    scroll.stop();
    if (textField) return finishTextEdit(true);
    const button = e.button === 0 && buttonAt(recording, ...pointer);
    if (button && ![BUT_LABEL, BUT_TEXT].includes(button.type)) return pressButton(button, e);
    const type = BUTTONS[e.button];
    const double = lastPress?.type === type && e.timeStamp - lastPress.time < DOUBLE_CLICK_TIME &&
      Math.hypot(e.clientX - lastPress.x, e.clientY - lastPress.y) < DRAG_THRESHOLD;
    // An unhandled double click goes on as a press, as wm_event_system.cc sends it again.
    const used = (double && dispatch(wmEvent(e, type, 'DOUBLE_CLICK'))) || dispatch(wmEvent(e, type, 'PRESS'));
    press = { type, x: e.clientX, y: e.clientY, e, double, used, dragged: false, touch: e.pointerType === 'touch' };
    lastPress = double ? null : { type, x: e.clientX, y: e.clientY, time: e.timeStamp };
  });
  view.addEventListener('pointermove', (e) => {
    pointer = regionAt(e);
    if (world.wm.modal) return;
    if (dragToggle) return continueDragToggle(e);
    if (area.modal) {
      finishedModal(area.handle(blenderEvent(wmEvent(e, 'MOUSEMOVE', 'NOTHING'))));
      return;
    }
    if (area.dragging) return moveDrag(e);
    if (press?.scrolling) return scroll.drag(e.clientX, e.clientY, e.timeStamp);
    if (press && !press.dragged && !press.used && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= DRAG_THRESHOLD) {
      press.dragged = true;
      // A finger dragging scrolls the rows, as on the web; a mouse drag is Blender's.
      if (press.touch) {
        press.scrolling = true;
        scroll.drag(press.x, press.y, press.e.timeStamp);
        return scroll.drag(e.clientX, e.clientY, e.timeStamp);
      }
      dispatch(wmEvent(press.e, press.type, 'CLICK_DRAG', { region: regionAt(press.e) }));
      if (area.dragging) moveDrag(e);
      return;
    }
    if (press) return;
    if (area.hoverScrollers(...pointer)) draw();
    dispatch(wmEvent(e, 'MOUSEMOVE', 'NOTHING'));
  });
  view.addEventListener('pointerup', (e) => {
    pointer = regionAt(e);
    if (world.wm.modal) return;
    if (dragToggle) { dragToggle = null; return; }
    if (press?.scrolling) {
      press = null;
      return scroll.release(e.timeStamp);
    }
    const type = BUTTONS[e.button];
    if (area.dragging) {
      press = null;
      return endDrag(type === 'LEFTMOUSE' ? area.drop(blenderEvent(wmEvent(e, type, 'RELEASE'))) : null);
    }
    if (area.modal) finishedModal(area.handle(blenderEvent(wmEvent(e, type, 'RELEASE'))));
    else dispatch(wmEvent(e, type, 'RELEASE'));
    if (press && !press.used && !press.dragged && !press.double) dispatch(wmEvent(press.e, type, 'CLICK'));
    press = null;
  });
  // The wheel scrolls by the pixels the browser gives, a trackpad's at once and a mouse wheel's notches gliding; with
  // keys held it is Blender's wheel event, for its keymaps (and never zooms the page).
  const scroll = createSmoothScroll((dx, dy) => {
    area.pan(dx, dy);
    draw();
  });
  view.addEventListener('wheel', (e) => {
    handled(e);
    pointer = regionAt(e);
    if (e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return dispatch(wmEvent(e, e.deltaY < 0 ? 'WHEELUPMOUSE' : 'WHEELDOWNMOUSE', 'PRESS'));
    const unit = [1, ROW_HEIGHT, region.clientHeight][e.deltaMode];
    if (trackpadGesture(e)) scroll.by(e.deltaX * unit, e.deltaY * unit);
    else scroll.glide(e.deltaX * unit, e.deltaY * unit);
  }, { passive: false });
  view.addEventListener('contextmenu', (e) => e.preventDefault());
  view.addEventListener('pointerenter', () => view.focus({ preventScroll: true }));
  view.addEventListener('pointerleave', () => {
    if (press) return;
    if (area.hoverScrollers(-1, -1)) draw();
    dispatch({ type: 'mousemove', value: 'NOTHING', region: [-1, -1] });
  });
  view.addEventListener('keydown', (e) => {
    if (world.wm.modal || (e.repeat && !/arrow|page/.test(keyType(e)))) return;
    if (area.dragging && e.key === 'Escape') return handled(e), endDrag(null);
    const event = { type: keyType(e), value: 'PRESS', native: e, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, oskey: e.metaKey, region: pointer, clientX: lastClient.clientX, clientY: lastClient.clientY };
    if (area.modal ? (finishedModal(area.handle(blenderEvent(event))), true) : dispatch(event)) handled(e);
  });

  // A drag an operator started (outliner.item_drag_drop): the drop it would make shows by the pointer, as
  // wm_drags_draw shows it, and the tree marks its target; the release drops, Escape or another button cancels it.
  const dragTip = Object.assign(document.createElement('div'), { className: 'bl-tooltip bl-outliner-drag', hidden: true });
  document.body.append(dragTip);
  function moveDrag(e) {
    dragTip.textContent = area.dragUpdate(blenderEvent(wmEvent(e, 'MOUSEMOVE', 'NOTHING')));
    Object.assign(dragTip.style, { left: `${e.clientX}px`, top: `${e.clientY}px` });
    dragTip.hidden = !dragTip.textContent;
    draw();
  }
  function endDrag(result) {
    dragTip.hidden = true;
    if (result) return finished(result);
    area.dragCancel();
    draw();
  }

  const finishedModal = (result) => { if (!area.modal) finished(result); else draw(); };

  // A button applied as interface_handlers.cc applies it: a toggle flips, and dragging over the toggles of its column
  // sets them alike (BUT_DRAG_LOCK).
  function pressButton(button, e) {
    sync();
    const value = area.press(button.index, { modifier: modifierOf(wmEvent(e, 'LEFTMOUSE', 'PRESS')) });
    if (button.flag & BUT_DRAG_LOCK) dragToggle = { value, type: button.type, column: button.rect[0], pressed: new Set([button.index]) };
    commands.transaction(drawn);
    draw();
  }
  function continueDragToggle(e) {
    const button = buttonAt(recording, ...regionAt(e));
    if (!button || button.type !== dragToggle.type || button.rect[0] !== dragToggle.column || dragToggle.pressed.has(button.index)) return;
    dragToggle.pressed.add(button.index);
    if (button.selected !== dragToggle.value) {
      sync();
      area.press(button.index, { value: Number(dragToggle.value) });
      commands.transaction(drawn);
      draw();
    }
  }

  // A text button being edited (an item's rename): Bylonder's field over it until Return applies or Escape cancels.
  function startTextEdit(button) {
    const [x0, y0, x1, y1] = button.rect, height = region.clientHeight;
    textField = Object.assign(document.createElement('input'), { className: 'bl-field bl-outliner-rename', value: button.text, maxLength: button.maxlength - 1 });
    Object.assign(textField.style, { left: `${x0}px`, top: `${height - y1}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    textField.dataset.index = button.index;
    textField.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finishTextEdit(true);
      else if (e.key === 'Escape') finishTextEdit(false);
    });
    textField.addEventListener('blur', () => finishTextEdit(true));
    region.append(textField);
    textField.focus();
    textField.select();
  }
  function finishTextEdit(apply) {
    const field = textField;
    if (!field) return;
    textField = null;
    field.remove();
    sync();
    area.editText(Number(field.dataset.index), apply ? field.value : null);
    if (apply) commands.transaction(drawn);
    draw();
    view.focus({ preventScroll: true });
  }

  // The header: OUTLINER_HT_header laid out by Blender in the header region, drawn by block-view.js.
  const headerState = reactive({ revision: 0 });
  const headerUI = markRaw({
    inContext: (fn) => area.inContext(fn, RGN_TYPE_HEADER),
    refresh: () => draw(),
    undoPush: () => commands.transaction(drawn),
    report: (error) => rna.host.notify?.(error.message ?? String(error)),
    run: (idname, props, event) => { inOutliner(() => invokeOperator(idname, props, event))(); draw(); },
    keys: (idname, props) => blenderKeys(KEYMAPS, idname, props),
  });
  const headerHost = Object.assign(document.createElement('div'), { className: 'bl-ui bl-outliner-header flex min-w-0 flex-1 items-center' });
  header?.append(headerHost);
  const headerApp = createApp({ render: () => {
    void headerState.revision;
    const header = headerRect(headerHost);
    area.layoutHeader(header.width || region.clientWidth, header.height || HEADER_HEIGHT);
    sync();
    return (headerUI.inContext((C) => regionHeader(C)) ?? []).map((tree) => h(BlockView, { tree, ui: headerUI, header: true }));
  } });
  headerApp.mount(headerHost);
  const drawHeader = () => { headerState.revision++; };

  // Draws the main region from the module's recording; a text button being edited shows Bylonder's field.
  let signature = '';
  function draw() {
    const width = region.clientWidth, height = region.clientHeight;
    if (!width || !height) return;
    if (area.size[0] !== width || area.size[1] !== height) area.resize(width, height);
    sync();
    recording = area.draw();
    const ctx = new SvgContext(width, height);
    drawRecording(ctx, recording, { height });
    ctx.flush(view);
    const editing = recording.buttons.find((b) => b.type === BUT_TEXT && b.active);
    if (editing && !textField) startTextEdit(editing);
    drawHeader();
  }

  // Redraws when Bylonder's data the Outliner shows changed.
  function refresh() {
    const next = JSON.stringify([world.objects.map((n) => [n.uniqueId, n.name, n.parent?.uniqueId, hidden(n), n.metadata?.wbDeleted, n.metadata?.wbLocked,
      n.metadata?.wbHideRender, n.metadata?.wbMode, editor.selection.has(n)]), editor.selection.active?.uniqueId, world.collections.state]);
    if (next !== signature) {
      signature = next;
      draw();
    }
  }
  const settle = screenSettings((fn) => area.inContext((C) => withContextArea(C, fn)));
  const placed = ({ detail }) => { if (settle(detail)) draw(); };
  section.addEventListener('editor-place', placed);
  outliners.add(outlinerArea.outliner);
  if (place) placed({ detail: place });
  const resized = new ResizeObserver(() => draw());
  resized.observe(region);
  const unsubscribe = world.collections.subscribe(() => refresh());
  draw();

  return { refresh, draw, area, dispose() { settle.end(); outliners.delete(outlinerArea.outliner); section.removeEventListener('editor-place', placed); scroll.stop(); resized.disconnect(); unsubscribe(); area.cancel(); dragTip.remove(); headerApp.unmount(); } };
}
