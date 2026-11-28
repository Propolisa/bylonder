/**
 * A node material lit or refracting by the scene's environment, built again when one appears or goes: Babylon's PBR
 * block writes the environment's light (its reflection) and its refraction samplers only for an environment present at
 * the build, while their defines follow the scene's, so a material built before the world's environment stays unlit by
 * it (black in shade) or, refracting, no longer compiles once it is there.
 * @param {import('@babylonjs/core').Material} material
 */
export function followsEnvironment(material: import("@babylonjs/core").Material): void;
/**
 * A material's per-mesh values set for each mesh it draws, as the app gives them (a material shared by meshes of other
 * sizes spans each one's own texture space), and whether its faces are drawn reversed: Babylon draws a separate culling
 * pass's back faces first, their winding reversed, then its front faces (shader-nodes.js ShaderNodeOutputMaterial.bind).
 * @param {import('@babylonjs/core').Material} material
 */
export function meshValues(material: import("@babylonjs/core").Material): void;
export const MESH_VALUE: "blender:mesh:";
export const REVERSED_FACES: "$reversed_faces";
export const REVERSED_GLOBAL: "float bl_reversed_faces = 0.0;";
