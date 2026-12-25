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
  const bits = new Uint32Array(new Float32Array(values).buffer), half = new Uint16Array(bits.length);
  for (let i = 0; i < bits.length; i++) {
    const x = bits[i], sign = (x >>> 16) & 0x8000, exponent = ((x >>> 23) & 0xff) - 127 + 15, mantissa = x & 0x7fffff;
    half[i] = exponent >= 31 ? sign | 0x7c00
      : exponent <= 0 ? sign | (exponent < -10 ? 0 : ((mantissa | 0x800000) + (1 << (13 - exponent))) >> (14 - exponent))
        : (sign | (exponent << 10)) + ((mantissa + 0x1000) >> 13);
  }
  return half;
}
