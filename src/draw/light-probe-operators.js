// Light Probe > Bake Light Cache (render_shading.cc OBJECT_OT_lightprobe_cache_bake) over the probes light-probes.js
// draws, for the editor.
import { contextStruct, pointerOf } from '../python/bpy_rna.js';
import { registerOperator } from '../windowmanager/wm-operators.js';
import { report } from '../windowmanager/wm-reports.js';
import { readCache } from './light-probe-cache.js';
import { bakeVolumeProbe, refresh, stateOf } from './light-probes.js';

// The volume probes of a subset (LIGHTCACHE_SUBSET_*), as lightprobe_cache_irradiance_volume_subset_get picks them.
function subsetOf(scene, subset) {
  const context = contextStruct(), volumes = (stateOf(scene).probes ?? []).filter((probe) => probe.data.type === 'VOLUME');
  if (subset === 'ACTIVE') { const active = context.view_layer?.objects?.active; return volumes.filter((probe) => active && pointerOf(active)[2] === probe.ob); }
  if (subset === 'SELECTED') { const selected = new Set([...(context.selected_objects ?? [])].map((ob) => pointerOf(ob)[2])); return volumes.filter((probe) => selected.has(probe.ob)); }
  return volumes;
}
// Caches read again after a bake or a delete, which the page made without an evaluation.
function reread(scene) {
  const state = stateOf(scene);
  for (const grid of state.grids) grid.cache = readCache(grid.ob);
  refresh(scene);
}

// `world.scene` is the scene whose probes bake; `onChanged` runs after a bake changed Main (an undo step).
let baking = null;
// Resolves once a bake started is done (main.js settled).
export const lightProbesSettled = () => baking ?? Promise.resolve();
export function registerLightProbeOperators(world, onChanged = () => {}) {
  // The views show their last image while captures draw (their frames would shade as captures), and start again on the
  // baked light.
  const holdViews = (on) => { world.views?.freeze(on); if (!on) world.renderSettings?.resetFilms?.(); };
  registerOperator('object.lightprobe_cache_bake', {
    reason: 'Babylon captures and bakes the light',
    poll: () => !baking && subsetOf(world.scene, 'ALL').length > 0,
    run: ({ subset = 'ALL' } = {}) => {
      const scene = world.scene, probes = subsetOf(scene, subset);
      if (!probes.length) return 'CANCELLED';
      baking = (async () => {
        holdViews(true);
        try {
          for (const [i, probe] of probes.entries()) {
            let shown = -1;
            await bakeVolumeProbe(scene, probe, (fraction) => {
              const percent = Math.floor(((i + fraction) / probes.length) * 100);
              if (percent >= shown + 10) { shown = percent; report('INFO', `Baking light cache: ${percent}%`); }
            });
          }
          reread(scene);
          onChanged();
          report('INFO', 'Light cache baked');
        } catch (error) {
          report('ERROR', `Light cache bake failed: ${error.message}`);
        } finally { holdViews(false); baking = null; }
      })();
      return 'FINISHED';
    },
  });
}
