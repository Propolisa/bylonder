// What Main evaluated, drawn into Babylon objects with nothing of the editor's: instances as thin instances. The view
// (main-view.js) draws through it.

// Main's ID types (ID_Type, the ID code's two letters).
export const ID_OB = 0x424f, ID_GR = 0x5247, ID_MA = 0x414d, ID_WO = 0x4f57;


// Instance groups (BlenderMain.instances) drawn as a carrier's thin instances: their world matrices copied once from the
// module's memory into a buffer that grows by doubling and is otherwise reused, the bounds over the instances drawn.
export function drawThinInstances(carrier, groups) {
  const metadata = (carrier.metadata ??= {}), length = groups.reduce((sum, group) => sum + group.data.length, 0);
  const grow = !(metadata.instances?.length >= length);
  if (grow) metadata.instances = new Float32Array(Math.max(16, 2 ** Math.ceil(Math.log2(length))));
  const buffer = metadata.instances;
  // Set again on a geometry the carrier was given since (its source's, rebuilt): Babylon keeps the buffers on it.
  if (grow || metadata.instancesGeometry !== carrier.geometry) {
    carrier.thinInstanceSetBuffer('matrix', buffer, 16, false);
    metadata.instancesGeometry = carrier.geometry;
  }
  groups.reduce((offset, group) => { buffer.set(group.data, offset); return offset + group.data.length; }, 0);
  carrier.thinInstanceBufferUpdated('matrix');
  carrier.thinInstanceCount = length / 16;
  metadata.instancesVersion = (metadata.instancesVersion ?? 0) + 1;
  // Not the buffer's unused zero matrices: NaN bounds cull a carrier of several materials, whose submeshes are tested
  // against them.
  carrier.thinInstanceRefreshBoundingInfo(true);
}
