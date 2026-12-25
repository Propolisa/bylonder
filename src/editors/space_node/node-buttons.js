// A node's buttons as its draw_buttons lays them out (ui_node_buttons), drawn in the node by block-view.js. Blender frees
// that layout once it is written, so what shows is kept here, and a press runs on the same buttons laid out in a panel of
// Bylonder's own, in the sidebar of a Node Editor area no one sees (Layout.template_node_inputs, and the node's properties).
import { blenderMain, blenderModule } from '../../bmesh/bmesh-wasm.js';
import { __class__, __get__, __getcm__ } from '../../bl_py/org.transcrypt.__runtime__.js';
import { contextStruct, pointerOf, pointerStruct, registerClass, structFind } from '../../python/bpy_rna.js';
import { kw } from '../../windowmanager/wm-operators.js';
import { AnimArea, RGN_TYPE_UI } from '../animation/anim-area.js';
import { blenderButton } from '../animation/keyframing-button.js';
import { categorySet, nodeButtonsTree, regionPanels } from '../interface/ui-tree.js';

const SPACE_NODE = 16, PANEL = 'NODE_PT_bylonder_buttons', CATEGORY = 'Node Buttons';
// The button types whose widget reads what it draws from Blender's button itself (a curve's points).
const READ = /^(CURVE|CURVEPROFILE|HISTOGRAM|WAVEFORM|VECTORSCOPE|SCROLL)$/;
export const buttonsOf = (item) => (!item ? [] : item.kind === 'button' ? [item] : [...(item.children ?? []), ...(item.parts ?? []).map((part) => part.layout)].flatMap(buttonsOf));
// What Blender's view of the nodes is of a node's own units (UI_SCALE_FAC).
export const uiScale = () => contextStruct().preferences.system.ui_scale;
export const spaceStruct = (area) => pointerStruct(structFind('SpaceNodeEditor'), 0, blenderModule.exports.anim_area_space(area.pointer) >>> 0);
const own = (button, node) => button.rna?.pointer[2] === pointerOf(node)[2];

// The node the panel shows, only while it is laid out for one: { node, buttons }.
let laidOut = null, panelArea = null;
function drawPanel(layout) {
  const { node, buttons } = laidOut;
  layout.context_pointer_set('node', node);
  // Its own properties, which draw_buttons_ex may leave out, then all else its draw_buttons draws.
  for (const [name, type] of new Map(buttons.filter((b) => own(b, node)).map((b) => [b.rna.prop, b.type]))) layout.prop(node, name, kw({ expand: type === 'ROW' }));
  layout.template_node_inputs(node);
}
function buttonsArea() {
  if (panelArea) return panelArea;
  registerClass(__class__(PANEL, [globalThis.__py_modules['_bpy.types'].Panel], {
    bl_idname: PANEL, bl_label: '', bl_space_type: 'NODE_EDITOR', bl_region_type: 'UI', bl_category: CATEGORY, bl_options: new Set(['HIDE_HEADER']),
    get poll() { return __getcm__(this, () => !!laidOut); },
    get draw() { return __get__(this, (self) => drawPanel(self.layout)); },
  }), { addition: false });
  panelArea = new AnimArea(blenderMain(), SPACE_NODE);
  panelArea.layout(RGN_TYPE_UI, 0, 0, 300, 600);
  return panelArea;
}

// What a button is, alike in both layouts.
const identity = ({ type, operator, rna, value, icon, tip }) => JSON.stringify([type, operator, rna?.owner, rna?.prop, rna?.index, type === 'ROW' ? value : null, rna || operator ? null : [icon, tip]]);

// The buttons of a tree's nodes: of(node) gives { tree, ui, drawing, height }, a layout tree, the region contract its buttons run
// through (block-view.js), drawing(), which NodeButtons.vue calls before each draw, and how tall it drew (which that sets),
// kept while Blender lays it out the same.
//   inEditor(fn(C)): fn in the editor's main region; ntree(): the node tree shown; edited(name), refresh(), run(idname,
//   props, event), report(error): what its buttons do; edits(): changes after each edit, for an open popover's redraw.
export function createNodeButtons({ inEditor, ntree, edited, refresh, run, report, edits = () => 0 }) {
  const kept = new Map();
  // The entry whose buttons' addresses are live, and the undo step they were laid out in: reading another frees the data.
  let live = null, step = 0;
  // Its buttons laid out again and their addresses given to the ones shown, unless they are live.
  function enliven(entry) {
    const { undoStep } = blenderMain();
    if (live === entry && step === undoStep) return;
    const area = buttonsArea(), space = spaceStruct(area);
    if (space.tree_type !== ntree().bl_idname) space.tree_type = ntree().bl_idname;
    space.node_tree = ntree();
    laidOut = { node: entry.node, buttons: buttonsOf(entry.tree) };
    try {
      const { panels } = area.inContext(RGN_TYPE_UI, (C) => {
        const region = regionPanels(C);
        if (region.category === CATEGORY) return region;
        categorySet(C, CATEGORY);
        return regionPanels(C);
      });
      const drawn = Map.groupBy(panels.flatMap(buttonsOf), identity);
      for (const button of laidOut.buttons) button.id = drawn.get(identity(button))?.shift()?.id ?? 0;
    } finally {
      laidOut = null;
    }
    live = entry;
    step = undoStep;
  }
  const contract = (entry) => {
    // In the panel's region, whose active button an operator of a template sets (image.new gives the node its image).
    const lively = (fn) => (enliven(entry), buttonsArea().inContext(RGN_TYPE_UI, fn));
    const done = () => { live = null; refresh(); };
    return {
      get edits() { return edits(); },
      inContext: lively,
      refresh: done,
      undoPush: (name) => { live = null; edited(name); },
      run: (idname, props, event) => { run(idname, props, event); live = null; },
      report,
      button: (b) => {
        const button = () => (enliven(entry), blenderButton(buttonsArea(), RGN_TYPE_UI, b, () => { live = null; edited(b.tip); refresh(); }));
        return { run: (idname, props) => button().run(idname, props), menu: (event) => button().menu(event) };
      },
    };
  };
  return {
    of(node) {
      const id = pointerOf(node)[2], tree = inEditor((C) => nodeButtonsTree(C, pointerOf(ntree())[2], id)), json = JSON.stringify(tree, (key, value) => (key === 'id' ? undefined : value));
      if (!buttonsOf(tree).length) { kept.delete(id); return null; }
      // A new root, as its values may have changed: its buttons stay the ones a press knows.
      if (kept.get(id)?.json === json) return Object.assign(kept.get(id), { node, tree: { ...kept.get(id).tree } });
      const entry = { json, tree, node, height: kept.get(id)?.height };
      entry.ui = contract(entry);
      entry.drawing = () => { if (buttonsOf(entry.tree).some(({ type }) => READ.test(type))) enliven(entry); };
      kept.set(id, entry);
      return entry;
    },
  };
}
