// The context's methods taking the kernel's buffers rather than the context: the context is a struct of pointers that
// clspv can only resolve once inlined into the kernel, while each buffer passed alone is a binding it can follow into a
// function. Each method fills a context of its own from the buffers, as the kernel does (kernel_params_fill), which SROA
// then reduces to the pointers it reads; deadargelim drops the unused `this`.

import { entry } from './whole-locals.mjs';

const FUNCTION = /^define [^@\n]*@("[^"]+"|[\w.$]+)\((.*)\)[^{\n]*\{\n([\s\S]*?\n)\}$/gm;
const FILL = /^_Z18kernel_params_fill/;
const METHOD = /^_ZN19WebGPUKernelContext/;

/** The end of the argument list opening at `open` (the index of its parenthesis). */
function closing(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i;
  }
  throw new Error('unbalanced call');
}

const splitArguments = (list) => {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < list.length; i++) {
    if ('([<{'.includes(list[i])) depth++;
    else if (')]>}'.includes(list[i])) depth--;
    else if (list[i] === ',' && depth === 0) parts.push(list.slice(start, i).trim()), start = i + 1;
  }
  return [...parts, list.slice(start).trim()].filter(Boolean);
};
const valueOf = (argument) => argument.split(' ').at(-1);

/** The IR text with each method that reads the context taking the kernel's buffers in its place. */
export function contextParameters(text) {
  const fill = [...text.matchAll(FUNCTION)].find(([, name]) => FILL.test(name));
  if (!fill) return text;
  const [, fillName, fillParams] = fill;
  const contextSize = /dereferenceable\((\d+)\)/.exec(splitArguments(fillParams)[0])[1];
  const buffers = splitArguments(fillParams).length - 1;
  const parameters = Array.from({ length: buffers }, (_, i) => `%"ctx.${i}"`);
  const takesContext = (params) => (splitArguments(params)[0] ?? '').includes(`dereferenceable(${contextSize})`);
  const methods = new Set([...text.matchAll(FUNCTION)].filter(([, name, params]) => METHOD.test(name) && takesContext(params)).map(([, name]) => name));
  if (!methods.size) return text;

  const passBuffers = (body, values) => {
    let result = '', at = 0;
    for (const match of body.matchAll(/ @("[^"]+"|[\w.$]+)\(/g)) {
      if (!methods.has(match[1])) continue;
      const end = closing(body, match.index + match[0].length - 1);
      result += body.slice(at, end) + values.map((v) => `, ptr addrspace(1) ${v}`).join('');
      at = end;
    }
    return result + body.slice(at);
  };

  return text.replace(FUNCTION, (whole, name, params, body) => {
    if (methods.has(name)) {
      const own = parameters.map((p, i) => `  %"ctx.flat.${i}" = addrspacecast ptr addrspace(1) ${p} to ptr`);
      const filled = `  call void @${fillName}(ptr %"ctx.this", ${parameters.map((_, i) => `ptr %"ctx.flat.${i}"`).join(', ')})`;
      const header = whole.slice(0, whole.indexOf('{\n') + 2).replace(`(${params})`, `(${params}, ${parameters.map((p) => `ptr addrspace(1) ${p}`).join(', ')})`);
      const local = body.replace(/%0(?![\w.])/g, '%"ctx.this"');
      return `${header}${entry(passBuffers(local, parameters), `  %"ctx.this" = alloca [${contextSize} x i8], align 4\n`, `${own.join('\n')}\n${filled}\n`)}}`;
    }
    if (![...body.matchAll(/ @("[^"]+"|[\w.$]+)\(/g)].some(([, callee]) => methods.has(callee))) return whole;
    const call = new RegExp(` @${fillName.replace(/[$.]/g, '\\$&')}\\(`).exec(body);
    if (!call) throw new Error(`${name} calls the context's methods without filling a context`);
    const start = call.index + call[0].length;
    const values = splitArguments(body.slice(start, closing(body, start - 1))).slice(1).map(valueOf);
    const casts = values.map((v, i) => `  %"ctx.arg.${i}" = addrspacecast ptr ${v} to ptr addrspace(1)`);
    const lineEnd = body.indexOf('\n', start) + 1;
    const cast = body.slice(0, lineEnd) + casts.join('\n') + '\n' + body.slice(lineEnd);
    const header = whole.slice(0, whole.indexOf('{\n') + 2);
    return header + passBuffers(cast, values.map((_, i) => `%"ctx.arg.${i}"`)) + '}';
  });
}
