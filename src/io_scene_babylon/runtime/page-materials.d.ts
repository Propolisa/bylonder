/**
 * Readies the package's node materials (their `blenderGraph`) to parse in `scene`: each takes its graph's tree and its
 * recorded images. `base`: the folder the package's images are in.
 * @param {Any[]} entries @param {Any} ir @param {Any} scene @param {string} base
 */
export function nodeMaterials(entries: Any[], ir: Any, scene: Any, base: string): void;
export function readNodeMaterials(read: Reader): void;
export function nodeMaterialsLoaded(scene: Any): any;
export type Any = any;
export type Reader = (entries: Any[], ir: Any, scene: Any) => void;
