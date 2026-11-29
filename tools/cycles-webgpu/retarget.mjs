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

/** The IR text retargeted to spir; `kernels` are the entry points' names. */
export function retarget(text, kernels) {
  const builtins = new Set([...text.matchAll(/^declare [^@]*@(_Z\w+)\(/gm)].map(([, name]) => name));
  const spir = text
    .split(/\r?\n/).join('\n')
    .replace(/^target datalayout = ".*"$/m, `target datalayout = "${SPIR_LAYOUT}"`)
    .replace(/^target triple = ".*"$/m, 'target triple = "spir-unknown-unknown"')
    .replace(/addrspace\(4\)/g, 'addrspace(2)')
    .replace(/ "target-(cpu|features)"="[^"]*"/g, '')
    .replace(/^define ([^@]*)@(\w+)\(/gm, (line, head, name) => (kernels.includes(name) ? `define ${head.replace(/\bvoid\b/, 'spir_kernel void')}@${name}(` : line))
    .replace(/^declare ([^@]*)@(\w+)\(/gm, (line, head, name) => (builtins.has(name) ? `declare ${head.replace(/^((?:dso_local )?)/, '$1spir_func ')}@${name}(` : line))
    .replace(CALL, (call, flags, head, name) => (builtins.has(name) ? `call ${flags}spir_func ${head}@${name}(` : call))
    .replace(NULL_TEST, (test, op) => `icmp ${op} i32 1, 0`);
  return splitMixedLoads(spir).replace(/^define [^\n]*\{\n[\s\S]*?\n\}$/gm, mergeAllocas);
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
