// Blender's editor types (Area.ui_type) and what an area of each is made of, read from the module: its space type and
// sub-type, its regions with the edges they take, its toolbar and its keymaps.
import { blenderMain } from '../../bmesh/bmesh-wasm.js';
import { registered } from '../../python/bpy_interface.js';
import { enumItems, pointerStruct, structFind } from '../../python/bpy_rna.js';
import { areaClose, areaNew, SPACE_INFO, RGN_TYPE_CHANNELS, RGN_TYPE_HEADER, RGN_TYPE_TOOLS, RGN_TYPE_TOOL_HEADER, RGN_TYPE_TOOL_PROPS, RGN_TYPE_UI } from '../../windowmanager/wm-window.js';

export const areaStruct = (area) => pointerStruct(structFind('Area'), 0, area);

let types = null;
// [{ uiType, label, icon, spacetype, subtype }] in the editor type menu's order: an item's value holds both
// (rna_Area_ui_type_itemf).
export function editorTypes() {
  if (types) return types;
  const { C } = blenderMain(), area = areaNew(C, SPACE_INFO);
  types = enumItems(areaStruct(area), 'ui_type').map(([uiType, label, , icon, value]) => ({ uiType, label, icon, spacetype: value >> 16, subtype: value & 0xffff }));
  areaClose(C, area, SPACE_INFO);
  return types;
}
export const editorType = (uiType) => editorTypes().find((type) => type.uiType === uiType);

// The regions a space draws over its main region (area.cc ED_region_is_overlap); the others share the area with it.
const OVERLAPS = { IMAGE_EDITOR: [RGN_TYPE_TOOLS, RGN_TYPE_UI, RGN_TYPE_TOOL_HEADER], NODE_EDITOR: [RGN_TYPE_TOOLS, RGN_TYPE_UI] };
// The region types' preferred widths (ARegionType.prefsizex) in widget units, which the module does not export.
const CHANNELS = 8, SIDEBAR = 14;
const UNITS = {
  FILE_BROWSER: { [RGN_TYPE_TOOLS]: 12, [RGN_TYPE_TOOL_PROPS]: 12 }, SPREADSHEET: { [RGN_TYPE_TOOLS]: 8 }, SEQUENCE_EDITOR: { [RGN_TYPE_UI]: 1.3 * SIDEBAR },
  DOPESHEET_EDITOR: { [RGN_TYPE_CHANNELS]: 10 }, NLA_EDITOR: { [RGN_TYPE_CHANNELS]: 10 }, GRAPH_EDITOR: { [RGN_TYPE_CHANNELS]: 10.55 },
};
const units = (space, type) => UNITS[space]?.[type] ?? (type === RGN_TYPE_CHANNELS ? CHANNELS : SIDEBAR);

let regionTypes = null;
// An area's regions in its order: [{ type: its eRegion_Type, edge: 'left', 'right', 'top', 'bottom' or null for a main
// one, overlap: whether it lies over the main region, units: a left or right one's width in widget units }].
export function areaRegions(area) {
  const { type: space, regions } = areaStruct(area);
  return [...regions].map((region) => {
    regionTypes ??= Object.fromEntries([...region.bl_rna.properties.get('type').enum_items].map((item) => [item.identifier, item.value]));
    const type = regionTypes[region.type], edge = region.alignment === 'NONE' ? null : region.alignment.toLowerCase();
    return { type, edge, overlap: !!OVERLAPS[space]?.includes(type), units: ['left', 'right'].includes(edge) ? units(space, type) : undefined };
  });
}

// The toolbar's panel class of a space (IMAGE_PT_tools_active), or undefined for one without tools.
export const toolbarPanel = (space) => Object.entries(registered).find(([idname, type]) => idname.endsWith('_PT_tools_active') && type.bl_space_type === space)?.[1];

// The keymaps of a space's own (bl_keymap_utils.keymap_hierarchy), its generic ones first, as its regions add them.
export function spaceKeymaps(space) {
  const names = (entries) => entries.flatMap(([name, spaceType, , children]) => [...(spaceType === space ? [name] : []), ...names(children)]);
  const generic = (name) => (/ Generic$/.test(name) ? 0 : 1);
  return [...new Set(names(globalThis.__py_modules['bl_keymap_utils.keymap_hierarchy'].generate()))].filter((name) => !/ Tool: /.test(name)).sort((a, b) => generic(a) - generic(b));
}
// The space an area shows, in Blender's identifiers (TEXT_EDITOR), and its space data.
export const spaceName = (area) => areaStruct(area).type;
export const activeSpace = (area) => areaStruct(area).spaces.active;
