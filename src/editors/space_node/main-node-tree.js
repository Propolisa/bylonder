// A node tree of Main's (a Geometry Nodes modifier's node group, the scene's compositing node group) as Blender's node
// editor sees it, read and edited through Blender's RNA (bpy_rna.js): its nodes are blocks, its links links, its frames
// frames, as createNodeTree gives a Babylon graph's. Blender holds the tree and evaluates it; every edit is Blender's own API (nodes.new, links.new,
// default_value), then `changed(rebuild)`.
import { blenderMain } from '../../bmesh/bmesh-wasm.js';
import { pointerOf } from '../../python/bpy_rna.js';
import { createNodeButtons, spaceStruct, uiScale } from './node-buttons.js';
import { declaration } from '../../nodes/blender/declarations.js';
import { AnimArea, RGN_TYPE_WINDOW } from '../animation/anim-area.js';

// Blender's node-editor y grows upward; the editor's downward.
const Y = -1;
const VALUES = new Set(['VALUE', 'INT', 'BOOLEAN', 'VECTOR', 'RGBA', 'MENU']);
const idOf = (struct) => pointerOf(struct)[2];
// The same data as a struct read before: an undo may have put other data at its address.
const same = (a, b) => !!a && pointerOf(a)[0] === pointerOf(b)[0] && pointerOf(a)[2] === pointerOf(b)[2];
const SPACE_NODE = 16;
const GROUPS = new Set(['GeometryNodeGroup', 'ShaderNodeGroup', 'CompositorNodeGroup']);

// A Node Editor area of the module's, where Blender's node operators and menus run, showing the tree.
function nodeArea() {
  const area = new AnimArea(blenderMain(), SPACE_NODE);
  area.layout(RGN_TYPE_WINDOW, 0, 0, 800, 600);
  return area;
}

// The tree shown is the area's edit tree (SpaceNode.edit_tree): the group its path entered (node.group_edit), else
// rootTree itself.
//   changed(rebuild): after each edit; area: the editor's own area (by default one of the tree's), its space showing the
//   tree; babylon: Babylon's blocks ({ catalog, add(type) }) where one can join; run(idname, props, event), report(error), refresh(), edits(): what the nodes' buttons do
//   (node-buttons.js); step(): an undo step for a selection.
export function createMainNodeTree(rootTree, { changed = () => {}, kind = 'geometry', area: own = null, babylon = null, run = () => {}, report = () => {}, refresh = () => {}, edits, step = () => {} } = {}) {
  const blocks = new Map(), points = new Map();
  const point = (socket, block, output) => {
    const id = idOf(socket);
    if (!same(points.get(id)?.socket, socket)) {
      points.set(id, {
        socket, ownerBlock: block, output, name: socket.identifier,
        get connectedPoint() { const link = !output && [...edited().links].find((l) => idOf(l.to_socket) === id); return link ? pointOf(link.from_socket, link.from_node, true) : null; },
        get endpoints() { return output ? [...edited().links].filter((l) => idOf(l.from_socket) === id).map((l) => pointOf(l.to_socket, l.to_node, false)) : []; },
        disconnectFrom(to) { removeLinks([{ from: this, to }]); },
      });
    }
    return points.get(id);
  };
  const blockOf = (node) => {
    const id = idOf(node);
    if (!same(blocks.get(id)?.rna, node)) {
      const block = { uniqueId: id, rna: node };
      Object.defineProperties(block, {
        inputs: { get: () => [...node.inputs].map((s) => point(s, block, false)) },
        outputs: { get: () => [...node.outputs].map((s) => point(s, block, true)) },
      });
      blocks.set(id, block);
    }
    return blocks.get(id);
  };
  const pointOf = (socket, node, output) => point(socket, blockOf(node), output);
  // Blender's links of the links drawn ({ from, to }).
  const linksOf = (list) => {
    const ends = new Set(list.map(({ from, to }) => `${idOf(from.socket)} ${idOf(to.socket)}`));
    return [...edited().links].filter((l) => ends.has(`${idOf(l.from_socket)} ${idOf(l.to_socket)}`));
  };
  const removeLinks = (list) => { for (const link of linksOf(list)) edited().links.remove(link); };
  let editor;
  const editorArea = () => {
    if (editor) return editor;
    const area = own ?? nodeArea(), space = spaceStruct(area);
    space.tree_type = rootTree.bl_idname;
    space.node_tree = rootTree;
    return (editor = { area, space });
  };
  const inEditor = (fn) => editorArea().area.inContext(RGN_TYPE_WINDOW, fn);
  const edited = () => (editor ? editor.space.edit_tree : null) ?? rootTree;
  const nodesOf = () => [...edited().nodes];
  const isFrame = (node) => node.bl_idname === 'NodeFrame';
  // Blender's node operator on the nodes and frames, selected as its selection; returns the nodes selected after it.
  const operate = (idname, list, props) => {
    const ids = new Set(list.map((b) => b.uniqueId ?? idOf(b.rna)));
    for (const n of nodesOf()) n.select = ids.has(idOf(n));
    // The operators that act on one node (node.group_edit) take the active one, the last selected.
    if (list.length) edited().nodes.active = list.at(-1).rna;
    inEditor(() => blenderMain().run(idname, props));
    changed(true);
    return nodesOf().filter((n) => n.select && !isFrame(n)).map(blockOf);
  };

  // A socket as the node draws it: Blender's type, shape and label, and its value while unlinked.
  const socket = (s, block, output) => {
    const p = point(s, block, output);
    const value = !output && !s.is_linked && !s.hide_value && VALUES.has(s.type) ? {
      socket: { type: s.type, subtype: prop(s)?.subtype, name: s.name, items: s.type === 'MENU' ? menuItems(s) : undefined, min: prop(s)?.soft_min, max: prop(s)?.soft_max, size: s.type === 'VECTOR' ? prop(s)?.array_length : undefined },
      get: () => (typeof s.default_value === 'object' ? [...s.default_value] : s.default_value),
      // A menu's item changes which sockets the node shows.
      set: (v) => { s.default_value = v; changed(s.type === 'MENU'); },
    } : null;
    return { point: p, id: s.identifier, type: s.type, shape: s.display_shape, label: s.label || s.name, linked: s.is_linked, value };
  };
  // The compositor's nodes leave out the inputs their menus do not use (Blender's socket usage, is_inactive), as the
  // compositor's Babylon graph draws them.
  const shown = (s) => s.enabled && !s.hide && !(kind === 'compositor' && s.is_inactive && !s.is_linked);
  const prop = (s) => s.bl_rna.properties.get('default_value');
  // A menu's items: RNA's when static, else the node's declaration (Blender's menu sockets list them per node).
  const menuItems = (s) => {
    const items = [...prop(s).enum_items].map((item) => item.identifier);
    return items.length ? items : declaration(kind, s.node.bl_idname)?.inputs.find((d) => d.identifier === s.identifier)?.items ?? [];
  };
  const nodeButtons = createNodeButtons({ inEditor, ntree: edited, edited: () => changed(true), refresh, run, report, edits });
  const label = (node) => node.label || (GROUPS.has(node.bl_idname) ? node.node_tree?.name : null) || node.bl_label || node.name;
  const at = (node) => { const [x, y] = node.location_absolute; return { x, y: Y * y }; };

  function node(block) {
    const n = block.rna, { x, y } = at(n);
    if (n.bl_idname === 'NodeReroute') return { id: block.uniqueId, block, reroute: true, x, y, inputs: [...n.inputs].map((s) => socket(s, block, false)), outputs: [...n.outputs].map((s) => socket(s, block, true)) };
    return {
      id: block.uniqueId, block, blender: n.bl_idname, label: label(n), tag: n.color_tag, x, y, width: n.width,
      hidden: n.hide, muted: n.mute,
      outputs: [...n.outputs].filter(shown).map((s) => socket(s, block, true)),
      inputs: [...n.inputs].filter(shown).map((s) => socket(s, block, false)),
      buttons: [], ramp: null, layout: nodeButtons.of(n),
    };
  }

  const tree = {
    get area() { return editorArea().area; },
    get space() { return editorArea().space; },
    // The groups entered from the tree (SpaceNode.treepath), by name.
    get groups() { return [...editorArea().space.path].slice(1).map(({ node_tree }) => node_tree.name); },
    operate,
    // The nodes selected and the active one, by uniqueId, as Blender's operators and its sidebar have them.
    selection: {
      get: () => ({ ids: nodesOf().filter((n) => n.select && !isFrame(n)).map(idOf), active: edited().nodes.active && idOf(edited().nodes.active) }),
      set(ids, active) {
        const nodes = edited().nodes;
        for (const n of nodes) if (n.select !== ids.has(idOf(n))) n.select = ids.has(idOf(n));
        if (active && (!nodes.active || idOf(nodes.active) !== active)) nodes.active = nodesOf().find((n) => idOf(n) === active) ?? nodes.active;
      },
      step,
    },
    kind, get graph() { return edited(); }, catalog: babylon?.catalog ?? { categories: {} }, blenderClasses: {},
    // Every node type Blender has: its code runs them all.
    runs: () => true,
    blocks: () => nodesOf().filter((n) => !isFrame(n)).map(blockOf),
    byId: (id) => tree.blocks().find((b) => b.uniqueId === id),
    node,
    links: () => [...edited().links].filter((l) => !l.is_hidden).map((l) => ({ from: pointOf(l.from_socket, l.from_node, true), to: pointOf(l.to_socket, l.to_node, false), muted: l.is_muted })),
    // node.links_mute: each link muted, or not when it was.
    muteLinks(list) {
      for (const link of linksOf(list)) link.is_muted = !link.is_muted;
      changed(true);
    },
    nodes: () => tree.blocks().map(node),
    // Frames with the nodes they hold, sized by the editor to them.
    frames: () => nodesOf().filter(isFrame).map((frame) => {
      const { x, y } = at(frame);
      return { rna: frame, name: frame.label || frame.name, x, y, width: frame.width, height: frame.height, blocks: nodesOf().filter((n) => n.parent && idOf(n.parent) === idOf(frame)).map(idOf) };
    }),
    // The tree's annotations drawn in its view (the Annotate tools), at the current frame.
    annotations: () => [...(edited().annotation?.layers ?? [])].filter((layer) => !layer.annotation_hide).flatMap(({ active_frame, color, annotation_opacity: opacity, thickness }) => {
      const scale = uiScale();
      return [...(active_frame?.strokes ?? [])].filter((stroke) => stroke.display_mode === '2DSPACE')
        .map(({ points }) => ({ color: [...color], opacity, thickness, points: [...points].map(({ co: [x, y] }) => [x / scale, (Y * y) / scale]) }));
    }),
    location: (block) => at(block.rna),
    setLocation(block, x, y) { block.rna.location_absolute = [x, Y * y]; },
    moved: () => changed(false),
    canLink: (from, to) => from.output && !to.output && from.ownerBlock !== to.ownerBlock,
    // node.link: Blender replaces the link a single input had, and a link to a Group Input's or Output's empty socket
    // adds the group input or output it stands for (handle_dynamic_sockets).
    link(from, to) {
      if (!tree.canLink(from, to) || !edited().links.new(from.socket, to.socket, true, true)) return false;
      changed(true);
      return true;
    },
    unlink(list) { removeLinks(list); changed(true); },
    // node.add_node: a node of the type, with the settings its Add menu entry gives.
    add(name, x, y, settings = {}) {
      if (Object.values(babylon?.catalog.categories ?? {}).flat().includes(name)) return babylon.add(name);
      const n = edited().nodes.new(name);
      n.location_absolute = [x, Y * y];
      for (const [key, value] of Object.entries(settings)) {
        const input = /^inputs\["(.+)"\]\.default_value$/.exec(key);
        if (input) n.inputs.get(input[1]).default_value = value; else n[key] = value;
      }
      changed(true);
      return blockOf(n);
    },
    // node.duplicate, moved by (dx, dy).
    duplicate(list, dx, dy) {
      const copies = operate('node.duplicate', list);
      for (const block of copies) { const { x, y } = at(block.rna); tree.setLocation(block, x + dx, y + dy); }
      return copies;
    },
    // node.add_reroute: a reroute at (x, y) on the links from an output, for each { from, to: [], x, y }.
    insertReroutes(list) {
      for (const { from, to, x, y } of list) {
        const reroute = edited().nodes.new('NodeReroute');
        reroute.location_absolute = [x, Y * y];
        removeLinks(to.map((input) => ({ from, to: input })));
        edited().links.new(from.socket, reroute.inputs[0]);
        for (const input of to) edited().links.new(reroute.outputs[0], input.socket);
      }
      changed(true);
    },
    // The collapse button: node.hide_toggle on its node.
    setHidden(block) { operate('node.hide_toggle', [block]); },
  };
  return tree;
}
