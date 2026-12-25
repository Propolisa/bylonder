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

### The page's share of the GPU

A submission takes the GPU about 8 ms while a 3D View renders (16 ms for a render alone), and a launch that takes longer
is submitted in parts: the page's own drawing gets its turn between them. The worker times each submission by its own
end and knows from the counts read back what each launch had to do; from both it tells what an item of each kernel and a
launch itself cost, so a fast GPU gets whole launches, several in one submission. The GPU has 40 ms of work ahead at
most (100 ms for a render alone).

A 3D View that is moved or edited makes the page's thread wait until Cycles has left its samples
(`PathTrace::cancel`). The worker looks at Cycles' own flag for it and skips what is not submitted yet, reads included,
so the page goes on within a few ms, however slow the GPU is.

The worker on simulated GPUs, a 3D View of 1920 x 1080 with 2^19 paths, 95% of them hitting a surface; before, the paces
were told by the time of whole batches, and a cancel was seen between them:

| GPU (rays a second) | Longest submission | Longest wait at a cancel | A sample | Reads a sample |
| --- | --- | --- | --- | --- |
| 150 M | 31 ms, now 9 ms | 52 ms, now 5 ms | 254 ms, now 256 ms | 10, now 11 |
| 30 M | 161 ms, now 13 ms | 251 ms, now 5 ms | 1168 ms, now 1160 ms | 23, now 19 |
| 7.5 M | 380 ms, now 9 ms | 999 ms, now 5 ms | 4523 ms, now 4528 ms | 31, now 36 |
| 2.5 M | 568 ms, now 9 ms | 2992 ms, now 5 ms | 13428 ms, now 13434 ms | 35, now 40 |

### Reading back

Cycles' GPU devices run one kernel, read how many paths now wait for which, and choose the next. Through a browser such a
read takes milliseconds, as long as a GPU traces a bounce. So the WebGPU device has a path trace work of its own
(`PathTraceWorkWebGPU` in `cycles-webgpu.cc`, with Cycles' kernels, tiles and compaction): it runs the kernels that paths
have waited for so far in the order of a bounce, and up to 8 bounces, before it reads the counters. Cycles knows only the
most paths a launch may have. The device's own counter says how many, and a small shader of the worker's makes an indirect
launch of it: idle work items would still clear a kernel's private memory, some 10 KB each.

How many bounces fit is bounded by the shadow paths' places: where no surface lets light through, each bounce gives them
back, else the paths in flight decide. Of those that fit, a batch has as many as take about a tenth of a second, by what
a path took for a bounce in the last one. Shadow caustics (MNEE) keep shadow paths over bounces and go through Cycles'
own loop.

What Window Light at 320 x 180 and 4 samples sends to the GPU, counted in Dawn with the pace of a fast GPU assumed (8
bounces a read and whole launches, 32 at most in a submission; a slow adapter reads more often and gets more submissions):

| | Cycles' loop | Now |
| --- | --- | --- |
| Values read back | 223 | 17 |
| Submissions | 467 | 70 |
| Launches | 605 | 503 |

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

- Not tried on a real GPU yet: only on software WebGPU adapters, in Chrome and in Dawn. On those the time says little:
  SwiftShader compiles `shade_surface` for minutes, then takes a millisecond a path.
- The light tree's importance functions are most of what mesh lights add to `shade_surface` (3 s of the 11).
- Cycles' texture cache (tiled images) is not read on the GPU; such a scene goes on the CPU.
