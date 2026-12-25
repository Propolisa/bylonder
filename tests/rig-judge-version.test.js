// The rig judgement's version (pose-export.js JUDGE_VERSION) names its code: the verdicts kept by content
// (rig-verdicts.js) are taken while it stays, so a change of the judge, or of the runtime deform it compares with
// Blender's, must bump it. This fails when those files change, comments aside, while the version stays: bump it and
// record the hash.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

// The version and the hash of the judge's files at it.
const RECORDED = { version: 4, hash: '04c5de4de5f7e2d9' };
const src = new URL('../src/', import.meta.url), read = (file) => readFileSync(new URL(file, src), 'utf8').replaceAll('\r\n', '\n');
const JUDGE_VERSION = Number(/export const JUDGE_VERSION = (\d+)/.exec(read('io_scene_babylon/pose-export.js'))[1]);
const tree = (dir) => readdirSync(new URL(dir, src), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => `${dir}${f.replaceAll('\\', '/')}`);
const FILES = ['io_scene_babylon/pose-export.js', 'io_scene_babylon/rig-description.js', 'io_scene_babylon/runtime/native-solve.js',
  'io_scene_babylon/runtime/dual-quaternion-skinning.js', 'runtimes/armature.js', ...tree('io_scene_babylon/runtime/native/')].sort();
const hash = createHash('sha256');
for (const file of FILES) hash.update(`${file}\n`).update(read(file).replace(/^ *\/\/.*\n/gm, ''));
const now = hash.digest('hex').slice(0, 16);
assert.deepEqual({ version: JUDGE_VERSION, hash: now }, RECORDED, `the judge's files changed: with JUDGE_VERSION in pose-export.js at ${RECORDED.version + 1}, record { version: ${RECORDED.version + 1}, hash: '${now}' } here`);
console.log(`Rig judge version ${JUDGE_VERSION}: its ${FILES.length} files as recorded`);
