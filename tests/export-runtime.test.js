// The page runtime (src/io_scene_babylon/runtime/), which JavaScript packages carry: MIT OR Apache-2.0 but for Zod's
// bundled copy (MIT), so it holds no code derived from Blender and imports only Babylon and its own files; its JSDoc types check, its committed .d.ts
// files are what tsc writes from them, and a package's scene.d.ts makes `set` and `get` take only the scene's paths and
// their value types.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { controlTypes } from '../src/io_scene_babylon/controls-export.js';
import { schemaFile, zodFiles } from '../scripts/ir-runtime.mjs';
import { BLOCK_FILES, CHARACTER_FILES, EVALUATOR_FILES, GAME_FILES, importedOverrides, MATERIAL_FILES, PANEL_FILES, RUNTIME_FILES, SHADING_FILES } from '../src/io_scene_babylon/runtime-files.js';

const runtime = fileURLToPath(new URL('../src/io_scene_babylon/runtime/', import.meta.url));
// `what`: what fails with tsc's errors.
const tsc = (args, what) => {
  try { execFileSync(process.execPath, [fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url)), ...args], { encoding: 'utf8' }); }
  catch (error) { assert.fail(`${what}: ${error.stdout}`); }
};

// zod.js is Zod's (MIT), bundled from the installed package, and ir.schema.json is made from ir.js: both as
// scripts/ir-runtime.mjs writes them.
const made = { ...(await zodFiles()), 'ir.schema.json': await schemaFile() };
for (const [name, text] of Object.entries(made)) assert.equal(readFileSync(join(runtime, name), 'utf8'), text, `${name} is out of date: run node scripts/ir-runtime.mjs`);
const sources = readdirSync(runtime).filter((name) => name.endsWith('.js') && name !== 'zod.js');
for (const name of sources) {
  const text = readFileSync(join(runtime, name), 'utf8');
  assert.doesNotMatch(text, /blender-port|port-override/i, `${name} holds no code derived from Blender`);
  assert.match(text, /SPDX-License-Identifier: MIT OR Apache-2\.0/, `${name} carries its license`);
  for (const [, specifier] of text.matchAll(/(?:import|from)\s*\(?\s*'([^']+)'/g)) {
    // dev-tools.js: the whole of Babylon, for the editors' global BABYLON, loaded when one is opened.
    assert.ok(specifier === '@babylonjs/core' || (name === 'dev-tools.js' && specifier === '@babylonjs/core/index.js') || specifier === 'node:fs/promises' || specifier.startsWith('./') || specifier.startsWith('../../overrides/'), `${name} imports ${specifier}`);
  }
}
// The clean-room driver units (drivers/): MIT OR Apache-2.0, written from Blender's observed behavior only
// (docs/units/clean-room/), and importing only each other.
for (const name of readdirSync(join(runtime, 'drivers')).filter((n) => n.endsWith('.js'))) {
  const text = readFileSync(join(runtime, 'drivers', name), 'utf8');
  assert.doesNotMatch(text, /blender-port|port-override/i, `drivers/${name} holds no code derived from Blender`);
  assert.match(text, /SPDX-License-Identifier: MIT OR Apache-2.0/, `drivers/${name} carries its license`);
  for (const [, specifier] of text.matchAll(/(?:import|from)\s*\(?\s*'([^']+)'/g)) assert.ok(specifier.startsWith('./'), `drivers/${name} imports ${specifier}`);
}
// Bylonder's Geometry Nodes evaluator (geometry-nodes/): MIT OR Apache-2.0, importing only the runtime's files; Blender's
// kernels it calls are a module of their own.
for (const name of readdirSync(join(runtime, 'geometry-nodes')).filter((n) => n.endsWith('.js'))) {
  const text = readFileSync(join(runtime, 'geometry-nodes', name), 'utf8');
  assert.doesNotMatch(text, /blender-port|port-override/i, `geometry-nodes/${name} holds no code derived from Blender`);
  assert.match(text, /SPDX-License-Identifier: MIT OR Apache-2.0/, `geometry-nodes/${name} carries its license`);
  for (const [, specifier] of text.matchAll(/(?:import|from)\s*\(?\s*'([^']+)'/g)) assert.ok(/^\.\.?\//.test(specifier), `geometry-nodes/${name} imports ${specifier}`);
}
// Every file ships: the runtime with each package, the blocks library, extensions and material builder when its scene.js imports them
// (their .d.ts files are checked below).
const blocks = Object.values(BLOCK_FILES).flatMap((name) => [name, name.replace(/\.js$/, '.d.ts')]);
const files = readdirSync(runtime, { recursive: true }).map((name) => String(name).split(sep).join('/')).filter((name) => name !== 'tsconfig.json' && !statSync(join(runtime, name)).isDirectory());
assert.deepEqual(files.sort(), [...new Set([...RUNTIME_FILES, ...blocks, ...MATERIAL_FILES, ...PANEL_FILES, ...SHADING_FILES, ...CHARACTER_FILES, ...GAME_FILES, ...Object.values(EVALUATOR_FILES).flatMap((e) => e.runtime)])].sort(), 'every file of runtime/ ships');

// The overrides packages carry (src/overrides/), those scene.js (js-export.js) and the runtime import: licensed as the
// runtime, importing only Babylon, each with its declarations.
const importers = [fileURLToPath(new URL('../src/io_scene_babylon/js-export.js', import.meta.url)), ...files.filter((name) => name.endsWith('.js')).map((name) => join(runtime, name))];
const shipped = importedOverrides(importers.map((path) => readFileSync(path, 'utf8')).join('\n'));
for (const name of shipped.filter((n) => n.endsWith('.d.ts'))) assert.ok(statSync(new URL(`../src/overrides/${name}`, import.meta.url), { throwIfNoEntry: false }), `overrides/${name} declares it`);
for (const name of shipped.filter((n) => n.endsWith('.js'))) {
  const text = readFileSync(new URL(`../src/overrides/${name}`, import.meta.url), 'utf8');
  assert.match(text, /SPDX-License-Identifier: MIT OR Apache-2.0/, `overrides/${name} carries its license`);
  for (const [, specifier] of text.matchAll(/(?:import|from)\s*\(?\s*'([^']+)'/g)) assert.equal(specifier, '@babylonjs/core', `overrides/${name} imports ${specifier}`);
}

// Types: the JSDoc checks, and the declarations are current (UPDATE=1 writes them, before the check that reads them).
const out = mkdtempSync(join(tmpdir(), 'bylonder-runtime-types-')), emit = ['-p', join(runtime, 'tsconfig.json'), '--outDir', out];
// The native rig runtime (native/, vendored by scripts/native-rig.mjs) ships without declarations of its own.
const declared = () => readdirSync(out, { recursive: true }).map(String).filter((n) => n.endsWith('.d.ts') && n.split(sep)[0] !== 'native');
if (process.env.UPDATE) {
  try { tsc(emit); } catch { /* a declaration still missing */ }
  for (const name of declared()) copyFileSync(join(out, name), join(runtime, name));
}
tsc(emit, "the runtime's types");
for (const name of declared()) {
  assert.equal(readFileSync(join(out, name), 'utf8'), readFileSync(join(runtime, name), 'utf8'), `${name} is out of date: run UPDATE=1 node tests/export-runtime.test.js`);
}
rmSync(out, { recursive: true });

// A package's scene.d.ts: paths complete, wrong paths and value types do not compile.
const pkg = mkdtempSync(join(tmpdir(), 'bylonder-scene-types-'));
writeFileSync(join(pkg, 'scene.d.ts'), controlTypes([
  { path: 'objects["Cube"].location[0]', type: 'FLOAT', default: 0 },
  { path: 'objects["Cube"].hide_render', type: 'BOOLEAN', default: false },
]));
mkdirSync(join(pkg, 'bylonder'));
copyFileSync(join(runtime, 'blend-scene.d.ts'), join(pkg, 'bylonder/blend-scene.d.ts'));
writeFileSync(join(pkg, 'package.json'), JSON.stringify({ type: 'module' }));
writeFileSync(join(pkg, 'use.ts'), `import { load } from './scene.js';
export async function use(engine: import('@babylonjs/core').AbstractEngine) {
  const blend = await load(engine);
  blend.set('objects["Cube"].location[0]', 2);
  const hidden: boolean = blend.get('objects["Cube"].hide_render');
  // @ts-expect-error a path the scene lacks
  blend.set('objects["Sphere"].location[0]', 2);
  // @ts-expect-error a value of the wrong type
  blend.set('objects["Cube"].hide_render', 1);
  return hidden;
}
`);
writeFileSync(join(pkg, 'tsconfig.json'), JSON.stringify({
  compilerOptions: { strict: true, noEmit: true, module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', lib: ['ES2022', 'DOM'], skipLibCheck: true, types: [],
    baseUrl: '.', paths: { '@babylonjs/core': [fileURLToPath(new URL('../node_modules/@babylonjs/core/index.d.ts', import.meta.url))] } },
  files: ['use.ts'],
}));
tsc(['-p', join(pkg, 'tsconfig.json')], 'scene.d.ts');
rmSync(pkg, { recursive: true });
console.log('Export runtime: MIT OR Apache-2.0 with nothing derived from Blender, typed by its JSDoc, and scene.d.ts types each scene\'s controls');
