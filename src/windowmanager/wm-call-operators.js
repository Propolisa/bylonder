// The operators that open Blender's menus, pies, panels and searches, for every editor: Blender lays them out in the
// context area, whose `ui` (block-view.js's region contract) draws them and runs what they hold.
import { markRaw } from 'vue';
import rnaOperators from '../makesrna/rna-operators.json' with { type: 'json' };
import { moduleOperators, registered, registerMenu } from '../python/bpy_interface.js';
import { addedClasses, contextStruct } from '../python/bpy_rna.js';
import { openMenu, pointerPosition } from '../editors/interface/menu.js';
import { menuEntries, treeMenu } from '../editors/interface/tree-menu.js';
import { MENU_POPUP, MENU_SEARCH, buttonMenu, inMenuMode, menuLabel, menuTree } from '../editors/interface/ui-tree.js';
import { contextArea, inArea, invokeOperator, kw, pollOperator, registerOperators, spaceOf } from './wm-operators.js';
import { blenderOnly } from './blender-only.js';
import { blenderKeys, matchesKey } from './keyconfig.js';
import { keyType } from './input/keymap.js';

const reason = 'The page draws Blender\'s menus and panels';
// An area that gives no `ui` of its own: what its context alone can do.
const areaUI = (area) => area?.ui ?? markRaw({
  inContext: (fn) => area.inContext(fn),
  refresh() {},
  undoPush() {},
  report: (error) => console.warn(error),
  run: (idname, props, event) => inArea(area, () => invokeOperator(idname, props, event)),
  keys: (idname, props) => blenderKeys(['Window', 'Screen'], idname, props),
});
const drawsIn = (area) => !!(area?.ui ?? area?.inContext);

// Where a popup opens: at the button that asked for it, an event's place in the page, else the pointer.
function placeOf(event) {
  if (event?.currentTarget instanceof (globalThis.Element ?? Object)) return event.currentTarget;
  const { clientX, clientY } = event?.native ?? event ?? {};
  return Number.isFinite(clientX) && Number.isFinite(clientY) ? { x: clientX, y: clientY } : pointerPosition();
}

const buttons = (node) => (node?.kind === 'button' ? [node] : (node?.children ?? []).flatMap(buttons));
// Whether a menu type shows in a context (WM_menutype_poll), which laying it out does not ask.
const menuPolls = (C, name) => { const { poll } = registered[name] ?? {}; return !poll || !!poll.call(registered[name], contextStruct(C)); };
const tree = (ui, name, mode) => inMenuMode(mode, () => ui.inContext((C) => (menuPolls(C, name) ? menuTree(C, name) : null)));
const entriesOf = (ui, name) => () => inMenuMode(MENU_SEARCH, () => menuEntries(treeMenu(tree(ui, name, MENU_SEARCH) ?? { children: [] }, ui)));

// Opens a menu type as a popup; one that draws nothing here (its poll) lets the event go on, as WM_menu_name_call does.
// `mode`: MENU_POPUP, whose entries execute; a pie's are invoked (pie_menu_begin). `query` opens it searching.
function callMenu(name, event, mode, query) {
  const area = contextArea();
  if (area?.menu?.(name)) return area.menu(name)(event);
  if (!drawsIn(area)) return 'PASS_THROUGH';
  const ui = areaUI(area), drawn = tree(ui, name, mode);
  if (!buttons(drawn).some((b) => !b.type.startsWith('SEPR'))) return 'PASS_THROUGH';
  const searches = query !== undefined || [...(registered[name]?.bl_options ?? [])].includes('SEARCH_ON_KEY_PRESS');
  openMenu(treeMenu(drawn, ui), placeOf(event), menuLabel(name), { query, ...(searches && { search: entriesOf(ui, name) }) });
}

// A menu of Bylonder's holding the one button that opens a panel or an asset shelf, which Blender lays out through it.
const POPUP_MENU = 'WM_MT_bylonder_popup';
let drawPopup = () => {};
registerMenu(POPUP_MENU, 'Popup', (layout) => drawPopup(layout), { addition: false });
// Opens what the button `draw(layout)` adds opens; keepOpen: whether it stays after a button in it was pressed.
function callPopover(draw, event, keepOpen = true) {
  if (!drawsIn(contextArea())) return 'PASS_THROUGH';
  const ui = areaUI(contextArea()), at = placeOf(event);
  const load = () => {
    drawPopup = draw;
    return ui.inContext((C) => { const opener = buttons(menuTree(C, POPUP_MENU)).find((b) => b.opens); return opener && !opener.disabled ? buttonMenu(C, opener) : null; });
  };
  if (!buttons(load()).length) return 'PASS_THROUGH';
  // Components stay out of Node, where menus are laid out too.
  import('../editors/interface/block-view.js').then(({ openPopover }) => openPopover(load, ui, at, !keepOpen));
}

// The tools of the editor (WM_OT_toolbar) as a menu whose keys are its own keymap's (bl_keymap_utils.keymap_from_toolbar).
const SET_TOOL = 'wm.tool_set_by_id';
function callToolbar(props, event) {
  if (!drawsIn(contextArea())) return 'PASS_THROUGH';
  const ui = areaUI(contextArea());
  const found = ui.inContext((C) => {
    const context = contextStruct(C), [cls, keymap] = registered['wm.toolbar'].keymap_from_toolbar(context, context.space_data.py_metatype);
    if (!keymap) return null;
    const keys = [...keymap.keymap_items].filter((item) => item.idname === SET_TOOL && item.value === 'PRESS').map((item) => ({
      type: item.py_metatype, shift: item.shift, ctrl: item.ctrl, alt: item.alt, label: item.to_string(), tool: item.properties.name }));
    drawPopup = (layout) => { layout.operator_context = 'INVOKE_REGION_WIN'; cls.draw_cls(layout, context, kw({ detect_layout: false, scale_y: 1 })); };
    return { keys, drawn: menuTree(C, POPUP_MENU) };
  });
  if (!found) return 'CANCELLED';
  const keysUI = Object.create(ui, { keys: { value: (idname, { name }) => found.keys.find(({ tool }) => tool === name)?.label } });
  openMenu(treeMenu(found.drawn, keysUI), placeOf(event), 'Toolbar', { keyed: (e) => {
    const pressed = { type: keyType(e), shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey }, key = !e.repeat && found.keys.find((item) => matchesKey(item, pressed));
    return key && { run: () => ui.run(SET_TOOL, { name: key.tool }) };
  } });
}

// Menu search (interface_template_search_menu.cc): the entries of the area's editor menus, then of the Top Bar's.
const MENU_PREFIXES = { VIEW_3D: 'VIEW3D', GRAPH_EDITOR: 'GRAPH', DOPESHEET_EDITOR: 'DOPESHEET', NLA_EDITOR: 'NLA', IMAGE_EDITOR: 'IMAGE',
  NODE_EDITOR: 'NODE', SEQUENCE_EDITOR: 'SEQUENCER', TEXT_EDITOR: 'TEXT', PREFERENCES: 'USERPREF' };
// The spaces whose header shows one of several.
const MODE_MENUS = {
  CLIP_EDITOR: ({ mode }) => (mode === 'MASK' ? 'CLIP_MT_masking_editor_menus' : 'CLIP_MT_tracking_editor_menus'),
  FILE_BROWSER: ({ browse_mode: mode }) => (mode === 'ASSETS' ? 'ASSETBROWSER_MT_editor_menus' : 'FILEBROWSER_MT_editor_menus'),
};
function editorMenus(area) {
  const space = spaceOf(area), own = MODE_MENUS[space] ? MODE_MENUS[space](areaUI(area).inContext((C) => contextStruct(C).space_data)) : `${MENU_PREFIXES[space] ?? space}_MT_editor_menus`;
  return [...new Set([own, 'TOPBAR_MT_editor_menus'])].filter((name) => name in registered);
}

// Operator search (WM_OT_search_operator): the operators whose name holds every word typed and that poll.
const MAX_FOUND = 40;
const operatorName = (idname) => registered[idname]?.bl_label ?? rnaOperators[idname]?.name ?? idname;
function findOperators(area, ui) {
  const hidden = new Set(blenderOnly() ? addedClasses.map(({ id }) => id) : []);
  const named = [...new Set(moduleOperators())].filter((idname) => !hidden.has(idname)).map((idname) => ({ idname, name: operatorName(idname) })).filter(({ name }) => name).sort((a, b) => a.name.localeCompare(b.name));
  return (query) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean), found = [];
    for (const { idname, name } of named) {
      if (found.length === MAX_FOUND) break;
      if (!words.every((word) => `${name} ${idname}`.toLowerCase().includes(word))) continue;
      if (!inArea(area, () => pollOperator(idname))) continue;
      found.push({ label: name, title: idname, blender: idname, keys: ui.keys?.(idname, {}), run: () => ui.run(idname, {}, { type: 'NONE', value: 'NOTHING', invoke: true }) });
    }
    return found;
  };
}

registerOperators({
  'wm.call_menu': { reason, run: ({ name }, event) => callMenu(name, event, MENU_POPUP) },
  // A pie's entries as a list.
  'wm.call_menu_pie': { reason, run: ({ name }, event) => callMenu(name, event, 0) },
  // The module calls no pie (ui::pie_menu_invoke): the mode pie of view3d_object_mode_menu_exec opens here, and an
  // armature's switch to and from Pose Mode, which it makes itself, is left to it.
  'view3d.object_mode_pie_or_toggle': {
    reason,
    poll: () => { const object = drawsIn(contextArea()) && areaUI(contextArea()).inContext((C) => contextStruct(C).active_object); return !!object && (object.type !== 'ARMATURE' || object.mode === 'EDIT'); },
    run: (props, event) => callMenu('VIEW3D_MT_object_mode_pie', event, 0),
  },
  'wm.call_panel': { reason, run: ({ name, keep_open: keepOpen }, event) => callPopover((layout) => layout.popover(kw({ panel: name })), event, keepOpen) },
  'wm.call_asset_shelf_popover': { reason, run: ({ name }, event) => callPopover((layout) => layout.template_asset_shelf_popover(name, kw({ py_name: 'Asset Shelf' })), event) },
  'wm.toolbar': { reason, run: callToolbar },
  'wm.search_single_menu': { reason, run: ({ menu_idname: name, initial_query: query = '' }, event) => callMenu(name, event, MENU_POPUP, query) },
  'wm.search_menu': {
    reason,
    run(props, event) {
      const area = contextArea();
      if (!drawsIn(area)) return 'PASS_THROUGH';
      const ui = areaUI(area);
      openMenu([], placeOf(event), 'Menu Search', { query: '', search: () => editorMenus(area).flatMap((name) => entriesOf(ui, name)()) });
    },
  },
  'wm.search_operator': {
    reason,
    run(props, event) {
      const area = contextArea();
      if (!drawsIn(area)) return 'PASS_THROUGH';
      openMenu([], placeOf(event), 'Operator Search', { find: findOperators(area, areaUI(area)) });
    },
  },
});
