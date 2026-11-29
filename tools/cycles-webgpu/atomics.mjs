// 32-bit atomics as LLVM's atomic instructions: the front end (nvptx in plain C++) has no lock-free atomics and calls
// the __atomic library functions, which this turns back into atomicrmw, cmpxchg and atomic loads, before address
// spaces are inferred (relaxed order: Cycles' GPU atomics are relaxed). Typed (i8*) or opaque (ptr) pointers.
const NAME = '(%[\\w.]+)';
const POINTER = `(i8\\*|ptr) noundef (?:nonnull )?${NAME}`;
const VALUE = '(?:i32 noundef )?(%[\\w.]+|-?\\d+)';
const CALL = (name, args, type = 'i32') => new RegExp(`${NAME} = (?:tail )?call noundef (?:zeroext )?${type} @__atomic_${name}\\(${args}\\)[^\\n]*`, 'g');
const RMW = CALL('fetch_(add|sub|or|and|xor)_4', `${POINTER}, ${VALUE}, i32 noundef \\d+`);
const LOAD = CALL('load_4', `${POINTER}, i32 noundef \\d+`);
const CMPXCHG = CALL('compare_exchange_4', `${POINTER}, ${POINTER}, ${VALUE}, i32 noundef \\d+, i32 noundef \\d+`, 'i1');

/** The IR text with the __atomic library calls replaced by atomic instructions. */
export function lowerAtomics(text) {
  let count = 0;
  // Each call's pointers as i32 pointers: lines to cast them first, and their names.
  const words = (...pointers) => {
    const id = `%atomic.${count++}`;
    const casts = pointers.map(([type, name], i) => (type === 'ptr' ? '' : `${id}.${i} = bitcast i8* ${name} to i32*\n  `));
    const names = pointers.map(([type, name], i) => (type === 'ptr' ? `ptr ${name}` : `i32* ${id}.${i}`));
    return { id, casts: casts.join(''), names };
  };
  return text
    .replace(RMW, (call, result, op, type, pointer, value) => {
      const { casts, names: [word] } = words([type, pointer]);
      return `${casts}${result} = atomicrmw ${op} ${word}, i32 ${value} monotonic, align 4`;
    })
    .replace(LOAD, (call, result, type, pointer) => {
      const { casts, names: [word] } = words([type, pointer]);
      return `${casts}${result} = load atomic i32, ${word} monotonic, align 4`;
    })
    .replace(CMPXCHG, (call, result, type, pointer, expectedType, expected, desired) => {
      const { id, casts, names: [word, slot] } = words([type, pointer], [expectedType, expected]);
      return [
        `${casts}${id}.old = load i32, ${slot}, align 4`,
        `  ${id}.pair = cmpxchg ${word}, i32 ${id}.old, i32 ${desired} monotonic monotonic, align 4`,
        `  ${id}.seen = extractvalue { i32, i1 } ${id}.pair, 0`,
        `  store i32 ${id}.seen, ${slot}, align 4`,
        `  ${result} = extractvalue { i32, i1 } ${id}.pair, 1`,
      ].join('\n');
    });
}
