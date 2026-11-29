// Which of a kernel's functions are inlined, as CUDA keeps Cycles' large functions as calls: one that returns a
// pointer, or takes one other than a whole buffer or a whole local (whole-locals.mjs), always is, as WebGPU cannot pass
// it; one that would be copied into many places never is, so the kernel holds a closure's evaluation or a noise once
// rather than at each place it would reach through inlining. Run once the context's methods take the buffers in its
// place (context.mjs).

import { splitList, wholeLocalParameters } from './whole-locals.mjs';

const FUNCTION = /^(define (internal )?([^@\n]*)@("[^"]+"|[\w.$]+)\((.*)\)([^{\n]*))\{\n([\s\S]*?\n)\}$/gm;

/** The IR text with an inlining attribute on each internal function: one that can be passed its arguments stays a
 * function when its lines times the copies inlining would make of it pass `copies`, unless it is small (under
 * `smallest` lines). */
export function chooseInlining(text, { copies = 2000, smallest = 60, inlined = new Set(), locals = true } = {}) {
  const { whole } = wholeLocalParameters(text);
  const passable = (name, params) => splitList(params).every((param, index) => !/^ptr\b/.test(param) || /^ptr addrspace\(1\)/.test(param) || (locals && whole.get(name)?.has(index)));
  const functions = new Map();
  for (const [, , internal, result, name, params, , body] of text.matchAll(FUNCTION)) {
    const calls = new Map();
    for (const [, callee] of body.matchAll(/ @("[^"]+"|[\w.$]+)\(/g)) calls.set(callee, (calls.get(callee) ?? 0) + 1);
    functions.set(name, { internal: !!internal, lines: body.split('\n').length, calls, values: !/\bptr\b/.test(result) && passable(name, params) });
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
    const [best] = [...functions].filter(([name, fn]) => fn.internal && fn.values && !inlined.has(name) && !kept.has(name) && fn.lines >= smallest && (count.get(name) ?? 0) > 1)
      .map(([name, fn]) => [name, fn.lines * count.get(name)]).filter(([, cost]) => cost >= copies).sort((a, b) => b[1] - a[1]);
    if (best) {
      kept.add(best[0]);
      changed = true;
    }
  }
  return text.replace(FUNCTION, (whole, header, internal, result, name) => {
    if (!internal) return whole;
    const attribute = !functions.get(name).values || inlined.has(name) ? 'alwaysinline' : kept.has(name) ? 'noinline' : null;
    return attribute ? whole.replace(/\s*\{\n/, ` ${attribute} {\n`) : whole;
  });
}
