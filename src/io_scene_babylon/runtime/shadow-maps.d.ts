/**
 * Sets a shadow map's casters, in place and only when they changed; gives whether they did. Babylon's materials take a
 * light's shadow only while its map holds a caster: they take it again when that changes.
 * @param {ShadowGenerator} generator @param {AbstractMesh[]} meshes
 */
export function setCasters(generator: ShadowGenerator, meshes: AbstractMesh[]): boolean;
/**
 * A light's shadow generator, drawn once until `resetRefreshCounter`.
 * @param {Light} light @param {LightType} type
 */
export function createShadowGenerator(light: Light, type: LightType): ShadowGenerator;
/**
 * A light's offset within its radius for a film's sample: none for the first (what a moving view shows, one stable
 * shadow), then points alternately on its sphere and within it, whose views from any side together spread evenly over
 * the disk the sphere shows, so the samples average the soft shadow of EEVEE's sphere light. A spot's (axis: the way it
 * shines) lie on the disk facing its cone: EEVEE draws the map from the light's center and traces toward that disk, so
 * what lies behind the light (a lamp's housing) casts no shadow. Babylon's radius of a light without one is 0.001.
 * @param {number | null} index @param {number} radius @param {Vector3 | null} [axis]
 */
export function shadowJitter(index: number | null, radius: number, axis?: Vector3 | null): Vector3 | null;
/**
 * The shadow maps of a scene's lights: `add` makes a light's, which then follows the film's samples (`sample`, the
 * scene's sample index) and draws again whenever what it shows changed. `shaded`: the scene's own meshes, which a sun's
 * cascades span in an orthographic view; `active`: whether the maps draw at all; `version`: a count that changes when
 * what they show changed in ways their state does not see.
 * @param {import('@babylonjs/core').Scene} scene
 * @param {{ sample: (scene: any) => number | null, shaded: (mesh: AbstractMesh) => boolean, placement?: Placement, active?: () => boolean, version?: () => number }} options
 */
export function shadowMaps(scene: import("@babylonjs/core").Scene, { sample, shaded, placement, active, version }: {
    sample: (scene: any) => number | null;
    shaded: (mesh: AbstractMesh) => boolean;
    placement?: Placement;
    active?: () => boolean;
    version?: () => number;
}): {
    maps: Map<Light, ShadowMap>;
    add: (light: Light, type: LightType) => ShadowGenerator;
    remove: (light: Light) => void;
    dispose(): void;
};
/**
 * A page's shadow maps, one set per scene.
 * @param {import('@babylonjs/core').Scene} scene @param {(scene: any) => number | null} [sample]
 */
export function pageShadowMaps(scene: import("@babylonjs/core").Scene, sample?: (scene: any) => number | null): ReturnType<typeof shadowMaps>;
export const SHADOW_BIAS: 0.002;
export function lightType(light: Light): LightType | null;
export function shadowFilter(generator: ShadowGenerator): {
    filteringQuality: number;
    usePoissonSampling: boolean;
    usePercentageCloserFiltering: boolean;
    useContactHardeningShadow: boolean;
};
export function castsTransparentShadow(material: any): boolean;
export function cullsShadowBackfaces(material: any): boolean;
export function softensBySize(generator: ShadowGenerator): boolean;
export function fitShadowBias(light: Light, generator: ShadowGenerator): void;
export function restingPosition(light: Light): Vector3 | undefined;
export function drawnOnPage(mesh: AbstractMesh): boolean;
export type AbstractMesh = import("@babylonjs/core").AbstractMesh;
export type LightType = "POINT" | "SUN" | "SPOT" | "AREA";
export type ShadowMap = {
    generator: ShadowGenerator;
    type: LightType;
    scale: number;
    state?: string;
};
/**
 * Where a light is placed by something other than its position (the app's evaluated matrices of Blender's objects).
 */
export type Placement = {
    matrixOf: (light: Light) => Matrix | null;
    setMatrix: (light: Light, matrix: Matrix) => void;
};
import { ShadowGenerator } from '@babylonjs/core';
import { Light } from '@babylonjs/core';
import { Vector3 } from '@babylonjs/core';
import { Matrix } from '@babylonjs/core';
