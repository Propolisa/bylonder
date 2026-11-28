// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// A cascaded sun's shadow fitted to the view as the app fits it (overrides/babylon/sun-cascades.js), its cascades as
// exported: refitted when the camera's view or projection changes.
import { CascadedShadowGenerator } from '@babylonjs/core';
import { fitCascadeDepths } from '../../overrides/babylon/sun-cascades.js';

/** A mesh the page draws (not a helper of the app's, nor a mesh without vertices). @param {import('@babylonjs/core').AbstractMesh} mesh */
const shaded = (mesh) => !mesh.name.startsWith('__') && mesh.getTotalVertices() > 0;

/**
 * Fits the scene's cascaded shadow generators to the view whenever the camera's view or projection changes. Returns
 * what stops it.
 * @param {import('@babylonjs/core').Scene} scene
 */
export function fitCascades(scene) {
  let seen = '';
  const observer = scene.onBeforeRenderObservable.add(() => {
    const camera = scene.activeCamera;
    const generators = scene.lights.map((light) => light.getShadowGenerator()).filter((g) => g instanceof CascadedShadowGenerator);
    if (!camera || !generators.length) return;
    const key = `${camera.getViewMatrix().updateFlag} ${camera.getProjectionMatrix().updateFlag}`;
    if (key === seen) return;
    seen = key;
    for (const generator of /** @type {CascadedShadowGenerator[]} */ (generators)) fitCascadeDepths(camera, generator, shaded);
  });
  return () => scene.onBeforeRenderObservable.remove(observer);
}
