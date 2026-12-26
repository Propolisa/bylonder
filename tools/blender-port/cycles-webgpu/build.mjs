// Cycles' GPU kernels as WGSL, made from Cycles' own sources and never edited by hand:
//   node tools/blender-port/cycles-webgpu/build.mjs [work directory]
// The tracked Blender's intern/cycles (work/blender of the module build, or CYCLES_SOURCE), with the lines of
// sources.mjs changed and device/ as its kernel/device/webgpu, and Open Image Denoise's own GPU kernels (the module
// build's sources of it, or OIDN_SOURCE), compiled by clang to LLVM IR as one module of all the kernels, optimized for
// size by opt with functions kept as functions, and written as a library of WGSL functions (llvm-ir.mjs, memory.mjs,
// structure.mjs, wgsl.mjs) into src/bmesh/cycles-kernels.json, which the page puts each kernel together from
// (src/render/cycles-webgpu/link.js). It takes about 20 seconds and needs clang and opt 18 (the module build's; LLVM_BIN
// names their folder). Unchanged inputs are not built again.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseModule } from './llvm-ir.mjs';
import { Memory } from './memory.mjs';
import { closureNames, OVERRIDES, rewriteFile, unmatched, usesHeader, usesNames } from './sources.mjs';
import { writeLibrary } from './wgsl.mjs';
import { FROM, link, openLibrary } from '../../../src/render/cycles-webgpu/link.js';

const here = fileURLToPath(new URL('.', import.meta.url)), root = join(here, '../../..');
const cycles = process.env.CYCLES_SOURCE ?? join(root, 'work/blender/intern/cycles');
const oidn = process.env.OIDN_SOURCE ?? join(root, 'work/wasm-build/deps', `oidn-${JSON.parse(readFileSync(join(here, '../manifest.json'), 'utf8')).modules['bmesh/bmesh.wasm'].dependencies.oidn.tag}`);
const out = process.argv[2] ?? join(root, '.tools/cycles-webgpu');
const target = join(root, 'src/bmesh/cycles-kernels.json');
// What only OptiX's denoiser needs of Cycles' kernels.
const LEFT_OUT = /^filter_color_(preprocess|flip_y)$/;
// The largest text a kernel may have, with every node type: what compilers take in a reasonable time.
const BUDGET = 1000000;

const llvm = (name, args) => execFileSync(process.env.LLVM_BIN ? join(process.env.LLVM_BIN, name) : name, args, { stdio: ['ignore', 'inherit', 'inherit'] });
const CLANG = ['-x', 'c++', '-std=c++20', '-target', 'nvptx-unknown-unknown', '-Oz', '-fno-discard-value-names', '-fno-exceptions', '-fno-rtti',
  '-ffp-contract=fast', '-fno-math-errno', '-fno-signed-zeros', '-ffinite-math-only', '-nostdinc', '-nostdinc++',
  '-Xclang', '-fpreserve-vec3-type', '-Xclang', '-disable-llvm-passes'];
const PASSES = 'internalize,globaldce,default<Oz>';
const PASSES_AGAIN = 'always-inline,globaldce,function(sroa,early-cse<memssa>,instcombine,simplifycfg,adce),deadargelim,globaldce';
// The most instructions such a function has.
const SMALL = 60;

const sha = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

function* files(folder) {
  for (const name of readdirSync(folder).sort()) {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else yield path;
  }
}

/** Cycles' kernel headers as the kernels are compiled from them, by path under intern/cycles. */
function sources() {
  const texts = new Map();
  for (const part of ['kernel', 'util']) for (const path of files(join(cycles, part))) {
    const name = relative(cycles, path).replaceAll('\\', '/');
    if (!name.endsWith('.h') || /^kernel\/device\/(?!gpu\/)/.test(name)) continue;
    const text = readFileSync(path, 'utf8');
    texts.set(name, OVERRIDES[name] ? override(name, text) : rewriteFile(name, text));
  }
  if (unmatched().length) throw Error(`rules of sources.mjs that Cycles' sources no longer have anything for:\n${unmatched().join('\n')}`);
  for (const path of files(join(here, 'device'))) texts.set(`kernel/device/webgpu/${relative(join(here, 'device'), path).replaceAll('\\', '/')}`, readFileSync(path, 'utf8'));
  for (const part of ['common', 'core', 'devices/gpu']) for (const path of files(join(oidn, part))) {
    if (path.endsWith('.h')) texts.set(`oidn/${relative(oidn, path).replaceAll('\\', '/')}`, readFileSync(path, 'utf8'));
  }
  texts.set('kernel/device/webgpu/uses.h', usesHeader(closures));
  return texts;
}

function override(name, original) {
  const [file, from] = OVERRIDES[name];
  if (sha(original) !== from) throw Error(`Cycles' ${name} changed: device/${file}, which stands in for it, must follow, then its hash in sources.mjs`);
  return readFileSync(join(here, 'device', file), 'utf8');
}

const closures = closureNames(readFileSync(join(here, 'device/closures.h'), 'utf8'));
const texts = sources();
const digest = createHash('sha256').update(JSON.stringify([CLANG, PASSES, PASSES_AGAIN, SMALL, [...texts]]));
for (const path of [...files(here)].filter((name) => name.endsWith('.mjs'))) digest.update(readFileSync(path));
const key = digest.digest('hex').slice(0, 16);
if (existsSync(target) && JSON.parse(readFileSync(target, 'utf8')).key === key) {
  console.log(`cycles-kernels.json: cached (${key})`);
  process.exit(0);
}

const src = join(out, 'src'), front = join(out, 'front.ll'), optimized = join(out, 'kernels.ll');
rmSync(src, { recursive: true, force: true });
for (const [name, text] of texts) {
  mkdirSync(dirname(join(src, name)), { recursive: true });
  writeFileSync(join(src, name), text);
}
llvm('clang', [...CLANG, '-I', join(src, 'kernel/device/webgpu/include'), '-I', src, '-I', join(src, 'oidn'), '-S', '-emit-llvm', join(src, 'kernel/device/webgpu/kernel.cpp'), '-o', front]);
// The launch's constants do not change during it, which C++ cannot say of a struct with constructors.
const ir = readFileSync(front, 'utf8').replace(/^(@kernel_params = external .*)\bglobal\b/m, '$1constant');
writeFileSync(front, ir);
const kernels = [...ir.matchAll(/^define [^@\n]*@kernel_gpu_(\w+)\(/gm)].map(([, name]) => name).filter((name) => !LEFT_OUT.test(name));
const threads = threadCounts(ir);
const TABLES = ['webgpu_atomic_members', 'webgpu_heap_members', 'webgpu_params_layout', 'webgpu_usage'];
const opt = (passes, from) => llvm('opt', ['-S', `-passes=${passes}`, `-internalize-public-api-list=${[...kernels.map((name) => `kernel_gpu_${name}`), ...TABLES].join(',')}`, from, '-o', optimized]);
opt(PASSES, front);
let { module, memory } = analysed();
// Small functions that give a value through a pointer go into their callers, where it is a value and no memory.
writeFileSync(optimized, inlined(readFileSync(optimized, 'utf8'), memory));
opt(PASSES_AGAIN, optimized);
({ module, memory } = analysed());

const library = writeLibrary(memory, module);
for (const fn of library.functions) if (fn.entry) fn.threads = threads.get(fn.name.replace(/^kernel_/, ''));
const { at, words } = library.constants;
const json = {
  key,
  functions: library.functions.map(({ entry, args, argsSize, ...fn }) => (entry ? { ...fn, entry, args } : fn)),
  helpers: [...library.helpers],
  structs: [...library.structs],
  // Each shape of private memory: what its array is of (none where its members have their own), what of it is kept free for
  // null, and the shapes whose members are in it.
  shapes: memory.classes.map(({ id, kind, quads, nullable, edges }) => ({ id, kind, ...(quads ? { quads } : {}), ...(nullable ? { nullable } : {}), ...(edges.length ? { members: edges } : {}) })),
  constants: { layout: module.globals.get('webgpu_params_layout').init.v >>> 0, at, words, size: at + words.length * 4 },
  uses: usesTable(numbers('webgpu_usage')),
};
for (const { name, argsSize } of library.functions) if (argsSize > FROM) throw Error(`${name}: ${argsSize} bytes of arguments`);
const text = JSON.stringify(json), opened = openLibrary(JSON.parse(text));
const sizes = kernels.map((name) => [name, link(opened, name).length]).sort(([, a], [, b]) => b - a);
for (const [name, size] of sizes) if (size > 100000) console.log(`${name}: ${Math.round(size / 1000)} KB of WGSL with every node type`);
const large = sizes.filter(([, size]) => size > BUDGET);
if (large.length) throw Error(`over ${BUDGET / 1000} KB: ${large.map(([name]) => name).join(', ')}`);
writeFileSync(`${target}.new`, text);
renameSync(`${target}.new`, target);
console.log(`cycles-kernels.json: ${kernels.length} kernels, ${json.functions.length} functions, ${Math.round(text.length / 1000)} KB (${key})`);

function numbers(name) {
  return module.globals.get(name).init.els.map(({ v }) => v);
}
function analysed() {
  const parsed = parseModule(readFileSync(optimized, 'utf8'));
  const members = (name, space) => parsed.globals.get(name).init.els.map(({ v }) => v).flatMap((at, i, all) => (i % 2 ? [] : [[at, all[i + 1], space]]));
  return { module: parsed, memory: new Memory(parsed, kernels.map((name) => `kernel_gpu_${name}`), {
    members: [...members('webgpu_atomic_members', 'atomics'), ...members('webgpu_heap_members', 'heap')],
  }) };
}
function inlined(text, { list, spaceOf, viewOf }) {
  const chosen = new Set(list.filter((inst) => !inst.entry && inst.fn.blocks.reduce((sum, block) => sum + block.instructions.length, 0) <= SMALL
    && inst.fn.params.some((param) => param.type.k === 'ptr' && spaceOf.call(memory, inst, param) === 'private' && viewOf.call(memory, inst, param) === null)).map(({ fn }) => fn.name));
  return text.replace(/^define .*?@("[^"]+"|[\w.$]+)\(.*$/gm, (line, name) => (chosen.has(name) ? line.replace(/ #(\d+)( [^{]*)?\{$/, ' alwaysinline #$1$2{') : line))
    .replace(/^(attributes #\d+ = \{.*?)\bnoinline /gm, '$1');
}
// Each entry's workgroup size, from its annotation (kernel.cpp WEBGPU_KERNEL).
function threadCounts(text) {
  const strings = new Map([...text.matchAll(/^@([\w.]+) = private unnamed_addr constant \[\d+ x i8\] c"webgpu_threads=(\d+)\\00"/gm)].map(([, name, count]) => [name, Number(count)]));
  const [, list] = /^@llvm\.global\.annotations = .*?\[(.*)\], section/m.exec(text);
  return new Map([...list.matchAll(/\{ ptr @kernel_gpu_(\w+), ptr @([\w.]+),/g)].map(([, kernel, string]) => [kernel, strings.get(string)]));
}
// Where KernelData has each thing kernels are put together for, and the bits of the word that say so: the SVM node types
// in the order it counts them, then sources.mjs' USES.
function usesTable([svm, ...others]) {
  const nodes = nodeTypes().map((name, i) => ({ name, at: svm + 4 * i, mask: -1 }));
  return [...nodes, ...usesNames(closures).map((name, i) => ({ name, at: others[i * 2], mask: others[i * 2 + 1] }))];
}
function nodeTypes() {
  return [...texts.get('kernel/svm/node_types_template.h').matchAll(/^SHADER_NODE_TYPE(_DERIVATIVE)?\((\w+)\)/gm)]
    .flatMap(([, derivative, name]) => (derivative ? [name, `${name}_DERIVATIVE`] : [name]));
}
