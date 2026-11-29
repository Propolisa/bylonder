// 8- and 16-bit integers in the IR as 32-bit ones, as WGSL has no narrower integers: a narrow load reads its 32-bit
// word and shifts its bytes down, and a narrow value is kept zero-extended in 32 bits, so extensions, truncations,
// comparisons and switches on it become 32-bit ones. An instruction of another kind is an error, with its line.
import { suffixed } from './retarget.mjs';

const NAME = '(%[\\w.]+)';
const OPERAND = '(%[\\w.]+|-?\\d+|true|false)';
const MASK = { 8: 0xff, 16: 0xffff };

/** The IR text with its 8- and 16-bit integers as 32-bit ones. */
export function legalizeNarrow(text) {
  const lines = text.split('\n');
  const definitions = new Map();
  for (const line of lines) {
    const match = /^\s*(%[\w.]+) = (.*)$/.exec(line);
    if (match) definitions.set(match[1], match[2]);
  }
  const constant = (value, bits) => (/^-?\d+$/.test(value) ? String(Number(value) & MASK[bits]) : value);
  let count = 0;
  const bytes = new Map();
  return lines.flatMap((line) => {
    if (!/(?<![\w.%"])i(8|16)\b/.test(line) || /^(target|declare|!|attributes|%(?:"[^"]*"|[\w.]+) = type)/.test(line.trim())) return [line];
    if (/getelementptr|@llvm\.(lifetime|memcpy|memset)/.test(line) && !/ = (load|store) /.test(line)) return [line];
    const define = /^(\s*)(%[\w.]+) = (.*)$/.exec(line);
    let match;
    if (define && (match = new RegExp(`^load i(8|16), ptr( addrspace\\(\\d\\))? ${NAME}, align (\\d+)`).exec(define[3]))) {
      const [, indent, name] = define;
      const [, bits, space = '', pointer, align] = match;
      let base = pointer, byte = 0;
      // Words counted from a byte offset (LLVM hoists a field's byte offset out of a loop over an array): the word
      // index moves by the offset's whole words, and the byte is the offset's rest.
      const shifted = new RegExp(`^getelementptr (?:inbounds )?(?:nuw )?i32, ptr${space.replace(/[()]/g, '\\$&')} ${NAME}, i32 ${NAME}$`).exec(definitions.get(pointer) ?? '');
      const from = shifted && new RegExp(`^getelementptr (?:inbounds )?(?:nuw )?i8, ptr${space.replace(/[()]/g, '\\$&')} ${NAME}, i32 (\\d+)$`).exec(definitions.get(shifted[1]) ?? '');
      if (from) {
        const offset = Number(from[2]), index = `%narrow.${count++}`, word = `%narrow.${count++}`;
        return [
          `${indent}${index} = add i32 ${shifted[2]}, ${offset >> 2}`,
          `${indent}${word} = getelementptr inbounds i32, ptr${space} ${from[1]}, i32 ${index}`,
          ...loadWord(indent, name, space, word, bits, offset & 3),
        ];
      }
      // An element of 32-bit words (an index into an i32 or float array) starts a word, whatever alignment LLVM noted.
      const wordElement = new RegExp(`^getelementptr (?:inbounds )?(?:nuw )?(?:i32|float|<\\d+ x (?:i32|float)>), `).test(definitions.get(pointer) ?? '');
      if (Number(align) < 4 && !wordElement) {
        const gep = new RegExp(`^getelementptr (?:inbounds )?(?:nuw )?i8, ptr${space.replace(/[()]/g, '\\$&')} ${NAME}, i32 (\\d+)$`).exec(definitions.get(pointer) ?? '');
        if (!gep) throw Error(`legalize-narrow: no word for ${line.trim()}`);
        const offset = Number(gep[2]);
        byte = offset & 3;
        base = `%narrow.${count++}`;
        const word = `${indent}${base} = getelementptr inbounds i8, ptr${space} ${gep[1]}, i32 ${offset - byte}`;
        return [word, ...loadWord(indent, name, space, base, bits, byte)];
      }
      return loadWord(indent, name, space, base, bits, byte);
    }
    // A vector seen as bytes (SROA's view of a float4 whose word's byte is read): each byte read from its word.
    if (define && (match = /^bitcast <(\d+) x (float|i32)> (%[\w.]+) to <\d+ x i(8|16)>$/.exec(define[3]))) {
      bytes.set(define[2], { count: match[1], type: match[2], vector: match[3], bits: Number(match[4]) });
      return [];
    }
    if (define && (match = /^extractelement <\d+ x i(8|16)> (%[\w.]+), i(?:32|64) (\d+)$/.exec(define[3])) && bytes.has(match[2])) {
      const [, indent, name] = define;
      const { count, type, vector, bits } = bytes.get(match[2]);
      const index = Number(match[3]) * (bits / 8), word = suffixed(name, 'word'), raw = suffixed(name, 'raw'), shifted = suffixed(name, 'shift');
      return [
        `${indent}${raw} = extractelement <${count} x ${type}> ${vector}, i32 ${index >> 2}`,
        `${indent}${word} = ${type === 'float' ? `bitcast float ${raw} to i32` : `add i32 ${raw}, 0`}`,
        `${indent}${shifted} = lshr i32 ${word}, ${(index & 3) * 8}`,
        `${indent}${name} = and i32 ${shifted}, ${MASK[bits]}`,
      ];
    }
    if (define && (match = new RegExp(`^zext (?:nneg )?i(8|16) ${OPERAND} to i32`).exec(define[3])))return [`${define[1]}${define[2]} = add i32 ${constant(match[2], match[1])}, 0`];
    if (define && (match = new RegExp(`^sext (?:nneg )?i(8|16) ${OPERAND} to i32`).exec(define[3]))) {
      const shift = 32 - Number(match[1]);
      return [`${define[1]}${suffixed(define[2], 'up')} = shl i32 ${match[2]}, ${shift}`, `${define[1]}${define[2]} = ashr i32 ${suffixed(define[2], 'up')}, ${shift}`];
    }
    if (define && (match = new RegExp(`^trunc (?:nuw |nsw )*i32 ${OPERAND} to i(8|16)`).exec(define[3]))) return [`${define[1]}${define[2]} = and i32 ${match[1]}, ${MASK[match[2]]}`];
    if (define && (match = new RegExp(`^icmp (?:samesign )?(\\w+) i(8|16) ${OPERAND}, ${OPERAND}`).exec(define[3]))) {
      const [, predicate, bits, a, b] = match;
      if (/^s/.test(predicate)) throw Error(`legalize-narrow: ${line.trim()}`);
      return [`${define[1]}${define[2]} = icmp ${predicate} i32 ${constant(a, bits)}, ${constant(b, bits)}`];
    }
    // To a float, from the zero-extended word.
    if (define && (match = new RegExp(`^uitofp (?:nneg )?i(8|16) ${OPERAND} to (\\w+)`).exec(define[3]))) return [`${define[1]}${define[2]} = uitofp i32 ${constant(match[2], match[1])} to ${match[3]}`];
    if (define && (match = /^fptoui (\w+) (%[\w.]+) to i(8|16)$/.exec(define[3]))) {
      return [`${define[1]}${suffixed(define[2], 'wide')} = fptoui ${match[1]} ${match[2]} to i32`, `${define[1]}${define[2]} = and i32 ${suffixed(define[2], 'wide')}, ${MASK[match[3]]}`];
    }
    // Booleans to and from a narrow integer.
    if (define && (match = new RegExp(`^trunc (?:nuw |nsw )*i(8|16) ${OPERAND} to i1`).exec(define[3]))) return [`${define[1]}${define[2]} = trunc i32 ${constant(match[2], match[1])} to i1`];
    if (define && (match = /^zext i1 (%[\w.]+|true|false) to i(8|16)/.exec(define[3]))) return [`${define[1]}${define[2]} = zext i1 ${match[1]} to i32`];
    // Arithmetic in 32 bits, masked back to the narrow width where it can carry past it.
    if (define && (match = new RegExp(`^(and|or|xor|add|sub|mul|shl|lshr|udiv|urem)(?: (?:nuw|nsw|exact|disjoint))* i(8|16) ${OPERAND}, ${OPERAND}`).exec(define[3]))) {
      const [, op, bits, a, b] = match;
      const wide = `${op} i32 ${constant(a, bits)}, ${constant(b, bits)}`;
      if (['and', 'or', 'xor', 'lshr', 'udiv', 'urem'].includes(op)) return [`${define[1]}${define[2]} = ${wide}`];
      return [`${define[1]}${suffixed(define[2], 'wide')} = ${wide}`, `${define[1]}${define[2]} = and i32 ${suffixed(define[2], 'wide')}, ${MASK[bits]}`];
    }
    if (define && (match = /^phi i(8|16) (.*)$/.exec(define[3]))) {
      const [, bits, incoming] = match;
      return [`${define[1]}${define[2]} = phi i32 ${incoming.replace(/\[ (-?\d+), /g, (pair, value) => `[ ${constant(value, bits)}, `)}`];
    }
    if (define && (match = new RegExp(`^select i1 ${OPERAND}, i(8|16) ${OPERAND}, i(?:8|16) ${OPERAND}`).exec(define[3]))) {
      const [, condition, bits, a, b] = match;
      return [`${define[1]}${define[2]} = select i1 ${condition}, i32 ${constant(a, bits)}, i32 ${constant(b, bits)}`];
    }
    if ((match = new RegExp(`^(\\s*)switch i(8|16) ${OPERAND}, (.*)$`).exec(line))) {
      const [, indent, bits, value, rest] = match;
      return [`${indent}switch i32 ${value}, ${rest}`];
    }
    if ((match = /^(\s*)i(8|16) (-?\d+), label (.*)$/.exec(line))) {
      const [, indent, bits, value, rest] = match;
      return [`${indent}i32 ${constant(value, bits)}, label ${rest}`];
    }
    throw Error(`legalize-narrow: ${line.trim()}`);
  }).join('\n');
}

const loadWord = (indent, name, space, pointer, bits, byte) => {
  const word = suffixed(name, 'word');
  const shifted = byte ? suffixed(name, 'shift') : word;
  return [
    `${indent}${word} = load i32, ptr${space} ${pointer}, align 4`,
    ...(byte ? [`${indent}${shifted} = lshr i32 ${word}, ${byte * 8}`] : []),
    `${indent}${name} = and i32 ${shifted}, ${MASK[bits]}`,
  ];
};
