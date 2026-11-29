// SPDX-License-Identifier: MIT OR Apache-2.0
// A two-wide bounding volume hierarchy over triangles, built on the CPU with binned SAH and packed for traversal in
// WGSL (trace.wgsl.js). Each node holds both children's boxes, 64 bytes: (minA, childA) (maxA, childB) (minB) (maxB).
// A child >= 0 is a node; a leaf is -1 - (first << 3 | count), its triangles stored in leaf order.
const BINS = 16, LEAF = 4;

const empty = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
const grow = (box, x, y, z) => {
  if (x < box[0]) box[0] = x; if (y < box[1]) box[1] = y; if (z < box[2]) box[2] = z;
  if (x > box[3]) box[3] = x; if (y > box[4]) box[4] = y; if (z > box[5]) box[5] = z;
};
const merge = (box, other) => {
  for (let a = 0; a < 3; a++) {
    if (other[a] < box[a]) box[a] = other[a];
    if (other[a + 3] > box[a + 3]) box[a + 3] = other[a + 3];
  }
};
const area = (b) => {
  const x = b[3] - b[0], y = b[4] - b[1], z = b[5] - b[2];
  return x < 0 ? 0 : 2 * (x * y + y * z + z * x);
};

// Large triangles (walls, floors) cut into four until each is under 1/32 of the scene's size: their boxes would
// otherwise overlap most of the hierarchy. Vertices are xyz and normal; returns the new triangles' vertices and each
// one's source triangle.
function splitLarge(positions, normals) {
  const scene = empty();
  for (let i = 0; i < positions.length; i += 3) grow(scene, positions[i], positions[i + 1], positions[i + 2]);
  const limit = Math.hypot(scene[3] - scene[0], scene[4] - scene[1], scene[5] - scene[2]) / 32;
  const vertices = [], source = [];
  const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const cut = (a, b, c, t, depth) => {
    if (Math.max(distance(a, b), distance(b, c), distance(c, a)) <= limit || depth === 6) {
      vertices.push(a, b, c);
      source.push(t);
      return;
    }
    const mid = (p, q) => p.map((v, i) => (v + q[i]) / 2);
    const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
    for (const [p, q, r] of [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]]) cut(p, q, r, t, depth + 1);
  };
  const vertex = (k) => [...positions.subarray(k * 3, k * 3 + 3), ...normals.subarray(k * 3, k * 3 + 3)];
  for (let t = 0; t < positions.length / 9; t++) cut(vertex(t * 3), vertex(t * 3 + 1), vertex(t * 3 + 2), t, 0);
  return { vertices, source };
}

/**
 * @param {Float32Array} input three vertices of xyz per triangle
 * @param {Float32Array} inputNormals the vertices' shading normals, xyz each
 * @returns {{ nodes: Float32Array, triangles: Float32Array, normals: Float32Array }} triangles as (v0, e1, e2) vec4s,
 *   v0.w the source triangle's index, and their vertices' normals as three vec4s each
 */
export function buildBVH(input, inputNormals) {
  const { vertices, source } = splitLarge(input, inputNormals);
  const count = source.length;
  const positions = new Float32Array(count * 9);
  vertices.forEach((v, i) => positions.set(v.slice(0, 3), i * 3));
  const bounds = new Float32Array(count * 6), centroids = new Float32Array(count * 3), order = new Uint32Array(count);
  for (let t = 0; t < count; t++) {
    const box = empty();
    for (let v = 0; v < 3; v++) grow(box, positions[t * 9 + v * 3], positions[t * 9 + v * 3 + 1], positions[t * 9 + v * 3 + 2]);
    bounds.set(box, t * 6);
    for (let a = 0; a < 3; a++) centroids[t * 3 + a] = (box[a] + box[a + 3]) / 2;
    order[t] = t;
  }
  const boxOf = (start, end) => {
    const box = empty();
    for (let i = start; i < end; i++) merge(box, bounds.subarray(order[i] * 6, order[i] * 6 + 6));
    return box;
  };
  const nodes = [];
  const split = (start, end) => {
    const centre = empty();
    for (let i = start; i < end; i++) grow(centre, centroids[order[i] * 3], centroids[order[i] * 3 + 1], centroids[order[i] * 3 + 2]);
    let best = { cost: Infinity };
    for (let axis = 0; axis < 3; axis++) {
      const lo = centre[axis], extent = centre[axis + 3] - lo;
      if (extent <= 0) continue;
      const boxes = Array.from({ length: BINS }, empty), counts = new Int32Array(BINS);
      const bin = (t) => Math.min(BINS - 1, Math.floor(((centroids[t * 3 + axis] - lo) / extent) * BINS));
      for (let i = start; i < end; i++) {
        const t = order[i], b = bin(t);
        counts[b]++;
        merge(boxes[b], bounds.subarray(t * 6, t * 6 + 6));
      }
      const right = new Float64Array(BINS);
      for (let b = BINS - 1, box = empty(), n = 0; b > 0; b--) {
        merge(box, boxes[b]); n += counts[b];
        right[b] = area(box) * n;
      }
      for (let b = 1, box = empty(), n = 0; b < BINS; b++) {
        merge(box, boxes[b - 1]); n += counts[b - 1];
        const cost = area(box) * n + right[b];
        if (cost < best.cost) best = { cost, axis, lo, extent, plane: b };
      }
    }
    if (best.axis === undefined) return (start + end) >> 1;
    let mid = start;
    for (let i = start; i < end; i++) {
      const t = order[i];
      if (Math.min(BINS - 1, Math.floor(((centroids[t * 3 + best.axis] - best.lo) / best.extent) * BINS)) < best.plane) {
        order[i] = order[mid]; order[mid++] = t;
      }
    }
    return mid === start || mid === end ? (start + end) >> 1 : mid;
  };
  // Returns the child code of the subtree over order[start, end).
  const build = (start, end) => {
    if (end - start <= LEAF) return -1 - ((start << 3) | (end - start));
    const index = nodes.length;
    nodes.push(null);
    const mid = split(start, end);
    const a = build(start, mid), b = build(mid, end);
    nodes[index] = [boxOf(start, mid), a, boxOf(mid, end), b];
    return index;
  };
  if (count <= LEAF) nodes.push([boxOf(0, count), -1 - count, empty(), -1]);
  else build(0, count);

  const packed = new Float32Array(nodes.length * 16), ints = new Int32Array(packed.buffer);
  nodes.forEach(([a, childA, b, childB], i) => {
    packed.set([a[0], a[1], a[2], 0, a[3], a[4], a[5], 0, b[0], b[1], b[2], 0, b[3], b[4], b[5], 0], i * 16);
    ints[i * 16 + 3] = childA;
    ints[i * 16 + 7] = childB;
  });
  const triangles = new Float32Array(count * 12), triangleInts = new Uint32Array(triangles.buffer);
  const normals = new Float32Array(count * 12);
  order.forEach((t, i) => {
    for (let k = 0; k < 3; k++) normals.set(vertices[t * 3 + k].slice(3), i * 12 + k * 4);
    const p = positions.subarray(t * 9, t * 9 + 9);
    triangles.set([p[0], p[1], p[2], 0, p[3] - p[0], p[4] - p[1], p[5] - p[2], 0, p[6] - p[0], p[7] - p[1], p[8] - p[2], 0], i * 12);
    triangleInts[i * 12 + 3] = source[t];
  });
  return { nodes: packed, triangles, normals };
}
