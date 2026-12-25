// What a screen keeps of an area, by path: its space's settings through RNA (`mode`, `dopesheet.show_only_selected`,
// `region_3d.view_distance`: the space's own editable values and those of the structs it holds), the data-blocks it shows
// (`image`: their collection and name, as names outlive a file's reading), which of its regions show
// (`regions.UI.shown`), the view of each region Blender draws whole (`regions.WINDOW.view`), its sidebar's tab and a side
// region's width (`regions.UI.tab`, `regions.UI.width`) and its asset shelves' look (`regions.ASSET_SHELF.shelves`). A
// screen's areas are described by them (screens.json, file-workspaces.js), and an area several screens share has each
// one's own (screenSettings). A 3D View's matrices, which its place, rotation and distance give, are left out.
import { AttributeError, isinstance, py_TypeError, tuple } from '../../bl_py/org.transcrypt.__runtime__.js';
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { blendData, contextStruct, inPythonContext, pointerOf, structNames } from '../../python/bpy_rna.js';

const { exports: x, withArrays, withString, cString } = blenderModule;

/** fn(area) on the area of the context C, through whose screen RNA finds a space's regions (rna_area_from_space). */
export const withContextArea = (C, fn) => inPythonContext(C, () => fn(contextStruct().area));

const digits = (value) => (typeof value === 'number' && !Number.isInteger(value) ? Number(value.toPrecision(7)) : value);
const plain = (value) => (value === null || typeof value !== 'object' ? digits(value) : Array.from(value, digits));
const same = (a, b) => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((value, i) => value === b[i]) : a === b);

const VALUES = new Set(['BOOLEAN', 'INT', 'FLOAT', 'STRING', 'ENUM']);
// A space's show_region_*, which RNA has only for some regions and sets only where they have something to show.
const REGION_FLAG = /^show_region_/;
const kinds = new Map();
// A struct type's editable values, the data-blocks it can be given and the structs it points to, by name.
function properties(struct) {
  const type = pointerOf(struct)[0];
  if (!kinds.has(type)) {
    const all = [...struct.bl_rna.properties].map((prop) => ({ name: prop.identifier, type: prop.type, editable: !prop.is_readonly && prop.subtype !== 'MATRIX' && !REGION_FLAG.test(prop.identifier),
      collection: prop.type === 'POINTER' && collections().get(prop.fixed_type.identifier) }));
    kinds.set(type, {
      values: all.filter((prop) => VALUES.has(prop.type) && prop.editable),
      ids: all.filter(({ collection, editable }) => collection && editable),
      held: all.filter((prop) => prop.type === 'POINTER' && prop.name !== 'rna_type' && !prop.collection).map(({ name }) => name),
    });
  }
  return kinds.get(type);
}
// bpy.data's collections by the type they hold.
let collectionsByType = null;
const collections = () => (collectionsByType ??= new Map([...blendData().bl_rna.properties].filter((prop) => prop.type === 'COLLECTION').map((prop) => [prop.fixed_type.identifier, prop.identifier])));
// A struct the space holds, not a data-block or one of another owner (a running operator).
const isHeld = (space, struct) => !!struct && pointerOf(struct)[1] === pointerOf(space)[1] && !structNames(struct).some((name) => name === 'ID' || name === 'Space');
function structSettings(space, struct = space, path = '') {
  const { values, ids, held } = properties(struct), settings = {};
  for (const { name, type } of values) {
    const value = plain(struct[name]);
    // An enum whose items do not hold its value now reads as ''.
    if (type !== 'ENUM' || value !== '') settings[path + name] = value;
  }
  for (const { name, collection } of ids) settings[path + name] = struct[name] ? [collection, struct[name].name] : null;
  for (const name of held) if (isHeld(space, struct[name])) Object.assign(settings, structSettings(space, struct[name], `${path}${name}.`));
  return settings;
}

// The regions the page shows Blender's drawing of, which scrolls and zooms in Blender; it scrolls the others itself.
const DRAWN = ['WINDOW', 'PREVIEW', 'CHANNELS'], VIEW_LENGTH = 22;
const pointer = (region) => pointerOf(region)[2];
const RGN_FLAG_HIDDEN = 1, RGN_FLAG_HIDDEN_BY_USER = 1 << 7;
// A tool header also carries that the user hid it, as a new area's does, which show_region_tool_header reads and sets.
const hiddenFlag = (type) => (type === 'TOOL_HEADER' ? RGN_FLAG_HIDDEN | RGN_FLAG_HIDDEN_BY_USER : RGN_FLAG_HIDDEN);
const REGION_SETTINGS = {
  shown: {
    get: (_, region) => !(x.anim_region_flag(region) & RGN_FLAG_HIDDEN),
    set: (region, shown, type) => { const flag = x.anim_region_flag(region); x.anim_region_flag_set(region, shown ? flag & ~hiddenFlag(type) : flag | hiddenFlag(type)); },
  },
  view: {
    get: ({ type }, region) => (DRAWN.includes(type) ? withArrays([new Float32Array(VIEW_LENGTH)], ([p]) => (x.wm_region_view(region, p) ? plain(new Float32Array(x.memory.buffer, p >>> 0, VIEW_LENGTH)) : null)) : null),
    set: (region, view) => withArrays([Float32Array.from(view)], ([p]) => x.wm_region_view_set(pointer(contextStruct()), region, p)),
  },
  // A side region's width, 0 for its type's.
  width: { get: ({ alignment }, region) => (['LEFT', 'RIGHT'].includes(alignment) ? x.wm_region_sizex(region) : null), set: (region, width) => x.wm_region_sizex_set(region, width) },
  // Its asset shelves' preview sizes, names, rows and whether each hides the region, with its type's idname before them.
  shelves: {
    get: (_, region) => { const shelves = JSON.parse(cString(x.wm_region_shelves(region))); return shelves.length ? shelves : null; },
    set(region, shelves) { for (let i = 0; i < shelves.length; i += 5) withString(shelves[i], (p) => x.wm_region_shelf_set(region, p, ...shelves.slice(i + 1, i + 5))); },
  },
  tab: { get: ({ type }, region) => (type === 'UI' && cString(x.wm_region_category(region))) || null, set: (region, tab) => withString(tab, (p) => x.wm_region_category_set(region, p)) },
};

// What an area keeps beside its space: whether its header shows its menus or folds them into one (Area.show_menus), and
// what RNA does not have: where an Image Editor or a Movie Clip Editor shows its image, and the tab chosen in a Properties
// editor.
const offset = (area) => { const at = x.wm_area_offset(area); return at ? new Float32Array(x.memory.buffer, at >>> 0, 2) : null; };
const AREA_SETTINGS = {
  menus: { get: (area) => area.show_menus, set: (area, shown) => { area.show_menus = shown; } },
  offset: { get: (area) => plain(offset(pointer(area))), set: (area, value) => offset(pointer(area))?.set(value) },
  tab: { get: (area) => { const tab = x.wm_area_tab(pointer(area)); return tab < 0 ? null : tab; }, set: (area, tab) => x.wm_area_tab_set(pointer(area), tab) },
};

/** All of an area's settings: { path: value }, an array or a set of flags as a list. */
export function areaSettings(area) {
  const settings = structSettings(area.spaces.active);
  for (const region of area.regions) {
    for (const [name, { get }] of Object.entries(REGION_SETTINGS)) {
      const value = get(region, pointer(region));
      if (value !== null) settings[`regions.${region.type}.${name}`] = value;
    }
  }
  for (const [name, { get }] of Object.entries(AREA_SETTINGS)) {
    const value = get(area);
    if (value !== null) settings[name] = value;
  }
  // The tab shown, which `tab` gives where the context has it.
  if ('tab' in settings) delete settings.context;
  return settings;
}

// `over`'s settings after those of `base` it leaves, in the order they are set: two settings of one thing (an Image
// Editor's ui_mode and mode) end as `over` has it.
const settingsOver = (base, over) => ({ ...Object.fromEntries(Object.entries(base).filter(([path]) => !(path in over))), ...over });
/** The settings of `settings` that are not as in `base`. */
export const settingsBeside = (settings, base) => Object.fromEntries(Object.entries(settings).filter(([path, value]) => !same(value, base[path] ?? null)));

/**
 * Sets an area's settings that are not so yet, in its context; its next layout fits its views to its size. A value an
 * enum does not list now, or a setting that is read-only now, is left out, as Python's
 * `except (TypeError, AttributeError)` would. Returns those of a struct the space does not
 * have yet (a File Browser's before it read its folder, a 3D View's before it was laid out).
 */
export function setAreaSettings(area, settings) {
  // Its image brings the view it was last seen in (ED_space_image_set); the regions come last: the space's say which there are.
  const space = area.spaces.active, later = {}, order = ([path]) => (path.startsWith('regions.') ? 2 : ['zoom_percentage', 'offset'].includes(path) ? 1 : 0);
  for (const [path, value] of Object.entries(settings).sort((a, b) => order(a) - order(b))) {
    const names = path.split('.'), name = names.pop();
    if (names[0] === 'regions') {
      const region = [...area.regions].find(({ type }) => type === names[1]);
      if (region) REGION_SETTINGS[name].set(pointer(region), value, names[1]);
      continue;
    }
    if (path in AREA_SETTINGS) {
      AREA_SETTINGS[path].set(area, value);
      continue;
    }
    const owner = names.reduce((struct, key) => struct?.[key], space);
    if (!owner) later[path] = value;
    else set(owner, name, value);
  }
  return later;
}
function set(owner, name, value) {
  const collection = properties(owner).ids.find((id) => id.name === name)?.collection;
  const next = collection && value ? blendData()[collection].get(value[1]) : value;
  if (next === undefined || next === null && value || same(collection ? owner[name] : plain(owner[name]), next)) return;
  try {
    owner[name] = next;
  } catch (error) {
    if (!isinstance(error, tuple([py_TypeError, AttributeError]))) throw error;
  }
}

// Each screen's areas as they were when it last showed them ({ screen: { id: the settings beside those the screen gives
// }}), and what brings that up to date for each area shown now.
let kept = {};
const shown = new Map();
/** The areas' settings a project kept (its settings.areas), before any area shows, and those to keep with it. */
export const keepAreas = (areas) => { kept = structuredClone(areas ?? {}); };
export function keptAreas() {
  for (const keep of shown.values()) keep();
  return kept;
}

// The collections whose data-blocks a space is a user of (screen_foreach_id_space).
const USED = ['images', 'movieclips', 'masks', 'texts'];
/** The data-blocks every screen's areas show, by address. */
export const shownIds = () => [...new Set(Object.values(keptAreas()).flatMap((areas) => Object.values(areas)).flatMap((settings) => Object.values(settings))
  .filter((value) => Array.isArray(value) && USED.includes(value[0])).map(([collection, name]) => blendData()[collection].get(name)).filter(Boolean).map(pointer))];

/**
 * The settings of an area several screens share. Made for a new area, `inArea(fn)` running fn on it, it returns
 * place({ id, screen, space: settings }), which gives the area what it had when it last left the screen, at first the
 * settings the screen gives and a new area's others. Returns what setAreaSettings does, or null where the area stays on
 * its screen. place.end() before the area goes.
 */
export function screenSettings(inArea) {
  const isID = (value) => value === null || (Array.isArray(value) && typeof value[0] === 'string');
  const made = Object.fromEntries(Object.entries(inArea(areaSettings)).filter(([, value]) => !isID(value)));
  let at = null;
  const keep = () => { if (at) (kept[at.screen] ??= {})[at.id] = settingsBeside(inArea(areaSettings), at.given); };
  const place = ({ id, screen, space: settings = {} }) => {
    if (screen === undefined || screen === at?.screen) return null;
    keep();
    at = { id, screen, given: settingsOver(made, settings) };
    shown.set(id, keep);
    return inArea((area) => setAreaSettings(area, settingsOver(at.given, kept[screen]?.[id] ?? {})));
  };
  return Object.assign(place, { end: () => shown.delete(at?.id) });
}
