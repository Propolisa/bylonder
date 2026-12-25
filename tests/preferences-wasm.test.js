// Blender's Preferences in the module (windowmanager/wm-userdef.js): Save Preferences writes userpref.blend into Blender's
// user directory, Load Factory Settings and Revert read as Blender reads them; the key configuration is Blender's own
// preset loaded with the Preferences (wm-window.js), the page's keymaps read its user key configuration, and a rebound
// key is kept with the Preferences.
import assert from 'node:assert/strict';
import { blenderMain } from '../src/bmesh/bmesh-wasm.js';
import { files } from '../src/port/wasm.js';
import { __class__ } from '../src/bl_py/org.transcrypt.__runtime__.js';
import { AnimArea, RGN_TYPE_WINDOW } from '../src/editors/animation/anim-area.js';
import { panelClosedSet, regionPanels } from '../src/editors/interface/ui-tree.js';
import { areaStruct, editorTypes } from '../src/editors/screen/editor-types.js';
import { createStatusInfo } from '../src/editors/space_statusbar/status-info.js';
import { createTopbarArea } from '../src/editors/space_topbar/topbar-area.js';
import { registerNodeTree } from '../src/python/bpy_interface.js';
import { setContextPointer, contextStruct, enumItems, registerClass } from '../src/python/bpy_rna.js';
import { addressed, blenderOnly, followAddress, splitHash } from '../src/windowmanager/blender-only.js';
import { appendMenu, kw, runOperator } from '../src/windowmanager/wm-operators.js';
import { loadKeyconfig, keyconfigUpdated } from '../src/windowmanager/wm-window.js';
import { keyconfig, blenderKeys } from '../src/windowmanager/keyconfig.js';
import { restorePreferences, readPreferences, preferences, inputPreferences, preferencesChanged } from '../src/windowmanager/wm-userdef.js';
import { registerBylonderPreferences, bylonderPreferences } from '../src/workspace/preferences.js';
import { registerCyclesPreferences } from '../src/render/cycles-panels.js';

const blender = blenderMain();
setContextPointer(blender.C);
readPreferences();
registerBylonderPreferences(0);
registerCyclesPreferences();
loadKeyconfig(blender.C);
const prefs = preferences();

// Factory settings: Blender's defaults, and Bylonder's own add-on enabled with its defaults.
assert.equal(prefs.inputs.drag_threshold_mouse, 3);
assert.equal(prefs.inputs.use_mouse_emulate_3_button, false);
assert.equal(bylonderPreferences().keep_scenes_loaded, true);
assert.equal(bylonderPreferences().gpu_backend, 'WEBGL2');
assert.equal(bylonderPreferences().prepare_shaders, true);
assert.equal(prefs.addons.get('bylonder').module, 'bylonder');

// Blender's keymaps reach the page: the 3D View's numpad views, the menus' shortcuts, Select With's default.
assert.ok(keyconfig().get('3D View').some(([idname, event, data]) => idname === 'view3d.view_axis' && event.type === 'NUMPAD_1' &&
  data.properties.some(([name, value]) => name === 'type' && value === 'FRONT')));
assert.equal(blenderKeys(['Object Mode'], 'object.delete', { use_global: false }), 'X');
const kc = contextStruct(blender.C).window_manager.keyconfigs;
assert.equal(kc.default.preferences.select_mouse, 'LEFT');

// Emulate 3 Button Mouse reloads the key configuration Blender's way and reaches the page's input.
prefs.inputs.use_mouse_emulate_3_button = true;
preferencesChanged();
assert.equal(inputPreferences().emulate_3_button, true);
assert.ok(prefs.is_dirty);

// A rebound key (Delete in Object Mode on Y) applies to the page's keymaps.
const item = [...kc.user.keymaps.get('Object Mode').keymap_items].find((kmi) => kmi.idname === 'object.delete' && kmi.type === 'X');
item.type = 'Y';
keyconfigUpdated(blender.C);
assert.equal(blenderKeys(['Object Mode'], 'object.delete', { use_global: false }), 'Y');

// Bylonder's own settings are part of the Preferences.
bylonderPreferences().keep_scenes_loaded = false;
bylonderPreferences().gpu_backend = 'WEBGPU';

// Blender Only (windowmanager/blender-only.js): what Bylonder registers is gone from Blender's panels, menus and editor
// types, whatever feature registers it, and comes back; its switch stays, and the address chooses for one visit alone.
{
  const { Panel } = globalThis.__py_modules['_bpy.types'], place = { bl_space_type: 'PREFERENCES', bl_region_type: 'WINDOW', bl_context: 'system' };
  registerClass(__class__('USERPREF_PT_later', [Panel], { bl_label: 'Later', ...place, draw() {} }));
  registerClass(__class__('USERPREF_PT_blenders', [Panel], { bl_label: "Blender's", ...place, draw() {} }), { addition: false });
  registerNodeTree('LaterNodeTree', 'Later Editor', 'NODETREE');
  appendMenu('TOPBAR_MT_help', ({ layout }) => layout.operator('wm.splash', kw({ text: 'Later' })));
  prefs.active_section = 'SYSTEM';
  globalThis.innerWidth ??= 1200;
  const area = new AnimArea(blender, 19), topbar = createTopbarArea(blender, null), labels = (menu) => topbar.items(menu).map(({ label }) => label);
  topbar.host({}, [], ['2D Animation'], ['Chess Endgame']);
  area.layout(RGN_TYPE_WINDOW, 0, 0, 900, 900);
  const shown = () => ({
    panels: area.inContext(RGN_TYPE_WINDOW, (C) => regionPanels(C)).panels.map(({ id }) => id).filter((id) => /bylonder|later|blenders/.test(id)),
    help: labels('TOPBAR_MT_help').includes('Later'), templates: labels('TOPBAR_MT_file_new').filter((label) => label !== 'General'),
    editors: enumItems(areaStruct(area.pointer), 'ui_type').some(([id]) => id === 'LaterNodeTree'), switch: labels('TOPBAR_MT_blender').at(-1),
  });
  const buttons = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttons));
  const devices = area.inContext(RGN_TYPE_WINDOW, (C) => regionPanels(C)).panels.find(({ id }) => id === 'USERPREF_PT_system_cycles_devices');
  assert.deepEqual(devices.parts.flatMap(({ layout }) => buttons(layout)).map((b) => b.text).filter(Boolean), ['None'], 'Cycles has no device to choose in a browser');
  const all = { panels: ['USERPREF_PT_bylonder', 'USERPREF_PT_later', 'USERPREF_PT_blenders'], help: true, templates: ['2D Animation', 'Chess Endgame'], editors: true, switch: 'Blender Only' };
  const plain = { panels: ['USERPREF_PT_blenders'], help: false, templates: ['2D Animation'], editors: false, switch: "Show Bylonder's Features" };
  assert.deepEqual(shown(), all);
  prefs.is_dirty = false;
  runOperator('bylonder.blender_only');
  assert.deepEqual([shown(), bylonderPreferences().blender_only, prefs.is_dirty], [plain, true, true], 'the switch is kept with the Preferences');
  assert.ok(editorTypes().some(({ uiType }) => uiType === 'LaterNodeTree'), 'the page keeps every editor type, for after');
  runOperator('bylonder.blender_only');
  assert.deepEqual([shown(), bylonderPreferences().blender_only], [all, false]);

  assert.deepEqual(splitHash('#example=chess&ui=blender'), { choice: '#ui=blender', rest: '#example=chess' });
  assert.deepEqual([addressed('#ui=blender'), addressed('#ui=bylonder'), addressed('#example=chess'), addressed('')], [true, false, undefined, undefined]);
  const location = { hash: '#ui=blender', pathname: '/', search: '' };
  globalThis.top = { location, history: { state: null, replaceState: (state, title, address) => { location.hash = address.slice(1); } } };
  followAddress();
  preferencesChanged();
  assert.deepEqual([blenderOnly(), bylonderPreferences().blender_only], [true, false], "the address's choice is no preference");
  runOperator('bylonder.blender_only');
  assert.deepEqual([blenderOnly(), location.hash], [false, ''], "the user's choice ends the address's");
  delete globalThis.top;
  area.dispose();

  // The status bar's right side then is Blender's: its version, and what Interface > Status Bar adds.
  const statusInfo = createStatusInfo(blender);
  assert.deepEqual(statusInfo(), { stats: '5.2.3', offline: true }, 'online access is off at first');
  prefs.view.show_statusbar_stats = true;
  assert.equal(statusInfo().stats, 'Scene Collection | Verts:0 | Faces:0 | Tris:0 | 5.2.3');
  prefs.view.show_statusbar_stats = false;
}

// Save Preferences writes Blender's userpref.blend into the user directory, which the page keeps.
assert.equal(blender.run('wm.save_userpref').report, 'Preferences saved');
assert.ok(files.has('/user/5.2/config/userpref.blend'));

// Load Factory Settings: everything back to Blender's defaults.
blender.run('wm.read_factory_userpref');
assert.equal(prefs.inputs.use_mouse_emulate_3_button, false);

// Revert to Saved Preferences reads them back: the input setting, Bylonder's setting and the rebound key.
readPreferences();
assert.equal(prefs.inputs.use_mouse_emulate_3_button, true);
assert.equal(bylonderPreferences().keep_scenes_loaded, false);
assert.equal(bylonderPreferences().gpu_backend, 'WEBGPU');
loadKeyconfig(blender.C);
assert.equal(blenderKeys(['Object Mode'], 'object.delete', { use_global: false }), 'Y');
// Add-ons: Blender's addon_utils lists every add-on Blender ships and Bylonder's own, from their bl_info; the category
// filter is a dynamic EnumProperty (its items a function), which starts at All.
const addonUtils = globalThis.__py_modules.addon_utils;
const listed = Object.fromEntries([...addonUtils.modules()].map((mod) => [mod.__name__, mod.bl_info.py_get('name')]));
for (const [module, name] of [['bylonder', 'Bylonder'], ['pose_library', 'Pose Library'], ['io_scene_fbx', 'FBX format'], ['io_scene_gltf2', 'glTF 2.0 format'], ['node_wrangler', 'Node Wrangler'], ['rigify', 'Rigify']]) {
  assert.equal(listed[module], name, module);
}
assert.equal(contextStruct(blender.C).window_manager.addon_filter, 'All');

// A shortcut's details and the Touchpad panel draw, which ask what the window system can do.
{
  const area = new AnimArea(blender, 19), drawn = (section) => {
    prefs.active_section = section;
    area.layout(RGN_TYPE_WINDOW, 0, 0, 900, 9000);
    return JSON.stringify(area.inContext(RGN_TYPE_WINDOW, (C) => { regionPanels(C); panelClosedSet(C, 'USERPREF_PT_input_touchpad', false); return regionPanels(C); }));
  };
  const map = contextStruct(blender.C).window_manager.keyconfigs.user.keymaps.get('Window');
  map.show_expanded_children = [...map.keymap_items][0].show_expanded = true;
  assert.ok(drawn('KEYMAP').includes('"prop":"shift_ui"'));
  assert.ok(drawn('INPUT').includes('touchpad_scroll_direction'));
}

// Startup never waits on the browser's storage: a blocked open or an aborted transaction gives factory settings.
const storage = (opened) => ({ open() { const request = {}; setTimeout(() => opened(request)); return request; } });
const aborting = (request) => {
  request.result = { close() {}, transaction() { const tx = { objectStore: () => ({ getAllKeys: () => ({}) }) }; setTimeout(() => tx.onabort?.()); return tx; } };
  request.onsuccess();
};
for (const [name, opened] of [['blocked', (request) => request.onblocked?.()], ['aborted', aborting]]) {
  globalThis.indexedDB = storage(opened);
  const hung = new Promise((resolve) => setTimeout(resolve, 1000, 'hung'));
  assert.equal(await Promise.race([restorePreferences().then(() => 'restored'), hung]), 'restored', `${name} storage`);
}
// A preset saved is kept as its file is written.
const kept = [];
globalThis.indexedDB = storage((request) => {
  request.result = { close() {}, transaction() { const tx = { objectStore: () => ({ put: (bytes, path) => kept.push(path) }) }; setTimeout(() => tx.oncomplete()); return tx; } };
  request.onsuccess();
});
blender.run('render.preset_add', { name: 'Mine' });
await new Promise((resolve) => setTimeout(resolve, 50));
assert.ok(kept.includes('/user/5.2/scripts/presets/render/Mine.py'));
delete globalThis.indexedDB;
console.log('preferences ok');
