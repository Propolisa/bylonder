// F12 with Cycles: Blender's own render operator (render.render) in the module, with Cycles loaded on first use
// (render/cycles.js), its result read through the scene's view transform (wasm/render-api.cc) as Blender's render
// window shows it. An animation is one such render a frame.
import { blenderModule } from '../../bmesh/bmesh-wasm.js';
import { checkThreads, files } from '../../port/wasm.js';
import { blendData, pointerStruct, structFind } from '../../python/bpy_rna.js';
import { cyclesWarm, loadCycles } from '../../render/cycles.js';
import { denoiserReady } from '../../render/oidn-page.js';
import { compilingKernels, takeFailure, withhold } from '../../render/cycles-webgpu/device.js';
import { report } from '../../windowmanager/wm-reports.js';
import { tick } from '../../windowmanager/wm-areas.js';

const { exports: x } = blenderModule;

// The Render Result as files of the scene's output format, written by Blender's image writer (Image.save_render), so
// float formats keep their range (Radiance HDR and OpenEXR for an environment rendered with a panoramic camera): one, or
// one a view with Stereoscopy (_L, _R). `suffix`: what a file's name ends in after the frame's number.
const WRITTEN = '/tmp/render/result';
function resultFiles(C, scenePointer) {
  const scene = pointerStruct(structFind('Scene'), scenePointer, scenePointer), { file_format, views_format } = scene.render.image_settings;
  let failure = null;
  try { blendData(C).images.get('Render Result').save_render(WRITTEN + scene.render.file_extension, scene); } catch (error) { failure = error; }
  const written = [...files.keys()].filter((path) => path.startsWith(WRITTEN)).map((path) => ({ blob: new Blob([files.get(path)]), suffix: path.slice(WRITTEN.length), path }));
  for (const { path } of written) files.delete(path);
  // Of a file a view, Blender says they could not be saved when they were (image_save_single's `ok`).
  const views = scene.render.use_multiview && views_format === 'INDIVIDUAL' && written.length > 1;
  if ((failure && !views) || !written.length) {
    const [reason] = String(failure?.__args__?.[0] ?? failure?.message ?? '').replace(/^Error: /, '').split('\n');
    throw Error(`Blender wrote no ${file_format} file${reason && ` (${reason})`}: pick another in Properties > Output`);
  }
  return written;
}

// 8-bit RGBA rows that start at the bottom, as Blender writes them (pixels(at): writes width * height * 4 bytes at
// `at`), as an ImageBitmap.
function bitmap(width, height, pixels) {
  const at = x.malloc(width * height * 4) >>> 0;
  try {
    pixels(at);
    const rows = new Uint8ClampedArray(x.memory.buffer, at >>> 0, width * height * 4), flipped = new Uint8ClampedArray(rows.length);
    for (let y = 0; y < height; y++) flipped.set(rows.subarray((height - 1 - y) * width * 4, (height - y) * width * 4), y * width * 4);
    return createImageBitmap(new ImageData(flipped, width, height));
  } finally {
    x.free(at);
  }
}

// The result as an ImageBitmap.
function resultImage(scene) {
  const size = x.malloc(8) >>> 0;
  try {
    if (!x.render_result_size(scene, size)) throw Error('Cycles made no render result');
    const [width, height] = new Int32Array(x.memory.buffer, size >>> 0, 2);
    return bitmap(width, height, (at) => x.render_result_pixels(scene, at));
  } finally {
    x.free(size);
  }
}

// Cycles' display updates while it renders (wasm/cycles-display.cc), each one newer than the last shown given to
// show() as an ImageBitmap through the scene's view transform, as Blender's Image Editor draws them.
function displayUpdates(cycles, scene) {
  const size = x.malloc(8) >>> 0;
  let linear = 0, seen = cycles.cycles_display_frame(0, size, 0);
  const sized = () => new Int32Array(x.memory.buffer, size >>> 0, 2);
  return {
    async show(show) {
      const [width, height] = sized();
      if (!linear && width * height) linear = x.malloc(width * height * 16) >>> 0;
      if (!linear) return void cycles.cycles_display_frame(seen, size, 0);
      const generation = cycles.cycles_display_frame(seen, size, linear);
      const [w, h] = sized();
      if (w !== width || h !== height) {
        x.free(linear);
        linear = 0;
        return;
      }
      if (generation === seen) return;
      seen = generation;
      show(await bitmap(width, height, (at) => x.render_display_pixels(scene(), linear, width, height, at)));
    },
    dispose() { x.free(linear); x.free(size); },
  };
}

const OPERATOR_RUNNING_MODAL = 1 << 0, OPERATOR_FINISHED = 1 << 2;

const cancelled = () => new DOMException('Render cancelled', 'AbortError');

// A frame source (editors/render/host.js) for the scene in `world`, rendered by Cycles in Blender's render job (F12's
// invoke), on a thread of its own while the page goes on. Cancel stops the job and resolves once the frame's loop has
// ended the operator, so it ends once and never stays in Blender's window. With `follow` (render/live.js) an animation's
// frames are rendered, each one the scene at that frame; without it the scene as it is.
export async function cyclesSource(world, follow) {
  const cycles = await loadCycles();
  const blender = world.mainSync.blender, scene = () => blender.scene;
  const { cycles: { use_denoising }, compositing_node_group } = pointerStruct(structFind('Scene'), scene(), scene());
  if (use_denoising || compositing_node_group) await denoiserReady();
  let stopped = false, rendering = null, release = null, stage = null;
  // Not a timer where there is another way: browsers run those of a page in the background once a minute at last.
  const never = new Int32Array(new SharedArrayBuffer(4));
  const pause = (ms) => Atomics.waitAsync?.(never, 0, 0, ms).value ?? new Promise((resolve) => setTimeout(resolve, ms));
  const stop = () => {
    if (!stopped && rendering) x.render_job_stop(blender.C, scene());
    stopped = true;
  };
  // What the render is at, or Cycles' own `text` where it says more, with the kernels the GPU still compiles, which a first
  // render on it waits for.
  const status = (done, text = '') => `${text || `Rendering ${Math.round(done * 100)}%`}${compilingKernels() ? `, GPU kernels to compile: ${compilingKernels()}` : ''}`;
  async function run(progress, show) {
    const updates = displayUpdates(cycles, scene);
    // Cycles renders Main: Babylon's changes and its own meshes are written there first.
    const job = world.mainSync.withMeshes(() => {
      x.view_simulate_shutter(blender.C);
      return blender.invoke('render.render', {}, { type: 'F12' });
    });
    let ended = null;
    try {
      if (!(job.status & (OPERATOR_RUNNING_MODAL | OPERATOR_FINISHED))) throw Error(job.report || 'Cycles did not render');
      for (let wait = 5; x.render_job_running(blender.C, scene()); wait = Math.min(wait * 2, 200)) {
        checkThreads(x);
        const done = x.render_job_progress(blender.C, scene());
        // What it throws (Cancel) is thrown on once the job has ended.
        try { if (!stopped) progress?.(done, 1, status(done, blenderModule.cString(x.render_job_status()))); } catch (error) { ended = error; stop(); }
        if (show && !stopped) await updates.show(show);
        await pause(stopped ? 20 : wait);
        // The window ends a job that is done, also where no animation frame runs it (a page in the background).
        tick();
      }
      if (ended) throw ended;
    } finally {
      updates.dispose();
      // The job's end ends the operator (screen_render_modal).
      if (job.op) blender.modal(job.op, { type: 'TIMER' });
    }
  }
  async function render(frame, progress, show) {
    await cyclesWarm();
    if (stopped) throw cancelled();
    // The scene is taken hold of once there is a frame to render, not by a render cancelled while Cycles was loading.
    stage ??= follow?.();
    await stage?.advance(frame, progress);
    if (stopped) throw cancelled();
    takeFailure();
    await run(progress, show);
    const failure = !stopped && takeFailure();
    if (failure) {
      report('WARNING', `Cycles' WebGPU device stopped (${failure}): rendering on the CPU`);
      // An animation's later frames too.
      release ??= withhold();
      await run(progress, show);
    }
    if (stopped) throw cancelled();
    return resultImage(scene());
  }
  return {
    label: 'Cycles',
    renderFrame: (frame, progress, show) => (rendering = render(frame, progress, show)),
    files: () => resultFiles(blender.C, scene()),
    async dispose() {
      stop();
      await rendering?.catch(() => {});
      release?.();
      stage?.dispose();
    },
  };
}
