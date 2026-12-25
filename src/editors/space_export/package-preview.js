// The Export editor's core, for both its modes (docs/sdk-model.md, Previews; docs/data-flow.md): the scene written as
// File > Export > JavaScript writes it, remembered as its last export's tables. A value edit reaches the runs on the
// next frame: each ID Blender's depsgraph updates gives its controls' values, read by their RNA paths, which the runs
// set where they differ (the binds the package carries do the rest). Behind it, once idle, what the depsgraph updated is
// exported alone (scoped-export.js) and its patch goes to the runs, which apply it or load the package again; a patch
// that disagrees with a value set before it says the runs load fresh.
import { exportPackage } from '../../io_scene_babylon/js-export.js';
import { packageState, tablesPatch } from '../../io_scene_babylon/scene-patch.js';
import { exportChanged, keyOfPointer } from '../../io_scene_babylon/scoped-export.js';
import { referencesIn } from '../../io_scene_babylon/runtime/ir.js';
import { float32 } from '../../io_scene_babylon/ir-export.js';
import { dataPathValue } from '../../python/bpy_rna.js';
import { LOW_LATENCY_CONTEXT_SOURCE } from '../../render/low-latency.js';

/** A control's value as an export reads it: its RNA path's from bpy.data, a float at its float32 text; else undefined. */
function controlValue(path) {
  try {
    const value = dataPathValue(path);
    return typeof value === 'number' ? float32(value) : typeof value === 'boolean' || typeof value === 'string' ? value : undefined;
  } catch { return undefined; }
}

/**
 * The controls an edit sets on the runs, by the IR key of their ID (as properties name it, `OB:Cube`), less what the
 * page computes (an F-Curve's or driver's output) and the scene's frame, which is the run's; and those of them a run
 * does not show from their value alone (bound to nothing, read by nothing, not a custom property), which the export's
 * patch remakes.
 */
function liveControls(state) {
  const outputs = Object.values(state.tables.entities ?? {}).flatMap((entity) => Object.values(entity?.outputs ?? {}).map((output) => output?.property));
  const read = new Set(Object.values(state.tables.entities ?? {}).flatMap((entity) => [...referencesIn(entity?.inputs)].map(([ref]) => ref.property)));
  const written = new Set(outputs), byID = new Map(), remade = new Set(), values = new Map();
  for (const [path, property] of Object.entries(state.tables.properties ?? {})) {
    if (!property || property.bind?.frame || written.has(path)) continue;
    (byID.get(property.id) ?? byID.set(property.id, []).get(property.id)).push(path);
    values.set(path, property.default);
    if (!property.bind && !read.has(path) && !CUSTOM.test(path)) remade.add(path);
  }
  return { byID, remade, values };
}
const CUSTOM = /\["(?:[^"\\]|\\.)*"\]$/;

/**
 * `publish(made, state)` puts an export (exportPackage's, its tables `state`) where the page loads it and gives the
 * page's URL; `set(changes)` sets controls (`[path, value]` pairs) on the runs where they differ; `post(patch, fresh)`
 * sends a patch to the runs, `fresh` when they load the package fresh at it instead; `idle(run)` runs once the app is
 * idle; `report(status)` tells what the view shows; `live()` whether it takes edits, or holds what it
 * loaded.
 */
export function createPackagePreview({ world, options = {}, publish, post, set = () => {}, idle = (run) => setTimeout(run, 400), report = () => {}, live = () => true }) {
  let last = null, controls = liveControls({ tables: {} }), changes = 0, queued = false, shown = false, exporting = false, sending = Promise.resolve();
  // An edit made while the first export ran (it yields as it goes), which that export may have read in part.
  let editedFirst = false;
  // The IDs Blender's depsgraph updated since the last export; an export's own evaluation of the frames is not a change.
  const updated = new Set();
  // The values set fast since the last export, which its patch must agree with.
  const setFast = new Map();
  const remember = (state) => { last = state; controls = liveControls(state); };
  const exportSoon = (run) => { sending = sending.then(run).catch((error) => report(`Not patched: ${error.message}`)); };
  // At once, and once more after an export that is running: edits meanwhile fold into it with their latest values.
  const exportNow = () => {
    if (queued) return;
    queued = true;
    exportSoon(() => { queued = false; return send(); });
  };
  // The controls of the updated IDs whose values differ from what the runs show: set on the runs, and exported at once
  // where one is remade, not set.
  const setChanged = (pointers) => {
    if (!live()) return;
    const changes = [...pointers].flatMap((pointer) => controls.byID.get(keyOfPointer(pointer)?.replace(/@.*$/, '')) ?? [])
      .map((path) => [path, controlValue(path)]).filter(([path, value]) => value !== undefined && value !== controls.values.get(path));
    if (!changes.length) return;
    for (const [path, value] of changes) { controls.values.set(path, value); setFast.set(path, value); }
    set(changes);
    if (changes.some(([path]) => controls.remade.has(path))) exportNow();
    else shown = true;
  };
  // The IDs evaluated while an export ran: its own evaluation of the frames, and edits made meanwhile (it yields as it
  // goes), told apart once it is done by whether their values still differ from what it wrote.
  const evaluatedMeanwhile = new Set();
  world.mainSync?.onEvaluated((updates) => {
    for (const id of updates.keys()) (exporting ? evaluatedMeanwhile : updated).add(id);
    if (last && !exporting) setChanged(updates.keys());
  });
  const catchUp = () => {
    const ids = [...evaluatedMeanwhile];
    evaluatedMeanwhile.clear();
    if (!ids.length) return;
    setChanged(ids);
    for (const id of ids) if (controls.byID.get(keyOfPointer(id)?.replace(/@.*$/, ''))?.some((path) => setFast.has(path))) updated.add(id);
  };
  const whileExporting = async (run) => { exporting = true; try { return await run(); } finally { exporting = false; } };
  const exported = () => whileExporting(async () => {
    updated.clear();
    setFast.clear();
    const made = await exportPackage(world, { ...options, progress: report });
    return { made, state: packageState(made) };
  });
  const send = async () => {
    const ids = new Set(updated), fast = new Map(setFast);
    updated.clear();
    setFast.clear();
    report('Exporting the change');
    const state = await whileExporting(() => exportChanged(world, last, ids, options)), patch = tablesPatch(last, state), changed = Object.keys(patch.tables).length;
    remember(state);
    catchUp();
    // A value set fast that the export does not give: the runs load fresh rather than keep a state no export makes.
    const differs = [...fast].find(([path, value]) => state.tables.properties?.[path]?.default !== value && setFast.get(path) === undefined);
    if (changed || differs) post(patch, !!differs);
    report(differs ? `Loaded fresh: ${differs[0]} differed from the export` : changed ? `Edited live, not re-verified: ${Object.keys(patch.tables).join(', ')}` : 'Up to date');
  };
  return {
    /** Writes the package again and gives where its page is. */
    async reload() {
      report('Exporting');
      const { made, state } = await exported(), url = await publish(made, state);
      remember(state);
      catchUp();
      report('Loaded');
      // Exported whole again, as what it read of the edit is not known.
      if (editedFirst) { editedFirst = false; exportNow(); }
      return url;
    },
    /** The scene changed (an edit, undo or redo): the page gets its patch, at once or, for edits it shows already, once idle. */
    changed() {
      if (!last) { editedFirst ||= exporting; return; }
      const asked = ++changes, fast = shown;
      shown = false;
      // An edit the runs do not show yet (a light's type, a mesh, a modifier) is exported at once; one they show is
      // checked once the edits pause, as the export holds the app's thread.
      if (!fast) exportNow();
      else idle(() => { if (asked === changes) exportSoon(send); });
    },
    /** Resolves once the patches asked for are sent. */
    settled: () => sending,
    /** The tables the page holds now: packageState's, as a whole export would make them. */
    get state() { return last; },
    /** The controls' values as the scene has them now, those set fast since the last export included: `[path, value]` pairs. */
    get values() { return [...controls.values]; },
  };
}

/** The page a package shows in the Export editor's Package mode: its scene, patched and set from the app by `channel`'s messages, its import map giving `@babylonjs/core/` from `babylon`. */
export const previewPage = (channel, babylon) => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${babylon ? `
<script type="importmap">${JSON.stringify({ imports: { '@babylonjs/core/': babylon } })}</script>` : ''}
<style>html, body, canvas { margin: 0; width: 100%; height: 100%; display: block; overflow: hidden; background: #000; }</style></head>
<body><canvas id="view"></canvas>
<script type="module">
import { createEngine, load, readPatch } from './scene.js';
const canvas = document.getElementById('view'), engine = await createEngine(canvas, ${LOW_LATENCY_CONTEXT_SOURCE});
// At the resolution the app's 3D View is set to (Viewport resolution), when one is set.
try { const { mode, ratio } = JSON.parse(localStorage.getItem('bylonder:render-resolution:v1')) ?? {}; if (mode === 'custom') engine.setHardwareScalingLevel(ratio); } catch {}
let blend = await load(engine);
// Drawn while the app shows the Export area (\`shown\` messages).
const draw = () => blend.scene.render();
let shown = true;
engine.runRenderLoop(draw);
const show = (on) => { if (on === shown) return; shown = on; if (on) engine.runRenderLoop(draw); else engine.stopRenderLoop(draw); };
addEventListener('resize', () => engine.resize());
// A patch applied, read as it comes in; one it cannot read leaves the scene as it was.
let patching = Promise.resolve();
const take = async ({ patch }) => {
  try { blend = await blend.patch(readPatch(patch)); } catch (error) { console.warn(\`Bylonder: a patch is not applied, the scene stays as it was: \${error.message}\`); }
};
// Values set where they differ, the scene's own controls only.
const has = (path) => { try { blend.get(path); return true; } catch { return false; } };
const set = (changes) => { for (const [path, value] of changes) if (has(path) && blend.get(path) !== value) blend.set(path, value); };
const app = new BroadcastChannel(${JSON.stringify(channel)});
app.onmessage = ({ data }) => { if ('shown' in data) return show(data.shown); patching = patching.then(() => (data.set ? set(data.set) : take(data))); };
app.postMessage({ ready: true });
// The scene the page shows, for tests.
Object.defineProperty(window, 'blend', { get: () => blend });
</script></body></html>
`;
