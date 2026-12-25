// Blender's display transform of a scene (its view transform, look, curves and display) as lattices evaluated by
// Blender's own OpenColorIO processor (image-api.cc display_transform_apply), made again when the scene's view or
// display settings change: one log shaped, which a rendered view's display post-process samples (display-transform.js),
// and one for Babylon's color grading, which views drawing their image processing in their materials sample after its
// exposure and pow(1/2.2) encoding (its exposure scaled by 1 / range).
import { Constants, RawTexture3D } from '@babylonjs/core';
import { halfFloats } from '../blenkernel/colorband.js';
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { idStruct } from '../python/bpy_rna.js';
import { colorManagementFiles } from '../imbuf/colormanagement.js';
import { frameDue } from '../windowmanager/frame-budget.js';

// Sizes that keep the log lattice within an 8-bit step of Blender's processor and the color grading one within a few
// (tests/display-lut-wasm.test.js); the log shaper spans STOPS below the view's white.
export const LOG_SIZE = 65, GRADING_SIZE = 65, STOPS = 18;

const f = Math.fround;

// How often a CurveMapping's tables were made, which Blender tells its changes by and RNA does not give: after its flag,
// cur and preset (DNA_color_types.h changed_timestamp).
const timesMade = (mapping) => new Int32Array(blenderModule.exports.memory.buffer, mapping.as_pointer() >>> 0, 4)[3];
const curvesKey = (mapping) => [timesMade(mapping), mapping.tone, mapping.extend, mapping.use_clip, mapping.clip_min_x, mapping.clip_min_y, mapping.clip_max_x, mapping.clip_max_y,
  [...mapping.black_level], [...mapping.white_level], [...mapping.curves].map((curve) => [...curve.points].map((point) => [...point.location, point.handle_type]))];
// Every setting the scene's display transform follows (image-api.cc display_processor), as text.
function transformKey(blender) {
  const { view_settings: view, display_settings: display } = idStruct(blender.scene);
  return JSON.stringify([display.display_device, display.emulation, view.view_transform, view.look,
    view.use_white_balance && [view.white_balance_temperature, view.white_balance_tint], view.use_curve_mapping && curvesKey(view.curve_mapping)]);
}

// The scene linear value the view shows as white, as image-api.cc display_lut finds it: the first of 1, 1.25, 1.25^2...
// below 1024 that the processor takes to white, else the first one past.
function whiteRange(blender) {
  const ranges = [];
  for (let range = 1; ; range = f(range * 1.25)) { ranges.push(range); if (range >= 1024) break; }
  const white = blender.displayTransform(ranges.flatMap((range) => [range, range, range]));
  return ranges.find((range, i) => i === ranges.length - 1 || Math.min(white[i * 3], white[i * 3 + 1], white[i * 3 + 2]) >= 0.999);
}

// The display transform on a size^3 lattice (red fastest) of shaped scene linear colors up to the view's white range,
// laid out as image-api.cc display_lut lays it out, in float arithmetic as it does: with `stops` 0, a lattice value u
// stands for range * u^2.2, else for range * 2^((u - 1) * stops). A blue slice at a time, yielding between slices so a
// caller can spread it over frames; returns { rgba, range }.
export function* displayLattice(blender, size, stops) {
  const range = whiteRange(blender), plane = size * size, rgba = new Float32Array(plane * size * 4);
  const shaped = Float32Array.from({ length: size }, (_, i) => {
    const u = f(i / (size - 1));
    return stops > 0 ? f(range * f(2 ** f(f(u - 1) * stops))) : f(range * f(u ** f(2.2)));
  });
  const rgb = new Float32Array(plane * 3);
  for (let b = 0; b < size; b++) {
    for (let g = 0, k = 0; g < size; g++) {
      for (let r = 0; r < size; r++, k += 3) { rgb[k] = shaped[r]; rgb[k + 1] = shaped[g]; rgb[k + 2] = shaped[b]; }
    }
    const shown = blender.displayTransform(rgb);
    for (let i = 0, t = b * plane * 4; i < plane; i++, t += 4) {
      rgba[t] = shown[i * 3]; rgba[t + 1] = shown[i * 3 + 1]; rgba[t + 2] = shown[i * 3 + 2]; rgba[t + 3] = 1;
    }
    yield;
  }
  return { rgba, range };
}

// A lattice made at once.
export function displayLatticeNow(blender, size, stops) {
  const steps = displayLattice(blender, size, stops);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

// The log lattice as an export writes it, { size, stops, range, texels } (half floats): the last one while the settings
// are the same, as a live export asks at every edit.
let exported = null;
export function exportLattice(blender) {
  const key = transformKey(blender);
  if (exported?.key !== key) {
    const { rgba, range } = displayLatticeNow(blender, LOG_SIZE, STOPS);
    exported = { key, lattice: { size: LOG_SIZE, stops: STOPS, range, texels: halfFloats(rgba) } };
  }
  return exported.lattice;
}

function lattice(scene, rgba, size) {
  const texture = new RawTexture3D(halfFloats(rgba), size, size, size, Constants.TEXTUREFORMAT_RGBA, scene, false, false,
    Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
  texture.wrapU = texture.wrapV = texture.wrapR = Constants.TEXTURE_CLAMP_ADDRESSMODE;
  return texture;
}

// The scene's lattices of `blender` (bmesh-wasm.js BlenderMain): { log: { texture, range }, grading: { texture, range } },
// or null until Blender's color management files are fetched, which the first call starts (its config reads its LUTs
// from them). Each lattice is a few hundred thousand evaluations of the processor: the first two are made over frames
// while the view draws without them, and `making` gets the promise of them; a settings change remakes them at once.
export function createDisplayLut(scene, blender, making = () => {}) {
  let ready = null, key = '', current = null;
  const textured = ({ rgba, range }, size) => ({ texture: lattice(scene, rgba, size), range });
  const replace = (log, grading) => {
    if (current) { current.log.texture.dispose(); current.grading.texture.dispose(); }
    current = { log, grading };
  };
  const overFrames = async (size, stops) => {
    const steps = displayLattice(blender, size, stops);
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      await frameDue();
    }
  };
  // The first lattices' values, made over frames; their textures are made by the next draw that asks for them.
  let first = null;
  const start = async () => {
    await colorManagementFiles();
    key = transformKey(blender);
    first = { log: await overFrames(LOG_SIZE, STOPS), grading: await overFrames(GRADING_SIZE, 0) };
    ready = true;
  };
  return () => {
    if (!blender.scene) return null;
    if (!ready) making(ready = start());
    if (ready !== true) return null;
    if (first) { replace(textured(first.log, LOG_SIZE), textured(first.grading, GRADING_SIZE)); first = null; }
    const now = transformKey(blender);
    if (now === key) return current;
    key = now;
    replace(textured(displayLatticeNow(blender, LOG_SIZE, STOPS), LOG_SIZE), textured(displayLatticeNow(blender, GRADING_SIZE, 0), GRADING_SIZE));
    return current;
  };
}
