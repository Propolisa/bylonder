// Bylonder's own preferences: the AddonPreferences of Bylonder as a built-in add-on ('bylonder', enabled as Blender
// enables its default add-ons), so they are part of Blender's Preferences, saved and loaded with them
// (windowmanager/wm-userdef.js). The Preferences editor shows them in the System section's Bylonder panel.
import { __class__, __kwargtrans__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { registerClass } from '../python/bpy_rna.js';
import { onPreferencesChanged, preferences as userdef, preferencesChanged } from '../windowmanager/wm-userdef.js';
import { blenderOnly, followPreference, leaveAddress } from '../windowmanager/blender-only.js';
import { appendMenu, registerOperator } from '../windowmanager/wm-operators.js';

const ADDON = 'bylonder', SWITCH = 'its switch';
const kw = (keywords) => __kwargtrans__(keywords);
const types = () => globalThis.__py_modules['_bpy.types'];
const props = () => globalThis.__py_modules['_bpy.props'];

// Each setting: [name, label, description, default], booleans.
const SETTINGS = [
  ['blender_only', 'Blender Only', "Show Blender's interface alone: every panel, menu entry, editor and workspace Bylonder adds is hidden, and the Video Sequencer is Blender's own. What they made stays in the file. The application menu, by the File menu, shows them again; #ui=blender in the address opens this way for one visit", false],
  ['prepare_shaders', 'Prepare Shaders Ahead', 'On WebGPU, once the views settle after shaders change, every object draws once so it shows without a stall when it comes into view', true],
  ['low_latency_views', 'Low-Latency Views', "The 3D Views and the Export editor's game and page draw straight to the screen, past the browser's compositor queue, so a change shows sooner; used from the next start", true],
  ['play_fullscreen', 'Play in Focus Mode', "The Export editor's Game mode's Play takes the area into Focus Mode, fullscreen in the browser; Esc, Back or its corner button go back", true],
  ['keep_scenes_loaded', 'Keep Scenes Loaded', 'Scenes stay loaded after switching away, so switching back is instant. Uses more memory and graphics contexts', true],
  ['ask_sequencer_setup', 'Ask to Set Up for Video Editing', 'When the Video Sequencer opens on an empty edit, offer to render video and add the scene; off uses the remembered choice', true],
  ['sequencer_setup_video', 'Video Output', 'Remembered choice: render the edit as MPEG-4 video', true],
  ['sequencer_setup_scene', 'Scene Strip', 'Remembered choice: add the active scene as a strip', true],
  ['sequencer_setup_audio', 'Scene Audio', "Remembered choice: add the scene's sound beside its strip", true],
  ['inspector_key', 'Babylon Inspector: Shift Ctrl I', "Shift Ctrl I over a Babylon view (a 3D Viewport, the Export editor's game or page) opens Babylon's Inspector on its scene, where Blender binds nothing to it; elsewhere the browser keeps the key (its developer tools)", false],
];

// Bylonder's AddonPreferences ('bylonder') and its panel, once Blender's Python is loaded; `icon` is the Bylonder
// icon's icon_value. The add-on is enabled once, as addon_utils.enable adds it to the Preferences.
export function registerBylonderPreferences(icon) {
  registerClass(__class__('BYLONDER_AP_preferences', [types().AddonPreferences], {
    bl_idname: ADDON,
    __annotations__: {
      ...Object.fromEntries(SETTINGS.map(([name, label, description, value]) => [name, props().BoolProperty(kw({ name: label, description, default: value }))])),
      gpu_backend: props().EnumProperty(kw({ name: 'GPU Backend', description: 'The graphics API the views draw with. A change asks to reload the scene with it now or use it from the next start',
        items: [['WEBGL2', 'WebGL 2', "Babylon's WebGL 2 engine"], ['WEBGPU', 'WebGPU', "Babylon's WebGPU engine, where the browser has it; WebGL 2 otherwise"]], default: 'WEBGL2' })),
      auto_save_idle_delay: props().IntProperty(kw({ name: 'Idle Delay', description: 'Seconds without edits, and no tool running, before Auto Save writes the recovery file. The Timer is the longest it waits while edits go on',
        default: 5, min: 1, max: 600 })),
      threads: props().EnumProperty(kw({ name: 'Threads', description: "The threads Blender's code runs on, used from the next start",
        items: [['AUTO', 'Auto', "The page's processors, where the page is cross-origin isolated; one thread otherwise"], ['OFF', 'Off', 'One thread']], default: 'AUTO' })),
    },
    draw(context) { drawSettings(this.layout, this); },
  }));
  registerClass(__class__('USERPREF_PT_bylonder', [types().Panel], {
    bl_label: 'Bylonder', bl_space_type: 'PREFERENCES', bl_region_type: 'WINDOW', bl_context: 'system',
    draw_header(context) { this.layout.label(kw({ text: '', icon_value: icon })); },
    draw(context) { drawSettings(this.layout, bylonderPreferences()); },
  }));
  registerClass(__class__('USERPREF_PT_bylonder_keymap', [types().Panel], {
    bl_label: 'Bylonder', bl_space_type: 'PREFERENCES', bl_region_type: 'WINDOW', bl_context: 'keymap',
    draw_header(context) { this.layout.label(kw({ text: '', icon_value: icon })); },
    draw(context) { this.layout.prop(bylonderPreferences(), 'inspector_key'); },
  }));
  // Save & Load > Auto Save: when it writes, beside Blender's Timer.
  appendMenu('USERPREF_PT_saveload_blend', ({ layout }) => {
    const col = layout.column();
    col.active = userdef().filepaths.use_auto_save_temporary_files;
    col.prop(bylonderPreferences(), 'auto_save_idle_delay', kw({ text: 'Idle Delay (Seconds)', icon_value: icon }));
  });
  if (!userdef().addons.get(ADDON)) userdef().addons.py_new().module = ADDON;
  // The switch itself, in the application menu in both ways of showing.
  registerOperator('bylonder.blender_only', { stays: SWITCH, description: "Show Blender's interface alone, or with everything Bylonder adds. What is hidden keeps working, and stays in the file", run() {
    const chosen = !blenderOnly();
    leaveAddress();
    setBylonderPreferences({ blender_only: chosen });
  } });
  appendMenu('TOPBAR_MT_blender', ({ layout }) => {
    layout.separator();
    layout.operator('bylonder.blender_only', kw({ text: blenderOnly() ? "Show Bylonder's Features" : 'Blender Only', icon_value: icon }));
  }, { stays: SWITCH });
  const follow = () => followPreference(!!bylonderPreferences()?.blender_only);
  onPreferencesChanged(follow);
  follow();
}

function drawSettings(layout, settings) {
  layout.use_property_split = true;
  layout.use_property_decorate = false;
  layout.prop(settings, 'blender_only');
  layout.prop(settings, 'gpu_backend');
  layout.prop(settings, 'threads');
  layout.prop(settings, 'prepare_shaders');
  layout.prop(settings, 'low_latency_views');
  layout.prop(settings, 'keep_scenes_loaded');
  layout.prop(settings, 'play_fullscreen');
  layout.prop(settings, 'ask_sequencer_setup');
  const remembered = layout.column(kw({ heading: 'Video Editing Setup', align: true }));
  remembered.active = !settings.ask_sequencer_setup;
  for (const name of ['sequencer_setup_video', 'sequencer_setup_scene', 'sequencer_setup_audio']) remembered.prop(settings, name);
}

export const bylonderPreferences = () => userdef().addons.get(ADDON)?.preferences ?? null;
// Settings chosen outside the Preferences editor, whose buttons mark the Preferences changed, so that they are kept.
export function setBylonderPreferences(values) {
  Object.assign(bylonderPreferences(), values);
  userdef().is_dirty = true;
  preferencesChanged();
}
