/**
 * Blender's power (W, or W/m² for a sun) as Babylon's intensity, and back: a point's over the sphere (4 pi), an area
 * light's as the radiance of a Lambertian emitter of its shape (1 / (pi * area), `area` in m²), which Babylon's
 * rectangular light takes.
 * @param {string} type @param {number} watts @param {string} mode @param {number} [area]
 */
export function intensityOf(type: string, watts: number, mode: string, area?: number): number;
/** A Babylon light as a Blender Light's record (its settings in RNA's terms) gives it. @param {any} light @param {any} record */
export function deriveLight(light: any, record: any): void;
export function lightingMode(scene: any): string;
export function wattsOf(type: string, intensity: number, mode: string, area?: number): number;
export function areaOf(record: any): number;
export function spotInnerAngle(size: number, blend: number): number;
export function spotBlend(size: number, innerAngle: number): number;
export type LightRecord = import("./light-influence.js").LightRecord;
