// Shares a process
// The Info editor's operator reports, as Python writes the call (the Text Editor, the Console and Info are
// Blender's own: tests/text-wasm.test.js, their menus in tests/ui-tree.test.js; Python in them: tests/python-wasm.test.js).
import assert from 'node:assert/strict';
import { operatorPystring, subscribeReports } from '../src/windowmanager/wm-reports.js';
import { runOperator, registerOperator } from '../src/windowmanager/wm-operators.js';

assert.equal(operatorPystring('mesh.primitive_cube_add', { size: 2, align: 'WORLD', location: [0, 0, 0.5] }),
  "bpy.ops.mesh.primitive_cube_add(size=2, align='WORLD', location=(0, 0, 0.5))");
const reported = [];
subscribeReports((r) => reported.push(r));
registerOperator('mesh.primitive_cube_add', { run: () => {} });
runOperator('mesh.primitive_cube_add', { size: 2 });
assert.deepEqual(reported, [{ type: 'OPERATOR', message: 'bpy.ops.mesh.primitive_cube_add(size=2)' }]);

console.log('scripting: ok');
