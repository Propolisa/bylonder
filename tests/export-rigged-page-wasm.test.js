// One export of Rigged Character (PBR materials under an area light, a skinned body with shape keys) and its page:
// - the export, made in Node (the docs demos, the parity matrix), carries its lights' shadow generators, as the app's
//   rendered view draws them;
// - load() draws its first frame within the engine's frame: WebGPU submits a frame's commands at its end, and a frame
//   drawn outside one went with a later frame to an expired canvas texture, leaving every page black on WebGPU;
// - a morphed mesh compiles its material once: every morph target counts as an influencer, at zero too (Babylon's
//   optimizeInfluencers off), so a shape key set to 0 and back makes no mesh wait for a new compile of seconds;
// - on WebGPU every PBR material marks Babylon's area light function for inlining (overrides/webgpu/samplers.js, which
//   the page imports), as WebGPU's GLSL takes no sampler as a function's argument, and the page stayed black; loaded in
//   a process that imports none of the app's overrides;
// - served by a bundler's dev server (Vite, as the docs demos are), scene.js still names its own folder: Vite rewrote
//   new URL('./', import.meta.url) to the folder without its trailing slash, and scene.bin resolved one folder up.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { InternalTexture, InternalTextureSource, NullEngine } from '@babylonjs/core';
import { createServer } from 'vite';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { openExample } from './open-example.js';
import { sceneTable, writePackage } from './export-package.js';

const { world, sync } = openExample('rigged-character');
sync.view();
const files = await exportModule(world), written = writePackage(files);

const key = sceneTable(files, 'LIGHTS').find((l) => l.name === 'Key'), generator = sceneTable(files, 'SHADOW_GENERATORS').find((g) => g.lightId === key.id);
assert.ok(generator?.renderList.length > 0, 'the Key light, which casts shadows, has a shadow generator with the casters');
assert.ok(sceneTable(files, 'NODES').some((node) => node.set?.receiveShadows), 'and meshes that receive its shadow');

// What the page asks of its engine as it loads, in order, on an engine with a canvas, as a page's.
const drawn = [];
class PageEngine extends NullEngine {
  getRenderingCanvas() { return new EventTarget(); }
  createRawTexture3D() { return Object.assign(new InternalTexture(this, InternalTextureSource.Raw3D), { isReady: true }); }
  beginFrame() { drawn.push('begin'); super.beginFrame(); }
  endFrame() { drawn.push('end'); super.endFrame(); }
  drawElementsType(...args) { drawn.push('draw'); super.drawElementsType(...args); }
}
const blend = await (await import(written.url)).load(new PageEngine());
const first = drawn.indexOf('draw');
assert.ok(first >= 0, 'load() draws a frame');
assert.ok(drawn.lastIndexOf('begin', first) > drawn.lastIndexOf('end', first) && drawn.indexOf('end', first) > 0, `within the engine's frame: ${drawn.slice(0, 8)}`);

await blend.settled();
blend.playhead.pause();
const manager = blend.scene.getMeshByName('Body').morphTargetManager, keys = blend.controls().filter((c) => /^shape_keys\[.*\]\.key_blocks\[.*\]\.value$/.test(c.path));
assert.ok(manager?.numTargets > 1 && keys.length, 'the body has shape keys');
for (let step = 0; step < 6; step++) {
  keys.forEach((key, i) => blend.set(key.path, (step + i) % 3 === 0 ? 0 : 0.5));
  blend.scene.render();
  assert.equal(manager.numInfluencers, manager.numTargets, `step ${step}: every target counts, ${manager.numInfluencers} of ${manager.numTargets}`);
}
blend.dispose();

const webgpu = `import { WebGPUShaderEngine } from ${JSON.stringify(new URL('webgpu-shaders.js', import.meta.url).href)};
const engine = Object.assign(new WebGPUShaderEngine({}), { _compileRawShaderToSpirV: (s) => s, _createPipelineStageDescriptor: () => ({}) });
const { scene } = await (await import(${JSON.stringify(written.url)})).load(engine);
console.log(JSON.stringify(scene.materials.filter((m) => m.getClassName() === 'PBRMaterial').map((m) => !!m.pluginManager?.getPlugin('BlenderAreaLightInline'))));
process.exit(0);`;
const inlined = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', webgpu], { encoding: 'utf8' }).trim().split('\n').at(-1));
assert.ok(inlined.length && inlined.every(Boolean), 'every PBR material marks the area light function for inlining on WebGPU');

const server = await createServer({ root: written.dir, configFile: false, logLevel: 'silent', server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true } });
const { code } = await server.transformRequest('/scene.js');
await server.close();
written.remove();
const line = code.split('\n').find((l) => /\bconst ROOT\b/.test(l));
assert.ok(line, 'scene.js names its folder');
const root = new Function('meta', `${line.replace(/import\.meta/g, 'meta')} return ROOT;`)({ url: 'http://localhost/demo/world/scene.js' });
assert.equal(root, 'http://localhost/demo/world/', 'as its own folder, with its trailing slash, after Vite transforms it');
console.log("Export rigged page: shadows exported in Node, the first frame within the engine's, one compile of a morphed mesh, the area light inlined on WebGPU, its folder found under Vite");
process.exit(0);
