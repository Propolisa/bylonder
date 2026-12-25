// Shares a process
// A .blend's external files (blenkernel/bpath.js, workspace/external-files.js): every stored path form opens where
// Blender in the module looks for it, a missing file is reported, one found in a folder is matched by the longest
// shared ending of its path, and once mounted Blender loads it and a project save leaves it external.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileWorkspaces } from '../src/editors/screen/file-workspaces.js';

const { blenderMain } = await import('../src/bmesh/bmesh-wasm.js');
await import('../src/python/bpy_interface.js');
const { setContextPointer, blendData } = await import('../src/python/bpy_rna.js');
const { files } = await import('../src/port/wasm.js');
const { externalFiles, keptImages, openedPath, projectFiles } = await import('../src/blenkernel/bpath.js');
const { matchFiles, projectPaths } = await import('../src/workspace/external-files.js');

const main = blenderMain();
setContextPointer(main.C);
main.readBlend(await readFile(new URL('./fixtures/bake-corner.blend', import.meta.url)));

// Where Blender looks: what it asks the file system for while it loads each image.
const asked = [], has = files.has.bind(files);
files.has = (path) => { if (path.endsWith('.png')) asked.push(path); return has(path); };
const paths = ['//textures/a.png', '//textures\\b.png', 'C:\\Art\\shared\\c.png', 'D:/Mixed\\d.png', '/home/x/e.png', '//../up/f.png'];
for (const path of paths) {
  const image = blendData().images.new('probe', 4, 4, false, false);
  image.source = 'FILE';
  image.filepath = path;
  void [...image.size];
  assert.deepEqual([...new Set(asked.splice(0))], [openedPath(path)], `Blender opens ${path} at ${openedPath(path)}`);
}
files.has = has;
assert.deepEqual(externalFiles().filter((ref) => ref.missing).map((ref) => ref.file), paths.map(openedPath), 'each missing file is reported');

// A folder's files matched by the longest shared ending, a `//` file placed beside the .blend, any other where it was.
const found = matchFiles(['/textures/a.png', '/c/Art/shared/c.png', '/up/f.png', '/nowhere/g.png'],
  ['old/a.png', 'project/textures/a.png', 'shared/c.png', 'other/shared/C.PNG', 'f.png']);
assert.deepEqual(Object.fromEntries(found), { '/textures/a.png': 'project/textures/a.png', '/c/Art/shared/c.png': 'shared/c.png', '/up/f.png': 'f.png' });
const refs = [{ path: '//textures/a.png', file: '/textures/a.png' }, { path: 'C:\\Art\\shared\\c.png', file: '/c/Art/shared/c.png' }];
assert.deepEqual(Object.fromEntries(projectPaths(found, refs)), { '/textures/a.png': 'textures/a.png', '/c/Art/shared/c.png': 'shared/c.png', '/up/f.png': 'f.png' });

// Mounted, the file loads; a project save keeps it external and packs the others.
const ramp = await readFile(new URL('./fixtures/images/ramp.png', import.meta.url));
files.set('/textures/a.png', new Uint8Array(ramp));
projectFiles.add('/textures/a.png');
const image = [...blendData().images].find((im) => im.filepath === '//textures/a.png');
image.reload();
assert.ok(image.size[0] > 0, 'the mounted file loads');
assert.deepEqual([...keptImages()], [image.name], 'a save leaves the project\'s file external');

// A movie clip's image sequence is every frame's file.
const tracking = await readFile(new URL('../examples/motion-tracking/motion-tracking.blend', import.meta.url));
main.readBlend(tracking);
assert.deepEqual(externalFiles().map((ref) => ref.path), Array.from({ length: 24 }, (_, i) => `//footage/shot_${String(i + 1).padStart(4, '0')}.jpg`), 'the footage\'s 24 frames');
// Its Movie Clip Editors open in the views the file keeps.
const { areas } = fileWorkspaces(main, tracking).workspaces.find(({ name }) => name === 'Motion Tracking');
assert.deepEqual(areas.filter(({ ui_type }) => ui_type === 'CLIP_EDITOR').map(({ space }) => space.view ?? 'CLIP').sort(), ['CLIP', 'DOPESHEET', 'GRAPH']);
// The Sequencer's image strips name their files too.
blendData().scenes[0].sequence_editor_create().strips.new_image('Still', '//stills/poster.png', 1, 1);
assert.deepEqual(externalFiles().filter((ref) => ref.kind === 'Video Sequencer Strip').map((ref) => ref.path), ['//stills/poster.png'], 'a strip\'s picture');
console.log('external files: 6 path forms open where Blender looks, matched by path ending, kept external on save; a clip\'s 24 frames');
