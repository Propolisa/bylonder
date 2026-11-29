# Cycles on WebGPU: status

Handoff of 2026-11-29. The pipeline is `tools/cycles-webgpu/transpile.mjs` (Cycles' kernel C++ to LLVM IR, IR rewrites,
clspv to SPIR-V, Tint to WGSL, then a Chrome pipeline check). Table of the last run: `.tools/cycles-webgpu/kernels.json`.

## Where each kernel stops

| Kernel | Reaches | WGSL | Stops at |
| --- | --- | --- | --- |
| integrator_init_from_camera | chrome | 607 KB | |
| integrator_intersect_closest | chrome | 108 KB | |
| integrator_intersect_shadow | chrome | 112 KB | |
| integrator_shade_surface | wgsl | 9.4 MB | Chrome pipeline (not yet passed; FXC limit expected as for shade_shadow) |
| integrator_shade_shadow | wgsl | 3.9 MB (rerun on this commit, same size) | Chrome: `FXC compile failed with error: E_FAIL` |
| integrator_shade_background | ir | | clspv still running after 5 min (stopped); earlier runs hit the step timeout |
| integrator_shade_light_nee | ir | | clspv still running after 3 min (stopped); before this commit it failed fast on `OpTypeVector %ushort 2` |
| integrator_shade_light_forward | ir | | `OpTypeVector %ushort 2` (16-bit vector left); not rerun on this commit |
| reset, path arrays, compaction, prefix_sum, adaptive sampling, film_convert (16) | chrome | 1 to 10 KB | |

## Bloat profile

| Kernel | WGSL | Entry function | Functions | `var` | `let` | `loop` | `switch` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| shade_surface | 9.61 MB | 9.0 MB (94%) | 20 | 30345 | 45242 | 359 | 0 |
| shade_shadow | 4.00 MB | 3.5 MB (87%) | 16 | 12993 | 17441 | 190 | 0 |
| init_from_camera | 0.62 MB | 0.62 MB | 2 | 3110 | 3059 | 8 | 0 |

Almost everything is inlined into the entry: every function that takes a pointer into a local (`ShaderData *sd`, the
SVM stack, out parameters) must be inlined today, which pulls each closure's setup and evaluation into each call site.
The kept functions are value-only (noise, hash, fresnel), each under 160 KB. No `switch` survives: the SVM node switch
becomes if-chains. The `var` count is clspv's lowering of phis and private locals.

## Work in progress (this commit)

- `context.mjs`: the context's methods take the kernel's buffers instead of the context struct, so clspv can follow a
  buffer into a function that stays a function.
- `whole-locals.mjs`: pointer parameters that always point at the start of a whole local may stay function
  parameters (`chooseInlining({ locals })`). Off by default; `CYCLES_OUTLINE_LOCALS=1` turns it on.
- `transpile.mjs`: functions left whole that still choose between a local and a buffer (an `addrspacecast` in the
  body) are inlined after all, repeated until none is left. `CYCLES_SHIP=wgsl` ships kernels that reached WGSL.
- `word-geps.mjs`: `sharedLocals`, and lane GEPs into word locals now index from the array type (`[N x <4 x float>],
  ptr, 0, ...`), the form clspv accepts for a pointer parameter.

## clspv problems and repros

- Crash with `CYCLES_OUTLINE_LOCALS=1` on shade_surface: `clspv::LowerPrivatePointerPHIPass`, in `makeNewGEP`. Trigger:
  a phi or select of pointers into a local that is also passed to a call. Reproduce with clspv's
  `-print-before=...LowerPrivatePointerPHIPass` on the kernel's `.ll`; the dump is 11 MB, not kept. Not reduced yet.
- `cycles-webgpu-repros/private-pointer-arg.ll`: a pointer into a private local passed to a noinline function and
  GEP'd as `<4 x float>, ptr %c, i32 1, i32 2`. clspv emits `OpPtrAccessChain` on a Private pointer, which the SPIR-V
  validator in Tint rejects (VUID-StandaloneSpirv-Base-07650).
- `cycles-webgpu-repros/private-index.ll`: the same access as an index into the module-scope local works and gives
  clean WGSL.
- `cycles-webgpu-repros/whole-local-arg.ll`: a whole function local passed as `ptr`, the callee indexing from the
  array type (`[8 x <4 x float>], ptr %c, i32 0, ...`), works: WGSL gets `ptr<function, array<vec4f, 8u>>`. This is
  the form whole-locals.mjs and wordLocalGEPs produce, so outlining is blocked only by the crash above.

Run a repro: `clspv --pod-ubo --int8=0 -x ir <file>.ll -o out.spv` then `tint --format wgsl out.spv` (both in
`.tools/clspv-main/bin` and `.tools/tint-ast/bin`; on Windows inside the `bylonder-build` WSL distro).

## Next steps

1. Reduce the `LowerPrivatePointerPHIPass` crash (llvm-reduce on the dumped IR) and either rewrite the pointer choice
   into an index choice before clspv (as `wordPointerChoices` does for buffers) or patch clspv.
2. With that, turn `CYCLES_OUTLINE_LOCALS` on and measure shade_surface and shade_shadow: the goal is closures and SVM
   nodes as functions taking `sd` and the stack, bringing the entry well under the FXC limit so Chrome takes them.
3. shade_background and shade_light_nee: find which clspv pass is slow (`-time-passes` on the `.ll`); shade_light_forward:
   find what leaves a `<2 x i16>` after `legalizeNarrow`.- `cycles-webgpu-repros/private-index.ll`: the same access as an index into the module-scope local works and gives
  clean WGSL.
- `cycles-webgpu-repros/whole-local-arg.ll`: a whole function local passed as `ptr`, the callee indexing from the
  array type (`[8 x <4 x float>], ptr %c, i32 0, ...`), works: WGSL gets `ptr<function, array<vec4f, 8u>>`. This is
  the form whole-locals.mjs and wordLocalGEPs produce, so outlining is blocked only by the crash above.

Run a repro: `clspv --pod-ubo --int8=0 -x ir <file>.ll -o out.spv` then `tint --format wgsl out.spv` (both in
`.tools/clspv-main/bin` and `.tools/tint-ast/bin`; on Windows inside the `bylonder-build` WSL distro).

## Next steps

1. Reduce the `LowerPrivatePointerPHIPass` crash (llvm-reduce on the dumped IR) and either rewrite the pointer choice
   into an index choice before clspv (as `wordPointerChoices` does for buffers) or patch clspv.
2. With that, turn `CYCLES_OUTLINE_LOCALS` on and measure shade_surface and shade_shadow: the goal is closures and SVM
   nodes as functions taking `sd` and the stack, bringing the entry well under the FXC limit so Chrome takes them.
3. shade_background and shade_light_nee: find which clspv pass is slow (`-time-passes` on the `.ll`); shade_light_forward:
   find what leaves a `<2 x i16>` after `legalizeNarrow`.
