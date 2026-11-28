// SPDX-License-Identifier: GPL-2.0-or-later
// EEVEE's world sun (eevee_lightprobe_sphere_bake.bsl.hh sun_extraction): the world's light above its Sun Threshold,
// taken out of what the world probe keeps and summed into a sun: its irradiance and the mean direction towards it. The
// app's worlds and an exported page's world share it.
import { Color3, Vector3 } from '@babylonjs/core';

// blender-port: eevee_colorspace_lib.bsl.hh brightness_clamp_max: a texel scaled down to `limit` at its brightest
// channel, in place, what it took into `taken`.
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
const fromHalf = (h) => {
  const e = (h >> 10) & 31, f = h & 1023, sign = h & 0x8000 ? -1 : 1;
  return e === 0 ? sign * f * 2 ** -24 : e === 31 ? (f ? NaN : sign * Infinity) : sign * (1 + f / 1024) * 2 ** (e - 15);
};

// The light above `threshold` of a world's cube (a probe drawn without its clamp), as `extractSun` sums it: per texel
// its solid angle, as EEVEE's octahedral texels weigh theirs.
export async function cubeSun(texture, threshold) {
  if (!(threshold > 0)) return null;
  const size = texture.getSize().width, du = 2 / size, sum = [0, 0, 0], mean = new Vector3(), taken = [0, 0, 0];
  const faces = await Promise.all(FACES.map((_, face) => texture.readPixels(face, 0, undefined, false)));
  faces.forEach((pixels, face) => {
    const data = pixels instanceof Uint16Array ? Float32Array.from(pixels, fromHalf) : new Float32Array(pixels.buffer ?? pixels);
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
