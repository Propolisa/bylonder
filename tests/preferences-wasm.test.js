// Blender's Preferences in the module (windowmanager/wm-userdef.js): Save Preferences writes userpref.blend into Blender's
// user directory, Load Factory Settings and Revert read as Blender reads them; the key configuration is Blender's own
// preset loaded with the Preferences (wm-window.js), the page's keymaps read its user key configuration, and a rebound
// key is kept with the Preferences.
import assert from 'node:assert/strict';
import { blenderMain } from '../src/bmesh/bmesh-wasm.js';
import { files } from '../src/port/wasm.js';
import '../src/python/bpy_interface.js';
import { setContextPointer, contextStruct } from '../src/python/bpy_rna.js';
import { loadKeyconfig, keyconfigUpdated } from '../src/windowmanager/wm-window.js';
import { keyconfig, blenderKeys } from '../src/windowmanager/keyconfig.js';
import { restorePreferences, readPreferences, preferences, inputPreferences, preferencesChanged } from '../src/windowmanager/wm-userdef.js';
import { registerBylonderPreferences, bylonderPreferences } from '../src/workspace/preferences.js';

const blender = blenderMain();
setContextPointer(blender.C);
readPreferences();
registerBylonderPreferences(0);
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
