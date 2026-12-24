// The scene window's screen: its dock (dock.js), with an item for each of Blender's editor types and Bylonder's own
// editors (editors.js), and the workspaces' screens, Blender's from its startup file and the 2D Animation template
// (screens.json, scripts/blender-screens.mjs).
import { mountDock } from './dock.js';
import { RUNTIME_LAYOUT_KEY } from './model.js';
import { saveArea } from '../space_export/export-view.js';
import '../space_node/node-editor.js';
import { dockScreen, workspaceId } from './file-screen.js';
import { EDITOR_ADDITIONS, EDITOR_OVERRIDES, editorOf } from './editors.js';
import { editorTypes } from './editor-types.js';
import screens from './screens.json' with { type: 'json' };

// Bylonder's Game screen, for a project with game code: the 3D Viewport beside a large Export area, and the Outliner
// over the Properties editor (where Object properties > Behaviors is) as in Layout.
const GAME = { name: 'Game', areas: [
  { rect: [0, 21, 662, 1054], ui_type: 'VIEW_3D' }, { rect: [662, 21, 1577, 1054], ui_type: 'export' },
  { rect: [1577, 863, 1919, 1054], ui_type: 'OUTLINER' }, { rect: [1577, 21, 1919, 863], ui_type: 'PROPERTIES' },
] };
const WORKSPACES = Object.fromEntries([...screens.General, ...screens['2D_Animation'], GAME].map(({ name, areas }) => [workspaceId(name), areas]));

const section = (id) => Object.assign(document.createElement('section'), { id: `${id}-section` });
// The editors whose header is not Blender's, which have the screen's own editor type button.
const OWN_HEADER = ['nodes', 'sequencer', 'files', 'export'];

// The dock's items: Blender's editor types in its menu's order, those one editor shows (the Image and UV Editors) as its
// variants, then the additions.
function editorItems(elements) {
  const items = new Map();
  for (const { uiType, label, icon } of editorTypes()) {
    const id = editorOf(uiType), shown = items.get(id);
    const variant = { label, icon, place: { ui_type: uiType } };
    if (shown) shown.variants.push(variant);
    else items.set(id, { id, title: label, icon, element: elements[id] ?? section(id), blenderHeader: !OWN_HEADER.includes(id), variants: [variant], ...(!EDITOR_OVERRIDES[uiType] && { type: id }) });
  }
  for (const { item: id, label, icon, mount } of Object.values(EDITOR_ADDITIONS)) {
    items.set(id, { id, title: label, icon, element: section(id), blenderHeader: !OWN_HEADER.includes(id), variants: [{ label, icon }], ...((mount || id === 'export') && { type: id }) });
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
  const screen = (name, areas) => dockScreen(name, areas, ids, editorOf);
  migrateExportAreas(RUNTIME_LAYOUT_KEY);
  const { layout, ...others } = Object.fromEntries(Object.entries(WORKSPACES).map(([name, areas]) => [name, screen(name, areas)]));
  const dock = mountDock({ host, items, storageKey: RUNTIME_LAYOUT_KEY, ...layout, screens: others });
  const { setScreen } = dock;
  dock.setScreen = (name, areas) => setScreen(name, areas?.length ? screen(name, areas) : undefined);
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
