// Frame timeliness of the 3D View, Bylonder in Chrome against Blender, with the same key points on both: each view
// change, the end of the frame drawn after it, and in Chrome that frame's swap and presentation (from Chrome's trace).
// The view turns every 4 ms from inside each app (600 changes a run), so input handling is left out on both. Cases:
// GPUs (Windows' per-program preference, low-power and high-performance) x backends (WebGL 2, WebGPU) x scenes (the
// default cube; with a 131k-face UV sphere) x modes (Object, Edit) x shading (Solid, Wireframe) x runs, Blender for
// each GPU, and with --cache Chrome's first frames after a cold start against those after a reload. Writes each run's
// timings, a screenshot of each case, summary.txt and report.html (every case side by side) to the output directory.
// usage: node bench/frame-latency.mjs [--runs 3] [--gpus low-power,high-performance] [--backends webgl2,webgpu]
//   [--apps chrome,blender] [--scenes small,large] [--modes object,edit] [--shadings solid,wireframe] [--cache]
//   [--compositor]   (also Chrome with Preferences > System > Bylonder > Low-Latency Views off, through the compositor)
//   [--blend file.blend]   (that file in both apps, through File > Open in Bylonder, in place of the built-in scenes)
//   [--case "name: path=value; ..."]...   (each case also with these assignments, made the same way in both apps through
//     Blender's RNA: space. is the 3D View's SpaceView3D, data. is bpy.data, [key=value] keeps a collection's matching
//     items, values are Python literals; e.g. --case "no-bones: space.overlay.show_bones=False" --case
//     "rig-hidden: data.objects[type=ARMATURE].hide_viewport=True"; undone before the next case)
//   [--profile]   (a CPU profile of each run, its self time by file and function summarized: Chrome's as
//     <case>-<run>.cpuprofile, Blender's main thread sampled with its symbols (native-sampler.ps1, Windows) as
//     <case>-<run>.collapsed.txt, collapsed stacks for speedscope or a flame graph)
//   [--out dir] [--report dir]   (E2E_URL: a running app, else dist/ is built and served; E2E_CHROME: the Chrome)
// Windows: Chrome is a copy of the installed one in .tools/chrome, so its GPU preference is its own; the windows open
// off the screen, on Desktop 2 when .tools/virtualdesktop/VirtualDesktop.exe is there.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, startServer } from '../tests/e2e/app.mjs';
import { TOOLS } from '../tests/e2e/tools.mjs';
import { referenceBlender } from '../tests/blender-reference.js';
import { report } from './frame-latency-report.mjs';

// A --case argument: its name and assignments.
const caseOf = (text) => { const [name, sets = ''] = text.split(/:(.*)/s); return { name: name.trim(), sets: sets.split(';').map((s) => s.trim()).filter(Boolean) }; };
const option = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? fallback : process.argv[i + 1]; };
const list = (name, fallback) => option(name, fallback).split(',');
const windows = process.platform === 'win32';
const PLAN = {
  runs: +option('runs', '3'), gpus: windows ? list('gpus', 'low-power,high-performance') : ['default'], backends: list('backends', 'webgl2,webgpu'),
  apps: list('apps', 'chrome,blender'), modes: list('modes', 'object,edit'), shadings: list('shadings', 'solid,wireframe'),
  cases: [{ name: 'as-opened', sets: [] }, ...process.argv.flatMap((a, i) => (process.argv[i - 1] === '--case' ? [caseOf(a)] : []))],
  blend: option('blend', null), profile: process.argv.includes('--profile'),
};
// A .blend replaces the built-in scenes, named by its file.
PLAN.scenes = PLAN.blend ? [PLAN.blend.split(/[\\/]/).pop().replace(/\.blend$/, '')] : list('scenes', 'small,large');
const OUT = option('report', null) ?? option('out', fileURLToPath(new URL(`results/frame-latency-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}/`, import.meta.url)));
const MOVER = join(TOOLS.root, 'virtualdesktop', 'VirtualDesktop.exe');
const GPU_PREFERENCE = { 'low-power': 1, 'high-performance': 2 };
const run = (file, args) => new Promise((done) => execFile(file, args, { windowsHide: true }, (_, out) => done(String(out ?? '').trim())));

// Windows' graphics preference of a program (HKCU, no admin), restored after `work`.
async function withGpu(exe, gpu, work) {
  if (!windows || !(gpu in GPU_PREFERENCE)) return work();
  const key = 'HKCU\\Software\\Microsoft\\DirectX\\UserGpuPreferences', path = exe.replaceAll('/', '\\');
  const before = (() => { try { return execFileSync('reg', ['query', key, '/v', path], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().match(/REG_SZ\s+(.*)/)?.[1].trim(); } catch { return null; } })();
  execFileSync('reg', ['add', key, '/v', path, '/t', 'REG_SZ', '/d', `GpuPreference=${GPU_PREFERENCE[gpu]};`, '/f'], { stdio: 'ignore' });
  try { return await work(); } finally {
    execFileSync('reg', before ? ['add', key, '/v', path, '/t', 'REG_SZ', '/d', before, '/f'] : ['delete', key, '/v', path, '/f'], { stdio: 'ignore' });
  }
}

// A window off the screen, moved to Desktop 2 when the mover is there, then brought onto that desktop's screen.
async function toDesktop(handleOf) {
  if (!windows || !existsSync(MOVER)) return false;
  for (let k = 0; k < 50; k++) {
    const handle = await handleOf();
    if (/^\d+$/.test(handle)) return /moved/i.test(await run(MOVER, ['/GetDesktop:1', `/MoveWindowHandle:${handle}`]));
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

function chromeExecutable() {
  if (process.env.E2E_CHROME || !windows) return process.env.E2E_CHROME;
  const copy = join(TOOLS.root, 'chrome', 'chrome.exe'), installed = 'C:/Program Files/Google/Chrome/Application';
  if (!existsSync(copy) && existsSync(installed)) cpSync(installed, join(TOOLS.root, 'chrome'), { recursive: true });
  return existsSync(copy) ? copy : undefined;
}

async function openChrome(executablePath, url, lowLatency = true) {
  const browser = await chromium.launch({ headless: false, executablePath, args: ['--window-size=1280,800', '--window-position=-32000,-32000', '--disable-features=CalculateNativeWinOcclusion',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--enable-unsafe-webgpu', '--no-first-run'] });
  const context = await browser.newContext({ viewport: null });
  // Low-Latency Views as the preference remembers it for the next start (views.js).
  await context.addInitScript((on) => { try { localStorage.setItem('bylonder-low-latency-views', on ? '1' : '0'); } catch {} }, lowLatency);
  const page = await context.newPage(), title = `frame-latency-${process.pid}-${Date.now()}`;
  await page.setContent(`<title>${title}</title>`);
  const moved = await toDesktop(() => run('powershell', ['-NoProfile', '-Command', `(Get-Process chrome | Where-Object { $_.MainWindowTitle -like '${title}*' } | Select-Object -First 1).MainWindowHandle`]));
  const cdp = await page.context().newCDPSession(page), { windowId } = await cdp.send('Browser.getWindowForTarget');
  if (moved || !windows) await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 40, top: 40, width: 1280, height: 800, windowState: 'normal' } });
  const loaded = await load(page, url);
  await fitView(page, loaded.frame, cdp, windowId);
  return { browser, page, cdp, loaded };
}

// The app at `url` with Bylonder's Default Cube (or reloaded) until its 3D View draws: ms from navigation, and the view's frame.
async function load(page, url) {
  const started = Date.now();
  await (url ? page.goto(`${url}#example=cube`) : page.reload());
  // A first visit shows the splash, a reload reopens the project without it.
  const ready = page.waitForFunction(() => document.querySelector('iframe[src*="viewport.html"]')?.contentWindow?.__bylonder?.editor, null, { timeout: 180000 });
  await Promise.race([ready, page.locator('[class*=splash]').first().waitFor({ timeout: 180000 }).then(() => page.keyboard.press('Escape'))]);
  await ready;
  const frame = page.frames().find((f) => f.url().includes('viewport.html'));
  await frame.evaluate(() => new Promise((r) => window.__bylonder.views.input.editorCamera.getScene().onAfterRenderObservable.addOnce(r)));
  return { ms: Date.now() - started, frame };
}

// A .blend opened with File > Open, as the e2e tests open one: its folder (the .blend and the files beside it, which
// Find Missing Files is pointed at, as a user picks it) written to the browser's storage, then picked there. The files
// reach the page through a route, not as arguments.
const FOLDER_SKIPS = /\.(blend\d+|glb|gltf|fbx|zip)$/i;
async function openBlend(page, path) {
  const folder = dirname(path), files = filesIn(folder).filter((p) => !FOLDER_SKIPS.test(p) && (!/\.blend$/i.test(p) || p === basename(path)));
  await page.route('**/__frame-latency/**', (route) => route.fulfill({ body: readFileSync(join(folder, decodeURIComponent(new URL(route.request().url()).pathname.split('/__frame-latency/')[1]))) }));
  await page.evaluate(async ([name, files]) => {
    const root = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('disk', { create: true })).getDirectoryHandle(name, { create: true });
    for (const file of files) {
      const parts = file.split('/');
      let dir = root;
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const writer = await (await dir.getFileHandle(parts.at(-1), { create: true })).createWritable();
      await (await fetch(`/__frame-latency/${file.split('/').map(encodeURIComponent).join('/')}`)).body.pipeTo(writer);
    }
  }, [basename(folder), files]);
  await page.evaluate(async ([name, blend]) => {
    const root = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('disk')).getDirectoryHandle(name);
    const handle = await root.getFileHandle(blend);
    window.showOpenFilePicker = async () => [handle];
    window.showDirectoryPicker = async () => root;
  }, [basename(folder), basename(path)]);
  await page.click('[data-blender="TOPBAR_MT_file"]');
  await page.getByRole('menuitem', { name: 'Open...' }).click();
  await page.locator('dialog.bl-storage-dialog').getByRole('button', { name: 'Open .blend...', exact: true }).click();
  const missing = page.getByRole('button', { name: 'Choose Folder...' });
  if (await missing.waitFor({ timeout: 120000 }).then(() => true, () => false)) await missing.click();
  // A large file opens in a new 3D View frame, and the files found may load it again: settled once the newest frame
  // has kept the scene for a few seconds.
  for (let stable = 0, last = null; stable < 5; await page.waitForTimeout(1000)) {
    const frame = viewFrame(page), ready = await frame?.evaluate(() => !!window.__bylonder?.views && window.__bylonder.world.scene.meshes.length > 0).catch(() => false);
    stable = ready && frame === last ? stable + 1 : 0;
    last = frame;
  }
}
const viewFrame = (page) => page.frames().filter((f) => f.url().includes('viewport.html')).at(-1);
const filesIn = (dir, prefix = '') => readdirSync(join(dir, prefix), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? filesIn(dir, `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));

// The 3D View maximized, the window sized until the view draws VIEW pixels, as Blender's is (frame-latency.py).
const VIEW = [1280, 720];
async function fitView(page, frame, cdp, windowId) {
  await frame.evaluate(() => window.__bylonder.dock.maximize('viewport'));
  for (let k = 0; k < 4; k++) {
    await page.waitForTimeout(400);
    const [w, h, ratio] = await frame.evaluate(() => { const e = window.__bylonder.views.input.editorCamera.getScene().getEngine(); return [e.getRenderWidth(), e.getRenderHeight(), devicePixelRatio]; });
    if (w === VIEW[0] && h === VIEW[1]) return;
    const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId });
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: bounds.width + Math.round((VIEW[0] - w) / ratio), height: bounds.height + Math.round((VIEW[1] - h) / ratio) } });
  }
}

// The scene, mode and shading; shading through the header's Viewport Shading buttons, which set the space's
// shading.type as Blender's do.
// The scene, mode, shading and case, through Blender's RNA as frame-latency.py sets them: the last case's assignments
// undone, this one's made (space. the 3D View's SpaceView3D, data. bpy.data, [key=value] a collection's matching items).
async function prepare(frame, [scene, mode, shading, sets]) {
  await frame.evaluate(([scene, mode, shading, sets]) => {
    const b = window.__bylonder, bpy = b.modules.bpyRna, context = bpy.contextStruct();
    if (scene === 'large' && !b.world.scene.getMeshByName('Sphere')) {
      b.runOperator('object.mode_set', { mode: 'OBJECT' });
      b.runOperator('mesh.primitive_uv_sphere_add', { segments: 512, ring_count: 256, radius: 1.5, location: [3, 0, 0] });
    }
    b.runOperator('object.mode_set', { mode: mode.toUpperCase() });
    const view = [...context.screen.areas].filter((a) => a.type === 'VIEW_3D').sort((a, c) => c.width * c.height - a.width * a.height)[0];
    const roots = { space: view.spaces.active, data: bpy.blendData() };
    const literal = (v) => (v === 'True' ? true : v === 'False' ? false : v === 'None' ? null : /^-?\d+(\.\d+)?(e-?\d+)?$/.test(v) ? Number(v) : v.replace(/^(['"])(.*)\1$/, '$2'));
    for (const [target, key, value] of window.__frameLatencyUndo ?? []) target[key] = value;
    window.__frameLatencyUndo = [];
    for (const set of [`space.shading.type='${shading.toUpperCase()}'`, ...sets]) {
      const at = [...set].reduce((found, ch, i, all) => (ch === '=' && all.slice(0, i).filter((c) => c === '[').length === all.slice(0, i).filter((c) => c === ']').length ? i : found), -1);
      const [root, ...path] = set.slice(0, at).trim().split(/\.(?![^[]*\])/), key = path.pop(), value = literal(set.slice(at + 1).trim());
      let targets = [roots[root]];
      for (const part of path) {
        const [, name, field, match] = part.match(/^(\w+)(?:\[(\w+)=([^\]]+)\])?$/);
        targets = targets.flatMap((t) => (field ? [...t[name]].filter((item) => String(item[field]) === String(literal(match))) : [t[name]]));
      }
      for (const target of targets) { window.__frameLatencyUndo.push([target, key, target[key]]); target[key] = value; }
    }
  }, [scene, mode, shading, sets]);
}

// Settled: every effect of the view's scene compiled (Babylon's whenReadyAsync), then the views idle for a second, as
// the e2e tests' quiet() waits (a shader compiled late wakes them). Gives the ms it took.
const settle = (frame) => frame.evaluate(async () => {
  const b = window.__bylonder, started = performance.now();
  await b.views.input.editorCamera.getScene().whenReadyAsync();
  await new Promise((done) => {
    let since = 0;
    const tick = () => {
      const now = performance.now();
      since = b.views.idle ? since || now : 0;
      if ((since && now - since >= 1000) || now - started > 60000) done();
      else requestAnimationFrame(tick);
    };
    tick();
  });
  return Math.round(performance.now() - started);
});

// One run: 600 view changes from inside the page, its renders, and Chrome's frames (main-frame span, swap end,
// presentation), all on the trace clock in microseconds.
async function measure(frame, cdp, profile = false) {
  const chunks = [], collect = ({ value }) => chunks.push(...value);
  if (profile) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
  cdp.on('Tracing.dataCollected', collect);
  const traced = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
  await cdp.send('Tracing.start', { traceConfig: { includedCategories: ['blink.user_timing', 'cc', 'benchmark', 'disabled-by-default-devtools.timeline.frame', 'gpu'] }, transferMode: 'ReportEvents' });
  const page = await frame.evaluate(() => new Promise((done) => {
    const camera = window.__bylonder.views.input.editorCamera, scene = camera.getScene(), engine = scene.getEngine(), draws = [], changes = [], base = camera.alpha;
    const gl = engine._gl, info = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = `${engine.isWebGPU ? 'WebGPU' : 'WebGL 2'}: ${info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : [engine._adapterInfo?.vendor, engine._adapterInfo?.architecture, engine._adapterInfo?.description].filter(Boolean).join(' ')}`;
    let start = 0, i = 0;
    const before = scene.onBeforeRenderObservable.add(() => { start = performance.now(); });
    const after = scene.onAfterRenderObservable.add(() => draws.push([start, performance.now()]));
    performance.mark('frame-latency-sync');
    const sync = performance.getEntriesByName('frame-latency-sync').at(-1).startTime;
    const timer = setInterval(() => {
      i++;
      camera.alpha = base + 0.004 * ((Math.floor(i / 60) % 2 === 0) ? i % 60 : 60 - (i % 60));
      changes.push(performance.now());
      if (i < 600) return;
      clearInterval(timer);
      setTimeout(() => {
        scene.onBeforeRenderObservable.remove(before);
        scene.onAfterRenderObservable.remove(after);
        camera.alpha = base;
        performance.clearMarks('frame-latency-sync');
        done({ renderer, size: [engine.getRenderWidth(), engine.getRenderHeight()], sync, draws, changes });
      }, 300);
    }, 4);
  }));
  await cdp.send('Tracing.end');
  await traced;
  cdp.off('Tracing.dataCollected', collect);
  const cpu = profile ? (await cdp.send('Profiler.stop')).profile : null;
  const offset = chunks.find((e) => e.name === 'frame-latency-sync').ts - page.sync * 1000, us = (ms) => Math.round(ms * 1000 + offset);
  const open = new Map(), spans = [];
  for (const e of chunks) {
    const key = `${e.pid}:${e.id2?.local ?? e.id}:${e.name}`;
    if (e.ph === 'b') open.set(key, e);
    else if (e.ph === 'e' && open.has(key)) { const b = open.get(key); open.delete(key); spans.push({ name: e.name, pid: e.pid, id: b.id2?.local ?? b.id, ts: b.ts, end: e.ts, state: b.args?.frame_reporter?.state }); }
  }
  const frames = spans.filter((s) => s.name === 'PipelineReporter' && /PRESENTED/.test(s.state ?? '')).map((r) => {
    const inside = spans.filter((s) => s.pid === r.pid && s.id === r.id && s.ts >= r.ts && s.end <= r.end);
    const main = inside.find((s) => s.name === 'SendBeginMainFrameToCommit'), swap = inside.find((s) => s.name === 'Swap') ?? inside.find((s) => s.name === 'StartDrawToSwapStart');
    return main && swap && [main.ts, main.end, swap.end, r.end];
  }).filter(Boolean);
  // A low-latency canvas hands its frames to Windows itself, past the compositor: when each present ended.
  const presents = chunks.filter((e) => e.name === 'D3DImageBacking::PresentSwapChain' && (e.ph === 'X' || e.ph === 'E')).map((e) => e.ts + (e.dur ?? 0)).sort((a, b) => a - b);
  return { renderer: page.renderer, size: page.size, changes: page.changes.map(us), draws: page.draws.map(([a, b]) => [us(a), us(b)]), frames, presents, ...(cpu && { cpu, selfTime: selfTime(cpu) }) };
}

// A CPU profile's self time, as shares of its samples: by source file and by function, the largest first.
function selfTime({ nodes, samples }) {
  const byId = new Map(nodes.map((n) => [n.id, n.callFrame])), files = new Map(), functions = new Map();
  for (const id of samples) {
    const { url, functionName, lineNumber } = byId.get(id), file = url.split('/').pop().replace(/-[\w-]{8}\.js$/, '.js') || '(native)';
    const name = `${functionName || '(anonymous)'} ${file}:${lineNumber + 1}`;
    files.set(file, (files.get(file) ?? 0) + 1);
    functions.set(name, (functions.get(name) ?? 0) + 1);
  }
  return shares(files, functions, samples.length);
}
const shares = (files, functions, total) => {
  const top = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, count]) => [key, count / total]);
  return { files: top(files, 12), functions: top(functions, 20) };
};

// Blender's samples (native-sampler.ps1: QPC microseconds, then frames leaf first as module!function) given to the
// runs they fall in: each run's self time by module and function, and its stacks collapsed, root first.
function nativeProfiles(platform, samplesFile) {
  const samples = readFileSync(samplesFile, 'utf8').split('\n').filter(Boolean).map((line) => { const [at, stack] = line.split('\t'); return [+at, stack.split(';')]; });
  for (const name of readdirSync(join(OUT, platform)).filter((f) => /-\d+\.json$/.test(f))) {
    const path = join(OUT, platform, name), data = JSON.parse(readFileSync(path, 'utf8'));
    const from = data.changes[0], to = data.changes.at(-1) + 300000, stacks = samples.filter(([at]) => at >= from && at <= to).map(([, stack]) => stack);
    if (!stacks.length) continue;
    const files = new Map(), functions = new Map(), collapsed = new Map();
    for (const stack of stacks) {
      files.set(stack[0].split('!')[0], (files.get(stack[0].split('!')[0]) ?? 0) + 1);
      functions.set(stack[0], (functions.get(stack[0]) ?? 0) + 1);
      const key = [...stack].reverse().join(';');
      collapsed.set(key, (collapsed.get(key) ?? 0) + 1);
    }
    writeFileSync(path, JSON.stringify({ ...data, selfTime: shares(files, functions, stacks.length) }));
    writeFileSync(path.replace(/\.json$/, '.collapsed.txt'), [...collapsed].map(([key, count]) => `${key} ${count}`).join('\n'));
  }
}

// A run's timings, and its CPU profile beside them (open it in Chrome's DevTools, Performance).
function save(platform, name, { cpu, ...data }) {
  mkdirSync(join(OUT, platform), { recursive: true });
  writeFileSync(join(OUT, platform, `${name}.json`), JSON.stringify(data));
  if (cpu) writeFileSync(join(OUT, platform, `${name}.cpuprofile`), JSON.stringify(cpu));
}
const CASES = PLAN.scenes.flatMap((s) => PLAN.modes.flatMap((m) => PLAN.shadings.flatMap((sh) => PLAN.cases.map(({ name, sets }) => [s, m, sh, sets, name]))));
const caseName = ([scene, mode, shading, , name]) => [scene, mode, shading, ...(name === 'as-opened' ? [] : [name])].join('-');

async function chromeMatrix(executable, url, gpu, backend, lowLatency) {
  const platform = `chrome-${gpu}-${backend}${lowLatency ? '' : '-compositor'}`, { browser, page, cdp, loaded } = await openChrome(executable, `${url}${backend === 'webgpu' ? '?gpu=webgpu' : ''}`, lowLatency);
  mkdirSync(join(OUT, platform), { recursive: true });
  try {
    if (PLAN.blend) {
      await openBlend(page, PLAN.blend);
      await fitView(page, viewFrame(page), cdp, (await cdp.send('Browser.getWindowForTarget')).windowId);
    }
    for (const c of CASES) {
      const frame = viewFrame(page);
      await prepare(frame, c);
      const settled = await settle(frame);
      await page.locator('iframe[src*="viewport.html"]').screenshot({ path: join(OUT, platform, `${caseName(c)}.png`) });
      // A discarded spin compiles whatever only a moving view needs.
      await measure(frame, cdp);
      for (let r = 1; r <= PLAN.runs; r++) {
        const wait = await settle(frame), data = await measure(frame, cdp, PLAN.profile);
        save(platform, `${caseName(c)}-${r}`, data);
        console.log(platform, caseName(c), r, `settled in ${r === 1 ? settled : wait} ms, ${data.draws.length} draws, ${data.frames.length} frames`);
      }
    }
  } finally { await browser.close(); }
}

// A cold start (a fresh profile: no HTTP or shader cache) measured as soon as the 3D View draws, then the scene left
// to settle, reloaded and measured again as soon as it draws, per run; the load times beside them.
async function chromeCache(executable, url, gpu, backend) {
  const cold = `cold-${gpu}-${backend}`, warm = `reloaded-${gpu}-${backend}`, loads = [];
  for (let r = 1; r <= PLAN.runs; r++) {
    const { browser, page, cdp, loaded } = await openChrome(executable, `${url}${backend === 'webgpu' ? '?gpu=webgpu' : ''}`);
    try {
      save(cold, `after-load-${r}`, await measure(loaded.frame, cdp));
      await settle(loaded.frame);
      const reloaded = await load(page, null);
      save(warm, `after-load-${r}`, await measure(reloaded.frame, cdp));
      loads.push({ run: r, cold: loaded.ms, warm: reloaded.ms });
      console.log(cold, r, `load cold ${loaded.ms} ms, warm ${reloaded.ms} ms`);
    } finally { await browser.close(); }
  }
  writeFileSync(join(OUT, cold, 'loads.json'), JSON.stringify(loads));
}

function blenderMatrix(gpu) {
  const exe = referenceBlender(), platform = `blender-${gpu}`;
  if (!exe) return console.log('No reference Blender (npm run tools, or BLENDER_REFERENCE): Blender skipped');
  // Blender's built-in default scene saved to a file, opened so that no splash covers the view.
  const startup = PLAN.blend ?? join(OUT, 'default-cube.blend');
  if (!existsSync(startup)) execFileSync(exe, ['-b', '--factory-startup', '--python-expr', `import bpy; bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(startup)})`], { stdio: 'ignore' });
  return withGpu(exe, gpu, () => new Promise((done) => {
    const env = { ...process.env, LATENCY_OUT: join(OUT, platform), LATENCY_PLAN: JSON.stringify(PLAN) };
    const child = spawn(exe, ['--factory-startup', '--window-geometry', '-32000', '-32000', '1280', '800', startup, '--python', fileURLToPath(new URL('frame-latency.py', import.meta.url))], { env, stdio: 'ignore' });
    if (windows) toDesktop(() => run('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${child.pid}).MainWindowHandle`])).then((moved) => moved && run('powershell', ['-NoProfile', '-Command',
      `Add-Type -Name W -Namespace U -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int cx, int cy, uint f);'; [U.W]::SetWindowPos((Get-Process -Id ${child.pid}).MainWindowHandle, [IntPtr]::Zero, 40, 40, 0, 0, 0x15)`]));
    const samples = join(OUT, `${platform}.samples.txt`);
    const sampler = PLAN.profile && windows && spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('native-sampler.ps1', import.meta.url)),
      '-ProcessId', String(child.pid), '-Out', samples, '-SymbolCache', join(TOOLS.root, 'symbols')], { stdio: 'ignore' });
    const finished = () => { if (sampler && existsSync(samples)) nativeProfiles(platform, samples); console.log(platform, readdirSync(join(OUT, platform)).length, 'files'); done(); };
    child.on('exit', () => (sampler && sampler.exitCode === null ? sampler.on('exit', finished) : finished()));
  }));
}

if (!option('report', null)) {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'plan.json'), JSON.stringify({ ...PLAN, cache: process.argv.includes('--cache'), started: new Date().toISOString() }));
  const server = PLAN.apps.includes('chrome') ? await startServer() : null, chrome = chromeExecutable();
  try {
    for (const gpu of PLAN.gpus) {
      if (PLAN.apps.includes('chrome')) await withGpu(chrome ?? '', gpu, async () => {
        for (const backend of PLAN.backends) for (const lowLatency of process.argv.includes('--compositor') ? [true, false] : [true]) await chromeMatrix(chrome, server.url, gpu, backend, lowLatency);
        if (process.argv.includes('--cache') && gpu === PLAN.gpus[0]) await chromeCache(chrome, server.url, gpu, PLAN.backends[0]);
      });
      if (PLAN.apps.includes('blender')) await blenderMatrix(gpu);
    }
  } finally { server?.close(); }
}
console.log(report(OUT));
