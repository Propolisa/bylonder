// Blender's Python (bpy_interface.cc): Blender's scripts, transpiled whole (src/bl_py, tools/blender-ui/tree.py), loaded
// and started as Blender starts them, which registers their classes. Bylonder draws and runs those classes by name.
import { loadRNAUI, operatorIdname } from '../makesrna/rna.js';
import { invokeOperator, runOperator, pollOperator, runsOperator, ownsOperator, unavailableReason, onRegister, onUnregister, extendMenus } from '../windowmanager/wm-operators.js';
import { hasOperator as blenderHasOperator, operatorNames, newOperator, blenderModule, blenderMain } from '../bmesh/bmesh-wasm.js';
import { set, __class__, __get__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { registerClass, inPythonContext, contextPointer, setContextPointer, inClassCall, defineAssignedProperties, bindDraws, contextStruct } from './bpy_rna.js';

const { exports: x, withString, cString } = blenderModule;


// Blender's scripts read RNA's enums as they load. Vite serves JSON as a module, without Node's import attribute.
await loadRNAUI(import.meta.env ? () => import('../makesrna/rna-ui.json') : undefined);
await import('../bl_py/__main__.js');
const _bpy = globalThis.__py_modules._bpy;
// The add-ons the Preferences enable (the pose library), loaded once as WM_init loads them
// (wm_init_scripts_extensions_once), with the module's Preferences.
setContextPointer(blenderMain().C);
globalThis.__py_modules['bpy.utils'].load_scripts_extensions();

// bpy.app.build_options as this module is built, by an operator each option adds: Blender's menus leave out what a build
// lacks, where an operator it does not have would end their draw. USD and Alembic stay on: File > Import and Export list
// them with why they do not run (editors/io/io-ops.js).
const BUILD_OPTIONS = { freestyle: 'mesh.mark_freestyle_edge', input_ndof: 'view3d.ndof_all', potrace: 'grease_pencil.trace_image',
  pugixml: 'wm.grease_pencil_export_svg', haru: 'wm.grease_pencil_export_pdf', xr_openxr: 'wm.xr_session_toggle' };
const { build_options } = globalThis.__py_modules['_bpy.app'];
for (const [option, idname] of Object.entries(BUILD_OPTIONS)) build_options[option] = blenderHasOperator(idname);
// Mantaflow is not in the module, though the operators that bake with it register.
build_options.fluid = false;

// An RNA function without self, which Python also calls on the class.
globalThis.__py_modules['_bpy.types'].WindowManager.operator_properties_last = (idname) => contextStruct().window_manager.operator_properties_last(idname);

// bpy.ops (the boundary's _bpy.ops, bpy_operator.cc): an operator Bylonder runs its own way, or any its registry has
// outside Blender's callbacks (a script's, with the scene made current around it), runs in the registry; the others go
// through Blender's WM_operator_call_py in the context Python runs in, so an invoke gets the window's current event and
// a modal operator keeps running in the window. One withheld (operator-policy.json) does not poll. Each returns Blender's
// result set.
const CALL_CONTEXTS = ['INVOKE_DEFAULT', 'INVOKE_REGION_WIN', 'INVOKE_REGION_CHANNELS', 'INVOKE_REGION_PREVIEW', 'INVOKE_AREA', 'INVOKE_SCREEN',
  'EXEC_DEFAULT', 'EXEC_REGION_WIN', 'EXEC_REGION_CHANNELS', 'EXEC_REGION_PREVIEW', 'EXEC_AREA', 'EXEC_SCREEN'];
const STATUS = [[1, 'RUNNING_MODAL'], [2, 'CANCELLED'], [4, 'FINISHED'], [8, 'PASS_THROUGH'], [32, 'INTERFACE']];
const statusSet = (status) => set(STATUS.filter(([bit]) => status & bit).map(([, name]) => name));
const inRegistry = (idname) => ownsOperator(idname) || (!inClassCall() && runsOperator(idname));
globalThis.__bylonder_operators__ = {
  poll(idname, props, context = 'EXEC_DEFAULT') {
    if (inRegistry(idname)) return pollOperator(idname, props);
    return !unavailableReason(idname) && !!withString(idname, (p) => x.bpy_operator_poll(contextPointer(), p, CALL_CONTEXTS.indexOf(context)));
  },
  call(idname, props, context) {
    if (inRegistry(idname)) {
      if (!pollOperator(idname, props)) throw globalThis.RuntimeError(`${idname}.poll() failed, context is incorrect`);
      const at = CALL_CONTEXTS.indexOf(context);
      const result = context.startsWith('INVOKE') ? invokeOperator(idname, props, null, at) : runOperator(idname, props, at);
      return typeof result === 'number' && !ownsOperator(idname) ? statusSet(result) : set([typeof result === 'string' ? result : 'FINISHED']);
    }
    const unavailable = unavailableReason(idname);
    if (unavailable) throw globalThis.RuntimeError(`Operator bpy.ops.${idname} does not run here: ${unavailable}`);
    const op = newOperator(idname, props);
    let status;
    try {
      status = x.bpy_operator_call(contextPointer(), op, CALL_CONTEXTS.indexOf(context));
    } finally {
      x.operator_free(op);
    }
    if (status < 0) throw globalThis.RuntimeError(`Operator bpy.ops.${idname}.poll() failed, context is incorrect`);
    const error = cString(x.bpy_operator_call_error());
    if (error) throw globalThis.RuntimeError(error);
    return statusSet(status);
  },
};

// Registered classes by Blender's idname (VIEW3D_MT_object, PROPERTIES_PT_context_object, OBJECT_OT_...).
export const registered = _bpy.registered;
// bpy.types (its __getattr__) gives registered operators by class name, which are registered by idname.
const { py_get: registeredAs } = registered;
Object.defineProperty(registered, 'py_get', { value(name, ...missing) { return registeredAs.call(this, name in this ? name : operatorIdname(name), ...missing); } });

// Blender's panels, menus, headers, lists, asset shelves and operators become Blender's types in the module, in the order the scripts
// register them, as register_class makes them (bpy_rna.js), so Blender's regions lay them out and its window manager
// runs them.
// Property groups are registered too, before the classes whose properties hold them (node.add_node's NodeSetting), and
// keying sets' types (keyingsets_builtins.py), which keyframe_insert_by_name and the Insert Keyframe menu find by idname.
const REGISTERED_TYPES = /_(PT|MT|HT|UL|AST)_|\./;
const { PropertyGroup, KeyingSetInfo } = globalThis.__py_modules['_bpy.types'];
const isSubclass = (cls, base) => cls === base || (cls?.__bases__ ?? []).some((b) => isSubclass(b, base));
for (const [idname, cls] of Object.entries(registered)) {
  if (!REGISTERED_TYPES.test(idname) && !isSubclass(cls, PropertyGroup) && !isSubclass(cls, KeyingSetInfo)) continue;
  try {
    registerClass(cls, { addition: false });
  } catch (error) {
    console.error(`Python: register_class(${idname}):`, error.__args__?.[0] ?? error);
  }
}
defineAssignedProperties();
// Bylonder's operators Blender has no type for become Blender's operator types, as an add-on's Python operators do:
// Blender's menus and buttons show them, polled and run by Bylonder.
const ownTypes = new Set();
export const isOwnType = (idname) => ownTypes.has(idname);
// One Bylonder lets go of is its add-on's, which registered a type of its own (glTF's importer, once Python runs).
onUnregister((idname) => ownTypes.delete(idname));
onRegister((idname, { description }) => {
  if (ownTypes.has(idname) || blenderHasOperator(idname) || registered[idname] || !/^[a-z0-9_]+\.[a-z0-9_]+$/.test(idname)) return;
  ownTypes.add(idname);
  const [prefix, name] = idname.split('.');
  try {
    registerClass(__class__(`${prefix.toUpperCase()}_OT_${name}`, [globalThis.__py_modules['_bpy.types'].Operator], {
      bl_idname: idname,
      bl_label: idname,
      ...(description && { bl_description: description }),
      poll: () => isOwnType(idname) && pollOperator(idname, {}),
      execute: () => set([runOperator(idname, {}) ?? 'FINISHED']),
    }), { addition: false }); // describeOperators tells which are additions
  } catch (error) {
    console.error(`register_class(${idname}):`, error.__args__?.[0] ?? error);
  }
});
// Menu.append and Menu.prepend of Bylonder's draw functions (appendMenu), on Blender's menu types.
extendMenus((idname, side, draw) => {
  const cls = registered[idname];
  if (!cls) return;
  cls[side](draw);
  bindDraws(cls);
});

// A menu type of Bylonder's, as an add-on registers a Menu: `draw(layout, context)`; `options` are registerClass's.
export function registerMenu(bl_idname, bl_label, draw, options) {
  if (registered[bl_idname]) return;
  registered[bl_idname] = __class__(bl_idname, [globalThis.__py_modules['_bpy.types'].Menu], {
    bl_idname, bl_label,
    get draw() { return __get__(this, (self, context) => draw(self.layout, context)); },
  });
  registerClass(registered[bl_idname], options);
}

// A node tree type of Bylonder's, as an add-on registers a NodeTree: the Node Editor's type, listed in Blender's editor
// type menu.
export function registerNodeTree(bl_idname, bl_label, bl_icon) {
  if (registered[bl_idname]) return;
  registered[bl_idname] = __class__(bl_idname, [globalThis.__py_modules['_bpy.types'].NodeTree], { bl_idname, bl_label, bl_icon });
  registerClass(registered[bl_idname]);
}

const ofKind = (kind) => Object.fromEntries(Object.entries(registered).filter(([idname]) => idname.includes(kind)));
export const menus = ofKind('_MT_');
export const panels = ofKind('_PT_');
export const headers = ofKind('_HT_');

// A module of the tree by its Python name (bl_ui.space_toolsystem_common).
export const module = (name) => globalThis.__py_modules[name];

// Every operator the module has, by its Python idname: Blender's C ones and its Python's, which are Blender's operator
// types too (rna-operator.cc).
export const moduleOperators = () => [...operatorNames(), ...Object.keys(registered).filter((idname) => idname.includes('.'))];

// bpy.context (and bpy.data) for what is drawn or run next, as Blender sets the window manager's context.
export const setContext = (context) => _bpy._context_set(context, context.blend_data ?? null);
