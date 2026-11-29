// tags: cycles, lightmaps
// The GPU ray tracer's hierarchies (src/render/gpu-rays/bvh.js), walked here as trace.wgsl.js walks them: every
// instance of a grid of boxes, moved by its instance's matrix, hit where testing each triangle hits it.
import assert from 'node:assert/strict';
import { buildBLAS, buildTLAS, packNodes, transformBox } from '../src/render/gpu-rays/bvh.js';

// A box's twelve triangles, corners at -0.5 and 0.5.
const CUBE = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1], [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]];
const corner = (i) => [(i & 1) - 0.5, ((i >> 1) & 1) - 0.5, ((i >> 2) & 1) - 0.5];
const positions = new Float32Array(CUBE.flatMap((tri) => tri.flatMap(corner)));
const blas = buildBLAS(positions, new Float32Array(positions.length));
const nodes = packNodes(blas.nodes), ints = new Int32Array(nodes.buffer);
// A 4 x 4 grid of instances, 2 apart, each scaled by 0.5 to 1.25.
const instances = Array.from({ length: 16 }, (_, i) => {
  const s = 0.5 + (i % 4) * 0.25, x = (i % 4) * 2, y = Math.floor(i / 4) * 2;
  return { matrix: [[s, 0, 0, x], [0, s, 0, y], [0, 0, s, 0], [0, 0, 0, 1]], inverse: [[1 / s, 0, 0, -x / s], [0, 1 / s, 0, -y / s], [0, 0, 1 / s, 0], [0, 0, 0, 1]] };
});
const tlas = buildTLAS(new Float32Array(instances.flatMap(({ matrix }) => transformBox(blas.box, matrix))));
const top = packNodes(tlas.nodes), topInts = new Int32Array(top.buffer);

const slab = (data, at, o, inv, far) => {
  let enter = 0, leave = far;
  for (let a = 0; a < 3; a++) {
    const t0 = (data[at + a] - o[a]) * inv[a], t1 = (data[at + 4 + a] - o[a]) * inv[a];
    enter = Math.max(enter, Math.min(t0, t1)); leave = Math.min(leave, Math.max(t0, t1));
  }
  return enter <= leave ? enter : Infinity;
};
function triangle(i, o, d, far) {
  const T = blas.triangles.subarray(i * 12), e1 = [T[4], T[5], T[6]], e2 = [T[8], T[9], T[10]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const p = cross(d, e2), det = dot(e1, p);
  if (Math.abs(det) < 1e-12) return Infinity;
  const s = [o[0] - T[0], o[1] - T[1], o[2] - T[2]], u = dot(s, p) / det, q = cross(s, e1), v = dot(d, q) / det, t = dot(e2, q) / det;
  return u >= 0 && v >= 0 && u + v <= 1 && t > 0 && t < far ? t : Infinity;
}
// A walk of a hierarchy (`data`, `codes`) from its root, `leaf(first, count)` at each leaf; `far()` the nearest yet.
function walk(data, codes, o, d, far, leaf) {
  const inv = d.map((v) => 1 / (Math.abs(v) < 1e-20 ? 1e-20 : v)), stack = [];
  let current = 0;
  for (;;) {
    if (current >= 0) {
      const ta = slab(data, current * 16, o, inv, far()), tb = slab(data, current * 16 + 8, o, inv, far());
      const a = codes[current * 16 + 3], b = codes[current * 16 + 7];
      if (ta < Infinity && tb < Infinity) { stack.push(ta <= tb ? b : a); current = ta <= tb ? a : b; continue; }
      if (ta < Infinity) { current = a; continue; }
      if (tb < Infinity) { current = b; continue; }
    } else leaf((-1 - current) >> 3, (-1 - current) & 7);
    if (!stack.length) return;
    current = stack.pop();
  }
}
function trace(o, d) {
  let best = Infinity;
  walk(top, topInts, o, d, () => best, (first, count) => {
    for (let k = first; k < first + count; k++) {
      const { inverse } = instances[tlas.order[k]];
      const local = (p, w) => [0, 1, 2].map((r) => inverse[r][0] * p[0] + inverse[r][1] * p[1] + inverse[r][2] * p[2] + w * inverse[r][3]);
      const lo = local(o, 1), ld = local(d, 0);
      walk(nodes, ints, lo, ld, () => best, (f, n) => { for (let i = f; i < f + n; i++) best = Math.min(best, triangle(i, lo, ld, best)); });
    }
  });
  return best;
}
function bruteForce(o, d) {
  let best = Infinity;
  for (const { inverse } of instances) {
    const local = (p, w) => [0, 1, 2].map((r) => inverse[r][0] * p[0] + inverse[r][1] * p[1] + inverse[r][2] * p[2] + w * inverse[r][3]);
    for (let i = 0; i < blas.triangles.length / 12; i++) best = Math.min(best, triangle(i, local(o, 1), local(d, 0), best));
  }
  return best;
}

// Rays down onto the grid and across it, on a fixed lattice.
let hits = 0;
for (let i = 0; i < 400; i++) {
  const x = -1 + (i % 20) * 0.45, y = -1 + Math.floor(i / 20) * 0.45;
  for (const [o, d] of [[[x, y, 5], [0.05, 0.03, -1]], [[-3, y, 0.1], [1, 0.01 * (i % 7), 0.02]]]) {
    const expected = bruteForce(o, d), traced = trace(o, d);
    assert.ok(expected === traced || Math.abs(expected - traced) < 1e-5, `ray ${i}: traced ${traced}, testing each triangle ${expected}`);
    if (expected < Infinity) hits++;
  }
}
assert.ok(hits > 200, `most rays hit a box: ${hits}`);
console.log(`gpu-rays hierarchies: ${hits} of 800 rays hit, as testing each triangle`);
