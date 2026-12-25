// The headless SDK (docs/controllable-exports.md, step 8): a package exported in Node, without a page, and the docs'
// script (docs/examples/headless-sdk.mjs) run on it in a process of its own, which loads nothing of Bylonder but the
// package. Set by Blender path there, the dish's place and live Solidify give Main's transform and evaluated mesh; the
// Framed Print's export writes each image's own file, byte for byte, and an image without a
// file browsers load as a PNG of Blender's pixels.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NullEngine } from '@babylonjs/core';
import { closeExample, openExample } from './open-example.js';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { writePackage } from './export-package.js';
import { blendData } from '../src/python/bpy_rna.js';
import { files as moduleFiles } from '../src/port/wasm.js';
import { babylonMatrix } from '../src/blenkernel/main-view.js';

const SCRIPT = fileURLToPath(new URL('../docs/examples/headless-sdk.mjs', import.meta.url));
const near = (a, b, tolerance) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < tolerance);

// The docs' script on a package: its controls set, the named objects read back.
function headless(written, controls, names) {
  const out = execFileSync(process.execPath, [SCRIPT, fileURLToPath(written.url), JSON.stringify(controls), ...names], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return JSON.parse(out.trim().split('\n').at(-1));
}

const EXAMPLES = {
  async 'texture-paint'({ world, sync, node }) {
    sync.view();
    const written = writePackage(await exportModule(world, { live: true })), dish = blendData().objects.get('Dish');
    const { Dish } = headless(written, { 'objects["Dish"].modifiers["Solidify"].thickness': 0.1, 'objects["Dish"].rotation_euler[2]': 1.3 }, ['Dish']);
    dish.modifiers.get('Solidify').thickness = 0.1;
    dish.rotation_euler[2] = 1.3;
    sync.view();
    const main = Array.from(babylonMatrix(sync.blender.transform(sync.objectOf(node('Dish'))).matrix_world).m);
    assert.ok(near(Dish.matrix_world, main, 1e-4), `the dish at ${Dish.matrix_world} in Node, Main ${main}`);
    const app = Array.from(node('Dish').getVerticesData('position'));
    assert.ok(near(Dish.positions, app, 1e-5), `the dish's ${Dish.positions.length / 3} vertices in Node are the app's ${app.length / 3}`);
    written.remove();
    console.log(`modifiers: the dish's turn and Solidify thickness set by path in a script give the app's ${app.length / 3} vertices`);
  },

  async 'framed-print'({ world, sync }) {
    const fixture = (name) => new Uint8Array(readFileSync(new URL(`fixtures/images/${name}`, import.meta.url)));
    // The floor's image read from a JPEG file instead, and the paper's grain from an OpenEXR one, which browsers do not
    // load.
    for (const [name, file] of [['Oak Boards', 'ramp.jpg'], ['Paper Grain', 'ramp-zip.exr']]) {
      moduleFiles.set(`/images/${file}`, fixture(file));
      const image = blendData().images.get(name);
      image.unpack({ method: 'REMOVE' });
      image.filepath = `/images/${file}`;
      image.reload();
    }
    sync.view();
    const files = await exportModule(world), written = writePackage(files);
    const images = Object.entries(files).filter(([path]) => path.startsWith('images/'));
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    const [jpg] = images.find(([, file]) => same(file, fixture('ramp.jpg'))) ?? [];
    assert.ok(jpg, 'a JPEG image ships its file');
    // Blender's reader on each written file gives the image's own pixels: the packed one's, and the EXR's straight
    // at 8 bits, which is what its PNG holds.
    const packed = blendData().images.get('Dusk Print').pixels.copy();
    const exr = blendData().images.get('Paper Grain').pixels.copy().map((v) => Math.trunc(Math.min(1, Math.max(0, v)) * 255) / 255);
    const reread = images.filter(([path]) => path !== jpg).map(([path, bytes]) => {
      moduleFiles.set(`/written/${path}`, bytes);
      return [path, blendData().images.load(`/written/${path}`).pixels.copy()];
    });
    const writtenAs = (pixels) => reread.find(([, written]) => near(written, pixels, 1e-6))?.[0];
    const [print, grain] = [writtenAs(packed), writtenAs(exr)];
    assert.ok(print, "the print's packed image is written with its pixels");
    assert.ok(grain?.endsWith('.png'), 'the EXR is written as a PNG of its straight pixels');
    assert.equal(images.length, 3, `3 image files: ${images.map(([path]) => path)}`);

    // loadBlendScene on the package's file URL: each image is a texture of its file, whose rows are top first.
    const { loadBlendScene } = await import(new URL('bylonder/blend-scene.js', written.url).href);
    const blend = await loadBlendScene(new NullEngine(), written.url);
    const texture = (path) => blend.scene.textures.find((t) => t.url?.split('?')[0].endsWith(path));
    assert.deepEqual([jpg, print, grain].map((path) => texture(path)?.invertY), [true, true, true], 'each image is a texture of its file, its rows top first');
    blend.dispose();
    written.remove();
    console.log(`images: a headless export of the Framed Print writes ${images.length} image files, packed and JPEG files as they are and an EXR as a PNG of Blender's pixels`);
  },
};

for (const [id, check] of Object.entries(EXAMPLES)) {
  const opened = openExample(id);
  await check(opened);
  closeExample(opened);
}
console.log('Headless SDK: scripts set controls by Blender path and read Main\'s transforms and meshes; headless exports write image files');
process.exit(0);
