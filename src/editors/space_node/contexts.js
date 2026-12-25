import { NodeMaterial } from '@babylonjs/core';
import { iconButton } from '../interface/icon.js';
import { modifierStack } from '../../modifiers/stack.js';
import { geometryGraph, isEvaluating, storeGeometryGraph } from '../../nodes/geometry-nodes.js';
import { mountLogicEditor } from './logic-editor.js';
import { buildMaterial } from '../../nodes/blender/shader-nodes.js';
import * as materialCatalog from './babylon/material-blocks.js';
import { idStruct } from '../../python/bpy_rna.js';

const debounce = (fn, ms = 400) => { let t; return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); }; };
const observed = new WeakSet();
const watchBuilds = (graph, fn) => { if (observed.has(graph)) return; observed.add(graph); graph.onBuildObservable.add(fn); };
const toggle = (label, checked, run) => {
  const b = document.createElement('label');
  b.className = 'bl-toggle';
  const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked });
  input.onchange = () => run(input.checked);
  b.append(input, label);
  return b;
};

// Bylonder's canvas (blender-node-editor.js) for a graph of Babylon's, loaded when first shown; `mounted`(editor) follows.
// It is mounted in the Node Editor's area (node-editor.js).
const graphEditor = (graph, changed, { mounted: ready = () => {} } = {}) => (host, { area, ...options }) => {
  let mounted = null, disposed = false;
  import('./blender-node-editor.js').then(({ mountBlenderNodeEditor }) => {
    if (disposed) return;
    mounted = mountBlenderNodeEditor(host, graph, { changed, menuUI: area.ui, selected: area.redrawBars, ...options });
    area.refresh();
    ready(mounted.editor);
  });
  return { get editor() { return mounted?.editor; }, refresh: () => mounted?.editor.refresh(), dispose: () => { disposed = true; mounted?.dispose(); } };
};

// What the Node Editor shows of a tree type: a graph of Babylon's ({ key, graph, title, mount }), a message where there is
// none, or `blender`: the tree Blender finds in its context (its active object's material, modifier or scene), as Blender
// draws it, with what follows an edit of it (`follow`).
export function createNodeContexts({ world, editor }) {
  const activeMesh = () => { const node = editor.selection.active; return node?.getTotalVertices ? node : null; };
  // The active object where its type has materials (a mesh, or Main's Curves, Text and the like).
  const activeWithMaterials = () => { const node = editor.selection.active; return node && (node.getTotalVertices || world.mainSync?.slots(node)) ? node : null; };
  const view = () => world.mainSync?.view();
  // A Babylon block added to a tree of Main's: the material is Babylon's graph from then on, where its nodes were.
  let adding = null;
  const takeGraph = (material, tree, type) => {
    material.editorData = { frames: [], locations: [...tree.nodes].flatMap((node) => {
      const block = material.getBlockByName(node.name), [x, y] = node.location_absolute;
      return block ? [{ blockId: block.uniqueId, x, y: -y, isCollapsed: node.hide }] : [];
    }) };
    adding = { material, type };
    ownGraph(material);
  };
  // A material whose graph is Babylon's is no longer drawn from Main's tree.
  const ownGraph = (material) => { material.blenderTree = undefined; world.materials.markGraphEdited(material); };
  // A material drawn from its nodes in Main, edited there. Main draws it with another material of Babylon's once its nodes
  // are more than a Principled BSDF.
  const mainMaterial = (ma) => {
    const sync = world.mainSync, tree = idStruct(ma).node_tree, graph = () => sync.useNodes(sync.materialFor(ma));
    return {
      blender: true, view, babylon: { catalog: materialCatalog, add: (type) => takeGraph(graph(), tree, type) },
      // Babylon's own editor edits the material's graph, Babylon's from then on.
      get babylonGraph() { return graph(); }, onShow: () => { const material = graph(); watchBuilds(material, debounce(() => ownGraph(material))); },
    };
  };
  const blenders = { blender: true, view };
  return {
    shader() {
      const object = activeWithMaterials(), material = object && world.materials.activeMaterial(object);
      if (!material) return blenders;
      const ma = world.mainSync?.materialOf(material);
      if (ma && world.mainSync.drawsNodes(material)) return mainMaterial(ma);
      if (!(material instanceof NodeMaterial)) return { key: 'flat:' + material.uniqueId, title: material.name, message: material.name + ' is a ' + world.materials.types[world.materials.type(material)]?.title + ' material.', buttons: [['Use Nodes', () => world.materials.convert(material, 'node'), 'node_material']] };
      const store = debounce(() => ownGraph(material));
      return {
        key: 'node:' + material.uniqueId, title: material.name, graph: material, babylonGraph: material,
        mount: graphEditor(material, (rebuild) => { if (rebuild) buildMaterial(material); store(); }, {
          mounted: (editor) => { if (adding?.material !== material) return; const { type } = adding; adding = null; editor.add(type); },
        }),
        onShow: () => watchBuilds(material, store),
      };
    },
    geometry() {
      const node = editor.selection.active, ob = node && world.mainSync.objectOf(node), mesh = activeMesh();
      const modifier = ob && idStruct(ob).modifiers.active?.type === 'NODES' ? null : mesh && modifierStack(mesh).find(m => m.type === 'NODES');
      if (!modifier) return blenders;
      const graph = geometryGraph(modifier);
      return {
        key: 'nodes:' + modifier.id + ':' + graph.uniqueId, title: mesh.name + ' › ' + modifier.name, graph,
        onShow: () => watchBuilds(graph, debounce(() => { if (isEvaluating()) return; storeGeometryGraph(modifier); world.modifiers.refresh(); world.modifiers.update(mesh, modifier.id, {}); }, 300)),
      };
    },
    // The scene's compositing node group, composited as edited, or a graph of Babylon's own (a project's saved before).
    compositor() {
      const c = world.compositor;
      if (!c.enabled || !c.graph || c.main) return { ...blenders, follow: () => c.follow(), backdrop: c.enabled };
      return {
        key: 'on:' + c.graph.uniqueId, title: 'Compositing', actions: [iconButton('x', 'Unlink the compositing node graph', () => c.remove())], graph: c.graph, babylonGraph: c.graph, backdrop: true,
        hint: 'The composite shows in the backdrop, and in a Rendered viewport whose Viewport Shading > Compositor is on.',
        mount: graphEditor(c.graph, (rebuild) => c.edit(rebuild)),
      };
    },
    particles() {
      const mesh = activeMesh(), entry = world.particles.active(mesh);
      if (!mesh) return { key: 'none', message: 'Select an emitter object to edit its particle nodes.' };
      if (!entry) return { key: 'add:' + mesh.uniqueId, title: mesh.name, message: mesh.name + ' has no particle systems.', buttons: [['New Particle System', () => world.particles.add(mesh), 'add']] };
      const graph = world.particles.graph(entry.id);
      if (!graph) return { key: 'wait:' + entry.id, title: entry.name, message: 'Building particle system…' };
      return { key: 'set:' + entry.id + ':' + graph.uniqueId, title: mesh.name + ' › ' + entry.name, graph, actions: [iconButton('restrict_view_off', 'Show in viewport', () => world.particles.update(mesh, entry.id, { enabled: !entry.enabled }), entry.enabled ? 'active' : '')] };
    },
    logic() {
      const logic = world.logic;
      if (!logic) return { key: 'none', message: 'Logic Editor is not available.' };
      let editor = null;
      const add = Object.assign(document.createElement('button'), { type: 'button', className: 'bl-pulldown', textContent: 'Add', onclick: () => editor?.addMenu() });
      return { key: 'logic', title: 'Logic', graph: logic, mount: host => (editor = mountLogicEditor(host, logic)), actions: [add, toggle('Run', logic.running, value => logic.setRunning(value))] };
    },
  };
}
