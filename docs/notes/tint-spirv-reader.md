# Tint's SPIR-V reader on clspv output

Cycles' kernels reach WGSL through clspv (Vulkan SPIR-V) and Tint (`tools/cycles-webgpu`). Two Tint issues to file
with Dawn (https://crbug.com/tint), each with a small repro in `tint-spirv-reader/`.

## 1. Dawn main: the SPIR-V reader fails on clspv's loops

Dawn main (`afdeef94`, 2026-11-28), `tint --format wgsl`:

- `dowhile.cl` (a do-while loop carrying four values out), built with clspv main (`clspv dowhile.cl -o dowhile.spv`),
  gives `dowhile.spvasm`, which `spirv-val --target-env vulkan1.1` accepts. Tint fails with an internal compiler error:
  `resolver.cc:228 AST node 'tint::ast::Identifier' was not reached by the resolver`.
- On Cycles' `integrator_intersect_closest` (a loop leaving from its continue construct) it fails with
  `break_if: provides 15 values but 'loop' expects 16 values` (the exit values from the continuing block).

The `chromium/7000` branch (the AST SPIR-V reader) converts both.

## 2. chromium/7000: atomics through a shared access chain

`cas2.cl` (a plain load and an `atomic_cmpxchg` of one element) gives SPIR-V whose single `OpAccessChain` serves both.
Tint fails with `error: cannot take the address of value of type 'ptr<storage, atomic<u32>, read_write>'`. It also
makes every buffer sharing the struct type of an atomically used one atomic. `tools/cycles-webgpu/spirv-wgsl.mjs`
works around both: a struct type per buffer, and an access chain per atomic use.
