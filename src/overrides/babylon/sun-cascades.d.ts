/**
 * Fits a cascaded generator's depths to a camera's view of the meshes `shaded` keeps.
 * @param {import('@babylonjs/core').Camera} camera
 * @param {import('@babylonjs/core').CascadedShadowGenerator} generator
 * @param {(mesh: import('@babylonjs/core').AbstractMesh) => boolean} shaded
 */
export function fitCascadeDepths(camera: import('@babylonjs/core').Camera, generator: import('@babylonjs/core').CascadedShadowGenerator, shaded: (mesh: import('@babylonjs/core').AbstractMesh) => boolean): void;
