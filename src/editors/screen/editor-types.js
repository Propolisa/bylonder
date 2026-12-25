// Blender's editor types (Area.ui_type) and what an area of each is made of, read from the module: its space type and
// sub-type, its regions with the edges they take, its toolbar and its keymaps.
import { blenderMain, blenderModule } from '../../bmesh/bmesh-wasm.js';
import { registered } from '../../python/bpy_interface.js';
import { enumItems, pointerStruct, structFind } from '../../python/bpy_rna.js';
import { withAdditions } from '../../windowmanager/blender-only.js';
import { areaClose, areaNew, SPACE_INFO } from '../../windowmanager/wm-window.js';

const { exports: x } = blenderModule;

export const areaStruct = (area) => pointerStruct(structFind('Area'), 0, area);

let types = null;
// [{ uiType, label, icon, spacetype, subtype }] in the editor type menu's order: an item's value holds both
// (rna_Area_ui_type_itemf).
export function editorTypes() {
  if (types) return types;
  const { C } = blenderMain(), area = areaNew(C, SPACE_INFO);
  types = withAdditions(() => enumItems(areaStruct(area), 'ui_type')).map(([uiType, label, , icon, value]) => ({ uiType, label, icon, spacetype: value >> 16, subtype: value & 0xffff }));
  areaClose(C, area);
  return types;
}
export const editorType = (uiType) => editorTypes().find((type) => type.uiType === uiType);

// U.widget_unit at 1x, which region types give their preferred widths for.
const WIDGET_UNIT = 20;

let regionTypes = null;
// An area's regions in its order: [{ type: its eRegion_Type, edge: 'left', 'right', 'top', 'bottom' or null for a main
// one, overlap: whether it lies over the main region, units: a left or right one's width now in widget units }].
export function areaRegions(area) {
  return [...areaStruct(area).regions].map((region) => {
    regionTypes ??= Object.fromEntries([...region.bl_rna.properties.get('type').enum_items].map((item) => [item.identifier, item.value]));
    const type = regionTypes[region.type], edge = region.alignment === 'NONE' ? null : region.alignment.toLowerCase();
    return { type, edge, overlap: !!x.wm_region_is_overlap(area, type), get units() { return ['left', 'right'].includes(edge) ? x.wm_region_prefsizex(area, type) / WIDGET_UNIT : undefined; } };
  });
}

// The toolbar's panel class of a space (IMAGE_PT_tools_active), or undefined for one without tools.
export const toolbarPanel = (space) => Object.entries(registered).find(([idname, type]) => idname.endsWith('_PT_tools_active') && type.bl_space_type === space)?.[1];

// Blender's keymaps by the editor they belong to, walked once for the editors made together; tools registered later are in the next walk.
let hierarchy = null;
function keymapHierarchy() {
  if (!hierarchy) {
    hierarchy = globalThis.__py_modules['bl_keymap_utils.keymap_hierarchy'].generate();
    setTimeout(() => { hierarchy = null; });
  }
  return hierarchy;
}
// The keymaps of a space's own (bl_keymap_utils.keymap_hierarchy), its generic ones first, as its regions add them.
export function spaceKeymaps(space) {
  const names = (entries) => entries.flatMap(([name, spaceType, , children]) => [...(spaceType === space ? [name] : []), ...names(children)]);
  const generic = (name) => (/ Generic$/.test(name) ? 0 : 1);
  return [...new Set(names(keymapHierarchy()))].filter((name) => !/ Tool: /.test(name)).sort((a, b) => generic(a) - generic(b));
}
// The space an area shows, in Blender's identifiers (TEXT_EDITOR), and its space data.
export const spaceName = (area) => areaStruct(area).type;
export const activeSpace = (area) => areaStruct(area).spaces.active;
