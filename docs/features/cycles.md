---
id: cycles
title: Cycles
summary: Blender's own Cycles path tracer in the page, for Render Image, Render Animation and the 3D Viewport's Rendered shading, on the GPU through WebGPU or on all the page's processors; fetched the first time the render engine becomes Cycles.
expect: The same picture as desktop Blender's Cycles for the same samples and seed, whether the scene's Device is CPU or GPU Compute, and denoised by Open Image Denoise as there, with Blender's settings, on the GPU where the browser has WebGPU (Use GPU is on by default, for renders too, where Blender has it off for them), else on the page's processors. Denoising on the processors takes 4 to 6 times as long as on the desktop, less with Quality on Balanced or Fast, and the first time fetches its trained weights (23 MB at Blender's defaults for renders, 2 MB for the 3D View). An animation renders each frame as Render Image at that frame does, into a video or a ZIP of images. The first render on the GPU waits for the browser to compile the scene's kernels; a scene the GPU cannot render goes on the CPU with a message that says why. Open Shading Language, with Script nodes and Custom cameras, runs on the CPU, as in Blender.
blender_version: 5.2.3
blender_manual:
  - https://docs.blender.org/manual/en/5.2/render/cycles/index.html
  - https://docs.blender.org/manual/en/5.2/render/cycles/render_settings/sampling.html
  - https://docs.blender.org/manual/en/5.2/render/output/render_output.html
  - https://docs.blender.org/manual/en/5.2/render/shader_nodes/osl.html
example: rendering
thumbnail: cycles/thumbnail.png
media:
  - cycles/engine-pick.gif
  - cycles/engine.png
  - cycles/render-image.gif
  - cycles/render-result.png
  - cycles/denoise.png
  - cycles/render-animation.png
  - cycles/viewport.gif
  - cycles/viewport.png
  - cycles/script-node.png
ui:
  - PROPERTIES
  - RENDER_PT_context
  - TOPBAR_MT_render
  - CYCLES_RENDER_PT_sampling_viewport
  - CYCLES_RENDER_PT_sampling_viewport_denoise
  - CYCLES_RENDER_PT_sampling_render_denoise
  - USERPREF_PT_system_cycles_devices
  - CYCLES_CAMERA_PT_lens_custom_parameters
  - TEXT_MT_templates_osl
operators:
  - render.render
  - node.shader_script_update
  - object.camera_custom_update
code:
  - src/render/cycles.js
  - src/render/oidn.js
  - src/render/oidn-page.js
  - src/editors/render/cycles-source.js
  - src/render/live.js
  - src/port/side-modules.js
  - tools/blender-port/wasm/cycles-api.cc
  - tools/blender-port/wasm/cycles-display.cc
  - tools/blender-port/wasm/render-api.cc
  - src/render/cycles-view.js
  - src/render/cycles-webgpu/device.js
  - src/render/cycles-webgpu/gpu-worker.js
  - src/render/cycles-webgpu/conv.js
  - src/render/cycles-webgpu/link.js
  - tools/blender-port/wasm/cycles-webgpu.cc
  - tools/blender-port/wasm/cycles-view.cc
  - tools/blender-port/cycles-webgpu/build.mjs
  - tools/blender-port/deps/oidn.sh
  - tools/blender-port/deps/oidn/webgpu/webgpu_engine.cpp
  - src/render/osl.js
  - tools/blender-port/wasm/cycles-osl.cc
  - tools/blender-port/deps/osl.sh
tests:
  - tests/cycles-wasm.test.js
  - tests/threads-wasm.test.js
  - tests/cycles-webgpu-ir.test.js
  - tests/cycles-webgpu-kernels.test.js
limits:
  - Cycles needs threads, so a cross-origin isolated page and Preferences > System > Bylonder > Threads on Auto; Safari, which cannot isolate a page this way, has no Cycles.
  - The CPU device runs Cycles' plain (scalar) kernel with Embree, slower than desktop Blender's. Cycles' SSE4.2 kernel on WebAssembly SIMD128 (through SIMDe) measured 1 to 6% faster at first and 0.82x at 5.2.3, so it is not used.
  - The GPU device needs a browser with WebGPU. The first render of a scene with nodes or BSDFs not used before waits while the browser compiles kernels for them; the browser keeps what it compiled.
  - On the GPU the scene and its images take at most 1 GB each, or less where the browser's limit for one buffer is lower.
  - On the GPU the denoiser takes 255 to 510 MB of its memory at 1920 x 1080 beside the scene. Where the browser refuses it, or the GPU is lost, the processors denoise, and the Info editor says why. A render that is cancelled is not denoised.
  - Denoising on the processors takes 4 to 6 times as long as on the desktop. At 960 x 540 on 4 threads, desktop Blender and Bylonder take 2.0 and 12.3 s with Blender's defaults for renders (Quality High), 1.1 and 4.9 s on Balanced, 0.9 and 3.8 s on Fast, and 0.4 and 1.5 s for the 3D View's defaults.
  - A render that cannot fetch the denoiser or its weights, or has no memory for it, finishes undenoised, and the Info editor says so. The 3D View shows its image undenoised while it fetches them.
  - No path guiding and no NanoVDB volumes yet, on either device.
  - OpenEXR textures that store luminance and chroma (Y, RY, BY) render magenta; those with RGB channels are read.
  - Open Shading Language is for the CPU, as in Blender without OptiX. With Device on GPU Compute its option hides and a Script node does nothing; a scene with a Custom camera goes on the CPU with a message. It takes longer than Cycles' own shading, Window Light 31% here and 16% on the desktop.
  - A shader may use 1 MB of memory for its variables (Blender 2 MB) and arrays of a million values. One whose loops go round more than 16 million times, or for 5 seconds, or take 128 MB counts as endless. Such a shader renders black, with a message in the Info editor. `transformc` to Filmic and AgX needs Blender's color management files: a script that renders before the page has them gets a message that names the space.
  - Cycles renders three 3D Views at a time; more in Rendered shading are drawn as with EEVEE until one leaves it.
  - A mesh a project's code builds shows in the 3D Views' Cycles as it was when it came or got its geometry; vertices the code moves in place show the next time the view turns to Rendered shading.
  - Render Animation renders each frame with Blender's render operator, so render_init and render_complete handlers run for every frame, and it gives one file, not files at the output path; a ZIP of images holds at most 4 GB. With Stereoscopy images hold every view, a video the first one. The 3D Views keep their image until it is done.
  - A simulation that is not baked is stepped from its start before a frame of an animation that needs it, where desktop Blender renders what its cache holds; baked there, it gives the same picture.
  - Cycles' panels in Properties > Render come with its add-on once it is fetched; Bylonder's own render panels for Babylon show beside them.
---
# Cycles

Cycles is Blender's path tracer, built from Blender's own sources as a module of its own that the page fetches the
first time the render engine becomes Cycles (about 3.5 MB compressed, with its add-on and GPU kernels). It runs Blender's render job on
a thread of its own while the page goes on; Render Image shows the render refining in the Render Result window as
Cycles traces, through the scene's view transform, as Blender shows it. In the 3D Viewport, Rendered shading shows
Cycles' own interactive render of the view.

It traces on all the processors the page has, or on the GPU: Cycles' own GPU kernels, compiled to WebGPU's shading
language, with all its materials, textures and lights. Both give the same picture.

[Open in Bylonder](https://propolisa.github.io/bylonder/#example=rendering)

The demo is Window Light, the Rendering page's scene: a table by a window in late sun, rendered here by Cycles instead
of the EEVEE look.

## Steps

1. **Cycles as the render engine.** Properties > Render > Render Engine: Cycles. The first time, the page fetches
   Cycles and starts it, and its panels (Device, Sampling and the rest) join Properties > Render.

   ![Picking Cycles in Properties > Render](../media/features/cycles/engine-pick.gif)

   ![Cycles as the render engine](../media/features/cycles/engine.png)

2. **Render Image.** Render > Render Image (F12) renders through the scene camera at the output's resolution, here a
   quarter of it, in the Render Result window, which shows the picture refine and how far Cycles is; Cancel stops it.

   ![Render > Render Image with Cycles](../media/features/cycles/render-image.gif)

3. **The result.** The finished frame; Save As saves it.

   ![The Render Result window](../media/features/cycles/render-result.png)

4. **Render Animation.** Render > Render Animation (Ctrl F12) renders Properties > Output > Frame Range one frame after
   another, with the scene's animation, simulations, motion blur and the cameras its markers name: a video with the
   scene's sound, or a ZIP of images in any format Blender writes (PNG, OpenEXR, Radiance HDR). The window shows the frame,
   how many there are and how far Cycles is in it. Cancel or Escape stops it, and Save As then saves the frames done.
   Properties > Render > Performance > Final Render > Persistent Data keeps the scene between frames, which then start sooner.

   ![Render > Render Animation with Cycles](../media/features/cycles/render-animation.png)

5. **The GPU.** Properties > Render > Device: GPU Compute renders on the GPU, in Render Image and in the 3D Viewport.
   Edit > Preferences > System > Cycles Render Devices has WebGPU picked where the browser offers it.

6. **Denoising.** Properties > Render > Sampling > Render > Denoise is on, as in Blender, with its Passes, Prefilter and
   Quality; the Render Result window says when Cycles denoises. Quality on Balanced or Fast is quicker and fetches smaller
   networks. Use GPU denoises on the GPU where the browser has WebGPU, also what the processors render; it is on here, where
   Blender has it off. Sampling > Viewport > Denoise does the same for Rendered shading, from its Start Sample on.

   ![A render of 8 samples, noisy and denoised](../media/features/cycles/denoise.png)

7. **Rendered shading.** In the 3D Viewport, Z > Rendered (Shift Z) renders the view with Cycles and refines it up to
   Sampling > Viewport > Max Samples, starting over when the view or the scene changes.

   ![Rendered shading with Cycles](../media/features/cycles/viewport.gif)

   ![The refined view](../media/features/cycles/viewport.png)

8. **Open Shading Language.** With Device on CPU, Properties > Render > Open Shading Language shades with Blender's nodes
   as OSL shaders, the same picture, and runs Script nodes. The first time, the page fetches it (1.3 MB compressed).

9. **A Script node.** In the Text Editor, Templates > Open Shading Language has Blender's examples. In the Shader Editor,
   Add > Script picks a text, or an .osl or .oso file with External; the node takes the sockets of the shader's
   parameters, and Update reads it again after an edit. What the compiler says is in the Info editor.

   ![A Script node with Blender's Lyapunov template](../media/features/cycles/script-node.png)

10. **A Custom camera.** Object Data > Lens > Type: Custom takes a shader that makes the camera's rays, as the templates
    Basic Camera, Advanced Camera and Cubemap Camera do; its parameters show below it.

## Project files

- [rendering.py](../../examples/rendering/rendering.py): builds the room, the objects, their materials, the lights,
  the world and the camera, in Blender 5.2.
- [rendering.blend](../../examples/rendering/rendering.blend): the file the script saves.
- Recorded by [record-cycles.mjs](../../tools/docs/record-cycles.mjs),
  [record-cycles-denoise.mjs](../../tools/docs/record-cycles-denoise.mjs),
  [record-cycles-animation.mjs](../../tools/docs/record-cycles-animation.mjs),
  [record-cycles-viewport.mjs](../../tools/docs/record-cycles-viewport.mjs) and
  [record-cycles-osl.mjs](../../tools/docs/record-cycles-osl.mjs).
