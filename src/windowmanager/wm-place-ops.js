// File > Open and File > Save As in the place (wm-place.js), as an add-on's ImportHelper and ExportHelper: Blender's File
// Browser over it for a .blend; the page opens the one chosen, and Blender's writer writes the scene to the one named
// (blenkernel/main-sync.js, as File > Save As writes a copy), which then joins the place.
import { __class__, __kwargtrans__, set } from '../bl_py/org.transcrypt.__runtime__.js';
import { registerClass } from '../python/bpy_rna.js';
import { PLACE_ROOT, projectPlace } from './wm-place.js';

export const OPEN_IN_PLACE = 'bylonder.open_mainfile', SAVE_IN_PLACE = 'bylonder.save_as_mainfile';
const props = () => globalThis.__py_modules['_bpy.props'];
const hidden = (property, value) => props()[property](__kwargtrans__({ default: value, options: new Set(['HIDDEN', 'SKIP_SAVE']) }));

// An operator choosing a .blend in Blender's File Browser; chosen(path) with the file's path in the module, once the
// File Browser closed.
function blendOperator(idname, label, description, save, chosen) {
  registerClass(__class__(`BYLONDER_OT_${idname.split('.')[1]}`, [globalThis.__py_modules['_bpy.types'].Operator], {
    bl_idname: idname,
    bl_label: label,
    bl_description: description,
    __annotations__: {
      // Hidden, as WM_operator_properties_filesel makes it: the File Browser shows the path.
      filepath: props().StringProperty(__kwargtrans__({ subtype: 'FILE_PATH', options: new Set(['HIDDEN', 'SKIP_SAVE']) })),
      filter_glob: hidden('StringProperty', '*.blend'),
      filter_blender: hidden('BoolProperty', true),
      filter_folder: hidden('BoolProperty', true),
      ...(save && { check_existing: hidden('BoolProperty', true) }),
    },
    invoke(context) {
      // A save suggests the open file's name, as Blender's does.
      if (save && !this.filepath) this.filepath = `${projectPlace()?.name ?? 'untitled'}.blend`;
      context.window_manager.fileselect_add(this);
      return set(['RUNNING_MODAL']);
    },
    execute() {
      const path = this.filepath;
      setTimeout(() => chosen(path));
      return set(['FINISHED']);
    },
  }));
}

// writeBlend(path) gives the scene's .blend. The page invokes them in the scene's window (__bylonder.invokeBlender).
export function registerPlaceOperators(writeBlend) {
  // Opening replaces this window.
  blendOperator(OPEN_IN_PLACE, 'Open', 'Open a Blender file', false, (path) => projectPlace()?.open(path.slice(PLACE_ROOT.length)));
  // Blender's writer runs an operator of its own, so it writes out of this one's call.
  blendOperator(SAVE_IN_PLACE, 'Save As', 'Save the current file in the desired location', true, (path) => projectPlace()?.keep(path.slice(PLACE_ROOT.length), writeBlend(path)));
}
