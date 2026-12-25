// The Export editor (docs/features/export.md), Bylonder's own: the scene as File > Export > JavaScript ships it, in one
// of two modes as the 3D View has its Object and Edit Mode: Package (package-mode.js), the page as exported in a frame
// with plain Babylon, and Game (game-mode.js), the page's own runtime in the app on the area's canvas, with the
// project's game code. An area is Live (each edit, undo or redo reaches it as a patch, one way, from Main) or Static
// (held at its last export until Regenerate), shows the exported control panel or not (Controls), and can be pulled
// out into a window of its own (screen.area_dupli) and docked back. Several areas may show it, each with its own mode.
import { createApp, h, reactive, shallowRef, watch } from 'vue';
import ExportView from './ExportView.vue';
import { createPackageMode } from './package-mode.js';
import { createGameMode } from './game-mode.js';
import { createGameCode, errorAt } from './game-code.js';
import { withProject } from '../../io_scene_babylon/export.js';
import { exportOptions } from '../../io_scene_babylon/export-options.js';
import { EVALUATIONS } from '../../io_scene_babylon/export-settings.js';
import { RUN_CACHE } from '../../workspace/module-host.js';
import { registerOperator } from '../../windowmanager/wm-operators.js';

export const MODES = [['PACKAGE', 'Package', 'The page as File > Export > JavaScript writes it, with plain Babylon'],
  ['GAME', 'Game', 'The page\'s own runtime in the app, with the project\'s game code']];
const MODE_IDS = MODES.map(([id]) => id);
// An area's mode, Live and Controls, kept by its id.
const KEY = (id) => `bylonder-export-area:${id}`;
const savedArea = (id) => { try { return JSON.parse(localStorage.getItem(KEY(id))) ?? {}; } catch { return {}; } };
/** Sets an area's saved settings, as a layout from before the editor's modes says them (runtime.js). */
export const saveArea = (id, settings) => { try { localStorage.setItem(KEY(id), JSON.stringify({ ...savedArea(id), ...settings })); } catch { /* private window */ } };

/**
 * `run`: the project's files ({ root, files }); `codeError(error)`: a game code error to show in the code editor;
 * `fullscreen(id)`: Focus Mode for an area playing its game; `header(id)`: an area's header element.
 */
export function createExportEditor({ world, run: files, codeError, fullscreen, header }) {
  // A project with game code gets its actions as clips too, which behaviours play (entity.play); its game may run physics:
  // then the rigid bodies are the game's to simulate, not baked.
  const hasGameCode = !!files?.files.some((path) => /^src\/.+\.m?js$/.test(path));
  const project = hasGameCode && { files: files.files, read: async (path) => new Uint8Array(await (await fetch(files.root + path)).arrayBuffer()) };
  const publish = async (path, content) => (await caches.open(RUN_CACHE)).put(files.root + path, new Response(content, { headers: { 'Content-Type': 'text/javascript' } }));
  const code = files && createGameCode({ ...files, publish });
  // The project's behaviours are loaded at once: the Behaviors panel lists them before the game plays.
  const loading = code?.load().catch((error) => codeError?.({ path: null, message: `Game code: ${error.message}` }));
  if (code) code.ready = loading;
  // The project's files the game reads (an Ink story), served with the run's.
  const assets = files && { url: (path) => files.root + path, text: async (path) => (await fetch(files.root + path)).text() };
  const areas = new Map();
  // An area's export options: a Package page on WebGL 2 for any browser; a game on the app's own engine kind, WebGPU or
  // WebGL 2, never bundled (the run links scene.js to the app's own modules, package-link.js), so a rig the native
  // runtime deforms computes where the app does.
  const optionsOf = ({ mode, controls }) => (mode === 'GAME'
    ? { ...exportOptions({ controlPanel: controls, target: world.scene.getEngine().isWebGPU ? 'WEBGPU' : 'WEBGL2', bundle: false, ...(hasGameCode && { animations: 'BOTH' }) }), ...(project && { project }) }
    : withProject(world, exportOptions({ controlPanel: controls, target: 'WEBGL2' })));
  // The area the game operators act on: the last one that played, else any in Game mode.
  let lastGame = null;
  const gameArea = () => (lastGame?.area.mode === 'GAME' && areas.has(lastGame.area.id) ? lastGame : [...areas.values()].find((a) => a.area.mode === 'GAME') ?? null);

  function mount(section, id) {
    const saved = savedArea(id);
    const area = reactive({ id, mode: MODE_IDS.includes(saved.mode) ? saved.mode : hasGameCode ? 'GAME' : 'PACKAGE', live: saved.live ?? true, controls: saved.controls ?? false, outside: false });
    // The mode's view, which a mode switch replaces (the area redraws with it).
    const current = shallowRef(null), options = {}, live = () => area.live, entry = { area, window: null, get view() { return current.value; } };
    const make = () => {
      entry.view?.dispose();
      for (const key of Object.keys(options)) delete options[key];
      Object.assign(options, optionsOf(area));
      current.value = area.mode === 'GAME' ? createGameMode({ world, options, live, code, assets, fullscreen: () => fullscreen?.(id) }) : createPackageMode(section, { world, options, live });
      if (area.mode === 'PACKAGE') entry.view.regenerate();
    };
    make();
    watch(() => [area.mode, area.live, area.controls], () => saveArea(id, { mode: area.mode, live: area.live, controls: area.controls }));
    const actions = {
      mode: (mode) => { if (mode === area.mode) return; dock(); area.mode = mode; make(); },
      live: (live) => { area.live = live; if (live) entry.view.regenerate(); },
      controls: (controls) => { area.controls = controls; Object.assign(options, optionsOf(area)); entry.view.regenerate(); },
      regenerate: () => entry.view.regenerate(),
      popOut: () => popOut(entry),
      dock: () => dock(),
      play: () => { lastGame = entry; return entry.view.play(); },
      pause: () => entry.view.pause(), stop: () => entry.view.stop(), reset: () => entry.view.reset(), evaluation: (value) => entry.view.evaluate(value),
    };
    // Back in the area: the game's canvas home before its window closes (a canvas whose document goes loses its drawing
    // context), then the window closed.
    const dock = () => {
      if (!entry.window) return;
      const win = entry.window;
      entry.window = null;
      if (area.mode === 'GAME') section.append(Object.assign(entry.view.canvas, { style: '' }));
      area.outside = false;
      entry.view.window?.(null);
      if (!win.closed) win.close();
    };
    Object.assign(entry, { dock, actions });
    createApp({ render: () => h(ExportView, { area, view: entry.view.state, canvas: area.mode === 'GAME' ? entry.view.canvas : null, header: header(id), modes: MODES,
      evaluations: EVALUATIONS, ...Object.fromEntries(Object.entries(actions).map(([name, run]) => [`on${name[0].toUpperCase()}${name.slice(1)}`, run])) }) }).mount(section);
    areas.set(id, entry);
    return entry;
  }

  // screen.area_dupli: the area in a window of its own (a Package page at its URL; a game's canvas, its engine still the
  // app's), docked back when the window closes.
  function popOut(entry) {
    if (entry.window && !entry.window.closed) return entry.window.focus();
    const { area } = entry, win = window.open(area.mode === 'PACKAGE' ? entry.view.state.url : '', `bylonder-export-${area.id}`, 'popup,width=960,height=600');
    if (!win) return;
    entry.window = win;
    area.outside = true;
    // The window has none of the app's styles: the canvas fills it by its own.
    if (area.mode === 'GAME') {
      win.document.title = 'Game';
      Object.assign(win.document.body.style, { margin: '0', height: '100vh', overflow: 'hidden', background: '#000' });
      win.document.body.append(Object.assign(entry.view.canvas, { style: 'display:block;width:100%;height:100%;outline:none' }));
      win.addEventListener('pagehide', () => entry.dock());
    }
    entry.view.window?.(win);
    // A Package page's window navigates away from what opened it: its closing is watched instead.
    const closed = setInterval(() => { if (!entry.window || entry.window.closed) { clearInterval(closed); entry.dock(); } }, 500);
  }

  registerOperator('bylonder.game_play', { poll: () => !!gameArea() && !gameArea().view.state.busy, run: () => { const entry = gameArea(); lastGame = entry; return entry.view.play(); } });
  registerOperator('bylonder.game_pause', { poll: () => !!gameArea()?.view.state.running, run: () => gameArea().view.pause() });
  registerOperator('bylonder.game_stop', { poll: () => gameArea()?.view.state.running && !gameArea().view.state.busy, run: () => gameArea().view.stop() });
  registerOperator('bylonder.game_reset', { poll: () => gameArea()?.view.state.running && !gameArea().view.state.busy, run: () => gameArea().view.reset() });
  const swapTimers = new Map();
  return {
    mount,
    /** An area by its id, and whether it is in a window of its own. */
    area: (id) => areas.get(id) ?? null,
    popOut: (id) => areas.has(id) && popOut(areas.get(id)),
    /** The scene changed (an edit, undo or redo): every Live area takes it. */
    changed() { for (const { area, view } of areas.values()) if (area.live) view.changed(); },
    /** The game playing, or the one the game operators act on (its blend, engine, world). */
    get game() { return gameArea()?.view ?? null; },
    /** The project's game code (game-code.js), and when it is first loaded. */
    code,
    codeReady: loading,
    /** A project file edited: game code is swapped into the playing games once typing pauses, keeping state. */
    codeChanged(path, content) {
      if (!code) return;
      clearTimeout(swapTimers.get(path));
      swapTimers.set(path, setTimeout(async () => {
        // A version that does not load or whose create throws never replaces the running one; its error shows here and
        // on its line in the code editor until a version runs.
        const games = [...areas.values()].filter(({ area }) => area.mode === 'GAME').map(({ view }) => view);
        const failed = (error) => {
          for (const game of games) game.report?.(`${path}: ${error?.message ?? error}`);
          codeError?.({ path, message: String(error?.message ?? error), ...errorAt(error, path) });
        };
        try {
          const next = await code.candidate(path, content);
          if (!next) return;
          const errors = games.flatMap((game) => game.swap(next));
          if (errors.length) return failed(errors[0]);
          next.accept();
          codeError?.({ path, message: null });
          for (const game of games) game.report?.(`Swapped in ${path}`);
        } catch (error) {
          failed(error);
        }
      }, 600));
    },
    /** File > Export's Live destination: the first area, in Package mode, with the dialog's Control Panel. */
    live({ controlPanel }) {
      const entry = areas.values().next().value;
      if (!entry) return null;
      entry.actions.mode('PACKAGE');
      entry.actions.live(true);
      entry.actions.controls(!!controlPanel);
      return entry.area.id;
    },
    dispose() { for (const entry of areas.values()) { entry.dock(); entry.view.dispose(); } },
  };
}
