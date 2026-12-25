// The scene window's screen: its dock (dock.js), with an item for each of Blender's editor types and Bylonder's own
// editors (editors.js), and the workspaces' screens, Blender's from its startup file and the 2D Animation template
// (screens.json, scripts/blender-screens.mjs).
import { mountDock } from './dock.js';
import { RUNTIME_LAYOUT_KEY } from './model.js';
import { saveArea } from '../space_export/export-view.js';
import '../space_node/node-editor.js';
import { OWN_SCREENS, dockScreen, workspaceId } from './file-screen.js';
import { EDITOR_ADDITIONS, EDITOR_OVERRIDES, editorOf } from './editors.js';
import { editorType, editorTypes } from './editor-types.js';
import { blenderOnly, onBlenderOnly } from '../../windowmanager/blender-only.js';
import screens from './screens.json' with { type: 'json' };

const WORKSPACES = Object.fromEntries([...screens.General, ...screens['2D_Animation'], ...OWN_SCREENS].map(({ name, areas }) => [workspaceId(name), areas]));

// Blender Only's screens are the workspaces' own again, by this ending of their names: each keeps its layout apart, so
// what the mode hides is where it was after it.
const PLAIN = '@blender';

const section = (id) => Object.assign(document.createElement('section'), { id: `${id}-section` });
// The editors whose header is not Blender's, which have the screen's own editor type button.
const OWN_HEADER = ['sequencer', 'files', 'export'];

// The dock's items: Blender's editor types in its menu's order, those one editor shows (the Image and UV Editors) as its
// variants, then the additions. A type's entry shows the editor it has in Blender Only (windowmanager/blender-only.js) or
// out of it; the additions have entries out of it alone.
function editorItems(elements) {
  const items = new Map(), typeEntry = (id, { uiType, label, icon }) => ({ label, icon, place: { ui_type: uiType }, shown: () => editorOf(uiType) === id });
  const add = (id, { label, icon }, variants, own) => items.set(id, { id, title: label, icon, element: elements[id] ?? section(id), blenderHeader: !OWN_HEADER.includes(id), variants, ...(own && { type: id }) });
  for (const type of editorTypes()) {
    const id = editorOf(type.uiType, false), entry = typeEntry(id, type);
    if (items.has(id)) items.get(id).variants.push(entry);
    else add(id, type, [entry], !EDITOR_OVERRIDES[type.uiType]);
  }
  for (const { item: id, uiType, label, icon, mount } of Object.values(EDITOR_ADDITIONS)) {
    add(id, { label, icon }, [{ label, icon, shown: () => !blenderOnly() }, ...(uiType ? [typeEntry(id, editorType(uiType))] : [])], mount || id === 'export');
  }
  Object.assign(items.get('nodes'), { title: 'Node Editor', icon: 'nodetree' });
  items.get('viewport').overlap = true;
  return [...items.values()];
}

export function mountRuntimeLayout() {
  const host = document.querySelector('main'), panel = document.querySelector('#panel'), viewport = section('viewport'), properties = section('properties');
  host.classList.add('runtime-dock');
  properties.append(document.querySelector('#pane'));
  viewport.append(...[...host.children].filter((child) => child !== panel));
  const items = editorItems({ viewport, objects: panel, properties }), ids = items.map(({ id }) => id);
  const screen = (name, areas) => dockScreen(name, areas, ids, (uiType) => editorOf(uiType, name.endsWith(PLAIN)));
  migrateExportAreas(RUNTIME_LAYOUT_KEY);
  const { layout, ...others } = Object.fromEntries(Object.entries(WORKSPACES).map(([name, areas]) => [name, screen(name, areas)]));
  const dock = mountDock({ host, items, storageKey: RUNTIME_LAYOUT_KEY, ...layout, screens: others });
  const { setScreen } = dock;
  let shown = [];
  dock.setScreen = (name, areas) => {
    shown = [name, areas];
    const id = blenderOnly() ? name + PLAIN : name, of = areas?.length ? areas : blenderOnly() && WORKSPACES[name];
    setScreen(id, of ? screen(id, of) : undefined);
  };
  onBlenderOnly(() => dock.setScreen(...shown));
  // The workspace's screen by its own name in both.
  Object.defineProperty(dock, 'screen', { get: () => shown[0] ?? null });
  return dock;
}

// A layout saved before the Export editor: its Package View area becomes the Export area in Package mode, its Game area
// an Export area of its own in Game mode, wherever each was in each screen.
const GAME_AREA = 'area:export-game';
function migrateExportAreas(key) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key) || '{}'); } catch { return; }
  const layouts = Object.values(saved ?? {}).filter((layout) => Array.isArray(layout?.order));
  if (!layouts.some((layout) => layout.order.includes('package') || layout.order.includes('game'))) return;
  const renamed = (id) => (id === 'package' ? 'export' : id === 'game' ? GAME_AREA : id);
  for (const layout of layouts) {
    layout.order = layout.order.map(renamed);
    if (Array.isArray(layout.hidden)) layout.hidden = layout.hidden.map(renamed);
    if (typeof layout.focus === 'string') layout.focus = renamed(layout.focus);
  }
  saved.extras = [...(Array.isArray(saved.extras) ? saved.extras : []).filter((extra) => extra?.id !== GAME_AREA), { id: GAME_AREA, type: 'export' }];
  saveArea('export', { mode: 'PACKAGE' });
  saveArea(GAME_AREA, { mode: 'GAME' });
  try { localStorage.setItem(key, JSON.stringify(saved)); } catch { /* private window */ }
}
