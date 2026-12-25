// Which editor shows each of Blender's editor types (Area.ui_type). One not listed is Blender's own area
// (blender-area.js); EDITOR_OVERRIDES says how each other differs:
//   item: the dock item that shows it (runtime.js); mount(host, id, app, place): mounts it in an area, `app` being what
//   main.js gives every editor and `place` what its screen says of the area (file-screen.js: { ui_type, space }), or none
//   where main.js mounts it itself; by: 'bylonder' for one Bylonder draws, 'blender' for Blender's own area with
//   additions; reason: why the type is listed.
// EDITOR_ADDITIONS are the editors Blender's menu has no entry for, listed after its own; one with a `uiType` is Blender's
// own area of a type whose entry shows another editor, and takes that entry back in Blender Only
// (windowmanager/blender-only.js), where the others show nowhere.
import { mountConsole } from '../space_console/console.js';
import { mountImageEditor } from '../space_image/image-editor.js';
import { mountInfo } from '../space_info/info.js';
import { mountSpreadsheet } from '../space_spreadsheet/spreadsheet.js';
import { mountTextEditor } from '../space_text/text-editor.js';
import { mountPreferences } from '../space_userpref/editor.js';
import { createContext } from '../../blenkernel/context.js';
import { contextStruct, inPythonContext } from '../../python/bpy_rna.js';
import { mountBlenderArea } from './blender-area.js';
import { editorType, editorTypes } from './editor-types.js';
import { provided } from '../../port/wasm.js';
import { blenderOnly } from '../../windowmanager/blender-only.js';
import { RGN_TYPE_UI, areaOf, areaRegionHide, areaSubtype } from '../../windowmanager/wm-window.js';

// A Dope Sheet's space is made as the startup file's Timeline area's, whose Dope Sheet it becomes, keeping its regions
// (the sidebar hidden), as Blender switches an area's sub-type.
const asDopeSheet = (area) => { areaSubtype(area.pointer, editorType('TIMELINE').subtype); areaSubtype(area.pointer, editorType('DOPESHEET').subtype); areaRegionHide(area.pointer, RGN_TYPE_UI); };
// An editor drawn again at each new frame, as Blender's playback and frame changes redraw it.
const following = (animation, editor) => {
  const unsubscribe = animation.subscribe(editor.tagRedraw);
  return { ...editor, dispose() { unsubscribe(); editor.dispose(); } };
};
const anim = (item, uiType, init) => ({
  item, by: 'blender', reason: 'Draws again as the scene plays, and its keys reach what they animate in Babylon',
  mount: (host, id, { header, animation }, place) => following(animation, mountBlenderArea(host, { uiType, header: header(id), place, init, respaced: true, edited: () => animation.edited() })),
});
const image = {
  item: 'image', by: 'blender', reason: 'Babylon draws the image and UVs',
  mount: (host, id, { header, engine, views, world, editObject }, place) => mountImageEditor(host, { header: header(id), engine, views, sync: world.mainSync, editObject, place }),
};
const nodes = { item: 'nodes', by: 'bylonder', reason: 'A web node canvas over Babylon\'s and Blender\'s trees' };

export const EDITOR_OVERRIDES = {
  VIEW_3D: { item: 'viewport', by: 'bylonder', reason: 'Babylon draws the scene' },
  OUTLINER: {
    item: 'objects', by: 'bylonder', reason: 'The page draws Blender\'s tree and runs its keymaps',
    mount: (host, id, { header, outliner }, place) => outliner(host, header(id), place),
  },
  PROPERTIES: { item: 'properties', by: 'bylonder', reason: 'Blender\'s panels with Babylon\'s materials and modifiers' },
  TIMELINE: anim('timeline', 'TIMELINE'),
  DOPESHEET: anim('dopesheet', 'DOPESHEET', asDopeSheet),
  FCURVES: anim('graph', 'FCURVES'),
  DRIVERS: anim('drivers', 'DRIVERS'),
  NLA_EDITOR: anim('nla', 'NLA_EDITOR'),
  IMAGE_EDITOR: image,
  UV: image,
  ShaderNodeTree: nodes,
  GeometryNodeTree: nodes,
  CompositorNodeTree: nodes,
  BylonderParticleNodeTree: nodes,
  BylonderLogicNodeTree: nodes,
  SEQUENCE_EDITOR: { item: 'sequencer', by: 'bylonder', reason: 'KubeezCut edits and renders the project\'s video' },
  TEXT_EDITOR: {
    item: 'text', by: 'blender', reason: 'Its texts are the project\'s files',
    // A script or console line runs after the Add panel's object is done, as a new operator ends Blender's redo.
    mount: (host, id, { header, world, rna, finishAdd }, place) => mountTextEditor(host, { header: header(id), place, files: world.texts, context: () => createContext(rna, { area: 'TEXT_EDITOR' }), beforeRun: finishAdd, afterRun: () => world.mainSync.view() }),
  },
  CONSOLE: { item: 'console', by: 'blender', reason: 'Starts Python when it is shown', mount: (host, id, { header, world }, place) => mountConsole(host, { header: header(id), place, finished: () => world.mainSync.view() }) },
  INFO: { item: 'info', by: 'blender', reason: 'Draws again with each report', mount: (host, id, { header }, place) => mountInfo(host, { header: header(id), place }) },
  SPREADSHEET: { item: 'spreadsheet', by: 'blender', reason: 'Draws again with each evaluation', mount: (host, id, { header, world }, place) => mountSpreadsheet(host, { header: header(id), place, sync: world.mainSync }) },
  PREFERENCES: { item: 'preferences', by: 'bylonder', reason: 'Greys out what does not apply in a browser', mount: (host, id, { header }) => mountWhenShown(host, () => mountPreferences(host, { headerHost: header(id) })) },
};

// The dock item of Blender's own area of an editor type.
const blenderItem = (uiType) => `blender:${uiType}`;
// `timed`: one that shows the scene's frame.
const mountBlender = (uiType, { timed, ...options } = {}) => (host, id, { header, animation }, place) => {
  const editor = mountBlenderArea(host, { uiType, header: header(id), place, ...options });
  return timed ? following(animation, editor) : editor;
};
// The Sequencer edits its workspace's scene, which Blender picks when a workspace first shows one.
const sequencerScene = (area) => area.inContext(0, (C) => inPythonContext(C, () => {
  const { workspace, scene } = contextStruct();
  workspace.sequencer_scene ??= scene;
}));
// A Movie Clip Editor starts on the scene's active clip, which a file's own editors show: a page's screen keeps none.
const activeClip = (area) => area.inContext(0, (C) => inPythonContext(C, () => {
  const { space_data: space, scene } = contextStruct();
  if (scene.active_clip) space.clip ??= scene.active_clip;
}));
const SPACE_OPTIONS = { CLIP_EDITOR: { init: activeClip, timed: true } };

export const EDITOR_ADDITIONS = {
  sequencerBlender: { item: blenderItem('SEQUENCE_EDITOR'), uiType: 'SEQUENCE_EDITOR', label: 'Blender Sequencer', icon: 'SEQUENCE', by: 'blender', reason: 'The Video Sequencer entry opens KubeezCut; this one edits the scene\'s own strips',
    mount: mountBlender('SEQUENCE_EDITOR', { init: sequencerScene, timed: true }) },
  files: { item: 'files', label: 'Media Pool', icon: 'BYLONDER', by: 'bylonder', reason: 'The Video Sequencer\'s footage, sounds and images' },
  export: { item: 'export', label: 'Export', icon: 'BYLONDER', by: 'bylonder', reason: 'The exported page and the playing game' },
};

function mountWhenShown(host, mount) {
  let editor = null;
  const observer = new ResizeObserver(() => { if (host.clientWidth) { observer.disconnect(); editor = mount(); } });
  observer.observe(host);
  return { dispose() { observer.disconnect(); editor?.dispose?.(); } };
}

// The dock item of an editor type, Blender's or an addition's, in Blender Only (`plain`) or not.
export const editorOf = (uiType, plain = blenderOnly()) => (plain && Object.values(EDITOR_ADDITIONS).find((own) => own.uiType === uiType)?.item)
  || (EDITOR_OVERRIDES[uiType]?.item ?? EDITOR_ADDITIONS[uiType]?.item ?? blenderItem(uiType));

// Every editor as data, for the Blender Coverage view: { uiType (null for an addition), item, by, kind: 'default',
// 'override' or 'addition', reason }.
export const describeEditors = () => [
  ...editorTypes().map(({ uiType }) => ({ uiType, item: editorOf(uiType), by: 'blender', kind: 'default', ...(EDITOR_OVERRIDES[uiType] && { by: EDITOR_OVERRIDES[uiType].by, kind: 'override', reason: EDITOR_OVERRIDES[uiType].reason }) })),
  ...Object.values(EDITOR_ADDITIONS).map(({ item, by, reason }) => ({ uiType: null, item, by, kind: 'addition', reason })),
];

// Mounts each listed editor in its dock item's section, and gives the dock how to make more of it; Blender's own areas
// are made when they first show. Returns the mounted by item.
export function mountEditors(dock, app) {
  const mounted = {};
  for (const { item, mount } of Object.values(EDITOR_OVERRIDES)) {
    if (!mount || mounted[item]) continue;
    mounted[item] = mount(dock.elementOf(item), item, app, dock.place(item));
    dock.setFactory(item, (host, id, place) => mount(host, id, app, place));
  }
  const own = editorTypes().filter(({ uiType }) => !EDITOR_OVERRIDES[uiType]).map(({ uiType }) => ({ item: blenderItem(uiType), mount: mountBlender(uiType, SPACE_OPTIONS[uiType]) }));
  for (const { item, mount } of [...own, ...Object.values(EDITOR_ADDITIONS)]) if (mount) dock.setFactory(item, (host, id, place) => mount(host, id, app, place));
  // An editor Blender opens in a window of its own (wm-api.cc WM_window_open_temp) shows in the screen: returns its area.
  provided.wm_page_editor = (spacetype) => {
    const uiType = ['DRIVERS', 'OUTLINER', 'INFO'].find((type) => editorType(type).spacetype === spacetype);
    if (!uiType) return 0;
    dock.show(editorOf(uiType));
    return areaOf(spacetype, editorType(uiType).subtype);
  };
  return mounted;
}
