// The Node Editor: Blender's area (blender-area.js) with its header, menus, toolbar and sidebar, on the module's
// SpaceNodeEditor, and in its main region the canvas of what it shows (contexts.js): Blender's tree as Blender draws it
// (blender-nodes.js), a graph of Babylon's in Bylonder's canvas (blender-node-editor.js) or Babylon's own editor, or the
// Logic Editor. Logic and particle trees are Bylonder's additions: their data is not Blender's, so their header is
// Blender's editor type menu and what they add.
import { h } from 'vue';
import { iconEl } from '../interface/icon.js';
import './node-editor.css';
import { installEditorTheme } from './editor-theme.js';
import { module, registered, registerNodeTree } from '../../python/bpy_interface.js';
import { mountBlenderArea } from '../screen/blender-area.js';
import { tick, windowModal } from '../../windowmanager/wm-areas.js';
import { defaultOperator, inArea, kw } from '../../windowmanager/wm-operators.js';
import { RGN_TYPE_ASSET_SHELF } from '../../windowmanager/wm-window.js';
import { nodeAssets } from '../../bmesh/bmesh-wasm.js';
import { keymapHandler } from '../../windowmanager/keyconfig.js';
import { blenderOnly } from '../../windowmanager/blender-only.js';
import { keyType } from '../../windowmanager/input/keymap.js';
import { addBabylonMenus, greyMissingNodes } from './node-add-menu.js';
import { mountBlenderNodes } from './blender-nodes.js';
import { buttonsOf, spaceStruct } from './node-drawing.js';
import { show } from '../../overrides/babylon/node-editor-alert.js';

const pick = (module, name) => module[name] || module.default?.[name] || module.default;
export const treeTypes = {
  shader: { label: 'Shader Editor', icon: 'node_material', idname: 'ShaderNodeTree', load: async () => pick(await import('@babylonjs/node-editor'), 'NodeEditor'), options: (graph) => ({ nodeMaterial: graph }) },
  geometry: { label: 'Geometry Node Editor', icon: 'geometry_nodes', idname: 'GeometryNodeTree', load: async () => pick(await import('@babylonjs/node-geometry-editor'), 'NodeGeometryEditor'), options: (graph, ctx) => ({ nodeGeometry: graph, hostScene: ctx.scene, hostMesh: ctx.mesh }) },
  compositor: { label: 'Compositor', icon: 'node_compositing', idname: 'CompositorNodeTree', load: async () => pick(await import('@babylonjs/node-render-graph-editor'), 'NodeRenderGraphEditor'), options: (graph, ctx) => ({ nodeRenderGraph: graph, hostScene: ctx.scene }) },
  particles: { label: 'Particle Node Editor', icon: 'particles', idname: 'BylonderParticleNodeTree', own: true, load: async () => pick(await import('@babylonjs/node-particle-editor'), 'NodeParticleEditor'), options: (graph, ctx) => ({ nodeParticleSet: graph, hostScene: ctx.scene }) },
  logic: { label: 'Logic Editor', icon: 'nodetree', idname: 'BylonderLogicNodeTree', own: true },
};
// Bylonder's own node trees are node tree types, as an add-on registers them, so Blender's editor type menu lists them.
for (const { idname, label, icon, own } of Object.values(treeTypes)) if (own) registerNodeTree(idname, label, icon.toUpperCase());


const overlapping = root => {
  const rects = [...root.querySelectorAll('[data-bl-category]')].map(n => n.getBoundingClientRect()).filter(r => r.width && r.height);
  return rects.some((a, i) => rects.slice(i + 1).some(b => {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 && w * h > 0.3 * Math.min(a.width * a.height, b.width * b.height);
  }));
};

const DEFAULT_TOOL = 'builtin.select_box', KEYMAPS = ['Node Generic', 'Node Editor', 'View2D', 'Frames', 'Screen', 'Window'];
const stored = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch { /* Storage blocked. */ } };
const div = (className) => Object.assign(document.createElement('div'), { className });
// A header's layout with its editor type menu alone.
const editorTypeOnly = (tree) => ({ ...tree, children: buttonsOf(tree).filter((b) => b.rna?.prop === 'ui_type') });

export function mountNodeEditor({ world, host, header, place, contexts, backdrop, storageKey = 'bylonder:node-editor' }) {
  let type = stored(storageKey, 'shader');
  if (!treeTypes[type]) type = 'shader';
  host.classList.add('node-editor-host');
  const untheme = installEditorTheme(host);
  const stage = div('node-editor-stage'), empty = div('node-editor-empty');
  let shown = null, token = 0, lastKey = null, ctx = {}, current = null, mounted = null, main = null, blenders = null;
  // The canvas of a graph of Babylon's; the tree shown is Blender's otherwise, or a message.
  const canvas = () => mounted?.editor ?? null;
  const frameAll = () => (canvas() ? canvas().viewAll() : current?.onZoomToFitRequiredObservable?.notifyObservers());

  // What the header has after Blender's: a tree's own buttons, and Babylon's own editor for the graph, in place of
  // Bylonder's (Blender's), where both edit it.
  const extras = Object.assign(document.createElement('span'), { className: 'node-editor-actions' });
  const title = Object.assign(document.createElement('span'), { className: 'node-editor-title' });
  const actions = Object.assign(document.createElement('span'), { className: 'node-editor-actions' });
  let babylonEditor = stored(storageKey + ':babylon', '0') === '1';
  const babylonButton = Object.assign(document.createElement('button'), { type: 'button', className: 'bl-icon-button bl-text-toggle', title: "Edit the graph in Babylon's node editor" });
  babylonButton.append(iconEl('BYLONDER'), 'Babylon Editor');
  babylonButton.onclick = () => {
    babylonEditor = !babylonEditor;
    store(storageKey + ':babylon', babylonEditor ? '1' : '0');
    shown = null;
    render(true);
  };
  extras.append(title, actions, babylonButton);
  // Blender's header and an empty editor have neither.
  for (const element of [extras, empty]) element.dataset.bylonder = '';

  const area = mountBlenderArea(host, {
    uiType: treeTypes[type].idname, header, place, pageMain: true,
    init: (blenderArea) => { spaceStruct(blenderArea).tree_type = treeTypes[type].idname; },
    context: { menu: (name) => (name === 'NODE_MT_add' && canvas() ? () => canvas().run('wm.call_menu', { name }) : null) },
    pageInput: () => !ctx.blender,
    adjust: (menu) => { if (canvas()) greyMissingNodes(menu, canvas().tree); },
    edited: () => ctx.follow?.(),
    finished: () => ctx.follow?.(),
    drawn: (element) => {
      if (element !== main) (main = element).append(stage, empty);
      render();
      if (canvas()) canvas().state.tool = area.python(({ workspace }) => workspace.tools.from_space_node(kw({ create: false }))?.idname) ?? DEFAULT_TOOL;
      syncBackdrop();
    },
    // A tree of Bylonder's own has none of Blender's menus: its data is not Blender's.
    headerTrees: (trees) => (treeTypes[type].own ? trees.slice(0, 1).map(editorTypeOnly) : trees),
    headerEnd: () => h('span', { class: 'node-editor-extras', ref: hold }),
  });
  function hold(element) { if (element && extras.parentElement !== element) element.append(extras); }
  const space = spaceStruct(area.area);
  // The tool starts as WM_toolsystem_default_tool's.
  area.python((context) => {
    if (!context.workspace.tools.from_space_node(kw({ create: false }))) module('bl_ui.space_toolsystem_common').activate_by_id(context, 'NODE_EDITOR', DEFAULT_TOOL);
  });
  Object.defineProperties(area.context, { nodeEditor: { get: canvas }, babylonBlocks: { get: () => ctx.babylon } });

  // A graph of Babylon's takes its input from the page: Blender's keymaps on this editor, whose operators on it are the
  // canvas's (node-editor-controller.js). Whether they took it.
  function ran(fn) {
    if (!inArea(area.context, fn)) return false;
    tick();
    area.refresh();
    return true;
  }
  const keys = keymapHandler(KEYMAPS);
  const wmEvent = (e, eventType, value) => ({ type: eventType, value, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, oskey: e.metaKey, native: e, clientX: e.clientX, clientY: e.clientY });
  const onKey = (e) => {
    if (ctx.blender || e.target.closest('input,textarea,select')) return;
    // An operator running modally takes its keys from the page's window, as in every editor.
    if (windowModal() || e.repeat) return;
    // Babylon's editors have keys of their own.
    if (!canvas() && !['Home', 'n', 't'].includes(e.key)) return;
    if (canvas()?.modalKey(e.key)) canvas().refresh();
    else if (!canvas() && e.key === 'Home') frameAll();
    else if (!ran(() => keys(wmEvent(e, keyType(e), 'PRESS')))) return;
    e.preventDefault();
    e.stopPropagation();
  };
  host.addEventListener('keydown', onKey);
  const contextMenu = (e) => ran(() => keys(wmEvent(e, 'rightmouse', 'PRESS')));

  function syncBackdrop() {
    if (backdrop) backdrop[type === 'compositor' && space.show_backdrop && ctx.backdrop ? 'show' : 'hide'](main);
  }

  const message = (text, buttons = []) => {
    empty.replaceChildren(Object.assign(document.createElement('p'), { textContent: text }), ...buttons.map(([label, act, icon]) => {
      const b = document.createElement('button');
      b.type = 'button';
      if (icon) b.append(iconEl(icon));
      b.append(label);
      b.onclick = act;
      return b;
    }));
    empty.hidden = false;
    stage.hidden = true;
  };

  // The tree type's own asset library, read in once its editor shows, and listed: the shelf's list is made anew.
  const listAssets = async (idname) => {
    if (!(await nodeAssets(idname))) return;
    const refresh = defaultOperator('asset.library_refresh', 'NODE_EDITOR');
    area.area.inContext(RGN_TYPE_ASSET_SHELF, () => refresh?.poll({}) && refresh.run({}));
    area.refresh();
  };
  // Blender's tree, on the canvas kept for it: Blender finds it and draws it.
  function showBlenders(tree) {
    if (!blenders || shown !== blenders) {
      token++;
      mounted?.dispose?.();
      mounted = lastKey = null;
      shown = blenders ??= mountBlenderNodes(stage.appendChild(div('node-editor-root')), area, { view: () => ctx.view?.() });
      stage.replaceChildren(blenders.host);
      empty.hidden = true;
      stage.hidden = false;
      area.redrawBars();
    }
    listAssets(tree.idname);
    if (ctx.babylon) addBabylonMenus({ kind: type, catalog: ctx.babylon.catalog });
    blenders.refresh();
  }
  async function render(force = false) {
    if (!main) return;
    const tree = treeTypes[type];
    ctx = contexts[type]?.() || {};
    babylonButton.hidden = !('babylonGraph' in ctx);
    babylonButton.setAttribute('aria-pressed', String(babylonEditor));
    const inBabylon = 'babylonGraph' in ctx && babylonEditor && !blenderOnly();
    if (space.tree_type !== tree.idname) space.tree_type = tree.idname;
    title.textContent = ctx.mount && !tree.own ? '' : ctx.title ?? (tree.own ? tree.label : '');
    title.title = ctx.hint || '';
    if (inBabylon) {
      ctx = { ...ctx, blender: false, mount: null, graph: ctx.babylonGraph };
    } else if (ctx.blender) {
      actions.replaceChildren();
      return showBlenders(tree);
    }
    const key = type + '|' + (ctx.key ?? ctx.graph?.uniqueId ?? '') + (inBabylon ? '|babylon' : '');
    // The same graph, changed (undone, or edited elsewhere): drawn again.
    if (!force && key === lastKey) return mounted?.refresh?.();
    lastKey = key;
    // Babylon holds the graph, so Blender's space has no tree.
    if (!tree.own) space.node_tree = null;
    actions.replaceChildren(...(ctx.actions || []));
    area.redrawBars();
    if (!ctx.graph) {
      shown = null;
      mounted?.dispose?.();
      mounted = null;
      stage.replaceChildren();
      return message(ctx.message || 'Nothing to edit here.', ctx.buttons || []);
    }
    if (shown?.graph === ctx.graph && shown.type === type && shown.mounted === !!ctx.mount) { empty.hidden = true; stage.hidden = false; return; }
    const mine = ++token;
    shown = { graph: ctx.graph, type, mounted: !!ctx.mount };
    empty.hidden = true;
    stage.hidden = false;
    const container = div('node-editor-root');
    mounted?.dispose?.();
    mounted = null;
    stage.replaceChildren(container);
    if (ctx.mount) { mounted = ctx.mount(container, { area, title: ctx.title, contextMenu }); return; }
    try {
      const Editor = await tree.load();
      if (mine !== token) return;
      await show(Editor, { ...tree.options(ctx.graph, { scene: world.scene, mesh: ctx.mesh }), hostElement: container, backgroundColor: undefined });
      current = Editor._CurrentState;
      const started = performance.now();
      let count = -1, stable = 0;
      const settle = () => {
        if (mine !== token) return;
        const now = container.querySelectorAll('[data-bl-category]').length;
        stable = now && now === count ? stable + 1 : 0;
        count = now;
        if (stable < 8 && performance.now() - started < 5000) return requestAnimationFrame(settle);
        if (overlapping(container)) current?.onReOrganizedRequiredObservable?.notifyObservers();
        setTimeout(frameAll, 80);
      };
      requestAnimationFrame(settle);
      ctx.onShow?.();
    } catch (error) {
      console.error(error);
      message('The ' + tree.label + ' could not load: ' + error.message);
    }
  }

  const api = {
    get type() { return type; },
    setType(id) {
      if (!treeTypes[id]) return;
      type = id;
      store(storageKey, id);
      shown = null;
      render(true);
    },
    refresh: () => host.clientWidth && render(),
    dispose() { token++; backdrop?.hide(); untheme(); mounted?.dispose?.(); blenders?.dispose(); area.dispose(); },
  };
  area.refresh();
  return api;
}
