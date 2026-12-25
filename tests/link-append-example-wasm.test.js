// The Link and Append example. Instanced objects drawn as a carrier's thin instances keep their instance matrices when
// the carrier's geometry is rebuilt: its street lamp posts, whose source mesh is rebuilt after their carrier first draws,
// still draw at each of their 8 instances, as the lanterns on them do. A .blend linking its library by a path relative to
// itself (`//libraries/library.blend`, as Blender writes links) opens with its links resolved: the module reads the file
// at the path main-sync writes the project to, so `//` is the project's folder, where its libraries/ are
// (blenkernel/libraries.js), and a project keeps the library.
import assert from 'node:assert/strict';
import { blendData } from '../src/python/bpy_rna.js';
import { unkeptLibraries } from '../src/blenkernel/libraries.js';
import { openExample } from './open-example.js';

const { scene, sync } = openExample('link-append');
for (const frame of [1, 2]) {
  sync.frameChanged(frame);
  sync.view();
  const carriers = scene.meshes.filter((m) => m.name.startsWith('__instances'));
  assert.equal(carriers.length, 2, 'the post and the lantern each have a carrier');
  for (const carrier of carriers) {
    assert.equal(carrier.thinInstanceCount, 8, `${carrier.name}: 8 lamps`);
    assert.ok(carrier.geometry.getVertexBuffer('world0'), `${carrier.name}: its instance matrices are on its geometry (frame ${frame})`);
  }
}

const linked = () => [...blendData().objects].filter((o) => o.library).map((o) => o.name).sort();
const absolute = linked();
assert.ok(absolute.length, 'the example links its lamp');
[...blendData().libraries][0].filepath = '//libraries/library.blend';
sync.readBlend(sync.blender.writeBlend('/relative.blend'));
assert.deepEqual([...blendData().libraries].map((l) => l.filepath), ['//libraries/library.blend'], 'the link stays relative');
assert.deepEqual(linked(), absolute, 'its linked objects are read from the project libraries');
assert.deepEqual(unkeptLibraries(new Set()).map(([path]) => path), ['libraries/library.blend'], 'and the project keeps the library');
console.log('Link and Append example: carriers keep their instance matrices on a rebuilt geometry; a link relative to the .blend resolves to the project libraries');
