// tools/cycles-webgpu/rewrite.mjs: the WebGPU device takes Metal's branches in Cycles' math and CUDA's in half.h,
// changing only preprocessor conditions.
import assert from 'node:assert/strict';
import { followed, rewriteSource } from '../tools/cycles-webgpu/rewrite.mjs';

const BOTH = '(defined(__KERNEL_METAL__) || defined(__KERNEL_WEBGPU__))';
assert.equal(followed('util/math_float3.h'), '__KERNEL_METAL__');
assert.equal(followed('util/half.h'), '__KERNEL_CUDA__');
assert.equal(followed('util/types_float3.h'), null, 'types take the generic branches');
const source = [
  '#ifdef __KERNEL_METAL__',
  '#  ifndef __KERNEL_METAL__ // note',
  '#elif defined(__KERNEL_METAL__) && defined(X)',
  'int __KERNEL_METAL__value;',
].join('\n');
assert.deepEqual(rewriteSource(source, '__KERNEL_METAL__').split('\n'), [
  `#if ${BOTH}`,
  `#  if !${BOTH} // note`,
  `#elif ${BOTH} && defined(X)`,
  'int __KERNEL_METAL__value;',
]);
assert.equal(rewriteSource(source, null), source);
