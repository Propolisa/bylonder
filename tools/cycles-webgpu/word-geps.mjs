// Byte offsets as offsets in the units read there: LLVM writes a constant offset into a struct as a GEP of bytes
// (getelementptr i8), and clspv retypes each such GEP to what is loaded through it, one round of the whole module at a
// time (SimplifyPointerBitcastPass), which takes minutes on a shading kernel. Given here in the loaded type's units
// (or in words), clspv has nothing to retype. An offset past the struct its base points to (into the next element of
// an array of them, as a camera's second motion transform) is first a step to that element, as clspv cannot place it.

// Each type's stride in a GEP (its allocation size).
const SIZES = { i32: 4, float: 4, '<2 x float>': 8, '<2 x i32>': 8, '<3 x float>': 16, '<4 x float>': 16, '<3 x i32>': 16, '<4 x i32>': 16 };
const GEP = /^(\s*(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?)i8, (ptr(?: addrspace\(\d\))? (%[\w.]+)), i32 (-?\d+)$/;
const LOAD = /= load (?:volatile )?([^,]+), ptr(?: addrspace\(\d\))? (%[\w.]+)/;
const STORE = /^\s*store (?:volatile )?(.+) [^ ]+, ptr(?: addrspace\(\d\))? (%[\w.]+)/;
const ELEMENT = /^\s*(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?(%[\w."]+), ptr(?: addrspace\(\d\))? %[\w.]+, i32 [^,]+$/;

/** Allocation size and alignment of an LLVM type, given the module's struct types (`structs`: name to body). */
export function typeLayout(type, structs) {
  type = type.trim();
  const scalar = { i1: 1, i8: 1, i16: 2, i32: 4, i64: 8, float: 4, double: 8, half: 2 }[type];
  if (scalar) return { size: scalar, align: scalar };
  if (/^ptr\b/.test(type)) return { size: 4, align: 4 };
  let match;
  if ((match = /^<(\d+) x (.+)>$/.exec(type))) {
    const size = 2 ** Math.ceil(Math.log2(Number(match[1]) * typeLayout(match[2], structs).size));
    return { size, align: size };
  }
  if ((match = /^\[(\d+) x (.+)\]$/.exec(type))) {
    const element = typeLayout(match[2], structs);
    return { size: Number(match[1]) * element.size, align: element.align };
  }
  const body = structs.get(type) ?? type;
  if ((match = /^(<?)\{ (.*) \}>?$/.exec(body))) {
    let size = 0, align = 1;
    for (const field of splitTypes(match[2])) {
      const layout = typeLayout(field, structs);
      const fieldAlign = match[1] ? 1 : layout.align;
      size = Math.ceil(size / fieldAlign) * fieldAlign + layout.size;
      align = Math.max(align, fieldAlign);
    }
    return { size: Math.ceil(size / align) * align, align };
  }
  throw Error(`word-geps: no layout for ${type}`);
}

// A struct body's field types, split at the commas between them.
function splitTypes(list) {
  const fields = [];
  let depth = 0, start = 0;
  for (let i = 0; i < list.length; i++) {
    if ('{[<('.includes(list[i])) depth++;
    else if ('}]>)'.includes(list[i])) depth--;
    else if (list[i] === ',' && !depth) {
      fields.push(list.slice(start, i));
      start = i + 1;
    }
  }
  return [...fields, list.slice(start)];
}

/** The byte offset of a field (`indices`, constants: struct fields and array elements) within a type. */
export function fieldOffset(type, indices, structs) {
  let offset = 0;
  for (const index of indices) {
    let match;
    if ((match = /^\[(\d+) x (.+)\]$/.exec(type.trim()))) {
      type = match[2];
      offset += index * typeLayout(type, structs).size;
      continue;
    }
    if ((match = /^<(\d+) x (.+)>$/.exec(type.trim()))) {
      type = match[2];
      offset += index * typeLayout(type, structs).size;
      continue;
    }
    const body = /^(<?)\{ (.*) \}>?$/.exec(structs.get(type.trim()) ?? type.trim());
    const fields = splitTypes(body[2]);
    for (let i = 0; i <= index; i++) {
      const layout = typeLayout(fields[i], structs);
      const align = body[1] ? 1 : layout.align;
      offset = Math.ceil(offset / align) * align;
      if (i < index) offset += layout.size;
    }
    type = fields[index];
  }
  return offset;
}

/** A global pointer's struct-typed GEPs (an element of an array of structs, and a field in it) as GEPs of words, so
 * clspv sees the buffer as words rather than as the structs' narrowest fields, which it would read byte by byte. A
 * field off a word boundary keeps its GEP. Run on one function at a time. */
export function flatStructGEPs(text, structs) {
  return text.split('\n').flatMap((line) => {
    const gep = /^(\s*)(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?(%[\w."]+|\[[^\]]+\]), (ptr(?: addrspace\(\d\))? %[\w.]+), i32 (-?\d+|%[\w.]+)((?:, i32 \d+)*)$/.exec(line);
    if (!gep) return [line];
    const [, indent, name, type, base, first, rest] = gep;
    const { size } = typeLayout(type, structs);
    const field = fieldOffset(type, [...rest.matchAll(/i32 (\d+)/g)].map(([, n]) => Number(n)), structs);
    if (size % 4 || field % 4) return [line];
    if (/^-?\d+$/.test(first)) return [`${indent}${name} = getelementptr inbounds i32, ${base}, i32 ${(Number(first) * size + field) / 4}`];
    const words = `%"${name.slice(1)}.words"`, index = `%"${name.slice(1)}.index"`;
    return [
      `${indent}${words} = mul i32 ${first}, ${size / 4}`,
      `${indent}${index} = add i32 ${words}, ${field / 4}`,
      `${indent}${name} = getelementptr inbounds i32, ${base}, i32 ${index}`,
    ];
  }).join('\n');
}

/** A global pointer's byte GEPs at a run time offset that is a whole number of words, as GEPs of words: an offset
 * chosen between constants (select), or an index shifted left by two or more bits. Run on one function at a time. */
export function dynamicWordGEPs(text) {
  const definitions = new Map([...text.matchAll(/^\s*(%[\w.]+) = (.*)$/gm)].map(([, name, value]) => [name, value]));
  let fresh = 0;
  return text.split('\n').flatMap((line) => {
    const gep = /^(\s*%[\w.]+ = getelementptr (?:inbounds )?(?:nuw )?)i8, (ptr(?: addrspace\(\d\))? %[\w.]+), i32 (%[\w.]+)$/.exec(line);
    const definition = gep && definitions.get(gep[3]);
    if (!definition) return [line];
    const [, head, base] = gep;
    const indent = /^\s*/.exec(line)[0], words = `%"words.${fresh++}"`;
    let match;
    if ((match = /^select i1 (%[\w.]+|true|false), i32 (-?\d+), i32 (-?\d+)$/.exec(definition)) && match[2] % 4 === 0 && match[3] % 4 === 0) {
      return [`${indent}${words} = select i1 ${match[1]}, i32 ${match[2] / 4}, i32 ${match[3] / 4}`, `${head}i32, ${base}, i32 ${words}`];
    }
    if ((match = /^shl (?:nuw )?(?:nsw )?i32 (%[\w.]+), (\d+)$/.exec(definition)) && Number(match[2]) >= 2) {
      return [`${indent}${words} = shl i32 ${match[1]}, ${Number(match[2]) - 2}`, `${head}i32, ${base}, i32 ${words}`];
    }
    return [line];
  }).join('\n');
}

/** Locals of struct type as arrays of four-lane float vectors, so clspv sees one type where Cycles reads one struct as
 * another (a closure as each kind of BSDF): as the structs, it reads and writes them a byte at a time; as words read
 * as floats and vectors, it retypes them back and forth one round of the module at a time without end. Run on one
 * function at a time, then wordLocalGEPs. */
export function wordLocals(text, structs) {
  return text.replace(/^(\s*%[\w.]+ = alloca )(%"[^"]+"|%[\w.]+)(, align )(\d+)$/gm, (line, head, type, align, value) => {
    const { size } = typeLayout(type, structs);
    return size % 4 ? line : `${head}[${Math.ceil(size / 16)} x <4 x float>]${align}${Math.max(Number(value), 16)}`;
  });
}

/** Each GEP into a vector local (wordLocals), and into what is made from it, as a lane of its vectors counted from the
 * local's start, and each read or write at the local's start through such a lane. Run on one function at a time. */
export function wordLocalGEPs(text) {
  // Each pointer into a local: the local, and its word index (a number, or a value made here).
  const pointers = new Map([...text.matchAll(/^\s*(%[\w.]+) = alloca \[\d+ x <4 x float>\]/gm)].map(([, name]) => [name, { root: name, word: 0 }]));
  let fresh = 0;
  const value = () => `%"lane.${fresh++}"`;
  // Pointers read or written only as whole vectors, which point at a vector rather than at its first lane.
  const accesses = new Map();
  for (const line of text.split('\n')) {
    const access = LOAD.exec(line) ?? STORE.exec(line);
    if (access) accesses.set(access[2], [...(accesses.get(access[2]) ?? []), access[1].trim()]);
  }
  const wholeVectors = (name) => (accesses.get(name) ?? []).length > 0 && accesses.get(name).every((type) => SIZES[type] === 16);
  const lane = (indent, name, { root, word }, whole = wholeVectors(name)) => {
    if (typeof word === 'number' && whole && word % 4 === 0) return [`${indent}${name} = getelementptr inbounds <4 x float>, ptr ${root}, i32 ${word >> 2}`];
    if (typeof word === 'number') return [`${indent}${name} = getelementptr inbounds <4 x float>, ptr ${root}, i32 ${word >> 2}, i32 ${word & 3}`];
    const vector = value(), element = value();
    return [`${indent}${vector} = lshr i32 ${word}, 2`, `${indent}${element} = and i32 ${word}, 3`, `${indent}${name} = getelementptr inbounds <4 x float>, ptr ${root}, i32 ${vector}, i32 ${element}`];
  };
  return text.split('\n').flatMap((line) => {
    const indent = /^\s*/.exec(line)[0];
    const direct = /^(\s*)(.*(?:load [^,]+|store .+?), ptr )(%[\w.]+)(, align .*)$/.exec(line);
    if (direct && pointers.get(direct[3])?.root === direct[3]) {
      const start = value();
      const type = /(?:load (?:volatile )?([^,]+)|store (?:volatile )?(<[^>]+>|\S+) )/.exec(direct[2]);
      return [...lane(indent, start, pointers.get(direct[3]), SIZES[(type[1] ?? type[2]).trim()] === 16), `${direct[1]}${direct[2]}${start}${direct[4]}`];
    }
    const gep = /^\s*(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?(float|i32|<\d+ x (?:float|i32)>|i8), ptr (%[\w.]+), i32 (-?\d+|%[\w.]+)$/.exec(line);
    const from = gep && pointers.get(gep[3]);
    if (!from) return [line];
    const [, name, type, , index] = gep;
    const words = type === 'i8' ? 0.25 : SIZES[type] / 4;
    if (/^-?\d+$/.test(index) && typeof from.word === 'number' && Number.isInteger(Number(index) * words)) {
      const pointer = { root: from.root, word: from.word + Number(index) * words };
      pointers.set(name, pointer);
      return lane(indent, name, pointer);
    }
    if (type === 'i8') return [line];
    const scaled = value(), word = value();
    const pointer = { root: from.root, word };
    pointers.set(name, pointer);
    return [`${indent}${scaled} = mul i32 ${index}, ${words}`, `${indent}${word} = add i32 ${scaled}, ${from.word}`, ...lane(indent, name, pointer)];
  }).join('\n');
}

/** A choice between buffer pointers (phi, select) as a choice between word indices into the buffer they point into:
 * clspv turns a phi of storage-buffer pointers into one with a null pointer, which WGSL cannot hold. Each GEP into a
 * buffer gets its word index from the buffer's start beside it, a choice of pointers becomes a choice of those, and
 * the pointer is made from the chosen index after the block's phis. Run on one function at a time, last. */
export function wordPointerChoices(text) {
  const lines = text.split('\n');
  const units = { i32: 1, float: 1, '<2 x float>': 2, '<2 x i32>': 2, '<4 x float>': 4, '<4 x i32>': 4 };
  // Each buffer pointer's start (a kernel argument or a value not made here by a GEP) and word index.
  const words = new Map();
  const choices = lines.filter((line) => /= (phi|select i1 [^,]+,) ptr addrspace\(1\) /.test(line));
  if (!choices.length) return text;
  const rootOf = (pointer) => words.get(pointer)?.root ?? pointer;
  const wordOf = (pointer) => (words.has(pointer) ? words.get(pointer).word : '0');
  const out = [];
  let pending = [];
  for (const line of lines) {
    const gep = /^(\s*)(%(?:"[^"]+"|[\w.]+)) = getelementptr (?:inbounds )?(?:nuw )?([^,]+), ptr addrspace\(1\) (%(?:"[^"]+"|[\w.]+)), i32 (-?\d+|%(?:"[^"]+"|[\w.]+))(?:, i32 (\d+))?$/.exec(line);
    const phi = /^(\s*)(%(?:"[^"]+"|[\w.]+)) = phi ptr addrspace\(1\) (.*)$/.exec(line);
    const select = /^(\s*)(%(?:"[^"]+"|[\w.]+)) = select i1 ([^,]+), ptr addrspace\(1\) (%(?:"[^"]+"|[\w.]+)), ptr addrspace\(1\) (%(?:"[^"]+"|[\w.]+))$/.exec(line);
    if (!phi && pending.length && !/^\s*$/.test(line)) {
      out.push(...pending);
      pending = [];
    }
    if (gep && units[gep[3].trim()]) {
      const [, indent, name, type, base, index, lane] = gep;
      const word = `%"${name.slice(1).replace(/"/g, '')}.word"`;
      const scaled = `%"${name.slice(1).replace(/"/g, '')}.scaled"`;
      const steps = /^-?\d+$/.test(index) ? [`${indent}${scaled} = add i32 0, ${Number(index) * units[type.trim()] + Number(lane ?? 0)}`]
        : [`${indent}${scaled.replace(/"$/, '0"')} = mul i32 ${index}, ${units[type.trim()]}`, `${indent}${scaled} = add i32 ${scaled.replace(/"$/, '0"')}, ${lane ?? 0}`];
      words.set(name, { root: rootOf(base), word });
      out.push(line, ...steps, `${indent}${word} = add i32 ${wordOf(base)}, ${scaled}`);
      continue;
    }
    if (phi) {
      const [, indent, name, incoming] = phi;
      const values = [...incoming.matchAll(/\[ (%(?:"[^"]+"|[\w.]+)), (%(?:"[^"]+"|[\w.]+)) \]/g)];
      const roots = new Set(values.map(([, value]) => rootOf(value)));
      if (roots.size !== 1 || values.length !== incoming.split('],').length) {
        out.push(line);
        continue;
      }
      const word = `%"${name.slice(1).replace(/"/g, '')}.word"`;
      const [root] = roots;
      words.set(name, { root, word });
      out.push(`${indent}${word} = phi i32 ${values.map(([, value, block]) => `[ ${wordOf(value)}, ${block} ]`).join(', ')}`);
      pending.push(`${indent}${name} = getelementptr i32, ptr addrspace(1) ${root}, i32 ${word}`);
      continue;
    }
    if (select && rootOf(select[4]) === rootOf(select[5])) {
      const [, indent, name, condition, a, b] = select;
      const word = `%"${name.slice(1).replace(/"/g, '')}.word"`;
      words.set(name, { root: rootOf(a), word });
      out.push(`${indent}${word} = select i1 ${condition}, i32 ${wordOf(a)}, i32 ${wordOf(b)}`, `${indent}${name} = getelementptr i32, ptr addrspace(1) ${rootOf(a)}, i32 ${word}`);
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

/** The module's struct types, name to body. */
export const structTypes = (text) => new Map([...text.matchAll(/^(%"[^"]+"|%[\w.]+) = type (.*)$/gm)].map(([, name, body]) => [name, body]));

/** The function's constant byte GEPs at word offsets in the units of what is loaded or stored through them. */
export function wordGEPs(text, structs = new Map()) {
  // Steps over four bytes (a uchar4 array's) as steps over words, which is how they are read.
  const lines = text.replace(/(= getelementptr (?:inbounds )?(?:nuw )?)<4 x i8>, /g, '$1i32, ').split('\n');
  // What each name is used as: the types loaded or stored through it, or another use (null).
  const uses = new Map();
  const note = (name, type) => uses.set(name, [...(uses.get(name) ?? []), type]);
  const elements = new Map();
  for (const line of lines) {
    const access = LOAD.exec(line) ?? STORE.exec(line);
    if (access) note(access[2], access[1]);
    const defined = /^\s*(%[\w.]+) = /.exec(line)?.[1];
    for (const [, name] of line.matchAll(/(%[\w.]+)(?=[,)\s]|$)/g)) if (name !== defined && name !== access?.[2]) note(name, null);
    const element = ELEMENT.exec(line);
    if (element && structs.has(element[2])) elements.set(element[1], element[2]);
  }
  // Each GEP's unit, then one unit per base pointer: where any GEP of a base reads four-lane vectors, its others are
  // lanes of them, as clspv sees the base as an array of those and would otherwise retype them a round at a time.
  const units = new Map(), vectorBases = new Set();
  lines.forEach((line, at) => {
    const gep = GEP.exec(line);
    if (!gep) return;
    const [, , name, , pointer, offset] = gep;
    const types = new Set(uses.get(name) ?? []);
    const [only] = types.size === 1 ? types : [];
    const unit = SIZES[only] && Number(offset) % SIZES[only] === 0 ? only : Number(offset) % 4 === 0 ? 'i32' : null;
    units.set(at, unit);
    if (SIZES[unit] === 16 && / addrspace\(1\) /.test(line)) vectorBases.add(pointer);
  });
  let fresh = 0;
  return lines.flatMap((line, at) => {
    // A read or write at a vector buffer's start: through its first lane or vector, as clspv otherwise gives it a
    // step of its own each round without end.
    const direct = /^(\s*)(.*(?:load ([^,]+)|store (\S+) .+?), ptr addrspace\(1\) )(%[\w.]+)(, align .*)$/.exec(line);
    if (direct && vectorBases.has(direct[5])) {
      const [, indent, head, loaded, stored, base, rest] = direct;
      const start = `%"start.${fresh++}"`;
      const lane = SIZES[(loaded ?? stored).trim()] === 16 ? '' : ', i32 0';
      return [`${indent}${start} = getelementptr inbounds <4 x float>, ptr addrspace(1) ${base}, i32 0${lane}`, `${indent}${head}${start}${rest}`];
    }
    const unit = units.get(at);
    if (!unit) return [line];
    const [, head, name, base, pointer, text] = GEP.exec(line);
    let offset = Number(text), from = base;
    const steps = [];
    // Past the base's struct: a step to the element the offset falls in, then the offset within it.
    const struct = elements.get(pointer);
    const size = struct && typeLayout(struct, structs).size;
    if (size && offset >= size) {
      const element = `%"${name.slice(1).replace(/"/g, '')}.element"`;
      const indent = /^\s*/.exec(line)[0];
      steps.push(`${indent}${element} = getelementptr inbounds ${struct}, ${base}, i32 ${Math.floor(offset / size)}`);
      from = base.replace(/%[\w.]+$/, element);
      offset %= size;
    }
    const vectors = vectorBases.has(pointer) && !steps.length;
    if (vectors && SIZES[unit] === 4) return [`${head}<4 x float>, ${from}, i32 ${Math.floor(offset / 16)}, i32 ${(offset % 16) / 4}`];
    if (vectors && SIZES[unit] !== 16) return [line];
    return [...steps, `${head}${vectors ? '<4 x float>' : unit}, ${from}, i32 ${offset / SIZES[unit]}`];
  }).join('\n');
}
