// Blender's color ramp (ColorRamp, a ColorBand in DNA) as plain data: its default and its table's size and texel
// format, which code that runs without Blender's module reads (shader-blocks.js).
export const TABLE_SIZE = 257;

// BKE_colorband_init: black to white.
export const defaultColorRamp = () => ({
  color_mode: 'RGB', interpolation: 'LINEAR', hue_interpolation: 'NEAR',
  elements: [{ position: 0, color: [0, 0, 0, 1] }, { position: 1, color: [1, 1, 1, 1] }],
});

// A table as the half floats of the texture Blender's GPU code samples it from (SFLOAT_16_16_16_16).
export { halfFloats } from '../io_scene_babylon/runtime/texels.js';
