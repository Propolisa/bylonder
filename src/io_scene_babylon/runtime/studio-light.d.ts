/**
 * A studio light's image as a sky box around the view, in Babylon's background material (its blur sampling the image's
 * filtered mips), the image read in the sky box's own mode (a copy).
 * @param {Scene} scene
 * @param {BaseTexture} light
 */
export function studioSky(scene: Scene, light: BaseTexture): import("@babylonjs/core").Mesh & {
    material: BackgroundMaterial & {
        reflectionTexture: import("@babylonjs/core").BaseTexture & {
            coordinatesMode: number;
        };
        backFaceCulling: boolean;
        enableNoise: boolean;
    };
    infiniteDistance: boolean;
    ignoreCameraMaxZ: boolean;
    isPickable: boolean;
    applyFog: boolean;
    doNotSerialize: boolean;
    metadata: {
        editable: boolean;
        light: import("@babylonjs/core").BaseTexture;
    };
};
export function studioYawToRef(rotateZ: number, out: Matrix): Matrix;
/** A layer no mesh is on: a light included only with it lights nothing, its settings kept. */
export const NO_MESH_LAYER: 268435456;
export type Scene = import("@babylonjs/core").Scene;
export type BaseTexture = import("@babylonjs/core").BaseTexture;
import { BackgroundMaterial } from '@babylonjs/core';
import { Matrix } from '@babylonjs/core';
