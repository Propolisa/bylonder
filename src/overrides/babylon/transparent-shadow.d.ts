/** Defined in an opaque caster's depth program: a material drawing its own shadow (ShadowDepthWrapper) keeps every texel. */
export const OPAQUE_SHADOW: "BL_OPAQUE_SHADOW";
/** Makes a generator cast its transparent casters' shadows as their Transparent Shadows setting says. */
export function transparentShadows<T extends import('@babylonjs/core').ShadowGenerator>(generator: T, casts: (material: import('@babylonjs/core').Material | null) => boolean): T;
