// The Node Editor's canvas for a tree of Blender's: what Blender draws of it (node-drawing.js) at its region's view, drawn
// again as Blender tags the region. Blender's window takes the input, and its operators move the view and the nodes.
import { createApp, h, markRaw, reactive } from 'vue';
import '../interface/components/tailwind.css';
import BlenderNodes from './BlenderNodes.vue';
import { createNodeDrawing } from './node-drawing.js';
import { runWindow, windowModal, windowPointer } from '../../windowmanager/wm-areas.js';

const PANEL_CHECKBOX = 14;
// wmEventModifierFlag.
const modifiers = (e) => (e.shiftKey ? 1 : 0) | (e.ctrlKey || e.metaKey ? 2 : 0) | (e.altKey ? 4 : 0);
const viewKey = ({ xmin, xmax, ymin, ymax }) => [xmin, xmax, ymin, ymax].join();

//   area: the editor's area (blender-area.js); view(): the scene shows what a button being dragged changed.
export function mountBlenderNodes(host, area, { view = () => {} } = {}) {
  const drawing = createNodeDrawing(area.area, { pointer: () => {
    const { left, bottom } = host.getBoundingClientRect(), [x, y] = windowPointer();
    return [Math.round(x - left), Math.round(bottom - y)];
  } });
  const state = reactive({ drawn: null, view: null, size: [0, 0], annotations: [] });
  const base = area.context.ui;
  const ui = markRaw(Object.create(base, Object.getOwnPropertyDescriptors({
    inContext: drawing.inContext,
    live: drawing.live,
    refresh: () => { view(); base.refresh(); },
    button: (b) => ({
      run: (...args) => { drawing.live(); return base.button(b).run(...args); },
      menu: (event) => { drawing.live(); return base.button(b).menu(event); },
    }),
    // A node's collapse arrow, its preview toggle or a panel's header, which run operators or change the panel.
    press(button, event) {
      runWindow((w) => { drawing.press(button, modifiers(event)); return w.tick(); }, { area: area.context });
      if (button.type === PANEL_CHECKBOX) base.undoPush();
      base.refresh();
    },
  })));
  let app = null, seen = '';
  return {
    host, drawing,
    // Drawn as Blender has it now. While it only moves the view, the nodes stay as they are.
    refresh() {
      if (!host.clientWidth) return;
      const key = viewKey(drawing.v2d.cur), modal = windowModal(), moved = !!state.drawn && key !== seen && (!modal || modal.idname?.startsWith('view2d.'));
      if (moved) drawing.keepView();
      else {
        state.drawn = markRaw(drawing.read());
        state.annotations = markRaw(drawing.annotations());
      }
      const { cur } = drawing.v2d, { k } = state.drawn, zoom = (host.clientWidth * k) / (cur.xmax - cur.xmin);
      seen = viewKey(cur);
      state.size = [host.clientWidth, host.clientHeight];
      state.view = { zoom, x: (-cur.xmin / k) * zoom, y: (cur.ymax / k) * zoom };
      if (app) return;
      app = createApp({ render: () => h(BlenderNodes, { state, ui }) });
      app.mount(host);
    },
    dispose() { app?.unmount(); },
  };
}
