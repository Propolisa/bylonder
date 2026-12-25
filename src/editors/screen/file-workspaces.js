// The workspaces of the .blend a Main was just read from, as its window shows them: { active, workspaces: [{ name,
// object_mode, areas, show_statusbar: false where its screen hides the status bar }] }, each area { rect: its vertices' [x1, y1, x2, y2] from the bottom left (main-api.cc
// main_file_workspaces), ui_type, space: the settings of its space that are not as a new area of its type has them
// (area-settings.js) }, or null for a file without any. Main reads a file without its screens, as Load UI off does, so
// Blender links its workspaces for a moment, without the data-blocks their editors show, which main_file_workspaces names.
import { blendData } from '../../python/bpy_rna.js';
import { files } from '../../port/wasm.js';
import { blenderWindow } from '../../windowmanager/wm-areas.js';
import { RGN_TYPE_WINDOW } from '../../windowmanager/wm-window.js';
import { kw } from '../../windowmanager/wm-operators.js';
import { editorType } from './editor-types.js';
import { areaSettings, settingsBeside, withContextArea } from './area-settings.js';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], RECT = { x: 0, y: 0, width: 1600, height: 900 };
const made = {};
// A new area's settings as an editor reads them (screenSettings), with those of the structs its first layout and refresh
// make (a 3D View's RegionView3D, a File Browser's parameters). One editor shows a UV Editor and an Image Editor (screen/editors.js), which its mode tells apart.
function newArea(shown) {
  const uiType = shown === 'UV' ? 'IMAGE_EDITOR' : shown;
  if (made[uiType]) return made[uiType];
  const { spacetype, subtype } = editorType(uiType), area = blenderWindow().area(spacetype, subtype);
  const settings = () => area.inContext(RGN_TYPE_WINDOW, (C) => withContextArea(C, (struct) => areaSettings(struct))), first = settings();
  area.layout(RECT, { [RGN_TYPE_WINDOW]: RECT });
  if (uiType === 'VIEW_3D') area.view3d = { viewmat: IDENTITY, winmat: IDENTITY, persp: true };
  area.refresh();
  // A Properties editor lists only the tabs its context has, so its tab is always named.
  delete first.context;
  made[uiType] = { ...Object.fromEntries(Object.entries(settings()).filter(([path]) => path.includes('.') && !path.startsWith('regions.'))), ...first };
  area.free();
  return made[uiType];
}

const LINKED = '/workspaces.blend';
export function fileWorkspaces(main, bytes) {
  const listed = main.fileWorkspaces();
  if (!listed) return null;
  files.set(LINKED, bytes);
  try {
    const { libraries } = blendData(), loading = libraries.load(LINKED, kw({ link: true })), [, wanted] = loading.__enter__();
    wanted.workspaces = listed.workspaces.map(({ name }) => name);
    loading.__exit__(null);
    const workspaces = listed.workspaces.map(({ areas, ...workspace }, i) => {
      const [screen] = wanted.workspaces[i].screens, structs = [...screen.areas];
      return { ...workspace, ...(!screen.show_statusbar && { show_statusbar: false }), areas: areas.map(({ rect, ui_type, ids }, slot) => {
        const settings = areaSettings(structs[slot]), space = settingsBeside(settings, newArea(ui_type));
        for (const [name, id] of Object.entries(ids)) if (name in settings) space[name] = id;
        // A folder and a name of the computer the file was saved on.
        delete space['params.directory'];
        delete space['params.filename'];
        return { rect, ui_type, ...(Object.keys(space).length && { space }) };
      }) };
    });
    libraries.remove(wanted.workspaces[0].library);
    return { ...listed, workspaces };
  } finally {
    files.delete(LINKED);
  }
}
