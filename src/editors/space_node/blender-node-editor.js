// The Node Editor's canvas (docs/node-editors.md) for a Babylon graph, a NodeMaterial or NodeRenderGraph holding Babylon's
// blocks and Blender's nodes, drawn in the main region of Blender's Node Editor area (node-editor.js). `changed(rebuild)`
// follows every edit: rebuild when the graph's code or links changed. menuUI: the area's region contract, for the Add
// menu; selected(): after the selection changed; contextMenu(event): a right click.
import { createApp, h } from 'vue';
import '../interface/components/tailwind.css';
import NodeEditor from './NodeEditor.vue';
import { createNodeTree } from './node-tree.js';
import { createNodeEditorController } from './node-editor-controller.js';
import { addMenuEntries, addMenuItems } from './node-add-menu.js';
import { openMenu, searchMenu } from '../interface/menu.js';

export function mountBlenderNodeEditor(host, graph, { changed = () => {}, title = '', menuUI = null, selected, contextMenu } = {}) {
  const screen = (at) => {
    const r = host.getBoundingClientRect();
    return { x: r.left + at[0], y: r.top + at[1] };
  };
  const editor = createNodeEditorController(createNodeTree(graph, { changed }), {
    viewport: () => ({ width: host.clientWidth, height: host.clientHeight }),
    openAddMenu: (at) => openMenu(addMenuItems(editor), screen(at), 'Add', { search: () => addMenuEntries(editor) }),
    selected,
  });
  editor.menuUI = menuUI;
  // WM_OT_search_single_menu: the Add menu, searching from the start.
  editor.openAddSearch = () => {
    editor.operators['wm.call_menu']({ name: 'NODE_MT_add' });
    searchMenu('');
  };
  const app = createApp({ render: () => h(NodeEditor, { editor, title, onContextMenu: contextMenu }) });
  app.mount(host);
  if (import.meta.env?.DEV) host.nodeEditor = editor;
  // Undo and Babylon's own editor rebuild the graph: redraw from it.
  const built = graph.onBuildObservable?.add(() => editor.refresh());
  // The view frames the nodes once the region has a size; resized, it keeps its center, as View2D does.
  let size = [0, 0];
  const resized = new ResizeObserver(() => {
    const next = [host.clientWidth, host.clientHeight];
    if (!next[0] || !next[1]) return;
    if (!size[0]) editor.viewAll(); else editor.pan((next[0] - size[0]) / 2, (next[1] - size[1]) / 2);
    size = next;
  });
  resized.observe(host);
  return {
    editor,
    dispose() {
      graph.onBuildObservable?.remove(built);
      resized.disconnect();
      app.unmount();
    },
  };
}
