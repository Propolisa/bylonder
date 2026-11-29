// 64-bit integers in the IR as pairs of 32-bit ones, as a GPU backend legalizes types: WGSL has none. What LLVM leaves
// of Cycles' code in 64 bits is copies (8-byte loads it splits again with shifts and truncations), mask tests and
// vector indices. A 64-bit value %v becomes %v (its low word) and %v.hi; an instruction of another kind is an error,
// with its line, so the tool learns it rather than passing it on.
const NAME = '(%[\\w.]+)';
const DEFINE = new RegExp(`^(\\s*)${NAME} = (.*)$`);
const word = (constant, high) => String(Number((BigInt.asUintN(64, BigInt(constant)) >> (high ? 32n : 0n)) & 0xffffffffn) | 0);

// A value's name with a suffix, quoted where the name is a number (%12 becomes %"12.hi").
const suffixed = (name, suffix) => (/^%\d+$/.test(name) ? `%"${name.slice(1)}.${suffix}"` : /^%"/.test(name) ? `${name.slice(0, -1)}.${suffix}"` : `${name}.${suffix}`);

/** The IR text with its 64-bit integer instructions as 32-bit pairs. */
export function legalizeI64(text) {
  const wide = new Set();
  const part = (operand, high) => (/^-?\d+$/.test(operand) ? word(operand, high) : high ? suffixed(operand, 'hi') : operand);
  return text.split('\n').flatMap((line) => {
    if (!/(?<![\w.%])i64\b/.test(line) || /^(target|declare|!|attributes)/.test(line.trim())) return [line];
    if (/(?:extract|insert)element /.test(line)) return [line.replace(new RegExp(`, i64 ${NAME}`), (match, name) => (wide.has(name) ? `, i32 ${name}` : match))];
    if (/@llvm\.lifetime\./.test(line)) return [line];
    // A copy or fill of a constant size, sized in 32 bits.
    const sized = /^(\s*call void @llvm\.mem(?:cpy|move|set)\.[\w.]+?)\.i64\((.*), i64 (\d+), (i1 \w+\)(?:.*))$/.exec(line);
    if (sized) return [`${sized[1]}.i32(${sized[2]}, i32 ${sized[3]}, ${sized[4]}`];
    const store = /^(\s*)store i64 (-?\d+|%[\w.]+), ptr( addrspace\(\d\))? (%[\w.]+), align (\d+)(.*)$/.exec(line);
    if (store) {
      const [, indent, value, space = '', pointer, align] = store;
      const high = suffixed(pointer, `i64.${wide.size}`);
      wide.add(high);
      return [
        `${indent}store i32 ${part(value, false)}, ptr${space} ${pointer}, align ${Math.min(Number(align), 4)}`,
        `${indent}${high} = getelementptr inbounds i8, ptr${space} ${pointer}, i32 4`,
        `${indent}store i32 ${part(value, true)}, ptr${space} ${high}, align 4`,
      ];
    }
    const define = DEFINE.exec(line);
    if (!define) throw Error(`legalize-i64: ${line.trim()}`);
    const [, indent, name, rest] = define;
    const emit = (low, high) => {
      wide.add(name);
      return [`${indent}${name} = ${low}`, ...(high ? [`${indent}${suffixed(name, 'hi')} = ${high}`] : [])];
    };
    let match;
    if ((match = /^load i64, ptr( addrspace\(\d\))? (%[\w.]+), align (\d+)(.*)$/.exec(rest))) {
      const [, space = '', pointer, align] = match;
      wide.add(name);
      return [
        `${indent}${name} = load i32, ptr${space} ${pointer}, align ${Math.min(Number(align), 4)}`,
        `${indent}${suffixed(name, 'hiptr')} = getelementptr inbounds i8, ptr${space} ${pointer}, i32 4`,
        `${indent}${suffixed(name, 'hi')} = load i32, ptr${space} ${suffixed(name, 'hiptr')}, align 4`,
      ];
    }
    if ((match = /^trunc (?:nuw |nsw )*i64 (%[\w.]+|-?\d+) to i(\d+)/.exec(rest))) {
      const [, value, bits] = match;
      return [`${indent}${name} = ${bits === '32' ? `add i32 ${part(value, false)}, 0` : `trunc i32 ${part(value, false)} to i${bits}`}`];
    }
    if ((match = /^lshr (?:exact )?i64 (%[\w.]+), (\d+)/.exec(rest))) {
      const [, value, amount] = match;
      const n = Number(amount);
      if (n >= 32) return emit(`lshr i32 ${part(value, true)}, ${n - 32}`, 'add i32 0, 0');
      if (n === 0) return emit(`add i32 ${value}, 0`, `add i32 ${part(value, true)}, 0`);
      return [
        `${indent}${suffixed(name, 'a')} = lshr i32 ${value}, ${n}`,
        `${indent}${suffixed(name, 'b')} = shl i32 ${part(value, true)}, ${32 - n}`,
        ...emit(`or i32 ${suffixed(name, 'a')}, ${suffixed(name, 'b')}`, `lshr i32 ${part(value, true)}, ${n}`),
      ];
    }
    if ((match = /^(and|or|xor) i64 (%[\w.]+|-?\d+), (%[\w.]+|-?\d+)/.exec(rest))) {
      const [, op, a, b] = match;
      return emit(`${op} i32 ${part(a, false)}, ${part(b, false)}`, `${op} i32 ${part(a, true)}, ${part(b, true)}`);
    }
    if ((match = /^icmp (eq|ne) i64 (%[\w.]+|-?\d+), (%[\w.]+|-?\d+)/.exec(rest))) {
      const [, op, a, b] = match;
      return [
        `${indent}${suffixed(name, 'lo')} = icmp ${op} i32 ${part(a, false)}, ${part(b, false)}`,
        `${indent}${suffixed(name, 'hi')} = icmp ${op} i32 ${part(a, true)}, ${part(b, true)}`,
        `${indent}${name} = ${op === 'eq' ? 'and' : 'or'} i1 ${suffixed(name, 'lo')}, ${suffixed(name, 'hi')}`,
      ];
    }
    if ((match = /^select i1 (%[\w.]+|true|false), i64 (%[\w.]+|-?\d+), i64 (%[\w.]+|-?\d+)/.exec(rest))) {
      const [, condition, a, b] = match;
      return emit(`select i1 ${condition}, i32 ${part(a, false)}, i32 ${part(b, false)}`,
        `select i1 ${condition}, i32 ${part(a, true)}, i32 ${part(b, true)}`);
    }
    // A phi: one for each word, side by side among the block's phis.
    if ((match = /^phi i64 (.*)$/.exec(rest))) {
      const incoming = [...match[1].matchAll(/\[ (%[\w.]+|-?\d+|undef|poison), (%[\w.]+) \]/g)];
      const words = (high) => incoming.map(([, value, block]) => `[ ${/^(undef|poison)$/.test(value) ? value : part(value, high)}, ${block} ]`).join(', ');
      return emit(`phi i32 ${words(false)}`, `phi i32 ${words(true)}`);
    }
    throw Error(`legalize-i64: ${line.trim()}`);
  }).join('\n');
}
