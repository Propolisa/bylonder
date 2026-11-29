// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0

/** Values as the half floats of a texture (RGBA16F), rounded to nearest. @param {ArrayLike<number>} values */
export function halfFloats(values) {
  // The browser's own conversion where it has one (Float16Array): a large table converts in a few milliseconds.
  const Float16 = /** @type {any} */ (globalThis).Float16Array;
  if (Float16) {
    const half = new Float16(values.length);
    half.set(values);
    return new Uint16Array(half.buffer);
  }
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  return Uint16Array.from(values, (value) => {
    f32[0] = value;
    const x = u32[0], sign = (x >>> 16) & 0x8000, exponent = ((x >>> 23) & 0xff) - 127 + 15, mantissa = x & 0x7fffff;
    if (exponent >= 31) return sign | 0x7c00;
    if (exponent <= 0) return sign | (exponent < -10 ? 0 : Math.round((mantissa | 0x800000) / 2 ** (14 - exponent)));
    return (sign | (exponent << 10)) + Math.round(mantissa / 0x2000);
  });
}
