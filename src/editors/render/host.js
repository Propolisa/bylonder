import { createWriter } from '../../render/output.js';
import { report } from '../../windowmanager/wm-reports.js';
import { errorText } from '../../windowmanager/wm-errors.js';
import { outputSpec, encodeSize, fileFormats } from '../../render/formats.js';
import { outputSize } from '../../blenkernel/scene/render.js';
import { pointerStruct, structFind } from '../../python/bpy_rna.js';
import './result.css';
import { onPreparing } from '../../render/ready.js';
import { frameRate } from '../../blenkernel/scene/time.js';
import { cyclesSource } from './cycles-source.js';
import { sceneEngine } from '../../render/cycles.js';

const cancelled = () => new DOMException('Render cancelled', 'AbortError');
// A frame's promise, rejected on Cancel: a frame can wait on modifiers that take very long, and disposing the render
// context stops them.
const untilCancelled = (promise, signal) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(cancelled()), { once: true });
  promise.then(resolve, reject);
});
// A frame's picture on the canvas a video is made of, clear of the frame before (a film can be transparent) and at its own
// size: the last column and row of an odd one fill the even size a video has.
function paint(ctx, image) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  ctx.clearRect(0, 0, image.width, image.height);
  ctx.drawImage(image, 0, 0);
}
// What a promise gave by now, else null.
const ready = (promise) => Promise.race([promise.catch(() => null), new Promise((resolve) => setTimeout(resolve, 0, null))]);
// A source still opening on Cancel is closed once it opens.
const openUntilCancelled = (opening, signal) => untilCancelled(opening, signal).catch((error) => {
  if (signal.aborted) opening.then((source) => source.dispose(), () => {});
  throw error;
});

// Render Image (F12), Render Animation (Ctrl F12) and View Render (F11). A job renders the live scene through its
// camera, or the Video Sequencer's edit, and shows progress and the result in a Render Result window, like Blender's
// render window.
//   live: open(size) -> the live scene's frame source; follow() -> the live scene at each frame, for Cycles (render/live.js)
//   sceneAudio({ frameStart, frameEnd, sampleRate }, { signal }) -> the scene's sound over those frames, or null
//   sequencer: { hasStrips(), openCompositor({ frameStart, frameEnd, width, height }) } for Post Processing > Sequencer
// The wall clock: a live render puts the window on its virtual clock.
const now = performance.now.bind(performance);

export function createRenderHost({ world, live, sceneAudio, sequencer, name = () => 'render' }) {
  let job = null, last = null;
  const win = document.createElement('section');
  win.className = 'render-result';
  win.hidden = true;
  win.tabIndex = -1;
  win.setAttribute('aria-label', 'Render Result');
  win.innerHTML = '<header><span>Render Result</span><button data-close title="Close (Esc)" aria-label="Close">×</button></header><div class="render-result-view"><canvas></canvas></div><div class="render-result-progress" hidden><div></div></div><footer><span data-status></span><span class="render-result-actions"><button data-cancel>Cancel</button><button data-save>Save As…</button></span></footer>';
  document.body.append(win);
  const view = win.querySelector('canvas'), status = win.querySelector('[data-status]');
  const cancelButton = win.querySelector('[data-cancel]'), saveButton = win.querySelector('[data-save]');
  // It takes the keys, as Blender's window does: Escape after the page's Render menu, whose document had them, cancels.
  const show = () => { win.hidden = false; win.focus({ preventScroll: true }); };
  const setStatus = text => { status.textContent = text; };
  const bar = win.querySelector('.render-result-progress');
  // How far the job is (0 to 1), or null to hide the bar.
  const setProgress = (part) => { bar.hidden = part === null; bar.firstChild.style.width = `${(part ?? 0) * 100}%`; };
  const sync = () => { cancelButton.hidden = !job; saveButton.hidden = !!job || !last; };
  const draw = bitmap => { view.width = bitmap.width; view.height = bitmap.height; view.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close(); };
  const download = ({ blob, filename }) => {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };
  const clock = start => { const s = (now() - start) / 1000; return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`; };

  async function run(kind) {
    if (job) return;
    const settings = world.renderSettings.state, time = world.animation.time.state;
    const edit = settings.render.useSequencer && sequencer?.hasStrips(), cycles = !edit && sceneEngine(world) === 'CYCLES';
    let spec;
    const scene = world.mainSync.blender.scene, { render } = pointerStruct(structFind('Scene'), scene, scene);
    // A still is shown first and saved on request, so Render Image renders whatever the output format; a format the
    // browser cannot write (OpenEXR) or a video one saves the still as PNG, as Blender's Save As offers; Cycles' images
    // are written by Blender itself, in any format.
    let note = '';
    try { spec = cycles && !render.is_movie_format ? { kind: 'image' } : outputSpec(render); } catch (error) {
      if (kind !== 'image') { last = null; sync(); show(); setStatus('Render failed: ' + error.message); return; }
      note = `saved as PNG: ${error.message.replace(/^The browser/, 'the browser')}`;
    }
    if (kind === 'image' && (!spec || spec.kind === 'video')) spec = { kind: 'image', ...fileFormats.PNG, quality: 1 };
    const video = spec.kind === 'video', size = encodeSize(outputSize(settings.render), video);
    if (video && cycles && render.use_multiview) report('WARNING', note = 'a video shows the first view of Stereoscopy only; images hold every view');
    const frames = [];
    if (kind === 'image') frames.push(Math.round(world.animation.time.frame));
    else for (let f = time.frameStart; f <= time.frameEnd; f += time.frameStep) frames.push(f);
    const controller = new AbortController(), signal = controller.signal;
    const started = now();
    job = { controller, kind };
    last = null; sync(); show();
    setStatus('Preparing render…');
    setProgress(0);
    const preparing = onPreparing.add(({ ready, total }) => { setStatus(`Preparing render | compiling shaders: ${ready} of ${total} materials ready | ${clock(started)}`); setProgress(total ? ready / total : 0); });
    let source = null, writer = null, sound = null, audio = null, done = 0;
    try {
      // The sequencer mixes its sound first; the scene's mixes while its frames render.
      sound = spec.audio && !edit && sceneSound(frames, spec.audio.rate, signal);
      source = edit ? await openUntilCancelled(sequencer.openCompositor({ frameStart: frames[0], frameEnd: frames.at(-1), ...size }), signal)
        : cycles ? await openUntilCancelled(cyclesSource(world, kind === 'animation' ? live.follow : null), signal) : await live.open(size);
      onPreparing.remove(preparing);
      const mixing = (part, total) => { setStatus(`Mixing scene sound | ${part} / ${total} | ${clock(started)}`); setProgress(part / total); };
      audio = spec.audio && edit ? await untilCancelled(source.audio(signal, mixing), signal) : null;
      let ctx = null;
      const begin = async (picture) => {
        const { width, height } = encodeSize(picture, video);
        ctx = new OffscreenCanvas(width, height).getContext('2d');
        writer = await createWriter(spec, { width, height, fps: frameRate(time), name: name(), frames: frames.length, audio: !!(audio || sound) });
      };
      // How large a region cropped to is, its first picture tells.
      if (!(cycles && render.use_border && render.use_crop_to_border)) await begin(size);
      for (let index = 0; index < frames.length; index++) {
        if (signal.aborted) throw cancelled();
        const place = frames.length > 1 ? ` | ${index + 1} / ${frames.length}` : '';
        // Pre-rolling a simulation (done of total frames), or a stage of the frame (a sample, Blender's Compositing).
        const catchingUp = (part, total, stage) => {
          if (signal.aborted) throw cancelled();
          setStatus(`Frame ${frames[index]}${place} | ${stage ?? `catching up ${part} / ${total}`} | ${clock(started)}`);
          if (total && (stage || !place)) setProgress((index + part / total) / frames.length);
        };
        const image = await untilCancelled(source.renderFrame(frames[index], catchingUp, draw), signal);
        if (!writer) await begin(image);
        paint(ctx, image);
        image.close?.();
        draw(await createImageBitmap(ctx.canvas));
        if (video) await writer.add(new VideoFrame(ctx.canvas, { timestamp: Math.round(index * 1e6 / frameRate(time)) }));
        else await writer.add(source.files?.() ?? ctx.canvas, frames[index]);
        done++;
        setProgress(done / frames.length);
        setStatus(`Frame ${frames[index]} | ${done} / ${frames.length} | ${ctx.canvas.width} x ${ctx.canvas.height} | ${source.label} | ${clock(started)}`);
      }
      if (sound) {
        setStatus(`Mixing scene sound | ${clock(started)}`);
        audio = await untilCancelled(sound(), signal);
      }
      if (audio) await writer.addAudio(audio);
      last = await writer.finish();
      writer = null;
      setStatus(`Finished ${frames.length === 1 ? 'frame ' + frames[0] : frames.length + ' frames'} in ${clock(started)} | ${last.filename}${[source.files && !video ? '' : note, ...(source.warnings ?? [])].filter(Boolean).map((w) => ' | ' + w).join('')}`);
      if (kind === 'animation') download(last);
    } catch (error) {
      const cancel = error?.name === 'AbortError', ended = cancel ? 'Render cancelled' : 'Render failed: ' + errorText(error);
      setStatus(ended);
      if (!cancel) report('ERROR', ended, { stack: error?.stack });
      // The sound still being mixed ends too.
      controller.abort();
      await source?.dispose();
      source = null;
      if (kind === 'animation' && done && writer) {
        audio ??= sound && await ready(sound());
        last = await framesDone(writer, audio, done / frameRate(time)).catch(() => null);
      }
      if (last) setStatus(`${ended} | ${done} of ${frames.length} frames | ${last.filename}${spec.audio && !audio ? ' | without sound' : ''}`);
      else await writer?.cancel();
    } finally {
      onPreparing.remove(preparing);
      await source?.dispose();
      setProgress(null);
      job = null; sync();
    }
  }

  // The file of the frames an animation had when it was cancelled or failed, as Blender keeps those it wrote; a video's with
  // its sound (null where that was not mixed yet) up to there.
  async function framesDone(writer, audio, seconds) {
    if (audio) await writer.addAudio({ ...audio, samples: audio.samples.map((channel) => channel.subarray(0, Math.round(seconds * audio.sampleRate))) });
    return writer.finish();
  }

  // The scene's sound over the frames, mixed from now on in a render context of its own (sceneAudio); silence when the
  // scene makes none, as Blender writes a video's sound track.
  function sceneSound(frames, sampleRate, signal) {
    const fps = frameRate(world.animation.time.state), sound = sceneAudio({ frameStart: frames[0], frameEnd: frames.at(-1), sampleRate }, { signal });
    sound.catch(() => {});
    const silence = () => { const length = Math.round((frames.length / fps) * sampleRate); return { samples: [new Float32Array(length), new Float32Array(length)], sampleRate }; };
    return async () => (await sound) ?? silence();
  }

  cancelButton.onclick = () => job?.controller.abort();
  saveButton.onclick = () => last && download(last);
  // Closing the window during a render cancels it, as closing Blender's render window does.
  win.querySelector('[data-close]').onclick = () => { job?.controller.abort(); win.hidden = true; };
  return {
    renderImage: () => run('image'),
    renderAnimation: () => run('animation'),
    // F11: show or hide the last result.
    viewRender() { win.hidden = !win.hidden && !job; },
    get busy() { return !!job; },
    get open() { return !win.hidden; },
    // Escape cancels a running render, otherwise closes the window.
    escape() { if (job) { job.controller.abort(); return true; } if (!win.hidden) { win.hidden = true; return true; } return false; },
    dispose() { job?.controller.abort(); win.remove(); },
  };
}
