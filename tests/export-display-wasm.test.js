// An exported page displays as the app's rendered view through its .blend's view transform (Lava's AgX, kept through
// Node's view as a project keeps it): its materials and the world's clear color draw in scene linear and the camera's
// last post process displays them through Blender's transform, not left linear by Bylonder's own pipeline turning the
// scene's image processing off; a camera the page makes active takes it and the scene's other passes; the page is
// antialiased by the editor's film (its Viewport Samples, jittered), not by multisampling. Without a World (Lava has
// none) the background is black in the app and the page, as in Blender, not Babylon's navy.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FreeCamera, InternalTexture, InternalTextureSource, NullEngine, PassPostProcess, Vector3 } from '@babylonjs/core';
import { openExample } from './open-example.js';
import { writePackage } from './export-package.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { idStruct } from '../src/python/bpy_rna.js';
import { halfFloats } from '../src/blenkernel/colorband.js';
import { displayLatticeNow, exportLattice, LOG_SIZE, STOPS } from '../src/render/display-lut.js';
import { until } from './until.js';

const { world, sync, scene: app } = openExample('lava');
sync.view();
assert.equal(world.worlds.active(), null, 'no world is linked');
world.worlds.setViewportActive(true, true);
assert.deepEqual(app.clearColor.asArray().slice(0, 3), [0, 0, 0], 'the rendered background is black');
world.worlds.setViewportActive(false, false);
assert.equal(idStruct(sync.blender.scene).view_settings.view_transform, 'AgX', "the .blend's view transform stays Main's");
const files = await exportModule(world);
assert.ok(JSON.parse(/const DISPLAY = (.*);/.exec(files['scene.js'])[1]).lattice, 'the page displays through AgX, not Standard');
assert.ok(files['scene.js'].includes('filmEffect(scene, () => Math.max(1, eevee?.taa_samples'), "the page antialiases with the film, by the scene's samples");
assert.deepEqual(JSON.parse(/const SCENE = (.*);/.exec(files['scene.js'])[1]).clearColor.slice(0, 3), [0, 0, 0], "and so is the page's");
// The transform's lattice, an export's and a rendered view's, is made once while Color Management's settings are the
// same, and again for each change of one, a middle point of its curves too.
const { view_settings: view } = idStruct(sync.blender.scene), curves = view.curve_mapping, uploaded = [];
app.getEngine().createRawTexture3D = (texels) => { uploaded.push(texels); return Object.assign(new InternalTexture(app.getEngine(), InternalTextureSource.Raw3D), { isReady: true }); };
sync.displayLut();
await until(() => sync.displayLut());
const made = exportLattice(sync.blender), same = (a, b) => a.every((texel, i) => texel === b[i]);
assert.ok(exportLattice(sync.blender) === made, 'the same settings, the same lattice');
const CHANGES = {
  'the look': () => { view.look = 'AgX - Punchy'; },
  'the white balance': () => { view.use_white_balance = true; view.white_balance_temperature = 4000; },
  'curves of seven points': () => { view.use_curve_mapping = true; for (const x of [0.2, 0.35, 0.5, 0.65, 0.8]) curves.curves[3].points.new(x, x ** 1.2); curves.update(); },
  'their middle point': () => { curves.curves[3].points[3].location = [0.5, 0.6]; curves.update(); },
};
for (const [what, change] of Object.entries(CHANGES)) {
  const before = exportLattice(sync.blender).texels;
  change();
  const texels = halfFloats(displayLatticeNow(sync.blender, LOG_SIZE, STOPS).rgba);
  assert.ok(!same(texels, before), `${what} changes the transform`);
  assert.ok(same(exportLattice(sync.blender).texels, texels), `the export follows ${what}`);
  sync.displayLut();
  assert.ok(same(uploaded.at(-2), texels), `a rendered view follows ${what}`);
}
Object.assign(view, { look: 'None', use_white_balance: false, use_curve_mapping: false });
assert.ok(same(exportLattice(sync.blender).texels, made.texels), 'and the first again');
const written = writePackage(files);
const blend = await (await import(written.url)).load(new NullEngine());
const { scene } = blend, posts = scene.activeCamera._postProcesses.filter(Boolean);
assert.equal(posts.at(-1)?.name, 'Display Transform', 'the camera ends in the display transform');
assert.ok(scene.imageProcessingConfiguration.applyByPostProcess, 'materials draw in scene linear');
// What the page draws over its camera belongs to the scene (bylonder/camera-effects.js): a pass added to it and the
// display transform move, in order, to a camera the page makes active (a game's own); the file's camera keeps neither.
const { cameraEffects, postProcessEffect } = await import(pathToFileURL(join(written.dir, 'bylonder/camera-effects.js')).href);
const fileCamera = scene.activeCamera, display = posts.at(-1);
const pass = cameraEffects(scene).add(postProcessEffect(new PassPostProcess('Pass', 1, null, undefined, scene.getEngine()), display)).post;
assert.deepEqual(fileCamera._postProcesses.filter(Boolean).map((p) => p.name).slice(-2), ['Pass', 'Display Transform'], 'a pass goes before the display');
scene.activeCamera = new FreeCamera('game', new Vector3(0, 1, -5), scene);
// As a WebGL 2 device multisamples: the film's samples antialias instead.
scene.getEngine().getCaps().maxMSAASamples = 4;
scene.render();
assert.deepEqual(scene.activeCamera._postProcesses.filter(Boolean), [pass, display], "a camera made active takes the scene's passes, in order");
assert.ok(!fileCamera._postProcesses.some((p) => p === pass || p === display), "the file's camera keeps none");
assert.equal(pass.samples, 1, 'the scene draws into the first post process unmultisampled: the film antialiases it');
blend.dispose();
written.remove();
console.log("Export display: the .blend's view transform (AgX) displays the page in a post process, as the app does, antialiased by the film");
process.exit(0);
