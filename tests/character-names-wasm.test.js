// A package's types name each armature's character (runtime/character/names.d.ts, augmented by scene.d.ts): its
// actions, markers, bone collections, roles and keyed properties as string-literal unions, so a page type-checks
// `hero.action('RigAction')` and fails on a name the armature lacks, on the line that uses it. A scene without an
// armature ships no character system (export-materials-wasm.test.js).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { exportModule } from '../src/io_scene_babylon/js-export.js';
import { openExample } from './open-example.js';
import { writePackage } from './export-package.js';

const { world } = openExample('rigged-character');
const files = await exportModule(world, { animations: 'BOTH' });
const types = String(files['scene.d.ts']);
assert.match(types, /'Rig': \{ actions: 'RigAction'/, 'the armature Rig is named with its actions');
const written = writePackage(files);
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
writeFileSync(join(written.dir, 'page.ts'), `import { load, Character } from './scene.js';
const blend = await load({} as any);
const hero = new Character(blend, 'Rig');
hero.action('RigAction');
// @ts-expect-error an action the armature lacks
hero.action('Walk');
export {};
`);
try {
  execFileSync(process.execPath, [tsc, '--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--skipLibCheck', '--allowJs', 'false', join(written.dir, 'page.ts')], { encoding: 'utf8', cwd: written.dir });
} catch (error) {
  assert.fail(`an action the armature has type-checks, one it lacks fails: ${error.stdout}`);
}
written.remove();
console.log('Character names: a package types the actions of each armature, and a missing one fails the build where it is used');
process.exit(0);
