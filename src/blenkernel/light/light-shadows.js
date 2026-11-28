// Shadows of Blender's lights as Babylon's shadow generators: a light whose Cast Shadow (use_shadow) is on has one, a
// sun's cascaded as EEVEE's sun shadow is (directional clipmaps), and every object whose Visibility > Shadow is on casts
// into it. Materials receive them through Babylon's own light code. Shadow maps are drawn for the views that show the
// scene's lights (Rendered shading, Render Image); other views draw them empty, which changes no material.
import { Constants, LinesMesh, ShadowGenerator } from '@babylonjs/core';
import { influenceRadius, isBlenderLight, lightRecord } from './light-home.js';
import { areaLightShadows } from './area-light.js';
import './clustered-lights.js';
import { createLightReach, lightsMeshes } from '../../overrides/babylon/light-reach.js';
import { filmSample } from '../../render/film.js';
import { evaluatedMatrix, setEvaluatedMatrix } from '../../runtime/object-transform.js';
import { setRenderList } from '../../overrides/babylon/render-list.js';
import { fitShadowBias, shadowMaps, softensBySize } from '../../io_scene_babylon/runtime/shadow-maps.js';

// A sun's filter samples by the scene's shadow Rays: 1, 2, 3 or more.
const SUN_QUALITY = [ShadowGenerator.QUALITY_LOW, ShadowGenerator.QUALITY_MEDIUM, ShadowGenerator.QUALITY_HIGH];
const CASTS = ['SUN', 'SPOT', 'POINT'];

// blender-port: eevee_light.cc Light::shape_parameters_set: a local light's shadow spans its influence, its near clip
// 1/4000 of that.
export function shadowRange(record) {
  const far = influenceRadius(record).max;
  return { near: far / 4000, far };
}

// A mesh of the scene's objects (not an overlay or a helper), and whether it casts.
// The view's own meshes ("__") are not, but for the thin instances it draws objects' instances as (main-view.js
// drawInstances), which cast and receive shadows as the objects would.
const drawnInstances = (mesh) => !!mesh.metadata?.instancers && !!mesh.metadata.workbench;
export const shadedObject = (mesh) => (!mesh.name.startsWith('__') || drawnInstances(mesh)) && !mesh.metadata?.overlay && mesh.getTotalVertices() > 0;
// A material without a surface (a Volume alone) casts no surface shadow; a light that lights no mesh draws no shadow.
// Lines (loose edges) have no surface to cast with.
const casts = (mesh) => shadedObject(mesh) && !(mesh instanceof LinesMesh) && mesh.metadata?.wbVisibleShadow !== false && mesh.isEnabled() && mesh.isVisible && !mesh.material?.blenderNoSurface;

// Babylon's depth of a local light's shadow spans the camera's clip range unless the light has its own, and its bias is
// a share of that range.
function fitRange(light, generator) {
  const { near, far } = shadowRange(lightRecord(light));
  Object.assign(light, { shadowMinZ: near, shadowMaxZ: far });
  fitShadowBias(light, generator);
}

// warn(message): a Warning report, for a mesh more lights reach than its material takes (overrides/babylon/light-reach.js).
export function createLightShadows(scene, { warn } = {}) {
  let drawn = false, evaluated = 0;
  const maps = shadowMaps(scene, { sample: filmSample, shaded: shadedObject, placement: { matrixOf: evaluatedMatrix, setMatrix: setEvaluatedMatrix },
    active: () => drawn, version: () => evaluated });
  const generators = maps.maps;
  // Every material takes as many lights as its shader holds, each mesh the Blender lights that reach it, the strongest
  // first, as EEVEE culls lights by their reach (overrides/babylon/light-reach.js, as exported pages do).
  const reach = createLightReach(scene, { owns: isBlenderLight, warn });
  const casting = (record) => record?.use_shadow && (CASTS.includes(record.type) || (record.type === 'AREA' && areaLightShadows.enabled(scene)));
  const sync = () => {
    reach.update();
    for (const [light, entry] of generators) {
      const record = lightRecord(light);
      if (light.isDisposed() || !casting(record) || record.type !== entry.type) maps.remove(light);
    }
    for (const light of scene.lights) {
      const record = isBlenderLight(light) && lightRecord(light);
      if (!casting(record) || generators.has(light)) continue;
      maps.add(light, record.type);
    }
    for (const [light, { generator, type }] of generators) if (type !== 'SUN') fitRange(light, generator);
    for (const mesh of scene.meshes) if (shadedObject(mesh)) mesh.receiveShadows = true;
  };
  return {
    // Per view, before it renders: whether it shows the scene's lights.
    // Views that show no lights draw the maps empty, once (Babylon's render-once refresh rate): nothing reads them there.
    // Maps draw only when what they show changed: a sun's cascades also when the view moved.
    setActive(value, rays = 1) {
      drawn = value;
      sync();
      let relit = false;
      const casters = value ? scene.meshes.filter(casts) : [];
      const quality = SUN_QUALITY[Math.min(rays, SUN_QUALITY.length) - 1] ?? SUN_QUALITY[0];
      for (const [light, { generator }] of generators) {
        if (softensBySize(generator) && generator.filteringQuality !== quality) generator.filteringQuality = quality;
        const map = generator.getShadowMap(), shows = value && lightsMeshes(light);
        const had = !!map.renderList?.length;
        if (setRenderList(map, shows ? casters : [])) map.resetRefreshCounter();
        // Babylon's materials take a light's shadow only while its map holds a caster: they take it again when that changes.
        if (had !== !!map.renderList?.length) relit = true;
      }
      if (relit) scene.markAllMaterialsAsDirty(Constants.MATERIAL_LightDirtyFlag);
    },
    // Main evaluated something (main-view.js): what the maps show may have changed in ways no state here sees.
    changed() { evaluated++; },
    get generators() { return [...generators.values()].map((entry) => entry.generator); },
    dispose: () => maps.dispose(),
  };
}
