// SPDX-License-Identifier: MIT OR Apache-2.0
// Override of Babylon's WebGPU mipmap generation for 2D array textures: Babylon makes the mipmaps of the first layer
// alone (ThinWebGPUEngine._generateMipmaps passes layer 0), so the other layers sample black below their top level, as
// WebGL's generateMipmap does not leave them (a UDIM image's tiles, io_scene_babylon/runtime/tiled-images.js). Here
// every layer gets its own. Goes when Babylon makes them for every layer.
import { WebGPUTextureHelper } from '@babylonjs/core/Engines/WebGPU/webgpuTextureHelper.js';

/** @param {any} engine */
export function arrayMipmaps(engine) {
  const firstLayer = engine._generateMipmaps.bind(engine);
  engine._generateMipmaps = (texture, commandEncoder) => {
    firstLayer(texture, commandEncoder);
    const hardware = texture._hardwareTexture;
    if (!texture.is2DArray || !hardware) return;
    const levels = WebGPUTextureHelper.ComputeNumMipmapLevels(texture.width, texture.height);
    for (let layer = 1; layer < texture.depth; layer++) {
      engine._textureHelper.generateMipmaps(hardware, hardware.format, levels, layer, false, commandEncoder ?? engine._renderEncoder);
    }
  };
  return engine;
}
