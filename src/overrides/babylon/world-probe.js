// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// Override of Babylon's ReflectionProbe for a cube that materials sample as their environment (a world, a Sphere light
// probe): the probe draws each face upside down for a cube lookup and swaps its up and down faces, so a cube sampled
// by direction came out scrambled (surfaces facing down took the sky's colour, a mirror showed the floor above the
// horizon), measured against EEVEE. Here the up and down faces are swapped back (ReflectionProbe's own switch) and
// every face drawn flipped, with its winding flipped as a mirror's (Material reads Scene._mirroredCameraPosition), for
// the app's world, its Sphere probes (draw/light-probes.js) and an exported page's world; goes when Babylon draws them
// so.
import { Matrix, ReflectionProbe, RenderTargetTexture } from '@babylonjs/core';

const FLIP_Y = Matrix.Scaling(1, -1, 1);

/**
 * A probe that bakes an environment: drawn once, in linear float, the right way up for a cube lookup; between `near`
 * and `far` when given, else the active camera's clip distances, as Babylon's probe.
 * @param {string} name @param {number} size @param {import('@babylonjs/core').Scene} scene
 * @param {{ near?: number, far?: number, mipmaps?: boolean }} [options]
 */
export function uprightProbe(name, size, scene, { near, far, mipmaps = true } = {}) {
  const probe = new ReflectionProbe(name, size, scene, mipmaps, true, true);
  /** @type {any} */ (probe)._invertYAxis = true;
  const cube = probe.cubeTexture, engine = scene.getEngine();
  Object.assign(cube, { gammaSpace: false, refreshRate: RenderTargetTexture.REFRESHRATE_RENDER_ONCE });
  cube.onBeforeRenderObservable.add(() => {
    const camera = scene.activeCamera;
    const projection = Matrix.PerspectiveFovLH(Math.PI / 2, 1, near ?? camera?.minZ ?? 0.1, far ?? camera?.maxZ ?? 1000, engine.isNDCHalfZRange);
    scene.setTransformMatrix(scene.getViewMatrix(), projection.multiply(FLIP_Y));
    /** @type {any} */ (scene)._mirroredCameraPosition = probe.position;
  });
  cube.onAfterRenderObservable.add(() => { /** @type {any} */ (scene)._mirroredCameraPosition = null; });
  return probe;
}
