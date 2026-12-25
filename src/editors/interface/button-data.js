// What the buttons that draw data show and edit, which their trees leave out (ui-tree.js): a curve map's, a bevel
// profile's and a color ramp's points through RNA, a scope's samples and a list's scroll from Blender's Button itself.
// `buttonState(b, ui)` is plain data to draw, so a region drawn again the same is known to be the same (keepDrawn);
// the edits change Blender's data, for the button's functions to run after (block-view.js).
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { contextStruct, pointerOf, pointerStruct, structFind } from '../../python/bpy_rna.js';
import { registerMenu } from '../../python/bpy_interface.js';
import { menuTree } from './ui-tree.js';

const { exports: x } = blenderModule;
const floats = (address, count) => Array.from(new Float32Array(x.memory.buffer, address >>> 0, count));
const word = (address, i) => new Uint32Array(x.memory.buffer, address >>> 0, i + 1)[i];
const ints = (address, count) => Array.from(new Int32Array(x.memory.buffer, address >>> 0, count));

// A button's property on its struct: an RNA property by its identifier, a custom property (an ID property, which RNA
// names by its key) by its `["key"]` path.
export const rnaKey = (data, prop) => (data[prop] !== undefined ? prop : `["${prop}"]`);

// ---- Blender's Button (interface_intern.hh): `char *poin`, then its range, `float hardmin, hardmax, softmin, softmax`.
// Their place, found once in a button whose range is known.
const RANGE_MENU = 'UI_MT_bylonder_range', BUTTON_WORDS = 128;
registerMenu(RANGE_MENU, 'Range', (layout) => layout.prop(contextStruct().scene, 'frame_start'), { addition: false });
let rangeAt;
function findRange(ui) {
  const find = (node) => (node.type === 'NUM' ? node : (node.children ?? []).reduce((found, child) => found ?? find(child), null));
  const b = find(ui.inContext((C) => menuTree(C, RANGE_MENU)) ?? {});
  if (!b) return null;
  const range = [b.min, b.max, b.soft_min, b.soft_max].map(Math.fround), values = floats(b.id, BUTTON_WORDS);
  const at = values.findIndex((value, i) => range.every((limit, k) => values[i + k] === limit));
  return at > 0 ? at * 4 : null;
}
const rangeOffset = (ui) => (rangeAt ??= ui && findRange(ui));
const rangeOf = (b, ui) => rangeOffset(ui) && floats(b.id + rangeAt, 2);
const dataOf = (b, ui) => rangeOffset(ui) && word(b.id + rangeAt - 4, 0);

const struct = (type, address) => pointerStruct(structFind(type), 0, address);
const SAMPLES = 64;
const rect = ([xmin, xmax, ymin, ymax]) => ({ xmin, xmax, ymin, ymax });
const pointsOf = (points) => [...points].map((point) => ({ x: point.location[0], y: point.location[1], selected: !!point.select }));

// ---- CurveMapping (DNA_color_types.h): `int flag, cur, preset, changed_timestamp; rctf curr, clipr`.
const CUR = 4, CURR = 16;
const mapping = (address) => struct('CurveMapping', address);
const currentMap = (address) => mapping(address).curves[ints(address + CUR, 1)[0]];
function mapState(address) {
  const data = mapping(address), curve = currentMap(address), view = rect(floats(address + CURR, 4));
  const at = (i) => view.xmin + ((view.xmax - view.xmin) * i) / SAMPLES;
  const line = () => Array.from({ length: SAMPLES + 1 }, (_, i) => [at(i), data.evaluate(curve, at(i))]);
  let samples;
  // A curve Blender has not evaluated yet has no table.
  try { samples = line(); } catch { data.update(); samples = line(); }
  return { address, view, points: pointsOf(curve.points), line: samples };
}

// ---- CurveProfile (DNA_curveprofile_types.h).
const profile = (address) => struct('CurveProfile', address);
function profileState(address) {
  const data = profile(address);
  return { address, view: rect([0, 1, 0, 1]), points: pointsOf(data.points), line: Array.from({ length: SAMPLES + 1 }, (_, i) => [...data.evaluate(i / SAMPLES)]) };
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const clipOf = (data) => rect(data.use_clip ? [data.clip_min_x, data.clip_max_x, data.clip_min_y, data.clip_max_y] : [-Infinity, Infinity, -Infinity, Infinity]);
const CURVES = { CURVE: { data: mapping, points: (address) => currentMap(address).points }, CURVEPROFILE: { data: profile, points: (address) => profile(address).points } };
const curvePoints = (b, address) => CURVES[b.type].points(address);
export const curveEdits = {
  // The point at `index` selected: alone, or (extend) added to or taken from the selection.
  select: (b, address, index, extend) => [...curvePoints(b, address)].forEach((point, i) => { point.select = i === index ? !extend || !point.select : extend && point.select; }),
  add(b, address, [px, py]) {
    const points = curvePoints(b, address);
    for (const point of points) point.select = false;
    points[b.type === 'CURVE' ? 'new' : 'add'](px, py).select = true;
    CURVES[b.type].data(address).update();
  },
  // The selected points moved, sorted along the curve by its update.
  move(b, address, [dx, dy]) {
    const data = CURVES[b.type].data(address), { xmin, xmax, ymin, ymax } = b.type === 'CURVEPROFILE' ? rect([0, 1, 0, 1]) : clipOf(data);
    for (const point of curvePoints(b, address)) if (point.select) point.location = [clamp(point.location[0] + dx, xmin, xmax), clamp(point.location[1] + dy, ymin, ymax)];
    data.update();
  },
  // The shown part moved, within the clipping where that is on (ui_numedit_but_CURVE); a bevel profile's stays whole.
  pan(b, address, [dx, dy]) {
    if (b.type !== 'CURVE') return;
    const view = new Float32Array(x.memory.buffer, (address >>> 0) + CURR, 4), clip = clipOf(mapping(address));
    const [left, down] = [clamp(dx, view[1] - clip.xmax, view[0] - clip.xmin), clamp(dy, view[3] - clip.ymax, view[2] - clip.ymin)];
    view.set([view[0] - left, view[1] - left, view[2] - down, view[3] - down]);
  },
  // The selected points but the outer two removed, as X does; each read anew, as Blender moves them all at a removal.
  remove(b, address) {
    const points = curvePoints(b, address);
    for (let i = points.length - 2; i > 0; i--) if (points[i].select) points.remove(points[i]);
    CURVES[b.type].data(address).update();
  },
};

// ---- ColorBand (DNA_color_types.h): `short tot, cur; char...`, then its CBData elements, `float r, g, b, a, pos; int cur`.
const BAND_DATA = 8, STOP_SIZE = 24;
const ramp = (b) => { const data = pointerStruct(...b.rna.pointer)[b.rna.prop]; return { data, address: pointerOf(data)[2] }; };
const header = (address) => new Int16Array(x.memory.buffer, address >>> 0, 2);
function rampState(b) {
  const { data, address } = ramp(b);
  return { current: header(address)[1], stops: [...data.elements].map((stop) => ({ position: stop.position, color: [...stop.color] })),
    band: Array.from({ length: SAMPLES / 2 + 1 }, (_, i) => [...data.evaluate((2 * i) / SAMPLES)]) };
}
export const rampEdits = {
  select: (b, index) => { header(ramp(b).address)[1] = index; },
  add: (b, position) => { ramp(b).data.elements.new(position); },
  // The current stop moved, the stops then in order (BKE_colorband_update_sort).
  move(b, position) {
    const { data, address } = ramp(b), [total, current] = header(address);
    data.elements[current].position = clamp(position, 0, 1);
    const stop = (i) => new Uint8Array(x.memory.buffer, (address >>> 0) + BAND_DATA + i * STOP_SIZE, STOP_SIZE);
    const order = Array.from({ length: total }, (_, i) => i).sort((a, c) => data.elements[a].position - data.elements[c].position), copies = order.map((i) => stop(i).slice());
    copies.forEach((copy, i) => stop(i).set(copy));
    header(address)[1] = order.indexOf(current);
  },
};

// ---- Histogram and Scopes (DNA_color_types.h): `int channels, x_resolution; float data_luma[256], data_r[256], data_g[256],
// data_b[256], data_a[256]; float xmax, ymax; ...`; `int ok, sample_full, sample_lines, wavefrm_mode, vecscope_mode,
// wavefrm_height, vecscope_height, waveform_tot; ...`, whose Histogram the waveforms' and the vectorscope's points follow.
const BINS = 256, CHANNELS = ['luma', 'r', 'g', 'b', 'a'];
function histogramState(address) {
  const { mode, show_line: line } = struct('Histogram', address), shown = { LUMA: ['luma'], RGB: ['r', 'g', 'b'], R: ['r'], G: ['g'], B: ['b'], A: ['a'] }[mode] ?? ['r', 'g', 'b'];
  const ymax = floats(address + 8 + CHANNELS.length * BINS * 4 + 4, 1)[0] || 1;
  return { line, channels: shown.map((name) => ({ name, values: floats(address + 8 + CHANNELS.indexOf(name) * BINS * 4, BINS).map((v) => v * ymax) })) };
}
const SCOPE_POINTS = 8 + CHANNELS.length * BINS * 4 + 8 + 4 + 4 + 16;
const WAVEFORMS = { LUMA: ['luma'], PARADE: ['r', 'g', 'b'], RGB: ['r', 'g', 'b'] };
function scopePoints(address) {
  const total = ints(address, 8)[7], at = pointerOf(struct('Scopes', address).histogram)[2] + SCOPE_POINTS;
  return { total, clouds: (count) => Array.from({ length: count }, (_, i) => floats(word(at, i), total * 2)), vectors: () => floats(word(at, 3), total * 2) };
}
function waveformState(address) {
  const { total, clouds } = scopePoints(address), mode = struct('Scopes', address).waveform_mode, names = WAVEFORMS[mode] ?? ['luma', 'b', 'r'];
  return { parade: mode === 'PARADE', clouds: total ? clouds(names.length).map((points, i) => ({ name: names[i], points })) : [] };
}
const vectorscopeState = (address) => { const { total, vectors } = scopePoints(address); return { clouds: total ? [{ name: 'luma', points: vectors() }] : [] }; };

// ---- Colors and directions: a property's array.
const valueState = (b) => { const data = pointerStruct(...b.rna.pointer); return [...data[rnaKey(data, b.rna.prop)]]; };

const fromData = (read) => (b, ui) => { const address = dataOf(b, ui); return address ? read(address) : undefined; };
const STATES = {
  CURVE: fromData(mapState), CURVEPROFILE: fromData(profileState), HISTOGRAM: fromData(histogramState), WAVEFORM: fromData(waveformState), VECTORSCOPE: fromData(vectorscopeState),
  COLORBAND: rampState, COLOR: (b) => (b.rna ? valueState(b) : [0, 0, 0]), HSVCIRCLE: valueState, HSVCUBE: valueState, UNITVEC: valueState,
  SCROLL: (b, ui) => { const range = rangeOf(b, ui); return range && { value: b.value, min: range[0], max: range[1] }; },
};
export const buttonState = (b, ui) => STATES[b.type]?.(b, ui);
