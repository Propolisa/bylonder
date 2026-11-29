// Blender's File Browser (editors/space_file) for an operator: Blender's own area (editors/screen/blender-area.js) in a
// window over the scene, as Blender opens its "Blender File View" window (wm_handler_fileselect_do). Its regions are
// space_file.cc's: the bookmarks, the directory path and filter bar, the list file_draw.cc draws, the operator's options
// and the file name with the execute buttons, run by Blender's file operators and keymaps. Executing or cancelling the
// operator closes it; closing it cancels the operator (ED_fileselect_exit).
import { createApp, h } from 'vue';
import { blenderMain, blenderModule } from '../../bmesh/bmesh-wasm.js';
import { mountBlenderArea } from '../screen/blender-area.js';
import { tick, watchRedraws } from '../../windowmanager/wm-areas.js';
import { RGN_TYPE_TOOLS, RGN_TYPE_TOOL_PROPS, RGN_TYPE_UI, RGN_TYPE_EXECUTE } from '../../windowmanager/wm-window.js';
import FileBrowserWindow from './FileBrowserWindow.vue';
import '../interface/components/tailwind.css';

export const SPACE_FILE = 5;
const { exports: x } = blenderModule;
// The side regions 240 pixels wide (space_file.cc), in widget units.
const SIDES = [{ type: RGN_TYPE_TOOLS, edge: 'left', units: 12 }, { type: RGN_TYPE_TOOL_PROPS, edge: 'right', units: 12 },
  { type: RGN_TYPE_UI, edge: 'top' }, { type: RGN_TYPE_EXECUTE, edge: 'bottom' }];
const text = (value) => (typeof value === 'string' ? value : new TextDecoder().decode(value));

// Resolves once the File Browser for `op` closed, the operator run or cancelled. fromDisk(directory): files from
// outside put in the directory it shows and the operator run with them; the window offers it when given. options: whether
// the operator has options for the sidebar, which shows only then.
export function browseFiles(op, { fromDisk, options = true } = {}) {
  const C = blenderMain().C, element = document.body.appendChild(document.createElement('div'));
  return new Promise((resolve) => {
    let unwatch = () => {}, closed = false, shown = true, area = null;
    const hide = () => {
      if (!shown) return;
      shown = false;
      unwatch();
      app.unmount();
      element.remove();
    };
    const close = () => {
      if (closed) return;
      closed = true;
      hide();
      tick();
      resolve();
    };
    const mount = (section) => {
      area = mountBlenderArea(section, { spacetype: SPACE_FILE, name: 'FILE_BROWSER', operators: 'file.', keymaps: ['File Browser', 'File Browser Main', 'File Browser Buttons'],
        header: false, sides: options ? SIDES : SIDES.filter((side) => side.type !== RGN_TYPE_TOOL_PROPS), window: true, init: ({ pointer }) => x.fileselect_area_set(pointer, op) });
      // The operator ran or was cancelled: the window goes at once, before it draws for an operator that is gone, and
      // the area lets go of it, so freeing the area does not cancel it again.
      unwatch = watchRedraws(() => {
        if (x.fileselect_held(C, op)) return;
        x.fileselect_area_set(area.area.pointer, 0);
        hide();
        queueMicrotask(close);
      });
      return area;
    };
    const upload = fromDisk && (async () => {
      const library = await fromDisk(area.python((context) => text(context.space_data.params.directory)));
      if (!library || closed) return;
      area.python((context) => { context.space_data.params.directory = library; });
      area.inContext(() => blenderMain().invoke('file.refresh', {}, {}));
      tick();
      area.refresh();
    });
    const app = createApp({ render: () => h(FileBrowserWindow, { title: 'Blender File View', mount, fromDisk: upload, onClose: close }) });
    app.mount(element);
  });
}
