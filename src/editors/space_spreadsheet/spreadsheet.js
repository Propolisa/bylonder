// The Spreadsheet (SPACE_SPREADSHEET): Blender's own (editors/screen/blender-area.js), showing the active object's
// original or evaluated geometry, or a Viewer node's, as space_spreadsheet.cc does: its data set region's panels
// (the context and the tree of components and domains), the table drawn by spreadsheet_draw.cc, and the row count in
// its footer, with Blender's spreadsheet operators and keymaps. Each evaluation of Main tags it for a redraw.
import { mountBlenderArea } from '../screen/blender-area.js';


export function mountSpreadsheet(section, { header, place, sync }) {
  const area = mountBlenderArea(section, { uiType: 'SPREADSHEET', header, place });
  const unsubscribe = sync.onEvaluated(() => area.tagRedraw());
  return { ...area, dispose() { unsubscribe(); area.dispose(); } };
}
