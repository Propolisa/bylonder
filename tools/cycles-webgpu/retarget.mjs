// The front end's IR (32-bit nvptx, flat pointers, address spaces inferred by LLVM's InferAddressSpaces) as the spir
// IR clspv reads: the same 32-bit layout, address spaces renumbered (nvptx's constant 4 is spir's 2; flat pointers
// left are private allocas, spir's 0), the entries marked as kernels and OpenCL's built-ins called as spir functions.
const SPIR_LAYOUT = 'e-p:32:32-i64:64-v16:16-v24:32-v32:32-v48:64-v96:128-v192:256-v256:256-v512:512-v1024:1024';

// A call: its fast-math flags come before its calling convention.
const CALL = /\bcall ((?:(?:fast|nnan|ninf|nsz|arcp|contract|afn|reassoc) )*)([^@\n]*)@(\w+)\(/g;
// A pointer into a bound buffer tested against null: the host binds every buffer (front end: nonnull), but the flat
// null it was compared with is cast to the buffer's address space, which LLVM does not fold.
const NULL_TEST = /icmp (eq|ne) (?:ptr|[^\s,]+) addrspace\(1\)\*? %\d+, addrspacecast \((?:ptr|[^\s,]+\*) null to (?:ptr|[^\s,]+) addrspace\(1\)\*?\)/g;

// A load through a pointer chosen between a buffer and a local (an SVM node's default or its stack slot): LLVM merged
// two loads into one, which WebGPU cannot express; loaded from each and chosen between, as written. The select and
// the cast it used are left for dead-code elimination.
const MIXED_LOAD = /^(\s*)(%[\w.]+) = load ([^,]+), ptr (%[\w.]+), align (\d+)(.*)$/gm;
// A value's name with a suffix, quoted where the name is a number (%12 becomes %"12.a").
export const suffixed = (name, suffix) => (/^%\d+$/.test(name) ? `%"${name.slice(1)}.${suffix}"` : `${name}.${suffix}`);
function splitMixedLoads(text) {
  const casts = new Map([...text.matchAll(/^\s*(%[\w.]+) = addrspacecast ptr addrspace\((\d)\) (%[\w.]+) to ptr$/gm)]
    .map(([, name, space, source]) => [name, `ptr addrspace(${space}) ${source}`]));
  const selects = new Map([...text.matchAll(/^\s*(%[\w.]+) = select i1 (%[\w.]+), ptr (%[\w.]+), ptr (%[\w.]+)$/gm)]
    .filter(([, , , a, b]) => casts.has(a) !== casts.has(b))
    .map(([, name, condition, a, b]) => [name, [condition, a, b]]));
  return text.replace(MIXED_LOAD, (line, indent, name, type, pointer, align, rest) => {
    if (!selects.has(pointer)) return line;
    const [condition, a, b] = selects.get(pointer);
    const load = (value, suffix) => `${indent}${suffixed(name, suffix)} = load ${type}, ${casts.get(value) ?? `ptr ${value}`}, align ${align}${rest}`;
    return [load(a, 'a'), load(b, 'b'), `${indent}${name} = select i1 ${condition}, ${type} ${suffixed(name, 'a')}, ${type} ${suffixed(name, 'b')}`].join('\n');
  });
}

/** The IR text retargeted to spir; `isKernel(name)` tells the entry points. */
export function retarget(text, isKernel) {
  const builtins = new Set([...text.matchAll(/^declare [^@]*@(_Z\w+)\(/gm)].map(([, name]) => name));
  const spir = text
    .split(/\r?\n/).join('\n')
    .replace(/^target datalayout = ".*"$/m, `target datalayout = "${SPIR_LAYOUT}"`)
    .replace(/^target triple = ".*"$/m, 'target triple = "spir-unknown-unknown"')
    .replace(/addrspace\(4\)/g, 'addrspace(2)')
    .replace(/ "target-(cpu|features)"="[^"]*"/g, '')
    .replace(/^define ([^@]*)@(\w+)\(/gm, (line, head, name) => (isKernel(name) ? `define ${head.replace(/\bvoid\b/, 'spir_kernel void')}@${name}(` : line))
    .replace(/^declare ([^@]*)@(\w+)\(/gm, (line, head, name) => (builtins.has(name) ? `declare ${head.replace(/^((?:dso_local )?)/, '$1spir_func ')}@${name}(` : line))
    .replace(CALL, (call, flags, head, name) => (builtins.has(name) ? `call ${flags}spir_func ${head}@${name}(` : call))
    .replace(NULL_TEST, (test, op) => `icmp ${op} i32 1, 0`)
    // Workgroup arrays without an initializer, which WGSL does not allow: WebGPU zeroes workgroup memory itself.
    .replace(/^(@[\w.$]+ = [^\n]*addrspace\(3\) global [^\n]*?) zeroinitializer/gm, '$1 undef');
  return scalarizeSingleVectors(splitMixedLoads(spir)).replace(/^define [^\n]*\{\n[\s\S]*?\n\}$/gm, mergeAllocas);
}

// One-element vectors (SROA's copy of a float3's first component) as scalars: clspv turns a load of one into a
// composite of a scalar, which is not valid SPIR-V. A load becomes a scalar load, a widening an insert and a spread.
export function scalarizeSingleVectors(text) {
  const copy = (head, type, value, rest) => [`${head} = select i1 true, ${type} ${value}, ${type} ${value}${rest}`];
  return text.split('\n').flatMap((line) => {
    if (!line.includes('<1 x ')) return [line];
    let match;
    if ((match = /^(\s*%[\w.]+ = load )<1 x ([^>]+)>(, .*)$/.exec(line))) return [`${match[1]}${match[2]}${match[3]}`];
    // A narrowing to one lane: that lane.
    if ((match = /^(\s*%[\w.]+) = shufflevector <(\d+) x ([^>]+)> (%[\w.]+), <\d+ x [^>]+> (?:poison|undef), <1 x i32> (zeroinitializer|<i32 (\d+)>)(.*)$/.exec(line))) {
      const [, head, count, type, value, , lane = '0', rest] = match;
      return [`${head} = extractelement <${count} x ${type}> ${value}, i64 ${lane}${rest}`];
    }
    // Phis and selects of one-element vectors: of their scalars, which the values already are.
    if (/^\s*%[\w.]+ = (phi|select) /.test(line)) return [line.replace(/<1 x ([^>]+)>/g, '$1').replace(/<(?:float|i32) ([^,>]+)>/g, '$1')];
    // A widening of one element (lanes of index 0, or none): the scalar inserted, then spread to those lanes.
    if ((match = /^(\s*)(%[\w.]+) = shufflevector <1 x ([^>]+)> (%[\w.]+), <1 x [^>]+> (?:poison|undef), <(\d+) x i32> (zeroinitializer|<[^>]*>)(.*)$/.exec(line))) {
      const [, indent, name, type, value, count, mask, rest] = match;
      if (!/^(zeroinitializer|<(i32 (0|poison|undef)(, )?)+>)$/.test(mask)) throw Error(`scalarize: ${line.trim()}`);
      // As a chain of inserts, one per lane taken: clspv's lowering of three-element vectors fails on an insert into
      // a shuffle.
      const lanes = mask === 'zeroinitializer' ? [...Array(Number(count)).keys()] : [...mask.matchAll(/i32 (\w+)/g)].flatMap(([, lane], at) => (lane === '0' ? [at] : []));
      let vector = 'poison';
      return lanes.map((lane, at) => {
        const result = at === lanes.length - 1 ? name : suffixed(name, `lane${lane}`);
        const line = `${indent}${result} = insertelement <${count} x ${type}> ${vector}, ${type} ${value}, i64 ${lane}${at === lanes.length - 1 ? rest : ''}`;
        vector = result;
        return line;
      });
    }
    // A scalar made a one-element vector, and its element read back: the scalar itself (a copy keeps the name).
    if ((match = /^(\s*%[\w.]+) = bitcast (\w+) (%[\w.]+) to <1 x \2>(.*)$/.exec(line))) return copy(match[1], match[2], match[3], match[4]);
    if ((match = /^(\s*%[\w.]+) = insertelement <1 x ([^>]+)> (?:poison|undef), [^ ]+ (%[\w.]+), i(?:32|64) 0(.*)$/.exec(line))) return copy(match[1], match[2], match[3], match[4]);
    if ((match = /^(\s*%[\w.]+) = extractelement <1 x ([^>]+)> (%[\w.]+), i(?:32|64) 0(.*)$/.exec(line))) return copy(match[1], match[2], match[3], match[4]);
    throw Error(`scalarize: ${line.trim()}`);
  }).join('\n');
}

// Private arrays of one type whose lifetimes (from lifetime.start to the last use of it or of a pointer into it, in
// the function's order) do not overlap share one alloca, as a GPU backend's stack colouring would: Cycles' BVH
// traversals (plain, hair, motion) are separate functions on CUDA, one stack live at a time, but each keeps a stack of
// its own once inlined here.
export function mergeAllocas(body) {
  const typed = !/\bptr\b/.test(body);
  const pointerTo = (type) => (typed ? `${type}*` : 'ptr');
  const lines = body.split('\n');
  const definition = /^\s*(%[\w.]+) = /;
  // Each value's using lines, from one pass over the function.
  const users = new Map();
  lines.forEach((line, i) => {
    const defined = definition.exec(line)?.[1];
    for (const [name] of line.matchAll(/%[\w.]+/g)) {
      if (name === defined) continue;
      if (!users.has(name)) users.set(name, []);
      if (users.get(name).at(-1) !== i) users.get(name).push(i);
    }
  });
  const usesOf = (name) => users.get(name) ?? [];
  // The lines using the alloca or any pointer derived from it (casts, element pointers).
  const lifetime = (name) => {
    const seen = new Set([name]), lines_ = new Set(), pending = [name];
    while (pending.length) {
      for (const i of usesOf(pending.pop())) {
        lines_.add(i);
        const derived = /= (?:bitcast|getelementptr|addrspacecast|select|phi)\b/.test(lines[i]) && definition.exec(lines[i])?.[1];
        if (derived && !seen.has(derived)) seen.add(derived), pending.push(derived);
      }
    }
    return [...lines_].sort((a, b) => a - b);
  };
  const groups = new Map();
  lines.forEach((line, at) => {
    const match = /^\s*(%[\w.]+) = alloca (\[[^\]]+\]|[^,]+), align \d+$/.exec(line);
    if (!match) return;
    const [, name, type] = match;
    const uses = lifetime(name);
    if (!uses.some((i) => /lifetime\.start/.test(lines[i]))) return;
    groups.set(type, [...(groups.get(type) ?? []), { name, type, at, from: uses[0], to: uses.at(-1) }]);
  });
  // Each extra alloca becomes a view of the first, so the IR's value numbering stays as it was.
  for (const allocas of groups.values()) {
    const sorted = [...allocas].sort((a, b) => a.from - b.from);
    if (sorted.some((a, i) => i && a.from <= sorted[i - 1].to)) continue;
    const [kept, ...extras] = [...allocas].sort((a, b) => a.at - b.at);
    for (const { name, at } of extras) lines[at] = `  ${name} = getelementptr inbounds ${kept.type}, ${pointerTo(kept.type)} ${kept.name}, i32 0`;
  }
  return lines.join('\n');
}

// A kernel's pointer arguments in the global address space, where the address space inference starts: the front end
// gives them flat pointers (Cycles' code is written for flat pointers, as on CUDA). Each argument keeps its number; its
// flat uses take a cast of it made at the entry. A struct passed by value (byval) is read through a pointer as well, so
// it comes from a buffer too.
export function globalKernelArguments(text) {
  // A kernel's parameter list runs to the parenthesis that closes it (its attributes have parentheses of their own).
  return text.replace(/^(define [^@]*@kernel_gpu_\w+\()(.*)(\)[^()\n]*\{\n)([\s\S]*?\n)\}$/gm, (whole, head, params, tail, body) => {
    const pointers = [];
    const parameter = /\bptr ((?:(?:noundef|nonnull|readonly|writeonly|nocapture|noalias|readnone|byval\([^)]*\)|align \d+|dereferenceable\(\d+\)) )*)%(\d+)/g;
    const globals = params.replace(parameter, (match, attributes, number) => {
      pointers.push(number);
      return `ptr addrspace(1) ${attributes.replace(/byval\([^)]*\) /, '')}%${number}`;
    });
    if (!pointers.length) return whole;
    const flat = (number) => `%"${number}.flat"`;
    const casts = pointers.map((number) => `  ${flat(number)} = addrspacecast ptr addrspace(1) %${number} to ptr\n`).join('');
    const uses = new RegExp(`%(${pointers.join('|')})(?![\\w.:"])`, 'g');
    return `${head}${globals}${tail}${casts}${body.replace(uses, (match, number) => flat(number))}}`;
  });
}

// Module constants (Cycles' tables: Sobol directions, CIE colour matching) in the constant address space, where clspv
// keeps them as module-scope private arrays: in the flat one it declares them as function variables outside any
// function. Their uses take a cast to flat, which the address space inference folds into each access.
export function constantGlobals(text) {
  const names = [];
  const declared = text.replace(/^(@[\w.$]+) = ((?:internal |private |unnamed_addr |dso_local )*)constant /gm, (line, name, linkage) => {
    names.push(name);
    return `${name} = ${linkage}addrspace(4) constant `;
  });
  if (!names.length) return text;
  const uses = new RegExp(`(${names.map((name) => name.replace(/[.$]/g, '\\$&')).join('|')})(?![\\w.$])`, 'g');
  return declared.split('\n').map((line) => (line.startsWith('@') && / = .*addrspace\(4\) constant /.test(line)
    ? line
    : line.replace(uses, (name) => `addrspacecast (ptr addrspace(4) ${name} to ptr)`))).join('\n');
}

// Each kernel's workgroup size, from its annotation (kernel.cpp's WEBGPU_KERNEL), as the required size clspv gives the
// entry point; the annotations go, as they would keep every kernel alive in each kernel's own module.
export function workgroupSizes(text) {
  const strings = new Map([...text.matchAll(/^(@[\w.]+) = [^\n]*c"webgpu_threads=(\d+)\\00", section "llvm\.metadata"$/gm)].map(([, name, threads]) => [name, threads]));
  const sizes = new Map([...text.matchAll(/\{ ptr (@kernel_gpu_\w+), ptr (@[\w.]+),/g)].map(([, kernel, string]) => [kernel, strings.get(string)]));
  const nodes = new Map([...new Set(sizes.values())].map((threads, at) => [threads, `!${1000000 + at}`]));
  const annotated = text
    .replace(/^@[\w.]+ = [^\n]*section "llvm\.metadata"\n/gm, '')
    .replace(/^(define [^@]*(@kernel_gpu_\w+)\(.*\)[^{\n]*)\{$/gm, (line, head, kernel) => (sizes.has(kernel) ? `${head}!reqd_work_group_size ${nodes.get(sizes.get(kernel))} {` : line));
  return `${annotated}\n${[...nodes].map(([threads, node]) => `${node} = !{i32 ${threads}, i32 1, i32 1}`).join('\n')}\n`;
}

/** `pass` on each function's text alone (and the module's text before them), for passes that look names up: a
 * function's names are its own. */
export const perFunction = (text, pass) => text.split(/(?=^define )/m).map(pass).join('');
