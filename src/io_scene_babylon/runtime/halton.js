// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0

/** The Halton sequence's `index`th value in `base`, in [0, 1): low discrepancy, for samples' jitter. @param {number} index @param {number} base */
export function halton(index, base) {
  let f = 1, r = 0;
  for (let i = index; i > 0; i = Math.floor(i / base)) { f /= base; r += f * (i % base); }
  return r;
}
