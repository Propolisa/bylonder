// The locals of the module whose address is taken, sorted by what points where (for memory.mjs): a shape is all the
// memory some set of pointers may point to (Steensgaard's analysis), kept apart member by member as long as the code
// treats it as one kind of struct, so ShaderData's normal is an array of vectors of its own and only what is read as
// several types (a closure) stays an array of words. A pointer into a shape is a number:
//   split    a struct: the object's index; a member of it is in the member's shape, at `index * k + the edge's place`
//   typed    values of one type: the value's index
//   words    memory read as several types, or by offsets that say nothing: an offset in words (or bytes)
import { offsets, sizeOf } from './llvm-ir.mjs';

const layouts = new Map();
/** A struct's members as { off, bytes, type, count }, arrays unwrapped, with a signature equal for equal layouts. */
export function layoutOf(struct) {
  if (layouts.has(struct)) return layouts.get(struct);
  const { members, size } = offsets(struct);
  const list = struct.els.map((el, i) => {
    let type = el, count = 1;
    while (type.k === 'arr') {
      count *= type.n;
      type = type.el;
    }
    return { off: members[i], bytes: sizeOf(el), type, count };
  }).filter(({ bytes }) => bytes);
  const signature = `${size}(${list.map(({ off, bytes, type, count }) => `${off}:${bytes}/${count}${type.k === 'struct' ? layoutOf(type).signature : ''}`).join()})`;
  const layout = { size, list, signature, offsets: members };
  layouts.set(struct, layout);
  return layout;
}
// Whether the first member of `outer`, or of that and so on, is laid out as `inner`.
const starts = (outer, inner) => {
  const [first] = outer.list;
  if (!first || first.off !== 0 || first.type.k !== 'struct') return false;
  const layout = layoutOf(first.type);
  return layout.signature === inner.signature || starts(layout, inner);
};

export class Shape {
  constructor() {
    Object.assign(this, { parent: null, layout: null, kids: null, types: new Map(), words: false, pointee: null, strides: new Set(), nullable: false });
  }
}

export function find(shape) {
  while (shape.parent) {
    if (shape.parent.parent) shape.parent = shape.parent.parent;
    shape = shape.parent;
  }
  return shape;
}

const typeKey = (type) => (type.k === 'vec' ? `${type.n}${typeKey(type.el)}` : type.k === 'int' ? `i${type.bits}` : type.k);

export function union(a, b) {
  if (!a || !b) return;
  a = find(a);
  b = find(b);
  if (a === b) return;
  if (a.words || b.words) {
    collapse(a);
    collapse(b);
    a = find(a);
    b = find(b);
    if (a !== b) link(a, b);
    return;
  }
  if (!a.kids || !b.kids) {
    const [to, from] = a.kids || !b.kids ? [a, b] : [b, a];
    link(to, from);
    if (to.kids) for (const type of from.types.values()) access(to, type);
    return;
  }
  if (a.layout.signature === b.layout.signature) {
    const kids = b.kids;
    link(a, b);
    kids.forEach((kid, i) => { if (find(a).kids) union(find(a).kids[i], kid); else union(a, kid); });
    return;
  }
  const [outer, inner] = starts(a.layout, b.layout) ? [a, b] : starts(b.layout, a.layout) ? [b, a] : [];
  if (!outer) {
    collapse(a);
    collapse(b);
    union(a, b);
    return;
  }
  const { layout, kids } = inner;
  inner.kids = inner.layout = null;
  link(outer, inner);
  union(firstOf(outer, layout), Object.assign(new Shape(), { layout, kids }));
}
// Whether an index into a member counts what is in it.
const several = ({ type, count }) => count > 1 || type.k === 'vec';
// Whether the `reach` bytes read and written by a pointer to an object of a shape are its first member's.
const within = ({ layout: { list: [first] } }, reach) => first?.off === 0 && (reach <= first.bytes || reach === Infinity && several(first));
/**
 * A pointer into `from` given to one into `to`, which is used as a pointer to a struct laid out as `view`, or to a value
 * (null), `reach` bytes of it. One to a struct is one to its first member too: where it is used as that and goes no
 * further, the shapes stay apart, and the number given is the member's (wgsl.mjs convert).
 */
export function flow(to, from, view, reach) {
  from = find(from);
  if (view !== undefined) while (from.kids && from.layout.signature !== view?.signature && within(from, reach) && (!view || starts(from.layout, view))) from = find(from.kids[0]);
  union(to, from);
}
/** Whether a pointer into `to` reaches only what is given it, a pointer into `from`, once all shapes are known. */
export function given(to, from, reach) {
  to = find(to);
  for (from = find(from); from !== to; from = find(from.kids[0])) if (!from.kids || !within(from, reach)) return false;
  return true;
}

// `from` becomes `to`; what each knows besides its members is kept.
function link(to, from) {
  from.parent = to;
  for (const [key, type] of from.types) to.types.set(key, type);
  to.nullable ||= from.nullable;

  const [p, q] = [to.pointee, from.pointee];
  to.pointee = p ?? q;
  for (const stride of from.strides) step(to, stride);
  if (p && q) union(p, q);
}
// The shape of the first member, however deep, laid out as `layout`.
function firstOf(shape, layout) {
  shape = find(shape);
  while (shape.kids && shape.layout.signature !== layout.signature) {
    const [first] = shape.layout.list, kid = find(shape.kids[0]);
    if (!kid.kids && !kid.words) split(kid, layoutOf(first.type));
    shape = find(kid);
  }
  return shape;
}

export function collapse(shape) {
  shape = find(shape);
  if (shape.words) return;
  const { kids } = shape;
  shape.words = true;
  shape.kids = shape.layout = null;
  for (const kid of kids ?? []) union(shape, kid);
}

export function split(shape, layout) {
  shape.layout = layout;
  shape.kids = layout.list.map(() => new Shape());
  const types = [...shape.types.values()];
  shape.types = new Map();
  for (const stride of shape.strides) step(shape, stride);
  for (const type of types) access(shape, type);
}

/** `shape` as an array of `struct`: the shape whose indices count its objects, or null for words. */
export function open(shape, struct) {
  shape = find(shape);
  if (shape.words) return null;
  const layout = layoutOf(struct);
  if (!shape.kids) {
    split(shape, layout);
    return shape.kids ? shape : null;
  }
  if (shape.layout.signature === layout.signature) return shape;
  if (starts(shape.layout, layout)) return open(firstOf(shape, layout), struct);
  if (starts(layout, shape.layout)) {
    const { layout: inner, kids } = shape;
    shape.layout = shape.kids = null;
    split(shape, layout);
    if (find(shape).kids) union(firstOf(shape, inner), Object.assign(new Shape(), { layout: inner, kids }));
    else for (const kid of kids) union(shape, kid);
    return find(shape).words ? null : shape;
  }
  collapse(shape);
  return null;
}

/** `shape` as an array of `type`: of its first member where it is a struct that starts with one. */
export function as(shape, type) {
  if (type.k === 'struct') return open(shape, type) ?? find(shape);
  shape = find(shape);
  while (shape.kids) shape = find(shape.kids[0]);
  return shape;
}

/** `shape` as values of `type` an index counts: those of its first member where that holds several, else words. */
export function indexed(shape, type) {
  let last = null;
  for (let inner = find(shape); inner.kids; inner = find(inner.kids[0])) [last] = inner.layout.list;
  if (last && type.k !== 'struct' && !several(last)) collapse(shape);
  return as(shape, type);
}

/** A value of `type` read or written at a pointer into `shape`. */
export function access(shape, type) {
  shape = find(shape);
  if (!shape.kids) {
    shape.types.set(typeKey(type), type);
    return;
  }
  const [first] = shape.layout.list;
  if (first?.off === 0 && sizeOf(type) <= first.bytes / first.count) access(shape.kids[0], type);
  else {
    collapse(shape);
    access(shape, type);
  }
}

/** Pointers into `shape` moved by a multiple of `stride` bytes. */
export function step(shape, stride) {
  shape = find(shape);
  if (!stride) return;
  shape.strides.add(stride);
  if (shape.kids && stride % shape.layout.size) collapse(shape);
}

/** The shape `off` bytes into an object of `shape`. */
export function at(shape, off) {
  shape = find(shape);
  if (!off || shape.words) return shape;
  if (!shape.kids) {
    // Into a value: its lanes, or an array of them.
    step(shape, off);
    return shape;
  }
  if (off >= shape.layout.size || off < 0) {
    step(shape, Math.trunc(off / shape.layout.size) * shape.layout.size);
    return at(shape, off % shape.layout.size);
  }
  const { list } = shape.layout, i = list.findIndex((m) => off >= m.off && off < m.off + m.bytes);
  if (i < 0) {
    collapse(shape);
    return find(shape);
  }
  const element = list[i].bytes / list[i].count, into = off - list[i].off;
  if (into >= element) step(shape.kids[i], element);
  return at(shape.kids[i], into % element);
}

const WIDTH = { float: 4, ptr: 4, i1: 1, i8: 1, i16: 2, i32: 4 };
/**
 * What a shape that is neither split nor words holds: { unit: bytes of one value, kind: its WGSL type }, or null when its
 * uses do not agree on one.
 */
export function valuesOf(shape) {
  const types = [...shape.types.values()];
  if (!types.length) return null;
  const strides = [...shape.strides];
  const fits = (unit) => strides.every((stride) => stride % unit === 0);
  if (types.every((type) => type.k !== 'vec' && !(type.k === 'int' && type.bits > 32))) {
    const widths = new Set(types.map((type) => WIDTH[typeKey(type)] ?? 0));
    if (widths.size !== 1 || widths.has(0)) return null;
    const [unit] = widths;
    if (!fits(unit)) return null;
    const kinds = new Set(types.map((type) => type.k));
    return { unit, kind: kinds.size === 1 && kinds.has('float') ? 'f32' : kinds.size === 1 && kinds.has('ptr') ? 'u32' : 'i32' };
  }
  if (!types.every((type) => type.k === 'vec' ? /^(float|int)$/.test(type.el.k) && (type.el.k === 'float' || type.el.bits === 32) : type.bits === 64)) return null;
  const width = (type) => (type.k === 'vec' ? type.n : 2), widths = types.map(width);
  const floats = types.every((type) => type.k === 'vec' && type.el.k === 'float'), integers = types.every((type) => type.k === 'vec' && type.el.k === 'int');
  const base = floats ? 'f' : integers ? 'i' : types.every((type) => type.k === 'int') ? 'u' : 'i';
  if (widths.every((w) => w === 2)) return fits(8) ? { unit: 8, kind: `vec2${base}` } : null;
  if (widths.every((w) => w >= 3)) return fits(16) ? { unit: 16, kind: `vec${Math.max(...widths)}${base}` } : null;
  return null;
}
