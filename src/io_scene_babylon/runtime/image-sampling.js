// @ts-check
// SPDX-License-Identifier: MIT OR Apache-2.0
// How a node samples an Image as Babylon's texture settings, for the app's textures (imbuf/image-textures.js) and an
// exported page's (page-materials.js).
import { Texture } from '@babylonjs/core';

// Image Texture's extension (node_shader_tex_image.cc) as Babylon's addressing; CLIP is clamp to a border Babylon's
// samplers lack, so it clamps to the edge (listed in the feature's limits).
/** @type {Record<string, number>} */
export const ADDRESS = { REPEAT: Texture.WRAP_ADDRESSMODE, EXTEND: Texture.CLAMP_ADDRESSMODE, CLIP: Texture.CLAMP_ADDRESSMODE, MIRROR: Texture.MIRROR_ADDRESSMODE };
// An Environment Texture's projection (node_shader_tex_environment.cc): an equirectangular image repeats around and
// extends at the poles, a mirror ball's extends.
/** @type {Record<string, [number, number]>} */
export const ADDRESS_UV = { EQUIRECTANGULAR: [ADDRESS.REPEAT, ADDRESS.EXTEND], MIRROR_BALL: [ADDRESS.EXTEND, ADDRESS.EXTEND] };
// Interpolation as Babylon's sampling of the one texture (filtering belongs to the GPU texture, so its last user's
// interpolation applies to all of them); Cubic and Smart sample linearly, as EEVEE's Smart does when not magnifying.
// An equirectangular environment samples its top mipmap only, as Blender's, whose derivatives jump where it wraps.
/** @type {Record<string, number>} */
export const SAMPLING = { Linear: Texture.TRILINEAR_SAMPLINGMODE, Closest: Texture.NEAREST_NEAREST_MIPLINEAR, Cubic: Texture.TRILINEAR_SAMPLINGMODE, Smart: Texture.TRILINEAR_SAMPLINGMODE,
  Environment: Texture.LINEAR_LINEAR };
