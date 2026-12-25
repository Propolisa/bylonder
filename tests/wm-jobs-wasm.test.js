// Window-manager jobs on threads of their own, as in desktop Blender (wasm/platform.cc): drawing the Add Modifier menu
// starts the job that reads the asset list of its catalogs (Blender's Essentials library, files the job reads through
// the page's file system, port/thread-files.js) and returns at once, showing Loading Asset Libraries; the menu lists the
// catalogs once the window, handled until no job runs (wm_jobs_running), has ended the job. On one thread
// (Preferences > System > Bylonder > Threads Off, a page that is not cross-origin isolated) the same job runs to its end
// where it starts instead of never running. Then motion tracking on those threads (Blender's libmv, with Ceres): the
// features of a made shot detected, tracked over its frames, and its camera solved.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const threads = process.env.WM_JOBS_THREADS ?? '4';
process.env.BYLONDER_THREADS = threads;
const { blenderMain, blenderModule, datafiles } = await import('../src/bmesh/bmesh-wasm.js');
await import('../src/python/bpy_interface.js');
const { blendData, contextStruct, pointerStruct, setContextPointer, structFind } = await import('../src/python/bpy_rna.js');
const { files } = await import('../src/port/wasm.js');
const { blenderWindow } = await import('../src/windowmanager/wm-areas.js');

await datafiles;
const { exports: x } = blenderModule;
const main = blenderMain();
setContextPointer(main.C);
main.run('mesh.primitive_cube_add', {});
const MENU = 'OBJECT_MT_modifier_add_root_catalogs';
const catalogs = () => (main.menu(MENU).text.match(/"menu":"OBJECT_MT_add_modifier_catalog_assets"/g) ?? []).length;

const start = performance.now();
const before = catalogs();
const drawn = performance.now() - start;
assert.ok(x.wm_jobs_running(main.C), 'drawing the menu started the asset list job');
let ticks = 0;
for (; x.wm_jobs_running(main.C) || x.wm_pending(main.C); ticks++) {
  assert.ok(performance.now() - start < 30000, 'the asset list job ends');
  x.wm_tick(main.C);
  await new Promise((resolve) => setTimeout(resolve, 5));
}
const loaded = performance.now() - start, after = catalogs();
assert.ok(after > before, `the menu lists the library's catalogs once the job ended: ${before} before, ${after} after`);
const times = `menu drawn in ${drawn.toFixed(0)} ms, catalogs listed after ${loaded.toFixed(0)} ms (${ticks} window ticks)`;

// A shot of 24 marks in space, 5 frames of a camera that passes them turning, as BMP files (rows bottom up).
const [WIDTH, HEIGHT, FOCAL, FRAMES] = [320, 180, 350, 5];
const marks = Array.from({ length: 24 }, (_, i) => [((i % 6) - 2.5) * 1.2, (Math.floor(i / 6) - 1.5) * 1.05, 8 + (i * 7 % 24) / 5, i]);
function shot(frame) {
  const bytes = new Uint8Array(54 + WIDTH * HEIGHT * 3).fill(128, 54), view = new DataView(bytes.buffer), t = frame / (FRAMES - 1), turn = 0.14 * (t - 0.5);
  bytes.set([0x42, 0x4d]);
  for (const [at, value] of [[2, bytes.length], [10, 54], [14, 40], [18, WIDTH], [22, HEIGHT], [26, 1 | (24 << 16)], [34, WIDTH * HEIGHT * 3]]) view.setUint32(at, value, true);
  for (const [px, py, pz, angle] of marks) {
    const [dx, dy, dz] = [px + 1 - 2 * t, py - 0.3 * t, pz - 0.6 * t], depth = Math.cos(turn) * dz - Math.sin(turn) * dx;
    const cx = WIDTH / 2 + FOCAL * (Math.cos(turn) * dx + Math.sin(turn) * dz) / depth, cy = HEIGHT / 2 + FOCAL * dy / depth;
    for (let y = Math.max(0, Math.floor(cy) - 8); y < Math.min(HEIGHT, cy + 8); y++) {
      for (let x = Math.max(0, Math.floor(cx) - 8); x < Math.min(WIDTH, cx + 8); x++) {
        const [u, v] = [x + 0.5 - cx, y + 0.5 - cy], along = Math.cos(angle) * u + Math.sin(angle) * v, across = Math.cos(angle) * v - Math.sin(angle) * u;
        bytes.fill(128 + 110 * Math.tanh(along) * Math.tanh(across) / (1 + Math.exp(2 * (Math.hypot(u, v) - 6))), 54 + (y * WIDTH + x) * 3, 54 + (y * WIDTH + x + 1) * 3);
      }
    }
  }
  return bytes;
}
for (let frame = 0; frame < FRAMES; frame++) files.set(`/tmp/shot_${frame + 1}.bmp`, shot(frame));
const clip = blendData().movieclips.load('/tmp/shot_1.bmp'), { scene } = contextStruct(main.C), { tracking } = clip;
Object.assign(scene, { frame_start: 1, frame_end: FRAMES });
const RECT = { x: 0, y: 0, width: 800, height: 600 }, area = blenderWindow().area(20);
blenderWindow().size = RECT;
area.layout(RECT, { 0: RECT });
pointerStruct(structFind('Area'), 0, area.pointer).spaces.active.clip = clip;
const track = (idname, props = {}) => area.inContext(0, () => assert.equal(main.run(idname, props).status, 4, idname));
track('clip.detect_features', { min_distance: 12, margin: 12, threshold: 0.05 });
assert.ok(tracking.tracks.length >= 16, `${tracking.tracks.length} features of the shot's marks are detected`);
track('clip.track_markers', { backwards: false, sequence: true });
const whole = [...tracking.tracks].filter((each) => each.markers.length === FRAMES && !each.markers[FRAMES - 1].mute).length;
assert.ok(whole >= 12, `${whole} tracks follow their marks through every frame`);
tracking.camera.focal_length_pixels = FOCAL;
Object.assign(tracking.objects[0], { keyframe_a: 1, keyframe_b: FRAMES });
track('clip.solve_camera');
const { is_valid: solved, average_error: error } = tracking.reconstruction;
assert.ok(solved && error < 0.3, `the camera solves (${error} px)`);

if (threads === '1') {
  console.log(times);
} else {
  assert.ok(drawn < loaded / 4, `the page went on while the job read the library: ${times}`);
  const inline = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, WM_JOBS_THREADS: '1' }, encoding: 'utf8' });
  assert.equal(inline.status, 0, `on one thread: ${inline.stderr || inline.stdout}`);
  console.log(`wm jobs: the asset list loads on a job's thread, ${times}; on one thread where it starts, ${inline.stdout.trim()}`);
}
process.exit(0);
