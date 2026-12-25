// Blender's layout trees (ui-tree.js: what Blender's uiLayout laid out in the module) drawn by the browser: a layout
// is a row, column, split, box or flow of what it holds, sized in proportion to the widths Blender gave them; a button
// is one widget per Blender button type, showing what Blender's button shows (its text, the value it displays, its
// icon, pressed or not). Pressing one applies it as Blender applies it (ui_button_press), an operator button runs its
// operator, a property's value is set through RNA (bpy_rna.js) and then the button's functions run; a button that
// opens something (a menu, an enum's items, a popover) has the module lay that out too.
//
// API, for any editor that draws Blender's trees:
//   h(BlockView, { tree, ui })          a layout tree
//   h(PanelsView, { panels, ui })       a region's panels (ui-tree.js regionPanels)
//   treeMenu(tree, ui)                  a menu tree as menu.js entries (tree-menu.js)
// `ui`: { inContext(fn(C)): runs fn with the region's context, refresh(), undoPush(name, button), run(idname, props, event),
//   keys(idname, props): a shortcut, panelClosed(id, closed), report(error), button(b): a property button as the
//   active button its keymap and context menu act on (keyframing-button.js blenderButton), dragged(b, event): a grid
//   view's item dragged (what its drag starts runs on in Blender's window) }
import { cloneVNode, createApp, defineComponent, h, ref } from 'vue';
import { unavailable } from '../../coverage/unavailable.js';
import { NumberField } from './components/ui/number-field/index.js';
import { CurveField } from './components/ui/curve-field/index.js';
import { ColorField, ColorWheel } from './components/ui/color-picker/index.js';
import { ColorRamp } from './components/ui/color-ramp/index.js';
import { DirectionBall } from './components/ui/direction-ball/index.js';
import { ListGrip, ListScroll } from './components/ui/list-handle/index.js';
import { Scope } from './components/ui/scope/index.js';
import { HSL, HSV, toDisplay, toScene } from './components/color.js';
import { buttonState, curveEdits, rampEdits, rnaKey } from './button-data.js';
import { openMenu } from './menu.js';
import { icon, label, button, checkbox, textField, menuButton, pulldown, colorSwatch, displayValue, itemChar } from './layout-view.js';
import { rnaProperty } from '../../makesrna/rna.js';
import { contextStruct, pointerStruct } from '../../python/bpy_rna.js';
import { buttonMenu, buttonApplied, buttonValueSet, buttonTextSet, buttonRename, viewItemContextMenu, regionHeader, regionPanels, categorySet } from './ui-tree.js';
import { WM_DRAG_THRESHOLD_MOUSE } from '../../windowmanager/wm-event-system.js';
import { keyType } from '../../windowmanager/input/keymap.js';
import { onBack } from '../../windowmanager/wm-back.js';
import { treeMenu, treeSearch, propSearchItems, press, runOperator } from './tree-menu.js';
import { parse as parseUnit, editText as unitText } from '../../blenkernel/unit.js';
import { hoverButton, leaveButton } from '../animation/keyframing-button.js';
import { operatorTip } from '../../windowmanager/wm-operators.js';
import { PreviewImage, iconSource, isRendered } from './preview-image.js';
import rnaOperators from '../../makesrna/rna-operators.json' with { type: 'json' };

const W = 'bl-widget';
const struct = ({ pointer }) => pointerStruct(...pointer);
// The enum item a row or tab button sets, from its property's RNA.
const enumItem = (b) => (b.rna ? [...struct(b.rna).bl_rna.properties.get(b.rna.prop).enum_items].find((item) => item.value === b.value) : undefined);

// A button's tooltip as Blender's gives it (ui_tooltip_data_from_button): its name where the button shows none, its
// operator's or property's description, and the enum item it sets.
// Why a property button's setting does nothing in Bylonder yet (coverage/unavailable.js), or undefined.
const unavailableOf = (b) => b.rna && unavailable(struct(b.rna).bl_rna.identifier, b.rna.prop);

function buttonTip(b) {
  const custom = b.operator && operatorTip(b.operator, b.properties);
  if (custom) return custom;
  const rna = b.operator ? rnaOperators[b.operator] : b.rna && struct(b.rna).bl_rna.properties.get(b.rna.prop);
  const item = (b.type === 'ROW' || b.type === 'TAB') && enumItem(b), tip = b.tip || rna?.description || '';
  const name = !item && !(b.display ?? b.text) && rna?.name !== tip && rna?.name;
  const missing = unavailableOf(b);
  return [name, tip && (item ? `${tip}: ${item.name}` : `${tip}.`), item?.description, missing && `Not available in Bylonder yet. ${missing}`]
    .filter(Boolean).join('\n') || undefined;
}

// A button aligned with its neighbours (ui_block_align_calc): the corners it squares, its outline, which the button
// before it already drew where they meet, and its emboss, which only the lowest has (draw_emboss).
function alignedShape(aligned) {
  if (!aligned) return {};
  const square = (a, b) => (aligned.includes(a) || aligned.includes(b) ? '0' : 'var(--bl-radius, 4px)');
  const lines = [['L', '1px 0'], ['T', '0 1px'], ['R', '-1px 0'], ['B', '0 -1px']].filter(([side]) => !['L', 'T'].includes(side) || !aligned.includes(side));
  const outline = lines.length === 4 ? ['inset 0 0 0 1px'] : lines.map(([, line]) => `inset ${line}`);
  return { borderRadius: [square('T', 'L'), square('T', 'R'), square('B', 'R'), square('B', 'L')].join(' '),
    boxShadow: [...outline.map((line) => `${line} var(--bl-wcol-outline)`), !aligned.includes('B') && '0 1px var(--bl-wcol-emboss)'].filter(Boolean).join(',') };
}
// The state of the property a button shows, in Blender's order (widget_color_blend_from_flags), whose theme color its
// own is blended with.
const STATES = ['changed', 'keyed', 'animated', 'driven', 'overridden'];
const stateOf = (b) => (b.emboss === 'NONE' ? undefined : STATES.find((state) => b[state]));
const withState = (vnode, b) => { const state = vnode && stateOf(b); return state ? cloneVNode(vnode, { class: 'bl-state', style: { '--bl-state': `var(--bl-state-${state})` } }) : vnode; };

// A property button's value and its setting through RNA, then the button's functions (ui_apply_but_funcs_after).
function rnaValue(b) {
  const data = struct(b.rna), value = data[rnaKey(data, b.rna.prop)];
  return b.rna.index >= 0 && value?.__getitem__ ? value.__getitem__(b.rna.index) : value;
}
function setRna(b, value, ui, finish = true) {
  try {
    // A button of a property that is not an array may still carry index 0 (rnaindex), as rnaValue reads it.
    const data = struct(b.rna), key = rnaKey(data, b.rna.prop), array = b.rna.index >= 0 && data[key]?.__getitem__;
    if (array) data[key][b.rna.index] = value;
    // A custom property's array is read as a copy: it is written whole.
    else if (b.rna.index >= 0 && Array.isArray(data[key])) data[key] = data[key].map((v, i) => (i === b.rna.index ? value : v));
    else data[key] = value;
    ui.inContext((C) => buttonApplied(C, b));
    if (finish) ui.undoPush(b.tip || b.rna.prop, b);
    ui.refresh();
  } catch (error) {
    ui.report?.(error);
  }
}

// A key event button (a keymap item's key, ui_do_but_HOTKEYEVT): a click waits for the next key, which becomes the
// property's event type, with the modifiers held for a full event (HOTKEY_EVENT: its item's shift, ctrl, alt and
// oskey); Escape cancels.
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);
function captureKey(b, ui, target) {
  target.setAttribute('aria-pressed', 'true');
  target.title = 'Press a key';
  const keydown = (e) => {
    if (MODIFIER_KEYS.has(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    removeEventListener('keydown', keydown, true);
    if (e.key === 'Escape') return ui.refresh();
    if (b.type === 'HOTKEY_EVENT') Object.assign(struct(b.rna), { shift: +e.shiftKey, ctrl: +e.ctrlKey, alt: +e.altKey, oskey: +e.metaKey });
    setRna(b, keyType(e).toUpperCase().replace(/^SPACEBAR$/, 'SPACE'), ui);
  };
  addEventListener('keydown', keydown, true);
}

// What a button opens, laid out by the module: a popover's panel below the button, else a menu.
function open(b, ui, event) {
  const load = () => ui.inContext((C) => buttonMenu(C, b) ?? buttonMenu(C, relocated(C, b) ?? b)), tree = load();
  if (!tree) return;
  if (b.popover || b.type === 'POPOVER') return openPopover(load, ui, event.currentTarget);
  const placed = (tree) => tree && { ...tree, children: [{ kind: 'placed', children: buttonsOf(tree) }] };
  if (placedGrid(tree)) return openPopover(() => placed(load()), ui, event.currentTarget, true);
  const find = treeSearch(tree, ui);
  if (find) return openMenu([], event.currentTarget, undefined, { find });
  const editorType = b.rna?.owner === 'Area' && b.rna.prop === 'ui_type';
  openMenu(treeMenu(tree, ui, editorType ? event.currentTarget : undefined), event.currentTarget, b.type === 'MENU' ? b.text : undefined);
}


// The button drawn again in place of `b` once its region redrew (Blender's blocks are new each draw): the one in the
// region's header or panels that shows the same thing.
const sameButton = (a, b) => ['type', 'popover', 'menu', 'operator', 'text'].every((key) => a[key] === b[key]) && a.rna?.prop === b.rna?.prop;
function relocated(C, b) {
  const find = (node) => (node?.kind === 'button' ? (sameButton(node, b) ? node : null)
    : node && typeof node === 'object' ? Object.values(node).reduce((found, child) => found ?? find(child), null) : null);
  return find(regionHeader(C)) ?? find(regionPanels(C));
}

// How far over the pointer a popup starts, in pixels: the pointer stands in its first row.
const POPUP_ABOVE = 16;

const buttonsOf = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttonsOf));
// A block whose buttons Blender placed itself in a grid (uiDefBut's rects, as template_icon_view's popup lays its icons):
// no layout, so the module gives its buttons as one column, though they stand side by side.
const placedGrid = (tree) => {
  const buttons = tree.children?.length === 1 ? tree.children[0].children ?? [] : [];
  return buttons.length > 1 && buttons.every((b) => b.kind === 'button' && b.x !== undefined) && new Set(buttons.map((b) => b.x)).size > 1;
};

// A popover's panel, below the button that opened it or, at a point (wm.call_panel), under the pointer; its tree is
// loaded again after each edit in it or its region (Blender redraws an open popup). A press outside or Escape closes it
// (the topmost one, as ui_handle_menu_event), Return in a field or one of its buttons when it closes on a press
// (`closeOnPress`: a menu's block). Its field that begins in edit (activate_init: F2's name) has the keys; Escape leaves
// the edit first.
export function openPopover(load, regionUI, at, closeOnPress = false) {
  const edits = ref(0), after = (fn) => (...args) => { fn(...args); edits.value++; };
  const ui = Object.create(regionUI, { popup: { value: true }, ...Object.fromEntries(['refresh', 'undoPush', 'run'].map((name) => [name, { value: after(regionUI[name]) }])) });
  const r = at instanceof Element ? at.getBoundingClientRect() : { left: at.x, top: at.y, bottom: at.y };
  const tree = load(), host = document.createElement('div');
  host.className = 'bl-ui bl-popover-block flex flex-col';
  const width = tree.children?.[0]?.kind === 'placed' ? 'max-content' : `calc(var(--bl-row) * ${Math.max(10, tree.children?.[0]?.w ?? 10)})`;
  Object.assign(host.style, { left: `${r.left}px`, top: `${r.bottom + 2}px`, width });
  document.body.append(host);
  const dismiss = () => { app.unmount(); host.remove(); removeEventListener('pointerdown', close, true); removeEventListener('keydown', escape, true); releaseBack(); return true; };
  // A press in a popover opened from it (a sub-menu's block) keeps it open.
  const close = (e) => { if (!host.contains(e.target) && !e.target.closest?.('.bl-popover-block')) dismiss(); };
  const releaseBack = onBack(dismiss);
  const escape = (e) => {
    if (e.key !== 'Escape' || (host.contains(e.target) && e.target.matches('input')) || document.querySelector('.bl-menu') || [...document.querySelectorAll('.bl-popover-block')].at(-1) !== host) return;
    e.preventDefault();
    e.stopPropagation();
    dismiss();
  };
  addEventListener('pointerdown', close, true);
  addEventListener('keydown', escape, true);
  if (closeOnPress) {
    host.addEventListener('click', (e) => { if (e.target.closest('button')) setTimeout(dismiss); });
    host.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) setTimeout(dismiss); }, true);
  }
  const version = () => `${ui.edits} ${edits.value}`;
  let shown = version(), current = tree;
  const app = createApp({ render: () => {
    if (version() !== shown) { shown = version(); current = load() ?? current; }
    return h(BlockView, { tree: current, ui });
  } });
  app.mount(host);
  // Inside the window, as Blender keeps a popup (ui_popup_block_position), a point near its middle and first row.
  const { width: w, height } = host.getBoundingClientRect(), popup = !(at instanceof Element);
  const left = popup ? r.left - w / 2 : r.left, top = popup ? r.top - POPUP_ABOVE : r.bottom + 2;
  host.style.left = `${Math.max(0, Math.min(left, innerWidth - w))}px`;
  host.style.top = `${Math.max(0, top + height <= innerHeight ? top : popup ? innerHeight - height : r.top - height - 2)}px`;
}

// The RNA property a number button edits, as the interface shows it: its type, subtype, unit and precision as Blender
// defines it for the data (ui-tree.cc), over the static description.
const meta = (b) => {
  if (!b.rna) return { type: 'F', unit: b.unit };
  const { type, subtype, unit, precision } = b.rna;
  return { ...rnaProperty(b.rna.owner, b.rna.prop), ...(type && { type, subtype, unit: b.unit ?? unit, precision }) };
};
const unitOf = (m) => (m.unit === 'LENGTH' ? 'length' : m.unit === 'ROTATION' ? 'angle' : null);

function number(b, env) {
  const { ui } = env, m = { ...meta(b), min: b.min, max: b.max, soft_min: b.soft_min, soft_max: b.soft_max };
  const value = b.rna ? Number(rnaValue(b)) : b.value ?? 0;
  const set = (v, finish) => (b.rna ? setRna(b, v, ui, finish) : (ui.inContext((C) => buttonValueSet(C, b, v)), ui.refresh()));
  return h(NumberField, {
    modelValue: value, label: (b.text ?? '').replace(/:\s*$/, ''), item: b.rna?.index >= 0 ? itemChar(m, b.rna.index) : '', meta: m, disabled: b.disabled, inactive: b.inactive, class: W, style: { ...alignedShape(b.aligned), ...(b.h < 1 && { height: `calc(var(--bl-row) * ${b.h})` }) },
    slider: b.type === 'NUMSLIDER', display: (v) => displayValue(m, v), editText: (v) => (unitOf(m) ? unitText(v, unitOf(m)) : String(Number(v.toFixed(6)))),
    parse: (text) => parseUnit(String(text).replace(/\s*(mm|W|kg|s|K|nm|Hz|px|%)\s*$/, ''), unitOf(m)),
    'onUpdate:modelValue': (v) => set(v, false), onCommit: () => ui.undoPush(b.tip || b.rna?.prop || 'Value', b),
  });
}

// Blender's button types a layout had that no widget draws yet, for the Blender Coverage view.
export const undrawnButtons = new Set();

// A property's whole array set (a color, a direction), whatever element its button shows.
const setArray = (b, value, ui, finish) => setRna({ ...b, rna: { ...b.rna, index: -1 } }, value, ui, finish);

// An edit of the data a button draws, then its functions; `finish` ends it as an undo step.
function editData(b, ui, edit, finish) {
  edit();
  ui.inContext((C) => buttonApplied(C, b));
  if (finish) ui.undoPush(b.tip || b.rna?.prop || b.text || b.type);
  ui.refresh();
}
// What the square and the strip of each color picker show across and up them (Preferences > Interface > Color Picker
// Type, uiTemplateColorPicker); beside a circle the strip is the value, or the lightness.
const PICKER_AXES = { SQUARE_SV: [['v', 's'], ['h']], SQUARE_HS: [['h', 's'], ['v']], SQUARE_HV: [['h', 'v'], ['s']] };
const LIST_ROW = 20;

// The buttons that draw data their tree leaves out (button-data.js).
const DATA_BUTTONS = new Set(['CURVE', 'CURVEPROFILE', 'COLORBAND', 'HSVCIRCLE', 'HSVCUBE', 'UNITVEC', 'HISTOGRAM', 'WAVEFORM', 'VECTORSCOPE', 'SCROLL', 'GRIP']);
function dataWidget(b, { ui }, disabled) {
  const state = buttonState(b, ui), name = b.tip || b.text || b.rna?.prop, props = { state, name, disabled };
  if (b.type === 'GRIP') return h(ListGrip, { value: b.value, row: LIST_ROW, disabled, onChange: (value) => { ui.inContext((C) => buttonValueSet(C, b, value)); ui.refresh(); } }, () => icon(b.icon));
  if (!state) return null;
  switch (b.type) {
    case 'SCROLL': return h(ListScroll, { value: state.value, max: state.max, rows: b.h, onChange: (value) => { ui.inContext((C) => buttonValueSet(C, b, value)); ui.refresh(); } });
    case 'CURVE': case 'CURVEPROFILE': {
      const on = (edit) => (...args) => editData(b, ui, () => curveEdits[edit](b, state.address, ...args));
      return h(CurveField, { ...props, onSelect: on('select'), onAdd: on('add'), onMove: on('move'), onPan: on('pan'), onRemove: on('remove'), onCommit: () => editData(b, ui, () => {}, true) });
    }
    case 'COLORBAND': {
      const on = (edit) => (...args) => editData(b, ui, () => rampEdits[edit](b, ...args));
      return h(ColorRamp, { ...props, onSelect: on('select'), onAdd: on('add'), onMove: on('move'), onCommit: () => editData(b, ui, () => {}, true) });
    }
    case 'UNITVEC': return h(DirectionBall, { direction: state, name, disabled, onChange: (value, finish) => setArray(b, value, ui, finish) });
    case 'HSVCIRCLE': case 'HSVCUBE': {
      const gamma = b.rna.subtype === 'COLOR_GAMMA', type = contextStruct().preferences.view.color_picker_type, model = type === 'CIRCLE_HSL' ? HSL : HSV;
      const color = { color: toDisplay(state, gamma), model, name, disabled, onChange: (value, finish) => setArray(b, [...toScene(value, gamma), ...state.slice(3)], ui, finish) };
      if (b.type === 'HSVCIRCLE') return h(ColorWheel, color);
      const [square, strip] = PICKER_AXES[type] ?? [], [across, up] = square ? (b.h > 2 ? square : strip) : [undefined, model.third];
      return h(ColorField, { ...color, across, up });
    }
    default: return h(Scope, { ...props, type: b.type });
  }
}

// A property button is the region's active button while the pointer is over it, and its right click opens Blender's
// context menu of it.
function buttonNode(b, env) {
  let vnode = withState(widgetNode(b, env), b);
  // A rendered icon (template_icon_view's) as large as a button taller than a row.
  if (vnode && b.h > 1.5 && b.type !== 'PREVIEW_TILE' && isRendered(iconSource(b))) vnode = cloneVNode(vnode, { class: 'bl-icon-view' });
  if (!vnode || !b.rna || !env.ui.button) return vnode;
  const button = env.ui.button(b);
  return cloneVNode(vnode, { onPointerenter: (e) => hoverButton(button, e.currentTarget), onPointerleave: (e) => leaveButton(e.currentTarget),
    onContextmenu: (e) => { e.preventDefault(); button.menu(e); } });
}


function widgetNode(b, env) {
  const { ui } = env, text = b.text ?? '', shown = b.display ?? text, iconName = iconSource(b);
  // A scaled layout's buttons (scale_y), those that draw data and a tree view's spacer labels keep the height Blender gave them.
  const style = { ...(b.type !== 'GRIP' && alignedShape(b.aligned)), ...((b.h > 1 || (b.type.includes('TOGGLE') && b.h < 0.9) || DATA_BUTTONS.has(b.type) || (b.type === 'LABEL' && b.h < 1)) && { height: `calc(var(--bl-row) * ${b.h})` }) };
  const common = { disabled: b.disabled || !env.enabled, inactive: b.inactive || !env.active || !!unavailableOf(b), title: buttonTip(b) };
  const flat = b.emboss === 'NONE' || b.emboss === 'NONE_OR_STATUS' || env.emboss === 'NONE';
  const withStyle = (vnode) => { if (vnode) vnode.props = { ...vnode.props, style: { ...vnode.props?.style, ...style }, 'data-blender': b.operator ?? b.rna?.prop ?? b.menu ?? b.popover }; return vnode; };
  switch (b.type) {
    case 'LABEL': return withStyle(label(shown, { iconName, align: b.text_right ? 'right' : 'left', className: common.inactive || common.disabled ? 'opacity-50' : '' }));
    case 'SEPR': return h('div', { class: 'bl-separator shrink-0' });
    case 'SEPR_LINE': return h('div', { class: 'bl-separator shrink-0', 'data-type': 'LINE' });
    case 'SEPR_SPACER': return h('div', { class: 'flex-1' });
    case 'NUM': case 'NUMSLIDER': return number(b, env);
    case 'CHECKBOX': case 'CHECKBOX_N':
      return checkbox({ checked: !!b.selected, text: shown, ...common, onChange: () => press(b, ui) });
    case 'TEXT': case 'TEXTBOX': {
      const field = withStyle(textField({ value: b.rna ? String(rnaValue(b) ?? '') : b.value ?? shown, iconName, placeholder: b.placeholder, ...common, flat, editing: !!b.renaming || (ui.popup && !!b.activate_init),
        onChange: (v) => (b.rna ? setRna(b, v, ui) : (ui.inContext((C) => buttonTextSet(C, b, v)), ui.refresh())) }));
      return b.text_right ? cloneVNode(field, { class: 'bl-text-right' }) : field;
    }
    case 'COLOR':
      return withStyle(colorSwatch({ value: buttonState(b), gamma: b.rna?.subtype === 'COLOR_GAMMA', ...common, onChange: (v, finish) => setArray(b, v, ui, finish) }));
    case 'MENU': case 'POPOVER': case 'BLOCK':
      return withStyle(menuButton({ text: shown, iconName, ...common, arrow: !(flat && iconName) && menuArrow(b, shown, iconName), flat, socket: b.node_link, onClick: (e) => open(b, ui, e) }));
    case 'PULLDOWN':
      return env.header ? pulldown({ text: shown, iconName, disabled: common.disabled, menu: b.menu, items: () => treeMenu(ui.inContext((C) => buttonMenu(C, b)) ?? { children: [] }, ui) })
        : withStyle(menuButton({ text: shown, iconName, ...common, onClick: (e) => open(b, ui, e) }));
    case 'SEARCH_MENU': {
      if (!b.search) return withStyle(textField({ value: shown, iconName, placeholder: b.placeholder, ...common, onChange: (v) => { ui.inContext((C) => buttonTextSet(C, b, v)); ui.refresh(); } }));
      return withStyle(searchField(b, ui, { text: shown, iconName, ...common }));
    }
    case 'HOTKEY_EVENT': case 'KEYEVENT':
      return withStyle(button({ text: shown, ...common, className: 'flex-1', onClick: (e) => captureKey(b, ui, e.currentTarget) }));
    case 'DECORATOR':
      return h('button', { type: 'button', class: 'bl-decorator flex h-unit w-unit shrink-0 items-center justify-center', 'aria-label': b.tip || 'Decorator', title: b.tip,
        disabled: common.disabled, onClick: () => press(b, ui) }, icon(iconName));
    case 'LISTBOX': case 'ROUNDBOX': return null;
    case 'PROGRESS': return withStyle(label(shown, { iconName }));
    // template_preview's preview of its ID (ED_preview_draw).
    case 'EXTRA': return b.preview ? h('div', { class: 'bl-preview min-w-0 overflow-hidden rounded-md', style: { ...style, height: `calc(var(--bl-row) * ${b.h})` }, 'data-blender': 'template_preview' },
      h(PreviewImage, { source: { preview: b.preview } })) : null;
    // An item without a preview shows its name in its place.
    case 'PREVIEW_TILE': return previewTile(b, iconName, shown || (iconName === 'NONE' ? env.tileLabel : ''), style);
    case 'TAB': {
      const item = enumItem(b), name = shown || item?.name || b.tip;
      return h('button', { type: 'button', class: ['bl-tab', !iconName && 'bl-text-tab'], role: 'tab', 'aria-selected': String(!!b.selected), 'aria-label': name, title: buttonTip(b) || name,
        'data-value': item?.identifier, 'data-blender': b.rna?.prop, disabled: common.disabled, onClick: () => press(b, ui) }, iconName ? icon(iconName) : name);
    }
    case 'ROW': case 'LISTROW': case 'VIEW_ITEM': {
      const item = b.type === 'ROW' ? enumItem(b) : undefined;
      // A tree view item's own text is its hint, after a separator (button_hint_drawstr_set).
      const vnode = withStyle(button({ text: b.type === 'VIEW_ITEM' ? shown.split('|').pop() : shown, iconName, kind: b.type === 'LISTROW' ? 'list-row' : 'radio', pressed: !!b.selected, ...common, iconOnly: !shown, emboss: b.type === 'VIEW_ITEM' ? !!b.selected : !flat, className: 'flex-1', textLeft: b.text_left, textRight: b.type === 'VIEW_ITEM',
        value: item?.identifier, onClick: () => press(b, ui) }));
      if (b.type === 'VIEW_ITEM' && b.label !== undefined) return gridTile(b, ui);
      if (b.type === 'VIEW_ITEM') return cloneVNode(vnode, { onDblclick: () => ui.inContext((C) => buttonRename(C, b)) && ui.refresh() });
      return vnode;
    }
    case 'TOGGLE': case 'TOGGLE_N': case 'ICON_TOGGLE': case 'ICON_TOGGLE_N': case 'BUT_TOGGLE':
      return withStyle(button({ text: shown, iconName, kind: 'toggle', pressed: !!b.selected, ...common, iconOnly: !shown, emboss: !flat, textLeft: b.text_left, className: b.type.startsWith('TOGGLE') ? '' : 'bl-icon-toggle', onClick: () => press(b, ui) }));
    case 'BUT': case 'BUTMENU':
      return withStyle(button({ text: shown, iconName, kind: 'tool', ...common, iconOnly: !shown && !!iconName, emboss: !flat, pressed: !!b.selected, className: 'flex-1', textLeft: b.text_left,
        onClick: (event) => (b.operator ? runOperator(b, ui, event) : b.opens ? open(b, ui, event) : press(b, ui)) }));
    default:
      if (DATA_BUTTONS.has(b.type)) {
        const vnode = dataWidget(b, env, common.disabled);
        return withStyle(vnode && common.inactive ? cloneVNode(vnode, { class: 'opacity-50' }) : vnode);
      }
      undrawnButtons.add(b.type);
      return null;
  }
}

// Whether a menu's or popover's button draws its arrow: one showing its icon alone has no room for it
// (popover_widget_type), and one that shows nothing else centers it.
const menuArrow = (b, shown, iconName) => (!shown && iconName && b.w < b.h + 0.1 ? false : !shown && !iconName && b.w <= b.h * 1.1 ? 'narrow' : true);

const unitSize = (b) => ({ width: `calc(var(--bl-row) * ${b.w})`, height: `calc(var(--bl-row) * ${b.h})` });

// A field that searches what it may point to: its value with a cross that clears it, or what it takes, dimmed.
function searchField(b, ui, { text, ...options }) {
  const clear = (e) => { e.stopPropagation(); ui.inContext((C) => buttonTextSet(C, b, '')); ui.undoPush(b.tip || b.rna?.prop || b.type, b); ui.refresh(); };
  const cross = b.clear && !options.disabled && h('span', { class: 'bl-clear flex items-center self-stretch', role: 'button', title: 'Clear', 'aria-label': 'Clear', onClick: clear }, icon('X'));
  return cloneVNode(menuButton({ ...options, text: text || b.placeholder, arrow: false, items: () => propSearchItems(b, ui), end: cross }), { class: ['bl-search-field', !text && 'is-empty'], 'aria-label': text || options.title });
}

// A grid view's tile (do_but_VIEW_ITEM): a click activates its item, a press that moves past the drag threshold starts
// its drag, and a right click opens its context menu.
function gridTile(b, ui) {
  let down = null;
  return h('div', {
    class: ['bl-grid-tile shrink-0 rounded-md', b.selected && 'is-active'], style: unitSize(b), role: 'button', title: b.label ?? b.tip, 'aria-label': b.label,
    'aria-pressed': String(!!b.selected), 'data-blender': 'VIEW_ITEM',
    onPointerdown: (e) => { down = e.button === 0 && { x: e.clientX, y: e.clientY, dragged: false }; },
    onPointermove: (e) => {
      if (!down || down.dragged || Math.hypot(e.clientX - down.x, e.clientY - down.y) < WM_DRAG_THRESHOLD_MOUSE) return;
      down.dragged = true;
      ui.dragged?.(b, e);
    },
    onClick: () => { if (!down?.dragged) press(b, ui); down = null; },
    onContextmenu: (e) => {
      e.preventDefault();
      const tree = ui.inContext((C) => viewItemContextMenu(C, b));
      if (tree) openMenu(treeMenu(tree, ui), { x: e.clientX, y: e.clientY });
    },
  });
}

// A grid tile's preview (draw_preview_item_stateless): its icon in the room its label's row leaves, PREVIEW_PAD around it.
const previewTile = (b, preview, shown, style) => h('div', { class: 'bl-preview-tile pointer-events-none flex min-w-0 flex-col items-center', style: { ...style, ...unitSize(b), '--size': Math.min(b.w, b.h - (shown ? 1 : 0)) - 0.3 } }, [
  icon(preview, 'bl-preview-icon'), shown ? h('span', { class: 'bl-preview-label w-full shrink-0 truncate text-center text-xs' }, shown) : null,
]);

const LAYOUT_CLASS = {
  row: 'bl-row flex min-w-0 items-center', split: 'bl-split flex min-w-0', box: 'bl-box flex flex-col rounded-md',
  column_flow: 'bl-grid grid min-w-0', grid_flow: 'bl-grid grid min-w-0', row_flow: 'bl-row flex min-w-0 flex-wrap', header: 'bl-row flex min-w-0 items-center',
  menu: 'bl-col flex min-w-0 flex-col', overlap: 'bl-overlap grid min-w-0', radial: 'bl-col flex min-w-0 flex-col', absolute: 'relative min-w-0',
};
const HORIZONTAL = new Set(['row', 'split', 'header', 'row_flow']);

// A child's size in its layout: in a row, its share of the row as Blender divided it, or its own width where Blender
// keeps it (a header, an aligned row, an icon, a grid view's tile).
function childStyle(child, node, env) {
  const w = child.w ?? 0;
  // An overlap's items lie over each other from its left, each as wide as Blender laid it out.
  if (node.kind === 'overlap') return w && node.w ? { width: `${(100 * w) / node.w}%` } : {};
  if (!HORIZONTAL.has(node.kind)) return {};
  // An empty layout, or a separator without a size, takes none.
  if (!w) return node.x !== undefined && (child.w === 0 || child.x === undefined) ? { flex: 'none', width: 0 } : {};
  const tile = child.kind === 'overlap' && child.children[0]?.type === 'VIEW_ITEM';
  const fixed = env.header || tile || (node.alignment && node.alignment !== 'EXPAND') || (child.kind === 'button' && !child.text && !child.display && w <= 1.01);
  return fixed ? { flex: `0 0 calc(var(--bl-row) * ${w})`, width: `calc(var(--bl-row) * ${w})` } : { flex: `${w} ${w} 0`, minWidth: 0 };
}

// Blender's space before an item along its layout and its indent across it, from where Blender placed them (null for
// an item without buttons, or a tree without positions).
const STACKED = new Set(['column', 'menu', 'root', 'box', 'radial', 'header', 'row', 'split']);
function spacing(child, before, node, horizontal) {
  if (child.x === undefined || node.x === undefined || !STACKED.has(node.kind)) return null;
  const units = (n) => (n > 0.01 ? `calc(var(--bl-row) * ${n})` : undefined);
  const along = horizontal ? child.x - (before ? before.x + before.w : node.x) : child.y - (before ? before.y + before.h : node.y);
  if (horizontal) return { marginLeft: units(along), ...(child.h < node.h - 0.01 && { alignSelf: 'flex-start', marginTop: units(child.y - node.y) }) };
  return { marginTop: units(along), marginLeft: units(child.x - node.x), ...(node.kind === 'box' && { marginRight: units(node.x + node.w - child.x - child.w) }) };
}

function layoutNode(node, env) {
  if (node.kind === 'button') return buttonNode(node, env);
  const inner = { ...env, active: env.active && node.active !== false, enabled: env.enabled && node.enabled !== false, emboss: node.emboss ?? env.emboss,
    header: env.header || (node.kind === 'row' && env.root) };
  delete inner.root;
  if (node.kind === 'overlap' && node.children[0]?.type === 'VIEW_ITEM') inner.tileLabel = node.children[0].label;
  else if (node.kind === 'overlap' && node.children[0]?.children?.[0]?.type === 'VIEW_ITEM') inner.viewItem = true;
  if (node.kind === 'header' && env.layoutPanels) return layoutPanelHeader(node, inner);
  if (node.kind === 'placed' || (node.kind === 'absolute' && node.children.every(({ x }) => x !== undefined))) return placedNode(node, inner);
  const horizontal = HORIZONTAL.has(node.kind);
  let before = null, placed = false;
  const children = node.children.map((child) => {
    const drawn = layoutNode(child, inner), space = spacing(child, before, node, horizontal);
    if (space) placed = true;
    if (space && drawn) before = child;
    if (drawn) drawn.props = { ...drawn.props, style: { ...drawn.props?.style, ...childStyle(child, node, inner), ...space } };
    return drawn;
  }).filter(Boolean);
  // Without Blender's positions, the spaces its style gives: a split's column space (aligned or not), a row's and a
  // column's button space.
  const gap = placed ? '' : node.kind === 'split' ? 'gap-[var(--bl-column-space)]' : horizontal ? 'gap-[var(--bl-row-gap)]' : 'gap-[var(--bl-button-gap)]';
  const align = node.align && node.kind !== 'split' ? (horizontal ? 'bl-align-row' : 'bl-align-col') : gap;
  const justify = { LEFT: 'justify-start', RIGHT: 'justify-end', CENTER: 'justify-center' }[node.alignment] ?? '';
  const indent = treeIndent(node, env);
  const under = node.kind === 'box' && placed && node.y + node.h - before.y - before.h;
  return h('div', {
    class: [LAYOUT_CLASS[node.kind] ?? 'bl-col flex min-w-0 flex-col', align, justify, node.alert && 'bl-alert', !inner.active && 'bl-inactive',
      (node.emboss === 'NONE' || node.emboss === 'NONE_OR_STATUS') && 'bl-emboss-none', indent && 'bl-tree-indent'],
    style: { ...(indent && { '--indent': indent }), ...(node.kind.endsWith('_flow') && node.kind !== 'row_flow' && { gridTemplateColumns: flowColumns(node) }),
      ...(node.kind === 'box' && { padding: placed ? `0 0 calc(var(--bl-row) * ${under})` : 'calc(var(--bl-row) * .3)' }) },
  }, children);
}

// A tree view item's indent (add_indent): its parents' hierarchy lines (draw_hierarchy_lines) cross it.
const treeIndent = (node, env) => (env.viewItem && node.kind === 'row' && node.children.every(({ type }) => type === 'SEPR') && node.children[0]?.w > 0.5 ? node.children[0].w : 0);

// A flow's columns: as many as Blender placed its items in, else as many as fit.
function flowColumns({ children }) {
  const columns = new Set(children.map(({ x }) => x)).size;
  return children.every(({ x }) => x !== undefined) ? `repeat(${columns}, minmax(0, 1fr))` : 'repeat(auto-fill, minmax(calc(var(--bl-row) * 6), 1fr))';
}

// Buttons at the places Blender gave them, from the top left of their extent.
const extent = (node) => {
  const x = Math.min(...node.children.map((b) => b.x)), y = Math.min(...node.children.map((b) => b.y));
  return { x, y, w: Math.max(...node.children.map((b) => b.x + b.w)) - x, h: Math.max(...node.children.map((b) => b.y + b.h)) - y };
};
function placedNode(node, env) {
  const { x, y, w, h: height } = extent(node), units = (n) => `calc(var(--bl-row) * ${n})`;
  return h('div', { class: 'relative min-w-0', style: { width: units(w), height: units(height) } }, node.children.map((b) => {
    const drawn = layoutNode(b, env);
    if (drawn) drawn.props = { ...drawn.props, style: { ...drawn.props?.style, position: 'absolute', left: units(b.x - x), top: units(b.y - y), width: units(b.w), height: units(b.h) } };
    return drawn;
  }));
}

// A layout panel's header (UILayout.panel), its disclosure arrow Blender's own: a click opens or closes it through the
// property Blender keeps its state in.
function layoutPanelHeader(node, env) {
  const state = env.layoutPanels[env.layoutPanelIndex.value++];
  const toggle = (e) => {
    if (!state || e.target.closest('input,button,[role=spinbutton]')) return;
    pointerStruct(...state.pointer)[state.prop] = !state.open;
    env.ui.refresh();
  };
  return h('div', { class: 'bl-subpanel-header flex h-unit min-w-0 items-center', onClick: toggle }, node.children.map((child) => layoutNode(child, env)).filter(Boolean));
}

const rootEnv = (ui, extra = {}) => ({ ui, active: true, enabled: true, root: true, ...extra });

export { treeMenu };

// The `id`s (button addresses) of a layout tree set from an equal one's.
function adoptAddresses(kept, drawn) {
  if (!drawn || typeof drawn !== 'object') return;
  if ('id' in drawn) kept.id = drawn.id;
  for (const name in drawn) if (typeof drawn[name] === 'object') adoptAddresses(kept[name], drawn[name]);
}
// What draw(trees) made for Blender's layout trees, kept in `cache` while Blender lays them out the same again, with the same
// data in the buttons that draw some: Vue then
// leaves the drawn nodes as they are, and the kept trees' buttons take the new layout's addresses, which pressing reads.
export function keepDrawn(cache, trees, draw) {
  const key = JSON.stringify(trees, (name, value) => (name === 'id' ? undefined : value?.kind === 'button' ? { ...value, data: buttonState(value) } : value));
  if (cache.key === key) adoptAddresses(cache.trees, trees);
  else Object.assign(cache, { key, trees, nodes: draw(trees) });
  return cache.nodes;
}

export const BlockView = defineComponent({
  name: 'BlockView',
  // header: a header region's block, whose menus are pulldowns and whose buttons keep their widths.
  props: { tree: Object, ui: Object, header: Boolean },
  setup: (props) => () => (props.tree ? layoutNode(props.tree, rootEnv(props.ui, { header: props.header })) : null),
});

// An open panel's own layout (when it lays anything out), then its sub-panels.
const panelContent = (body, children) => [
  body?.children?.length ? h('div', { class: 'bl-panel-body' }, body) : null,
  children.length ? h('div', { class: 'bl-subpanels' }, children) : null,
];

// A panel's header and preset layouts run across, as Blender lays them out (UI_LAYOUT_HORIZONTAL, UI_LAYOUT_HEADER),
// whatever kind of root the tree names.
const headerRow = (node) => (HORIZONTAL.has(node.kind) ? node : { ...node, kind: 'row' });

// A region's panel as interface_panel.cc draws it: its header (disclosure, draw_header's layout, label, preset), then
// its body and open sub-panels; Blender keeps it open or closed.
function panelNode(panel, ui, sub = false) {
  const part = (name) => panel.parts.find((p) => p.part === name)?.layout;
  const layoutIndex = { value: 0 }, env = (extra) => rootEnv(ui, { layoutPanels: panel.layout_panels, layoutPanelIndex: layoutIndex, ...extra });
  const body = part('body') ? layoutNode(part('body'), env()) : null;
  if (panel.hide_header) return h('div', { key: panel.id, class: 'bl-panel-plain', 'data-blender': panel.id }, body);
  const toggle = (e) => { if (!e.target.closest('input,button,[role=spinbutton]')) { ui.panelClosed(panel.id, !panel.closed, e); ui.refresh(); } };
  return h('section', { key: panel.id, class: ['bl-panel', sub ? 'bl-subpanel' : 'bl-panel-root', !panel.closed && 'is-open'], 'data-blender': panel.id }, [
    h('header', { class: 'bl-panel-header flex items-center', onClick: toggle }, [
      icon(panel.closed ? 'RIGHTARROW' : 'DOWNARROW_HLT', 'bl-disclosure'),
      part('header') ? h('div', { class: 'bl-panel-header-layout flex items-center' }, layoutNode(headerRow(part('header')), env({ header: true }))) : null,
      panel.text ? h('span', { class: 'bl-panel-label truncate' }, panel.text) : null,
      h('div', { class: 'flex-1' }),
      part('preset') ? h('div', { class: 'bl-panel-preset flex items-center' }, layoutNode(headerRow(part('preset')), env({ header: true }))) : null,
      sub ? null : icon('GRIP', 'bl-grip'),
    ]),
    panel.closed ? null : panelContent(body, panel.children.map((child) => panelNode(child, ui, true))),
  ]);
}

export const PanelsView = defineComponent({
  name: 'PanelsView',
  props: { panels: Array, ui: Object },
  setup: (props, { slots }) => () => h('div', { class: 'bl-ui bl-region-panels flex flex-col' }, [...props.panels.map((p) => panelNode(p, props.ui)), slots.default?.()]),
});

// A sidebar region (RGN_TYPE_UI) as Blender lays it out in `ui`'s context: the active category's panels, and the
// category tabs on its right edge.
export function sidebarView(ui) {
  const { category, categories, panels } = ui.inContext((C) => regionPanels(C));
  return [
    h(PanelsView, { panels, ui }),
    h('nav', { class: 'bl-region-tabs', role: 'tablist' }, categories.map((name) => h('button', {
      type: 'button', class: 'bl-region-tab', role: 'tab', 'aria-selected': String(name === category),
      onClick: () => { ui.inContext((C) => categorySet(C, name)); ui.refresh(); },
    }, name))),
  ];
}
