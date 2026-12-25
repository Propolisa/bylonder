// Shares a process
// Material Preview's studio sun as EEVEE extracts it (sun_extraction): the light above the threshold is clamped out of
// the image and summed into a sun pointing at it, in the axes Babylon's cube and its spherical harmonics use.
import assert from 'node:assert/strict';
import { CubeMapToSphericalPolynomialTools, PanoramaToCubeMapTools, Vector3 } from '@babylonjs/core';
import { cubeSun, extractSun } from '../src/overrides/babylon/world-sun.js';

const width = 64, height = 32, image = new Float32Array(width * height * 4).fill(0.5);
const spot = (8 * width + 40) * 4;
image.set([1000, 800, 600], spot);
const harmonicsOf = (data) => CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial(PanoramaToCubeMapTools.ConvertPanoramaToCubemap(Float32Array.from(data), width, height, 32, false, false));
const before = harmonicsOf(image), sun = extractSun(image, width, height, 10);

assert.ok(Math.abs(image[spot] - 10) < 1e-4 && Math.abs(image[spot + 1] - 8) < 1e-4, 'its brightest channel clamped to the threshold, its color kept');
assert.equal(image[0], 0.5, 'the rest left as it was');
const phi = (Math.PI * 8.5) / height, solidAngle = Math.sin(phi) * (Math.PI / height) * ((2 * Math.PI) / width);
assert.ok(Math.abs(sun.color.r - 990 * solidAngle) < 1e-4, 'the sun has what the clamp took, by its solid angle');
// What the clamp took, in the cube's spherical harmonics: its first band points where the sun does.
const after = harmonicsOf(image), taken = before.x.subtract(after.x);
const band = new Vector3(taken.x, before.y.x - after.y.x, before.z.x - after.z.x).normalize();
assert.ok(Vector3.Dot(band, sun.direction) > 0.99, `the sun points where its light was (${band}, ${sun.direction})`);
// A world drawn into a cube (a node world's probe): one bright texel at the middle of its +Y face, as the readback lays it.
const size = 8, faces = Array.from({ length: 6 }, () => new Float32Array(size * size * 4).fill(0.5)), middle = (4 * size + 4) * 4;
faces[2].set([30, 20, 10], middle);
// On WebGPU (no WebGL 2 context) the faces are read after the engine flushed the probe's draw: read before it, they are
// the cube as it was, with no sun (half floats, as WebGPU's readback gives a half float target).
const order = [], engine = { flushFramebuffer: () => order.push('flush') };
const half = (v) => (v === 0.5 ? 0x3800 : v === 30 ? 0x4f80 : v === 20 ? 0x4d00 : v === 10 ? 0x4900 : 0);
const cube = { isCube: true, getScene: () => ({ getEngine: () => engine }), getInternalTexture: () => null, getSize: () => ({ width: size }),
  readPixels: (face) => { order.push('read'); return Promise.resolve(Uint16Array.from(faces[face], half)); } };
const fromCube = await cubeSun(cube, 10), u = 1 / size, texel = (4 / size / size) / (1 + 2 * u * u) ** 1.5;
assert.deepEqual(order.slice(0, 2), ['flush', 'read'], 'the probe drawn before its faces are read');
assert.ok(Math.abs(fromCube.color.r - 20 * texel) < 1e-6, "the cube's sun has what the clamp took, by its texel's solid angle");
assert.ok(fromCube.direction.y > 0.98 && fromCube.direction.x > 0, `the cube's sun points at its texel (${fromCube.direction})`);
assert.equal(await cubeSun(cube, 0), null, 'no threshold, no sun');
console.log('World sun: the light above the threshold is clamped out of the studio light or a world cube and lit as a sun pointing at it');
