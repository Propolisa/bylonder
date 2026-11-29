// The SPIR-V (disassembled) as Tint can turn it into WGSL:
//   comparisons with an infinity as comparisons of bits: WGSL cannot write an infinity. LLVM turns Cycles' bit tests
//   of a float's class into these comparisons (of scalars and of vectors); they go back to integer ones, and the
//   infinity constants with them. An infinity used as a value (a ray's open end, a minimum's start) is the largest
//   float instead, which Cycles' code treats alike.
//   a NaN clspv gives an operation out of its domain (sqrt of a negative) left to the operation: WGSL cannot write it;
//   elsewhere a NaN is what LLVM made of an undefined value, so zero;
//   undefined values among the constants as zeros, which Tint cannot leave undefined in a constant composite.
const INFINITY = { '0x1p+128': 0x7f800000, '-0x1p+128': 0xff800000 };

/** The disassembled SPIR-V with its comparisons with infinities as integer comparisons. */
export function replaceInfinities(text) {
  const lines = text.split('\n');
  const uint = lines.map((line) => /^\s*(%\w+) = OpTypeInt 32 0$/.exec(line)?.[1]).find(Boolean);
  // Each infinity constant: its bits, and its component count (1 for a scalar).
  const infinities = new Map();
  for (const line of lines) {
    let match = /^\s*(%\w+) = OpConstant %\w+ (-?0x1p\+128)$/.exec(line);
    if (match) infinities.set(match[1], { bits: INFINITY[match[2]], count: 1 });
    match = /^\s*(%\w+) = OpConstantComposite %\w+ ((?:%\w+ ?)+)$/.exec(line);
    const parts = match?.[2].trim().split(' ');
    if (parts?.every((part) => infinities.get(part)?.count === 1 && infinities.get(part).bits === infinities.get(parts[0]).bits)) {
      infinities.set(match[1], { bits: infinities.get(parts[0]).bits, count: parts.length });
    }
  }
  if (!infinities.size) return text;
  // The unsigned types and constants the integer comparisons need, declared once.
  const declarations = new Map();
  const vectorOf = (count) => {
    if (count === 1) return uint;
    const existing = lines.map((line) => new RegExp(`^\\s*(%\\w+) = OpTypeVector ${uint} ${count}$`).exec(line)?.[1]).find(Boolean);
    if (existing) return existing;
    const name = `%v${count}uint_bits`;
    declarations.set(name, `${name} = OpTypeVector ${uint} ${count}`);
    return name;
  };
  const bitsOf = ({ bits, count }) => {
    const scalar = `%uint_bits_${bits.toString(16)}`;
    declarations.set(scalar, `${scalar} = OpConstant ${uint} ${bits}`);
    if (count === 1) return scalar;
    const vector = `%v${count}uint_bits_${bits.toString(16)}`;
    declarations.set(vector, `${vector} = OpConstantComposite ${vectorOf(count)} ${Array(count).fill(scalar).join(' ')}`);
    return vector;
  };
  let fresh = 0;
  const out = lines.flatMap((line) => {
    const definition = /^\s*(%\w+) = OpConstant(?:Composite)? /.exec(line)?.[1];
    if (definition && infinities.has(definition)) return [line.replace(/(-?)0x1p\+128$/, '$10x1.fffffep+127')];
    const uses = [...infinities.keys()].filter((name) => new RegExp(`${name}\\b`).test(line));
    const compare = /^(\s*)(%\w+) = OpF(?:Ord|Unord)(Equal|NotEqual) (%\w+) (%\w+) (%\w+)$/.exec(line);
    if (!uses.length || !compare || !uses.some((name) => [compare[5], compare[6]].includes(name))) return [line];
    const [, indent, result, kind, type, a, b] = compare;
    const [value, infinity] = infinities.has(a) ? [b, a] : [a, b];
    const bits = `%inf_bits_${fresh++}`;
    const target = bitsOf(infinities.get(infinity));
    return [`${indent}${bits} = OpBitcast ${vectorOf(infinities.get(infinity).count)} ${value}`, `${indent}${result} = OpI${kind} ${type} ${bits} ${target}`];
  });
  // Declared after the module's other types and constants, before its functions: types first, then constants.
  const at = out.findIndex((line) => / OpFunction /.test(line));
  const ordered = [...declarations.values()].sort((x, y) => Number(/OpConstant/.test(x)) - Number(/OpConstant/.test(y)) || Number(/Composite/.test(x)) - Number(/Composite/.test(y)));
  out.splice(at, 0, ...ordered);
  return out.join('\n');
}

/** The disassembled SPIR-V with its module-level undefined values as zeros. */
export const replaceUndefs = (text) => text.replace(/^(\s*%\w+) = OpUndef (%\w+)$/gm, '$1 = OpConstantNull $2');

/** The disassembled SPIR-V with clspv's NaN for an operation out of its domain (sqrt of a negative) left to the
 * operation itself: WGSL cannot write a NaN, and its sqrt of a negative is already indeterminate. */
export function replaceNaNs(text) {
  const nans = new Set([...text.matchAll(/^\s*(%\w+) = OpConstant %\w+ -?0x1\.[0-9a-f]+p\+128$/gm)].map(([, name]) => name));
  if (!nans.size) return text;
  return text.split('\n').flatMap((line) => {
    const definition = /^\s*(%\w+) = OpConstant /.exec(line)?.[1];
    if (definition && nans.has(definition)) return [line.replace(/-?0x1\.[0-9a-f]+p\+128$/, '0x0p+0')];
    const uses = [...nans].filter((name) => new RegExp(`${name}\\b`).test(line));
    const select = /^(\s*%\w+) = OpSelect (%\w+) %\w+ (%\w+) (%\w+)$/.exec(line);
    if (!uses.length || !select || !uses.some((name) => [select[3], select[4]].includes(name))) return [line];
    const [, head, type, a, b] = select;
    return [`${head} = OpCopyObject ${type} ${nans.has(a) ? b : a}`];
  }).join('\n');
}

/** The disassembled SPIR-V with each do-while loop (whose continue block either loops or leaves) as a loop whose exit
 * test is the last step of its body: a new continue block only branches back to the header. Tint's SPIR-V reader
 * loses a value carried out of a loop that leaves from its continue construct (docs/notes/tint-continue-exit.md). The
 * old continue block becomes the end of the body, its exit a break to the merge block, its back edge a continue. */
export function moveContinueExits(text) {
  const lines = text.split('\n');
  // Each loop to rewrite, by its continue block: the header, and the new continue block.
  const loops = new Map();
  const terminators = new Map();
  let block = null;
  const merges = [];
  lines.forEach((line) => {
    block = /^\s*(%\w+) = OpLabel$/.exec(line)?.[1] ?? block;
    const merge = /^\s*OpLoopMerge (%\w+) (%\w+) /.exec(line);
    if (merge) merges.push({ header: block, merge: merge[1], continueBlock: merge[2] });
    if (/^\s*Op(Branch|BranchConditional|Switch|Return|ReturnValue|Unreachable|Kill)\b/.test(line)) terminators.set(block, line);
  });
  for (const { header, merge, continueBlock } of merges) {
    const branch = /^\s*OpBranchConditional %\w+ (%\w+) (%\w+)/.exec(terminators.get(continueBlock) ?? '');
    if (!branch) continue;
    const targets = [branch[1], branch[2]];
    if (targets.includes(header) && targets.includes(merge)) loops.set(continueBlock, { header, latch: `%loop_latch_${loops.size}` });
  }
  if (!loops.size) return text;
  const byHeader = new Map([...loops.values()].map((loop, i) => [loop.header, [...loops.keys()][i]]));
  const token = (name) => new RegExp(`${name}(?=\\s|$)`, 'g');
  const out = [];
  block = null;
  for (const line of lines) {
    block = /^\s*(%\w+) = OpLabel$/.exec(line)?.[1] ?? block;
    let rewritten = line;
    // In a header: its loop's continue target, and its phis' back edge (from the old continue block), the new latch.
    const continueOfHeader = byHeader.get(block);
    if (continueOfHeader) {
      const { latch } = loops.get(continueOfHeader);
      if (/^\s*OpLoopMerge /.test(line) || /= OpPhi /.test(line)) rewritten = rewritten.replace(token(continueOfHeader), latch);
    }
    // In an old continue block: its back edge goes to the new latch, which follows it.
    const loop = loops.get(block);
    if (loop && /^\s*OpBranchConditional /.test(line)) {
      out.push(rewritten.replace(token(loop.header), loop.latch), `${loop.latch} = OpLabel`, `OpBranch ${loop.header}`);
      continue;
    }
    out.push(rewritten);
  }
  return out.join('\n');
}

/** The disassembled SPIR-V with a struct type of its own for each storage buffer: clspv shares one among buffers of a
 * kind, and Tint, making a buffer's element atomic where atomics use it, then makes every buffer of that type atomic. */
export function uniqueBufferTypes(text) {
  const lines = text.split('\n');
  const pointerTypes = new Map(), structs = new Map(), arrays = new Map();
  for (const line of lines) {
    let match = /^\s*(%\w+) = OpTypePointer StorageBuffer (%\w+)$/.exec(line);
    if (match) pointerTypes.set(match[1], match[2]);
    match = /^\s*(%\w+) = OpTypeStruct (%\w+)$/.exec(line);
    if (match) structs.set(match[1], match[2]);
    match = /^\s*(%\w+) = OpTypeRuntimeArray (%\w+)$/.exec(line);
    if (match) arrays.set(match[1], match[2]);
  }
  // Each buffer of a shared struct, past the first, gets copies of the struct, its runtime array and its pointer type.
  const users = new Map();
  lines.forEach((line, at) => {
    const match = /^\s*(%\w+) = OpVariable (%\w+) StorageBuffer$/.exec(line);
    const struct = match && pointerTypes.get(match[2]);
    if (struct && arrays.has(structs.get(struct))) users.set(struct, [...(users.get(struct) ?? []), at]);
  });
  const types = [], decorations = [], retyped = new Map();
  for (const [struct, variables] of users) {
    const array = structs.get(struct);
    variables.slice(1).forEach((at, copy) => {
      const suffix = `_buffer_${copy}`;
      const [newArray, newStruct, newPointer] = [`${array}${suffix}`, `${struct}${suffix}`, `%_ptr_StorageBuffer${struct.slice(1)}${suffix}`];
      types.push(`${newArray} = OpTypeRuntimeArray ${arrays.get(array)}`, `${newStruct} = OpTypeStruct ${newArray}`,
        `${newPointer} = OpTypePointer StorageBuffer ${newStruct}`);
      for (const line of lines) {
        const decoration = new RegExp(`^(\\s*Op(?:Member)?Decorate )(${array}|${struct})( .*)$`).exec(line);
        if (decoration) decorations.push(`${decoration[1]}${decoration[2] === array ? newArray : newStruct}${decoration[3]}`);
      }
      retyped.set(at, newPointer);
    });
  }
  if (!retyped.size) return text;
  const out = lines.map((line, at) => (retyped.has(at) ? line.replace(/OpVariable %\w+/, `OpVariable ${retyped.get(at)}`) : line));
  // The new types before the first variable, their decorations after the last decoration.
  out.splice(out.findIndex((line) => / OpVariable /.test(line)), 0, ...types);
  const lastDecoration = out.reduce((last, line, at) => (/^\s*Op(Member)?Decorate /.test(line) ? at : last), -1);
  out.splice(lastDecoration + 1, 0, ...decorations);
  return out.join('\n');
}

/** The disassembled SPIR-V with each use of an element of a buffer that atomics touch given an access chain of its
 * own, made right before it: Tint turns plain loads and stores there into atomic ones, and fails where one chain
 * serves both a plain access and an atomic one. The shared chain stays, for any other use. */
export function chainPerAtomicUse(text) {
  const lines = text.split('\n');
  const chains = new Map();
  for (const line of lines) {
    const match = /^\s*(%\w+) = OpAccessChain (%\w+) (%\w+)( .*)?$/.exec(line);
    if (match) chains.set(match[1], { type: match[2], base: match[3], indices: match[4] ?? '' });
  }
  const atomicBuffers = new Set();
  for (const line of lines) {
    const match = /= OpAtomic\w+ %\w+ (%\w+) /.exec(line) ?? /^\s*OpAtomicStore (%\w+) /.exec(line);
    if (match && chains.has(match[1])) atomicBuffers.add(chains.get(match[1]).base);
  }
  if (!atomicBuffers.size) return text;
  const access = /^\s*(?:%\w+ = )?Op(?:Load %\w+|Store|Atomic\w+(?: %\w+)?) (%\w+)/;
  // Chains used otherwise too (as another chain's base, say), which must stay.
  const otherwiseUsed = new Set();
  for (const line of lines) {
    if (access.test(line)) continue;
    const defined = /^\s*(%\w+) = /.exec(line)?.[1];
    for (const [name] of line.matchAll(/%\w+/g)) if (name !== defined && chains.has(name)) otherwiseUsed.add(name);
  }
  let fresh = 0;
  return lines.flatMap((line) => {
    const chain = /^\s*(%\w+) = OpAccessChain /.exec(line)?.[1];
    if (chain && atomicBuffers.has(chains.get(chain).base) && !otherwiseUsed.has(chain)) return [];
    const pointer = access.exec(line)?.[1];
    const target = pointer && chains.get(pointer);
    if (!target || !atomicBuffers.has(target.base)) return [line];
    const own = `%atomic_chain_${fresh++}`;
    const indent = /^\s*/.exec(line)[0];
    return [`${indent}${own} = OpAccessChain ${target.type} ${target.base}${target.indices}`, line.replace(new RegExp(`${pointer}(?=\\s|$)`), own)];
  }).join('\n');
}

/** What a device needs to launch the kernel, from clspv's reflection (each argument by its ordinal, kernel.cpp and
 * heap-arguments.mjs): its workgroup size, the binding of each of its buffers, textures and samplers (null where the
 * kernel does not use one), the binding of its uniform block, and each of Cycles' own arguments: a word offset into the
 * heap or the atomics buffer, a scalar, both at an offset in the uniform block, or a struct in a buffer of its own. */
export function kernelLayout(text, kinds = []) {
  const constants = new Map([...text.matchAll(/^\s*(%\w+) = OpConstant %uint (\d+)$/gm)].map(([, id, value]) => [id, Number(value)]));
  const value = (id) => constants.get(id) ?? Number(/^%uint_(\d+)$/.exec(id)?.[1]);
  const strings = new Map([...text.matchAll(/^\s*(%\w+) = OpString "([^"]*)"$/gm)].map(([, id, string]) => [id, string]));
  const infos = new Map([...text.matchAll(/^\s*(%\w+) = OpExtInst %void %\w+ ArgumentInfo (%\w+)/gm)].map(([, id, name]) => [id, strings.get(name)]));
  const byOrdinal = new Map();
  let workgroupSize = [1, 1, 1];
  for (const [, kind, operands] of text.matchAll(/OpExtInst %void %\w+ (PropertyRequiredWorkgroupSize|ArgumentStorageBuffer|ArgumentPodUniform|ArgumentSampledImage|ArgumentSampler) %\w+ (.*)$/gm)) {
    const ids = operands.split(' ');
    if (kind === 'PropertyRequiredWorkgroupSize') workgroupSize = ids.map(value);
    else byOrdinal.set(value(ids[0]), { kind, binding: value(ids[2]), offset: kind === 'ArgumentPodUniform' ? value(ids[3]) : undefined, name: infos.get(ids.at(-1)) });
  }
  const binding = (ordinal) => byOrdinal.get(ordinal)?.binding ?? null;
  const pods = [...byOrdinal.values()].filter(({ kind }) => kind === 'ArgumentPodUniform');
  const args = [];
  for (const [ordinal, arg] of byOrdinal) {
    if (ordinal < 11) continue;
    const own = kinds[ordinal - 11] ?? { name: arg.name, kind: arg.kind === 'ArgumentStorageBuffer' ? 'struct' : 'pod' };
    args[ordinal - 11] = own.kind === 'struct' ? { ...own, binding: arg.binding } : { ...own, uniformOffset: arg.offset };
  }
  return {
    workgroupSize, kernelData: binding(0), heap: binding(1), offsets: binding(2), atomics: binding(3), stateOffsets: binding(4),
    textures: [5, 6, 7, 8].map(binding), samplers: [9, 10].map(binding), uniform: pods[0]?.binding ?? null, args: [...args].map((arg) => arg ?? null),
  };
}

/** A test of two words at once (clspv's own optimizations make one of "both words zero" by viewing them as a 64-bit
 * integer, which WGSL lacks) as a test of their OR. Any other 64-bit integer is an error, with its line. */
export function wordPairTests(text) {
  const long = /^\s*(%\w+) = OpTypeInt 64 0$/m.exec(text)?.[1];
  if (!long) return text;
  const lines = text.split('\n');
  const zero = new RegExp(`^\\s*(%\\w+) = OpConstant ${long} 0$`);
  const uint = lines.map((line) => /^\s*(%\w+) = OpTypeInt 32 0$/.exec(line)?.[1]).find(Boolean);
  const uintZero = lines.map((line) => new RegExp(`^\\s*(%\\w+) = OpConstant ${uint} 0$`).exec(line)?.[1]).find(Boolean);
  const pairs = new Map();
  return lines.flatMap((line) => {
    if (zero.test(line) || new RegExp(`^\\s*${long} = OpTypeInt 64`).test(line)) return [];
    const cast = new RegExp(`^(\\s*)(%\\w+) = OpBitcast ${long} (%\\w+)$`).exec(line);
    if (cast) {
      const [, indent, name, pair] = cast;
      pairs.set(name, name);
      return [`${indent}${name}_lo = OpCompositeExtract ${uint} ${pair} 0`, `${indent}${name}_hi = OpCompositeExtract ${uint} ${pair} 1`, `${indent}${name} = OpBitwiseOr ${uint} ${name}_lo ${name}_hi`];
    }
    const test = /^(\s*%\w+ = OpI(?:Not)?Equal %\w+) (%\w+) (%\w+)$/.exec(line);
    if (test && pairs.has(test[2]) && zero.test(`${test[3]} = OpConstant ${long} 0`)) return [`${test[1]} ${test[2]} ${uintZero}`];
    if (line.includes(long)) throw Error(`spirv-64: ${line.trim()}`);
    return [line];
  }).join('\n');
}

/** Scalar 16-bit integers (clspv's own optimizations narrow a test of a word's high half to them, which WGSL lacks) as
 * 32-bit ones holding the 16 bits, sign-extended where a signed comparison reads them. Any other use of a 16-bit type
 * is an error, with its line. */
export function wideShorts(text) {
  const short = /^\s*(%\w+) = OpTypeInt 16 0$/m.exec(text)?.[1];
  if (!short) return text;
  const lines = text.split('\n');
  const uint = lines.map((line) => /^\s*(%\w+) = OpTypeInt 32 0$/.exec(line)?.[1]).find(Boolean);
  const shorts = new Set();
  const declarations = [`%short_mask = OpConstant ${uint} 65535`, `%short_shift = OpConstant ${uint} 16`];
  let fresh = 0;
  const signed = (indent, value) => {
    const up = `%short_up_${fresh}`, down = `%short_down_${fresh++}`;
    return [[`${indent}${up} = OpShiftLeftLogical ${uint} ${value} %short_shift`, `${indent}${down} = OpShiftRightArithmetic ${uint} ${up} %short_shift`], down];
  };
  const out = lines.flatMap((line) => {
    if (new RegExp(`^\\s*${short} = OpTypeInt 16 0$`).test(line)) return [];
    const constant = new RegExp(`^(\\s*(%\\w+) = OpConstant )${short}( -?\\d+)$`).exec(line);
    if (constant) {
      shorts.add(constant[2]);
      return [`${constant[1]}${uint}${constant[3]}`];
    }
    const convert = new RegExp(`^(\\s*)(%\\w+) = OpUConvert ${short} (%\\w+)$`).exec(line);
    if (convert) {
      shorts.add(convert[2]);
      return [`${convert[1]}${convert[2]} = OpBitwiseAnd ${uint} ${convert[3]} %short_mask`];
    }
    const compare = /^(\s*)(%\w+) = Op(S|U)?(\w+) (%\w+) (%\w+) (%\w+)$/.exec(line);
    if (compare && (shorts.has(compare[6]) || shorts.has(compare[7]))) {
      const [, indent, name, sign, op, type, a, b] = compare;
      if (sign !== 'S') return [line];
      const [aLines, aSigned] = signed(indent, a), [bLines, bSigned] = signed(indent, b);
      return [...aLines, ...bLines, `${indent}${name} = OpS${op} ${type} ${aSigned} ${bSigned}`];
    }
    if (line.includes(short)) throw Error(`spirv-16: ${line.trim()}`);
    return [line];
  });
  const at = out.findIndex((line) => / OpFunction /.test(line));
  out.splice(at, 0, ...declarations);
  return out.join('\n');
}

/** Full 32 by 32 bit products (OpUMulExtended, which clspv makes of a 64-bit product's halves and WGSL lacks) from
 * 16-bit halves: the low word is the plain product, the high one the carries of the halves' products. */
export function splitWideProducts(text) {
  if (!/ OpUMulExtended /.test(text)) return text;
  const lines = text.split('\n');
  const uint = lines.map((line) => /^\s*(%\w+) = OpTypeInt 32 0$/.exec(line)?.[1]).find(Boolean);
  const products = new Map();
  const out = lines.flatMap((line) => {
    const product = /^(\s*)(%\w+) = OpUMulExtended %\w+ (%\w+) (%\w+)$/.exec(line);
    if (product) {
      const [, indent, name, a, b] = product;
      products.set(name, name);
      const v = (suffix) => `${name}_${suffix}`;
      const op = (result, code, x, y) => `${indent}${v(result)} = ${code} ${uint} ${x} ${y}`;
      return [
        op('lo', 'OpIMul', a, b),
        op('a0', 'OpBitwiseAnd', a, '%wide_low'), op('a1', 'OpShiftRightLogical', a, '%wide_shift'),
        op('b0', 'OpBitwiseAnd', b, '%wide_low'), op('b1', 'OpShiftRightLogical', b, '%wide_shift'),
        op('p00', 'OpIMul', v('a0'), v('b0')), op('p01', 'OpIMul', v('a0'), v('b1')),
        op('p10', 'OpIMul', v('a1'), v('b0')), op('p11', 'OpIMul', v('a1'), v('b1')),
        op('c0', 'OpShiftRightLogical', v('p00'), '%wide_shift'),
        op('m', 'OpIAdd', v('p01'), v('c0')),
        op('m0', 'OpBitwiseAnd', v('m'), '%wide_low'), op('m1', 'OpShiftRightLogical', v('m'), '%wide_shift'),
        op('n', 'OpIAdd', v('p10'), v('m0')),
        op('n1', 'OpShiftRightLogical', v('n'), '%wide_shift'),
        op('h0', 'OpIAdd', v('p11'), v('m1')),
        op('hi', 'OpIAdd', v('h0'), v('n1')),
      ];
    }
    const part = /^(\s*%\w+) = OpCompositeExtract %\w+ (%\w+) ([01])$/.exec(line);
    if (part && products.has(part[2])) return [`${part[1]} = OpCopyObject ${uint} ${part[2]}_${part[3] === '0' ? 'lo' : 'hi'}`];
    return [line];
  });
  const at = out.findIndex((line) => / OpFunction /.test(line));
  out.splice(at, 0, `%wide_low = OpConstant ${uint} 65535`, `%wide_shift = OpConstant ${uint} 16`);
  return out.join('\n');
}

/** A scalar NaN test (OpIsNan, which WGSL has no builtin for) as a test of the float's bits: exponent all ones and a
 * mantissa that is not zero. */
export function bitNaNTests(text) {
  if (!/ OpIsNan %\w+ /.test(text)) return text;
  const lines = text.split('\n');
  const uint = lines.map((line) => /^\s*(%\w+) = OpTypeInt 32 0$/.exec(line)?.[1]).find(Boolean);
  const out = lines.flatMap((line) => {
    const test = /^(\s*)(%\w+) = OpIsNan (%\w+) (%\w+)$/.exec(line);
    if (!test) return [line];
    const [, indent, name, type, value] = test;
    return [
      `${indent}${name}_bits = OpBitcast ${uint} ${value}`,
      `${indent}${name}_magnitude = OpBitwiseAnd ${uint} ${name}_bits %nan_magnitude`,
      `${indent}${name} = OpUGreaterThan ${type} ${name}_magnitude %nan_infinity`,
    ];
  });
  const at = out.findIndex((line) => / OpFunction /.test(line));
  out.splice(at, 0, `%nan_magnitude = OpConstant ${uint} 2147483647`, `%nan_infinity = OpConstant ${uint} 2139095040`);
  return out.join('\n');
}

/** Phis of buffer pointers (clspv's own optimizations make them, Tint cannot read them) as phis of the last index
 * into the buffer, and the pointer made after the block's phis: each incoming pointer is an access chain into the same
 * buffer by the same leading indices, another such phi, or null or undefined on a path that never reads through it
 * (index 0). A phi of pointers of another shape is left, for Tint to name. */
export function pointerPhis(text) {
  const lines = text.split('\n');
  const definitions = new Map(lines.map((line) => /^\s*(%\w+) = (.*)$/.exec(line)).filter(Boolean).map(([, name, value]) => [name, value]));
  const storage = (type) => /^OpTypePointer StorageBuffer /.test(definitions.get(type) ?? '');
  const empty = new Set([...definitions].filter(([, value]) => /^Op(?:ConstantNull|Undef) (%\w+)$/.test(value) && storage(value.split(' ')[1])).map(([name]) => name));
  const uint = lines.map((line) => /^\s*(%\w+) = OpTypeInt 32 0$/.exec(line)?.[1]).find(Boolean);
  // Each pointer phi's shape: base and leading indices, from its incoming chains (phis among them resolved in turn).
  const phis = new Map(lines.map((line) => /^\s*(%\w+) = OpPhi (%\w+) (.*)$/.exec(line)).filter((match) => match && storage(match[2])).map(([, name, type, rest]) => [name, { type, pairs: rest.split(' ') }]));
  if (!phis.size) return text;
  const chainOf = (id) => /^OpAccessChain %\w+ (%\w+)((?: %\w+)*) (%\w+)$/.exec(definitions.get(id) ?? '');
  const shapeOf = (name, seen = new Set()) => {
    if (seen.has(name)) return null;
    seen.add(name);
    for (let i = 0; i < phis.get(name).pairs.length; i += 2) {
      const id = phis.get(name).pairs[i];
      const chain = chainOf(id);
      if (chain) return { base: chain[1], lead: chain[2] };
      if (phis.has(id)) {
        const shape = shapeOf(id, seen);
        if (shape) return shape;
      }
    }
    return null;
  };
  const shapes = new Map([...phis.keys()].map((name) => [name, shapeOf(name)]));
  const indexOf = (id, shape) => {
    const chain = chainOf(id);
    if (chain && chain[1] === shape.base && chain[2] === shape.lead) return chain[3];
    if (shapes.has(id) && shapes.get(id)?.base === shape.base && shapes.get(id)?.lead === shape.lead) return `${id}_index`;
    if (empty.has(id)) return '%phi_zero';
    return null;
  };
  const converted = new Set([...phis.keys()].filter((name) => shapes.get(name) && phis.get(name).pairs.every((id, i) => i % 2 || indexOf(id, shapes.get(name)))));
  const out = [];
  let pending = [];
  for (const line of lines) {
    const phi = /^(\s*)(%\w+) = OpPhi /.exec(line);
    if (!phi && pending.length) {
      out.push(...pending);
      pending = [];
    }
    if (phi && converted.has(phi[2])) {
      const [, indent, name] = phi;
      const { type, pairs } = phis.get(name), shape = shapes.get(name);
      out.push(`${indent}${name}_index = OpPhi ${uint} ${pairs.map((id, i) => (i % 2 ? id : indexOf(id, shape))).join(' ')}`);
      pending.push(`${indent}${name} = OpAccessChain ${type} ${shape.base}${shape.lead} ${name}_index`);
      continue;
    }
    out.push(line);
  }
  const at = out.findIndex((line) => / OpFunction /.test(line));
  out.splice(at, 0, `%phi_zero = OpConstant ${uint} 0`);
  // Null or undefined pointers go once nothing reads them: Tint rejects one even unused.
  const used = (name) => out.some((line) => !line.trimStart().startsWith(`${name} =`) && new RegExp(`${name}\\b`).test(line));
  return out.filter((line) => !(/^\s*(%\w+) = Op(?:ConstantNull|Undef) /.test(line) && empty.has(/^\s*(%\w+)/.exec(line)[1]) && !used(/^\s*(%\w+)/.exec(line)[1]))).join('\n');
}

/** The disassembled SPIR-V as Tint can convert it. */
export const forWGSL = (text) => chainPerAtomicUse(uniqueBufferTypes(replaceUndefs(replaceNaNs(replaceInfinities(wordPairTests(wideShorts(splitWideProducts(bitNaNTests(pointerPhis(text))))))))));
