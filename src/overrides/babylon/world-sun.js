// SPDX-License-Identifier: MIT OR Apache-2.0
// EEVEE's world sun (World > Settings > Sun): the world's light above its Sun Threshold,
// taken out of what the world probe keeps and summed into a sun: its irradiance and the mean direction towards it. The
// app's worlds and an exported page's world share it.
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { cubeFaces } from './cube-harmonics.js';

// A texel scaled down to `limit` at its brightest channel (scale = min(1, limit / max channel)), in place, what it took
// into `taken`.
function brightnessClampMax(data, i, limit, taken) {
  const scale = Math.min(1, limit / Math.max(1e-8, Math.abs(data[i]), Math.abs(data[i + 1]), Math.abs(data[i + 2])));
  for (let c = 0; c < 3; c++) { taken[c] = data[i + c] * (1 - scale); data[i + c] *= scale; }
}

// The light above `threshold` of an equirectangular image (RGBA rows), clamped away in place: { color (the sun's
// irradiance), direction (towards it, in the cube's axes as PanoramaToCubeMapTools lays the image out) }, or null.
export function extractSun(data, width, height, threshold) {
  if (!(threshold > 0)) return null;
  const sum = [0, 0, 0], mean = new Vector3(), taken = [0, 0, 0];
  for (let y = 0; y < height; y++) {
    const phi = (Math.PI * (y + 0.5)) / height, solidAngle = Math.sin(phi) * (Math.PI / height) * ((2 * Math.PI) / width);
    for (let x = 0; x < width; x++) {
      brightnessClampMax(data, (y * width + x) * 4, threshold, taken);
      const strength = Math.hypot(...taken) * solidAngle;
      if (!strength) continue;
      for (let c = 0; c < 3; c++) sum[c] += taken[c] * solidAngle;
      // The texel's direction as CalcProjectionSpherical reads it (theta from X towards Z, phi from Y), on the face
      // Babylon uploads it to: X and Z swapped, Y turned over.
      const theta = ((x + 0.5) / width * 2 - 1) * Math.PI;
      mean.addInPlaceFromFloats(Math.sin(phi) * Math.sin(theta) * strength, -Math.cos(phi) * strength, Math.sin(phi) * Math.cos(theta) * strength);
    }
  }
  return sum[0] + sum[1] + sum[2] > 0 ? { color: Color3.FromArray(sum), direction: mean.normalize() } : null;
}

// Babylon's cube faces (+X, -X, +Y, -Y, +Z, -Z) as its readback lays them out (CubeMapToSphericalPolynomialTools
// _FileFaces): the face's normal, then the world axes along its rows and down its columns.
const FACES = [[[1, 0, 0], [0, 0, -1], [0, -1, 0]], [[-1, 0, 0], [0, 0, 1], [0, -1, 0]], [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, -1]], [[0, 0, 1], [1, 0, 0], [0, -1, 0]], [[0, 0, -1], [-1, 0, 0], [0, -1, 0]]];

// The light above `threshold` of a world's cube (a probe drawn without its clamp, its faces read by cubeFaces), as
// `extractSun` sums it: per texel its solid angle, as EEVEE's octahedral texels weigh theirs.
export async function cubeSun(texture, threshold) {
  if (!(threshold > 0)) return null;
  const read = cubeFaces(texture), size = texture.getSize().width, du = 2 / size, sum = [0, 0, 0], mean = new Vector3(), taken = [0, 0, 0];
  (await read)?.forEach((data, face) => {
    const [normal, alongX, alongY] = FACES[face];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = -1 + du * (x + 0.5), v = -1 + du * (y + 0.5), solidAngle = (4 / size / size) / (1 + u * u + v * v) ** 1.5;
      brightnessClampMax(data, (y * size + x) * 4, threshold, taken);
      const strength = Math.hypot(...taken) * solidAngle;
      if (!strength) continue;
      for (let c = 0; c < 3; c++) sum[c] += taken[c] * solidAngle;
      const d = [0, 1, 2].map((k) => normal[k] + alongX[k] * u + alongY[k] * v), length = Math.hypot(...d);
      mean.addInPlaceFromFloats(d[0] / length * strength, d[1] / length * strength, d[2] / length * strength);
    }
  });
  return sum[0] + sum[1] + sum[2] > 0 ? { color: Color3.FromArray(sum), direction: mean.normalize() } : null;
}

/**
 * EEVEE's world sun as a light (World > Settings > Sun): `make()` gives the light once a sun is above the threshold,
 * `apply(light, record, direction)` sets it to the sun's Light record (its brightest channel as its power, a sun of
 * the world's Sun Angle casting shadows by its Shadow setting) and aims it along `direction`; it goes when the sun does.
 * @param {() => any} make @param {(light: any, record: any, direction: Vector3) => void} apply
 */
export function worldSunLight(make, apply) {
  let light = null;
  return (sun, { angle = 0, shadow = true } = {}) => {
    if (!sun) { light?.dispose(); light = null; return; }
    const energy = Math.max(sun.color.r, sun.color.g, sun.color.b);
    light ??= make();
    apply(light, { type: 'SUN', energy, color: sun.color.asArray().map((c) => c / energy), angle, use_shadow: shadow }, sun.direction.scale(-1));
  };
}
