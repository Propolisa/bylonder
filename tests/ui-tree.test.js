import assert from 'node:assert/strict';
import { BlenderMain, blenderModule } from '../src/bmesh/bmesh-wasm.js';
import '../src/python/bpy_interface.js';
import { blendData, setContextPointer, pointerStruct, structFind } from '../src/python/bpy_rna.js';
import { AnimArea, RGN_TYPE_WINDOW, RGN_TYPE_HEADER } from '../src/editors/animation/anim-area.js';
import { createTopbarArea } from '../src/editors/space_topbar/topbar-area.js';
import { kw } from '../src/windowmanager/wm-operators.js';
import { loadKeyconfig } from '../src/windowmanager/wm-window.js';
import { propSearchItems } from '../src/editors/interface/tree-menu.js';
import { regionPanels, regionHeader, menuTree, buttonMenu, buttonPress, buttonApplied, buttonOperator, buttonSearch, buttonSearchApply, inButtonContext, panelClosedSet } from '../src/editors/interface/ui-tree.js';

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
const pick = (prop, name) => {
  const search = panels().filter((panel) => /explode/i.test(panel.id)).flatMap(panelButtons).find((b) => b.type === 'SEARCH_MENU' && b.rna?.prop === prop);
  propSearchItems(search, regionUI).find((item) => item.label === name).run();
};
pick('particle_uv', 'UVMap');
assert.equal(explode.particle_uv, 'UVMap');
pick('vertex_group', 'Group');
assert.equal(explode.vertex_group, 'Group');

// A property drawn with a popover (prop_with_popover) opens its panel, as Blender's handler does.
const SPACE_VIEW3D = 1;
const view3d = new AnimArea(blender, SPACE_VIEW3D);
view3d.layout(RGN_TYPE_HEADER, 0, 0, 1400, 26);
const orientation = view3d.inContext(RGN_TYPE_HEADER, (C) => regionHeader(C)).flatMap(buttons).find((b) => b.popover === 'VIEW3D_PT_transform_orientations');
assert.ok(orientation, 'the Transform Orientation button names its popover');
assert.ok(buttons(view3d.inContext(RGN_TYPE_HEADER, (C) => buttonMenu(C, orientation))).length, 'its popover draws');

console.log(`Blender's uiLayout: ${drawn.length} panels, the header and menus as trees`);
