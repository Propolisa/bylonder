// bpy.context for one editor (BKE_context.hh, with the members screen_context.cc and space_view3d.cc give): the
// window, screen, area and region it is drawn in, and the scene's data through Bylonder's RNA (makesrna/rna-bylonder.js).
//   r: createRNA(host), area: the editor's Blender type (uiType its sub-type, TIMELINE), region: the region's, space: the editor's own data (a 3D
//   Viewport's view, editors/space_view3d/view3d.js), or none for Blender's defaults.
import { rna, collection } from '../makesrna/rna.js';
import { visible as shown } from '../editors/object/identity.js';

const SPACES = { VIEW_3D: 'SpaceView3D', PROPERTIES: 'SpaceProperties', OUTLINER: 'SpaceOutliner', DOPESHEET_EDITOR: 'SpaceDopeSheetEditor', GRAPH_EDITOR: 'SpaceGraphEditor', NLA_EDITOR: 'SpaceNLA',
  NODE_EDITOR: 'SpaceNodeEditor', SEQUENCE_EDITOR: 'SpaceSequenceEditor', TEXT_EDITOR: 'SpaceTextEditor', FILE_BROWSER: 'SpaceFileBrowser', TOPBAR: 'Space',
  CONSOLE: 'SpaceConsole', INFO: 'SpaceInfo' };
const REGION_DATA = { VIEW_3D: 'RegionView3D' };
// CTX_data_mode_enum_ex: context.mode by the object's type in Edit Mode, else by its mode.
const EDIT_MODES = { MESH: 'EDIT_MESH', CURVE: 'EDIT_CURVE', SURFACE: 'EDIT_SURFACE', FONT: 'EDIT_TEXT', ARMATURE: 'EDIT_ARMATURE', META: 'EDIT_METABALL',
  LATTICE: 'EDIT_LATTICE', CURVES: 'EDIT_CURVES', GREASEPENCIL: 'EDIT_GREASE_PENCIL' };
const MODES = { POSE: 'POSE', PARTICLE_EDIT: 'PARTICLE', SCULPT: 'SCULPT', SCULPT_CURVES: 'SCULPT_CURVES', WEIGHT_PAINT: 'PAINT_WEIGHT', VERTEX_PAINT: 'PAINT_VERTEX',
  TEXTURE_PAINT: 'PAINT_TEXTURE', PAINT_GREASE_PENCIL: 'PAINT_GREASE_PENCIL', SCULPT_GREASE_PENCIL: 'SCULPT_GREASE_PENCIL', WEIGHT_GREASE_PENCIL: 'WEIGHT_GREASE_PENCIL',
  VERTEX_GREASE_PENCIL: 'VERTEX_GREASE_PENCIL' };
export const contextMode = (type, mode) => (mode === 'EDIT' ? EDIT_MODES[type] : MODES[mode]) ?? 'OBJECT';

export function createContext(r, { area: type = 'VIEW_3D', uiType = type, region: regionType = 'WINDOW', space = null } = {}) {
  const { world, host } = r;
  const object = (ob) => r.pointer('Object', ob);
  const scene = r.pointer('Scene', world), view_layer = world.collections ? r.pointer('ViewLayer', world.collections.layer()) : rna('ViewLayer', { name: 'ViewLayer' });
  const space_data = space ? r.pointer(SPACES[type], space) : rna(SPACES[type] ?? 'Space');
  // A region given as its type, or as { type, width, height } where its size matters (the toolbar's layout).
  const { type: region_type = regionType, ...size } = typeof regionType === 'string' ? {} : regionType;
  const region_data = REGION_DATA[type] && region_type === 'WINDOW' ? space_data.region_3d ?? null : null;
  const area = rna('Area', { type, ui_type: uiType, show_menus: true, spaces: collection([space_data]), tag_redraw: () => host.update?.('Area', 'tag_redraw', space) });
  const region = rna('Region', { type: region_type, ...size, view2d: rna('View2D', { region_to_view: (x, y) => [x, y] }) });
  const screen = rna('Screen', { areas: collection([area]) });
  const window = rna('Window', { scene, view_layer, screen });
  // The active object while Main holds it in a mode, which the scene sync keeps on it.
  const activeIn = (mode) => { const ob = host.selection?.active; return ob?.metadata?.wbMode === mode ? ob : null; };
  const editObject = () => world.editMode?.object ?? activeIn('EDIT');
  // Bylonder's active object is the last selected, or the one in Edit Mode.
  const activeObject = () => editObject() ?? host.selection?.active ?? null;
  const selected = () => r.objects().filter((ob) => host.selection?.has(ob));
  const visible = () => r.objects().filter((ob) => shown(ob) && ob.isVisible !== false);
  const editable = (list) => list.filter((ob) => !ob.metadata?.wbLocked);
  const inMode = () => (editObject() ? [object(editObject())] : []);
  const data = {
    window, screen, area, region, space_data, region_data, scene, view_layer, window_manager: r.pointer('WindowManager', world),
    get engine() { return scene.render.engine; },
    workspace: r.pointer('WorkSpace', world),
    tool_settings: scene.tool_settings,
    preferences: rna('Preferences', { system: rna('PreferencesSystem', { ui_scale: 1 }), ...host.preferences }),
    blend_data: rna('BlendData', { scenes: collection([scene]), objects: scene.objects, get texts() { return r.texts(); }, get textures() { return r.textures(); } }),
    // The Text Editor's text (CTX_data_edit_text).
    get edit_text() { return space_data.text ?? null; },
    get mode() { const ob = object(activeObject()); return ob ? contextMode(ob.type, editObject() ? 'EDIT' : ob.mode) : 'OBJECT'; },
    get object() { return object(activeObject()); },
    get active_object() { return object(activeObject()); },
    get edit_object() { return object(editObject()); },
    get pose_object() { return object(activeIn('POSE')); },
    get selected_objects() { return selected().map(object); },
    get selected_editable_objects() { return editable(selected()).map(object); },
    get visible_objects() { return visible().map(object); },
    get selectable_objects() { return visible().filter((ob) => ob.isPickable !== false && !ob.metadata?.wbLocked).map(object); },
    get editable_objects() { return editable(visible()).map(object); },
    get objects_in_mode() { return inMode(); },
    get objects_in_mode_unique_data() { return inMode(); },
  };
  return rna('Context', data);
}
