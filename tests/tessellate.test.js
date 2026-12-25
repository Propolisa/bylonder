import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createMesh } from '../src/blenkernel/mesh/mesh.js';

const dir = 'tests/fixtures/mesh/';
let compared = 0;
for (const file of await readdir(dir)) {
  const fixture = JSON.parse(await readFile(dir + file, 'utf8'));
  if (!fixture.corner_tris) continue;
  const mesh = createMesh({
    vert_positions: Float32Array.from(fixture.positions.flat()), edges: new Int32Array(),
    face_offsets: Int32Array.from(fixture.face_offsets), corner_verts: Int32Array.from(fixture.corner_verts), corner_edges: new Int32Array(),
  });
  assert.deepEqual(Array.from(mesh.corner_tris()), fixture.corner_tris.flat(), file + ': corner triangles');
  compared++;
}
assert.ok(compared >= 100);
console.log(`Tessellation: ${compared} meshes triangulate exactly as Blender 5.2 (Blender's corner_tris_calc in WebAssembly)`);
