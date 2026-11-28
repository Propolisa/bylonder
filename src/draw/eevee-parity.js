// EEVEE Parity, a Bylonder render setting of the Scene (Properties > Render, its panel marked with the Bylonder icon),
// docs/eevee-parity.md. On (the default): Bylonder's extensions of Babylon that draw as EEVEE does: a material lights
// each reflection lobe on its own and takes an orthographic view's direction, and a view's pass writes EEVEE's surface
// data to targets of its own (view-targets.js) for the screen passes that read them (subsurface.js). Off: only what
// Babylon does out of the box, the look and cost of an export loaded anywhere: lobes merged as Babylon's PBR, Babylon's
// eye direction, no targets and no extra shader outputs, a scattering surface diffuse of its color. Switching rebuilds
// the materials and makes or drops the targets. Saved in the .blend as `scene.bylonder_render.use_eevee_parity`, a
// custom property desktop Blender keeps (eevee-parity-settings.js). This file holds the state alone, which an exported
// page sets from its IR.
import { Constants, Observable } from '@babylonjs/core';

const parity = new WeakMap();
// Told with the Babylon scene whose setting changed: its node materials build again.
export const eeveeParityChanged = new Observable();
export const eeveeParity = (scene) => parity.get(scene) ?? true;
export function setEeveeParity(scene, value) {
  if (eeveeParity(scene) === value) return;
  parity.set(scene, value);
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
  eeveeParityChanged.notifyObservers(scene);
}
// Light Shapes, under EEVEE Parity: lights' specular integrated over their shapes as EEVEE's (blenkernel/light/light-ltc.js).
const lightShapes = new WeakMap();
export const eeveeLightShapes = (scene) => eeveeParity(scene) && (lightShapes.get(scene) ?? true);
// Rough Reflections, under EEVEE Parity: no screen-traced reflection above Raytrace Max Roughness, as EEVEE
// (overrides/babylon/ssr-max-roughness.js). Its views' effects are made again (render-babylon.js) when it changes.
const traceRoughness = new WeakMap();
export const eeveeTraceRoughness = (scene) => eeveeParity(scene) && (traceRoughness.get(scene) ?? true);
export const setEeveeTraceRoughness = (scene, value) => traceRoughness.set(scene, value);
export function setEeveeLightShapes(scene, value) {
  if ((lightShapes.get(scene) ?? true) === value) return;
  lightShapes.set(scene, value);
  scene.markAllMaterialsAsDirty(Constants.MATERIAL_MiscDirtyFlag);
  eeveeParityChanged.notifyObservers(scene);
}
