// Shares a process
// An opaque float image exported as Radiance HDR: Babylon's reader gives its pixels back within RGBE's precision, rows
// top first, values above 1 kept.
import assert from 'node:assert/strict';
import { RGBE_ReadHeader, RGBE_ReadPixels } from '@babylonjs/core/Misc/HighDynamicRange/hdr.js';
import { hdrDataUrl } from '../src/imbuf/data-url.js';

const width = 37, height = 5, rgba = new Float32Array(width * height * 4);
for (let i = 0; i < width * height; i++) rgba.set([i < 20 ? 3.5 : (i * 7.3) % 50, 0.25, i % 7 ? 0 : 0.001, 1], i * 4);
const url = hdrDataUrl(rgba, width, height);
assert.match(url, /^data:image\/vnd\.radiance;base64,/);
const bytes = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0)), info = RGBE_ReadHeader(bytes), read = RGBE_ReadPixels(bytes, info);
assert.deepEqual([info.width, info.height], [width, height]);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const source = rgba.subarray(((height - 1 - y) * width + x) * 4, ((height - 1 - y) * width + x) * 4 + 3), brightest = Math.max(...source);
  for (let c = 0; c < 3; c++) assert.ok(Math.abs(read[(y * width + x) * 3 + c] - source[c]) <= brightest / 128, `pixel ${x},${y} channel ${c}`);
}
console.log('HDR data URL: an opaque float image as Radiance RGBE, read back by Babylon within its precision');
