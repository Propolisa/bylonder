# Cycles on WebGPU: device status

Handoff notes for the device and runtime side (branch `claude/cycles-webgpu-device`, stacked on
`claude/cycles-webgpu`, whose tool transpiles Cycles' kernels).

## Device

- `tools/blender-port/wasm/cycles-webgpu.cc`: the device in `cycles.wasm`. Cycles' own `PathTraceWorkGPU` drives it
  through `enqueue`. Device memory is two pools: the heap, and the memory the kernels change atomically (allocations
  named in `is_atomic`), whose pointers carry bit 31. Images go into four texture arrays by format class,
  shelf-packed with a one texel gutter (`TextureAtlas`).
- `src/render/cycles-webgpu/gpu-worker.js`: the worker that holds the WebGPU device. It binds each kernel as its layout
  JSON says, pointers as word offsets in the uniform block. Uniform blocks and storage-bound structs use separate
  buffers. It compiles every shipped kernel (`index.json`, first render's kernels first) as soon as it starts; a kernel
  over 1 MB of WGSL compiles alone, as compiling it beside others lost the device.
- `src/render/cycles-webgpu/device.js`: lists the device as soon as Cycles loads. Without a WebGPU adapter the worker
  withdraws it, its commands fail with the reason, and the Info editor says Cycles renders on the CPU.
- `tools/blender-port/wasm/cycles-view.cc` and `src/render/cycles-gpu-view.js`: Rendered shading with the GPU setting
  runs Cycles' own interactive session and shows its display pass, when the shading kernels are shipped.
- Not yet in a built module: the device's wait for the worker's GPU is bounded at 10 s (`wait_done(init, 10.0)`), so a
  script rendering on the page's thread fails instead of hanging.

## Harness

Scripts live in the session scratchpad, not the repository; their logic, for rewriting them:

- Render Window Light (`#example=rendering`) through the app's own F12 job (`invoke('render.render')`, then poll
  `render_job_running`), first on the CPU device, then on WebGPU, and write CPU | WebGPU | difference with the mean
  difference per channel. Load Cycles by setting the scene's engine through RNA and waiting for its add-on's
  properties; a Python script before Python starts hangs. Never use a blocking `render.render`: it holds the page's
  thread, which the worker's GPU request needs.
- Use stable Chrome (Playwright channel `chrome`) with a throwaway profile directory: Playwright's Chromium has no DXC,
  and FXC runs out of memory on the shading kernels.
- Give each run a time limit inside the script that closes its own browser: on Windows a killed process runs no
  cleanup handler.
- A watcher reran the comparison each time a shade kernel landed in the transpiler's output folder.

## Measured (Intel integrated graphics)

- Without real shading (stub shade kernels): camera rays, intersection, queues, sorting, compaction and film
  conversion run, and the stub image matches CPU Cycles' geometry. The viewport shows Cycles' own session.
- Kernel compile: 25 small kernels in 11 to 16 s per page load; Chrome's pipeline cache did not shorten a second load
  (Playwright's Chromium, and stable Chrome for `shade_surface`).
- `integrator_shade_surface` (Window Light specialization, 10.4 MB WGSL): 551 s alone on a bare page (stable Chrome,
  DXC); 336 s and 334 s inside the app on two loads of one profile. Compiled together with other kernels it lost the
  device. `shade_shadow` (4.4 MB) about 3 minutes.
- No shaded Window Light image yet: renders with the real `shade_surface` ran past 15 minutes of compiling.

## Open questions

- Kernel size: the shading kernels must get much smaller (the transpiler's outlining work) before compile times are
  usable.
- Pipeline caching: whether any browser keeps compiled WebGPU pipelines across page loads here; if not, the first
  render on a page always pays the compile.
- Viewport: the first image takes 30 to 40 s at full view size; a lower start resolution, as Blender's viewport uses,
  would show something sooner.
