/**
 * A probe that bakes an environment: drawn once, in linear float, the right way up for a cube lookup; between `near`
 * and `far` when given, else the active camera's clip distances, as Babylon's probe.
 * @param {string} name @param {number} size @param {import('@babylonjs/core').Scene} scene
 * @param {{ near?: number, far?: number, mipmaps?: boolean }} [options]
 */
export function uprightProbe(name: string, size: number, scene: import("@babylonjs/core").Scene, { near, far, mipmaps }?: {
    near?: number;
    far?: number;
    mipmaps?: boolean;
}): ReflectionProbe;
import { ReflectionProbe } from '@babylonjs/core';
