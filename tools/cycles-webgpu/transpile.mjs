// Cycles' GPU kernels to WGSL, regenerated from Cycles' own sources, never edited by hand:
//   sources  Cycles' kernel/ and util/ copied to .tools/cycles-webgpu/src with rewrite.mjs, plus device/ as
//            kernel/device/webgpu;
//   front    clang compiles device/kernel.cpp (every kernel of kernel/device/gpu/kernel.h) as plain C++20 with flat
//            pointers to unoptimized LLVM IR (.tools/llvm);
//   then for each kernel (CYCLES_KERNELS: a comma-separated list of names, else all), each step's failure noted and
//   the next kernel taken:
//     ir     the kernel alone, its pointer arguments global, optimized with address spaces inferred, retargeted to spir,
//            legalized (64-bit, narrow integers, atomics) and checked (check-ir.mjs);
//     spirv  clspv (.tools/clspv-main, in WSL on Windows) to Vulkan SPIR-V, rewritten as Tint takes it and validated;
//     wgsl   Tint to WGSL (.tools/tint when built, else Babylon's twgsl);
//   and a table of each kernel's furthest step, sizes and first error, as .tools/cycles-webgpu/kernels.json.
//   node tools/cycles-webgpu/transpile.mjs [steps...]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicsToBuiltins, lowerAtomics } from './atomics.mjs';
import { checkIR } from './check-ir.mjs';
import { legalizeI64 } from './legalize-i64.mjs';
import { legalizeNarrow } from './legalize-narrow.mjs';
import { chooseInlining } from './inlining.mjs';
import { contextParameters } from './context.mjs';
import { markWholeLocals, wholeLocalArguments } from './whole-locals.mjs';
import { bindTextures } from './textures.mjs';
import { heapArguments } from './heap-arguments.mjs';
import { dynamicWordGEPs, flatStructGEPs, sharedLocals, structTypes, wordGEPs, wordLocalGEPs, wordLocals, wordPointerChoices } from './word-geps.mjs';
import { boolSplats, constantGlobals, dynamicLanes, nullablePointers, wideVectorLocals, perFunction, retarget, workgroupSizes } from './retarget.mjs';
import { rewriteFile } from './rewrite.mjs';
import { forWGSL, kernelLayout } from './spirv-wgsl.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const tools = fileURLToPath(new URL('../../.tools/', import.meta.url));
const out = join(tools, 'cycles-webgpu');
const src = join(out, 'src');
// Cycles' sources: the tracked Blender's own (intern/cycles at the manifest's tag, whose KernelData the module's Cycles
// has), its kernel/ and util/ in .tools/cycles-src/blender-<tag>; or a folder given as CYCLES_SOURCE.
const wanted = process.argv.slice(2);
const { blender: TAG } = JSON.parse(readFileSync(join(here, '../blender-port/manifest.json'), 'utf8'));
const cycles = process.env.CYCLES_SOURCE ?? join(tools, `cycles-src/blender-${TAG}`);
const steps = wanted.length ? wanted : ['sources', 'front', 'ir', 'spirv', 'wgsl', 'chrome'];
const ENTRY = join(src, 'kernel/device/webgpu/kernel.cpp');
const FRONT = join(out, 'kernels.front.ll'), FRONT_BITCODE = join(out, 'kernels.front.bc');
// Each kernel's own arguments, by name and kind (heap-arguments.mjs), for its launch layout.
const ARGUMENTS = join(out, 'kernels.arguments.json');
// CYCLES_FEATURES: the scene's kernel features (Cycles' KERNEL_FEATURE_* mask), compiled in alone, as Cycles' adaptive
// compilation does for CUDA and HIP; unset, every feature.
const FEATURES = process.env.CYCLES_FEATURES ? [`-D__KERNEL_FEATURES__=${BigInt(process.env.CYCLES_FEATURES)}ULL`] : [];
// CYCLES_SVM_USAGE: a scene's KernelData (its bytes, as the device uploads them), whose svm_usage (at byte 2112, an int
// per node type) names the node types the scene's shaders use: the kernels' node interpreter keeps only those.
const SVM_USAGE_OFFSET = 2112;
function svmNodes() {
  if (!process.env.CYCLES_SVM_USAGE) return [];
  const data = readFileSync(process.env.CYCLES_SVM_USAGE);
  const usage = new Int32Array(data.buffer.slice(data.byteOffset + SVM_USAGE_OFFSET, data.byteOffset + data.length));
  return [`-DWEBGPU_SVM_NODES=${[...usage.keys()].filter((node) => usage[node]).join(',')}`];
}
FEATURES.push(...svmNodes());
const CLANG_ARGS = ['-x', 'c++', '-std=c++20', '-target', 'nvptx', '-O2', '-fno-discard-value-names', '-fno-exceptions', '-fno-rtti', '-ffp-contract=fast',
  '-nostdinc', '-nostdinc++', '-I', join(src, 'kernel/device/webgpu/include'), '-I', src, ...FEATURES];
// LLVM's release build of the version versions.json pins (.tools/llvm, or CYCLES_LLVM's bin folder): clspv reads its IR.
const WINDOWS = process.platform === 'win32';
const llvm = (name) => join(process.env.CYCLES_LLVM ?? join(tools, 'llvm/bin'), WINDOWS ? `${name}.exe` : name);
// Extra flags for a step, space-separated in an environment variable (CYCLES_OPT_FLAGS, CYCLES_CLSPV_FLAGS).
const EXTRA = (name) => process.env[name]?.split(' ').filter(Boolean) ?? [];
// The longest one tool may take on one kernel (CYCLES_STEP_SECONDS), so a slow kernel fails its step and the batch goes on.
const STEP_SECONDS = Number(process.env.CYCLES_STEP_SECONDS ?? 900);
const files_ = (kernel) => Object.fromEntries(['ll', 'inferred.ll', 'spv', 'spvasm', 'wgsl', 'json'].map((e) => [e, join(out, `${kernel}.${e}`)]));

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else yield path;
  }
}

// Blender's intern/cycles/{kernel,util} at the tag, fetched once (a shallow sparse clone, then just the two folders).
function fetchCycles() {
  const clone = `${cycles}.git`;
  rmSync(clone, { recursive: true, force: true });
  const git = (...args) => execFileSync('git', args, { stdio: 'inherit' });
  git('clone', '--depth=1', '--filter=blob:none', '--sparse', `--branch=${TAG}`, 'https://projects.blender.org/blender/blender.git', clone);
  git('-C', clone, 'sparse-checkout', 'set', 'intern/cycles/kernel', 'intern/cycles/util');
  for (const part of ['kernel', 'util']) cpSync(join(clone, 'intern/cycles', part), join(cycles, part), { recursive: true });
  rmSync(clone, { recursive: true, force: true });
}

function sources() {
  if (!existsSync(cycles)) fetchCycles();
  rmSync(src, { recursive: true, force: true });
  for (const part of ['kernel', 'util']) {
    for (const path of files(join(cycles, part))) {
      const name = relative(cycles, path).replaceAll('\\', '/');
      if (!/\.h$/.test(name) || name.startsWith('kernel/device/') && !name.startsWith('kernel/device/gpu/')) continue;
      const target = join(src, name);
      mkdirSync(join(target, '..'), { recursive: true });
      writeFileSync(target, rewriteFile(name, readFileSync(path, 'utf8')));
    }
  }
  cpSync(join(here, 'device'), join(src, 'kernel/device/webgpu'), { recursive: true });
  console.log(`sources: ${src}`);
}

// Unoptimized, so each kernel is optimized alone, with 32-bit integers as the only native ones (WGSL's): LLVM then does
// not merge Cycles' two-word 64-bit integers or struct copies into i64.
function front() {
  execFileSync(llvm('clang'), [...CLANG_ARGS, '-Xclang', '-disable-llvm-passes', '-ferror-limit=60', '-S', '-emit-llvm', ENTRY, '-o', FRONT], { stdio: 'inherit' });
  // Sizes first, while the annotations still name their strings plainly.
  const kinds = new Map();
  const text = constantGlobals(heapArguments(workgroupSizes(lowerAtomics(readFileSync(FRONT, 'utf8')).replace(/(target datalayout = "[^"]*)-n16:32:64/, '$1-n32')), kinds));
  writeFileSync(ARGUMENTS, JSON.stringify(Object.fromEntries(kinds)));
  writeFileSync(FRONT, text);
  // As bitcode too, which opt reads without its value names (clang's names are kept only for the kernels' arguments).
  execFileSync(llvm('llvm-as'), [FRONT, '-o', FRONT_BITCODE]);
  console.log(`front: ${FRONT} (${kernelNames().length} kernels)`);
}

const kernelNames = () => [...readFileSync(FRONT, 'utf8').matchAll(/^define [^@]*@(kernel_gpu_\w+)\(/gm)].map(([, name]) => name);
const isKernel = (name) => name.startsWith('kernel_gpu_');
const perFunctionNames = (text) => [...text.matchAll(/^define [^@\n]*@("[^"]+"|[\w.$]+)\(.*\n([\s\S]*?)\n\}$/gm)].map(([, name, body]) => [name, body]);
// LLVM's text as opt writes it, which on Windows ends its lines with CRLF.
const readIR = (path) => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');

function ir(kernel) {
  const file = files_(kernel);
  // Address spaces inferred once everything is inlined and before the optimizations, which would otherwise merge loads
  // from a buffer and from a local into one load through a pointer that could be either.
  // First the kernel alone, its functions without the context they do not use, so inlining.mjs can choose.
  const opt = (passes, input, output, extra = []) => execFileSync(llvm('opt'), ['-S', ...extra, `-passes=${passes}`, input, '-o', output], { stdio: 'inherit', timeout: STEP_SECONDS * 1000 });
  opt('internalize,globaldce,function(sroa,early-cse),ipsccp,deadargelim', FRONT_BITCODE, file['inferred.ll'], [`-internalize-public-api-list=${kernel}`, '--discard-value-names']);
  writeFileSync(file['inferred.ll'], contextParameters(readIR(file['inferred.ll'])));
  opt('deadargelim', file['inferred.ll'], file['inferred.ll']);
  const chosen = wholeLocalArguments(readIR(file['inferred.ll']));
  // A function left whole that chooses between a local and a buffer (a pointer of either) is inlined after all, as
  // only its caller tells which.
  for (const inlined = new Set(); ;) {
    // Functions taking a whole local stay functions only on request (CYCLES_OUTLINE_LOCALS=1): clspv crashes lowering
    // a choice of pointers into a local that is also passed to a call.
    writeFileSync(file['inferred.ll'], chooseInlining(chosen, { inlined, locals: process.env.CYCLES_OUTLINE_LOCALS === '1' }));
    opt('always-inline,function(sroa,early-cse,infer-address-spaces),default<O2>,infer-address-spaces,instcombine,simplifycfg', file['inferred.ll'], file['inferred.ll'], EXTRA('CYCLES_OPT_FLAGS'));
    const mixed = perFunctionNames(readIR(file['inferred.ll'])).filter(([name, body]) => !isKernel(name) && /addrspacecast/.test(body)).map(([name]) => name);
    if (!mixed.length || mixed.every((name) => inlined.has(name))) break;
    mixed.forEach((name) => inlined.add(name));
  }
  // The lookup tables the optimizations made of switches, constants too.
  writeFileSync(file['inferred.ll'], constantGlobals(readIR(file['inferred.ll'])));
  opt('infer-address-spaces,instcombine', file['inferred.ll'], file['inferred.ll']);
  const legal = atomicsToBuiltins(perFunction(perFunction(retarget(bindTextures(readIR(file['inferred.ll'])), isKernel), legalizeI64), legalizeNarrow));
  // Then as clspv takes it: offsets in the units read, vector lanes and locals as it lowers them.
  const structs = structTypes(legal);
  const locals = markWholeLocals(perFunction(legal, (text) => sharedLocals(wordLocals(text, structs))));
  writeFileSync(file.ll, perFunction(locals, (text) => wordPointerChoices(wideVectorLocals(dynamicLanes(boolSplats(wordLocalGEPs(nullablePointers(wordGEPs(dynamicWordGEPs(flatStructGEPs(text, structs)), structs)))))))));
  // What the rewrites left unused (a split load's select and cast) goes; also checks the IR is well formed.
  execFileSync(llvm('opt'), ['-S', '-passes=adce', file.ll, '-o', file.ll], { stdio: ['ignore', 'inherit', 'pipe'] });
  const problems = checkIR(readFileSync(file.ll, 'utf8')).filter((problem) => !/a private array/.test(problem));
  if (problems.length) throw Error(problems.join('; '));
  return readFileSync(file.ll).length;
}

// A Linux tool (build-clspv.sh, build-tint.sh): run as it is on Linux, in WSL on Windows (one short run at a time).
const wslPath = (path) => `/mnt/${path[0].toLowerCase()}${path.slice(2).replaceAll('\\', '/')}`;
function linuxTool(path, args, libraries) {
  const local = (p) => (WINDOWS && /^[A-Za-z]:/.test(p) ? wslPath(p) : p);
  const command = [local(path), ...args.map(local)];
  const run = ['timeout', String(STEP_SECONDS), ...(libraries ? ['env', `LD_LIBRARY_PATH=${local(libraries)}`, ...command] : command)];
  const options = { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 30 };
  if (WINDOWS) execFileSync('wsl', ['-d', process.env.CLSPV_WSL ?? 'bylonder-build', '--exec', ...run], { ...options, env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  else execFileSync(run[0], run.slice(1), options);
}
// SPIRV-Tools of clspv's build (build-clspv.sh), else of the conda environment in .tools/clspv.
const spirvTool = (name, args) => (existsSync(join(tools, `clspv-main/bin/${name}`))
  ? linuxTool(join(tools, `clspv-main/bin/${name}`), args)
  : linuxTool(join(tools, `clspv/env/bin/${name}`), args, join(tools, 'clspv/env/lib')));

// KernelData is a read-only storage buffer (a uniform one needs 16-byte array strides); the kernel's scalars a uniform
// buffer, as WGSL has no push constants; no 8-bit integers, which WGSL lacks.
function spirv(kernel) {
  const file = files_(kernel);
  linuxTool(join(tools, 'clspv-main/bin/clspv'), ['--pod-ubo', '--int8=0', ...EXTRA('CYCLES_CLSPV_FLAGS'), '-x', 'ir', file.ll, '-o', file.spv]);
  // Then as Tint can take it (spirv-wgsl.mjs): disassembled, rewritten, assembled and validated again.
  spirvTool('spirv-dis', [file.spv, '-o', file.spvasm]);
  // Its launch layout, for the device (WebGPUDevice): workgroup size and each argument's binding.
  writeFileSync(file.json, JSON.stringify(kernelLayout(readFileSync(file.spvasm, 'utf8'), JSON.parse(readFileSync(ARGUMENTS, 'utf8'))[kernel])));
  writeFileSync(file.spvasm, forWGSL(readFileSync(file.spvasm, 'utf8')));
  spirvTool('spirv-as', ['--target-env', 'vulkan1.1', file.spvasm, '-o', file.spv]);
  spirvTool('spirv-val', ['--target-env', 'vulkan1.1', file.spv]);
  return readFileSync(file.spv).length;
}

// Tint: Dawn's chromium/7000 (its AST SPIR-V reader; CYCLES_TINT=tint for its main, whose reader fails on clspv's
// loops), built by build-tint.sh, else Babylon's twgsl (an older Tint, a CommonJS script in an ES module
// package, so evaluated with a module of its own).
let twgsl = null;
async function wgsl(kernel) {
  const file = files_(kernel);
  const tint = join(tools, `${process.env.CYCLES_TINT ?? 'tint-ast'}/bin/tint`);
  if (existsSync(tint)) linuxTool(tint, ['--format', 'wgsl', file.spv, '-o', file.wgsl]);
  else {
    if (!twgsl) {
      const folder = fileURLToPath(new URL('../../node_modules/@babylonjs/core/assets/twgsl/', import.meta.url));
      const module = { exports: {} };
      new Function('module', 'exports', readFileSync(join(folder, 'twgsl.js'), 'utf8'))(module, module.exports);
      twgsl = await module.exports(join(folder, 'twgsl.wasm'));
    }
    const spirv = readFileSync(file.spv);
    writeFileSync(file.wgsl, twgsl.convertSpirV2WGSL(new Uint32Array(spirv.buffer, spirv.byteOffset, spirv.byteLength / 4)) ?? '');
  }
  return readFileSync(file.wgsl).length;
}

const PER_KERNEL = { ir, spirv, wgsl };

async function kernels() {
  const only = process.env.CYCLES_KERNELS?.split(',').map((name) => (name.startsWith('kernel_gpu_') ? name : `kernel_gpu_${name}`));
  const table = [];
  for (const kernel of kernelNames().filter((name) => !only || only.includes(name))) {
    const row = { kernel: kernel.replace(/^kernel_gpu_/, ''), reached: 'front' };
    for (const step of steps.filter((s) => PER_KERNEL[s])) {
      const start = performance.now();
      try {
        row[step] = { bytes: await PER_KERNEL[step](kernel), seconds: Math.round((performance.now() - start) / 100) / 10 };
        row.reached = step;
      } catch (error) {
        const output = String(error.stderr || error.message).split('\n').filter((line) => line.trim() && !/^warning:/.test(line));
        row.error = `${step}: ${output.find((line) => /error|assert/i.test(line)) ?? output[0] ?? error.message}`.slice(0, 300);
        break;
      }
    }
    console.log(`${row.kernel}: ${row.reached}${row.error ? ` (${row.error})` : ''}`);
    table.push(row);
  }
  // Chrome: each kernel's WGSL as a module and a pipeline, in one browser.
  if (steps.includes('chrome')) {
    const { validateWGSL } = await import('./validate.mjs');
    const done = table.filter((row) => row.reached === 'wgsl');
    const results = await validateWGSL(done.map((row) => files_(`kernel_gpu_${row.kernel}`).wgsl));
    for (const row of done) {
      const result = results[files_(`kernel_gpu_${row.kernel}`).wgsl];
      const pipeline = result.pipelines[0];
      row.chrome = { moduleMs: result.moduleMs, pipelineMs: pipeline?.ms, pipelineRangeMs: pipeline && [pipeline.minMs, pipeline.maxMs] };
      if (result.messages.some((m) => m.startsWith('error')) || !pipeline || pipeline.error) row.error = `chrome: ${result.messages[0] ?? pipeline?.error ?? 'no entry point'}`.slice(0, 300);
      else row.reached = 'chrome';
      console.log(`${row.kernel}: ${row.reached}${row.error ? ` (${row.error})` : ` (pipeline ${pipeline.ms} ms)`}`);
    }
  }
  // Merged into the table of earlier runs, kernel by kernel.
  const path = join(out, 'kernels.json');
  const previous = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : [];
  const merged = new Map([...previous, ...table].map((row) => [row.kernel, row]));
  writeFileSync(path, JSON.stringify([...merged.values()], null, 1));
  // Those Chrome takes (or, with CYCLES_SHIP=wgsl while iterating, those Tint takes), with their launch layouts, where
  // the app's WebGPU device loads them (src/render/cycles-webgpu).
  const ship = fileURLToPath(new URL('../../src/bmesh/cycles-webgpu/', import.meta.url));
  mkdirSync(ship, { recursive: true });
  const shipped = [...merged.values()].filter((row) => row.reached === 'chrome' || (process.env.CYCLES_SHIP === 'wgsl' && row.reached === 'wgsl'));
  for (const row of shipped) {
    for (const ext of ['wgsl', 'json']) cpSync(files_(`kernel_gpu_${row.kernel}`)[ext], join(ship, `kernel_gpu_${row.kernel}.${ext}`));
  }
  // What they were made from and with, and each one's size and Chrome's pipeline time.
  writeFileSync(join(ship, 'manifest.json'), JSON.stringify({
    blender: TAG,
    features: process.env.CYCLES_FEATURES ?? 'all',
    versions: JSON.parse(readFileSync(join(here, 'versions.json'), 'utf8')),
    kernels: Object.fromEntries(shipped.map((row) => [row.kernel, { wgsl: row.wgsl?.bytes, pipelineMs: row.chrome?.pipelineMs }])),
  }, null, 1));
}

if (steps.includes('sources')) sources();
if (steps.includes('front')) front();
if (steps.some((s) => PER_KERNEL[s])) await kernels();
