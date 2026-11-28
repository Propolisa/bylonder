/** Makes a generator's map cull back faces for the casters whose setting says so. */
export function shadowBackfaceCulling<T extends import('@babylonjs/core').ShadowGenerator>(generator: T, culls: (material: import('@babylonjs/core').Material) => boolean): T;
