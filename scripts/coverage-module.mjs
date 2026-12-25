// The module layer of coverage (src/coverage/module.json): every place of Blender's surface looked for in Blender's
// module, its menus and panels drawn in a state of each context (coverage-world.mjs). Only what differs is a row:
// `absent` (the module has no such type, item or entry) or `fails` (its draw failed, with the message).
import { readFileSync } from 'node:fs';
import { blenderMain } from '../src/bmesh/bmesh-wasm.js';
import { moduleOperators, registered, registerMenu } from '../src/python/bpy_interface.js';
import { contextStruct } from '../src/python/bpy_rna.js';
import { buttonMenu, categorySet, menuTree, panelClosedSet, regionPanels } from '../src/editors/interface/ui-tree.js';
import { keyconfig, modalKeymapItems } from '../src/windowmanager/keyconfig.js';
import { operatorOf, places } from '../src/coverage/coverage.js';
import ADDON_MENUS from '../src/editors/io/addon-menus.json' with { type: 'json' };
import { build, leave, operatorValues, STATES } from './coverage-world.mjs';

const WINDOW = 0, HEADER = 1, UI = 4;
const operators = new Set(moduleOperators());
const buttons = (node) => (!node ? [] : node.kind === 'button' ? [node] : [...(node.children ?? []), ...(node.parts ?? []).map((part) => part.layout)].flatMap(buttons));
// The types Blender's C registers are named in the module's data alone (a WebAssembly file's sections: an id, a length).
const DATA_SECTION = 11, FIRST_SECTION = 8;
function moduleData() {
  const bytes = readFileSync(new URL('../src/bmesh/bmesh.wasm', import.meta.url));
  for (let at = FIRST_SECTION; at < bytes.length;) {
    const id = bytes[at++];
    let length = 0, shift = 0, byte;
    do { byte = bytes[at++]; length += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128);
    if (id === DATA_SECTION) return bytes.subarray(at, at + length);
    at += length;
  }
}
const data = moduleData(), inData = new Map();
const inCode = (id) => inData.get(id) ?? inData.set(id, data.includes(id + '\0')).get(id);
// Those of the add-ons in the module's CPython, which the page starts (editors/io/io-ops.js).
const addons = new Set(Object.values(ADDON_MENUS).flat().map(([idname]) => idname));

// What Blender's Python prints of the draws and polls that failed, by the type's name: a draw goes on without them.
function failures(draw) {
  const { error } = console, found = new Map();
  console.error = (...list) => {
    const [, id, message] = /^Python: (\w+)\.\w+: ([^\n]*)/.exec(list.map((e) => e?.__args__?.[0] ?? e?.message ?? e).join(' ')) ?? [];
    if (id && !found.has(id)) found.set(id, message);
  };
  try {
    draw();
  } finally {
    console.error = error;
  }
  return found;
}

// A menu's operators, alone and with the values they are set to, those of the enum menus in it (operator_menu_enum) too.
const menuOperators = (area, id) => area.inContext(HEADER, (C) => {
  const drawn = buttons(menuTree(C, id)), enums = drawn.filter((b) => b.opens && !b.menu && !b.popover && !b.disabled);
  return new Set([...drawn, ...enums.flatMap((b) => buttons(buttonMenu(C, b)))].filter((b) => b.operator)
    .flatMap((b) => [b.operator, ...Object.values(b.properties ?? {}).filter((v) => typeof v === 'string').map((v) => `${b.operator}:${v}`)]));
});

let popover = null;
registerMenu('COVERAGE_MT_popover', '', (layout) => layout.popover({ panel: popover, __kwargtrans__: null }));
function drawPopover(area, id) {
  popover = id;
  area.inContext(HEADER, (C) => {
    const button = buttons(menuTree(C, 'COVERAGE_MT_popover')).find((b) => b.popover);
    if (button && !button.disabled) buttonMenu(C, button);
  });
}
// A region's panels, every category's, opened with those in them; the names of those drawn.
const nested = (panels) => panels.flatMap((panel) => [panel, ...nested(panel.children ?? [])]);
function drawPanels(area, region) {
  const drawn = new Set();
  const draw = (C) => {
    const tree = regionPanels(C), all = nested(tree?.panels ?? []), closed = all.filter((panel) => panel.closed);
    all.forEach((panel) => drawn.add(panel.id));
    closed.forEach((panel) => panelClosedSet(C, panel.id, false));
    return closed.length ? draw(C) : tree;
  };
  area.inContext(region, (C) => { for (const category of draw(C)?.categories ?? []) { categorySet(C, category); draw(C); } });
  return drawn;
}
// The editors whose main region shows panels, as many as they have tabs: the Properties' and the Preferences' sections.
const TABS = {
  PROPERTIES: (area) => [area.space, 'context'],
  PREFERENCES: () => [contextStruct(blenderMain().C).preferences, 'active_section'],
};
function drawTabs(context, area) {
  if (!TABS[context]) return [];
  const [owner, prop] = TABS[context](area), before = owner[prop];
  const drawn = [...owner.bl_rna.properties.get(prop).enum_items_static].flatMap(({ identifier }) => {
    try {
      owner[prop] = identifier;
    } catch {
      return []; // A tab the active object does not have.
    }
    return [...drawPanels(area, WINDOW)];
  });
  owner[prop] = before;
  return drawn;
}

const itemIds = (items) => items.map(([idname, , extra]) => (/^wm\.call_(menu|menu_pie|panel)$/.test(idname) ? Object.fromEntries(extra?.properties ?? []).name : idname));
// Whether an operator has an enum property with a value: its menu may leave the value out in one state only (a select
// mode's Select Similar).
const types = new Map(), valuesOf = (idname) => types.get(idname) ?? types.set(idname, operatorValues(idname)).get(idname);
const hasValue = (id) => [...valuesOf(operatorOf(id)).values()].some((items) => items?.has(id.slice(id.indexOf(':') + 1)));

export function moduleLayer(surface) {
  const rows = {}, keymaps = new Map(), whole = new Map();
  const drawnWhole = (id, entries = []) => (entries.length && entries.every((entry) => whole.get(id)?.has(entry)) ? whole.get(id) : null);
  const keys = (name) => keymaps.get(name) ?? keymaps.set(name, new Set([...itemIds(keyconfig().get(name) ?? []), ...modalKeymapItems(name).map(([id]) => id)])).get(name);
  for (const [context, nodes] of Map.groupBy(places(surface), (node) => node.context)) {
    const { area } = build(Object.keys(STATES).find((state) => STATES[state] === context) ?? 'object'), menus = new Map(), panels = new Set();
    const entries = new Map([...Map.groupBy(nodes.filter(({ k }) => k === 'op'), ({ key }) => key.split('|')[1])].map(([menu, list]) => [menu, list.map(({ id }) => id)]));
    const failed = failures(() => {
      for (const { k, id } of nodes) {
        // A menu another mode drew without failing, with all its entries here, is not drawn again.
        if (k === 'menu' && !operatorOf(id) && !menus.has(id)) menus.set(id, drawnWhole(id, entries.get(id)) ?? menuOperators(area, id));
        if (k === 'panel' && registered[id]?.bl_region_type === 'HEADER' && !registered[id].bl_parent_id) drawPopover(area, id);
      }
      if (nodes.some((node) => node.k === 'panel')) for (const id of [...drawPanels(area, UI), ...drawTabs(context, area)]) panels.add(id);
    });
    const known = {
      key: (id, container) => keys(container.replace('keymap:', '')).has(id),
      op: (id, container) => !!menus.get(container)?.has(id.includes(':') ? id : operatorOf(id)) || (id.includes(':') && hasValue(id)),
      menu: (id) => id in registered || inCode(id),
      panel: (id) => id in registered || panels.has(id) || inCode(id),
    };
    for (const { k, id, key } of nodes) {
      const operator = k === 'key' ? null : operatorOf(id);
      if (addons.has(id)) continue;
      if (operator ? !operators.has(operator) || (k === 'op' && !known.op(id, key.split('|')[1])) : !known[k](id, key.split('|')[1])) rows[key] = { status: 'absent' };
      else if (failed.has(id)) rows[key] = { status: 'fails', reason: failed.get(id) };
    }
    for (const [id, drawn] of menus) if (!failed.has(id)) whole.set(id, drawn);
    leave();
  }
  return Object.fromEntries(Object.entries(rows).sort(([a], [b]) => (a < b ? -1 : 1)));
}
