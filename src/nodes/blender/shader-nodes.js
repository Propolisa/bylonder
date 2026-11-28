// Blender's shader nodes as Babylon node material blocks (shader-blocks.js), reading Blender's data: its images by
// name, the tables its module makes and the scene's light probes. An exported page runs shader-blocks.js on its IR.
import { blendData } from '../../python/bpy_rna.js';
import { colorRampTable } from '../../blenkernel/colorband.js';
import { blackbodyTable, curveMappingGPU, wavelengthTable } from '../../blenkernel/colortools.js';
import { skyTexture } from '../../blenkernel/sky.js';
import { imageTexture } from '../../imbuf/image-textures.js';
import { tiledImageTextures } from '../../imbuf/tiled-image-textures.js';
import { probeAmbient, probeCapture, sphereProbeAt, volumeProbeTextures } from '../../draw/light-probes.js';
import { setShaderHost } from './shader-blocks.js';

export * from './shader-blocks.js';

setShaderHost({
  image: (name) => blendData().images.get(name) ?? null,
  imageTexture, tiledImageTextures, colorRampTable, curveMappingGPU, blackbodyTable, wavelengthTable, skyTexture,
  sphereProbeAt, probeCapture, volumeProbeTextures, probeAmbient,
});
