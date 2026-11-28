/** Defined in an opaque caster's depth program: a material drawing its own shadow (ShadowDepthWrapper) keeps every texel. */
export const OPAQUE_SHADOW: "BL_OPAQUE_SHADOW";
/** Whether a material's shadow lets light through by its alpha (Blender's default). */
export function castsTransparentShadow(material: import('@babylonjs/core').Material | null | undefined): boolean;
/** Makes a generator cast its transparent casters' shadows as their Transparent Shadows setting says. */
export function transparentShadows<T extends import('@babylonjs/core').ShadowGenerator>(generator: T): T;
