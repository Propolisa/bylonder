// SPDX-License-Identifier: MIT OR Apache-2.0
// Objects' hierarchies (bvh.js buildBLAS) built off the page's thread: each message an object's positions and normals,
// each answer its hierarchy, nodes packed, its arrays transferred back.
import { buildBLAS, packNodes } from './bvh.js';

self.onmessage = ({ data: { id, positions, normals } }) => {
  const { nodes, box, triangles, normals: corners } = buildBLAS(positions, normals);
  const packed = packNodes(nodes);
  self.postMessage({ id, nodes: packed, box, triangles, normals: corners }, [packed.buffer, triangles.buffer, corners.buffer]);
};
