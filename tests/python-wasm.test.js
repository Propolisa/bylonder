// CPython in Blender's module (tools/blender-port/wasm/python.cc, src/python/python.js): Blender's own bpy over Main.
// A script run by the Text Editor's Run Script, numpy over foreach_get and foreach_set, a line in the Python Console,
// and classes a script registers (an operator, a panel, a function appended to a menu of the transpiled tree, a keymap
// item of the add-on key configuration) working in Blender's window.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { blenderMain, operatorNames } from '../src/bmesh/bmesh-wasm.js';
import '../src/python/bpy_interface.js';
import { loadKeyconfig, RGN_TYPE_WINDOW, RGN_TYPE_UI } from '../src/windowmanager/wm-window.js';
import { blenderWindow } from '../src/windowmanager/wm-areas.js';
import { setFileChooser } from '../src/windowmanager/wm-fileselect.js';
import { menuTree, regionPanels } from '../src/editors/interface/ui-tree.js';
import { blendData, contextStruct, pointerStruct, setContextPointer, structFind } from '../src/python/bpy_rna.js';
import { startPython, pythonRunning } from '../src/python/python.js';
import { files } from '../src/port/wasm.js';
import { until } from './until.js';

const SPACE_VIEW3D = 1, SPACE_TEXT = 9, SPACE_CONSOLE = 18;
const main = blenderMain();
setContextPointer(main.C);
const window = blenderWindow();
window.size = { width: 1200, height: 800 };
loadKeyconfig(main.C);
main.undoInit();
window.allow(operatorNames().filter((idname) => /^(text|console)\./.test(idname)));
const rect = { x: 0, y: 0, width: 1200, height: 800 };
const press = (code, key, held = []) => {
  const modifiers = { shift: ['ShiftLeft', 'Shift'], ctrl: ['ControlLeft', 'Control'], alt: ['AltLeft', 'Alt'] };
  for (const m of held) window.event('keydown', [0], { code: modifiers[m][0], key: modifiers[m][1] });
  window.event('keydown', [0], { code, key });
  window.event('keyup', [0], { code, key });
  for (const m of held.toReversed()) window.event('keyup', [0], { code: modifiers[m][0], key: modifiers[m][1] });
};

assert.equal(pythonRunning(), false, 'Python does not start with the module');
let started = performance.now();
await startPython();
started = performance.now() - started;
assert.ok(pythonRunning());

// Run Script: a Text in the Text Editor, Blender's text.run_script (BPY_run_text) in its area, as the page runs it.
const textArea = window.area(SPACE_TEXT);
textArea.layout(rect, { [RGN_TYPE_WINDOW]: rect });
const run = (source) => {
  const text = blendData().texts.new('script.py');
  text.from_string(source);
  pointerStruct(structFind('Area'), 0, textArea.pointer).spaces.active.text = text;
  textArea.inContext(RGN_TYPE_WINDOW, () => main.invoke('text.run_script', {}, {}));
};
const output = () => blendData().texts.get('out')?.as_string();
// What the page draws after a script's temp_override has the window's screen.
run('import bpy\narea = bpy.context.screen.areas[0]\nwith bpy.context.temp_override(area=area, region=area.regions[0]):\n    pass\n');
assert.ok(textArea.inContext(RGN_TYPE_WINDOW, (C) => contextStruct(C).screen), 'a region drawn after a temp_override has the screen');
run(`import bpy, sys, numpy as np
bpy.ops.mesh.primitive_cube_add(size=2)
mesh = bpy.context.object.data
co = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
mesh.vertices.foreach_get("co", co)
co.shape = (-1, 3)
co[:, 2] += 1.0
mesh.vertices.foreach_set("co", co.ravel())
view = memoryview(mesh.vertices[0].co)
bpy.data.texts.new("out").write(f"{sys.version.split()[0]} {np.__version__} {len(co)} {mesh.vertices[0].co.z:.1f} {view.format}")
`);
assert.equal(output(), '3.13.13 2.3.4 8 0.0 f', 'bpy, numpy, foreach_get and foreach_set, and mathutils buffers in the embedded CPython');
// A memoryview of a mathutils value holds a reference of its own: releasing it leaves the value's count as it was.
blendData().texts.remove(blendData().texts.get('out'));
run(`import bpy, sys, mathutils
counts = []
for value in (mathutils.Vector((1, 2, 3)), mathutils.Matrix(), mathutils.Euler(), mathutils.Quaternion(), mathutils.Color()):
    before = sys.getrefcount(value)
    view = memoryview(value)
    view.release()
    counts.append(sys.getrefcount(value) - before)
bpy.data.texts.new("out").write(str(counts))
`);
assert.equal(output(), '[0, 0, 0, 0, 0]', "a mathutils value's memoryview keeps the value's reference count");

// The page's mathutils (src/python/mathutils.js) gives what Blender's gives, on random and degenerate values: each method
// as Python writes it and as the page's scripts call it.
const { Vector, Matrix, Euler, Quaternion, barycentric_transform, intersect_line_plane, intersect_point_line, box_pack_2d } = await import('../src/python/mathutils.js');
let seed = 7;
const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 4 - 2, several = (count) => Array.from({ length: count }, random);
const zero = [0, 0, 0], unit = [1, 0, 0], ORDERS = ['XYZ', 'XZY', 'YXZ', 'YZX', 'ZXY', 'ZYX'];
const rowsOf = (numbers, columns) => Array.from({ length: numbers.length / columns }, (_, i) => numbers.slice(i * columns, (i + 1) * columns));
const CASES = Array.from({ length: 60 }, (_, i) => ({
  v: [zero, unit][i] ?? several(3), w: [zero, zero, [-1, 0, 0], unit][i] ?? several(3), t: [zero, unit][i] ?? several(3), s: several(4), d: several(2), f: random(), o: ORDERS[i % 6], z: ORDERS[(i * 5 + 1) % 6],
  m: i === 3 ? rowsOf(Array(16).fill(0), 4) : i === 4 ? rowsOf(Array(16).fill(1), 4) : [...rowsOf(several(12), 4), i % 2 ? [0, 0, 0, 1] : several(4)],
  n: i === 3 ? rowsOf(Array(9).fill(0), 3) : i === 5 ? [[1, 2, 3], [2, 4, 6], [1, 0, 1]] : rowsOf(several(9), 3), r: rowsOf(several(12), 4), q: i === 0 ? [0, 0, 0, 0] : several(4), p: several(4), g: rowsOf(several(18), 3),
}));
const METHODS = Object.entries({
  'V(v) + V(w)': ({ v, w }) => v.__add__(w), 'V(v) - V(w)': ({ v, w }) => v.__sub__(w), 'V(v) * f': ({ v, f }) => v.__mul__(f), 'V(v) * V(w)': ({ v, w }) => v.__mul__(w), 'V(v) / f': ({ v, f }) => v.__truediv__(f), '-V(v)': ({ v }) => v.__neg__(),
  'plus(V(v), V(w))': ({ v, w }) => plus(v, w), 'plus(M(m), M(m))': ({ m }) => plus(m, m), 'V(v) == V(w)': ({ v, w }) => v.__eq__(w),
  'V(v) @ V(w)': ({ v, w }) => v.__matmul__(w), 'V(v) @ M(n)': ({ v, n }) => v.__matmul__(n), 'V(v).dot(V(w))': ({ v, w }) => v.dot(w), 'V(v).cross(V(w))': ({ v, w }) => v.cross(w), 'V(d).cross(V(d).yx)': ({ d }) => d.cross(d.toReversed()),
  'V(v).length': ({ v }) => v.py_length, 'V(v).length_squared': ({ v }) => v.length_squared, 'V(v).normalized()': ({ v }) => v.normalized(), 'V(s).normalized()': ({ s }) => s.normalized(), 'V(v).lerp(V(w), f)': ({ v, w, f }) => v.lerp(w, f),
  'V(v).angle(V(w), None)': ({ v, w }) => v.angle(w, null), 'V(v).angle(V(w))': ({ v, w }) => v.angle(w), 'V(v).rotation_difference(V(w))': ({ v, w }) => v.rotation_difference(w), 'V(v).to_4d()': ({ v }) => v.to_4d(), 'V(s).to_2d()': ({ s }) => s.to_2d(),
  'V(s)[-3:]': ({ s }) => s.__getitem__([-3, null, null]), 'V(v).xy': ({ v }) => v.xy, 'V(v)[-1]': ({ v }) => v.__getitem__(-1), 'V(v)[5]': ({ v }) => v.__getitem__(5), 'V(v).to_tuple(2)': ({ v }) => v.to_tuple(2),
  'M(m) @ M(m)': ({ m }) => m.__matmul__(m), 'M(m) @ V(v)': ({ m, v }) => m.__matmul__(v), 'M(m) @ V(s)': ({ m, s }) => m.__matmul__(s), 'M(r) @ M(m)': ({ r, m }) => r.__matmul__(m), 'M(r) @ V(v)': ({ r, v }) => r.__matmul__(v), 'M(n) @ V(v)': ({ n, v }) => n.__matmul__(v),
  'M(m) @ M(n)': ({ m, n }) => m.__matmul__(n), 'M(m) * f': ({ m, f }) => m.__mul__(f), 'M(m) + M(m)': ({ m }) => m.__add__(m), 'M(m).transposed()': ({ m }) => m.transposed(), 'M(r).transposed()': ({ r }) => r.transposed(), 'M(r).to_4x4()': ({ r }) => r.to_4x4(), 'M(r).to_3x3()': ({ r }) => r.to_3x3(),
  'M(m).inverted()': ({ m }) => m.inverted(), 'M(n).inverted()': ({ n }) => n.inverted(), 'M(m).inverted(None)': ({ m }) => m.inverted(null), 'M(r).inverted()': ({ r }) => r.inverted(), 'M(m).determinant()': ({ m }) => m.determinant(), 'M(n).determinant()': ({ n }) => n.determinant(),
  'M(m).normalized()': ({ m }) => m.normalized(), 'M(n).normalized()': ({ n }) => n.normalized(), 'M(m).to_translation()': ({ m }) => m.to_translation(), 'M(m).to_scale()': ({ m }) => m.to_scale(), 'M(n).to_scale()': ({ n }) => n.to_scale(), 'M(m).median_scale': ({ m }) => m.median_scale, 'M(m).is_negative': ({ m }) => m.is_negative,
  'M(n).to_quaternion()': ({ n }) => n.to_quaternion(), 'M(m).to_quaternion()': ({ m }) => m.to_quaternion(), 'M(n).to_euler(o)': ({ n, o }) => n.to_euler(o), 'M(m).to_euler(o, E(v, o))': ({ m, o, v }) => m.to_euler(o, Euler(v, o)), 'M(m).decompose()': ({ m }) => m.decompose(), 'M(m).col[1]': ({ m }) => m.col[1], 'M(m)[2]': ({ m }) => m.__getitem__(2),
  'E(v, o).to_matrix()': ({ v, o }) => Euler(v, o).to_matrix(), 'E(v, o).to_quaternion()': ({ v, o }) => Euler(v, o).to_quaternion(), 'Q(q).to_euler(o)': ({ q, o }) => q.to_euler(o), 'Q(q).to_matrix()': ({ q }) => q.to_matrix(),
  'Q(q) @ Q(p)': ({ q, p }) => q.__matmul__(p), 'Q(q) @ V(v)': ({ q, v }) => q.__matmul__(v), 'Q(q) * f': ({ q, f }) => q.__mul__(f), 'Q(q).dot(Q(p))': ({ q, p }) => q.dot(p), 'Q(q).normalized()': ({ q }) => q.normalized(), 'Q(q).conjugated()': ({ q }) => q.conjugated(), 'Q(q).inverted()': ({ q }) => q.inverted(),
  'Q(q).rotation_difference(Q(p))': ({ q, p }) => q.rotation_difference(p), 'Q(q).to_axis_angle()': ({ q }) => q.to_axis_angle(), 'Q(q).angle': ({ q }) => q.angle, 'Q(v, f)': ({ v, f }) => Quaternion(v, f),
  'after(Q(q), "make_compatible", Q(p))': ({ q, p }) => after(q, 'make_compatible', p), 'after(V(v), "rotate", E(w, o))': ({ v, w, o }) => after(v, 'rotate', Euler(w, o)), 'after(V(v), "rotate", Q(q))': ({ v, q }) => after(v, 'rotate', q), 'after(E(v, o), "rotate", E(w, z))': ({ v, w, o, z }) => after(Euler(v, o), 'rotate', Euler(w, z)),
  'after(E(v, o), "rotate_axis", "Y", f)': ({ v, o, f }) => after(Euler(v, o), 'rotate_axis', 'Y', f), 'after(Q(q), "rotate", E(w, o))': ({ q, w, o }) => after(q, 'rotate', Euler(w, o)), 'after(M(m), "invert_safe")': ({ m }) => after(m, 'invert_safe'), 'after(M(n), "resize_4x4")': ({ n }) => after(n, 'resize_4x4'),
  'M.Rotation(f, 4, "Y")': ({ f }) => Matrix.Rotation(f, 4, 'Y'), 'M.Rotation(f, 3, V(v))': ({ f, v }) => Matrix.Rotation(f, 3, v), 'M.Rotation(f, 2)': ({ f }) => Matrix.Rotation(f, 2), 'M.Translation(V(v))': ({ v }) => Matrix.Translation(v), 'M.Scale(f, 4)': ({ f }) => Matrix.Scale(f, 4),
  'M.Scale(f, 4, V(v))': ({ f, v }) => Matrix.Scale(f, 4, v), 'M.Diagonal(V(s))': ({ s }) => Matrix.Diagonal(s), 'M.LocRotScale(V(v), E(w, o), V(t))': ({ v, w, o, t }) => Matrix.LocRotScale(v, Euler(w, o), t), 'M.LocRotScale(None, Q(q), None)': ({ q }) => Matrix.LocRotScale(null, q, null),
  'G.barycentric_transform(V(v), *[V(x) for x in g])': ({ v, g }) => barycentric_transform(v, ...g), 'G.intersect_line_plane(V(v), V(w), V(t), V(g[0]))': ({ v, w, t, g }) => intersect_line_plane(v, w, t, g[0]), 'G.intersect_point_line(V(v), V(w), V(t))': ({ v, w, t }) => intersect_point_line(v, w, t),
  'G.box_pack_2d([[0, 0, abs(x[0]), abs(x[1])] for x in g])': ({ g }) => box_pack_2d(g.map((x) => [0, 0, Math.abs(x[0]), Math.abs(x[1])])),
});
const { __iadd__: plus } = await import('../src/bl_py/org.transcrypt.__runtime__.js');
const after = (value, method, ...args) => { value[method](...args); return value; };
const flat = (value) => (value == null ? [] : typeof value !== 'object' ? [Number(value)] : value.rowAt ? value.row.flatMap((row) => [...row]) : Array.from(value).flatMap(flat));
const attempt = (fn) => { try { return flat(fn()); } catch { return 'error'; } };
files.set('/tmp/cases.json', strToU8(JSON.stringify([CASES, METHODS.map(([expression]) => expression)])));
run(`import json, mathutils, mathutils.geometry as G
V, M, E, Q = mathutils.Vector, mathutils.Matrix, mathutils.Euler, mathutils.Quaternion
def after(value, method, *args):
    getattr(value, method)(*args)
    return value
def plus(value, other):
    value += other
    return value
def flat(value):
    if value is None:
        return []
    return [float(value)] if isinstance(value, (int, float)) else [x for item in value for x in flat(item)]
def attempt(code, names):
    try:
        return [repr(x) for x in flat(eval(code, globals(), names))]
    except Exception:
        return "error"
cases, methods = json.load(open("/tmp/cases.json"))
codes = [compile(method, method, "eval") for method in methods]
with open("/tmp/results.json", "w") as file:
    json.dump([[attempt(code, {**globals(), **case}) for code in codes] for case in cases], file)
`);
const number = (text) => (text === 'nan' ? NaN : Number(text.replace('inf', 'Infinity')));
const agrees = (mine, theirs) => (mine === 'error' || theirs === 'error' ? mine === theirs
  : mine.length === theirs.length && mine.every((x, i) => { const y = number(theirs[i]); return Object.is(x, y) || Math.abs(x - y) <= 2e-4 * Math.max(1, Math.abs(y)); }));
const wrong = new Map();
JSON.parse(new TextDecoder().decode(files.get('/tmp/results.json'))).forEach((theirs, i) => METHODS.forEach(([expression, method], k) => {
  const { v, w, t, s, d, m, n, r, q, p, g, ...rest } = CASES[i], vectors = [v, w, t, s, d].map((x) => Vector(x)), [mine] = [attempt(() => method({
    ...rest, v: vectors[0], w: vectors[1], t: vectors[2], s: vectors[3], d: vectors[4], m: Matrix(m), n: Matrix(n), r: Matrix(r), q: Quaternion(q), p: Quaternion(p), g: g.map((x) => Vector(x)) }))];
  if (!agrees(mine, theirs[k]) && !wrong.has(expression)) wrong.set(expression, `case ${i}: ${mine} is not ${theirs[k]}`);
}));
assert.deepEqual(Object.fromEntries(wrong), {}, 'mathutils');
['cases', 'results'].forEach((name) => files.delete(`/tmp/${name}.json`));

// A driver whose expression needs Python (not one expr_pylike_eval.cc evaluates), where scripts may run automatically.
run(`import bpy
bpy.context.preferences.filepaths.use_scripts_auto_execute = True
ob = bpy.context.object
driver = ob.driver_add("location", 0).driver
driver.expression = "len(bpy.data.objects) * 10"
bpy.context.view_layer.update()
bpy.data.texts["out"].from_string(f"{ob.location.x:.1f}")
`);
assert.equal(output(), '10.0', "a Python driver evaluates in the module's CPython");

// A script's classes: an operator, a sidebar panel, a function appended to the tree's Add menu, an add-on keymap item.
run(`import bpy
class TEST_OT_hello(bpy.types.Operator):
    bl_idname = "test.hello"
    bl_label = "Hello"
    def execute(self, context):
        context.scene["hello"] = context.scene.get("hello", 0) + 1
        return {'FINISHED'}
class TEST_PT_panel(bpy.types.Panel):
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "Test"
    bl_label = "Test Panel"
    def draw(self, context):
        self.layout.operator("test.hello")
def menu(self, context):
    self.layout.operator("test.hello", text="Hello from CPython")
bpy.utils.register_class(TEST_OT_hello)
bpy.utils.register_class(TEST_PT_panel)
bpy.types.VIEW3D_MT_add.append(menu)
km = bpy.context.window_manager.keyconfigs.addon.keymaps.new("3D View", space_type='VIEW_3D')
km.keymap_items.new("test.hello", 'H', 'PRESS', ctrl=True, shift=True)
bpy.context.window_manager.keyconfigs.update()
`);
const view = window.area(SPACE_VIEW3D);
view.layout(rect, { [RGN_TYPE_WINDOW]: rect, [RGN_TYPE_UI]: { x: 900, y: 0, width: 300, height: 800 } });
const scene = () => blendData().scenes[0];
const hello = () => scene().get('hello') ?? 0;
const { categories } = view.inContext(RGN_TYPE_UI, (C) => regionPanels(C));
assert.ok(categories.includes('Test'), "a panel CPython registered is one of the sidebar's tabs");
assert.ok(JSON.stringify(view.inContext(RGN_TYPE_WINDOW, (C) => menuTree(C, 'VIEW3D_MT_add'))).includes('Hello from CPython'),
  "a function CPython appended to the transpiled tree's Add menu draws in it");
for (const menu of ['TEXT_MT_templates', 'TEXT_MT_templates_py'])
  assert.doesNotMatch(JSON.stringify(view.inContext(RGN_TYPE_WINDOW, (C) => menuTree(C, menu))), /Missing Paths/, `${menu} lists Blender's templates`);
window.event('pointermove', [400, 400]);
press('KeyH', 'h', ['ctrl', 'shift']);
assert.equal(hello(), 1, "the add-on keymap item runs CPython's operator through Blender's window manager");
view.inContext(RGN_TYPE_WINDOW, () => main.invoke('test.hello', {}, {}));
assert.equal(hello(), 2, 'the page runs it by idname');

// What an operator the window allowed runs is its own, as in Blender: a CPython modal operator started by its key runs
// bpy.ops in a modal step (mesh.primitive_cube_add, which the window alone would leave to the page). After every
// return the window's gating is back: the page still gets the keys of operators it runs itself (G).
run(`import bpy
class TEST_OT_modal_add(bpy.types.Operator):
    bl_idname = "test.modal_add"
    bl_label = "Modal Add"
    def invoke(self, context, event):
        context.window_manager.modal_handler_add(self)
        return {'RUNNING_MODAL'}
    def modal(self, context, event):
        if event.type != 'MOUSEMOVE':
            return {'RUNNING_MODAL'}
        bpy.ops.mesh.primitive_cube_add()
        return {'FINISHED'}
bpy.utils.register_class(TEST_OT_modal_add)
km = bpy.context.window_manager.keyconfigs.addon.keymaps.new("3D View", space_type='VIEW_3D')
km.keymap_items.new("test.modal_add", 'J', 'PRESS', ctrl=True, shift=True)
bpy.context.window_manager.keyconfigs.update()
`);
const objectCount = () => blendData().objects.length;
const beforeModal = objectCount();
press('KeyJ', 'j', ['ctrl', 'shift']);
window.event('pointermove', [410, 410]);
assert.equal(objectCount(), beforeModal + 1, "an allowed modal operator's step runs the operators it calls");
const unhandled = window.event('keydown', [0], { code: 'KeyG', key: 'g' }).unhandled;
window.event('keyup', [0], { code: 'KeyG', key: 'g' });
assert.ok(unhandled.length > 0, 'and afterwards an operator the window does not run is left to the page again');

// Install from Disk (Preferences > Add-ons, extensions.package_install_files of Blender's bl_pkg): Blender's invoke opens
// the file browser, here the page's dialog (wm-fileselect.js) giving the file; the operator installs it into the user's
// directory, which the browser keeps, and enables it. A .py is a legacy add-on (the user's scripts/addons), a .zip with
// a blender_manifest.toml an extension (the User Default repository).
// Its modal operator steps on a window timer until the file is in place.
const installFromDisk = async (name, bytes, installed) => {
  setFileChooser({ open: async ({ filter_glob }) => (assert.match(filter_glob, /\*\.py/), { files: [[name, bytes]] }), options: async () => true });
  view.inContext(RGN_TYPE_WINDOW, () => main.invoke('extensions.package_install_files', {}, {}));
  await until(() => files.has(installed) && !window.modalOperator, () => window.tick());
};
await installFromDisk('scatter_cubes.py', readFileSync(new URL('../examples/python/scatter_cubes.py', import.meta.url)), '/user/5.2/scripts/addons/scatter_cubes.py');
run(`import bpy, addon_utils
listed = [m.bl_info["name"] for m in addon_utils.modules() if m.__name__ == "scatter_cubes"]
bpy.data.texts["out"].from_string(f"{listed} {'scatter_cubes' in bpy.context.preferences.addons}")
`);
assert.equal(output(), "['Scatter Cubes'] True", 'the add-on is listed and enabled');
const manifest = 'schema_version = "1.0.0"\nid = "hello_extension"\nversion = "1.0.0"\nname = "Hello Extension"\ntagline = "Says hello"\n'
  + 'maintainer = "Bylonder"\ntype = "add-on"\nblender_version_min = "4.2.0"\nlicense = ["SPDX:GPL-3.0-or-later"]\n';
const extension = `import bpy
class HELLO_OT_extension(bpy.types.Operator):
    bl_idname = "hello.extension"
    bl_label = "Hello Extension"
    def execute(self, context):
        context.scene["extension"] = 1
        return {'FINISHED'}
def register():
    bpy.utils.register_class(HELLO_OT_extension)
def unregister():
    bpy.utils.unregister_class(HELLO_OT_extension)
`;
await installFromDisk('hello_extension.zip', zipSync({ 'hello_extension/blender_manifest.toml': strToU8(manifest), 'hello_extension/__init__.py': strToU8(extension) }),
  '/user/5.2/extensions/user_default/hello_extension/__init__.py');
view.inContext(RGN_TYPE_WINDOW, () => main.invoke('hello.extension', {}, {}));
assert.equal(scene().get('extension'), 1, 'the extension is enabled and its operator runs');
const objects = blendData().objects.length;
view.inContext(RGN_TYPE_WINDOW, () => main.invoke('object.scatter_cubes', { count: 3 }, {}));
assert.equal(blendData().objects.length, objects + 3, "the add-on's operator adds its cubes");
assert.ok(JSON.stringify(view.inContext(RGN_TYPE_WINDOW, (C) => menuTree(C, 'VIEW3D_MT_object'))).includes('Scatter Cubes'), 'and Object lists it');

// The Python Console: a line executed by console.execute (bl_operators/console.py, _console_python).
const consoleArea = window.area(SPACE_CONSOLE);
consoleArea.layout(rect, { [RGN_TYPE_WINDOW]: rect });
consoleArea.draw(RGN_TYPE_WINDOW);
const scrollback = () => [...pointerStruct(structFind('Area'), 0, consoleArea.pointer).spaces.active.scrollback].map((line) => line.body);
assert.ok(scrollback().some((line) => line.startsWith('PYTHON INTERACTIVE CONSOLE 3.13.13')), 'its first draw prints the banner (console.banner)');
window.event('pointermove', [600, 400]);
for (const c of '6*7') window.event('keydown', [0], { code: c === '*' ? 'Digit8' : `Digit${c}`, key: c, text: c });
const { finished } = window.event('keydown', [0], { code: 'Enter', key: 'Enter' });
window.event('keyup', [0], { code: 'Enter', key: 'Enter' });
assert.ok(finished.some(({ idname, undo }) => idname === 'CONSOLE_OT_execute' && undo),
  `the page learns that console.execute finished, though it is not registered for redo (${JSON.stringify(finished)})`);
const lines = scrollback();
assert.ok(lines.includes('42'), `the console prints 6*7 (${lines.slice(-3).join(' | ')})`);
// Every letter is the console's text, though the User Interface keymap has E and I (eyedroppers, Insert Keyframe on a
// button), whose operators the page runs: they pass the key on, and an operator a typed line calls runs.
const keyCode = (c) => (/[a-z]/.test(c) ? `Key${c.toUpperCase()}` : { '.': 'Period', '(': 'Digit9', ')': 'Digit0', '_': 'Minus' }[c]);
const typed = 'bpy.ops.mesh.primitive_cube_add()', objectsBefore = blendData().objects.length;
for (const c of typed) {
  window.event('keydown', [0], { code: keyCode(c), key: c, text: c });
  window.event('keyup', [0], { code: keyCode(c), key: c });
}
press('Enter', 'Enter');
assert.ok(scrollback().some((line) => line.endsWith(typed)), `the console has the typed line (${scrollback().slice(-2).join(' | ')})`);
assert.equal(blendData().objects.length, objectsBefore + 1, 'and its operator added the cube');

console.log(`python: CPython 3.13 and numpy in the module, started in ${Math.round(started)} ms; Run Script, the console, registered classes and Install from Disk of an add-on and an extension work`);
