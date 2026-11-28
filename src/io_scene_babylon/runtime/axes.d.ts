export function toBlender(v: {
    x: number;
    y: number;
    z: number;
}): number[];
export function toBabylon([x, y, z]: number[]): Vector3;
export function swapAxes([x, y, z]: number[]): number[];
/** The swizzle that gives a GLSL vec3 in the other side's axes (`v.xzy`). */
export const GLSL_SWAP: "xzy";
export function swapPositions(p: ArrayLike<number>): Float32Array<ArrayBuffer>;
export function swapMatrixInto<T extends {
    [i: number]: number;
}>(m: ArrayLike<number>, out: T, at?: number): T;
export function swapMatrixToRef(m: ArrayLike<number>, out: Matrix, at?: number): Matrix;
export function babylonMatrix(m: ArrayLike<number>): Matrix;
export function blenderMatrix(matrix: {
    m: ArrayLike<number>;
}): number[];
export function toBlenderView(m: {
    m: ArrayLike<number>;
}): number[];
export function toBlenderProjection(m: {
    m: ArrayLike<number>;
}): number[];
import { Vector3 } from '@babylonjs/core';
import { Matrix } from '@babylonjs/core';
