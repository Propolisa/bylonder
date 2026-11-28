// SPDX-License-Identifier: MIT OR Apache-2.0
// EEVEE's Shadow Backface Culling (Material > Settings): a caster's faces turned away from the light cast no shadow.
// Babylon's shadow map culls by a material's own Backface Culling, the side EEVEE culls: on while the map draws for the
// casters whose setting (`culls(material)`) is on, without marking their materials dirty.
/** @typedef {import('@babylonjs/core').ShadowGenerator} ShadowGenerator */
/** @typedef {import('@babylonjs/core').Material} Material */

/**
 * Makes a generator's map cull back faces for the casters whose setting says so.
 * @param {ShadowGenerator} generator @param {(material: Material) => boolean} culls whether its faces turned away cast no shadow
 */
export function shadowBackfaceCulling(generator, culls) {
  const map = generator.getShadowMap(), culled = /** @type {any[]} */ ([]);
  map?.onBeforeRenderObservable.add(() => {
    for (const material of /** @type {any[]} */ (map.getScene().materials)) {
      if (material._backFaceCulling || !culls(material)) continue;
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
