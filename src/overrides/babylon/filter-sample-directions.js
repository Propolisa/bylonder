// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// Override of Babylon's hdrFilteringFunctions include (GLSL, fixed as Babylon stores it): the directions an environment is sampled in to blur it (radicalInverse_VdC) come from 32 bit integers, for which a fragment shader without a precision of its own gets 16 bits on some devices (phones, software renderers): every sample fell in one direction, and rough reflections and Material Preview's background stayed sharp; goes when Babylon declares them highp.
import { ShaderStore } from '@babylonjs/core';

const NAME = 'hdrFilteringFunctions';
let include = ShaderStore.IncludesShadersStore[NAME];
/** @param {string} code */
export const fullSampleDirections = (code) => code?.replace('radicalInverse_VdC(uint bits)', 'radicalInverse_VdC(highp uint bits)')
  .replace('hammersley(uint i,uint N)', 'hammersley(highp uint i,highp uint N)');
Object.defineProperty(ShaderStore.IncludesShadersStore, NAME, {
  configurable: true, enumerable: true,
  get: () => include,
  set: (code) => { include = fullSampleDirections(code); },
});
include = fullSampleDirections(include);
