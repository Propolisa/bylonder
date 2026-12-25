// Edit Mode overlay of a curve or surface (overlay_edit_curve.cc, draw_cache_impl_curve.cc): Bezier handles colored by
// their type and selection, the lines between the points of other splines (along U and, on a surface, V), the points and
// the evaluated curve's normals, in the theme's colors. The curve itself is the object's evaluated wire. Handles show for
// selected points (View3DOverlay.display_handle SELECTED) or all.
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Constants } from '@babylonjs/core/Engines/constants.js';
import { view_3d as theme, curves } from '../editors/interface/userdef-default-theme.js';
import { overlayMaterial } from './overlay-edit-mesh.js';
import { pointSprites, setPoints } from './point-sprites.js';

const ACTIVE = [1, 1, 1, 1];
const HANDLE = { FREE: 'free', AUTO: 'auto', VECTOR: 'vect', ALIGNED: 'align' };
export const handleColor = (type, selected) => curves[`handle_${selected ? 'sel_' : ''}${HANDLE[type]}`];

// Colored vertices of a part, from positions in Blender's axes.
export function vertexList() {
  const positions = [], colors = [];
  return { positions, colors, add([x, y, z], color) { positions.push(x, z, y); colors.push(color[0], color[1], color[2], color[3]); } };
}
// The parts of an object's control points: lines (pairs of vertices), points, handle ends and normals, filled from
// vertexLists. `inFront`: drawn over any surface but for the normals, as Blender draws a curve's.
export function createControlPoints(owner, { inFront = false } = {}) {
  const scene = owner.getScene();
  const part = (name, options) => {
    const mesh = new Mesh(`${owner.name} ${name}`, scene);
    mesh.parent = owner;
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.material = overlayMaterial(scene, `${owner.name} ${name}`, options);
    // An overlay draws itself: Solid's Workbench leaves it its own material (workbench.js).
    mesh.metadata = { overlay: true, editMode: true };
    return mesh;
  };
  const normalMesh = part('edit curve normals', { fillMode: Material.LineListDrawMode, ndcOffset: 1 });
  const lineMesh = part('edit curve lines', { fillMode: Material.LineListDrawMode, ndcOffset: 1 });
  const pointMesh = pointSprites(part('edit curve points', { fillMode: Material.PointListDrawMode, pointSize: theme.vertex_size * 2, ndcOffset: 1.5 }));
  const handleMesh = pointSprites(part('edit curve handle points', { fillMode: Material.PointListDrawMode, pointSize: curves.handle_vertex_size, ndcOffset: 1.5, round: 1 }));

  if (inFront) for (const mesh of [lineMesh, pointMesh, handleMesh]) mesh.material.depthFunction = Constants.ALWAYS;

  function fillLines(mesh, { positions, colors }) {
    mesh.geometry?.dispose();
    mesh.setEnabled(positions.length > 0);
    if (positions.length) Object.assign(new VertexData(), { positions, colors, indices: Array.from({ length: positions.length / 3 }, (_, i) => i) }).applyToMesh(mesh, true);
  }
  function fillPoints(mesh, { positions, colors }) {
    setPoints(mesh, { point: [positions, 3], color: [colors, 4] }, positions.length / 3);
    mesh.setEnabled(positions.length > 0);
  }
  return {
    fill({ lines, points, handles, normals = vertexList() }) {
      fillLines(lineMesh, lines);
      fillLines(normalMesh, normals);
      fillPoints(pointMesh, points);
      fillPoints(handleMesh, handles);
    },
    dispose() { for (const mesh of [normalMesh, lineMesh, pointMesh, handleMesh]) { mesh.material.dispose(); mesh.dispose(); } },
  };
}

export function createEditCurveOverlay(owner, options) {
  const parts = createControlPoints(owner, options), sum = new Vector3();
  let count = 0;
  const chosen = ([x, y, z]) => { count++; sum.addInPlaceFromFloats(x, z, y); };
  return {
    // The selected points' median point, in the object's space (calc_gizmo_stats: a point's handles where it is not selected).
    center: () => (count ? sum.scale(1 / count) : null),
    // Redraws from Curve data (blenkernel/curve/curve.js) with its active point, showing handles as `handles` says
    // (SELECTED, ALL or NONE) and `normals` (CurveObject.normals) at `normalSize`, or none.
    update({ splines, active = [-1, -1] }, { handles = 'SELECTED', normals = null, normalSize = 0 } = {}) {
      const lines = vertexList(), points = vertexList(), ends = vertexList(), normalLines = vertexList();
      sum.setAll(0);
      count = 0;
      splines.forEach((spline, s) => {
        if (spline.hide) return;
        if (spline.bezier_points) {
          spline.bezier_points.forEach((p, i) => {
            if (p.hide) return;
            const any = p.select_left_handle || p.select_control_point || p.select_right_handle;
            const isActive = active[0] === s && active[1] === i;
            if (p.select_control_point) chosen(p.co);
            else {
              if (p.select_left_handle) chosen(p.handle_left);
              if (p.select_right_handle) chosen(p.handle_right);
            }
            points.add(p.co, isActive ? ACTIVE : p.select_control_point ? theme.vertex_select : theme.vertex);
            if (handles === 'NONE' || (handles === 'SELECTED' && !any)) return;
            for (const [co, type, selected] of [[p.handle_left, p.handle_left_type, p.select_left_handle], [p.handle_right, p.handle_right_type, p.select_right_handle]]) {
              const color = handleColor(type, selected);
              lines.add(p.co, color);
              lines.add(co, color);
              ends.add(co, selected ? curves.handle_vertex_select : curves.handle_vertex);
            }
          });
          return;
        }
        const u = spline.point_count_u, v = spline.point_count_v, at = (i, j) => spline.points[j * u + i];
        const edge = (a, b, axis = 'uline') => {
          if (a.hide || b.hide) return;
          const color = theme[a.select && b.select ? `nurb_sel_${axis}` : `nurb_${axis}`];
          lines.add(a.co, color);
          lines.add(b.co, color);
        };
        for (let j = 0; j < v; j++) {
          for (let i = 0; i + 1 < u; i++) edge(at(i, j), at(i + 1, j));
          if (spline.flagu & 1 && u > 2) edge(at(u - 1, j), at(0, j));
          for (let i = 0; j + 1 < v && i < u; i++) edge(at(i, j), at(i, j + 1), 'vline');
        }
        spline.points.forEach((p, i) => {
          if (!p.hide && p.select) chosen(p.co);
          if (!p.hide) points.add(p.co, active[0] === s && active[1] === i ? ACTIVE : p.select ? theme.vertex_select : theme.vertex);
        });
      });
      // blender-port: overlay_edit_curve_normals_vert.glsl
      for (const { co, radius, normal, tangent } of normals ?? []) for (const flip of [-1, 1]) {
        normalLines.add(co.map((v, a) => v + normalSize * radius * (flip * normal[a] - tangent[a])), theme.wire_edit);
        normalLines.add(co, theme.wire_edit);
      }
      parts.fill({ lines, points, handles: ends, normals: normalLines });
    },
    dispose: parts.dispose,
  };
}
