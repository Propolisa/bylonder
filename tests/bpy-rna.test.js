import assert from 'node:assert/strict';
import { BlenderMain, takeOperatorPopup } from '../src/bmesh/bmesh-wasm.js';
import { buttonOperator, inButtonContext } from '../src/editors/interface/ui-tree.js';
import { registered } from '../src/python/bpy_interface.js';
import { blendData, contextStruct, setContextPointer, registerClass, unregisterClass, structFind, structIdentifier, structRna, inPythonContext } from '../src/python/bpy_rna.js';
import { __class__, __kwargtrans__, set } from '../src/bl_py/org.transcrypt.__runtime__.js';

// Blender's data and types as bpy gives them to Python, over the module's RNA (bpy_rna.js, rna-bridge.cc).
const blender = new BlenderMain();
const cube = blender.add('MESH', 'Cube');
blender.setBase(cube, { select: true, active: true });
setContextPointer(blender.C);
const data = blendData(), context = contextStruct();
const types = globalThis.__py_modules['_bpy.types'];

// Properties of each kind, read and written through RNA.
const ob = data.objects.get('Cube');
assert.equal(data.objects.length, 1);
assert.equal(ob.name, 'Cube');
assert.equal(ob.type, 'MESH');
assert.ok(ob instanceof Object && types.Object.__name__ === ob.__class__.__name__, 'a struct is an instance of its bpy.types class');
ob.location = [1, 2, 3];
assert.deepEqual([...ob.location], [1, 2, 3]);
ob.location[1] = 5;
assert.equal(ob.location.y, 5);
ob.location.z = 7;
assert.deepEqual(blender.transform(cube).location, [1, 5, 7], 'writes reach the object');
// A dynamic array reads as an array when it is empty too, as Python's bpy_prop_array: a Hook's vertex indices.
const hook = ob.modifiers.new('Hook', 'HOOK');
assert.deepEqual([...hook.vertex_indices], [], "a Hook bound to no vertices has none");
assert.ok(typeof hook.vertex_indices !== 'number', 'not a number');
ob.modifiers.remove(hook);
ob.rotation_mode = 'XYZ';
assert.equal(ob.rotation_mode, 'XYZ');
assert.throws(() => { ob.rotation_mode = 'NOPE'; });
assert.throws(() => { ob.type = 'EMPTY'; }, (error) => /read-only/.test(error.__args__[0]));
ob.name = 'Box';
assert.equal(data.objects.get('Box'), ob, 'one object per struct');
assert.equal(ob.data.rna_type.identifier, 'Mesh');
assert.equal(ob.bl_rna.identifier, 'Object');
assert.equal(ob.bl_rna.properties.get('location').subtype, 'TRANSLATION');
assert.ok(ob.bl_rna.properties.get('rotation_mode').enum_items.keys().includes('QUATERNION'));

// Functions, with the context, outputs and the collections' own functions.
const subsurf = ob.modifiers.new('Subdivision', 'SUBSURF');
assert.equal(subsurf.rna_type.identifier, 'SubsurfModifier');
assert.equal(ob.modifiers.length, 1);
subsurf.levels = 2;
assert.equal(ob.modifiers.__getitem__(0).levels, 2);
assert.equal(ob.select_get(), true);
ob.select_set(false);
assert.equal(ob.select_get(), false);
ob.select_set(true);
const empty = data.objects.new(__kwargtrans__({ py_name: 'Empty', object_data: null }));
assert.equal(empty.type, 'EMPTY');
assert.equal(data.objects.length, 2);
data.objects.remove(empty);
assert.equal(data.objects.length, 1, 'a collection\'s own remove (BlendDataObjects.remove) over the generic one');
const tree = data.node_groups.new('Geometry', 'GeometryNodeTree');
const frame = tree.nodes.new('NodeFrame');
frame.location = [10, 20];
assert.deepEqual([...frame.location], [10, 20], 'a returned struct is owned by the ID the call is on (its setter reads the tree)');
data.node_groups.remove(tree);

// Context members.
assert.equal(context.scene.name, 'Scene');
assert.equal(context.active_object, ob);
assert.deepEqual(context.selected_objects, [ob]);
assert.equal(context.mode, 'OBJECT');

// A class registered as an RNA type, with its settings and the properties it declares.
const Panel = __class__('TEST_PT_bridge', [types.Panel], { bl_label: 'Bridge', bl_space_type: 'PROPERTIES', bl_region_type: 'WINDOW', bl_context: 'object',
  bl_options: new Set(['DEFAULT_CLOSED']), draw(context) {} });
const panelType = registerClass(Panel);
assert.equal(structFind('TEST_PT_bridge'), panelType);
const props = globalThis.__py_modules['_bpy.props'];
const Group = __class__('TestGroup', [types.PropertyGroup], { __annotations__: {
  count: props.IntProperty(__kwargtrans__({ name: 'Count', default: 3, min: 0, max: 10 })),
  mode: props.EnumProperty(__kwargtrans__({ items: [['A', 'First', ''], ['B', 'Second', '']], default: 'B' })),
} });
const groupType = registerClass(Group);
const rna = structRna(groupType);
assert.equal(rna.identifier, 'TestGroup', 'its type keeps its name');
assert.equal(rna.properties.get('count').default, 3);
assert.equal(rna.properties.get('count').hard_max, 10);
assert.equal(rna.properties.get('mode').default, 'B');
assert.ok(registered, 'Blender\'s scripts loaded');
// A class registered after another went takes no name of it, though its type may take its address.
for (const name of ['TEST_PT_gone', 'TEST_PT_after']) {
  const cls = __class__(name, [types.Panel], { bl_label: name, bl_space_type: 'PROPERTIES', bl_region_type: 'WINDOW', draw(context) {} });
  assert.equal(structIdentifier(registerClass(cls)), name);
  unregisterClass(cls);
}

// A Python operator is Blender's operator type (rna-operator.cc): Blender runs it, its execute is the class's.
ob.select_set(false);
const { status } = blender.run('object.select_pattern', { pattern: 'Bo*' });
assert.equal(status & 4, 4, 'object.select_pattern finished');
assert.equal(ob.select_get(), true);
// bpy.context and bpy.data are Main's, for the interface.
const bpy = globalThis.__py_modules._bpy;
assert.ok(bpy.data.objects.get(ob.name) === ob, 'bpy.data is Main');
assert.ok(bpy.context.view_layer.objects.active === ob, 'bpy.context is the window manager context');
assert.ok(inPythonContext(blender.C, () => bpy.context.scene) === context.scene);

// bpy.ops in a callback Blender runs goes through Blender's window manager (WM_operator_call_py): an exec, and an
// invoke with the window's event, which leaves a modal operator running in the window.
const { Window, SPACE_VIEW3D, RGN_TYPE_WINDOW } = await import('../src/windowmanager/wm-window.js');
const ops = globalThis.__py_modules.bpy.ops, calls = [];
registerClass(__class__('TEST_OT_call_ops', [types.Operator], {
  bl_idname: 'test.call_ops',
  bl_label: 'Call Operators',
  execute: () => {
    calls.push([...ops.object.select_all(__kwargtrans__({ action: 'SELECT' }))]);
    calls.push([...ops.transform.translate('INVOKE_DEFAULT')]);
    return set(['FINISHED']);
  },
}));
ob.select_set(false);
const view = new Window(blender).area(SPACE_VIEW3D);
view.layout({ x: 0, y: 0, width: 800, height: 600 }, { [RGN_TYPE_WINDOW]: { x: 0, y: 0, width: 800, height: 600 } });
view.inContext(RGN_TYPE_WINDOW, () => blender.run('test.call_ops'));
assert.deepEqual(calls, [['FINISHED'], ['RUNNING_MODAL']], 'an exec finishes; an invoke of a modal operator keeps running');
assert.equal(ob.select_get(), true, 'what the exec did is in Main, and the invoke moves what it selected');

// RNA's float arrays are mathutils values with Python's operators, written through (pyrna_math_object_from_array).
const near = (actual, expected, message) => assert.ok(actual.length === expected.length && Array.from(actual).every((n, i) => Math.abs(n - expected[i]) < 1e-5), `${message}: ${Array.from(actual)}`);
const { Vector, Matrix, Euler } = await import('../src/python/mathutils.js');
ob.rotation_euler = [0, 0, Math.PI / 2];
ob.scale = [2, 2, 2];
context.view_layer.update();
near(ob.matrix_world.__matmul__(Vector([1, 0, 0])), [ob.location.x, ob.location.y + 2, ob.location.z], 'Matrix @ Vector');
near(ob.matrix_world.inverted().__matmul__(ob.matrix_world), Matrix.Identity(4), 'Matrix.inverted');
const [location, rotation, size] = ob.matrix_world.decompose();
near(Matrix.LocRotScale(location, rotation, size), ob.matrix_world, 'Matrix.decompose and LocRotScale');
near(rotation.to_euler('XYZ'), [0, 0, Math.PI / 2], 'Quaternion.to_euler');
near(ob.matrix_world.__getitem__(0), [0, -2, 0, ob.location.x], 'a matrix by rows');
ob.location.__setitem__([0, 2, null], [8, 9]);
near(ob.location, [8, 9, 7], 'a slice assigned');
ob.rotation_euler.rotate(Euler([0, 0, -Math.PI / 2]));
near(ob.rotation_euler, [0, 0, 0], 'Euler.rotate');
assert.equal(ob.bound_box.__len__(), 8, 'a two-dimensional array by rows');
assert.equal(ob.bound_box.__getitem__(-1).length, 3);

// A popup's operator that opens a popup in its place, as a script's message box does: the context the operator's button
// gives (context_pointer_set) lasts as long as it runs, run by the page or by the module.
const labels = [], popup = (draw) => context.window_manager.popup_menu(draw, __kwargtrans__({ title: 'Test' }));
registerClass(__class__('TEST_OT_popup', [types.Operator], {
  bl_idname: 'test.popup',
  bl_label: 'Open Popup',
  execute: () => {
    popup((self) => self.layout.label(__kwargtrans__({ text: 'Done' })));
    labels.push(context.test_member?.name);
    return set(['FINISHED']);
  },
}));
const pressPopup = (press) => {
  popup((self) => {
    self.layout.context_pointer_set('test_member', ob);
    self.layout.operator('test.popup');
  });
  const buttons = (node) => (node.kind === 'button' ? [node] : (node.children ?? []).flatMap(buttons));
  press(buttons({ children: [JSON.parse(takeOperatorPopup().text)].flat() }).find((button) => button.operator));
};
pressPopup((button) => inButtonContext(blender.C, button, () => ops.test.popup('EXEC_DEFAULT')));
pressPopup((button) => buttonOperator(blender.C, button));
assert.deepEqual(labels, [ob.name, ob.name]);

// No identifier is an enum's value only where it holds a set of them.
assert.throws(() => { ob.rotation_mode = ''; }, (error) => /enum "" not found/.test(error.__args__[0]));

// Custom properties: made, read, given limits, taken away; a float stays one whatever its value.
ob.__setitem__('size', 3);
ob.__setitem__('label', 'box');
ob.__setitem__('offset', Vector([1, 2, 3]));
assert.deepEqual([ob.__getitem__('size'), ob.__getitem__('label'), [...ob.__getitem__('offset')]], [3, 'box', [1, 2, 3]]);
const ui = ob.id_properties_ui('size');
ui.py_update(__kwargtrans__({ min: 1, max: 5, soft_max: 9, precision: 2, description: 'Size' }));
const limits = ob.id_properties_ui('size').as_dict();
assert.deepEqual([limits.min, limits.max, limits.soft_max, limits.precision, limits.description], [1, 5, 5, 2, 'Size']);
assert.equal(ob.__getitem__('size').__class__.__name__, 'float', 'a precision makes it a float');
ob.__setitem__('size', 4);
assert.deepEqual([ob.id_properties_ui('size').as_dict().max, ob.__getitem__('size').__class__.__name__], [5, 'float'], 'a value given keeps the limits and the type');
assert.equal(ob.pop('label'), 'box');
assert.ok(!ob.keys().includes('label') && ob.__contains__('size'));

// Context.temp_override, bpy_struct.keyframe_insert and bpy.data.libraries.load.
const other = data.objects.new('Other', null), override = context.temp_override(__kwargtrans__({ object: other, selected_objects: [other] }));
override.__enter__();
assert.equal(context.object, other);
assert.deepEqual(context.selected_objects, [other]);
override.__exit__();
assert.equal(context.object, ob, 'the override ends');
assert.equal(ob.keyframe_insert('location', __kwargtrans__({ index: 1, frame: 7 })), true);
const [channelbag] = ob.animation_data.action.layers[0].strips[0].channelbags;
assert.deepEqual([channelbag.fcurves[0].array_index, [...channelbag.fcurves[0].keyframe_points[0].co]], [1, [7, 9]]);
const { datafiles } = await import('../src/bmesh/bmesh-wasm.js');
await datafiles;
const library = data.libraries.load('/blender/datafiles/assets/nodes/procedural_hair_node_assets.blend', __kwargtrans__({ link: true, pack: true }));
const [held, wanted] = library.__enter__();
assert.ok(held.node_groups.includes('Set Hair Curve Profile'));
wanted.node_groups.push('Set Hair Curve Profile');
library.__exit__();
assert.equal(wanted.node_groups[0].name, 'Set Hair Curve Profile');
assert.equal(wanted.node_groups[0].bl_idname, 'GeometryNodeTree');

console.log('bpy over the module: properties, collections, functions, context, registration, mathutils, custom properties and libraries');
