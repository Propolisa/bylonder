/**
 * The weights a sample with this jitter adds to every pixel, the same for each: the film keeps its colors and coverage
 * (alpha, which a view without a background leaves for its own) and divides by these.
 * @param {Jitter} jitter @param {number} [radius]
 */
export function filmWeights(jitter: Jitter, radius?: number): number;
/**
 * Adds a pixel offset to a projection matrix's values (Babylon's m), in place. A perspective projection carries it in
 * its z row, scaled by m[11] (+1 left-handed, -1 right-handed), so it survives the perspective divide; an orthographic
 * one in its translation.
 * @param {number[]} m @param {Jitter} jitter @param {number} width @param {number} height @param {boolean} [orthographic]
 */
export function jitterProjection(m: number[], [dx, dy]: Jitter, width: number, height: number, orthographic?: boolean): number[];
/**
 * A film on `camera`: up to `samples()` samples while the view stays the same, each jittered; any change of its view,
 * its size or the shaders its meshes drew with (one compiled, swapped in), or a `reset()`, starts again. Shaders of
 * other passes (shadows, overlays, probes) do not. `manual` leaves the samples to a caller, which jitters and adds them
 * itself.
 * @param {Scene} scene @param {Camera} camera
 */
export function createFilm(scene: Scene, camera: Camera): {
    manual: boolean;
    /** The render target the scene draws into: the first post-process's input (the film's, or one before it), its depth a texture. @returns {RenderTargetWrapper | null} */
    target: () => RenderTargetWrapper | null;
    samples: () => number;
    /** Starts again: the next sample is the first. */
    reset(): void;
    /** The camera's own projection while the sample renders, for what draws over the film unjittered; returns what puts the sample's back. */
    unjitter(): () => void;
    /** The jitter, in pixels, of the sample rendering now (none once the film is complete). @returns {Jitter} */
    readonly jitter: Jitter;
    /** The samples it holds: their weighted sum and its weight (0 before the first), the light the view drew last. */
    history: () => {
        texture: import("@babylonjs/core").InternalTexture | null;
        weights: number;
    };
    /** Whether the view holds all its samples. */
    readonly converged: boolean;
    /**
     * The sample about to render: its jitter and index, or none to add (the film is complete and keeps what it holds);
     * single: its own pixel alone, unfiltered.
     * @param {Jitter | null} jitter @param {number} [index] @param {boolean} [single]
     */
    sample(jitter: Jitter | null, index?: number, single?: boolean): undefined;
    dispose(): void;
};
/**
 * A page's film as a camera effect (camera-effects.js): `samples()` jittered samples, accumulated while the view stays
 * the same, started again as it moves, animates or `reset()` says. None without a GPU (a NullEngine), which draws no
 * samples.
 * @param {Scene} scene @param {() => number} samples
 */
export function filmEffect(scene: Scene, samples: () => number): {
    /** @param {Camera} camera */
    attach(camera: Camera): void;
    detach(): void;
    reset(): void;
};
/** @typedef {import('@babylonjs/core').Scene} Scene */
/** @typedef {import('@babylonjs/core').RenderTargetWrapper} RenderTargetWrapper */
/** @typedef {[number, number]} Jitter */
/** The filter's radius in pixels: Blender's default Filter Size. */
export const FILTER_RADIUS: 1.5;
export function filmJitter(sample: number): Jitter;
export function filmSample(scene: Scene): number | null;
export function filmOffset(scene: Scene): number;
export type Scene = import("@babylonjs/core").Scene;
export type RenderTargetWrapper = import("@babylonjs/core").RenderTargetWrapper;
export type Jitter = [number, number];
import { Camera } from '@babylonjs/core';
