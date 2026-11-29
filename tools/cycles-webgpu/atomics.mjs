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

// After address spaces are known, atomic instructions as the OpenCL built-ins clspv takes (it takes no atomicrmw or
// cmpxchg instruction), mangled as clang mangles them for a volatile pointer in the instruction's address space.
const BUILTIN = { add: 'atomic_add', sub: 'atomic_sub', or: 'atomic_or', and: 'atomic_and', xor: 'atomic_xor', xchg: 'atomic_xchg', max: 'atomic_max', min: 'atomic_min', umax: 'atomic_max', umin: 'atomic_min' };
const mangled = (name, space, args) => `_Z${name.length}${name}PU3AS${space}V${args}`;
const quoted = (name, suffix) => (/^%\d+$/.test(name) ? `%"${name.slice(1)}.${suffix}"` : `${name}.${suffix}`);

/** The IR text (spir) with its atomic instructions as calls of OpenCL's atomic built-ins. */
export function atomicsToBuiltins(text) {
  const declared = new Map();
  const declare = (symbol, params) => (declared.set(symbol, `declare spir_func i32 @${symbol}(${params})`), symbol);
  const converted = text
    .replace(/^(\s*)(%[\w.]+) = atomicrmw (?:volatile )?(\w+) ptr addrspace\((\d)\) (%[\w.]+), i32 (%[\w.]+|-?\d+) \w+(?:, align \d+)?[^\n]*$/gm,
      (line, indent, result, op, space, pointer, value) => {
        const signed = !op.startsWith('u') && op !== 'xchg' ? 'i' : 'j';
        const symbol = declare(mangled(BUILTIN[op], space, `${signed}${signed}`), `ptr addrspace(${space}), i32`);
        return `${indent}${result} = call spir_func i32 @${symbol}(ptr addrspace(${space}) ${pointer}, i32 ${value})`;
      })
    .replace(/^(\s*)(%[\w.]+) = cmpxchg (?:weak )?(?:volatile )?ptr addrspace\((\d)\) (%[\w.]+), i32 (%[\w.]+|-?\d+), i32 (%[\w.]+|-?\d+) \w+ \w+(?:, align \d+)?[^\n]*$/gm,
      (line, indent, result, space, pointer, expected, desired) => {
        const symbol = declare(mangled('atomic_cmpxchg', space, 'jjj'), `ptr addrspace(${space}), i32, i32`);
        const old = quoted(result, 'old'), ok = quoted(result, 'ok'), pair = quoted(result, 'pair');
        return [
          `${indent}${old} = call spir_func i32 @${symbol}(ptr addrspace(${space}) ${pointer}, i32 ${expected}, i32 ${desired})`,
          `${indent}${ok} = icmp eq i32 ${old}, ${expected}`,
          `${indent}${pair} = insertvalue { i32, i1 } poison, i32 ${old}, 0`,
          `${indent}${result} = insertvalue { i32, i1 } ${pair}, i1 ${ok}, 1`,
        ].join('\n');
      })
    .replace(/load atomic (i32), (ptr addrspace\(\d\) %[\w.]+) \w+, align (\d+)/g, 'load volatile $1, $2, align $3');
  return declared.size ? `${converted}\n${[...declared.values()].join('\n')}\n` : converted;
}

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
