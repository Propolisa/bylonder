// Blender's bpy_rna.cc and bpy_props.cc over the module's RNA (tools/blender-port/wasm/rna-bridge.cc): Blender's data
// and types as Python objects for its transpiled scripts (src/bl_py). A struct is an instance of its bpy.types class whose
// attributes that start with a letter read and write its RNA properties, call its RNA functions or, on a Context, give
// the context's members, as pyrna_struct_getattro gives them; Python's own attributes (methods, class attributes) are
// the class's. A registered class (Panel, Menu, Header, UIList, ...) becomes an RNA type whose functions Blender's code
// calls back here (bpy_class_call), on an instance of the class over the struct Blender passes.
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { provided } from '../port/wasm.js';
import { set, tuple, bool, float, dict, AttributeError, py_TypeError, ValueError, KeyError, IndexError, __get__, __pyexcept__ } from '../bl_py/org.transcrypt.__runtime__.js';
import { Matrix, fromRNA, isEulerOrder, isMath, isMatrix, own } from './mathutils.js';
import { blenderOnly } from '../windowmanager/blender-only.js';
import { setEnumValue } from '../makesrna/rna.js';

const { exports: x } = blenderModule;
const encoder = new TextEncoder(), decoder = new TextDecoder();

// PropertyType, FunctionFlag, ParameterFlag and bpy_property_info's flags (RNA_types.hh, rna-bridge.cc).
const MATRIX = 25;
const BOOLEAN = 0, INT = 1, FLOAT = 2, STRING = 3, ENUM = 4, POINTER = 5, COLLECTION = 6;
const FUNC_NO_SELF = 1, FUNC_REGISTER_OPTIONAL = 32 | 64;
const PARM_REQUIRED = 1, PARM_OUTPUT = 2;
const PROP_REGISTER_OPTIONAL = 16 | 32;
const INFO_ENUM_FLAG = 1, INFO_EDITABLE = 2, INFO_DYNAMIC = 8, INFO_NEVER_NULL = 16;

// ---- The module's memory: strings in a block reused by nested calls in turn, numbers in a scratch array, structs
// from bpy_out.
const ARENA = 1 << 16;
const arena = x.malloc(ARENA) >>> 0;
let arenaTop = 0;
function withText(texts, fn) {
  const mark = arenaTop, own = [];
  const pointers = texts.map((text) => {
    const bytes = encoder.encode(String(text) + '\0');
    let p;
    if (arenaTop + bytes.length <= ARENA) {
      p = arena + arenaTop;
      arenaTop += (bytes.length + 7) & ~7;
    } else own.push((p = x.malloc(bytes.length) >>> 0));
    new Uint8Array(x.memory.buffer, p >>> 0, bytes.length).set(bytes);
    return p;
  });
  try {
    return fn(...pointers);
  } finally {
    arenaTop = mark;
    own.forEach((p) => x.free(p));
  }
}
const cString = (pointer) => {
  if (!pointer) return null;
  const bytes = new Uint8Array(x.memory.buffer, pointer >>> 0);
  return decoder.decode(bytes.slice(0, bytes.indexOf(0)));
};
let numbersCapacity = 64, numbersPointer = x.malloc(8 * numbersCapacity) >>> 0;
const numbers = () => new Float64Array(x.memory.buffer, numbersPointer >>> 0, numbersCapacity);
function ensureNumbers(length) {
  if (length <= numbersCapacity) return;
  x.free(numbersPointer);
  numbersCapacity = Math.max(length, 2 * numbersCapacity);
  numbersPointer = x.malloc(8 * numbersCapacity) >>> 0;
}
const outPointer = x.bpy_out() >>> 0;
const out = () => new Uint32Array(x.memory.buffer, outPointer >>> 0, 5);
const outStruct = () => { const o = out(); return [o[0], o[1], o[2]]; };

// The context RNA calls and updates run in (BPY_context_get), set by whoever draws or runs Python. With nothing else
// set, bpy.context and bpy.data are this context's, as Blender's window manager context is.
let C = 0;
const bpy = () => globalThis.__py_modules?._bpy;
export function setContextPointer(pointer) {
  C = pointer;
  const _bpy = bpy();
  if (_bpy) [_bpy._contexts[0], _bpy._datas[0]] = [contextStruct(C), blendData(C)];
}
export const contextPointer = () => C;

// fn() with bpy.context and bpy.data those of the context C (bpy_context_set), for Python run or drawn in it.
export function inPythonContext(CPointer, fn) {
  const previous = C, _bpy = bpy();
  C = CPointer >>> 0;
  _bpy?._context_push(contextStruct(C), blendData(C));
  try {
    return fn();
  } finally {
    _bpy?._context_pop();
    C = previous;
  }
}

// Transcrypt renames Python names its runtime uses (type becomes py_metatype, others take a py_ prefix).
const rnaName = (key) => (key === 'py_metatype' ? 'type' : key.replace(/^py_/, ''));

// ---- Types.
const identifiers = new Map();
// A type is gone: another may get its address, and its structs those of this one's.
provided.bpy_struct_free = (type) => {
  type >>>= 0;
  for (const known of [identifiers, properties, functions, classOfType]) known.delete(type);
  for (const key of live.keys()) if (key.startsWith(`${type}:`)) live.delete(key);
};
// Only of a type Blender lists: those it makes for a node group's inputs (geometry_nodes_srna.cc) are freed when the
// group changes, and what is known of one would be read of another at its address.
export function structIdentifier(type) {
  if (identifiers.has(type)) return identifiers.get(type);
  const name = cString(x.bpy_struct_identifier(type));
  if (structFind(name) === type) identifiers.set(type, name);
  return name;
}
const isListed = (type) => identifiers.has(type) || (structIdentifier(type), identifiers.has(type));
export const structFind = (name) => withText([name], (p) => x.rna_struct_find(p) >>> 0);
const baseOf = (type) => x.bpy_struct_base(type) >>> 0;
const isKindOf = (type, name) => !!type && (structIdentifier(type) === name || isKindOf(baseOf(type), name));
// A struct's type and its bases, by identifier (Object, ID).
export function structNames(value) {
  const names = [];
  for (let type = pointerOf(value)?.[0]; type; type = baseOf(type)) names.push(structIdentifier(type));
  return names;
}

// Registered classes by the id their type's extension keeps, each class's type and each type's class. A type's Python
// slots (StructRNA.py_type) are CPython's, as in Blender.
const classes = [null];
const typeOfClass = new Map(), classOfType = new Map();
const bpyTypes = () => globalThis.__py_modules?.['_bpy.types'] ?? {};
// The class of a struct of `type`: its registered class, else the bpy.types class of its type or nearest base.
function classOf(type) {
  if (classOfType.has(type)) return classOfType.get(type);
  if (adopted.has(structIdentifier(type))) return adopted.get(structIdentifier(type));
  for (let t = type; t; t = baseOf(t)) {
    const cls = Object.hasOwn(bpyTypes(), structIdentifier(t)) && bpyTypes()[structIdentifier(t)];
    if (cls) return cls;
  }
  return bpyTypes().bpy_struct ?? Object;
}

// Properties and functions by type and name; found ones are kept (a type's own do not change once registered).
const properties = new Map(), functions = new Map(), functionInfos = new Map();
function findProperty([type, id, data], name) {
  const known = properties.get(type)?.get(name);
  if (known) return known;
  const prop = withText([name], (p) => x.bpy_property(type, id, data, p) >>> 0);
  if (prop && isListed(type)) (properties.get(type) ?? properties.set(type, new Map()).get(type)).set(name, prop);
  return prop;
}
function findFunction(type, name) {
  const byName = functions.get(type), known = byName?.get(name);
  if (known !== undefined) return known;
  const func = withText([name], (p) => x.bpy_function(type, p) >>> 0);
  if (isListed(type)) (byName ?? functions.set(type, new Map()).get(type)).set(name, func);
  return func;
}
// One a registered type may define has no code of its own, and is no attribute (NodeTree.valid_socket_type).
const hasFunction = (type, name) => { const func = findFunction(type, name); return !!func && functionInfo(func).defined; };
const functionInfo = (func) => functionInfos.get(func) ?? functionInfos.set(func, JSON.parse(cString(x.bpy_function_info(func)))).get(func);

// A property's type with its subtype, array length, flags and the struct it holds.
function propertyInfo([type, id, data], prop) {
  const kind = x.bpy_property_info(type, id, data, prop);
  const [subtype, length, flags, struct, width] = out();
  return { kind, subtype, length, flags, struct, width };
}

// ---- Structs (pyrna_struct_CreatePyObject): one object per struct while it is in use, so identity holds.
const POINTER_RNA = Symbol('PointerRNA');
export const pointerOf = (struct) => struct?.[POINTER_RNA] ?? null;
const live = new Map();
// A PointerRNA is its owner ID, type and data: an evaluated copy at an address an earlier one had is another struct.
const keyOf = (type, id, data) => `${type}:${id}:${data}`;
const finalizer = new FinalizationRegistry((key) => { if (!live.get(key)?.deref()) live.delete(key); });

export function struct(type, id, data) {
  if (!data) return null;
  [type, id, data] = [type >>> 0, id >>> 0, data >>> 0];
  const key = keyOf(type, id, data), existing = live.get(key)?.deref();
  if (existing) return existing;
  const cls = classOf(type);
  const target = Object.create(cls, { __class__: { value: cls, enumerable: true, writable: true } });
  target[POINTER_RNA] = [type, id, data];
  const proxy = new Proxy(target, structHandler);
  target.__proxy__ = proxy;
  live.set(key, new WeakRef(proxy));
  finalizer.register(proxy, key);
  return proxy;
}
const fromOut = () => struct(...outStruct());

// Context members (CTX_data_get), as pyrna_struct_getattro gives them; undefined for a name that is not one.
function contextMember(C, name) {
  const kind = withText([name], (p) => x.bpy_context_member(C, p));
  switch (kind) {
    case -1: return null;
    case 1: return fromOut();
    case 2: return Array.from({ length: x.bpy_context_length() }, (_, i) => { x.bpy_context_item(i); return fromOut(); });
    case 4: return cString(x.bpy_context_string()) || null;
    case 5: return x.bpy_context_int();
    case 3: return null;
    default: return undefined;
  }
}

// A property's value from a path (path_resolve): coerced to its Python value, or its element at an index.
function resolvePath(ptr, path) {
  const kind = withText([path], (p) => x.bpy_path_resolve(...ptr, p));
  if (!kind) throw ValueError(`${structIdentifier(ptr[0])}.path_resolve("${path}") could not be resolved`);
  const owner = outStruct(), [, , , prop, index] = out();
  if (kind === 1) return struct(...owner);
  const value = propertyGet(owner, prop);
  return index !== 0xffffffff && value?.__getitem__ ? value.__getitem__(index) : value;
}
const enumItemsOf = ([type, id, data], prop) => JSON.parse(cString(x.bpy_enum_items(C, type, id, data, prop))).filter((item) => item?.[0]);
// A custom property (an RNA path ending in `["key"]`) as Python's subscript reads it, the IDProperty's own value: an
// enum's item value, not its identifier.
function customValue(ptr, path) {
  const value = resolvePath(ptr, path);
  if (typeof value !== 'string' || !path.endsWith('"]') || !withText([path], (p) => x.bpy_path_resolve(...ptr, p))) return value;
  const owner = outStruct(), [, , , prop] = out();
  return propertyInfo(owner, prop).kind === ENUM ? enumItemsOf(owner, prop).find((item) => item[0] === value)?.[4] ?? value : value;
}
/** The value at an RNA path from bpy.data, a custom property's as its IDProperty holds it. */
export const dataPathValue = (path) => customValue(pointerOf(blendData()), path);
/** An enum property's items as its items callback gives them in context: [identifier, name, description, icon, value]. */
export function enumItems(struct, path) {
  withText([path], (p) => x.bpy_path_resolve(...pointerOf(struct), p));
  const owner = outStruct(), [, , , prop] = out();
  return enumItemsOf(owner, prop);
}
// The RNA type of a struct's custom property (`FLOAT` also when it holds a whole number), or null.
export function customPropertyType(struct, key) {
  const ptr = pointerOf(struct);
  if (!ptr || !withText([quoted(key)], (p) => x.bpy_path_resolve(...ptr, p))) return null;
  const owner = outStruct(), [, , , prop] = out(), { kind } = propertyInfo(owner, prop);
  return kind === FLOAT ? 'FLOAT' : kind === INT ? 'INT' : kind === BOOLEAN ? 'BOOLEAN' : null;
}
/** The RNA subtype (PropertySubType's value) of a struct's custom property, or null. */
export function customPropertySubtype(struct, key) {
  const ptr = pointerOf(struct);
  if (!ptr || !withText([quoted(key)], (p) => x.bpy_path_resolve(...ptr, p))) return null;
  const owner = outStruct(), [, , , prop] = out();
  return propertyInfo(owner, prop).subtype;
}
/** Writes a struct's numeric custom property (`struct["key"] = value`, which a JS class cannot hook). */
export function setCustomProperty(struct, key, value) {
  const ptr = pointerOf(struct);
  if (!ptr || !withText([quoted(key)], (p) => x.bpy_path_resolve(...ptr, p))) throw KeyError(`bpy_struct[key]: key "${key}" not found`);
  const owner = outStruct(), [, , , prop] = out(), { kind, flags } = propertyInfo(owner, prop);
  writeProperty(owner, prop, kind, flags, value, -1);
}
const idpropKeys = (ptr) => JSON.parse(cString(x.bpy_idprop_keys(...ptr)));
// Those a listing shows: not what links Bylonder's objects to Main's (main-view.js PROPERTIES).
const listedKeys = (ptr) => idpropKeys(ptr).filter((key) => !key.startsWith('bylonder_'));
// A custom property from Python's value, in the JSON Blender keeps ID properties in (idprop_serialize.cc). `float` says a
// whole number is one, which JS cannot tell.
const isFloat = (value) => value?.__class__ === float || (typeof value === 'number' && (!Number.isInteger(value) || Math.abs(value) > 0x7fffffff));
// As JSON numbers that read as floats (`3.0`, `1.0e+21`); the module's parser stops at what is no number.
const floatText = (value) => {
  const number = Math.max(-Number.MAX_VALUE, Math.min(Number.MAX_VALUE, Number.isNaN(+value) ? 0 : +value)), text = String(number);
  return /[.e]/.test(text) ? text.replace(/^(-?\d+)e/, '$1.0e') : `${text}.0`;
};
function idpropJSON(name, value) {
  const entry = (type, text, subtype) => `{"name":${JSON.stringify(name)},"type":"IDP_${type}"${subtype ? `,"subtype":"IDP_${subtype}"` : ''},"value":${text}}`;
  if (typeof value === 'string') return entry('STRING', JSON.stringify(value));
  if (typeof value === 'boolean') return entry('BOOL', value);
  if (isFloat(value)) return entry('DOUBLE', floatText(value));
  if (typeof value === 'number') return entry('INT', value);
  if (value?.__class__ === dict) return entry('GROUP', `[${value.py_items().map(([key, item]) => idpropJSON(String(key), item)).join()}]`);
  const list = typeof value?.[Symbol.iterator] === 'function' ? Array.from(value) : null;
  if (list?.every((item) => typeof item === 'number' || typeof item === 'boolean' || isFloat(item))) {
    const floats = isMath(value) || list.some(isFloat);
    return entry('ARRAY', `[${list.map(floats ? floatText : Number).join()}]`, floats ? 'DOUBLE' : 'INT');
  }
  throw py_TypeError(`invalid id-property type ${value?.__class__?.__name__ ?? typeof value} not supported`);
}
function idpropSet(ptr, key, value) {
  const id = pointerOf(value), numbers = typeof value === 'number' || (Array.isArray(value) && value.every((item) => typeof item === 'number'));
  // A whole number given to a float property stays a float, which JS cannot tell.
  if (numbers && customPropertyType(struct(...ptr), key) === 'FLOAT') value = asFloats(value);
  if (!withText([key, id ? '' : `[${idpropJSON(key, value)}]`], (name, json) => x.bpy_idprop_set(...ptr, name, json, id ? id[1] : 0))) throw py_TypeError(`${structIdentifier(ptr[0])}["${key}"] cannot be set`);
}
// IDPropertyUIManager (idprop_py_ui_api.cc): a custom property's limits, default and description.
function idpropUI(ptr, key) {
  const read = () => cString(withText([key], (name) => x.bpy_idprop_ui_get(...ptr, name)));
  if (read() === null) throw py_TypeError(`IDProperty "${key}" does not support UI data`);
  const write = (json) => withText([key, json ?? ''], (name, text) => x.bpy_idprop_ui_update(...ptr, name, json == null ? 0 : text));
  return {
    as_dict: () => dict(JSON.parse(read())),
    py_clear: () => write(null),
    py_update(...args) {
      const { keywords } = pythonArguments(args), values = Object.fromEntries(Object.entries(keywords).map(([name, value]) => [name.replace(/^py_/, ''), value]));
      // Only a float has a precision: a whole number given for one became an int, which Python's float would not.
      if (values.precision != null && customPropertyType(struct(...ptr), key) === 'INT') idpropSet(ptr, key, asFloats(customValue(ptr, quoted(key))));
      write(JSON.stringify(values, (name, value) => (value === null || value === undefined ? undefined : value instanceof Number ? value.valueOf() : value)));
    },
    update_from: (other) => write(JSON.stringify(other.as_dict())),
  };
}
const pyFloat = (value) => Object.assign(new Number(value), { __class__: float });
const asFloats = (value) => (typeof value === 'number' ? pyFloat(value) : Array.from(value, pyFloat));
const quoted = (key) => `["${String(key).replace(/["\\]/g, '\\$&')}"]`;

// bpy_struct's own methods (bpy_rna.cc's pyrna_struct_methods), under the class's: custom properties by key, paths and
// whether a property is set.
const STRUCT_METHODS = {
  path_resolve: (ptr) => (path) => resolvePath(ptr, path),
  is_property_set: (ptr) => (name) => { const prop = findProperty(ptr, name); return !!prop && x.bpy_property_is_set(...ptr, prop); },
  is_property_readonly: (ptr) => (name) => { const prop = findProperty(ptr, name); return !prop || !(propertyInfo(ptr, prop).flags & INFO_EDITABLE); },
  property_unset: (ptr) => (name) => { const prop = findProperty(ptr, name); if (prop) x.bpy_property_unset(...ptr, prop); },
  path_from_id: (ptr) => (name) => cString(x.bpy_path_from_id(...ptr, name ? findProperty(ptr, name) : 0)),
  as_pointer: (ptr) => () => ptr[2],
  id_data: (ptr) => (ptr[1] ? idStruct(ptr[1]) : null),
  keys: (ptr) => () => listedKeys(ptr),
  values: (ptr) => () => listedKeys(ptr).map((key) => customValue(ptr, quoted(key))),
  items: (ptr) => () => listedKeys(ptr).map((key) => tuple([key, customValue(ptr, quoted(key))])),
  get: (ptr) => (key, fallback = null) => (idpropKeys(ptr).includes(key) ? customValue(ptr, quoted(key)) : fallback),
  __getitem__: (ptr) => (key) => { if (!idpropKeys(ptr).includes(key)) throw KeyError(`bpy_struct[key]: key "${key}" not found`); const value = customValue(ptr, quoted(key)); return typeof value === 'number' && Number.isInteger(value) && customPropertyType(struct(...ptr), key) === 'FLOAT' ? pyFloat(value) : value; },
  __setitem__: (ptr) => (key, value) => idpropSet(ptr, key, value),
  pop: (ptr) => (key, ...fallback) => {
    if (!idpropKeys(ptr).includes(key)) { if (fallback.length) return fallback[0]; throw KeyError(`key "${key}" not found`); }
    const value = customValue(ptr, quoted(key));
    withText([key], (name) => x.bpy_idprop_remove(...ptr, name));
    return value;
  },
  is_property_overridable_library: (ptr) => (name) => !!withText([name], (p) => x.bpy_property_overridable(...ptr, p)),
  property_overridable_library_set: (ptr) => (name, value) => !!withText([name], (p) => x.bpy_property_overridable_set(...ptr, p, !!value)),
  // bpy_struct.keyframe_insert (bpy_rna_anim.cc), its path from the struct's ID.
  keyframe_insert: (ptr) => (...args) => {
    const { positional, keywords } = pythonArguments(args), { data_path, index = -1, frame = NaN, group, options, keytype } = keywords;
    const within = ptr[1] === ptr[2] ? '' : cString(x.bpy_path_from_id(...ptr, 0)), path = positional[0] ?? data_path;
    if (!ptr[1] || within === null) throw py_TypeError('bpy_struct.keyframe_insert(): this struct has no path to a data-block');
    return withText([within ? `${within}${path.startsWith('[') ? '' : '.'}${path}` : path, group ?? '', Array.from(options ?? []).join('\n'), keytype ?? 'KEYFRAME'],
      (full, name, flags, type) => x.bpy_keyframe_insert(C, ptr[1], full, positional[1] ?? index, positional[2] ?? frame, name, flags, type)) > 0;
  },
  id_properties_ui: (ptr) => (key) => idpropUI(ptr, key),
  __contains__: (ptr) => (key) => idpropKeys(ptr).includes(key),
  __eq__: (ptr) => (other) => { const o = pointerOf(other); return !!o && o[0] === ptr[0] && o[2] === ptr[2]; },
  __ne__: (ptr) => (other) => { const o = pointerOf(other); return !o || o[0] !== ptr[0] || o[2] !== ptr[2]; },
  __hash__: (ptr) => () => ptr[2],
};

// Context.temp_override(window=..., object=..., ...), a context manager (bpy_rna_context.cc, context-override.cc).
function tempOverride(CPointer, args) {
  const members = Object.entries(pythonArguments(args).keywords).filter(([name]) => name !== '__kwargtrans__');
  const add = (name, value, collection) => withText([rnaName(name)], (p) => x.bpy_context_override_add(CPointer, p, ...(pointerOf(value) ?? [0, 0, 0]), collection));
  return {
    __enter__() {
      x.bpy_context_override_push(CPointer);
      const order = ['window', 'screen', 'area', 'region'];
      for (const [name, value] of members.sort(([a], [b]) => (order.indexOf(a) + 5) % 5 - (order.indexOf(b) + 5) % 5)) {
        if (!Array.isArray(value)) add(name, value, false);
        else if (value.length) value.forEach((item) => add(name, item, true));
        else add(name, null, true);
      }
    },
    __exit__() { x.bpy_context_override_pop(CPointer); return false; },
  };
}
// bpy.data.libraries.load(filepath, link=..., ...), a context manager (library-load-api.cc): what the file holds by
// collection, and lists of the names to load, which become their data-blocks when it ends.
const LOAD_OPTIONS = ['link', 'pack', 'relative', 'set_fake', 'recursive', 'reuse_local_id', 'clear_asset_data'];
function libraryLoad(args) {
  const { positional, keywords } = pythonArguments(args), filepath = String(positional[0] ?? keywords.filepath);
  const options = LOAD_OPTIONS.reduce((bits, name, i) => bits | (keywords[name] ? 1 << i : 0), 0);
  let wanted;
  return {
    __enter__() {
      const names = cString(withText([filepath], (path) => x.bpy_library_names(path, !!keywords.assets_only)));
      if (names === null) throw globalThis.OSError(`load: ${filepath} failed to open blend file`);
      const held = JSON.parse(names);
      wanted = Object.fromEntries(Object.keys(held).map((collection) => [collection, []]));
      return tuple([held, wanted]);
    },
    __exit__(raised) {
      if (raised) return false;
      const asked = Object.entries(wanted).flatMap(([collection, names]) => Array.from(names, (name) => `${collection}\t${name}`));
      const loaded = asked.length ? withText([filepath, asked.join('\n')], (path, names) => x.bpy_library_load(C, path, names, options)) : 0;
      const ids = Array.from(new Uint32Array(x.memory.buffer, loaded >>> 0, asked.length)), all = ids.map((id) => id && idStruct(id));
      for (const [collection, names] of Object.entries(wanted)) wanted[collection] = Array.from(names, () => all.shift() || null);
      return false;
    },
  };
}
const isContext = (ptr) => structIdentifier(ptr[0]) === 'Context';
// An operator's own properties read and written on the operator, as _bpy_types.Operator's __getattribute__ and
// __setattr__ give them (Transcrypt has neither hook).
const operatorTypes = new Map();
// Menus, panels and headers, whose draw functions CPython can add to (python.cc python_draw_added).
const uiTypes = new Map();
const isUI = (type) => uiTypes.get(type) ?? uiTypes.set(type, ['Menu', 'Panel', 'Header'].some((base) => x.bpy_struct_is_a(type, structFind(base)))).get(type);
const isOperator = (type) => operatorTypes.get(type) ?? operatorTypes.set(type, x.bpy_struct_is_a(type, structFind('Operator'))).get(type);
const propertiesTypes = new Map();
const isOperatorProperties = (type) => propertiesTypes.get(type) ?? propertiesTypes.set(type, x.bpy_struct_is_a(type, structFind('OperatorProperties'))).get(type);
function operatorProperty(ptr, name) {
  if (!isOperator(ptr[0])) return null;
  const properties = pointerOf(propertyGet(ptr, findProperty(ptr, 'properties')));
  const prop = properties && findProperty(properties, name);
  return prop ? [properties, prop] : null;
}

const structHandler = {
  get(target, key, receiver) {
    if (typeof key !== 'string' || (key.startsWith('_') && !(key in STRUCT_METHODS))) return Reflect.get(target, key, receiver);
    const ptr = target[POINTER_RNA], name = rnaName(key);
    // pyrna_struct_repr, which JS compares the structs of a sorted list by.
    if (key === 'toString') return () => `<bpy_struct, ${structIdentifier(ptr[0])} at ${ptr[2]}>`;
    if (!key.startsWith('_')) {
      const own = operatorProperty(ptr, name);
      if (own) return propertyGet(...own);
      const prop = findProperty(ptr, name);
      if (prop) return propertyGet(ptr, prop);
      const func = findFunction(ptr[0], name);
      if (func && functionInfo(func).defined) return (...args) => callFunction(ptr, func, args);
      if (isContext(ptr)) {
        if (name === 'temp_override') return (...args) => tempOverride(ptr[2], args);
        const member = contextMember(ptr[2], name);
        if (member !== undefined) return member;
      }
      if (name === 'bl_rna') return structRna(ptr[0]);
      if (name === 'load' && structIdentifier(ptr[0]) === 'BlendDataLibraries') return (...args) => libraryLoad(args);
    }
    if (key in target || !(name in STRUCT_METHODS)) return Reflect.get(target, key, receiver);
    return STRUCT_METHODS[name](ptr);
  },
  set(target, key, value, receiver) {
    if (typeof key === 'string' && !key.startsWith('_')) {
      const ptr = target[POINTER_RNA], prop = findProperty(ptr, rnaName(key));
      const own = operatorProperty(ptr, rnaName(key)) ?? (prop && [ptr, prop]);
      if (own) {
        propertySet(...own, value, rnaName(key));
        return true;
      }
    }
    if (!Reflect.set(target, key, value, receiver)) throw AttributeError(`bpy_struct: attribute "${key}" from "${structIdentifier(target[POINTER_RNA][0])}" is read-only`);
    return true;
  },
  has(target, key) {
    if (typeof key !== 'string' || key.startsWith('_') || key in target) return key in target || key in STRUCT_METHODS;
    const ptr = target[POINTER_RNA], name = rnaName(key);
    return !!findProperty(ptr, name) || !!operatorProperty(ptr, name) || hasFunction(ptr[0], name) || name in STRUCT_METHODS
      || (isContext(ptr) && contextMember(ptr[2], name) !== undefined);
  },
};

// The struct's own RNA, as `bl_rna` and `rna_type` give it.
export const structRna = (type) => struct(structFind('Struct'), 0, type);
const itemValues = new Map();
setEnumValue((name, property, identifier) => {
  const key = `${name}.${property}`;
  if (!itemValues.has(key)) {
    const type = structFind(name), prop = type ? structRna(type).properties.get(property) : null;
    itemValues.set(key, new Map([...(prop?.enum_items ?? [])].map((item) => [item.identifier, item.value])));
  }
  return itemValues.get(key).get(identifier) ?? null;
});

// ---- Properties (pyrna_prop_to_py, pyrna_py_to_prop).
function readNumbers([type, id, data], prop, length) {
  ensureNumbers(Math.max(length, 1));
  const n = x.bpy_numbers_get(type, id, data, prop, numbersPointer, numbersCapacity);
  return Array.from(numbers().subarray(0, n));
}
function propertyGet(ptr, prop) {
  const { kind, length, flags } = propertyInfo(ptr, prop);
  const [type, id, data] = ptr;
  switch (kind) {
    case BOOLEAN: case INT: case FLOAT: {
      // A dynamic array (a Hook's vertex indices) is an array when it is empty too.
      if (length || flags & INFO_DYNAMIC) return propArray(ptr, prop);
      const [value] = readNumbers(ptr, prop, 1);
      return kind === BOOLEAN ? !!value : value;
    }
    case STRING: return cString(x.bpy_string_get(type, id, data, prop));
    case ENUM: {
      const text = cString(x.bpy_enum_get(C, type, id, data, prop));
      return flags & INFO_ENUM_FLAG ? set(text ? text.split(',') : []) : text;
    }
    case POINTER: return x.bpy_pointer_get(type, id, data, prop) ? fromOut() : null;
    case COLLECTION: return propCollection(ptr, prop);
  }
  return null;
}

// A number, or a sequence of them, nested or not; None is false.
const numberList = (value) => (value == null || typeof value === 'number' || typeof value === 'boolean' ? [Number(value ?? 0)]
  : Array.from(value).flat(Infinity).map(Number));
// Python's rows for a matrix, which RNA keeps column by column.
const rnaRows = (value, subtype) => ((subtype & 0xffff) === MATRIX && Array.isArray(value) && !isMatrix(value) && Array.isArray(value[0]) ? Matrix(value) : value);
const enumText = (value) => (typeof value === 'string' ? value : Array.from(value).join(','));

function propertySet(ptr, prop, value, name) {
  const { kind, flags } = propertyInfo(ptr, prop);
  if (!(flags & INFO_EDITABLE)) throw AttributeError(`bpy_struct: attribute "${name}" from "${structIdentifier(ptr[0])}" is read-only`);
  writeProperty(ptr, prop, kind, flags, value, -1);
}
// The context a value's update runs in; none for the operator properties a draw gives its buttons, whose update the
// module answers with a redraw of the whole window, and so with the next draw.
let drawing = 0, quiet = false;
// fn() with what it sets telling nobody (a theme's setting given back within a draw).
export function withoutUpdates(fn) {
  const outer = quiet;
  quiet = true;
  try {
    return fn();
  } finally {
    quiet = outer;
  }
}
function writeProperty([type, id, data], prop, kind, flags, value, index) {
  const updates = quiet || (drawing && isOperatorProperties(type)) ? 0 : C;
  switch (kind) {
    case BOOLEAN: case INT: case FLOAT: {
      const list = numberList(rnaRows(value, propertyInfo([type, id, data], prop).subtype));
      ensureNumbers(list.length);
      numbers().set(list);
      x.bpy_numbers_set(updates, type, id, data, prop, index, numbersPointer, list.length);
      return;
    }
    case STRING: withText([value ?? ''], (p) => x.bpy_string_set(updates, type, id, data, prop, p)); return;
    case ENUM:
      // A custom enum is set by its item value too, as Python's subscript sets its IDProperty.
      if (typeof value === 'number') value = enumItemsOf([type, id, data], prop).find((item) => item[4] === value)?.[0] ?? String(value);
      // Items made for a context are found with it only. No item is a value of a flag's set alone.
      if ((!enumText(value) && !(flags & INFO_ENUM_FLAG)) || !withText([enumText(value)], (p) => x.bpy_enum_set(updates, type, id, data, prop, p) || (!updates && x.bpy_enum_set(C, type, id, data, prop, p)))) {
        throw py_TypeError(`bpy_struct: item.attr = val: enum "${value}" not found in ${cString(x.bpy_property_identifier(prop))}`);
      }
      return;
    case POINTER: {
      const [vtype, vid, vdata] = pointerOf(value) ?? [0, 0, 0];
      if (value != null && !pointerOf(value)) throw py_TypeError('bpy_struct: expected a bpy_struct');
      x.bpy_pointer_set(updates, type, id, data, prop, vtype, vid, vdata);
      return;
    }
    default:
      throw AttributeError('bpy_struct: a collection cannot be assigned');
  }
}

// Array properties (bpy_prop_array): the values when read, an element's set written through; vectors and colors
// also by letter, as mathutils gives them.
const LETTERS = ['xyzw', 'rgba'];
const eulerOrder = (ptr) => { const prop = findProperty(ptr, 'rotation_mode'), order = prop && propertyGet(ptr, prop); return isEulerOrder(order) ? order : 'XYZ'; };
// A mathutils value of the property (a Vector, Matrix, Euler, Quaternion or Color), written through when it changes; its
// numbers set by index from JS too.
function mathValue(ptr, prop, value) {
  own(value, (now, index = -1) => writeProperty(ptr, prop, FLOAT, 0, index < 0 ? now : now[index], index));
  return new Proxy(value, {
    get: (target, key) => { const member = Reflect.get(target, key, target); return typeof member === 'function' && key !== '__class__' && key !== 'constructor' ? member.bind(target) : member; },
    set(target, key, number) {
      if (typeof key === 'string' && /^\d+$/.test(key)) target.put(+key, number);
      else Reflect.set(target, key, number, target);
      return true;
    },
  });
}
function propArray(ptr, prop) {
  const { kind, subtype, length, width } = propertyInfo(ptr, prop);
  const math = kind === FLOAT && length && fromRNA(readNumbers(ptr, prop, length), subtype, () => eulerOrder(ptr));
  if (math) return mathValue(ptr, prop, math);
  const values = length ? readNumbers(ptr, prop, length).map((v) => (kind === BOOLEAN ? !!v : v)) : [];
  const setIndex = (i, value) => {
    writeProperty(ptr, prop, kind, 0, value, i);
    values[i] = kind === BOOLEAN ? !!value : value;
  };
  const low = subtype & 0xffff, letters = low === 20 || low === 30 ? LETTERS[1] : LETTERS[0];
  const item = (i) => {
    const index = i < 0 ? values.length + i : i;
    if (index < 0 || index >= values.length) throw IndexError('bpy_prop_array[index]: index out of range');
    return values[index];
  };
  // A two-dimensional array (Object.bound_box) by its rows in Python.
  const rows = width && Array.from({ length: length / width }, (_, i) => values.slice(i * width, (i + 1) * width));
  const methods = {
    __len__: () => (rows || values).length,
    __getitem__: (key) => (Array.isArray(key) ? (rows || values).slice(key[0] ?? 0, key[1] ?? undefined) : rows ? rows.at(key) : item(key)),
    __setitem__: (key, value) => {
      if (Array.isArray(key)) numberList(value).forEach((v, i) => setIndex((key[0] ?? 0) + i, v));
      else setIndex(key < 0 ? values.length + key : key, value);
    },
    to_tuple: () => tuple(values),
    copy: () => [...values],
  };
  return new Proxy(values, {
    has: (target, key) => key in methods || key in target,
    get(target, key) {
      if (key in methods) return methods[key];
      if (typeof key === 'string' && key.length === 1 && letters.includes(key)) return target[letters.indexOf(key)];
      return target[key];
    },
    set(target, key, value) {
      if (typeof key === 'string' && key.length === 1 && letters.includes(key)) setIndex(letters.indexOf(key), value);
      else if (/^\d+$/.test(key)) setIndex(+key, value);
      else target[key] = value;
      return true;
    },
  });
}

const OWNED_FIRST = new Set(['add', 'remove', 'clear', 'move', 'find']);
const PROP_COLLECTION = Symbol('bpy_prop_collection');
export const isCollection = (value) => !!value?.[PROP_COLLECTION];
// A struct's name (RNA_struct_name_get_alloc: its name property), '' without one.
export const structName = (value) => cString(x.bpy_struct_name(...pointerOf(value)));

// Collections (bpy_prop_collection): items by index and by name, and the functions and properties of the collection's
// own struct (bpy.data.objects.new) over its owner.
function propCollection(ptr, prop) {
  const [type, id, data] = ptr;
  const length = () => x.bpy_collection_length(type, id, data, prop);
  const at = (i) => (x.bpy_collection_index(type, id, data, prop, i) ? fromOut() : null);
  const named = (key) => withText([key], (p) => x.bpy_collection_key(type, id, data, prop, p)) ? fromOut() : null;
  // By name, or by a name and the library it is from (its path, or None for this file's).
  const isKey = (key) => typeof key === 'string' || typeof key?.[0] === 'string';
  const byName = (key) => (typeof key === 'string' ? named(key)
    : all().find((item) => nameOf(item) === key[0] && (key[1] == null ? !item.library : item.library === key[1] || item.library?.filepath === key[1])) ?? null);
  const all = () => Array.from({ length: length() }, (_, i) => at(i));
  const nameOf = structName;
  let functionsStruct;
  const owner = () => (functionsStruct ??= x.bpy_collection_functions(type, id, data, prop) ? fromOut() : null);
  const methods = {
    __len__: length,
    __bool__: () => length() > 0,
    __getitem__(key) {
      if (Array.isArray(key) && !isKey(key)) return all().slice(key[0] ?? 0, key[1] ?? undefined);
      if (isKey(key)) {
        const item = byName(key);
        if (!item) throw KeyError(`bpy_prop_collection[key]: key "${key}" not found`);
        return item;
      }
      const n = length(), item = at(key < 0 ? n + key : key);
      if (!item) throw IndexError(`bpy_prop_collection[index]: index ${key} out of range, size ${n}`);
      return item;
    },
    __contains__: (key) => (isKey(key) ? !!byName(key) : all().some((item) => item === key)),
    __iter__: () => all()[Symbol.iterator](),
    [Symbol.iterator]: () => all()[Symbol.iterator](),
    get: (key, fallback = null) => byName(key) ?? fallback,
    keys: () => all().map(nameOf),
    values: all,
    items: () => all().map((item) => tuple([nameOf(item), item])),
    find: (key) => all().findIndex((item) => nameOf(item) === key),
    add() { x.bpy_collection_add(type, id, data, prop); return fromOut(); },
    remove: (index) => x.bpy_collection_remove(type, id, data, prop, index),
    clear: () => x.bpy_collection_clear(type, id, data, prop),
    move: (from, to) => x.bpy_collection_move(type, id, data, prop, from, to),
    foreach_get(attr, sequence) { let i = 0; for (const item of all()) for (const value of Array.isArray(item[attr]) ? item[attr] : [item[attr]]) sequence[i++] = value; },
    foreach_set(attr, sequence) {
      let i = 0;
      for (const item of all()) {
        const { length } = Array.isArray(item[attr]) ? item[attr] : {};
        item[attr] = length ? sequence.slice(i, i + length) : sequence[i];
        i += length ?? 1;
      }
    },
  };
  return new Proxy(methods, {
    get(target, key) {
      // As a struct (a parameter's data), the collection is its own struct over its owner (LayerObjects).
      if (key === POINTER_RNA) return pointerOf(owner());
      if (key === PROP_COLLECTION) return true;
      if (key === 'length') return length();
      if (typeof key === 'string' && /^\d+$/.test(key)) return at(+key);
      // The collection's own functions (BlendDataObjects.remove) come first, as pyrna_prop_collection_getattro looks
      // them up: the generic add, remove and clear are an ID property collection's.
      const name = typeof key === 'string' ? rnaName(key) : key;
      if (OWNED_FIRST.has(name) && owner() && findFunction(pointerOf(owner())[0], name)) return owner()[name];
      if (key in target) return target[key];
      if (name in target) return target[name];
      return typeof key === 'string' ? owner()?.[key] : undefined;
    },
    set(target, key, value) {
      if (owner()) owner()[key] = value;
      return true;
    },
    has: (target, key) => key in target || (typeof key === 'string' && !!owner() && key in owner()),
  });
}

// ---- Functions (pyrna_func_call): Python's positional and keyword arguments into a ParameterList, its outputs back.
function pythonArguments(args) {
  const last = args.at(-1), keywords = last && typeof last === 'object' && Object.hasOwn(last, '__kwargtrans__') ? last : null;
  return { positional: keywords ? args.slice(0, -1) : args, keywords: keywords ?? {} };
}
// None is a value given (objects.new(name, object_data=None)), a keyword left out undefined.
const keyword = (keywords, name) => keywords[[name, 'py_' + name, name === 'type' && 'py_metatype'].find((key) => key && Object.hasOwn(keywords, key))];

function setParameter(parms, index, [, kind, flags, , length, holds, subtype], value) {
  switch (kind) {
    case BOOLEAN: case INT: case FLOAT: {
      // A boolean is Python's truth of the value (poll returning the object it found).
      const list = kind === BOOLEAN && !length ? [Number(bool(value))] : numberList(rnaRows(value, subtype));
      ensureNumbers(list.length);
      numbers().set(list);
      x.bpy_param_numbers_set(parms, index, numbersPointer, list.length);
      return;
    }
    case STRING:
      // None is no string (layout.prop's text: the property's own name), as a parameter starts.
      if (value !== null || flags & INFO_NEVER_NULL) withText([value ?? ''], (p) => x.bpy_param_string_set(parms, index, p));
      return;
    case ENUM:
      if (!withText([enumText(value)], (p) => x.bpy_param_enum_set(C, parms, index, p))) throw py_TypeError(`enum "${value}" not found`);
      return;
    case POINTER: {
      if (value != null && !pointerOf(value)) throw py_TypeError(`expected a bpy_struct, not ${typeof value}`);
      // An operator stands for its properties (layout.prop(self, "filepath")), as pyrna_py_to_prop has it.
      const own = holds === 'AnyType' && value && isOperator(pointerOf(value)[0]) ? value.properties : value;
      const [type, id, data] = pointerOf(own) ?? [0, 0, 0];
      x.bpy_param_pointer_set(parms, index, type, id, data);
      return;
    }
    case COLLECTION:
      for (const item of value ?? []) x.bpy_param_collection_append(parms, index, ...pointerOf(item));
  }
}
function getParameter(parms, index, [, kind, flags, , length, , subtype]) {
  switch (kind) {
    case BOOLEAN: case INT: case FLOAT: {
      ensureNumbers(256);
      let n = x.bpy_param_numbers_get(parms, index, numbersPointer, numbersCapacity);
      // A dynamic array longer than the buffer (a mesh's normals) is read again whole.
      if (n > numbersCapacity) { ensureNumbers(n); n = x.bpy_param_numbers_get(parms, index, numbersPointer, numbersCapacity); }
      const values = Array.from(numbers().subarray(0, n), kind === BOOLEAN ? Boolean : Number);
      return (kind === FLOAT && length && fromRNA(values, subtype)) || (length || flags & INFO_DYNAMIC ? values : values[0]);
    }
    case STRING: return cString(x.bpy_param_string_get(parms, index));
    case ENUM: {
      const text = cString(x.bpy_param_enum_get(C, parms, index));
      return flags & INFO_ENUM_FLAG ? set(text ? text.split(',') : []) : text;
    }
    case POINTER: return x.bpy_param_pointer_get(parms, index) ? fromOut() : null;
    case COLLECTION:
      return Array.from({ length: x.bpy_param_collection_length(parms, index) }, (_, i) => { x.bpy_param_collection_item(parms, index, i); return fromOut(); });
  }
  return null;
}

function callFunction(ptr, func, args) {
  const { parameters } = functionInfo(func);
  const { positional, keywords } = pythonArguments(args);
  const parms = x.bpy_call_begin(...ptr, func) >>> 0;
  try {
    let next = 0;
    const outputs = [];
    parameters.forEach((parameter, index) => {
      const [name, , , pflag] = parameter;
      if (pflag & PARM_OUTPUT) return outputs.push(index);
      const value = next < positional.length ? positional[next++] : keyword(keywords, name);
      if (value === undefined) {
        if (pflag & PARM_REQUIRED) throw py_TypeError(`${structIdentifier(ptr[0])}: required parameter "${name}" not specified`);
        return;
      }
      setParameter(parms, index, parameter, value);
    });
    const error = cString(x.bpy_call(C, ...ptr, func, parms));
    if (error) throw globalThis.RuntimeError(error);
    const results = outputs.map((index) => getParameter(parms, index, parameters[index]));
    return results.length === 0 ? null : results.length === 1 ? results[0] : tuple(results);
  } finally {
    x.bpy_call_end(parms);
  }
}

// A Python exception as Python prints it, its class and message, with the JS stack it was raised at.
const pythonError = (raised, error = __pyexcept__(raised)) => (error?.__args__ ? `${error.__class__?.__name__}: ${error.__args__[0]}\n${error.stack ?? ''}` : error);

// ---- Registration (pyrna_register_class and its callbacks, bpy_class_validate and bpy_class_call).
const registrable = new Map();
const registrableOf = (type) => registrable.get(type) ?? registrable.set(type, JSON.parse(cString(x.bpy_struct_registrable(type)))).get(type);

// The RNA type a class registers under: the type of its nearest base that is RNA's or registered.
function baseType(cls) {
  for (const base of cls.__bases__ ?? []) {
    if (typeOfClass.has(base)) return typeOfClass.get(base);
    const type = Object.hasOwn(bpyTypes(), base.__name__) && bpyTypes()[base.__name__] === base ? structFind(base.__name__) : 0;
    if (type) return type;
    const deeper = baseType(base);
    if (deeper) return deeper;
  }
  return 0;
}

// bpy_class_validate: which of the type's callbacks the class has, and its settings (bl_idname, bl_label, ...) on the
// dummy struct the type's register function reads them from.
provided.bpy_class_validate = (id, type, owner, data, haveFunction) => {
  const cls = classes[id], ptr = [type >>> 0, owner >>> 0, data >>> 0];
  try {
    const { functions: funcs, properties: props } = registrableOf(ptr[0]);
    const have = new Uint8Array(x.memory.buffer, haveFunction >>> 0, funcs.length);
    funcs.forEach(([name, flag], i) => {
      have[i] = typeof cls[name] === 'function' || (name === 'poll' && hideable.has(cls)) ? 1 : 0;
      if (!have[i] && (flag & FUNC_REGISTER_OPTIONAL) !== FUNC_REGISTER_OPTIONAL) throw AttributeError(`expected ${cls.__name__} class to have an "${name}" attribute`);
    });
    for (const [name, flag] of props) {
      const value = cls[name] ?? (name === 'bl_idname' ? cls.__name__ : name === 'bl_description' ? cls.__doc__ : undefined);
      if (value == null) {
        if ((flag & PROP_REGISTER_OPTIONAL) !== PROP_REGISTER_OPTIONAL) throw AttributeError(`expected ${cls.__name__} class to have an "${name}" attribute`);
        continue;
      }
      const prop = findProperty(ptr, name), { kind, flags } = propertyInfo(ptr, prop);
      writeProperty(ptr, prop, kind, flags, value, -1);
    }
    return 0;
  } catch (error) {
    console.error(`Python: registering ${cls?.__name__}:`, pythonError(error));
    return -1;
  }
};

// bpy_class_call: a callback of a registered class, on an instance over the struct (kept with the data where the type
// keeps one, an operator's), or on the class for a class method; its result written to the function's output.
// bpy.context is the callback's context while it runs (bpy_context_set), for scripts that read it; a callback called
// without one (an asset shelf's asset_poll) reads Python's current context, as bpy_class_call takes BPY_context_get().
// Whether Python runs in a callback Blender called (bpy_class_call), where bpy.ops calls go to Blender's window manager.
let classCalls = 0;
export const inClassCall = () => classCalls > 0;
// An operator's callback that threw is told to operatorError(idname, error), reported on the operator (BPy_errors_to_report)
// and cancels it: its result's default is FINISHED, which would count as run and make an undo step.
const OPERATOR_RUNS = ['execute', 'invoke', 'modal'];
let operatorError = () => {};
export const onOperatorError = (fn) => { operatorError = fn; };
function operatorThrew(cls, ptr, thrown, cancel) {
  const error = __pyexcept__(thrown);
  cancel(set(['CANCELLED']));
  const message = String(error?.__args__?.[0] ?? error?.message ?? error);
  struct(...ptr).report(set(['ERROR']), message);
  operatorError(cls.bl_idname, error instanceof Error ? error : Error(message));
}
provided.bpy_class_call = (CPointer, type, owner, data, func, parms) => inPythonContext(CPointer || C, () => {
  classCalls++;
  const ptr = [type >>> 0, owner >>> 0, data >>> 0], cls = classOfType.get(ptr[0]);
  const { flag, parameters } = functionInfo(func >>> 0), method = functionName(func >>> 0), draws = method.startsWith('draw');
  drawing += draws;
  try {
    const args = [], outputs = [];
    parameters.forEach((parameter, index) => (parameter[3] & PARM_OUTPUT ? outputs.push(index) : args.push(getParameter(parms >>> 0, index, parameter))));
    const self = flag & FUNC_NO_SELF ? cls : instance(ptr, cls);
    const added = method === 'draw' && isUI(ptr[0]);
    if (added) x.python_draw_added(CPointer || C, ...ptr, true);
    const result = method === 'poll' && hideable.has(cls) ? !blenderOnly() && (!self.poll || self.poll(...args)) : self[method](...args);
    if (added) x.python_draw_added(CPointer || C, ...ptr, false);
    if (outputs.length === 1) setParameter(parms >>> 0, outputs[0], parameters[outputs[0]], result);
    else outputs.forEach((index, i) => setParameter(parms >>> 0, index, parameters[index], result[i]));
    return 0;
  } catch (error) {
    console.error(`Python: ${cls?.__name__ ?? structIdentifier(ptr[0])}.${functionName(func >>> 0)}:`, pythonError(error));
    const output = parameters.findIndex((parameter) => parameter[3] & PARM_OUTPUT);
    if (OPERATOR_RUNS.includes(functionName(func >>> 0)) && baseType(cls) === structFind('Operator')) operatorThrew(cls, ptr, error, (result) => setParameter(parms >>> 0, output, parameters[output], result));
    return -1;
  } finally {
    drawing -= draws;
    classCalls--;
  }
});
provided.bpy_class_free = (id) => {
  typeOfClass.delete(classes[id]);
  classes[id] = null;
};

// A function's identifier, by the struct of FunctionRNA.
const functionNames = new Map();
function functionName(func) {
  if (!functionNames.has(func)) functionNames.set(func, struct(structFind('Function'), 0, func).identifier);
  return functionNames.get(func);
}

// The instance a callback runs on: an operator's is kept for its next callbacks (invoke, then modal) until the operator
// is freed (bpy_instance_free), any other struct's is the struct.
const kept = [null];
provided.bpy_instance_free = (id) => { kept[id] = null; };
function instance(ptr, cls) {
  const id = x.bpy_instance(...ptr);
  if (id > 0) return kept[id];
  const self = struct(...ptr);
  if (cls.__init__ && cls.__init__ !== bpyTypes().bpy_struct?.__init__) cls.__init__(self);
  if (id === 0) x.bpy_instance_set(...ptr, kept.push(self) - 1);
  return self;
}

// An operator class's declared properties go on its operator's properties (bpy_operator_wrap.cc's
// operator_properties_init), its bl_property its main one.
const definedByType = new Set();
provided.bpy_class_define = (id, srna, ot) => {
  const cls = classes[id];
  definedByType.add(cls);
  defineProperties(srna >>> 0, cls);
  const main = Object.getOwnPropertyDescriptor(cls, 'bl_property')?.value;
  if (typeof main === 'string') withText([main], (p) => x.bpy_operator_property_set(ot, p));
};

// A class's own draw functions given through __get__, as the class's other methods are: one taken from another class
// (type(...), draw = Other.draw) or made by Menu.append is a plain function of `self`, which Python binds to the instance
// and Transcrypt does not. A class written here has methods, which read `this` and have no prototype.
export function bindDraws(cls) {
  for (const name of ['draw', 'draw_header', 'draw_header_preset']) {
    const draw = Object.getOwnPropertyDescriptor(cls, name)?.value;
    if (draw?.prototype) Object.defineProperty(cls, name, { get() { return __get__(this, draw); }, configurable: true });
  }
}

// The classes Bylonder adds to Blender's interface, for the Blender Coverage view and Blender Only: { id, kind }, the
// kind their RNA type (Panel, Menu, NodeTree, Operator).
const INTERFACE = ['Panel', 'Menu', 'NodeTree', 'Operator'];
export const addedClasses = [];
// Those a poll hides in Blender Only (blender-only.js): an operator still runs what Blender's own entries ask of it.
const hideable = new Set();

// Registers a class as Blender's register_class does; returns its type. `addition: false`: Blender's own, or what the page
// draws Blender's interface with; any other of the interface is an addition.
export function registerClass(cls, { addition = true } = {}) {
  bindDraws(cls);
  const base = baseType(cls);
  if (!base) throw ValueError(`register_class(...): expected a subclass of a registerable RNA type (${cls.__name__})`);
  const kind = addition && INTERFACE.find((name) => isKindOf(base, name));
  if (kind) {
    addedClasses.push({ id: cls.bl_idname ?? cls.__name__, kind });
    if (kind !== 'Operator') hideable.add(cls);
  }
  const id = classes.push(cls) - 1;
  const type = withText([cls.__name__], (p) => x.bpy_register(C, base, id, p) >>> 0);
  if (!type) {
    classes[id] = null;
    throw ValueError(`register_class(...): ${cString(x.bpy_register_error())}`);
  }
  typeOfClass.set(cls, type);
  classOfType.set(type, cls);
  if (!definedByType.has(cls)) defineProperties(type, cls);
  return type;
}
export function unregisterClass(cls) {
  const type = typeOfClass.get(cls);
  if (type) x.bpy_unregister(C, type);
}
export const classType = (cls) => typeOfClass.get(cls) ?? 0;
// Types the module's CPython registers, by identifier, wrapped in the page's Python by a class that stands in for their
// methods there.
const adopted = new Map();
export const adoptType = (identifier, cls) => adopted.set(identifier, cls);

// ---- Properties a class defines (bpy_props.cc): its annotations, its bases' first, as RNA properties of its type.
const SUBTYPES = { NONE: 0, FILE_PATH: 1, DIR_PATH: 2, FILE_NAME: 3, BYTE_STRING: 4, PASSWORD: 6, PIXEL: 12, UNSIGNED: 13, PERCENTAGE: 14,
  FACTOR: 15, ANGLE: 16 | (5 << 16), TIME: 17 | (6 << 16), TIME_ABSOLUTE: 17 | (7 << 16), DISTANCE: 18 | (1 << 16), DISTANCE_CAMERA: 19 | (10 << 16),
  COLOR: 20, TRANSLATION: 21 | (1 << 16), DIRECTION: 22, VELOCITY: 23 | (8 << 16), ACCELERATION: 24 | (9 << 16), MATRIX: 25,
  EULER: 26 | (5 << 16), QUATERNION: 27, AXISANGLE: 28, XYZ: 29, XYZ_LENGTH: 29 | (1 << 16), COLOR_GAMMA: 30, COORDINATES: 31, LAYER: 40,
  LAYER_MEMBER: 41, POWER: 42 | (11 << 16), TEMPERATURE: 43 | (12 << 16), WAVELENGTH: 44 | (13 << 16), COLOR_TEMPERATURE: 45 | (14 << 16),
  FREQUENCY: 46 | (15 << 16), PIXEL_DIAMETER: 47, DISTANCE_DIAMETER: 48 | (1 << 16), MASS: 49 | (4 << 16) };
const UNITS = { NONE: 0, LENGTH: 1, AREA: 2, VOLUME: 3, MASS: 4, ROTATION: 5, TIME: 6, TIME_ABSOLUTE: 7, VELOCITY: 8, ACCELERATION: 9, CAMERA: 10,
  POWER: 11, TEMPERATURE: 12, WAVELENGTH: 13, COLOR_TEMPERATURE: 14, FREQUENCY: 15 };
const OPTIONS = { HIDDEN: 1 << 19, SKIP_SAVE: 1 << 28, SKIP_PRESET: 1 << 11, ANIMATABLE: 1 << 1, LIBRARY_EDITABLE: 1 << 16, PROPORTIONAL: 1 << 26,
  TEXTEDIT_UPDATE: 1 << 31, OUTPUT_PATH: 1 << 2, PATH_SUPPORTS_BLEND_RELATIVE: 1 << 15, PATH_SUPPORTS_TEMPLATES: 1 << 14 };
const KINDS = { BoolProperty: BOOLEAN, BoolVectorProperty: BOOLEAN, IntProperty: INT, IntVectorProperty: INT, FloatProperty: FLOAT,
  FloatVectorProperty: FLOAT, StringProperty: STRING, EnumProperty: ENUM, PointerProperty: POINTER, CollectionProperty: COLLECTION };

function annotations(cls, seen = new Map()) {
  for (const base of cls.__bases__ ?? []) if (!typeOfClass.has(base) && !(Object.hasOwn(bpyTypes(), base.__name__))) annotations(base, seen);
  for (const [name, value] of Object.entries(Object.getOwnPropertyDescriptor(cls, '__annotations__')?.value ?? {})) seen.set(name, value);
  return seen;
}

// By identity: a built app's functions have minified names.
const propertyFunction = (deferred) => Object.keys(KINDS).find((n) => globalThis.__py_modules['_bpy.props'][n] === deferred?.function);

function defineProperties(type, cls) {
  for (const [name, deferred] of annotations(cls)) {
    const functionName = propertyFunction(deferred);
    if (functionName) defineProperty(type, name, functionName, KINDS[functionName], deferred.keywords ?? {});
  }
  properties.clear();
}

// Properties a script assigned to RNA's own types (bpy.types.Object.selection_sets = CollectionProperty(...)), defined
// as pyrna_struct_meta_idprop_setattro defines them, since a JS class has no hook for the assignment.
const assigned = new Set();
export function defineAssignedProperties() {
  for (const [identifier, cls] of Object.entries(bpyTypes())) {
    if (typeof cls !== 'function' || typeOfClass.has(cls) || !cls.__bases__) continue;
    for (const [name, { value }] of Object.entries(Object.getOwnPropertyDescriptors(cls))) {
      const functionName = propertyFunction(value), key = `${identifier}.${name}`;
      if (!functionName || assigned.has(key)) continue;
      assigned.add(key);
      defineProperty(structFind(identifier), name, functionName, KINDS[functionName], value.keywords ?? {});
    }
  }
  properties.clear();
}

// Its identifier and texts stay in the module's memory until RNA_def_property_duplicate_pointers copies them.
function defineProperty(type, name, functionName, kind, kw) {
  const size = /Vector/.test(functionName) ? kw.size ?? 3 : 0;
  const subtype = (SUBTYPES[kw.subtype ?? 'NONE'] ?? 0) | ((UNITS[kw.unit ?? 'NONE'] ?? 0) << 16);
  const options = new Set(kw.options ? Array.from(kw.options) : ['ANIMATABLE']);
  withText([name, kw.name ?? name, kw.description ?? '', (kind === STRING && kw.default) || ''], (n, label, description, text) => {
    const prop = kind === POINTER || kind === COLLECTION
      ? x.bpy_def_pointer(type, n, kind === COLLECTION, typeOfClass.get(kw.type) ?? structFind(kw.type?.__name__ ?? 'PropertyGroup'), label, description) >>> 0
      : x.bpy_def_property(type, n, kind, subtype, typeof size === 'number' ? size : 0, label, description) >>> 0;
    if (kind === ENUM) defineEnum(prop, kw, options);
    else if (kind === STRING) x.bpy_def_string_default(prop, text, kw.maxlen ?? 0);
    else if (kind !== POINTER && kind !== COLLECTION) defineNumber(prop, kind, kw);
    const flags = [...options].reduce((bits, option) => bits | (OPTIONS[option] ?? 0), 0);
    x.bpy_def_property_done(type, prop, flags, options.has('ANIMATABLE') ? 0 : OPTIONS.ANIMATABLE);
  });
}

function defineNumber(prop, kind, kw) {
  if (kw.default !== undefined) {
    const list = numberList(kw.default);
    ensureNumbers(list.length);
    numbers().set(list);
    x.bpy_def_defaults(prop, numbersPointer, list.length);
  }
  if (kind === BOOLEAN) return;
  const [hardMin, hardMax] = kind === INT ? [-(2 ** 31), 2 ** 31 - 1] : [-Number.MAX_VALUE, Number.MAX_VALUE];
  const min = kw.min ?? hardMin, max = kw.max ?? hardMax;
  x.bpy_def_range(prop, min, max, kw.soft_min ?? min, kw.soft_max ?? max, kw.step ?? (kind === INT ? 1 : 3), kw.precision ?? 3);
}

// An EnumProperty's items as bpy_def_enum_items' lines: identifier, name, description, icon and value.
const enumValues = (items, flag) => items.map((item, i) => (item.length >= 5 ? item[4] : item.length === 4 && typeof item[3] === 'number' ? item[3] : flag ? 1 << i : i));
const enumLines = (items, values) => items.map((item, i) => [item[0], item[1] ?? item[0], item[2] ?? '', item.length >= 5 || typeof item[3] === 'string' ? item[3] : 'NONE', values[i]].join('\t')).join('\n');
// Items functions by number (bpy_def_enum_itemf), called as bpy_prop_enum_itemf_fn calls them: on the struct and the
// context; None items are separators, which the lines leave out.
const itemFunctions = [];
provided.bpy_enum_itemf = (fn, CPointer, type, id, data) => inPythonContext(CPointer || C, () => {
  const { items, flag } = itemFunctions[fn];
  const list = Array.from(items(struct(type >>> 0, id >>> 0, data >>> 0), contextStruct(C)) ?? []).filter(Boolean);
  withText([enumLines(list, enumValues(list, flag))], (p) => x.bpy_enum_items_result(p));
});
function defineEnum(prop, kw, options) {
  const flag = options.has('ENUM_FLAG');
  if (typeof kw.items === 'function') {
    itemFunctions.push({ items: kw.items, flag });
    x.bpy_def_enum_itemf(prop, itemFunctions.length - 1);
    return;
  }
  const items = Array.from(kw.items ?? []).filter(Boolean), values = enumValues(items, flag);
  const defaults = kw.default == null ? [] : typeof kw.default === 'string' ? [kw.default] : Array.from(kw.default);
  const value = typeof kw.default === 'number' ? kw.default : defaults.reduce((bits, id) => bits | (values[items.findIndex((item) => item[0] === id)] ?? 0), 0);
  withText([enumLines(items, values)], (p) => x.bpy_def_enum_items(prop, p, flag, flag || defaults.length ? value : values[0] ?? 0));
}

// ---- Entry points: bpy.data and bpy.context over a context.
export const blendData = (CPointer = C) => { x.bpy_main(CPointer); return fromOut(); };
export const contextStruct = (CPointer = C) => { x.bpy_context(CPointer); return fromOut(); };
export const idStruct = (id) => { x.bpy_id_pointer(id); return fromOut(); };
export const pointerStruct = (type, id, data) => { x.bpy_pointer(type, id, data); return fromOut(); };
