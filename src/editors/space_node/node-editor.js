// The Node Editor: Blender's area (blender-area.js) with its header, menus, toolbar and sidebar, on the module's
// SpaceNodeEditor, and in its main region the canvas of the tree shown (contexts.js): Bylonder's (blender-node-editor.js),
// Babylon's own editor, or the Logic Editor. Logic and particle trees are Bylonder's additions: their data is not Blender's,
// so their header is Blender's editor type menu and what they add.
import { h } from 'vue';
import { iconEl } from '../interface/icon.js';
import './node-editor.css';
import { installEditorTheme } from './editor-theme.js';
import { module, registered, registerNodeTree } from '../../python/bpy_interface.js';
import { mountBlenderArea } from '../screen/blender-area.js';
import { runWindow, tick, windowModal } from '../../windowmanager/wm-areas.js';
import { pointerOf } from '../../python/bpy_rna.js';
import { inArea, invokeOperator, kw } from '../../windowmanager/wm-operators.js';
import { keymapHandler } from '../../windowmanager/keyconfig.js';
import { blenderOnly } from '../../windowmanager/blender-only.js';
import { keyType } from '../../windowmanager/input/keymap.js';
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { RGN_TYPE_WINDOW, View2D } from '../animation/anim-area.js';
import { greyMissingNodes } from './node-add-menu.js';
import { buttonsOf, spaceStruct, uiScale } from './node-buttons.js';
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

export function mountNodeEditor({ world, host, header, contexts, backdrop, storageKey = 'bylonder:node-editor' }) {
  let type = stored(storageKey, 'shader');
  if (!treeTypes[type]) type = 'shader';
  host.classList.add('node-editor-host');
  const untheme = installEditorTheme(host);
  const stage = div('node-editor-stage'), empty = div('node-editor-empty');
  let shown = null, token = 0, lastKey = null, ctx = {}, current = null, mounted = null, main = null;
  const canvas = () => mounted?.editor ?? null;
  const frameAll = () => (mounted?.frameAll ? mounted.frameAll() : current?.onZoomToFitRequiredObservable?.notifyObservers());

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
    uiType: treeTypes[type].idname, header, pageMain: true,
    init: (blenderArea) => {
      const space = spaceStruct(blenderArea);
      space.tree_type = treeTypes[type].idname;
      space.show_backdrop = stored(storageKey + ':backdrop', '1') !== '0';
    },
    context: { menu: (name) => (name === 'NODE_MT_add' && canvas() ? () => canvas().run('wm.call_menu', { name }) : null) },
    adjust: (menu) => canvas() && greyMissingNodes(menu, canvas().tree),
    changed: () => (ctx.changed ?? contexts.edited)(),
    finished: () => ctx.follow?.(),
    runs: (run) => { if (canvas()?.tree.operate) toBlender(); run(); ctx.follow?.(); },
    drawn: (element) => {
      if (element !== main) (main = element).append(stage, empty);
      render();
      afterBlender();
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
  Object.defineProperty(area.context, 'nodeEditor', { get: canvas });

  // Blender's view of the main region (View2D) kept the canvas's, both ways, with its cursor (where its operators add
  // nodes) at the pointer and its nodes where the canvas draws them (which its view operators frame).
  let view = '';
  const v2d = () => new View2D(blenderModule.exports.anim_region_v2d(blenderModule.exports.anim_area_region(area.area.pointer, RGN_TYPE_WINDOW)) >>> 0);
  const rounded = ({ xmin, xmax, ymin, ymax }) => [xmin, xmax, ymin, ymax].map((v) => v.toFixed(1)).join();
  function toBlender() {
    const editor = canvas(), k = uiScale(), [x0, y0] = editor.toWorld([0, 0]), [x1, y1] = editor.toWorld([main.clientWidth, main.clientHeight]), region = v2d();
    region.cur = { xmin: x0 * k, xmax: x1 * k, ymin: -y1 * k, ymax: -y0 * k };
    view = rounded(region.cur);
    const [x, y] = editor.toWorld(editor.state.pointer);
    space.cursor_location = [x, -y];
    const place = (id, { x, y, width, height }) => blenderModule.exports.node_draw_bounds_set(pointerOf(space)[2], id, x * k, (x + width) * k, -(y + height) * k, -y * k);
    for (const { node, width, height } of editor.layouts()) place(node.id, { x: node.x, y: node.y, width, height });
    for (const frame of editor.frames()) place(pointerOf(frame.frame.rna)[2], frame);
  }
  function fromBlender(editor) {
    const { cur } = v2d(), k = uiScale();
    if (!view || rounded(cur) === view) return;
    view = rounded(cur);
    const zoom = (main.clientWidth * k) / (cur.xmax - cur.xmin);
    Object.assign(editor.state.view, { zoom, x: (-cur.xmin / k) * zoom, y: (cur.ymax / k) * zoom });
  }
  // What Blender's operators and buttons left, shown: its selection, view, tool and backdrop.
  let groups = '';
  function afterBlender() {
    const editor = canvas();
    if (editor?.tree.operate) {
      editor.pullSelection();
      fromBlender(editor);
      editor.state.tool = area.python(({ workspace }) => workspace.tools.from_space_node(kw({ create: false }))?.idname) ?? DEFAULT_TOOL;
      const path = editor.tree.groups.join('\n');
      if (path !== groups) { groups = path; editor.refresh(); frameAll(); }
    }
    syncBackdrop();
  }
  // Blender's view, cursor and event state where the canvas has them, before its operators run from an event, or from a
  // menu once the pointer left the canvas: an event leaves Blender's context without an area, so never in a button's run.
  function place() {
    if (!canvas()?.tree.operate) return;
    toBlender();
    const r = main.getBoundingClientRect(), [x, y] = canvas().state.pointer;
    runWindow((w) => w.event('pointermove', [r.left + x, r.top + y]), { area: area.context, acting: false });
  }
  // Runs Blender's keymaps, or one operator, on this editor; whether they took it.
  function run(fn) {
    place();
    return ran(fn);
  }
  function ran(fn) {
    if (!inArea(area.context, fn)) return false;
    tick();
    ctx.follow?.();
    area.refresh();
    return true;
  }

  const keys = keymapHandler(KEYMAPS);
  const wmEvent = (e, eventType, value) => ({ type: eventType, value, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, oskey: e.metaKey, native: e, clientX: e.clientX, clientY: e.clientY });
  const onKey = (e) => {
    if (e.target.closest('input,textarea,select')) return;
    // An operator running modally takes its keys from the page's window, as in every editor.
    if (windowModal() || e.repeat) return;
    // Babylon's editors have keys of their own.
    if (!canvas() && !['Home', 'n', 't'].includes(e.key)) return;
    if (canvas()?.modalKey(e.key)) canvas().refresh();
    else if (!canvas() && e.key === 'Home') frameAll();
    else if (!run(() => keys(wmEvent(e, keyType(e), 'PRESS')))) return;
    e.preventDefault();
    e.stopPropagation();
  };
  host.addEventListener('keydown', onKey);
  // The context menu, and node.group_enter_exit, which finds the node under the pointer in Blender's own drawing.
  const contextMenu = (e) => run(() => keys(wmEvent(e, 'rightmouse', 'PRESS')));
  const toolPress = (e, value) => {
    const { keymap } = area.python((context) => registered.NODE_PT_tools_active._tool_get_by_id(context, canvas().state.tool)[0]);
    return run(() => keymapHandler([...keymap])(wmEvent(e, 'leftmouse', value)));
  };
  const enter = (node) => {
    if (canvas()?.tree.operate && (!node || /Group$/.test(node.blender))) run(() => invokeOperator('node.group_edit', { exit: !node }));
  };

  let backdropOn = null;
  function syncBackdrop() {
    const { show_backdrop } = space;
    if (show_backdrop !== backdropOn) store(storageKey + ':backdrop', (backdropOn = show_backdrop) ? '1' : '0');
    if (backdrop) backdrop[type === 'compositor' && show_backdrop && ctx.graph ? 'show' : 'hide'](main);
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

  async function render(force = false) {
    if (!main) return;
    const tree = treeTypes[type];
    ctx = contexts[type]?.() || {};
    const both = !!(ctx.mount && tree.load && ctx.babylon !== false);
    babylonButton.hidden = !both;
    babylonButton.setAttribute('aria-pressed', String(babylonEditor));
    const inBabylon = both && babylonEditor && !blenderOnly();
    if (inBabylon) delete ctx.mount;
    const key = type + '|' + (ctx.key ?? ctx.graph?.uniqueId ?? '') + (inBabylon ? '|babylon' : '');
    // The same tree, changed (undone, or edited elsewhere): drawn again.
    if (!force && key === lastKey) return mounted?.refresh?.();
    lastKey = key;
    space.tree_type = tree.idname;
    // Blender's node tree, or none where Babylon holds the graph.
    if (!tree.own) space.node_tree = ctx.main ? ctx.graph : null;
    title.textContent = ctx.mount && !tree.own ? '' : ctx.title || tree.label;
    title.title = ctx.hint || '';
    actions.replaceChildren(...(ctx.actions || []));
    view = groups = '';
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
    if (ctx.mount) { mounted = ctx.mount(container, { area, title: ctx.title, contextMenu, enter, toolPress, leave: place, run: (idname, props, event) => ran(() => invokeOperator(idname, props, event)) }); return; }
    try {
      const Editor = await tree.load();
      if (mine !== token) return;
      await show(Editor, { ...tree.options(ctx.babylonGraph ?? ctx.graph, { scene: world.scene, mesh: ctx.mesh }), hostElement: container, backgroundColor: undefined });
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
    dispose() { token++; backdrop?.hide(); untheme(); mounted?.dispose?.(); area.dispose(); },
  };
  area.refresh();
  return api;
}
