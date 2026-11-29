// Pointer parameters that always point at the start of a whole local, which clspv keeps as a function's parameter
// (any other pointer to a local makes it inline the function): what a function of Cycles' takes as `ShaderData *sd`,
// the SVM stack, or a result it writes. Such a local is a word local (wordLocals) of N four-lane vectors, in the
// caller and the callee alike.

import { structTypes, typeLayout } from './word-geps.mjs';

export const FUNCTION = /^define (internal )?[^@\n]*@("[^"]+"|[\w.$]+)\((.*)\)[^{\n]*\{\n([\s\S]*?\n)\}$/gm;
const WORD = '(?:float|i32|<\\d+ x (?:float|i32)>)';
// The locals wordLocals turns into vectors: structs, arrays of words, and words.
export const WORD_LOCAL = new RegExp(`^(\\s*(%[\\w.]+) = alloca )(%"[^"]+"|%[\\w.]+|\\[\\d+ x ${WORD}\\]|${WORD})(, align )(\\d+)$`, 'gm');

/** The parts of an argument or parameter list, split at its top-level commas. */
export function splitList(list) {
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < list.length; i++) {
    if ('([<{'.includes(list[i])) depth++;
    else if (')]>}'.includes(list[i])) depth--;
    else if (list[i] === ',' && depth === 0) parts.push(list.slice(start, i).trim()), start = i + 1;
  }
  return [...parts, list.slice(start).trim()].filter(Boolean);
}

/** A function body with `allocas` first and `code` after its own leading allocas: the inliner moves only a body's
 * leading allocas to its caller's entry, and keeps any other where it is, between a stack save and restore. */
export function entry(body, allocas, code) {
  const leading = /^(?:\s*%[\w."]+ = alloca [^\n]*\n)*/.exec(body)[0];
  return allocas + leading + code + body.slice(leading.length);
}

// String.replace without its `$` patterns, which LLVM's names can hold.
const replaceOnce = (text, from, to) => text.replace(from, () => to);
const isLocalPointer =(param) => /^ptr\b(?! addrspace)/.test(param) && !/\bbyval\b|\bsret\b/.test(param);
const valueOf = (part) => part.split(' ').at(-1);

/** The body with each call's arguments to a function of `names` replaced by `change(callee, arguments)`. */
function rewriteCalls(body, names, change) {
  let result = '', at = 0;
  for (const match of body.matchAll(/ @("[^"]+"|[\w.$]+)\(/g)) {
    if (!names.has(match[1])) continue;
    const start = match.index + match[0].length;
    let depth = 1, end = start;
    while (depth) depth += { '(': 1, ')': -1 }[body[end++]] ?? 0;
    result += body.slice(at, start) + change(match[1], splitList(body.slice(start, end - 1))).join(', ');
    at = end - 1;
  }
  return result + body.slice(at);
}

/** Each function's whole-local parameters: function name to (parameter index to the local's vector count). A null
 * argument counts as any local, as wholeLocalArguments gives it one. */
export function wholeLocalParameters(text) {
  const structs = structTypes(text);
  const functions = new Map();
  for (const [, , name, params, body] of text.matchAll(FUNCTION)) {
    const locals = new Map();
    for (const [, , local, type] of body.matchAll(WORD_LOCAL)) {
      const { size } = typeLayout(type, structs);
      if (size % 4 === 0) locals.set(local, Math.ceil(size / 16));
    }
    // A pointer at offset zero from another (a struct's first field) is that pointer.
    const same = new Map([...body.matchAll(/^\s*(%[\w.]+) = getelementptr (?:inbounds )?(?:nuw )?[^,]+, ptr (%[\w.]+)(?:, i(?:32|64) 0)+$/gm)].map(([, alias, base]) => [alias, base]));
    const resolve = (value) => (same.has(value) ? resolve(same.get(value)) : value);
    functions.set(name, { params: splitList(params), names: splitList(params).map(valueOf), locals, body, resolve });
  }
  const names = new Set(functions.keys());
  const sites = new Map();
  for (const [caller, { body, resolve }] of functions) {
    rewriteCalls(body, names, (callee, args) => {
      args.forEach((argument, index) => {
        const key = `${callee}#${index}`;
        sites.set(key, [...(sites.get(key) ?? []), { caller, value: resolve(valueOf(argument)) }]);
      });
      return args;
    });
  }
  const whole = new Map();
  const countOf = ({ caller, value }) => functions.get(caller).locals.get(value)
    ?? whole.get(caller)?.get(functions.get(caller).names.indexOf(value));
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, { params }] of functions) {
      params.forEach((param, index) => {
        if (!isLocalPointer(param) || whole.get(name)?.has(index)) return;
        const counts = (sites.get(`${name}#${index}`) ?? []).filter(({ value }) => value !== 'null').map(countOf);
        if (!counts.length || counts.some((n) => n === undefined || n !== counts[0])) return;
        whole.set(name, (whole.get(name) ?? new Map()).set(index, counts[0]));
        changed = true;
      });
    }
  }
  return { whole, functions };
}

/** The IR text with arguments made whole locals where they can be: a struct passed by value is copied by the callee
 * rather than at the call, and a null passed for a whole-local parameter (a result not wanted) is a local of its own. */
export function wholeLocalArguments(text) {
  const internal = new Set([...text.matchAll(FUNCTION)].filter(([, isInternal]) => isInternal).map(([, , name]) => name));
  // Only structs of words, as a local of the others would be written a byte at a time.
  const structs = structTypes(text);
  const ofWords = (type) => !/\bi(8|16)\b/.test(type) && [...type.matchAll(/%"[^"]+"|%[\w.]+/g)].every(([inner]) => ofWords(structs.get(inner) ?? ''));
  const copiedType = (param) => {
    const type = /\bbyval\(([^)]*)\)/.exec(param)?.[1];
    return type && ofWords(type) ? type : null;
  };
  const plainArgument = (argument) => (copiedType(argument) ? argument.replace(/\s*\bbyval\([^)]*\)/, '') : argument);
  let copied = text.replace(FUNCTION, (definition, isInternal, name, params, body) => {
    if (!isInternal || !/\bbyval\(/.test(params)) return definition;
    let allocas = '', copies = '', local = body;
    const plain = splitList(params).map((param) => {
      const type = copiedType(param);
      if (!type) return param;
      const value = valueOf(param), copy = `%byval.${value.slice(1)}`, loaded = `%byval.${value.slice(1)}.value`;
      allocas += `  ${copy} = alloca ${type}, align 16\n`;
      copies += `  ${loaded} = load ${type}, ptr ${value}, align 4\n  store ${type} ${loaded}, ptr ${copy}, align 16\n`;
      local = local.replace(new RegExp(`${value.replace(/[.$]/g, '\\$&')}(?![\\w.])`, 'g'), () => copy);
      return param.replace(/\s*\bbyval\([^)]*\)/, '');
    });
    return replaceOnce(replaceOnce(definition, `(${params})`, `(${plain.join(', ')})`), `{\n${body}`, `{\n${entry(local, allocas, copies)}`);
  });
  copied = copied.replace(FUNCTION, (definition, isInternal, name, params, body) => replaceOnce(definition, body, rewriteCalls(body, internal, (callee, args) => args.map(plainArgument))));
  const { whole } = wholeLocalParameters(copied);
  let fresh = 0;
  return copied.replace(FUNCTION, (definition, isInternal, name, params, body) => {
    let locals = '';
    const changed = rewriteCalls(body, new Set(whole.keys()), (callee, args) => args.map((argument, index) => {
      const count = whole.get(callee).get(index);
      if (count === undefined || valueOf(argument) !== 'null') return argument;
      const local = `%unwanted.${fresh++}`;
      locals += `  ${local} = alloca [${count} x <4 x float>], align 16\n`;
      return argument.replace(/null$/, local);
    }));
    return locals ? replaceOnce(definition, body, locals + changed) : definition;
  });
}

/** The IR text with each whole-local parameter marked by its size (dereferenceable_or_null), for wordLocalGEPs, and
 * passed the local itself. */
export function markWholeLocals(text) {
  const { whole, functions } = wholeLocalParameters(text);
  const callees = new Set(whole.keys());
  return text.replace(FUNCTION, (definition, internal, name, params, body) => {
    const { resolve } = functions.get(name);
    const passed = rewriteCalls(body, callees, (callee, args) => args.map((argument, index) => (whole.get(callee).has(index)
      ? argument.replace(/%[\w.]+$/, (value) => resolve(value)) : argument)));
    const counts = whole.get(name);
    const marked = splitList(params).map((param, index) => counts?.has(index)
      ? param.replace(/^ptr\b/, `ptr dereferenceable_or_null(${counts.get(index) * 16})`) : param);
    return replaceOnce(replaceOnce(definition, body, passed), `(${params})`, `(${marked.join(', ')})`);
  });
}
