// Blender's Python tree (src/bl_py, tools/blender-ui/tree.py) loads whole and Blender's startup registers its classes:
// menus, panels, headers and operators, by Blender's names.
import assert from 'node:assert/strict';

const started = performance.now();
const { registered } = await import('../src/python/bpy_interface.js');
const count = (pattern) => Object.keys(registered).filter((name) => pattern.test(name)).length;
assert.ok(Object.keys(registered).length >= 2000, 'Blender\'s startup registers its classes');
assert.equal(count(/_HT_/), 26, 'every header Blender registers');
for (const name of ['VIEW3D_MT_object', 'VIEW3D_MT_add', 'TOPBAR_MT_file', 'OUTLINER_HT_header', 'PROPERTIES_PT_navigation_bar', 'NODE_MT_add'])
  assert.ok(name in registered, `${name} is registered`);
assert.equal(registered.VIEW3D_MT_object.bl_label, 'Object');
console.log(`Blender's Python: ${Object.keys(registered).length} classes registered in ${Math.round(performance.now() - started)} ms`);

// Blender's Python operators are Blender's operator types, run by Blender on Main through Bylonder's registry, with
// their snippets evaluated as Python (wm.py's context operators exec "context.<path> += self.value"), and bpy.ops calls
// Bylonder's operators.
const { module } = await import('../src/python/bpy_interface.js');
await import('../src/windowmanager/blender-operators.js');
const { runOperator, registerOperator } = await import('../src/windowmanager/wm-operators.js');
const { blenderMain, blenderModule, datafiles, newOperator } = await import('../src/bmesh/bmesh-wasm.js');
const { setContextPointer, contextStruct, blendData, pointerStruct, structFind } = await import('../src/python/bpy_rna.js');
const blender = blenderMain();
setContextPointer(blender.C);
const scene = contextStruct().scene, gravity = scene.use_gravity;
runOperator('wm.context_toggle', { data_path: 'scene.use_gravity' });
assert.equal(scene.use_gravity, !gravity, 'wm.context_toggle toggles the property at its path');
scene.frame_current = 3;
runOperator('wm.context_set_int', { data_path: 'scene.frame_current', value: 10, relative: true });
assert.equal(scene.frame_current, 13, 'wm.context_set_int adds to it when relative');
const ran = [];
registerOperator('object.select_all', { run: (props) => ran.push(props) });
assert.deepEqual([...module('bpy').ops.object.select_all({ action: 'TOGGLE', __kwargtrans__: null })], ['FINISHED']);
assert.deepEqual(ran, [{ action: 'TOGGLE' }], 'bpy.ops runs the operator Bylonder registered');
assert.equal(module('bpy').path.display_name('2D_Animation'), '2D Animation', 'bpy.path.display_name, which File > New draws templates with');
for (const [name, idname] of [['POSELIB_OT_restore_previous_action', 'poselib.restore_previous_action'], ['VIEW3D_MT_object', 'VIEW3D_MT_object']]) assert.equal(module('bpy').types[name], registered[idname], `bpy.types.${name}, which panels poll`);

// Python's meaning in the tree's runtime where Transcrypt's differs: formats, sets, dict keys, tuples in order.
const py = await import('../src/bl_py/org.transcrypt.__runtime__.js');
assert.equal('{:>4s}|{:08.3f}|{:+d}|{:#x}|{!r}'.format('ab', 3.14159, 5, 255, 'q'), "  ab|0003.142|+5|0xff|'q'");
assert.deepEqual([...py.__sub__(py.set([1, 2, 3]), py.set([2]))], [1, 3]);
const keyed = py.dict([[py.tuple([1, 2]), 'a'], [scene, 'b']]);
assert.deepEqual([keyed.__getitem__(py.tuple([1, 2])), keyed.py_keys()[1] === scene], ['a', true]);
assert.throws(() => keyed.__getitem__('missing'), (error) => error.__class__ === py.KeyError);
assert.deepEqual(py.sorted([['b', 1], ['a', 2], ['a', 1]].map(py.tuple)).map((t) => t.join('')), ['a1', 'a2', 'b1']);
assert.deepEqual([py.__eq__(0, ''), py.__eq__('1', 1), py.__ne__(0, ''), py.__eq__(1, true)], [false, false, true, true]);
assert.equal(py.__pyexcept__(new TypeError("Cannot read properties of null (reading 'py_name')")).__args__[0], "'NoneType' object has no attribute 'name'");

// Operators of Blender's scripts that calculate, group and count finish as in Blender, and what Python raises for None is
// an AttributeError their except clauses take.
await datafiles;
const context = contextStruct(), run = (idname, props) => blender.run(idname, props), FINISHED = 4;
const boxes = [[0, 0, 0], [4, 1, 0], [9, 5, 2]].map((location) => { run('mesh.primitive_cube_add', { size: 2, location }); return context.active_object; });
boxes.forEach((box) => box.select_set(true));
assert.equal(run('object.align', { align_axis: 'X', relative_to: 'OPT_1' }).status, FINISHED);
assert.deepEqual(boxes.map((box) => [...box.location]), [[0, 0, 0], [0, 1, 0], [0, 5, 2]], 'Align Objects');
run('object.randomize_transform', { loc: [1, 2, 0], random_seed: 4 });
assert.ok(boxes.every((box) => box.location.x && Math.abs(box.location.x) <= 1) && boxes[2].location.z === 2, 'Randomize Transform');
for (const idname of ['object.transforms_to_deltas', 'object.join_uvs', 'object.quick_explode', 'object.make_dupli_face', 'mesh.primitive_torus_add', 'uv.lightmap_pack', 'object.quick_fur'])
  assert.equal(run(idname).status, FINISHED, idname);
assert.deepEqual([...blendData().materials.get('Explode Fade').node_tree.links].map(({ from_node, to_node }) => `${from_node.name} > ${to_node.name}`),
  ['Principled BSDF > Mix Shader', 'Mix Shader > Material Output', 'Transparent BSDF > Mix Shader', 'Color Ramp > Mix Shader', 'Separate XYZ > Color Ramp', 'UV Map > Separate XYZ'], 'Quick Explode clears a new material\'s nodes');
run('mesh.primitive_cube_add', {});
run('wm.properties_add', { data_path: 'object' });
assert.equal(run('wm.properties_add', { data_path: 'object' }).status, FINISHED);
assert.deepEqual([context.object.keys(), context.object.__getitem__('prop').__class__?.__name__], [['prop', 'prop1'], 'float'], 'Custom Properties > New, twice');
// A dialog shows the operator's own properties (layout.prop(self, ...)), and OK applies them.
const { popup, dialog } = blender.invoke('wm.properties_edit', { data_path: 'object', property_name: 'prop1' }, {});
assert.deepEqual(['property_type', 'property_name', 'min_float', 'subtype'].filter((name) => !popup.text.includes(`"prop":"${name}"`)), [], 'Edit Property');
Object.assign(pointerStruct(structFind('Operator'), 0, dialog).properties, { property_type: 'INT', property_name: 'count' });
assert.equal(blender.finishPopup(dialog, true).status, FINISHED);
assert.deepEqual([context.object.keys(), context.object.__getitem__('count')], [['prop', 'count'], 1], 'a property renamed and made an integer');
assert.equal(run('wm.context_set_string', { data_path: 'object.name', value: 'Cube.7' }).status, FINISHED, 'a data path that ends in name');

// What only some of an operator's options reach: a pattern with groups (Batch Rename), a preset with an if, moving a set.
const rename = registered['wm.batch_rename'], renaming = newOperator('wm.batch_rename', { data_type: 'OBJECT' });
rename._data = rename._data_from_context(context, 'OBJECT', true);
Object.assign(pointerStruct(structFind('Operator'), 0, renaming).properties.actions.add(),
  { type: 'REPLACE', replace_src: '(\\w+)\\.(\\d)', replace_dst: '\\2-\\g<1>', use_replace_regex_src: true, use_replace_regex_dst: true });
blenderModule.exports.operator_exec(blender.C, renaming);
blenderModule.exports.operator_free(renaming);
assert.equal(context.object.name, '7-Cube', 'Batch Rename\'s backreferences');
run('script.execute_preset', { filepath: '/blender/scripts/presets/ffmpeg/H264_in_MP4.py', menu_idname: 'RENDER_PT_ffmpeg_presets' });
assert.equal(context.scene.render.ffmpeg.gopsize, 18, 'a preset\'s if and else');
run('object.armature_add', {});
run('object.mode_set', { mode: 'POSE' });
['pose.selection_set_add', 'pose.selection_set_add'].forEach((idname) => run(idname));
assert.equal(run('pose.selection_set_move', { direction: 'UP' }).status, FINISHED);
assert.deepEqual([...context.object.selection_sets].map((set) => set.name), ['SelectionSet.001', 'SelectionSet'], 'a selection set moved up');
run('object.mode_set', { mode: 'OBJECT' });
assert.equal(run('wm.context_set_int', { data_path: 'object.data.shape_keys.eval_time', value: 1 }).status, 8, 'an attribute of None: the operator passes through');

// Blender's Python operators' polls run in Blender's default context except those that read an editor's data.
const { setContext } = await import('../src/python/bpy_interface.js');
const operators = Object.entries(registered).filter(([idname, cls]) => idname.includes('.') && cls.poll);
const polled = operators.filter(([, cls]) => {
  try {
    setContext({});
    cls.poll(module('_bpy').context);
    return true;
  } catch {
    return false;
  }
}).length;
assert.ok(polled >= 109, `${polled} of ${operators.length} Python operator polls run without an editor's data`);
setContext({ mode: 'OBJECT', active_object: null });
assert.equal(registered['object.quick_fur'].poll(module('_bpy').context), false, 'Add > Curve > Fur: no active mesh, with its poll message set');
