// Blender's curve mapping (CurveMapping) as plain data, which code that runs without Blender's module reads
// (shader-blocks.js).
// BKE_curvemapping_add: `count` curves, each a line from the clipping rectangle's corner to its opposite.
export function defaultCurveMapping(count, [min, max]) {
  return { use_clip: true, extend: 'EXTRAPOLATED', clip: [min, min, max, max],
    curves: Array.from({ length: count }, () => [{ location: [min, min], handle_type: 'AUTO' }, { location: [max, max], handle_type: 'AUTO' }]) };
}

// A CurveMapping of RNA (a node's mapping) as plain data.
export const plainCurveMapping = (mapping) => ({
  use_clip: mapping.use_clip, extend: mapping.extend, clip: [mapping.clip_min_x, mapping.clip_min_y, mapping.clip_max_x, mapping.clip_max_y],
  curves: [...mapping.curves].map((curve) => [...curve.points].map((p) => ({ location: [...p.location], handle_type: p.handle_type }))),
});
