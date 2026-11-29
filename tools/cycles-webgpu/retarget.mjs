// The front end's IR (32-bit nvptx, flat pointers, address spaces inferred by LLVM's InferAddressSpaces) as the spir
// IR clspv reads: the same 32-bit layout, address spaces renumbered (nvptx's constant 4 is spir's 2; flat pointers
// left are private allocas, spir's 0), the entries marked as kernels and OpenCL's built-ins called as spir functions.
const SPIR_LAYOUT = 'e-p:32:32-i64:64-v16:16-v24:32-v32:32-v48:64-v96:128-v192:256-v256:256-v512:512-v1024:1024';

// A call: its fast-math flags come before its calling convention.
const CALL = /\bcall ((?:(?:fast|nnan|ninf|nsz|arcp|contract|afn|reassoc) )*)([^@\n]*)@(\w+)\(/g;
// A pointer in the global address space tested against null (null cast from the flat space, which LLVM does not fold,
// or null itself).
const NULL_TEST = /^(\s*%[\w.]+ = )icmp (eq|ne) ptr addrspace\(1\) (%[\w.]+), (?:null|addrspacecast \(ptr null to ptr addrspace\(1\)\))$/;

/** Null tests of a function's global pointers: one into a kernel argument (a word offset into the heap or the atomics
 * buffer, heap-arguments.mjs) is a test of the offset, as offset 0 is null; any other points into a buffer the host
 * always binds, so it is never null. Run on one function at a time. */
export function nullTests(text) {
  const params = new Set([.../^define [^(]*\((.*)\)[^)]*\{$/m.exec(text)?.[1].matchAll(/i32 (?:noundef )?(%[\w.]+)/g) ?? []].map(([, name]) => name));
  const definitions = new Map([...text.matchAll(/^\s*(%[\w.]+) = (getelementptr .*)$/gm)].map(([, name, value]) => [name, value]));
  // The offset argument a pointer was made from, through the GEPs from it.
  const offsetOf = (pointer) => {
    const gep = /^getelementptr (?:inbounds )?(?:nuw )?[^,]+, ptr addrspace\(1\) (%[\w.]+), i32 (%[\w.]+)/.exec(definitions.get(pointer) ?? '');
    if (!gep) return null;
    return params.has(gep[2]) && !definitions.has(gep[1]) ? gep[2] : offsetOf(gep[1]);
  };
  return text.split('\n').map((line) => {
    const test = NULL_TEST.exec(line);
    if (!test) return line;
    const [, head, predicate, pointer] = test;
    const offset = offsetOf(pointer);
    return offset ? `${head}icmp ${predicate} i32 ${offset}, 0` : `${head}icmp ${predicate === 'eq' ? 'ne' : 'eq'} i32 0, 0`;
  }).join('\n');
}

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
    // Workgroup arrays without an initializer, which WGSL does not allow: WebGPU zeroes workgroup memory itself.
    .replace(/^(@[\w.$]+ = [^\n]*addrspace\(3\) global [^\n]*?) zeroinitializer/gm, '$1 undef');
  return scalarizeSingleVectors(splitMixedLoads(perFunction(spir, nullTests))).replace(/^define [^\n]*\{\n[\s\S]*?\n\}$/gm, mergeAllocas);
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
    if ((match = /^(\s*%[\w.]+ = bitcast )(?:<1 x )?(\w+)>? (%[\w.]+) to <1 x (\w+)>(.*)$/.exec(line))) return [`${match[1]}${match[2]} ${match[3]} to ${match[4]}${match[5]}`];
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

/** A boolean spread to a vector's lanes (an insert then a shuffle of lane 0) as a comparison of the spread word, as
 * clspv lowers a comparison's boolean vector but fails on an insert into one. */
export function boolSplats(text) {
  const inserted = new Map();
  return text.split('\n').flatMap((line) => {
    const insert = /^(\s*)(%[\w.]+) = insertelement <(\d+) x i1> poison, i1 (%[\w.]+|true|false), i(?:32|64) 0$/.exec(line);
    if (insert) {
      inserted.set(insert[2], insert[4]);
      return [];
    }
    const splat = /^(\s*)(%[\w.]+) = shufflevector <(\d+) x i1> (%[\w.]+), <\d+ x i1> poison, <(\d+) x i32> zeroinitializer$/.exec(line);
    if (!splat || !inserted.has(splat[4])) return [line];
    const [, indent, name, from, source, count] = splat;
    const word = suffixed(name, 'word'), lane = suffixed(name, 'lane'), spread = suffixed(name, 'spread');
    return [
      `${indent}${word} = zext i1 ${inserted.get(source)} to i32`,
      `${indent}${lane} = insertelement <${from} x i32> poison, i32 ${word}, i64 0`,
      `${indent}${spread} = shufflevector <${from} x i32> ${lane}, <${from} x i32> poison, <${count} x i32> zeroinitializer`,
      `${indent}${name} = icmp ne <${count} x i32> ${spread}, zeroinitializer`,
    ];
  }).join('\n');
}

/** Inserts into and reads of a three-element vector at a lane known only at run time (Cycles' `v[axis]`) as a choice
 * among the three lanes, as clspv lowers three-element vectors' lanes by constant index only. */
export function dynamicLanes(text) {
  return text.split('\n').flatMap((line) => {
    const insert = /^(\s*)(%[\w.]+) = insertelement <3 x (\w+)> ([^,]+), \3 ([^,]+), i(32|64) (%[\w.]+)$/.exec(line);
    const extract = /^(\s*)(%[\w.]+) = extractelement <3 x (\w+)> ([^,]+), i(32|64) (%[\w.]+)$/.exec(line);
    if (!insert && !extract) return [line];
    const [, indent, name, type] = insert ?? extract;
    const index = insert ? insert[7] : extract[6], bits = insert ? insert[6] : extract[5], vector = insert ? insert[4] : extract[4];
    const out = [];
    const lane = (k) => {
      const element = suffixed(name, `lane${k}`), is = suffixed(name, `is${k}`);
      out.push(`${indent}${element} = extractelement <3 x ${type}> ${vector}, i32 ${k}`, `${indent}${is} = icmp eq i${bits} ${index}, ${k}`);
      return { element, is };
    };
    const lanes = [0, 1, 2].map(lane);
    if (extract) {
      const first = suffixed(name, 'pick1');
      out.push(`${indent}${first} = select i1 ${lanes[1].is}, ${type} ${lanes[1].element}, ${type} ${lanes[0].element}`);
      out.push(`${indent}${name} = select i1 ${lanes[2].is}, ${type} ${lanes[2].element}, ${type} ${first}`);
      return out;
    }
    let built = 'poison';
    lanes.forEach(({ element, is }, k) => {
      const chosen = suffixed(name, `set${k}`), next = k === 2 ? name : suffixed(name, `with${k}`);
      out.push(`${indent}${chosen} = select i1 ${is}, ${type} ${insert[5]}, ${type} ${element}`);
      out.push(`${indent}${next} = insertelement <3 x ${type}> ${built}, ${type} ${chosen}, i32 ${k}`);
      built = next;
    });
    return out;
  }).join('\n');
}

/** Locals of three-element vectors as four-element ones, of the same size: clspv turns a local's lane written at a run
 * time index into an insert at that index, which it supports in four-element vectors only. */
export const wideVectorLocals = (text) => text.replace(/^(\s*%[\w.]+ = alloca )<3 x (\w+)>/gm, '$1<4 x $2>');

/** A local pointer that may be null (Cycles' closure_alloc, `if (sc)`) as the pointer plus whether it is set: clspv
 * cannot compare a pointer to a local with null. The phi of the pointer takes poison where it took null, a phi of
 * booleans says which, and comparisons with null read that. Run on one function at a time. */
export function nullablePointers(text) {
  // A choice between a pointer and a field of null is the pointer: Cycles reads through it only once its closure is
  // known not to be null.
  const chosen = new Map();
  text = text.replace(/^\s*(%[\w.]+) = select i1 [^,]+, ptr (?:null|inttoptr \(i32 \d+ to ptr\)), ptr (%[\w.]+)\n|^\s*(%[\w.]+) = select i1 [^,]+, ptr (%[\w.]+), ptr (?:null|inttoptr \(i32 \d+ to ptr\))\n/gm, (line, a, x, b, y) => {
    chosen.set(a ?? b, x ?? y);
    return '';
  });
  const resolve = (name) => (chosen.has(name) ? resolve(chosen.get(name)) : name);
  if (chosen.size) text = text.replace(/%[\w.]+(?![\w.])/g, (name) => resolve(name));
  // The local or buffer a pointer points into (through GEPs), whose start stands in for null: clspv takes a choice
  // between two places in one object, not one with poison, which Tint cannot take.
  const geps = new Map([...text.matchAll(/^\s*(%[\w.]+) = getelementptr [^,]+, ptr(?: addrspace\(\d\))? (%[\w.]+)/gm)].map(([, name, base]) => [name, base]));
  // Through GEPs and choices to what they start from: a local or an argument, which dominate every use.
  const phis = new Map([...text.matchAll(/^\s*(%[\w.]+) = phi ptr(?: addrspace\(\d\))? \[ (%[\w.]+), /gm)].map(([, name, first]) => [name, first]));
  const roots = new Set([...text.matchAll(/^\s*(%[\w.]+) = alloca /gm)].map(([, name]) => name));
  for (const [, name] of /^define [^(]*\((.*)\)/m.exec(text)?.[1].matchAll(/(%[\w.]+)(?=,|$)/g) ?? []) roots.add(name);
  const localOf = (pointer, seen = new Set()) => {
    if (roots.has(pointer)) return pointer;
    if (seen.has(pointer)) return null;
    seen.add(pointer);
    const from = geps.get(pointer) ?? phis.get(pointer);
    return from ? localOf(from, seen) : null;
  };
  const lines = text.split('\n');
  // Null, or a field of null (LLVM folds `&sc->field` of a null closure into a constant address).
  const NULLISH = /\[ (null|inttoptr \(i32 \d+ to ptr\)), /g;
  const nullable = new Map();
  for (const line of lines) {
    const phi = /^\s*(%[\w.]+) = phi ptr (.*)$/.exec(line);
    if (phi && new RegExp(NULLISH.source).test(phi[2])) nullable.set(phi[1], phi[2]);
  }
  if (!nullable.size) return text;
  return lines.flatMap((line) => {
    const phi = /^(\s*)(%[\w.]+) = phi ptr (.*)$/.exec(line);
    if (phi && nullable.has(phi[2])) {
      const [, indent, name, incoming] = phi;
      const set = incoming.replace(/\[ (null|inttoptr \(i32 \d+ to ptr\)|[^,]+), (%[\w.]+) \]/g, (pair, value, block) => `[ ${/^(null|inttoptr)/.test(value) ? 'false' : nullable.has(value) ? suffixed(value, 'set') : 'true'}, ${block} ]`);
      const local = [...incoming.matchAll(/\[ (%[\w.]+), /g)].map(([, value]) => localOf(value)).find(Boolean);
      return [`${indent}${name} = phi ptr ${incoming.replace(NULLISH, `[ ${local ?? 'poison'}, `)}`, `${indent}${suffixed(name, 'set')} = phi i1 ${set}`];
    }
    const test = /^(\s*)(%[\w.]+) = icmp (eq|ne) ptr (%[\w.]+), null$/.exec(line);
    if (!test || !nullable.has(test[4])) return [line];
    const [, indent, name, predicate, pointer] = test;
    return [`${indent}${name} = icmp ${predicate === 'eq' ? 'eq' : 'ne'} i1 ${suffixed(pointer, 'set')}, false`];
  }).join('\n');
}

/** `pass` on each function's text alone (and the module's text before them), for passes that look names up: a
 * function's names are its own. */
export const perFunction = (text, pass) => text.split(/(?=^define )/m).map(pass).join('');
