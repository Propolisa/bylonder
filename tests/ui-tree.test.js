import assert from 'node:assert/strict';
import { BlenderMain, blenderModule } from '../src/bmesh/bmesh-wasm.js';
import { menus as MENUS, registerMenu } from '../src/python/bpy_interface.js';
import { blendData, setContextPointer, pointerStruct, structFind } from '../src/python/bpy_rna.js';
import { AnimArea, RGN_TYPE_WINDOW, RGN_TYPE_HEADER } from '../src/editors/animation/anim-area.js';
import { createTopbarArea } from '../src/editors/space_topbar/topbar-area.js';
import { kw } from '../src/windowmanager/wm-operators.js';
import { loadKeyconfig } from '../src/windowmanager/wm-window.js';
import { buttonState, curveEdits, rampEdits } from '../src/editors/interface/button-data.js';
import { menuEntries, propSearchItems, treeMenu } from '../src/editors/interface/tree-menu.js';
import { regionPanels, regionHeader, menuTree, buttonMenu, buttonPress, buttonApplied, buttonOperator, buttonTextSet, buttonSearch, buttonSearchApply, inButtonContext, panelClosedSet, categorySet, inMenuMode, MENU_SEARCH } from '../src/editors/interface/ui-tree.js';

// Blender's Properties editor laid out by Blender's uiLayout in the module, its panels Blender's Python registered as
// Blender's panel types, drawing Main's data; the trees the browser draws (ui-tree.cc).
const SPACE_PROPERTIES = 4;
const blender = new BlenderMain();
const cube = blender.add('MESH', 'Cube');
blender.setBase(cube, { select: true, active: true });
setContextPointer(blender.C);
loadKeyconfig(blender.C);
const ob = blendData().objects.get('Cube');

const area = new AnimArea(blender, SPACE_PROPERTIES);
const spaceOf = (a) => pointerStruct(structFind('SpaceProperties'), 0, blenderModule.exports.anim_area_space(a.pointer) >>> 0);
area.layout(RGN_TYPE_WINDOW, 0, 0, 400, 800);
area.layout(RGN_TYPE_HEADER, 0, 800, 400, 26);
const panels = () => area.inContext(RGN_TYPE_WINDOW, (C) => regionPanels(C)).panels;
const buttons = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttons));
const panelButtons = (panel) => panel.parts.flatMap((part) => buttons(part.layout));
const find = (list, id) => list.find((panel) => panel.id === id);

// The Object tab: Blender's panels in its order, the Transform panel's property split and number buttons.
let drawn = panels();
assert.deepEqual(drawn.slice(0, 3).map((panel) => panel.id), ['PROPERTIES_PT_context', 'OBJECT_PT_context_object', 'OBJECT_PT_transform']);
const transform = find(drawn, 'OBJECT_PT_transform');
const location = panelButtons(transform).filter((b) => b.rna?.prop === 'location');
assert.deepEqual(location.map((b) => [b.type, b.rna.index, b.display]), [['NUM', 0, '0 m'], ['NUM', 1, '0 m'], ['NUM', 2, '0 m']]);
assert.ok(panelButtons(transform).some((b) => b.type === 'LABEL' && b.text === 'Location X'), 'property split labels');
assert.equal(location[0].rna.owner, 'Object');

// A value set through RNA, then the button's functions: Blender shows it with its unit.
ob.location[0] = 2;
area.inContext(RGN_TYPE_WINDOW, (C) => buttonApplied(C, location[0]));
drawn = panels();
assert.equal(panelButtons(find(drawn, 'OBJECT_PT_transform')).find((b) => b.rna?.prop === 'location').display, '2 m');

// A toggle pressed as Blender applies it, in a panel opened as Blender keeps it open (Panel.flag).
assert.equal(find(drawn, 'OBJECT_PT_visibility').closed, true);
area.inContext(RGN_TYPE_WINDOW, (C) => panelClosedSet(C, 'OBJECT_PT_visibility', false));
const visibility = find(panels(), 'OBJECT_PT_visibility');
const selectable = panelButtons(visibility).find((b) => b.rna?.prop === 'hide_select');
assert.ok(selectable, 'Visibility shows Selectable');
const before = ob.hide_select;
area.inContext(RGN_TYPE_WINDOW, (C) => buttonPress(C, selectable));
assert.equal(ob.hide_select, !before);

area.inContext(RGN_TYPE_WINDOW, (C) => panelClosedSet(C, 'OBJECT_PT_transform', true));
drawn = panels();
assert.equal(find(drawn, 'OBJECT_PT_transform').closed, true);
assert.ok(!find(drawn, 'OBJECT_PT_transform').parts.some((part) => part.part === 'body'));

// The Modifiers tab: Blender's template_modifiers lays out each modifier of Main's object as its instanced panel
// (panel_draw in MOD_*.cc), sub-panels with their header's checkbox.
const array = ob.modifiers.new('Array', 'ARRAY');
array.use_relative_offset = false;
spaceOf(area).context = 'MODIFIER';
const modifierPanels = panels().filter((panel) => /array/i.test(panel.id));
assert.equal(modifierPanels.length, 1, 'one instanced panel per modifier');
const part = (panel, name) => buttons(panel.parts.find((p) => p.part === name).layout).filter((b) => b.rna).map((b) => b.rna.prop);
assert.deepEqual(part(modifierPanels[0], 'body').slice(0, 2), ['fit_type', 'count'], 'MOD_array.cc panel_draw');
assert.ok(part(modifierPanels[0], 'header').includes('show_viewport'), 'modifier_panel_header');
const relative = modifierPanels[0].children.find((child) => child.id.endsWith('relative_offset'));
assert.ok(relative, 'the Relative Offset sub-panel');
assert.equal(panelButtons(relative).find((b) => b.type === 'CHECKBOX')?.rna.prop, 'use_relative_offset');

// The Displace panel: its texture's selector with Blender's New operator, its coordinates active once it has one.
const displace = ob.modifiers.new('Displace', 'DISPLACE');
const displaceButtons = () => panels().filter((panel) => /displace/i.test(panel.id)).flatMap(panelButtons);
assert.ok(displaceButtons().some((b) => b.operator === 'texture.new'), 'template_ID offers New');
assert.equal(displaceButtons().find((b) => b.rna?.prop === 'texture_coords').inactive, true);
// New runs as Blender's handlers run it, the button active: the texture it makes is the modifier's.
const textureNew = displaceButtons().find((b) => b.operator === 'texture.new');
assert.equal(area.inContext(RGN_TYPE_WINDOW, (C) => buttonOperator(C, textureNew)) & 4, 4, 'texture.new finished');
assert.ok(displace.texture, 'and its texture is the modifier\'s');
assert.ok(!displaceButtons().find((b) => b.rna?.prop === 'texture_coords').inactive, 'active with a texture');
// The Texture tab's Type menu: the item picked is the texture's type.
spaceOf(area).context = 'TEXTURE';
const typeMenu = panels().flatMap(panelButtons).find((b) => b.rna?.prop === 'type' && b.rna.owner === 'ImageTexture');
const clouds = buttons(area.inContext(RGN_TYPE_WINDOW, (C) => buttonMenu(C, typeMenu))).find((b) => b.text === 'Clouds');
area.inContext(RGN_TYPE_WINDOW, (C) => buttonPress(C, clouds));
assert.equal(displace.texture.type, 'CLOUDS');
spaceOf(area).context = 'MODIFIER';

// The header (PROPERTIES_HT_header) and a menu of Blender's Python, its items operators with their properties.
const header = area.inContext(RGN_TYPE_HEADER, (C) => regionHeader(C));
assert.ok(header.length && buttons(header[0]).length, 'the header lays out');
const menu = area.inContext(RGN_TYPE_WINDOW, (C) => menuTree(C, 'OBJECT_MT_modifier_add'));
assert.equal(menu.kind, 'menu');
const enumMenu = buttons(header[0]).find((b) => b.opens);
if (enumMenu) assert.equal(area.inContext(RGN_TYPE_HEADER, (C) => buttonMenu(C, enumMenu)).kind, 'menu');
// The Top Bar's menus for the app page (topbar-area.js): Blender's bar, with an app operator Blender lacks appended.
globalThis.innerWidth ??= 1200;
const topbarArea = createTopbarArea(blender, null);
assert.deepEqual(topbarArea.bar().map(({ menu }) => menu), ['TOPBAR_MT_blender', 'TOPBAR_MT_file', 'TOPBAR_MT_edit', 'TOPBAR_MT_render', 'TOPBAR_MT_window', 'TOPBAR_MT_help']);
let opened = 0;
topbarArea.host({ 'bylonder.project_open': { run: () => { opened++; } } },
  [['TOPBAR_MT_file', 'append', ({ layout }) => layout.operator('bylonder.project_open', kw({ text: 'Open Project...' }))]], ['General']);
const fileMenu = buttons(topbarArea.menu('TOPBAR_MT_file'));
const entry = fileMenu.find((b) => b.text === 'Open Project...');
assert.equal(entry?.operator, 'bylonder.project_open', 'the appended entry is in Blender\'s File menu');
topbarArea.ui.run(entry.operator, entry.properties ?? {});
assert.equal(opened, 1, 'and runs the app operator');
const templates = topbarArea.ui.inContext((C) => buttonMenu(C, fileMenu.find((b) => b.menu === 'TOPBAR_MT_file_new')));
assert.ok(buttons(templates).some((b) => b.text === 'General'), 'File > New lists the templates');

// The Material tab's ID selector opens Blender's search popup (template_ID's browse button), its own block: the region
// drawn again keeps it, so its search lists the materials, the slot's marked, and the one chosen is the slot's.
const red = blendData().materials.new('Red');
ob.data.materials.append(blendData().materials.new('Blue'));
spaceOf(area).context = 'MATERIAL';
const browse = panels().flatMap(panelButtons).find((b) => b.type === 'BLOCK' && /Browse Material/.test(b.tip));
const search = buttons(area.inContext(RGN_TYPE_WINDOW, (C) => buttonMenu(C, browse))).find((b) => b.type === 'SEARCH_MENU');
panels();
panels();
const found = area.inContext(RGN_TYPE_WINDOW, (C) => buttonSearch(C, search, ''));
assert.ok(['Red', 'Blue'].every((name) => found.some((item) => item.name === name)), 'the search lists the materials');
assert.equal(found.find((item) => item.active)?.name, 'Blue', 'the slot\'s material is the active item');
area.inContext(RGN_TYPE_WINDOW, (C) => buttonSearchApply(C, search, 'Red', area.inContext(RGN_TYPE_WINDOW, (C2) => buttonSearch(C2, search, 'Red')).findIndex((item) => item.name === 'Red')));
assert.equal(ob.active_material?.name, red.name, 'the item chosen is the slot\'s');
// Nested sub-menus opened after the region drew again, and their entries' context, stay valid.
const addMenu = area.inContext(RGN_TYPE_WINDOW, (C) => menuTree(C, 'VIEW3D_MT_add'));
const meshMenu = area.inContext(RGN_TYPE_WINDOW, (C) => buttonMenu(C, buttons(addMenu).find((b) => b.menu === 'VIEW3D_MT_mesh_add')));
panels();
const cone = buttons(meshMenu).find((b) => b.text === 'Cone');
assert.equal(area.inContext(RGN_TYPE_WINDOW, (C) => inButtonContext(C, cone, () => 'ran')), 'ran');
spaceOf(area).context = 'MODIFIER';

// A prop_search on a string property (Explode's Particle UV over the mesh's UV maps, its Vertex Group over the
// object's): the item picked is the property's text, set as Blender's search box sets it.
ob.data.uv_layers.new(kw({ name: 'UVMap' }));
ob.vertex_groups.new(kw({ name: 'Group' }));
ob.modifiers.new('ParticleSystem', 'PARTICLE_SYSTEM');
const explode = ob.modifiers.new('Explode', 'EXPLODE');
const regionUI = { inContext: (fn) => area.inContext(RGN_TYPE_WINDOW, fn), undoPush() {}, refresh() {} };
const searchField = (prop) => panels().filter((panel) => /explode/i.test(panel.id)).flatMap(panelButtons).find((b) => b.type === 'SEARCH_MENU' && b.rna?.prop === prop);
const pick = (prop, name) => {
  propSearchItems(searchField(prop), regionUI).find((item) => item.label === name).run();
};
pick('particle_uv', 'UVMap');
assert.equal(explode.particle_uv, 'UVMap');
pick('vertex_group', 'Group');
assert.equal(explode.vertex_group, 'Group');
// Its cross clears it.
assert(searchField('vertex_group').clear);
regionUI.inContext((C) => buttonTextSet(C, searchField('vertex_group'), ''));
assert.equal(explode.vertex_group, '');
assert(!searchField('vertex_group').clear);

// A property drawn with a popover (prop_with_popover) opens its panel, as Blender's handler does.
const SPACE_VIEW3D = 1;
const view3d = new AnimArea(blender, SPACE_VIEW3D);
view3d.layout(RGN_TYPE_HEADER, 0, 0, 1400, 26);
const orientation = view3d.inContext(RGN_TYPE_HEADER, (C) => regionHeader(C)).flatMap(buttons).find((b) => b.popover === 'VIEW3D_PT_transform_orientations');
assert.ok(orientation, 'the Transform Orientation button names its popover');
assert.ok(buttons(view3d.inContext(RGN_TYPE_HEADER, (C) => buttonMenu(C, orientation))).length, 'its popover draws');

// What the buttons that draw data show and edit: a color ramp's stops, a curve's points and a list's scroll.
displace.texture.use_color_ramp = true;
const view = blendData().scenes[0].view_settings;
view.use_curve_mapping = true;
for (let i = 0; i < 9; i++) ob.data.materials.append(red);
registerMenu('TEST_MT_data', 'Data', (layout) => {
  layout.template_color_ramp(displace.texture, 'color_ramp', kw({ expand: true }));
  layout.template_curve_mapping(view, 'curve_mapping', kw({ type: 'COLOR' }));
  layout.template_list('MATERIAL_UL_matslots', '', ob, 'material_slots', ob, 'active_material_index', kw({ rows: 3 }));
});
const dataButton = (type) => buttons(regionUI.inContext((C) => menuTree(C, 'TEST_MT_data'))).find((b) => b.type === type);
const ramp = dataButton('COLORBAND');
rampEdits.add(ramp, 0.5);
rampEdits.move(ramp, 0.25);
assert.deepEqual(buttonState(ramp).stops.map((stop) => stop.position), [0, 0.25, 1]);
rampEdits.select(ramp, 0);
rampEdits.move(ramp, 0.75);
assert.deepEqual([buttonState(ramp).current, ...buttonState(ramp).stops.map((stop) => stop.position)], [1, 0.25, 0.75, 1], 'a stop moved past another stays the current one');
const curve = dataButton('CURVE'), { address, line, points } = buttonState(curve, regionUI);
assert.deepEqual([points.length, line.at(-1)], [2, [1, 1]]);
curveEdits.add(curve, address, [0.5, 0.75]);
curveEdits.move(curve, address, [0.25, 0]);
assert.deepEqual(buttonState(curve, regionUI).points.map(({ x, y, selected }) => [x, y, selected]), [[0, 0, false], [0.75, 0.75, true], [1, 1, false]]);
curveEdits.pan(curve, address, [-0.5, 0]);
assert.equal(buttonState(curve, regionUI).view.xmin, 0, 'the view stays in the clipping');
view.curve_mapping.use_clip = false;
curveEdits.pan(curve, address, [-0.5, 0]);
assert.deepEqual(buttonState(curve, regionUI).view, { xmin: 0.5, xmax: 1.5, ymin: 0, ymax: 1 });
curveEdits.add(curve, address, [0.25, 0.5]);
for (const index of [0, 2]) curveEdits.select(curve, address, index, true);
curveEdits.remove(curve, address);
assert.deepEqual(buttonState(curve, regionUI).points.map(({ x }) => x), [0, 1], 'the selected points go, but the outer two');
assert.deepEqual(buttonState(dataButton('SCROLL'), regionUI), { value: 0, min: 0, max: 5 });

// The Sidebar's Tool tab drawn again and again with Filter Add-ons open, whose list's filter gives an empty order.
const RGN_TYPE_UI = 4;
view3d.layout(RGN_TYPE_UI, 0, 0, 300, 800);
view3d.layout(RGN_TYPE_WINDOW, 0, 0, 1400, 800);
const flat = (list) => list.flatMap((panel) => [panel, ...flat(panel.children)]);
const sidebar = () => view3d.inContext(RGN_TYPE_UI, (C) => flat(regionPanels(C).panels));
view3d.inContext(RGN_TYPE_UI, (C) => { regionPanels(C); categorySet(C, 'Tool'); });
for (const id of ['WORKSPACE_PT_main', 'WORKSPACE_PT_addons']) if (find(sidebar(), id)?.closed) view3d.inContext(RGN_TYPE_UI, (C) => panelClosedSet(C, id, false));
for (let i = 0; i < 3; i++) assert.ok(panelButtons(find(sidebar(), 'WORKSPACE_PT_addons')).some((b) => b.type === 'LISTBOX'), 'Filter Add-ons lists them');

// Every menu Blender's scripts register draws whole in its editor, but these, which read data the scene here has none of.
const SPACES = { VIEW3D: 1, GRAPH: 2, OUTLINER: 3, FILEBROWSER: 5, ASSETBROWSER: 5, IMAGE: 6, UV: 6, INFO: 7, SEQUENCER: 8, TEXT: 9, DOPESHEET: 12, TIME: 12, NLA: 13, NODE: 16,
  CONSOLE: 18, USERPREF: 19, CLIP: 20, MASK: 20, TOPBAR: 21, SPREADSHEET: 23 };
const NEEDS_DATA = new Set(['WM_MT_operator_presets', 'WM_MT_toolsystem_submenu', 'ARMATURE_MT_collection_tree_context_menu',
  'CURVES_MT_add_attribute', 'POINTCLOUD_MT_add_attribute', 'PARTICLE_MT_context_menu', 'MASK_MT_move_to_layer', 'CLIP_MT_track', 'GREASE_PENCIL_MT_layer_mask_add',
  'GREASE_PENCIL_MT_grease_pencil_add_layer_extra', 'GREASE_PENCIL_MT_move_to_layer_SEARCH', 'FILEBROWSER_MT_context_menu', 'ASSETBROWSER_MT_context_menu',
  'NODE_MT_node_tree_interface_new_item', 'NODE_MT_node_tree_interface_context_menu', 'SEQUENCER_MT_strip_effect_change',
  'SEQUENCER_MT_context_menu', 'SEQUENCER_MT_view_pie', 'VIEW3D_MT_sculpt', 'VIEW3D_MT_sculpt_automasking_pie', 'VIEW3D_MT_edit_curve_ctrlpoints',
  'VIEW3D_MT_edit_font_kerning', 'VIEW3D_MT_edit_armature', 'VIEW3D_MT_armature_context_menu']);
const areas = { 1: view3d, 4: area };
const areaOf = (name) => {
  const space = SPACES[name.split('_')[0]] ?? SPACE_VIEW3D;
  if (!areas[space]) (areas[space] = new AnimArea(blender, space)).layout(RGN_TYPE_WINDOW, 0, 0, 800, 600);
  return areas[space];
};
const failed = new Set(), consoleError = console.error;
let drawing = null;
console.error = (...message) => { if (!/^Python line lookup/.test(message[0])) failed.add(drawing); if (!NEEDS_DATA.has(drawing)) consoleError(...message); };
for (const name of Object.keys(MENUS)) {
  drawing = name;
  assert.ok(buttons(areaOf(name).inContext(RGN_TYPE_WINDOW, (C) => menuTree(C, name)) ?? {}).length, `${name} draws`);
}
view3d.inContext(RGN_TYPE_WINDOW, () => { blender.run('object.mode_set', { mode: 'EDIT' }); blender.run('mesh.select_mode', { type: 'EDGE' }); });
// Edit Mode's menus with Freestyle's entries in a build with it draw to their last one.
for (const [name, last] of Object.entries({ VIEW3D_MT_edit_mesh_faces_data: 'mesh.flip_quad_tessellation', VIEW3D_MT_edit_mesh_context_menu: 'mesh.delete' })) {
  drawing = name;
  assert.equal(buttons(view3d.inContext(RGN_TYPE_WINDOW, (C) => menuTree(C, name))).findLast((b) => b.operator).operator, last);
}
// The headers of the editors it opened.
for (const [space, opened] of Object.entries(areas)) {
  opened.layout(RGN_TYPE_HEADER, 0, 800, 1400, 26);
  drawing = `header of space ${space}`;
  assert.ok(opened.inContext(RGN_TYPE_HEADER, (C) => regionHeader(C)).flatMap(buttons).length, `the ${drawing}`);
}
console.error = consoleError;
assert.deepEqual([...failed].sort(), [...NEEDS_DATA].sort());

// Menu search (F3): the entries of the 3D View's menus with their path.
view3d.inContext(RGN_TYPE_WINDOW, () => blender.run('object.mode_set', { mode: 'OBJECT' }));
const searched = { inContext: (fn) => view3d.inContext(RGN_TYPE_WINDOW, fn), run: (idname, props) => blender.run(idname, props), undoPush() {}, refresh() {} };
const entries = inMenuMode(MENU_SEARCH, () => menuEntries(treeMenu(searched.inContext((C) => menuTree(C, 'VIEW3D_MT_editor_menus')), searched)));
const hide = entries.find(({ item }) => item.label === 'Hide Selected');
assert.deepEqual(hide.path, ['Object', 'Show/Hide']);

console.log(`Blender's uiLayout: ${drawn.length} panels, the header and ${Object.keys(MENUS).length} menus as trees`);
