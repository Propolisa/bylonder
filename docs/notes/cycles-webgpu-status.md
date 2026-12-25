# Cycles on WebGPU

Cycles' own GPU kernels (`intern/cycles/kernel/device/gpu/kernel.h`) run on the browser's WebGPU as a device of Cycles,
beside its CPU device. Nothing of Cycles is rewritten by hand: a build turns its C++ into WGSL.

## The build

`node tools/blender-port/cycles-webgpu/build.mjs` makes `src/bmesh/cycles-kernels.json` from the tracked Blender's
`intern/cycles` in about 20 seconds, with the clang and opt 18 of the module build. `blender_build.py` runs it after the
link, so the kernels are in the same release as `cycles.wasm`, under the same key (`scripts/module.mjs`).

1. `sources.mjs` copies Cycles' headers with a few lines changed (`SUBSTITUTIONS`, each with its reason) and a few files
   replaced (`OVERRIDES`, in `device/overrides/`, each saying why). The build stops when a Blender update changes a
   replaced file or leaves a rule without anything to change.
2. clang compiles all kernels as one module to LLVM IR; opt makes it small and keeps functions as functions.
3. `llvm-ir.mjs` reads the IR, `memory.mjs`, `shapes.mjs` and `numbers.mjs` work out what each pointer points into,
   `structure.mjs` turns jumps back into loops, branches and switches, and `wgsl.mjs` writes each function.
4. The result is a library of WGSL functions. The page puts a kernel together from it (`src/render/cycles-webgpu/link.js`).

## Memory

WGSL has no pointers into buffers, and copies arrays when a function changes them.

- Device memory is four storage buffers: the scene's arrays (read only, read as whole vectors), the images' pixels (read
  only), what kernels write, and what they change atomically. A pointer is a word offset in one of them, known at build
  time; a function used with two of them is written twice.
- Private memory is split by what is reached together: a struct becomes one array per member, and a pointer to it the
  index of the object. Where a pointer's use mixes types, the memory is an array of words. link.js places each kernel's
  locals in those arrays, sized for the closures the scene has. A function given a pointer to a struct's first member
  must stay in that member: one that reaches further shares the struct's memory with its caller, and the build stops if
  any does not.

## A scene's kernels

Compile time grows with the code, and Cycles' shading kernel has every node and BSDF in it. The library marks what only
some scenes need (`#if NAME`): shader node types, BSDF parts, kinds of lights, motion, curves, volumes, passes. Cycles'
device counts what the scene uses into `KernelData`, and the page leaves the rest out. Where a part is in, `KernelData`
still decides, so a kernel made for more serves a scene with less, and an edit that adds no new node type or BSDF part
compiles nothing.

## The device

`tools/blender-port/wasm/cycles-webgpu.cc` is a `GPUDevice` as CUDA's is. It writes commands into a ring in the module's
shared memory; a worker (`gpu-worker.js`) reads them and holds the browser's GPU device, so the page's thread never waits
for it. Each of Cycles' devices (Render Image's, each 3D View's) has memory and a queue of commands of its own in the
worker, so one that waits for a kernel to compile holds up no other, and all share the compiled kernels. A session that
ends does not wait for its kernels. `tools/blender-port/wasm/cycles-view.cc` runs a 3D View's interactive session as Blender's viewport does.
A render, view or bake that fails on the GPU is started again on the CPU with a warning that says why. A lost GPU (a
driver's reset) is asked for again, and Cycles is on the CPU until it is there.

The worker asks for the largest buffers the adapter offers and uses up to 1 GB of each: a pointer has 30 bits for its
place in a buffer. Buffers grow with what the scene takes, by half at least. A mesh of 6.5 million triangles took 364 MB
and rendered on SwiftShader (which offers 1 GB); an adapter that offers 128 MB takes about 2 million triangles, and
beyond that the scene goes on the CPU: "the scene takes more than the 128 MB this browser gives a buffer".

A launch on many work items runs in parts of about 8 ms of the GPU's time, submitted apart: the page's own drawing gets
its turn between them, and none holds the GPU for as long as its driver allows.

## Numbers

The size of the WGSL and the time DXC (what Chrome compiles with on Windows) takes for it, on one core of a busy server;
Chrome compiles a scene's kernels side by side and keeps what it compiled. "Before" is the same Cycles through clspv,
whose shading kernels no browser compiled. The scene is one with Principled BSDFs and sun, point and area lights.

| Kernel | Before | Every node and BSDF | The scene's | DXC |
| --- | --- | --- | --- | --- |
| init_from_camera | 607 KB | 45 KB | 31 KB | 0.5 s |
| intersect_closest | 108 KB | 104 KB | 31 KB | 0.3 s |
| intersect_shadow | 112 KB | 191 KB | 41 KB | 0.3 s |
| shade_background | none made | 513 KB | 69 KB | 0.5 s |
| shade_light_nee | none made | 429 KB | 51 KB | 0.4 s |
| shade_shadow | 3.9 MB | 590 KB | 67 KB | 0.7 s |
| shade_surface | 9.4 MB | 855 KB | 172 KB | 1.7 s |

`shade_surface` takes 11 s for a scene with every part of the Principled BSDF, mesh lights with the light tree, and
noise, Voronoi, image, bump, normal map and color nodes. The library of all 70 kernels is 3.2 MB, 570 KB compressed.

## Checks

- `tests/cycles-webgpu-kernels.test.js`: WebGPU in Chromium takes every kernel (5 seconds, once per build).
- `tests/cycles-webgpu-ir.test.js`: the translator and the source changes.
- `tests/cycles-wasm.test.js`: the kernels are made for the installed `cycles.wasm`, and a 3D View's session follows
  the scene.

Pictures of 50 small scenes (each BSDF node and part of the Principled BSDF, both kinds of subsurface scattering, bump
and displacement, images with each filter and extension, the procedural textures, every light, world and camera, hair,
points, volumes, caustics, motion blur, passes) were the same as the CPU device's to a rounding of the 8-bit picture,
except where the CPU traces with Embree (hair, volumes: noise).

## Open

- Not tried on a real GPU yet: only on software WebGPU adapters, in Chrome and in Dawn.
- Each step of a render reads the queues' counters back, as Cycles' GPU devices do; on WebGPU a read takes a round trip
  through the browser. Reading ahead would raise the use of a fast GPU.
- The light tree's importance functions are most of what mesh lights add to `shade_surface` (3 s of the 11).
- Cycles' texture cache (tiled images) is not read on the GPU; such a scene goes on the CPU.
