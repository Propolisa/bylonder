// tools/cycles-webgpu's IR and SPIR-V passes on small inputs: 64-bit and narrow integers as 32-bit ones, a load merged
// across a buffer and a local split again, private stacks with disjoint lifetimes merged, one-element vectors as
// scalars, kernel arguments and module constants given their address spaces, SPIR-V rewritten as Tint takes it, and
// the checker's findings.
import assert from 'node:assert/strict';
import { checkIR } from '../tools/cycles-webgpu/check-ir.mjs';
import { legalizeI64 } from '../tools/cycles-webgpu/legalize-i64.mjs';
import { legalizeNarrow } from '../tools/cycles-webgpu/legalize-narrow.mjs';
import { chooseInlining } from '../tools/cycles-webgpu/inlining.mjs';
import { bindTextures } from '../tools/cycles-webgpu/textures.mjs';
import { heapArguments } from '../tools/cycles-webgpu/heap-arguments.mjs';
import { dynamicWordGEPs, flatStructGEPs, structTypes, wordGEPs, wordLocalGEPs, wordLocals } from '../tools/cycles-webgpu/word-geps.mjs';
import { boolSplats, constantGlobals, dynamicLanes, mergeAllocas, nullTests, retarget, scalarizeSingleVectors, workgroupSizes } from '../tools/cycles-webgpu/retarget.mjs';
import { forWGSL, kernelLayout, wideShorts } from '../tools/cycles-webgpu/spirv-wgsl.mjs';

const lines = (...text) => text.join('\n');
const noType = (text, type) => !new RegExp(`(?<![\\w.%"])${type}\\b`).test(text);

const wide = legalizeI64(lines(
  'define void @f(ptr addrspace(1) %p) {',
  '  %1 = load i64, ptr addrspace(1) %p, align 8',
  '  %2 = lshr i64 %1, 32',
  '  %3 = trunc i64 %2 to i32',
  '  %4 = and i64 %1, 4294967297',
  '  %5 = icmp eq i64 %4, 0',
  '  ret void',
  '}',
));
assert.ok(noType(wide, 'i64'), `no 64-bit integers left:\n${wide}`);
assert.match(wide, /%1 = load i32, ptr addrspace\(1\) %p, align 4/);
assert.match(wide, /%"1\.hi" = load i32/);
assert.throws(() => legalizeI64('  %1 = mul i64 %a, %b'), /legalize-i64/);

const narrow = legalizeNarrow(lines(
  '  %p2 = getelementptr inbounds i8, ptr addrspace(1) %o, i32 146',
  '  %1 = load i16, ptr addrspace(1) %p2, align 2',
  '  %2 = zext i16 %1 to i32',
  '  %3 = and i16 %1, 1',
));
assert.ok(noType(narrow, 'i16'), `no 16-bit integers left:\n${narrow}`);
assert.match(narrow, /getelementptr inbounds i8, ptr addrspace\(1\) %o, i32 144/);
assert.match(narrow, /lshr i32 %"?1\.word"?, 16/);

const split = retarget(lines(
  'target triple = "nvptx"',
  'define void @kernel_gpu_k(ptr addrspace(1) %g) {',
  '  %s = alloca [4 x i32], align 4',
  '  %c = addrspacecast ptr addrspace(1) %g to ptr',
  '  %b = icmp eq i32 0, 0',
  '  %p = select i1 %b, ptr %c, ptr %s',
  '  %v = load i32, ptr %p, align 4',
  '  ret void',
  '}',
), (name) => name.startsWith('kernel_gpu_'));
assert.match(split, /spir_kernel void @kernel_gpu_k/);
assert.match(split, /%v\.a = load i32, ptr addrspace\(1\) %g, align 4/);
assert.match(split, /%v = select i1 %b, i32 %v\.a, i32 %v\.b/);

const stacks = mergeAllocas(lines(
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
));
assert.match(stacks, /%b = getelementptr inbounds \[192 x i32\], ptr %a, i32 0/);

const scalars = scalarizeSingleVectors(lines(
  '  %a = load <1 x float>, ptr %p, align 4',
  '  %b = shufflevector <1 x float> %a, <1 x float> poison, <3 x i32> zeroinitializer',
));
assert.ok(!scalars.includes('<1 x'), scalars);
assert.match(scalars, /%b = insertelement <3 x float> %b\.lane1, float %a, i64 2/);

const kernel = heapArguments(lines(
  'define void @kernel_gpu_k(ptr noundef %data, ptr noundef %heap, ptr noundef %offsets, ptr noundef %atomics, ptr noundef %state, ptr noundef %render_buffer, ptr noundef %indices, ptr noundef byval(%struct.K) align 4 %film, i32 noundef %size) #0 {',
  '  %a = load i32, ptr %indices, align 4',
  '  %b = load i32, ptr %film, align 4',
  '  ret void',
  '}',
));
assert.match(kernel, /ptr addrspace\(1\) noundef %state, i32 noundef %"render_buffer\.offset", i32 noundef %"indices\.offset", ptr addrspace\(1\) noundef align 4 %film, i32 noundef %size\)/);
assert.match(kernel, /%"render_buffer\.at" = getelementptr i32, ptr addrspace\(1\) %atomics, i32 %"render_buffer\.offset"/);
assert.match(kernel, /%"indices\.at" = getelementptr i32, ptr addrspace\(1\) %heap, i32 %"indices\.offset"/);
assert.match(kernel, /%a = load i32, ptr %"indices\.flat"/);
assert.match(kernel, /%b = load i32, ptr %"film\.flat"/);

const sized = workgroupSizes(lines(
  '@.str = private unnamed_addr constant [19 x i8] c"webgpu_threads=256\\00", section "llvm.metadata"',
  '@llvm.global.annotations = appending global [1 x { ptr, ptr, ptr, i32, ptr }] [{ ptr, ptr, ptr, i32, ptr } { ptr @kernel_gpu_k, ptr @.str, ptr @.str, i32 1, ptr null }], section "llvm.metadata"',
  'define void @kernel_gpu_k(ptr noundef %0) #0 {',
  '  ret void',
  '}',
));
assert.doesNotMatch(sized, /llvm\.metadata/);
assert.match(sized, /@kernel_gpu_k\(ptr noundef %0\) #0 !reqd_work_group_size (!\d+) \{[\s\S]*\1 = !\{i32 256, i32 1, i32 1\}/);

const body = (lines, call) => [...Array(lines).keys()].map((i) => (i ? `  %${i} = add i32 %0, ${i}` : `  ${call}`)).join('\n');
const inlining = chooseInlining([
  `define void @kernel_gpu_k(ptr %0) {\n${body(2, 'call void @p(ptr %0)')}\n}`,
  `define internal void @p(ptr %0) {\n${body(3, Array(50).fill('call i32 @h(i32 1)').join('\n  '))}\n}`,
  `define internal i32 @h(i32 %0) {\n${body(80, '%x = add i32 0, 0')}\n}`,
  `define internal i32 @t(i32 %0) {\n${body(5, '%x = add i32 0, 0')}\n}`,
].join('\n'));
assert.match(inlining, /define internal void @p\(ptr %0\) alwaysinline \{/);
assert.match(inlining, /define internal i32 @h\(i32 %0\) noinline \{/);
assert.match(inlining, /define internal i32 @t\(i32 %0\) \{/);

const typed = wordGEPs(lines(
  '  %a = getelementptr inbounds i8, ptr addrspace(1) %p, i32 32',
  '  %b = load <4 x float>, ptr addrspace(1) %a, align 16',
  '  %c = getelementptr i8, ptr addrspace(1) %p, i32 8',
  '  %d = getelementptr i8, ptr addrspace(1) %p, i32 6',
  '  %e = getelementptr i8, ptr %q, i32 8',
));
assert.match(typed, /%a = getelementptr inbounds <4 x float>, ptr addrspace\(1\) %p, i32 2/);
assert.match(typed, /%c = getelementptr <4 x float>, ptr addrspace\(1\) %p, i32 0, i32 2/);
assert.match(typed, /%d = getelementptr i8, ptr addrspace\(1\) %p, i32 6/);
assert.match(typed, /%e = getelementptr i32, ptr %q, i32 2/);

const structs = structTypes('%struct.O = type <{ [4 x float], float, i16, i16, i32 }>');
const flat = flatStructGEPs(lines('  %a = getelementptr inbounds %struct.O, ptr addrspace(1) %p, i32 %i, i32 4', '  %b = getelementptr inbounds %struct.O, ptr %l, i32 2'), structs);
assert.match(flat, /%"a\.words" = mul i32 %i, 7\n\s*%"a\.index" = add i32 %"a\.words", 6\n\s*%a = getelementptr inbounds i32, ptr addrspace\(1\) %p, i32 %"a\.index"/);
assert.match(flat, /%b = getelementptr inbounds i32, ptr %l, i32 14/);
assert.match(wordLocals('  %s = alloca %struct.O, align 1', structs), /%s = alloca \[2 x <4 x float>\], align 16/);
const lanes = wordLocalGEPs(lines('  %l = alloca [2 x <4 x float>], align 16', '  %a = load <4 x float>, ptr %l, align 16', '  %f = getelementptr inbounds float, ptr %l, i32 5', '  %g = load float, ptr %f, align 4'));
assert.match(lanes, /%"lane\.0" = getelementptr inbounds \[2 x <4 x float>\], ptr %l, i32 0, i32 0\n\s*%a = load <4 x float>, ptr %"lane\.0"/);
assert.match(lanes, /%f = getelementptr inbounds \[2 x <4 x float>\], ptr %l, i32 0, i32 1, i32 1/);
assert.match(dynamicWordGEPs(lines('  %o = select i1 %c, i32 8, i32 16', '  %g = getelementptr i8, ptr addrspace(1) %p, i32 %o')), /%"words\.0" = select i1 %c, i32 2, i32 4\n\s*%g = getelementptr i32, ptr addrspace\(1\) %p, i32 %"words\.0"/);

const splat = boolSplats(lines('  %i = insertelement <3 x i1> poison, i1 %s, i64 0', '  %v = shufflevector <3 x i1> %i, <3 x i1> poison, <3 x i32> zeroinitializer'));
assert.match(splat, /%v = icmp ne <3 x i32> %v\.spread, zeroinitializer/);
assert.doesNotMatch(splat, /insertelement <3 x i1>/);

const laned = dynamicLanes(lines('  %r = insertelement <3 x float> %v, float %x, i32 %i', '  %e = extractelement <3 x float> %v, i32 %j'));
assert.match(laned, /%r = insertelement <3 x float> %r\.with1, float %r\.set2, i32 2/);
assert.match(laned, /%e = select i1 %e\.is2, float %e\.lane2, float %e\.pick1/);

const textured = bindTextures(lines(
  'define void @kernel_gpu_k(ptr %0, ptr %1, ptr %2, ptr %3, ptr %4, i32 %6) #0 {',
  '  %c = tail call <4 x float> @webgpu_texture_read_1_linear(<4 x float> noundef %x) #5',
  '  ret void',
  '}',
  'declare <4 x float> @webgpu_texture_read_1_linear(<4 x float>)',
));
assert.match(textured, /ptr %4, target\("spirv\.Image"[^)]*\) %"texture\.0"[\s\S]*target\("spirv\.Sampler"\) %"sampler\.linear", i32 %6\)/);
assert.match(textured, /%c = call <4 x float> @_Z11read_imagef20ocl_image2d_array_ro11ocl_samplerDv4_f\([^)]*\) %"texture\.1", target\("spirv\.Sampler"\) %"sampler\.linear", <4 x float> %x\)/);
assert.doesNotMatch(textured, /webgpu_texture_read/);

const tables = constantGlobals('@t = internal constant [2 x i32] [i32 1, i32 2]\n@t.1 = internal constant i32 0\n  %1 = getelementptr [2 x i32], ptr @t, i32 0');
assert.match(tables, /@t = internal addrspace\(4\) constant/);
assert.match(tables, /ptr addrspacecast \(ptr addrspace\(4\) @t to ptr\), i32 0/);

assert.deepEqual(kernelLayout(lines(
  '%k = OpExtInst %void %r Kernel %f %n %uint_3 %uint_0 %a',
  '%w = OpExtInst %void %r PropertyRequiredWorkgroupSize %k %uint_256 %uint_1 %uint_1',
  '%b = OpExtInst %void %r ArgumentStorageBuffer %k %uint_0 %uint_0 %uint_0 %i',
  '%n = OpString "render_buffer.offset"',
  '%j = OpExtInst %void %r ArgumentInfo %n',
  '%p = OpExtInst %void %r ArgumentPodUniform %k %uint_12 %uint_0 %uint_1 %uint_4 %uint_4 %j',
)), {
  workgroupSize: [256, 1, 1], kernelData: 0, heap: null, offsets: null, atomics: null, stateOffsets: null,
  textures: [null, null, null, null], samplers: [null, null], uniform: 1, args: [null, { name: 'render_buffer.offset', kind: 'pod', uniformOffset: 4 }],
});

const spirv = forWGSL(lines(
  '%uint = OpTypeInt 32 0',
  '%float = OpTypeFloat 32',
  '%bool = OpTypeBool',
  '%inf = OpConstant %float 0x1p+128',
  '%undef = OpUndef %float',
  '%nan = OpConstant %float 0x1.8p+128',
  '%main = OpFunction %void None %fn',
  '%x = OpFOrdEqual %bool %y %inf',
  '%m = OpExtInst %float %glsl FMin %y %inf',
  '%s = OpSelect %float %c %y %nan',
  '%d = OpFMul %float %y %nan',
));
assert.ok(!spirv.includes('0x1p+128') && !spirv.includes('OpUndef'), spirv);
assert.match(spirv, /%x = OpIEqual %bool %inf_bits_0 %uint_bits_7f800000/);
assert.match(spirv, /%inf = OpConstant %float 0x1\.fffffep\+127/);
assert.match(spirv, /%m = OpExtInst %float %glsl FMin %y %inf/);
assert.match(spirv, /%nan = OpConstant %float 0x0p\+0/);
assert.match(spirv, /%s = OpCopyObject %float %y/);
assert.match(spirv, /%d = OpFMul %float %y %nan/);

const problems = checkIR('define void @f() {\n  %x = add i64 1, 2\n  store ptr %y, ptr %z, align 4\n  ret void\n}\n');
assert.deepEqual(problems, ['f: 64-bit integers', 'f: a pointer stored to memory']);

const heapAtomic = checkIR(lines(
  'define spir_kernel void @kernel_gpu_k(ptr addrspace(1) %d, ptr addrspace(1) %heap, ptr addrspace(1) %o, ptr addrspace(1) %atomics) {',
  '  %a = getelementptr inbounds i32, ptr addrspace(1) %heap, i32 4',
  '  %r = call spir_func i32 @_Z10atomic_addPU3AS1Vii(ptr addrspace(1) %a, i32 1)',
  '  %b = getelementptr inbounds i32, ptr addrspace(1) %atomics, i32 4',
  '  %s = call spir_func i32 @_Z10atomic_addPU3AS1Vii(ptr addrspace(1) %b, i32 1)',
  '  ret void',
  '}',
));
assert.deepEqual(heapAtomic, ['kernel_gpu_k: an atomic on the heap (%a): its argument belongs in the atomics buffer']);

const nulls = nullTests(lines(
  'define spir_kernel void @kernel_gpu_k(ptr addrspace(1) %0, ptr addrspace(1) %1, i32 noundef %5, i32 noundef %6) {',
  '  %a = getelementptr i32, ptr addrspace(1) %1, i32 %5',
  '  %b = getelementptr inbounds i32, ptr addrspace(1) %a, i32 %6',
  '  %t = icmp eq ptr addrspace(1) %b, addrspacecast (ptr null to ptr addrspace(1))',
  '  %u = icmp ne ptr addrspace(1) %0, null',
  '}',
));
assert.match(nulls, /%t = icmp eq i32 %5, 0/);
assert.match(nulls, /%u = icmp eq i32 0, 0/);

const widened = wideShorts(lines('%uint = OpTypeInt 32 0', '%ushort = OpTypeInt 16 0', '%ushort_1 = OpConstant %ushort 1', '%f = OpFunction %void None %t', '%v = OpUConvert %ushort %x', '%c = OpSGreaterThanEqual %bool %v %ushort_1'));
assert.doesNotMatch(widened, /OpTypeInt 16/);
assert.match(widened, /%v = OpBitwiseAnd %uint %x %short_mask/);
assert.match(widened, /%c = OpSGreaterThanEqual %bool %short_down_0 %short_down_1/);
