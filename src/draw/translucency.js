// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// EEVEE Parity's Translucency: light passing through a surface from behind (a Translucent BSDF, subsurface scattering)
// as EEVEE draws it, through the lights a node material runs (draw/translucency-shaders.js). Here: whether a scene
// draws it, and what a material's surface takes per mesh, its thickness and Thickness From Shadow.
import { Vector3 } from '@babylonjs/core';
import { setting } from '../io_scene_babylon/runtime/shader-host.js';

/** @typedef {import('@babylonjs/core').Scene} Scene */

const on = new WeakMap();
/** Whether a scene's surfaces pass light through from behind. @param {Scene} scene */
export const translucency = (scene) => on.get(scene) ?? false;
/** @param {Scene} scene @param {boolean} value */
export const setTranslucency = (scene, value) => on.set(scene, value);

export const TRANSLUCENCY_DEFINE = 'BL_TRANSLUCENCY';
export const THICKNESS = 'blThickness', THICKNESS_FROM_SHADOW = 'blThicknessFromShadow', THICKNESS_SPHERE = 'blThicknessSphere';
export const TRANSLUCENCY_UNIFORMS = [THICKNESS, THICKNESS_FROM_SHADOW, THICKNESS_SPHERE];

/**
 * A mesh's thickness as EEVEE models a material's by default: its bounds' smallest extent, scaled as the mesh is; a flat
 * extent counts as 2, as Blender's texture space gives it a size of 1 each way.
 * @param {import('@babylonjs/core').AbstractMesh} mesh
 */
export function meshThickness(mesh) {
  const { minimum, maximum } = mesh.getBoundingInfo().boundingBox, scale = new Vector3();
  mesh.getWorldMatrix().decompose(scale);
  const extents = maximum.subtract(minimum).asArray().map((extent) => (extent > 0 ? extent : 2));
  return Math.min(...extents.map((extent, axis) => Math.abs(extent * scale.asArray()[axis])));
}

/** A material's translucency uniforms for a mesh. @param {import('@babylonjs/core').Material} material @param {import('@babylonjs/core').AbstractMesh} mesh */
export const translucencyUniforms = (material, mesh) => ({
  [THICKNESS]: meshThickness(mesh),
  [THICKNESS_FROM_SHADOW]: setting(material, 'use_thickness_from_shadow') ? 1 : 0,
  [THICKNESS_SPHERE]: setting(material, 'thickness_mode') === 'SLAB' ? 0 : 1,
});
