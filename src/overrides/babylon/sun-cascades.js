// SPDX-License-Identifier: MIT OR Apache-2.0
// A sun's cascades as the app and an exported page fit them to a view (light-shadows.js, runtime/cascades.js): an
// orthographic view's span the depths where the scene's objects are, not its whole clip range: their split by
// distance, made for perspective, otherwise spreads the first over a top view's 25 m of depth, in centimeter texels
// that swell a thin caster's shadow. EEVEE too lays its sun's maps out evenly along an orthographic view. A perspective
// view's span its clip range, split as Babylon splits it.
import { Vector3 } from '@babylonjs/core';

const orthographic = (camera) => camera.getProjectionMatrix().m[15] === 1;

/**
 * Fits a cascaded generator's depths to a camera's view of the meshes `shaded` keeps.
 * @param {import('@babylonjs/core').Camera} camera
 * @param {import('@babylonjs/core').CascadedShadowGenerator} generator
 * @param {(mesh: import('@babylonjs/core').AbstractMesh) => boolean} shaded
 */
export function fitCascadeDepths(camera, generator, shaded) {
  const range = camera.maxZ - camera.minZ;
  if (!orthographic(camera) || !(range > 0)) return generator.setMinMaxDistance(0, 1);
  const view = camera.getViewMatrix(), center = new Vector3();
  let near = Infinity, far = -Infinity;
  for (const mesh of camera.getScene().meshes) {
    if (!shaded(mesh) || !mesh.isEnabled()) continue;
    const { centerWorld, radiusWorld } = mesh.getBoundingInfo().boundingSphere;
    const depth = Vector3.TransformCoordinatesToRef(centerWorld, view, center).z;
    near = Math.min(near, depth - radiusWorld);
    far = Math.max(far, depth + radiusWorld);
  }
  generator.setMinMaxDistance(...(near < far ? [(near - camera.minZ) / range, (far - camera.minZ) / range] : [0, 1]));
}
