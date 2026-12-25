// The HUD region's Adjust Last Operation panel (ED_area_type_hud): Blender's own for its operators, and one like it for
// the page's (Add Mesh's recipes), whose properties the layout renderer draws as uiTemplateOperatorRedoProperties does
// (property split, no decorators, hidden properties left out), re-running the operator when one changes.
import { createApp, h, reactive, markRaw } from 'vue';
import { RegionView, panelState } from './layout-view.js';
import { UILayout } from './layout.js';
import { PanelsView } from './block-view.js';
import { regionPanels } from './ui-tree.js';
import { rna, operatorStruct } from '../../makesrna/rna.js';
import rnaOperators from '../../makesrna/rna-operators.json' with { type: 'json' };
import './layout-view.css';
import './components/tailwind.css';

// An operator's properties the panel shows, in RNA's order.
export const redoProperties = (idname) => Object.entries(rnaOperators[idname]?.properties ?? {}).filter(([, p]) => !p.hidden).map(([name]) => name);

// Blender's region in `ui`'s context. Its buttons run the operator again (undo-api.cc), which makes the undo step.
export const redoPanel = (ui) => h(PanelsView, { panels: ui.inContext((C) => regionPanels(C)).panels, ui: Object.create(ui, { undoPush: { value: () => {} } }) });
// Its place: the bottom left corner the overlapping toolbar and asset shelf leave.
const extent = (element, size) => (element && !element.hidden ? element[size] : 0);
export const redoPlace = ({ toolbar, shelf } = {}) => ({
  left: `calc(${extent(toolbar, 'offsetWidth')}px + var(--bl-row) * .25)`, bottom: `calc(${extent(shelf, 'offsetHeight')}px + var(--bl-row) * .25)`,
});

// place(host): puts it in the 3D View its operator ran in.
export function createHud(host, place) {
  const state = reactive({ revision: 0, open: {}, panel: null });
  const panels = panelState(state);
  let operator = null;
  const ui = markRaw({
    get revision() { return state.revision; },
    // A finished edit re-runs the operator, as ED_undo_operator_repeat does.
    undoPush: () => { operator.apply({ ...operator.values }); draw(); },
    report: (error) => console.warn(error.message),
    isOpen: (id) => panels.isOpen(id, true),
    toggle: (id, event) => { panels.toggle(id, event, true); draw(); },
    ids: () => [],
  });
  const draw = () => {
    const { struct, names, values, title } = operator;
    const data = {};
    for (const name of names) Object.defineProperty(data, name, { enumerable: true, get: () => values[name], set: (value) => { values[name] = value; state.revision++; } });
    const ptr = rna(struct, data);
    const body = new UILayout('root', null);
    body.use_property_split = true;
    body.use_property_decorate = false;
    for (const name of names) body.prop(ptr, name);
    state.panel = markRaw({ id: 'hud', label: title, body, open: panels.isOpen('hud', true), children: [] });
    state.revision++;
  };
  const app = createApp({ render: () => state.panel && (state.revision, h(RegionView, { panels: [state.panel], ui })) });
  app.mount(host);
  return {
    // `struct` names the operator's properties (an operator's MESH_OT_subdivide, or a struct of defined properties),
    // `names` those shown, `values` their values and `apply(values)` re-runs the operator with them.
    show({ idname, struct = operatorStruct(idname), title = rnaOperators[idname]?.name ?? idname, names = redoProperties(idname), values, apply }) {
      operator = { struct, title, names, values: { ...values }, apply };
      draw();
      place(host);
      host.hidden = false;
    },
    hide() {
      operator = null;
      state.panel = null;
      host.hidden = true;
    },
    get open() { return !!operator; },
    dispose: () => app.unmount(),
  };
}
