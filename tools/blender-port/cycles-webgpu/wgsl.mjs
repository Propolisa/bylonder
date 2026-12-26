// LLVM IR to WGSL: each function of the module a WGSL function with its control flow structured (structure.mjs), its
// values as expressions (a value used once is written where it is used) and its pointers as offsets into arrays of words
// (memory.mjs). The result is not a shader but a library of functions, one for all of Cycles' kernels, that the page
// puts a kernel together from (src/render/cycles-webgpu/link.js): lines `#if NAME`, `#else` and `#end` mark code that
// only a scene using NAME (an SVM node type) needs.
import { FLOAT, int, offsets, PTR, sizeOf, vec } from './llvm-ir.mjs';
import { gepParts, IMAGE, isPure, leavesOf } from './memory.mjs';
import { convert, into, number, pieces, times, toValue, walked } from './numbers.mjs';
import { find } from './shapes.mjs';
import { analyse, placement } from './structure.mjs';

const MAX_EXPRESSION = 240;
// What a scene's kernels are specialized by (device/globals.h).
const USAGE = /^(kernel_data_svm_usage|webgpu_uses)_/;

/** An expression: its text (an operand anywhere), the variables it names, the memories it reads. */
const NONE = new Set();
const SHORT = { f32: 'f', i32: 'i', u32: 'u' };
// The memories that are no locals (memory.mjs), as arrays; link.js declares them.
const ARRAYS = {
  scene: { id: 'D', kind: 'i32', quads: true }, params: { id: 'P', kind: 'i32', quads: true }, args: { id: 'G', kind: 'i32', quads: true },
  heap: { id: 'H', kind: 'i32' }, atomics: { id: 'A', kind: 'u32', atomic: true }, workgroup: { id: 'W', kind: 'i32', atomic: true },
};
// What nothing changes during a launch is read at any time.
const readsOf = (memory) => (/^(scene|params|args)$/.test(memory) ? NONE : new Set([memory]));
const cast = (text, have, want) => (have === want ? text : have === 'f32' || want === 'f32' ? `bitcast<${want}>(${text})` : `${want}(${text})`);
// The same of vectors, by their WGSL types.
const castAny = (text, have, want) => (/^vec/.test(have) ? (have === want ? text : `bitcast<${want}>(${text})`) : cast(text, have, want));
const typeOfKind = (kind, bytes) => {
  const el = /f/.test(kind.replace(/^vec\d/, '')) ? FLOAT : int(32);
  return /^vec/.test(kind) ? (kind === 'vec2u' ? int(64) : vec(el, Number(kind[3]))) : kind === 'i32' && bytes < 4 ? int(bytes * 8) : kind === 'u32' ? PTR : el;
};
const expr = (s, parts = [], reads = NONE) => {
  const refs = [], all = new Set(reads);
  for (const part of parts) {
    refs.push(...part.refs);
    for (const memory of part.reads) all.add(memory);
  }
  return { s, refs, reads: all.size ? all : NONE };
};
const bare = (s) => {
  if (s[0] !== '(' || s.at(-1) !== ')') return s;
  for (let i = 0, depth = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i === s.length - 1 ? s.slice(1, -1) : s;
  }
  return s;
};

const scalarName = (type) => (type.k === 'float' ? 'f32' : type.k === 'ptr' ? 'u32' : type.bits === 1 ? 'bool' : type.bits > 32 ? `vec${type.bits / 32}u` : 'i32');
const isVec = (type) => type.k === 'vec';
const isAggregate = (type) => type.k === 'struct' || type.k === 'arr';
// Kept as two to four words.
const wide = (type) => type.k === 'int' && type.bits > 32;
const isInt = (type) => type.k === 'int' && type.bits > 1;

/** The first leaf and the type at `path` in an aggregate. */
function leafAt(type, path) {
  let first = 0;
  for (const index of path) {
    const before = type.k === 'arr' ? Array(index).fill(type.el) : type.els.slice(0, index);
    first += before.reduce((sum, t) => sum + (isAggregate(t) ? leavesOf(t).length : 1), 0);
    type = type.k === 'arr' ? type.el : type.els[index];
  }
  return { first, type };
}
const FIELD = 'abcdefghijklmnopqrstuvwxyz';
const LANE = 'xyzw';

const FLOAT_BITS = new DataView(new ArrayBuffer(4));
function floatText(value) {
  const f = Math.fround(value);
  // WGSL has no literal for an infinity: the largest float, as Cycles' own FLT_MAX where it means no limit.
  if (Math.abs(f) > 3.4e38) return f > 3.4028234e38 ? '3.40282346e38f' : f < -3.4028234e38 ? '-3.40282346e38f' : `${f}f`;
  FLOAT_BITS.setFloat32(0, f);
  if (Object.is(f, -0)) return '0f';
  if (f !== 0 && Math.abs(f) < 1.17549435e-38) return '0f';
  for (let digits = 1; digits <= 9; digits++) {
    const text = f.toPrecision(digits);
    if (Math.fround(Number(text)) !== f) continue;
    const short = String(Number(text));
    return `${short}f`;
  }
  throw Error(`float ${f}`);
}

const MASK = { 8: 255, 16: 65535 };
const PREDICATES = { eq: '==', ne: '!=', slt: '<', sle: '<=', sgt: '>', sge: '>=', ult: '<', ule: '<=', ugt: '>', uge: '>=' };
const FLOAT_PREDICATES = { oeq: '==', ueq: '==', one: '!=', une: '!=', olt: '<', ult: '<', ole: '<=', ule: '<=', ogt: '>', ugt: '>', oge: '>=', uge: '>=' };
const BINARY = { fadd: '+', fsub: '-', fmul: '*', fdiv: '/', frem: '%', add: '+', sub: '-', mul: '*', and: '&', or: '|', xor: '^', sdiv: '/', srem: '%' };

// WGSL's own functions for LLVM's intrinsics and builtins.h's declarations; those with a `w_` prefix are HELPERS'.
const BUILTINS = {
  'llvm.floor': 'floor', 'llvm.ceil': 'ceil', 'llvm.trunc': 'trunc', 'llvm.fabs': 'abs', 'llvm.sqrt': 'sqrt', 'llvm.sin': 'sin', 'llvm.cos': 'cos',
  'llvm.exp': 'exp', 'llvm.exp2': 'exp2', 'llvm.log': 'log', 'llvm.log2': 'log2', 'llvm.pow': 'pow', 'llvm.maxnum': 'max', 'llvm.minnum': 'min',
  'llvm.smax': 'max', 'llvm.smin': 'min', 'llvm.abs': 'abs', 'llvm.ctpop': 'countOneBits', 'llvm.bitreverse': 'reverseBits',
  'llvm.ctlz': 'countLeadingZeros', 'llvm.cttz': 'countTrailingZeros', 'llvm.round': 'w_round', 'llvm.copysign': 'w_copysign',
  rsqrt: 'inverseSqrt', tan: 'tan', asin: 'asin', acos: 'acos', atan: 'atan', sinh: 'sinh', cosh: 'cosh', tanh: 'tanh', atan2: 'atan2',
  dot: 'dot', length: 'length', distance: 'distance', normalize: 'normalize', cross: 'cross', ldexp: 'ldexp', cbrt: 'w_cbrt', erf: 'w_erf',
  webgpu_pack_halves: 'w_pack_halves', webgpu_unpack_halves: 'w_unpack_halves',
};
const suffix = (type) => (type.k === 'float' ? 'f' : type.k === 'vec' ? `${type.n}f` : 'i');

/** WGSL's functions that Cycles' need and WGSL lacks, by name; the rest of the library is generated. */
export const HELPERS = {
  // Bits WGSL does not take for a float's in a constant.
  w_bits: 'fn w_bits(x: u32) -> f32 { return bitcast<f32>(x); }',
  w_roundf: 'fn w_roundf(x: f32) -> f32 { return trunc(x + select(-0.49999997f, 0.49999997f, x >= 0f)); }',
  w_round3f: 'fn w_round3f(x: vec3f) -> vec3f { return trunc(x + select(vec3f(-0.49999997f), vec3f(0.49999997f), x >= vec3f())); }',
  w_copysignf: 'fn w_copysignf(x: f32, y: f32) -> f32 { return bitcast<f32>((bitcast<u32>(x) & 0x7fffffffu) | (bitcast<u32>(y) & 0x80000000u)); }',
  w_copysign3f: 'fn w_copysign3f(x: vec3f, y: vec3f) -> vec3f { return bitcast<vec3f>((bitcast<vec3u>(x) & vec3u(0x7fffffffu)) | (bitcast<vec3u>(y) & vec3u(0x80000000u))); }',
  w_cbrtf: 'fn w_cbrtf(x: f32) -> f32 { return sign(x) * pow(abs(x), 0.33333334f); }',
  w_erff: `fn w_erff(x: f32) -> f32 {
  let a = abs(x);
  let t = 1f / (1f + 0.47047f * a);
  let p = 1f + a * (0.0705230784f + a * (0.0422820123f + a * (0.0092705272f + a * (0.0001520143f + a * (0.0002765672f + a * 0.0000430638f)))));
  let p4 = p * p * p * p;
  let p16 = p4 * p4 * p4 * p4;
  return select(-1f, 1f, x >= 0f) * (1f - 1f / p16);
}`,
  w_pack_halves2f: 'fn w_pack_halves2f(x: vec2f) -> i32 { return i32(pack2x16float(x)); }',
  w_unpack_halvesi: 'fn w_unpack_halvesi(x: i32) -> vec2f { return unpack2x16float(u32(x)); }',
  add64: 'fn add64(a: vec2u, b: vec2u) -> vec2u { let lo = a.x + b.x; return vec2u(lo, a.y + b.y + u32(lo < a.x)); }',
  sub64: 'fn sub64(a: vec2u, b: vec2u) -> vec2u { return vec2u(a.x - b.x, a.y - b.y - u32(a.x < b.x)); }',
  mul64: `fn mul64(a: vec2u, b: vec2u) -> vec2u {
  let l = a & vec2u(0xffffu);
  let h = a >> vec2u(16u);
  let b0 = b.x & 0xffffu;
  let b1 = b.x >> 16u;
  let low = l.x * b0;
  let mid = h.x * b0 + (low >> 16u);
  let mid2 = l.x * b1 + (mid & 0xffffu);
  return vec2u(a.x * b.x, h.x * b1 + (mid >> 16u) + (mid2 >> 16u) + a.x * b.y + a.y * b.x);
}`,
  shl64: `fn shl64(a: vec2u, n: u32) -> vec2u {
  if (n == 0u) { return a; }
  if (n >= 32u) { return vec2u(0u, a.x << (n & 31u)); }
  return vec2u(a.x << n, (a.y << n) | (a.x >> (32u - n)));
}`,
  shr64: `fn shr64(a: vec2u, n: u32) -> vec2u {
  if (n == 0u) { return a; }
  if (n >= 32u) { return vec2u(a.y >> (n & 31u), 0u); }
  return vec2u((a.x >> n) | (a.y << (32u - n)), a.y >> n);
}`,
  lt64u: 'fn lt64u(a: vec2u, b: vec2u) -> bool { return a.y < b.y || (a.y == b.y && a.x < b.x); }',
  lt64s: 'fn lt64s(a: vec2u, b: vec2u) -> bool { return i32(a.y) < i32(b.y) || (a.y == b.y && a.x < b.x); }',
};

// Names of WGSL's own that Cycles' functions have too.
const TAKEN = new Set(('abs acos acosh all any array arrayLength asin asinh atan atan2 atanh bool ceil clamp cos cosh cross degrees determinant distance dot exp exp2 '
  + 'faceForward f32 floor fma fract frexp i32 inverseSqrt ldexp length log log2 max min mix modf normalize pow quantizeToF16 radians reflect refract '
  + 'reverseBits round saturate select sign sin sinh smooth smoothstep sqrt step tan tanh target transpose trunc u32').split(' '));

/** The library of `memory`'s functions: { functions: [{ name, text, locals, workgroupWords }], structs, helpers, constants }. */
export function writeLibrary(memory, module) {
  const library = { functions: [], structs: new Map(), helpers: new Map(), constants: constantPlaces(module) };
  const names = new Map();
  for (const inst of memory.list) {
    const base = inst.entry ? inst.fn.name.replace(/^kernel_gpu_/, 'kernel_') : `${TAKEN.has(readableName(inst.fn.name)) ? 'cycles_' : ''}${readableName(inst.fn.name)}`;
    const count = names.get(base) ?? 0;
    names.set(base, count + 1);
    inst.name = count ? `${base}_${count}` : base;
  }
  constantArguments(memory, library.constants.places);
  for (const inst of memory.list) library.functions.push(new Writer(memory, module, inst, library).write());
  return library;
}

/** Cycles' name for the function mangled as `name`: a method's with its class's before it. */
function readableName(name) {
  const m = /^_ZN?K?(?=\d)/.exec(name);
  if (!m) return name.replace(/\W/g, '_');
  const parts = [];
  for (let rest = name.slice(m[0].length); /^\d/.test(rest) && (name.startsWith('_ZN') || !parts.length);) {
    const [digits] = /^\d+/.exec(rest), length = Number(digits);
    parts.push(rest.slice(digits.length, digits.length + length));
    rest = rest.slice(digits.length + length);
  }
  return parts.join('_').replace(/^_+/, '');
}

// Cycles' constant tables, after the launch's own constants in the uniform buffer, each from a 16-byte boundary.
function constantPlaces(module) {
  const params = module.globals.get('kernel_params');
  const places = new Map([['kernel_params', 0]]);
  let at = sizeOf(params.type);
  const words = [];
  for (const global of module.globals.values()) {
    if (!global.constant || global.external || !global.init || global.name.startsWith('.str') || global.name === 'webgpu_atomic_members') continue;
    const bytes = new DataView(new ArrayBuffer(Math.ceil(sizeOf(global.type) / 16) * 16));
    writeConstant(bytes, 0, global.type, global.init);
    places.set(global.name, at + words.length * 4);
    for (let i = 0; i < bytes.byteLength; i += 4) words.push(bytes.getInt32(i, true));
  }
  return { places, at, words };
}
function writeConstant(view, at, type, value) {
  if (value.k === 'undef' || value.k === 'zero' || value.k === 'null') return;
  if (value.k === 'agg') {
    const offset = type.k === 'struct' ? (i) => offsets(type).members[i] : (i) => i * sizeOf(type.el);
    value.els.forEach((el, i) => writeConstant(view, at + offset(i), type.els?.[i] ?? type.el, el));
  } else if (type.k === 'float' && value.v.bits !== undefined) view.setUint32(at, value.v.bits, true);
  else if (type.k === 'float') view.setFloat32(at, value.v, true);
  else if (type.k === 'int' && type.bits === 64) view.setBigUint64(at, BigInt.asUintN(64, BigInt(value.v)), true);
  else if (type.k === 'int' && type.bits === 32) view.setInt32(at, value.v, true);
  else if (type.k === 'int' && type.bits <= 8) view.setInt8(at, value.v);
  else throw Error(`a constant of ${type.k} ${type.bits ?? ''}`);
}

// The base a pointer into other memory than locals is computed from, the constant bytes from it and the variable parts.
function addressOf(value) {
  let off = 0;
  const variable = [];
  for (;;) {
    if (value.k === 'byval') value = value.value;
    else if (value.k === 'gep' || value.k === 'instr' && value.op === 'getelementptr') {
      const parts = value.k === 'gep' ? gepParts(value.source, value.indices) : gepParts(value.source, value.args.slice(1));
      off += parts.bytes;
      variable.push(...parts.variable);
      value = value.k === 'gep' ? value.base : value.args[0];
    } else return { base: value, off, variable };
  }
}

// Pointer arguments that every caller points to the same place, a local's or a constant's: the function knows it, and the
// argument goes. `inst.known[i]` is that place's number (numbers.mjs), or its bytes in the constants.
function constantArguments(memory, places) {
  const placeOf = (inst, value, seen) => {
    if (memory.spaceOf(inst, value) === 'private') {
      if (value.k === 'byval') value = value.value;
      if (value.k === 'param') return argumentOf(inst, value.index, seen);
      if (value.k !== 'instr') return null;
      if (value.op === 'alloca') return number({ local: inst.locals.get(value).name });
      if (value.op !== 'getelementptr') return null;
      const base = placeOf(inst, value.args[0], seen);
      if (!base) return null;
      const [form] = walked(base, memory.memoryOf(inst, value.args[0]), value.source, value.args.slice(1));
      return form.vars.length ? null : form;
    }
    const { base, off, variable } = addressOf(value);
    if (variable.length) return null;
    if (base.k === 'global') return places.has(base.name) ? number(null, places.get(base.name) + off) : null;
    const known = base.k === 'param' ? argumentOf(inst, base.index, seen) : null;
    return known && { ...known, bytes: known.bytes + off };
  };
  const argumentOf = (inst, index, seen = new Set()) => {
    inst.known ??= [];
    if (inst.known[index] !== undefined) return inst.known[index];
    if (seen.has(inst) || inst.entry || !inst.callers.length) return null;
    const param = memory.memoryOf(inst, inst.fn.params[index]);
    const given = inst.callers.map(({ caller, instr }) => {
      const arg = instr.args[index], place = placeOf(caller, arg, new Set([...seen, inst]));
      return place && (param?.id ? convert(place, memory.memoryOf(caller, arg), param) : place);
    });
    const same = given.every((place) => place && JSON.stringify(place) === JSON.stringify(given[0]));
    return (inst.known[index] = same ? given[0] : null);
  };
  for (const inst of memory.list) inst.fn.params.forEach((param, i) => {
    if (param.type.k === 'ptr' && /^p/.test(memory.spaceOf(inst, param))) argumentOf(inst, i);
  });
}

class Scope {
  constructor(parent) {
    this.parent = parent;
    this.depth = parent ? parent.depth + 1 : 0;
    this.items = [];
  }
}

class Writer {
  constructor(memory, module, inst, library) {
    Object.assign(this, { memory, module, inst, library, fn: inst.fn });
    this.vars = new Map();
    this.count = 0;
    this.exprs = new Map();
    this.pending = new Map();
    this.env = new Map();
    this.laneCache = new Map();
    this.goIds = new Map();
    this.guarded = new Set();
    this.targeted = new Set();
    this.checked = new Set();
  }

  // ---- What values are made of -------------------------------------------------------------------------------------

  /** `value` past what changes nothing: freezes, and choices all of whose values are one. */
  plain(value) {
    for (;;) {
      if (this.env.has(value)) value = this.env.get(value);
      else if (value.k === 'instr' && value.op === 'freeze') value = value.args[0];
      else if (value.k === 'instr' && value.op === 'phi' && this.alias.has(value)) value = this.alias.get(value);
      else if (value.k === 'instr' && value.op === 'zext' && isInt(value.type) && !wide(value.type) && isInt(value.args[0].type)) value = value.args[0];
      else if (value.k === 'instr' && value.op === 'bitcast' && sameShape(value.type, value.args[0].type)) value = value.args[0];
      else if (value.k === 'instr' && value.op === 'extractvalue') {
        const found = this.member(value);
        if (found === value) return value;
        value = found;
      } else return value;
    }
  }
  // An extractvalue of an aggregate built in the function: the value put there.
  member(value) {
    let from = this.plain(value.args[0]), path = value.path;
    while (from.k === 'instr' && from.op === 'insertvalue' && !this.named.has(from)) {
      const same = from.path.every((p, i) => i >= path.length || p === path[i]);
      if (same && from.path.length <= path.length) {
        if (from.path.length === path.length) return from.args[1];
        path = path.slice(from.path.length);
        from = this.plain(from.args[1]);
      } else if (same) return value;
      else from = this.plain(from.args[0]);
    }
    return value;
  }

  /** A vector's lanes: { of: vector value, lane } or { of: scalar value } or null (undefined). */
  lanes(value) {
    value = this.plain(value);
    if (value.k !== 'instr') return this.lanesOf(value);
    if (!this.laneCache.has(value)) this.laneCache.set(value, this.lanesOf(value));
    return this.laneCache.get(value);
  }
  lanesOf(value) {
    const n = value.type.n;
    if (value.k === 'undef') return Array(n).fill(null);
    if (value.k === 'zero') return Array(n).fill({ of: { k: 'zero', type: value.type.el } });
    if (value.k === 'agg') return value.els.map((el) => (el.k === 'undef' ? null : { of: el }));
    if (value.k === 'instr' && !this.named.has(value)) {
      if (value.op === 'insertelement' && isVec(value.type) && value.args[2].k === 'const') {
        const lanes = [...this.lanes(value.args[0])];
        lanes[Number(value.args[2].v)] = this.laneOf(value.args[1]);
        return lanes;
      }
      if (value.op === 'shufflevector') {
        const [a, b] = value.args.map((arg) => (isVec(arg.type) ? () => this.lanes(arg) : () => [this.laneOf(arg)]));
        let first, second;
        return value.mask.map((m) => (m < 0 ? null : m < value.width ? (first ??= a())[m] : (second ??= b())[m - value.width]));
      }
    }
    return Array.from({ length: n }, (_, lane) => ({ of: value, lane }));
  }
  /** A scalar as the lane it is of a vector, or itself. */
  laneOf(value) {
    value = this.plain(value);
    if (value.k === 'undef') return null;
    if (value.k === 'instr' && value.op === 'extractelement' && isVec(value.args[0].type) && value.args[1].k === 'const') return this.lanes(value.args[0])[Number(value.args[1].v)];
    // A one lane vector is a scalar here.
    if (value.k === 'instr' && (value.op === 'extractelement' || value.op === 'insertelement') && !isVec(value.args[0].type)) return this.laneOf(value.args[value.op === 'insertelement' ? 1 : 0]);
    if (value.k === 'instr' && value.op === 'shufflevector' && !isVec(value.type)) {
      const [m] = value.mask;
      if (m < 0) return null;
      const arg = value.args[m < value.width ? 0 : 1];
      return isVec(arg.type) ? this.lanes(arg)[m % value.width] : this.laneOf(arg);
    }
    return { of: value };
  }
  /** Whether a value is only another way to see others, so never a statement of its own. */
  isView(value) {
    if (value.k !== 'instr') return false;
    switch (value.op) {
      case 'freeze': case 'insertvalue': case 'shufflevector': return true;
      case 'insertelement': return !isVec(value.type) || value.args[2].k === 'const' || value.args[2].k === 'zero';
      case 'extractelement': return !isVec(value.args[0].type) || value.args[1].k === 'const' || value.args[1].k === 'zero';
      case 'extractvalue': return true;
      case 'zext': return isInt(value.type) && !wide(value.type) && isInt(value.args[0].type);
      case 'bitcast': return sameShape(value.type, value.args[0].type);
      case 'getelementptr': return !variableParts(value).length;
      case 'phi': return this.alias.has(value);
      default: return false;
    }
  }

  // ---- How often each value is written -----------------------------------------------------------------------------

  /** The values whose text an operand's is made of, each as often as it appears. */
  mentions(value, found = []) {
    const mention = (of) => {
      while (of.k === 'leaf' || of.k === 'instr' && of.op === 'extractvalue') of = of.k === 'leaf' ? of.of : this.aggregateOf(of).from;
      if (of.k === 'instr') found.push(of);
      return found;
    };
    if (value.k === 'byval') return this.mentions(value.value, found);
    value = this.plain(value);
    if (value.type.k === 'ptr') {
      const { root } = this.address(value);
      return root && !root.local ? mention(root) : found;
    }
    if (isVec(value.type)) {
      const lanes = this.lanes(value), given = lanes.filter(Boolean);
      // One value in all lanes, or neighbouring lanes of one vector, are written once.
      if (given.length && given.every((lane) => lane.of === given[0].of) && (given.every((lane) => lane.lane == null) || given.every((lane) => lane.lane != null))) return mention(given[0].of);
      let last = null;
      for (const lane of lanes) {
        const same = last && lane && lane.lane != null && last.lane != null && lane.of === last.of;
        if (!same && lane) mention(lane.of);
        last = lane;
      }
      return found;
    }
    if (isAggregate(value.type)) {
      if (value.k !== 'instr' || value.op !== 'insertvalue') return mention(value);
      const whole = this.wholeAggregate(value);
      if (whole) return mention(whole);
      for (const leaf of this.leaves(value)) if (leaf) this.mentions(leaf, found);
      return found;
    }
    const lane = this.laneOf(value);
    return lane ? mention(lane.of) : found;
  }
  /** The aggregate whose members, all and in order, `value` is put together from; or null. */
  wholeAggregate(value) {
    let source = null;
    const same = this.leaves(value).every((leaf, i) => {
      if (leaf?.k !== 'instr' || leaf.op !== 'extractvalue') return false;
      const { from, path } = this.aggregateOf(leaf);
      source ??= from;
      return from === source && leafAt(from.type, path).first === i;
    });
    return same && leavesOf(source.type).length === leavesOf(value.type).length ? source : null;
  }
  aggregateOf(value) {
    let path = value.path, from = this.plain(value.args[0]);
    while (from.k === 'instr' && from.op === 'extractvalue') {
      path = [...from.path, ...path];
      from = this.plain(from.args[0]);
    }
    return { from, path };
  }
  /** An aggregate's leaves as values (null where undefined), when it is built here. */
  leaves(value) {
    value = this.plain(value);
    const all = leavesOf(value.type);
    if (value.k === 'undef') return all.map(() => null);
    if (value.k === 'zero') return all.map(({ type }) => ({ k: 'zero', type }));
    if (value.k === 'agg') return value.els.flatMap((el) => (isAggregate(el.type) ? this.leaves(el) : [el.k === 'undef' ? null : el]));
    if (value.k === 'instr' && value.op === 'insertvalue') {
      const leaves = [...this.leaves(value.args[0])], { first, type } = leafAt(value.type, value.path);
      if (isAggregate(type)) this.leaves(value.args[1]).forEach((leaf, i) => { leaves[first + i] = leaf; });
      else leaves[first] = this.plain(value.args[1]);
      return leaves;
    }
    return all.map((_, i) => ({ k: 'leaf', of: value, index: i, type: all[i].type }));
  }

  count_() {
    const { order, info } = this.flow;
    this.uses = new Map();
    this.site = new Map();
    const use = (value, block) => {
      for (const leaf of this.mentions(value)) {
        this.uses.set(leaf, (this.uses.get(leaf) ?? 0) + 1);
        this.site.set(leaf, block);
      }
    };
    // Vectors put together from several values and used whole more than once get a name.
    const whole = new Map();
    const consider = (value) => {
      const v = this.plain(value.k === 'byval' ? value.value : value);
      if (v.k === 'instr' && isVec(v.type) && (v.op === 'insertelement' || v.op === 'shufflevector') && !this.copied.has(v.block)) whole.set(v, (whole.get(v) ?? 0) + 1);
    };
    const each = (visit) => {
      for (const block of order) {
        if (this.copied.has(block)) continue;
        for (const instr of block.instructions) {
          if (instr.op === 'phi' || this.isView(instr)) continue;
          if (instr.op === 'getelementptr') {
            for (const { index } of variableParts(instr)) visit(index, block);
            visit(instr.args[0], block);
            continue;
          }
          for (const arg of instr.args) visit(arg, block);
        }
        for (const next of info.get(block).succs) this.edgeValues(block, next).forEach(([, value]) => visit(value, block));
        for (const next of info.get(block).succs) if (this.copied.has(next)) {
          this.enter(block, next, () => { for (const arg of next.terminator.args) visit(arg, block); });
        }
      }
    };
    each((value) => consider(value));
    for (const [value, count] of whole) {
      if (count < 2) continue;
      const lanes = this.lanes(value), sources = new Set(lanes.filter(Boolean).map((lane) => lane.of));
      if (sources.size > 1 && [...sources].some((of) => of.k === 'instr')) this.named.add(value);
    }
    this.laneCache.clear();
    each(use);
    for (const value of [...this.named]) for (const lane of this.lanesInside(value)) if (lane?.of.k === 'instr') {
      this.uses.set(lane.of, (this.uses.get(lane.of) ?? 0) + 2);
    }
  }
  lanesInside(value) {
    this.named.delete(value);
    const lanes = this.lanesOf(value);
    this.named.add(value);
    return lanes;
  }

  /** The phis of `to` set on the edge from `from`: [phi, value], undefined ones left out. */
  edgeValues(from, to) {
    if (this.copied.has(to)) return [];
    const set = [];
    for (const phi of to.instructions) {
      if (phi.op !== 'phi') break;
      if (this.alias.has(phi)) continue;
      const value = phi.args[phi.from.indexOf(from)];
      if (value.k !== 'undef' && value !== phi) set.push([phi, value]);
    }
    return set;
  }
  // In a copied block, its phis are what they are coming from `from`.
  enter(from, to, run) {
    const phis = to.instructions.filter((i) => i.op === 'phi');
    const cache = this.laneCache;
    this.laneCache = new Map();
    for (const phi of phis) this.env.set(phi, phi.args[phi.from.indexOf(from)]);
    const result = run();
    for (const phi of phis) this.env.delete(phi);
    this.laneCache = cache;
    return result;
  }

  // ---- Names -------------------------------------------------------------------------------------------------------

  fresh(type, value = null) {
    const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
    let n = this.count++, name = '';
    do {
      name = LETTERS[n % 26] + name;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    name = `_${name}`;
    const variable = { name, type, defs: [], uses: [], phi: false, value };
    this.vars.set(name, variable);
    return variable;
  }
  typeName(type) {
    if (isVec(type)) return `vec${type.n}${{ f32: 'f', i32: 'i', u32: 'u', bool: '<bool>' }[scalarName(type.el)]}`;
    if (isAggregate(type)) return this.structName(type);
    return scalarName(type);
  }
  structName(type) {
    const leaves = leavesOf(type).map((leaf) => this.typeName(leaf.type));
    const name = `S_${leaves.map((l) => l.replace(/<bool>/, 'b').replace('vec', 'v')).join('_')}`;
    if (!this.library.structs.has(name)) this.library.structs.set(name, `struct ${name} { ${leaves.map((l, i) => `${FIELD[i]}: ${l}`).join(', ')} }`);
    return name;
  }
  helper(name) {
    this.library.helpers.set(name, HELPERS[name] ?? fail(`no helper ${name} (${this.fn.name})`));
    return name;
  }

  // ---- Expressions -------------------------------------------------------------------------------------------------

  /** The text of an operand, as a value of its type. */
  operand(value) {
    if (value.k === 'byval') return this.pointer(value.value);
    value = this.plain(value);
    if (value.type.k === 'ptr') return this.pointer(value);
    if (isVec(value.type)) return this.vector(this.lanes(value), value.type);
    if (isAggregate(value.type)) return this.aggregate(value);
    const lane = this.laneOf(value);
    if (!lane) return expr(this.zero(value.type));
    return this.lane(lane);
  }
  lane({ of, lane }) {
    const from = this.leaf(of);
    return lane == null ? from : expr(`${from.s}.${LANE[lane]}`, [from]);
  }
  zero(type) {
    if (type.k === 'float') return '0f';
    if (type.k === 'ptr') return '0u';
    if (type.k === 'int' && type.bits === 1) return 'false';
    if (wide(type) || isVec(type) || isAggregate(type)) return `${this.typeName(type)}()`;
    return '0';
  }
  constant(value) {
    const { type } = value;
    if (value.k === 'zero' || value.k === 'null' || value.k === 'undef') return this.zero(type);
    if (type.k === 'float') return value.v.bits === undefined ? floatText(value.v) : `${this.helper('w_bits')}(${value.v.bits}u)`;
    if (type.bits === 1) return value.v ? 'true' : 'false';
    if (wide(type)) {
      const words = Array.from({ length: type.bits / 32 }, (_, i) => `${BigInt.asUintN(32, BigInt(value.v) >> BigInt(32 * i))}u`);
      return `${scalarName(type)}(${words.join(', ')})`;
    }
    const n = type.bits < 32 ? value.v & MASK[type.bits] : value.v | 0;
    return String(n);
  }
  /** A value that is not a view: its name, its pending text, or the constant's. */
  leaf(value) {
    if (value.local) return expr(value.local);
    if (value.k !== 'instr' && value.k !== 'param' && value.k !== 'leaf') return expr(this.constant(value));
    if (value.k === 'leaf') {
      const from = this.leaf(value.of);
      return expr(`${from.s}.${FIELD[value.index]}`, [from]);
    }
    if (value.k === 'instr' && value.op === 'extractvalue') {
      const { from, path } = this.aggregateOf(value), text = this.leaf(from);
      return expr(`${text.s}.${FIELD[leafAt(from.type, path).first]}`, [text]);
    }
    const known = this.exprs.get(value);
    if (known) {
      if (this.pending.has(value)) {
        this.pending.delete(value);
        this.exprs.delete(value);
      }
      return known;
    }
    if (value.k === 'instr' && value.op === 'phi') return this.phiName(value);
    throw Error(`${this.fn.name}: %${value.name} (${value.op}) used before it is written`);
  }
  phiName(phi) {
    const variable = this.fresh(phi.type, phi);
    variable.phi = true;
    const name = { s: variable.name, refs: [variable], reads: NONE };
    this.exprs.set(phi, name);
    return name;
  }
  vector(lanes, type) {
    const name = this.typeName(type), n = lanes.length;
    const runs = [];
    for (const lane of lanes) {
      const run = runs.at(-1);
      if (run && lane && run[0] && lane.lane != null && run[0].lane != null && run[0].of === lane.of) run.push(lane);
      else runs.push([lane]);
    }
    if (runs.length === 1 && lanes[0]?.lane != null) {
      const from = this.leaf(lanes[0].of), swizzle = lanes.map((lane) => LANE[lane.lane]).join('');
      return n === lanes[0].of.type.n && swizzle === LANE.slice(0, n) ? from : expr(`${from.s}.${swizzle}`, [from]);
    }
    // Undefined lanes of one vector's: as they are in it.
    const given = lanes.filter(Boolean);
    if (given.length && given.every((lane) => lane.lane != null && lane.of === given[0].of)) {
      const from = this.leaf(given[0].of), width = given[0].of.type.n;
      return expr(`${from.s}.${lanes.map((lane, i) => LANE[lane ? lane.lane : Math.min(i, width - 1)]).join('')}`, [from]);
    }
    if (given.length && given.every((lane) => lane.lane == null && (lane.of === given[0].of || lane.of.k !== 'instr' && lane.of.k !== 'param' && given[0].of.k !== 'instr' && given[0].of.k !== 'param' && this.constant(lane.of) === this.constant(given[0].of)))) {
      const from = this.leaf(given[0].of);
      return given[0].of.k === 'zero' || from.s === '0f' || from.s === '0' ? expr(`${name}()`) : expr(`${name}(${bare(from.s)})`, [from]);
    }
    if (!given.length) return expr(`${name}()`);
    const parts = runs.map((run) => {
      if (!run[0]) return expr(this.zero(type.el));
      if (run[0].lane == null) return this.leaf(run[0].of);
      const from = this.leaf(run[0].of);
      return expr(`${from.s}.${run.map((lane) => LANE[lane.lane]).join('')}`, [from]);
    });
    return expr(`${name}(${parts.map((part) => bare(part.s)).join(', ')})`, parts);
  }
  aggregate(value) {
    if (value.k === 'instr' && value.op !== 'insertvalue' || value.k === 'param') return this.leaf(value);
    const whole = this.wholeAggregate(value);
    if (whole && this.structName(whole.type) === this.structName(value.type)) return this.leaf(whole);
    const parts = this.leaves(value).map((leaf, i) => (leaf ? (leaf.k === 'leaf' ? this.leaf(leaf) : this.operand(leaf)) : expr(this.zero(leavesOf(value.type)[i].type))));
    return expr(`${this.structName(value.type)}(${parts.map((part) => bare(part.s)).join(', ')})`, parts);
  }

  // ---- Memory ------------------------------------------------------------------------------------------------------

  /**
   * What a pointer is computed from: its number (numbers.mjs), from a value that has a text of its own: an address
   * computed with a variable index is one.
   */
  address(value) {
    if (value.k === 'byval') value = value.value;
    value = this.plain(value);
    const { memory, inst } = this;
    if (value.k === 'null' || value.k === 'undef' || value.k === 'zero') return number();
    if (value.k === 'global') {
      if (USAGE.test(value.name)) return number();
      const { space, type } = this.module.globals.get(value.name);
      if (space !== 3) return number(null, this.library.constants.places.get(value.name) ?? fail(`no constant ${value.name}`));
      // A kernel has one workgroup array at most, from the first word on.
      this.workgroupWords = Math.max(this.workgroupWords ?? 0, sizeOf(type) / 4);
      return number(null, 0);
    }
    if (value.k === 'param' && inst.known?.[value.index]) return inst.known[value.index];
    if (value.k === 'param' && value.byval && inst.entry) return number(null, this.argumentPlaces.get(value));
    if (value.k === 'instr' && value.op === 'alloca') return number({ local: inst.locals.get(value).name });
    const isAddress = value.k === 'gep' || value.k === 'instr' && value.op === 'getelementptr';
    if (!isAddress) return number(value);
    const [source, base, indices] = value.k === 'gep' ? [value.source, value.base, value.indices] : [value.source, value.args[0], value.args.slice(1)];
    if (memory.spaceOf(inst, value) === 'private') {
      const [form, shape] = walked(this.address(base), memory.memoryOf(inst, base), source, indices);
      // What is constant into words is added where it is used.
      return form.vars.length ? number(value, shape.kids || shape.typed ? 0 : form.bytes) : form;
    }
    const { bytes, variable } = gepParts(source, indices), from = this.address(base);
    return variable.length ? number(value, from.bytes + bytes) : { ...from, bytes: from.bytes + bytes };
  }
  /** Where the value `off` bytes after a pointer is: { memory, base: expression or null, off: bytes in words }. */
  place(value, off = 0) {
    const memory = this.memory.memoryOf(this.inst, value), form = this.address(value);
    if (!memory?.id) return { memory, base: form.root && this.leaf(form.root), off: form.bytes + off };
    const [at, shape] = toValue(...into(form, memory, off));
    return this.placed_(at, shape);
  }
  /** What holds the value `off` bytes after a pointer. */
  memoryAt(value, off) {
    const memory = this.memory.memoryOf(this.inst, value);
    return memory?.id ? toValue(...into(number(), memory, off))[1] : memory;
  }
  /** A pointer whose text is written several times gets a name. */
  settled(value) {
    const { root } = this.address(value);
    if (root && this.pending.has(root)) this.name(root, this.pending.get(root));
  }
  placed_(form, shape) {
    return { memory: shape, base: this.sum(form), off: form.bytes };
  }
  /** A number's text, but for its bytes; null when it is 0. */
  sum({ root, k, c, places, vars }) {
    const terms = [], parts = [];
    const term = (text, by) => {
      if (/^\d+u$/.test(text.s) && typeof by === 'number') c += Number.parseInt(text.s, 10) * by;
      else {
        parts.push(text);
        terms.push(by === 1 ? text.s : by === 0.25 ? `(${text.s} >> 2u)` : `(${text.s} * ${typeof by === 'number' ? `${by}u` : by})`);
      }
    };
    if (root) term(this.leaf(root), k);
    for (const [name, by] of places) term(expr(name), by);
    for (const { index, k: by } of vars) {
      const text = this.operand(index), low = wide(index.type) ? expr(`${text.s}.x`, [text]) : text;
      term(/^\d+$/.test(low.s) ? expr(`${low.s}u`) : expr(`u32(${bare(low.s)})`, [low]), by);
    }
    if (c || !terms.length) terms.push(`${c < 0 ? `(${c >>> 0}u)` : `${c}u`}`);
    return terms.length === 1 ? expr(terms[0], parts) : expr(`(${terms.join(' + ')})`, parts);
  }
  /** An address computation with a variable index, but for the constant bytes that `address` leaves to its uses. */
  computed(gep) {
    const base = gep.args[0], memory = this.memory.memoryOf(this.inst, base);
    if (memory?.id) return this.sum(walked(this.address(base), memory, gep.source, gep.args.slice(1))[0]);
    const vars = variableParts(gep).map(({ index, stride }) => {
      // One of bytes goes from a word's start to another's, as a word is read or written there (OIDN's images).
      if (stride % 4 && stride !== 1) throw Error(`${this.fn.name}: a stride of ${stride} bytes in words`);
      return { index, k: stride / 4 };
    });
    return this.sum({ ...this.address(base), vars });
  }
  /** A pointer as a number, into the shape `to` where that is another (its first member's). */
  pointer(value, to = null) {
    if (value.k === 'null' || value.k === 'undef' || value.k === 'zero') return expr('0u');
    const memory = this.memory.memoryOf(this.inst, value);
    let form = this.address(value);
    if (memory?.id && to && to !== memory) form = convert(form, memory, to);
    if (form.bytes % 4) throw Error(`${this.fn.name}: a pointer into the middle of a word`);
    if (memory?.id) return this.offset(this.sum(form), form.bytes / 4);
    return this.offset(form.root && this.leaf(form.root), form.bytes / 4);
  }
  offset(base, words) {
    if (!base) return expr(`${words}u`);
    const known = /^(\d+)u$/.exec(base.s);
    if (known) return expr(`${Number(known[1]) + words}u`);
    return words ? expr(`(${bare(base.s)} ${words < 0 ? '-' : '+'} ${Math.abs(words)}u)`, [base]) : base;
  }
  /** The word a place is in, as text, and its byte in it. */
  word({ base, off }) {
    return { index: this.offset(base, Math.floor(off / 4)), byte: ((off % 4) + 4) % 4 };
  }
  // The array a memory is: its name, what its words are, and whether it holds them by fours (`quads`) or atomically.
  arrayOf(memory) {
    return ARRAYS[memory] ?? memory;
  }
  library_(name, text) {
    if (!this.library.helpers.has(name)) this.library.helpers.set(name, text());
    return name;
  }
  // One word of a memory at `index`, as the type asked for.
  word_(memory, index, as) {
    const { id, kind, quads, atomic } = this.arrayOf(memory), at = bare(index.s), reads = readsOf(memory), known = /^(\d+)u$/.exec(at);
    if (atomic) return expr(cast(`atomicLoad(&${id}[${at}])`, kind, as), [index], reads);
    if (!quads) return expr(cast(`${id}[${at}]`, kind, as), [index], reads);
    if (known) return expr(cast(`${id}[${known[1] >> 2}].${LANE[known[1] & 3]}`, kind, as), [], reads);
    const name = this.library_(`${id}_1${SHORT[as]}`, () => `fn ${id}_1${SHORT[as]}(p: u32) -> ${as} { return ${cast(`${id}[p >> 2u][p & 3u]`, kind, as)}; }`);
    return expr(`${name}(${at})`, [index], reads);
  }
  /** `n` words at `index` as a vector; `whole`: at a vector's own place in the memory. */
  words_(memory, index, el, n, whole) {
    const { id, kind, quads } = this.arrayOf(memory), short = SHORT[el], reads = readsOf(memory), known = /^(\d+)u$/.exec(index.s);
    const vector = (text, lanes = n) => (kind === el ? text : `bitcast<vec${lanes}${short}>(${text})`);
    if (quads && known && (known[1] & 3) + n <= 4) {
      const lane = known[1] & 3;
      return expr(vector(`${id}[${known[1] >> 2}]${n === 4 ? '' : `.${LANE.slice(lane, lane + n)}`}`), [], reads);
    }
    const fn = (suffix, body) => this.library_(`${id}_${suffix}${n}${short}`, () => `fn ${id}_${suffix}${n}${short}(p: u32) -> vec${n}${short} { ${body()} }`);
    const name = quads && whole
      ? fn('a', () => (n === 2 ? `let v = ${id}[p >> 2u]; return ${vector('select(v.xy, v.zw, (p & 2u) != 0u)')};` : `return ${vector(`${id}[p >> 2u]${n === 3 ? '.xyz' : ''}`)};`))
      : fn('', () => `return vec${n}${short}(${Array.from({ length: n }, (_, i) => this.word_(memory, { s: i ? `p + ${i}u` : 'p', refs: [], reads: NONE }, el).s).join(', ')});`);
    return expr(`${name}(${bare(index.s)})`, [index], reads);
  }
  load(place, type, align = 4) {
    const { memory } = place;
    if (memory.typed) return this.loadTyped(place, type);
    const { index, byte } = this.word(place);
    if (sizeOf(type.el ?? type) < 4) {
      const word = this.word_(memory, index, 'u32'), shifted = byte ? expr(`(${word.s} >> ${byte * 8}u)`, [word]) : word;
      if (isVec(type)) {
        if (type.n > 4 || sizeOf(type.el) !== 1 || byte) throw Error(`${this.fn.name}: loads <${type.n} x i${type.el.bits}>`);
        return expr(`vec${type.n}i(unpack4xU8(${bare(word.s)})${type.n < 4 ? `.${LANE.slice(0, type.n)}` : ''})`, [word]);
      }
      if (type.bits === 1) return expr(`((${shifted.s} & 1u) != 0u)`, [shifted]);
      return expr(`i32(${shifted.s} & ${MASK[type.bits]}u)`, [shifted]);
    }
    const lanes = isVec(type) ? type.n : wide(type) ? 2 : 1, el = isVec(type) ? scalarName(type.el) : wide(type) ? 'u32' : scalarName(type);
    if (lanes === 1) return this.word_(memory, index, el);
    return this.words_(memory, index, el, lanes, align >= (lanes === 2 ? 8 : 16));
  }
  // A value of an array of them, as the type asked for.
  loadTyped({ memory: { id, kind }, memory, base }, type) {
    const reads = new Set([memory]), text = `${id}[${bare(base.s)}]`;
    if (type.k === 'int' && type.bits === 1) return expr(`(${text} != 0)`, [base], reads);
    const want = this.typeName(type), have = /^vec4/.test(kind) && isVec(type) && type.n === 3 ? [`${text}.xyz`, kind.replace('4', '3')] : [text, kind];
    return expr(castAny(...have, want), [base], reads);
  }
  store(place, type, value, align = 4) {
    const { memory } = place;
    if (memory.typed) {
      const text = this.operand(value), at = `${memory.id}[${bare(place.base.s)}]`;
      const vec3 = /^vec4/.test(memory.kind) && isVec(type) && type.n === 3, have = type.bits === 1 ? 'bool' : this.typeName(type);
      const given = have === 'bool' ? `i32(${bare(text.s)})` : castAny(bare(text.s), have, vec3 ? memory.kind.replace('4', '3') : memory.kind);
      this.statement(`${at} = ${vec3 ? `${memory.kind}(${given}, ${at}.w)` : given};`, [place.base, text, ...(vec3 ? [place.base] : [])]);
      return;
    }
    const { index, byte } = this.word(place), { id, kind, quads, atomic } = this.arrayOf(memory);
    const put = (at, text, parts = []) => {
      const from = bare(at.s), known = /^(\d+)u$/.exec(from);
      if (atomic) this.statement(`atomicStore(&${id}[${from}], ${text});`, [at, ...parts]);
      else if (!quads) this.statement(`${id}[${from}] = ${text};`, [at, ...parts]);
      else if (known) this.statement(`${id}[${known[1] >> 2}].${LANE[known[1] & 3]} = ${text};`, parts);
      else {
        const name = this.library_(`${id}_put1`, () => `fn ${id}_put1(p: u32, v: ${kind}) { ${id}[p >> 2u][p & 3u] = v; }`);
        this.statement(`${name}(${from}, ${text});`, [at, ...parts]);
      }
    };
    if (sizeOf(type.el ?? type) < 4) {
      if (!memory.id) throw Error(`${this.fn.name}: stores part of a word in ${memory}`);
      const bits = isVec(type) ? 32 : sizeOf(type) * 8;
      let text = this.operand(value);
      if (isVec(type)) text = expr(`i32(pack4xU8(vec4u(${text.s}${type.n < 4 ? ', 0u' : ''})))`, [text]);
      else if (type.bits === 1) text = expr(`i32(${bare(text.s)})`, [text]);
      if (bits === 32) return put(index, cast(bare(text.s), 'i32', kind), [text]);
      const old = this.word_(memory, index, 'i32'), mask = 2 ** bits - 1;
      return put(index, cast(`(${old.s} & ${~(mask << (byte * 8))}) | ${byte ? `(${text.s} << ${byte * 8}u)` : text.s}`, 'i32', kind), [old, text]);
    }
    if (!isVec(type) && !wide(type)) {
      const text = this.operand(value);
      return put(index, cast(bare(text.s), scalarName(type), kind), [text]);
    }
    const n = isVec(type) ? type.n : 2, el = isVec(type) ? scalarName(type.el) : 'u32', lanes = isVec(type) ? this.lanes(value) : null;
    if (lanes && (lanes.some((lane) => !lane) || !quads && lanes.every((lane) => lane.lane == null))) {
      // Lane by lane where they are apart anyway, or some are not given.
      const base = this.stable(index), seen = new Set();
      for (const lane of lanes) if (lane) {
        if (seen.has(lane.of) && this.pending.has(lane.of)) this.name(lane.of, this.pending.get(lane.of));
        seen.add(lane.of);
      }
      lanes.map((lane) => lane && this.lane(lane)).forEach((text, i) => { if (text) put(this.offset(base, i), cast(bare(text.s), el, kind), [text]); });
      return;
    }
    const short = SHORT[el], text = this.operand(value), v = kind === el ? 'v' : `bitcast<vec${n}${SHORT[kind]}>(v)`, four = `vec4${SHORT[kind]}`;
    // Vectors of three and four are at a place of their own wherever memory is of whole vectors; pairs may not be.
    const across = quads && n === 2 && align < 8, suffix = `put${across ? '_' : ''}${n}${short}`;
    const name = this.library_(`${id}_${suffix}`, () => `fn ${id}_${suffix}(p: u32, v: vec${n}${short}) { ${across ? `let w = ${v}; let q = p + 1u; ${id}[p >> 2u][p & 3u] = w.x; ${id}[q >> 2u][q & 3u] = w.y;` : !quads
      ? Array.from({ length: n }, (_, i) => (atomic ? `atomicStore(&${id}[p + ${i}u], ${cast(`v.${LANE[i]}`, el, kind)});` : `${id}[p${i ? ` + ${i}u` : ''}] = ${cast(`v.${LANE[i]}`, el, kind)};`)).join(' ')
      : n === 4 ? `${id}[p >> 2u] = ${v};`
        : n === 3 ? `let i = p >> 2u; ${id}[i] = ${four}(${v}, ${id}[i].w);`
          : `let i = p >> 2u; let o = ${id}[i]; ${id}[i] = select(${four}(o.xy, ${v}), ${four}(${v}, o.zw), (p & 2u) == 0u);`} }`);
    this.statement(`${name}(${bare(index.s)}, ${bare(text.s)});`, [index, text]);
  }
  /** A text as a value of its own, to be written once. */
  made(text, type) {
    const value = { k: 'instr', op: 'made', name: 'made', type };
    this.exprs.set(value, text);
    return value;
  }
  /** An aggregate read at a pointer, member by member. */
  loadAll(pointer, type, align) {
    if (!isAggregate(type)) return this.load(this.place(pointer), type, align);
    this.settled(pointer);
    const parts = leavesOf(type).map((leaf) => this.load(this.place(pointer, leaf.at), leaf.type));
    return expr(`${this.structName(type)}(${parts.map((part) => bare(part.s)).join(', ')})`, parts);
  }
  storeAll(pointer, value, align) {
    if (value.type.k === 'ptr') {
      const memory = this.memory.memoryOf(this.inst, pointer);
      value = this.made(this.pointer(value, memory?.pointee ? find(memory.pointee) : null), value.type);
    }
    if (!isAggregate(value.type)) return this.store(this.place(pointer), value.type, value, align);
    this.settled(pointer);
    this.leaves(value).forEach((leaf, i) => {
      const { at, type } = leavesOf(value.type)[i];
      if (leaf) this.store(this.place(pointer, at), type, leaf);
    });
  }

  // What a copy or a fill touches, piece by piece: a value of a typed shape, or a run of words.
  parts_(pointer, bytes) {
    const memory = this.memory.memoryOf(this.inst, pointer);
    if (!memory?.id) return null;
    const form = this.address(pointer);
    return pieces(form, memory, bytes).flatMap((piece) => (piece.shape.typed
      ? Array.from({ length: Math.max(1, Math.floor(piece.bytes / piece.shape.unit)) }, (_, i) => ({ ...piece, off: piece.off + i * piece.shape.unit, form: { ...piece.form, c: piece.form.c + i }, bytes: piece.shape.unit }))
      : [piece]));
  }
  copy([to, from, size]) {
    if (size.k !== 'const' || size.v % 4) throw Error(`${this.fn.name}: copies ${size.v ?? 'a varying number of'} bytes`);
    [to, from].forEach((pointer) => this.settled(pointer));
    const targets = this.parts_(to, size.v), sources = this.parts_(from, size.v);
    this.flush(targets ? new Set(targets.map(({ shape }) => shape)) : new Set([this.memory.memoryOf(this.inst, to)]));
    // By the pieces of the side that has them; the other has the same, or is words.
    for (const { off, bytes, shape } of targets ?? sources ?? [{ off: 0, bytes: size.v, shape: null }]) {
      const target = this.place(to, off), source = this.place(from, off);
      if (shape?.typed || target.memory.typed || source.memory.typed) {
        const type = typeOfKind((target.memory.typed ? target : source).memory.kind, Math.min(bytes, 16));
        this.store(target, type, this.made(this.load(source, type, 16), type));
      } else this.copyWords(target, source, bytes / 4);
    }
  }
  copyWords(target, source, words) {
    const [d, s] = [target, source].map((place) => this.stable(this.word(place).index));
    const a = this.arrayOf(target.memory), name = this.library_(`copy_${this.arrayOf(source.memory).id}_${a.id}`, () => {
      const word = this.word_(source.memory, { s: 's + i', refs: [], reads: NONE }, a.kind).s, at = 'd + i';
      return `fn copy_${this.arrayOf(source.memory).id}_${a.id}(d: u32, s: u32, n: u32) { for (var i = 0u; i < n; i++) { ${a.quads ? `let j = ${at}; ${a.id}[j >> 2u][j & 3u]` : `${a.id}[${at}]`} = ${word}; } }`;
    });
    this.statement(`${name}(${bare(d.s)}, ${bare(s.s)}, ${words}u);`, [d, s]);
  }
  fill([to, value, size]) {
    if (size.k !== 'const' || size.v % 4 || !(value.k === 'zero' || value.v === 0)) throw Error(`${this.fn.name}: fills ${size.v} bytes with ${value.v}`);
    this.settled(to);
    const targets = this.parts_(to, size.v);
    if (!targets) throw Error(`${this.fn.name}: fills other memory than a local`);
    this.flush(new Set(targets.map(({ shape }) => shape)));
    for (const { off, bytes, shape } of targets) {
      const target = this.place(to, off);
      if (shape.typed) {
        this.statement(`${shape.id}[${bare(target.base.s)}] = ${shape.kind === 'f32' ? '0f' : /^vec/.test(shape.kind) ? `${shape.kind}()` : shape.kind === 'u32' ? '0u' : '0'};`, [target.base]);
        continue;
      }
      const d = this.stable(this.word(target).index), { id, quads, kind } = shape;
      const name = this.library_(`clear_${id}`, () => `fn clear_${id}(d: u32, n: u32) { for (var i = d; i < d + n; i++) { ${quads ? `${id}[i >> 2u][i & 3u]` : `${id}[i]`} = ${kind === 'f32' ? '0f' : '0'}; } }`);
      this.statement(`${name}(${bare(d.s)}, ${bytes / 4}u);`, [d]);
    }
  }
  /** An expression as one that can be written several times. */
  stable(text) {
    if (/^(\d+u|_?\w+|\([LE]\d+ \+ \d+u\))$/.test(text.s)) return text;
    return this.define({ k: 'ptr' }, text);
  }

  // ---- Statements --------------------------------------------------------------------------------------------------

  use(text, scope = this.scope) {
    for (const variable of text.refs) variable.uses.push(scope);
  }
  statement(s, parts = []) {
    parts.forEach((part) => this.use(part));
    this.scope.items.push({ t: 'text', s });
  }
  /** A new name for `text`, defined here. */
  define(type, text, value = null) {
    const variable = this.fresh(type, value);
    this.use(text);
    variable.defs.push(this.scope);
    this.scope.items.push({ t: 'def', variable, s: bare(text.s) });
    return { s: variable.name, refs: [variable], reads: NONE };
  }
  name(value, text) {
    this.pending.delete(value);
    this.exprs.set(value, this.define(value.type, text, value));
  }
  /** Before `memories` change: what was to be read from them later is read now. */
  flush(memories) {
    for (const [value, text] of [...this.pending]) {
      if (text.reads === NONE || !(memories === 'all' || [...text.reads].some((memory) => memories.has(memory)))) continue;
      if (this.pending.has(value)) this.name(value, text);
    }
  }
  /** A computed value: written where it is used once, or named. */
  put(value, text, { pure = true } = {}) {
    const uses = this.uses.get(value) ?? 0;
    if (!uses && pure) return;
    const site = this.site.get(value), here = value.block;
    const loop = (block) => this.flow.info.get(block)?.loop;
    const inline = pure && uses === 1 && text.s.length < MAX_EXPRESSION && loop(site) === loop(here) && (text.reads === NONE || site === here);
    const known = !text.refs.length && /\bUSES_/.test(text.s) || /^_?\w+$/.test(text.s) && !text.refs.some((v) => v.phi);
    if (inline || pure && known && text.reads === NONE) {
      this.exprs.set(value, text);
      if (inline) this.pending.set(value, text);
    } else this.name(value, text);
  }

  // ---- Instructions ------------------------------------------------------------------------------------------------

  instruction(instr) {
    const { op, args, type } = instr;
    if (op === 'phi' || op === 'alloca') return;
    if (this.named.has(instr)) {
      this.name(instr, this.vector(this.lanesInside(instr), type));
      return;
    }
    if (this.isView(instr)) return;
    switch (op) {
      case 'load': {
        if (args[0].k === 'global' && USAGE.test(args[0].name)) {
          this.exprs.set(instr, expr(`USES_${args[0].name.replace(USAGE, '')}`));
          return;
        }
        if (!this.uses.get(instr)) return;
        this.put(instr, this.loadAll(args[0], type, instr.align));
        return;
      }
      case 'store': {
        if (args[0].k === 'undef') return;
        this.flush(new Set(leavesOf(args[0].type).map((leaf) => this.memoryAt(args[1], leaf.at))));
        this.storeAll(args[1], args[0], instr.align);
        return;
      }
      case 'getelementptr': {
        return this.put(instr, this.computed(instr));
      }
      case 'call': return this.call(instr);
      case 'atomicrmw': {
        const place = this.place(args[0]), { index } = this.word(place), by = this.operand(args[1]), name = place.memory === 'workgroup' ? 'W' : 'A';
        const fn = { add: 'atomicAdd', sub: 'atomicSub', or: 'atomicOr', and: 'atomicAnd', max: 'atomicMax', min: 'atomicMin', xchg: 'atomicExchange' }[instr.operation] ?? fail(instr.operation);
        this.flush(new Set([place.memory]));
        const text = expr(`${fn}(&${name}[${bare(index.s)}], ${name === 'A' ? `u32(${bare(by.s)})` : bare(by.s)})`, [index, by]);
        if (this.uses.get(instr)) this.name(instr, name === 'A' ? expr(`i32(${text.s})`, [text]) : text);
        else this.statement(`${text.s};`, [text]);
        return;
      }
      case 'cmpxchg': {
        const place = this.place(args[0]), { index } = this.word(place), [was, to] = args.slice(1).map((arg) => this.operand(arg));
        this.flush(new Set([place.memory]));
        const result = this.define({ k: 'infer' }, expr(`atomicCompareExchangeWeak(&A[${bare(index.s)}], u32(${bare(was.s)}), u32(${bare(to.s)}))`, [index, was, to]));
        this.name(instr, expr(`${this.structName(type)}(i32(${result.s}.old_value), ${result.s}.exchanged)`, [result]));
        return;
      }
      case 'select': case 'icmp': case 'fcmp':
        return this.put(instr, this[op](instr));
      case 'extractelement': {
        const [from, index] = args.map((arg) => this.operand(arg));
        return this.put(instr, expr(`${from.s}[${bare(index.s)}${wide(args[1].type) ? '.x' : ''}]`, [from, index]));
      }
      case 'insertelement': {
        // At an index known only at run time: lane by lane.
        const [from, element, index] = args.map((arg) => this.stable2(arg));
        const at = wide(args[2].type) ? `${index.s}.x` : `u32(${index.s})`;
        const lanes = Array.from({ length: type.n }, (_, i) => `select(${from.s}.${LANE[i]}, ${element.s}, ${at} == ${i}u)`);
        return this.put(instr, expr(`${this.typeName(type)}(${lanes.join(', ')})`, [from, element, index]));
      }
      case 'fneg': {
        const [a] = args.map((arg) => this.operand(arg));
        return this.put(instr, expr(`(-${a.s})`, [a]));
      }
      case 'trunc': case 'zext': case 'sext': case 'fptosi': case 'fptoui': case 'sitofp': case 'uitofp': case 'bitcast': case 'ptrtoint': case 'inttoptr':
        return this.put(instr, this.cast(instr));
      case 'fence': return;
      default: return this.put(instr, this.binary(instr));
    }
  }
  stable2(value) {
    const text = this.operand(value);
    return /^[-\w.]+$/.test(text.s) ? text : this.define(value.type, text);
  }

  binary(instr) {
    const { op, args, type } = instr, scalar = type.el ?? type;
    if (wide(type)) {
      const [a, b] = args.map((arg) => this.operand(arg));
      if (/^(and|or|xor)$/.test(op)) return expr(`(${a.s} ${BINARY[op]} ${b.s})`, [a, b]);
      if (type.bits !== 64) throw Error(`${this.fn.name}: ${op} of i${type.bits}`);
      const shift = /^(shl|lshr)$/.test(op), name = this.helper({ add: 'add64', sub: 'sub64', mul: 'mul64', shl: 'shl64', lshr: 'shr64' }[op] ?? fail(`i64 ${op} in ${this.fn.name}`));
      return expr(`${name}(${bare(a.s)}, ${shift ? `${b.s}.x` : bare(b.s)})`, [a, b]);
    }
    const splat = (arg) => {
      // WGSL takes a scalar beside a vector.
      if (!isVec(type) || scalar.k !== 'float') return this.operand(arg);
      const lanes = this.lanes(arg);
      if (lanes[0] && lanes[0].lane == null && lanes.every((lane) => lane && lane.lane == null && lane.of === lanes[0].of)) return this.leaf(lanes[0].of);
      if (lanes[0] && lanes.every((lane) => lane && lane.lane != null && lane.lane === lanes[0].lane && lane.of === lanes[0].of)) return this.lane(lanes[0]);
      return this.operand(arg);
    };
    if (scalar.bits === 1) {
      const [a, b] = args.map((arg) => this.operand(arg));
      if (op === 'xor') {
        if (b.s === 'true') return expr(`(!${a.s})`, [a]);
        return expr(`(${a.s} != ${b.s})`, [a, b]);
      }
      return expr(`(${a.s} ${BINARY[op]} ${b.s})`, [a, b]);
    }
    const bits = scalar.bits;
    const clip = (text) => (bits < 32 ? expr(`(${text.s} & ${isVec(type) ? `${this.typeName(type)}(${MASK[bits]})` : MASK[bits]})`, [text]) : text);
    const v = isVec(type), u = v ? `vec${type.n}u` : 'u32', s = v ? this.typeName(type) : 'i32';
    if (op === 'shl' || op === 'lshr' || op === 'ashr') {
      const [a, b] = args.map((arg) => this.operand(arg)), by = /^\d+$/.test(b.s) ? `${b.s}u` : `${u}(${bare(b.s)})`;
      if (op === 'shl') return clip(expr(`(${a.s} << ${by})`, [a, b]));
      if (op === 'lshr') return bits < 32 ? expr(`(${a.s} >> ${by})`, [a, b]) : expr(`${s}(${u}(${bare(a.s)}) >> ${by})`, [a, b]);
      if (bits < 32) throw Error('ashr of a narrow integer');
      return expr(`(${a.s} >> ${by})`, [a, b]);
    }
    if (op === 'udiv' || op === 'urem') {
      const [a, b] = args.map((arg) => this.operand(arg)), word = (t) => unsigned(t.s, u);
      return expr(`${s}(${word(a)} ${op === 'udiv' ? '/' : '%'} ${word(b)})`, [a, b]);
    }
    const a = splat(args[0]), b = /^\(?-/.test(a.s) || true ? splat(args[1]) : null;
    if (v && scalar.k === 'float' && !this.isWide(args[0], a) && !this.isWide(args[1], b)) return expr(`${this.typeName(type)}(${a.s} ${BINARY[op]} ${b.s})`, [a, b]);
    const text = `(${a.s} ${BINARY[op] ?? fail(`${op} in ${this.fn.name}`)} ${b.s[0] === '-' ? `(${b.s})` : b.s})`;
    return scalar.k === 'int' && /^(add|sub|mul)$/.test(op) ? clip(expr(text, [a, b])) : expr(text, [a, b]);
  }
  // Whether splat() left the operand a vector.
  isWide(arg) {
    const lanes = this.lanes(arg), [first] = lanes;
    return !(first && lanes.every((lane) => lane && lane.of === first.of && lane.lane === first.lane));
  }

  icmp(instr) {
    const { predicate, args } = instr, { type } = args[0], [a, b] = args.map((arg) => (arg.k === 'null' ? expr('0u') : this.operand(arg)));
    const op = PREDICATES[predicate];
    if (wide(type)) {
      if (predicate === 'eq') return expr(`all(${a.s} == ${b.s})`, [a, b]);
      if (predicate === 'ne') return expr(`any(${a.s} != ${b.s})`, [a, b]);
      const less = this.helper(predicate[0] === 'u' ? 'lt64u' : 'lt64s'), swap = /gt|le/.test(predicate), not = /ge|le/.test(predicate);
      return expr(`${not ? '(!' : ''}${less}(${swap ? `${bare(b.s)}, ${bare(a.s)}` : `${bare(a.s)}, ${bare(b.s)}`})${not ? ')' : ''}`, [a, b]);
    }
    if (type.k === 'ptr' || /^(eq|ne)$/.test(predicate)) return expr(`(${a.s} ${op} ${b.s})`, [a, b]);
    if (predicate[0] === 'u' && (type.el ?? type).bits === 32) {
      const u = isVec(type) ? `vec${type.n}u` : 'u32', word = (t) => unsigned(t.s, u);
      return expr(`(${word(a)} ${op} ${word(b)})`, [a, b]);
    }
    if (predicate[0] === 's' && (type.el ?? type).bits < 32) {
      const shift = 32 - type.bits, signed = (t) => `(${t.s} << ${shift}u)`;
      return expr(`(${signed(a)} ${op} ${signed(b)})`, [a, b]);
    }
    return expr(`(${a.s} ${op} ${b.s})`, [a, b]);
  }
  fcmp(instr) {
    const { predicate, args } = instr, [a, b] = args.map((arg) => this.operand(arg));
    if (predicate === 'ord' || predicate === 'uno') {
      const sign = predicate === 'ord' ? '==' : '!=';
      return expr(`(${a.s} ${sign} ${a.s})`, [a]);
    }
    return expr(`(${a.s} ${FLOAT_PREDICATES[predicate]} ${b.s})`, [a, b]);
  }
  select(instr) {
    const c = this.operand(instr.args[0]), [a, b] = instr.args.slice(1).map((arg) => this.given(arg, instr)), { type } = instr;
    if (type.bits === 1) {
      if (b.s === 'false') return expr(`(${c.s} && ${a.s})`, [c, a]);
      if (a.s === 'true') return expr(`(${c.s} || ${b.s})`, [c, b]);
      if (a.s === 'false') return expr(`(!${c.s} && ${b.s})`, [c, b]);
      if (b.s === 'true') return expr(`(!${c.s} || ${a.s})`, [c, a]);
    }
    if (isAggregate(type)) throw Error(`${this.fn.name}: chooses an aggregate`);
    return expr(`select(${bare(b.s)}, ${bare(a.s)}, ${bare(c.s)})`, [b, a, c]);
  }
  cast(instr) {
    const { op, type, args: [arg] } = instr, from = arg.type, a = this.operand(arg), to = this.typeName(type);
    const v = isVec(type), scalar = type.el ?? type, source = from.el ?? from;
    switch (op) {
      case 'trunc':
        if (wide(source)) return type.bits === 32 ? expr(`i32(${a.s}.x)`, [a]) : type.bits === 64 ? fail('trunc to i64') : type.bits === 1 ? expr(`((${a.s}.x & 1u) != 0u)`, [a]) : expr(`i32(${a.s}.x & ${MASK[type.bits]}u)`, [a]);
        if (scalar.bits === 1) return v ? expr(`((${a.s} & ${this.typeName(from)}(1)) != ${this.typeName(from)}())`, [a]) : expr(`((${a.s} & 1) != 0)`, [a]);
        return expr(`(${a.s} & ${v ? `${to}(${MASK[scalar.bits]})` : MASK[scalar.bits]})`, [a]);
      case 'zext':
        if (wide(type)) return expr(`vec2u(${source.bits === 1 ? `u32(${bare(a.s)})` : `u32(${bare(a.s)})`}, 0u)`, [a]);
        return v ? expr(`select(${to}(), ${to}(1), ${bare(a.s)})`, [a]) : expr(`i32(${bare(a.s)})`, [a]);
      case 'sext': {
        if (wide(type)) {
          const x = /^[-\w.]+$/.test(a.s) ? a : this.define(from, a);
          return expr(`vec2u(u32(${x.s}), u32(${x.s} >> 31u))`, [x]);
        }
        if (source.bits === 1) return expr(`select(${v ? `${to}()` : '0'}, ${v ? `${to}(-1)` : '-1'}, ${bare(a.s)})`, [a]);
        const shift = 32 - source.bits, by = v ? `vec${type.n}u(${shift}u)` : `${shift}u`;
        return expr(`((${a.s} << ${by}) >> ${by})`, [a]);
      }
      case 'fptosi': return expr(`${to}(${bare(a.s)})`, [a]);
      case 'fptoui': return expr(`${to}(${v ? `vec${type.n}u` : 'u32'}(${bare(a.s)}))`, [a]);
      case 'sitofp': return wide(source) ? fail('sitofp i64') : expr(`${to}(${bare(a.s)})`, [a]);
      case 'uitofp':
        if (wide(source)) {
          const x = /^[-\w.]+$/.test(a.s) ? a : this.define(from, a);
          return expr(`(f32(${x.s}.y) * 4294967296f + f32(${x.s}.x))`, [x]);
        }
        if (source.bits === 1) return v ? expr(`select(${to}(), ${to}(1f), ${bare(a.s)})`, [a]) : expr(`f32(${bare(a.s)})`, [a]);
        return expr(`${to}(${v ? `vec${type.n}u` : 'u32'}(${bare(a.s)}))`, [a]);
      case 'bitcast': {
        const bytes = (t) => isVec(t) && t.el.k === 'int' && t.el.bits === 8;
        if (bytes(from)) return expr(`${to === 'i32' ? 'i32' : `bitcast<${to}>`}(pack4xU8(vec4u(${bare(a.s)})))`, [a]);
        if (bytes(type)) return expr(`vec4i(unpack4xU8(${from.k === 'float' ? `bitcast<u32>(${bare(a.s)})` : `u32(${bare(a.s)})`}))`, [a]);
        return expr(`bitcast<${to}>(${bare(a.s)})`, [a]);
      }
      case 'ptrtoint': return expr(`i32(${bare(a.s)})`, [a]);
      default: throw Error(`${op} in ${this.fn.name}`);
    }
  }

  call(instr) {
    const { callee, args, type } = instr, { memory, inst } = this;
    const target = inst.calls.get(instr);
    if (target) {
      if (target.writes.size) this.flush(target.writes);
      const given = args.flatMap((arg, i) => (target.known?.[i] ? [] : [arg.type.k === 'ptr' ? this.pointer(arg, memory.memoryOf(target, target.fn.params[i])) : this.operand(arg)]));
      const reads = new Set(target.reads);
      const text = expr(`${target.name}(${given.map((arg) => bare(arg.s)).join(', ')})`, given, reads);
      if (type.k === 'void') this.statement(`${text.s};`, [text]);
      else if (!target.writes.size) this.put(instr, text);
      else if (this.uses.get(instr)) this.name(instr, text);
      else this.statement(`${text.s};`, [text]);
      return;
    }
    if (callee === IMAGE) {
      const at = this.operand(args[0]);
      return this.put(instr, expr(`i32(I[${bare(unsigned(at.s, 'u32'))}])`, [at]));
    }
    const work = { webgpu_global_id: 'global_id', webgpu_local_id: 'local_id', webgpu_group_id: 'group_id', webgpu_num_groups: 'num_groups' }[callee];
    if (work) return this.put(instr, expr(`i32(${work})`));
    if (callee === 'webgpu_local_size') return this.put(instr, expr('WORKGROUP_SIZE'));
    if (callee === 'webgpu_workgroup_barrier') {
      this.flush('all');
      this.statement('workgroupBarrier();');
      this.statement('storageBarrier();');
      return;
    }
    if (/^llvm\.mem(cpy|move)/.test(callee)) return this.copy(args);
    if (/^llvm\.memset/.test(callee)) return this.fill(args);
    if (/^llvm\.trap/.test(callee)) return;
    const name = callee.startsWith('llvm.') ? callee.replace(/\.(v\d+)?[fi]\d+.*$/, '') : readableName(callee), shape = args[0].type;
    if (/^llvm\.(umin|umax)$/.test(name)) {
      const [a, b] = args.map((arg) => this.operand(arg)), u = isVec(type) ? `vec${type.n}u` : 'u32', word = (t) => unsigned(t.s, u);
      return this.put(instr, expr(`${this.typeName(type)}(${name.slice(6)}(${word(a)}, ${word(b)}))`, [a, b]));
    }
    if (/^llvm\.(fmuladd|fma)$/.test(name)) {
      const [a, b, c] = args.map((arg) => this.operand(arg));
      return this.put(instr, expr(`(${a.s} * ${b.s} + ${c.s})`, [a, b, c]));
    }
    if (/^llvm\.fsh[lr]$/.test(name)) {
      // A rotation: both halves are the same word.
      if (args[0] !== args[1] || args[2].k !== 'const') throw Error(`${this.fn.name}: a funnel shift that is no rotation`);
      const x = this.stable2(args[0]), by = args[2].v & 31, left = name.endsWith('l') ? by : 32 - by;
      return this.put(instr, expr(`((${x.s} << ${left}u) | i32(u32(${x.s}) >> ${32 - left}u))`, [x]));
    }
    if (name === 'fmod') {
      const [a, b] = args.map((arg) => this.operand(arg));
      return this.put(instr, expr(`(${a.s} % ${b.s})`, [a, b]));
    }
    const builtin = BUILTINS[name];
    if (!builtin) throw Error(`${this.fn.name}: no WGSL for ${callee}`);
    const given = (/^llvm\.(ctlz|cttz|abs)$/.test(name) ? args.slice(0, 1) : args).map((arg) => this.operand(arg));
    const fn = builtin.startsWith('w_') ? this.helper(`${builtin}${suffix(shape)}`) : builtin;
    return this.put(instr, expr(`${fn}(${given.map((arg) => bare(arg.s)).join(', ')})`, given));
  }

  // ---- Control flow ------------------------------------------------------------------------------------------------

  within(scope, run) {
    const outer = this.scope;
    this.scope = scope;
    const result = run();
    this.scope = outer;
    return result;
  }
  go(target) {
    if (!this.goIds.has(target)) this.goIds.set(target, this.goIds.size + 1);
    this.targeted.add(target);
    return this.goIds.get(target);
  }

  /** `block` and all that is placed with it. True if control goes on after it. */
  region(block, frames) {
    const exits = this.placed.after.get(block), loop = this.flow.loops.get(block);
    if (!loop) return this.sequence(block, frames);
    const body = new Scope(this.scope);
    const frame = { t: 'loop', header: block, up: exits ? { t: 'seq', rest: exits, up: frames } : frames };
    this.within(body, () => {
      this.sequence(block, frame);
      if (this.checked.has(frame)) {
        if (this.targeted.has(block)) this.scope.items.push({ t: 'text', s: `if (go == ${this.go(block)}) { go = 0; continue; }` });
        this.scope.items.push({ t: 'text', s: 'if (go != 0) { break; }' });
      }
    });
    this.scope.items.push({ t: 'loop', body });
    return this.followers(exits ?? [], frames);
  }
  // What a scene must use (`#if`) for control to reach each block: what every way to it needs.
  needs() {
    const { order, info } = this.flow, needs = new Map([[order[0], new Set()]]);
    for (let changed = true; changed;) {
      changed = false;
      for (const block of order.slice(1)) {
        let all = null;
        for (const from of info.get(block).preds) {
          if (!needs.has(from)) continue;
          const { op, args, targets } = from.terminator;
          const taken = op === 'br' && targets.length === 2 && targets[0] !== targets[1] ? usesIn(args[0], targets[0] === block) : NONE;
          const here = new Set([...needs.get(from), ...taken]);
          all = all ? new Set([...all].filter((use) => here.has(use))) : here;
        }
        if (all && (!needs.has(block) || all.size !== needs.get(block).size)) {
          needs.set(block, all);
          changed = true;
        }
      }
    }
    return needs;
  }
  sequence(block, frames) {
    const follow = this.placed.follow.get(block);
    this.block(block, follow ? { t: 'seq', rest: follow, up: frames } : frames);
    return this.followers(follow ?? [], frames);
  }
  followers(list, frames) {
    list.forEach((block, i) => {
      const rest = list.slice(i + 1), inner = rest.length ? { t: 'seq', rest, up: frames } : frames, { idom } = this.flow.info.get(block);
      // What only a scene using something reaches is only for it, wherever it is written.
      const uses = [...this.required.get(block)].filter((use) => !this.required.get(idom).has(use));
      if (uses.length) {
        const outer = this.scope, scope = new Scope(outer);
        outer.items.push({ t: 'uses', uses, body: scope });
        this.within(scope, () => this.follower(block, inner));
      } else this.follower(block, inner);
    });
  }
  follower(block, inner) {
    {
      if (!this.guarded.has(block)) {
        if (this.targeted.has(block)) this.scope.items.push({ t: 'text', s: 'go = 0;' });
        this.region(block, inner);
        return;
      }
      const scope = new Scope(this.scope);
      const cond = this.targeted.has(block) ? `go == 0 || go == ${this.go(block)}` : 'go == 0';
      if (this.targeted.has(block)) scope.items.push({ t: 'text', s: 'go = 0;' });
      this.within(scope, () => this.region(block, inner));
      this.scope.items.push({ t: 'if', cond, then: scope, otherwise: null });
    }
  }

  block(block, frames) {
    for (const instr of block.instructions.slice(0, -1)) this.instruction(instr);
    const { op, args, targets, cases } = block.terminator;
    switch (op) {
      case 'ret':
        if (args.length) {
          const text = this.returned(args[0]);
          this.statement(`return ${bare(text.s)};`, [text]);
        } else this.statement('return;');
        return;
      case 'unreachable': return;
      case 'br': {
        if (targets.length === 1 || targets[0] === targets[1]) return void this.edge(block, targets[0], frames);
        const cond = this.operand(args[0]);
        this.use(cond);
        const then = new Scope(this.scope), otherwise = new Scope(this.scope);
        this.within(then, () => this.edge(block, targets[0], frames));
        this.within(otherwise, () => this.edge(block, targets[1], frames));
        this.scope.items.push({ t: 'if', cond: bare(cond.s), then, otherwise });
        return;
      }
      case 'switch': {
        const large = wide(args[0].type), on = large ? this.stable2(args[0]) : this.operand(args[0]);
        this.use(on);
        const inner = { t: 'switch', up: frames }, by = new Map();
        targets.slice(1).forEach((target, i) => (by.get(target) ?? by.set(target, []).get(target)).push(cases[i]));
        const list = [...by].filter(([target]) => target !== targets[0]).map(([target, values]) => {
          const body = new Scope(this.scope);
          this.within(body, () => this.edge(block, target, inner));
          return { values: values.map((v) => this.constant({ k: 'const', type: args[0].type, v })), body };
        });
        const body = new Scope(this.scope);
        this.within(body, () => this.edge(block, targets[0], inner));
        this.scope.items.push({ t: large ? 'cases' : 'switch', on: bare(on.s), cases: list, body });
        return;
      }
      default: throw Error(op);
    }
  }

  edge(from, to, frames) {
    if (this.copied.has(to)) {
      this.enter(from, to, () => {
        const text = to.terminator.args.length ? this.returned(to.terminator.args[0]) : null;
        this.statement(text ? `return ${bare(text.s)};` : 'return;', text ? [text] : []);
      });
      return;
    }
    this.assign(this.edgeValues(from, to));
    const { info } = this.flow;
    if (this.placed.inline.has(to) && info.get(to).index > info.get(from).index) this.region(to, frames);
    else this.jump(to, frames);
  }
  returned(value) {
    return value.type.k === 'ptr' && this.inst.result ? this.pointer(value, find(this.inst.result)) : this.operand(value);
  }
  // `value` as `to`, the pointer it is given to, counts.
  given(value, to) {
    if (value.type.k !== 'ptr') return this.operand(value);
    const memory = this.memory.memoryOf(this.inst, to);
    return this.pointer(value, memory?.id ? memory : null);
  }
  // A block's phis, all at once: one whose old value another needs is kept first.
  assign(sets) {
    const texts = sets.map(([phi, value]) => {
      const text = this.given(value, phi), name = this.exprs.get(phi) ?? this.phiName(phi);
      return { variable: name.refs[0], text };
    }).filter(({ variable, text }) => text.s !== variable.name);
    texts.forEach((set, i) => {
      if (texts.some((later, j) => j > i && later.text.refs.includes(set.variable))) {
        for (const later of texts.slice(i + 1)) if (later.text.refs.includes(set.variable)) later.text = this.define(later.variable.type, later.text);
      }
    });
    for (const { variable, text } of texts) {
      this.use(text);
      variable.defs.push(this.scope);
      this.scope.items.push({ t: 'text', s: `${variable.name} = ${bare(text.s)};` });
    }
  }

  jump(target, frames) {
    // Out through what encloses the jump, to where the target follows.
    const loops = [];
    let skipped = [], inSwitch = false;
    for (let frame = frames; ; frame = frame.up) {
      if (!frame) throw Error(`${this.fn.name}: no way to ${target.label}`);
      if (frame.t === 'switch') {
        if (!loops.length) inSwitch = true;
      } else if (frame.t === 'loop') {
        if (frame.header === target) {
          if (!loops.length) {
            if (skipped.length) this.scope.items.push({ t: 'text', s: 'continue;' });
            return;
          }
          this.leave(target, loops, skipped, inSwitch);
          this.checked.add(frame);
          return;
        }
        loops.push({ frame, skipped });
        skipped = [];
      } else {
        const at = frame.rest.indexOf(target);
        skipped.push(...frame.rest.slice(0, at < 0 ? undefined : at));
        if (at < 0) continue;
        if (!loops.length) {
          if (!skipped.length) return;
          skipped.forEach((block) => this.guarded.add(block));
          this.scope.items.push({ t: 'text', s: `go = ${this.go(target)};` });
          return;
        }
        if (loops.length === 1 && !skipped.length && !inSwitch) {
          this.scope.items.push({ t: 'text', s: 'break;' });
          return;
        }
        this.leave(target, loops, skipped, inSwitch);
        return;
      }
    }
  }
  // Out of loops by `go`: each loop left tests it at its end, and what is skipped on the way is guarded.
  leave(target, loops, skipped, inSwitch) {
    skipped.forEach((block) => this.guarded.add(block));
    this.scope.items.push({ t: 'text', s: `go = ${this.go(target)};` });
    loops.forEach(({ frame, skipped: inside }, i) => {
      if (i === 0 && !inSwitch) return;
      inside.forEach((block) => this.guarded.add(block));
      this.checked.add(frame);
    });
    if (!inSwitch) this.scope.items.push({ t: 'text', s: 'break;' });
  }

  // ---- The function ------------------------------------------------------------------------------------------------

  write() {
    const { fn, inst, memory } = this;
    this.flow = analyse(fn);
    this.named = new Set();
    this.alias = new Map();
    for (const block of this.flow.order) for (const phi of block.instructions) {
      if (phi.op !== 'phi') break;
      const values = new Set(phi.args.filter((arg) => arg !== phi && arg.k !== 'undef'));
      if (values.size === 1 && (phi.from.length === 1 || [...values][0].k !== 'instr')) this.alias.set(phi, [...values][0]);
      else if (!values.size) this.alias.set(phi, { k: 'undef', type: phi.type });
    }
    // Blocks that only return are written where they are jumped to.
    this.copied = new Set(this.flow.order.slice(1).filter((block) => block.terminator.op === 'ret'
      && block.instructions.slice(0, -1).every((i) => i.op === 'phi' || i.op === 'insertvalue' || i.op === 'insertelement' && this.isView(i) || i.op === 'shufflevector')
      && this.flow.info.get(block).preds.length > 0));
    this.placed = placement(this.flow, this.copied);
    this.required = this.needs();
    this.argumentPlaces = new Map();
    let at = 0;
    if (inst.entry) for (const param of fn.params) {
      const size = param.byval ? sizeOf(param.byval) : 4, to = param.byval ? 16 : 4;
      at = Math.ceil(at / to) * to;
      this.argumentPlaces.set(param, at);
      at += size;
    }
    this.count_();
    const root = new Scope(null), params = [];
    this.scope = root;
    for (const param of fn.params) {
      if (inst.known?.[param.index] || param.byval && inst.entry) continue;
      if (inst.entry) {
        const word = this.load({ memory: 'args', base: null, off: this.argumentPlaces.get(param) }, param.type);
        this.exprs.set(param, this.define(param.type, word));
        continue;
      }
      const name = `p${param.index}`;
      params.push(`${name}: ${this.typeName(param.type)}`);
      this.exprs.set(param, { s: name, refs: [], reads: NONE });
    }
    this.region(fn.blocks[0], null);
    const printed = this.print(root), body = fn.type.k === 'void' ? printed : endless(printed, `return ${this.zero(fn.type)};`);
    const locals = [...inst.locals.values()].map(({ name, shape, count }) => ({ name, in: shape.id, count }));
    const returns = fn.type.k === 'void' ? '' : ` -> ${this.typeName(fn.type)}`;
    // Where WGSL cannot tell that every path has returned.
    const end = fn.type.k === 'void' || returns_(root) ? '' : `  return ${this.zero(fn.type)};\n`;
    return {
      name: inst.name, entry: inst.entry, locals, workgroupWords: this.workgroupWords,
      text: `fn ${inst.name}(${params.join(', ')})${returns} {\n${this.goIds.size ? '  var go = 0;\n' : ''}${body}${end}}`,
      args: inst.entry ? fn.params.map((param) => ({ name: param.name, at: this.argumentPlaces.get(param), kind: param.byval ? 'struct' : param.type.k === 'ptr' ? memory.spaceOf(inst, param) : 'value' })) : undefined,
      argsSize: at,
    };
  }

  // Each variable declared where all its uses see it: at its definition when that is so there, else as a `var`.
  print(root) {
    const declared = new Map();
    for (const variable of this.vars.values()) {
      if (!variable.defs.length && !variable.uses.length) continue;
      let common = variable.defs[0] ?? variable.uses[0];
      for (const scope of [...variable.defs, ...variable.uses]) common = lowest(common, scope);
      variable.declared = !variable.phi && common === variable.defs[0];
      if (!variable.declared) (declared.get(common) ?? declared.set(common, []).get(common)).push(variable);
    }
    const lines = [];
    const write = (scope, indent) => {
      for (const variable of declared.get(scope) ?? []) lines.push(`${indent}var ${variable.name}: ${this.typeName(variable.type)};`);
      for (const item of scope.items) {
        switch (item.t) {
          case 'text': lines.push(indent + item.s); break;
          case 'def': lines.push(`${indent}${item.variable.declared ? 'let ' : ''}${item.variable.name} = ${item.s};`); break;
          case 'loop':
            lines.push(`${indent}loop {`);
            write(item.body, `${indent} `);
            lines.push(`${indent}}`);
            break;
          case 'uses':
            lines.push(...item.uses.map((use) => `#if ${use}`));
            write(item.body, indent);
            lines.push(...item.uses.map(() => '#end'));
            break;
          case 'if': this.printIf(item, indent, lines, write, declared); break;
          case 'cases': {
            // WGSL switches on 32 bits only.
            item.cases.forEach(({ values, body }, i) => {
              lines.push(`${indent}${i ? '} else ' : ''}if (${values.map((v) => `all(${item.on} == ${v})`).join(' || ')}) {`);
              write(body, `${indent} `);
            });
            lines.push(`${indent}} else {`);
            write(item.body, `${indent} `);
            lines.push(`${indent}}`);
            break;
          }
          case 'switch': {
            lines.push(`${indent}switch (${item.on}) {`);
            for (const { values, body } of item.cases) {
              lines.push(`${indent}case ${values.join(', ')}: {`);
              write(body, `${indent} `);
              lines.push(`${indent}}`);
            }
            lines.push(`${indent}default: {`);
            write(item.body, `${indent} `);
            lines.push(`${indent}}`, `${indent}}`);
            break;
          }
          default: throw Error(item.t);
        }
      }
    };
    write(root, ' ');
    return `${lines.join('\n')}\n`;
  }
  printIf({ cond, then, otherwise }, indent, lines, write, declared) {
    const empty = (scope) => !scope || !scope.items.length && !declared.has(scope);
    const use = useIn(cond);
    if (use) {
      // Only for a scene that uses it: the rest of the condition, if any, is tested there.
      const { name, unless, rest } = use, inside = { cond: rest, then, otherwise };
      lines.push(`#if ${name}`);
      if (rest) this.printIf(inside, indent, lines, write, declared);
      else if (!empty(unless ? otherwise : then)) write(unless ? otherwise : then, indent);
      const without = unless ? then : otherwise;
      if (!empty(without)) {
        lines.push('#else');
        write(without, indent);
      }
      lines.push('#end');
      return;
    }
    if (empty(then) && empty(otherwise)) return;
    if (empty(then)) [cond, then, otherwise] = [negate(cond), otherwise, null];
    lines.push(`${indent}if (${cond}) {`);
    write(then, `${indent} `);
    // What follows a branch that leaves needs no nesting.
    const leaves = then.items.at(-1);
    if (leaves?.t === 'text' && /^(return\b.*|break|continue);$/.test(leaves.s) && !empty(otherwise)) {
      lines.push(`${indent}}`);
      write(otherwise, indent);
      return;
    }
    if (!empty(otherwise)) {
      lines.push(`${indent}} else {`);
      write(otherwise, `${indent} `);
    }
    lines.push(`${indent}}`);
  }
}

// A signed integer's text as the unsigned one of its bits.
const unsigned = (text, name) => (/^-?\d+$/.test(text) ? `${Number(text) >>> 0}u` : `${name}(${bare(text)})`);
// The use (of a node type or a feature) a condition needs, or that decides it when missing: { name, rest } for
// `USES_name != 0` and what else must hold, { name, unless: true, rest } for `USES_name == 0` or something else.
function useIn(cond) {
  const alone = /^USES_(\w+) (==|!=) 0$/.exec(bare(cond));
  if (alone) return { name: alone[1], unless: alone[2] === '==', rest: null };
  const terms = split(bare(cond));
  if (!terms) return null;
  const unless = /\|/.test(terms.op);
  for (const [i, term] of terms.list.entries()) {
    const inner = useIn(term);
    if (!inner || Boolean(inner.unless) !== unless) continue;
    const others = terms.list.filter((_, j) => j !== i);
    if (inner.rest) others.push(`(${inner.rest})`);
    return { name: inner.name, unless, rest: others.length === 1 ? bare(others[0]) : others.join(` ${terms.op} `) };
  }
  return null;
}
// A condition's operands, when it is one conjunction or one disjunction at its outermost.
function split(cond) {
  const list = [];
  let depth = 0, from = 0, op = null;
  for (let i = 0; i < cond.length; i++) {
    if (cond[i] === '(' || cond[i] === '[') depth++;
    else if (cond[i] === ')' || cond[i] === ']') depth--;
    else if (depth === 0 && cond[i] === ' ') {
      const found = /^ (&&|&|\|\||\|) /.exec(cond.slice(i, i + 4));
      if (!found) continue;
      if (op && op !== found[1]) return null;
      op = found[1];
      list.push(cond.slice(from, i));
      from = i + found[0].length;
      i = from - 1;
    }
  }
  if (!op) return null;
  list.push(cond.slice(from));
  return list.every((term) => /^[(!]|^\w+$/.test(term)) ? { op, list } : null;
}
const negate = (cond) => {
  const simple = /^([\w.]+|[\w.]+\([^()]*\)) (==|!=) ([-\w.]+)$/.exec(cond);
  return simple ? `${simple[1]} ${simple[2] === '==' ? '!=' : '=='} ${simple[3]}` : `!(${cond})`;
};
// `text` with a `statement` after each loop nothing breaks from, which Firefox's WebGPU asks for where a function ends in one.
function endless(text, statement) {
  const open = [];
  return text.split('\n').flatMap((line) => {
    const code = line.trim();
    if (/\bbreak;/.test(code)) open.findLast(({ kind }) => kind !== 'other').left = true;
    const closed = code.startsWith('}') && open.pop();
    if (code.endsWith('{')) open.push({ kind: /^(loop|switch)\b/.exec(code)?.[0] ?? 'other', left: false });
    return closed && closed.kind === 'loop' && !closed.left ? [line, `${line.slice(0, line.indexOf('}'))}${statement}`] : [line];
  }).join('\n');
}

// What a scene must use for the condition `value` to be `is`.
function usesIn(value, is) {
  if (value.k !== 'instr') return NONE;
  const { op, args } = value, usage = (v) => v.k === 'instr' && v.op === 'load' && v.args[0].k === 'global' && USAGE.test(v.args[0].name) && v.args[0].name.replace(USAGE, '');
  const zero = (v) => v.k === 'zero' || v.v === 0, both = (a, b) => new Set([...usesIn(a, is), ...usesIn(b, is)]);
  if (op === 'icmp' && usage(args[0]) && zero(args[1])) return (value.predicate === 'ne') === is && /^(eq|ne)$/.test(value.predicate) ? new Set([usage(args[0])]) : NONE;
  if (op === 'and' && is || op === 'or' && !is) return both(args[0], args[1]);
  if (op === 'select' && value.type.bits === 1) {
    if (is && args[2].v === 0) return both(args[0], args[1]);
    if (!is && args[1].v === 1) return both(args[0], args[2]);
  }
  if (op === 'xor' && args[1].v === 1) return usesIn(args[0], !is);
  return NONE;
}
// Whether control never reaches the end of a scope, as WGSL's behavior analysis sees it.
const returns_ = (scope) => scope.items.some((item) => {
  switch (item.t) {
    case 'text': return /^(return\b|break;|continue;)/.test(item.s);
    case 'if': return Boolean(item.otherwise) && !/^USES_/.test(item.cond) && returns_(item.then) && returns_(item.otherwise);
    case 'switch': case 'cases': return [...item.cases.map(({ body }) => body), item.body].every(returns_);
    case 'loop': return !breaks(item.body);
    default: return false;
  }
});
const breaks = (scope) => scope.items.some((item) => item.t === 'text' && /\bbreak;/.test(item.s)
  || item.t === 'if' && (breaks(item.then) || Boolean(item.otherwise) && breaks(item.otherwise)));
const lowest = (a, b) => {
  while (a !== b) {
    if (a.depth >= b.depth) a = a.parent;
    else b = b.parent;
  }
  return a;
};
const sameShape = (a, b) => (a.k === b.k && (a.k !== 'vec' ? a.k !== 'int' || a.bits === b.bits : a.n === b.n && a.el === b.el));
const variableParts = (gep) => gepParts(gep.source, gep.args.slice(1)).variable;
const fail = (message) => { throw Error(message); };
