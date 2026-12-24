// Writes src/editors/screen/screens.json: the workspaces of Blender's startup file and application templates, each with
// its object mode and its screen's areas as main-api.cc's main_file_workspaces gives a .blend's: { rect: the area's
// vertices from the bottom left, ui_type, shading: a 3D View's where it is not Solid, space: the space's settings that
// make a type's areas differ, regions: whether it shows its header and a 3D View its toolbar, sidebar and tool settings,
// where not as usual ({ TOOLS: false }) }.
//   node scripts/blender-screens.mjs <Blender's sources>
// reads release/datafiles/startup.blend and scripts/startup/bl_app_templates_system/*/startup.blend there.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

const OUT = 'src/editors/screen/screens.json';
const ZSTD_MAGIC = 0xfd2fb528;
// A .blend's zstd frames, one after another, whose sizes the seek table at its end lists.
function unpacked(bytes) {
  if (bytes.readUInt32LE(0) !== ZSTD_MAGIC) return bytes;
  const count = bytes.readUInt32LE(bytes.length - 9), table = bytes.length - 9 - count * 8;
  let at = 0;
  return Buffer.concat(Array.from({ length: count }, (_, i) => {
    const size = bytes.readUInt32LE(table + i * 8);
    return zstdDecompressSync(bytes.subarray(at, (at += size)));
  }));
}

// A .blend's blocks as structs by address: read(struct, 'field') by the file's own DNA.
function openBlend(path) {
  const b = unpacked(readFileSync(path)), header = /^BLENDER(\d\d)-/.exec(b.toString('latin1', 0, 12));
  const text = (at) => b.toString('latin1', at, b.indexOf(0, at));
  const blocks = [], byAddress = new Map();
  for (let at = header ? Number(header[1]) : 12, code = ''; code !== 'ENDB';) {
    code = b.toString('latin1', at, at + 4).replace(/\0/g, '');
    const [type, address, length, size] = header ? [b.readUInt32LE(at + 4), b.readBigUInt64LE(at + 8), Number(b.readBigInt64LE(at + 16)), 32]
      : [b.readInt32LE(at + 16), b.readBigUInt64LE(at + 8), b.readInt32LE(at + 4), 24];
    const block = { code, type, at: at + size };
    blocks.push(block);
    if (address) byAddress.set(address, block);
    at += size + length;
  }
  const start = blocks.find(({ code }) => code === 'DNA1').at;
  let at = start + 4;
  const align = () => { at += (4 - ((at - start) % 4)) % 4; };
  const count = () => { at += 8; return b.readInt32LE(at - 4); };
  const short = () => { at += 2; return b.readInt16LE(at - 2); };
  const strings = () => { const all = Array.from({ length: count() }, () => { const s = text(at); at += s.length + 1; return s; }); align(); return all; };
  const names = strings(), types = strings();
  at += 4;
  const lengths = types.map(short);
  align();
  const structs = Array.from({ length: count() }, () => {
    const name = types[short()], fields = {};
    for (let i = short(), offset = 0; i > 0; i--) {
      const type = short(), field = names[short()], pointer = /^\(?\*/.test(field);
      const items = [...field.matchAll(/\[(\d+)\]/g)].reduce((n, [, size]) => n * size, 1);
      fields[field.replace(/^[(*]+|\[.*|\).*/g, '')] = { offset, type: types[type], pointer };
      offset += (pointer ? 8 : lengths[type]) * items;
    }
    return { name, fields };
  });
  const structOf = (name) => structs.find((s) => s.name === name);
  const open = (at, { name, fields }) => ({
    name, at,
    has: (field) => field in fields,
    // A field's value: a number, a struct in it, or the struct it points to (null for none).
    get(field, index = 0) {
      const { offset, type, pointer } = fields[field], place = at + offset;
      if (pointer) return target(b.readBigUInt64LE(place));
      switch (type) {
        case 'char': case 'int8_t': case 'uchar': case 'uint8_t': return b[place + index];
        case 'short': case 'int16_t': return b.readInt16LE(place + 2 * index);
        case 'int': case 'int32_t': return b.readInt32LE(place + 4 * index);
        case 'float': return b.readFloatLE(place + 4 * index);
        default: return open(place, structOf(type));
      }
    },
    text: (field) => text(at + fields[field].offset),
    list(field) {
      const items = [];
      for (let item = target(b.readBigUInt64LE(at + fields[field].offset)); item; item = item.get('next')) items.push(item);
      return items;
    },
  });
  const target = (address) => { const block = byAddress.get(address); return block ? open(block.at, structs[block.type]) : null; };
  return { ids: (code) => blocks.filter((block) => block.code === code).map((block) => open(block.at, structs[block.type])) };
}

const RGN_TYPE_HEADER = 1, RGN_TYPE_UI = 4, RGN_TYPE_TOOLS = 5, RGN_TYPE_TOOL_HEADER = 12, RGN_FLAG_HIDDEN = 1;
const regionHidden = (area, type) => area.list('regionbase').some((region) => region.get('regiontype') === type && region.get('flag') & RGN_FLAG_HIDDEN);
// The regions an area shows or hides unlike most of its type.
function regions(area) {
  const view = area.get('spacetype') === 1;
  const unusual = { ...(regionHidden(area, RGN_TYPE_HEADER) && { HEADER: false }), ...(view && regionHidden(area, RGN_TYPE_TOOLS) && { TOOLS: false }),
    ...(view && !regionHidden(area, RGN_TYPE_UI) && { UI: true }), ...(view && regionHidden(area, RGN_TYPE_TOOL_HEADER) && { TOOL_HEADER: false }) };
  return Object.keys(unusual).length ? { regions: unusual } : {};
}

// eSpace_Type to Area.ui_type and the settings (by RNA name) kept of its space.
const VIEW_CAMERA = 2, SHADING = { 2: 'WIREFRAME', 4: 'MATERIAL', 5: 'RENDERED' };
const DOPESHEET_MODES = { 0: 'ACTION', 1: 'SHAPEKEY', 2: 'GPENCIL', 4: 'MASK', 5: 'CACHEFILE' };
const settings = (values) => (Object.values(values).some(Boolean) ? { space: Object.fromEntries(Object.entries(values).filter(([, value]) => value)) } : {});
const SPACES = {
  1: (space, area) => {
    const shading = space.get('shading'), type = SHADING[shading.get('type')], view = area.list('regionbase').map((region) => region.get('regiondata')).find((data) => data?.name === 'RegionView3D');
    return { ui_type: 'VIEW_3D', ...(type && { shading: { type, studiolight_background_alpha: shading.get('studiolight_background') } }),
      ...settings({ view_perspective: view?.get('persp') === VIEW_CAMERA && 'CAMERA' }) };
  },
  2: (space) => ({ ui_type: space.get('mode') ? 'DRIVERS' : 'FCURVES' }),
  3: (space) => ({ ui_type: 'OUTLINER', ...settings({ display_mode: space.get('outlinevis') === 7 && 'DATA_API' }) }),
  4: () => ({ ui_type: 'PROPERTIES' }),
  5: (space, area) => ({ ui_type: space.get('browse_mode') ? 'ASSETS' : 'FILES', ...(regionHidden(area, RGN_TYPE_TOOLS) && { space: { show_region_toolbar: false } }) }),
  6: (space) => ({ ui_type: space.get('mode') === 3 ? 'UV' : 'IMAGE_EDITOR', space: { mode: ['VIEW', 'PAINT', 'MASK', 'UV'][space.get('mode')] } }),
  7: () => ({ ui_type: 'INFO' }),
  8: (space) => ({ ui_type: 'SEQUENCE_EDITOR', space: { view_type: { 1: 'SEQUENCER', 2: 'PREVIEW', 3: 'SEQUENCER_PREVIEW' }[space.get('view')] } }),
  9: () => ({ ui_type: 'TEXT_EDITOR' }),
  12: (space) => (space.get('mode') === 6 ? { ui_type: 'TIMELINE' } : { ui_type: 'DOPESHEET', ...settings({ mode: DOPESHEET_MODES[space.get('mode')] }) }),
  13: () => ({ ui_type: 'NLA_EDITOR' }),
  16: (space) => ({ ui_type: space.text('tree_idname') }),
  18: () => ({ ui_type: 'CONSOLE' }),
  19: () => ({ ui_type: 'PREFERENCES' }),
  20: (space) => ({ ui_type: 'CLIP_EDITOR', space: { view: ['CLIP', 'GRAPH', 'DOPESHEET'][space.get('view')], mode: { 0: 'TRACKING', 3: 'MASK' }[space.get('mode')] } }),
  23: () => ({ ui_type: 'SPREADSHEET' }),
};
const MODES = { 0: 'OBJECT', 1: 'EDIT', 2: 'SCULPT', 4: 'VERTEX_PAINT', 8: 'WEIGHT_PAINT', 16: 'TEXTURE_PAINT', 64: 'POSE', 256: 'PAINT_GREASE_PENCIL' };

const vertex = (area, name) => { const point = area.get(name).get('vec'); return [point.get('x'), point.get('y')]; };
function workspaces(path) {
  const order = (workspace) => (workspace.has('order') ? workspace.get('order') : 0);
  return openBlend(path).ids('WS').sort((a, b) => order(a) - order(b)).map((workspace) => ({
    name: workspace.get('id').text('name').slice(2),
    object_mode: MODES[workspace.get('object_mode')],
    areas: workspace.list('layouts')[0].get('screen').list('areabase').map((area) => ({
      rect: [...vertex(area, 'v1'), ...vertex(area, 'v3')], ...SPACES[area.get('spacetype')](area.list('spacedata')[0], area), ...regions(area),
    })),
  }));
}

const [sources] = process.argv.slice(2);
if (!sources) throw Error("Give the folder of Blender's sources");
const templates = join(sources, 'scripts/startup/bl_app_templates_system');
const files = [['General', join(sources, 'release/datafiles/startup.blend')], ...readdirSync(templates).sort().map((name) => [name, join(templates, name, 'startup.blend')])];
const line = (value) => JSON.stringify(value);
const screens = files.filter(([, path]) => existsSync(path)).map(([template, path]) => `  ${line(template)}: [\n${workspaces(path).map(({ areas, ...workspace }) =>
  `    {${line(workspace).slice(1, -1)},"areas":[\n${areas.map((area) => `      ${line(area)}`).join(',\n')}\n    ]}`).join(',\n')}\n  ]`);
writeFileSync(OUT, `{\n${screens.join(',\n')}\n}\n`);
