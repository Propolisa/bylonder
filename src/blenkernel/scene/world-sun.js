// A studio light's world as EEVEE's lookdev holds it. Its image is read as Babylon's EXRCubeTexture reads it; its texels
// are clamped before Babylon lays them on the cube, so its reflections and its spherical harmonics are the clamped
// world's as in EEVEE's probe, and what the clamp took is summed into the sun (overrides/babylon/world-sun.js).
import { Color3, ReadExrDataAsync, SphericalHarmonics, SphericalPolynomial, Vector3 } from '@babylonjs/core';
import { PrefilteredEXRCubeTexture } from '../../overrides/webgpu/prefiltered-ready.js';

let worker = null, asked = 0;
const waiting = new Map();
function inWorker(request) {
  if (!worker) {
    worker = new Worker(new URL('./studio-light-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => { waiting.get(data.id)(data); waiting.delete(data.id); };
  }
  const id = ++asked;
  worker.postMessage({ id, ...request });
  return new Promise((resolve) => waiting.set(id, resolve));
}

// A studio light's image with its sun taken out (`sun`, once loaded), as EEVEE's lookdev world holds it. `read()`, where
// given, gives (a promise of) its pixels ({ width, height, data: RGBA rows bottom first }) as Blender read them, else its
// file is decoded.
export class StudioLightTexture extends PrefilteredEXRCubeTexture {
  constructor(url, scene, size, threshold, read = null) {
    super(url, scene, size);
    this.threshold = threshold;
    this.read = read;
    this.sun = null;
  }

  // A copy (a sky box's, which reads it in its own mode): the same image, read again.
  clone() { return new StudioLightTexture(this.url, this.getScene(), this._size, this.threshold, this.read); }

  // The image's sun, cube faces and spherical polynomial made in a worker (studio-light-worker.js): Babylon's loader
  // then takes the polynomial as given instead of working it out on the page's thread.
  async _getCubeMapTextureDataAsync(buffer, size, supersample) {
    const { width, height, data } = await (this.read ? this.read() : ReadExrDataAsync(buffer));
    if (!data) throw new Error('EXR data could not be decoded.');
    const made = await inWorker({ data, width, height, threshold: this.threshold, size, supersample });
    this.sun = made.sun && { color: Color3.FromArray(made.sun.color), direction: Vector3.FromArray(made.sun.direction) };
    this._generateHarmonics = false;
    this.sphericalPolynomial = SphericalPolynomial.FromArray(made.polynomial);
    return { ...made.info, ...made.faces };
  }
}

// A cube's diffuse lighting as EEVEE's world probe keeps it: its spherical harmonics to the first band
// (eevee_lightprobe_sphere_bake.bsl.hh irradiance_sum: SphereProbeHarmonic holds L0 and L1 only).
export function firstBand(polynomial) {
  const harmonics = SphericalHarmonics.FromPolynomial(polynomial);
  for (const key of ['l2_2', 'l2_1', 'l20', 'l21', 'l22']) harmonics[key].setAll(0);
  return SphericalPolynomial.FromHarmonics(harmonics);
}
