// The live package (the Package View's and play mode's, package-preview.js) is what File > Export > JavaScript ships:
// after each of a sequence of edits, undo and redo, its tables equal a whole export's, made by the same code. Each
// change reaches the open page as a patch once idle, with no reload, of what changed alone: a moved light patches its
// own entries (its node, its ID's data and its location's control). A Static area holds its page through an edit.
import assert from 'node:assert/strict';
import { NullEngine } from '@babylonjs/core';
import { blendData } from '../src/python/bpy_rna.js';
import { exportPackage } from '../src/io_scene_babylon/js-export.js';
import { packageState } from '../src/io_scene_babylon/scene-patch.js';
import { createPackagePreview } from '../src/editors/space_export/package-preview.js';
import { writePackage } from './export-package.js';
import { openExample } from './open-example.js';

const { world, sync } = openExample('rigged-character');
world.mainSync = sync;
sync.view();
let page = null, written = null, live = true, set = [];
const statuses = [], patches = [];
const preview = createPackagePreview({
  world, live: () => live, set: (changes) => set.push(...changes), idle: (run) => run(), report: (status) => statuses.push(status),
  publish: async ({ files }) => { written = writePackage(files); return written.url; },
  post: (patch) => { patches.push(patch); page = page.then((blend) => blend.patch(patch)); },
});
const url = await preview.reload();
page = (await import(url)).load(new NullEngine());
const blend = await page, first = preview.state.version;
const keyLight = async () => { assert.equal(await page, blend, 'the change reaches the page as a patch, not a reload'); return +blend.scene.getTransformNodeByName('Key rig').position.x.toFixed(5); };
const at = await keyLight();
const update = async () => { preview.changed(); await preview.settled(); };
const step = async (what, edit) => {
  const { version } = preview.state;
  edit();
  sync.view();
  await update();
  assert.notEqual(preview.state.version, version, `${what} changes the package`);
  assert.equal(preview.state.version, packageState(await exportPackage(world)).version, `${what}: the live package is a whole export's`);
};

sync.undoInit();
const steps = [sync.undoPush('Start')];
const objects = blendData().objects;
const edit = (name, change) => () => { change(); steps.push(sync.undoPush(name)); };
await step('a moved light', edit('Move', () => { objects.get('Key').location[0] += 0.5; }));
assert.equal(await keyLight(), +(at + 0.5).toFixed(5), 'the page shows the light moved');
assert.match(statuses.at(-1), /^Edited live, not re-verified: .*nodes/, 'the status says what the patch changed, and that it is not verified again');
const [moved] = patches;
assert.deepEqual(Object.entries(moved.tables).flatMap(([table, entries]) => Object.keys(entries).map((key) => `${table} ${key}`)).sort(),
  ['ids OB:Key', 'nodes OB:Key/rig', 'properties objects["Key"].location[0]'], 'only the moved light and its rig are patched');
assert.deepEqual(Object.keys(moved.buffers ?? {}), [], 'with no new buffers');
await step("a light's energy", edit('Energy', () => { objects.get('Key').data.energy *= 2; }));
// The right arm's: a driver sets the left's.
const ik = [...objects.get('Rig').pose.bones.get('forearm.R').constraints].find((c) => c.type === 'IK');
await step("a constraint's influence", edit('Influence', () => { ik.influence = 0.25; }));
await step('undo', () => sync.undoLoad(steps[2]));
await step('redo', () => sync.undoLoad(steps[3]));
await step('undo to the start', () => sync.undoLoad(steps[0]));
assert.equal(preview.state.version, first, 'which is the first version');
assert.equal(await keyLight(), at, 'the page shows the light where it was');
const posted = patches.length;
await update();
assert.equal(statuses.at(-1), 'Up to date', 'an export that changes nothing');
assert.equal(patches.length, posted, 'sends nothing');
live = false;
set = [];
blendData().objects.get('Key').location[0] += 0.5;
sync.undoPush('Move held');
assert.deepEqual(set, [], 'an edit sets nothing on the page of an area that is not live');
blend.dispose();
written.remove();
console.log('Live package: after each edit, undo and redo, the same tables as a whole export, sent to the open page as a patch of what changed');
process.exit(0);
