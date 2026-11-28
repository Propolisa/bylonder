// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// A cube texture's spherical harmonics read back without stalling the page: on WebGL 2 its faces are copied into pixel
// buffers and read once a fence says the GPU is done, where Babylon's readback (CubeMapToSphericalPolynomialTools)
// waits for the GPU on the main thread (seconds on a large scene's load); goes when Babylon reads textures back async.
// Elsewhere the faces are read in their own order, where Babylon's readback swaps a render target's up and down faces
// for its ReflectionProbe, which an upright probe (world-probe.js) draws the right way up.
import { Constants, CubeMapToSphericalPolynomialTools } from '@babylonjs/core';

/** @typedef {import('@babylonjs/core').BaseTexture} BaseTexture */
/** @typedef {import('@babylonjs/core').SphericalPolynomial} SphericalPolynomial */

/**
 * A cube's faces as RGBA floats, each read once the GPU has drawn it: on WebGL 2 through pixel buffers and a fence, else
 * by Babylon's readback after a flush. The reads start at once, so a draw into the cube after the call is not read.
 * @param {BaseTexture} texture a cube in the usual face order (+X, -X, +Y, -Y, +Z, -Z), as an upright probe draws it
 * @returns {Promise<Float32Array[] | null>}
 */
export function cubeFaces(texture) {
  const engine = /** @type {any} */ (texture.getScene()?.getEngine()), gl = engine?._gl, internal = texture.getInternalTexture();
  const resource = /** @type {any} */ (internal)?._hardwareTexture?.underlyingResource;
  if (typeof WebGL2RenderingContext === 'undefined' || !(gl instanceof WebGL2RenderingContext) || !internal || !resource) {
    return facesInOrder(texture);
  }
  const size = internal.width, bytes = size * size * 16, framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  const buffers = [0, 1, 2, 3, 4, 5].map((face) => {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, resource, 0);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
    gl.readPixels(0, 0, size, size, gl.RGBA, gl.FLOAT, 0);
    return buffer;
  });
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, engine._currentFramebuffer);
  gl.deleteFramebuffer(framebuffer);
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  return new Promise((resolve) => {
    const read = () => {
      if (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) return void setTimeout(read, 4);
      gl.deleteSync(sync);
      resolve(buffers.map((buffer) => {
        const pixels = new Float32Array(bytes / 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
        gl.deleteBuffer(buffer);
        return pixels;
      }));
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    };
    read();
  });
}

/**
 * @param {BaseTexture} texture a cube in the usual face order (+X, -X, +Y, -Y, +Z, -Z), as an upright probe draws it
 * @returns {Promise<SphericalPolynomial | null>}
 */
export async function cubeHarmonics(texture) {
  const faces = await cubeFaces(texture);
  if (!faces) return null;
  const [right, left, up, down, front, back] = faces;
  return CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial({
    size: texture.getSize().width, right, left, up, down, front, back, format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_FLOAT, gammaSpace: texture.gammaSpace });
}

/**
 * The harmonics of a world of one color (scene linear).
 * @param {number[]} color
 * @returns {SphericalPolynomial}
 */
export function uniformHarmonics([r, g, b]) {
  const face = new Float32Array([r, g, b, 1]);
  return CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial({
    size: 1, right: face, left: face, up: face, down: face, front: face, back: face, format: Constants.TEXTUREFORMAT_RGBA, type: Constants.TEXTURETYPE_FLOAT, gammaSpace: false });
}

/** @param {number} h a half float's bits */
const fromHalf = (h) => {
  const e = (h >> 10) & 31, f = h & 1023, sign = h & 0x8000 ? -1 : 1;
  return e === 0 ? sign * f * 2 ** -24 : e === 31 ? (f ? NaN : sign * Infinity) : sign * (1 + f / 1024) * 2 ** (e - 15);
};

/** @param {BaseTexture} texture */
async function facesInOrder(texture) {
  if (!texture.isCube) return null;
  texture.getScene()?.getEngine().flushFramebuffer();
  const faces = await Promise.all([0, 1, 2, 3, 4, 5].map((face) => texture.readPixels(face, undefined, undefined, false)));
  return faces.map((pixels) => (pixels instanceof Uint16Array ? Float32Array.from(pixels, fromHalf)
    : pixels instanceof Float32Array ? pixels : Float32Array.from(/** @type {Uint8Array} */ (pixels), (v) => v / 255)));
}
