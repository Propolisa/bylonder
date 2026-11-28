/** @typedef {import('@babylonjs/core').BaseTexture} BaseTexture */
/** @typedef {import('@babylonjs/core').SphericalPolynomial} SphericalPolynomial */
/**
 * A cube's faces as RGBA floats, each read once the GPU has drawn it: on WebGL 2 through pixel buffers and a fence, else
 * by Babylon's readback after a flush. The reads start at once, so a draw into the cube after the call is not read.
 * @param {BaseTexture} texture a cube in the usual face order (+X, -X, +Y, -Y, +Z, -Z), as an upright probe draws it
 * @returns {Promise<Float32Array[] | null>}
 */
export function cubeFaces(texture: BaseTexture): Promise<Float32Array[] | null>;
/**
 * @param {BaseTexture} texture a cube in the usual face order (+X, -X, +Y, -Y, +Z, -Z), as an upright probe draws it
 * @returns {Promise<SphericalPolynomial | null>}
 */
export function cubeHarmonics(texture: BaseTexture): Promise<SphericalPolynomial | null>;
export type BaseTexture = import("@babylonjs/core").BaseTexture;
export type SphericalPolynomial = import("@babylonjs/core").SphericalPolynomial;
