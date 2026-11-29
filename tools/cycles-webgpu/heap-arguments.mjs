// A kernel's arguments as WebGPU binds them: its five buffers (kernel.cpp's WEBGPU_KERNEL_GLOBALS) in the global
// address space, where the address space inference starts, and each of Cycles' own pointer arguments as a word offset
// into the heap, or into the atomics buffer for what kernels count or accumulate atomically (WebGPU binds a buffer
// once per kernel, and Tint makes every access to a buffer atomic once one is). A struct passed by value (byval) stays
// a buffer of its own. Each pointer's flat uses take a cast of it made at the entry, as Cycles' code is written for
// flat pointers (CUDA's).

const GLOBALS = 5;
const HEAP = 1, ATOMICS = 3;
/** Cycles' kernel arguments that point into the atomics buffer: the render buffers and the counters. */
export const ATOMIC_ARGUMENTS = new Set(['render_buffer', 'num_indices', 'num_active_pixels', 'num_possible_splits', 'key_counter', 'key_prefix_sum', 'key_offsets', 'counter', 'prefix_sum']);

const KERNEL = /^(define [^@]*@kernel_gpu_\w+\()(.*)(\)[^()\n]*\{\n)([\s\S]*?\n)\}$/gm;

/** The IR text with each kernel's arguments as WebGPU binds them. */
export function heapArguments(text) {
  return text.replace(KERNEL, (whole, head, params, tail, body) => {
    const list = params.split(', ');
    const names = list.map((param) => /%("[^"]+"|[\w.]+)$/.exec(param)[1]);
    const entry = [], pointers = [];
    const flat = (name) => `%"${name.replace(/"/g, '')}.flat"`;
    const bound = list.map((param, i) => {
      if (!/^ptr\b/.test(param)) return param;
      const name = names[i];
      pointers.push(name);
      if (i < GLOBALS || /\bbyval\(/.test(param)) {
        entry.push(`  ${flat(name)} = addrspacecast ptr addrspace(1) %${name} to ptr`);
        return param.replace(/^ptr /, 'ptr addrspace(1) ').replace(/byval\([^)]*\) /, '');
      }
      const offset = `%"${name}.offset"`, at = `%"${name}.at"`;
      const base = names[ATOMIC_ARGUMENTS.has(name) ? ATOMICS : HEAP];
      entry.push(`  ${at} = getelementptr inbounds i32, ptr addrspace(1) %${base}, i32 ${offset}`, `  ${flat(name)} = addrspacecast ptr addrspace(1) ${at} to ptr`);
      return `i32 noundef ${offset}`;
    });
    const uses = new RegExp(`%(${pointers.map((name) => name.replace(/[.$"]/g, '\\$&')).join('|')})(?![\\w.])`, 'g');
    return `${head}${bound.join(', ')}${tail}${entry.join('\n')}\n${body.replace(uses, (match, name) => flat(name))}}`;
  });
}
