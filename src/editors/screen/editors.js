// The page's editor of each of Blender's editor types (Area.ui_type), as main.js mounts it:
//   item: the dock item that shows it (runtime.js); mount(host, id, app): mounts it in an area, `app` being what main.js
//   gives every editor, or none where main.js mounts it itself; areas: whether split areas get one of their own;
//   by: 'bylonder' for one Bylonder draws, 'blender' for Blender's own area (blender-area.js) with additions; reason: why
//   the type is listed.
import { mountAnimEditor } from '../animation/anim-editor.js';
import { mountConsole } from '../space_console/console.js';
import { mountImageEditor } from '../space_image/image-editor.js';
import { mountInfo } from '../space_info/info.js';
import { mountSpreadsheet } from '../space_spreadsheet/spreadsheet.js';
import { mountTextEditor } from '../space_text/text-editor.js';
import { mountPreferences } from '../space_userpref/editor.js';
import { createContext } from '../../blenkernel/context.js';

const anim = (item, space, uiType) => ({
  item, by: 'bylonder', areas: true, reason: 'The page draws Blender\'s regions and runs their keymaps',
  mount: (host, id, { header, animation, rna, world, commit }) => mountAnimEditor(host, { header: header(id), space, uiType, animation, rna, sync: world.mainSync, commit }),
});
const image = {
  item: 'image', by: 'blender', reason: 'Babylon draws the image and UVs',
  mount: (host, id, { header, engine, views, world, editObject }) => mountImageEditor(host, { header: header(id), engine, views, sync: world.mainSync, editObject }),
};
const nodes = { item: 'nodes', by: 'bylonder', reason: 'A web node canvas over Babylon\'s and Blender\'s trees' };
const files = { item: 'files', by: 'bylonder', reason: 'The Video Sequencer\'s media pool' };

export const EDITOR_OVERRIDES = {
  VIEW_3D: { item: 'viewport', by: 'bylonder', reason: 'Babylon draws the scene' },
  OUTLINER: { item: 'objects', by: 'bylonder', reason: 'The page draws Blender\'s tree and runs its keymaps' },
  PROPERTIES: { item: 'properties', by: 'bylonder', reason: 'Blender\'s panels with Babylon\'s materials and modifiers' },
  TIMELINE: anim('timeline', 'DOPESHEET_EDITOR', 'TIMELINE'),
  DOPESHEET: anim('dopesheet', 'DOPESHEET_EDITOR', 'DOPESHEET'),
  FCURVES: anim('graph', 'GRAPH_EDITOR', 'FCURVES'),
  DRIVERS: anim('drivers', 'GRAPH_EDITOR', 'DRIVERS'),
  NLA_EDITOR: anim('nla', 'NLA_EDITOR', 'NLA_EDITOR'),
  IMAGE_EDITOR: image,
  UV: image,
  CLIP_EDITOR: { ...image, reason: 'No editor of its own yet: the Image Editor stands in' },
  ShaderNodeTree: nodes,
  GeometryNodeTree: nodes,
  CompositorNodeTree: nodes,
  TextureNodeTree: nodes,
  SEQUENCE_EDITOR: { item: 'sequencer', by: 'bylonder', reason: 'KubeezCut edits and renders the project\'s video' },
  FILES: files,
  ASSETS: files,
  TEXT_EDITOR: {
    item: 'text', by: 'blender', reason: 'Its texts are the project\'s files',
    // A script or console line runs after the Add panel's object is done, as a new operator ends Blender's redo.
    mount: (host, id, { header, world, rna, finishAdd }) => mountTextEditor(host, { header: header(id), files: world.texts, context: () => createContext(rna, { area: 'TEXT_EDITOR' }), beforeRun: finishAdd, afterRun: () => world.mainSync.view() }),
  },
  CONSOLE: { item: 'console', by: 'blender', reason: 'Starts Python when it is shown', mount: (host, id, { header, world }) => mountConsole(host, { header: header(id), finished: () => world.mainSync.view() }) },
  INFO: { item: 'info', by: 'blender', reason: 'Draws again with each report', mount: (host, id, { header }) => mountInfo(host, { header: header(id) }) },
  SPREADSHEET: { item: 'spreadsheet', by: 'blender', areas: true, reason: 'Draws again with each evaluation', mount: (host, id, { header, world }) => mountSpreadsheet(host, { header: header(id), sync: world.mainSync }) },
  PREFERENCES: { item: 'preferences', by: 'bylonder', areas: true, reason: 'Greys out what does not apply in a browser', mount: (host, id, { header }) => mountWhenShown(host, () => mountPreferences(host, { headerHost: header(id) })) },
};

function mountWhenShown(host, mount) {
  let editor = null;
  const observer = new ResizeObserver(() => { if (host.clientWidth) { observer.disconnect(); editor = mount(); } });
  observer.observe(host);
  return { dispose() { observer.disconnect(); editor?.dispose?.(); } };
}

// The dock item of an editor type.
export const editorOf = (uiType) => EDITOR_OVERRIDES[uiType]?.item ?? (uiType.endsWith('NodeTree') ? 'nodes' : 'properties');

// Mounts each listed editor in its dock item's section, and the areas made of it by splitting; returns them by item.
export function mountEditors(dock, app) {
  const mounted = {};
  for (const { item, mount, areas } of Object.values(EDITOR_OVERRIDES)) {
    if (!mount || mounted[item]) continue;
    mounted[item] = mount(document.querySelector(`#${item}-section`), item, app);
    if (areas) dock.setFactory(item, (host, id) => mount(host, id, app));
  }
  return mounted;
}
