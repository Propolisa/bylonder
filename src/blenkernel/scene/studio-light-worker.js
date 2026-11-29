// A studio light's image made ready for its cube texture off the page's thread (world-sun.js StudioLightTexture): its
// sun taken out, laid on the cube's faces, and the faces' spherical polynomial, each Babylon's own arithmetic.
import { PanoramaToCubeMapTools } from '@babylonjs/core/Misc/HighDynamicRange/panoramaToCubemap.js';
import { CubeMapToSphericalPolynomialTools } from '@babylonjs/core/Misc/HighDynamicRange/cubemapToSphericalPolynomial.js';
import { extractSun } from '../../overrides/babylon/world-sun.js';

const FACES = ['front', 'back', 'left', 'right', 'up', 'down'];

self.onmessage = ({ data: { id, data, width, height, threshold, size, supersample } }) => {
  const sun = extractSun(data, width, height, threshold);
  const cube = PanoramaToCubeMapTools.ConvertPanoramaToCubemap(data, width, height, size, supersample, false);
  const polynomial = CubeMapToSphericalPolynomialTools.ConvertCubeMapToSphericalPolynomial(cube);
  const { x, y, z, xx, yy, zz, yz, zx, xy } = polynomial;
  self.postMessage({
    id, faces: Object.fromEntries(FACES.map((face) => [face, cube[face]])), info: { size: cube.size, type: cube.type, format: cube.format, gammaSpace: cube.gammaSpace },
    sun: sun && { color: sun.color.asArray(), direction: sun.direction.asArray() },
    polynomial: [x, y, z, xx, yy, zz, yz, zx, xy].map((v) => v.asArray()),
  }, FACES.map((face) => cube[face].buffer));
};
