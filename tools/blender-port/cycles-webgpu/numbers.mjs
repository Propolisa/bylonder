// Pointers into private memory as numbers (shapes.mjs says of what): sums that stay symbolic as far as they are known.
//   { root, k, c, places, vars, bytes }   root * k + c + the sum of places [name, k] + the sum of vars { index, k }
// `root` is a value, a local ({ local: name }) or null; `bytes`, into a shape of words, are apart, as an access may be to
// part of a word. A place or a factor link.js decides (how many closures a kernel holds) is a constant's name.
import { sizeOf } from './llvm-ir.mjs';
import { elementOf } from './memory.mjs';
import { layoutOf } from './shapes.mjs';

export const times = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a * b : a === 1 ? b : b === 1 ? a : `${a} * ${b}`);
export const number = (root = null, bytes = 0) => ({ root, k: 1, c: 0, places: [], vars: [], bytes });
const isWords = (shape) => !shape.kids && !shape.typed;

// The factor from one object to its member's values.
const factor = (place) => (place.closures ? `${place.name}K` : place.k);

function member(form, shape, i) {
  const place = shape.places[i], k = factor(place);
  if (typeof k === 'string' && form.c) throw Error('a constant times what link.js decides');
  return [{
    root: form.root, k: times(form.k, k), c: typeof k === 'number' ? form.c * k : 0,
    places: [...form.places.map(([name, by]) => [name, times(by, k)]), [place.name, 1]], vars: form.vars.map(({ index, k: by }) => ({ index, k: times(by, k) })), bytes: 0,
  }, shape.kids[i]];
}
const moved = (form, shape, by) => {
  if (isWords(shape)) return { ...form, bytes: form.bytes + by };
  if (by % shape.unit) throw Error(`${by} bytes into values of ${shape.unit}`);
  return { ...form, c: form.c + by / shape.unit };
};
const varied = (form, shape, index, stride) => {
  if (stride % shape.unit) throw Error(`a stride of ${stride} bytes in values of ${shape.unit}`);
  return { ...form, vars: [...form.vars, { index, k: stride / shape.unit }] };
};

/** `form` in `shape` as a pointer to `type` there: to the first member, and that of it, until it is one. */
function asType(form, shape, type) {
  const signature = type.k === 'struct' ? layoutOf(type).signature : null;
  while (shape.kids && shape.layout.signature !== signature) [form, shape] = member(form, shape, 0);
  return [form, shape];
}
/** `off` bytes into what `form` points to. */
export function into(form, shape, off) {
  while (off && shape.kids) {
    if (off >= shape.layout.size || off < 0) {
      form = moved(form, shape, Math.trunc(off / shape.layout.size) * shape.layout.size);
      off %= shape.layout.size;
      continue;
    }
    const { list } = shape.layout, i = list.findIndex((m) => off >= m.off && off < m.off + m.bytes);
    if (i < 0) throw Error(`no member at ${off} of ${shape.layout.signature}`);
    const element = list[i].bytes / list[i].count, rest = off - list[i].off;
    [form, shape] = member(form, shape, i);
    const steps = Math.floor(rest / element);
    if (steps) form = moved(form, shape, steps * element);
    off = rest % element;
  }
  return off ? [moved(form, shape, off), shape] : [form, shape];
}
/** The value a pointer is to: in the shape of the first member that is no struct. */
export function toValue(form, shape) {
  while (shape.kids) [form, shape] = member(form, shape, 0);
  return [form, shape];
}
/** A pointer into `from` as one into `to`, which is the shape of its first member or of that one's. */
export function convert(form, from, to) {
  while (from !== to) {
    if (!from.kids) throw Error('a pointer into another shape');
    [form, from] = member(form, from, 0);
  }
  return form;
}
/** `form` moved by an address computation, as Memory.walk moves its shape. */
export function walked(form, shape, source, indices) {
  let type = source;
  indices.forEach((index, i) => {
    const known = index.k === 'const' ? Number(index.v) : index.k === 'zero' ? 0 : null;
    const step = (stride) => { form = known === null ? varied(form, shape, index, stride) : moved(form, shape, known * stride); };
    if (i === 0) {
      if (known === 0) return;
      if (type.k !== 'struct' && known !== null) {
        [form, shape] = into(form, shape, known * sizeOf(type));
        return;
      }
      [form, shape] = asType(form, shape, type);
      step(sizeOf(type));
    } else if (type.k === 'struct') {
      const layout = layoutOf(type), off = layout.offsets[known];
      [form, shape] = asType(form, shape, type);
      type = type.els[known];
      if (shape.kids) [form, shape] = member(form, shape, layout.list.findIndex((m) => m.off === off && m.bytes));
      else form = moved(form, shape, off);
    } else {
      type = type.el;
      [form, shape] = asType(form, shape, elementOf(type));
      if (known !== 0) step(sizeOf(type));
    }
  });
  return [form, shape];
}
/** The values and runs of words `bytes` from `form` on hold, in order: [{ off, bytes, form, shape }]. */
export function pieces(form, shape, bytes, off = 0) {
  if (!shape.kids) return [{ off, bytes, form, shape }];
  const found = [];
  for (let object = 0; object * shape.layout.size < bytes; object++) {
    const at = object ? moved(form, shape, object * shape.layout.size) : form;
    shape.layout.list.forEach((m, i) => {
      const start = object * shape.layout.size + m.off;
      if (start < bytes) found.push(...pieces(...member(at, shape, i), Math.min(m.bytes, bytes - start), off + start));
    });
  }
  return found;
}
