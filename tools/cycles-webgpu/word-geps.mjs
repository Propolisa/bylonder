// Byte offsets as offsets in the units read there: LLVM writes a constant offset into a struct as a GEP of bytes
// (getelementptr i8), and clspv retypes each such GEP to what is loaded through it, one round of the whole module at a
// time (SimplifyPointerBitcastPass), which takes minutes on a shading kernel. Given here in the loaded type's units
// (or in words), clspv has nothing to retype. An offset past the struct its base points to (into the next element of
// an array of them, as a camera's second motion transform) is first a step to that element, as clspv cannot place it.

import { WORD_LOCAL } from './whole-locals.mjs';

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
    // An element of an array at a dynamic index, as a step of the element's size from the array's start.
    const element = /^(\s*)(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?\[\d+ x ([^\]]+)\], (ptr(?: addrspace\(\d\))? %[\w.]+), i32 0, i32 (%[\w.]+)((?:, i32 \d+)*)$/.exec(line);
    if (element) {
      const [, indent, name, type, base, index, rest] = element;
      const { size } = typeLayout(type, structs);
      const field = fieldOffset(type, [...rest.matchAll(/i32 (\d+)/g)].map(([, n]) => Number(n)), structs);
      if (size % 4 === 0 && field % 4 === 0) {
        const words = `%"${name.slice(1)}.words"`, offset = `%"${name.slice(1)}.index"`;
        return [`${indent}${words} = mul i32 ${index}, ${size / 4}`, `${indent}${offset} = add i32 ${words}, ${field / 4}`, `${indent}${name} = getelementptr inbounds i32, ${base}, i32 ${offset}`];
      }
    }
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
  // A phi of byte offsets that are all whole words, as a phi of words next to it.
  const wordPhis = new Map();
  for (const [name, value] of definitions) {
    const phi = /^phi i32 ((?:\[ -?\d+, %[\w.]+ \](?:, )?)+)$/.exec(value);
    if (phi && [...phi[1].matchAll(/\[ (-?\d+),/g)].every(([, n]) => n % 4 === 0)) wordPhis.set(name, `%"words.${fresh++}"`);
  }
  return text.split('\n').flatMap((line) => {
    const phi = /^(\s*)(%[\w.]+) = (phi .*)$/.exec(line);
    if (phi && wordPhis.has(phi[2])) return [line, `${phi[1]}${wordPhis.get(phi[2])} = ${phi[3].replace(/\[ (-?\d+),/g, (_, n) => `[ ${n / 4},`)}`];
    const gep = /^(\s*%[\w.]+ = getelementptr (?:inbounds )?(?:nuw )?)i8, (ptr(?: addrspace\(\d\))? %[\w.]+), i32 (%[\w.]+)$/.exec(line);
    const definition = gep && definitions.get(gep[3]);
    if (!definition) return [line];
    const [, head, base] = gep;
    if (wordPhis.has(gep[3])) return [`${head}i32, ${base}, i32 ${wordPhis.get(gep[3])}`];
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
  return text.replace(WORD_LOCAL, (line, head, local, type, align, value) => {
    const { size } = typeLayout(type, structs);
    return size % 4 ? line : `${head}[${Math.ceil(size / 16)} x <4 x float>]${align}${Math.max(Number(value), 16)}`;
  });
}

/** Vector locals that one pointer may point into (a phi or select of pointers into either, as a closure allocated in
 * the shader data or a local stand-in) as parts of one local, as clspv chooses between pointers only within one. The
 * largest holds the others after its own vectors, and the locals' lifetimes go, as the parts now share one. Run on
 * one function at a time, after wordLocals. */
export function sharedLocals(text) {
  const counts = new Map([...text.matchAll(/^\s*(%[\w.]+) = alloca \[(\d+) x <4 x float>\]/gm)].map(([, name, count]) => [name, Number(count)]));
  if (counts.size < 2) return text;
  const bases = new Map([...text.matchAll(/^\s*(%(?:"[^"]+"|[\w.]+)) = (?:getelementptr [^,]+, ptr (%(?:"[^"]+"|[\w.]+))|phi ptr (.*)|select i1 [^,]+, ptr (%(?:"[^"]+"|[\w.]+)), ptr (%(?:"[^"]+"|[\w.]+)))/gm)]
    .map(([, name, base, incoming, a, b]) => [name, base ? [base] : incoming ? [...incoming.matchAll(/\[ (%(?:"[^"]+"|[\w.]+)), /g)].map(([, arm]) => arm) : [a, b]]));
  const rootsOf = (name, seen = new Set()) => {
    if (counts.has(name)) return [name];
    if (seen.has(name) || !bases.has(name)) return [];
    seen.add(name);
    return [...new Set(bases.get(name).flatMap((base) => rootsOf(base, seen)))];
  };
  // Locals chosen between, grouped (a union of each choice's roots).
  const group = new Map();
  const find = (name) => (group.get(name) === name || !group.has(name) ? name : find(group.get(name)));
  const choices = [...text.matchAll(/^\s*(%(?:"[^"]+"|[\w.]+)) = (?:phi|select i1 [^,]+,) ptr /gm)].map(([, name]) => name);
  for (const name of choices) {
    const roots = rootsOf(name);
    for (const root of roots.slice(1)) group.set(find(root), find(roots[0]));
    roots.forEach((root) => group.has(root) || group.set(root, root));
  }
  const members = new Map();
  for (const root of group.keys()) members.set(find(root), [...(members.get(find(root)) ?? []), root]);
  const moved = new Map();
  for (const parts of members.values()) {
    if (parts.length < 2) continue;
    const [host, ...rest] = parts.sort((a, b) => counts.get(b) - counts.get(a));
    let size = counts.get(host);
    for (const part of rest) moved.set(part, { host, vector: size }), size += counts.get(part);
    moved.set(host, { size });
  }
  if (!moved.size) return text;
  // The shared local is a new one, first of the function's locals; each of the locals it holds keeps its place (and
  // number) as a pointer into it.
  const sharedName = (host) => `%shared.${host.slice(1)}`;
  const sizeOf = (host) => moved.get(host).size;
  const shared = [...moved].filter(([, { size }]) => size).map(([host, { size }]) => `  ${sharedName(host)} = alloca [${size} x <4 x float>], align 16`);
  let placed = false;
  return text.split('\n').flatMap((line) => {
    const alloca = /^(\s*)(%[\w.]+) = alloca \[(\d+) x <4 x float>\]/.exec(line);
    const at = alloca && moved.get(alloca[2]);
    const first = /^\s*%[\w.]+ = alloca /.test(line) && !placed ? ((placed = true), shared) : [];
    if (at) {
      const host = at.size ? alloca[2] : at.host;
      return [...first, `${alloca[1]}${alloca[2]} = getelementptr inbounds [${sizeOf(host)} x <4 x float>], ptr ${sharedName(host)}, i32 0, i32 ${at.vector ?? 0}`];
    }
    if (/@llvm\.lifetime\.(start|end)/.test(line) && [...moved.keys()].some((name) => new RegExp(`ptr (?:nonnull )?${name.replace(/[.$]/g, '\\$&')}\\)`).test(line))) return [];
    return [...first, line];
  }).join('\n');
}

/** Each GEP into a vector local (wordLocals), and into what is made from it, as a lane of its vectors counted from the
 * local's start, and each read or write at the local's start through such a lane. Run on one function at a time. */
export function wordLocalGEPs(text) {
  // Each pointer into a local: the local, and its word index (a number, or a value made here).
  // Locals, and parameters that point at a whole one (markWholeLocals), as [N x <4 x float>] from their start, as clspv
  // keeps a function taking a local only when it indexes the local from there.
  const locals = [...text.matchAll(/^\s*(%[\w.]+) = alloca \[(\d+) x <4 x float>\]/gm)].map(([, name, count]) => [name, Number(count)]);
  const params = [...(/^define [^\n]*/.exec(text)?.[0] ?? '').matchAll(/ptr dereferenceable_or_null\((\d+)\)(?:[^,()]|\((?:[^()]|\([^)]*\))*\))* (%[\w.]+)/g)].map(([, size, name]) => [name, size / 16]);
  const counts = new Map([...locals, ...params]);
  const pointers = new Map([...counts.keys()].map((name) => [name, { root: name, word: 0 }]));
  // The parts of a shared local (sharedLocals).
  for (const [, name, root, vector] of text.matchAll(/^\s*(%[\w.]+) = getelementptr inbounds \[\d+ x <4 x float>\], ptr (%[\w.]+), i32 0, i32 (\d+)$/gm)) {
    if (counts.has(root)) pointers.set(name, { root, word: Number(vector) * 4 });
  }
  const array = (root) => `[${counts.get(root)} x <4 x float>], ptr ${root}, i32 0`;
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
    if (typeof word === 'number' && whole && word % 4 === 0) return [`${indent}${name} = getelementptr inbounds ${array(root)}, i32 ${word >> 2}`];
    if (typeof word === 'number') return [`${indent}${name} = getelementptr inbounds ${array(root)}, i32 ${word >> 2}, i32 ${word & 3}`];
    const vector = value(), element = value();
    return [`${indent}${vector} = lshr i32 ${word}, 2`, `${indent}${element} = and i32 ${word}, 3`, `${indent}${name} = getelementptr inbounds ${array(root)}, i32 ${vector}, i32 ${element}`];
  };
  const GEP_LINE = /^\s*(%(?:"[^"]+"|[\w.]+)) = getelementptr (?:inbounds )?(?:nuw )?(float|i32|<\d+ x (?:float|i32)>|i8), ptr (%(?:"[^"]+"|[\w.]+)), i32 (-?\d+|%(?:"[^"]+"|[\w.]+))$/;
  const PHI = /^(\s*)(%(?:"[^"]+"|[\w.]+)) = phi ptr (.*)$/;
  const SELECT = /^(\s*)(%(?:"[^"]+"|[\w.]+)) = select i1 ([^,]+), ptr (%(?:"[^"]+"|[\w.]+)), ptr (%(?:"[^"]+"|[\w.]+))$/;
  const lines = text.split('\n');
  // A choice between pointers into one local (phi, select) is a choice between word indices, as clspv cannot lower a
  // choice of pointers into a parameter: first which pointers lead to which local, across blocks in any order.
  const rootOf = new Map([...pointers].map(([name, { root }]) => [name, root]));
  const arms = new Set();
  for (let changed = true; changed;) {
    changed = false;
    for (const line of lines) {
      let match, name, choices;
      if ((match = GEP_LINE.exec(line)) && rootOf.has(match[3])) [name, choices] = [match[1], [match[3]]];
      else if ((match = PHI.exec(line))) [name, choices] = [match[2], [...match[3].matchAll(/\[ (%(?:"[^"]+"|[\w.]+)), /g)].map(([, arm]) => arm)];
      else if ((match = SELECT.exec(line))) [name, choices] = [match[2], [match[4], match[5]]];
      else continue;
      const roots = new Set(choices.map((arm) => rootOf.get(arm)));
      if (rootOf.has(name) || roots.size !== 1 || roots.has(undefined)) continue;
      rootOf.set(name, [...roots][0]);
      if (!GEP_LINE.test(line)) choices.forEach((arm) => arms.add(arm));
      changed = true;
    }
  }
  const seeded = new Map([...pointers].map(([name, { word }]) => [name, word]));
  const wordName = (name) => (seeded.has(name) ? seeded.get(name) : `%"${name.slice(1).replaceAll('"', '')}.word"`);
  // The word index of each pointer a choice takes, as a value.
  const named = (indent, name, word) => (arms.has(name) && !seeded.has(name) ? [`${indent}${wordName(name)} = add i32 0, ${word}`] : []);
  // A vector read or written in a local as whole vectors from the local's start, or a lane at a time: through a lane
  // pointer clspv writes it a lane at a time as steps from that pointer, which makes it inline a function taking it.
  const vectorAccess = (line, indent) => {
    const load = /^\s*(%(?:"[^"]+"|[\w.]+)) = load <(\d) x (float|i32)>, ptr (%(?:"[^"]+"|[\w.]+)), align \d+/.exec(line);
    const store = /^\s*store <(\d) x (float|i32)> (.+), ptr (%(?:"[^"]+"|[\w.]+)), align \d+/.exec(line);
    const [count, element, pointerName] = load ? [load[2], load[3], load[4]] : store ? [store[1], store[2], store[4]] : [];
    const pointer = pointerName && pointers.get(pointerName);
    if (!pointer) return null;
    const lanes = Number(count), type = `<${lanes} x ${element}>`, full = `<4 x ${element}>`;
    const indices = (n, map) => `<${n} x i32> <${Array.from({ length: n }, (_, i) => `i32 ${map(i)}`).join(', ')}>`;
    const { root, word } = pointer;
    if (typeof word === 'number' && word % 4 === 0) {
      const at = value();
      const out = [`${indent}${at} = getelementptr inbounds ${array(root)}, i32 ${word >> 2}`];
      if (load && lanes === 4) return [...out, `${indent}${load[1]} = load ${full}, ptr ${at}, align 16`];
      if (store && lanes === 4) return [...out, `${indent}store ${full} ${store[3]}, ptr ${at}, align 16`];
      const old = value();
      out.push(`${indent}${old} = load ${full}, ptr ${at}, align 16`);
      if (load) return [...out, `${indent}${load[1]} = shufflevector ${full} ${old}, ${full} poison, ${indices(lanes, (i) => i)}`];
      const wide = value(), merged = value();
      return [...out, `${indent}${wide} = shufflevector ${type} ${store[3]}, ${type} poison, ${indices(4, (i) => (i < lanes ? i : 'poison'))}`,
        `${indent}${merged} = shufflevector ${full} ${old}, ${full} ${wide}, ${indices(4, (i) => (i < lanes ? 4 + i : i))}`,
        `${indent}store ${full} ${merged}, ptr ${at}, align 16`];
    }
    const out = [];
    const lanePointer = (i) => {
      const at = value();
      if (typeof word === 'number') out.push(...lane(indent, at, { root, word: word + i }, false));
      else {
        const sum = value();
        out.push(`${indent}${sum} = add i32 ${word}, ${i}`, ...lane(indent, at, { root, word: sum }, false));
      }
      return at;
    };
    let built = 'poison';
    for (let i = 0; i < lanes; i++) {
      const at = lanePointer(i);
      if (store) {
        const part = value();
        out.push(`${indent}${part} = extractelement ${type} ${store[3]}, i32 ${i}`, `${indent}store ${element} ${part}, ptr ${at}, align 4`);
      } else {
        const part = value(), next = i === lanes - 1 ? load[1] : value();
        out.push(`${indent}${part} = load ${element}, ptr ${at}, align 4`, `${indent}${next} = insertelement ${type} ${built}, ${element} ${part}, i32 ${i}`);
        built = next;
      }
    }
    return out;
  };
  let pending = [];
  return lines.flatMap((line) => {
    const indent = /^\s*/.exec(line)[0];
    const phi = PHI.exec(line);
    const flushed = !/^\s*%\S+ = phi /.test(line) && pending.length && line.trim() ? pending.splice(0) : [];
    const emit = (...out) => [...flushed, ...out];
    if (phi && rootOf.has(phi[2])) {
      const [, , name, incoming] = phi;
      const pointer = { root: rootOf.get(name), word: wordName(name) };
      pointers.set(name, pointer);
      pending.push(...lane(indent, name, pointer));
      return [`${indent}${wordName(name)} = phi i32 ${incoming.replace(/\[ (%(?:"[^"]+"|[\w.]+)), /g, (_, arm) => `[ ${wordName(arm)}, `)}`];
    }
    const select = SELECT.exec(line);
    if (select && rootOf.has(select[2])) {
      const [, , name, condition, a, b] = select;
      const pointer = { root: rootOf.get(name), word: wordName(name) };
      pointers.set(name, pointer);
      return emit(`${indent}${wordName(name)} = select i1 ${condition}, i32 ${wordName(a)}, i32 ${wordName(b)}`, ...lane(indent, name, pointer));
    }
    const vector = vectorAccess(line, indent);
    if (vector) return emit(...vector);
    const direct = /^(\s*)(.*(?:load [^,]+|store .+?), ptr )(%(?:"[^"]+"|[\w.]+))(, align .*)$/.exec(line);
    if (direct && (pointers.get(direct[3])?.root === direct[3] || seeded.has(direct[3]))) {
      const start = value();
      const type = /(?:load (?:volatile )?([^,]+)|store (?:volatile )?(<[^>]+>|\S+) )/.exec(direct[2]);
      return emit(...lane(indent, start, pointers.get(direct[3]), SIZES[(type[1] ?? type[2]).trim()] === 16), `${direct[1]}${direct[2]}${start}${direct[4]}`);
    }
    const gep = GEP_LINE.exec(line);
    const from = gep && pointers.get(gep[3]);
    if (!from) return emit(line);
    const [, name, type, , index] = gep;
    const words = type === 'i8' ? 0.25 : SIZES[type] / 4;
    if (/^-?\d+$/.test(index) && typeof from.word === 'number' && Number.isInteger(Number(index) * words)) {
      const pointer = { root: from.root, word: from.word + Number(index) * words };
      pointers.set(name, pointer);
      return emit(...lane(indent, name, pointer), ...named(indent, name, pointer.word));
    }
    const constant = /^-?\d+$/.test(index);
    if (type === 'i8' && constant && Number(index) % 4) return emit(line);
    const scaled = value(), word = value();
    const pointer = { root: from.root, word };
    pointers.set(name, pointer);
    // A byte offset read from data (a closure's relative pointer to one of its fields) is one of whole words.
    const step = type !== 'i8' ? `${indent}${scaled} = mul i32 ${index}, ${words}`
      : constant ? `${indent}${scaled} = add i32 0, ${Number(index) / 4}` : `${indent}${scaled} = lshr i32 ${index}, 2`;
    return emit(step, `${indent}${word} = add i32 ${scaled}, ${from.word}`, ...lane(indent, name, pointer), ...named(indent, name, word));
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
    // A word at a run time index into a vector buffer: as a lane of its vectors, for the same reason.
    const dynamic = /^(\s*)(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?(?:i32|float), ptr addrspace\(1\) (%[\w.]+), i32 (%(?:"[^"]+"|[\w.]+))$/.exec(line);
    const constant = /^(\s*)(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?(?:i32|float), ptr addrspace\(1\) (%[\w.]+), i32 (\d+)$/.exec(line);
    if (constant && vectorBases.has(constant[3])) {
      const [, indent, name, base, word] = constant;
      return [`${indent}${name} = getelementptr inbounds <4 x float>, ptr addrspace(1) ${base}, i32 ${Number(word) >> 2}, i32 ${Number(word) & 3}`];
    }
    if (dynamic && vectorBases.has(dynamic[3])) {
      const [, indent, name, base, index] = dynamic;
      const vector = `%"buffer.lane.${fresh}"`, element = `%"buffer.lane.${fresh++}.element"`;
      return [`${indent}${vector} = lshr i32 ${index}, 2`, `${indent}${element} = and i32 ${index}, 3`, `${indent}${name} = getelementptr inbounds <4 x float>, ptr addrspace(1) ${base}, i32 ${vector}, i32 ${element}`];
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
