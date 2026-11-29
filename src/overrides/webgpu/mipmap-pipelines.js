// SPDX-License-Identifier: MIT OR Apache-2.0
// Override of Babylon's WebGPU mipmap generation: its pipeline for a float format is made the first time a texture of
// that format gets mipmaps, a synchronous pipeline that stalls the frame; here it is made ahead, asynchronously, from
// the same shaders and descriptor (WebGPUTextureManager._getPipeline). Goes when Babylon makes these async itself.
const MIPMAP = 1 << 0;
const FORMATS = ['rgba16float', 'rgba32float'];

/** @param {any} engine */
export function mipmapPipelines(engine) {
  const manager = engine._textureHelper, [vertex, fragment] = manager._compiledShaders[MIPMAP];
  for (const format of FORMATS) {
    engine._device.createRenderPipelineAsync({
      label: `BabylonWebGPUDevice${engine.uniqueId}_InternalPipeline_${format}_${MIPMAP}`,
      layout: 'auto',
      vertex: { module: vertex, entryPoint: 'main' },
      fragment: { module: fragment, entryPoint: 'main', targets: [{ format }] },
      primitive: { topology: 'triangle-strip', stripIndexFormat: 'uint16' },
    }).then((pipeline) => {
      const made = (manager._pipelines[format] ??= []);
      made[MIPMAP] ??= [pipeline, pipeline.getBindGroupLayout(0)];
    });
  }
  return engine;
}
