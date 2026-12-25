// The node tree a Node Editor area shows, as Blender draws it (node_draw.cc, recorded by region-draw.cc), for the page to
// draw (BlenderNodes.vue): each node's shapes, labels, layouts and buttons from its block, the links, what is under them (frames,
// zones) and the path. Blender finds the tree from its context (snode_set_context), and its operators find the nodes and
// sockets where its last draw put them. The whole tree is drawn, at zoom 1, whatever part of it the region shows.
import { markRaw } from 'vue';
import { blenderMain, blenderModule } from '../../bmesh/bmesh-wasm.js';
import { contextStruct, pointerOf, pointerStruct, structFind, withoutUpdates } from '../../python/bpy_rna.js';
import { RGN_TYPE_WINDOW, View2D } from '../animation/anim-area.js';
import { areaStruct } from '../screen/editor-types.js';
import { BUT_LABEL, regionDraws } from '../interface/region-draw.js';

const { exports: x } = blenderModule;
export const spaceStruct = (area) => pointerStruct(structFind('SpaceNodeEditor'), 0, x.anim_area_space(area.pointer) >>> 0);
export const buttonsOf = (item) => (!item ? [] : item.kind === 'button' ? [item] : [...(item.children ?? []), ...(item.parts ?? []).map((part) => part.layout)].flatMap(buttonsOf));

// U.widget_unit, and what a view unit is of a node's own (UI_SCALE_FAC).
export const U = 20;
const uiScale = () => contextStruct().preferences.system.ui_scale;
const BUT_INACTIVE = 1 << 18;
// Space around the nodes in what is drawn (a new one's size is not known before), and the most pixels a region has (a short's).
const MARGIN = 2000, MOST = 32000;
const POINTS = ['rect', 'points', 'at', 'clip', 'textClip'];
// To a hundredth of a pixel: Blender's projection leaves less.
const round = (v) => Math.round(v * 100) / 100;

// What a button is, alike in the layouts of two draws.
const identity = ({ type, operator, rna, value, icon, tip }) => JSON.stringify([type, operator, rna?.owner, rna?.prop, rna?.index, type === 'ROW' ? value : null, rna || operator ? null : [icon, tip]]);
// The buttons kept take the addresses of the ones drawn now; one Blender no longer draws has none.
function adopt(kept, drawn) {
  const now = Map.groupBy(drawn, identity);
  for (const button of kept) button.id = now.get(identity(button))?.shift()?.id ?? 0;
}

//   area: the editor's area (wm-window.js Area, or an AnimArea); pointer(): the pointer in the region's pixels, y up, to
//   where a dragged link goes.
export function createNodeDrawing(area, { pointer = () => [0, 0] } = {}) {
  const { C } = blenderMain(), space = spaceStruct(area);
  const region = x.anim_area_region(area.pointer, RGN_TYPE_WINDOW) >>> 0, v2d = new View2D(x.anim_region_v2d(region) >>> 0);
  const rectangle = [...areaStruct(area.pointer).regions].find(({ type }) => type === 'WINDOW');
  const place = (left, bottom, width, height) => x.anim_region_layout(C, region, left, bottom, width, height);
  const shown = () => [space.node_tree, space.id, space.id_from].map((id) => (id ? pointerOf(id)[2] : 0)).join();
  const kept = new Map();
  let drawn = null, token = -1;

  // The view shown kept with the tree, which Blender's draw does (node_draw_space); record() draws out of it.
  const keepView = () => x.node_view_keep(pointerOf(space)[2], v2d.pointer);

  // Blender's draw of the whole tree: the region is as large as it, placed so that the pointer keeps its place in the view.
  function record() {
    const k = uiScale(), nodes = [...(space.edit_tree?.nodes ?? [])], at = nodes.map((node) => [...node.location_absolute].map((v) => v * k));
    const least = (axis) => Math.floor(Math.min(0, ...at.map((p) => p[axis])) / MARGIN - 1) * MARGIN, most = (axis) => Math.ceil(Math.max(0, ...at.map((p) => p[axis])) / MARGIN + 1) * MARGIN;
    const box = { xmin: least(0), xmax: most(0), ymin: least(1), ymax: most(1) }, size = [box.xmax - box.xmin, box.ymax - box.ymin];
    const zoom = Math.min(1, MOST / Math.max(...size)), old = [rectangle.x, rectangle.y, rectangle.width, rectangle.height], { cur } = v2d;
    const [px, py] = pointer(), [vx, vy] = v2d.toView(px, py), theme = contextStruct().preferences.themes[0].node_editor, levels = theme.grid_levels;
    place(old[0] + px - Math.round((vx - box.xmin) * zoom), old[1] + py - Math.round((vy - box.ymin) * zoom), Math.round(size[0] * zoom), Math.round(size[1] * zoom));
    v2d.cur = box;
    // The grid is the page's (BlenderNodes.vue): it follows the view.
    withoutUpdates(() => { theme.grid_levels = 0; });
    try {
      return { ...area.draw(RGN_TYPE_WINDOW), box, zoom, k, levels };
    } finally {
      withoutUpdates(() => { theme.grid_levels = levels; });
      place(...old);
      v2d.cur = cur;
      keepView();
      token = regionDraws();
    }
  }

  // Blender's drawing as the page's units: a node's at zoom 1, y down.
  function read() {
    const before = shown();
    let recording = record();
    // Another tree starts at its own view (ED_node_tree_start), which the region's own size gives.
    if (shown() !== before) {
      withoutUpdates(() => { space.node_tree = null; });
      area.draw(RGN_TYPE_WINDOW);
      recording = record();
    }
    const { box, zoom, k, levels, draw, buttons } = recording, scale = 1 / (zoom * k), top = (box.ymax - box.ymin) * zoom;
    const structs = new Map([...(space.edit_tree?.nodes ?? [])].map((node) => [node.name, node]));
    // Drawing commands moved to an origin in region pixels, whose y is up.
    const moved = (ops, [ox, oy]) => ops.map((op) => ({ ...op, ...Object.fromEntries(POINTS.filter((key) => op[key]).map((key) => [key, op[key].map((v, i) => round(v - (i % 2 ? oy : ox)))])) }));
    const origin = [-box.xmin * zoom, -box.ymin * zoom];
    const result = { nodes: [], links: [], dragged: [], under: [], path: null, back: draw.find(({ op }) => op === 'clear')?.color, scale, levels, tot: v2d.tot, k };
    const links = (ops) => moved(ops.filter(({ op }) => op === 'link'), origin);
    let ops = [], first = true;
    for (const op of draw) {
      if (op.op !== 'block') { if (op.op !== 'clear') ops.push(op); continue; }
      const node = structs.get(op.name.replace(/^node_/, '')), segment = ops;
      ops = [];
      if (op.name === 'draw_tree_path') { result.path = pathOf(segment, top); result.dragged = links(segment); continue; }
      if (!node || !op.name.startsWith('node_')) { if (segment.length) result.nodes.push(entry(op, segment, buttons, null, origin, [0, 0, 0, 0])); continue; }
      const [xmin, xmax, ymin, ymax] = new Float32Array(x.memory.buffer, x.node_draw_bounds(pointerOf(node)[2]) >>> 0, 4), corner = [(xmin - box.xmin) * zoom, (ymax - box.ymin) * zoom];
      let own = segment;
      if (first) {
        first = false;
        const start = startOf(segment, node.bl_idname === 'NodeFrame', corner);
        result.links = links(segment.slice(0, start));
        result.under = moved(segment.slice(0, start).filter((each) => each.op !== 'link'), origin);
        own = segment.slice(start);
      }
      result.nodes.push(entry(op, own, buttons, node, corner, [xmin / k, -ymax / k, (xmax - xmin) / k, (ymax - ymin) / k]));
    }
    for (const id of kept.keys()) if (!result.nodes.some((each) => each.id === id)) kept.delete(id);
    return (drawn = result);

    // What a block drew: its commands and layouts from the node's top left, its labels and buttons beside the layouts. Kept
    // while Blender draws it the same, so the page draws it again only when it changed.
    function entry({ name, buttons: [from, to] }, own, all, node, corner, [left, up, width, height]) {
      const id = node ? pointerOf(node)[2] : name;
      const trees = own.filter(({ op }) => op === 'layout').flatMap(({ layout }) => layout.map((root) => relative(root, left * k / U, up * k / U)));
      const inLayout = trees.flatMap(buttonsOf), beside = all.slice(from + inLayout.length, to).map(({ rect: [x0, y0, x1, y1], ...button }) => ({
        ...button, x: round((x0 - corner[0]) * scale), y: round((corner[1] - y1) * scale), w: round((x1 - x0) * scale), h: round((y1 - y0) * scale), inactive: !!(button.flag & BUT_INACTIVE) }));
      const shapes = moved(own.filter(({ op }) => op !== 'layout'), corner);
      const labels = beside.filter(({ type, text }) => type === BUT_LABEL && text), presses = beside.filter(({ type }) => type !== BUT_LABEL);
      const key = JSON.stringify([shapes, trees, labels, presses, width, height], (name, value) => (name === 'id' || name === 'index' ? undefined : value));
      let content = kept.get(id);
      if (content?.key === key) {
        adopt(content.buttons, inLayout);
        content.presses.forEach((press, i) => { press.index = presses[i].index; });
      } else {
        if (content) adopt(content.buttons, inLayout);
        content = markRaw({ key, shapes, trees, labels, presses, buttons: inLayout, scale, sockets: node ? sockets(node, shapes) : [], reads: inLayout.some(({ type }) => READ.test(type)) });
        kept.set(id, content);
      }
      return { id, x: left, y: up, width, height, content, idname: node?.bl_idname };
    }
  }
  // The block's buttons are the ones Blender drew last, whose addresses go when it draws another region.
  const live = () => { if (token !== regionDraws()) read(); };

  return {
    space, v2d, read, live, keepView,
    get drawn() { return drawn; },
    // fn(C) in the region with the buttons drawn alive.
    inContext: (fn) => { live(); return area.inContext(RGN_TYPE_WINDOW, fn); },
    // A button beside the layouts pressed (a node's collapse arrow, a panel's header), with the keys held.
    press(button, modifiers) {
      live();
      area.inContext(RGN_TYPE_WINDOW, (C) => x.region_button_press(C, button.index, -1, modifiers));
    },
    // The tree's annotations drawn in its view (the Annotate tools), at the current frame.
    annotations: () => [...(space.edit_tree?.annotation?.layers ?? [])].filter((layer) => !layer.annotation_hide).flatMap(({ active_frame, color, annotation_opacity: opacity, thickness }) => {
      const k = uiScale();
      return [...(active_frame?.strokes ?? [])].filter((stroke) => stroke.display_mode === '2DSPACE')
        .map(({ points }) => ({ color: [...color], opacity, thickness, points: [...points].map(({ co: [px, py] }) => [px / k, -py / k]) }));
    }),
  };
}

// The button types whose widget reads what it draws from Blender's button itself (a curve's points).
const READ = /^(CURVE|CURVEPROFILE|HISTOGRAM|WAVEFORM|VECTORSCOPE|SCROLL)$/;

// A layout's items placed from an origin in units.
function relative(item, ox, oy) {
  if (item.x !== undefined) Object.assign(item, { x: round((item.x - ox) * U) / U, y: round((item.y - oy) * U) / U });
  item.children?.forEach((child) => relative(child, ox, oy));
  return item;
}

// Where the first node's own commands start in what was drawn up to its block's: after the links, and after the frames' and
// zones' backgrounds.
function startOf(ops, frame, [left, top]) {
  const link = ops.findLastIndex(({ op }) => op === 'link');
  if (link >= 0) return link + 1;
  const start = ops.findIndex(({ op, rect }) => (frame ? op === 'text' : rect && Math.abs(rect[0] - left) < 6 && Math.abs(rect[3] - top) < 6));
  return start < 0 ? ops.length : start;
}

// The path to the tree (draw_tree_path): its buttons where Blender places them, `top` pixels below the region's top.
function pathOf(ops, height) {
  const path = ops.find(({ op }) => op === 'layout');
  return path && { top: height - path.rect[3], trees: path.layout.map((root) => ({ kind: 'placed', children: buttonsOf(root) })) };
}

// The sockets drawn (node_draw_sockets: the inputs, then the outputs), by side and identifier, where they are in the node. A
// reroute's one stands for both.
function sockets(node, shapes) {
  const places = shapes.filter(({ op }) => op === 'socket').map(({ rect: [x0, y0, x1, y1] }) => [(x0 + x1) / 2, -(y0 + y1) / 2]), reroute = node.bl_idname === 'NodeReroute';
  const list = [['in', node.inputs], ['out', node.outputs]].flatMap(([side, all]) => [...all].filter((socket) => socket.is_icon_visible).map((socket) => `${side}:${socket.identifier}`));
  return list.flatMap((key, i) => { const [x, y] = places[reroute ? 0 : i] ?? []; return x === undefined ? [] : [{ key, x, y }]; });
}
