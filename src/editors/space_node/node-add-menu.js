// Blender's Add menu (NODE_MT_add and the node_add_menu_*.py menus), laid out by Blender in a Node Editor area of the
// module for the editor's tree type, its entries adding the nodes Bylonder runs: Blender's own (src/nodes/blender) and,
// appended to Blender's categories as an add-on extends them, Babylon's blocks from its editors' catalogs
// (babylon/*-blocks.js).
import { blenderMain } from '../../bmesh/bmesh-wasm.js';
import { registerMenu } from '../../python/bpy_interface.js';
import { spaceStruct } from './node-buttons.js';
import { AnimArea, RGN_TYPE_WINDOW } from '../animation/anim-area.js';
import { menuTree, inMenuMode, MENU_SEARCH, MENU_POPUP } from '../interface/ui-tree.js';
import { menuEntries, treeMenu } from '../interface/tree-menu.js';
import { appendMenu, kw } from '../../windowmanager/wm-operators.js';

const SPACE_NODE = 16;
const TREE_TYPES = { shader: 'ShaderNodeTree', compositor: 'CompositorNodeTree' };
// Babylon's editor categories in Blender's Add menu categories.
const BABYLON_CATEGORIES = {
  shader: {
    NODE_MT_category_shader_input: ['Inputs', 'Scene', 'Mesh', 'Animation'],
    NODE_MT_category_shader_output: ['Output_Nodes'],
    NODE_MT_category_shader_shader: ['PBR'],
    NODE_MT_category_shader_texture: ['Procedural__Texture', 'Noises'],
    NODE_MT_category_shader_color: ['Color_Management'],
    NODE_MT_category_shader_math: ['Math__Standard', 'Math__Scientific', 'Round', 'Range', 'Interpolation', 'Logical', 'Conversion_Blocks'],
    NODE_MT_category_shader_vector: ['Math__Vector', 'Matrices'],
    NODE_MT_category_shader_utilities: ['Misc', 'Loop'],
  },
  compositor: {
    NODE_MT_category_compositor_input: ['Inputs', 'Rendering'],
    NODE_MT_category_compositor_output: ['Output_Nodes'],
    NODE_MT_category_compositor_filter: ['Post_Processes', 'Layers'],
    NODE_MT_category_compositor_texture: ['Textures'],
    NODE_MT_category_compositor_utilities: ['Misc'],
  },
};
const label = (name) => name.replace(/Block$/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');

// A Babylon sub-menu at the end of each Blender category Babylon has blocks for, as an add-on adds its own menus.
const babylonMenus = new Set();
function addBabylonMenus(tree) {
  for (const [category, catalogs] of Object.entries(BABYLON_CATEGORIES[tree.kind] ?? {})) {
    const menu = `${category}_babylon`;
    const names = catalogs.flatMap((c) => tree.catalog.categories[c] ?? []);
    if (babylonMenus.has(menu) || !names.length) continue;
    babylonMenus.add(menu);
    registerMenu(menu, 'Babylon', (layout) => { for (const name of names) layout.operator('node.add_node', kw({ text: label(name) })).type = name; });
    appendMenu(category, ({ layout }) => { layout.separator(); layout.menu(menu); });
  }
}

const SEARCH = new Set(['WM_OT_search_single_menu', 'wm.search_single_menu']);
const buttons = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttons));

// What a tree's nodes can be: a menu's other entries are shown greyed out.
const added = (tree) => new Set([...Object.keys(tree.blenderClasses), 'NodeReroute', 'NodeFrame', ...Object.values(tree.catalog.categories).flat()]);
export function greyMissingNodes(menu, tree) {
  addBabylonMenus(tree);
  const types = added(tree), runs = tree.runs ?? ((type) => types.has(type));
  // A graph of Babylon's own is no tree of Blender's, whose poll asks for one: what it runs is all that counts.
  buttons(menu).forEach((b) => { if (b.operator === 'node.add_node') b.disabled = !runs(b.properties?.type) || (!!tree.operate && !!b.disabled); });
}

// The region contract the editor's menus run through: its area's (blender-area.js), or for an editor without one an
// area of its own in the module, showing its tree type.
const areas = new WeakMap();
function addMenuUI(editor) {
  const { tree } = editor;
  addBabylonMenus(tree);
  if (editor.menuUI) return editor.menuUI;
  if (areas.has(editor)) return areas.get(editor);
  const area = tree.area ?? new AnimArea(blenderMain(), SPACE_NODE);
  if (!tree.area) {
    area.layout(RGN_TYPE_WINDOW, 0, 0, 800, 600);
    spaceStruct(area).tree_type = TREE_TYPES[tree.kind];
  }
  const ui = {
    inContext: (fn) => area.inContext(RGN_TYPE_WINDOW, fn),
    runs: (idname) => idname === 'node.add_node' || SEARCH.has(idname),
    run: (idname, props) => (idname === 'node.add_node' ? editor.run(idname, props) : editor.openAddSearch()),
    adjust: (menu) => greyMissingNodes(menu, tree),
    undoPush() {},
    refresh() {},
  };
  areas.set(editor, ui);
  return ui;
}

// NODE_MT_add as Shift A opens it (wm.call_menu: a popup, which draws the Search entry).
const addMenu = (ui, mode) => inMenuMode(mode, () => ui.inContext((C) => menuTree(C, 'NODE_MT_add')) ?? { children: [] });
export function addMenuItems(editor) {
  const ui = addMenuUI(editor);
  return treeMenu(addMenu(ui, MENU_POPUP), ui);
}

// Every entry of the menu and its sub-menus, drawn as for a search (is_menu_search), with their sub-menu path.
export function addMenuEntries(editor) {
  const ui = addMenuUI(editor);
  return inMenuMode(MENU_SEARCH, () => menuEntries(treeMenu(addMenu(ui, MENU_SEARCH), ui)))
    .filter(({ item }) => !SEARCH.has(item.blender))
    .map(({ path, item }) => ({ path, item: path.includes('Babylon') ? { ...item, weight: 2 } : item }));
}
