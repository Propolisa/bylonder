// Blender's color ramp (ColorRamp, a ColorBand in DNA) as plain data: its default and its table's size and texel
// format, which code that runs without Blender's module reads (shader-blocks.js).
export const TABLE_SIZE = 257;

// BKE_colorband_init: black to white.
export const defaultColorRamp = () => ({
  color_mode: 'RGB', interpolation: 'LINEAR', hue_interpolation: 'NEAR',
  elements: [{ position: 0, color: [0, 0, 0, 1] }, { position: 1, color: [1, 1, 1, 1] }],
});

// A table as the half floats of the texture Blender's GPU code samples it from (SFLOAT_16_16_16_16), rounded to nearest.
export function halfFloats(values) {
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  return Uint16Array.from(values, (value) => {
    f32[0] = value;
    const x = u32[0], sign = (x >>> 16) & 0x8000, exponent = ((x >>> 23) & 0xff) - 127 + 15, mantissa = x & 0x7fffff;
    if (exponent >= 31) return sign | 0x7c00;
    if (exponent <= 0) return sign | (exponent < -10 ? 0 : Math.round((mantissa | 0x800000) / 2 ** (14 - exponent)));
    return (sign | (exponent << 10)) + Math.round(mantissa / 0x2000);
  });
}
