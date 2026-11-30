// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// Material Preview's studio light as the 3D View draws it (eevee_lookdev.cc), shared by the app's 3D Views
// (blenkernel/scene/world-babylon.js) and a package's page (shading.js): turned about the vertical by its Rotation, and
// behind the scene blurred and as opaque as its World Opacity.
import { BackgroundMaterial, Matrix, MeshBuilder, Texture } from '@babylonjs/core';

/** @typedef {import('@babylonjs/core').Scene} Scene */
/** @typedef {import('@babylonjs/core').BaseTexture} BaseTexture */

// Blender's equirectangular image as Babylon lays it out on the cube, turned about the vertical.
const STUDIO_YAW = -Math.PI / 2;

/**
 * The studio light's turn by its Rotation (studiolight_rotate_z), into `out`.
 * @param {number} rotateZ
 * @param {Matrix} out
 */
export const studioYawToRef = (rotateZ, out) => Matrix.RotationYToRef(STUDIO_YAW - rotateZ, out);

/** A layer no mesh is on: a light included only with it lights nothing, its settings kept. */
export const NO_MESH_LAYER = 0x10000000;

/**
 * A studio light's image as a sky box around the view, in Babylon's background material (its blur sampling the image's
 * filtered mips), the image read in the sky box's own mode (a copy).
 * @param {Scene} scene
 * @param {BaseTexture} light
 */
export function studioSky(scene, light) {
  const reflectionTexture = Object.assign(/** @type {BaseTexture} */ (light.clone()), { coordinatesMode: Texture.SKYBOX_MODE });
  const material = Object.assign(new BackgroundMaterial('__lookdevSky', scene), { reflectionTexture, backFaceCulling: false, enableNoise: false });
  const box = MeshBuilder.CreateBox('__lookdevSky', { size: 1000 }, scene);
  return Object.assign(box, { material, infiniteDistance: true, ignoreCameraMaxZ: true, isPickable: false, applyFog: false, doNotSerialize: true, metadata: { editable: false, light } });
}
