// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// The one place Blender's axes meet Babylon's: Blender's world is Z up and right-handed, Babylon's Y up and
// left-handed, so (x, y, z) in one is (x, z, y) in the other; Blender's matrices are column-major, Babylon's row-major
// (the same layout); a Babylon view looks down its +Z, Blender's down -Z.
import { Matrix, Vector3 } from '@babylonjs/core';

const SWAP = [0, 2, 1, 3];
const IDENTITY = [0, 1, 2, 3];

/** A Babylon vector in Blender's axes. @param {{ x: number, y: number, z: number }} v */
export const toBlender = (v) => [v.x, v.z, v.y];
/** A Blender vector in Babylon's axes. @param {number[]} v */
export const toBabylon = ([x, y, z]) => new Vector3(x, z, y);
/** A [x, y, z] of one side's axes in the other's (the swap is its own inverse). @param {number[]} v */
export const swapAxes = ([x, y, z]) => [x, z, y];

/** The swizzle that gives a GLSL vec3 in the other side's axes (`v.xzy`). */
export const GLSL_SWAP = 'xzy';

/** @param {ArrayLike<number>} m @param {number[]} [rows] @param {number} [flipRow] */
const swapped = (m, rows = SWAP, flipRow = -1) => Array.from({ length: 16 }, (_, i) => m[SWAP[i >> 2] * 4 + rows[i & 3]] * ((i & 3) === flipRow ? -1 : 1));
/** Positions (x, y, z after each other) in the other side's axes. @param {ArrayLike<number>} p */
export const swapPositions = (p) => Float32Array.from(p, (_, i) => p[i - (i % 3) + SWAP[i % 3]]);
/**
 * 16 numbers of a matrix (from `at`) in the other side's axes, into `out`, allocating nothing.
 * @template {{ [i: number]: number }} T @param {ArrayLike<number>} m @param {T} out @param {number} [at] @returns {T}
 */
export const swapMatrixInto = (m, out, at = 0) => {
  for (let i = 0; i < 16; i++) out[i] = m[at + SWAP[i >> 2] * 4 + SWAP[i & 3]];
  return out;
};
const scratch = new Array(16);
/** @param {ArrayLike<number>} m @param {Matrix} out @param {number} [at] */
export const swapMatrixToRef = (m, out, at = 0) => Matrix.FromArrayToRef(swapMatrixInto(m, scratch, at), 0, out);
/** Blender's matrix as Babylon's. @param {ArrayLike<number>} m */
export const babylonMatrix = (m) => Matrix.FromArray(swapped(m));
/** A Babylon matrix as Blender's. @param {{ m: ArrayLike<number> }} matrix */
export const blenderMatrix = (matrix) => swapped(matrix.m);
/** A Babylon view matrix as Blender's RegionView3D.viewmat: Blender's axes in, a right-handed view looking along -Z out. @param {{ m: ArrayLike<number> }} m */
export const toBlenderView = (m) => swapped(m.m, IDENTITY, 2);
/** A Babylon projection matrix as Blender's winmat, for a view looking along -Z. @param {{ m: ArrayLike<number> }} m */
export const toBlenderProjection = (m) => Array.from(m.m, (v, i) => ((i >> 2) === 2 ? -v : v));
