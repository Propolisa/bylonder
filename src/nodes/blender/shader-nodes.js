// Blender's shader nodes as Babylon node material blocks (shader-blocks.js), reading Blender's data: its images by
// name, the tables its module makes and the scene's light probes. An exported page runs shader-blocks.js on its IR.
import { blendData, idStruct } from '../../python/bpy_rna.js';
import { colorRampTable } from '../../blenkernel/colorband.js';
import { blackbodyTable, curveMappingGPU, wavelengthTable } from '../../blenkernel/colortools.js';
import { skyTexture } from '../../blenkernel/sky.js';
import { imageTexture } from '../../imbuf/image-textures.js';
import { tiledImageTextures } from '../../imbuf/tiled-image-textures.js';
import { probeAmbient, probeCapture, sphereProbeAt, volumeProbeTextures } from '../../draw/light-probes.js';
import { setShaderHost } from './shader-blocks.js';
import { valueAt } from '../../io_scene_babylon/runtime/shader-host.js';

export * from './shader-blocks.js';
export * from '../../io_scene_babylon/runtime/node-materials.js';

// The Blender ID each Babylon material (its Material or World) or scene draws, whose settings the blocks read: its
// pointer, or a function giving the current one (a scene's). A material of the material library, of no ID, keeps its
// own (metadata.materialSettings).
const ids = new WeakMap();
export const drawsId = (owner, pointer) => ids.set(owner, pointer);
const rnaValue = (id, path) => {
  const pointer = typeof id === 'function' ? id() : id;
  return pointer ? valueAt(idStruct(pointer), path) : undefined;
};

setShaderHost({
  image: (name) => blendData().images.get(name) ?? null,
  imageTexture, tiledImageTextures, colorRampTable, curveMappingGPU, blackbodyTable, wavelengthTable, skyTexture,
  sphereProbeAt, probeCapture, volumeProbeTextures, probeAmbient,
  setting: (owner, path) => (ids.has(owner) ? rnaValue(ids.get(owner), path) : valueAt(owner?.metadata?.materialSettings, path)),
});
