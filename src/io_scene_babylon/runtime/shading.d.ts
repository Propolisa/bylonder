/** @typedef {import('@babylonjs/core').Scene} Scene */
/** @typedef {import('@babylonjs/core').AbstractMesh} AbstractMesh */
/** @typedef {'MATERIAL' | 'RENDERED'} ShadingType */
/** @typedef {{ names: ShadingType[], current: () => ShadingType, set: (name: ShadingType) => void }} Shadings */
/**
 * The scene's shadings, `opening` shown.
 * @param {Scene} scene
 * @param {import('./ir.js').IR} ir
 * @param {string} root the package's URL, the studio lights' files relative to it
 * @param {{ box?: AbstractMesh } | undefined} world the scene's world (world.js), whose box a studio light hides
 * @param {ShadingType} opening
 * @returns {Shadings}
 */
export function shadings(scene: Scene, ir: import("./ir.js").IR, root: string, world: {
    box?: AbstractMesh;
} | undefined, opening: ShadingType): Shadings;
export type Scene = import("@babylonjs/core").Scene;
export type AbstractMesh = import("@babylonjs/core").AbstractMesh;
export type ShadingType = "MATERIAL" | "RENDERED";
export type Shadings = {
    names: ShadingType[];
    current: () => ShadingType;
    set: (name: ShadingType) => void;
};
