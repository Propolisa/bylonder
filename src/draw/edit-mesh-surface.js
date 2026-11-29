// The surface of a mesh in Edit Mode without modifiers moved in place while a transform moves its elements: as
// Blender draws such a mesh from its edit mesh, its drawn face corners take the edit mesh's moved positions and normals
// (a smooth face's corner its vertex's, a flat face's its face's), sent to the GPU for the range of corners that
// changed, and its triangles where the tessellation changed. Set up from a surface Blender's draw buffers drew, which
// it must reproduce exactly (one material, no loose elements, no corner normals or tangents), else it stays off.
import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';

const SNORM = 32767, TOLERANCE = 1e-4, NORMAL_TOLERANCE = 2 / SNORM;
const corners = (mesh) => mesh.corners_num;

// The corners at each vertex (offsets into a list, by vertex) and each corner's face.
function topology(mesh) {
  const cv = mesh.corner_verts, offsets = new Int32Array(mesh.verts_num + 1), list = new Int32Array(corners(mesh)), faceOf = new Int32Array(corners(mesh));
  for (const v of cv) offsets[v + 1]++;
  for (let v = 0; v < mesh.verts_num; v++) offsets[v + 1] += offsets[v];
  const next = offsets.slice(0, -1);
  for (let c = 0; c < cv.length; c++) list[next[cv[c]]++] = c;
  const fo = mesh.face_offsets;
  for (let f = 0; f < mesh.faces_num; f++) faceOf.fill(f, fo[f], fo[f + 1]);
  return { offsets, list, faceOf };
}

// A corner's position and normal as the draw buffers hold them, in Babylon's axes.
// `from`: the mesh's corner_verts (cv), vert_positions (p), vert and face normals (vn, fn) and sharp_face flags.
const source = (mesh) => ({ cv: mesh.corner_verts, p: mesh.vert_positions, vn: mesh.vert_normals(), fn: mesh.face_normals(), sharp: mesh.attribute('sharp_face') });
function cornerInto({ cv, p, vn, fn, sharp }, c, f, positions, normals) {
  const v = cv[c], n = sharp[f] ? fn : vn, i = sharp[f] ? f : v;
  positions[c * 3] = p[v * 3]; positions[c * 3 + 1] = p[v * 3 + 2]; positions[c * 3 + 2] = p[v * 3 + 1];
  normals[c * 4] = Math.round(n[i * 3] * SNORM); normals[c * 4 + 1] = Math.round(n[i * 3 + 2] * SNORM); normals[c * 4 + 2] = Math.round(n[i * 3 + 1] * SNORM);
}

// node: the drawn surface; mesh: the edit mesh as extracted (its positions, normals, triangles and flags).
// Returns null when Blender's draw buffers drew something it cannot reproduce.
export function editMeshSurface(node, mesh, { modifiers, cornerNormals }) {
  const positionBuffer = node.getVertexBuffer(VertexBuffer.PositionKind), normalBuffer = node.getVertexBuffer(VertexBuffer.NormalKind);
  const drawnPositions = positionBuffer?.getData(), drawnNormals = normalBuffer?.getData();
  if (modifiers || cornerNormals || node.isVerticesDataPresent?.('tangent') || (node.subMeshes?.length ?? 0) > 1 || !(drawnPositions instanceof Float32Array) || !(drawnNormals instanceof Int16Array)
    || node.getTotalVertices() !== corners(mesh) || drawnNormals.length !== corners(mesh) * 4 || !positionBuffer.isUpdatable() || !normalBuffer.isUpdatable()) return null;
  const adjacency = topology(mesh), from = source(mesh);
  const positions = new Float32Array(corners(mesh) * 3), normals = new Int16Array(corners(mesh) * 4);
  for (let c = 0; c < corners(mesh); c++) cornerInto(from, c, adjacency.faceOf[c], positions, normals);
  for (let i = 0; i < positions.length; i++) if (Math.abs(positions[i] - drawnPositions[i]) > TOLERANCE) return null;
  for (let i = 0; i < normals.length; i++) if (i % 4 !== 3 && Math.abs(normals[i] - drawnNormals[i]) > NORMAL_TOLERANCE * SNORM + 1) return null;
  const tris = Uint32Array.from(node.getIndices() ?? []);
  if (!sameTriangles(tris, mesh.corner_tris())) return null;
  const vertPositions = mesh.vert_positions.slice(), vertNormals = mesh.vert_normals().slice(), changed = new Uint8Array(mesh.faces_num);

  return {
    // The moved mesh's corners and triangles drawn; false when its topology is no longer the one set up.
    move(moved) {
      if (moved.corners_num !== positions.length / 3 || moved.verts_num !== vertPositions.length / 3) return false;
      const from = source(moved), { p, vn: n } = from, fo = moved.face_offsets;
      changed.fill(0);
      let lo = Infinity, hi = -1;
      for (let v = 0; v < moved.verts_num; v++) {
        const i = v * 3;
        if (p[i] === vertPositions[i] && p[i + 1] === vertPositions[i + 1] && p[i + 2] === vertPositions[i + 2]
          && n[i] === vertNormals[i] && n[i + 1] === vertNormals[i + 1] && n[i + 2] === vertNormals[i + 2]) continue;
        for (let k = adjacency.offsets[v]; k < adjacency.offsets[v + 1]; k++) {
          const f = adjacency.faceOf[adjacency.list[k]];
          if (changed[f]) continue;
          changed[f] = 1;
          for (let c = fo[f]; c < fo[f + 1]; c++) cornerInto(from, c, f, positions, normals);
          if (fo[f] < lo) lo = fo[f];
          if (fo[f + 1] - 1 > hi) hi = fo[f + 1] - 1;
        }
      }
      vertPositions.set(p);
      vertNormals.set(n);
      if (lo <= hi) {
        positionBuffer.updateDirectly(positions.subarray(lo * 3, (hi + 1) * 3), lo * 12, true);
        normalBuffer.updateDirectly(normals.subarray(lo * 4, (hi + 1) * 4), lo * 8, true);
      }
      const now = moved.corner_tris();
      if (!sameTriangles(tris, now)) {
        tris.set(now);
        node.setIndices(tris.slice(), positions.length / 3);
      }
      node.setBoundingInfo(bounds(p, moved.verts_num));
      node.subMeshes?.[0]?.setBoundingInfo(bounds(p, moved.verts_num));
      return true;
    },
  };
}

function sameTriangles(drawn, tris) {
  if (drawn.length !== tris.length) return false;
  for (let i = 0; i < tris.length; i++) if (drawn[i] !== tris[i]) return false;
  return true;
}

function bounds(p, count) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < count; v++) for (let a = 0; a < 3; a++) { const x = p[v * 3 + a]; if (x < min[a]) min[a] = x; if (x > max[a]) max[a] = x; }
  return new BoundingInfo(new Vector3(min[0], min[2], min[1]), new Vector3(max[0], max[2], max[1]));
}
