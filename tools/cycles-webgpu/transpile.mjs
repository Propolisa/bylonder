// Cycles' kernels to WGSL, regenerated from Cycles' own sources, never edited by hand:
//   1. sources: Cycles' kernel/ and util/ copied to .tools/cycles-webgpu/src with rewrite.mjs, plus device/ as
//      kernel/device/webgpu;
//   2. ir:      clang compiles device/kernel.cpp as plain C++17 for the spir target to LLVM IR (.tools/llvm, or
//               CLANG), and check-ir.mjs checks it holds nothing WebGPU lacks;
//   3. spirv:   clspv compiles the IR to Vulkan SPIR-V (.tools/clspv-main, run in WSL on Windows, or CLSPV);
//   4. wgsl:    Tint (Babylon's twgsl) converts the SPIR-V to WGSL.
//   node tools/cycles-webgpu/transpile.mjs <cycles source dir: the folder holding kernel/ and util/> [steps...]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rewriteFile } from './rewrite.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const tools = fileURLToPath(new URL('../../.tools/', import.meta.url));
const out = join(tools, 'cycles-webgpu');
const src = join(out, 'src');
const [cycles, ...wanted] = process.argv.slice(2);
const steps = wanted.length ? wanted : ['sources', 'ir', 'spirv', 'wgsl'];
const ENTRY = join(src, 'kernel/device/webgpu/kernel.cpp');
const IR = join(out, 'kernel.ll'), SPIRV = join(out, 'kernel.spv'), WGSL = join(out, 'kernel.wgsl');
const DEFINES = ['-D__KERNEL_WEBGPU__'];

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else yield path;
  }
}

function sources() {
  rmSync(src, { recursive: true, force: true });
  for (const part of ['kernel', 'util']) {
    for (const path of files(join(cycles, part))) {
      const name = relative(cycles, path).replaceAll('\\', '/');
      if (!/\.h$/.test(name) || name.startsWith('kernel/device/') && !name.startsWith('kernel/device/gpu/')) continue;
      const target = join(src, name);
      mkdirSync(join(target, '..'), { recursive: true });
      const text = readFileSync(path, 'utf8');
      writeFileSync(target, rewriteFile(name, text));
    }
  }
  cpSync(join(here, 'device'), join(src, 'kernel/device/webgpu'), { recursive: true });
  console.log(`sources: ${src}`);
}

const CLANG_ARGS = ['-x', 'c++', '-std=c++20', '-target', 'nvptx', '-O2', '-fno-exceptions', '-fno-rtti', '-ffp-contract=fast',
  '-nostdinc', '-nostdinc++', '-I', join(src, 'kernel/device/webgpu/include'), '-I', src, ...DEFINES];

const KERNELS = ['kernel_integrator_intersect_closest', 'kernel_integrator_shade_surface'];

async function ir() {
  // LLVM's release build (.tools/llvm): clspv built from its main reads its IR.
  const llvm = (name) => process.env[name.toUpperCase()] ?? join(tools, `llvm/bin/${name}.exe`);
  const front = join(out, 'front.ll'), inferred = join(out, 'inferred.ll');
  // Unoptimized from clang, then optimized with 32-bit integers as the only native ones (WGSL's), so LLVM does not
  // merge Cycles' two-word 64-bit integers or struct copies into i64.
  execFileSync(llvm('clang'), [...CLANG_ARGS, '-Xclang', '-disable-llvm-passes', '-ferror-limit=60', '-S', '-emit-llvm', ENTRY, '-o', front], { stdio: 'inherit' });
  const { lowerAtomics } = await import('./atomics.mjs');
  writeFileSync(front, lowerAtomics(readFileSync(front, 'utf8')).replace(/(target datalayout = "[^"]*)-n16:32:64/, '$1-n32'));
  // Address spaces inferred once everything is inlined and before the optimizations, which would otherwise merge loads
  // from a buffer and from a local into one load through a pointer that could be either.
  const passes = 'always-inline,function(sroa,early-cse,infer-address-spaces),default<O2>,infer-address-spaces,instcombine,simplifycfg';
  execFileSync(llvm('opt'), ['-S', `-passes=${passes}`, front, '-o', inferred], { stdio: 'inherit' });
  const { retarget } = await import('./retarget.mjs');
  const { legalizeI64 } = await import('./legalize-i64.mjs');
  writeFileSync(IR, legalizeI64(retarget(readFileSync(inferred, 'utf8'), KERNELS)));
  // What the rewrites left unused (a split load's select and cast) goes; also checks the IR is well formed.
  execFileSync(llvm('opt'), ['-S', '-passes=adce', IR, '-o', IR], { stdio: ['ignore', 'inherit', 'pipe'] });
  const { checkIR } = await import('./check-ir.mjs');
  const problems = checkIR(readFileSync(IR, 'utf8'));
  for (const problem of problems) console.log(`ir: ${problem}`);
  console.log(`ir: ${IR} (${readFileSync(IR).length} bytes, ${problems.length} problems)`);
}

// clspv, built from its main by build-clspv.sh into .tools/clspv-main: a Linux build, run in WSL on Windows (one short
// compile at a time), or CLSPV. KernelData's constant argument goes in a uniform buffer.
const wslPath = (path) => `/mnt/${path[0].toLowerCase()}${path.slice(2).replaceAll('\\', '/')}`;
function spirv() {
  const args = ['--constant-args-ubo', '-x', 'ir', IR, '-o', SPIRV];
  if (process.env.CLSPV) execFileSync(process.env.CLSPV, args, { stdio: 'inherit' });
  else {
    const clspv = wslPath(join(tools, 'clspv-main/bin/clspv'));
    const wslArgs = args.map((a) => (/^[A-Za-z]:/.test(a) ? wslPath(a) : a));
    execFileSync('wsl', ['-d', process.env.CLSPV_WSL ?? 'bylonder-build', '--exec', clspv, ...wslArgs], { stdio: 'inherit', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  }
  console.log(`spirv: ${SPIRV} (${readFileSync(SPIRV).length} bytes)`);
}

// Tint as Babylon ships it (twgsl), loaded as the CommonJS module it is.
async function wgsl() {
  const twgsl = fileURLToPath(new URL('../../node_modules/@babylonjs/core/assets/twgsl/', import.meta.url));
  const load = createRequire(import.meta.url)(join(twgsl, 'twgsl.js'));
  const tint = await load(join(twgsl, 'twgsl.wasm'));
  const spirv = readFileSync(SPIRV);
  const code = tint.convertSpirV2WGSL(new Uint32Array(spirv.buffer, spirv.byteOffset, spirv.byteLength / 4));
  if (!code) throw Error('Tint did not convert the SPIR-V');
  writeFileSync(WGSL, code);
  console.log(`wgsl: ${WGSL} (${code.length} characters)`);
}

const STEPS = { sources, ir, spirv, wgsl };
for (const step of steps) await STEPS[step]();
if (!existsSync(cycles ?? '')) console.warn('the first argument is the Cycles source folder (kernel/, util/)');
