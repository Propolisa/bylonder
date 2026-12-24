// Blender's node editor behaviour over a node tree (node-tree.js): selection (node_select.cc), moving nodes
// (transform's node translate), links (node_relationships.cc: link drag, links_cut, add_reroute, link_make), and
// node_edit.cc's mute, hide, delete, join, duplicate and view operators. The view draws what `state` holds; pointer
// input comes in as press, move and release in view pixels, keys as Blender's operators by idname (run).
import { reactive, markRaw } from 'vue';
import { nodeLayout, linkPoints, crossing, HEADER, U } from './node-layout.js';
import { registerOperators, contextArea } from '../../windowmanager/wm-operators.js';
import { addSettings } from './node-add-settings.js';

// The Node Editor's operators Bylonder runs in place of Blender's, on the Node Editor that is the context area. Blender
// runs all others, on the tree Main holds.
const nodeEditor = () => contextArea()?.nodeEditor;
const override = (idname, reason, when) => [idname, { reason, when, poll: () => !!nodeEditor(), run: (props) => nodeEditor().run(idname, props) }];
const CANVAS = ['node.view_all', 'node.view_selected', 'node.select_box', 'node.select_lasso', 'node.select_circle', 'node.add_node', 'node.duplicate_move',
  'node.translate_attach', 'transform.translate', 'node.links_cut', 'node.links_mute', 'node.add_reroute', 'wm.search_single_menu'];
const GRAPH = ['node.select_all', 'node.mute_toggle', 'node.hide_toggle', 'node.hide_socket_toggle', 'node.delete', 'node.delete_reconnect', 'node.join', 'node.link_make'];
registerOperators(Object.fromEntries([
  ...CANVAS.map((idname) => override(idname, 'The page draws the nodes, so it picks, moves and links them')),
  override('node.join_named', "Blender's asks for the frame's name in a popup of its own; this names it Frame"),
  ...GRAPH.map((idname) => override(idname, "A graph of Babylon's is not Blender's to edit; Blender's own runs on its own trees", () => !nodeEditor()?.tree.operate)),
]), 'NODE_EDITOR');

const DRAG_THRESHOLD = 3;
const SOCKET_HIT = 10;
// Circle select's radius (WM_gesture_circle_invoke's default).
const CIRCLE_RADIUS = 25;
// What a press of each toolbar tool starts (space_toolsystem_toolbar.py _defs_node_select, _defs_node_edit).
const TOOL_GESTURES = { 'builtin.select_lasso': 'lasso', 'builtin.select_circle': 'circle', 'builtin.links_cut': 'cut', 'builtin.links_mute': 'mute', 'builtin.add_reroute': 'reroute' };
const inside = ([x, y], path) => path.reduce((within, [x1, y1], i) => {
  const [x0, y0] = path.at(i - 1);
  return (y0 > y) !== (y1 > y) && x < ((x1 - x0) * (y - y0)) / (y1 - y0) + x0 ? !within : within;
}, false);
// A frame's margin around its nodes and its label's height (node_draw.cc, frame_node_prepare_for_draw).
export const FRAME_MARGIN = U / 2, FRAME_LABEL = U;

export function createNodeEditorController(tree, { openAddMenu = () => {}, viewport = () => ({ width: 800, height: 600 }), selected = () => {}, toolPress = () => false } = {}) {
  const state = reactive({ version: 0, view: { x: 0, y: 0, zoom: 1 }, selected: new Set(), active: null, modal: null, pointer: [0, 0], tool: 'builtin.select_box' });
  let cache = { version: -1 }, press = null, nodes = null, gesture = null;
  const refresh = () => { nodes = null; state.version++; };
  // The nodes laid out again without reading them from the tree (a node's buttons measured).
  const relayout = () => { state.version++; };
  const layouts = () => {
    if (cache.version !== state.version) cache = { version: state.version, list: (nodes ??= tree.nodes()).map((n) => markRaw(nodeLayout(n))) };
    return cache.list;
  };
  const layoutOf = (block) => layouts().find((l) => l.node.block === block);
  const sockets = () => layouts().flatMap((l) => l.sockets);
  const toWorld = ([x, y]) => [(x - state.view.x) / state.view.zoom, (y - state.view.y) / state.view.zoom];

  // Frames drawn around their nodes, Blender's shrink-to-fit frames.
  const frames = () => tree.frames().map((frame) => {
    const inside = layouts().filter((l) => frame.blocks.includes(l.node.id));
    if (!inside.length) return { frame, x: frame.x, y: frame.y, width: frame.width, height: frame.height };
    const x0 = Math.min(...inside.map((l) => l.node.x)) - FRAME_MARGIN, y0 = Math.min(...inside.map((l) => l.node.y)) - FRAME_MARGIN - FRAME_LABEL;
    const x1 = Math.max(...inside.map((l) => l.node.x + l.width)) + FRAME_MARGIN, y1 = Math.max(...inside.map((l) => l.node.y + l.height)) + FRAME_MARGIN;
    Object.assign(frame, { x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
    return { frame, x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  });

  const links = () => {
    const at = new Map(sockets().map((s) => [s.socket.point, s]));
    return tree.links().map(({ from, to, muted }) => ({ from, to, muted, a: at.get(from), b: at.get(to) })).filter((l) => l.a && l.b);
  };

  // Hit tests, topmost first: sockets, then nodes, then frames.
  // The nearest socket within reach (node_find_indicated_socket): zoomed out, neighbors' reaches overlap.
  const socketAt = (p) => {
    const distance = (s) => Math.hypot(s.x - p[0], s.y - p[1]);
    const near = sockets().filter((s) => distance(s) <= SOCKET_HIT / Math.min(1, state.view.zoom));
    return near.reduce((best, s) => (!best || distance(s) < distance(best) ? s : best), null) ?? undefined;
  };
  const nodeAt = (p) => [...layouts()].reverse().find((l) => p[0] >= l.node.x - (l.node.reroute ? 6 : 0) && p[0] <= l.node.x + Math.max(l.width, 6)
    && p[1] >= l.node.y - (l.node.reroute ? 6 : 0) && p[1] <= l.node.y + Math.max(l.height, 6));
  const frameAt = (p) => frames().find((f) => p[0] >= f.x && p[0] <= f.x + f.width && p[1] >= f.y && p[1] <= f.y + f.height);

  const selectedBlocks = () => tree.blocks().filter((b) => state.selected.has(b.uniqueId));
  // The selection made Main's where Blender holds the tree, for its operators and the sidebar.
  const push = () => { tree.selection?.set(state.selected, state.active); selected(); };
  // Selecting is an undo step of its own, as node.select's, once its gesture ends.
  let stepped = '';
  const picked = () => (state.selected.size ? [state.active, ...state.selected].join() : '');
  const selectStep = () => {
    if (state.modal || picked() === stepped) return;
    stepped = picked();
    tree.selection?.step();
  };
  const select = (ids, { extend = false } = {}) => {
    if (!extend) state.selected.clear();
    ids.forEach((id) => state.selected.add(id));
    if (ids.length) state.active = ids.at(-1);
    push();
  };
  const deselect = (ids = [...state.selected]) => { ids.forEach((id) => state.selected.delete(id)); push(); };

  const editor = {
    state, tree, layouts, frames, links, toWorld, refresh, relayout,
    nodeAt: (at) => nodeAt(toWorld(at))?.node ?? null,

    // The selection as Main has it, after Blender's operators.
    pullSelection() {
      if (!tree.selection) return;
      const { ids, active } = tree.selection.get(), before = picked();
      if (ids.length !== state.selected.size || ids.some((id) => !state.selected.has(id))) state.selected = new Set(ids);
      state.active = active;
      if (picked() !== before) stepped = picked();
    },

    // node.select_all
    selectAll(action = 'SELECT') {
      const ids = tree.blocks().map((b) => b.uniqueId);
      if (action === 'TOGGLE') action = state.selected.size ? 'DESELECT' : 'SELECT';
      if (action === 'INVERT') select(ids.filter((id) => !state.selected.has(id)));
      else if (action === 'SELECT') select(ids);
      else deselect();
    },

    // node.mute_toggle, node.hide_toggle, node.hide_socket_toggle (each sets all selected from the active's state).
    toggle(kind) {
      const blocks = selectedBlocks();
      if (!blocks.length) return;
      const first = tree.node(blocks[0]);
      for (const block of blocks) {
        if (kind === 'mute') tree.setMuted(block, !first.muted);
        else if (kind === 'hide') tree.setHidden(block, !first.hidden);
        else tree.setSocketsHidden(block, !first.socketsHidden);
      }
      refresh();
    },

    // node.delete and node.delete_reconnect: the latter links what fed each removed node to what it fed.
    remove(reconnect = false) {
      const blocks = selectedBlocks();
      if (reconnect) {
        for (const block of blocks) {
          const input = block.inputs.find((i) => i.connectedPoint && !blocks.includes(i.connectedPoint.ownerBlock));
          for (const output of block.outputs) for (const to of [...output.endpoints]) if (input && !blocks.includes(to.ownerBlock)) { output.disconnectFrom(to); tree.link(input.connectedPoint, to); }
        }
      }
      tree.remove(blocks);
      state.active = null;
      state.selected.clear();
      refresh();
    },

    // node.join: a frame around the selected nodes.
    join() {
      const blocks = selectedBlocks();
      if (!blocks.length) return;
      tree.join(blocks);
      refresh();
    },

    // node.link_make: links the selected nodes' first free matching sockets, left to right.
    makeLinks(replace = false) {
      const list = layouts().filter((l) => state.selected.has(l.node.id) && !l.node.reroute).sort((a, b) => a.node.x - b.node.x);
      for (let i = 0; i + 1 < list.length; i++) {
        const out = list[i].node.outputs.find((o) => list[i + 1].node.inputs.some((s) => !s.linked && tree.canLink(o.point, s.point)));
        const to = out && list[i + 1].node.inputs.find((s) => !s.linked && tree.canLink(out.point, s.point));
        if (to) tree.link(out.point, to.point);
      }
      refresh();
    },

    // node.duplicate_move: copies with the links between them and from outside, then moves them.
    duplicate() {
      const blocks = selectedBlocks();
      if (!blocks.length) return;
      const copies = tree.duplicate(blocks, U, U);
      refresh();
      select(copies.map((b) => b.uniqueId));
      editor.startMove(state.pointer, false);
    },

    // node.add_node with use_transform: the node at the pointer, moving until confirmed.
    add(name, settings = {}) {
      const [x, y] = toWorld(state.pointer);
      const block = tree.add(name, x - 70, y - HEADER / 2, settings);
      if (!block) return null;
      refresh();
      select([block.uniqueId]);
      editor.startMove(state.pointer, false);
      return block;
    },

    // node.view_all and node.view_selected: the nodes fit the region, zoom at most 1 as Blender's clamps it.
    viewAll(onlySelected = false) {
      const list = layouts().filter((l) => !onlySelected || state.selected.has(l.node.id));
      if (!list.length) return;
      const x0 = Math.min(...list.map((l) => l.node.x)), y0 = Math.min(...list.map((l) => l.node.y));
      const x1 = Math.max(...list.map((l) => l.node.x + l.width)), y1 = Math.max(...list.map((l) => l.node.y + l.height));
      const { width, height } = viewport(), pad = U * 2;
      const zoom = Math.min(1, (width - 2 * pad) / Math.max(1, x1 - x0), (height - 2 * pad) / Math.max(1, y1 - y0));
      Object.assign(state.view, { zoom, x: width / 2 - ((x0 + x1) / 2) * zoom, y: height / 2 - ((y0 + y1) / 2) * zoom });
    },

    // view2d.zoom at the pointer, within Blender's node editor limits.
    zoom(factor, at = state.pointer) {
      const zoom = Math.min(2.31, Math.max(0.09, state.view.zoom * factor)), k = zoom / state.view.zoom;
      Object.assign(state.view, { zoom, x: at[0] - (at[0] - state.view.x) * k, y: at[1] - (at[1] - state.view.y) * k });
    },
    pan(dx, dy) { state.view.x += dx; state.view.y += dy; },

    // transform.translate (G, or dragging a node): the selected nodes follow the pointer; a click or Enter confirms,
    // Escape or right click restores them. A drag confirms on release.
    startMove(at, releaseConfirm) {
      const blocks = selectedBlocks();
      if (!blocks.length) return;
      state.modal = { type: 'move', start: at, releaseConfirm, origin: markRaw(blocks.map((b) => [b, { ...tree.location(b) }])) };
    },

    // Pointer input in view pixels, with the event's buttons and modifiers (Blender's keymap for these is the
    // Node Editor's mouse items and the View2D navigation).
    pointerDown(at, e) {
      state.pointer = at;
      const modal = state.modal;
      if (modal) {
        if (modal.type === 'move') return e.button === 2 ? cancelMove() : confirmMove();
        return;
      }
      const p = toWorld(at), started = e.button === 0 && (gesture ?? TOOL_GESTURES[state.tool]);
      if (e.button === 1) return (press = { kind: 'pan', at });
      if (e.button === 2) return (press = { kind: e.ctrlKey ? (e.altKey ? 'mute' : 'cut') : e.shiftKey ? 'reroute' : 'none', at, p });
      if (started) {
        gesture = null;
        if (started === 'circle') {
          state.modal = { type: 'circle', radius: CIRCLE_RADIUS, subtract: e.ctrlKey };
          if (!e.shiftKey && !e.ctrlKey) deselect();
          return selectCircle(p);
        }
        return (press = started === 'box' || started === 'lasso' ? { kind: started, at, extend: e.shiftKey, subtract: e.ctrlKey } : { kind: started, at, p });
      }
      if (e.button !== 0) return;
      // Blender's operator draws the annotation, from the press or the drag its tool's keymap has; the path shows until
      // it is done.
      if (tree.annotations && state.tool.startsWith('builtin.annotate')) {
        if (toolPress(e, 'PRESS')) state.modal = { type: 'annotate', path: [p] };
        else press = { kind: 'annotate', at, p, e };
        return;
      }
      const socket = socketAt(p), layout = !socket && nodeAt(p), frame = !socket && !layout && frameAt(p);
      if (socket) return (press = { kind: 'link', at, socket, ctrl: e.ctrlKey });
      if (layout || frame) {
        const ids = layout ? [layout.node.id] : frame.frame.blocks;
        const already = ids.every((id) => state.selected.has(id));
        if (e.shiftKey) {
          if (already && state.active === ids[0]) deselect(ids); else select(ids, { extend: true });
        } else if (!already) select(ids);
        else { state.active = ids.at(-1); push(); }
        selectStep();
        press = { kind: 'node', at, ids, passthrough: already && !e.shiftKey };
        return;
      }
      press = { kind: 'box', at, extend: e.shiftKey, subtract: e.ctrlKey };
    },

    pointerMove(at) {
      const previous = state.pointer;
      state.pointer = at;
      const modal = state.modal;
      if (modal?.type === 'move') {
        const dx = (at[0] - modal.start[0]) / state.view.zoom, dy = (at[1] - modal.start[1]) / state.view.zoom;
        for (const [block, origin] of modal.origin) tree.setLocation(block, origin.x + dx, origin.y + dy);
        return refresh();
      }
      if (modal?.type === 'link' || modal?.type === 'box') return void (modal.to = at);
      if (modal?.type === 'circle') return selectCircle(toWorld(at));
      if (modal?.path) return void modal.path.push(toWorld(at));
      if (!press) return;
      if (press.kind === 'pan') return editor.pan(at[0] - previous[0], at[1] - previous[1]);
      if (Math.hypot(at[0] - press.at[0], at[1] - press.at[1]) < DRAG_THRESHOLD) return;
      const started = press;
      press = null;
      if (started.kind === 'node') return editor.startMove(started.at, true), editor.pointerMove(at);
      if (started.kind === 'box') state.modal = { type: 'box', from: started.at, to: at, extend: started.extend, subtract: started.subtract };
      if (started.kind === 'lasso') state.modal = { type: 'lasso', path: [toWorld(started.at), toWorld(at)], extend: started.extend, subtract: started.subtract };
      if (['cut', 'reroute', 'mute'].includes(started.kind)) state.modal = { type: started.kind, path: [started.p, toWorld(at)] };
      if (started.kind === 'annotate') {
        state.pointer = started.at;
        if (toolPress(started.e, 'CLICK_DRAG')) state.modal = { type: 'annotate', path: [started.p, toWorld(at)] };
        state.pointer = at;
      }
      if (started.kind === 'link') startLink(started.socket, started.ctrl, at);
    },

    pointerUp(at, e) {
      const kind = release(at, e);
      selectStep();
      return kind;
    },

    // Keys a modal handler takes before the keymaps: Escape cancels, Enter confirms.
    modalKey(key) {
      if (gesture && key === 'Escape') return (gesture = null, true);
      const modal = state.modal;
      if (!modal) return false;
      if (key === 'Escape') { if (modal.type === 'move') cancelMove(); else state.modal = null; return true; }
      if (key === 'Enter' && modal.type === 'move') { confirmMove(); return true; }
      return modal.type === 'move';
    },

    // Blender's Node Editor keymap operators Bylonder runs, by idname, with the keymap item's properties.
    operators: {
      'node.select_all': ({ action }) => editor.selectAll(action),
      'node.mute_toggle': () => editor.toggle('mute'),
      'node.hide_toggle': () => editor.toggle('hide'),
      'node.hide_socket_toggle': () => editor.toggle('sockets'),
      'node.delete': () => editor.remove(false),
      'node.delete_reconnect': () => editor.remove(true),
      'node.join': () => editor.join(),
      'node.join_named': () => (tree.operate ? (tree.operate('node.join', selectedBlocks()), refresh()) : editor.join()),
      'node.link_make': ({ replace }) => editor.makeLinks(replace),
      'node.duplicate_move': () => editor.duplicate(),
      'node.view_all': () => editor.viewAll(),
      'node.view_selected': () => editor.viewAll(true),
      'node.translate_attach': () => editor.startMove(state.pointer, false),
      'transform.translate': () => editor.startMove(state.pointer, false),
      // A gesture asked for by a key or a menu: the next press starts it.
      ...Object.fromEntries(Object.entries({ select_box: 'box', select_lasso: 'lasso', select_circle: 'circle', links_cut: 'cut', links_mute: 'mute', add_reroute: 'reroute' })
        .map(([name, kind]) => [`node.${name}`, () => { gesture = kind; }])),
      'node.add_node': ({ type, settings }) => editor.add(type, addSettings(settings)),
      'wm.search_single_menu': () => editor.openAddSearch?.(),
      'wm.call_menu': ({ name }) => name === 'NODE_MT_add' && openAddMenu(state.pointer),
    },
    run(idname, props = {}) {
      const operator = editor.operators[idname];
      if (!operator || (idname === 'wm.call_menu' && props.name !== 'NODE_MT_add')) return false;
      operator(props);
      return true;
    },
  };

  function release(at, e) {
    state.pointer = at;
    const modal = state.modal, started = press;
    press = null;
    if (modal?.type === 'move' && modal.releaseConfirm) return confirmMove();
    if (modal?.type === 'link') return finishLink(at);
    if (modal?.type === 'box') return finishBox(modal);
    if (modal?.type === 'lasso') return finishLasso(modal);
    if (['circle', 'annotate'].includes(modal?.type)) return void (state.modal = null);
    if (modal?.type === 'cut') return finishCut(modal.path);
    if (modal?.type === 'mute') return finishMute(modal.path);
    if (modal?.type === 'reroute') return finishReroute(modal.path);
    // A click: on a selected node selects it alone (select_passthrough); on empty space deselects all.
    if (started?.kind === 'node' && started.passthrough && !e.shiftKey) select(started.ids);
    if (started?.kind === 'box' && !started.extend) { state.active = null; deselect(); }
    return started?.kind;
  }

  const confirmMove = () => { state.modal = null; stepped = picked(); tree.moved(); refresh(); };
  const cancelMove = () => {
    for (const [block, origin] of state.modal.origin) tree.setLocation(block, origin.x, origin.y);
    state.modal = null;
    refresh();
  };

  // Dragging from an output starts a link; from a linked input, picks the link up (detaching it) as Blender does.
  function startLink(start, ctrl, at) {
    const { point } = start.socket;
    if (start.side === 'in' && point.connectedPoint) {
      const from = point.connectedPoint;
      tree.unlink([{ from, to: point }]);
      refresh();
      const origin = sockets().find((s) => s.socket.point === from);
      state.modal = { type: 'link', from: markRaw(origin), to: at, side: 'out' };
    } else state.modal = { type: 'link', from: markRaw(start), to: at, side: start.side };
  }

  // Released on a socket within reach, the link goes to it (node_find_indicated_socket); over a node, to its first socket
  // of the other side it can link to, nearest the pointer.
  function finishLink(at) {
    const { from, side } = state.modal;
    state.modal = null;
    const p = toWorld(at), indicated = socketAt(p), socket = indicated?.side !== side ? indicated : undefined;
    const target = socket ? layouts().find((l) => l.sockets.includes(socket)) : nodeAt(p);
    if (target && target.node.block !== from.socket.point.ownerBlock) {
      const candidates = target.sockets.filter((s) => s.side !== side && (side === 'out' ? tree.canLink(from.socket.point, s.socket.point) : tree.canLink(s.socket.point, from.socket.point)));
      const best = candidates.includes(socket) ? socket : candidates.sort((a, b) => Math.abs(a.y - p[1]) - Math.abs(b.y - p[1]))[0];
      if (best) side === 'out' ? tree.link(from.socket.point, best.socket.point) : tree.link(best.socket.point, from.socket.point);
    }
    refresh();
  }

  function finishBox({ from, to, extend, subtract }) {
    state.modal = null;
    const [x0, y0] = toWorld([Math.min(from[0], to[0]), Math.min(from[1], to[1])]), [x1, y1] = toWorld([Math.max(from[0], to[0]), Math.max(from[1], to[1])]);
    const boxed = layouts().filter((l) => l.node.x < x1 && l.node.x + l.width > x0 && l.node.y < y1 && l.node.y + Math.max(l.height, 1) > y0).map((l) => l.node.id);
    choose(boxed, { extend, subtract });
  }
  function choose(ids, { extend, subtract }) {
    if (subtract) deselect(ids);
    else select(ids, { extend });
  }
  // node.select_lasso (do_lasso_select_node: the nodes whose middle is in it) and node.select_circle (the nodes it
  // touches), which selects as it moves.
  const middle = ({ node, width, height }) => [node.x + width / 2, node.y + height / 2];
  function finishLasso({ path, extend, subtract }) {
    state.modal = null;
    choose(layouts().filter((l) => inside(middle(l), path)).map((l) => l.node.id), { extend, subtract });
  }
  function selectCircle([x, y]) {
    const radius = state.modal.radius / state.view.zoom, off = (value, from, size) => Math.max(from - value, 0, value - from - size);
    choose(layouts().filter((l) => Math.hypot(off(x, l.node.x, l.width), off(y, l.node.y, l.height)) <= radius).map((l) => l.node.id), { extend: true, subtract: state.modal.subtract });
  }

  const segments = (path) => path.slice(1).map((p, i) => [path[i], p]);
  const crossings = (path) => links().flatMap((link) => {
    const curve = segments(linkPoints([link.a.x, link.a.y], [link.b.x, link.b.y]));
    const hit = segments(path).flatMap((s) => curve.map((c) => crossing(s, c))).find(Boolean);
    return hit ? [{ link, at: hit }] : [];
  });

  // node.links_cut: links the drawn path crosses are removed.
  function finishCut(path) {
    state.modal = null;
    const cut = crossings(path).map(({ link }) => link);
    if (cut.length) tree.unlink(cut);
    refresh();
  }

  // node.links_mute: the links crossed are muted or not, on Blender's trees.
  function finishMute(path) {
    state.modal = null;
    const crossed = crossings(path).map(({ link }) => link);
    if (crossed.length) tree.muteLinks?.(crossed);
    refresh();
  }

  // node.add_reroute: a reroute for each output whose links the path crosses, in the middle of where it does.
  function finishReroute(path) {
    state.modal = null;
    const outputs = [...Map.groupBy(crossings(path), ({ link }) => link.from)].map(([from, crossed]) => {
      const mean = (axis) => crossed.reduce((sum, { at }) => sum + at[axis], 0) / crossed.length;
      return { from, to: crossed.map(({ link }) => link.to), x: mean(0), y: mean(1) };
    });
    if (outputs.length) tree.insertReroutes(outputs);
    refresh();
  }

  return editor;
}
