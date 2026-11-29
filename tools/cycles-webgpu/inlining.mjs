// Which of a kernel's functions are inlined, as CUDA keeps Cycles' large functions as calls: one that takes or returns
// a pointer always is, as WebGPU cannot pass a pointer to a local or into the context (clspv turns a pointer into a
// bound buffer into an offset, but the context's pointers are only known once inlined); one of values only that would
// be copied into many places never is, so the kernel holds a noise or hash function once rather than at each place it
// would reach through inlining. Run once the unused `this` and KernelGlobals are gone (sroa, ipsccp, deadargelim),
// which leaves Cycles' leaf functions taking values only.

const FUNCTION = /^(define (internal )?([^@\n]*)@("[^"]+"|[\w.$]+)\((.*)\)([^{\n]*))\{\n([\s\S]*?\n)\}$/gm;

/** The IR text with an inlining attribute on each internal function: one of values only stays a function when its
 * lines times the copies inlining would make of it pass `copies`, unless it is small (under `smallest` lines). */
export function chooseInlining(text, { copies = 2000, smallest = 60 } = {}) {
  const functions = new Map();
  for (const [, , internal, result, name, params, , body] of text.matchAll(FUNCTION)) {
    const calls = new Map();
    for (const [, callee] of body.matchAll(/ @("[^"]+"|[\w.$]+)\(/g)) calls.set(callee, (calls.get(callee) ?? 0) + 1);
    functions.set(name, { internal: !!internal, lines: body.split('\n').length, calls, values: !/\bptr\b/.test(result + params) });
  }
  const kept = new Set();
  // The copies of each function, from the kernels down: a kept function is one body, whatever calls it.
  const copiesOf = () => {
    const count = new Map();
    const visit = (name, times, path) => {
      const fn = functions.get(name);
      if (!fn || path.has(name)) return;
      count.set(name, (count.get(name) ?? 0) + times);
      path.add(name);
      for (const [callee, n] of fn.calls) visit(callee, kept.has(callee) ? 0 : times * n, path);
      path.delete(name);
    };
    for (const [name, fn] of functions) if (!fn.internal) visit(name, 1, new Set());
    for (const name of kept) visit(name, 1, new Set());
    return count;
  };
  // Largest savings first, each choice shrinking the copies of what it calls.
  for (let changed = true; changed;) {
    changed = false;
    const count = copiesOf();
    const [best] = [...functions].filter(([name, fn]) => fn.internal && fn.values && !kept.has(name) && fn.lines >= smallest && (count.get(name) ?? 0) > 1)
      .map(([name, fn]) => [name, fn.lines * count.get(name)]).filter(([, cost]) => cost >= copies).sort((a, b) => b[1] - a[1]);
    if (best) {
      kept.add(best[0]);
      changed = true;
    }
  }
  return text.replace(FUNCTION, (whole, header, internal, result, name) => {
    if (!internal) return whole;
    const attribute = !functions.get(name).values ? 'alwaysinline' : kept.has(name) ? 'noinline' : null;
    return attribute ? whole.replace(/\s*\{\n/, ` ${attribute} {\n`) : whole;
  });
}
