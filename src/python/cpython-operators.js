// Blender's Python operators that use what only the module's CPython has: Blender's bmesh, libraries.write (the pose
// library's Copy Pose as Asset, pasted from the same file), zipfile and xml (themes). They register there in place of the
// tree's (bylonder_cpython.py, the pose library's add-on). Until it has started, running one starts it first.
import { contextArea, inArea, invokeOperator, ownershipChanged, registerOperator, runOperator } from '../windowmanager/wm-operators.js';
import { report } from '../windowmanager/wm-reports.js';
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { contextPointer } from './bpy_rna.js';
import { pythonRunning, startPython, whenPythonStarts } from './python.js';

const PYTHON_OPERATORS = ['mesh.select_next_item', 'mesh.select_prev_item', 'uv.follow_active_quads', 'uv.align_rotation', 'uv.randomize_uv_transform',
  'world.convert_volume_to_mesh', 'poselib.copy_as_asset', 'poselib.paste_asset', 'preferences.app_template_install',
  'wm.interface_theme_preset_add', 'wm.interface_theme_preset_remove', 'wm.interface_theme_preset_save'];
const reason = 'Starts Blender\'s Python first, which runs it';

const { exports: x, withString } = blenderModule;
// Once Python runs, the operator as it was asked for: invoked by an event (its dialog), else executed.
function inPython(idname, props, event) {
  const area = contextArea();
  startPython().then(() => inArea(area, () => (event ? invokeOperator(idname, props, event) : runOperator(idname, props)))).catch((error) => report('ERROR', error.message));
  return 'CANCELLED';
}
for (const idname of PYTHON_OPERATORS) {
  registerOperator(idname, {
    reason,
    when: () => !pythonRunning(),
    poll: () => !!withString(idname, (p) => x.bpy_operator_poll(contextPointer(), p, 6)),
    run: (props, event) => inPython(idname, props, event),
  });
}
// A preset is run by the tree, but a theme's XML.
registerOperator('script.execute_preset', {
  reason,
  supports: ({ filepath }) => /\.xml$/i.test(filepath ?? ''),
  run: (props) => inPython('bylonder.execute_theme_preset', props),
});
whenPythonStarts(ownershipChanged);
