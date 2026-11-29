// SPDX-License-Identifier: MIT OR Apache-2.0
// Two-wide bounding volume hierarchies, built on the CPU with binned SAH and packed for traversal in WGSL
// (trace.wgsl.js): one per object over its triangles (BLAS) and one over the instances of objects (TLAS), so a
// transform moves an instance without building its object's again. Each node holds both children's boxes, 64 bytes:
// (minA, childA) (maxA, childB) (minB) (maxB). A child >= 0 is a node; a leaf is -1 - (first << 3 | count), its
// triangles (or instance) stored in leaf order.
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

// A binned SAH hierarchy over boxes (`bounds`, 6 floats each): its nodes, as [boxA, childA, boxB, childB] with leaves
// over `order[first, first + count)`, at most `leaf` each, and that order.
function hierarchy(bounds, leaf) {
  const count = bounds.length / 6;
  const centroids = new Float32Array(count * 3), order = new Uint32Array(count);
  for (let t = 0; t < count; t++) {
    for (let a = 0; a < 3; a++) centroids[t * 3 + a] = (bounds[t * 6 + a] + bounds[t * 6 + a + 3]) / 2;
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
  // The child code of the subtree over order[start, end).
  const build = (start, end) => {
    if (end - start <= leaf) return -1 - ((start << 3) | (end - start));
    const index = nodes.length;
    nodes.push(null);
    const mid = split(start, end);
    const a = build(start, mid), b = build(mid, end);
    nodes[index] = [boxOf(start, mid), a, boxOf(mid, end), b];
    return index;
  };
  if (count <= leaf) nodes.push([boxOf(0, count), -1 - count, empty(), -1]);
  else build(0, count);
  return { nodes, order, box: boxOf(0, count) };
}

/** Packed nodes (packNodes') moved: their children `nodeOffset` on and their leaves' first `firstOffset` on. */
export function relocateNodes(packed, nodeOffset, firstOffset) {
  const moved = packed.slice(), ints = new Int32Array(moved.buffer);
  for (let i = 3; i < ints.length; i += (i % 16 === 3 ? 4 : 12)) {
    const child = ints[i];
    ints[i] = child >= 0 ? child + nodeOffset : -1 - ((((-1 - child) >> 3) + firstOffset) << 3 | ((-1 - child) & 7));
  }
  return moved;
}

/** Nodes of `hierarchy` packed for WGSL, their children `nodeOffset` on and their leaves' first `firstOffset` on. */
export function packNodes(nodes, nodeOffset = 0, firstOffset = 0) {
  const packed = new Float32Array(nodes.length * 16), ints = new Int32Array(packed.buffer);
  const code = (child) => (child >= 0 ? child + nodeOffset : -1 - ((((-1 - child) >> 3) + firstOffset) << 3 | ((-1 - child) & 7)));
  nodes.forEach(([a, childA, b, childB], i) => {
    packed.set([a[0], a[1], a[2], 0, a[3], a[4], a[5], 0, b[0], b[1], b[2], 0, b[3], b[4], b[5], 0], i * 16);
    ints[i * 16 + 3] = code(childA);
    ints[i * 16 + 7] = code(childB);
  });
  return packed;
}

/**
 * An object's hierarchy over its triangles (`positions`: three vertices of xyz each; `inputNormals`: their shading
 * normals): its nodes (hierarchy's), box, triangles as (v0, e1, e2) vec4s in leaf order, v0.w the source triangle's
 * index, and their vertices' normals as three vec4s each.
 */
export function buildBLAS(positions, inputNormals) {
  const count = positions.length / 9, bounds = new Float32Array(count * 6);
  for (let t = 0; t < count; t++) {
    const box = empty();
    for (let v = 0; v < 3; v++) grow(box, positions[t * 9 + v * 3], positions[t * 9 + v * 3 + 1], positions[t * 9 + v * 3 + 2]);
    bounds.set(box, t * 6);
  }
  const { nodes, order, box } = hierarchy(bounds, LEAF);
  const triangles = new Float32Array(count * 12), triangleInts = new Uint32Array(triangles.buffer), normals = new Float32Array(count * 12);
  order.forEach((t, i) => {
    const p = positions.subarray(t * 9, t * 9 + 9);
    for (let k = 0; k < 3; k++) normals.set(inputNormals.subarray(t * 9 + k * 3, t * 9 + k * 3 + 3), i * 12 + k * 4);
    triangles.set([p[0], p[1], p[2], 0, p[3] - p[0], p[4] - p[1], p[5] - p[2], 0, p[6] - p[0], p[7] - p[1], p[8] - p[2], 0], i * 12);
    triangleInts[i * 12 + 3] = t;
  });
  return { nodes, box, triangles, normals };
}

/** The hierarchy over instances' world boxes (6 floats each), a leaf each: its nodes and the instances' order. */
export const buildTLAS = (boxes) => hierarchy(boxes, 1);

/** The box (6 floats) of `box` moved by a 4x4 matrix given as rows. */
export function transformBox(box, matrix) {
  const out = empty();
  for (let corner = 0; corner < 8; corner++) {
    const p = [0, 1, 2].map((a) => (corner >> a) & 1 ? box[a + 3] : box[a]);
    grow(out, ...[0, 1, 2].map((r) => matrix[r][0] * p[0] + matrix[r][1] * p[1] + matrix[r][2] * p[2] + matrix[r][3]));
  }
  return out;
}
