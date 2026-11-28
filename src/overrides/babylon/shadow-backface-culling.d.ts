/** Whether a material's faces turned away from a light cast no shadow. */
export function cullsShadowBackfaces(material: import('@babylonjs/core').Material | null | undefined): boolean;
/** Makes a generator's map cull back faces for the casters whose setting says so. */
export function shadowBackfaceCulling<T extends import('@babylonjs/core').ShadowGenerator>(generator: T): T;
