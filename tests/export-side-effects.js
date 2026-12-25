// Every example's exported package loads on its own, as a page loads it: a process that imports only the package's
// scene.js (its ES modules as shipped, @babylonjs/core resolvable) and Babylon's NullEngine. A Babylon module the
// package uses without importing it (a "needs to be imported" side effect: the collision coordinator, ColorCurves'
// parser) throws there, as on a page. A few are loaded bundled too (BUNDLED). The examples are checked in batches
// (export-side-effects-<n>-wasm.test.js), each a test of its own that opens and exports its examples in turn.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { CURVES_GLSL_FILE } from '../src/io_scene_babylon/curves-export.js';
import { bundledFiles, writePackage } from './export-package.js';
import { closeExample, exampleBlend, openCodeExample, openExample } from './open-example.js';
import { tempDir } from './temp-dir.js';

const SIDE_EFFECT = /needs to be imported/;
// A page of the package: loaded, settled and drawn a few frames; `NullEngine` from the package itself when bundled.
const page = (url, bundled) => `${bundled ? '' : "import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';\n"}
const { load${bundled ? ', NullEngine' : ''} } = await import(${JSON.stringify(url)});
const blend = await load(new NullEngine());
await blend.settled?.();
for (let i = 0; i < 3; i++) blend.scene.render();
console.log('LOADED');
process.exit(0);`;
const run = (source) => new Promise((resolve) => { execFile(process.execPath, ['--input-type=module', '-e', source], (_, stdout, stderr) => resolve(`${stdout}\n${stderr}`)); });
/** Why a page did not load, null when it did. @param {string} output */
const problem = (output) => output.split('\n').find((line) => SIDE_EFFECT.test(line)) ?? (/^LOADED$/m.test(output) ? null : output.split('\n').filter((l) => /Error/.test(l)).slice(0, 2).join(' | ') || 'did not load');

async function loadShipped(files) {
  const written = writePackage(files), why = problem(await run(page(written.url, false)));
  written.remove();
  return why;
}
async function loadBundled(files) {
  const bundle = await bundledFiles({ ...files, 'scene.js': `${files['scene.js']}\nexport { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';\n` });
  // Blender's curves GLSL imports its blocks, Blender's code too, beside it: in a chunk they would be under its licences.
  if (bundle[CURVES_GLSL_FILE] && !(/from\s*["']\.\/curves\.js["']/.test(bundle[CURVES_GLSL_FILE]) && bundle['bylonder-curves/curves.js'])) return `${CURVES_GLSL_FILE} does not import Blender's blocks beside it`;
  const dir = tempDir('bylonder-bundle-');
  for (const [path, data] of Object.entries(bundle)) { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), data); }
  const why = problem(await run(page(pathToFileURL(join(dir, 'scene.js')).href, true)));
  rmSync(dir, { recursive: true, force: true });
  return why;
}

// Examples whose scene loads files from the network as Node runs it (as examples.test.js skips them).
const SKIPPED = { text: 'loads its font from Google Fonts', materials: 'loads its environment from assets.babylonjs.com',
  ...(!existsSync(new URL('../examples/character-controller/character-controller.blend', import.meta.url)) && { 'character-controller': 'its .blend is built by its script from downloads' }) };
// Cut down where their length costs seconds and their packages import the same.
const SIZES = { compositor: { frames: 3, percent: 10 }, 'hair-dynamics': { frames: 30 }, meditation: { frames: 30 }, 'still-life': { frames: 30 } };
// Between them, every module of Babylon's, every folder of Blender's code and every chunk of the runtime's an example's
// scene.js imports.
const BUNDLED = ['coast', 'compositor', 'geometry-nodes', 'grease-pencil', 'hair-dynamics', 'rigged-character', 'solar'];
export const BATCHES = 2;
/** The examples of batch `index` (of BATCHES) whose packages do not load alone, with why. */
export async function failingExamples(index) {
  const examples = readdirSync(new URL('../examples/', import.meta.url)).filter((name) => !name.includes('.') && !SKIPPED[name]).sort()
    .filter((_, i) => i % BATCHES === index);
  const failures = [];
  const check = async (what, loading) => { const why = await loading; if (why) failures.push(`${what}: ${why}`); };
  // A package loads while the next example exports.
  let loading = Promise.resolve();
  for (const example of examples) {
    const opened = exampleBlend(example) ? openExample(example, SIZES[example]) : await openCodeExample(example, SIZES[example]), bundle = BUNDLED.includes(example);
    opened.sync.view();
    // scene.bin as it is: compressing it says nothing of what the package imports.
    const files = await exportModule(opened.world, { bundle, hostCompression: true });
    closeExample(opened);
    await loading;
    loading = check(`${example} as shipped`, loadShipped(files)).then(() => bundle && check(`${example} bundled`, loadBundled(files)));
  }
  await loading;
  return { examples, failures };
}
