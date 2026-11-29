// tools/cycles-webgpu's IR passes on small IR: 64-bit integers as word pairs, a load merged across a buffer and a local
// split again, private stacks with disjoint lifetimes merged, and the checker's findings.
import assert from 'node:assert/strict';
import { checkIR } from '../tools/cycles-webgpu/check-ir.mjs';
import { legalizeI64 } from '../tools/cycles-webgpu/legalize-i64.mjs';
import { mergeAllocas, retarget } from '../tools/cycles-webgpu/retarget.mjs';

const wide = legalizeI64([
  'define void @f(ptr addrspace(1) %p) {',
  '  %1 = load i64, ptr addrspace(1) %p, align 8',
  '  %2 = lshr i64 %1, 32',
  '  %3 = trunc i64 %2 to i32',
  '  %4 = and i64 %1, 4294967297',
  '  %5 = icmp eq i64 %4, 0',
  '  ret void',
  '}',
].join('\n'));
assert.ok(!/(?<![\w.%"])i64\b/.test(wide), `no 64-bit integers left:\n${wide}`);
assert.match(wide, /%1 = load i32, ptr addrspace\(1\) %p, align 4/);
assert.match(wide, /%"1\.hi" = load i32/);
assert.match(wide, /%3 = add i32 %"2", 0|%3 = add i32 %2, 0/);
assert.match(wide, /%"4" = and i32 %1, 1|%4 = and i32 %1, 1/);
assert.throws(() => legalizeI64('  %1 = mul i64 %a, %b'), /legalize-i64/);

const split = retarget([
  'target triple = "nvptx"',
  'define void @kernel_k(ptr addrspace(1) %g) {',
  '  %s = alloca [4 x i32], align 4',
  '  %c = addrspacecast ptr addrspace(1) %g to ptr',
  '  %b = icmp eq i32 0, 0',
  '  %p = select i1 %b, ptr %c, ptr %s',
  '  %v = load i32, ptr %p, align 4',
  '  ret void',
  '}',
].join('\n'), ['kernel_k']);
assert.match(split, /spir_kernel void @kernel_k/);
assert.match(split, /%v\.a = load i32, ptr addrspace\(1\) %g, align 4/);
assert.match(split, /%v = select i1 %b, i32 %v\.a, i32 %v\.b/);

const stacks = mergeAllocas([
  'define void @f() {',
  '  %a = alloca [192 x i32], align 4',
  '  %b = alloca [192 x i32], align 4',
  '  call void @llvm.lifetime.start.p0(i64 768, ptr %a)',
  '  store i32 1, ptr %a, align 4',
  '  call void @llvm.lifetime.end.p0(i64 768, ptr %a)',
  '  call void @llvm.lifetime.start.p0(i64 768, ptr %b)',
  '  store i32 2, ptr %b, align 4',
  '  call void @llvm.lifetime.end.p0(i64 768, ptr %b)',
  '  ret void',
  '}',
].join('\n'));
assert.match(stacks, /%b = getelementptr inbounds \[192 x i32\], ptr %a, i32 0/);

const problems = checkIR('define void @f() {\n  %x = add i64 1, 2\n  store ptr %y, ptr %z, align 4\n  ret void\n}\n');
assert.deepEqual(problems, ['f: 64-bit integers', 'f: a pointer stored to memory']);
