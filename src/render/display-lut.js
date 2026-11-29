// Blender's display transform of a scene (its view transform, look, curves and display) as lattices the module
// evaluates with Blender's own OpenColorIO processor (image-api.cc display_lut), made again when the scene's view or
// display settings change: one log shaped, which a rendered view's display post-process samples (display-transform.js),
// and one for Babylon's color grading, which views drawing their image processing in their materials sample after its
// exposure and pow(1/2.2) encoding (its exposure scaled by 1 / range).
import { Constants, RawTexture3D } from '@babylonjs/core';
import { halfFloats } from '../blenkernel/colorband.js';
import { dnaGet, dnaProperty } from '../makesrna/dna-struct.js';
import { colorManagementFiles } from '../imbuf/colormanagement.js';
import { nextFrame } from '../windowmanager/frame-budget.js';

// Sizes that keep the log lattice within an 8-bit step of Blender's processor and the color grading one within a few
// (tests/display-lut-wasm.test.js); the log shaper spans STOPS below the view's white.
export const LOG_SIZE = 65, GRADING_SIZE = 65, STOPS = 18;
const VIEW = ['view_transform', 'look'], DISPLAY = ['display_device'];

function lattice(scene, rgba, size) {
  const texture = new RawTexture3D(halfFloats(rgba), size, size, size, Constants.TEXTUREFORMAT_RGBA, scene, false, false,
    Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
  texture.wrapU = texture.wrapV = texture.wrapR = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  return texture;
}

// The scene's lattices of `blender` (bmesh-wasm.js BlenderMain): { log: { texture, range }, grading: { texture, range } },
// or null until Blender's color management files are fetched, which the first call starts (its config reads its LUTs
// from them). Each lattice is a few hundred thousand evaluations of the processor: the first two are made a frame apart
// while the view draws without them, and `made()` is called once they are ready; a settings change remakes them at once.
export function createDisplayLut(scene, blender, made = () => {}) {
  let ready = null, key = '', current = null;
  const settingsKey = () => {
    const view = blender.scene + dnaProperty('Scene', 'view_settings').offset, display = blender.scene + dnaProperty('Scene', 'display_settings').offset;
    return [...VIEW.map((name) => dnaGet('ColorManagedViewSettings', view, name)), ...DISPLAY.map((name) => dnaGet('ColorManagedDisplaySettings', display, name))].join('|');
  };
  const make = (size, stops) => {
    const lut = blender.displayLut(size, stops);
    return lut && { texture: lattice(scene, lut.rgba, size), range: lut.range };
  };
  const replace = (log, grading) => {
    if (current) { current.log.texture.dispose(); current.grading.texture.dispose(); }
    current = log && grading ? { log, grading } : null;
  };
  const first = async () => {
    await colorManagementFiles();
    key = settingsKey();
    const log = make(LOG_SIZE, STOPS);
    await nextFrame();
    replace(log, log && make(GRADING_SIZE, 0));
    ready = true;
    made();
  };
  return () => {
    if (!blender.scene) return null;
    ready ??= first();
    if (ready !== true) return null;
    const now = settingsKey();
    if (now === key) return current;
    key = now;
    const log = make(LOG_SIZE, STOPS);
    replace(log, log && make(GRADING_SIZE, 0));
    return current;
  };
}
