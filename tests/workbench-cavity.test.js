// Shares a process
import assert from 'node:assert/strict';
import { cavitySamples, cavityJitter, JITTER_SIZE } from '../src/draw/workbench-cavity.js';

// Workbench's Cavity data as CavityEffect builds it: the disk's directions by Hammersley, its radii stratified.
const samples = cavitySamples(16, 16);
assert.deepEqual([...samples.subarray(0, 4)], [1, 0, Math.fround(0.5 / 16), 0], 'the first sample points along x');
assert.ok(Math.abs(samples[4] + 1) < 1e-6 && Math.abs(samples[5]) < 1e-6, 'the second sample points the other way');
for (let i = 0; i < 16; i++) assert.ok(samples[i * 4 + 2] > 0 && samples[i * 4 + 2] < 1, `sample ${i}'s radius inside the disk`);

// The jitter texture: per texel a unit rotation and an offset within half a sample.
const jitter = cavityJitter(16);
assert.equal(jitter.length, JITTER_SIZE * JITTER_SIZE * 4);
for (let i = 0; i < JITTER_SIZE * JITTER_SIZE; i++) {
  const [c, s, offset] = jitter.subarray(i * 4, i * 4 + 3);
  assert.ok(Math.abs(c * c + s * s - 1) < 1e-5 && Math.abs(offset) < 0.5 / 16, `texel ${i}`);
}
console.log('Workbench Cavity: samples and jitter as CavityEffect builds them');
