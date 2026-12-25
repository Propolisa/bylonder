// Blender's widgets (interface_widgets.cc), which block-view.js draws Blender's layouts with, and the properties of a
// recorded layout (layout.js) bound to RNA (makesrna/rna.js) in their panel, as the Adjust Last Operation HUD draws them.
//
//   h(RegionView, { panels, ui })          panels of { id, label, body: a recorded layout, open }
// `ui` is what the properties need: { undoPush(name), report(error), ids(struct): the data-blocks a pointer of that struct
//   can point to, toggle(id, event), animation: { state(refs), insert(refs), remove(refs) }, revision }
import { unavailable } from '../../coverage/unavailable.js';
import { defineComponent, h, cloneVNode } from 'vue';
import { NumberField } from './components/ui/number-field/index.js';
import { openMenu } from './menu.js';
import { iconStyle, iconUrl, toolIconName } from './icon.js';
import { PreviewImage, isRendered } from './preview-image.js';
import { BYLONDER_ICON } from '../../python/bpy_icons.js';
import { rnaProperty, INFO, baseOf } from '../../makesrna/rna.js';
import { blenderKeys } from '../../windowmanager/keyconfig.js';
import { formatLength, formatAngle, parse as parseUnit, editText as unitText } from '../../blenkernel/unit.js';
import themes from './icon-themes.json' with { type: 'json' };
import { toDisplay, toScene } from './components/color.js';

// An icon in the text's color, or in its theme color where Blender colors icons (layout-view.css).
// A tool's icon in a layout Blender made (ui_icon_name's `tools/NAME`) is its colored image.
// Bylonder's icon (BYLONDER) is a custom icon in Blender's icon system (python/bpy_icons.js), drawn as Blender's own.
// A rendered icon (an ID's preview, a studio light's, preview-image.js) is its image.
export const icon = (name, className = '') => (isRendered(name) ? h(PreviewImage, { source: name, icon: true, class: className })
  : typeof name !== 'string' || name === 'NONE' ? null
  : name === BYLONDER_ICON ? icon('BYLONDER', className)
  : name.startsWith('tools/') ? h('img', { class: ['bl-tool-icon', className], src: iconUrl(name), alt: '' })
  : h('span', { class: ['bl-icon', themes[name] && 'bl-icon-' + themes[name], className], style: iconStyle(name), 'aria-hidden': 'true' }));

// ---- Values as Blender shows and parses them (ui_but_string_get, ui_but_string_eval_number).
const SUFFIX = { CAMERA: ' mm', POWER: ' W', COLOR_TEMPERATURE: ' K', MASS: ' kg', TIME_ABSOLUTE: ' s', VELOCITY: ' m/s', ACCELERATION: ' m/s²', TEMPERATURE: ' K',
  WAVELENGTH: ' nm', FREQUENCY: ' Hz', AREA: ' m²', VOLUME: ' m³' };
const trimmed = (value, precision = 3) => String(Number(value.toFixed(Math.min(6, precision))));
const PIXEL = new Set(['PIXEL', 'PIXEL_DIAMETER']);
export function displayValue(meta, value) {
  if (meta.type === 'I') return meta.subtype === 'PERCENTAGE' ? `${value}%` : PIXEL.has(meta.subtype) ? `${value} px` : String(value);
  if (PIXEL.has(meta.subtype)) return value.toFixed(Math.min(6, meta.precision ?? 3)) + ' px';
  if (meta.unit === 'LENGTH') return formatLength(value);
  if (meta.unit === 'ROTATION') return formatAngle(value);
  if (SUFFIX[meta.unit]) return trimmed(value, meta.precision) + SUFFIX[meta.unit];
  if (meta.subtype === 'PERCENTAGE') return trimmed(value, 0) + '%';
  return value.toFixed(Math.min(6, meta.precision ?? 3));
}
const unitOf = (meta) => (meta.unit === 'LENGTH' ? 'length' : meta.unit === 'ROTATION' ? 'angle' : null);
const parseValue = (meta) => (text) => parseUnit(String(text).replace(/\s*(mm|W|kg|s|K|nm|Hz|px|%)\s*$/, ''), unitOf(meta));
const editValue = (meta) => (value) => (unitOf(meta) ? unitText(value, unitOf(meta)) : meta.type === 'I' ? String(value) : String(Number(value.toFixed(6))));

// RNA_property_array_item_char: the letter of an array element.
export function itemChar(meta, i) {
  if (['QUATERNION', 'AXISANGLE'].includes(meta.subtype)) return 'WXYZ'[i];
  if (['COLOR', 'COLOR_GAMMA'].includes(meta.subtype)) return 'RGBA'[i];
  if (['TRANSLATION', 'DIRECTION', 'XYZ', 'XYZ_LENGTH', 'EULER', 'VELOCITY', 'ACCELERATION', 'COORDINATES'].includes(meta.subtype)) return 'XYZW'[i];
  return '';
}

// ---- Widgets. A widget's class carries its Blender widget type; aligned layouts square the corners where widgets meet.
const W = 'bl-widget';
// What a widget shows, placed as widget_draw_text_icon places it (layout-view.css): its icon at its left, or in the middle
// without a text, and its text after the icon's place, in the middle or at a side.
const content = (iconVnode, text, align = '') => [iconVnode, text ? h('span', { class: ['bl-widget-text truncate', align && `is-${align}`] }, text) : null];
export const label = (text, { iconName, iconValue, className = '', align = 'left' } = {}) => h('div', { class: ['bl-label flex h-unit min-w-0 items-center text-xs', className] },
  [icon(toolIconName(iconValue)), ...content(icon(iconName), text, align)]);

// Its text centered in the rest of its icon, or aligned left (`textLeft`, BUT_TEXT_LEFT) or right (`textRight`, a tree
// view item's hint).
export function button({ text, iconName, kind = 'tool', pressed = false, disabled = false, inactive = false, onClick, title, className = '', iconOnly = false, emboss = true, value, textLeft = false, textRight = false }) {
  const shown = text && !iconOnly;
  return h('button', {
    type: 'button', title, disabled, 'aria-pressed': pressed, 'aria-label': text || title, 'data-value': value,
    class: [W, `bl-${kind} flex h-unit min-w-0 items-center justify-center rounded-md text-xs`, emboss ? '' : 'bl-flat', pressed && 'is-pressed', inactive && 'opacity-50', iconOnly && 'bl-icon-only', className],
    onClick,
  }, content(icon(iconName), shown && text, textLeft ? 'left' : textRight ? 'right' : ''));
}

export const checkbox = ({ checked, text, disabled, inactive, onChange, title }) => h('label', {
  class: ['bl-option flex h-unit min-w-0 items-center text-xs', inactive && 'opacity-50', disabled && 'pointer-events-none'], title,
}, [
  h('input', { type: 'checkbox', class: [W, 'bl-check'], checked, disabled, 'aria-label': text || title, onChange: (e) => onChange(e.target.checked) }),
  text ? h('span', { class: 'truncate' }, text) : null,
]);

// editing: a field whose text is being edited as it appears (a view item's rename field), selected, its edit applied as
// it loses focus.
export function textField({ value, iconName, disabled, inactive, onChange, title, placeholder, flat = false, editing = false }) {
  return h('label', { class: [W, 'bl-text flex h-unit min-w-0 flex-1 items-center rounded-md text-xs', inactive && 'opacity-50', flat && 'bl-flat'], title }, [
    icon(iconName),
    h('input', { class: 'bl-widget-text is-left bg-transparent outline-none', value, disabled, placeholder, 'aria-label': title,
      ...(editing ? { onVnodeMounted: ({ el }) => { el.focus(); el.select(); }, onBlur: (e) => onChange(e.target.value) } : { onChange: (e) => onChange(e.target.value) }),
      onKeydown: (e) => { e.stopPropagation(); if (e.key === 'Escape') e.target.value = value ?? ''; if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); } }),
  ]);
}

// `socket`: a node socket's link menu (BUT_NODE_LINK), the socket in its color at its left and no arrow. `arrow`: false
// for a popover without room for one (popover_widget_type), 'narrow' where it is all the button shows. `flat`: one
// without emboss. `end`: what follows its text.
export const menuButton = ({ text, iconName, items, disabled, inactive, title, iconOnly, arrow = true, flat, socket, end, onClick = (e) => openMenu(items, e.currentTarget) }) => h('button', {
  type: 'button', title, disabled, 'aria-label': text || title, 'aria-haspopup': 'menu',
  class: [W, 'bl-menu-button flex h-unit min-w-0 flex-1 items-center rounded-md text-xs', inactive && 'opacity-50', flat && 'bl-flat-menu', !arrow && 'bl-no-arrow', arrow === 'narrow' && 'bl-arrow-only', socket && 'bl-node-link'],
  onClick,
}, [socket ? h('span', { class: 'bl-socket shrink-0', style: { '--bl-socket': socket } }) : null, ...content(icon(iconName), !iconOnly && text, 'left'), end]);

// A menu in a header (ui_item_menu in a header layout): a pull-down, flat until hovered, without a drop-down arrow.
export const pulldown = ({ text, iconName, items, disabled, menu }) => h('button', {
  type: 'button', disabled, 'aria-label': text, 'aria-haspopup': 'menu', 'data-blender': menu, class: 'bl-pulldown bl-fit', onClick: (e) => openMenu(items, e.currentTarget),
}, [icon(iconName), text ? h('span', text) : null]);

// `gamma`: a color kept as displayed (COLOR_GAMMA: a theme's), else a linear one.
export function colorSwatch({ value, gamma, disabled, inactive, onChange, title }) {
  const hex = '#' + toDisplay([...value], gamma).map((c) => Math.round(c * 255).toString(16).padStart(2, '0')).join('');
  const picked = (e) => toScene(e.target.value.slice(1).match(/../g).map((c) => parseInt(c, 16) / 255), gamma).concat(value.length > 3 ? [value[3]] : []);
  return h('label', { class: [W, 'bl-color relative flex h-unit min-w-0 flex-1 overflow-hidden rounded-md', inactive && 'opacity-50'], title, style: { background: hex } }, [
    h('input', { type: 'color', class: 'absolute inset-0 size-full cursor-pointer opacity-0', value: hex, disabled, 'aria-label': title,
      onInput: (e) => onChange(picked(e), false),
      onChange: (e) => onChange(picked(e), true) }),
  ]);
}

// ---- Properties.
// A property of RNA data as its layout.prop() call asks: { meta, get, set(value, finish), items, bound, channel }.
function resolve(node, ui) {
  const data = node.data, info = data?.[INFO], found = info && rnaProperty(info.struct, node.property);
  if (!found) return null;
  const missing = unavailable(info.struct, node.property);
  const meta = missing ? { ...found, description: [found.description, `Not available in Bylonder yet. ${missing}`].filter(Boolean).join('\n\n') } : found;
  const set = (value, finish = true) => {
    try {
      data[node.property] = value;
      if (finish) ui.undoPush(meta.name);
    } catch (error) {
      ui.report(error);
    }
  };
  const items = () => (info.items[node.property]?.() ?? meta.items ?? []);
  return { meta, data, get: () => data[node.property], set, items, bound: !missing && info.bound.has(node.property), channel: info.channels?.[node.property] };
}

const enumItem = (items, value) => items.find((item) => item?.[0] === value);

function enumMenu(prop, title) {
  return () => [{ heading: title }, ...prop.items().map((item) => (item === null ? '-'
    : { label: item[1], icon: item[3] !== 'NONE' ? item[3] : undefined, title: item[2], checked: () => prop.get() === item[0], run: () => prop.set(item[0]) }))];
}

// Booleans whose RNA icons are consecutive (PROP_ICONS_CONSECUTIVE): the icon after the property's while true.
const ICON_ON = { SNAP_OFF: 'SNAP_ON', PROP_OFF: 'PROP_ON', UNLOCKED: 'LOCKED', DECORATE_UNLOCKED: 'DECORATE_LOCKED', RESTRICT_VIEW_ON: 'RESTRICT_VIEW_OFF',
  RESTRICT_SELECT_ON: 'RESTRICT_SELECT_OFF', HIDE_ON: 'HIDE_OFF', CHECKBOX_DEHLT: 'CHECKBOX_HLT', AUTOMERGE_OFF: 'AUTOMERGE_ON', RADIOBUT_OFF: 'RADIOBUT_ON' };

// bpy.data's collection of an ID type, for a full data path.
const ID_COLLECTIONS = { Object: 'objects', Scene: 'scenes', World: 'worlds', Material: 'materials', Mesh: 'meshes', Light: 'lights', Camera: 'cameras',
  Curve: 'curves', TextCurve: 'curves', Collection: 'collections' };
const isID = (struct) => { for (let s = struct; s; s = baseOf(s)) if (s === 'ID') return true; return false; };

// ui_popup_context_menu_for_button for a property's button: keyframes where it is animated, reset to its default and
// its data path where it is an ID's, with the User Interface keymap's shortcuts.
function propertyMenu(prop, index, ui) {
  const { meta, data } = prop, array = meta.array > 0 && meta.type !== 'E', struct = data[INFO].struct;
  const refsOf = (all) => (!prop.channel ? [] : all || index < 0 ? Array.from({ length: meta.array || 1 }, (_, i) => prop.channel(i)) : [prop.channel(index)]);
  const state = refsOf(true).length ? ui.animation?.state(refsOf(true)) ?? 'none' : 'none';
  const item = (label, blender, props, run) => ({ label, blender, keys: blenderKeys(['User Interface'], blender, props, true), run });
  const both = (all, single, blender, run) => (array ? [item(all, blender, { all: true }, () => run(true)), item(single, blender, { all: false }, () => run(false))] : [item(single.replace(' Single', ''), blender, { all: true }, () => run(true))]);
  const keyframes = !prop.channel || !ui.animation ? [] : [
    ...(state === 'keyed'
      ? [...both('Replace Keyframes', 'Replace Single Keyframe', 'anim.keyframe_insert_button', (all) => ui.animation.insert(refsOf(all))),
        ...both('Delete Keyframes', 'Delete Single Keyframe', 'anim.keyframe_delete_button', (all) => ui.animation.remove(refsOf(all)))]
      : both('Insert Keyframes', 'Insert Single Keyframe', 'anim.keyframe_insert_button', (all) => ui.animation.insert(refsOf(all)))),
    ...(state !== 'none' && ui.animation.clear ? both('Clear Keyframes', 'Clear Single Keyframes', 'anim.keyframe_clear_button', (all) => ui.animation.clear(refsOf(all))) : []),
    '-',
  ];
  const reset = (all) => {
    if (!array || all) return prop.set(Array.isArray(meta.default) ? [...meta.default] : meta.default);
    const next = [...prop.get()];
    next[index] = meta.default[index];
    prop.set(next);
  };
  const resets = meta.readonly || !prop.bound || meta.default === undefined ? [] : [...both('Reset All to Default Values', 'Reset Single to Default Value', 'ui.reset_default_button', reset), '-'];
  const name = data.name, path = (full) => (full ? `bpy.data.${ID_COLLECTIONS[struct]}[${JSON.stringify(name)}].${meta.identifier}` + (array && index >= 0 ? `[${index}]` : '') : meta.identifier);
  const copy = (full) => () => navigator.clipboard?.writeText(path(full));
  const paths = !isID(struct) ? [] : [item('Copy Data Path', 'ui.copy_data_path_button', {}, copy(false)),
    ...(ID_COLLECTIONS[struct] && typeof name === 'string' ? [item('Copy Full Data Path', 'ui.copy_data_path_button', { full_path: true }, copy(true))] : [])];
  const items = [...keyframes, ...resets, ...paths];
  while (items.at(-1) === '-') items.pop();
  return items;
}
const withMenu = (vnode, prop, index, ui) => vnode && cloneVNode(vnode, {
  onContextmenu: (event) => {
    event.preventDefault();
    const items = propertyMenu(prop, index, ui);
    if (items.length) openMenu(items, { x: event.clientX, y: event.clientY });
  },
});

// The widget for one value (an array's element when index >= 0), without its label column, with the button's
// context menu.
const widget = (prop, node, options) => withMenu(widgetOf(prop, node, options), prop, options.index ?? -1, options.ui);
function widgetOf(prop, node, { text, index = -1, disabled, inactive, ui }) {
  // A button's own unit (button_unit_type_set) over its property's.
  const meta = node.unit ? { ...prop.meta, unit: node.unit } : prop.meta, value = prop.get();
  const element = index >= 0 ? value[index] : value;
  const setElement = (v, finish) => {
    if (index < 0) return prop.set(v, finish);
    const next = [...prop.get()];
    next[index] = v;
    prop.set(next, finish);
  };
  const iconName = [node.icon, 'BS'.includes(meta.type) ? meta.icon : null].find((name) => name && name !== 'NONE') ?? null;
  switch (meta.type) {
    case 'B': {
      const checked = node.invert_checkbox ? !element : !!element;
      if (node.toggle || node.icon_only || node.emboss === false || (iconName && !text)) {
        const shown = checked ? ICON_ON[iconName] ?? iconName : iconName;
        return button({ text: node.icon_only ? '' : text, iconName: shown, kind: 'toggle', pressed: checked, disabled, inactive, iconOnly: !text, emboss: node.emboss !== false,
          title: meta.description || meta.name, onClick: () => setElement(node.invert_checkbox ? checked : !checked) });
      }
      return checkbox({ checked, text, disabled, inactive, title: meta.description, onChange: (v) => setElement(node.invert_checkbox ? !v : v) });
    }
    case 'I': case 'F':
      if (index < 0 && meta.array && ['COLOR', 'COLOR_GAMMA'].includes(meta.subtype)) {
        return colorSwatch({ value: value ?? [], disabled, inactive, title: meta.description || meta.name, onChange: (v, finish) => prop.set(v, finish) });
      }
      return h(NumberField, {
        modelValue: element ?? 0, label: text ?? '', item: index >= 0 ? itemChar(meta, index) : '', meta, disabled, inactive, class: W,
        slider: !!node.slider || ['FACTOR', 'PERCENTAGE'].includes(meta.subtype),
        display: (v) => displayValue(meta, v), editText: editValue(meta), parse: parseValue(meta),
        'onUpdate:modelValue': (v) => setElement(v, false), onCommit: () => ui.undoPush(meta.name),
      });
    case 'E': {
      const current = enumItem(prop.items(), value);
      return menuButton({ text: current?.[1] ?? '', iconName: iconName ?? (current?.[3] !== 'NONE' ? current?.[3] : null), items: enumMenu(prop, meta.name),
        disabled, inactive, title: meta.description, iconOnly: node.icon_only });
    }
    case 'S':
      // button_placeholder_get: a search field says Search.
      return textField({ value: value ?? '', iconName, disabled, inactive, title: meta.description || meta.name, placeholder: node.placeholder ?? (iconName === 'VIEWZOOM' ? 'Search' : undefined),
        onChange: (v) => prop.set(v) });
    case 'P': {
      const candidates = () => [{ heading: meta.name }, ...ui.ids(meta.struct).map((id) => ({ label: id.name, checked: () => prop.get() === id, run: () => prop.set(id) }))];
      return menuButton({ text: value?.name ?? '', iconName: iconName ?? ui.structIcon?.(value), items: candidates, disabled, inactive, title: meta.description });
    }
    default:
      return null;
  }
}

// An expanded enum: aligned toggles (radio buttons), or icons; a flag enum toggles each.
function expanded(prop, node, { disabled, inactive }) {
  const value = prop.get(), flag = prop.meta.flag;
  return h('div', { class: 'bl-align-row flex min-w-0 flex-1' }, prop.items().filter(Boolean).map(([id, name, description, iconName]) => {
    const on = flag ? [...(value ?? [])].includes(id) : value === id;
    return button({ text: node.icon_only ? '' : name, iconName: iconName !== 'NONE' ? iconName : null, kind: 'radio', pressed: on, disabled, inactive,
      title: description || name, iconOnly: node.icon_only, value: id, className: 'flex-1',
      onClick: () => prop.set(flag ? (on ? [...value].filter((v) => v !== id) : [...(value ?? []), id]) : id) });
  }));
}

// layout.prop as uiItemFullR lays it out: with use_property_split, a split of a label column (0.4 of the row) and the
// value. A checkbox keeps its name; an empty name has no label column; an array is a column of its elements, labelled "Name X", "Y", "Z".
function propItem(node, env) {
  const { ui } = env, prop = resolve(node, ui);
  if (!node.data) return null;
  if (!prop) return label(`property not found: ${node.data?.[INFO]?.struct ?? '?'}.${node.property}`, { className: 'text-[#ff8080]' });
  const { meta } = prop;
  const disabled = !env.enabled || !!meta.readonly, inactive = !env.active || !prop.bound;
  // A property's own icon (RNA_property_ui_icon) where the call gives none.
  const name = node.text ?? meta.name, index = node.index ?? -1, iconName = [node.icon, meta.icon].find((name) => name && name !== 'NONE') ?? null;
  const options = { disabled, inactive, ui };
  const isArray = meta.array && index < 0 && meta.type !== 'E' && !(['COLOR', 'COLOR_GAMMA'].includes(meta.subtype) && meta.type === 'F');
  const useSplit = node.split;
  // UI_PROP_SEP_ICON_WIDTH_EXCEPTION: a checkbox keeps its name, in the value column.
  const isCheck = meta.type === 'B' && !iconName && !node.icon_only && !node.toggle;
  const splitLabel = useSplit && !isCheck, splitEmptyName = isCheck || node.split_empty_name;
  const elementText = (i, chars) => (isCheck ? chars[i] : '');

  let value;
  // An expanded enum is a row of its items (item_enum_expand_exec); without a name it shows their icons alone.
  if (meta.type === 'E' && node.expand) value = withMenu(expanded(prop, node.text === '' ? { ...node, icon_only: true } : node, options), prop, index, ui);
  else if (isArray) {
    const chars = Array.from({ length: meta.array }, (_, i) => itemChar(meta, i)), iconOnly = meta.type === 'B' && !isCheck;
    value = h('div', { class: [node.expand ? 'bl-align-row flex' : 'bl-align-col flex flex-col', iconOnly ? 'bl-icon-only' : 'min-w-0 flex-1'] },
      chars.map((char, i) => widget(prop, node, { ...options, index: i, text: useSplit ? elementText(i, chars) : (name && char ? char : '') })));
    // ui_item_array: without the split, the name (with a colon, ui_item_name_add_colon) above the elements.
    if (!useSplit && name && !iconOnly) value = h('div', { class: 'flex min-w-0 flex-1 flex-col' }, [label(name + ':'), value]);
  } else value = widget(prop, node, { ...options, index, text: useSplit && splitLabel ? '' : meta.type === 'E' || meta.type === 'S' || meta.type === 'P' ? '' : name });

  if (!useSplit || (name === '' && !splitEmptyName)) {
    // item_name_add_colon: a label beside its value, outside a property split, ends with a colon.
    const colon = (text) => (text.endsWith(':') ? text : text + ':');
    if (!useSplit && meta.type === 'E' && !node.expand && name && !node.icon_only) return h('div', { class: 'flex min-w-0 flex-1 gap-[var(--bl-row-gap)]' }, [label(colon(name)), value]);
    if (!useSplit && (meta.type === 'S' || meta.type === 'P') && name) return h('div', { class: 'flex min-w-0 flex-1 gap-[var(--bl-row-gap)]' }, [label(colon(name)), value]);
    return value;
  }
  let left;
  if (splitLabel && isArray) {
    const chars = Array.from({ length: meta.array }, (_, i) => itemChar(meta, i));
    left = h('div', { class: 'flex flex-col' }, chars.map((char, i) => label(i === 0 ? `${name} ${char}`.trim() : char, { align: 'right', className: 'bl-split-label' })));
  } else left = label(splitLabel ? name : '', { align: 'right', className: 'bl-split-label' });
  return h('div', { class: 'bl-prop-split flex min-w-0 flex-1' }, h('div', { class: 'flex min-w-0 flex-1' }, [
    h('div', { class: 'bl-split-left shrink-0' }, left), h('div', { class: 'bl-split-value bl-align-row flex min-w-0 flex-1' }, value)]));
}

// A panel as interface_panel.cc draws it: a header (disclosure triangle, label and drag grip) over its body's properties.
function panel(drawn, ui) {
  const env = { ui, active: true, enabled: true };
  const toggle = (e) => { if (!e.target.closest('input,button,[role=spinbutton]')) ui.toggle(drawn.id, e); };
  return h('section', { key: drawn.id, class: ['bl-panel bl-panel-root', drawn.open && 'is-open'], 'data-blender': drawn.id }, [
    h('header', { class: 'bl-panel-header flex items-center', onClick: toggle }, [
      icon(drawn.open ? 'DOWNARROW_HLT' : 'RIGHTARROW', 'bl-disclosure'), h('span', { class: 'bl-panel-label truncate' }, drawn.label), h('div', { class: 'flex-1' }), icon('GRIP', 'bl-grip'),
    ]),
    drawn.open && drawn.body.children.length ? h('div', { class: 'bl-panel-body' }, h('div', { class: 'bl-col bl-root flex min-w-0 flex-col gap-[var(--bl-button-gap)]' }, drawn.body.children.map((node) => propItem(node, env)))) : null,
  ]);
}

export const RegionView = defineComponent({
  name: 'RegionView',
  props: { panels: Array, ui: Object },
  // The default slot: an editor's own panels after these, as add-ons' panels go after Blender's.
  setup: (props, { slots }) => () => h('div', { class: 'bl-ui bl-region-panels flex flex-col' }, [...props.panels.map((p) => panel(p, props.ui)), slots.default?.()]),
});

// Blender's panel state, kept by the editor in `state.open` (id: open, where it differs from the panel's default): a
// click toggles a panel; Ctrl click opens it and closes the region's others (ui_handle_panel_header). `ids()` gives the
// region's panels as [id, closed by default].
export function panelState(state, ids = () => []) {
  const isOpen = (id, closedByDefault = false) => state.open[id] ?? !closedByDefault;
  return {
    isOpen,
    toggle(id, event, closedByDefault = false) {
      if (event?.ctrlKey) state.open = Object.fromEntries(ids().map(([other]) => [other, other === id]));
      else state.open = { ...state.open, [id]: !isOpen(id, closedByDefault) };
    },
  };
}
