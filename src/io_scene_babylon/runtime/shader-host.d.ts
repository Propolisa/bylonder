/** Gives a material, or a material class's prototype, the settings Babylon's drawing reads off it. @param {any} target */
export function readsSettings(target: any): any;
/** @typedef {any} Value */
/**
 * @typedef {object} ShaderHost
 * @property {(name: string) => Value} image
 * @property {(image: Value, scene: Value, sampling?: Value, block?: Value) => Value} imageTexture
 * @property {(image: Value, scene: Value, options?: Value) => Value} tiledImageTextures
 * @property {(ramp: Value) => Value} colorRampTable
 * @property {(mapping: Value) => Value} curveMappingGPU
 * @property {() => Value} blackbodyTable
 * @property {() => Value} wavelengthTable
 * @property {(sky: Value) => Value} skyTexture
 * @property {(scene: Value, P: Value) => Value} sphereProbeAt
 * @property {(scene: Value) => Value} probeCapture
 * @property {(scene: Value, capture: Value) => Value} volumeProbeTextures
 * @property {(scene: Value, texture: Value) => number} probeAmbient
 * @property {(owner: Value, path: string) => Value} setting
 */
/** @type {ShaderHost} */
export const shaderHost: ShaderHost;
export function setShaderHost(host: Partial<ShaderHost>): ShaderHost & Partial<ShaderHost>;
export function valueAt(data: any, path: string): any;
export function setting(owner: any, path: string): any;
export type Value = any;
export type ShaderHost = {
    image: (name: string) => Value;
    imageTexture: (image: Value, scene: Value, sampling?: Value, block?: Value) => Value;
    tiledImageTextures: (image: Value, scene: Value, options?: Value) => Value;
    colorRampTable: (ramp: Value) => Value;
    curveMappingGPU: (mapping: Value) => Value;
    blackbodyTable: () => Value;
    wavelengthTable: () => Value;
    skyTexture: (sky: Value) => Value;
    sphereProbeAt: (scene: Value, P: Value) => Value;
    probeCapture: (scene: Value) => Value;
    volumeProbeTextures: (scene: Value, capture: Value) => Value;
    probeAmbient: (scene: Value, texture: Value) => number;
    setting: (owner: Value, path: string) => Value;
};
