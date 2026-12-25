// Shares a process
// EEVEE's Shadow Backface Culling on Babylon's shadow maps: a material with it on culls back faces while a map draws,
// and is as it was after; others and materials culling anyway are left alone.
import assert from 'node:assert/strict';
import { Observable } from '@babylonjs/core';
import { shadowBackfaceCulling } from '../src/overrides/babylon/shadow-backface-culling.js';
import { cullsShadowBackfaces } from '../src/io_scene_babylon/runtime/shadow-maps.js';

const card = { _backFaceCulling: false, culls: true }, floor = { _backFaceCulling: false };
const solid = { _backFaceCulling: true, culls: true };
const map = { onBeforeRenderObservable: new Observable(), onAfterRenderObservable: new Observable(), getScene: () => ({ materials: [card, floor, solid] }) };
shadowBackfaceCulling({ getShadowMap: () => map }, (material) => !!material.culls);
const culling = () => [card, floor, solid].map((material) => material._backFaceCulling);
map.onBeforeRenderObservable.notifyObservers(0);
assert.deepEqual(culling(), [true, false, true], 'while the map draws: back faces culled where the setting is on');
map.onAfterRenderObservable.notifyObservers(0);
assert.deepEqual(culling(), [false, false, true], 'after: each material as it was');
assert.equal(cullsShadowBackfaces(null), false, "a caster without a material casts both sides, as Blender's default");
console.log('Shadow backface culling: on while a shadow map draws, for the materials with it on');
