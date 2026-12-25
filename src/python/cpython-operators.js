// Blender's Python operators that use what only the module's CPython has: Blender's bmesh, libraries.write (the pose
// library's Copy Pose as Asset, pasted from the same file) and zipfile. They register there in place of the tree's
// (bylonder_cpython.py, the pose library's add-on). Until it has started, running one starts it first.
import { contextArea, inArea, ownershipChanged, registerOperator, runOperator } from '../windowmanager/wm-operators.js';
import { report } from '../windowmanager/wm-reports.js';
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { contextPointer } from './bpy_rna.js';
import { pythonRunning, startPython, whenPythonStarts } from './python.js';

const PYTHON_OPERATORS = ['mesh.select_next_item', 'mesh.select_prev_item', 'uv.follow_active_quads', 'uv.align_rotation', 'uv.randomize_uv_transform',
  'world.convert_volume_to_mesh', 'poselib.copy_as_asset', 'poselib.paste_asset', 'preferences.app_template_install'];

const { exports: x, withString } = blenderModule;
for (const idname of PYTHON_OPERATORS) {
  registerOperator(idname, {
    reason: 'Starts Blender\'s Python first, which runs it',
    when: () => !pythonRunning(),
    poll: () => !!withString(idname, (p) => x.bpy_operator_poll(contextPointer(), p, 6)),
    run(props) {
      const area = contextArea();
      startPython().then(() => inArea(area, () => runOperator(idname, props))).catch((error) => report('ERROR', error.message));
    },
  });
}
whenPythonStarts(ownershipChanged);
