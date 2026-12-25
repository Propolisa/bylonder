// The Image Editor and the UV Editor (SPACE_IMAGE): Blender's own area (editors/screen/blender-area.js). Its header,
// menus, toolbar, tool settings and sidebar are Blender's (IMAGE_HT_header, IMAGE_PT_tools_active), its image.* and uv.* operators Blender's, run in Blender's window with the
// Image and UV Editor keymaps. Its main region's image and UVs are drawn by Babylon (image-view.js) under what Blender's region draw records,
// through the region's View2D.
import { mountBlenderArea } from '../screen/blender-area.js';
import { kw } from '../../windowmanager/wm-operators.js';
import { activeSpace } from '../screen/editor-types.js';
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { module } from '../../python/bpy_interface.js';
import { pointerStruct, structFind } from '../../python/bpy_rna.js';
import { RGN_TYPE_UI } from '../../windowmanager/wm-window.js';
import { createImageView } from './image-view.js';

const { exports: x, withArrays } = blenderModule;
// WM_toolsystem_default_tool for the Image Editor's modes.
const DEFAULT_TOOLS = { PAINT: 'builtin.brush', UV: 'builtin.select_box', VIEW: 'builtin.sample' };

//   engine, views: the app's (space_view3d/views.js); sync: the scene sync; editObject(): the object in Edit Mode and
//   its edit mesh ({ ob, mesh }), or null; place: what its screen says of it ({ ui_type, space }, file-screen.js).
export function mountImageEditor(section, { header, engine, views, sync, editObject, place }) {
  const editor = { area: { space: 'IMAGE_EDITOR' } };
  let view = null;
  const area = mountBlenderArea(section, { uiType: 'IMAGE_EDITOR', header, context: { imageEditor: editor },
    drawn: (main) => {
      view ??= createImageView(main, engine, views);
      const view2d = area.inContext((C) => withArrays([new Float32Array(8)], ([p]) => { x.region_view2d(C, p); return Array.from(new Float32Array(x.memory.buffer, p >>> 0, 8)); }));
      view.draw({ space: editor.space(), view2d, edit: editObject() });
      if (scopesShown()) area.area.draw(RGN_TYPE_UI);
    } });
  editor.space = () => activeSpace(area.area.pointer);
  // The sidebar's draw samples the image for the scopes its layout shows (image_buttons_region_draw), which takes long
  // on a large image.
  const scopesShown = () => editor.space().show_region_ui && [...pointerStruct(structFind('Area'), 0, area.area.pointer).regions].some((region) => region.type === 'UI' && region.active_panel_category === 'Scopes');
  editor.refresh = area.refresh;
  editor.inContext = (fn) => area.inContext(fn);
  // The UV Editing and Texture Paint workspaces' editors show their toolbar and tool settings, as in Blender's startup file.
  editor.setMode = (mode) => {
    // The space in its screen's context: its region flags are found through the screen (rna_area_from_space).
    area.python((context) => {
      const space = context.space_data;
      space.mode = mode;
      if (mode !== 'VIEW') space.show_region_toolbar = space.show_region_tool_header = true;
      // A mode's tool starts as its default, as WM_toolsystem_refresh_screen_area sets it.
      if (!context.workspace.tools.from_space_image_mode(mode, kw({ create: false }))) module('bl_ui.space_toolsystem_common').activate_by_id(context, 'IMAGE_EDITOR', DEFAULT_TOOLS[mode]);
    });
    area.refresh();
  };
  // The editor type menu's Image Editor and UV Editor, and each screen's mode.
  const placed = ({ ui_type, space }) => editor.setMode(space?.mode ?? (ui_type === 'UV' ? 'UV' : 'VIEW'));
  section.addEventListener('editor-place', ({ detail }) => placed(detail));
  editor.dispose = () => { view?.dispose(); area.dispose(); };
  if (place) placed(place);
  else area.refresh();
  return editor;
}
