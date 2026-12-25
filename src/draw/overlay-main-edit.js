// The Edit Mode overlay of the types Blender edits on Main without an editor of Bylonder's (object/main-modes.js), drawn
// in the 3D Views from Main's data in the theme's colors: a lattice's points (its lines are the extras'), a metaball's
// elements, a curve's or surface's control points, handles and normals, a text's cursor and selection and a Curves
// object's points and handles.
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { Camera } from '@babylonjs/core/Cameras/camera.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { blenderModule } from '../bmesh/bmesh-wasm.js';
import { idStruct, pointerOf } from '../python/bpy_rna.js';
import { CurveObject } from '../blenkernel/curve/curve.js';
import { curves as curveTheme, view_3d as theme } from '../editors/interface/userdef-default-theme.js';
import { toBlender } from '../editors/space_view3d/view3d-project.js';
import { createControlPoints, createEditCurveOverlay, handleColor, vertexList } from './overlay-edit-curve.js';
import { createEditTextOverlay } from './overlay-edit-text.js';
import { setPoints } from './point-sprites.js';

const pointColor = (selected) => (selected ? theme.vertex_select : theme.vertex);

function createLatticeOverlay(node) {
  const parts = createControlPoints(node);
  return {
    update({ data }) {
      const points = vertexList();
      [...data.points].forEach(({ co_deform, select }) => points.add([...co_deform], pointColor(select)));
      parts.fill({ lines: vertexList(), points, handles: vertexList() });
    },
    dispose: parts.dispose,
  };
}

const createCurveOverlay = (node, main) => {
  const overlay = createEditCurveOverlay(node, { inFront: editedType(node) === 'CURVE' });
  return {
    ...overlay,
    update({ ob }, { display_handle, show_curve_normals, normals_length }) {
      const curve = new CurveObject('CURVE', node.name, ob, main);
      overlay.update(curve.splines, { handles: display_handle, normals: show_curve_normals ? curve.normals : null, normalSize: normals_length });
    },
  };
};
const createTextOverlay = (node, main) => {
  const overlay = createEditTextOverlay(node);
  return { ...overlay, update: ({ ob }) => overlay.update(new CurveObject('FONT', node.name, ob, main).text) };
};

// CurveType and HandleType (BKE_curves.hh).
const BEZIER = 2, NURBS = 3, HANDLE_TYPES = ['FREE', 'AUTO', 'VECTOR', 'ALIGNED'];
const ARRAYS = { FLOAT_VECTOR: [Float32Array, 3], FLOAT: [Float32Array, 1], BOOLEAN: [Uint8Array, 1], INT8: [Int8Array, 1] };
// An RNA collection over an array of Main's, as a view of the module's memory valid until its next call.
const arrayOf = (collection, Type, size = 1) => (collection.length
  ? new Type(blenderModule.exports.memory.buffer, pointerOf(collection[0])[2] >>> 0, collection.length * size) : new Type());

function createCurvesOverlay(node) {
  const parts = createControlPoints(node), sum = new Vector3();
  let count = 0;
  return {
    // The selected points' median point, in the object's space (calc_gizmo_stats).
    center: () => (count ? sum.scale(1 / count) : null),
    update({ data }) {
      sum.setAll(0);
      count = 0;
      const attribute = (name) => { const found = data.attributes.get(name); return found && { domain: found.domain, values: arrayOf(found.data, ...ARRAYS[found.data_type]).slice() }; };
      const offsets = arrayOf(data.curve_offset_data, Int32Array).slice(), types = attribute('curve_type')?.values;
      const positions = attribute('position')?.values ?? [], sides = types?.includes(BEZIER)
        ? ['left', 'right'].map((side) => ({ positions: attribute(`handle_${side}`)?.values, types: attribute(`handle_type_${side}`)?.values, selection: attribute(`.selection_handle_${side}`) })) : [];
      const at = (values, i) => [values[i * 3], values[i * 3 + 1], values[i * 3 + 2]];
      // Without its attribute everything is selected.
      const chosen = (selection, point, curve) => !selection || !!selection.values[selection.domain === 'CURVE' ? curve : point];
      const selection = attribute('.selection'), lines = vertexList(), points = vertexList(), handles = vertexList();
      for (let curve = 0; curve + 1 < offsets.length; curve++) {
        const type = types?.[curve];
        for (let i = offsets[curve]; i < offsets[curve + 1]; i++) {
          const selected = chosen(selection, i, curve), co = at(positions, i);
          points.add(co, pointColor(selected));
          if (selected) { count++; sum.addInPlaceFromFloats(co[0], co[2], co[1]); }
          if (type === NURBS && i + 1 < offsets[curve + 1]) {
            const color = selected && chosen(selection, i + 1, curve) ? theme.nurb_sel_uline : theme.nurb_uline;
            lines.add(co, color);
            lines.add(at(positions, i + 1), color);
          }
          // Handles show for selected points (View3DOverlay.display_handle SELECTED).
          if (type !== BEZIER || !(selected || sides.some((side) => chosen(side.selection, i, curve)))) continue;
          for (const side of sides) {
            if (!side.positions) continue;
            const on = chosen(side.selection, i, curve), color = handleColor(HANDLE_TYPES[side.types?.[i] ?? 0], on), end = at(side.positions, i);
            lines.add(co, color);
            lines.add(end, color);
            handles.add(end, on ? curveTheme.handle_vertex_select : curveTheme.handle_vertex);
          }
        }
      }
      parts.fill({ lines, points, handles });
    },
    dispose: parts.dispose,
  };
}

// blender-port: overlay_metaball.hh, its circles of an element's radius and stiffness and their colors (overlay_instance.cc),
// each the outline the element's sphere shows to the eye (`eye`: in the object's space, w 0 for an orthographic view's direction).
const CIRCLE = Array.from({ length: 65 }, (_, i) => [Math.cos(i * Math.PI / 32), Math.sin(i * Math.PI / 32), 0]).flat();
const MBALL = { radius: [[0.6275, 0.1882, 0.1882, 1], [0.9412, 0.6275, 0.6275, 1]], stiffness: [[0.1882, 0.6275, 0.1882, 1], [0.6275, 0.9412, 0.6275, 1]] };
const SPHERE = {
  vertexSource: `precision highp float;
attribute vec3 position; attribute vec4 point; attribute vec4 color;
uniform mat4 worldViewProjection; uniform vec4 eye;
varying vec4 vColor;
void main() {
  vec3 ray = eye.w > 0.5 ? eye.xyz - point.xyz : eye.xyz, n = normalize(ray);
  float toward = eye.w > 0.5 ? min(point.w / length(ray), 0.999) : 0.0;
  vec3 u = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0))), v = cross(n, u);
  vec3 on = n * toward + sqrt(1.0 - toward * toward) * (u * position.x + v * position.y);
  gl_Position = worldViewProjection * vec4(point.xyz + point.w * on, 1.0);
  vColor = color;
}`,
  fragmentSource: `precision highp float;
varying vec4 vColor;
void main() { gl_FragColor = vColor; }`,
};
const inverse = new Matrix(), eye = new Vector3();

function createMetaballOverlay(node) {
  const scene = node.getScene(), mesh = new Mesh(`${node.name} edit elements`, scene);
  const material = new ShaderMaterial(mesh.name, scene, SPHERE, { attributes: ['position', 'point', 'color'], uniforms: ['worldViewProjection', 'eye'] });
  material.fillMode = Material.LineStripDrawMode;
  material.backFaceCulling = false;
  material.onBindObservable.add(() => {
    const camera = scene.activeCamera, perspective = camera.mode === Camera.PERSPECTIVE_CAMERA;
    node.getWorldMatrix().invertToRef(inverse);
    if (perspective) Vector3.TransformCoordinatesToRef(camera.globalPosition, inverse, eye);
    else Vector3.TransformNormalToRef(camera.getForwardRay(1).direction.scaleInPlace(-1), inverse, eye);
    material.getEffect().setFloat4('eye', eye.x, eye.y, eye.z, perspective ? 1 : 0);
  });
  Object.assign(mesh, { parent: node, isPickable: false, alwaysSelectAsActiveMesh: true, material, metadata: { overlay: true, editMode: true } });
  mesh.setVerticesData('position', CIRCLE);
  mesh.setIndices(CIRCLE.slice(0, 65).map((_, i) => i));
  return {
    update({ data }) {
      const point = [], color = [], circle = ([x, y, z], radius, c) => { point.push(x, z, y, radius); color.push(...c); };
      for (const element of data.elements) {
        if (element.hide) continue;
        const co = [...element.co], { radius, stiffness, select, use_scale_stiffness } = element;
        circle(co, radius, MBALL.radius[Number(select && !use_scale_stiffness)]);
        circle(co, radius * Math.atan(stiffness) * 2 / Math.PI, MBALL.stiffness[Number(select && use_scale_stiffness)]);
      }
      setPoints(mesh, { point: [point, 4], color: [color, 4] }, point.length / 4);
      mesh.setEnabled(point.length > 0);
    },
    dispose() { material.dispose(); mesh.dispose(); },
  };
}

const OVERLAYS = { LATTICE: createLatticeOverlay, META: createMetaballOverlay, CURVE: createCurveOverlay, SURFACE: createCurveOverlay, FONT: createTextOverlay,
  CURVES: createCurvesOverlay };
const editedType = ({ metadata }) => (metadata?.wbMode === 'EDIT' ? metadata.wbType ?? metadata.wbCreation?.curve?.type : null);

const SETTINGS = ['display_handle', 'show_curve_normals', 'normals_length'];

//   scene: Babylon's; sync(): the scene's (createMainSync); settings(): the 3D View's overlay settings (view3d.js state);
//   wake(): the views draw again.
export function createMainEditOverlay({ scene, sync, settings = () => ({}), wake }) {
  const overlays = new Map();
  let subscribed = null, unsubscribe = null, changed = true, shown = {};
  // Main evaluates every change of the edit data, its selection and an object's mode.
  function follow(main) {
    if (main === subscribed) return;
    unsubscribe?.();
    [subscribed, changed] = [main, true];
    unsubscribe = main?.onEvaluated(() => { changed = true; });
  }
  function redraw(main) {
    const editing = new Set([...scene.transformNodes, ...scene.meshes].filter((node) => OVERLAYS[editedType(node)]));
    for (const [node, overlay] of overlays) if (!editing.has(node)) { overlay.dispose(); overlays.delete(node); }
    for (const node of editing) {
      const ob = main.objectOf(node);
      if (!ob) continue;
      if (!overlays.has(node)) overlays.set(node, OVERLAYS[editedType(node)](node, main.blender));
      overlays.get(node).update({ ob, data: idStruct(ob).data }, shown);
    }
    if (editing.size) wake();
  }
  const frame = scene.getEngine().onBeginFrameObservable.add(() => {
    const main = sync();
    follow(main);
    const view = settings();
    if (SETTINGS.some((name) => view[name] !== shown[name])) [shown, changed] = [Object.fromEntries(SETTINGS.map((name) => [name, view[name]])), true];
    if (!main || !changed) return;
    changed = false;
    redraw(main);
  });
  return {
    // Where the tools' gizmos of a mode show (a curve's Radius and Tilt), as Mesh Edit Mode's gizmoStats; null without a selection.
    gizmoStats(node) {
      const center = overlays.get(node)?.center?.();
      return center ? { center: toBlender(Vector3.TransformCoordinates(center, node.computeWorldMatrix(true))), normal: [0, 0, 1] } : null;
    },
    dispose() {
      scene.getEngine().onBeginFrameObservable.remove(frame);
      unsubscribe?.();
      for (const overlay of overlays.values()) overlay.dispose();
      overlays.clear();
    },
  };
}
