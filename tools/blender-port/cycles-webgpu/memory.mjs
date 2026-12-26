// Where each pointer of the module points, for wgsl.mjs. WGSL has no pointers that can be cast, stored or chosen, so a
// pointer here is a number: an offset, in words, into the memory of its space:
//   scene          the scene's arrays, a storage buffer kernels only read, so of whole vectors and free to read in any
//                  order
//   heap, atomics  what kernels write: the integrator state and the queues, and what they change atomically apart, as
//                  WGSL types it so
//   params         the launch's constants (KernelParamsWebGPU) and Cycles' own constant tables, a uniform buffer
//   args           a kernel's own arguments, a uniform buffer
//   workgroup      workgroup memory
//   private        locals whose address is taken: an array per shape (shapes.mjs), so that unrelated locals and members
//                  stay apart and a compiler sees what cannot overlap. Cycles' kernels do not recurse, so each local
//                  has a fixed place: no stack pointer.
// A function whose pointer arguments point to other spaces from different callers becomes a function per combination.
import { offsets, sizeOf } from './llvm-ir.mjs';
import { access, at, collapse, find, given, indexed, layoutOf, open, Shape, as, flow, split, step, union, valuesOf } from './shapes.mjs';

export const IMAGE = 'webgpu_image_word';
const pure = (module, fn) => /memory\(none\)/.test(module.attributes.get(fn.attributes) ?? '');
export const isPure = pure;

/** Kernel arguments that point into the atomics buffer; the others point into the heap. `pixels` and `image_*` are the
 *  denoiser's images, in the render buffer. */
const ATOMIC_ARGUMENTS = /^(render_buffer|guiding_buffer|pixels|image_\w+|num_active_pixels|num_indices|num_possible_splits|key_counter|key_prefix_sum|counter|prefix_sum)$/;

export class Memory {
  /** `members`: [first byte, bytes, space] of the pointers in the launch's constants that are not into the scene. */
  constructor(module, kernels, { members, atomicArguments = ATOMIC_ARGUMENTS }) {
    Object.assign(this, { module, kernels, members, atomicArguments });
    this.instances = new Map();
    this.apart = new Set();
    this.list = [];
    this.entries = kernels.map((name) => {
      const fn = module.functions.get(name);
      return this.instance(fn, fn.params.map((p) => (p.type.k !== 'ptr' ? null : p.byval ? 'args' : atomicArguments.test(p.name) ? 'atomics' : 'heap')), true);
    });
    this.alias();
    this.effects();
    this.locals();
  }

  /** The instance of `fn` for pointer arguments in `spaces`, its calls' instances made with it. */
  instance(fn, spaces, entry = false, held = []) {
    const key = `${fn.name}|${spaces.map((s, i) => `${s ?? ''}${held[i] ? `>${held[i]}` : ''}`).join(',')}`;
    if (this.instances.has(key)) return this.instances.get(key);
    const inst = { fn, spaces, held, entry, space: new Map(), calls: new Map(), callers: [], shapes: new Map(), order: this.list.length };
    this.instances.set(key, inst);
    this.list.push(inst);
    if (!this.apart.has(fn)) {
      this.apart.add(fn);
      apart(fn);
    }
    this.inferSpaces(inst);
    for (const block of fn.blocks) for (const instr of block.instructions) {
      if (instr.op !== 'call') continue;
      const callee = this.module.functions.get(instr.callee);
      if (!callee?.blocks.length) continue;
      const args = instr.args.map((arg) => (arg.type.k === 'ptr' ? this.spaceOf(inst, arg) ?? 'private' : null));
      const target = this.instance(callee, args, false, instr.args.map((arg, i) => (args[i] === 'private' ? this.heldBy(inst, arg) : null)));
      inst.calls.set(instr, target);
      target.callers.push({ caller: inst, instr });
    }
    return inst;
  }

  spaceOf(inst, value) {
    switch (value.k) {
      case 'null': case 'undef': case 'zero': return null;
      case 'byval': return this.spaceOf(inst, value.value);
      case 'param': return inst.spaces[value.index];
      case 'global': return this.module.globals.get(value.name).space === 3 ? 'workgroup' : 'params';
      case 'gep': return this.spaceOf(inst, value.base);
      default: return inst.space.get(value) ?? null;
    }
  }

  inferSpaces(inst) {
    const { fn, space } = inst;
    const pointers = fn.blocks.flatMap((b) => b.instructions).filter((i) => i.type?.k === 'ptr');
    for (let changed = true; changed;) {
      changed = false;
      for (const instr of pointers) {
        if (space.has(instr)) continue;
        const found = this.spaceOfInstruction(inst, instr);
        if (!found) continue;
        space.set(instr, found);
        changed = true;
      }
      if (changed) continue;
      // A pointer kept in a local, by nothing said otherwise: a closure's to another.
      const kept = pointers.find((instr) => instr.op === 'load' && !space.has(instr) && this.spaceOf(inst, instr.args[0]) === 'private');
      if (kept) {
        space.set(kept, 'private');
        changed = true;
      }
    }
    const mixed = pointers.filter((i) => (i.op === 'phi' || i.op === 'select')
      && new Set(i.args.slice(i.op === 'select' ? 1 : 0).map((arg) => this.spaceOf(inst, arg)).filter(Boolean)).size > 1);
    if (!mixed.length) return;
    if (!mixed.some((choice) => chooseLoads(fn, choice))) throw Error(`${fn.name}: %${mixed[0].name} points to more than one space`);
    space.clear();
    this.inferSpaces(inst);
  }
  spaceOfInstruction(inst, instr) {
    switch (instr.op) {
      case 'alloca': return 'private';
      case 'getelementptr': case 'freeze': case 'addrspacecast': case 'bitcast': return this.spaceOf(inst, instr.args[0]);
      case 'phi': return instr.args.map((arg) => this.spaceOf(inst, arg)).find(Boolean) ?? null;
      case 'select': return this.spaceOf(inst, instr.args[1]) ?? this.spaceOf(inst, instr.args[2]);
      case 'load': {
        const from = this.spaceOf(inst, instr.args[0]);
        if (from === 'params') {
          const at = constantOffset(instr.args[0]);
          return this.members.find(([start, size]) => at >= start && at < start + size)?.[2] ?? 'scene';
        }
        if (from !== 'private') return from;
        return this.heldBy(inst, instr.args[0]);
      }
      case 'call': {
        const callee = this.module.functions.get(instr.callee);
        // A function returning a pointer returns one into its first pointer argument's memory.
        const argument = instr.args.find((arg) => arg.type.k === 'ptr');
        return callee && argument ? this.spaceOf(inst, argument) : null;
      }
      case 'inttoptr': return 'heap';
      default: throw Error(`${instr.op} makes a pointer in ${inst.fn.name}`);
    }
  }

  /** The space of the pointers kept in the local that `pointer` points into (a closure's to another by default). */
  heldBy(inst, pointer) {
    const local = root(pointer.k === 'byval' ? pointer.value : pointer);
    if (local.k === 'param') return inst.held[local.index] ?? null;
    if (local.op !== 'alloca') return null;
    for (const block of inst.fn.blocks) for (const store of block.instructions) {
      if (store.op !== 'store' || store.args[0].type.k !== 'ptr' || root(store.args[1]) !== local) continue;
      const stored = this.spaceOf(inst, store.args[0]);
      if (stored && stored !== 'private') return stored;
    }
    return null;
  }

  // The shapes of private memory, over all instances.
  shape(inst, value) {
    if (value.k === 'byval') return this.shape(inst, value.value);
    if (value.k !== 'instr' && value.k !== 'param') return null;
    if (this.spaceOf(inst, value) !== 'private') return null;
    if (!inst.shapes.has(value)) inst.shapes.set(value, new Shape());
    return find(inst.shapes.get(value));
  }
  alias() {
    const each = (visit, list = this.list) => {
      for (const inst of list) for (const block of inst.fn.blocks) for (const instr of block.instructions) visit(inst, instr, (i) => this.shape(inst, instr.args[i]));
    };
    // How each pointer is used where it is: as which struct, then as which values.
    for (const bytes of [false, true]) each((inst, instr, into) => {
      if (instr.op === 'getelementptr' && this.shape(inst, instr) && (instr.source.k !== 'struct') === bytes) union(this.shape(inst, instr), this.walk(into(0), instr));
    });
    each((inst, instr, into) => {
      const [i, type] = instr.op === 'load' ? [0, instr.type] : instr.op === 'store' ? [1, instr.args[0].type] : [];
      if (type && into(i)) for (const leaf of leavesOf(type)) access(at(into(i), leaf.at), leaf.type);
      if (instr.op === 'icmp') for (const arg of instr.args) if (this.shape(inst, arg)) this.shape(inst, arg).nullable = true;
    });
    // Then what is given to what, callees first: what a function does with an argument is known before what it is given.
    const order = [], seen = new Set();
    const visit = (inst) => {
      if (seen.has(inst)) return;
      seen.add(inst);
      for (const callee of inst.calls.values()) visit(callee);
      order.push(inst);
    };
    this.list.forEach(visit);
    const copies = [], gifts = [];
    each((inst, instr, into) => {
      const shape = instr.type?.k === 'ptr' ? this.shape(inst, instr) : null;
      // `arg` given to `value` of the instance `by`, or to what a shape holds.
      const give = (to, arg, by, value) => {
        if (!to || arg.k === 'undef') return;
        const from = this.shape(inst, arg), reach = by && this.reachOf(by, value);
        if (!from) {
          find(to).nullable = true;
          return;
        }
        flow(to, from, by && this.viewOf(by, value), reach);
        gifts.push({ to, from, reach, name: `${by?.fn.name ?? inst.fn.name}: %${(value ?? instr).name}` });
      };
      switch (instr.op) {
        case 'freeze': case 'addrspacecast': case 'bitcast': if (shape) union(shape, into(0)); break;
        case 'phi': instr.args.forEach((arg) => give(shape, arg, inst, instr)); break;
        case 'select': if (shape) instr.args.slice(1).forEach((arg) => give(shape, arg, inst, instr)); break;
        case 'ret': if (instr.args[0]?.type.k === 'ptr' && this.spaceOf(inst, instr.args[0]) !== undefined) give(inst.result ??= new Shape(), instr.args[0]); break;
        case 'load': if (shape && into(0)) union(this.held(into(0)), shape); break;
        case 'store': if (instr.args[0].type.k === 'ptr' && into(1)) give(this.held(into(1)), instr.args[0]); break;
        case 'call': {
          const callee = inst.calls.get(instr);
          if (callee) {
            instr.args.forEach((arg, i) => { if (arg.type.k === 'ptr') give(this.shape(callee, callee.fn.params[i]), arg, callee, callee.fn.params[i]); });
            if (shape && callee.result) union(shape, callee.result);
          } else if (/^llvm\.mem(cpy|move)/.test(instr.callee)) copies.push([into(0), into(1), Number(instr.args[2].v)]);
          break;
        }
        default:
      }
    }, order);
    for (let changed = true; changed;) {
      changed = false;
      for (const [to, from, bytes] of copies) changed = copied(to, from, bytes) || changed;
    }
    this.settle();
    const beyond = gifts.filter(({ to, from, reach }) => !given(to, from, reach)).map(({ name }) => name);
    if (beyond.length) throw Error(`pointers that go beyond the member they are given:\n${[...new Set(beyond)].join('\n')}`);
  }
  /** What an address computation from a pointer into `shape` points into. */
  walk(shape, gep) {
    let type = gep.source;
    gep.args.slice(1).forEach((index, i) => {
      const known = index.k === 'const' ? Number(index.v) : index.k === 'zero' ? 0 : null;
      if (i === 0) {
        if (known === 0) return;
        if (type.k === 'struct') step(open(shape, type) ?? shape, sizeOf(type));
        // An offset in units of some type: into the struct the pointer is to, if it is to one.
        else if (known !== null) shape = at(shape, known * sizeOf(type));
        else step((shape = indexed(shape, type)), sizeOf(type));
        return;
      }
      if (type.k === 'struct') {
        const opened = open(shape, type), { list } = layoutOf(type), off = offsetsOf(type)[known];
        type = type.els[known];
        if (opened) shape = opened.kids[list.findIndex((member) => member.off === off && member.bytes)];
        return;
      }
      type = type.el;
      shape = as(shape, elementOf(type));
      if (known !== 0) step(shape, sizeOf(type));
    });
    return find(shape);
  }
  /**
   * What a pointer is used as where it is, and in the functions it is given to: the layout of a struct, null for a value,
   * undefined when it is not used.
   */
  viewOf(inst, value) {
    const views = (inst.views ??= new Map());
    if (views.has(value)) return views.get(value);
    views.set(value, undefined);
    let view;
    const seen = (other) => {
      if (other === undefined) return;
      if (view === undefined || other && (!view || other.size > view.size)) view = other;
    };
    for (const instr of usersOf(inst.fn, value)) {
      const { op, args } = instr;
      if (op === 'load' || op === 'store' && args[1] === value) seen(null);
      else if (op === 'getelementptr') seen(instr.source.k === 'struct' ? layoutOf(instr.source) : elementOf(instr.source).k === 'struct' ? layoutOf(elementOf(instr.source)) : null);
      else if (op === 'phi' || op === 'select' || op === 'freeze') seen(this.viewOf(inst, instr));
      else if (op === 'call') {
        const callee = inst.calls.get(instr);
        if (callee) args.forEach((arg, i) => { if (arg === value || arg.k === 'byval' && arg.value === value) seen(this.viewOf(callee, callee.fn.params[i])); });
      }
    }
    views.set(value, view);
    return view;
  }
  /**
   * The bytes read and written by a pointer, from it on, where it is and in the functions it is given to; Infinity where
   * an index says how far, or the pointer is kept.
   */
  reachOf(inst, value) {
    const reaches = (inst.reaches ??= new Map());
    if (reaches.has(value)) return reaches.get(value);
    // Met again on the way: moved in a loop.
    reaches.set(value, Infinity);
    let reach = 0;
    const seen = (bytes) => { reach = Math.max(reach, bytes); };
    for (const instr of usersOf(inst.fn, value)) {
      const { op, args } = instr;
      if (op === 'load') seen(sizeOf(instr.type));
      else if (op === 'store') seen(args[1] === value ? sizeOf(args[0].type) : Infinity);
      else if (op === 'getelementptr') {
        const { bytes, variable } = gepParts(instr.source, args.slice(1)), [first] = args.slice(1);
        if (!variable.length) seen(bytes + this.reachOf(inst, instr));
        // An index into a member's array stays in it.
        else seen(variable[0].index === first ? Infinity : (first.k === 'const' ? Number(first.v) + 1 : 1) * sizeOf(instr.source));
      } else if (/^(phi|select|freeze|bitcast|addrspacecast)$/.test(op)) seen(this.reachOf(inst, instr));
      else if (op === 'ret') for (const { caller, instr: call } of inst.callers) seen(this.reachOf(caller, call));
      else if (op === 'atomicrmw' || op === 'cmpxchg') seen(4);
      else if (op === 'call') {
        const callee = inst.calls.get(instr);
        if (callee) args.forEach((arg, i) => { if (arg === value || arg.k === 'byval' && arg.value === value) seen(this.reachOf(callee, callee.fn.params[i])); });
        else if (/^llvm\.mem/.test(instr.callee)) seen(args[2].k === 'const' ? Number(args[2].v) : Infinity);
        else if (!/^llvm\.lifetime/.test(instr.callee)) seen(Infinity);
      }
    }
    reaches.set(value, reach);
    return reach;
  }
  // What the pointers kept in a shape point into.
  held(shape) {
    return (find(shape).pointee ??= new Shape());
  }
  // Shapes to classes: each final shape an array of one type or of words, the split ones by their members' places.
  settle() {
    const all = () => {
      const seen = new Set();
      const visit = (shape) => {
        shape = find(shape);
        if (seen.has(shape)) return;
        seen.add(shape);
        shape.kids?.forEach(visit);
        if (shape.pointee) visit(shape.pointee);
      };
      for (const inst of this.list) for (const shape of inst.shapes.values()) visit(shape);
      return [...seen];
    };
    // Members too small to be words of their own stay in their struct's.
    const unitOf = (shape) => (shape.kids ? shape.layout.size : shape.words ? 4 : valuesOf(shape)?.unit ?? 4);
    for (let changed = true; changed;) {
      changed = false;
      for (const shape of all()) {
        if (find(shape) !== shape || !shape.kids) continue;
        if (shape.layout.list.every(({ bytes }, i) => bytes % unitOf(find(shape.kids[i])) === 0)) continue;
        collapse(shape);
        changed = true;
      }
    }
    this.classes = [];
    let edges = 0;
    for (const shape of all()) {
      const values = shape.kids || shape.words ? null : valuesOf(shape);
      Object.assign(shape, {
        id: `m${this.classes.length}`, unit: shape.kids ? shape.layout.size : values?.unit ?? 4, kind: values?.kind ?? null, typed: Boolean(values), edges: [], whole: false, apart: false,
      });
      this.classes.push(shape);
    }
    for (const shape of this.classes) if (shape.kids) {
      shape.kids = shape.kids.map(find);
      shape.layout.list.forEach((member, i) => {
        const kid = shape.kids[i];
        const edge = { name: `E${edges++}`, from: shape.id, k: member.bytes / kid.unit, ...(member.type.name === '%struct.ShaderClosure' ? { closures: member.count } : {}) };
        kid.edges.push(edge);
        (shape.places ??= []).push(edge);
      });
    }
  }

  /** The memory a pointer points into: a private shape, or a space's name; null for null. */
  memoryOf(inst, value) {
    const space = this.spaceOf(inst, value);
    return space === 'private' ? this.shape(inst, value) : space;
  }
  /** The shapes that hold the `bytes` from `off` bytes after a pointer into `shape` (all of an object's by default). */
  static leavesAt(shape, off, bytes) {
    if (!shape.kids) return [shape];
    return shape.layout.list.flatMap((member, i) => (off === undefined || member.off < off + bytes && off < member.off + member.bytes
      ? Memory.leavesAt(shape.kids[i], off === undefined || member.count > 1 ? undefined : Math.max(off - member.off, 0), bytes) : []));
  }

  // What each instance reads and writes, its callees' included.
  effects() {
    for (const inst of this.list) {
      inst.reads = new Set();
      inst.writes = new Set();
      for (const block of inst.fn.blocks) for (const instr of block.instructions) {
        const touch = (set, arg, bytes) => {
          const memory = this.memoryOf(inst, arg);
          if (!(memory instanceof Shape)) set.add(memory);
          else for (const leaf of Memory.leavesAt(memory, bytes === undefined ? undefined : 0, bytes)) set.add(leaf);
        };
        // Words are integers where any of them is, and whole vectors of them where all vectors are at a vector's place.
        const count = (type, arg, align) => {
          const memory = this.memoryOf(inst, arg);
          if (!(memory instanceof Shape)) return;
          for (const leaf of Memory.leavesAt(memory)) {
            if (!/float/.test((type.el ?? type).k)) leaf.words32 = true;
            if (type.k === 'vec') leaf[align >= (type.n === 2 ? 8 : 16) ? 'whole' : 'apart'] = true;
          }
        };
        if (instr.op === 'load') {
          touch(inst.reads, instr.args[0], sizeOf(instr.type));
          count(instr.type, instr.args[0], instr.align);
        } else if (instr.op === 'store') {
          touch(inst.writes, instr.args[1], sizeOf(instr.args[0].type));
          if (!/^(undef|zero)$/.test(instr.args[0].k)) count(instr.args[0].type, instr.args[1], instr.align);
        } else if (instr.op === 'atomicrmw' || instr.op === 'cmpxchg') touch(inst.writes, instr.args[0]);
        else if (instr.op === 'call' && !inst.calls.has(instr)) {
          if (/^llvm\.mem(cpy|move)/.test(instr.callee)) {
            touch(inst.writes, instr.args[0]);
            touch(inst.reads, instr.args[1]);
          } else if (/^llvm\.memset/.test(instr.callee)) touch(inst.writes, instr.args[0]);
          else if (instr.callee === 'webgpu_workgroup_barrier') inst.writes.add('barrier');
        }
      }
      for (const set of [inst.reads, inst.writes]) for (const constant of [null, 'params', 'args', 'scene']) set.delete(constant);
    }
    for (const shape of this.classes) if (!shape.kids && !shape.typed) {
      shape.quads = shape.whole && !shape.apart;
      shape.kind = shape.words32 ? 'i32' : 'f32';
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const inst of this.list) for (const callee of inst.calls.values()) {
        for (const kind of ['reads', 'writes']) for (const memory of callee[kind]) {
          if (inst[kind].has(memory)) continue;
          inst[kind].add(memory);
          changed = true;
        }
      }
    }
  }

  // Each local whose address is taken by name: link.js places a kernel's locals in their classes' arrays, those of a
  // function after those of its callers, so that only locals never alive together share a place.
  locals() {
    let count = 0;
    for (const inst of this.list) {
      inst.locals = new Map();
      for (const block of inst.fn.blocks) for (const local of block.instructions) {
        if (local.op !== 'alloca') continue;
        const shape = this.memoryOf(inst, local);
        inst.locals.set(local, { name: `L${count++}`, shape, count: Math.ceil(sizeOf(local.allocated) / shape.unit) });
      }
    }
  }
}

// A copy between two private places: both read as the struct one of them is known to be. True if that changed one.
function copied(to, from, bytes) {
  const known = [to, from].map((shape) => shape && find(shape)), [a, b] = known;
  if (!a && !b) return false;
  const other = a?.kids ? b : a, model = a?.kids ? a : b;
  const state = (shape) => shape && `${shape.words}${shape.kids?.length}${shape.types.size}`, before = known.map(state).join();
  if (a && b) union((a.pointee ??= new Shape()), (b.pointee ??= new Shape()));
  if (model?.kids && bytes % model.layout.size === 0) {
    if (other) same(model, other);
  } else if (model?.kids) known.forEach((shape) => shape && collapse(shape));
  else {
    // One value, or some of one type, else words.
    const values = known.filter(Boolean).map((shape) => (shape.words ? null : valuesOf(shape)));
    if (values.some((value) => !value || bytes % value.unit) || values.length === 2 && values[0].kind !== values[1].kind) known.forEach((shape) => shape && collapse(shape));
  }
  return known.map((shape) => shape && state(find(shape))).join() !== before;
}
// `other` split as `model` is, as deep as `model` is.
function same(model, other) {
  model = find(model);
  other = find(other);
  if (model === other || !model.kids) {
    if (model !== other && !other.kids) {
      if (model.words || other.words) {
        collapse(model);
        collapse(other);
      } else {
        for (const type of model.types.values()) access(other, type);
        for (const type of other.types.values()) access(model, type);
      }
    }
    return;
  }
  if (!other.kids || other.layout.signature !== model.layout.signature) {
    if (other.words || other.kids) {
      collapse(model);
      collapse(other);
      return;
    }
    split(other, model.layout);
  }
  model.kids?.forEach((kid, i) => { if (find(other).kids) same(kid, find(other).kids[i]); });
}

/** A type's scalars and vectors in order, as { type, at }: one for a type that is no aggregate. */
export function leavesOf(type) {
  if (type.leaves) return type.leaves;
  const leaves = [];
  const walk = (t, from) => {
    if (t.k === 'struct') offsets(t).members.forEach((offset, i) => walk(t.els[i], from + offset));
    else if (t.k === 'arr') for (let i = 0; i < t.n; i++) walk(t.el, from + i * sizeOf(t.el));
    else leaves.push({ type: t, at: from });
  };
  walk(type, 0);
  return (type.leaves = leaves);
}
const users = new WeakMap();
function usersOf(fn, value) {
  if (!users.has(fn)) {
    const map = new Map();
    for (const block of fn.blocks) for (const instr of block.instructions) for (const arg of instr.args) {
      const used = arg.k === 'byval' ? arg.value : arg;
      if (used.k === 'instr' || used.k === 'param') (map.get(used) ?? map.set(used, new Set()).get(used)).add(instr);
    }
    users.set(fn, map);
  }
  return users.get(fn).get(value) ?? [];
}
/** What an array of any depth is of. */
export const elementOf = (type) => {
  while (type.k === 'arr') type = type.el;
  return type;
};
const returned = (fn) => fn.blocks.map((b) => b.terminator).filter((t) => t.op === 'ret').map((t) => t.args[0]);
const root = (value) => {
  while (value.k === 'instr' && value.op === 'getelementptr') value = value.args[0];
  return value;
};

// Every choice of pointers whose loads can be taken apart is, so that what they point to stays apart too.
function apart(fn) {
  const failed = new Set();
  for (;;) {
    const choice = fn.blocks.flatMap((b) => b.instructions).find((i) => (i.op === 'phi' || i.op === 'select') && i.type.k === 'ptr' && !failed.has(i));
    if (!choice) return;
    if (!chooseLoads(fn, choice)) failed.add(choice);
  }
}
// LLVM merges two loads into one from a chosen pointer: this takes them apart again, each load of it a choice of loads.
// False if something else uses the pointer.
function chooseLoads(fn, choice) {
  const usersOf = () => fn.blocks.flatMap((b) => b.instructions).filter((i) => i.args.includes(choice));
  // A choice made of this one first, whose loads then are of this one.
  for (const user of usersOf()) if ((user.op === 'phi' || user.op === 'select') && !chooseLoads(fn, user)) return false;
  const users = usersOf();
  if (!users.length || !users.every((user) => user.op === 'load' && user.block === choice.block)) return false;
  const at = choice.block.instructions;
  for (const load of users) {
    const loadOf = (pointer, block, index) => {
      const made = { ...load, name: `${load.name}.of`, args: [pointer], block };
      block.instructions.splice(index, 0, made);
      return made;
    };
    if (choice.op === 'phi') {
      const loads = choice.args.map((pointer, i) => loadOf(pointer, choice.from[i], choice.from[i].instructions.length - 1));
      Object.assign(load, { op: 'phi', args: loads, from: [...choice.from] });
      at.splice(at.indexOf(load), 1);
      at.unshift(load);
    } else {
      const loads = choice.args.slice(1).map((pointer) => loadOf(pointer, choice.block, at.indexOf(load)));
      Object.assign(load, { op: 'select', args: [choice.args[0], ...loads] });
    }
  }
  at.splice(at.indexOf(choice), 1);
  return true;
}

/** The bytes a chain of address computations adds up to when all its indices but arrays' are constant (0 for those). */
function constantOffset(value) {
  if (value.k === 'gep') return constantOffset(value.base) + gepParts(value.source, value.indices).bytes;
  if (value.k === 'instr' && value.op === 'getelementptr') return constantOffset(value.args[0]) + gepParts(value.source, value.args.slice(1)).bytes;
  return 0;
}

/** An address computation's constant bytes, and its variable indices with their strides in bytes. */
export function gepParts(source, indices) {
  let bytes = 0;
  const variable = [];
  const step = (index, stride) => {
    if (index.k === 'const') bytes += Number(index.v) * stride;
    else if (index.k !== 'zero' && index.k !== 'undef') variable.push({ index, stride });
  };
  let type = source;
  indices.forEach((index, i) => {
    if (i === 0) step(index, sizeOf(type));
    else if (type.k === 'struct') {
      const member = index.k === 'zero' ? 0 : Number(index.v);
      bytes += offsetsOf(type)[member];
      type = type.els[member];
    } else {
      type = type.el;
      step(index, sizeOf(type));
    }
  });
  return { bytes, variable };
}
const offsetsOf = (type) => offsets(type).members;
