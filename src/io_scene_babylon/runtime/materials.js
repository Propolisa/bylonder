// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// What a page's NodeMaterials of Babylon's blocks read beside their blocks: each drawn mesh's own values (its texture
// space, whether its faces are drawn reversed) and the scene's environment, which a build takes.
import { Mesh, NodeMaterial } from '@babylonjs/core';
import { toBlender } from './axes.js';

// The prefix of a material's InputBlocks that carry a per-mesh value (`blender:mesh:$texspace_size`), set by meshValues.
export const MESH_VALUE = 'blender:mesh:';
/** @type {Record<string, (mesh: import('@babylonjs/core').AbstractMesh) => number[]>} */
const MESH_VALUES = {
  // The texture space Generated coordinates span: the mesh's bounds, center and half size, in Blender's axes.
  $texspace_location: (mesh) => texspace(mesh)[0],
  $texspace_size: (mesh) => texspace(mesh)[1],
};
/** @param {import('@babylonjs/core').AbstractMesh} mesh */
function texspace(mesh) {
  const { minimum: min, maximum: max } = mesh.getBoundingInfo().boundingBox;
  const half = (/** @type {number} */ s) => (s === 0 ? 1 : s > 0 && s < 1e-5 ? 1e-5 : s);
  return [toBlender(min.add(max).scale(0.5)), toBlender(max.subtract(min).scale(0.5)).map(half)];
}
// Whether the face drawn is reversed (shader-nodes.js REVERSED_FACES): a mesh value the page sets per pass, and the
// global its nodes' code reads (FrontFacing), assigned from it at the start of the nodes' body.
export const REVERSED_FACES = '$reversed_faces';
export const REVERSED_GLOBAL = 'float bl_reversed_faces = 0.0;';
const reversedPasses = new WeakSet();
/**
 * A node material lit or refracting by the scene's environment, built again when one appears or goes: Babylon's PBR
 * block writes the environment's light (its reflection) and its refraction samplers only for an environment present at
 * the build, while their defines follow the scene's, so a material built before the world's environment stays unlit by
 * it (black in shade) or, refracting, no longer compiles once it is there.
 * @param {import('@babylonjs/core').Material} material
 */
export function followsEnvironment(material) {
  if (!(material instanceof NodeMaterial)) return;
  const reads = material.getBlockByPredicate((b) => ['ReflectionBlock', 'RefractionBlock'].includes(b.getClassName()) && !(/** @type {any} */ (b).texture));
  if (!reads) return;
  // Checked before each frame, not as the environment changes: a probe that is the environment clears it while it
  // draws (environment-probe.js), which would build the material twice a frame; a build in that pass is set right once.
  const scene = material.getScene();
  let built = !!scene.environmentTexture;
  material.onBuildObservable.add(() => { built = !!scene.environmentTexture; });
  const observer = scene.onBeforeRenderObservable.add(() => { if (!!scene.environmentTexture !== built) material.build(); });
  material.onDisposeObservable.addOnce(() => scene.onBeforeRenderObservable.remove(observer));
}

/**
 * A material's per-mesh values set for each mesh it draws, as the app gives them (a material shared by meshes of other
 * sizes spans each one's own texture space), and whether its faces are drawn reversed: Babylon draws a separate culling
 * pass's back faces first, their winding reversed, then its front faces (shader-nodes.js ShaderNodeOutputMaterial.bind).
 * @param {import('@babylonjs/core').Material} material
 */
export function meshValues(material) {
  if (!(material instanceof NodeMaterial)) return;
  const inputs = material.getInputBlocks().filter((b) => b.name.startsWith(MESH_VALUE));
  const blocks = inputs.filter((b) => MESH_VALUES[b.name.slice(MESH_VALUE.length)]);
  const reversed = inputs.find((b) => b.name === MESH_VALUE + REVERSED_FACES);
  if (!blocks.length && !reversed) return;
  material.onBindObservable.add((mesh) => {
    const effect = material.getEffect();
    for (const block of blocks) effect?.setFloat3(block.associatedVariableName, ...(/** @type {[number, number, number]} */ (MESH_VALUES[block.name.slice(MESH_VALUE.length)](mesh))));
    if (!reversed) return;
    const separate = material.separateCullingPass && !material.backFaceCulling;
    effect?.setFloat(reversed.associatedVariableName, separate ? 1 : 0);
    if (!separate || !(mesh instanceof Mesh) || reversedPasses.has(mesh)) return;
    reversedPasses.add(mesh);
    mesh.onBetweenPassObservable.add((subMesh) => subMesh.effect?.setFloat(reversed.associatedVariableName, 0));
  });
}
