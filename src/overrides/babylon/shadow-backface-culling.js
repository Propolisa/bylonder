// SPDX-License-Identifier: MIT OR Apache-2.0
// EEVEE's Shadow Backface Culling (Material > Settings): a caster's faces turned away from the light cast no shadow.
// Babylon's shadow map culls by a material's own Backface Culling, the side EEVEE culls: on while the map draws for the
// casters whose setting (blenderShadowBackfaceCulling) is on, without marking their materials dirty.
/** @typedef {import('@babylonjs/core').ShadowGenerator} ShadowGenerator */
/** @typedef {import('@babylonjs/core').Material} Material */

/** Whether a material's faces turned away from a light cast no shadow. @param {Material | null | undefined} material */
export const cullsShadowBackfaces = (material) => !!(/** @type {any} */ (material)?.blenderShadowBackfaceCulling);

/** Makes a generator's map cull back faces for the casters whose setting says so. @param {ShadowGenerator} generator */
export function shadowBackfaceCulling(generator) {
  const map = generator.getShadowMap(), culled = /** @type {any[]} */ ([]);
  map?.onBeforeRenderObservable.add(() => {
    for (const material of /** @type {any[]} */ (map.getScene().materials)) {
      if (material._backFaceCulling || !cullsShadowBackfaces(material)) continue;
      material._backFaceCulling = true;
      culled.push(material);
    }
  });
  map?.onAfterRenderObservable.add(() => {
    for (const material of culled) material._backFaceCulling = false;
    culled.length = 0;
  });
  return generator;
}
