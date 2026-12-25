// Shares a process
// EEVEE's Transparency Overlap (draw/transparency-overlap.js): a Blended surface with it off draws its depth first, so
// only its nearest layer shows; on, or a Dithered surface, draws as it is.
import assert from 'node:assert/strict';
import { NullEngine, PBRMaterial, Scene } from '@babylonjs/core';
import { setShaderHost, shaderHost } from '../src/io_scene_babylon/runtime/shader-host.js';
import { transparencyOverlapChanged } from '../src/draw/transparency-overlap.js';

const material = new PBRMaterial('Glassy', new Scene(new NullEngine()));
const { setting } = shaderHost;
const drawn = (settings) => {
  setShaderHost({ setting: (owner, path) => (owner === material ? settings[path] : setting(owner, path)) });
  transparencyOverlapChanged(material);
  return material.needDepthPrePass;
};
assert.equal(drawn({ surface_render_method: 'BLENDED', use_transparency_overlap: false }), true, 'Blended, overlap off: depth first');
assert.equal(drawn({ surface_render_method: 'BLENDED', use_transparency_overlap: true }), false, 'Blended, overlap on: every layer');
assert.equal(drawn({ surface_render_method: 'DITHERED', use_transparency_overlap: false }), false, 'Dithered: depth tested anyway');
assert.equal(drawn({}), false, 'a host that knows nothing of it: as Blender\'s default');
console.log('Transparency Overlap: a Blended surface draws its depth first with it off');
