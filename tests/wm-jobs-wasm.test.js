// Window-manager jobs on threads of their own, as in desktop Blender (wasm/platform.cc): drawing the Add Modifier menu
// starts the job that reads the asset list of its catalogs (Blender's Essentials library, files the job reads through
// the page's file system, port/thread-files.js) and returns at once, showing Loading Asset Libraries; the menu lists the
// catalogs once the window, handled until no job runs (wm_jobs_running), has ended the job. On one thread
// (Preferences > System > Bylonder > Threads Off, a page that is not cross-origin isolated) the same job runs to its end
// where it starts instead of never running. An asset shelf's previews load both ways. Then motion tracking on those threads (Blender's libmv, with Ceres): the
// features of a made shot detected, tracked over its frames, and its camera solved; an undo
// ends the job.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const threads = process.env.WM_JOBS_THREADS ?? '4';
process.env.BYLONDER_THREADS = threads;
const { blenderMain, blenderModule, datafiles } = await import('../src/bmesh/bmesh-wasm.js');
await import('../src/python/bpy_interface.js');
const { blendData, contextStruct, pointerStruct, setContextPointer, structFind } = await import('../src/python/bpy_rna.js');
const { files } = await import('../src/port/wasm.js');
const { blenderWindow, essentialsChanged } = await import('../src/windowmanager/wm-areas.js');
const { SPACE_VIEW3D, RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER } = await import('../src/windowmanager/wm-window.js');
const { regionLayout } = await import('../src/editors/interface/ui-tree.js');

const { exports: x } = blenderModule;
const main = blenderMain();
setContextPointer(main.C);
main.run('mesh.primitive_cube_add', {});
// A view in a paint mode from the start (a file saved in one) shows its asset shelf before Blender's datafiles are in place.
const view = blenderWindow().area(SPACE_VIEW3D), SHELF = [RGN_TYPE_ASSET_SHELF, RGN_TYPE_ASSET_SHELF_HEADER], narrow = { x: 0, y: 0, width: 200, height: 600 };
view.layout(narrow, { 0: narrow });
view.inContext(0, () => main.run('object.mode_set', { mode: 'SCULPT' }));
const heights = view.regionsShown(SHELF);
view.layout(narrow, { 0: narrow, ...Object.fromEntries(SHELF.map((type) => [type, { ...narrow, height: heights[type] }])) });
view.inContext(RGN_TYPE_ASSET_SHELF, (C) => regionLayout(C));
await datafiles;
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

// An asset shelf's tiles get the previews saved with its brushes, a job's work; on one thread, where that job would end
// before it is asked for any and start again at every redraw, a redraw loads one.
const tick = async () => { blenderWindow().tick(); await new Promise((resolve) => setTimeout(resolve, 5)); };
const tilesOf = (node) => (node?.type === 'PREVIEW_TILE' ? [node] : node && typeof node === 'object' ? Object.values(node).flatMap(tilesOf) : []);
let tiles = [];
for (const from = performance.now(); (!tiles.length || !tiles.every((tile) => tile.icon_pixels)) && performance.now() - from < 30000; await tick()) {
  tiles = tilesOf(view.inContext(RGN_TYPE_ASSET_SHELF, (C) => regionLayout(C)));
}
assert.ok(tiles.length && tiles.every((tile) => tile.icon_pixels), `${tiles.filter((tile) => tile.icon_pixels).length} of the asset shelf's ${tiles.length} tiles have their previews`);
for (let i = 0; i < 200 && x.wm_jobs_running(main.C); i++) await tick();
assert.ok(!x.wm_jobs_running(main.C), 'and nothing goes on loading');
// The brush's cursor at the pointer is Blender's, in the paint modes alone. Entering a mode links its brush, now that its file is there.
for (const mode of ['OBJECT', 'SCULPT']) view.inContext(0, () => main.run('object.mode_set', { mode }));
assert.ok(view.brushCursor(100, 300).draw.some(({ op }) => op === 'lines'), "the brush's circle in Sculpt Mode");
view.inContext(0, () => main.run('object.mode_set', { mode: 'OBJECT' }));
assert.equal(view.brushCursor(100, 300), null, 'none in Object Mode');
view.free();
// The files of the Essentials that arrive once something listed the library, no shelf showing, are listed as well.
if (threads > 1) {
  const GROUPS = '/blender/datafiles/assets/nodes/geometry_nodes_essentials.blend', bytes = files.get(GROUPS);
  const listed = async (interrupt = () => {}) => {
    essentialsChanged();
    catalogs();
    interrupt();
    for (catalogs(); x.wm_jobs_running(main.C) || x.wm_pending(main.C);) await tick();
    return catalogs();
  };
  files.delete(GROUPS);
  assert.ok(await listed() < after, 'without the file the menu lists fewer');
  files.set(GROUPS, bytes);
  assert.equal(await listed(), after, 'and all once it is there');
  // A file that opens ends the window's jobs: a list it interrupts is read again.
  const file = main.writeBlend();
  assert.equal(await listed(() => main.writeBlend()), after, 'and all after a save as it read them');
  assert.equal(await listed(() => main.readBlend(file)), after, 'and all after a file opened as it read them');
}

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
const space = pointerStruct(structFind('Area'), 0, area.pointer).spaces.active;
space.clip = clip;
const track = (idname, props = {}) => area.inContext(0, () => assert.equal(main.run(idname, props).status, 4, idname));
track('clip.detect_features', { min_distance: 12, margin: 12, threshold: 0.05 });
assert.ok(tracking.tracks.length >= 16, `${tracking.tracks.length} features of the shot's marks are detected`);
track('clip.track_markers', { backwards: false, sequence: true });
const whole = [...tracking.tracks].filter(({ markers }) => markers.find_frame(FRAMES)?.mute === false).length;
assert.ok(whole >= 12, `${whole} tracks follow their marks through every frame`);
tracking.camera.focal_length_pixels = FOCAL;
Object.assign(tracking.objects[0], { keyframe_a: 1, keyframe_b: FRAMES });
track('clip.solve_camera');
const { is_valid: solved, average_error: error } = tracking.reconstruction;
assert.ok(solved && error < 0.3, `the camera solves (${error} px)`);
// An undo while tracking ends the job and leaves none of its markers, though the clip is the same in both steps, and
// though a step undone before is still there to redo.
track('clip.clear_track_path', { action: 'ALL', clear_active: false });
main.frame = 1;
main.undoInit();
const markers = () => [...tracking.tracks].reduce((sum, each) => sum + each.markers.length, 0), untracked = markers();
const cleared = main.undoPush('Clear Track Path');
scene.frame_end = FRAMES - 1;
const shorter = main.undoPush('End');
for (const run of ['first', 'after a redo']) {
  assert.ok(blenderWindow().invoke(area, 'clip.track_markers', { backwards: false, sequence: true }).modal, 'tracking runs as a job');
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(main.undoLoad(cleared));
  assert.deepEqual([x.wm_jobs_running(main.C), scene.frame_end, markers()], [0, FRAMES, untracked], `an undo ends the tracking job without its markers, ${run}`);
  blenderWindow().tick();
  assert.ok(main.undoLoad(shorter), 'and leaves the step to redo');
}
// An undo past the opening of a clip leaves its editor without one, and another's clip where it was.
const editor = pointerStruct(structFind('Area'), 0, blenderWindow().area(20).pointer).spaces.active;
editor.clip = blendData().movieclips.load('/tmp/shot_2.bmp');
main.undoPush('Open Clip');
main.undoLoad(cleared);
assert.deepEqual([editor.clip, space.clip?.name], [null, clip.name]);

if (threads === '1') {
  console.log(times);
} else {
  assert.ok(drawn < loaded / 4, `the page went on while the job read the library: ${times}`);
  const inline = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, WM_JOBS_THREADS: '1' }, encoding: 'utf8' });
  assert.equal(inline.status, 0, `on one thread: ${inline.stderr || inline.stdout}`);
  console.log(`wm jobs: the asset list loads on a job's thread, ${times}; on one thread where it starts, ${inline.stdout.trim()}`);
}
process.exit(0);
