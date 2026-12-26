// LLVM IR to WGSL as Cycles' WebGPU kernels are made (tools/blender-port/cycles-webgpu): a small kernel
// (fixtures/cycles/webgpu-kernel.cpp) with what Cycles' have, and how it reads as WGSL.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseModule } from '../tools/blender-port/cycles-webgpu/llvm-ir.mjs';
import { Memory } from '../tools/blender-port/cycles-webgpu/memory.mjs';
import { writeLibrary } from '../tools/blender-port/cycles-webgpu/wgsl.mjs';
import { closureNames, rewriteFile } from '../tools/blender-port/cycles-webgpu/sources.mjs';
import { link, openLibrary } from '../src/render/cycles-webgpu/link.js';

const module = parseModule(readFileSync(new URL('./fixtures/cycles/webgpu-kernel.ll', import.meta.url), 'utf8'));
// Its constants: pointers into the scene, the heap and the atomics buffer, then a setting.
const memory = new Memory(module, ['kernel_gpu_shade'], { members: [[4, 4, 'heap'], [8, 4, 'atomics']] });
const { functions, helpers, structs, constants } = writeLibrary(memory, module);
functions.find(({ entry }) => entry).threads = 64;
const library = openLibrary({
  functions, helpers: [...helpers], structs: [...structs], constants: { size: 32 + constants.words.length * 4 },
  shapes: memory.classes.map(({ id, kind, quads, nullable, edges }) => ({ id, kind, quads, nullable, members: edges.length ? edges : undefined })),
});
const plain = link(library, 'shade', new Set()), extra = link(library, 'shade', new Set(['EXTRA']));
const has = (text, pattern, why) => assert.match(text, pattern, `${why}:\n${text}`);

has(plain, /D: array<vec4i>[\s\S]*H: array<i32>[\s\S]*A: array<atomic<u32>>/, 'each pointer of the constants reaches its own buffer');
has(plain, /H\[_a \+ u32\(_d\)\]/, "a kernel's pointer argument is an offset into the heap");
has(plain, /atomicAdd\(&A\[u32\(P\[0\]\.z\) \+ 3u\], u32\(1\)\)/, 'a counter is added to atomically');
has(plain, /var<private> m\d+: array<f32, \d+>;/, "a local struct's members are arrays of their own type");
assert.doesNotMatch(plain, /array<i32, 1[7-9]|ptr<|\bgo\b/, 'no struct is an array of words, no pointer is passed, no jump needs a flag');
assert.equal(plain.match(/^ *loop \{$/gm).length, 3, 'loops stay loops, one in the function called');
has(plain, /switch \(i32\(_\w+\)\) \{\n\s+case 0: \{[\s\S]*case 1, 2: \{/, 'a switch stays a switch');
// What only some scenes need is there only for them, with the function only it calls.
const sums = (text) => text.match(/^fn \w*sum\w*\(/gm).length;
assert.deepEqual([sums(plain), sums(extra)], [1, 2], 'the sum over the scene is only in kernels of scenes that use EXTRA');
assert.ok(!plain.includes('case 7:') || !/case 7: \{\n\s+if/.test(plain), 'and so is its case');
assert.equal(link(library, 'shade', new Set()), plain, 'the same scene gives the same text, which the browser has compiled');
// A struct's pointer given to a function that reaches its members by bytes, as clang's optimizer writes it: the function
// reads what its caller wrote, not values after the first member's (a subsurface hit's transform was lost so).
const reaching = parseModule(`
%struct.Pair = type { <4 x float>, <4 x float> }
@kernel_params = external constant <4 x float>
define internal float @second(ptr %pair) {
  %at = getelementptr inbounds i8, ptr %pair, i32 16
  %row = load <4 x float>, ptr %at, align 16
  %x = extractelement <4 x float> %row, i64 0
  ret float %x
}
define void @kernel_gpu_pair(ptr %render_buffer, <4 x float> %value) {
  %pair = alloca %struct.Pair, align 16
  %a = getelementptr inbounds %struct.Pair, ptr %pair, i32 0, i32 0
  store <4 x float> %value, ptr %a, align 16
  %b = getelementptr inbounds %struct.Pair, ptr %pair, i32 0, i32 1
  store <4 x float> %value, ptr %b, align 16
  %x = call float @second(ptr %pair)
  store float %x, ptr %render_buffer, align 4
  ret void
}
`);
const pair = writeLibrary(new Memory(reaching, ['kernel_gpu_pair'], { members: [] }), reaching).functions.map(({ text }) => text).join('\n');
const [, read] = /fn second[\s\S]*?(m\d+)/.exec(pair);
assert.equal(pair.split(/^fn /m).find((text) => text.startsWith('kernel_pair') || text.includes('second(')).match(new RegExp(`\\b${read}(?:_put\\w*\\(|\\[)`, 'g'))?.length, 2, `both members are written where the function reads:\n${pair}`);

// Open Image Denoise's kernels: an image's pixels are bytes apart, which are whole words, and in the render buffer; its
// tensors are halves, two to a word; and a workgroup's memory is as large as the kernel's own array.
const denoising = parseModule(`
@kernel_params = external constant <4 x float>
@sums = internal addrspace(3) global [6 x i32] undef, align 4
declare i32 @webgpu_pack_halves(<2 x float>)
declare <2 x float> @webgpu_unpack_halves(i32)
define void @kernel_gpu_pixel(ptr %image_input, ptr %tensor, i32 %row, i32 %bytes) {
  %offset = mul i32 %row, %bytes
  %at = getelementptr inbounds i8, ptr %image_input, i32 %offset
  %x = load float, ptr %at, align 4
  %red = insertelement <2 x float> undef, float %x, i64 0
  %pair = insertelement <2 x float> %red, float %x, i64 1
  %halves = call i32 @webgpu_pack_halves(<2 x float> %pair)
  store i32 %halves, ptr %tensor, align 4
  %sum = getelementptr inbounds [6 x i32], ptr addrspace(3) @sums, i32 0, i32 %row
  store i32 %halves, ptr addrspace(3) %sum, align 4
  ret void
}
define void @kernel_gpu_unpacked(ptr %tensor, ptr %image_output) {
  %halves = load i32, ptr %tensor, align 4
  %pair = call <2 x float> @webgpu_unpack_halves(i32 %halves)
  %x = extractelement <2 x float> %pair, i64 1
  store float %x, ptr %image_output, align 4
  ret void
}
`);
const denoiser = writeLibrary(new Memory(denoising, ['kernel_gpu_pixel', 'kernel_gpu_unpacked'], { members: [] }), denoising);
for (const fn of denoiser.functions) fn.threads = 64;
const [pixel, unpacked] = ['pixel', 'unpacked'].map((name) => link(openLibrary({ functions: denoiser.functions, helpers: [...denoiser.helpers], structs: [], shapes: [], constants: { size: 16 } }), name));
has(pixel, /atomicLoad\(&A\[[^\]]*>> 2u/, "bytes from one pixel of the render buffer to another's are taken as words");
has(pixel, /let (_\w+) = w_pack_halves2f\(vec2f\(.*\n\s*H\[\w+\] = \1;/, 'a pair of halves is one word');
has(pixel, /var<workgroup> W: array<atomic<i32>, 6>;/, 'its workgroup array is its own');
has(unpacked, /atomicStore\(&A\[\w+\], bitcast<u32>\(w_unpack_halvesi\(H\[\w+\]\)\.y\)\)/, 'a tensor is unpacked into the render buffer');

// The changes the kernels make to Cycles' sources before they are compiled (sources.mjs): what a scene can do without is
// tested as a constant, and never in a way that changes what a scene with it renders.
const flat = (text) => text.replace(/\s+/g, ' ').trim();
const rewritten = (name, text) => flat(rewriteFile(name, text));

// Cases that share a body are left out only where the scene has none of them: a test between them would take GGX on
// into Beckmann's (blurred glossy reflections were lost so).
const blur = `ccl_device_noinline void bsdf_blur(int type)
{
  switch (type) {
    case CLOSURE_BSDF_MICROFACET_GGX_ID:
    case CLOSURE_BSDF_MICROFACET_GGX_GLASS_ID:
    case CLOSURE_BSDF_MICROFACET_BECKMANN_ID:
      bsdf_microfacet_blur(sc, roughness);
      break;
    case CLOSURE_BSDF_DIFFUSE_ID:
      diffuse();
      break;
  }
}
`;
assert.match(rewritten('kernel/closure/bsdf.h', blur),
  /case CLOSURE_BSDF_MICROFACET_GGX_ID: case CLOSURE_BSDF_MICROFACET_GGX_GLASS_ID: case CLOSURE_BSDF_MICROFACET_BECKMANN_ID: if \(!\(webgpu_uses_GGX \|\| webgpu_uses_BECKMANN\)\) \{ break; \} bsdf_microfacet_blur/);
assert.match(rewritten('kernel/closure/bsdf.h', blur), /case CLOSURE_BSDF_DIFFUSE_ID: diffuse\(\);/, 'a diffuse closure is always in');

// A masked type keeps its value, which some compare further.
const curve = rewritten('kernel/geom/curve.h', 'if ((sd->type & PRIMITIVE_CURVE) == PRIMITIVE_CURVE_RIBBON) {}');
assert.equal(curve, 'if (((webgpu_uses_bvh_have_curves ? (sd->type & PRIMITIVE_CURVE) : 0)) == PRIMITIVE_CURVE_RIBBON) {}');
// A macro is another file's text, and stays as it is.
assert.equal(rewritten('kernel/svm/types.h', '#define IS_PORTAL(sd) (sd->type == CLOSURE_BSDF_RAY_PORTAL_ID)'), '#define IS_PORTAL(sd) (sd->type == CLOSURE_BSDF_RAY_PORTAL_ID)');
// KernelData still decides where a kernel has the part.
assert.equal(rewritten('kernel/light/sample.h', 'if (kernel_data.integrator.use_light_tree) {}'), 'if ((webgpu_uses_integrator_use_light_tree ? kernel_data.integrator.use_light_tree : 0)) {}');

// The host's bits of a scene's BSDF parts and the kernels' names of them are one list.
const header = readFileSync(new URL('../tools/blender-port/cycles-webgpu/device/closures.h', import.meta.url), 'utf8');
const names = closureNames(header);
assert.ok(names.length <= 32 && new Set(names).size === names.length, 'a bit of a word each');
for (const [, name] of rewriteFile('kernel/closure/bsdf.h', blur).matchAll(/webgpu_uses_(\w+)/g)) assert.ok(names.includes(name), `${name} has a bit`);
console.log(`LLVM IR to WGSL: a kernel of ${plain.length} characters, ${extra.length} for a scene that uses more`);
