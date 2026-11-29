// A kernel's arguments as WebGPU binds them: its five buffers (kernel.cpp's WEBGPU_KERNEL_GLOBALS) in the global
// address space, where the address space inference starts, and each of Cycles' own pointer arguments as a word offset
// into the heap, or into the atomics buffer for what kernels count or accumulate atomically (WebGPU binds a buffer
// once per kernel, and Tint makes every access to a buffer atomic once one is). A struct passed by value (byval) stays
// a buffer of its own. Each pointer's flat uses take a cast of it made at the entry, as Cycles' code is written for
// flat pointers (CUDA's). Offset 0 is null (the device never hands out the first block): the GEP is not inbounds, so
// LLVM keeps Cycles' null tests of the argument, which nullTests in retarget.mjs then reads as tests of the offset.

const GLOBALS = 5;
const HEAP = 1, ATOMICS = 3;
/** Cycles' kernel arguments that point into the atomics buffer: the render buffers and the counters. */
export const ATOMIC_ARGUMENTS = new Set(['render_buffer', 'num_indices', 'num_active_pixels', 'num_possible_splits', 'key_counter', 'key_prefix_sum', 'key_offsets', 'counter', 'prefix_sum']);

const KERNEL = /^(define [^@]*@(kernel_gpu_\w+)\()(.*)(\)[^()\n]*\{\n)([\s\S]*?\n)\}$/gm;

/** What a kernel's own argument is: an offset into the heap or the atomics buffer, a scalar or a struct. */
const kindOf = (param, name) => (!/^ptr\b/.test(param) ? 'pod' : /\bbyval\(/.test(param) ? 'struct' : ATOMIC_ARGUMENTS.has(name) ? 'atomics' : 'heap');

/** The IR text with each kernel's arguments as WebGPU binds them; `kinds` gets each kernel's own arguments, in order,
 * by name and kind. */
export function heapArguments(text, kinds = new Map()) {
  return text.replace(KERNEL, (whole, head, kernel, params, tail, body) => {
    const list = params.split(', ');
    const names = list.map((param) => /%("[^"]+"|[\w.]+)$/.exec(param)[1].replace(/"/g, ''));
    kinds.set(kernel, list.slice(GLOBALS).map((param, i) => ({ name: names[GLOBALS + i], kind: kindOf(param, names[GLOBALS + i]) })));
    const entry = [], pointers = [];
    const flat = (name) => `%"${name}.flat"`;
    const bound = list.map((param, i) => {
      const name = names[i];
      const kind = i < GLOBALS ? 'global' : kindOf(param, name);
      if (kind === 'pod') return param;
      pointers.push(name);
      if (kind === 'global' || kind === 'struct') {
        entry.push(`  ${flat(name)} = addrspacecast ptr addrspace(1) %${name} to ptr`);
        return param.replace(/^ptr /, 'ptr addrspace(1) ').replace(/byval\([^)]*\) /, '');
      }
      const offset = `%"${name}.offset"`, at = `%"${name}.at"`;
      entry.push(`  ${at} = getelementptr i32, ptr addrspace(1) %${names[kind === 'atomics' ? ATOMICS : HEAP]}, i32 ${offset}`);
      entry.push(`  ${flat(name)} = addrspacecast ptr addrspace(1) ${at} to ptr`);
      return `i32 noundef ${offset}`;
    });
    const uses = new RegExp(`%(${pointers.map((name) => name.replace(/[.$]/g, '\\$&')).join('|')})(?![\\w.])`, 'g');
    // After the entry block's label, where value names are kept.
    const [label = ''] = /^[\w.$]+:[^\n]*\n/.exec(body) ?? [];
    const rest = body.slice(label.length).replace(uses, (match, name) => flat(name));
    return `${head}${bound.join(', ')}${tail}${label}${entry.join('\n')}\n${rest}}`;
  });
}
